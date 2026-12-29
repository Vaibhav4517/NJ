const { createHash } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const {
  rows,
  isolatedReceipt,
} = require("../../../packages/shared/isolation.cjs");
const { uuid } = require("./routes.cjs");
const { audit } = require("./staff.cjs");
const now = () => new Date().toISOString();
const write = (tx, sql, ...args) => tx.$executeRawUnsafe(sql, ...args);
function check(ok, message) {
  if (!ok) throw Object.assign(Error(message), { status: 409 });
}
function fingerprint(req) {
  const secret = req.get("x-installation");
  check(/^[0-9a-f]{64}$/.test(secret || ""), "Missing device enrollment");
  return createHash("sha256").update(secret).digest("hex");
}
async function device(db, req) {
  const [d] = await rows(
    db,
    "SELECT * FROM AllocationDevice WHERE counterId=? AND fingerprint=?",
    req.counterId,
    fingerprint(req),
  );
  check(
    d,
    "Unrecognized installation. Do not restore or copy an allocation profile.",
  );
  return d;
}
function serialized(store, fn) {
  const job = store.tail.then(fn);
  store.tail = job.catch(() => {});
  return job;
}
async function reserved(db) {
  return Object.fromEntries(
    (
      await rows(
        db,
        "SELECT productId,sum(remaining) AS n FROM StockAllocation WHERE remaining>0 GROUP BY productId",
      )
    ).map((r) => [r.productId, r.n]),
  );
}
async function issue(tx, store, id, counter, productId, units) {
  const [dest] = await rows(
    tx,
    "SELECT registerId FROM AllocationDevice WHERE counterId=? AND frozen=0",
    counter,
  );
  const shift = store.state.shifts[dest?.registerId];
  check(dest && shift, "Target needs an enrolled counter and open shift");
  const product = store.state.products[productId];
  check(
    product && !product.hidden && Number.isSafeInteger(units) && units > 0,
    "Invalid allocation",
  );
  const { tax, age, startHour, endHour, timezone, header, receipt } =
    store.state.settings;
  const terms = JSON.stringify({
    product,
    rules: { tax, age, startHour, endHour, timezone, header, receipt },
  });
  const inserted = await write(
    tx,
    `INSERT INTO StockAllocation
 SELECT ?,?,?,?,?,?,?,?,? FROM Inventory WHERE productId=? AND units>=?+(SELECT coalesce(sum(remaining),0) FROM StockAllocation WHERE productId=?)
 AND NOT EXISTS(SELECT 1 FROM StockAllocation WHERE counterId=? AND productId=? AND remaining>0)`,
    id,
    counter,
    productId,
    dest.registerId,
    shift.id,
    units,
    units,
    terms,
    now(),
    productId,
    units,
    productId,
    counter,
    productId,
  );
  check(
    inserted === 1,
    "Insufficient unallocated units or target already has this product",
  );
}
async function action(req) {
  const { id, kind, counterId, productId, units, lotId, reason } = req.body;
  const store = req.store;
  check(
    typeof id === "string" &&
      uuid.test(id) &&
      typeof counterId === "string" &&
      uuid.test(counterId),
    "Invalid operation or counter ID",
  );
  const body = JSON.stringify(req.body);
  if (kind === "writeoff") {
    check(
      req.staff.role === "Admin" &&
        typeof reason === "string" &&
        reason.trim().length >= 10 &&
        req.body.confirm === "DESTROYED",
      "Administrator must verify permanent destruction and record evidence",
    );
    const prepare = async (tx) => {
      const [lot] = await rows(
        tx,
        "SELECT l.* FROM StockAllocation l JOIN AllocationDevice d ON l.counterId=d.counterId WHERE l.id=? AND l.counterId=? AND d.frozen=1 AND l.remaining>0",
        lotId,
        counterId,
      );
      check(
        lot && lot.remaining === units,
        "Verify remaining stock on a frozen counter",
      );
      check(
        !(
          await rows(
            tx,
            "SELECT id FROM AllocationReview WHERE counterId=? AND resolution IS NULL",
            counterId,
          )
        ).length,
        "Reconcile receipts first",
      );
      await write(
        tx,
        "UPDATE StockAllocation SET remaining=0 WHERE id=?",
        lotId,
      );
      await write(
        tx,
        "INSERT INTO AllocationAction VALUES(?,?,?,?,?,?)",
        id,
        req.counterId,
        req.staff.id,
        kind,
        body,
        now(),
      );
      return {
        id: lot.productId,
        delta: -units,
        reason: "Adjustment",
        time: now(),
        employee: req.staff.username,
        actorId: req.staff.id,
        lostCounter: counterId,
        lotId,
        evidence: reason,
      };
    };
    const requestHash = createHash("sha256").update(body).digest("hex");
    await serialized(store, () =>
      store.append(id, "stock", prepare, req.register, () => ({
        counterId: req.counterId,
        requestHash,
      })),
    );
    return { id };
  }
  return serialized(store, () =>
    store.db.$transaction(async (tx) => {
      const [saved] = await rows(
        tx,
        "SELECT * FROM AllocationAction WHERE id=?",
        id,
      );
      if (saved) {
        const original = JSON.parse(saved.body);
        const sameMove =
          ["transfer", "release"].includes(saved.kind) &&
          ["transfer", "release"].includes(kind) &&
          original.lotId === lotId;
        if (sameMove) await device(tx, req);
        check(
          saved.counterId === req.counterId &&
            (sameMove || (saved.body === body && saved.actor === req.staff.id)),
          "Operation ID reused",
        );
        return { id };
      }
      if (kind === "issue")
        await issue(tx, store, id, counterId, productId, units);
      else if (kind === "transfer" || kind === "release") {
        const source = await device(tx, req);
        check(
          !source.frozen && Number.isSafeInteger(units) && units > 0,
          "Invalid transfer or frozen device",
        );
        const [lot] = await rows(
          tx,
          "SELECT * FROM StockAllocation WHERE id=? AND counterId=? AND registerId=?",
          lotId,
          req.counterId,
          req.register,
        );
        check(
          lot && lot.remaining === units,
          "Synchronize earlier sales before returning this balance",
        );
        // A manager cannot recall another device's balance. The source has already sealed it.
        check(
          kind === "release"
            ? counterId === req.counterId
            : counterId !== req.counterId,
          "Invalid destination",
        );
        await write(
          tx,
          "UPDATE StockAllocation SET remaining=0 WHERE id=?",
          lot.id,
        );
        if (kind === "transfer")
          await issue(tx, store, id, counterId, lot.productId, units);
      } else if (kind === "freeze" || kind === "recover") {
        check(
          typeof reason === "string" && reason.trim().length >= 5,
          "Record the recovery or loss details",
        );
        if (kind === "recover")
          check(
            !(
              await rows(
                tx,
                "SELECT 1 FROM AllocationAction WHERE kind='writeoff' AND json_extract(body,'$.counterId')=?",
                counterId,
              )
            ).length,
            "Retired devices cannot rejoin",
          );
        check(
          await write(
            tx,
            "UPDATE AllocationDevice SET frozen=? WHERE counterId=?",
            kind === "freeze" ? 1 : 0,
            counterId,
          ),
          "Unknown counter",
        );
      } else check(false, "Unknown allocation action");
      await write(
        tx,
        "INSERT INTO AllocationAction VALUES(?,?,?,?,?,?)",
        id,
        req.counterId,
        req.staff.id,
        kind,
        body,
        now(),
      );
      await audit(tx, req.staff, "Allocation " + kind + " " + id, req.register);
      return { id };
    }),
  );
}
async function importSale(store, counter, body, reviewer, note) {
  const { id, identity, ticket, receipt, sessionId } = body;
  const register = identity.register;
  const digest = createHash("sha256")
    .update(JSON.stringify(body))
    .digest("hex");
  const prepare = async (tx) => {
    const [dev] = await rows(
      tx,
      "SELECT * FROM AllocationDevice WHERE counterId=?",
      counter,
    );
    check(
      dev && counter === identity.counterId && body.store === store.key,
      "Device identity mismatch",
    );
    const session = await tx.session.findUnique({
      where: { id: sessionId },
      include: { User: true },
    });
    check(
      session &&
        session.userId === identity.actorId &&
        session.registerId === register,
      "Unknown original operator",
    );
    const [permit] = await rows(
      tx,
      "SELECT * FROM AllocationOperator WHERE sessionId=? AND counterId=? AND username=?",
      sessionId,
      counter,
      identity.username,
    );
    check(permit, "Original operator missing");
    const [shift] = await rows(
      tx,
      "SELECT * FROM Shift WHERE id=? AND registerId=?",
      identity.shiftId,
      register,
    );
    check(shift, "Unknown shift");
    const saleTime = receipt.time;
    check(
      typeof saleTime === "string" &&
        new Date(saleTime).toISOString() === saleTime,
      "Invalid receipt time",
    );
    if (!reviewer) {
      check(!dev.frozen, "Lost or frozen device");
      check(
        !shift.closed,
        "Shift closed before upload. Reconcile drawer variance.",
      );
      check(
        session.User.enabled &&
          session.User.username === identity.username &&
          saleTime >= session.opened &&
          saleTime <= session.expires &&
          (!session.closed || saleTime <= session.closed),
        "Review operator or device clock",
      );
    }
    const lots = await rows(
      tx,
      "SELECT * FROM StockAllocation WHERE counterId=? AND remaining>0",
      counter,
    );
    const sale = isolatedReceipt(lots, ticket, identity, id, saleTime);
    check(
      isDeepStrictEqual(receipt, sale),
      "Receipt differs from issued pricing or tender",
    );
    for (const [i, line] of sale.items.entries()) {
      check(
        await write(
          tx,
          "UPDATE StockAllocation SET remaining=remaining-? WHERE id=? AND counterId=? AND productId=? AND remaining>=?",
          line.units,
          sale.allocationIds[i],
          counter,
          line.id,
          line.units,
        ),
        "Insufficient allocated units",
      );
    }
    if (reviewer) {
      await write(
        tx,
        "UPDATE AllocationReview SET resolution=?,reviewer=? WHERE id=?",
        note,
        reviewer.id,
        id,
      );
      await audit(tx, reviewer, "Reconciled isolated receipt " + id, register);
    }
    return sale;
  };
  const result = await store.append(id, "sale", prepare, register, () => ({
    counterId: counter,
    requestHash: digest,
  }));
  check(
    result.isolated && isDeepStrictEqual(result, receipt),
    "Conflicting operation ID",
  );
  return { id, status: "accepted" };
}
function deliveryRoutes(app, store) {
  if (!store) return;
  app.post("/api/isolated", async (req, res) => {
    await device(store.db, req);
    const { id, identity, receipt } = req.body;
    check(
      typeof id === "string" &&
        uuid.test(id) &&
        identity?.counterId === req.counterId &&
        store.registers.includes(identity.register) &&
        receipt?.id === id &&
        req.body.store === store.key,
      "Invalid isolated receipt",
    );
    const result = await serialized(store, async () => {
      const [review] = await rows(
        store.db,
        "SELECT * FROM AllocationReview WHERE id=?",
        id,
      );
      if (review) {
        check(
          review.counterId === req.counterId &&
            review.body === JSON.stringify(req.body),
          "Conflicting isolated operation",
        );
        return {
          id,
          status: review.resolution ? "accepted" : "review",
          detail: review.reason,
        };
      }
      try {
        return await importSale(store, req.counterId, req.body);
      } catch (e) {
        if (e.code || e.name === "PrismaClientUnknownRequestError") throw e;
        const reason =
          e.status === 409
            ? e.message
            : "Invalid ticket or exhausted allocation. Inspect original receipt.";
        await write(
          store.db,
          "INSERT INTO AllocationReview(id,counterId,body,reason,created) VALUES(?,?,?,?,?)",
          id,
          req.counterId,
          JSON.stringify(req.body),
          reason,
          now(),
        );
        return { id, status: "review", detail: reason };
      }
    });
    res.json(result);
  });
}

function routes(app, base) {
  const root = base + "/allocations";
  app.get(root + "/mine", async (req, res) => {
    const db = req.store.db;
    const hash = fingerprint(req);
    const data = await db.$transaction(async (tx) => {
      await write(
        tx,
        "INSERT OR IGNORE INTO AllocationDevice(counterId,fingerprint,registerId) VALUES(?,?,?)",
        req.counterId,
        hash,
        req.register,
      );
      const current = await device(tx, req);
      if (current.registerId !== req.register) {
        check(
          !(
            await rows(
              tx,
              "SELECT 1 FROM StockAllocation WHERE counterId=? AND remaining>0",
              req.counterId,
            )
          ).length,
          "Use original register to release outstanding allocations",
        );
        await write(
          tx,
          "UPDATE AllocationDevice SET registerId=? WHERE counterId=?",
          req.register,
          req.counterId,
        );
      }
      await write(
        tx,
        "INSERT OR IGNORE INTO AllocationOperator VALUES(?,?,?)",
        req.staff.sessionRecord,
        req.counterId,
        req.staff.username,
      );
      const lots = await rows(
        tx,
        "SELECT * FROM StockAllocation WHERE counterId=? AND registerId=? AND remaining>0",
        req.counterId,
        req.register,
      );
      const terminalPending = !!(await tx.paymentAttempt.findFirst({
        where: {
          registerId: req.register,
          status: { in: ["Pending", "Approved"] },
        },
        select: { id: true },
      }));
      return {
        terminalPending,
        sessionId: req.staff.sessionRecord,
        counterId: req.counterId,
        register: req.register,
        frozen: !!current.frozen,
        lots,
        shiftId: req.store.state.shifts[req.register]?.id,
      };
    });
    res.json(data);
  });
  app.use(root, (req, res, next) =>
    req.staff.role === "Cashier"
      ? res.status(403).json({ error: "Manager required" })
      : next(),
  );
  app.get(root, async (req, res) => {
    const db = req.store.db;
    const devices = await rows(
      db,
      "SELECT counterId,registerId,frozen FROM AllocationDevice",
    );
    const balances = await rows(
      db,
      "SELECT id,counterId,registerId,productId,remaining,issued,created,json_extract(terms,'$.product.name') AS name FROM StockAllocation WHERE remaining>0",
    );
    const reviews = await rows(
      db,
      "SELECT id,counterId,reason,created,json_extract(body,'$.receipt.total') AS total FROM AllocationReview WHERE resolution IS NULL ORDER BY created",
    );
    res.json({ devices, balances, reviews });
  });
  app.post(root, async (req, res) => res.json(await action(req)));
  app.post(root + "/resolve", async (req, res) => {
    const { id, note } = req.body;
    check(
      typeof note === "string" && note.trim().length >= 5 && note.length <= 300,
      "Describe the drawer and receipt checks",
    );
    const store = req.store;
    const [r] = await rows(
      store.db,
      "SELECT * FROM AllocationReview WHERE id=?",
      id,
    );
    check(r, "Unknown receipt");
    res.json(
      await serialized(store, () =>
        importSale(store, r.counterId, JSON.parse(r.body), req.staff, note),
      ),
    );
  });
}
module.exports = { routes, deliveryRoutes, reserved };
