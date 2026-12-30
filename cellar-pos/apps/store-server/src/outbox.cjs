const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

// Derived from immutable movement keys, including during upgrade or backup replay.
function movementId(store, key) {
  const hex = createHash("sha256")
    .update(JSON.stringify([store, "movement", key]))
    .digest("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    "8" + hex.slice(13, 16),
    "a" + hex.slice(17, 20),
    hex.slice(20, 32),
  ].join("-");
}
function deliveries(entry, d, movements) {
  const { store, register, id, kind, time, seq } = entry;
  const rows = [];
  function push(key, type, payload) {
    const event = {
      id: key.toLowerCase(),
      storeId: store,
      register,
      occurredAt: time,
      type,
      payload,
    };
    rows.push({
      id: event.id,
      parentId: id,
      sequence: seq,
      position: rows.length,
      body: JSON.stringify(event),
    });
  }
  if (kind === "purchase" && !d.mail)
    push(id, "purchase.recorded", {
      operation: d.op,
      vendorId: d.vendor,
      documentId: d.docs[0].id,
      amount: d.docs[0].amount ?? 0,
    });
  if (kind === "sale")
    push(id, "sale.completed", {
      totalCents: d.total,
      receiptId: d.id,
      taxCents: d.tax,
    });
  if (kind === "close")
    push(id, "shift.closed", {
      shiftId: d.id,
      expectedCents: d.expected,
      countedCents: d.counted,
    });
  for (const { id: key, productId, delta, reason } of movements) {
    push(kind === "stock" ? id : movementId(store, key), "inventory.moved", {
      productId,
      delta,
      sourceId: id,
      reason,
    });
  }
  return rows;
}

async function migrateOutbox(db) {
  const exists = await db.$queryRawUnsafe(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='SyncDelivery'",
  );
  if (exists.length) return;
  const migration = fs.readFileSync(
    path.join(
      __dirname,
      "../../../prisma/local/migrations/008_sync/migration.sql",
    ),
    "utf8",
  );
  await db.$transaction(
    async (tx) => {
      for (const sql of migration
        .split(";")
        .map((x) => x.trim())
        .filter(Boolean))
        await tx.$executeRawUnsafe(sql);
      const events = await tx.syncEvent.findMany({
        where: {
          acknowledgedAt: null,
          Entry: {
            kind: {
              in: ["seed", "sale", "stock", "product", "close", "purchase"],
            },
          },
        },
        include: { Entry: true },
        orderBy: { version: "asc" },
      });
      for (const { Entry: e } of events) {
        const d = JSON.parse(e.payload);
        let keys = [];
        if (e.kind === "seed") keys = d.map((p) => e.id + p.id);
        if (e.kind === "product") keys = [e.id + d.id];
        if (e.kind === "stock") keys = [e.id];
        if (e.kind === "purchase") keys = d.moves.map((_, i) => e.id + "/" + i);
        if (e.kind === "sale") keys = d.items.map((_, i) => e.id + "/" + i);
        const movements = keys.length
          ? await tx.stockMovement.findMany({ where: { id: { in: keys } } })
          : [];
        const byId = new Map(movements.map((m) => [m.id, m]));
        const data = deliveries(
          e,
          d,
          keys.map((k) => byId.get(k)).filter(Boolean),
        );
        if (data.length) await tx.syncDelivery.createMany({ data });
      }
    },
    { timeout: 300000 },
  );
}
module.exports = { deliveries, migrateOutbox };
