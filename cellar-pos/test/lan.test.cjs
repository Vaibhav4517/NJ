const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises"),
  os = require("node:os"),
  path = require("node:path");
const { randomUUID } = require("node:crypto");
const { TOTP, Secret } = require("otpauth");
const { start } = require("../apps/store-server/src/api.cjs");
const counter = require("../apps/counter/desktop/runtime.cjs");

test("LAN-mode counter proxies the tenth register to the store and rejects writes after disconnect", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "cellar-lan-"));
  const accessToken = randomUUID(),
    secret = new Secret(),
    password = randomUUID();
  const options = {
    storeIds: ["store5"],
    registers: Array.from({ length: 10 }, (_, i) => "R" + (i + 1)),
    port: 0,
    dist: null,
    accessToken,
  };
  let store = await start(directory, options);
  const device = await fs.mkdtemp(path.join(os.tmpdir(), "device-"));
  Object.assign(process.env, {
    COUNTER_STORE_URL: store.origin,
    COUNTER_STORE_ID: "store5",
    COUNTER_ID: randomUUID(),
    STORE_ACCESS_TOKEN: accessToken,
    POS_PORT: "0",
    ADMIN_PASSWORD: password,
    ADMIN_TOTP_SECRET: secret.base32,
  });
  let runtime,
    stopped = false;
  try {
    runtime = await counter.start(device);
    let cookie;
    const call = (route, data) =>
      fetch(runtime.origin + route, {
        method: data ? "POST" : "GET",
        headers: {
          "x-pos-session": runtime.token,
          ...(cookie ? { cookie } : {}),
          "Content-Type": "application/json",
        },
        body: data && JSON.stringify(data),
      });
    assert.equal((await fetch(store.origin + "/api/config")).status, 403);
    assert.equal(
      (await (await call("/api/config")).json()).registers.length,
      10,
    );
    const counterId = await fs.readFile(
      path.join(device, "counter-id"),
      "utf8",
    );
    assert.equal(counterId, process.env.COUNTER_ID);
    await runtime.stop();
    process.env.COUNTER_ID = randomUUID();
    await assert.rejects(counter.start(device), /identity/);
    process.env.COUNTER_ID = "";
    delete process.env.COUNTER_STORE_URL;
    await assert.rejects(counter.start(device), /COUNTER_STORE_URL/);
    process.env.COUNTER_STORE_URL = store.origin;
    process.env.COUNTER_STORE_ID = "store2";
    await assert.rejects(counter.start(device), /another store/);
    process.env.COUNTER_STORE_ID = "store5";
    runtime = await counter.start(device);
    assert.equal(
      await fs.readFile(path.join(device, "counter-id"), "utf8"),
      counterId,
    );
    const mismatch = await fetch(store.origin + "/api/config", {
      headers: { "x-pos-session": accessToken, "x-store-id": "store2" },
    });
    assert.equal(mismatch.status, 409);
    let step = -1;
    const signIn = () =>
      call("/api/login", {
        store: "store5",
        register: "R10",
        username: "admin",
        password,
        code: new TOTP({ secret }).generate({
          timestamp: Date.now() + 30000 * step++,
        }),
      });
    const login = await signIn();
    assert.equal(login.status, 200);
    assert.equal((await login.json()).counterId, counterId);
    cookie = login.headers.get("set-cookie").split(";")[0];
    const action = (kind, data, id = randomUUID()) =>
      call("/api/store5/R10/action/" + kind, { id, data });
    assert.equal((await action("open", { opening: 5000 })).status, 200);
    const id = randomUUID();
    const ticket = {
      items: [{ id: "P1", qty: 1 }],
      ageVerified: true,
      method: "Cash",
      received: 4000,
    };
    const sale = await action("sale", ticket, id);
    assert.equal(sale.status, 200);
    const receipt = await sale.json();
    assert.equal(receipt.change, 802);
    const base = "/api/store5/R10";
    const before = await (await call(base + "/barcode/02001")).json();
    const snapshot = await (await call(base + "/state")).json();
    assert.equal(snapshot.cache.stale, false);
    assert.deepEqual(
      (await (await call(base + "/device/search?q=02001")).json()).productIds,
      ["P1"],
    );
    assert.equal(
      (await (await call(base + "/device/receipt/" + receipt.id)).json()).id,
      receipt.id,
    );
    assert.equal(snapshot.sync, "Local only");
    assert.equal(snapshot.sales[0].id, receipt.id);
    assert.equal((await call(base + "/draft", ticket)).status, 200);
    assert.equal((await call(base + "/device/draft", ticket)).status, 200);
    await runtime.stop();
    runtime = await counter.start(device);
    assert.equal((await call(base + "/device/recent")).status, 401);
    assert.equal((await call("/api/me")).status, 200);
    assert.deepEqual(
      (await (await call(base + "/device/draft")).json()).cart,
      ticket,
    );
    assert.deepEqual(
      (await (await call(base + "/device/recent")).json())[0],
      receipt,
    );
    await action("stock", { id: "P1", delta: 1, reason: "Delivery" });
    const revision = (await (await call(base + "/state")).json()).cache
      .revision;
    assert.notEqual(revision, snapshot.cache.revision);
    const newPack = (await (await call(base + "/device/barcode/02001")).json())
      .pack;
    assert.equal(newPack.product.stock, before.product.stock + 1);
    const port = store.address.port;
    await store.stop();
    stopped = true;
    assert.equal(
      (await (await call(base + "/device/barcode/02001")).json()).pack.units,
      6,
    );
    assert.equal((await action("sale", ticket, id)).status, 503);
    assert.equal((await call(base + "/state")).status, 503);
    assert.equal(
      (await fs.readdir(device)).some((name) => name.endsWith(".db")),
      false,
    );
    store = await start(directory, { ...options, port });
    stopped = false;
    assert.equal((await call(base + "/state")).status, 401);
    const renewed = await signIn();
    assert.equal(renewed.status, 200);
    cookie = renewed.headers.get("set-cookie").split(";")[0];
    assert.deepEqual(
      (await (await call(base + "/draft")).json()).items,
      ticket.items,
    );
    assert.deepEqual(await (await action("sale", ticket, id)).json(), receipt);
    assert.deepEqual(
      await (await call(base + "/receipts/" + receipt.id)).json(),
      receipt,
    );
    assert.deepEqual(await (await call(base + "/barcode/02001")).json(), {
      ...before,
      product: { ...before.product, stock: newPack.product.stock },
    });
    assert.equal((await action("sale", ticket)).status, 200);
  } finally {
    await runtime?.stop();
    if (!stopped) await store.stop();
    await fs.rm(device, { recursive: true, force: true });
    await fs.rm(directory, { recursive: true, force: true });
  }
});
