// Runs exclusively against a fresh loopback PostgreSQL cluster.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const { randomUUID } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const assert = require("node:assert/strict");
const { PrismaClient } = require("../../generated/cloud-api");
const { configuration } = require("../../apps/cloud-api/config.cjs");
const { createApp } = require("../../apps/cloud-api/api.cjs");
const { repository, bind } = require("../../apps/cloud-api/repository.cjs");
const { provision } = require("../../apps/cloud-api/provision.cjs");

async function main() {
  const bin =
    process.env.PG_BIN ||
    (process.platform === "win32"
      ? "C:\\Program Files\\PostgreSQL\\19\\bin"
      : "");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "cellar-pg-"));
  const data = path.join(temp, "data"),
    pw = path.join(temp, "pw");
  const password = randomUUID();
  const clients = [];
  let running = false,
    server;
  const available = net.createServer();
  await new Promise((resolve) => available.listen(0, "127.0.0.1", resolve));
  const port = available.address().port;
  await new Promise((resolve) => available.close(resolve));
  function pg(file, args) {
    return execFileSync(
      path.join(bin, file + (process.platform === "win32" ? ".exe" : "")),
      args,
      {
        windowsHide: true,
        stdio: file === "pg_ctl" ? "ignore" : "pipe",
        timeout: 45000,
        env: {
          ...process.env,
          PGHOST: "127.0.0.1",
          PGPORT: String(port),
          PGUSER: "postgres",
          PGPASSWORD: password,
        },
      },
    );
  }
  try {
    fs.writeFileSync(pw, password, { mode: 0o600 });
    pg("initdb", [
      "-D",
      data,
      "-U",
      "postgres",
      "--auth=scram-sha-256",
      "--pwfile=" + pw,
      "--encoding=UTF8",
      "--locale=C",
    ]);
    fs.unlinkSync(pw);
    pg("pg_ctl", [
      "-D",
      data,
      "-l",
      path.join(temp, "pg.log"),
      "-o",
      "-h 127.0.0.1 -p " + port,
      "-w",
      "start",
    ]);
    running = true;
    console.log("Started disposable PostgreSQL on loopback");
    const reportToken = randomUUID(),
      mapping = {};
    for (let i = 1; i <= 5; i++) {
      const name = "store" + i;
      pg("createdb", [
        "-h",
        "127.0.0.1",
        "-p",
        String(port),
        "-U",
        "postgres",
        name,
      ]);
      mapping[name] = {
        token: randomUUID(),
        url:
          "postgresql://postgres:" +
          password +
          "@127.0.0.1:" +
          port +
          "/" +
          name,
      };
    }
    const config = configuration({
      CLOUD_REPORT_TOKEN: reportToken,
      CLOUD_STORES_JSON: JSON.stringify(mapping),
    });
    const stores = new Map();
    for (const [id, { url, token }] of config.stores) {
      const db = new PrismaClient({ datasourceUrl: url });
      clients.push(db);
      const { inspect } = require("../../apps/cloud-api/check.cjs");
      assert.equal(await inspect(db, id), "Empty database");
      await provision(id, url);
      assert.equal(await inspect(db, id), "Ready");
      assert.equal(await inspect(db, "wrong"), "Wrong store binding");
      stores.set(id, { token, repository: repository(db, id) });
      console.log("Provisioned " + id);
    }
    if (process.argv.includes("--pilot")) {
      await require("./pilot.cjs").run({ stores, clients, temp, reportToken });
    } else {
      const [one, two] = clients;
      await assert.rejects(bind(one, "store2"));
      await bind(one, "store1");
      const existing = {
        id: randomUUID(),
        store: "store1",
        register: "R1",
        totalCents: 320,
        occurredAt: new Date(),
      };
      await clients[4].reportingEvent.create({
        data: { ...existing, store: "store5" },
      });
      const audits = [];
      const app = createApp({
        stores,
        reportToken,
        log: (entry) => audits.push(entry),
      });
      await new Promise((resolve) => {
        server = app.listen(0, "127.0.0.1", resolve);
      });
      const origin = "http://127.0.0.1:" + server.address().port + "/api/v1/";
      const send = async (
        store,
        body,
        token = mapping[store].token,
        route = "events",
      ) => {
        const response = await fetch(origin + "stores/" + store + "/" + route, {
          method: body ? "POST" : "GET",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer " + token,
          },
          body: body && JSON.stringify(body),
        });
        return { code: response.status, body: await response.json() };
      };
      const imported = await send(
        "store5",
        { ...existing, store: "store5" },
        undefined,
        "sales",
      );
      assert.equal(imported.body.status, "duplicate");
      assert.equal(await clients[4].reportingEvent.count(), 1);
      const event = {
        id: randomUUID(),
        register: "R1",
        storeId: "store1",
        type: "sale.completed",
        // Keep this fixture outside the later live checkout boundary test.
        occurredAt: new Date(Date.now() - 86400000).toISOString(),
        payload: { totalCents: 1250 },
      };
      assert.equal(
        (
          await send(
            "store2",
            { ...event, storeId: "store2" },
            mapping.store1.token,
          )
        ).code,
        403,
      );
      assert.equal(
        (await send("store1", { ...event, storeId: "store2" })).code,
        403,
      );
      assert.equal((await send("store1", event, reportToken)).code, 403);
      assert.equal(await two.syncAudit.count(), 0);
      assert.equal(await two.syncEvent.count(), 0);
      assert.equal(await one.syncEvent.count(), 0);
      console.log("PASS Store 1 cannot write to Store 2 by URL or payload");
      const results = await Promise.all(
        Array.from({ length: 8 }, () => send("store1", event)),
      );
      assert.equal(
        results.filter((x) => x.body.status === "accepted").length,
        1,
      );
      assert.equal(
        results.filter((x) => x.body.status === "duplicate").length,
        7,
      );
      assert.equal(await one.syncEvent.count(), 1);
      assert.equal(await one.reportingEvent.count(), 1);
      assert.equal(
        await one.syncAudit.count({ where: { outcome: "duplicate" } }),
        7,
      );
      assert.equal(
        (await send("store1", { ...event, payload: { totalCents: 5 } })).code,
        409,
      );
      assert.equal(
        (await send("store1", null, undefined, "events/" + event.id)).code,
        200,
      );
      assert.equal(
        (await send("store2", null, undefined, "events/" + event.id)).code,
        404,
      );
      const { payload, type, ...meta } = event;
      assert.equal(
        (await send("store1", { ...meta, ...payload }, undefined, "sales")).body
          .status,
        "duplicate",
      );
      console.log(
        "PASS concurrent duplicate deliveries, legacy retry, conflict and acknowledgment",
      );
      const move = {
        ...meta,
        id: randomUUID(),
        type: "inventory.moved",
        payload: { productId: "P1", delta: -3 },
      };
      assert.equal((await send("store1", move)).code, 200);
      assert.equal((await send("store1", move)).body.status, "duplicate");
      assert.equal(await one.inventoryMovement.count(), 1);
      const close = {
        ...meta,
        id: randomUUID(),
        type: "shift.closed",
        payload: {
          shiftId: randomUUID(),
          expectedCents: 100,
          countedCents: 95,
        },
      };
      assert.equal((await send("store1", close)).code, 200);
      const rejected = { ...close, id: randomUUID() };
      assert.equal((await send("store1", rejected)).code, 409);
      assert.equal(
        await one.syncEvent.findUnique({ where: { id: rejected.id } }),
        null,
      );
      assert.equal(await one.shiftClose.count(), 1);
      console.log("PASS projection and journal rollback on duplicate shift ID");
      const saved = stores.get("store1").repository;
      stores.get("store1").repository = repository(two, "store1");
      const denied = await send("store1", event);
      assert.equal(denied.code, 503);
      assert.equal(await two.syncEvent.count(), 0);
      assert.ok(!JSON.stringify([denied, audits]).includes(password));
      stores.get("store1").repository = saved;
      for (let i = 2; i <= 5; i++) {
        const id = "store" + i;
        assert.equal(
          (await send(id, { ...event, storeId: id })).body.status,
          "accepted",
        );
      }
      const purchase = {
        ...event,
        id: randomUUID(),
        type: "purchase.recorded",
        payload: {
          operation: "receive",
          vendorId: randomUUID(),
          documentId: randomUUID(),
          amount: 2000,
        },
      };
      assert.equal((await send("store1", purchase)).body.status, "accepted");
      assert.equal((await send("store1", purchase)).body.status, "duplicate");
      assert.equal((await send("store2", purchase)).code, 403);
      console.log("PASS store-bound purchasing event replay");
      const report = await (
        await fetch(origin + "report/sales", {
          headers: { Authorization: "Bearer " + reportToken },
        })
      ).json();
      assert.equal(report.stores.length, 5);
      assert.ok(
        report.stores.every((s) =>
          s.store === "store5"
            ? s.sales === 2 && s.totalCents === 1570
            : s.sales === 1 && s.totalCents === 1250,
        ),
      );
      console.log(
        "PASS wrong database rejected, independent event IDs and totals across five stores",
      );
      await require("./store-sync-scenario.cjs").scenario(
        new URL(origin).origin,
        mapping.store3.token,
        clients,
      );
    }
    const { backup, restore } = require("../backup.cjs");
    const opts = {
      work: path.join(temp, "scratch"),
      local: path.join(temp, "archives"),
    };
    const env = {
      PG_BIN: bin,
      POS_BACKUP_KEY: require("node:crypto").randomBytes(32).toString("hex"),
    };
    for (const [store, source] of Object.entries(mapping)) {
      const job = {
        type: "cloud",
        name: "cloud-" + store,
        store,
        urlEnv: "TEST_SOURCE",
      };
      env.TEST_SOURCE = source.url;
      const result = await backup(opts, job, env);
      const destination = "drill_" + store;
      pg("createdb", [destination]);
      env.POS_RESTORE_URL = source.url.replace("/" + store, "/" + destination);
      const counts = await restore(
        opts,
        job,
        result.local,
        "new-database",
        env,
      );
      const original = clients[Number(store.slice(-1)) - 1];
      assert.deepEqual(counts, {
        sales: await original.reportingEvent.count(),
        events: await original.syncEvent.count(),
      });
      const recovered = new PrismaClient({
        datasourceUrl: env.POS_RESTORE_URL,
      });
      clients.push(recovered);
      assert.deepEqual(
        await recovered.reportingEvent.findMany({ orderBy: { id: "asc" } }),
        await original.reportingEvent.findMany({ orderBy: { id: "asc" } }),
      );
      assert.deepEqual(
        await recovered.syncEvent.findMany({ orderBy: { id: "asc" } }),
        await original.syncEvent.findMany({ orderBy: { id: "asc" } }),
      );
      assert.equal(
        await recovered.inventoryMovement.count(),
        await original.inventoryMovement.count(),
      );
      if (store === "store1")
        await assert.rejects(
          restore(opts, job, result.local, "new-database", env),
          /NONEMPTY_TARGET/,
        );
      console.log("PASS encrypted PostgreSQL restore", store, counts);
    }
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    await Promise.all(clients.map((db) => db.$disconnect()));
    if (running || fs.existsSync(path.join(data, "postmaster.pid")))
      pg("pg_ctl", ["-D", data, "-m", "fast", "-w", "stop"]);
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
  }
}
main().catch((e) => {
  console.error(
    e instanceof assert.AssertionError
      ? e.message
      : e.code || "PostgreSQL test failed",
  );
  if (e.stderr)
    console.error(
      e.stderr.toString().replace(/postgres(?:ql)?:\/\/\S+/gi, "[redacted]"),
    );
  process.exitCode = 1;
});
