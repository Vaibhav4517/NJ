const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs/promises");
const { randomUUID } = require("node:crypto");
const { openCache } = require("../apps/counter/desktop/cache.cjs");
const { PrismaClient } = require("../generated/store-sqlite");
const { initial, decide } = require("../packages/shared/domain.cjs");

test("counter SQLite snapshot, indexed lookup, restart, rollback, stale clock and pending sale recovery", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "counter-cache-"));
  const config = {
    storeId: "shop",
    counterId: randomUUID(),
    serverOrigin: "http://localhost:41790",
  };
  let cache;
  try {
    cache = await openCache(dir, config);
    assert.equal((await cache.status()).stale, true);
    const product = decide(initial(), "product", {
      name: "Cider 1L",
      group: "Cider",
      code: "01",
      price: 400,
      stock: 24,
      restricted: true,
      taxRate: 7500,
      packs: [
        { barcode: "01001", units: 1, price: null },
        { barcode: "02001", units: 6, price: 2050 },
        { barcode: "03001", units: 12, price: null },
      ],
    });
    assert.deepEqual(
      product.packs.map((x) => x.price),
      [400, 2050, 4800],
    );
    const snapshot = {
      revision: "A",
      products: [product],
      settings: { tax: 6600, age: 21 },
    };
    await cache.replace(snapshot);
    const synced = await cache.status();
    assert.equal(synced.stale, false);
    assert.equal((await cache.status(synced.lastSuccess + 30001)).stale, true);
    assert.equal(await cache.barcode("0200"), null);
    assert.equal((await cache.barcode("02001")).price, 2050);
    assert.deepEqual(
      (await cache.search({ q: "CIDe" }, "Cashier")).productIds,
      [product.id],
    );
    const updated = {
      ...product,
      name: "Reserve",
      price: 500,
      packs: [{ barcode: "000999", price: 500, units: 1 }],
    };
    await cache.replace({ ...snapshot, revision: "B", products: [updated] });
    assert.equal(await cache.barcode("02001"), null);
    assert.equal((await cache.barcode("000999")).product.restricted, true);
    await assert.rejects(
      cache.replace({ ...snapshot, products: [product, product] }),
    );
    assert.equal((await cache.status()).revision, "B");
    const cart = { items: [{ id: updated.id, qty: 1 }] },
      id = randomUUID();
    await cache.save("R1", cart);
    await cache.begin("R1", "Pat", { id, data: { ...cart, pin: "123456" } });
    await cache.close();
    cache = await openCache(dir, config);
    const restored = await cache.restore("R1");
    assert.deepEqual(restored.cart, cart);
    assert.equal(restored.attempt.id, id);
    assert.deepEqual(JSON.parse(restored.attempt.signature), cart);
    assert.equal((await cache.barcode("000999")).product.taxRate, 7500);
    assert.equal((await cache.status()).revision, "B");
    await assert.rejects(
      cache.begin("R1", "Pat", { id: randomUUID(), data: cart }),
    );
    const receipt = {
      register: "R1",
      id: randomUUID(),
      total: 500,
      time: new Date().toISOString(),
    };
    await cache.remember("R1", receipt, id);
    await cache.remember("R1", { ...receipt, total: 1 });
    assert.deepEqual(await cache.restore("R1"), { cart: null, attempt: null });
    assert.deepEqual(await cache.receipt("R1", receipt.id), receipt);
    assert.equal(await cache.receipt("R2", receipt.id), null);
    const db = new PrismaClient({
      datasourceUrl: "file:" + cache.file.replaceAll("\\", "/"),
    });
    try {
      const [device] = await db.$queryRawUnsafe("SELECT * FROM Device");
      assert.equal(device.counterId, config.counterId);
      assert.equal(JSON.parse(device.taxSettings).tax, 6600);
      for (const [table, key] of [
        ["CachedProduct", "id"],
        ["CachedProduct", "name"],
        ["CachedBarcode", "barcode"],
        ["ReceiptCopy", "id"],
      ]) {
        const [plan] = await db.$queryRawUnsafe(
          "EXPLAIN QUERY PLAN SELECT * FROM " + table + " WHERE " + key + "=?",
          "test",
        );
        assert.match(plan.detail, /INDEX/);
      }
    } finally {
      await db.$disconnect();
    }
    if (process.platform === "win32") {
      const acl = require("node:child_process").execFileSync(
        path.join(process.env.SystemRoot, "System32", "icacls.exe"),
        [cache.file],
        { encoding: "utf8", windowsHide: true },
      );
      assert.match(acl, /:\(I\)\(F\)/);
      assert.doesNotMatch(acl, /Everyone:|BUILTIN\\Users:/i);
    } else assert.equal((await fs.stat(cache.file)).mode & 0o777, 0o600);
  } finally {
    await cache?.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
