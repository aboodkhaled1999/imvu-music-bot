const MODES = {
  party: { queries: ["party dance hits", "أغاني حفلات"], label: "Party" },
  chill: { queries: ["chill acoustic", "موسيقى هادئة"], label: "Chill" },
  romantic: { queries: ["romantic love songs", "أغاني رومانسية"], label: "Romantic" },
  sad: { queries: ["sad songs", "أغاني حزينة"], label: "Sad" },
  arabic: { queries: ["arabic music", "موسيقى عربية"], label: "Arabic" },
  english: { queries: ["english pop music", "موسيقى اجنبية"], label: "English" },
  random: { queries: ["popular music", "موسيقى متنوعة"], label: "Random" },
};

class DJSystem {
  constructor(store) {
    this.store = store;
    const saved = store.read("dj", {});
    this.mode = MODES[saved.mode] ? saved.mode : "random";
    this.vote = null;
    this.events = [];
    this.userRequests = new Map();
  }

  status() {
    return { mode: this.mode, label: MODES[this.mode].label, vote: this.vote, events: this.events.slice(0, 20) };
  }

  setMode(mode) {
    const normalized = String(mode || "").toLowerCase();
    if (!MODES[normalized]) return null;
    this.mode = normalized;
    this.store.write("dj", { mode: this.mode });
    return MODES[this.mode];
  }

  addRequest(userId, item) {
    const key = String(userId || "anonymous");
    const count = this.userRequests.get(key) || 0;
    if (count >= Number(process.env.USER_REQUEST_LIMIT || 5)) {
      return { ok: false, message: "وصلت للحد المسموح من الطلبات النشطة." };
    }
    this.userRequests.set(key, count + 1);
    return { ok: true };
  }

  cancelRequest(userId) {
    const key = String(userId || "anonymous");
    const count = Math.max(0, (this.userRequests.get(key) || 0) - 1);
    this.userRequests.set(key, count);
  }

  startVote(options) {
    this.vote = {
      id: cryptoRandomId(),
      title: options.title || "اختار الأغنية التالية",
      options: options.results.slice(0, 4).map((item, index) => ({
        number: index + 1,
        item,
        votes: 0,
        voters: new Set(),
      })),
      expiresAt: Date.now() + (Number(process.env.VOTE_DURATION_MS) || 60000),
    };
  }

  voteFor(userId, number) {
    if (!this.vote || this.vote.expiresAt < Date.now()) return { ok: false, message: "التصويت انتهى." };
    const choice = this.vote.options.find(option => option.number === number);
    if (!choice) return { ok: false, message: "رقم تصويت غير موجود." };
    for (const option of this.vote.options) option.voters.delete(String(userId));
    choice.voters.add(String(userId));
    choice.votes = choice.voters.size;
    return { ok: true, choice };
  }

  finishVote() {
    if (!this.vote) return null;
    const winner = [...this.vote.options].sort((a, b) => b.votes - a.votes)[0] || null;
    const result = winner ? winner.item : null;
    this.vote = null;
    return result;
  }

  startEvent(name, durationMinutes = 30) {
    const event = {
      id: cryptoRandomId(),
      name,
      startedAt: new Date().toISOString(),
      endsAt: new Date(Date.now() + durationMinutes * 60000).toISOString(),
    };
    this.events.unshift(event);
    return event;
  }

  modeQuery() {
    const options = MODES[this.mode].queries;
    return options[Math.floor(Math.random() * options.length)];
  }
}

function cryptoRandomId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

module.exports = { DJSystem, MODES };
