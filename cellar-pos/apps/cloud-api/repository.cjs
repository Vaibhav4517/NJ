const { isDeepStrictEqual } = require("node:util");
class Conflict extends Error {}

async function bind(db, store) {
  await db.$transaction(async (tx) => {
    const other = { where: { store: { not: store } }, select: { id: true } };
    if (
      (await tx.entry.findFirst(other)) ||
      (await tx.reportingEvent.findFirst(other))
    )
      throw Error("Database contains another store");
    await tx.storeBinding.createMany({
      data: [{ slot: 1, store }],
      skipDuplicates: true,
    });
    await verify(tx, store);
  });
}
async function verify(db, store) {
  const bound = await db.storeBinding.findUnique({ where: { slot: 1 } });
  if (bound?.store !== store)
    throw Error("Database is not provisioned for this store");
}

async function approve(db, store, request) {
  const data = require("../../packages/shared/updates.cjs").validateUpdate(
    request,
    store,
  );
  return db.$transaction(async (tx) => {
    // Serialize publishers so lower cursor values cannot commit after higher ones.
    await tx.$queryRawUnsafe(
      'SELECT "slot" FROM "StoreBinding" WHERE "slot"=1 FOR UPDATE',
    );
    await verify(tx, store);
    return tx.approvedUpdate.create({ data });
  });
}

function repository(db, store) {
  async function audit(outcome, eventId = null, tx = db) {
    await tx.syncAudit.create({ data: { store, eventId, outcome } });
  }
  async function ingest(event) {
    if (event.store !== store) throw Error("Store mismatch");
    const { id, register, occurredAt, payload, type } = event;
    try {
      return await db.$transaction(async (tx) => {
        await verify(tx, store);
        // PostgreSQL waits for any concurrent insert of the same key to commit.
        const { count } = await tx.syncEvent.createMany({
          data: [event],
          skipDuplicates: true,
        });
        if (!count) {
          const saved = await tx.syncEvent.findUniqueOrThrow({ where: { id } });
          const { receivedAt, ...original } = saved;
          if (!isDeepStrictEqual(original, event)) throw new Conflict();
          await audit("duplicate", id, tx);
          return "duplicate";
        }
        // Retain sale IDs ingested before the sync journal was introduced.
        const legacy = await tx.reportingEvent.findUnique({ where: { id } });
        if (
          legacy &&
          (type !== "sale.completed" ||
            legacy.store !== store ||
            legacy.register !== register ||
            +legacy.occurredAt !== +occurredAt ||
            legacy.totalCents !== payload.totalCents)
        )
          throw new Conflict();
        if (type === "sale.completed" && !legacy)
          await tx.reportingEvent.create({
            data: {
              id,
              register,
              store,
              occurredAt,
              totalCents: payload.totalCents,
            },
          });
        else if (type === "inventory.moved")
          await tx.inventoryMovement.create({
            data: {
              eventId: id,
              productId: payload.productId,
              delta: payload.delta,
            },
          });
        else if (type === "shift.closed")
          await tx.shiftClose.create({ data: { eventId: id, ...payload } });
        const outcome = legacy ? "duplicate" : "accepted";
        await audit(outcome, id, tx);
        return outcome;
      });
    } catch (error) {
      if (!(error instanceof Conflict) && error.code !== "P2002") throw error;
      await audit("conflict", id);
      return "conflict";
    }
  }
  return {
    ingest,
    audit,
    async updates(after) {
      await verify(db, store);
      return db.approvedUpdate.findMany({
        where: { store, cursor: { gt: after } },
        orderBy: { cursor: "asc" },
        take: 50,
      });
    },
    async status(id) {
      await verify(db, store);
      return db.syncEvent.findFirst({
        where: { id, store },
        select: { id: true, type: true, receivedAt: true },
      });
    },
    async health() {
      await verify(db, store);
      const row = await db.storeSnapshot.findUnique({
        where: { store },
        select: {
          pending: true,
          lastUpload: true,
          receivedAt: true,
          needsReview: true,
        },
      });
      return {
        configured: true,
        pending: row?.pending ?? null,
        lastUpload: row?.lastUpload ?? null,
        lastContact: row?.receivedAt ?? null,
        needsReview: row?.needsReview ?? false,
      };
    },
    async snapshot(fields) {
      await verify(db, store);
      const data = { ...fields, receivedAt: new Date() };
      await db.storeSnapshot.upsert({
        where: { store },
        create: { store, ...data },
        update: data,
      });
    },
    async overview(from, until) {
      // One PostgreSQL statement keeps all sections on the same snapshot and
      // avoids a network round trip per section on distant store databases.
      const [result] = await db.$queryRaw`
        SELECT totals.*,
          (SELECT jsonb_agg(r ORDER BY r."occurredAt" DESC, r.id DESC)
           FROM (
             SELECT t.id, t.register, t."occurredAt" AT TIME ZONE 'UTC' AS "occurredAt",
                    t."totalCents", e.payload->'receiptId' AS "receiptId",
                    e.payload->'taxCents' AS "taxCents"
             FROM "ReportingEvent" t LEFT JOIN "SyncEvent" e
               ON e.id=t.id AND e.store=t.store AND e.type='sale.completed'
             WHERE t.store=b.store AND t."occurredAt" >= (${from}::timestamptz AT TIME ZONE 'UTC') AND t."occurredAt" < (${until}::timestamptz AT TIME ZONE 'UTC')
             ORDER BY t."occurredAt" DESC, t.id DESC LIMIT 10
           ) r) AS receipts,
          (SELECT jsonb_agg(to_jsonb(r) - 'eventId' ORDER BY r."occurredAt" DESC, r."eventId" DESC)
           FROM (
             SELECT c."eventId", c."shiftId", c."expectedCents", c."countedCents",
                    e.register, e."occurredAt" AT TIME ZONE 'UTC' AS "occurredAt"
             FROM "ShiftClose" c JOIN "SyncEvent" e ON e.id=c."eventId"
             WHERE e.store=b.store AND e."occurredAt" >= (${from}::timestamptz AT TIME ZONE 'UTC') AND e."occurredAt" < (${until}::timestamptz AT TIME ZONE 'UTC')
             ORDER BY e."occurredAt" DESC, c."eventId" DESC LIMIT 10
           ) r) AS shifts,
          (SELECT to_jsonb(s) FROM "StoreSnapshot" s WHERE s.store=b.store) AS snapshot
        FROM "StoreBinding" b CROSS JOIN LATERAL (
          SELECT count(*) AS sales, coalesce(sum("totalCents"),0) AS "totalCents"
          FROM "ReportingEvent"
          WHERE store=b.store AND "occurredAt" >= (${from}::timestamptz AT TIME ZONE 'UTC') AND "occurredAt" < (${until}::timestamptz AT TIME ZONE 'UTC')
        ) totals
        WHERE b.slot=1 AND b.store=${store}`;
      if (!result) throw Error("Database is not provisioned for this store");
      const snapshot = result.snapshot;
      if (snapshot) {
        for (const key of ["receivedAt", "lastUpload"])
          if (snapshot[key]) snapshot[key] = new Date(snapshot[key] + "Z");
      }
      const dated = rows => (rows ?? []).map(row => ({
        ...row, occurredAt: new Date(row.occurredAt),
      }));
      return {
        sales: Number(result.sales),
        totalCents: Number(result.totalCents),
        receipts: dated(result.receipts),
        shifts: dated(result.shifts),
        snapshot,
      };
    },
    async report() {
      await verify(db, store);
      return db.reportingEvent.aggregate({
        where: { store },
        _count: { _all: true },
        _sum: { totalCents: true },
        _max: { receivedAt: true },
      });
    },
  };
}
module.exports = { repository, bind, approve };
