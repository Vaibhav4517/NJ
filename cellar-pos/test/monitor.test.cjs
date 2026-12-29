const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises"),
  path = require("node:path");
const { randomBytes, randomUUID } = require("node:crypto");
const { service, evaluate } = require("../scripts/ops.cjs");
const { start } = require("../apps/store-server/src/api.cjs");
const { createApp } = require("../apps/cloud-api/api.cjs");
test("Authenticated health, scheduled backups and disk, sync, API and backup alerts", async (t) => {
  const dir = await fs.mkdtemp(
    path.join(require("node:os").tmpdir(), "monitor-"),
  );
  const env = {
    LAN: randomUUID(),
    REPORT: randomUUID(),
    POS_BACKUP_KEY: randomBytes(32).toString("hex"),
  };
  const local = await start(dir, {
    storeIds: ["store1"],
    registers: ["R1"],
    accessToken: env.LAN,
    port: 0,
  });
  const cloud = createApp({
    reportToken: env.REPORT,
    stores: new Map([
      [
        "store1",
        {
          token: randomUUID(),
          repository: {
            async health() {
              return {
                configured: true,
                lastContact: "2001-01-01T00:00:00Z",
                pending: 2,
              };
            },
          },
        },
      ],
      [
        "store2",
        {
          token: randomUUID(),
          repository: {
            async health() {
              throw Error("private");
            },
          },
        },
      ],
    ]),
    log: () => {},
  }).listen(0, "127.0.0.1");
  t.after(async () => {
    cloud.close();
    await local.stop();
    await fs.rm(dir, { recursive: true, force: true });
  });
  await require("node:events").once(cloud, "listening");
  const origin = "http://127.0.0.1:" + cloud.address().port;
  assert.equal((await fetch(origin + "/api/health/detail")).status, 403);
  assert.equal((await fetch(local.origin + "/api/health")).status, 403);
  const info = await (
    await fetch(local.origin + "/api/health", {
      headers: { "x-pos-session": env.LAN },
    })
  ).json();
  assert.equal(info.stores[0].store, "store1");
  assert.equal(info.ok, true);
  assert.ok(info.freeMiB > 0);
  const job = {
    name: "main",
    type: "store",
    store: "store1",
    source: path.join(dir, "store1.db"),
    minutes: 5,
  };
  const cfg = {
    work: path.join(dir, "private"),
    local: path.join(dir, "archives"),
    jobs: [job],
    minFreeMiB: 1,
    probes: [
      {
        name: "local",
        service: "store",
        origin: local.origin,
        tokenEnv: "LAN",
      },
    ],
  };
  const logs = [];
  const monitor = service(cfg, env, (item) => logs.push(item));
  assert.ok(await monitor.run(job));
  assert.ok(await monitor.run(job));
  assert.equal(logs.filter((e) => e.event === "backup_ok").length, 1);
  assert.ok(await monitor.monitor());
  cfg.offsite = path.join(dir, "remote");
  await fs.writeFile(cfg.offsite, "unavailable");
  assert.equal(await monitor.run(job), false);
  await fs.unlink(cfg.offsite);
  assert.ok(await monitor.run(job));
  assert.deepEqual(await fs.readdir(cfg.offsite), await fs.readdir(cfg.local));
  cfg.probes.push({
    name: "remote",
    service: "cloud",
    origin,
    tokenEnv: "REPORT",
  });
  assert.equal(await monitor.monitor(), false);
  assert.equal(
    await monitor.run({ ...job, source: path.join(dir, "missing") }, true),
    false,
  );
  const alerts = await fs.readFile(path.join(cfg.work, "alerts.jsonl"), "utf8");
  for (const code of ["STALE_SYNC", "DATABASE_UNAVAILABLE", "BACKUP_FAILED"])
    assert.ok(alerts.includes(code));
  for (const secret of Object.values(env)) assert.ok(!alerts.includes(secret));
  assert.deepEqual(
    evaluate(
      {
        ok: true,
        freeMiB: 0,
        errors5m: 3,
        stores: [{ store: "store1", ok: true, failures: 4 }],
      },
      {},
    ),
    ["LOW_DISK", "REPEATED_ERRORS", "store1/REPEATED_SYNC_ERRORS"],
  );
  assert.deepEqual(
    evaluate(
      {
        ok: true,
        freeMiB: 4000,
        errors5m: 0,
        stores: [
          {
            store: "store1",
            ok: true,
            configured: true,
            pending: 0,
            lastContact: new Date().toISOString(),
          },
        ],
      },
      {},
    ),
    [],
  );
});
