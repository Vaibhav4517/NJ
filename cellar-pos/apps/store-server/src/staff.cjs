const {
  randomBytes,
  randomUUID,
  scryptSync,
  timingSafeEqual,
} = require("node:crypto");
const { TOTP, Secret } = require("otpauth");

function hash(value) {
  const salt = randomBytes(16).toString("hex");
  return salt + ":" + scryptSync(value, salt, 64).toString("hex");
}
function verify(value, encoded) {
  if (!encoded || typeof value !== "string" || value.length > 256) return false;
  const [salt, digest] = encoded.split(":");
  return timingSafeEqual(
    scryptSync(value, salt, 64),
    Buffer.from(digest, "hex"),
  );
}
const publicFields = {
  id: true,
  username: true,
  role: true,
  register: true,
  enabled: true,
};

function staffRoutes(app, stores, registers) {
  const sessions = new Map(),
    attempts = new Map(),
    steps = new Map();
  function allowed(req, res, next) {
    const id = req.headers.cookie?.match(
      /(?:^|; )pos_staff=([a-f0-9]{64})(?:;|$)/,
    )?.[1];
    const session = sessions.get(id);
    if (!session || session.until <= Date.now()) {
      sessions.delete(id);
      return res.status(401).json({ error: "Sign in to the register" });
    }
    if (session.counterId !== req.counterId)
      return res
        .status(403)
        .json({ error: "Session belongs to another counter" });
    req.staff = session;
    req.sessionId = id;
    next();
  }
  app.post("/api/login", async (req, res) => {
    const { store, register, username, password, code } = req.body;
    const db = Object.hasOwn(stores, store) && stores[store].db;
    if (
      !db ||
      !registers.includes(register) ||
      typeof username !== "string" ||
      typeof password !== "string"
    )
      throw Error("Invalid sign-in details");
    const [lane] = await db.$queryRawUnsafe(
      "SELECT name,enabled FROM RegisterSettings WHERE registerId=?",
      register,
    );
    if (!lane?.enabled)
      return res.status(403).json({ error: "Register disabled" });
    const key = store + "/" + username.toLowerCase();
    if ((attempts.get(key) || 0) > Date.now())
      return res.status(429).json({ error: "Wait before trying again" });
    attempts.set(key, Date.now() + 2000);
    let user = await db.user.findUnique({
      where: { username: username.toLowerCase() },
    });
    const bootstrap =
      username === "admin" &&
      !user &&
      process.env.ADMIN_PASSWORD &&
      password === process.env.ADMIN_PASSWORD;
    let valid =
      bootstrap || (user?.enabled && verify(password, user.passwordHash));
    if (valid && (bootstrap || user.role === "Admin")) {
      const secret = process.env.ADMIN_TOTP_SECRET;
      const offset =
        secret &&
        new TOTP({ secret: Secret.fromBase32(secret) }).validate({
          token: String(code),
          window: 1,
        });
      const step = Math.floor(Date.now() / 30000) + (offset ?? 0);
      valid = !!secret && offset !== null && step > (steps.get("admin") ?? -1);
      if (valid) steps.set("admin", step);
    }
    if (!valid || (user?.register && user.register !== register))
      return res.status(403).json({ error: "Sign-in failed" });
    const sessionRecord = randomUUID();
    const bootstrapUser = bootstrap
      ? {
          id: randomUUID(),
          username,
          role: "Admin",
          passwordHash: hash(password),
        }
      : null;
    await db.$transaction(async (tx) => {
      if (bootstrapUser) user = await tx.user.create({ data: bootstrapUser });
      await tx.$executeRawUnsafe(
        "INSERT OR IGNORE INTO UserStore VALUES (?,?)",
        user.id,
        store,
      );
      await tx.session.create({
        data: {
          id: sessionRecord,
          userId: user.id,
          registerId: register,
          opened: new Date().toISOString(),
          expires: new Date(Date.now() + 15 * 60000).toISOString(),
        },
      });
    });
    const token = randomBytes(32).toString("hex");
    const identity = {
      id: user.id,
      username: user.username,
      role: user.role,
      store,
      register,
      counterId: req.counterId,
      registerName: lane.name || register,
    };
    sessions.set(token, {
      ...identity,
      sessionRecord,
      until: Date.now() + 15 * 60000,
    });
    res.cookie("pos_staff", token, {
      httpOnly: true,
      sameSite: "strict",
      path: "/api",
    });
    res.json(identity);
  });
  app.use("/api", allowed);
  app.get("/api/me", (req, res) => res.json(req.staff));
  app.post("/api/activity", async (req, res) => {
    req.staff.until = Date.now() + 15 * 60000;
    await stores[req.staff.store].db.$executeRawUnsafe(
      "UPDATE Session SET expires=? WHERE id=?",
      new Date(req.staff.until).toISOString(),
      req.staff.sessionRecord,
    );
    res.json({ ok: true });
  });
  app.post("/api/logout", async (req, res) => {
    sessions.delete(req.sessionId);
    await stores[req.staff.store].db.$executeRawUnsafe(
      "UPDATE Session SET closed=? WHERE id=?",
      new Date().toISOString(),
      req.staff.sessionRecord,
    );
    res.clearCookie("pos_staff", { path: "/api" });
    res.json({ ok: true });
  });
  app.use("/api/staff", (req, res, next) =>
    req.staff.role === "Admin"
      ? next()
      : res.status(403).json({ error: "Administrator required" }),
  );
  app.get("/api/staff", async (req, res) =>
    res.json(
      await stores[req.staff.store].db.user.findMany({ select: publicFields }),
    ),
  );
  app.post("/api/staff", async (req, res) => {
    const { username, role, password, pin, register, enabled, id } = req.body;
    if (
      !/^[a-z0-9_.-]{2,40}$/.test(username) ||
      username === "admin" ||
      !["Cashier", "Manager"].includes(role) ||
      !["", ...registers].includes(register) ||
      typeof enabled !== "boolean"
    )
      throw Error("Invalid employee details");
    const db = stores[req.staff.store].db;
    const prior = id && (await db.user.findUnique({ where: { id } }));
    if (id && (!prior || prior.role === "Admin"))
      throw Error("Invalid employee");
    const data = { username, role, register: register || null, enabled };
    if (password || !prior) {
      if (
        typeof password !== "string" ||
        password.length < 10 ||
        password.length > 128
      )
        throw Error("Use a 10–128 character password");
      data.passwordHash = hash(password);
    }
    if (role === "Manager" && (pin || !prior?.pinHash)) {
      if (!/^\d{6,10}$/.test(pin)) throw Error("Use a 6–10 digit approval PIN");
      data.pinHash = hash(pin);
    }
    if (role === "Cashier") data.pinHash = null;
    const result = await db.$transaction(async (tx) => {
      const row = prior
        ? await tx.user.update({ where: { id }, data, select: publicFields })
        : await tx.user.create({
            data: { ...data, id: randomUUID() },
            select: publicFields,
          });
      await tx.$executeRawUnsafe(
        "INSERT OR IGNORE INTO UserStore VALUES (?,?)",
        row.id,
        req.staff.store,
      );
      await tx.$executeRawUnsafe(
        "INSERT INTO AccountAudit VALUES (?,?,?,?,?)",
        randomUUID(),
        req.staff.id,
        row.id,
        prior ? "Employee updated" : "Employee created",
        new Date().toISOString(),
      );
      return row;
    });
    for (const [token, session] of sessions)
      if (session.id === id) sessions.delete(token);
    res.json(result);
  });
}
module.exports = { staffRoutes, verify };
