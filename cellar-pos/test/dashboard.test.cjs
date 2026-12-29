const test = require("node:test");
const assert = require("node:assert/strict");
const { account } = require("../apps/cloud-api/users.cjs");
const { createApp } = require("../apps/cloud-api/api.cjs");
test("Dashboard limits every read, distinguishes missing, stale and failed stores and aggregates authorized totals", async (t) => {
  const calls = [];
  const users = new Map();
  for (const u of [
    await account("pat", "store", ["store1"], "example"),
    await account(
      "alex",
      "office",
      ["store1", "store2", "store3", "store4"],
      "example",
    ),
  ])
    users.set(u.name, u);
  const stores = new Map(
    [1, 2, 3, 4, 5].map((i) => [
      "store" + i,
      {
        token: "secret" + i,
        repository: {
          async overview(from, until) {
            calls.push([i, from.toISOString(), until.toISOString()]);
            if (i === 4) throw Error("sensitive database details");
            return {
              sales: i === 3 ? 0 : 1,
              totalCents: i === 3 ? 0 : i * 123,
              shifts: [],
              receipts: [],
              snapshot:
                i === 3
                  ? null
                  : {
                      receivedAt: new Date(Date.now() - (i === 2 ? 180000 : 0)),
                      pending: i,
                      lowStock: [],
                    },
            };
          },
        },
      },
    ]),
  );
  const server = createApp({ users, stores, log: () => {} }).listen(
    0,
    "127.0.0.1",
  );
  t.after(() => server.close());
  await require("node:events").once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port + "/api/v1/";
  let cookie = "";
  const request = async (path, body) => {
    const res = await fetch(url + "dashboard/" + path, {
      headers: { cookie, "Content-Type": "application/json" },
      method: body ? "POST" : "GET",
      body: body && JSON.stringify(body),
    });
    return {
      status: res.status,
      body: await res.json(),
      set: res.headers.get("set-cookie"),
    };
  };
  const query = "overview?from=2026-01-01&to=2026-01-31";
  assert.equal((await request(query)).status, 401);
  assert.equal(
    (await request("login", { name: "pat", password: "wrong" })).status,
    401,
  );
  const login = await request("login", { name: "pat", password: "example" });
  assert.match(login.set, /HttpOnly.*SameSite=Strict/);
  cookie = login.set.split(";")[0];
  assert.equal((await request(query + "&store=store2")).status, 403);
  assert.equal(
    (await request(query + "&store=store1&store=store2")).status,
    403,
  );
  assert.equal(
    (await request("overview?from=2026-02-30&to=2026-03-10")).status,
    400,
  );
  assert.equal((await request(query)).body.totalCents, 123);
  assert.deepEqual(calls, [
    [1, "2026-01-01T00:00:00.000Z", "2026-02-01T00:00:00.000Z"],
  ]);
  await request("logout", {});
  assert.equal((await request(query)).status, 401);
  cookie = (
    await request("login", { name: "alex", password: "example" })
  ).set.split(";")[0];
  assert.equal((await request(query + "&store=store5")).status, 403);
  const data = (await request(query)).body;
  assert.equal(data.totalCents, 369);
  assert.equal(data.sales, 2);
  assert.equal(data.stores.length, 4);
  assert.equal(data.stores[0].stale, false);
  assert.equal(data.stores[1].stale, true);
  assert.equal(data.stores[1].snapshot.pending, 2);
  assert.equal(data.stores[2].snapshot, null);
  assert.deepEqual(data.stores[3], { store: "store4", unavailable: true });
  assert.equal((await request(query + "&store=store3")).body.sales, 0);
  users.delete("alex");
  assert.equal((await request(query)).status, 401);
  for (const [store, storeId] of [
    ["store1", "store2"],
    ["store2", "store2"],
  ]) {
    const res = await fetch(url + "stores/" + store + "/snapshot", {
      method: "POST",
      headers: {
        authorization: "Bearer secret1",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ storeId }),
    });
    assert.equal(res.status, 403);
  }
});
