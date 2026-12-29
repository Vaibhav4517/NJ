const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Secret, TOTP } = require("otpauth");
const path = require("node:path"),
  fs = require("node:fs/promises");
const { PrismaClient } = require("../generated/store-sqlite");
const { start } = require("../apps/store-server/src/api.cjs");
const counter = require("../apps/counter/desktop/runtime.cjs");
test("Two devices compete, transfer, sell isolated and reconcile without double spending", async (t) => {
  const dir = await fs.mkdtemp(
    path.join(require("node:os").tmpdir(), "isolation-"),
  );
  const dbAt = (file) =>
    new PrismaClient({ datasourceUrl: "file:" + file.replaceAll("\\", "/") });
  const db = dbAt(path.join(dir, "store1.db"));
  const password = randomUUID(),
    secret = new Secret(),
    accessToken = randomUUID();
  const options = {
    port: 0,
    storeIds: ["store1"],
    registers: ["R1", "R2"],
    accessToken,
    seedCatalog: false,
  };
  let store = await start(dir, options);
  options.port = store.address.port;
  const base = store.origin;
  Object.assign(process.env, {
    COUNTER_STORE_URL: base,
    COUNTER_STORE_ID: "store1",
    STORE_ACCESS_TOKEN: accessToken,
    POS_PORT: "0",
    ADMIN_PASSWORD: password,
    ADMIN_TOTP_SECRET: secret.base32,
  });
  const devices = [];
  t.after(async () => {
    for (const d of devices) {
      await d.runtime?.stop();
      await d.db.$disconnect();
    }
    await store?.stop();
    await db.$disconnect();
    await fs.rm(dir, { recursive: true, force: true });
  });
  async function lane(register) {
    const folder = path.join(dir, register);
    await fs.mkdir(folder);
    const d = {
      id: randomUUID(),
      db: dbAt(path.join(folder, "counter-cache", "counter.db")),
    };
    devices.push(d);
    d.boot = async () => {
      process.env.COUNTER_ID = d.id;
      d.runtime = await counter.start(folder);
    };
    await d.boot();
    d.call = async (route, body, status = 200) => {
      const r = await fetch(
        d.runtime.origin +
          "/api/" +
          (route.startsWith("@")
            ? route.slice(1)
            : "store1/" + register + "/" + route),
        {
          method: body ? "POST" : "GET",
          headers: {
            "x-pos-session": d.runtime.token,
            cookie: d.cookie || "",
            "Content-Type": "application/json",
          },
          body: body && JSON.stringify(body),
        },
      );
      const data = await r.json();
      if (status)
        assert.equal(
          r.status,
          status,
          route + " " + JSON.stringify(data.error),
        );
      if (route === "@login")
        d.cookie = r.headers.get("set-cookie").split(";")[0];
      return status ? data : r.status;
    };
    d.login = () =>
      d.call("@login", {
        store: "store1",
        register,
        username: register === "R1" ? "admin" : "manager",
        password,
        code: new TOTP({ secret }).generate(),
      });
    d.act = (kind, data, status) =>
      d.call("action/" + kind, { id: randomUUID(), data }, status);
    d.issue = (productId, units, status) =>
      d.call(
        "allocations",
        { id: randomUUID(), kind: "issue", counterId: d.id, productId, units },
        status,
      );
    d.view = async () => (await d.call("state")).isolation;
    d.local = (request, status) =>
      d.call("device/isolation/sale", request, status);
    await d.login();
    await d.act("open", { opening: 0 });
    await d.view();
    return d;
  }
  const a = await lane("R1");
  await a.call("@staff", {
    username: "manager",
    role: "Manager",
    password,
    register: "",
    pin: "123456",
    enabled: true,
  });
  const b = await lane("R2");
  const product = async (code, stock) =>
    a.act("product", {
      name: "Tea " + code,
      group: "Mixers",
      price: 100,
      stock,
      code,
    });
  const p = await product("789", 1);
  assert.deepEqual(
    (
      await Promise.all([a.issue(p.id, 1, null), b.issue(p.id, 1, null)])
    ).sort(),
    [200, 409],
  );
  const q = await product("790", 1),
    v = await product("791", 1);
  await a.issue(q.id, 1);
  await a.issue(v.id, 1);
  const lot = (await a.view()).lots.find((l) => l.productId === q.id);
  const movement = { id: randomUUID(), lotId: lot.id, target: b.id };
  await a.call("device/isolation/move", movement);
  assert.ok(!(await a.view()).lots.some((l) => l.id === lot.id));
  const bLot = (await b.view()).lots.find((l) => l.productId === q.id);
  assert.equal(bLot.available, 1);
  await b.act(
    "sale",
    { method: "Cash", items: [{ id: q.id, qty: 1 }], received: 200 },
    400,
  );
  const terminal = { id: randomUUID(), amount: 200 };
  await b.call("attempts", { ...terminal, status: "Pending" });
  assert.equal((await b.view()).ready, false);
  await b.call("attempts", { ...terminal, status: "Failed" });
  assert.equal((await b.view()).ready, true);
  const destroyed = await product("798", 2);
  await a.issue(destroyed.id, 2);
  const missing = (await a.view()).lots.find(
    (l) => l.productId === destroyed.id,
  );
  const rollback = await product("799", 1);
  await b.issue(rollback.id, 1);
  const rejected = (await b.view()).lots.find(
    (l) => l.productId === rollback.id,
  );
  const transferId = randomUUID();
  await b.call(
    "device/isolation/move",
    { id: transferId, lotId: rejected.id, target: randomUUID() },
    409,
  );
  assert.ok(
    (await b.call("allocations")).balances.some((l) => l.id === rejected.id),
  );
  assert.ok(!(await b.view()).lots.some((l) => l.id === rejected.id));
  await b.call("device/isolation/move", { id: transferId, release: true });
  assert.ok(
    !(await b.call("allocations")).balances.some((l) => l.id === rejected.id),
  );
  const aLot = (await a.view()).lots.find((l) => l.productId === v.id);
  await store.stop();
  store = null;
  for (const d of devices) await d.call("state", undefined, 503);
  const order = (lot) => ({
    id: randomUUID(),
    ticket: {
      items: [{ lot: lot.id, qty: 1 }],
      ageVerified: false,
      received: 200,
    },
  });
  const one = order(bLot);
  await b.local(
    { ...one, ticket: { ...one.ticket, items: [{ lot: bLot.id, qty: 2 }] } },
    409,
  );
  await b.local(
    { ...one, ticket: { ...one.ticket, items: [{ lot: aLot.id, qty: 1 }] } },
    409,
  );
  await b.local({ ...one, ticket: { ...one.ticket, method: "Card" } }, 409);
  const results = await Promise.all([
    b.local(one, null),
    b.local(order(bLot), null),
  ]);
  assert.deepEqual(results.sort(), [200, 409]);
  const [saved] = await b.db.$queryRawUnsafe("SELECT * FROM IsolatedReceipt");
  const receipt = JSON.parse(saved.snapshot);
  assert.deepEqual(
    await b.local({ id: saved.id, ticket: one.ticket }),
    receipt,
  );
  await assert.rejects(b.db.$executeRawUnsafe("DELETE FROM IsolatedReceipt"));
  const late = await a.local(order(aLot));
  // Snapshot a live counter with an unacknowledged cash sale. Never boot the restored copy.
  const ops = require("../scripts/backup.cjs");
  const env = {
    POS_BACKUP_KEY: require("node:crypto").randomBytes(32).toString("hex"),
  };
  const cfg = {
    work: path.join(dir, "private"),
    local: path.join(dir, "archives"),
  };
  const job = {
    name: "device",
    type: "counter",
    counterId: a.id,
    store: "store1",
    source: path.join(dir, "R1", "counter-cache", "counter.db"),
  };
  const snapshot = await ops.backup(cfg, job, env);
  const evidence = path.join(dir, "quarantine");
  const counts = await ops.restore(cfg, job, snapshot.local, evidence, env);
  assert.equal(counts.receipts, 1);
  assert.equal(counts.pending, 1);
  const recovered = dbAt(path.join(evidence, "counter-evidence.db"));
  try {
    for (const table of [
      "LocalAllocation",
      "IsolatedOutbox",
      "IsolatedReceipt",
      "PendingOperation",
      "CachedProduct",
    ]) {
      const sql = "SELECT * FROM " + table + " ORDER BY id";
      assert.deepEqual(
        await recovered.$queryRawUnsafe(sql),
        await a.db.$queryRawUnsafe(sql),
      );
    }
    console.log("PASS recovered counter receipt and pending sale", counts);
    // Exercise alerts against the quarantined copy, never the active device.
    await recovered.$executeRawUnsafe(
      "INSERT INTO PendingOperation(id,registerId,staff,kind,status,payload,created) VALUES('test','R1','test','checkout','unconfirmed','{}',1)",
    );
    await recovered.$executeRawUnsafe(
      "UPDATE IsolatedOutbox SET status='review' WHERE status='pending'",
    );
    const notifications = [];
    const monitor = require("../scripts/ops.cjs").service(
      { ...cfg, jobs: [{ ...job, minutes: 5, source: path.join(evidence, "counter-evidence.db") }] },
      env,
      event => notifications.push(event.code),
    );
    assert.equal(await monitor.monitor(), false);
    assert.ok(notifications.includes("UNCONFIRMED_PAYMENT"));
    assert.ok(notifications.includes("REVIEW_REQUIRED"));
  } finally {
    await recovered.$disconnect();
  }
  for (const d of devices) {
    await d.runtime.stop();
    d.runtime = null;
  }
  // Simulate a long outage. No expiry or liveness sweep may return reserved units.
  await db.$executeRawUnsafe(
    "UPDATE StockAllocation SET created='2020-01-01T00:00:00.000Z'",
  );
  store = await start(dir, options);
  await b.boot();
  await b.login();
  assert.equal(await db.sale.count(), 1);
  assert.equal(
    (await db.inventory.findUnique({ where: { productId: q.id } })).units,
    0,
  );
  assert.equal((await b.call("device/receipt/" + receipt.id)).id, receipt.id);
  // Simulate losing the acknowledgment for this sale only.
  await b.db.$executeRawUnsafe(
    "UPDATE IsolatedOutbox SET status='pending',acknowledged=NULL WHERE id=?",
    receipt.id,
  );
  await b.view();
  for (let attempt = 0; attempt < 100; attempt++) {
    if ((await b.call("device/isolation")).outbox.length === 0) break;
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  assert.equal((await b.call("device/isolation")).outbox.length, 0);
  assert.equal(await db.sale.count(), 1);
  await b.call("allocations", {
    id: randomUUID(),
    kind: "freeze",
    counterId: a.id,
    reason: "Missing equipment",
  });
  await b.issue(v.id, 1, 409);
  // Another register operator closes R1 while the device is missing.
  const headers = {
    "x-pos-session": accessToken,
    "x-counter-id": randomUUID(),
    "Content-Type": "application/json",
  };
  const post = (url, data) =>
    fetch(store.origin + "/api/" + url, {
      method: "POST",
      headers,
      body: JSON.stringify(data),
    });
  const login = await post("login", {
    store: "store1",
    register: "R1",
    username: "manager",
    password,
  });
  headers.cookie = login.headers.get("set-cookie").split(";")[0];
  assert.equal(
    (
      await post("store1/R1/action/close", {
        id: randomUUID(),
        data: { counted: 0 },
      })
    ).status,
    200,
  );
  const replayEnv = {
    ...env,
    POS_RECOVERY_ORIGIN: store.origin,
    POS_RECOVERY_TOKEN: accessToken,
  };
  assert.equal(
    (await ops.replay(cfg, job, snapshot.local, replayEnv)).review,
    1,
  );
  assert.equal(
    (await ops.replay(cfg, job, snapshot.local, replayEnv)).review,
    1,
  );
  await a.boot();
  const history = await b.call("allocations");
  assert.equal(history.reviews[0].id, late.id);
  await b.call("allocations/resolve", {
    id: late.id,
    note: "Verified original drawer and receipt",
  });
  await b.call("allocations/resolve", {
    id: late.id,
    note: "Verified original drawer and receipt",
  });
  assert.equal((await b.call("allocations")).reviews.length, 0);
  assert.equal(await db.sale.count(), 2);
  assert.equal(await db.stockMovement.count({ where: { reason: "Sale" } }), 2);
  assert.equal(
    (await db.inventory.findUnique({ where: { productId: v.id } })).units,
    0,
  );
  assert.deepEqual(
    JSON.parse(
      (await db.receipt.findUnique({ where: { saleId: late.id } })).snapshot,
    ),
    late,
  );
  const loss = {
    id: randomUUID(),
    counterId: a.id,
    lotId: missing.id,
    kind: "writeoff",
    units: 2,
    confirm: "DESTROYED",
    reason: "Test device destroyed",
  };
  await b.call("allocations", loss, 409);
  await b.call("@login", {
    store: "store1",
    register: "R2",
    username: "admin",
    password,
    code: new TOTP({ secret }).generate({ timestamp: Date.now() + 30000 }),
  });
  await b.call("allocations", loss);
  await b.call("allocations", loss);
  assert.equal(
    (await db.inventory.findUnique({ where: { productId: destroyed.id } }))
      .units,
    0,
  );
  await b.call(
    "allocations",
    {
      id: randomUUID(),
      kind: "recover",
      counterId: a.id,
      reason: "Test recovery",
    },
    409,
  );
  assert.equal(
    (await b.view()).lots.filter((l) => l.productId === q.id).length,
    0,
  );
});
