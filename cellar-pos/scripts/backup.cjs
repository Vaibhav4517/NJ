const fs = require("node:fs"),
  f = fs.promises,
  path = require("node:path");
const crypto = require("node:crypto");
const { pipeline } = require("node:stream/promises");
const { createGzip, createGunzip } = require("node:zlib");
const { promisify } = require("node:util");
const exec = promisify(require("node:child_process").execFile);
const { PrismaClient } = require("../generated/store-sqlite");
const { databaseKey } = require("../apps/cloud-api/config.cjs");
const { validStore } = require("../packages/shared/config.cjs");

function check(ok, code) {
  if (!ok) throw Object.assign(Error(code), { opsCode: code });
}
function identity(job) {
  check(
    validStore(job.name) &&
      ["store", "counter", "cloud", "config"].includes(job.type),
    "INVALID_JOB",
  );
  if (job.type !== "config") check(validStore(job.store), "INVALID_STORE");
  if (job.type === "counter")
    check(
      typeof job.counterId === "string" &&
        /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(job.counterId),
      "INVALID_COUNTER",
    );
  return JSON.stringify([
    "cellar-1",
    job.type,
    job.name,
    job.store,
    job.counterId,
  ]);
}
function key(env) {
  check(/^[a-f0-9]{64}$/i.test(env.POS_BACKUP_KEY || ""), "MISSING_BACKUP_KEY");
  return Buffer.from(env.POS_BACKUP_KEY, "hex");
}
async function seal(source, target, job, env) {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key(env), nonce);
  cipher.setAAD(Buffer.from(identity(job)));
  await f.writeFile(target, nonce, { flag: "wx", mode: 0o600 });
  await pipeline(
    fs.createReadStream(source),
    createGzip({ level: 1 }),
    cipher,
    fs.createWriteStream(target, { flags: "a" }),
  );
  await f.appendFile(target, cipher.getAuthTag());
}
async function unseal(source, target, job, env) {
  const file = await f.open(source, "r");
  const nonce = Buffer.alloc(12),
    tag = Buffer.alloc(16);
  let size;
  try {
    size = (await file.stat()).size;
    check(size > 28, "INVALID_ARCHIVE");
    await file.read(nonce, 0, 12, 0);
    await file.read(tag, 0, 16, size - 16);
  } finally {
    await file.close();
  }
  const decipher = crypto.createDecipheriv("aes-256-gcm", key(env), nonce);
  decipher.setAAD(Buffer.from(identity(job)));
  decipher.setAuthTag(tag);
  // Only expose staged data after authentication and decompression have completed.
  await pipeline(
    fs.createReadStream(source, { start: 12, end: size - 17 }),
    decipher,
    createGunzip(),
    fs.createWriteStream(target, { flags: "wx", mode: 0o600 }),
  );
}
async function sqlite(file, fn) {
  check((await f.stat(file)).isFile(), "MISSING_DATABASE");
  const db = new PrismaClient({
    datasourceUrl: "file:" + path.resolve(file).replaceAll("\\", "/"),
  });
  try {
    return await fn(db);
  } finally {
    await db.$disconnect();
  }
}
async function inspect(file, job) {
  return sqlite(file, async (db) => {
    const query = (sql) => db.$queryRawUnsafe(sql);
    const result = await query("PRAGMA integrity_check");
    check(
      result.length === 1 &&
        result[0].integrity_check === "ok" &&
        !(await query("PRAGMA foreign_key_check")).length,
      "SQLITE_INTEGRITY",
    );
    if (job.type === "counter") {
      const [device] = await query("SELECT storeId,counterId FROM Device");
      check(
        device?.storeId === job.store && device.counterId === job.counterId,
        "COUNTER_MISMATCH",
      );
      const [counts] = await query(
        "SELECT (SELECT count(*) FROM IsolatedReceipt) receipts,(SELECT count(*) FROM IsolatedOutbox WHERE status<>'accepted') pending,(SELECT count(*) FROM PendingOperation) uncertain,(SELECT coalesce(sum(remaining),0) FROM LocalAllocation) reserved",
      );
      return numbers(counts);
    }
    const stores = await db.store.findMany();
    check(stores.length === 1 && stores[0].id === job.store, "STORE_MISMATCH");
    const [counts] = await query(
      "SELECT (SELECT count(*) FROM Product) products,(SELECT coalesce(sum(units),0) FROM Inventory) units,(SELECT count(*) FROM Sale) sales,(SELECT count(*) FROM Receipt) receipts,(SELECT count(*) FROM SyncDelivery WHERE acknowledgedAt IS NULL) pending,(SELECT coalesce(sum(remaining),0) FROM StockAllocation) reserved",
    );
    check(counts.sales === counts.receipts, "RECEIPT_COUNT");
    return numbers(counts);
  });
}
function numbers(row) {
  return Object.fromEntries(
    Object.entries(row).map(([k, v]) => [k, Number(v)]),
  );
}
function pgClient(url, env) {
  databaseKey(url);
  const u = new URL(url);
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname);
  const bin =
    env.PG_BIN ||
    (process.platform === "win32"
      ? "C:\\Program Files\\PostgreSQL\\19\\bin"
      : "");
  const options = {
    windowsHide: true,
    timeout: 1800000,
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
      HOME: process.env.HOME,
      APPDATA: process.env.APPDATA,
      PGHOST: u.hostname.replace(/^\[|\]$/g, ""),
      PGPORT: u.port || "5432",
      PGUSER: decodeURIComponent(u.username),
      PGPASSWORD: decodeURIComponent(u.password),
      PGDATABASE: decodeURIComponent(u.pathname.slice(1)),
      PGSSLMODE: local ? "prefer" : "require",
      PGCONNECT_TIMEOUT: "10",
    },
  };
  const run = (name, args) =>
    exec(
      path.join(bin, name + (process.platform === "win32" ? ".exe" : "")),
      ["--no-password", ...args],
      options,
    );
  const sql = async (q) =>
    (
      await run("psql", ["-XAt", "-v", "ON_ERROR_STOP=1", "-c", q])
    ).stdout.trim();
  return {
    run,
    sql,
    verify: async (store) =>
      check(
        (await sql('SELECT store FROM public."StoreBinding"')) === store,
        "CLOUD_BINDING",
      ),
  };
}
async function dump(job, file, env) {
  const pg = pgClient(env[job.urlEnv], env);
  await pg.verify(job.store);
  await pg.run("pg_dump", [
    "-Fc",
    "-Z0",
    "--no-owner",
    "--no-privileges",
    "--file",
    file,
  ]);
  await pg.run("pg_restore", ["--list", file]);
}
async function restorePg(job, file, env) {
  const target = env.POS_RESTORE_URL;
  check(
    target &&
      (!env[job.urlEnv] ||
        databaseKey(target) !== databaseKey(env[job.urlEnv])),
    "NEW_DATABASE_REQUIRED",
  );
  const pg = pgClient(target, env);
  check(
    (await pg.sql(
      "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema'",
    )) === "0",
    "NONEMPTY_TARGET",
  );
  // pg_restore needs an explicit -d even when PGDATABASE is set.
  const db = decodeURIComponent(new URL(target).pathname.slice(1));
  check(/^[a-zA-Z0-9_-]+$/.test(db), "INVALID_TARGET_NAME");
  await pg.run("pg_restore", [
    "--single-transaction",
    "--no-owner",
    "--no-privileges",
    "-d",
    db,
    file,
  ]);
  await pg.verify(job.store);
  return JSON.parse(
    await pg.sql(
      "SELECT json_build_object('sales',(SELECT count(*) FROM \"ReportingEvent\"),'events',(SELECT count(*) FROM \"SyncEvent\"))",
    ),
  );
}
async function digest(file) {
  const h = crypto.createHash("sha256");
  for await (const block of fs.createReadStream(file)) h.update(block);
  return h.digest("hex");
}
async function publish(source, dir, name) {
  await f.mkdir(dir, { recursive: true, mode: 0o700 });
  const target = path.join(dir, name),
    partial = target + "." + crypto.randomUUID() + ".posbak.partial";
  try {
    await f.copyFile(source, partial, fs.constants.COPYFILE_EXCL);
    const h = await f.open(partial, "r+");
    try {
      await h.sync();
    } finally {
      await h.close();
    }
    check((await digest(source)) === (await digest(partial)), "COPY_MISMATCH");
    await f.rename(partial, target);
  } catch (e) {
    if (e.code !== "EEXIST") await f.unlink(partial).catch(() => {});
    throw e;
  }
  return target;
}
async function archives(dir, job) {
  identity(job);
  const format = new RegExp(
    "^" + job.name + "-[0-9]{13}-[0-9a-f]{16}\\.posbak$",
  );
  const names = await f.readdir(dir, { withFileTypes: true }).catch((e) => {
    if (e.code === "ENOENT") return [];
    throw e;
  });
  return names
    .filter((x) => x.isFile() && format.test(x.name))
    .map((x) => x.name)
    .sort()
    .reverse();
}
async function prune(dir, job, keep) {
  check(Number.isInteger(keep) && keep >= 2, "INVALID_RETENTION");
  for (const name of (await archives(dir, job)).slice(keep))
    await f.unlink(path.join(dir, name));
}
async function stage(root, fn) {
  check(
    typeof root === "string" && !!root && !/^[/\\]{2}/.test(root),
    "LOCAL_WORK_REQUIRED",
  );
  await f.mkdir(root, { recursive: true, mode: 0o700 });
  const dir = await f.mkdtemp(path.join(root, ".job-"));
  try {
    return await fn(dir, path.join(dir, "snapshot"));
  } finally {
    await f.rm(dir, { recursive: true, force: true, maxRetries: 4 });
  }
}
async function replicate(config, job) {
  const [name] = await archives(config.local, job);
  check(
    name && path.resolve(config.local) !== path.resolve(config.offsite),
    "OFFSITE_REQUIRED",
  );
  await publish(path.join(config.local, name), config.offsite, name);
  await prune(
    config.offsite,
    job,
    job.offsiteKeep ?? config.offsiteKeep ?? job.keep ?? config.keep ?? 288,
  );
}
async function backup(config, job, env = process.env) {
  identity(job);
  key(env);
  const keep = job.keep ?? config.keep ?? 288;
  check(Number.isInteger(keep) && keep >= 2, "INVALID_RETENTION");
  const name =
    job.name +
    "-" +
    Date.now() +
    "-" +
    crypto.randomBytes(8).toString("hex") +
    ".posbak";
  return stage(config.work, async (dir, file) => {
    let counts = {};
    if (job.type === "cloud") await dump(job, file, env);
    else if (job.type === "config") {
      check((await f.stat(job.source)).isFile(), "CONFIG_MISSING");
      await f.copyFile(job.source, file, fs.constants.COPYFILE_EXCL);
    } else {
      await sqlite(job.source, (db) =>
        db.$executeRawUnsafe("VACUUM INTO ?", file),
      );
      counts = await inspect(file, job);
    }
    const sealed = path.join(dir, "encrypted");
    await seal(file, sealed, job, env);
    const local = await publish(sealed, config.local, name);
    await prune(config.local, job, keep);
    if (config.offsite) {
      await publish(local, config.offsite, name);
      await prune(
        config.offsite,
        job,
        job.offsiteKeep ?? config.offsiteKeep ?? keep,
      );
    }
    return { local, counts };
  });
}
async function restore(config, job, archive, destination, env = process.env) {
  identity(job);
  return stage(config.work, async (dir, file) => {
    await unseal(archive, file, job, env);
    if (job.type === "cloud") {
      check(destination === "new-database", "NEW_DATABASE_REQUIRED");
      return restorePg(job, file, env);
    }
    const counts = job.type === "config" ? {} : await inspect(file, job);
    // Never boot the recovered counter database as a second spendable allocation.
    const filename =
      job.type === "store"
        ? job.store + ".db"
        : job.type === "counter"
          ? "counter-evidence.db"
          : "recovered-config";
    await f.mkdir(destination, { mode: 0o700 });
    const target = path.join(destination, filename);
    await f.copyFile(file, target, fs.constants.COPYFILE_EXCL);
    await f.chmod(target, 0o600);
    if (job.type === "store")
      await f.writeFile(path.join(destination, "store-id"), job.store, {
        flag: "wx",
        mode: 0o600,
      });
    return counts;
  });
}
// Replay evidence via the existing idempotent receivers. Do not boot a restored
// counter, modify acknowledgments or manufacture a fresh event ID.
async function replay(config, job, archive, env = process.env) {
  check(["store", "counter"].includes(job.type), "INVALID_REPLAY_JOB");
  const { origin, token } =
    require("../apps/store-server/src/sync.cjs").configuration(
      env.POS_RECOVERY_ORIGIN,
      env.POS_RECOVERY_TOKEN,
    ) || {};
  check(origin && token, "MISSING_RECEIVER");
  return stage(config.work, async (dir, file) => {
    await unseal(archive, file, job, env);
    await inspect(file, job);
    return sqlite(file, async (db) => {
      const counter = job.type === "counter";
      const url =
        origin +
        (counter ? "/api/isolated" : "/api/v1/stores/" + job.store + "/events");
      const headers = {
        "Content-Type": "application/json",
        "X-Store-ID": job.store,
      };
      if (counter) {
        const [device] = await db.$queryRawUnsafe(
          "SELECT secret FROM Installation",
        );
        headers["x-pos-session"] = token;
        headers["x-counter-id"] = job.counterId;
        headers["x-installation"] = device.secret;
      } else headers.authorization = "Bearer " + token;
      const counts = { accepted: 0, duplicate: 0, review: 0 };
      let cursor = 0;
      while (true) {
        const batch = await db.$queryRawUnsafe(
          counter
            ? "SELECT o.seq AS n,o.id,o.body FROM IsolatedOutbox o JOIN IsolatedReceipt r ON o.id=r.id WHERE o.seq>? ORDER BY o.seq LIMIT 100"
            : "SELECT id,body FROM SyncDelivery ORDER BY sequence,position LIMIT 100 OFFSET ?",
          cursor,
        );
        if (!batch.length) break;
        for (const row of batch) {
          const event = JSON.parse(row.body);
          check(
            event.id === row.id &&
              (counter
                ? event.store === job.store &&
                  event.identity.counterId === job.counterId
                : event.storeId === job.store),
            "WRONG_EVENT",
          );
          const r = await fetch(url, {
            method: "POST",
            headers,
            body: row.body,
            signal: AbortSignal.timeout(15000),
            redirect: "error",
          });
          const ack = await r.json();
          check(
            r.ok &&
              ack.id === row.id &&
              (counter
                ? r.headers.get("x-store-id") === job.store &&
                  ["accepted", "review"].includes(ack.status)
                : ack.storeId === job.store &&
                  ["accepted", "duplicate"].includes(ack.status)),
            "REPLAY_REJECTED",
          );
          counts[ack.status]++;
          cursor = counter ? Number(row.n) : cursor + 1;
        }
      }
      return counts;
    });
  });
}
module.exports = {
  backup,
  restore,
  inspect,
  archives,
  identity,
  replay,
  sqlite,
  replicate,
};
