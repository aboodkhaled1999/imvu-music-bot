const express = require("express");
const app = express();

app.use((req, res, next) => {
  res.setHeader(
    "Access-Control-Allow-Origin",
    "https://ar.imvu.com"
  );
  res.setHeader(
    "Access-Control-Allow-Methods",
    "GET, POST, OPTIONS"
  );
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type"
  );

  if (req.method === "OPTIONS") {
    return res.sendStatus(204);
  }

  next();
});

app.use(express.json());

let botState = {
  connected: false,
  currentSong: null,
  queue: [],
  isPlaying: false
};

app.get("/", (req, res) => {
  res.json({
    name: "IMVU Music Bot",
    status: "online",
    version: "2.0.0"
  });
});

app.get("/health", (req, res) => {
  res.json({
    status: "OK",
    uptime: process.uptime()
  });
});

app.get("/bot/status", (req, res) => {
  res.json(botState);
});

app.post("/bot/queue", (req, res) => {
  const { title, artist } = req.body;

  if (!title) {
    return res.status(400).json({
      error: "Song title is required"
    });
  }

  botState.queue.push({
    title,
    artist: artist || "Unknown"
  });

  res.json({
    success: true,
    queue: botState.queue
  });
});

app.post("/bot/clear", (req, res) => {
  botState.queue = [];
  res.json({ success: true });
});

app.listen(process.env.PORT || 3000, "0.0.0.0", () => {
  console.log("IMVU Music Bot API is running");
});
