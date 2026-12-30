const express = require("express");
const { randomBytes } = require("node:crypto");
const path = require("node:path");
const {
  bindStore,
  counterRoutes,
  readRoutes,
  validateCommand,
  uuid,
} = require("./routes.cjs");
const { Store } = require("./store.cjs");
const {
  DEFAULT_STORES,
  DEFAULT_REGISTERS,
  sameSecret,
} = require("../../../packages/shared/config.cjs");
async function start(directory, options = {}) {
  const {
    seedCatalog = true,
    storeIds = DEFAULT_STORES,
    registers = DEFAULT_REGISTERS,
    host = "127.0.0.1",
    port = Number(process.env.POS_PORT || 41789),
    dist = path.join(__dirname, "../../../dist/counter"),
    accessToken,
    sync,
  } = options;
  if (sync && (!accessToken || sync.token === accessToken))
    throw Error("Cloud sync requires a separate store-server credential");
  if (accessToken) bindStore(directory, storeIds);
  const stores = {};
  for (const key of storeIds) {
    stores[key] = await new Store(key, directory, registers).init({
      seedCatalog,
    });
  }
  const app = express(),
    token = accessToken || randomBytes(32).toString("hex");
  const approvalThrottle = new Map();
  app.disable("x-powered-by");
  const telemetry = require("../../../packages/shared/health.cjs");
  const failures = telemetry.observe(app, "store");
  if (accessToken)
    app.use("/api", (req, res, next) => {
      res.set("X-Store-ID", storeIds[0]);
      if (req.get("X-Store-ID") && req.get("X-Store-ID") !== storeIds[0])
        return res.status(409).json({ error: "Wrong store for this counter" });
      next();
    });
  app.use((req, res, next) => {
    res.set(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'",
    );
    if (
      (!accessToken && req.headers.host !== new URL(origin).host) ||
      !sameSecret(req.headers["x-pos-session"], token)
    )
      return res.status(403).json({ error: "Invalid store access token" });
    next();
  });
  app.use("/api", (req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  app.get("/api/health", (_req, res) =>
    telemetry.health(
      res,
      "store",
      directory,
      failures,
      storeIds.map((id) => [
        id,
        async () => {
          const store = stores[id],
            status = await require("./sync.cjs").syncStatus(store);
          if (!(await store.db.store.findUnique({ where: { id } })))
            throw Error("Wrong database");
          const { pending, lastSync, lastDownload, sync, paused, reviews } =
            status;
          const conflicts = await store.db.allocationReview.count({
            where: { resolution: null },
          });
          return {
            sync,
            configured: !!store.worker,
            pending,
            lastUpload: lastSync,
            lastContact: lastDownload,
            paused,
            reviews: reviews + conflicts,
            failures: Math.max(0, ...status.problems.map((p) => p.failures)),
          };
        },
      ]),
    ),
  );
  app.use(express.json({ limit: "48kb" }));
  app.use("/api", (req, res, next) => {
    if (
      req.method === "POST" &&
      (!req.body || typeof req.body !== "object" || Array.isArray(req.body))
    )
      return res.status(400).json({ error: "Expected a JSON object" });
    next();
  });
  counterRoutes(app, stores, accessToken && stores[storeIds[0]]);
  app.get("/api/config", (_req, res) =>
    res.json({ stores: storeIds, registers }),
  );
  require("./allocations.cjs").deliveryRoutes(
    app,
    accessToken && stores[storeIds[0]],
  );
  require("./staff.cjs").staffRoutes(app, stores, registers);
  app.use("/api/:store/:register", (req, res, next) => {
    const store =
      Object.hasOwn(stores, req.params.store) && stores[req.params.store];
    if (!store || !registers.includes(req.params.register))
      return res.status(404).json({ error: "Unknown store or register" });
    if (
      req.staff.store !== req.params.store ||
      req.staff.register !== req.params.register
    )
      return res.status(403).json({ error: "Register assignment required" });
    req.store = store;
    req.register = req.params.register;
    next();
  });
  const base = "/api/:store/:register";
  readRoutes(app, base);
  let stopMail;
  if (accessToken) {
    require("./vendor-view.cjs").routes(app, base);
    stopMail = await require("./vendor-documents.cjs").start(
      stores[storeIds[0]],
    );
  }
  if (accessToken) require("./allocations.cjs").routes(app, base);
  app.get(base + "/registers", async (req, res) =>
    res.json(
      await req.store.db.$queryRawUnsafe(
        "SELECT registerId,name,enabled FROM RegisterSettings",
      ),
    ),
  );
  app.post(base + "/registers", async (req, res) => {
    if (req.staff.role !== "Admin")
      return res.status(403).json({ error: "Administrator required" });
    const { id, name, enabled } = req.body;
    if (
      !registers.includes(id) ||
      typeof name !== "string" ||
      !name.trim() ||
      name.length > 80 ||
      typeof enabled !== "boolean" ||
      (!enabled && (req.store.state.shifts[id] || req.register === id))
    )
      throw Error("Invalid register or active shift");
    await req.store.db.$executeRawUnsafe(
      "UPDATE RegisterSettings SET name=?,enabled=? WHERE registerId=?",
      name.trim(),
      enabled,
      id,
    );
    await require("./staff.cjs").audit(
      req.store.db,
      req.staff,
      "Register updated " + id,
      req.register,
    );
    res.json({ ok: true });
  });
  app.get(base + "/completed/:id", async (req, res) => {
    const e = await req.store.db.entry.findUnique({
      where: { id: req.params.id },
    });
    res.json(
      e?.kind === "sale" && e.register === req.register
        ? JSON.parse(e.payload)
        : null,
    );
  });
  app.get(base + "/gift/:code", async (req, res) => {
    if (req.staff.role === "Cashier")
      return res.status(403).json({ error: "Manager required" });
    const gift = await req.store.db.giftCard.findUnique({
      where: { code: req.params.code },
      include: { GiftCardTransaction: true },
    });
    if (!gift) return res.status(404).json({ error: "Unknown gift card" });
    res.json({
      ...gift,
      disabled: !!req.store.state.gifts[gift.code]?.disabled,
    });
  });
  app.get(base + "/draft", async (req, res) => {
    const [row] = await req.store.db.$queryRawUnsafe(
      "SELECT cart FROM CartDraft WHERE registerId=?",
      req.register,
    );
    res.json(row ? JSON.parse(row.cart) : null);
  });
  app.post(base + "/draft", async (req, res) => {
    if (!Array.isArray(req.body.items) || req.body.items.length > 150)
      throw Error("Invalid cart");
    const {
      items,
      phone,
      coupon,
      discount,
      fixedDiscount,
      exempt,
      holdId,
      note,
    } = req.body;
    await req.store.db.$executeRawUnsafe(
      "INSERT INTO CartDraft VALUES (?,?,?) ON CONFLICT(registerId) DO UPDATE SET cart=excluded.cart,updated=excluded.updated",
      req.register,
      JSON.stringify({
        items,
        phone,
        coupon,
        discount,
        fixedDiscount,
        exempt,
        holdId,
        note,
      }),
      new Date().toISOString(),
    );
    res.json({ ok: true });
  });
  app.get(base + "/customer/:phone", async (req, res) => {
    const phone = req.params.phone;
    const skip = Math.max(0, parseInt(req.query.offset) || 0);
    const db = req.store.db;
    const [sales, points] = await Promise.all([
      db.sale.findMany({
        where: {
          phone,
          ...(req.staff.role === "Cashier"
            ? { Shift: { registerId: req.register } }
            : {}),
        },
        orderBy: { time: "desc" },
        skip,
        take: 25,
        include: { Receipt: true },
      }),
      db.loyaltyTransaction.findMany({
        where: { phone },
        orderBy: { id: "desc" },
        skip,
        take: 25,
      }),
    ]);
    res.json({
      sales: sales.map((x) => JSON.parse(x.Receipt.snapshot)),
      points,
    });
  });
  app.get(base + "/sales", async (req, res) => {
    const rows = await req.store.db.sale.findMany({
      where:
        req.staff.role === "Cashier"
          ? { Shift: { registerId: req.register } }
          : {},
      orderBy: { time: "desc" },
      skip: Math.max(0, parseInt(req.query.offset) || 0),
      take: 50,
      include: { Receipt: true },
    });
    res.json(rows.map((x) => JSON.parse(x.Receipt.snapshot)));
  });
  app.get(base + "/cache-catalog", (req, res) => {
    const { writer, seq, state } = req.store;
    const { tax, age, startHour, endHour, timezone } = state.settings;
    const { packs } = require("../../../packages/shared/operations.cjs");
    res.json({
      revision: writer + "/" + seq,
      settings: { tax, age, startHour, endHour, timezone },
      products: Object.values(state.products).map((p) => ({
        ...p,
        packs: packs(p),
      })),
    });
  });
  app.get(base + "/state", async (req, res) => {
    const status = await require("./sync.cjs").syncStatus(req.store);
    res.json({
      ...status,
      reserved: await require("./allocations.cjs").reserved(req.store.db),
      ...require("./catalog.cjs").statePage(
        req.store,
        req.query,
        req.staff.role,
        req.register,
      ),
    });
  });
  app.get(base + "/barcode/:code", async (req, res) => {
    const pack = await req.store.db.productPack.findUnique({
      where: { barcode: req.params.code },
      include: { Product: true },
    });
    if (!pack || pack.Product.hidden)
      return res.status(404).json({ error: "Barcode not found" });
    res.json({
      product: req.store.state.products[pack.productId],
      id: pack.productId,
      barcode: pack.barcode,
      units: pack.units,
      price: pack.price,
    });
  });
  app.post(base + "/quote", async (req, res) => {
    const reserved = await require("./allocations.cjs").reserved(req.store.db);
    const state = req.store.state,
      products = { ...state.products };
    for (const [id, count] of Object.entries(reserved)) {
      products[id] = { ...products[id], stock: products[id].stock - count };
    }
    res.json(
      require("../../../packages/shared/domain.cjs").quote(
        { ...state, products },
        req.body,
      ),
    );
  });
  app.get(base + "/audit", async (req, res) => {
    if (req.staff.role !== "Admin")
      return res.status(403).json({ error: "Administrator required" });
    res.json(
      await req.store.db.$queryRawUnsafe(
        "SELECT id,employee,action,time FROM SecurityEvent UNION ALL SELECT id,employee,action,time FROM AuditLog UNION ALL SELECT a.id,u.username,a.action,a.time FROM AccountAudit a JOIN User u ON u.id=a.actorId ORDER BY time DESC LIMIT 50 OFFSET ?",
        Math.max(0, parseInt(req.query.offset) || 0),
      ),
    );
  });
  app.get(base + "/attempts", async (req, res) =>
    res.json(
      await req.store.db.paymentAttempt.findMany({
        where: {
          registerId: req.register,
          status: { in: ["Pending", "Approved"] },
        },
        take: 100,
      }),
    ),
  );
  app.post(base + "/attempts", async (req, res) => {
    const { id, status, reference, amount } = req.body;
    if (
      typeof id !== "string" ||
      !uuid.test(id) ||
      Object.keys(req.body).some(
        (key) => !["id", "status", "amount", "reference"].includes(key),
      ) ||
      !["Pending", "Failed", "Approved"].includes(status) ||
      !Number.isSafeInteger(amount) ||
      amount <= 0
    )
      throw Error("Invalid terminal attempt");
    if (status === "Approved")
      require("../../../packages/shared/operations.cjs").approvalReference(
        reference,
      );
    else if (reference != null)
      throw Error("Only approved attempts may include a reference");
    const db = req.store.db;
    await db.$transaction(async (tx) => {
      await tx.register.upsert({
        where: { id: req.register },
        create: { id: req.register, storeId: req.staff.store },
        update: {},
      });
      const old = await tx.paymentAttempt.findUnique({ where: { id } });
      if (
        old &&
        (old.registerId !== req.register ||
          old.amount !== amount ||
          (old.status !== "Pending" &&
            (old.status !== status || old.reference !== (reference || null))))
      )
        throw Error("Terminal attempt already resolved");
      await tx.paymentAttempt.upsert({
        where: { id },
        create: {
          id,
          status,
          amount,
          reference: reference || null,
          registerId: req.register,
        },
        update: { status, reference: reference || null },
      });
    });
    res.json({ id, status });
  });
  app.get(base + "/history/:id", async (req, res) =>
    res.json(await req.store.history(req.params.id)),
  );
  app.get(base + "/sync", async (req, res) => {
    const status = await require("./sync.cjs").syncStatus(req.store);
    if (req.staff.role !== "Cashier") {
      status.reviewQueue = await req.store.db.receivedUpdate.findMany({
        where: { status: "review" },
        orderBy: { cursor: "asc" },
        take: 50,
      });
      status.head = await req.store.db.syncDelivery.findFirst({
        where: { acknowledgedAt: null },
        orderBy: [{ sequence: "asc" }, { position: "asc" }],
      });
    }
    res.json(status);
  });
  app.post(base + "/sync/reviews/:id/resolve", async (req, res) => {
    if (req.staff.role !== "Admin")
      return res.status(403).json({ error: "Administrator required" });
    if (req.body.action !== "keep-local")
      throw Error("Only an explicit keep-local resolution is allowed");
    const { count } = await req.store.db.receivedUpdate.updateMany({
      where: { id: req.params.id, status: "review" },
      data: {
        status: "kept-local",
        resolvedAt: new Date().toISOString(),
        resolvedBy: req.staff.id,
      },
    });
    if (!count) return res.status(404).json({ error: "Review item not found" });
    await require("./staff.cjs").audit(
      req.store.db,
      req.staff,
      "Sync review resolved " + req.params.id,
      req.register,
    );
    res.json({ ok: true });
  });
  app.post([base + "/offline", base + "/sync/retry"], async (req, res) => {
    if (req.staff.role === "Cashier")
      return res.status(403).json({ error: "Manager required" });
    const worker = req.store.worker;
    if (!worker)
      return res
        .status(409)
        .json({ error: "Configure cloud sync on the store server" });
    if (req.path.endsWith("/offline")) {
      if (typeof req.body.pause !== "boolean")
        throw Error("Expected pause flag");
      await worker.pause(req.body.pause);
    }
    await require("./staff.cjs").audit(
      req.store.db,
      req.staff,
      worker.paused ? "Sync paused" : "Sync resumed or retried",
      req.register,
    );
    if (!worker.paused)
      void worker
        .run(true)
        .catch(() => console.error("Check local sync storage"));
    res.status(202).json({ paused: worker.paused });
  });
  app.post(base + "/action/:kind", async (req, res) => {
    const { kind } = req.params,
      { id, data } = req.body;
    const checkout = [
      "open",
      "close",
      "hold",
      "discard",
      "sale",
      "customer",
      "redeem",
    ];
    const management = [
      "product",
      "payout",
      "stock",
      ...(accessToken ? ["purchase"] : []),
      "vendor",
      "bill",
      "giftIssue",
      "giftStatus",
      "points",
      "refund",
    ];
    const administration = ["settings", "reward", "coupon"];
    if (
      !checkout.includes(kind) &&
      !(req.staff.role !== "Cashier" && management.includes(kind)) &&
      !(req.staff.role === "Admin" && administration.includes(kind))
    )
      return res
        .status(403)
        .json({ error: "Operation not permitted for this role" });
    validateCommand(id, data, kind);
    if (
      kind === "sale" &&
      data.exempt &&
      req.staff.role === "Cashier" &&
      !data.manager
    )
      return res
        .status(403)
        .json({ error: "Manager approval required for tax exemption" });
    delete data.approverId;
    delete data.approvedBy;
    const pin = data.pin;
    delete data.pin;
    const approve = async (tx) => {
      const manager = await tx.user.findUnique({
        where: { username: String(data.manager) },
      });
      const key = req.staff.store + "/" + req.staff.username;
      if ((approvalThrottle.get(key) || 0) > Date.now())
        throw Error("Wait before trying the approval PIN again");
      approvalThrottle.set(key, Date.now() + 2000);
      if (
        !(await require("./staff.cjs").authorized(
          tx,
          manager,
          req.staff.store,
          req.register,
        )) ||
        manager.role !== "Manager" ||
        (manager.register && manager.register !== req.register) ||
        !require("./staff.cjs").verify(pin, manager.pinHash)
      )
        throw Error("Manager approval failed");
      return { approvedBy: manager.username, approverId: manager.id };
    };
    data.employee = req.staff.username;
    data.actorId = req.staff.id;
    const result = await req.store.command(
      id,
      kind,
      data,
      req.register,
      req.counterId,
      kind === "sale" && data.manager ? approve : null,
    );
    res.json(result);
  });
  app.use("/api", (_req, res) =>
    res.status(404).json({ error: "Unknown API route" }),
  );
  if (dist) app.use(express.static(dist));
  app.use((err, _req, res, _next) => {
    if (err.type === "entity.parse.failed")
      return res.status(400).json({ error: "Malformed JSON" });
    if (err.status === 413)
      return res.status(413).json({ error: "Request too large" });
    if (err.message?.includes("Stock reserved for counters"))
      return res.status(409).json({
        error: "Return outstanding counter allocations before reducing stock.",
      });
    if (err.code === "P2002")
      return res.status(409).json({ error: "Record already exists" });
    if (err.code || err.name.startsWith("Prisma"))
      return res.status(500).json({ error: "Storage operation failed" });
    if (
      err instanceof TypeError ||
      err instanceof RangeError ||
      err instanceof URIError
    )
      return res.status(400).json({ error: "Invalid input" });
    res.status(err.status === 409 ? 409 : 400).json({ error: err.message });
  });
  let origin;
  const server = await new Promise((resolve, reject) => {
    const listener = app.listen(port, host, () => resolve(listener));
    listener.on("error", reject);
  });
  origin =
    "http://" +
    (host === "0.0.0.0" ? "127.0.0.1" : host) +
    ":" +
    server.address().port;
  if (sync) {
    const store = stores[storeIds[0]];
    store.worker = require("./sync.cjs").worker(store, sync);
    await store.worker.start();
  }
  return {
    origin,
    address: server.address(),
    token,
    stop: async () => {
      stopMail?.();
      server.close();
      await Promise.all(Object.values(stores).map((s) => s.stop()));
    },
  };
}
module.exports = { start };
