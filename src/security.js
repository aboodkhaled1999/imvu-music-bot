const crypto = require("crypto");

function tokenMatches(supplied, expected) {
  if (!expected || typeof supplied !== "string") return false;
  const suppliedBuffer = Buffer.from(supplied);
  const expectedBuffer = Buffer.from(expected);
  return suppliedBuffer.length === expectedBuffer.length &&
    crypto.timingSafeEqual(suppliedBuffer, expectedBuffer);
}

function validateSecurityConfig({ nodeEnv, dashboardToken, dashboardOrigin }) {
  if (nodeEnv === "production" && !dashboardToken) {
    throw new Error("DASHBOARD_TOKEN must be set in production.");
  }
  const origins = Array.isArray(dashboardOrigin)
    ? dashboardOrigin
    : String(dashboardOrigin || "").split(",").map(origin => origin.trim());
  if (nodeEnv === "production" && origins.includes("*")) {
    throw new Error("DASHBOARD_ORIGIN cannot be '*' in production.");
  }
}

function botTokenMatches(supplied, expected) {
  return Boolean(expected) && tokenMatches(supplied, expected);
}

module.exports = { botTokenMatches, tokenMatches, validateSecurityConfig };
