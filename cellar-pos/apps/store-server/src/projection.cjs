const { packs } = require("../../../packages/shared/operations.cjs");
const fs = require("node:fs"),
  path = require("node:path");
async function project(tx, e, d, live = false) {
  const run = (sql, ...args) => tx.$executeRawUnsafe(sql, ...args);
  const { register, store, id, kind, time } = e;
  await run("INSERT OR IGNORE INTO Store VALUES (?)", store);
  await run("INSERT OR IGNORE INTO Register VALUES (?,?)", register, store);
  const movements = [];
  async function movement(product, delta, reason, key) {
    if (!delta) return;
    movements.push({ id: key, productId: product, delta, reason });
    await run(
      "INSERT INTO StockMovement VALUES (?,?,?,?,?)",
      key,
      product,
      delta,
      reason,
      time,
    );
  }
  if (kind === "seed" || kind === "product") {
    for (const p of kind === "seed" ? d : [d]) {
      const [prior] = await tx.$queryRawUnsafe(
        "SELECT units FROM Inventory WHERE productId=?",
        p.id,
      );
      await run("INSERT OR IGNORE INTO Category VALUES (?)", p.group);
      await run(
        "INSERT INTO Product VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,categoryId=excluded.categoryId,vendorId=excluded.vendorId,hidden=excluded.hidden",
        p.id,
        p.name,
        p.group,
        p.vendor || null,
        p.hidden,
      );
      if (p.taxRate != null) {
        await run(
          "INSERT INTO TaxRule VALUES (?,?) ON CONFLICT(id) DO UPDATE SET rate=excluded.rate",
          p.id,
          p.taxRate,
        );
        await run("INSERT OR REPLACE INTO ProductTax VALUES (?,?)", p.id, p.id);
      } else await run("DELETE FROM ProductTax WHERE productId=?", p.id);
      await run("UPDATE ProductPack SET barcode=NULL WHERE productId=?", p.id);
      for (const pack of packs(p))
        await run(
          "INSERT INTO ProductPack VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET barcode=excluded.barcode,units=excluded.units,price=excluded.price",
          JSON.stringify([p.id, pack.barcode]),
          p.id,
          pack.barcode,
          pack.units,
          pack.price,
        );
      await run(
        "INSERT INTO Inventory VALUES (?,?,?,1) ON CONFLICT(productId) DO UPDATE SET units=excluded.units,version=version+1",
        p.id,
        store,
        p.stock,
      );
      await movement(
        p.id,
        p.stock - Number(prior?.units ?? 0),
        prior ? "Count correction" : "Opening inventory",
        id + p.id,
      );
    }
  }
  if (kind === "stock") {
    if (
      !(await run(
        "UPDATE Inventory SET units=units+?, version=version+1 WHERE productId=? AND units+?>=0",
        d.delta,
        d.id,
        d.delta,
      ))
    )
      throw Error("Insufficient stock");
    await movement(d.id, d.delta, d.reason, id);
  }
  if (kind === "open")
    await run(
      "INSERT INTO Shift(id,registerId,employee,opening,time) VALUES (?,?,?,?,?)",
      d.id,
      register,
      d.employee ?? null,
      d.opening,
      d.time,
    );
  if (kind === "close")
    await run(
      "UPDATE Shift SET closed=?,expected=?,counted=? WHERE id=?",
      d.closed,
      d.expected,
      d.counted,
      d.id,
    );
  if (kind === "customer") {
    await run(
      "INSERT INTO Customer VALUES (?,?,?,?,?,?) ON CONFLICT(phone) DO UPDATE SET name=excluded.name,email=excluded.email,birthday=excluded.birthday,address=excluded.address,consent=excluded.consent",
      d.phone,
      d.name,
      d.email ?? null,
      d.birthday ?? null,
      d.address ?? null,
      !!d.consent,
    );
    await run(
      "INSERT OR IGNORE INTO LoyaltyAccount VALUES (?,'Member',?)",
      d.phone,
      d.points,
    );
  }
  if (kind === "hold")
    await run(
      "INSERT INTO HeldSale VALUES (?,?,?)",
      d.id,
      register,
      JSON.stringify(d),
    );
  if (kind === "discard" || d.holdId)
    await run("DELETE FROM HeldSale WHERE id=?", d.holdId || d.id);
  if (kind === "sale") {
    await run(
      "INSERT INTO Sale VALUES (?,?,?,?,?)",
      d.id,
      d.shift,
      d.phone || null,
      d.time,
      d.total,
    );
    for (const [i, line] of d.items.entries()) {
      const units = line.units ?? line.qty;
      if (
        !(await run(
          "UPDATE Inventory SET units=units-?,version=version+1 WHERE productId=? AND units>=?",
          units,
          line.id,
          units,
        ))
      )
        throw Error("Insufficient stock");
      await movement(line.id, -units, "Sale", id + "/" + i);
      if (!line.barcode)
        await run(
          "INSERT OR IGNORE INTO ProductPack VALUES (?,?,NULL,1,?)",
          "unit/" + line.id,
          line.id,
          line.price,
        );
      await run(
        "INSERT INTO SaleItem VALUES (?,?,?,?,?,?,?)",
        id + "/" + i,
        d.id,
        line.barcode
          ? JSON.stringify([line.id, line.barcode])
          : "unit/" + line.id,
        line.id,
        line.qty,
        line.price,
        line.name,
      );
    }
    for (const [i, p] of (
      d.payments ?? [{ method: d.method, amount: d.total }]
    ).entries()) {
      await run(
        "INSERT INTO Payment VALUES (?,?,?,?,?)",
        id + "/" + i,
        d.id,
        p.method,
        p.amount,
        p.reference ?? null,
      );
      if (live && p.method === "Card") {
        const updated = await run(
          "UPDATE PaymentAttempt SET status='Settled',saleId=? WHERE id=? AND saleId IS NULL AND reference=? AND registerId=? AND amount=? AND status='Approved'",
          d.id,
          p.attemptId,
          p.reference,
          register,
          p.amount,
        );
        if (updated !== 1)
          throw Error("Terminal approval already consumed or unavailable");
      }
      if (p.method === "Gift") {
        if (
          !(await run(
            "UPDATE GiftCard SET balance=balance-? WHERE code=? AND balance>=?",
            p.amount,
            p.code,
            p.amount,
          ))
        )
          throw Error("Insufficient gift balance");
        await run(
          "INSERT INTO GiftCardTransaction VALUES (?,?,?,?)",
          id + "/" + i,
          p.code,
          d.id,
          -p.amount,
        );
      }
    }
    if (d.phone) {
      await run(
        "UPDATE LoyaltyAccount SET points=points+?,tier=COALESCE(?,tier) WHERE phone=?",
        d.points,
        d.tier ?? null,
        d.phone,
      );
      await run(
        "INSERT INTO LoyaltyTransaction VALUES (?,?,?,?)",
        id,
        d.phone,
        d.id,
        d.points,
      );
    }
    if (d.approvedBy)
      await run(
        "INSERT INTO ManagerApproval(saleId,employee,amount,time) VALUES (?,?,?,?)",
        d.id,
        d.approvedBy,
        d.discount,
        d.time,
      );

    await run("INSERT INTO Receipt VALUES (?,?)", d.id, JSON.stringify(d));
  }
  if (kind === "coupon")
    await run(
      "INSERT OR REPLACE INTO Coupon VALUES (?,?,?,?)",
      d.code,
      d.percent,
      d.expiry,
      d.minimum,
    );
  if (kind === "reward")
    await run(
      "INSERT INTO Reward VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,cost=excluded.cost",
      d.id,
      d.name,
      d.cost,
    );
  if (kind === "points" || kind === "redeem") {
    if (
      !(await run(
        "UPDATE LoyaltyAccount SET points=points+? WHERE phone=? AND points+?>=0",
        d.delta,
        d.phone,
        d.delta,
      ))
    )
      throw Error("Insufficient points");
    await run(
      "INSERT INTO LoyaltyTransaction VALUES (?,?,NULL,?)",
      id,
      d.phone,
      d.delta,
    );
    if (d.reward)
      await run(
        "INSERT INTO RewardRedemption VALUES (?,?,?,?)",
        id,
        d.phone,
        d.reward,
        time,
      );
  }
  if (kind === "vendor")
    await run(
      "INSERT INTO Vendor(id,name,contact,terms) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,contact=excluded.contact,terms=excluded.terms",
      d.id,
      d.name,
      d.contact,
      d.terms,
    );
  if (kind === "bill")
    await run(
      "INSERT INTO VendorBill(id,vendorId,invoice,amount,balance,due) VALUES (?,?,?,?,?,?)",
      d.id,
      d.vendor,
      d.invoice,
      d.amount,
      d.balance,
      d.due,
    );
  if (kind === "vendor" && d.opening) {
    const b = d.opening;
    await run(
      "INSERT INTO VendorBill(id,vendorId,invoice,amount,balance,due) VALUES(?,?,?,?,?,?)",
      b.id,
      b.vendor,
      b.invoice,
      b.amount,
      b.balance,
      b.due,
    );
  }
  if (kind === "purchase") {
    for (const a of d.docs)
      await run(
        "INSERT INTO PurchaseDocument(id,vendorId,number,kind,status,time,body,checkKey) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,body=excluded.body",
        a.id,
        a.vendor,
        a.number,
        a.kind,
        a.status,
        a.time,
        JSON.stringify(a),
        a.checkKey ?? null,
      );
    for (const l of d.links)
      await run(
        "INSERT INTO VendorProduct(vendorId,productId,barcode,body) VALUES(?,?,?,?) ON CONFLICT(vendorId,productId,barcode) DO UPDATE SET body=excluded.body",
        l.vendor,
        l.product,
        l.barcode,
        JSON.stringify(l),
      );
    for (const [i, m] of d.moves.entries()) {
      if (
        !(await run(
          "UPDATE Inventory SET units=units+?,version=version+1 WHERE productId=? AND units+? BETWEEN 0 AND 2147483647",
          m.delta,
          m.product,
          m.delta,
        ))
      )
        throw Error("Invalid inventory change");
      await movement(
        m.product,
        m.delta,
        m.delta > 0 ? "Delivery" : "Adjustment",
        id + "/" + i,
      );
    }
    for (const b of d.bills) {
      if (d.op === "invoice")
        await run(
          "INSERT INTO VendorBill(id,vendorId,invoice,amount,balance,due) VALUES(?,?,?,?,?,?)",
          b.id,
          b.vendor,
          b.invoice,
          b.amount,
          b.balance,
          b.due,
        );
      else if (
        !(await run(
          "UPDATE VendorBill SET balance=? WHERE id=? AND vendorId=?",
          b.balance,
          b.id,
          b.vendor,
        ))
      )
        throw Error("Missing vendor bill");
    }
    if (d.cash)
      await run(
        "INSERT INTO Payout(id,shiftId,employee,amount,reason,vendorId) VALUES(?,?,?,?,?,?)",
        id,
        d.cash.shift,
        d.employee,
        d.cash.amount,
        d.cash.reason,
        d.vendor,
      );
    if (d.op === "pay")
      for (const l of d.docs[0].lines) {
        if (d.cash)
          await run(
            "INSERT INTO VendorPaymentAllocation(payoutId,billId,amount) VALUES(?,?,?)",
            id,
            l.bill,
            l.amount,
          );
        else
          await run(
            "INSERT INTO PurchaseAllocation(paymentId,billId,amount) VALUES(?,?,?)",
            id,
            l.bill,
            l.amount,
          );
      }
    if (d.mail) await tx.emailOutbox.create({ data: d.mail });
  }
  if (kind === "refund") {
    for (const [i, line] of d.items.entries()) {
      if (
        !(await run(
          "UPDATE Inventory SET units=units+?,version=version+1 WHERE productId=?",
          line.units,
          line.id,
        ))
      )
        throw Error("Missing inventory");
      await movement(line.id, line.units, "Refund", id + "/" + i);
    }
  }
  if (kind === "payout" || kind === "refund") {
    await run(
      "INSERT INTO Payout(id,shiftId,employee,amount,reason) VALUES (?,?,?,?,?)",
      id,
      d.shift,
      d.employee ?? null,
      d.amount,
      d.reason,
    );
    if (d.bill) {
      if (
        !(await run(
          "UPDATE VendorBill SET balance=balance-? WHERE id=? AND balance>=?",
          d.amount,
          d.bill,
          d.amount,
        ))
      )
        throw Error("Invoice balance changed");
      await run(
        "INSERT INTO VendorPaymentAllocation(payoutId,billId,amount) VALUES (?,?,?)",
        id,
        d.bill,
        d.amount,
      );
    }
  }
  if (kind === "giftIssue") {
    await run(
      "INSERT INTO GiftCard VALUES (?,?,?)",
      d.code,
      d.balance,
      d.expiry,
    );
    await run(
      "INSERT INTO GiftCardTransaction VALUES (?,?,NULL,?)",
      id,
      d.code,
      d.balance,
    );
  }
  if (kind === "settings" || kind === "seed") {
    const settings =
      kind === "seed"
        ? require("../../../packages/shared/domain.cjs").initial().settings
        : d;
    const old = await tx.$queryRawUnsafe(
      "SELECT config FROM StoreSettings WHERE storeId=?",
      store,
    );
    const oldCode = old[0] && JSON.parse(old[0].config).coupon;
    if (oldCode && oldCode !== settings.coupon)
      await run("DELETE FROM Coupon WHERE code=?", oldCode);
    await run(
      "INSERT OR REPLACE INTO StoreSettings VALUES (?,?)",
      store,
      JSON.stringify(settings),
    );
    await run(
      "INSERT OR REPLACE INTO TaxRule VALUES ('standard',?)",
      settings.tax,
    );
    for (const t of settings.tiers ?? [])
      await run(
        "UPDATE LoyaltyTier SET threshold=?,multiplier=? WHERE name=?",
        t.threshold,
        t.multiplier,
        t.name,
      );
    await run(
      "INSERT OR REPLACE INTO Coupon VALUES (?,?,?,?)",
      settings.coupon,
      settings.couponPercent,
      settings.expiry || null,
      settings.minimum ?? 0,
    );
  }
  await run(
    "INSERT INTO AuditLog(id,employee,action,time) VALUES (?,?,?,?)",
    id,
    d.employee ?? null,
    kind === "purchase"
      ? "purchase " + d.op + " " + (d.docs[0]?.number || d.mail?.documentId)
      : kind,
    time,
  );
  await run(
    "INSERT INTO SyncEvent(id,registerId,version) VALUES (?,?,?)",
    id,
    register,
    e.seq,
  );
  if (live) {
    const data = require("./outbox.cjs").deliveries(e, d, movements);
    if (data.length) await tx.syncDelivery.createMany({ data });
  }
}
async function migrate(db) {
  const [existing] = await db.$queryRawUnsafe(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='SyncEvent'",
  );
  if (existing) return;
  const sql = fs.readFileSync(
    path.join(
      __dirname,
      "../../../prisma/local/migrations/003_operations/migration.sql",
    ),
    "utf8",
  );
  await db.$transaction(
    async (tx) => {
      for (const statement of sql
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean))
        await tx.$executeRawUnsafe(statement);
      for (const e of await tx.entry.findMany({ orderBy: { seq: "asc" } }))
        await project(tx, e, JSON.parse(e.payload));
    },
    { timeout: 300000 },
  );
}
module.exports = { migrate, project };
