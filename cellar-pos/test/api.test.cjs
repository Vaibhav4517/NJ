const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { start } = require("../apps/store-server/src/api.cjs");

test("desktop HTTP session, till checkout, authorization and store isolation", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "cellar-http-"));
  process.env.POS_PORT = "0";
  delete process.env.STORE_1_URL;
  delete process.env.STORE_2_URL;
  const service = await start(directory);
  const { Secret, TOTP } = require("otpauth");
  const secret = new Secret();
  process.env.ADMIN_PASSWORD = randomUUID();
  process.env.ADMIN_TOTP_SECRET = secret.base32;
  const counterId = randomUUID();
  let cookie = "";
  const request = (route, body) =>
    fetch(service.origin + route, {
      method: body ? "POST" : "GET",
      headers: {
        "x-pos-session": service.token,
        "x-counter-id": counterId,
        "Content-Type": "application/json",
        cookie,
      },
      body: body && JSON.stringify(body),
    });
  const action = (kind, data) =>
    request("/api/store1/R1/action/" + kind, { id: randomUUID(), data });
  try {
    assert.equal(
      (await fetch(service.origin + "/api/store1/R1/state")).status,
      403,
    );
    assert.equal((await action("open", { opening: 0 })).status, 401);
    const credentials = {
      store: "store1",
      register: "R1",
      username: "admin",
      password: process.env.ADMIN_PASSWORD,
    };
    const login = await request("/api/login", {
      ...credentials,
      code: new TOTP({ secret }).generate(),
    });
    assert.equal(login.status, 200);
    cookie = login.headers.get("set-cookie").split(";")[0];
    const makeUser = (username, role, register, pin) =>
      request("/api/staff", {
        username,
        role,
        register,
        pin,
        password: "test-password-01",
        enabled: true,
      });
    assert.equal(
      (await makeUser("manager", "Manager", "", "123456")).status,
      200,
    );
    assert.equal((await makeUser("cashier", "Cashier", "R1")).status, 200);
    await request("/api/logout", {});
    const emp = await request("/api/login", {
      ...credentials,
      username: "cashier",
      password: "test-password-01",
    });
    cookie = emp.headers.get("set-cookie").split(";")[0];
    assert.equal((await action("settings", {})).status, 403);
    assert.equal((await action("product", {})).status, 403);
    for (const op of ["pay", "approve", "receive", "reverse"])
      assert.equal((await action("purchase", { op })).status, 403);
    assert.equal((await request("/api/staff")).status, 403);
    assert.equal((await request("/api/store1/R2/state")).status, 403);
    assert.equal((await request("/api/store1/R1/barcode/02001")).status, 200);
    assert.equal((await action("open", { opening: 5000 })).status, 200);
    const receipt = await (
      await action("sale", {
        items: [{ id: "P1", qty: 1 }],
        method: "Cash",
        received: 4000,
        ageVerified: true,
      })
    ).json();
    assert.equal(receipt.total, 3198);
    assert.equal(receipt.change, 802);
    const order = {
      items: [{ id: "P11", qty: 1 }],
      discount: 20,
      method: "Cash",
      received: 1000,
    };
    assert.equal(
      (await action("sale", { ...order, approvedBy: "manager" })).status,
      400,
    );
    const approval = {
      id: randomUUID(),
      data: { ...order, manager: "manager", pin: "123456" },
    };
    const approved = await Promise.all(
      [1, 2].map(async () =>
        (await request("/api/store1/R1/action/sale", approval)).json(),
      ),
    );
    assert.equal(approved[0].approvedBy, "manager");
    assert.deepEqual(approved[0], approved[1]);
    assert.equal((await request("/api/store2/R1/state")).status, 403);
    const attemptId = randomUUID(),
      amount = 319;
    const terminal = (status, reference) =>
      request("/api/store1/R1/attempts", {
        id: attemptId,
        amount,
        status,
        reference,
      });
    assert.equal(
      (await terminal("Approved", "4111-1111-1111-1111")).status,
      400,
    );
    assert.equal((await terminal("Pending")).status, 200);
    assert.equal((await terminal("Approved", "TERM-8")).status, 200);
    const tender = { method: "Card", amount, attemptId, reference: "TERM-8" };
    assert.equal(
      (
        await action("sale", {
          items: [{ id: "P1", qty: 1 }],
          payments: [tender],
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await action("sale", {
          items: [{ id: "P11", qty: 1 }],
          payments: [{ ...tender, attemptId: randomUUID() }],
        })
      ).status,
      400,
    );
    const unresolved = await (await request("/api/store1/R1/attempts")).json();
    assert.equal(unresolved[0].status, "Approved");
    assert.equal(
      (
        await action("sale", {
          items: [{ id: "P11", qty: 1 }],
          payments: [tender],
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await action("sale", {
          items: [{ id: "P11", qty: 1 }],
          payments: [tender],
        })
      ).status,
      400,
    );
    const invalid = await request("/api/login", {
      ...credentials,
      store: "store2",
      code: "bad",
    });
    assert.equal(invalid.status, 403);
  } finally {
    await service.stop();
    await fs.rm(directory, { recursive: true, force: true });
  }
});
