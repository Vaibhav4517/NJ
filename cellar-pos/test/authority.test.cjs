const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { Secret, TOTP } = require("otpauth");
const { Store } = require("../apps/store-server/src/store.cjs");
const { start } = require("../apps/store-server/src/api.cjs");
const { PrismaClient } = require("../generated/store-sqlite");

test("two registered counters share stock, retry one sale and retain its receipt, ledger and pending event", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "store-authority-"));
  const secret = new Secret(),
    password = randomUUID();
  process.env.ADMIN_PASSWORD = password;
  process.env.ADMIN_TOTP_SECRET = secret.base32;
  const options = {
    accessToken: randomUUID(),
    storeIds: ["shop5"],
    registers: ["R1", "R2"],
    port: 0,
    dist: null,
  };
  let server = await start(dir, options);
  const db = new PrismaClient({
    datasourceUrl: "file:" + path.join(dir, "shop5.db").replaceAll("\\", "/"),
  });
  function client(register) {
    const id = randomUUID();
    let cookie = "";
    const call = async (route, body, status = 200, identity = id, signal) => {
      const response = await fetch(
        server.origin +
          (route.startsWith("/api/")
            ? route
            : "/api/shop5/" + register + route),
        {
          signal,
          method: body ? "POST" : "GET",
          headers: {
            "x-pos-session": options.accessToken,
            "x-counter-id": identity,
            cookie,
            "Content-Type": "application/json",
          },
          body: body && JSON.stringify(body),
        },
      );
      const result = await response.json();
      if (status)
        assert.equal(
          response.status,
          status,
          route + " " + (result.error ?? ""),
        );
      if (response.headers.has("set-cookie"))
        cookie = response.headers.get("set-cookie").split(";")[0];
      return result;
    };
    const action = (kind, data, status = 200, key = randomUUID()) =>
      call("/action/" + kind, { id: key, data }, status);
    return { id, call, action };
  }
  const a = client("R1"),
    b = client("R2");
  try {
    const registered = await a.call("/api/counters", { id: a.id });
    assert.deepEqual(await a.call("/api/counters", { id: a.id }), registered);
    await b.call("/api/counters", { id: b.id });
    await a.call("/api/login", {
      store: "shop5",
      register: "R1",
      username: "admin",
      password,
      code: new TOTP({ secret }).generate(),
    });
    await a.call("/api/staff", {
      username: "second",
      role: "Cashier",
      register: "R2",
      enabled: true,
      password,
    });
    await b.call("/api/login", {
      store: "shop5",
      register: "R2",
      username: "second",
      password,
    });
    await a.call("/shift", undefined, 403, b.id);
    await a.action("open", { opening: 1000 });
    await b.action("open", { opening: 3000 });
    const product = {
      name: "Dry cider",
      group: "Cider",
      price: 199,
      code: "981",
      stock: 6,
      packs: [{ barcode: "X6", units: 6, price: 999 }],
    };
    await b.action("product", product, 403);
    await a.action("product", { ...product, price: 1.25 }, 400);
    const p = await a.action("product", product);
    assert.equal((await b.call("/products?q=cider"))[0].id, p.id);
    assert.equal((await b.call("/barcode/X6")).price, 999);
    await b.call("/barcode/X", undefined, 404);
    const phone = "5555551212";
    await a.action("customer", { name: "Sam", phone });
    await a.action("points", { phone, delta: 5, reason: "Opening bonus" });
    await b.action("points", { phone, delta: 100, reason: "Bonus" }, 403);
    const order = {
      items: [{ id: p.id, barcode: "X6", qty: 1, price: 1 }],
      method: "Cash",
      phone,
      received: 1100,
      total: 1,
      tax: 0,
    };
    const quote = await b.call("/quote", order);
    assert.deepEqual([quote.subtotal, quote.tax, quote.total], [999, 66, 1065]);
    const held = await b.action("hold", order);
    assert.equal((await b.call("/holds"))[0].id, held.id);
    assert.deepEqual(await a.call("/holds"), []);
    await b.action("discard", { id: held.id });
    const countBefore = await db.syncEvent.count();
    await a.call("/action/sale", { data: order }, 400);
    await a.call("/action/sale", { id: randomUUID(), data: order }, 400, "");
    await a.call(
      "/api/another/R1/action/sale",
      { id: randomUUID(), data: order },
      404,
    );
    for (const qty of [0, -1, 1.5, "1", null, 10000]) {
      const rejected = await a.action(
        "sale",
        {
          ...order,
          items: [{ id: p.id, qty }],
        },
        400,
      );
      assert.match(rejected.error, /quantity/i);
    }
    assert.equal(await db.syncEvent.count(), countBefore);
    const keys = [randomUUID(), randomUUID()];
    const results = await Promise.all(
      [a, b].map((c, i) => c.action("sale", order, null, keys[i])),
    );
    const winner = results.findIndex((x) => x.id);
    assert.equal(results.filter((x) => x.id).length, 1);
    assert.equal(await db.syncEvent.count(), countBefore + 1);
    assert.equal(await db.receipt.count(), 1);
    assert.equal(await db.saleItem.count(), 1);
    assert.equal(
      await db.entry.findUnique({ where: { id: keys[1 - winner] } }),
      null,
    );
    assert.match(results[1 - winner].error, /stock/i);
    const clientWon = [a, b][winner],
      sale = results[winner];
    assert.equal(sale.total, 1065);
    assert.equal(
      (await clientWon.action("sale", order, 200, keys[winner])).id,
      sale.id,
    );
    await clientWon.action(
      "sale",
      { ...order, received: 1200 },
      409,
      keys[winner],
    );
    assert.deepEqual(await clientWon.call("/receipts/" + sale.id), sale);
    assert.equal((await a.call("/customers/" + phone)).points, 15);
    assert.equal((await b.call("/barcode/X6")).product.stock, 0);
    await a.action("product", { ...product, id: p.id, previousStock: 6 }, 400);
    await a.action("payout", { amount: 10, reason: "Supplies" });
    assert.equal(
      (await a.action("close", { counted: 0 })).expected,
      990 + (winner === 0 ? 1065 : 0),
    );
    assert.equal(await db.sale.count(), 1);
    assert.equal(await db.payment.count(), 1);
    assert.equal(
      await db.stockMovement.count({ where: { productId: p.id, delta: -6 } }),
      1,
    );
    const metadata = await db.commandMetadata.findUnique({
      where: { id: keys[winner] },
    });
    assert.equal(metadata.counterId, clientWon.id);
    const outbox = await db.syncEvent.findMany({
      where: { acknowledgedAt: null },
      orderBy: { version: "asc" },
    });
    assert.equal(outbox.length, await db.entry.count());
    assert.equal(outbox.filter((x) => x.id === keys[winner]).length, 1);
    assert.equal(await db.auditLog.count(), outbox.length);
    assert.deepEqual(await db.$queryRawUnsafe("PRAGMA foreign_key_check"), []);
    await t.test(
      "two HTTP counters compete for the final single unit",
      async () => {
        await a.action("open", { opening: 0 });
        await a.action("stock", { id: p.id, delta: 1, reason: "Delivery" });
        const single = {
          items: [{ id: p.id, qty: 1 }],
          method: "Cash",
          received: 500,
        };
        const before = await db.syncEvent.count();
        const pair = await Promise.all(
          [a, b].map((c) => c.action("sale", single, null)),
        );
        assert.equal(pair.filter((x) => x.id).length, 1);
        assert.match(pair.find((x) => x.error).error, /stock/i);
        assert.equal(await db.sale.count(), 2);
        assert.equal(await db.receipt.count(), 2);
        assert.equal(await db.payment.count(), 2);
        assert.equal(await db.syncEvent.count(), before + 1);
        assert.equal(
          (await db.inventory.findUnique({ where: { productId: p.id } })).units,
          0,
        );
      },
    );

    const retryId = randomUUID();
    const ticket = {
      items: [{ id: p.id, qty: 1 }],
      method: "Cash",
      received: 500,
    };
    await a.action("stock", { id: p.id, delta: 2, reason: "Delivery" });
    await t.test(
      "concurrent identical submissions return one sale",
      async () => {
        const submit = () => b.action("sale", ticket, 200, retryId);
        const [first, second] = await Promise.all([submit(), submit()]);
        assert.deepEqual(first, second);
        assert.equal(await db.sale.count(), 3);
        assert.equal((await b.call("/barcode/X6")).product.stock, 1);
      },
    );

    const lostId = randomUUID();
    await t.test(
      "client times out after commit and retries without another deduction",
      async (t) => {
        const controller = new AbortController();
        const command = Store.prototype.command;
        // Hold back the HTTP response until the client aborts, after SQLite commits.
        const hook = t.mock.method(
          Store.prototype,
          "command",
          async function (...args) {
            const sale = await command.apply(this, args);
            if (args[0] === lostId) {
              await new Promise((resolve) => setTimeout(resolve, 20));
              controller.abort(
                new DOMException("Response timeout", "TimeoutError"),
              );
            }
            return sale;
          },
        );
        await assert.rejects(
          b.call(
            "/action/sale",
            { id: lostId, data: ticket },
            200,
            b.id,
            controller.signal,
          ),
          { name: "TimeoutError" },
        );
        hook.mock.restore();
        const recovered = await b.call("/completed/" + lostId);
        assert.ok(recovered.id);
        assert.deepEqual(
          await b.action("sale", ticket, 200, lostId),
          recovered,
        );
        assert.equal(await db.sale.count(), 4);
        assert.equal(await db.receipt.count(), 4);
        assert.equal((await b.call("/barcode/X6")).product.stock, 0);
      },
    );
    const pending = await db.syncEvent.count();
    await server.stop();
    server = null;
    await assert.rejects(
      start(dir, { ...options, storeIds: ["another"] }),
      /store/i,
    );
    server = await start(dir, options);
    assert.deepEqual(await a.call("/api/counters", { id: a.id }), registered);
    assert.equal(await db.counter.count(), 2);
    await b.call("/api/login", {
      store: "shop5",
      register: "R2",
      username: "second",
      password,
    });
    assert.equal((await b.call("/customers/" + phone)).points, 15);
    assert.equal((await b.call("/barcode/X6")).product.stock, 0);
    assert.equal((await b.call("/shift")).opening, 3000);
    assert.equal(
      (await db.receipt.findUnique({ where: { saleId: sale.id } })).snapshot,
      JSON.stringify(sale),
    );
    assert.equal(
      await db.syncEvent.count({ where: { acknowledgedAt: null } }),
      pending,
    );
    assert.deepEqual(
      await b.action("sale", ticket, 200, lostId),
      await b.call("/completed/" + lostId),
    );
  } finally {
    await server?.stop();
    await db.$disconnect();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
