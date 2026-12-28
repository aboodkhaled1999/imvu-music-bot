class ImvuBrowser {
  constructor({ roomUrl, sessionDir, headless }) {
    this.roomUrl = roomUrl;
    this.sessionDir = sessionDir;
    this.headless = headless;
    this.browser = null;
    this.context = null;
    this.page = null;
    this.ready = false;
    this.inRoom = false;
    this.lastBrowserError = null;
    this.reconnectCount = 0;
    this.startPromise = null;
  }

  status() {
    return {
      ready: this.ready,
      browser: Boolean(this.browser),
      roomUrl: this.roomUrl,
      headless: this.headless,
      sessionDir: this.sessionDir,
      inRoom: this.inRoom,
      reconnectCount: this.reconnectCount,
    };
  }

  async start() {
    if (this.startPromise) return this.startPromise;
    this.startPromise = this.startBrowser();
    try {
      return await this.startPromise;
    } finally {
      this.startPromise = null;
    }
  }

  async startBrowser() {
    let playwright;
    try {
      playwright = require("playwright");
    } catch {
      throw new Error("Playwright is not installed. Run npm install.");
    }
    if (this.context) return this.checkSession();

    const fs = require("fs");
    const path = require("path");
    fs.mkdirSync(path.resolve(this.sessionDir), { recursive: true });
    this.browser = await playwright.chromium.launch({
      headless: this.headless,
      args: ["--disable-dev-shm-usage", "--no-sandbox"],
    });
    this.context = await this.browser.newContext({
      storageState: fs.existsSync(path.resolve(this.sessionDir, "storage.json"))
        ? path.resolve(this.sessionDir, "storage.json")
        : undefined,
      userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/124 Safari/537.36",
    });
    this.page = await this.context.newPage();
    await this.page.goto(this.roomUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
    await this.page.waitForTimeout(3000);
    await this.checkSession();
    if (this.inRoom) {
      await this.context.storageState({ path: path.resolve(this.sessionDir, "storage.json") });
    }
    return this.ready;
  }

  hasLivePage() {
    return Boolean(
      this.browser?.isConnected() &&
      this.page &&
      !this.page.isClosed()
    );
  }

  async stop() {
    if (this.context) {
      await this.context.close().catch(() => {});
      this.context = null;
    }
    if (this.browser) {
      await this.browser.close().catch(() => {});
      this.browser = null;
    }
    this.page = null;
    this.ready = false;
    this.inRoom = false;
  }

  async checkSession() {
    if (!this.page) {
      this.ready = false;
      this.inRoom = false;
      return false;
    }
    try {
      const url = this.page.url();
      const title = await this.page.title();
      const body = await this.page.locator("body").innerText({ timeout: 5000 }).catch(() => "");
      const loginMarkers = /(log in|sign in|login|تسجيل الدخول|الدخول)/i;
      const loggedOut = loginMarkers.test(title) || loginMarkers.test(body);
      const targetRoom = this.roomUrl && url.startsWith(new URL(this.roomUrl).origin);
      const inRoom = targetRoom && !loggedOut;
      this.inRoom = inRoom;
      this.ready = inRoom;
      if (inRoom) await this.context.storageState({
        path: require("path").resolve(this.sessionDir, "storage.json"),
      }).catch(() => {});
      return inRoom;
    } catch (error) {
      this.lastBrowserError = error.message;
      this.ready = false;
      this.inRoom = false;
      return false;
    }
  }

  async reconnect() {
    this.reconnectCount += 1;
    await this.stop();
    return this.start();
  }

  async playbackStatus() {
    if (!this.ready) return { ready: false, playing: false, paused: false, ended: false };
    const statusSelector = process.env.IMVU_RADIO_STATUS_SELECTOR;
    if (statusSelector) {
      const locator = this.page.locator(statusSelector).first();
      if (await locator.count()) {
        const value = await locator.evaluate(el => ({
          text: (el.textContent || "").trim(),
          dataPlaying: el.getAttribute("data-playing"),
          dataPaused: el.getAttribute("data-paused"),
          dataEnded: el.getAttribute("data-ended"),
        }));
        const text = value.text.toLowerCase();
        return {
          ready: true,
          playing: value.dataPlaying === "true" || /playing|تشغيل/i.test(text),
          paused: value.dataPaused === "true" || /paused|pause|إيقاف مؤقت/i.test(text),
          ended: value.dataEnded === "true" || /ended|finished|انتهت/i.test(text),
        };
      }
    }
    const media = await this.page.evaluate(() => {
      const elements = [...document.querySelectorAll("audio,video")];
      return elements.map(el => ({
        paused: el.paused,
        ended: el.ended,
        readyState: el.readyState,
        currentTime: el.currentTime,
        duration: Number.isFinite(el.duration) ? el.duration : null,
      })).find(item => item.readyState > 0) || null;
    }).catch(() => null);
    if (media) {
      return { ready: true, playing: !media.paused && !media.ended, paused: media.paused, ended: media.ended };
    }
    return { ready: true, playing: this.ready && this.inRoom, paused: false, ended: false };
  }

  async sendChat(text) {
    if (!this.ready) throw new Error("Browser is not ready");
    const selector = process.env.IMVU_CHAT_INPUT_SELECTOR;
    const sendSelector = process.env.IMVU_CHAT_SEND_SELECTOR;
    if (selector) {
      await this.page.locator(selector).fill(text);
      if (sendSelector) await this.page.locator(sendSelector).click();
      else await this.page.locator(selector).press("Enter");
      return true;
    }
    const candidates = [
      'textarea[placeholder*="رس"]',
      'textarea[placeholder*="message"]',
      'input[placeholder*="رس"]',
      'input[placeholder*="message"]',
      '[contenteditable="true"]',
    ];
    for (const candidate of candidates) {
      const locator = this.page.locator(candidate).last();
      if (await locator.count()) {
        await locator.fill(text);
        await locator.press("Enter");
        return true;
      }
    }
    throw new Error(
      "IMVU chat input not found. Set IMVU_CHAT_INPUT_SELECTOR in .env to the chat field's CSS selector."
    );
  }

  async readChat() {
    if (!this.ready) return [];
    const selector = process.env.IMVU_CHAT_MESSAGES_SELECTOR;
    if (!selector) return [];
    return this.page.locator(selector).evaluateAll(elements =>
      elements.slice(-20).map((element, index) => ({
        text: (element.textContent || "").trim(),
        user: element.getAttribute("data-user") || "Unknown",
        userId: element.getAttribute("data-user-id") || element.getAttribute("data-user") || "Unknown",
        time: element.getAttribute("data-time") || String(index),
      })).filter(item => item.text)
    );
  }

  async loadRadio(streamUrl) {
    if (!this.ready) throw new Error("Browser is not ready");
    const inputSelector = process.env.IMVU_RADIO_URL_SELECTOR;
    const loadSelector = process.env.IMVU_RADIO_LOAD_SELECTOR;
    if (!inputSelector || !loadSelector) {
      const missing = [
        !inputSelector && "IMVU_RADIO_URL_SELECTOR",
        !loadSelector && "IMVU_RADIO_LOAD_SELECTOR",
      ].filter(Boolean);
      throw new Error(`IMVU radio selectors are missing: ${missing.join(", ")}. Set them in .env.`);
    }
    await this.page.locator(inputSelector).fill(streamUrl);
    await this.page.locator(loadSelector).click();
    await this.page.waitForTimeout(2500);
    return true;
  }

  async pauseRadio() {
    if (!this.ready) return false;
    const selector = process.env.IMVU_RADIO_PAUSE_SELECTOR;
    if (!selector) return false;
    await this.page.locator(selector).click();
    return true;
  }

  async resumeRadio() {
    if (!this.ready) return false;
    const selector = process.env.IMVU_RADIO_RESUME_SELECTOR;
    if (!selector) return false;
    await this.page.locator(selector).click();
    return true;
  }

  async stopRadio() {
    if (!this.ready) return false;
    const selector = process.env.IMVU_RADIO_STOP_SELECTOR;
    if (!selector) return false;
    await this.page.locator(selector).click();
    return true;
  }
}

module.exports = { ImvuBrowser };
