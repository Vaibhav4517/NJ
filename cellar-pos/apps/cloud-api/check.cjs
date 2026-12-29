const fs = require("node:fs");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { loadEnv, configuration } = require("./config.cjs");
const { repository } = require("./repository.cjs");

function prepare(directory = __dirname) {
  const file = path.join(directory, ".env");
  const template = fs.readFileSync(path.join(__dirname, ".env.example"), "utf8");
  const contents = template.replace(
    /^(CLOUD_(?:REPORT|STORE[1-5])_TOKEN=)\r?$/gm,
    (_, prefix) => prefix + randomBytes(32).toString("hex"),
  );
  try {
    fs.writeFileSync(file, contents, { flag: "wx", mode: 0o600 });
    return true;
  } catch (e) {
    if (e.code === "EEXIST") return false;
    throw e;
  }
}

async function inspect(db, store) {
  const [schema] = await db.$queryRaw`SELECT
    to_regclass('public."StoreBinding"') IS NOT NULL AS bound,
    EXISTS (SELECT FROM information_schema.tables WHERE table_schema='public') AS populated`;
  if (!schema.bound) return schema.populated ? "Inspect existing schema" : "Empty database";
  const binding = await db.storeBinding.findUnique({ where: { slot: 1 } });
  if (!binding) return "Missing store binding";
  if (binding.store !== store) return "Wrong store binding";
  const repo = repository(db, store);
  await repo.health();
  await repo.overview(new Date(0), new Date(1));
  return "Ready";
}

async function main() {
  if (process.argv[2] === "--prepare") {
    console.log(prepare() ? "Created apps/cloud-api/.env with private tokens." : "Existing cloud environment preserved.");
    return;
  }
  loadEnv();
  const missing = Object.keys(process.env).filter(
    key => /^CLOUD_STORE[1-5]_URL$/.test(key) && !process.env[key] &&
      process.env.CLOUD_STORES_JSON?.includes('"' + key + '"'),
  );
  if (missing.length && !process.env.NEON_DATABASE_URL)
    throw Error("Missing " + missing.join(", "));
  if (process.env.NEON_DATABASE_URL) {
    const { PrismaClient } = require("../../generated/cloud-api");
    const url = process.env.NEON_DATABASE_URL;
    require("./config.cjs").databaseKey(url);
    if (!new URL(url).hostname.endsWith(".neon.tech")) throw Error("Invalid endpoint");
    const db = new PrismaClient({ datasourceUrl: url });
    try {
      const names = await db.$queryRaw`SELECT datname FROM pg_database
        WHERE datname IN ('store1','store2','store3','store4','store5') AND datallowconn`;
      console.log("Store databases found on the selected endpoint:", names.length, "of 5");
    } finally {
      await db.$disconnect();
    }
  }
  const { stores } = configuration();
  if (!stores.size) throw Error("No stores mapped");
  const { PrismaClient } = require("../../generated/cloud-api");
  for (const [id, { url }] of stores) {
    const db = new PrismaClient({ datasourceUrl: url });
    let status;
    try {
      status = await inspect(db, id);
    } catch {
      status = "Check network, credentials, permissions and migrations";
    } finally {
      await db.$disconnect();
    }
    console.log(id, status);
    if (status !== "Ready") process.exitCode = 1;
  }
}
if (require.main === module) main().catch(e => {
  console.error(/^Missing CLOUD_STORE|^No stores mapped$/.test(e.message)
    ? e.message : "Check the cloud environment and generated Prisma client.");
  process.exitCode = 1;
});
module.exports = { prepare, inspect };
