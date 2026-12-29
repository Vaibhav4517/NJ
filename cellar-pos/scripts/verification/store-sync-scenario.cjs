const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Secret, TOTP } = require("otpauth");
const { PrismaClient } = require("../../generated/store-sqlite");
const { start } = require("../../apps/store-server/src/api.cjs");
const { configuration } = require("../../apps/store-server/src/sync.cjs");
const { approve } = require("../../apps/cloud-api/repository.cjs");

async function scenario(origin, token, clients) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sync-store-"));
  const store = "store3",
    register = "R1",
    accessToken = randomUUID(),
    counter = randomUUID();
  const db = new PrismaClient({
    datasourceUrl:
      "file:" + path.join(dir, store + ".db").replaceAll("\\", "/"),
  });
  const cloud = clients[2];
  const password = randomUUID(),
    secret = new Secret();
  process.env.ADMIN_PASSWORD = password;
  process.env.ADMIN_TOTP_SECRET = secret.base32;
  let server, cookie;
  async function call(route, data, status = 200) {
    const response = await fetch(
      server.origin + (route === "/login" ? "/api" : "/api/store3/R1") + route,
      {
        headers: {
          "Content-Type": "application/json",
          "x-pos-session": accessToken,
          "x-counter-id": counter,
          cookie: cookie || "",
        },
        method: data ? "POST" : "GET",
        body: data && JSON.stringify(data),
      },
    );
    const body = await response.json();
    assert.equal(response.status, status, route + " " + (body.error || ""));
    if (response.headers.has("set-cookie"))
      cookie = response.headers.get("set-cookie").split(";")[0];
    return body;
  }
  let step = -1;
  async function boot(url) {
    server = await start(dir, {
      storeIds: [store],
      registers: [register],
      accessToken,
      dist: null,
      port: 0,
      seedCatalog: false,
      sync: configuration(url, token),
    });
    await call("/login", {
      store,
      register,
      username: "admin",
      password,
      code: new TOTP({ secret }).generate({
        timestamp: Date.now() + 30000 * step++,
      }),
    });
  }
  const act = (kind, data, id = randomUUID(), status = 200) =>
    call("/action/" + kind, { id, data }, status);
  const publish = (kind, patch, baseVersion, productId = null) =>
    approve(cloud, store, {
      id: randomUUID(),
      approvedBy: "integration",
      store,
      kind,
      baseVersion,
      productId,
      patch,
    });
  async function waitFor(check) {
    for (let i = 0; i < 140; i++) {
      const status = await call("/sync");
      if (check(status)) return status;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const status = await call("/sync");
    assert.fail(
      "Sync timeout: " +
        JSON.stringify(status.problems) +
        " pending " +
        status.pending,
    );
  }
  try {
    await boot("http://127.0.0.1:1");
    const p = await act("product", {
      code: "901",
      price: 500,
      name: "Soda",
      group: "Mixers",
      stock: 5,
    });
    await act("open", { opening: 0 });
    const saleIds = [randomUUID(), randomUUID()];
    const sales = [];
    for (const id of saleIds)
      sales.push(
        await act(
          "sale",
          { items: [{ id: p.id, qty: 1 }], method: "Cash", received: 1000 },
          id,
        ),
      );
    await act("stock", { id: p.id, delta: 3, reason: "Delivery" });
    await act("close", { counted: sales[0].total * 2 });
    const before = await call("/sync");
    assert.equal(before.pending, 7);
    assert.ok(before.problems.some((p) => p.retryAt));
    assert.equal(
      await cloud.reportingEvent.count({ where: { id: { in: saleIds } } }),
      0,
    );
    await server.stop();
    server = null;
    console.log(
      "PASS two offline sales, adjustment and close persisted before shutdown",
    );
    await publish("product", { price: 700 }, 1, p.id);
    await publish("tax", { tax: 10000 }, 0);
    await publish("configuration", { header: "Central Store" }, 1);
    const stale = await publish("product", { price: 100 }, 1, p.id);
    await boot(origin);
    const status = await waitFor(
      (s) => !s.pending && s.reviews === 1 && s.lastDownload,
    );
    assert.ok(status.lastSync);
    const reports = require("../../apps/cloud-api/repository.cjs").repository(
      cloud,
      store,
    );
    const from = new Date(sales[0].time),
      until = new Date(+new Date(sales[1].time) + 60000);
    let overview;
    for (let n = 0; n < 100; n++) {
      overview = await reports.overview(from, until);
      if (
        overview.snapshot?.lowStock.some(
          (item) => item.id === p.id && item.stock === 6,
        )
      )
        break;
      await new Promise((resolve) => setTimeout(resolve, 350));
    }
    assert.ok(
      overview.snapshot?.lowStock.some(
        (item) => item.id === p.id && item.stock === 6,
      ),
    );
    assert.equal(overview.sales, 2);
    assert.equal(overview.totalCents, sales[0].total * 2);
    assert.equal(overview.shifts.length, 1);
    assert.equal(overview.snapshot.pending, 0);
    assert.equal(overview.snapshot.needsReview, true);
    for (const sale of sales)
      assert.equal(
        overview.receipts.find((r) => r.receiptId === sale.id).taxCents,
        sale.tax,
      );
    assert.equal(
      (await reports.overview(new Date(+from - 1000), from)).sales,
      0,
    );
    console.log(
      "PASS dashboard snapshot, dated totals, receipts and closed shift",
    );
    assert.equal(status.issue.id, stale.id);
    assert.match(status.issue.detail, /Version conflict/);
    const state = await call("/state");
    assert.equal(state.products[p.id].price, 700);
    assert.equal(state.products[p.id].version, 2);
    assert.equal(state.products[p.id].stock, 6);
    assert.equal(state.settings.tax, 10000);
    assert.equal(state.settings.header, "Central Store");
    assert.equal(
      (await call("/quote", { items: [{ id: p.id, qty: 1 }] })).total,
      770,
    );
    await act(
      "product",
      { ...p, previousVersion: 1, previousStock: 6, price: 200 },
      randomUUID(),
      409,
    );
    for (const receipt of sales)
      assert.deepEqual(await call("/receipts/" + receipt.id), receipt);
    const local = await db.syncDelivery.findMany({
      orderBy: [{ sequence: "asc" }, { position: "asc" }],
    });
    assert.equal(local.length, 7);
    assert.ok(local.every((r) => r.acknowledgedAt && r.outcome === "accepted"));
    assert.equal(
      await db.syncEvent.count({
        where: { id: { in: saleIds }, acknowledgedAt: { not: null } },
      }),
      2,
    );
    const cloudOrder = await cloud.syncAudit.findMany({
      where: { eventId: { in: local.map((r) => r.id) }, outcome: "accepted" },
      orderBy: { id: "asc" },
    });
    assert.deepEqual(
      cloudOrder.map((x) => x.eventId),
      local.map((r) => r.id),
    );
    const totals = async () => ({
      count: await cloud.reportingEvent.count({
        where: { id: { in: saleIds } },
      }),
      cents: (
        await cloud.reportingEvent.aggregate({
          where: { id: { in: saleIds } },
          _sum: { totalCents: true },
        })
      )._sum.totalCents,
      stock: (
        await cloud.inventoryMovement.aggregate({
          where: { productId: p.id },
          _sum: { delta: true },
        })
      )._sum.delta,
      moves: await cloud.inventoryMovement.count({
        where: { productId: p.id },
      }),
    });
    const expected = {
      count: 2,
      cents: sales[0].total * 2,
      stock: 6,
      moves: 4,
    };
    assert.deepEqual(await totals(), expected);
    for (const other of clients.filter((x) => x !== cloud))
      assert.equal(
        await other.reportingEvent.count({ where: { id: { in: saleIds } } }),
        0,
      );
    // Simulate restoring a backup taken before any local acknowledgment.
    await server.stop();
    server = null;
    await db.syncDelivery.updateMany({
      data: { acknowledgedAt: null, outcome: null },
    });
    await db.syncEvent.updateMany({ data: { acknowledgedAt: null } });
    await boot(origin);
    await waitFor((s) => s.pending === 0);
    assert.equal(
      await db.syncDelivery.count({ where: { outcome: "duplicate" } }),
      7,
    );
    assert.deepEqual(await totals(), expected);
    assert.equal(await db.receivedUpdate.count(), 4);
    assert.equal((await call("/state")).products[p.id].stock, 6);
    await call("/sync/reviews/" + stale.id + "/resolve", {
      action: "keep-local",
    });
    assert.equal((await call("/sync")).reviews, 0);
    console.log(
      "PASS ordered restart recovery, correct store totals, full replay, approved patches, conflict review and immutable receipts",
    );
  } finally {
    await server?.stop();
    await db.$disconnect();
    await fs.rm(dir, { recursive: true, force: true });
  }
}
module.exports = { scenario };
