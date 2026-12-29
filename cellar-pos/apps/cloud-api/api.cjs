const express = require("express");
const { sameSecret } = require("../../packages/shared/config.cjs");
const { parseEvent, isId } = require("./events.cjs");

function createApp({
  stores,
  users = new Map(),
  reportToken,
  dist,
  log = (entry) => console.info(JSON.stringify(entry)),
}) {
  const app = express();
  app.disable("x-powered-by");
  const telemetry = require("../../packages/shared/health.cjs");
  const errors = telemetry.observe(app, "cloud", log);
  app.use("/api", (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  app.get("/api/health", (_req, res) => res.json({ ok: true }));
  app.get("/api/health/detail", (req, res) => {
    if (
      !reportToken ||
      !sameSecret(req.get("authorization"), "Bearer " + reportToken)
    )
      return fail(req, res, 403, "HEALTH_DENIED", "Monitoring access denied");
    return telemetry.health(
      res,
      "cloud",
      __dirname,
      errors,
      [...stores].map(([id, item]) => [id, () => item.repository.health()]),
      log,
    );
  });
  function fail(req, res, status, code, error) {
    log({ service: "cloud", store: req.storeId ?? null, code, status });
    return res.status(status).json({ error, code, retryable: status >= 500 });
  }

  const base = "/api/v1/stores/:store";
  app.use(base, (req, res, next) => {
    // Resolve credentials independently of the requested destination.
    for (const [id, connection] of stores) {
      if (sameSecret(req.get("authorization"), "Bearer " + connection.token)) {
        req.storeId = id;
        req.repository = connection.repository;
      }
    }
    if (
      !req.storeId ||
      req.storeId !== req.params.store ||
      (req.get("x-store-id") !== undefined &&
        req.get("x-store-id") !== req.storeId)
    )
      return fail(
        req,
        res,
        403,
        "STORE_DENIED",
        "Store ingestion access denied",
      );
    next();
  });
  require("./dashboard.cjs").routes(app, { users, stores, log });
  app.post(
    base + "/snapshot",
    express.json({ limit: "4mb" }),
    async (req, res) => {
      const { storeId, pending, needsReview, lastUpload, lowStock } =
        req.body || {};
      if (storeId !== req.storeId)
        return fail(req, res, 403, "STORE_MISMATCH", "Invalid snapshot store");
      const count = (n) => Number.isInteger(n) && n >= 0 && n <= 2147483647;
      if (
        !count(pending) ||
        typeof needsReview !== "boolean" ||
        !(
          lastUpload === null ||
          (typeof lastUpload === "string" &&
            Number.isFinite(Date.parse(lastUpload)))
        ) ||
        !Array.isArray(lowStock) ||
        lowStock.some(
          (p) =>
            typeof p?.id !== "string" ||
            !/^[A-Za-z0-9_-]{1,80}$/.test(p.id) ||
            typeof p.name !== "string" ||
            !p.name ||
            p.name.length > 256 ||
            !count(p.stock) ||
            !count(p.reorder) ||
            p.stock > p.reorder,
        )
      )
        return fail(
          req,
          res,
          400,
          "INVALID_SNAPSHOT",
          "Invalid sync or stock fields",
        );
      await req.repository.snapshot({
        pending,
        needsReview,
        lastUpload: lastUpload ? new Date(lastUpload) : null,
        lowStock: lowStock.map(({ id, name, stock, reorder }) => ({
          id,
          name,
          stock,
          reorder,
        })),
      });
      res.json({ storeId });
    },
  );
  function ingest(legacy) {
    return async (req, res) => {
      const body = req.body,
        store = req.storeId,
        repo = req.repository;
      const supplied = [body?.storeId, body?.store];
      if (supplied.some((value) => value !== undefined && value !== store)) {
        await repo.audit("identity_mismatch");
        return fail(
          req,
          res,
          403,
          "STORE_MISMATCH",
          "Event store differs from authenticated store",
        );
      }
      const event = parseEvent(body, store, legacy);
      if (!event) {
        await repo.audit("invalid_event", isId(body?.id) ? body.id : null);
        return fail(
          req,
          res,
          400,
          "INVALID_EVENT",
          "Expected an approved event type and valid fields",
        );
      }
      const result = await repo.ingest(event);
      if (result === "conflict")
        return fail(
          req,
          res,
          409,
          "EVENT_CONFLICT",
          "Event or business ID conflicts with a saved record",
        );
      return res.json({ id: event.id, storeId: store, status: result });
    };
  }
  const json = express.json({ limit: "16kb" });
  app.post(base + "/sales", json, ingest(true));
  app.post(base + "/events", json, ingest(false));
  app.get(base + "/updates", async (req, res) => {
    const after = req.query.after ?? "0";
    if (
      typeof after !== "string" ||
      !/^\d+$/.test(after) ||
      Number(after) > 2147483647
    )
      return fail(
        req,
        res,
        400,
        "INVALID_CURSOR",
        "Expected a nonnegative update cursor",
      );
    const updates = await req.repository.updates(Number(after));
    res.json({ storeId: req.storeId, updates });
  });
  app.get(base + "/events/:id", async (req, res) => {
    if (!isId(req.params.id))
      return fail(req, res, 400, "INVALID_ID", "Expected an event UUID");
    const ack = await req.repository.status(req.params.id.toLowerCase());
    if (!ack)
      return fail(
        req,
        res,
        404,
        "UNKNOWN_EVENT",
        "No acknowledgment for this event",
      );
    res.json(ack);
  });

  app.get("/api/v1/report/sales", async (req, res) => {
    if (
      !reportToken ||
      !sameSecret(req.get("authorization"), "Bearer " + reportToken)
    )
      return fail(req, res, 403, "REPORT_DENIED", "Reporting access denied");
    const result = await Promise.all(
      [...stores].map(async ([store, { repository }]) => {
        try {
          const stats = await repository.report();
          return {
            store,
            sales: stats._count._all,
            totalCents: stats._sum.totalCents ?? 0,
            lastReceivedAt: stats._max.receivedAt,
          };
        } catch {
          log({ service: "cloud", store, code: "REPORT_UNAVAILABLE" });
          return { store, unavailable: true };
        }
      }),
    );
    res.json({ stores: result });
  });
  app.use("/api", (req, res) =>
    fail(req, res, 404, "NOT_FOUND", "Unknown API route"),
  );
  if (dist) app.use(express.static(dist));
  app.use((err, req, res, _next) => {
    if ([400, 413, 415].includes(err.status))
      return fail(
        req,
        res,
        err.status,
        "INVALID_BODY",
        "Invalid, unsupported or oversized request body",
      );
    return fail(
      req,
      res,
      503,
      "SYNC_UNAVAILABLE",
      "Store database unavailable or not provisioned",
    );
  });
  return app;
}
module.exports = { createApp };
