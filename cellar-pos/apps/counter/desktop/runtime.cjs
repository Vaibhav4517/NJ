const express = require("express");
const path = require("node:path");
const fs = require("node:fs");
const { randomBytes, randomUUID } = require("node:crypto");
const {
  requireSecret,
  sameSecret,
} = require("../../../packages/shared/config.cjs");
const dist = path.join(__dirname, "../../../dist/counter");

async function start(directory) {
  if (!process.env.COUNTER_STORE_URL)
    return require("../../store-server/src/api.cjs").start(directory, { dist });
  const identityPath = path.join(directory, "counter-id");
  try {
    fs.writeFileSync(identityPath, randomUUID(), { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  const counterId = fs.readFileSync(identityPath, "utf8").trim();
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
        };
        for (const name of ["content-type", "cookie"])
          if (req.headers[name]) headers[name] = req.headers[name];
        const response = await fetch(upstream, {
          method: req.method,
          headers,
          body: req.body,
          redirect: "error",
          signal: AbortSignal.timeout(10000),
        });
        for (const name of ["content-type", "cache-control", "set-cookie"]) {
          const value = response.headers.get(name);
          if (value) res.set(name, value);
        }
        res
          .status(response.status)
          .send(Buffer.from(await response.arrayBuffer()));
      } catch {
        res.status(503).json({
          error:
            "Store server unavailable. Keep this ticket and verify payment status after reconnecting.",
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
    stop: () => new Promise((resolve) => listener.close(resolve)),
  };
}
module.exports = { start };
