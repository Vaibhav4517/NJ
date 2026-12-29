const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { PrismaClient } = require("../../generated/cloud-api");
const { loadEnv, configuration, databaseKey } = require("./config.cjs");
const { bind } = require("./repository.cjs");

function migrationUrl(value) {
  const url = new URL(value);
  if (!url.hostname.endsWith(".neon.tech")) return value;
  url.hostname = url.hostname.replace(/^([^.]+)-pooler\./, "$1.");
  return url.href;
}

async function provision(store, url, direct = migrationUrl(url)) {
  if (databaseKey(url) !== databaseKey(direct))
    throw Error("Migration database mismatch");
  const root = path.resolve(__dirname, "../..");
  execFileSync(
    process.execPath,
    [
      require.resolve("prisma/build/index.js"),
      "migrate",
      "deploy",
      "--schema",
      path.join(root, "prisma/cloud"),
    ],
    {
      cwd: root,
      env: { ...process.env, DATABASE_URL: direct },
      windowsHide: true,
      stdio: "pipe",
    },
  );
  const db = new PrismaClient({ datasourceUrl: direct });
  try {
    await bind(db, store);
  } finally {
    await db.$disconnect();
  }
}
if (require.main === module) {
  (async () => {
    loadEnv();
    const id = process.argv[2];
    const entry = configuration().stores.get(id);
    if (!entry) throw Error("Select a configured store");
    await provision(
      id,
      entry.url,
      process.env.CLOUD_MIGRATION_URL || undefined,
    );
    console.log("Applied migrations and verified database binding for " + id);
  })().catch(() => {
    console.error(
      "Provisioning failed. Check the store ID, database access, migrations and existing store binding.",
    );
    process.exitCode = 1;
  });
}
module.exports = { provision, migrationUrl };
