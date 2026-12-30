const crypto = require("crypto");

function textScore(query, title, artist) {
  const normalize = value => String(value || "").toLocaleLowerCase("en").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const q = normalize(query).split(/\s+/).filter(Boolean);
  const haystack = normalize(`${title} ${artist}`);
  if (!q.length) return 0;
  let score = 0;
  for (const word of q) score += haystack.includes(word) ? 20 : 0;
  if (haystack.startsWith(normalize(query))) score += 30;
  return score;
}

async function fetchJson(url, { timeoutMs = 8000, ...options } = {}) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

class MultiSourceSearch {
  constructor(store) {
    this.store = store;
    this.enabled = new Set(store.read("settings", {}).enabledSources || ["Jamendo", "Audius", "Internet Archive", "Wikimedia Commons", "ccMixter"]);
    this.enabled.delete("Free Music Archive");
  }

  listSources() {
    const names = ["Jamendo", "Audius", "Internet Archive", "Wikimedia Commons", "ccMixter", "Free Music Archive"];
    return names.map(name => ({
      name,
      enabled: this.enabled.has(name),
      configured: name !== "Jamendo"
        ? name !== "Free Music Archive"
        : Boolean(process.env.JAMENDO_CLIENT_ID),
    }));
  }

  setSource(name) {
    const names = this.listSources().map(s => s.name);
    const found = names.find(s => s.toLowerCase() === name.toLowerCase());
    if (!found) return { name, enabled: false };
    if (found === "Free Music Archive") {
      this.enabled.delete(found);
      return { name: found, enabled: false, reason: "No verified official API is configured" };
    }
    if (this.enabled.has(found)) this.enabled.delete(found);
    else this.enabled.add(found);
    const settings = this.store.read("settings", {});
    settings.enabledSources = [...this.enabled];
    this.store.write("settings", settings);
    return { name: found, enabled: this.enabled.has(found) };
  }

  async search(query, { limit = 10, source = null } = {}) {
    const sourceFilter = source ? source.toLowerCase() : null;
    const providers = [
      ["Jamendo", () => this.searchJamendo(query)],
      ["Audius", () => this.searchAudius(query)],
      ["Internet Archive", () => this.searchInternetArchive(query)],
      ["Wikimedia Commons", () => this.searchWikimedia(query)],
      ["ccMixter", () => this.searchCcMixter(query)],
    ].filter(([name]) => this.enabled.has(name) && (!sourceFilter || name.toLowerCase().includes(sourceFilter)));

    const settled = await Promise.allSettled(providers.map(([, fn]) => fn()));
    const combined = [];
    for (const result of settled) {
      if (result.status === "fulfilled") combined.push(...result.value);
    }

    const unique = new Map();
    for (const item of combined) {
      if (!item.streamUrl) continue;
      const key = `${normalize(item.title)}|${normalize(item.artist)}|${item.streamUrl}`.slice(0, 500);
      if (!unique.has(key)) unique.set(key, item);
    }

    const candidates = [...unique.values()].map(item => ({
      ...item,
      id: crypto.randomUUID(),
      score: textScore(query, item.title, item.artist),
    }));
    candidates.sort((a, b) => b.score - a.score || a.source.localeCompare(b.source));

    const playable = [];
    const candidatesToCheck = candidates.slice(0, Math.min(candidates.length, Math.max(limit * 2, 20)));
    const validationBatchSize = 10;
    for (let i = 0; i < candidatesToCheck.length && playable.length < limit; i += validationBatchSize) {
      const batch = candidatesToCheck.slice(i, i + validationBatchSize);
      const validations = await Promise.all(batch.map(async item => ({
        item,
        valid: await this.validateStream(item.streamUrl),
      })));
      playable.push(...validations
        .filter(result => result.valid)
        .map(result => ({ ...result.item, streamValidated: true })));
    }
    return playable.slice(0, limit);
  }

  async validateStream(url) {
    try {
      const parsed = new URL(url);
      if (!["http:", "https:"].includes(parsed.protocol)) return false;
      const response = await fetch(url, {
        method: "GET",
        redirect: "follow",
        signal: AbortSignal.timeout(4000),
        headers: { Range: "bytes=0-1023", "User-Agent": "IMVU-Smart-Music-Bot/1.0" },
      });
      if (!response.ok) return false;
      await response.body?.cancel();
      const type = (response.headers.get("content-type") || "").toLowerCase();
      const path = new URL(response.url || url).pathname.toLowerCase();
      return type.includes("audio") || /\.(mp3|ogg|wav|m4a|aac|flac)$/i.test(path);
    } catch {
      return false;
    }
  }

  async searchJamendo(query) {
    const clientId = process.env.JAMENDO_CLIENT_ID;
    if (!clientId) return [];
    const data = await fetchJson(`https://api.jamendo.com/v3.0/tracks/?client_id=${encodeURIComponent(clientId)}&format=json&limit=20&search=${encodeURIComponent(query)}&include=musicinfo&audioformat=mp32`);
    return (data.results || []).filter(t => t.audio).map(t => ({
      title: t.name || "Untitled",
      artist: t.artist_name || "Unknown",
      streamUrl: t.audio,
      source: "Jamendo",
      license: t.shareurl ? `Jamendo / ${t.shareurl}` : "License check required",
    }));
  }

  async searchAudius(query) {
    const data = await fetchJson(`https://discoveryprovider.audius.co/v1/tracks/search?query=${encodeURIComponent(query)}&app_name=imvu-smart-music-bot&limit=20`);
    return (data.data || []).filter(t => t.stream_url || t.permalink).map(t => ({
      title: t.title || "Untitled",
      artist: t.user?.name || "Unknown",
      streamUrl: t.stream_url || `https://discoveryprovider.audius.co/v1/tracks/${t.id}/stream?app_name=imvu-smart-music-bot`,
      source: "Audius",
      license: t.is_streamable ? "Audius streamable track" : "License check required",
    }));
  }

  async searchInternetArchive(query) {
    const params = new URLSearchParams({
      q: `(title:(${query}) OR creator:(${query})) AND mediatype:(audio)`,
      fl: "identifier,title,creator",
      rows: "12",
      output: "json",
    });
    const data = await fetchJson(`https://archive.org/advancedsearch.php?${params}`);
    const docs = data.response?.docs || [];
    const items = [];
    const metadata = await Promise.all(docs.map(async doc => {
      const metadataUrl = `https://archive.org/metadata/${encodeURIComponent(doc.identifier)}`;
      try {
        const result = await fetchJson(metadataUrl, { timeoutMs: 4500 });
        const file = (result.files || []).find(f => /\.(mp3|ogg|wav|m4a|flac)$/i.test(f.name) && f.size);
        if (!file) return null;
        return {
          title: doc.title || file.name,
          artist: doc.creator || "Unknown",
          streamUrl: `https://archive.org/download/${encodeURIComponent(doc.identifier)}/${encodeURI(file.name)}`,
          source: "Internet Archive",
          license: "Archive item license",
        };
      } catch {
        return null;
      }
    }));
    return metadata.filter(Boolean);
  }

  async searchWikimedia(query) {
    const params = new URLSearchParams({
      action: "query",
      generator: "search",
      gsrsearch: `filetype:audio ${query}`,
      gsrnamespace: "6",
      gsrlimit: "20",
      prop: "imageinfo",
      iiprop: "url|mime|extmetadata",
      format: "json",
      origin: "*",
    });
    const data = await fetchJson(`https://commons.wikimedia.org/w/api.php?${params}`);
    return Object.values(data.query?.pages || {}).flatMap(page => {
      const info = page.imageinfo?.[0];
      if (!info?.url || !/\.(ogg|oga|mp3|wav|flac)$/i.test(info.url)) return [];
      const license = info.extmetadata?.LicenseShortName?.value || "Wikimedia license metadata";
      return [{
        title: page.title.replace(/^File:/, "").replace(/\.[^.]+$/, ""),
        artist: info.extmetadata?.Artist?.value?.replace(/<[^>]+>/g, "") || "Wikimedia Commons",
        streamUrl: info.url,
        source: "Wikimedia Commons",
        license,
      }];
    });
  }

  async searchCcMixter(query) {
    const params = new URLSearchParams({ f: "json", datasrc: "uploads", search: query, limit: "20" });
    const data = await fetchJson(`https://ccmixter.org/api/query?${params}`);
    return (Array.isArray(data) ? data : []).flatMap(item => {
      const url = item.download_url || item.stream_url || item.files?.[0]?.download_url;
      if (!url) return [];
      return [{
        title: item.upload_name || item.track_name || "Untitled",
        artist: item.user_real_name || item.user_name || "Unknown",
        streamUrl: url,
        source: "ccMixter",
        license: item.license_url || "ccMixter license",
      }];
    });
  }
}

function normalize(value) {
  return String(value || "").toLocaleLowerCase("en").replace(/\s+/g, " ").trim();
}

module.exports = { MultiSourceSearch };
