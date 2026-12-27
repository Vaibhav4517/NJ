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
  const store = await start(directory, {
    storeIds: ["store5"],
    registers: Array.from({ length: 10 }, (_, i) => "R" + (i + 1)),
    port: 0,
    dist: null,
    accessToken,
  });
  Object.assign(process.env, {
    COUNTER_STORE_URL: store.origin,
    STORE_ACCESS_TOKEN: accessToken,
    POS_PORT: "0",
    ADMIN_PASSWORD: password,
    ADMIN_TOTP_SECRET: secret.base32,
  });
  let runtime,
    stopped = false;
  try {
    runtime = await counter.start(directory);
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
      path.join(directory, "counter-id"),
      "utf8",
    );
    await runtime.stop();
    runtime = await counter.start(directory);
    assert.equal(
      await fs.readFile(path.join(directory, "counter-id"), "utf8"),
      counterId,
    );
    const login = await call("/api/login", {
      store: "store5",
      register: "R10",
      username: "admin",
      password,
      code: new TOTP({ secret }).generate(),
    });
    assert.equal(login.status, 200);
    assert.equal((await login.json()).counterId, counterId);
    cookie = login.headers.get("set-cookie").split(";")[0];
    const action = (kind, data) =>
      call("/api/store5/R10/action/" + kind, { id: randomUUID(), data });
    assert.equal((await action("open", { opening: 5000 })).status, 200);
    const sale = await action("sale", {
      items: [{ id: "P1", qty: 1 }],
      ageVerified: true,
      method: "Cash",
      received: 4000,
    });
    assert.equal(sale.status, 200);
    assert.equal((await sale.json()).change, 802);
    await store.stop();
    stopped = true;
    assert.equal((await action("sale", {})).status, 503);
  } finally {
    await runtime?.stop();
    if (!stopped) await store.stop();
    await fs.rm(directory, { recursive: true, force: true });
  }
});
