const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { createApp } = require("../apps/cloud-api/api.cjs");
test("cloud sale ingestion is scoped and idempotent, and drives the head-office report", async () => {
  const rows = new Map(),
    token = randomUUID(),
    report = randomUUID();
  const events = {
    async upsert({ where, create }) {
      if (!rows.has(where.id))
        rows.set(where.id, { ...create, receivedAt: new Date() });
      return rows.get(where.id);
    },
    async aggregate() {
      return {
        _count: { _all: rows.size },
        _sum: {
          totalCents: [...rows.values()].reduce(
            (sum, x) => sum + x.totalCents,
            0,
          ),
        },
        _max: { receivedAt: new Date() },
      };
    },
  };
  const app = createApp({
    stores: new Map([["store1", { token, events }]]),
    reportToken: report,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const origin = "http://127.0.0.1:" + server.address().port;
    const body = {
      id: randomUUID(),
      register: "R10",
      occurredAt: new Date().toISOString(),
      totalCents: 3198,
    };
    const sale = (key, data = body, store = "store1") =>
      fetch(origin + "/api/v1/stores/" + store + "/sales", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + key,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(data),
      });
    assert.equal((await sale(report)).status, 403);
    assert.equal((await sale(token, body, "store2")).status, 403);
    assert.equal((await sale(token, { ...body, totalCents: -1 })).status, 400);
    assert.equal((await sale(token)).status, 200);
    assert.equal((await sale(token)).status, 200);
    assert.equal((await sale(token, { ...body, totalCents: 100 })).status, 409);
    assert.equal((await fetch(origin + "/api/v1/report/sales")).status, 403);
    const response = await fetch(origin + "/api/v1/report/sales", {
      headers: { Authorization: "Bearer " + report },
    });
    const { stores } = await response.json();
    assert.equal(stores[0].totalCents, 3198);
    assert.equal(stores[0].sales, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
