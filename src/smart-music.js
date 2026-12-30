const crypto = require("crypto");

function normalize(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .toLocaleLowerCase()
    .replace(/أ|إ|آ/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .trim();
}

function editDistance(a, b) {
  const matrix = Array.from({ length: b.length + 1 }, (_, i) => [i]);
  for (let i = 0; i <= a.length; i += 1) matrix[0][i] = i;
  for (let i = 1; i <= b.length; i += 1) {
    for (let j = 1; j <= a.length; j += 1) {
      matrix[i][j] = b[i - 1] === a[j - 1]
        ? matrix[i - 1][j - 1]
        : Math.min(matrix[i - 1][j - 1] + 1, matrix[i][j - 1] + 1, matrix[i - 1][j] + 1);
    }
  }
  return matrix[b.length][a.length];
}

class SmartMusicEngine {
  constructor(search) {
    this.sourceSearch = search;
  }

  trackKey(item) {
    return `${normalize(item.title)}|${normalize(item.artist)}`;
  }

  mergeAlternatives(results) {
    const grouped = new Map();
    for (const item of results) {
      const key = this.trackKey(item);
      if (!grouped.has(key)) {
        grouped.set(key, {
          ...item,
          id: item.id || crypto.randomUUID(),
          alternativeSources: [],
        });
      }
      const track = grouped.get(key);
      if (track.streamUrl !== item.streamUrl) {
        track.alternativeSources.push({
          source: item.source,
          streamUrl: item.streamUrl,
          license: item.license,
          score: item.score,
          streamValidated: item.streamValidated,
        });
      }
    }
    return [...grouped.values()].sort((a, b) => (b.score || 0) - (a.score || 0));
  }

  async search(query, options = {}) {
    const limit = Math.max(1, Math.min(50, options.limit || 10));
    const raw = await this.sourceSearch.search(query, { limit: limit * 3, source: options.source });
    const merged = this.mergeAlternatives(raw).slice(0, limit);
    return merged;
  }

  async searchWithFallback(query, options = {}) {
    const results = await this.search(query, options);
    for (const track of results) {
      const candidates = [
        { streamUrl: track.streamUrl, source: track.source, license: track.license },
        ...track.alternativeSources,
      ];
      for (const candidate of candidates) {
        if (await this.sourceSearch.validateStream(candidate.streamUrl)) {
          return { ...track, streamUrl: candidate.streamUrl, source: candidate.source, license: candidate.license };
        }
      }
    }
    return null;
  }

  closest(query, candidates) {
    const needle = normalize(query);
    return candidates
      .map(candidate => ({
        candidate,
        distance: editDistance(needle, normalize(`${candidate.title} ${candidate.artist}`)),
      }))
      .sort((a, b) => a.distance - b.distance)[0]?.candidate || null;
  }
}

module.exports = { SmartMusicEngine, normalize };
