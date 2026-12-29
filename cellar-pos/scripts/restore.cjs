const fs = require("node:fs/promises"),
  path = require("node:path");
const { PrismaClient: Cloud } = require("../generated/cloud-api");
const { PrismaClient: Local } = require("../generated/store-sqlite");
const { initial, apply } = require("../packages/shared/domain.cjs");
require("dotenv").config({
  path: process.env.LEGACY_RESTORE_ENV || ".env.restore",
});
async function main() {
  const [store, destination] = process.argv.slice(2);
  if (!["store1", "store2"].includes(store) || !destination)
    throw Error(
      "Usage: node scripts/restore.cjs store1 <empty-backup-directory>",
    );
  const url = process.env[store === "store1" ? "STORE_1_URL" : "STORE_2_URL"];
  if (!url) throw Error("Configure the selected store URL first");
  const dir = path.resolve(destination);
  await fs.mkdir(dir, { recursive: true });
  const temp = await fs.mkdtemp(path.join(dir, ".restore-")),
    stage = path.join(temp, store + ".db");
  const remote = new Cloud({ datasourceUrl: url }),
    local = new Local({ datasourceUrl: "file:" + stage.replaceAll("\\", "/") });
  try {
    const rows = await remote.entry.findMany({ orderBy: { seq: "asc" } });
    if (!rows.length || rows[0].kind !== "seed")
      throw Error("Missing initial inventory");
    const state = initial();
    rows.forEach((e, i) => {
      if (e.store !== store || e.writer !== rows[0].writer || e.seq !== i + 1)
        throw Error("Cloud ledger has gaps or belongs to a different store");
      apply(state, e.kind, JSON.parse(e.payload), e.register);
    });
    const sql = await fs.readFile(
      path.join(
        __dirname,
        "../prisma/local/migrations/001_ledger/migration.sql",
      ),
      "utf8",
    );
    for (const stmt of sql.split(";").filter((s) => s.trim()))
      await local.$executeRawUnsafe(stmt);
    for (let i = 0; i < rows.length; i += 100)
      await local.entry.createMany({ data: rows.slice(i, i + 100) });
    await local.$disconnect();
    await fs.copyFile(
      stage,
      path.join(dir, store + ".db"),
      require("node:fs").constants.COPYFILE_EXCL,
    );
    console.log(
      "Recovered " +
        rows.length +
        " entries through " +
        rows.at(-1).time +
        " into " +
        dir,
    );
  } finally {
    await local.$disconnect();
    await remote.$disconnect();
    await fs.rm(temp, { recursive: true, force: true });
  }
}
main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
