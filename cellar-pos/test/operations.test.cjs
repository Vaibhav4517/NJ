const test = require("node:test"),
  assert = require("node:assert/strict");
const { Store } = require("../apps/store-server/src/store.cjs");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises"),
  os = require("node:os"),
  path = require("node:path");

test("packs, tenders, immutable receipts, loyalty, invoices and rollback against SQLite", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "counter-accept-"));
  const store = await new Store("store1", dir).init();
  const counter = await store.db.counter.create({
    data: { id: randomUUID(), storeId: store.key },
  });
  const act = (k, b, id = randomUUID()) =>
    store.command(id, k, b, "R1", counter.id);
  try {
    await act("open", { opening: 10000 });
    const product = {
      name: "Bundle",
      code: "4444",
      group: "Beer",
      price: 250,
      stock: 12,
      packs: [{ barcode: "B6", units: 6, price: 900 }],
    };
    const p = await act("product", product);
    await assert.rejects(
      act("product", { ...product, code: "4445" }),
      /barcode/,
    );
    await act("customer", { name: "Taylor", phone: "5551234000" });
    await act("giftIssue", { code: "STORE-GIFT", balance: 800 });
    const cart = {
      items: [{ id: p.id, barcode: "B6", qty: 2 }],
      phone: "5551234000",
      fixedDiscount: 100,
      exempt: true,
      portions: 3,
    };
    const held = await act("hold", cart);
    cart.holdId = held.id;
    await assert.rejects(
      act("sale", {
        ...cart,
        payments: [{ method: "Gift", amount: 1700, code: "STORE-GIFT" }],
      }),
      /balance/,
    );
    await assert.rejects(act("sale", { ...cart, method: "Card" }));
    const attemptId = randomUUID();
    await store.db.paymentAttempt.create({
      data: {
        id: attemptId,
        registerId: "R1",
        amount: 1000,
        status: "Approved",
        reference: "OK-451",
      },
    });
    const key = randomUUID(),
      order = {
        ...cart,
        payments: [
          { method: "Gift", amount: 300, code: "STORE-GIFT" },
          { method: "Card", attemptId, amount: 1000, reference: "OK-451" },
          { method: "Cash", amount: 400, received: 1000 },
        ],
      };
    const sale = await act("sale", order, key);
    assert.deepEqual(sale.portions, [567, 567, 566]);
    assert.equal(sale.change, 600);
    assert.equal(sale.total, 1700);
    assert.equal(store.state.products[p.id].stock, 0);
    assert.equal(store.state.gifts["STORE-GIFT"].balance, 500);
    assert.equal(store.state.customers[cart.phone].points, 17);
    assert.equal((await act("sale", order, key)).id, sale.id);
    await act("stock", { id: p.id, reason: "Delivery", delta: 6 });
    await act("product", { ...product, id: p.id, name: "Changed", stock: 6 });
    assert.equal(
      JSON.parse(
        (await store.db.receipt.findUnique({ where: { saleId: sale.id } }))
          .snapshot,
      ).items[0].name,
      "Bundle",
    );
    const reward = await act("reward", { name: "Bag", cost: 12 });
    await act("redeem", { phone: cart.phone, reward: reward.id });
    await assert.rejects(
      act("redeem", { phone: cart.phone, reward: reward.id }),
      /points/,
    );
    const vendor = await act("vendor", { name: "Supplier" }),
      bill = await act("bill", {
        vendor: vendor.id,
        due: "2027-01-10",
        invoice: "T1",
        amount: 3000,
      });
    await act("payout", { bill: bill.id, amount: 600, reason: "Invoice T1" });
    assert.equal(store.state.bills[bill.id].balance, 2400);
    await assert.rejects(
      act("payout", { bill: bill.id, amount: 3000, reason: "Invoice T1" }),
    );
    const counts = () =>
      Promise.all(
        [
          "entry",
          "sale",
          "saleItem",
          "payment",
          "receipt",
          "stockMovement",
          "syncEvent",
          "syncDelivery",
          "auditLog",
          "commandMetadata",
        ].map((table) => store.db[table].count()),
      );
    const before = await counts();
    await store.db.$executeRawUnsafe(
      "CREATE TRIGGER reject_receipt BEFORE INSERT ON Receipt BEGIN SELECT RAISE(ABORT,'injected test failure'); END",
    );
    await assert.rejects(
      act("sale", {
        items: [{ id: p.id, qty: 1 }],
        method: "Cash",
        received: 500,
      }),
      /injected test failure/,
    );
    assert.deepEqual(await counts(), before);
    assert.equal(store.state.products[p.id].stock, 6);
    await assert.rejects(
      store.db.receipt.update({
        where: { saleId: sale.id },
        data: { snapshot: "{}" },
      }),
    );
    assert.deepEqual(
      JSON.parse(
        (
          await store.db.receipt.findUnique({
            where: { saleId: sale.id },
          })
        ).snapshot,
      ),
      sale,
    );
    assert.equal(
      (await store.db.inventory.findUnique({ where: { productId: p.id } }))
        .units,
      6,
    );
    const close = await act("close", { counted: 9800 });
    assert.equal(close.expected, 9800);
  } finally {
    await store.stop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
