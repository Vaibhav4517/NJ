const fs = require("node:fs/promises"),
  path = require("node:path"),
  os = require("node:os"),
  assert = require("node:assert/strict"),
  test = require("node:test");
const { PrismaClient } = require("../generated/store-sqlite");
const { Store } = require("../apps/store-server/src/store.cjs");
const {
  initial,
  apply,
  decide,
  seed,
} = require("../packages/shared/domain.cjs");
const { randomUUID } = require("node:crypto");
test("prototype upgrade preserves receipts, stock and a cold backup", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "counter-migrate-")),
    backup = await fs.mkdtemp(path.join(os.tmpdir(), "counter-recovery-"));
  let store;
  try {
    const db = new PrismaClient({
      datasourceUrl:
        "file:" + path.join(dir, "store1.db").replaceAll("\\", "/"),
    });
    const ddl = await fs.readFile(
      path.join(
        __dirname,
        "../prisma/local/migrations/001_ledger/migration.sql",
      ),
      "utf8",
    );
    for (const q of ddl.split(";").filter((s) => s.trim()))
      await db.$executeRawUnsafe(q);
    const time = new Date().toISOString(),
      register = "R1",
      writer = randomUUID(),
      s = initial(),
      events = [];
    function event(kind, data) {
      apply(s, kind, data, register);
      events.push({
        id: randomUUID(),
        seq: events.length + 1,
        kind,
        payload: JSON.stringify(data),
        register,
        writer,
        time,
        store: "store1",
      });
    }
    event("seed", seed());
    event("open", decide(s, "open", { opening: 100 }, register, time));
    const sale = {
      id: randomUUID(),
      items: [{ id: "P1", name: "Original label", price: 50, qty: 2 }],
      time,
      shift: s.shifts.R1.id,
      register,
      total: 100,
      method: "Cash",
      received: 100,
      change: 0,
      points: 0,
    };
    event("sale", sale);
    await db.entry.createMany({ data: events });
    await db.$disconnect();
    store = await new Store("store1", dir).init();
    assert.deepEqual(
      JSON.parse((await store.db.receipt.findFirst()).snapshot),
      sale,
    );
    assert.equal(
      (await store.db.inventory.findUnique({ where: { productId: "P1" } }))
        .units,
      46,
    );
    await store.stop();
    await fs.copyFile(
      path.join(dir, "store1.db"),
      path.join(backup, "store1.db"),
    );
    store = await new Store("store1", backup).init();
    assert.equal(store.seq, 3);
    assert.equal(store.state.sales[0].id, sale.id);
    assert.equal(await store.db.syncEvent.count(), 3);
    const historical = await store.db.syncDelivery.findMany({
      where: { parentId: events[2].id },
      orderBy: { position: "asc" },
    });
    assert.deepEqual(
      historical.map((x) => JSON.parse(x.body).type),
      ["sale.completed", "inventory.moved"],
    );
  } finally {
    await store?.stop();
    await Promise.all(
      [dir, backup].map((d) => fs.rm(d, { recursive: true, force: true })),
    );
  }
});
test("indexed SQLite lookups with 10,000 products and 30,000 packs", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "counter-speed-")),
    s = await new Store("store1", dir).init();
  try {
    await s.db.$executeRawUnsafe(
      "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<10000) INSERT INTO Product SELECT 'bench-'||i,'Product '||i,'Beer',NULL,false FROM n",
    );
    await s.db.$executeRawUnsafe(
      "INSERT INTO ProductPack SELECT p.id||'-'||k.units,p.id,p.id||'-'||k.units,k.units,k.units*299 FROM Product p CROSS JOIN (SELECT 1 units UNION ALL SELECT 6 UNION ALL SELECT 12) k WHERE p.id LIKE 'bench-%'",
    );
    const ms = [];
    for (let i = 0; i < 150; i++) {
      const start = performance.now(),
        p = await s.db.productPack.findUnique({
          where: { barcode: "bench-" + (1 + i * 61) + "-6" },
          include: { Product: true },
        });
      assert.equal(p.units, 6);
      ms.push(performance.now() - start);
    }
    ms.sort((a, b) => a - b);
    t.diagnostic(
      "barcode database lookup p95 " +
        ms[Math.floor(ms.length * 0.95)].toFixed(2) +
        " ms; maximum " +
        ms.at(-1).toFixed(2) +
        " ms",
    );
    assert.ok(ms[Math.floor(ms.length * 0.95)] < 200);
    const counter = await s.db.counter.create({
      data: { id: randomUUID(), storeId: s.key },
    });
    const start = performance.now();
    await s.command(randomUUID(), "open", { opening: 5000 }, "R1");
    await s.command(
      randomUUID(),
      "sale",
      { items: [{ id: "P11", qty: 1 }], method: "Cash", received: 1000 },
      "R1",
      counter.id,
    );
    t.diagnostic(
      "open shift and cash checkout " +
        (performance.now() - start).toFixed(2) +
        " ms",
    );
  } finally {
    await s.stop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
