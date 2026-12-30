const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { Secret, TOTP } = require("otpauth");
const { start } = require("../apps/store-server/src/api.cjs");

test("LAN purchasing uses staff sessions, scopes reads, issues immutable PDFs and records pending mail", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "purchase-http-"));
  const secret = new Secret();
  process.env.ADMIN_PASSWORD = randomUUID();
  process.env.ADMIN_TOTP_SECRET = secret.base32;
  process.env.SMTP_ENABLED = "false";
  const server = await start(dir, {
    storeIds: ["store1"],
    registers: ["R1"],
    port: 0,
    accessToken: randomUUID(),
    dist: null,
  });
  t.after(async () => {
    await server.stop();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const headers = {
    "x-pos-session": server.token,
    "x-counter-id": randomUUID(),
    "content-type": "application/json",
  };
  const request = (url, data) =>
    fetch(server.origin + "/api/" + url, {
      headers,
      method: data ? "POST" : "GET",
      body: data && JSON.stringify(data),
    });
  const login = await request("login", {
    store: "store1",
    register: "R1",
    username: "admin",
    password: process.env.ADMIN_PASSWORD,
    code: new TOTP({ secret }).generate(),
  });
  headers.cookie = login.headers.get("set-cookie").split(";")[0];
  const call = async (route, data) => {
    const res = await request("store1/R1/" + route, data);
    const result = await res.json();
    assert.equal(res.status, 200, result.error);
    return result;
  };
  const action = (kind, data) =>
    call("action/" + kind, { id: randomUUID(), data });
  const vendor = (
    await action("vendor", {
      name: "Case Supply",
      opening: 33,
      effective: "2026-01-01",
    })
  ).id;
  const buy = (op, b) => action("purchase", { op, vendor, ...b });
  const po = (
    await buy("order", {
      lines: [{ product: "P1", qty: 1, cost: 1500, barcode: "03001" }],
    })
  ).docs[0];
  await buy("approve", { ref: po.id, revision: 1 });
  const grn = (
    await buy("receive", { ref: po.id, revision: 2, lines: [{ delivered: 1 }] })
  ).docs[0];
  const page = await call("purchasing?kind=GRN&vendor=" + vendor);
  assert.equal(page.docs[0].id, grn.id);
  assert.equal(page.products[0].actual, 1500);
  assert.equal(page.summary.Outstanding, "$0.33");
  const url = "purchasing?document=" + grn.id;
  assert.equal(
    Buffer.from((await call(url + "&pdf=1")).pdf, "base64")
      .subarray(0, 4)
      .toString(),
    "%PDF",
  );
  await buy("email", {
    recipient: "qa@example.test",
    ref: grn.id,
    revision: 1,
    subject: "Delivery",
  });
  assert.equal((await call(url)).mail[0].status, "Queued");
  assert.equal((await request("store2/R1/purchasing")).status, 404);
  assert.equal(
    (await request("store1/R1/purchasing?report=Statement")).status,
    200,
  );
});
