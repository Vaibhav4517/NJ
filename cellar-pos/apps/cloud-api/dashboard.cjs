const { randomBytes, timingSafeEqual } = require("node:crypto");
const { valid, derive } = require("./users.cjs");
const base = "/api/v1/dashboard";
const ttl = 8 * 3600000;
function date(value) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\d$/.test(value)) return;
  const d = new Date(value);
  if (Number.isFinite(+d) && d.toISOString().startsWith(value)) return d;
}
function routes(app, { users, stores, log }) {
  const sessions = new Map(),
    attempts = new Map();
  const profile = ({ name, role, ids }) => ({ name, role, ids });
  const cookie = (req) => ({
    httpOnly: true,
    sameSite: "strict",
    path: base,
    secure: !["127.0.0.1", "localhost", "[::1]"].includes(req.hostname),
  });
  app.post(
    base + "/login",
    require("express").json({ limit: "2kb" }),
    async (req, res) => {
      const now = Date.now();
      for (const map of [sessions, attempts])
        for (const [key, item] of map) if (item.expires <= now) map.delete(key);
      const count = attempts.get(req.ip) || { expires: now + 60000, n: 0 };
      attempts.set(req.ip, count);
      if (++count.n > 12)
        return res
          .status(429)
          .json({ error: "Too many attempts. Try again in one minute." });
      const { name, password } = req.body || {},
        user = users.get(name);
      const hash = await derive(
        typeof password === "string" ? password : "",
        user?.salt || "0".repeat(32),
        32,
      );
      if (
        !valid(user, stores) ||
        !timingSafeEqual(hash, Buffer.from(user.hash, "hex"))
      ) {
        log({
          service: "dashboard",
          action: "login denied",
          user: user?.name ?? null,
          time: new Date(),
        });
        return res
          .status(401)
          .json({ error: "Incorrect username or password." });
      }
      log({
        service: "dashboard",
        action: "login",
        user: user.name,
        time: new Date(),
      });
      attempts.delete(req.ip);
      const id = randomBytes(32).toString("hex");
      sessions.set(id, { user, expires: now + ttl });
      res
        .cookie("office", id, { ...cookie(req), maxAge: ttl })
        .json(profile(user));
    },
  );
  app.use(base, (req, res, next) => {
    const id = req
      .get("cookie")
      ?.match(/(?:^|;\s*)office=([a-f0-9]{64})(?:;|$)/)?.[1];
    const session = sessions.get(id);
    if (
      !session ||
      session.expires <= Date.now() ||
      users.get(session.user.name) !== session.user ||
      !valid(session.user, stores)
    ) {
      sessions.delete(id);
      return res.status(401).json({ error: "Sign in to continue." });
    }
    req.account = session.user;
    req.sessionId = id;
    next();
  });
  app.post(base + "/logout", (req, res) => {
    log({
      service: "dashboard",
      action: "logout",
      user: req.account.name,
      time: new Date(),
    });
    sessions.delete(req.sessionId);
    res.clearCookie("office", cookie(req)).json({ ok: true });
  });
  app.get(base + "/me", (req, res) => res.json(profile(req.account)));
  app.get(base + "/overview", async (req, res) => {
    const { store } = req.query,
      ids = req.account.ids;
    if (store !== undefined && !ids.includes(store))
      return res.status(403).json({ error: "Store access denied." });
    const from = date(req.query.from),
      to = date(req.query.to);
    if (!from || !to || to < from)
      return res.status(400).json({ error: "Choose a valid date range." });
    const until = new Date(+to + 86400000);
    const rows = await Promise.all(
      (store ? [store] : ids).map(async (store) => {
        let timer;
        try {
          const result = await Promise.race([
            stores.get(store).repository.overview(from, until),
            new Promise((_, reject) => {
              timer = setTimeout(reject, 10000);
            }),
          ]);
          const { snapshot, ...report } = result;
          return {
            store,
            ...report,
            snapshot,
            stale:
              !snapshot ||
              Date.now() - new Date(snapshot.receivedAt).getTime() > 120000,
          };
        } catch {
          log({ service: "dashboard", store, code: "REPORT_UNAVAILABLE" });
          return { store, unavailable: true };
        } finally {
          clearTimeout(timer);
        }
      }),
    );
    const good = rows.filter((row) => !row.unavailable);
    res.json({
      stores: rows,
      totalCents: good.reduce((s, r) => s + r.totalCents, 0),
      sales: good.reduce((s, r) => s + r.sales, 0),
      asOf: new Date(),
    });
  });
}
module.exports = { routes };
