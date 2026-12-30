const test = require("node:test");
const assert = require("node:assert/strict");
const { botTokenMatches, tokenMatches, validateSecurityConfig } = require("../src/security");

test("token comparison requires equal non-empty values", () => {
  assert.equal(tokenMatches("secret", "secret"), true);
  assert.equal(tokenMatches("wrong", "secret"), false);
  assert.equal(tokenMatches("short", "secret"), false);
  assert.equal(tokenMatches("secret", ""), false);
  assert.equal(botTokenMatches("anything", ""), false);
  assert.equal(botTokenMatches("secret", "secret"), true);
});

test("production requires a dashboard token and disallows wildcard CORS", () => {
  assert.throws(
    () => validateSecurityConfig({ nodeEnv: "production", dashboardToken: "", dashboardOrigin: "" }),
    /DASHBOARD_TOKEN/
  );
  assert.throws(
    () => validateSecurityConfig({ nodeEnv: "production", dashboardToken: "secret", dashboardOrigin: ["https://dashboard.example", "*"] }),
    /DASHBOARD_ORIGIN/
  );
  assert.doesNotThrow(() => validateSecurityConfig({
    nodeEnv: "production",
    dashboardToken: "secret",
    dashboardOrigin: "https://dashboard.example",
  }));
});
