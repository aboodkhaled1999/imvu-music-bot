const test = require("node:test");
const assert = require("node:assert/strict");
const { ImvuBrowser } = require("../src/imvu-browser");
const { SmartMusicEngine } = require("../src/smart-music");

function createBrowser(page) {
  const browser = new ImvuBrowser({
    roomUrl: "https://imvu.test/room",
    sessionDir: "/tmp/imvu-session-test",
    headless: false,
  });
  browser.ready = true;
  browser.page = page;
  browser.context = { pages: () => [page] };
  return browser;
}

test("radio controls are found in an IMVU frame and loaded without an artificial delay", async () => {
  const calls = [];
  const mainFrame = {};
  const radioFrame = {};
  const locator = (selector, exists) => ({
    first() { return this; },
    count: async () => exists ? 1 : 0,
    waitFor: async options => calls.push(["waitFor", selector, options.timeout]),
    fill: async value => calls.push(["fill", selector, value]),
    click: async () => calls.push(["click", selector]),
  });
  const page = {
    isClosed: () => false,
    mainFrame: () => mainFrame,
    frames: () => [mainFrame, radioFrame],
    locator: selector => locator(selector, false),
    waitForTimeout: async delay => calls.push(["delay", delay]),
  };
  radioFrame.locator = selector => locator(selector, selector === "#radio-station-input" || selector.includes("LOAD"));

  await createBrowser(page).loadRadio("https://audio.test/song.mp3");
  assert(calls.some(call => call[0] === "fill" && call[1] === "#radio-station-input"));
  assert(calls.some(call => call[0] === "click" && call[1].includes("LOAD")));
  assert.equal(calls.some(call => call[0] === "delay"), false);
});

test("radio controls are found in another open browser page", async () => {
  const calls = [];
  const roomPage = {
    isClosed: () => false,
    frames: () => [],
    locator: () => ({ first() { return this; }, count: async () => 0 }),
  };
  const radioPage = {
    isClosed: () => false,
    frames: () => [],
    locator: selector => ({
      first() { return this; },
      count: async () => selector === "#radio-station-input" || selector.includes("LOAD") ? 1 : 0,
      waitFor: async () => {},
      fill: async value => calls.push(["fill", selector, value]),
      click: async () => calls.push(["click", selector]),
    }),
  };
  const browser = createBrowser(roomPage);
  browser.context.pages = () => [roomPage, radioPage];

  await browser.loadRadio("https://audio.test/song.mp3");
  assert(calls.some(call => call[0] === "fill" && call[1] === "#radio-station-input"));
  assert(calls.some(call => call[0] === "click" && call[1].includes("LOAD")));
});

test("missing radio controls fail quickly with actionable diagnostics", async () => {
  const page = {
    isClosed: () => false,
    mainFrame: () => null,
    frames: () => [],
    locator: () => ({
      first() { return this; },
      count: async () => 0,
    }),
  };
  const browser = createBrowser(page);
  const startedAt = Date.now();
  await assert.rejects(
    browser.loadRadio("https://audio.test/song.mp3"),
    /IMVU_RADIO_CONTROL_NOT_FOUND.*Open the room's radio controls/
  );
  assert(Date.now() - startedAt < 1000, "missing selectors should not wait for Playwright's 30-second timeout");
});

test("already checked search results are marked to avoid revalidating during selection", async () => {
  const engine = new SmartMusicEngine({});
  const merged = engine.mergeAlternatives([
    { title: "Song", artist: "Artist", source: "first", streamUrl: "https://audio.test/song.mp3", streamValidated: true },
    { title: "Song", artist: "Artist", source: "second", streamUrl: "https://audio.test/alt.mp3", streamValidated: true },
  ]);
  assert.equal(merged[0].streamValidated, true);
  assert.equal(merged[0].alternativeSources[0].streamValidated, true);
});
