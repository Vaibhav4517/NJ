const fs = require("node:fs");
const path = require("node:path");
const { start } = require("./api.cjs");
const {
  validStore,
  requireSecret,
} = require("../../../packages/shared/config.cjs");
async function main() {
  require("dotenv").config({
    path: process.env.STORE_ENV_FILE || path.resolve(__dirname, "../.env"),
  });
  const store = process.env.POS_STORE_ID || "store1";
  const count = Number(process.env.POS_REGISTER_COUNT || 10);
  const port = Number(process.env.STORE_PORT || 41790);
  if (
    !validStore(store) ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > 10 ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  )
    throw Error("Invalid store, register count or port");
  const directory = path.resolve(
    process.env.STORE_DATA_DIR || path.join(__dirname, "../data"),
  );
  if (/^[\\/]{2}/.test(directory))
    throw Error("Use a local store data directory");
  // A duplicate start must not migrate a running store's database.
  if (port) {
    await new Promise((resolve, reject) => {
      const probe = require("node:net").createServer();
      probe.once("error", reject);
      probe.listen(port, process.env.STORE_HOST || "127.0.0.1", () =>
        probe.close(resolve),
      );
    });
  }
  fs.mkdirSync(directory, { recursive: true });
  const server = await start(directory, {
    seedCatalog: process.env.POS_SEED_CATALOG !== "false",
    storeIds: [store],
    registers: Array.from({ length: count }, (_, i) => "R" + (i + 1)),
    host: process.env.STORE_HOST,
    port,
    dist: null,
    sync: require("./sync.cjs").configuration(
      process.env.SYNC_CLOUD_URL,
      process.env.SYNC_STORE_TOKEN,
    ),
    accessToken: requireSecret(
      process.env.STORE_ACCESS_TOKEN,
      "STORE_ACCESS_TOKEN",
    ),
  });
  const { address, port: boundPort } = server.address;
  console.log(`Store API listening on ${address} port ${boundPort}`);
  if (address === "0.0.0.0") {
    console.log(
      "All IPv4 interfaces enabled. Other counters can use a LAN address below.",
    );
    for (const [name, interfaces] of Object.entries(
      require("node:os").networkInterfaces(),
    )) {
      for (const network of interfaces ?? []) {
        if (network.family === "IPv4" && !network.internal)
          console.log(
            `${name}  COUNTER_STORE_URL=http://${network.address}:${boundPort}`,
          );
      }
    }
  }
  const stop = () => server.stop().then(() => process.exit());
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}
main().catch((e) => {
  console.error(e.code === "EADDRINUSE"
    ? `Store port ${e.port} is already in use. Check the existing store server before starting another copy.`
    : e.message);
  process.exitCode = 1;
});
