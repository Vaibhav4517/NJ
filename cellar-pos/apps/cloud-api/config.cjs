const path = require("node:path");
const {
  validStore,
  requireSecret,
} = require("../../packages/shared/config.cjs");

function loadEnv() {
  require("dotenv").config({
    path: process.env.CLOUD_ENV_FILE || path.join(__dirname, ".env"),
  });
}

function databaseKey(value) {
  try {
    const url = new URL(value);
    const db = decodeURIComponent(url.pathname.slice(1));
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (
      !["postgresql:", "postgres:"].includes(url.protocol) ||
      !url.hostname ||
      !url.username ||
      !url.password ||
      !db ||
      db.includes("/") ||
      url.hash ||
      url.searchParams.getAll("schema").some((schema) => schema !== "public") ||
      url.searchParams.has("host") ||
      url.searchParams.has("socket") ||
      (!local &&
        (url.searchParams.getAll("sslmode").length !== 1 ||
          url.searchParams.get("sslmode") !== "require"))
    )
      throw Error();
    const host = local
      ? "localhost"
      : url.hostname.toLowerCase().replace(/-pooler(?=\.)/, "");
    return host + ":" + (url.port || "5432") + "/" + db;
  } catch {
    throw Error("Invalid store database configuration");
  }
}

function storeUrl(env, record, id) {
  const explicit = record.urlEnv ? env[record.urlEnv] : record.url;
  if (explicit || !env.NEON_DATABASE_URL || !/^store[1-5]$/.test(id) ||
      record.urlEnv !== "CLOUD_" + id.toUpperCase() + "_URL") return explicit;
  const url = new URL(env.NEON_DATABASE_URL);
  if (!url.hostname.endsWith(".neon.tech")) throw Error("Expected a Neon endpoint");
  url.pathname = "/" + id;
  return url.toString();
}

function configuration(env = process.env) {
  const reportToken = requireSecret(
    env.CLOUD_REPORT_TOKEN,
    "CLOUD_REPORT_TOKEN",
  );
  if (/\s/.test(reportToken)) throw Error("Invalid reporting token");
  let raw;
  try {
    raw = JSON.parse(env.CLOUD_STORES_JSON || "{}");
  } catch {
    throw Error("Invalid CLOUD_STORES_JSON");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw Error("Expected a store mapping");
  const stores = new Map(),
    tokens = new Set([reportToken]),
    databases = new Set();
  for (const [id, record] of Object.entries(raw)) {
    if (!validStore(id) || !record || typeof record !== "object")
      throw Error("Invalid cloud store");
    const url = storeUrl(env, record, id);
    const token = record.tokenEnv ? env[record.tokenEnv] : record.token;
    requireSecret(token, "Store token");
    const key = databaseKey(url);
    if (tokens.has(token) || databases.has(key) || /\s/.test(token))
      throw Error("Use a unique token and database for each store");
    tokens.add(token);
    databases.add(key);
    stores.set(id, { url, token });
  }
  return { stores, reportToken };
}
module.exports = { configuration, loadEnv, databaseKey };
