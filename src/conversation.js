function normalizeCommandText(value) {
  return String(value || "")
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/[٠-٩۰-۹]/g, digit => String(digit.charCodeAt(0) >= 0x06f0
      ? digit.charCodeAt(0) - 0x06f0
      : digit.charCodeAt(0) - 0x0660));
}

function isCommandsRequest(text) {
  const normalized = normalizeCommandText(text);
  return /^!?اوامر$/.test(normalized) ||
    /^!?مساعدة$/.test(normalized) ||
    /^!help$/.test(normalized) ||
    /^!commands$/.test(normalized);
}

function isSearchCommand(text) {
  return /^(?:!بحث|!search)(?=\s|$)/i.test(normalizeCommandText(text));
}

function playQuery(text) {
  const match = String(text || "").normalize("NFKC").match(/^!(?:تشغيل|play)(?:\s+|$)(.*)$/i);
  return match ? match[1].trim() : null;
}

function commandsHelpMessage(role) {
  const commands = [
    "🎵 الأوامر:",
    "!بحث <أغنية/فنان>، !تشغيل <اسم> أو !play <اسم>، !طلب <اسم>، أرسل رقم النتيجة أو الأول/الثاني للاختيار.",
    "!قائمة، !الأغنية، !حالة، !طلباتي، !دوري، !إلغاء طلبي، !إلغاء، !عشوائي، !الأكثر طلبًا، !مصادر، !اوامر.",
  ];
  if (["owner", "admin"].includes(role)) {
    commands.push("للمشرفين: !التالي، !إيقاف، !استئناف، !مسح القائمة، !حذف <رقم>.");
  }
  if (["owner", "admin", "moderator"].includes(role)) {
    commands.push("للإدارة: !وضع <حفلة|هادئ|رومانسي|حزين|عربي|اجنبي|عشوائي>، !تصويت ابدأ، !فعاليات، !فعالية <اسم>.");
  }
  if (role === "owner") {
    commands.push("للمالك: !ذكاء [تشغيل|ايقاف]، !مصدر <اسم>.");
  }
  return commands.join("\n");
}

class ConversationIntent {
  constructor(store) {
    this.store = store;
    this.pending = new Map();
  }

  rememberSearch(userId, results) {
    this.pending.set(String(userId), {
      expiresAt: Date.now() + 10 * 60 * 1000,
      results,
    });
  }

  naturalPlay(text) {
    const cleaned = String(text || "")
      .normalize("NFKC")
      .trim()
      .replace(/^(?:please\s+)?/i, "");
    const match = cleaned.match(/(?:شغل(?:ي|ها|ه| لي)?|بدي|بدنا|ابغى|أريد|عطني|غني لي|play\s+(?:for me\s+)?|put on)\s*(.+)/i);
    if (!match) return null;
    return match[1]
      .replace(/^(?:لي|ليي|لي انا|لنا)\s+/i, "")
      .replace(/\s+(please|من فضلك)$/i, "")
      .trim();
  }

  selection(text, userId) {
    const pending = this.pending.get(String(userId));
    if (!pending || pending.expiresAt < Date.now()) return null;
    const cleaned = normalizeCommandText(text).replace(/^!/, "").trim();
    const words = new Map(Object.entries({
      اول: 1, الاول: 1, الاولى: 1, اولى: 1, first: 1,
      ثاني: 2, الثاني: 2, الثانية: 2, ثانية: 2, الثانيه: 2, ثانيه: 2, second: 2,
      ثالث: 3, الثالث: 3, الثالثة: 3, ثالثة: 3, الثالثه: 3, ثالثه: 3, third: 3, "the third": 3,
      رابع: 4, الرابع: 4, الرابعة: 4, رابعه: 4, الرابعه: 4, fourth: 4,
    }).map(([word, number]) => [normalizeCommandText(word), number]));
    let index = words.get(cleaned);
    if (!index) {
      const number = cleaned.match(/^(?:رقم\s*)?(\d+)$/);
      if (number) index = Number(number[1]);
    }
    if (!index) return null;
    return pending.results[index - 1] || null;
  }

  mode(text) {
    const modes = [
      ["party", /حفله|حفلة|party|club|حفل/i],
      ["chill", /هادئ|هادية|relax|chill|استرخ/i],
      ["romantic", /رومانسي|romantic|حب/i],
      ["sad", /حزين|حزينه|sad|حزن/i],
      ["arabic", /عربي|arabic/i],
      ["english", /اجنبي|أجنبي|english|انجليزي/i],
      ["random", /عشوائي|متنوع|random/i],
    ];
    return modes.find(([, pattern]) => pattern.test(text))?.[0] || null;
  }

  moodSearch(text) {
    if (/حزين|sad|حزن/i.test(text)) return "sad emotional songs";
    if (/هادئ|chill|relax|استرخ/i.test(text)) return "calm acoustic music";
    if (/رومانسي|love|حب/i.test(text)) return "romantic love songs";
    if (/حفله|party|حفل/i.test(text)) return "dance party hits";
    if (/عربي|arabic/i.test(text)) return "arabic popular music";
    if (/اجنبي|أجنبي|english/i.test(text)) return "english pop hits";
    return null;
  }
}

module.exports = {
  ConversationIntent,
  commandsHelpMessage,
  isCommandsRequest,
  isSearchCommand,
  normalizeCommandText,
  playQuery,
};
