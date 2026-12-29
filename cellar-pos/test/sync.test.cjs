const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const os = require("node:os"),
  path = require("node:path"),
  fs = require("node:fs/promises");
const { Store } = require("../apps/store-server/src/store.cjs");
const {
  worker,
  configuration,
  syncStatus,
} = require("../apps/store-server/src/sync.cjs");
const { createApp } = require("../apps/cloud-api/api.cjs");

test("outbox persists retry state, blocks invalid/conflicting deliveries and recovers lost acknowledgments", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "queue-"));
  const rows = new Map(),
    calls = [],
    token = randomUUID();
  let lost = true;
  let snapshot;
  const repository = {
    async snapshot(fields) {
      snapshot = fields;
    },
    async ingest(event) {
      calls.push(event.id);
      if (rows.has(event.id))
        return rows.get(event.id) === JSON.stringify(event)
          ? "duplicate"
          : "conflict";
      rows.set(event.id, JSON.stringify(event));
      if (lost) {
        lost = false;
        throw Error("Connection lost after commit");
      }
      return "accepted";
    },
    async audit() {},
    async updates() {
      return [];
    },
  };
  const app = createApp({
    stores: new Map([["store1", { token, repository }]]),
    reportToken: randomUUID(),
    log: () => {},
  });
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  const options = configuration(
    "http://127.0.0.1:" + server.address().port,
    token,
  );
  let store;
  async function boot() {
    store = await new Store("store1", dir).init({ seedCatalog: false });
    store.worker = worker(store, options);
  }
  try {
    await boot();
    const p = await store.command(
      randomUUID(),
      "product",
      { name: "Tea", code: "42", price: 90, stock: 4, group: "Drinks" },
      "R1",
    );
    const stock = async () =>
      store.command(
        randomUUID(),
        "stock",
        { id: p.id, delta: 1, reason: "Delivery" },
        "R1",
      );
    await stock();
    await Promise.all([store.worker.run(), store.worker.run()]);
    assert.equal(calls.length, 1);
    const failure = await syncStatus(store);
    assert.equal(failure.pending, 2);
    assert.ok(failure.problems[0].retryAt);
    await store.stop();
    await boot();
    assert.equal(
      (await syncStatus(store)).problems[0].retryAt,
      failure.problems[0].retryAt,
    );
    await store.worker.run();
    assert.equal(calls.length, 1);
    await store.worker.run(true);
    assert.equal(rows.size, 2);
    assert.equal(calls[0], calls[1]);
    assert.equal((await syncStatus(store)).pending, 0);
    assert.equal(
      await store.db.syncDelivery.count({ where: { outcome: "duplicate" } }),
      1,
    );
    await stock();
    await stock();
    const first = await store.db.syncDelivery.findFirst({
      where: { acknowledgedAt: null },
      orderBy: { sequence: "asc" },
    });
    const where = { id: first.id };
    const malformed = {
      ...JSON.parse(first.body),
      payload: { delta: 0, productId: p.id },
    };
    await store.db.syncDelivery.update({
      where,
      data: { body: JSON.stringify(malformed) },
    });
    await store.worker.run();
    const bad = await syncStatus(store);
    assert.equal(bad.problems[0].eventId, first.id);
    assert.equal(bad.problems[0].retryAt, null);
    assert.match(bad.problems[0].problem, /400/);
    assert.equal(bad.pending, 2);
    assert.equal(rows.size, 2);
    await store.db.syncDelivery.update({ where, data: { body: first.body } });
    rows.set(first.id, "conflicting data");
    await store.worker.run(true);
    assert.match((await syncStatus(store)).problems[0].problem, /conflict/);
    assert.equal(
      await store.db.syncDelivery.count({ where: { acknowledgedAt: null } }),
      2,
    );
    rows.delete(first.id);
    await store.worker.run(true);
    assert.equal((await syncStatus(store)).pending, 0);
    assert.equal(store.state.products[p.id].stock, 7);
    assert.equal(await store.db.stockMovement.count(), 4);
    // A backlog just over one page should not sit idle until the next tick.
    for (let i = 0; i < 51; i++) await stock();
    const queued = await store.db.syncDelivery.findMany({
      where: { acknowledgedAt: null },
      orderBy: [{ sequence: "asc" }, { position: "asc" }],
    });
    await store.worker.run();
    assert.deepEqual(calls.slice(-51), queued.map((row) => row.id));
    assert.equal(snapshot.pending, 0);
    await store.worker.pause(true);
    await store.stop();
    await boot();
    await store.worker.start();
    assert.equal((await syncStatus(store)).paused, true);
    await stock();
    await store.worker.run(true);
    assert.equal((await syncStatus(store)).pending, 1);
    await store.worker.pause(false);
    await store.worker.run(true);
    assert.equal((await syncStatus(store)).pending, 0);
  } finally {
    await store?.stop();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("cloud credentials stay server-side and require HTTPS outside loopback", () => {
  assert.equal(configuration("", ""), null);
  assert.throws(() =>
    configuration("http://cloud.example.invalid", randomUUID()),
  );
  assert.throws(() => configuration("https://cloud.example.invalid", ""));
  assert.throws(() =>
    configuration("https://user:secret@example.invalid", randomUUID()),
  );
});
