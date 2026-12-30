const { packs } = require("../../../packages/shared/operations.cjs");
const { pdf } = require("./vendor-documents.cjs");
const money = (n) => "$" + (n / 100).toFixed(2);
function view(store, q) {
  const s = store.state,
    v = q.vendor,
    match = (x) => !v || x.vendor === v,
    day = new Date().toISOString().slice(0, 10);
  const vendors = Object.values(s.vendors),
    bills = Object.values(s.bills)
      .filter(match)
      .map((b) => {
        const a = s.purchases[b.id],
          days = Math.max(0, (Date.parse(day) - Date.parse(b.due)) / 86400000);
        return {
          ...b,
          invoiceDate: a?.invoiceDate,
          appliedCredit: b.appliedCredit || 0,
          paid: b.voided ? 0 : b.amount - b.balance - (b.appliedCredit || 0),
          days,
          po: a?.lines[0].po,
          submitted: a?.submitted,
          status: b.voided
            ? "Voided"
            : !b.balance
              ? "Paid"
              : b.amount !== b.balance
                ? "Partially Paid"
                : "Unpaid",
          disputed: a?.status === "Disputed",
          free: b.balance - (b.pending || 0),
        };
      });
  const docs = Object.values(s.purchases).filter(match).reverse(),
    orders = docs.filter((a) => a.kind === "PO"),
    pending = orders.filter((a) =>
      ["Approved", "Sent", "Partially Received"].includes(a.status),
    );
  const delivered = docs
    .filter((a) => a.kind === "GRN")
    .flatMap((a) =>
      a.lines.map((l, index) => {
        const k = a.id + "/" + index,
          billed = s.invoiced[k] || 0;
        return {
          ...l,
          company: a.company,
          index,
          receipt: a.id,
          grn: a.number,
          po: a.po,
          time: a.time,
          billed,
          left: l.accepted - billed - (s.unbilledReturns[k] || 0),
          returnable: l.accepted - (s.returned[k] || 0),
        };
      }),
    );
  const payments = docs.filter((a) => a.kind === "PAY"),
    paid = payments.filter((a) => ["Settled", "Cleared"].includes(a.status));
  const sum = (xs, f) => xs.reduce((t, x) => t + f(x), 0);
  const due = (f) => money(sum(bills.filter(f), (b) => b.balance));
  const summary = {
    Outstanding: due(() => true),
    "Due today": due((b) => b.due === day),
    "Due in 7 days": due(
      (b) => b.due > day && Date.parse(b.due) - Date.parse(day) <= 604800000,
    ),
    Overdue: due((b) => b.days > 0),
    "Pending checks": money(sum(bills, (b) => b.pending || 0)),
    "Available to pay": money(sum(bills, (b) => b.free)),
    "Pending deliveries": pending.length,
    "Received not billed": money(sum(delivered, (l) => l.left * l.cost)),
    "Paid this month": money(
      sum(
        paid.filter(
          (a) =>
            a.method !== "Credit" &&
            (a.cleared || a.date).slice(0, 7) === day.slice(0, 7),
        ),
        (a) => a.amount,
      ),
    ),
    Purchases: money(sum(delivered, (l) => l.value)),
    Paid: money(
      sum(
        bills.filter((b) => !b.voided),
        (b) => b.paid,
      ),
    ),
    "Approved credit": money(
      sum(
        docs.filter((a) => a.kind === "RET" && a.remaining),
        (a) => a.remaining,
      ),
    ),
    "Last delivery": delivered[0]?.time.slice(0, 10) || "—",
    "Last payment": paid[0]?.date || "—",
  };
  const balances = new Map();
  const statement = s.vendorLedger.filter(match).map((x) => {
    const balance = (balances.get(x.vendor) || 0) + x.delta;
    balances.set(x.vendor, balance);
    return {
      company: s.vendors[x.vendor].name,
      date: x.time,
      type: x.type,
      reference: x.ref,
      amount: x.amount,
      debit: x.delta < 0 ? -x.delta : 0,
      credit: x.delta > 0 ? x.delta : 0,
      balance,
      employee: x.employee,
      notes: x.notes,
    };
  });
  const reports = {
    Statement: statement,
    Outstanding: bills.filter((b) => b.balance),
    Overdue: bills.filter((b) => b.balance && b.days),
    Aging: bills
      .filter((b) => b.balance)
      .map((b) => ({
        ...b,
        bucket: !b.days
          ? "Current"
          : b.days <= 30
            ? "1-30"
            : b.days <= 60
              ? "31-60"
              : b.days <= 90
                ? "61-90"
                : "91+",
      })),
    "Purchase orders": orders,
    "Pending deliveries": pending,
    "Goods received": docs.filter((a) => a.kind === "GRN"),
    "Purchase history": delivered,
    "Cost history": delivered,
    "Price comparison": Object.values(s.supplies).map((l) => ({
      ...l,
      company: s.vendors[l.vendor].name,
    })),
    Payments: payments,
    Checks: payments.filter((a) => a.method === "Check"),
    Damaged: delivered.filter((l) => l.damaged || l.rejected),
    Returns: docs.filter((a) => a.kind === "RET"),
    Unbilled: delivered.filter((l) => l.left),
  };
  const inRange = (a) => {
    const date = (a.date || a.time || a.lastDate || a.due || "").slice(0, 10);
    return (!q.from || date >= q.from) && (!q.to || date <= q.to);
  };
  if (q.report) {
    if (!Object.hasOwn(reports, q.report)) throw Error("Unknown report");
    return reports[q.report]
      .filter(inRange)
      .map((a) =>
        Object.fromEntries(
          Object.entries(a).filter(
            ([k, x]) => typeof x !== "object" && x !== undefined,
          ),
        ),
      );
  }
  const term = String(q.term || "").toLowerCase(),
    offset = Math.max(0, Number(q.offset) || 0);
  const includes = (x) =>
    !term || JSON.stringify(x).toLowerCase().includes(term);
  const slice = (xs) => xs.slice(offset, offset + 40);

  const productRows = [];
  for (const p of Object.values(s.products)) {
    if (p.hidden) continue;
    for (const k of packs(p)) {
      const prior = s.supplies[JSON.stringify([v, p.id, k.barcode])];
      if (
        q.search
          ? [p.name, p.code, k.barcode, prior?.sku, prior?.vendorBarcode].some(
              (t) => t?.toLowerCase().includes(String(q.search).toLowerCase()),
            )
          : prior || p.vendor === v
      )
        productRows.push({
          ...prior,
          product: p.id,
          name: p.name,
          barcode: k.barcode,
          units: k.units,
          stock: p.stock,
          size: p.size,
        });
    }
    if (productRows.length >= 60) break;
  }
  const filtered = docs.filter(
    (a) =>
      inRange(a) &&
      includes(a) &&
      (!q.kind || a.kind === q.kind) &&
      (!q.check || a.method === "Check") &&
      (!q.pending || pending.includes(a)),
  );
  const invoices = bills.filter(
    (b) =>
      inRange(b) &&
      includes(b) &&
      (!q.status ||
        b.status === q.status ||
        (q.status === "Disputed" && b.disputed) ||
        (q.status === "Overdue" && b.days && b.balance)),
  );
  return {
    returnBills: bills
      .filter((b) => !b.voided && s.purchases[b.id])
      .map(({ id, invoice }) => ({ id, invoice })),
    vendors,
    summary,
    products: productRows,
    docs: slice(filtered),
    bills: slice(invoices),
    open: bills.filter((b) => b.free).slice(0, 100),
    received: delivered.filter((l) => l.left || l.returnable).slice(0, 100),
    credits: docs.filter((x) => x.kind === "RET" && x.remaining),
    reportNames: Object.keys(reports),
    count: filtered.length,
    billCount: invoices.length,
  };
}
function routes(app, base) {
  app.get(base + "/purchasing", async (req, res) => {
    if (!["Admin", "Manager"].includes(req.staff.role))
      return res.status(403).json({ error: "Management access required" });
    const s = req.store.state,
      q = req.query;
    if (q.document || q.report) {
      const rows = q.report ? view(req.store, q) : null;
      const a = rows
        ? {
            kind: q.report,
            number: req.store.key,
            company: s.vendors[q.vendor]?.name,
            time: new Date().toISOString(),
            lines: rows.map((row) => ({
              label: row.number || row.reference || row.invoice || row.name,
              detail: Object.entries(row)
                .map(([k, x]) => k + " " + x)
                .join("   "),
            })),
          }
        : s.purchases[q.document];
      if (!a?.kind) throw Error("Unknown document");
      if (q.pdf)
        return res.json({
          pdf: (await pdf(s.settings.header, a)).toString("base64"),
        });
      if (rows) {
        const offset = Math.max(0, Number(q.offset) || 0);
        return res.json({
          rows: q.csv ? rows : rows.slice(offset, offset + 40),
          count: rows.length,
        });
      }
      const history = await req.store.db.$queryRawUnsafe(
        "SELECT time, json_extract(payload,'$.op') as action,json_extract(payload,'$.employee') as employee FROM Entry WHERE kind='purchase' AND EXISTS(SELECT 1 FROM json_each(Entry.payload,'$.docs') WHERE json_extract(value,'$.id')=?) ORDER BY seq DESC LIMIT 40",
        a.id,
      );
      const mail = await req.store.db.emailOutbox.findMany({
        where: { documentId: a.id },
        orderBy: { nextTry: "desc" },
        take: 20,
        select: { recipient: true, status: true, attempts: true },
      });
      return res.json({ history, mail });
    }
    const result = view(req.store, q);
    if (q.kind && !q.term && !q.check && !q.from && !q.to) {
      const page = await req.store.db.purchaseDocument.findMany({
        where: {
          kind: q.kind,
          vendorId: q.vendor || undefined,
          status: q.pending
            ? { in: ["Approved", "Sent", "Partially Received"] }
            : undefined,
        },
        orderBy: [{ time: "desc" }, { id: "desc" }],
        skip: Math.max(0, Number(q.offset) || 0),
        take: 40,
        select: { body: true },
      });
      result.docs = page.map((r) => JSON.parse(r.body));
    }
    res.json(result);
  });
}
module.exports = { view, routes };
