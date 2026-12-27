class ImvuBrowser {
  constructor({ roomUrl, sessionDir, headless }) {
    this.roomUrl = roomUrl;
    this.sessionDir = sessionDir;
    this.headless = headless;
    this.browser = null;
    this.context = null;
    this.page = null;
    this.ready = false;
  }

  status() {
    return {
      ready: this.ready,
      browser: Boolean(this.browser),
      roomUrl: this.roomUrl,
      headless: this.headless,
      sessionDir: this.sessionDir,
    };
  }

  async start() {
    let playwright;
    try {
      playwright = require("playwright");
    } catch {
      throw new Error("Playwright is not installed. Run npm install.");
    }
    if (this.context) return true;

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
    await this.context.storageState({ path: path.resolve(this.sessionDir, "storage.json") });
    this.ready = true;
    return true;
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
    throw new Error("IMVU chat input selector not configured or found");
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
      throw new Error("IMVU radio selectors are not configured");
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
