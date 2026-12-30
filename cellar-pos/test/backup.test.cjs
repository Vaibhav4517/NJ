const test = require("node:test");
const assert = require("node:assert/strict");
const f = require("node:fs/promises"),
  path = require("node:path");
const { randomBytes, randomUUID } = require("node:crypto");
const { Store } = require("../apps/store-server/src/store.cjs");
const { backup, restore, archives } = require("../scripts/backup.cjs");

test("Live store WAL restore drill retains catalog, sale, stock, pending deliveries and secrets", async (t) => {
  const dir = await f.mkdtemp(
    path.join(require("node:os").tmpdir(), "backup-"),
  );
  const file = (name) => path.join(dir, name);
  const env = { POS_BACKUP_KEY: randomBytes(32).toString("hex") };
  const config = {
    work: file("work"),
    local: file("archives"),
    offsite: file("other-volume"),
    keep: 2,
  };
  const job = {
    type: "store",
    store: "store1",
    name: "shop",
    source: file("store1.db"),
  };
  const original = await new Store("store1", dir, ["R1"]).init({
    seedCatalog: false,
  });
  let copy;
  t.after(async () => {
    await original.stop();
    await copy?.stop();
    await f.rm(dir, { recursive: true, force: true });
  });
  await original.db.$queryRawUnsafe("PRAGMA journal_mode=WAL");
  const counter = randomUUID();
  await original.db.counter.create({
    data: { id: counter, storeId: "store1" },
  });
  const act = (kind, data) =>
    original.command(randomUUID(), kind, data, "R1", counter);
  const p = await act("product", {
    name: "Test Soda",
    price: 300,
    stock: 8,
    code: "870",
    group: "Mixers",
  });
  await act("open", { opening: 1000 });
  const sale = await act("sale", {
    method: "Cash",
    items: [{ id: p.id, qty: 2 }],
    received: 1000,
  });
  const supplier = await act("vendor", { name: "Backup Supply" });
  const order = await act("purchase", {
    op: "order",
    vendor: supplier.id,
    lines: [
      {
        product: p.id,
        barcode: require("../packages/shared/operations.cjs").packs(p)[0]
          .barcode,
        qty: 2,
        cost: 77,
      },
    ],
  });
  const events = await original.db.syncDelivery.findMany({
    orderBy: { id: "asc" },
  });
  assert.ok(events.length > 0 && events.every((e) => !e.acknowledgedAt));
  const result = await backup(config, job, env);
  assert.equal(result.counts.pending, events.length);
  const remote = path.join(config.offsite, path.basename(result.local));
  const encrypted = await f.readFile(remote);
  assert.ok(
    !encrypted.includes("Test Soda") && !encrypted.includes("SQLite format"),
  );
  await act("stock", { id: p.id, delta: 3, reason: "Delivery" });
  const dest = file("replacement");
  assert.deepEqual(
    await restore(config, job, remote, dest, env),
    result.counts,
  );
  await assert.rejects(restore(config, job, remote, dest, env), /EEXIST/);
  copy = await new Store("store1", dest, ["R1"]).init();
  assert.deepEqual(copy.state.purchases[order.docs[0].id], order.docs[0]);
  assert.equal(copy.state.products[p.id].stock, 6);
  assert.equal(copy.state.products[p.id].name, p.name);
  assert.equal(
    (await copy.db.inventory.findUnique({ where: { productId: p.id } })).units,
    6,
  );
  assert.deepEqual(
    JSON.parse(
      (await copy.db.receipt.findUnique({ where: { saleId: sale.id } }))
        .snapshot,
    ),
    sale,
  );
  assert.deepEqual(
    await copy.db.syncDelivery.findMany({ orderBy: { id: "asc" } }),
    events,
  );
  assert.equal(await copy.db.sale.count(), 1);
  const { createApp } = require("../apps/cloud-api/api.cjs");
  const token = randomUUID(),
    received = new Set();
  const receiver = createApp({
    stores: new Map([
      [
        "store1",
        {
          token,
          repository: {
            async ingest(e) {
              if (received.has(e.id)) return "duplicate";
              received.add(e.id);
              return "accepted";
            },
          },
        },
      ],
    ]),
  }).listen(0, "127.0.0.1");
  await require("node:events").once(receiver, "listening");
  try {
    const args = [
      config,
      job,
      remote,
      {
        ...env,
        POS_RECOVERY_TOKEN: token,
        POS_RECOVERY_ORIGIN: "http://127.0.0.1:" + receiver.address().port,
      },
    ];
    const { replay } = require("../scripts/backup.cjs");
    assert.equal((await replay(...args)).accepted, events.length);
    assert.equal((await replay(...args)).duplicate, events.length);
    assert.deepEqual([...received].sort(), events.map((e) => e.id).sort());
  } finally {
    receiver.close();
  }
  console.log("PASS restored store", result.counts);
  await assert.rejects(
    restore(config, { ...job, store: "store2" }, remote, file("wrong"), env),
  );
  encrypted[encrypted.length - 1] ^= 1;
  await f.writeFile(file("bad"), encrypted);
  await assert.rejects(restore(config, job, file("bad"), file("broken"), env));
  await assert.rejects(f.stat(file("broken")), /ENOENT/);
  const secret = randomUUID(),
    settings = { type: "config", name: "settings", source: file("settings") };
  await f.writeFile(settings.source, secret);
  for (let i = 0; i < 3; i++) await backup(config, settings, env);
  const kept = await archives(config.offsite, settings);
  assert.equal(kept.length, 2);
  assert.equal((await archives(config.local, settings)).length, 2);
  assert.equal((await archives(config.offsite, job)).length, 1);
  await restore(
    config,
    settings,
    path.join(config.offsite, kept[0]),
    file("private"),
    env,
  );
  assert.equal(
    await f.readFile(file("private/recovered-config"), "utf8"),
    secret,
  );
  assert.deepEqual(await f.readdir(config.work), []);
});
