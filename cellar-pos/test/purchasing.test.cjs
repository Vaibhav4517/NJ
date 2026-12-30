const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs/promises"),
  path = require("node:path"),
  os = require("node:os"),
  { randomUUID: uuid } = require("node:crypto");
const { Store } = require("../apps/store-server/src/store.cjs");
test("Mock offline mail recovers once with a PDF, stable message ID and no real SMTP", async (t) => {
  const { a, buy, order } = await fixture(t);
  const po = await order();
  const mail = await buy("email", {
    ref: po.id,
    revision: po.revision,
    recipient: "office@example.test",
    subject: "Order",
  });
  let sent = 0;
  const tick = require("../apps/store-server/src/vendor-documents.cjs").mailer(
    a,
    {
      async sendMail(x) {
        assert.match(x.messageId, new RegExp(mail.mail.id));
        assert.equal(
          x.attachments[0].content.subarray(0, 4).toString(),
          "%PDF",
        );
        if (!sent++)
          throw Object.assign(Error("offline"), { code: "ECONNREFUSED" });
        return { accepted: [x.to] };
      },
    },
  );
  await tick();
  assert.equal((await a.db.emailOutbox.findFirst()).status, "Queued");
  await a.db.emailOutbox.updateMany({ data: { nextTry: "" } });
  await Promise.all([tick(), tick()]);
  assert.equal((await a.db.emailOutbox.findFirst()).status, "Sent");
  assert.equal(sent, 2);
});
test("Charge arithmetic, unbilled sales eligibility, draft receipt and legacy vendor account", async (t) => {
  const { a, act, buy, order, receive, vendor } = await fixture(t);
  const p = await order(),
    stock = a.state.products.P1.stock;
  const draft = await buy("saveReceiving", {
    ref: p.id,
    revision: p.revision,
    lines: [{ delivered: 10 }],
  });
  assert.equal(a.state.products.P1.stock, stock);
  const grn = (await receive(draft.docs[0], 10)).docs[0];
  assert.equal(a.state.products.P1.stock, stock + 10);
  const body = {
    invoice: "x",
    invoiceDate: "2026-01-01",
    discount: 1,
    freight: 3,
    tax: 4,
    lines: [{ receipt: grn.id, index: 0, qty: 10, cost: 10000 }],
  };
  const inv = await buy("invoice", body);
  assert.equal(inv.docs[0].amount, 100006);
  await assert.rejects(buy("invoice", { ...body, invoice: "X" }));
  const old = await act("bill", {
    vendor,
    invoice: "old",
    amount: 100,
    due: "2026-01-01",
  });
  await buy("pay", {
    amount: 100,
    method: "Bank transfer",
    lines: [{ bill: old.id, amount: 100 }],
  });
  assert.equal(a.state.bills[old.id].balance, 0);
  for (const row of await a.db.syncDelivery.findMany())
    assert.ok(
      require("../apps/cloud-api/events.cjs").parseEvent(
        JSON.parse(row.body),
        "store1",
      ),
    );
});
test("Splitting cases preserves cents and stock until actual delivery", async (t) => {
  const { a, buy, order } = await fixture(t);
  const p = await order(12),
    start = a.state.products.P1.stock;
  const split = (
    await buy("split", {
      ref: p.id,
      index: 0,
      revision: p.revision,
      notes: "Loose bottles",
    })
  ).docs[0];
  assert.equal(
    split.lines.reduce((x, l) => x + l.qty * l.cost, 0),
    p.amount,
  );
  assert.equal(a.state.products.P1.stock, start);
  await buy("receive", {
    ref: p.id,
    revision: split.revision,
    lines: split.lines.map((l, i) => ({ delivered: i ? 0 : 3 })),
  });
  assert.equal(a.state.products.P1.stock, start + 3);
});
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "buy-"));
  let a = await new Store("store1", dir).init();
  t.after(async () => {
    await a.stop();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const act = (kind, data, id = uuid(), r = "R1") =>
    a.command(id, kind, { ...data, employee: "Manager" }, r);
  const vendor = (await act("vendor", { name: "Example Supply", days: 7 })).id;
  const buy = (op, data = {}, id, r) =>
    act("purchase", { vendor, op, ...data }, id, r);
  const order = async (units = 1) => {
    const barcode = require("../packages/shared/operations.cjs")
      .packs(a.state.products.P1)
      .find((x) => x.units === units).barcode;
    const draft = (
      await buy("order", {
        lines: [{ product: "P1", barcode, qty: 10, cost: 10000 }],
      })
    ).docs[0];
    return (await buy("approve", { ref: draft.id, revision: 1 })).docs[0];
  };
  const receive = (po, q, damaged = 0, id, r) =>
    buy(
      "receive",
      { ref: po.id, revision: po.revision, lines: [{ delivered: q, damaged }] },
      id,
      r,
    );
  return {
    a,
    act,
    buy,
    order,
    receive,
    vendor,
    async restart() {
      await a.stop();
      a = await new Store("store1", dir).init();
      return a;
    },
  };
}
test("No stock on approval, receiving rollback, case conversion, replay and command conflicts", async (t) => {
  const { a, buy, order, receive, restart } = await fixture(t);
  const start = a.state.products.P1.stock,
    po = await order(12);
  assert.equal(a.state.products.P1.stock, start);
  assert.deepEqual(a.state.bills, {});
  await a.db.$executeRawUnsafe(
    "CREATE TRIGGER failReceipt BEFORE INSERT ON StockMovement BEGIN SELECT RAISE(ABORT,'interrupted'); END",
  );
  await assert.rejects(receive(po, 10));
  assert.equal(a.state.products.P1.stock, start);
  await a.db.$executeRawUnsafe("DROP TRIGGER failReceipt");
  const id = uuid(),
    first = await receive(po, 7, 2, id);
  assert.deepEqual(await receive(po, 7, 2, id), first);
  await assert.rejects(receive(po, 8, 2, id));
  assert.equal(a.state.products.P1.stock, start + 60);
  const results = await Promise.allSettled(
    ["R1", "R2"].map((r) => receive(first.docs[1], 5, 0, uuid(), r)),
  );
  assert.equal(results.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(a.state.products.P1.stock, start + 120);
  assert.equal(Object.values(a.state.supplies)[0].actual, 10000);
  const state = JSON.stringify(a.state);
  assert.equal(JSON.stringify((await restart()).state), state);
});
test("Invoice dispute, concurrent partial payments, check reservation and bounce, return and credit", async (t) => {
  const { a, act, buy, order, receive, vendor, restart } = await fixture(t);
  const po = await order(),
    first = await receive(po, 6),
    g = first.docs[0];
  assert.equal(first.docs[1].lines[0].accepted, 6);
  const next = (await receive(first.docs[1], 4)).docs[0];
  const data = {
    invoice: "A1",
    invoiceDate: "2026-01-01",
    lines: [
      { receipt: g.id, index: 0, qty: 8, cost: 10000 },
      { receipt: next.id, index: 0, qty: 4, cost: 10000 },
    ],
  };
  const bill = (await buy("invoice", data)).docs[0];
  assert.equal(bill.status, "Disputed");
  assert.equal(bill.amount, 100000);
  await assert.rejects(buy("invoice", data));
  const balance = () => a.state.bills[bill.id].balance;
  await act("open", { opening: 100000 });
  const pay = (amount, method = "ACH", extra = {}) =>
    buy("pay", { amount, method, ...extra });
  await pay(40000, "Cash");
  assert.equal(balance(), 60000);
  await assert.rejects(pay(70000));
  const check = (await pay(60000, "Check", { bank: "Main", check: "100" }))
    .docs[0];
  assert.equal(balance(), 60000);
  await assert.rejects(pay(1));
  await assert.rejects(
    act("payout", { bill: bill.id, amount: 1, reason: "Duplicate" }),
  );
  await buy("check", {
    ref: check.id,
    revision: 1,
    status: "Cleared",
    notes: "verified",
  });
  assert.equal(balance(), 0);
  await buy("check", {
    ref: check.id,
    revision: 2,
    status: "Bounced",
    notes: "rejected",
  });
  assert.equal(balance(), 60000);
  const start = a.state.products.P1.stock;
  const credit = (
    await buy("return", {
      receipt: g.id,
      index: 0,
      bill: bill.id,
      qty: 1,
      reason: "Damaged",
      reference: "CR1",
      status: "Credit",
    })
  ).docs[0];
  assert.equal(a.state.products.P1.stock, start - 1);
  await pay(10000, "Credit", { credit: credit.id });
  const results = await Promise.allSettled([pay(50000), pay(50000)]);
  assert.equal(results.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(balance(), 0);
  assert.equal(a.state.payouts.length, 1);
  assert.equal((await restart()).state.bills[bill.id].balance, 0);
});
