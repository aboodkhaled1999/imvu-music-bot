const test = require("node:test");
const assert = require("node:assert/strict");
const {
  ConversationIntent,
  commandsHelpMessage,
  isCommandsRequest,
  isSearchCommand,
  normalizeCommandText,
  playQuery,
} = require("../src/conversation");

test("Arabic and English command-list aliases are recognized", () => {
  for (const command of ["اوامر", "أوامر", "!اوامر", "!أوامر", "!مساعدة", "!help", "!commands"]) {
    assert.equal(isCommandsRequest(command), true, command);
  }
});

test("help output lists user commands and only reveals controls by role", () => {
  const userHelp = commandsHelpMessage("user");
  assert.match(userHelp, /!بحث/);
  assert.match(userHelp, /!اوامر/);
  assert.doesNotMatch(userHelp, /!حذف/);
  assert.match(commandsHelpMessage("admin"), /!حذف/);
  assert.match(commandsHelpMessage("moderator"), /!فعاليات/);
  assert.match(commandsHelpMessage("owner"), /!ذكاء/);
});

test("Arabic search command matches without an ASCII word boundary", () => {
  assert.equal(isSearchCommand("!بحث وائل جسار"), true);
  assert.equal(isSearchCommand("!بحث"), true);
  assert.equal(isSearchCommand("!بحثية"), false);
  assert.equal(isSearchCommand("!search Adele"), true);
});

test("play command supports Arabic and English aliases", () => {
  assert.equal(playQuery("!تشغيل وائل جسار"), "وائل جسار");
  assert.equal(playQuery("!play وائل جسار"), "وائل جسار");
  assert.equal(playQuery("!play"), "");
  assert.equal(playQuery("وائل جسار"), null);
});

test("Arabic ordinals, variants, and Arabic-Indic numerals select search results", () => {
  const conversation = new ConversationIntent({});
  const results = [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }];
  conversation.rememberSearch("user", results);
  for (const choice of ["الاول", "الأول", "الأولى", "1", "١", "!1"]) {
    assert.equal(conversation.selection(choice, "user"), results[0], choice);
  }
  for (const choice of ["الثاني", "الثانية", "2", "٢"]) {
    assert.equal(conversation.selection(choice, "user"), results[1], choice);
  }
  assert.equal(normalizeCommandText("!أوَامِر"), "!اوامر");
});
