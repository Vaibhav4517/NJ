const express = require("express");
const { randomBytes } = require("node:crypto");
const path = require("node:path");
const {
  bindStore,
  counterRoutes,
  readRoutes,
  validateCommand,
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
    allowLegacySync = !accessToken,
  } = options;
  if (accessToken) bindStore(directory, storeIds);
  const stores = {};
  for (const key of storeIds) {
    const url =
      allowLegacySync &&
      process.env.POS_ENABLE_LEGACY_SYNC === "true" &&
      process.env[key === "store1" ? "STORE_1_URL" : "STORE_2_URL"];
    stores[key] = await new Store(key, directory, url, registers).init({
      seedCatalog,
    });
  }
  const app = express(),
    token = accessToken || randomBytes(32).toString("hex");
  const approvalThrottle = new Map();
  app.disable("x-powered-by");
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
  app.use(express.json({ limit: "48kb" }));
  app.use("/api", (req, res, next) => {
    if (
      req.method === "POST" &&
      (!req.body || typeof req.body !== "object" || Array.isArray(req.body))
    )
      return res.status(400).json({ error: "Expected a JSON object" });
    next();
  });
  if (accessToken) counterRoutes(app, stores[storeIds[0]]);
  app.get("/api/config", (_req, res) =>
    res.json({ stores: storeIds, registers }),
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
        where: { phone },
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
  app.get(base + "/state", (req, res) => {
    res.json(
      require("./catalog.cjs").statePage(
        req.store,
        req.query,
        req.staff.role,
        req.register,
      ),
    );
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
  app.post(base + "/quote", (req, res) =>
    res.json(
      require("../../../packages/shared/domain.cjs").quote(
        req.store.state,
        req.body,
      ),
    ),
  );
  app.get(base + "/audit", async (req, res) => {
    if (req.staff.role !== "Admin")
      return res.status(403).json({ error: "Administrator required" });
    res.json(
      await req.store.db.$queryRawUnsafe(
        "SELECT id,employee,action,time FROM AuditLog UNION ALL SELECT a.id,u.username,a.action,a.time FROM AccountAudit a JOIN User u ON u.id=a.actorId ORDER BY time DESC LIMIT 50 OFFSET ?",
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
      !/^[a-f0-9-]{36}$/i.test(id) ||
      !["Pending", "Failed", "Approved"].includes(status) ||
      !Number.isSafeInteger(amount) ||
      amount <= 0
    )
      throw Error("Invalid terminal attempt");
    if (
      status === "Approved" &&
      (typeof reference !== "string" ||
        !reference.trim() ||
        reference.length > 64)
    )
      throw Error("Enter the terminal approval reference");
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
  app.post(base + "/offline", (req, res) => {
    const s = req.store;
    if (req.staff.role === "Cashier")
      return res.status(403).json({ error: "Manager required" });
    if (req.body.pause) s.paused.add(req.register);
    else s.paused.delete(req.register);
    void s.sync();
    res.json({ ok: true });
  });
  app.post(base + "/action/:kind", async (req, res) => {
    const { kind } = req.params,
      { id, data } = req.body;
    validateCommand(id, data, kind);
    if (
      ["settings", "reward", "coupon"].includes(kind) &&
      req.staff.role !== "Admin"
    )
      return res.status(403).json({ error: "Admin sign-in required" });
    if (
      [
        "product",
        "payout",
        "stock",
        "vendor",
        "bill",
        "giftIssue",
        "giftStatus",
        "points",
      ].includes(kind) &&
      req.staff.role === "Cashier"
    )
      return res.status(403).json({ error: "Manager required" });
    delete data.approverId;
    delete data.approvedBy;
    const prior =
      kind === "sale"
        ? await req.store.db.entry.findUnique({ where: { id } })
        : null;
    if (prior && prior.kind === "sale" && prior.register === req.register) {
      const receipt = JSON.parse(prior.payload);
      data.approvedBy = receipt.approvedBy ?? undefined;
      data.approverId = receipt.approverId ?? undefined;
    }
    if (!prior && kind === "sale" && data.manager) {
      const manager = await req.store.db.user.findUnique({
        where: { username: String(data.manager) },
      });
      const key = req.staff.store + "/" + req.staff.username;
      if ((approvalThrottle.get(key) || 0) > Date.now())
        throw Error("Wait before trying the approval PIN again");
      approvalThrottle.set(key, Date.now() + 2000);
      if (
        !manager?.enabled ||
        manager.role !== "Manager" ||
        (manager.register && manager.register !== req.register) ||
        !require("./staff.cjs").verify(data.pin, manager.pinHash)
      )
        throw Error("Manager approval failed");
      data.approvedBy = manager.username;
      data.approverId = manager.id;
    }
    delete data.pin;
    // An approved terminal entry survives a failed checkout and can only settle once.
    if (kind === "sale" && !prior) {
      if (data.method === "Card" && !Array.isArray(data.payments))
        throw Error(
          "Card payments require an applied amount and terminal attempt",
        );
      const cards = (data.payments ?? [data]).filter(
        (p) => p.method === "Card",
      );
      for (const p of cards) {
        const a = await req.store.db.paymentAttempt.findUnique({
          where: { id: String(p.attemptId || "") },
        });
        if (
          !a ||
          a.registerId !== req.register ||
          a.status !== "Approved" ||
          a.amount !== p.amount ||
          a.reference !== p.reference
        )
          throw Error(
            "Reconcile the approved terminal payment before checkout",
          );
      }
    }
    data.employee = req.staff.username;
    data.actorId = req.staff.id;
    const result = await req.store.command(
      id,
      kind,
      data,
      req.register,
      req.counterId,
    );
    void req.store.sync();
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
  const tick = () => Object.values(stores).forEach((s) => void s.sync());
  const timer = setInterval(tick, 10000);
  tick();
  return {
    origin,
    address: server.address(),
    token,
    stop: async () => {
      clearInterval(timer);
      server.close();
      await Promise.all(Object.values(stores).map((s) => s.stop()));
    },
  };
}
module.exports = { start };
