const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Secret, TOTP } = require("otpauth");
const path = require("node:path"),
  fs = require("node:fs/promises");
const { PrismaClient } = require("../generated/store-sqlite");
const { start } = require("../apps/store-server/src/api.cjs");
const { provision } = require("../scripts/store-admin.cjs");

test("Store access without internet, scoped roles, durable MFA, refunds and revocation", async (t) => {
  const dir = await fs.mkdtemp(
    path.join(require("node:os").tmpdir(), "access-"),
  );
  const file = path.join(dir, "store1.db");
  const db = new PrismaClient({
    datasourceUrl: "file:" + file.replaceAll("\\", "/"),
  });
  const boot = () =>
    start(dir, {
      port: 0,
      storeIds: ["store1", "store2"],
      registers: ["R1", "R2"],
    });
  let service = await boot();
  t.after(async () => {
    await service.stop();
    await db.$disconnect();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const password = randomUUID(),
    secret = new Secret();
  process.env.ADMIN_PASSWORD = password;
  process.env.ADMIN_TOTP_SECRET = secret.base32;
  const counter = randomUUID();
  async function request(cookie, route, body, status = 200) {
    const r = await fetch(service.origin + "/api/" + route, {
      method: body ? "POST" : "GET",
      headers: {
        "x-counter-id": counter,
        "x-pos-session": service.token,
        cookie,
        "Content-Type": "application/json",
      },
      body: body && JSON.stringify(body),
    });
    const data = await r.json();
    assert.equal(r.status, status, route + " " + JSON.stringify(data.error));
    return route === "login" && status === 200
      ? r.headers.get("set-cookie").split(";")[0]
      : data;
  }
  const login = (username, status = 200, extra = {}) =>
    request(
      "",
      "login",
      { username, password, register: "R1", store: "store1", ...extra },
      status,
    );
  const code = new TOTP({ secret }).generate();
  const admin = await login("admin", 200, { code });
  await login("admin", 403, { code });
  const manager = {
    username: "mary",
    password,
    role: "Manager",
    pin: "623451",
    enabled: true,
    register: "",
  };
  const seller = {
    username: "sam",
    password,
    role: "Cashier",
    enabled: true,
    register: "R1",
  };
  const m = await request(admin, "staff", manager);
  const u = await request(admin, "staff", seller);
  assert.ok(
    (await request(admin, "staff")).find((x) => x.id === m.id).validUntil,
  );
  assert.notEqual(
    (await db.user.findUnique({ where: { id: u.id } })).passwordHash,
    password,
  );
  const cashier = await login("sam"),
    mgr = await login("mary");
  await request(cashier, "store2/R1/state", null, 403);
  await login("sam", 403, { store: "store2" });
  await request(mgr, "staff", null, 403);
  const act = (cookie, kind, data, status, id = randomUUID()) =>
    request(cookie, "store1/R1/action/" + kind, { id, data }, status);
  for (const kind of ["stock", "refund", "product", "settings", "unknown"])
    await act(cashier, kind, {}, 403);
  await act(mgr, "settings", {}, 403);
  const p = await act(mgr, "product", {
    name: "Tea",
    price: 200,
    stock: 4,
    code: "76543",
    group: "Drinks",
  });
  await act(mgr, "product", {
    ...p,
    previousVersion: 1,
    previousStock: 4,
    price: 300,
  });
  await act(mgr, "stock", { id: p.id, delta: 1, reason: "Delivery" });
  await act(mgr, "open", { opening: 500 });
  const ticket = {
    method: "Cash",
    items: [{ id: p.id, qty: 1 }],
    received: 400,
  };
  await act(
    cashier,
    "sale",
    { ...ticket, exempt: true, approvedBy: "mary" },
    403,
  );
  const receipt = await act(cashier, "sale", ticket);
  const data = {
    saleId: receipt.id,
    amount: 99999,
    reason: "Unopened return",
    employee: "admin",
  };
  await act(cashier, "refund", data, 403);
  const key = randomUUID();
  const inventory = () =>
    db.inventory.findUnique({ where: { productId: p.id } });
  await db.$executeRawUnsafe(
    "CREATE TRIGGER fail_refund BEFORE INSERT ON AuditLog WHEN NEW.action='refund' BEGIN SELECT RAISE(ABORT, 'test rollback'); END",
  );
  await act(mgr, "refund", data, 500, key);
  assert.equal((await inventory()).units, 4);
  assert.equal(await db.payout.count(), 0);
  await db.$executeRawUnsafe("DROP TRIGGER fail_refund");
  const refund = await act(mgr, "refund", data, 200, key);
  assert.equal(refund.amount, receipt.total);
  assert.equal(refund.actorId, m.id);
  assert.deepEqual(await act(mgr, "refund", data, 200, key), refund);
  await act(mgr, "refund", data, 400);
  assert.equal((await inventory()).units, 5);
  assert.deepEqual(
    await request(mgr, "store1/R1/receipts/" + receipt.id),
    receipt,
  );
  assert.equal((await act(mgr, "close", { counted: 500 })).expected, 500);
  const events = await request(admin, "store1/R1/audit");
  for (const action of ["Login", "Login denied", "stock", "product", "refund"])
    assert.ok(
      events.some((e) => e.action === action),
      action,
    );
  assert.ok(
    events.some(
      (e) => e.action.startsWith("Price change ") && e.employee === "mary",
    ),
  );
  assert.equal(
    events.filter((e) => e.action === "refund" && e.employee === "mary").length,
    1,
  );
  await db.session.updateMany({
    where: { userId: u.id },
    data: { expires: new Date(0).toISOString() },
  });
  await request(cashier, "activity", {}, 401);
  const fresh = await login("sam");
  await request(admin, "staff", { ...seller, id: u.id, enabled: false });
  await request(fresh, "me", null, 401);
  await db.accessGrant.updateMany({
    where: { userId: m.id },
    data: { validUntil: new Date(0).toISOString() },
  });
  await request(mgr, "me", null, 401);
  assert.match((await login("mary", 403)).error, /expired/);
  await request(admin, "staff", { ...manager, id: m.id });
  await service.stop();
  const named = await provision(file, "store1", "jules", "create");
  process.env.ADMIN_MFA_JULES = named.secret;
  service = await boot();
  await request(admin, "me", null, 401);
  await login("admin", 403, { code });
  await login("jules", 403, { password: named.password });
  await login("mary");
  await service.stop();
  const reset = await provision(file, "store1", "jules", "reset");
  process.env.ADMIN_MFA_JULES = reset.secret;
  service = await boot();
  const recovered = await login("jules", 200, {
    password: reset.password,
    code: new TOTP({ secret: Secret.fromBase32(reset.secret) }).generate(),
  });
  await request(recovered, "staff");
  await db.userStore.deleteMany({ where: { userId: m.id } });
  await login("mary", 403);
});
