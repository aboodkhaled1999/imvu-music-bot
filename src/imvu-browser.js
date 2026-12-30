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
    this.chatMessageIds = new Set();
    this.chatInitialized = false;
    this.outgoingChat = [];
    this.activePageOperations = 0;
    this.stopping = false;
    this.stopPromise = null;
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
    if (this.stopPromise) await this.stopPromise;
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
    this.chatMessageIds.clear();
    this.chatInitialized = false;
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

  async withPageOperation(operation) {
    if (this.stopping) throw new Error("Browser is stopping");
    const page = this.page;
    if (!page || page.isClosed()) throw new Error("Browser page is closed");
    this.activePageOperations += 1;
    try {
      if (page !== this.page || page.isClosed()) throw new Error("Browser page is closed");
      return await operation(page);
    } finally {
      this.activePageOperations -= 1;
    }
  }

  isOwnMessage(message) {
    const ownName = String(process.env.BOT_NAME || "").trim().toLocaleLowerCase();
    const ownUserId = String(process.env.IMVU_BOT_USER_ID || "").trim();
    if (ownName && String(message.user || "").trim().toLocaleLowerCase() === ownName) {
      return true;
    }
    if (ownUserId && String(message.userId || "").trim() === ownUserId) return true;

    const now = Date.now();
    this.outgoingChat = this.outgoingChat.filter(entry => entry.expiresAt > now);
    const outgoingIndex = this.outgoingChat.findIndex(entry => entry.text === String(message.text || "").trim());
    if (outgoingIndex < 0) return false;
    this.outgoingChat.splice(outgoingIndex, 1);
    return true;
  }

  async stop() {
    if (this.stopPromise) return this.stopPromise;
    this.stopping = true;
    this.ready = false;
    this.inRoom = false;
    this.stopPromise = Promise.resolve().then(async () => {
      if (this.startPromise) await this.startPromise.catch(() => {});
      while (this.activePageOperations > 0) {
        await new Promise(resolve => setTimeout(resolve, 25));
      }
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
      this.stopping = false;
      this.stopPromise = null;
    });
    return this.stopPromise;
  }

  async checkSession() {
    if (!this.page) {
      this.ready = false;
      this.inRoom = false;
      return false;
    }
    try {
      return await this.withPageOperation(async page => {
        const url = page.url();
        const title = await page.title();
        const body = await page.locator("body").innerText({ timeout: 5000 }).catch(() => "");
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
      });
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
    const selector = process.env.IMVU_CHAT_INPUT_SELECTOR || "textarea.room-mention-input";
    const sendSelector = process.env.IMVU_CHAT_SEND_SELECTOR || "button.btn-send";
    return this.withPageOperation(async page => {
      if (selector) {
        await page.locator(selector).fill(text);
        if (sendSelector) await page.locator(sendSelector).click();
        else await page.locator(selector).press("Enter");
        this.outgoingChat.push({ text: String(text).trim(), expiresAt: Date.now() + 60000 });
        if (this.outgoingChat.length > 100) this.outgoingChat.shift();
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
        const locator = page.locator(candidate).last();
        if (await locator.count()) {
          await locator.fill(text);
          await locator.press("Enter");
          this.outgoingChat.push({ text: String(text).trim(), expiresAt: Date.now() + 60000 });
          if (this.outgoingChat.length > 100) this.outgoingChat.shift();
          return true;
        }
      }
      throw new Error(
        "IMVU chat input not found. Set IMVU_CHAT_INPUT_SELECTOR in .env to the chat field's CSS selector."
      );
    });
  }

  async readChat() {
    if (!this.ready) return [];
    const selector = process.env.IMVU_CHAT_MESSAGES_SELECTOR || ".chat-row";
    const messages = await this.withPageOperation(page => page.locator(selector).evaluateAll(elements =>
      elements.slice(-20).map(element => {
        const userId = element.getAttribute("data-id") || element.getAttribute("data-user-id") || "";
        return {
          id: element.getAttribute("data-chat-entry") || `${userId}:${element.getAttribute("data-timestamp") || ""}`,
          text: (element.querySelector(".user-text")?.textContent || "").trim(),
          user: (element.querySelector(".display-name-text")?.textContent || "").trim() || "Unknown",
          userId: userId.split("/").pop() || "Unknown",
          time: element.getAttribute("data-timestamp") || "",
        };
      }).filter(item => item.text)
    ));
    if (!this.chatInitialized) {
      this.chatInitialized = true;
      for (const message of messages) this.chatMessageIds.add(message.id);
      return [];
    }
    const freshMessages = messages.filter(message => !this.chatMessageIds.has(message.id)).map(message => ({
      ...message,
      isOwn: this.isOwnMessage(message),
    }));
    for (const message of messages) this.chatMessageIds.add(message.id);
    while (this.chatMessageIds.size > 500) {
      this.chatMessageIds.delete(this.chatMessageIds.values().next().value);
    }
    return freshMessages;
  }

  async findRadioLocator(page, selector, description, withinContext = null) {
    const pages = [...new Set([page, ...(this.context?.pages?.() || [])])]
      .filter(candidate => !candidate.isClosed?.());
    const contexts = withinContext
      ? [{ page, context: withinContext }]
      : pages.flatMap(candidatePage => {
        const frames = candidatePage.frames?.() || [];
        return [
          { page: candidatePage, context: candidatePage },
          ...frames
            .filter(frame => frame !== candidatePage.mainFrame?.())
            .map(context => ({ page: candidatePage, context })),
        ];
      });
    const matches = await Promise.all(contexts.map(async ({ page: ownerPage, context }) => {
      try {
        const locator = context.locator(selector).first();
        return await locator.count() ? { page: ownerPage, context, locator } : null;
      } catch {
        return null;
      }
    }));
    const availableMatches = matches.filter(Boolean);
    if (!availableMatches.length) {
      throw new Error(
        `IMVU_RADIO_CONTROL_NOT_FOUND: ${description} (${selector}) is not present in any of ${pages.length} open browser pages or their frames. Open the room's radio controls and retry.`
      );
    }
    for (const match of availableMatches) {
      try {
        await match.locator.waitFor({ state: "visible", timeout: 750 });
        return match;
      } catch {}
    }
    throw new Error(
      `IMVU_RADIO_CONTROL_NOT_VISIBLE: ${description} (${selector}) exists but is hidden. Open the room's radio controls and retry.`
    );
  }

  async loadRadio(streamUrl) {
    if (!this.ready) throw new Error("Browser is not ready");
    const inputSelector = process.env.IMVU_RADIO_URL_SELECTOR || "#radio-station-input";
    const loadSelector = process.env.IMVU_RADIO_LOAD_SELECTOR || 'button:has-text("LOAD")';
    return this.withPageOperation(async page => {
      const { page: ownerPage, context, locator: input } = await this.findRadioLocator(
        page,
        inputSelector,
        "radio station URL field"
      );
      const { locator: loadButton } = await this.findRadioLocator(
        ownerPage,
        loadSelector,
        "radio LOAD button",
        context
      );
      await input.fill(streamUrl, { timeout: 1500 });
      await loadButton.click({ timeout: 1500 });
      return true;
    });
  }

  async pauseRadio() {
    if (!this.ready) return false;
    const selector = process.env.IMVU_RADIO_PAUSE_SELECTOR;
    if (!selector) return false;
    return this.withPageOperation(async page => {
      await page.locator(selector).click();
      return true;
    });
  }

  async resumeRadio() {
    if (!this.ready) return false;
    const selector = process.env.IMVU_RADIO_RESUME_SELECTOR;
    if (!selector) return false;
    return this.withPageOperation(async page => {
      await page.locator(selector).click();
      return true;
    });
  }

  async stopRadio() {
    if (!this.ready) return false;
    const selector = process.env.IMVU_RADIO_STOP_SELECTOR || "button.uikit-fab:has(.uikit_stop)";
    if (!selector) return false;
    return this.withPageOperation(async page => {
      await page.locator(selector).click();
      return true;
    });
  }
}

module.exports = { ImvuBrowser };
