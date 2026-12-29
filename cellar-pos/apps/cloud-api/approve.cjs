// Only an administrator with database write access can publish a patch.
const fs = require("node:fs");
const { PrismaClient } = require("../../generated/cloud-api");
const { loadEnv, configuration, databaseKey } = require("./config.cjs");
const { approve } = require("./repository.cjs");
async function main() {
  loadEnv();
  const [store, file] = process.argv.slice(2);
  const config = configuration().stores.get(store);
  if (!config || !file) throw Error();
  const url = process.env.CLOUD_MIGRATION_URL || config.url;
  if (databaseKey(url) !== databaseKey(config.url)) throw Error();
  const db = new PrismaClient({ datasourceUrl: url });
  try {
    const saved = await approve(
      db,
      store,
      JSON.parse(fs.readFileSync(file, "utf8")),
    );
    console.log("Published approval", saved.id, "at cursor", saved.cursor);
  } finally {
    await db.$disconnect();
  }
}
main().catch(() => {
  console.error(
    "Approval failed. Check store binding, permissions, version, patch fields and update UUID.",
  );
  process.exitCode = 1;
});
