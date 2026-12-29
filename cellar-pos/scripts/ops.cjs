const fs = require("node:fs/promises"),
  path = require("node:path");
const {
  backup,
  restore,
  archives,
  identity,
  replay,
  sqlite,
  replicate,
} = require("./backup.cjs");
const { log, disk } = require("../packages/shared/health.cjs");
const { validStore } = require("../packages/shared/config.cjs");
const minute = 60000;
function checkConfig(cfg) {
  if (!Array.isArray(cfg.jobs) || !cfg.jobs.length || !cfg.work || !cfg.local)
    throw Error("CONFIG");
  const names = new Set();
  for (const job of cfg.jobs) {
    identity(job);
    if (
      names.has(job.name.toLowerCase()) ||
      [job.keep,job.offsiteKeep,cfg.keep,cfg.offsiteKeep].some(
        n=>n!==undefined&&(!Number.isSafeInteger(n)||n<2)
      ) ||
      !Number.isInteger(job.minutes) ||
      job.minutes < 1
    )
      throw Error("CONFIG");
    names.add(job.name.toLowerCase());
  }
  if (cfg.offsite && path.resolve(cfg.offsite) === path.resolve(cfg.local))
    throw Error("CONFIG");
  for (const probe of cfg.probes || []) {
    if (!validStore(probe.name) || !["store", "cloud"].includes(probe.service))
      throw Error("CONFIG");
    const u = new URL(probe.origin);
    if (
      u.origin !== probe.origin ||
      !(
        u.protocol === "https:" ||
        (u.protocol === "http:" &&
          ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname))
      )
    )
      throw Error("CONFIG");
  }
  for (const k of ["minFreeMiB", "staleMinutes", "errorThreshold"])
    if (cfg[k] !== undefined && (!Number.isInteger(cfg[k]) || cfg[k] <= 0))
      throw Error("CONFIG");
}
function evaluate(info, cfg, now = Date.now()) {
  const issues = [];
  const stale = (cfg.staleMinutes ?? 5) * minute;
  const threshold = cfg.errorThreshold ?? 3;
  if (!info.ok) issues.push("UNHEALTHY");
  if (info.freeMiB == null || info.freeMiB < (cfg.minFreeMiB ?? 2048))
    issues.push("LOW_DISK");
  if (info.errors5m >= threshold) issues.push("REPEATED_ERRORS");
  for (const s of info.stores) {
    if (!validStore(s.store)) throw Error("Bad store");
    const warn = (code) => issues.push(s.store + "/" + code);
    if (!s.ok) {
      warn("DATABASE_UNAVAILABLE");
      continue;
    }
    if (s.reviews || s.needsReview) warn("REVIEW_REQUIRED");
    if (s.failures >= threshold) warn("REPEATED_SYNC_ERRORS");
    if (s.paused) warn("SYNC_PAUSED");
    if (s.configured) {
      const recent = (value) =>
        Number.isFinite(Date.parse(value)) &&
        Math.abs(now - Date.parse(value)) <= stale;
      if (!recent(s.lastContact) || (s.pending > 0 && !recent(s.lastUpload)))
        warn("STALE_SYNC");
    }
  }
  return issues;
}
async function probe(p, env) {
  const token = env[p.tokenEnv];
  if (!token) throw Error("No monitoring credential");
  const cloud = p.service === "cloud";
  const response = await fetch(
    p.origin + "/api/health" + (cloud ? "/detail" : ""),
    {
      headers: cloud
        ? { Authorization: "Bearer " + token }
        : { "x-pos-session": token },
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    },
  );
  const body = await response.json();
  if (body.service !== p.service || !Array.isArray(body.stores))
    throw Error("Invalid health response");
  return body;
}
async function latest(dir, job) {
  const [name] = await archives(dir, job);
  return name
    ? Number(name.slice(job.name.length + 1, job.name.length + 14))
    : 0;
}
function service(cfg, env = process.env, emit = log) {
  checkConfig(cfg);
  const sent = new Map();
  async function alert(source, code) {
    const id = source + "/" + code;
    const item = {
      service: "ops",
      event: "ALERT",
      source,
      code,
      time: new Date(),
    };
    emit(item);
    if (Date.now() - (sent.get(id) || 0) < 30 * minute) return;
    try {
      await fs.mkdir(cfg.work, { recursive: true, mode: 0o700 });
      await fs.appendFile(
        path.join(cfg.work, "alerts.jsonl"),
        JSON.stringify(item) + "\n",
        { mode: 0o600 },
      );
    } catch {
      console.error("ALERT_LOG_UNAVAILABLE");
    }
    if (env.POS_ALERT_WEBHOOK) {
      try {
        const url = new URL(env.POS_ALERT_WEBHOOK);
        if (url.protocol !== "https:") throw Error();
        const r = await fetch(url, {
          method: "POST",
          body: JSON.stringify(item),
          headers: { "Content-Type": "application/json" },
          redirect: "error",
          signal: AbortSignal.timeout(5000),
        });
        await r.body?.cancel();
        if (!r.ok) throw Error();
      } catch {
        emit({
          service: "ops",
          event: "ALERT",
          source,
          code: "NOTIFICATION_FAILED",
          time: new Date(),
        });
        return;
      }
    }
    sent.set(id, Date.now());
  }
  async function run(job, force = false) {
    try {
      if (!force) {
        const last = await latest(cfg.local, job);
        if (
          last &&
          Date.now() - last < job.minutes * minute &&
          last <= Date.now()
        ) {
          if (cfg.offsite && (await latest(cfg.offsite, job)) < last)
            await replicate(cfg, job);
          return true;
        }
      }
      const { counts } = await backup(cfg, job, env);
      emit({
        service: "ops",
        time: new Date(),
        event: "backup_ok",
        source: job.name,
        counts,
        offsite: !!cfg.offsite,
      });
      return true;
    } catch (e) {
      await alert(job.name, "BACKUP_FAILED");
      if (e.opsCode)
        emit({
          service: "ops",
          event: "backup_error",
          source: job.name,
          code: e.opsCode,
        });
      return false;
    }
  }
  async function monitor() {
    let healthy = true;
    const flag = async (name, code) => {
      healthy = false;
      await alert(name, code);
    };
    for (const p of cfg.probes || []) {
      try {
        const info = await probe(p, env);
        for (const code of evaluate(info, cfg)) await flag(p.name, code);
        if (p.requireSync && info.stores.some((s) => !s.configured))
          await flag(p.name, "SYNC_NOT_CONFIGURED");
        if (p.stores?.some((id) => !info.stores.some((s) => s.store === id)))
          await flag(p.name, "MISSING_STORE");
      } catch {
        await flag(p.name, "HEALTH_UNREACHABLE");
      }
    }
    const dirs = new Set([
      cfg.local,
      cfg.work,
      ...cfg.jobs.filter((j) => j.source).map((j) => path.dirname(j.source)),
    ]);
    for (const dir of dirs) {
      try {
        if ((await disk(dir)) < (cfg.minFreeMiB ?? 2048))
          await flag("host", "LOW_DISK");
      } catch {
        await flag("host", "DISK_UNAVAILABLE");
      }
    }
    for (const job of cfg.jobs) {
      if (job.type === "counter") {
        try {
          const [row] = await sqlite(job.source, (db) =>
            db.$queryRawUnsafe(
              `SELECT
                (SELECT min(r.soldAt) FROM IsolatedOutbox o JOIN IsolatedReceipt r ON r.id=o.id WHERE o.status<>'accepted') AS oldest,
                (SELECT min(created) FROM PendingOperation WHERE status='unconfirmed') AS uncertain,
                EXISTS(SELECT 1 FROM IsolatedOutbox WHERE status IN ('sealed','review')) AS blocked`,
            ),
          );
          const stale = (timestamp) =>
            !Number.isFinite(timestamp) ||
            Math.abs(Date.now() - timestamp) > (cfg.staleMinutes ?? 5) * minute;
          if (row.oldest && stale(Date.parse(row.oldest)))
            await flag(job.name, "STALE_COUNTER_SYNC");
          if (row.uncertain != null && stale(Number(row.uncertain)))
            await flag(job.name, "UNCONFIRMED_PAYMENT");
          if (row.blocked) await flag(job.name, "REVIEW_REQUIRED");
        } catch {
          await flag(job.name, "COUNTER_UNAVAILABLE");
        }
      }
      for (const [label, dir] of [
        ["LOCAL", cfg.local],
        ["OFFSITE", cfg.offsite],
      ]) {
        if (!dir) continue;
        try {
          const last = await latest(dir, job);
          if (
            !last ||
            last > Date.now() ||
            Date.now() - last > (job.minutes + 2) * minute
          )
            await flag(job.name, label + "_BACKUP_OVERDUE");
        } catch {
          await flag(job.name, label + "_BACKUP_UNAVAILABLE");
        }
      }
    }
    emit({ time: new Date(), service: "ops", event: "monitor", ok: healthy });
    return healthy;
  }
  return { run, monitor, alert };
}
async function main() {
  if (process.env.POS_OPS_ENV)
    require("dotenv").config({ path: process.env.POS_OPS_ENV });
  const cfg = JSON.parse(
    await fs.readFile(process.env.POS_OPS_CONFIG || "ops.json", "utf8"),
  );
  const [mode, name, archive, dest] = process.argv.slice(2);
  const ops = service(cfg);
  const jobs = cfg.jobs.filter((j) => !name || j.name === name);
  if (!jobs.length) throw Error("Unknown job");
  if (mode === "replay") {
    if (!name || !archive) throw Error();
    const counts = await replay(cfg, jobs[0], archive);
    log({
      service: "ops",
      event: "replayed",
      source: name,
      counts,
      time: new Date(),
    });
    if (counts.review) process.exitCode = 1;
  } else if (mode === "restore") {
    if (!name || !archive || !dest)
      throw Error("Missing restoration arguments");
    const counts = await restore(cfg, jobs[0], archive, dest);
    log({
      service: "ops",
      event: "restored",
      source: name,
      counts,
      time: new Date(),
    });
  } else if (mode === "backup") {
    for (const job of jobs)
      if (!(await ops.run(job, true))) process.exitCode = 1;
  } else if (mode === "monitor") {
    if (!(await ops.monitor())) process.exitCode = 1;
  } else if (mode === "watch" && !name) {
    // Independent schedules prevent a slow cloud dump from blocking alerts or another store.
    function repeat(fn) {
      const tick = async () => {
        try {
          await fn();
        } catch {
          await ops.alert("scheduler", "TASK_FAILED");
        } finally {
          setTimeout(tick, minute);
        }
      };
      void tick();
    }
    try {
      await fs.mkdir(cfg.local, { recursive: true, mode: 0o700 });
      await fs.mkdir(cfg.work, { recursive: true, mode: 0o700 });
    } catch {
      await ops.alert("scheduler", "BACKUP_FAILED");
    }
    for (const job of jobs) repeat(() => ops.run(job));
    setTimeout(() => repeat(() => ops.monitor()), minute);
  } else throw Error("Unknown command");
}
if (require.main === module)
  main().catch((e) => {
    console.error(
      "POS operations failed. Check job settings, archive authentication, permissions and destination.",
      e.opsCode || "",
    );
    process.exitCode = 1;
  });
module.exports = { service, evaluate };
