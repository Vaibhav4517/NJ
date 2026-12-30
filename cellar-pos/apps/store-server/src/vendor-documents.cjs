const PDF = require("pdfkit");
const money = (n) => "$" + (n / 100).toFixed(2);
function pdf(header, a) {
  return new Promise((resolve, reject) => {
    const doc = new PDF({ margin: 44 }),
      chunks = [];
    doc
      .on("data", (c) => chunks.push(c))
      .on("error", reject)
      .on("end", () => resolve(Buffer.concat(chunks)));
    const title =
      {
        PO: "Purchase order",
        GRN: "Goods received note",
        ISSUE: "Delivery discrepancy",
        INV: "Vendor invoice",
        RET: "Purchase return",
        PAY: "Payment advice",
      }[a.kind] || a.kind;
    doc
      .fillColor("#126573")
      .fontSize(20)
      .text(header)
      .fontSize(10)
      .text([a.store, process.env.STORE_ADDRESS].filter(Boolean).join("   "));
    doc
      .moveDown()
      .fillColor("#152d43")
      .fontSize(17)
      .text(title + "   " + a.number)
      .fontSize(11);
    doc
      .text([a.company, a.address].filter(Boolean).join("   "))
      .text(
        [
          a.time,
          a.employee,
          a.status === "Issued" ? "Issued - clearance pending" : a.status,
        ].join("   "),
      );
    for (const k of [
      "po",
      "grn",
      "invoice",
      "invoiceDate",
      "due",
      "reference",
      "delivery",
      "expected",
      "terms",
      "date",
      "method",
      "check",
      "checkDate",
      "cleared",
      "reason",
      "approvedBy",
    ])
      if (a[k]) doc.text(k + "   " + a[k]);
    doc.moveDown();
    for (const l of a.lines || []) {
      if (doc.y > 670) doc.addPage();
      doc
        .fontSize(10)
        .fillColor("#126573")
        .text(l.label || l.name || l.invoice || "")
        .fillColor("#152d43");
      if (l.detail) doc.text(l.detail);
      else if (a.kind === "PAY")
        doc.text(
          "Original " +
            money(l.original) +
            "   Previous " +
            money(l.previous) +
            "   Applied " +
            money(l.amount) +
            "   Due " +
            money(l.remaining),
        );
      else {
        doc.text(
          [
            l.barcode,
            "Pack " + l.units,
            "Qty " + l.qty,
            "Cost " + money(l.cost),
            "Value " + money(l.value),
            l.grn,
          ]
            .filter(Boolean)
            .join("    "),
        );
        if (l.delivered !== undefined)
          doc.text(
            "Accepted " +
              l.accepted +
              "   Damaged " +
              l.damaged +
              "   Rejected " +
              l.rejected +
              "   Missing " +
              l.missing +
              "   " +
              l.remarks,
          );
        if (l.disputed) doc.text("Disputed units " + l.disputed);
      }
      doc.moveDown(0.65);
    }
    for (const k of [
      "subtotal",
      "discount",
      "freight",
      "tax",
      "extra",
      "submitted",
      "amount",
    ])
      if (a[k] != null)
        doc
          .fontSize(k === "amount" ? 14 : 10)
          .text(k + "   " + money(a[k]), { align: "right" });
    doc.fontSize(10).text(a.notes || "");
    doc.end();
  });
}
function mailer(store, transport) {
  const db = store.db;
  let active;
  async function drain() {
    const now = new Date().toISOString();
    const row = await db.emailOutbox.findFirst({
      where: { status: "Queued", nextTry: { lte: now } },
      orderBy: { nextTry: "asc" },
    });
    if (
      !row ||
      !(
        await db.emailOutbox.updateMany({
          where: { id: row.id, status: "Queued" },
          data: { status: "Sending", attempts: { increment: 1 } },
        })
      ).count
    )
      return;
    let status = "Sent";
    try {
      const a = JSON.parse(row.snapshot);
      const result = await transport.sendMail({
        from: process.env.SMTP_FROM,
        to: row.recipient,
        subject: row.subject,
        text: row.message,
        messageId: "<" + row.id + "@cellar.local>",
        attachments: [
          {
            filename: a.number + ".pdf",
            content: await pdf(store.state.settings.header, a),
          },
        ],
      });
      if (!result.accepted?.length) status = "Failed";
    } catch (e) {
      const safe =
        ["ECONNREFUSED", "EDNS", "ENOTFOUND", "EAI_AGAIN"].includes(e.code) ||
        e.command === "CONN" ||
        (e.responseCode >= 400 && e.responseCode < 500);
      status = safe
        ? "Queued"
        : e.responseCode >= 500
          ? "Failed"
          : "Delivery Unknown";
    }
    await db.emailOutbox.update({
      where: { id: row.id },
      data: {
        status,
        nextTry: new Date(
          Date.now() + Math.min(900000, 5000 * 2 ** Math.min(row.attempts, 8)),
        ).toISOString(),
      },
    });
  }
  return () => (active ??= drain().finally(() => (active = null)));
}
async function start(store) {
  const e = process.env;
  if (e.SMTP_ENABLED !== "true" || !e.SMTP_HOST || !e.SMTP_FROM) return;
  const transport = require("nodemailer").createTransport({
    host: e.SMTP_HOST,
    port: Number(e.SMTP_PORT || 587),
    secure: e.SMTP_PORT === "465",
    requireTLS: true,
    auth: e.SMTP_USER ? { user: e.SMTP_USER, pass: e.SMTP_PASS } : undefined,
    connectionTimeout: 15000,
    socketTimeout: 30000,
  });
  await store.db.emailOutbox.updateMany({
    where: { status: "Sending" },
    data: { status: "Delivery Unknown" },
  });
  const run = mailer(store, transport);
  const timer = setInterval(
    () => run().catch(() => console.error("Vendor mail queue unavailable")),
    5000,
  );
  timer.unref();
  return () => clearInterval(timer);
}
module.exports = { pdf, mailer, start };
