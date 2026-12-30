require("dotenv").config();

const express = require("express");
const path = require("path");
const crypto = require("crypto");
const { JSONStore } = require("./src/store");
const { MultiSourceSearch } = require("./src/search");
const { ImvuBrowser } = require("./src/imvu-browser");
const { AIChat } = require("./src/ai-chat");
const { SmartMusicEngine } = require("./src/smart-music");
const { DJSystem } = require("./src/dj-system");
const { botTokenMatches, tokenMatches, validateSecurityConfig } = require("./src/security");
const {
  ConversationIntent,
  commandsHelpMessage,
  isCommandsRequest,
  isSearchCommand,
  playQuery,
} = require("./src/conversation");

const app = express();
const PORT = process.env.PORT || 3000;
const roomUrl = process.env.IMVU_ROOM_URL || "https://ar.imvu.com/next/chat/room-315504714-67/";
const DASHBOARD_TOKEN = process.env.DASHBOARD_TOKEN || "";
const BOT_API_TOKEN = process.env.BOT_API_TOKEN || "";
const DASHBOARD_ORIGINS = (process.env.DASHBOARD_ORIGIN || "").split(",").map(origin => origin.trim()).filter(Boolean);

validateSecurityConfig({
  nodeEnv: process.env.NODE_ENV,
  dashboardToken: DASHBOARD_TOKEN,
  dashboardOrigin: DASHBOARD_ORIGINS,
});

app.disable("x-powered-by");
app.use(express.json({ limit: "64kb" }));
app.use(express.static(path.join(__dirname, "public")));

app.use((req, res, next) => {
  const origin = req.get("origin");
  const allowedOrigin = DASHBOARD_ORIGINS.includes(origin);
  if (origin && allowedOrigin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  if (req.method === "OPTIONS") {
    if (origin && !allowedOrigin) return res.sendStatus(403);
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,DELETE,OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization,Content-Type,X-Dashboard-Token,X-Bot-Token");
    return res.sendStatus(204);
  }
  next();
});

app.use("/bot", (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

function authorizedDashboard(req) {
  if (!DASHBOARD_TOKEN) return true;
  const authorization = req.get("authorization") || "";
  const supplied = authorization.startsWith("Bearer ")
    ? authorization.slice(7)
    : req.get("x-dashboard-token") || "";
  return tokenMatches(supplied, DASHBOARD_TOKEN);
}

function authorizedBot(req) {
  return botTokenMatches(req.get("x-bot-token") || "", BOT_API_TOKEN);
}

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

app.use("/bot", (req, res, next) => {
  if (req.path === "/dashboard" || req.path === "/status" || req.path === "/search") {
    if (authorizedDashboard(req)) return next();
  } else if (authorizedDashboard(req) || authorizedBot(req)) {
    return next();
  }
  res.status(401).json({ error: "Unauthorized" });
});

const store = new JSONStore(process.env.DATA_FILE || "./data/state.json");
const search = new MultiSourceSearch(store);
const smartMusic = new SmartMusicEngine(search);
const aiChat = new AIChat(store);
const djSystem = new DJSystem(store);
const conversation = new ConversationIntent(store);
const browser = new ImvuBrowser({
  roomUrl,
  sessionDir: process.env.IMVU_SESSION_DIR || "./data/imvu-session",
  headless: process.env.IMVU_HEADLESS !== "false",
});

let botState = store.read("bot", {
  running: false,
  connected: false,
  inRoom: false,
  currentSong: null,
  queue: [],
  paused: false,
  isPlaying: false,
  startedAt: null,
  uptimeStartedAt: null,
  reconnectCount: 0,
});
botState.queue = Array.isArray(botState.queue) ? botState.queue : [];
botState.running = false;
botState.isPlaying = false;
botState.paused = false;
botState.inRoom = false;
botState.connected = false;

const userSearches = new Map();
const recentlySent = new Map();
const seenChatIds = new Set(store.read("seenChat", []));
const adminIds = new Set((process.env.IMVU_ADMIN_IDS || "").split(",").map(s => s.trim()).filter(Boolean));
const ownerIds = new Set((process.env.IMVU_OWNER_IDS || "").split(",").map(s => s.trim()).filter(Boolean));
const moderatorIds = new Set((process.env.IMVU_MODERATOR_IDS || "").split(",").map(s => s.trim()).filter(Boolean));
let playbackOperation = Promise.resolve();
let reconnectTimer = null;
let chatTimer = null;
let playbackTimer = null;
let shuttingDown = false;

function saveState() {
  return store.write("bot", botState);
}

function record(type, entry) {
  const logs = store.read(type, []);
  logs.unshift({ id: crypto.randomUUID(), createdAt: new Date().toISOString(), ...entry });
  store.write(type, logs.slice(0, type === "errors" ? 500 : 2000));
}

function roleFor(userId) {
  if (ownerIds.has(String(userId))) return "owner";
  if (adminIds.has(String(userId))) return "admin";
  if (moderatorIds.has(String(userId))) return "moderator";
  return "user";
}

function normalizeText(value) {
  return String(value || "").normalize("NFKC").trim();
}

function dedupeChat(key) {
  const now = Date.now();
  const last = recentlySent.get(key) || 0;
  if (now - last < 3000) return false;
  recentlySent.set(key, now);
  return true;
}

async function reply(text, roomText) {
  // Browser sending is the only authorized delivery route.
  if (browser.ready) await browser.sendChat(roomText || text);
  record("chatReplies", { text });
}

function parseLimit(text, fallback = 10) {
  const match = text.match(/(?:--limit|-n)\s+(\d+)/i);
  return Math.max(1, Math.min(50, match ? Number(match[1]) : fallback));
}

function searchSourceFromText(text) {
  const match = text.match(/(?:--source|--مصدر)\s+([^\s]+)/i);
  return match ? match[1] : null;
}

function stripSearchFlags(text) {
  return text
    .replace(/(?:--limit|-n)\s+\d+/gi, "")
    .replace(/(?:--source|--مصدر)\s+[^\s]+/gi, "")
    .replace(/^(?:!بحث|!search)\s*/i, "")
    .trim();
}

async function handleCommand({ command, user = "زائر", userId = "anonymous", roleOverride = null }) {
  const text = normalizeText(command);
  if (!text) return { ok: false, message: "الأمر فارغ" };

  const lower = text.toLowerCase();
  const role = roleOverride || roleFor(userId);
  record("requests", { user, userId, command: text });

  if (isCommandsRequest(text)) {
    return replyDedup(`commands:${userId}`, commandsHelpMessage(role));
  }

  if (/^!وضع(?:\s+)?(party|chill|romantic|sad|arabic|english|random|حفلة|هادئ|رومانسي|حزين|عربي|اجنبي|عشوائي)?$/i.test(lower) ||
      /^!(mode)\s+\w+/i.test(lower)) {
    if (!["owner", "admin", "moderator"].includes(role)) {
      return replyDedup(`permission:${userId}`, "تغيير وضع DJ مخصص للإدارة.");
    }
    const mode = conversation.mode(text);
    const match = text.match(/(?:!وضع|!mode)\s+(\S+)/i);
    const requested = match ? match[1].toLowerCase() : mode;
    const aliases = {
      حفلة: "party", هادئ: "chill", رومانسي: "romantic", حزين: "sad",
      عربي: "arabic", اجنبي: "english", عشوائي: "random",
    };
    const set = djSystem.setMode(aliases[requested] || requested);
    if (!set) return replyDedup("dj-mode-invalid", "الأوضاع المتاحة: party, chill, romantic, sad, arabic, english, random.");
    return replyDedup(`dj-mode:${set.label}`, `🎚️ تم تفعيل وضع DJ: ${set.label}.`);
  }

  if (/^(!تصويت|!vote)(?:\s+\d+)?$/i.test(lower)) {
    if (!/^(!تصويت|!vote)\s+\d+$/.test(lower) || djSystem.status().vote) {
      const number = text.match(/\d+/);
      if (number) {
        const result = djSystem.voteFor(userId, Number(number[0]));
        return replyDedup(`vote:${userId}:${number[0]}`, result.ok ? "تم تسجيل صوتك بنجاح." : result.message);
      }
    }
    return replyDedup(`vote-status:${userId}`, djSystem.status().vote
      ? `التصويت مفتوح: ${djSystem.status().vote.options.map(o => `${o.number}. ${o.item.title}`).join(" | ")}`
      : "لا يوجد تصويت نشط حاليًا.");
  }

  if (/^(!تصويت\s+ابدأ|!vote\s+start)$/i.test(lower)) {
    if (!["owner", "admin", "moderator"].includes(role)) {
      return replyDedup(`permission:${userId}`, "بدء التصويت مخصص للإدارة.");
    }
    const found = await smartMusic.search(djSystem.modeQuery(), { limit: 4 });
    if (!found.length) return replyDedup("vote-empty", "تعذر جمع خيارات التصويت.");
    djSystem.startVote({ results: found });
    const options = djSystem.status().vote.options;
    return replyDedup("vote-start", `🎵 اختروا الأغنية التالية:\n${options.map(o => `${o.number}. ${o.item.title} – ${o.item.artist}`).join("\n")}`);
  }

  if (/^(!فعاليات|!events)$/i.test(lower)) {
    const events = djSystem.status().events;
    return replyDedup("events", events.length
      ? `الفعاليات:\n${events.map((event, i) => `${i + 1}. ${event.name}`).join("\n")}`
      : "لا توجد فعاليات نشطة حاليًا.");
  }

  if (/^!فعالية\s+/i.test(lower)) {
    if (!["owner", "admin", "moderator"].includes(role)) {
      return replyDedup(`permission:${userId}`, "إدارة الفعاليات مخصصة للإدارة.");
    }
    const name = text.replace(/^!فعالية\s+/i, "").trim();
    const event = djSystem.startEvent(name);
    return replyDedup(`event:${event.id}`, `🎉 بدأت فعالية: ${event.name}`);
  }

  if (/^(مرحبا|مرحباًا|سلام|اهلا|أهلا|hi|hello)/i.test(lower)) {
    return replyDedup("welcome", "أهلًا وسهلًا! 🎵 أنا بوت الموسيقى، جاهز لتشغيل طلباتكم.");
  }

  const naturalSelection = conversation.selection(text, userId);
  if (naturalSelection) return enqueueResult(naturalSelection, user, userId);

  const naturalPlay = conversation.naturalPlay(text);
  if (naturalPlay) {
    const found = await smartMusic.search(naturalPlay, { limit: 5 });
    if (!found.length) return replyDedup(`natural-notfound:${userId}`, "لم أجد أغنية مطابقة، جرّب اسمًا أو فنانًا أكثر تحديدًا.");
    conversation.rememberSearch(userId, found);
    if (found.length === 1) return enqueueResult(found[0], user, userId);
    const line = found.slice(0, 4).map((item, i) => `${i + 1}. ${item.title} – ${item.artist}`).join("\n");
    return replyDedup(`natural-options:${userId}:${naturalPlay}`, `🎵 هل تقصد أحد هذه الأغاني؟\n${line}\nأرسل رقم الاختيار أو الثانية مثلاً.`);
  }

  const moodQuery = conversation.moodSearch(text);
  if (moodQuery) {
    const found = await smartMusic.search(moodQuery, { limit: 4 });
    if (!found.length) return replyDedup(`mood-empty:${userId}`, "لا توجد أغاني مناسبة الآن.");
    conversation.rememberSearch(userId, found);
    const line = found.map((item, i) => `${i + 1}. ${item.title} – ${item.artist}`).join("\n");
    return replyDedup(`mood-options:${userId}`, `🎧 اختر الأجواء المناسبة لك:\n${line}`);
  }

  if (/^(!مصادر|!sources)$/.test(lower)) {
    const sources = search.listSources();
    return replyDedup("sources", `المصادر المتاحة: ${sources.map(s => `${s.name}${s.enabled ? "" : " (معطّل)"}`).join("، ")}`);
  }

  if (/^(!ذكاء|!ai)(?:\s+(تشغيل|ايقاف|on|off))?$/.test(lower)) {
    if (role !== "owner") return replyDedup(`permission:${userId}`, "إدارة وضع الذكاء مخصصة للمالك.");
    const match = text.match(/(تشغيل|ايقاف|on|off)$/i);
    if (match) aiChat.setEnabled(/^(تشغيل|on)$/i.test(match[1]));
    const status = aiChat.status();
    return replyDedup(`ai:${status.enabled}`, status.enabled
      ? `الرد الذكي مفعّل باستخدام ${status.model}.`
      : "الرد الذكي متوقف.");
  }

  if (/^!مصدر\s+/i.test(lower)) {
    if (role !== "owner") return replyDedup(`permission:${userId}`, "عذرًا، تغيير المصدر مخصص للمالك.");
    const name = text.replace(/^!مصدر\s+/i, "").trim();
    const result = search.setSource(name);
    return replyDedup(`source:${name}`, result.enabled ? `تم تفعيل مصدر ${result.name}.` : "لم يتم العثور على هذا المصدر.");
  }

  if (/^(!نتائج|!results)(?:\s+(\d+))?/.test(lower)) {
    const match = text.match(/(\d+)/);
    if (!match) return replyDedup(`results:${userId}`, "استخدم !نتائج 20 لتعيين عدد النتائج.");
    const limit = Math.max(1, Math.min(50, Number(match[1])));
    const settings = store.read("settings", {});
    settings.defaultResultLimit = limit;
    store.write("settings", settings);
    return replyDedup(`results:${userId}`, `سيتم عرض حتى ${limit} نتيجة.`);
  }

  if (isSearchCommand(text)) {
    const limit = parseLimit(text);
    const source = searchSourceFromText(text);
    const query = stripSearchFlags(text);
    if (!query) return replyDedup(`empty-search:${userId}`, "اكتب اسم الأغنية أو الفنان بعد الأمر.");

    replyDedup(`searching:${userId}`, "🔎 جاري البحث في المصادر الموسيقية...");
    const found = await smartMusic.search(query, { limit, source });
    if (!found.length) return replyDedup(`notfound:${query}:${userId}`, "لم أجد نتائج جاهزة للبث. جرّب اسمًا أو فنّانًا آخرًا.");

    userSearches.set(String(userId), {
      expiresAt: Date.now() + 10 * 60 * 1000,
      results: found,
    });
    conversation.rememberSearch(userId, found);
    record("searches", { user, userId, query, source, count: found.length });
    const lines = found.slice(0, limit).map((item, i) =>
      `${i + 1}. ${item.title} – ${item.artist || "فنان غير محدد"} – ${item.source}`
    );
    return replyDedup(`results:${query}:${userId}`, `🎵 وجدت ${found.length} نتيجة. اختر رقمها:\n${lines.join("\n")}`);
  }

  if (/^(?:رقم\s*)?\d+$/.test(text)) {
    const session = userSearches.get(String(userId));
    if (!session || session.expiresAt < Date.now()) {
      return replyDedup(`stale:${userId}`, "انتهت صلاحية نتائج البحث. ابحث مرة أخرى.");
    }
    const index = Number(text.replace(/رقم\s*/i, "")) - 1;
    const result = session.results[index];
    if (!result) return replyDedup(`bad-index:${userId}`, "رقم غير موجود في نتائج بحثك.");
    replyDedup(`selecting:${userId}:${result.id}`, `تم اختيار ${result.title}، أجرب تشغيلها الآن...`);
    return enqueueResult(result, user, userId);
  }

  const playRequest = playQuery(text);
  if (playRequest !== null) {
    const query = playRequest;
    if (!query) return replyDedup(`play-empty:${userId}`, "استخدم !تشغيل اسم الأغنية.");
    const found = await smartMusic.search(query, { limit: 5 });
    if (!found.length) return replyDedup(`play-notfound:${userId}`, "لم أجد أغنية قابلة للبث لهذا الطلب.");
    return enqueueResult(found[0], user, userId);
  }

  if (/^!طلب\s+/i.test(text)) {
    const query = text.replace(/^!طلب\s+/i, "").trim();
    if (!query) return replyDedup("request-empty", "استخدم !طلب اسم الأغنية أو الفنان.");
    const found = await smartMusic.search(query, { limit: 5 });
    if (!found.length) return replyDedup("request-notfound", "تعذر العثور على أغنية مطابقة للطلب.");
    conversation.rememberSearch(userId, found);
    if (found.length > 1) {
      const line = found.map((item, i) => `${i + 1}. ${item.title} – ${item.artist}`).join("\n");
      return replyDedup(`request-options:${userId}`, `🎵 هذه النتائج، اختر رقمها:\n${line}`);
    }
    return enqueueResult(found[0], user, userId);
  }

  if (/^(!طلباتي|!myrequests)$/i.test(lower)) {
    const mine = botState.queue.filter(item => String(item.requestedById) === String(userId));
    return replyDedup(`my-requests:${userId}`, mine.length
      ? `طلباتك:\n${mine.map((item, i) => `${i + 1}. ${item.title} – ${item.artist}`).join("\n")}`
      : "لا توجد لديك أغاني في قائمة الانتظار.");
  }

  if (/^(!دوري|!position)$/i.test(lower)) {
    const positions = botState.queue
      .map((item, i) => String(item.requestedById) === String(userId) ? i + 1 : null)
      .filter(Boolean);
    return replyDedup(`position:${userId}`, positions.length
      ? `أقرب طلب لك هو رقم ${positions[0]} في القائمة.`
      : "ليس لديك طلب قائم حاليًا.");
  }

  if (/^(!إلغاء\s+طلبي|!cancel\s+my\s+request)$/i.test(lower)) {
    const before = botState.queue.length;
    botState.queue = botState.queue.filter(item => String(item.requestedById) !== String(userId));
    saveState();
    return replyDedup(`cancel-request:${userId}`, botState.queue.length === before
      ? "لا يوجد طلب قابل للإلغاء."
      : "تم إلغاء طلباتك من قائمة الانتظار.");
  }

  if (/^(!الأكثر\s+طلبا|!الأكثر\s+طلبًا|!top)$/i.test(lower)) {
    const counts = new Map();
    for (const item of store.read("history", [])) {
      const key = `${normalizeText(item.title)}|${normalizeText(item.artist)}`;
      counts.set(key, { title: item.title, artist: item.artist, count: (counts.get(key)?.count || 0) + 1 });
    }
    const top = [...counts.values()].sort((a, b) => b.count - a.count).slice(0, 10);
    return replyDedup("top", top.length
      ? `🏆 Top 10:\n${top.map((item, i) => `${i + 1}. ${item.title} – ${item.artist} (${item.count})`).join("\n")}`
      : "لا توجد إحصاءات تشغيل بعد.");
  }

  if (/^(!قائمة|!طابور|!queue)/i.test(lower)) {
    if (!botState.queue.length) return replyDedup("queue-empty", "قائمة الانتظار فارغة.");
    const lines = botState.queue.map((item, i) => `${i + 1}. ${item.title} – ${item.artist || "غير محدد"} (طلبها ${item.requestedBy})`);
    return replyDedup("queue", `قائمة الانتظار:\n${lines.join("\n")}`);
  }

  if (/^(!عشوائي|!random)$/i.test(lower)) {
    const history = store.read("history", []);
    const candidates = history.filter(item => item.streamUrl);
    if (!candidates.length) {
      const found = await search.search(["music", "song", "موسيقى"][Math.floor(Math.random() * 3)], { limit: 20 });
      if (!found.length) return replyDedup("random-empty", "تعذر العثور على أغنية عشوائية.");
      const choice = found[Math.floor(Math.random() * found.length)];
      return enqueueResult(choice, user, userId);
    }
    const available = candidates.slice(-100);
    const choice = available[Math.floor(Math.random() * available.length)];
    return enqueueResult(choice, user, userId);
  }

  if (/^(!الأغنية|!current)/i.test(lower)) {
    return replyDedup("current", botState.currentSong
      ? `الأغنية الحالية: ${botState.currentSong.title} – ${botState.currentSong.artist || "غير محدد"}`
      : "لا توجد أغنية شغّالة حاليًا.");
  }

  if (/^!إلغاء$/.test(text)) {
    userSearches.delete(String(userId));
    return replyDedup(`cancel:${userId}`, "تم إلغاء عملية الاختيار الأخيرة.");
  }

  if (/^(!التالي|!skip)$/i.test(lower)) {
    if (!["owner", "admin"].includes(role)) return replyDedup(`permission:${userId}`, "تخطي الأغنية مخصص للمشرفين.");
    await skipTrack();
    return replyDedup("skipped", "تم تخطي الأغنية.");
  }

  if (/^(!إيقاف|!stop)$/i.test(lower)) {
    if (!["owner", "admin"].includes(role)) return replyDedup(`permission:${userId}`, "الإيقاف مخصص للمشرفين.");
    await stopTrack();
    return replyDedup("stopped", "تم إيقاف التشغيل.");
  }

  if (/^(!استئناف|!resume)$/i.test(lower)) {
    if (!["owner", "admin"].includes(role)) return replyDedup(`permission:${userId}`, "الاستئناف مخصص للمشرفين.");
    await resumeTrack();
    return replyDedup("resumed", "تم استئناف التشغيل.");
  }

  if (/^(!مسح\s+القائمة|!clear)$/i.test(lower)) {
    if (!["owner", "admin"].includes(role)) return replyDedup(`permission:${userId}`, "مسح القائمة مخصص للمشرفين.");
    botState.queue = [];
    saveState();
    return replyDedup("cleared", "تم مسح قائمة الانتظار.");
  }

  if (/^!حذف\s+\d+$/.test(lower)) {
    if (!["owner", "admin"].includes(role)) return replyDedup(`permission:${userId}`, "حذف أغنية مخصص للمشرفين.");
    const index = Number(text.match(/\d+/)[0]) - 1;
    if (!botState.queue[index]) return replyDedup(`delete-index:${userId}`, "رقم غير موجود في قائمة الانتظار.");
    botState.queue.splice(index, 1);
    saveState();
    return replyDedup("deleted", "تم حذف الأغنية من القائمة.");
  }

  if (/^(!حالة|!status)/i.test(lower)) {
    const status = browser.ready ? (botState.inRoom ? "متصل وفي الغرفة" : "متصل لكنه خارج الغرفة") : "غير متصل";
    return replyDedup("status", `حالة البوت: ${status}. في القائمة: ${botState.queue.length} أغنية.`);
  }

  try {
    const aiReply = await aiChat.reply({ message: text, user, userId });
    if (aiReply) return replyDedup(`ai:${userId}:${text.slice(0, 80)}`, aiReply);
  } catch (error) {
    record("errors", { source: "ai.chat", message: error.message });
  }
  return replyDedup(`unknown:${lower}:${userId}`, "أمر غير معروف. اكتب !مساعدة لعرض الأوامر.");
}

function replyDedup(key, text) {
  if (!dedupeChat(key)) return { ok: true, message: text, suppressed: true };
  if (browser.ready) browser.sendChat(text).catch(error => record("errors", { source: "chat", message: error.message }));
  record("chatReplies", { text });
  return { ok: true, message: text };
}

async function enqueueResult(result, user, userId) {
  const duplicateInQueue = botState.queue.some(item =>
    normalizeText(item.title).toLowerCase() === normalizeText(result.title).toLowerCase() &&
    normalizeText(item.artist).toLowerCase() === normalizeText(result.artist).toLowerCase()
  );
  const duplicateInCurrent = botState.currentSong &&
    normalizeText(botState.currentSong.title).toLowerCase() === normalizeText(result.title).toLowerCase() &&
    normalizeText(botState.currentSong.artist).toLowerCase() === normalizeText(result.artist).toLowerCase();
  if (duplicateInQueue || duplicateInCurrent) {
    return replyDedup(`duplicate:${normalizeText(result.title)}:${userId}`, "هذه الأغنية موجودة بالفعل في التشغيل أو قائمة الانتظار.");
  }
  if (!["dashboard", "anonymous"].includes(String(userId))) {
    const requestLimit = Math.max(1, Number(process.env.USER_REQUEST_LIMIT) || 5);
    const activeForUser = botState.queue.filter(item => String(item.requestedById) === String(userId)).length +
      (botState.currentSong && String(botState.currentSong.requestedById) === String(userId) ? 1 : 0);
    if (activeForUser >= requestLimit) {
      return replyDedup(`request-limit:${userId}`, `وصلت للحد المسموح: ${requestLimit} أغاني نشطة.`);
    }
  }
  const item = {
    id: crypto.randomUUID(),
    title: result.title,
    artist: result.artist,
    source: result.source,
    streamUrl: result.streamUrl,
    license: result.license,
    requestedBy: user,
    requestedById: userId,
    createdAt: new Date().toISOString(),
  };
  const preferences = store.read("preferences", {});
  const artistKey = normalizeText(item.artist).toLowerCase() || "unknown";
  preferences.artists = preferences.artists || {};
  preferences.artists[artistKey] = (preferences.artists[artistKey] || 0) + 1;
  preferences.users = preferences.users || {};
  preferences.users[String(userId)] = {
    name: user,
    lastRequest: item.title,
    artist: item.artist,
    updatedAt: item.createdAt,
  };
  store.write("preferences", preferences);
  if (!botState.currentSong && !botState.isPlaying) {
    const success = await loadTrack(item);
    if (!success) {
      record("errors", { source: "enqueue", message: "فشل تشغيل الطلب", streamUrl: item.streamUrl });
      return replyDedup(
        `play-failed:${item.id}`,
        "تعذر تشغيل الأغنية. تأكد من فتح لوحة الراديو وظهور حقل رابط المحطة وزر LOAD."
      );
    }
  } else {
    botState.queue.push(item);
  }
  saveState();
  record("historyRequests", item);
  const position = botState.queue.findIndex(q => q.id === item.id);
  return replyDedup(`added:${item.id}`, position >= 0
    ? `🎶 تم الاختيار وإضافته إلى قائمة الانتظار في الترتيب ${position + 1}.`
    : `🎶 تم تحميل الأغنية الحالية: ${item.title} – ${item.artist || "غير محدد"}.`);
}

async function loadTrack(item) {
  if (!item) return false;
  if (browser.ready && !browser.hasLivePage()) {
    browser.ready = false;
    browser.inRoom = false;
    botState.connected = false;
    botState.inRoom = false;
    saveState();
  }
  if (!browser.ready || !browser.inRoom) {
    record("errors", { source: "radio.load", message: "IMVU browser is not logged in and in-room" });
    return false;
  }
  const candidates = [item];
  let loaded = null;
  let radioLoadError = null;
  const tryCandidate = async candidate => {
    if (!candidate.streamValidated && !(await search.validateStream(candidate.streamUrl))) return false;
    if (browser.ready) {
      try {
        if (!(await browser.loadRadio(candidate.streamUrl))) return false;
      } catch (error) {
        record("errors", { source: "radio.load", message: error.message, streamUrl: candidate.streamUrl });
        radioLoadError = error;
        return false;
      }
    }
    loaded = candidate;
    return true;
  };

  const directLoaded = await tryCandidate(item);
  if (!directLoaded && !radioLoadError && item.title) {
    try {
      const alternatives = await smartMusic.search(`${item.title} ${item.artist || ""}`, { limit: 8 });
      for (const alt of alternatives) {
        if (alt.streamUrl !== item.streamUrl && !candidates.some(candidate => candidate.streamUrl === alt.streamUrl)) {
          candidates.push({ ...item, ...alt, id: item.id, requestedBy: item.requestedBy, requestedById: item.requestedById });
        }
        for (const alternative of alt.alternativeSources || []) {
          if (!candidates.some(candidate => candidate.streamUrl === alternative.streamUrl)) {
            candidates.push({
              ...item,
              ...alt,
              streamUrl: alternative.streamUrl,
              source: alternative.source,
              license: alternative.license,
              streamValidated: alternative.streamValidated,
              id: item.id,
              requestedBy: item.requestedBy,
              requestedById: item.requestedById,
            });
          }
        }
      }
      for (const candidate of candidates.slice(1)) {
        if (await tryCandidate(candidate)) break;
        if (radioLoadError) break;
      }
    } catch (error) {
      record("errors", { source: "fallback.search", message: error.message });
    }
  }
  if (!loaded) return false;
  item = loaded;
  item.streamValidated = true;
  botState.currentSong = item;
  botState.isPlaying = true;
  botState.paused = false;
  botState.currentSong.startedAt = new Date().toISOString();
  botState.currentSong.expectedDuration = Number(item.duration) || null;
  saveState();
  replyDedup(`now:${item.id}`, `▶️ الآن يشغّل: ${item.title} – ${item.artist || "غير محدد"} (طلبها ${item.requestedBy})`);
  record("history", item);
  return true;
}

async function skipTrack() {
  if (playbackOperation && playbackOperation.then) {
    await playbackOperation.catch(() => {});
  }
  botState.currentSong = null;
  botState.isPlaying = false;
  botState.paused = false;
  saveState();
  const next = botState.queue.shift();
  if (next) {
    await loadTrack(next);
  } else {
    if (browser.ready) await browser.stopRadio();
  }
  saveState();
}

async function stopTrack() {
  botState.paused = true;
  botState.isPlaying = false;
  if (browser.ready) await browser.pauseRadio();
  saveState();
}

async function resumeTrack() {
  botState.paused = false;
  botState.isPlaying = !!botState.currentSong;
  if (browser.ready) await browser.resumeRadio();
  saveState();
}

app.get("/", (req, res) => res.sendFile(path.join(__dirname, "public", "dashboard.html")));
app.get("/health", (req, res) => res.json({ status: "ok", uptime: process.uptime(), bot: botState.running }));
app.get("/bot/status", (req, res) => res.json({
  ...botState,
  browser: browser.status(),
  ai: aiChat.status(),
  dj: djSystem.status(),
}));
app.get("/bot/dashboard", (req, res) => res.json({
  bot: { ...botState, browser: browser.status(), ai: aiChat.status(), dj: djSystem.status() },
  queue: botState.queue,
  sources: search.listSources(),
  searches: store.read("searches", []).slice(0, 100),
  requests: store.read("requests", []).slice(0, 100),
  history: store.read("history", []).slice(0, 100),
  errors: store.read("errors", []).slice(0, 100),
}));

app.post("/bot/command", asyncRoute(async (req, res) => {
  try {
    const roleOverride = authorizedDashboard(req) && DASHBOARD_TOKEN ? "owner" : "user";
    const result = await handleCommand({ ...req.body, roleOverride });
    res.json(result);
  } catch (error) {
    record("errors", { source: "command", message: error.message });
    res.status(500).json({ ok: false, message: "حدث خطأ داخلي." });
  }
}));

app.get("/bot/queue", (req, res) => res.json({ queue: botState.queue, currentSong: botState.currentSong }));
app.post("/bot/queue", asyncRoute(async (req, res) => {
  const { title, artist, streamUrl, source = "API", requestedBy = "لوحة التحكم", requestedById = "dashboard" } = req.body;
  if (!title || !streamUrl) return res.status(400).json({ error: "title and streamUrl are required" });
  const result = await enqueueResult({ title, artist, streamUrl, source, license: "غير محدد" }, requestedBy, requestedById);
  res.json(result);
}));
app.post("/bot/start", asyncRoute(async (req, res) => {
  try {
    await browser.start();
    botState.running = true;
    botState.startedAt = botState.startedAt || new Date().toISOString();
    botState.uptimeStartedAt = botState.uptimeStartedAt || new Date().toISOString();
    botState.connected = browser.status().ready;
    botState.inRoom = browser.status().inRoom;
    saveState();
    if (botState.currentSong && !botState.isPlaying) {
      await loadTrack(botState.currentSong);
    }
    res.json({
      success: true,
      message: botState.connected
        ? "Connected to IMVU."
        : "Chromium is open. Log in to IMVU and enter the room; the bot will connect automatically.",
      state: botState,
    });
  } catch (error) {
    record("errors", { source: "browser.start", message: error.message });
    res.status(503).json({ success: false, message: error.message });
  }
}));
app.post("/bot/stop", asyncRoute(async (req, res) => {
  await browser.stop();
  botState.running = false;
  botState.connected = false;
  botState.inRoom = false;
  saveState();
  res.json({ success: true, state: botState });
}));
app.post("/bot/pause", asyncRoute(async (_req, res) => { await stopTrack(); res.json(botState); }));
app.post("/bot/resume", asyncRoute(async (_req, res) => { await resumeTrack(); res.json(botState); }));
app.post("/bot/skip", asyncRoute(async (_req, res) => { await skipTrack(); res.json(botState); }));
app.post("/bot/clear", (req, res) => { botState.queue = []; saveState(); res.json(botState); });
app.post("/bot/dj/mode", (req, res) => {
  const mode = djSystem.setMode(req.body.mode);
  res.json({ success: Boolean(mode), mode: djSystem.status() });
});
app.post("/bot/vote/start", asyncRoute(async (req, res) => {
  const found = await smartMusic.search(req.body.query || djSystem.modeQuery(), { limit: 4 });
  if (!found.length) return res.status(404).json({ error: "No vote options found" });
  djSystem.startVote({ title: req.body.title, results: found });
  res.json(djSystem.status().vote);
}));
app.post("/bot/vote/finish", asyncRoute(async (req, res) => {
  const winner = djSystem.finishVote();
  if (!winner) return res.status(404).json({ error: "No active vote" });
  const result = await enqueueResult(winner, "لوحة التصويت", "dashboard-vote");
  res.json({ winner, result });
}));
app.post("/bot/vote/:number", (req, res) => {
  const result = djSystem.voteFor(req.body.userId || "dashboard", Number(req.params.number));
  res.status(result.ok ? 200 : 400).json(result);
});
app.post("/bot/events", (req, res) => {
  const name = String(req.body.name || "").trim();
  if (!name) return res.status(400).json({ error: "name is required" });
  const event = djSystem.startEvent(name, Number(req.body.durationMinutes) || 30);
  res.json(event);
});
app.get("/bot/analytics", (req, res) => {
  const history = store.read("history", []);
  const requests = store.read("requests", []);
  const songs = new Map();
  const users = new Map();
  for (const item of history) {
    const key = `${normalizeText(item.title)}|${normalizeText(item.artist)}`;
    songs.set(key, { title: item.title, artist: item.artist, plays: (songs.get(key)?.plays || 0) + 1 });
  }
  for (const item of requests) {
    users.set(String(item.userId), { user: item.user, requests: (users.get(String(item.userId))?.requests || 0) + 1 });
  }
  res.json({
    topSongs: [...songs.values()].sort((a, b) => b.plays - a.plays).slice(0, 10),
    topUsers: [...users.values()].sort((a, b) => b.requests - a.requests).slice(0, 10),
    preferences: store.read("preferences", {}),
    dj: djSystem.status(),
  });
});
app.delete("/bot/queue/:id", (req, res) => {
  const before = botState.queue.length;
  botState.queue = botState.queue.filter(item => item.id !== req.params.id);
  saveState();
  res.json({ success: botState.queue.length !== before, queue: botState.queue });
});

app.get("/bot/search", asyncRoute(async (req, res) => {
  try {
    const query = String(req.query.q || "").trim();
    if (!query) return res.status(400).json({ error: "q is required" });
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 10));
    const results = await smartMusic.search(query, { limit, source: req.query.source });
    res.json({ results });
  } catch (error) {
    record("errors", { source: "search", message: error.message });
    res.status(502).json({ error: "Search failed" });
  }
}));

async function watchChat() {
  if (!browser.ready) return;
  try {
    const messages = await browser.readChat();
    for (const message of messages) {
      const ownName = process.env.BOT_NAME || "DJ Bot";
      const ownUserId = String(process.env.IMVU_BOT_USER_ID || "").trim();
      if (
        message.isOwn ||
        String(message.user || "").toLowerCase() === ownName.toLowerCase() ||
        (ownUserId && String(message.userId || "") === ownUserId)
      ) continue;
      const id = `${message.userId || message.user}:${message.text}:${message.time || ""}`;
      if (seenChatIds.has(id)) continue;
      seenChatIds.add(id);
      if (seenChatIds.size > 500) {
        const oldest = seenChatIds.values().next().value;
        seenChatIds.delete(oldest);
      }
      store.write("seenChat", [...seenChatIds]);
      await handleCommand({ command: message.text, user: message.user, userId: message.userId });
    }
  } catch (error) {
    record("errors", { source: "chat.watch", message: error.message });
  }
}

chatTimer = setInterval(watchChat, 2500).unref();

async function advanceEndedTrack(status) {
  if (!botState.currentSong || botState.paused || !botState.running) return;
  const ended = status?.ended;
  const startedAt = Date.parse(botState.currentSong.startedAt || botState.currentSong.createdAt);
  const durationMs = botState.currentSong.expectedDuration
    ? botState.currentSong.expectedDuration * 1000
    : 15 * 60 * 1000;
  const fallbackEnded = Number.isFinite(startedAt) && Date.now() - startedAt >= durationMs;
  if (!ended && !fallbackEnded) return;

  playbackOperation = playbackOperation.then(async () => {
    // The next operation is serialized: never start a second song while one is loading.
    const next = botState.queue.shift();
    botState.currentSong = null;
    botState.isPlaying = false;
    saveState();
    if (next) {
      let success = await loadTrack(next);
      while (!success && botState.queue.length) {
        success = await loadTrack(botState.queue.shift());
      }
      if (!success) record("errors", { source: "queue", message: "No playable fallback remained in the queue" });
    } else if (browser.ready) {
      await browser.stopRadio().catch(() => {});
    }
  }).catch(error => record("errors", { source: "playback.monitor", message: error.message }));
  await playbackOperation;
}

playbackTimer = setInterval(async () => {
  if (!botState.running || !browser.ready) return;
  try {
    await browser.checkSession();
    botState.connected = browser.status().ready;
    botState.inRoom = browser.status().inRoom;
    if (!botState.inRoom) return;
    const status = await browser.playbackStatus();
    await advanceEndedTrack(status);
  } catch (error) {
    record("errors", { source: "playback.monitor", message: error.message });
  }
}, 3000).unref();

let reconnectInProgress = false;
reconnectTimer = setInterval(async () => {
  if (!botState.running || shuttingDown || reconnectInProgress) return;
  reconnectInProgress = true;
  try {
    if (!browser.ready || !browser.inRoom) {
      if (browser.hasLivePage()) {
        await browser.checkSession();
      } else {
        await browser.reconnect();
      }
      botState.connected = browser.status().ready;
      botState.inRoom = browser.status().inRoom;
      botState.reconnectCount = browser.status().reconnectCount;
      if (botState.inRoom && botState.currentSong && botState.isPlaying) {
        await loadTrack(botState.currentSong);
      }
      saveState();
    }
  } catch (error) {
    record("errors", { source: "browser.reconnect", message: error.message });
  } finally {
    reconnectInProgress = false;
  }
}, 15000).unref();

async function gracefulShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}; shutting down`);
  if (chatTimer) clearInterval(chatTimer);
  if (playbackTimer) clearInterval(playbackTimer);
  if (reconnectTimer) clearInterval(reconnectTimer);
  botState.running = false;
  await saveState();
  await browser.stop();
  process.exit(0);
}

process.once("SIGINT", () => gracefulShutdown("SIGINT"));
process.once("SIGTERM", () => gracefulShutdown("SIGTERM"));

app.use((error, _req, res, _next) => {
  record("errors", { source: "http", message: error.message });
  if (res.headersSent) return;
  const status = error.status === 413 ? 413 : error instanceof SyntaxError ? 400 : 500;
  res.status(status).json({ error: status === 400 ? "Invalid JSON body" : status === 413 ? "Request body too large" : "Internal server error" });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`IMVU Smart Music Bot listening on port ${PORT}`);
});
