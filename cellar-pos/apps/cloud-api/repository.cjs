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
      return db.$transaction(
        async (tx) => {
          await verify(tx, store);
          const where = { store, occurredAt: { gte: from, lt: until } };
          const stats = await tx.reportingEvent.aggregate({
            where,
            _count: { _all: true },
            _sum: { totalCents: true },
          });
          const recent = await tx.reportingEvent.findMany({
            where,
            take: 10,
            orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
            select: {
              id: true,
              register: true,
              occurredAt: true,
              totalCents: true,
            },
          });
          const events = await tx.syncEvent.findMany({
            where: {
              store,
              type: "sale.completed",
              id: { in: recent.map((r) => r.id) },
            },
            select: { id: true, payload: true },
          });
          const receipts = recent.map((row) => {
            const info = events.find((e) => e.id === row.id)?.payload;
            return {
              ...row,
              receiptId: info?.receiptId,
              taxCents: info?.taxCents,
            };
          });
          const shifts = await tx.shiftClose.findMany({
            where: { event: where },
            take: 10,
            orderBy: [{ event: { occurredAt: "desc" } }, { eventId: "desc" }],
            select: {
              shiftId: true,
              expectedCents: true,
              countedCents: true,
              event: { select: { register: true, occurredAt: true } },
            },
          });
          const snapshot = await tx.storeSnapshot.findUnique({
            where: { store },
          });
          return {
            sales: stats._count._all,
            totalCents: stats._sum.totalCents ?? 0,
            receipts,
            shifts: shifts.map(({ event, ...s }) => ({ ...event, ...s })),
            snapshot,
          };
        },
        { isolationLevel: "RepeatableRead" },
      );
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
