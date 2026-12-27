const express = require("express");
const app = express();

app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "https://ar.imvu.com");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

app.use(express.json());

let botState = {
  connected: false,
  currentSong: null,
  queue: [],
  isPlaying: false,
  paused: false
};

let commands = [];

app.get("/", (req, res) => {
  res.json({ name: "IMVU Music Bot", status: "online" });
});

app.get("/health", (req, res) => {
  res.json({ status: "OK", uptime: process.uptime() });
});

app.get("/bot/status", (req, res) => {
  res.json(botState);
});

// إضافة أغنية للطابور
app.post("/bot/queue", (req, res) => {
  const { title, artist } = req.body;

  if (!title) {
    return res.status(400).json({ error: "Song title is required" });
  }

  botState.queue.push({
    id: Date.now().toString(),
    title,
    artist: artist || "Unknown"
  });

  res.json({ success: true, queue: botState.queue });
});

// استقبال أمر من IMVU
app.post("/bot/command", (req, res) => {
  const { command, user, userId } = req.body;

  if (!command) {
    return res.status(400).json({ error: "Command is required" });
  }

  const item = {
    id: Date.now().toString(),
    command: command.trim(),
    user: user || "Unknown",
    userId: userId || null,
    createdAt: new Date().toISOString()
  };

  commands.push(item);

  res.json({ success: true, command: item });
});

// قراءة الأوامر التي تنتظر التنفيذ
app.get("/bot/commands", (req, res) => {
  res.json({ commands });
});

// حذف أمر بعد تنفيذه
app.post("/bot/commands/ack", (req, res) => {
  const { id } = req.body;
  commands = commands.filter(item => item.id !== id);
  res.json({ success: true });
});

// إيقاف مؤقت
app.post("/bot/pause", (req, res) => {
  botState.paused = true;
  res.json({ success: true, state: botState });
});

// استكمال
app.post("/bot/resume", (req, res) => {
  botState.paused = false;
  res.json({ success: true, state: botState });
});

// تخطي
app.post("/bot/skip", (req, res) => {
  const next = botState.queue.shift() || null;
  botState.currentSong = next;
  botState.isPlaying = !!next;
  botState.paused = false;
  res.json({ success: true, state: botState });
});

// إيقاف
app.post("/bot/stop", (req, res) => {
  botState.currentSong = null;
  botState.isPlaying = false;
  botState.paused = false;
  res.json({ success: true, state: botState });
});

// مسح الطابور
app.post("/bot/clear", (req, res) => {
  botState.queue = [];
  res.json({ success: true });
});

app.listen(process.env.PORT || 3000, "0.0.0.0", () => {
  console.log("IMVU Music Bot API running");
});
