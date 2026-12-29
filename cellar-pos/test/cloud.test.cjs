const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { createApp } = require("../apps/cloud-api/api.cjs");
test("cloud setup keeps private tokens and maps one branch to distinct databases", async (t) => {
  const fs = require("node:fs/promises");
  const path = require("node:path");
  const { prepare } = require("../apps/cloud-api/check.cjs");
  const { configuration } = require("../apps/cloud-api/config.cjs");
  const dir = await fs.mkdtemp(path.join(require("node:os").tmpdir(), "pos-env-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  assert.equal(prepare(dir), true);
  const file = path.join(dir, ".env");
  const initial = await fs.readFile(file, "utf8");
  assert.equal(prepare(dir), false);
  assert.equal(await fs.readFile(file, "utf8"), initial);
  const env = require("dotenv").parse(initial);
  env.NEON_DATABASE_URL = "postgresql://test:" + randomUUID() +
    "@example-pooler.us-west-2.aws.neon.tech/neondb?sslmode=require";
  const { migrationUrl } = require("../apps/cloud-api/provision.cjs");
  const custom = "postgresql://example-pooler.internal/store1";
  assert.equal(migrationUrl(custom), custom);
  const { stores } = configuration(env);
  assert.equal(stores.size, 5);
  for (const [id, { url }] of stores) {
    assert.equal(new URL(url).pathname, "/" + id);
    assert.equal(migrationUrl(url), url.replace("-pooler.", "."));
    assert.equal(migrationUrl(migrationUrl(url)), migrationUrl(url));
  }
  env.CLOUD_STORE1_URL = stores.get("store2").url;
  assert.throws(() => configuration(env), /unique/);
});
test("cloud sale ingestion is scoped and idempotent, and drives the head-office report", async () => {
  const rows = new Map(),
    token = randomUUID(),
    report = randomUUID();
  const events = {
    async audit() {},
    async ingest(create) {
      const { id } = create;
      const old = rows.get(id);
      if (old)
        return old.payload.totalCents === create.payload.totalCents
          ? "duplicate"
          : "conflict";
      rows.set(id, { ...create, receivedAt: new Date() });
      return "accepted";
    },
    async report() {
      return {
        _count: { _all: rows.size },
        _sum: {
          totalCents: [...rows.values()].reduce(
            (sum, x) => sum + x.payload.totalCents,
            0,
          ),
        },
        _max: { receivedAt: new Date() },
      };
    },
  };
  const app = createApp({
    stores: new Map([["store1", { token, repository: events }]]),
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
    assert.equal(
      (await sale(token, { ...body, storeId: "store2" })).status,
      403,
    );
    assert.equal((await sale(token, { ...body, store: "store2" })).status, 403);
    assert.equal((await sale(token, { ...body, pin: "ignored" })).status, 400);
    assert.equal(rows.size, 0);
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

const { configuration } = require("../apps/cloud-api/config.cjs");
const { parseEvent } = require("../apps/cloud-api/events.cjs");

test("five-store environment example and duplicate store credential safeguards", () => {
  const env = require("dotenv").parse(
    require("node:fs").readFileSync(
      require("node:path").join(__dirname, "../apps/cloud-api/.env.example"),
    ),
  );
  env.CLOUD_REPORT_TOKEN = randomUUID();
  for (let i = 1; i <= 5; i++) {
    env["CLOUD_STORE" + i + "_TOKEN"] = randomUUID();
    env["CLOUD_STORE" + i + "_URL"] =
      "postgresql://test:" +
      randomUUID() +
      "@example.invalid/db" +
      i +
      "?sslmode=require";
  }
  assert.equal(configuration(env).stores.size, 5);
  assert.throws(() =>
    configuration({ ...env, CLOUD_STORE2_TOKEN: env.CLOUD_STORE1_TOKEN }),
  );
  assert.throws(() =>
    configuration({ ...env, CLOUD_STORE5_TOKEN: env.CLOUD_REPORT_TOKEN }),
  );
  assert.throws(() =>
    configuration({
      ...env,
      CLOUD_STORE2_URL:
        env.CLOUD_STORE1_URL.replace("test:", "other:") + "&connection_limit=4",
    }),
  );
  assert.throws(() =>
    configuration({
      ...env,
      CLOUD_STORE2_URL: env.CLOUD_STORE2_URL.split("?")[0],
    }),
  );
  assert.throws(
    () => configuration({ ...env, CLOUD_STORES_JSON: "{" }),
    /Invalid CLOUD_STORES_JSON/,
  );
});
test("event allowlist rejects extra fields, invalid timestamps and unsafe amounts", () => {
  const data = {
    id: randomUUID(),
    register: "R1",
    occurredAt: new Date().toISOString(),
    type: "sale.completed",
    payload: { totalCents: 25 },
  };
  for (const change of [
    { type: "user.created" },
    { register: "R11" },
    { payload: { totalCents: 25, storeId: "store2" } },
    { payload: { totalCents: 0.01 } },
    { occurredAt: "2026-02-31T00:00:00Z" },
    { id: [randomUUID()] },
  ])
    assert.equal(parseEvent({ ...data, ...change }, "store1"), null);
});
