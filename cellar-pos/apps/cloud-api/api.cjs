const express = require("express");
const { validStore, sameSecret } = require("../../packages/shared/config.cjs");
const { saleEvent } = require("../../packages/shared/reporting.cjs");

function createApp({ stores, reportToken, dist }) {
  const app = express();
  app.disable("x-powered-by");
  app.use("/api", (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  app.get("/api/health", (_req, res) => res.json({ ok: true }));
  app.post(
    "/api/v1/stores/:store/sales",
    express.json({ limit: "16kb" }),
    async (req, res) => {
      const store = req.params.store;
      const connection = validStore(store) && stores.get(store);
      if (
        !connection ||
        !sameSecret(req.get("authorization"), "Bearer " + connection.token)
      )
        return res.status(403).json({ error: "Store ingestion access denied" });
      const event = saleEvent(req.body, store);
      if (!event) return res.status(400).json({ error: "Invalid sale event" });
      const saved = await connection.events.upsert({
        where: { id: event.id },
        create: event,
        update: {},
      });
      if (
        saved.store !== store ||
        saved.register !== event.register ||
        saved.totalCents !== event.totalCents ||
        saved.occurredAt.getTime() !== event.occurredAt.getTime()
      )
        return res
          .status(409)
          .json({ error: "Event ID already identifies a different sale" });
      res.json({ id: saved.id });
    },
  );
  app.get("/api/v1/report/sales", async (req, res) => {
    if (!sameSecret(req.get("authorization"), "Bearer " + reportToken))
      return res.status(403).json({ error: "Reporting access denied" });
    const result = await Promise.all(
      [...stores].map(async ([store, { events }]) => {
        try {
          const stats = await events.aggregate({
            where: { store },
            _count: { _all: true },
            _sum: { totalCents: true },
            _max: { receivedAt: true },
          });
          return {
            store,
            sales: stats._count._all,
            totalCents: stats._sum.totalCents ?? 0,
            lastReceivedAt: stats._max.receivedAt,
          };
        } catch {
          return { store, unavailable: true };
        }
      }),
    );
    res.json({ stores: result });
  });
  app.use("/api", (_req, res) =>
    res.status(404).json({ error: "Unknown API route" }),
  );
  if (dist) app.use(express.static(dist));
  app.use((err, _req, res, _next) => {
    const status = err.status === 400 || err.status === 413 ? err.status : 503;
    res
      .status(status)
      .json({
        error:
          status === 503
            ? "Reporting database unavailable"
            : "Invalid request body",
      });
  });
  return app;
}
module.exports = { createApp };
