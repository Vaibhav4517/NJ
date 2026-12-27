const path = require("node:path");
const { createApp } = require("./api.cjs");
const {
  requireSecret,
  validStore,
} = require("../../packages/shared/config.cjs");
const { PrismaClient } = require("../../generated/cloud-api");

function main() {
  require("dotenv").config({
    path: process.env.CLOUD_ENV_FILE || path.join(__dirname, ".env"),
  });
  const reportToken = requireSecret(
    process.env.CLOUD_REPORT_TOKEN,
    "CLOUD_REPORT_TOKEN",
  );
  const config = JSON.parse(process.env.CLOUD_STORES_JSON || "{}");
  const stores = new Map(),
    clients = [];
  const tokens = new Set([reportToken]),
    urls = new Set();
  for (const [id, { url, token }] of Object.entries(config)) {
    if (!validStore(id)) throw Error("Invalid cloud store ID");
    requireSecret(token, "Store ingestion token");
    if (tokens.has(token) || urls.has(url))
      throw Error("Each store requires a separate token and database URL");
    tokens.add(token);
    urls.add(url);
    if (typeof url !== "string" || !/^postgres(?:ql)?:\/\//.test(url))
      throw Error("Invalid PostgreSQL connection URL");
    const client = new PrismaClient({ datasourceUrl: url });
    clients.push(client);
    stores.set(id, { token, events: client.reportingEvent });
  }
  const app = createApp({
    stores,
    reportToken,
    dist: path.join(__dirname, "../../dist/head-office"),
  });
  const server = app.listen(
    Number(process.env.CLOUD_PORT || 41800),
    process.env.CLOUD_HOST || "127.0.0.1",
    () => console.log("Cloud API listening on port " + server.address().port),
  );
  const stop = () =>
    server.close(() =>
      Promise.all(clients.map((c) => c.$disconnect())).finally(() =>
        process.exit(),
      ),
    );
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}
try {
  main();
} catch (e) {
  console.error(
    "Cloud API configuration error: " +
      (e instanceof SyntaxError ? "Invalid stores JSON" : e.message),
  );
  process.exitCode = 1;
}
