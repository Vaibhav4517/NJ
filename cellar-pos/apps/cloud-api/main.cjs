const path = require("node:path");
const { createApp } = require("./api.cjs");
const { loadEnv, configuration } = require("./config.cjs");
const { repository } = require("./repository.cjs");
const { PrismaClient } = require("../../generated/cloud-api");

function main() {
  loadEnv();
  const { stores: config, reportToken } = configuration();
  const stores = new Map(),
    clients = [];
  for (const [id, { url, token }] of config) {
    const client = new PrismaClient({ datasourceUrl: url });
    clients.push(client);
    stores.set(id, { token, repository: repository(client, id) });
  }
  const app = createApp({
    stores,
    users: require("./users.cjs").readUsers(stores),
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
} catch {
  console.error(
    "Invalid cloud configuration. Check store IDs, PostgreSQL URLs, unique tokens and dashboard accounts.",
  );
  process.exitCode = 1;
}
