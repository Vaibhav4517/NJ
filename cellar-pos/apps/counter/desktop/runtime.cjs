const express = require("express");
const path = require("node:path");
const fs = require("node:fs");
const { randomBytes, randomUUID } = require("node:crypto");
const {
  requireSecret,
  sameSecret,
  validStore,
} = require("../../../packages/shared/config.cjs");
const dist = path.join(__dirname, "../../../dist/counter");

async function start(directory) {
  const storeId = process.env.COUNTER_STORE_ID;
  const configured = process.env.COUNTER_ID?.trim().toLowerCase();
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  const binding = path.join(directory, "counter-store");
  const bound =
    fs.existsSync(binding) && fs.readFileSync(binding, "utf8").trim();
  if ((bound !== false || storeId) && !process.env.COUNTER_STORE_URL)
    throw Error(
      "This counter requires COUNTER_STORE_URL. Checkout unavailable.",
    );
  if (process.env.COUNTER_STORE_URL && !validStore(storeId))
    throw Error("Set COUNTER_STORE_ID to the store server's POS_STORE_ID");
  if (bound !== false && bound !== storeId)
    throw Error("This counter profile belongs to another store");
  if (configured && !uuid.test(configured))
    throw Error("COUNTER_ID must be a UUID");
  const identityPath = path.join(directory, "counter-id");
  try {
    fs.writeFileSync(identityPath, configured || randomUUID(), {
      flag: "wx",
      mode: 0o600,
    });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  const counterId = fs.readFileSync(identityPath, "utf8").trim();
  if (!uuid.test(counterId) || (configured && configured !== counterId))
    throw Error("COUNTER_ID does not match the saved device identity");
  if (!process.env.COUNTER_STORE_URL) {
    const service = await require("../../store-server/src/api.cjs").start(
      directory,
      { dist },
    );
    return { ...service, counterId };
  }
  const target = new URL(process.env.COUNTER_STORE_URL);
  if (
    !["http:", "https:"].includes(target.protocol) ||
    target.username ||
    target.password ||
    target.pathname !== "/" ||
    target.search ||
    target.hash
  )
    throw Error("COUNTER_STORE_URL must be an HTTP(S) origin");
  const serviceToken = requireSecret(
    process.env.STORE_ACCESS_TOKEN,
    "STORE_ACCESS_TOKEN",
  );
  if (bound === false) fs.writeFileSync(binding, storeId, { flag: "wx" });
  const cache = await require("./cache.cjs").openCache(directory, {
    storeId,
    counterId,
    serverOrigin: target.origin,
  });
  const isolated = await require("./isolation.cjs").isolation(cache.db, {
    target,
    storeId,
    counterId,
    serviceToken,
  });
  let session, syncing;
  async function synchronize(state, headers, base) {
    const info = await cache.status();
    if (info.revision === state.catalogRevision && info.revision) {
      if (Date.now() - info.lastSuccess > 5000 || info.stale)
        await cache.touch(info.revision);
    } else {
      if (!syncing)
        syncing = (async () => {
          const response = await fetch(
            new URL(base + "/cache-catalog", target),
            {
              headers,
              redirect: "error",
              signal: AbortSignal.timeout(10000),
            },
          );
          if (!response.ok || response.headers.get("x-store-id") !== storeId)
            throw Error("Catalog unavailable");
          await cache.replace(await response.json());
        })().finally(() => {
          syncing = null;
        });
      await syncing;
    }
    return cache.status();
  }
  const token = randomBytes(32).toString("hex"),
    app = express();
  let origin;
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    res.set(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'",
    );
    if (
      req.headers.host !== new URL(origin).host ||
      !sameSecret(req.headers["x-pos-session"], token)
    )
      return res.sendStatus(403);
    next();
  });
  app.use(
    "/api",
    express.raw({ type: "application/json", limit: "48kb" }),
    async (req, res) => {
      try {
        const upstream = new URL(target);
        const relative = new URL(req.originalUrl, "http://localhost");
        upstream.pathname = relative.pathname;
        upstream.search = relative.search;
        const headers = {
          "x-pos-session": serviceToken,
          "x-counter-id": counterId,
          "x-store-id": storeId,
        };
        for (const name of ["content-type", "cookie"])
          if (req.headers[name]) headers[name] = req.headers[name];
        const cookie = req.headers.cookie?.match(
          /(?:^|; )pos_staff=([a-f0-9]{64})/,
        )?.[1];
        const allowed =
          session && session.cookie === cookie && session.until > Date.now();
        const base = allowed ? "/api/" + storeId + "/" + session.register : "";
        const route =
          allowed && relative.pathname.startsWith(base + "/")
            ? relative.pathname.slice(base.length)
            : "";
        const register = session?.register;
        if (relative.pathname.includes("/device/")) {
          if (!allowed)
            return res.status(401).json({ error: "Sign in to this counter" });
          res.set("Cache-Control", "no-store");
          if (route.startsWith("/device/isolation")) {
            try {
              if (route === "/device/isolation" && req.method === "GET")
                return res.json(await isolated.status(session));
              if (req.method === "POST") {
                const input = JSON.parse(req.body);
                if (route === "/device/isolation/quote") {
                  const quote = await isolated.sale(session, input, true);
                  return res.json({
                    total: quote.total,
                    tax: quote.tax,
                    age: quote.age,
                    restricted: quote.items.some((i) => i.restricted),
                  });
                }
                if (route === "/device/isolation/sale")
                  return res.json(await isolated.sale(session, input, false));
                if (route === "/device/isolation/move")
                  return res.json(
                    await isolated.move(session, req.headers.cookie, input),
                  );
              }
            } catch (e) {
              return res.status(409).json({
                error: e.code
                  ? "Local operation could not be confirmed. Check the receipt or transfer queue."
                  : e.message,
              });
            }
          }
          if (route === "/device/draft") {
            if (req.method === "POST") {
              const cart = JSON.parse(req.body);
              if (!Array.isArray(cart.items))
                return res.status(400).json({ error: "Invalid draft" });
              await cache.save(register, cart);
              return res.json({ ok: true });
            }
            return res.json(await cache.restore(register));
          }
          if (route === "/device/search")
            return res.json({
              ...(await cache.search(req.query, session.role)),
              cache: await cache.status(),
            });
          if (route.startsWith("/device/barcode/"))
            return res.json({
              pack: await cache.barcode(decodeURIComponent(route.slice(16))),
              cache: await cache.status(),
            });
          if (route === "/device/recent")
            return res.json(await cache.recent(register, req.query.offset));
          if (route.startsWith("/device/receipt/"))
            return res.json(
              await cache.receipt(
                register,
                decodeURIComponent(route.slice(16)),
              ),
            );
          return res.status(404).json({ error: "Unknown device request" });
        }
        if (route === "/attempts" && req.method === "POST") isolated.terminal();
        const sale =
          route === "/action/sale" && req.method === "POST"
            ? JSON.parse(req.body)
            : null;
        if (sale) {
          try {
            await cache.begin(register, session.username, sale);
          } catch (e) {
            return res.status(400).json({
              error: e.code
                ? "Unable to save a pending sale. Check counter storage."
                : e.message,
            });
          }
        }
        const response = await fetch(upstream, {
          method: req.method,
          headers,
          body: req.body,
          redirect: "error",
          signal: AbortSignal.timeout(10000),
        }).catch((e) => {
          isolated.connection(false);
          throw e;
        });
        isolated.connection(true);
        if (
          response.status < 500 &&
          response.headers.get("x-store-id") !== storeId
        )
          return res.status(503).json({
            error:
              "Store identity mismatch. Check the server address and store ID.",
          });
        if (!response.headers.get("content-type")?.includes("application/json"))
          throw Error("Invalid response");
        const result = await response.json();
        const endpoint = relative.pathname;
        if (response.ok && ["/api/login", "/api/me"].includes(endpoint)) {
          const key =
            response.headers
              .get("set-cookie")
              ?.match(/pos_staff=([a-f0-9]{64})/)?.[1] || cookie;
          session = {
            ...result,
            cookie: key,
            until: Math.min(result.until ?? Infinity, Date.now() + 15 * 60000),
          };
          result.deviceCache = true;
        }
        if (response.ok && endpoint === "/api/activity" && allowed)
          session.until = Math.min(
            result.until ?? Infinity,
            Date.now() + 15 * 60000,
          );
        if (endpoint === "/api/logout" || (response.status === 401 && allowed))
          session = null;
        if (response.ok && route === "/state") {
          await isolated.refresh(session, req.headers.cookie);
          result.isolation = await isolated.status(session);
          void isolated.sync();
          try {
            result.cache = await synchronize(result, headers, base);
            if (result.cache.revision !== result.catalogRevision)
              result.cache.stale = true;
          } catch {
            result.cache = { ...(await cache.status()), stale: true };
          }
        }
        if (sale && response.status === 400)
          await cache.reject(register, sale.id);
        if (
          response.ok &&
          (sale ||
            route.startsWith("/completed/") ||
            route.startsWith("/receipts/"))
        )
          await cache.remember(
            register,
            result,
            sale?.id ||
              (route.startsWith("/completed/") ? route.slice(11) : null),
          );
        for (const name of ["content-type", "cache-control", "set-cookie"]) {
          const value = response.headers.get(name);
          if (value) res.set(name, value);
        }
        res.status(response.status).json(result);
      } catch {
        res.status(503).json({
          error:
            "Store server unavailable. Checkout is disabled until reconnection.",
        });
      }
    },
  );
  app.use(express.static(dist));
  const listener = await new Promise((resolve, reject) => {
    const server = app.listen(
      Number(process.env.POS_PORT || 41789),
      "127.0.0.1",
      () => resolve(server),
    );
    server.once("error", reject);
  });
  origin = "http://127.0.0.1:" + listener.address().port;
  return {
    origin,
    token,
    stop: async () => {
      await new Promise((resolve) => {
        const drain = setInterval(() => listener.closeIdleConnections(), 200);
        listener.close(() => {
          clearInterval(drain);
          resolve();
        });
      });
      await isolated.stop();
      await cache.close();
    },
  };
}
module.exports = { start };
