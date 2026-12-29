const test = require("node:test"),
  assert = require("node:assert/strict");
const fs = require("node:fs/promises"),
  os = require("node:os"),
  path = require("node:path");
const { randomUUID } = require("node:crypto");
const { Store } = require("../apps/store-server/src/store.cjs");
test("SQLite persists offline orders, serializes competing sales and handles replay", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "cellar-test-"));
  let a, b;
  try {
    a = await new Store("store1", directory).init();
    b = await new Store("store2", directory).init();
    const counter = await a.db.counter.create({
      data: { id: randomUUID(), storeId: a.key },
    });
    await a.command(randomUUID(), "open", { opening: 100 }, "R1");
    await a.command(
      randomUUID(),
      "stock",
      { id: "P7", reason: "Count correction", delta: -199 },
      "R1",
    );
    const id = randomUUID(),
      payload = {
        items: [{ id: "P7", qty: 1 }],
        method: "Cash",
        received: 500,
        ageVerified: true,
      };
    const results = await Promise.allSettled([
      a.command(id, "sale", payload, "R1", counter.id),
      a.command(randomUUID(), "sale", payload, "R1", counter.id),
    ]);
    assert.equal(results[0].status, "fulfilled");
    assert.equal(results[1].status, "rejected");
    await a.stop();
    a = await new Store("store1", directory).init();
    assert.equal(
      (await a.command(id, "sale", payload, "R1", counter.id)).id,
      results[0].value.id,
    );
    assert.equal(a.state.products.P7.stock, 0);
    assert.equal(b.state.products.P7.stock, 200);
    assert.equal(a.state.sales.length, 1);
    assert.equal(a.seq, 4);
  } finally {
    await a?.stop();
    await b?.stop();
    await fs.rm(directory, { recursive: true, force: true });
  }
});
