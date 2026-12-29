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

const idle = 15 * 60000;
const grantDuration = 30 * 86400000;
async function audit(db, user, action, register) {
  await db.$executeRawUnsafe(
    "INSERT INTO SecurityEvent VALUES (?,?,?,?,?,?)",
    randomUUID(),
    user?.username ?? null,
    user?.id ?? null,
    action,
    register,
    new Date().toISOString(),
  );
}
async function assign(tx, id, store) {
  await tx.$executeRawUnsafe(
    "INSERT OR IGNORE INTO UserStore VALUES (?,?)",
    id,
    store,
  );
  await tx.$executeRawUnsafe(
    "INSERT INTO AccessGrant(userId,storeId,validUntil) VALUES (?,?,?) ON CONFLICT(userId,storeId) DO UPDATE SET validUntil=excluded.validUntil",
    id,
    store,
    new Date(Date.now() + grantDuration).toISOString(),
  );
  await tx.$executeRawUnsafe(
    "UPDATE Session SET closed=? WHERE userId=? AND closed IS NULL",
    new Date().toISOString(),
    id,
  );
}
async function authorized(db, user, store, register) {
  if (
    !user?.enabled ||
    !["Admin", "Manager", "Cashier"].includes(user.role) ||
    (user.register && user.register !== register)
  )
    return false;
  const [row] = await db.$queryRawUnsafe(
    "SELECT g.validUntil FROM AccessGrant g JOIN UserStore m USING(userId,storeId) JOIN RegisterSettings r ON r.registerId=? AND r.enabled=1 WHERE g.userId=? AND g.storeId=?",
    register,
    user.id,
    store,
  );
  return (
    row && (user.role === "Admin" || Date.parse(row.validUntil) > Date.now())
  );
}
function staffRoutes(app, stores, registers) {
  const sessions = new Map(),
    attempts = new Map();
  async function allowed(req, res, next) {
    const id = req.headers.cookie?.match(
      /(?:^|; *)pos_staff=([a-f0-9]{64})(?:;|$)/,
    )?.[1];
    const session = sessions.get(id);
    if (session && session.counterId !== req.counterId)
      return res
        .status(403)
        .json({ error: "Session belongs to another counter" });
    if (session && session.until > Date.now()) {
      const db = stores[session.store].db;
      const row = await db.session.findUnique({
        where: { id: session.sessionRecord },
        include: { User: true },
      });
      if (
        row &&
        !row.closed &&
        Date.parse(row.expires) > Date.now() &&
        row.User.id === session.id &&
        row.User.role === session.role &&
        row.User.username === session.username &&
        (await authorized(db, row.User, session.store, session.register))
      ) {
        req.staff = session;
        req.sessionId = id;
        return next();
      }
    }
    sessions.delete(id);
    return res
      .status(401)
      .json({ error: "Session expired or revoked. Sign in again." });
  }
  app.post("/api/login", async (req, res) => {
    const { store, register, username, password, code } = req.body;
    const db =
      typeof store === "string" &&
      Object.hasOwn(stores, store) &&
      stores[store].db;
    if (
      !db ||
      !registers.includes(register) ||
      typeof username !== "string" ||
      !/^[a-z0-9_.-]{2,40}$/i.test(username) ||
      typeof password !== "string" ||
      password.length > 256
    )
      return res.status(403).json({ error: "Invalid sign-in details" });
    const name = username.toLowerCase(),
      key = store + "/" + name,
      now = Date.now();
    for (const [id, s] of sessions) if (s.until <= now) sessions.delete(id);
    for (const [k, time] of attempts) if (time <= now) attempts.delete(k);
    if (attempts.has(key))
      return res.status(429).json({ error: "Wait before trying again" });
    attempts.set(key, now + 2000);
    const [lane] = await db.$queryRawUnsafe(
      "SELECT name,enabled FROM RegisterSettings WHERE registerId=?",
      register,
    );
    let user = await db.user.findUnique({ where: { username: name } });
    const bootstrap =
      name === "admin" &&
      !user &&
      !!process.env.ADMIN_PASSWORD &&
      password === process.env.ADMIN_PASSWORD;
    const deny = async (message = "Sign-in failed") => {
      await audit(db, user, "Login denied", register);
      return res.status(403).json({ error: message });
    };
    if (
      !lane?.enabled ||
      (!bootstrap && (!user?.enabled || !verify(password, user.passwordHash)))
    )
      return deny();
    if (!bootstrap && !(await authorized(db, user, store, register)))
      return deny(
        "Store access expired or not authorized. Contact your administrator.",
      );
    let step;
    if (bootstrap || user.role === "Admin") {
      const secret =
        process.env[
          name === "admin"
            ? "ADMIN_TOTP_SECRET"
            : "ADMIN_MFA_" + name.toUpperCase()
        ];
      if (!secret || typeof code !== "string" || !/^\d{6}$/.test(code))
        return deny();
      const timestamp = Date.now();
      const offset = new TOTP({ secret: Secret.fromBase32(secret) }).validate({
        token: code,
        window: 1,
        timestamp,
      });
      if (offset === null) return deny();
      step = Math.floor(timestamp / 30000) + offset;
    }
    const sessionRecord = randomUUID(),
      until = now + idle,
      absolute = now + 8 * 3600000;
    let grantEnd = absolute;
    const accepted = await db.$transaction(async (tx) => {
      if (bootstrap) {
        user = await tx.user.create({
          data: {
            id: randomUUID(),
            username: name,
            role: "Admin",
            passwordHash: hash(password),
          },
        });
        await assign(tx, user.id, store);
      } else {
        const current = await tx.user.findUnique({ where: { id: user.id } });
        if (
          current?.passwordHash !== user.passwordHash ||
          current.role !== user.role ||
          !(await authorized(tx, current, store, register))
        )
          return false;
      }
      if (
        step !== undefined &&
        !(await tx.$executeRawUnsafe(
          "UPDATE AccessGrant SET lastStep=? WHERE userId=? AND storeId=? AND lastStep<?",
          step,
          user.id,
          store,
          step,
        ))
      )
        return false;
      if (user.role !== "Admin") {
        const grant = await tx.accessGrant.findUniqueOrThrow({
          where: { userId_storeId: { userId: user.id, storeId: store } },
        });
        grantEnd = Math.min(absolute, Date.parse(grant.validUntil));
      }
      await tx.session.create({
        data: {
          id: sessionRecord,
          userId: user.id,
          registerId: register,
          opened: new Date(now).toISOString(),
          expires: new Date(Math.min(until, grantEnd)).toISOString(),
        },
      });
      await audit(tx, user, "Login", register);
      return true;
    });
    if (!accepted) return deny();
    attempts.delete(key);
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
      until: Math.min(until, grantEnd),
      absolute: grantEnd,
    });
    res.cookie("pos_staff", token, {
      httpOnly: true,
      sameSite: "strict",
      path: "/api",
      secure: req.secure,
      maxAge: grantEnd - now,
    });
    res.json({ ...identity, until: Math.min(until, grantEnd) });
  });
  app.use("/api", allowed);
  app.get("/api/me", (req, res) => res.json(req.staff));
  app.post("/api/activity", async (req, res) => {
    req.staff.until = Math.min(req.staff.absolute, Date.now() + idle);
    await stores[req.staff.store].db.$executeRawUnsafe(
      "UPDATE Session SET expires=? WHERE id=?",
      new Date(req.staff.until).toISOString(),
      req.staff.sessionRecord,
    );
    res.json({ ok: true, until: req.staff.until });
  });
  app.post("/api/logout", async (req, res) => {
    sessions.delete(req.sessionId);
    await stores[req.staff.store].db.$executeRawUnsafe(
      "UPDATE Session SET closed=? WHERE id=?",
      new Date().toISOString(),
      req.staff.sessionRecord,
    );
    await audit(
      stores[req.staff.store].db,
      req.staff,
      "Logout",
      req.staff.register,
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
      (
        await stores[req.staff.store].db.user.findMany({
          select: {
            ...publicFields,
            UserStore: {
              where: { storeId: req.staff.store },
              include: { grant: true },
            },
          },
        })
      ).map(({ UserStore, ...user }) => ({
        ...user,
        validUntil: UserStore[0]?.grant?.validUntil,
      })),
    ),
  );
  app.post("/api/staff", async (req, res) => {
    const { username, role, password, pin, register, enabled, id } = req.body;
    if (
      typeof username !== "string" ||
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
      if (typeof pin !== "string" || !/^\d{6,10}$/.test(pin))
        throw Error("Use a 6–10 digit approval PIN");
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
      await assign(tx, row.id, req.staff.store);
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
module.exports = { staffRoutes, verify, authorized, assign, audit, hash };
