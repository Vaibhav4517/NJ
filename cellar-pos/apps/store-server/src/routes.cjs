const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { validStore } = require("../../../packages/shared/config.cjs");
const { packs } = require("../../../packages/shared/operations.cjs");

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
function bindStore(directory, ids) {
  if (ids.length !== 1 || !validStore(ids[0]))
    throw Error("Configure exactly one valid store ID");
  const identity = path.join(directory, "store-id");
  const databases = fs
    .readdirSync(directory)
    .filter((file) => file.endsWith(".db"));
  if (databases.some((file) => file !== ids[0] + ".db"))
    throw Error("Data directory contains another store database");
  try {
    fs.writeFileSync(identity, ids[0], { flag: "wx" });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  if (fs.readFileSync(identity, "utf8").trim() !== ids[0])
    throw Error("Store ID differs from this data directory");
}

function counterRoutes(app, stores, lanStore) {
  async function register(store, id) {
    if (typeof id !== "string" || !uuid.test(id))
      throw Error("Invalid counter UUID");
    const key = id.toLowerCase();
    const counter = await store.db.counter.upsert({
      where: { id: key },
      create: { id: key, storeId: store.key },
      update: {},
    });
    if (counter.storeId !== store.key)
      throw Error("Counter belongs to another store");
    return counter;
  }
  if (lanStore)
    app.post("/api/counters", async (req, res) => {
      res.json(await register(lanStore, req.body.id ?? randomUUID()));
    });
  app.use("/api", async (req, res, next) => {
    const id = req.get("x-counter-id");
    if (req.path === "/config" && !id) return next();
    if (!uuid.test(id || ""))
      return res
        .status(400)
        .json({ error: "Supply X-Counter-ID with a counter UUID" });
    req.counterId = id.toLowerCase();
    if (
      req.path.toLowerCase().replace(/\/$/, "") === "/login" &&
      req.method === "POST"
    ) {
      const store =
        lanStore ||
        (Object.hasOwn(stores, req.body.store) && stores[req.body.store]);
      if (store) await register(store, req.counterId);
    }
    next();
  });
}

function pagination(query) {
  const { limit = "50", offset = "0" } = query;
  if (
    ![limit, offset].every(
      (n) => typeof n === "string" && /^\d{1,8}$/.test(n),
    ) ||
    +limit < 1 ||
    +limit > 100
  )
    throw Error("Use a limit of 1 to 100 and a nonnegative offset");
  return { take: +limit, skip: +offset };
}

function readRoutes(app, base) {
  app.get(base + "/products", async (req, res) => {
    const { q = "", category, hidden } = req.query;
    if (
      typeof q !== "string" ||
      q.length > 100 ||
      (category !== undefined && typeof category !== "string") ||
      (hidden !== undefined && !["true", "false"].includes(hidden))
    )
      throw Error("Invalid product filters");
    const rows = await req.store.db.product.findMany({
      where: {
        hidden:
          req.staff.role === "Cashier" || hidden === undefined
            ? false
            : hidden === "true",
        categoryId: category,
        OR: q.trim()
          ? [
              { name: { contains: q.trim().replace(/[\\%_]/g, "\\$&") } },
              { ProductPack: { some: { barcode: q.trim() } } },
            ]
          : undefined,
      },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      select: { id: true },
      ...pagination(req.query),
    });
    res.json(
      rows.map(({ id }) => {
        const p = req.store.state.products[id];
        return { ...p, packs: packs(p) };
      }),
    );
  });
  app.get(base + "/customers/:phone", async (req, res) => {
    const phone = req.params.phone.replace(/[ ()+-]/g, "");
    if (!/^\d{7,15}$/.test(phone)) throw Error("Invalid phone");
    const customer = await req.store.db.customer.findUnique({
      where: { phone },
      include: { LoyaltyAccount: true },
    });
    if (!customer) return res.status(404).json({ error: "Customer not found" });
    res.json({
      ...req.store.state.customers[phone],
      points: customer.LoyaltyAccount.points,
      tier: customer.LoyaltyAccount.tier,
    });
  });
  app.get(base + "/receipts/:saleId", async (req, res) => {
    if (!uuid.test(req.params.saleId)) throw Error("Invalid sale ID");
    const receipt = await req.store.db.receipt.findUnique({
      where: { saleId: req.params.saleId },
    });
    const sale = receipt && JSON.parse(receipt.snapshot);
    if (
      !sale ||
      (req.staff.role === "Cashier" && sale.register !== req.register)
    )
      return res.status(404).json({ error: "Receipt not found" });
    res.json(sale);
  });
  app.get(base + "/shift", (req, res) =>
    res.json(req.store.state.shifts[req.register] ?? null),
  );
  app.get(base + "/holds", (req, res) =>
    res.json(
      Object.values(req.store.state.holds).filter(
        (x) => x.register === req.register,
      ),
    ),
  );
}

function validateCommand(id, data, kind) {
  if (
    typeof id !== "string" ||
    !uuid.test(id) ||
    !data ||
    typeof data !== "object" ||
    Array.isArray(data)
  )
    throw Error("Expected a UUID and data object");
  if (
    ["product", "stock", "discard", "vendor", "reward"].includes(kind) &&
    data.id !== undefined &&
    (typeof data.id !== "string" || !data.id || data.id.length > 80)
  )
    throw Error("Invalid record ID");
  if (
    kind === "product" &&
    data.id &&
    (!Number.isSafeInteger(data.previousStock) ||
      !Number.isSafeInteger(data.previousVersion))
  )
    throw Error(
      "Supply previousStock and previousVersion when editing a product",
    );
  if (
    ["points", "redeem"].includes(kind) &&
    (typeof data.phone !== "string" || !/^\d{7,15}$/.test(data.phone))
  )
    throw Error("Invalid reward phone");
  if (kind === "customer") {
    if (
      data.email &&
      (typeof data.email !== "string" || !/^\S+@\S+\.\S+$/.test(data.email))
    )
      throw Error("Invalid email");
    if (
      data.birthday &&
      (typeof data.birthday !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(data.birthday) ||
        new Date(data.birthday).toISOString().slice(0, 10) !== data.birthday)
    )
      throw Error("Invalid birthday");
  }
  if (
    kind === "sale" &&
    data.payments !== undefined &&
    (!Array.isArray(data.payments) ||
      data.payments.some((p) => !p || typeof p !== "object"))
  )
    throw Error("Invalid payments");
  for (const key of [
    "restricted",
    "quick",
    "hidden",
    "exempt",
    "ageVerified",
    "consent",
    "edit",
  ])
    if (data[key] !== undefined && typeof data[key] !== "boolean")
      throw Error("Invalid " + key + " flag");
}

module.exports = {
  uuid,
  bindStore,
  counterRoutes,
  readRoutes,
  validateCommand,
};
