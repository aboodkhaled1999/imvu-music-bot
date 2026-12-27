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
    const cleaned = String(text).normalize("NFKC").toLowerCase().trim();
    const words = {
      اولى: 1, الأولى: 1, first: 1,
      ثانية: 2, الثانيه: 2, الثانية: 2, second: 2,
      ثالثه: 3, ثالثة: 3, "the third": 3, third: 3,
      الرابعة: 4, fourth: 4,
    };
    let index = words[cleaned];
    if (!index) {
      const number = cleaned.match(/(?:رقم\s*)?(\d+)/);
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

module.exports = { ConversationIntent };
