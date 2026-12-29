const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { TOTP, Secret } = require("otpauth");
const path = require("node:path");
const fs = require("node:fs");
const { once } = require("node:events");
const { setTimeout: wait } = require("node:timers/promises");
const { PrismaClient } = require("../../generated/store-sqlite");
const { start } = require("../../apps/store-server/src/api.cjs");
const { account } = require("../../apps/cloud-api/users.cjs");
const { createApp } = require("../../apps/cloud-api/api.cjs");
const samples = {};
function record(group, ms) {
  (samples[group] ??= []).push(ms);
}
function metrics() {
  for (const [group, data] of Object.entries(samples)) {
    data.sort((a, b) => a - b);
    const q = (p) => Math.round(data[Math.ceil(data.length * p) - 1]);
    console.log("LATENCY", group, data.length, q(0.5), q(0.95), q(1));
  }
}
async function run({ stores, clients, temp, reportToken }) {
  const password = randomUUID(),
    secret = new Secret(),
    ids = [...stores.keys()];
  process.env.ADMIN_PASSWORD = password;
  process.env.ADMIN_TOTP_SECRET = secret.base32;
  const users = new Map([
    ["office", await account("office", "office", ids, password)],
  ]);
  const cloud = createApp({ stores, reportToken, users });
  let outage = true;
  const listener = require("node:http")
    .createServer((req, res) => {
      if (outage && req.url.startsWith("/api/v1/stores/")) return res.destroy();
      cloud(req, res);
    })
    .listen(0, "127.0.0.1");
  await once(listener, "listening");
  const origin = "http://127.0.0.1:" + listener.address().port;
  const date = () => new Date().toISOString().slice(0, 10);
  const from = date();
  const sites = [];
  const statuses = {};
  const wave = async (jobs) => {
    const outcomes = await Promise.allSettled(jobs);
    const errors = outcomes.filter((r) => r.status === "rejected");
    if (errors.length) throw errors[0].reason;
    return outcomes.map((r) => r.value);
  };
  try {
    for (const [i, id] of ids.entries()) {
      const dir = path.join(temp, id);
      fs.mkdirSync(dir);
      const options = {
        storeIds: [id],
        accessToken: randomUUID(),
        sync: { origin, token: stores.get(id).token },
        port: 0,
        dist: null,
        seedCatalog: false,
        registers: Array.from({ length: 10 }, (_, j) => "R" + (j + 1)),
      };
      const db = new PrismaClient({
        datasourceUrl:
          "file:" + path.join(dir, id + ".db").replaceAll("\\", "/"),
      });
      const site = {
        id,
        db,
        dir,
        options,
        lanes: [],
        sales: new Map(),
        total: 0,
        cloud: clients[i],
      };
      sites.push(site);
      site.server = await start(dir, options);
      function lane(register) {
        const headers = {
          "x-pos-session": options.accessToken,
          "x-counter-id": randomUUID(),
          "Content-Type": "application/json",
        };
        async function call(
          route,
          body,
          status = 200,
          group = "other",
          target = site.server.origin,
          signal,
        ) {
          const begin = performance.now();
          const url =
            target +
            "/api/" +
            (route.startsWith("@")
              ? route.slice(1)
              : id + "/" + register + "/" + route);
          const response = await fetch(url, {
            method: body ? "POST" : "GET",
            headers,
            body: body && JSON.stringify(body),
            signal: signal || AbortSignal.timeout(20000),
          });
          const result = await response.json();
          record(group, performance.now() - begin);
          statuses[response.status] = (statuses[response.status] || 0) + 1;
          assert.ok(
            [status].flat().includes(response.status),
            response.status +
              " " +
              id +
              " " +
              register +
              " " +
              route +
              " " +
              (result.error || ""),
          );
          if (response.headers.has("set-cookie"))
            headers.cookie = response.headers.get("set-cookie").split(";")[0];
          return result;
        }
        const act = (
          kind,
          data,
          group = kind,
          status = 200,
          key = randomUUID(),
        ) => call("action/" + kind, { id: key, data }, status, group);
        return { register, call, act };
      }
      const admin = lane("R1");
      await admin.call("@login", {
        store: id,
        register: "R1",
        username: "admin",
        password,
        code: new TOTP({ secret }).generate(),
      });
      site.admin = admin;
      const items = [];
      for (const [name, price, stock, restricted] of [
        ["Sparkling water 500 ml", 149, 300, false],
        ["Ginger beer 330 ml", 249, 200, false],
        ["Reserve red 750 ml", 1599 + 100 * i, 100, true],
        ["Single barrel 700 ml", 4999, 1, true],
      ]) {
        items.push(
          await admin.act("product", {
            name,
            price,
            stock,
            restricted,
            group: restricted ? "Wine and spirits" : "Mixers",
            code: String(810 + items.length),
          }),
        );
      }
      site.items = items;
      for (const register of options.registers) {
        const client = lane(register),
          username = "till" + register.slice(1);
        await admin.call("@staff", {
          username,
          password,
          enabled: true,
          role: "Cashier",
          register,
        });
        await client.call("@login", {
          username,
          password,
          register,
          store: id,
        });
        await client.act("open", { opening: 15000 });
        site.lanes.push(client);
      }
      await site.lanes[0].act(
        "stock",
        { id: items[0].id, delta: 2, reason: "Delivery" },
        "denied",
        403,
      );
      await admin.act("payout", { reason: "Courier fee", amount: 1250 });
      await site.lanes[0].call(
        "@" + ids[(i + 1) % 5] + "/R1/state",
        null,
        404,
        "wrong-store",
      );
      site.ticket = (n) => ({
        method: "Cash",
        received: 10000,
        ageVerified: true,
        items: [
          { id: items[0].id, qty: 1 + (n % 3) },
          { id: items[1].id, qty: 2 },
          { id: items[2].id, qty: 1 },
        ],
      });
      site.add = (key, sale) => {
        assert(!site.sales.has(key));
        site.sales.set(key, sale);
        site.total += sale.total;
      };
    }
    const sell = async (site, client, n, group) => {
      const key = randomUUID();
      const sale = await client.act("sale", site.ticket(n), group, 200, key);
      site.add(key, sale);
    };
    const [first] = sites;
    const burst = async (list, n, label) => {
      const begin = performance.now();
      await wave(
        list.flatMap((s) => s.lanes.map((c, j) => sell(s, c, n + j, label))),
      );
      console.log("WAVE", label, Math.round(performance.now() - begin));
    };
    await burst([first], 0, "single-store");
    for (let n = 0; n < 3; n++) await burst(sites, n, "five-store");
    const [a, b] = first.lanes;
    const last = first.items[3].id;
    const race = await Promise.all(
      [a, b].map(async (c) => {
        const key = randomUUID();
        const result = await c.act(
          "sale",
          {
            method: "Cash",
            received: 10000,
            ageVerified: true,
            items: [{ id: last, qty: 1 }],
          },
          "race",
          [200, 400],
          key,
        );
        if (result.error) assert.match(result.error, /stock/i);
        else first.add(key, result);
        return result.id;
      }),
    );
    assert.equal(race.filter(Boolean).length, 1);
    const same = randomUUID();
    const dup = await wave(
      [1, 2].map(() => a.act("sale", first.ticket(1), "duplicate", 200, same)),
    );
    assert.deepEqual(dup[0], dup[1]);
    first.add(same, dup[0]);
    // Delay a real committed response beyond the client deadline.
    const delay = require("node:http")
      .createServer((req, res) => {
        const proxy = require("node:http").request(
          first.server.origin + req.url,
          { method: req.method, headers: req.headers },
          (r) => {
            r.resume();
            r.on("end", () => setTimeout(() => res.end("{}"), 1200));
          },
        );
        req.pipe(proxy);
      })
      .listen(0, "127.0.0.1");
    await once(delay, "listening");
    const retry = randomUUID(),
      data = first.ticket(2);
    try {
      await assert.rejects(
        a.call(
          "action/sale",
          { id: retry, data },
          200,
          "timeout",
          "http://127.0.0.1:" + delay.address().port,
          AbortSignal.timeout(700),
        ),
        { name: "TimeoutError" },
      );
    } finally {
      delay.close();
    }
    const saved = await a.call("completed/" + retry);
    assert.ok(saved?.id);
    const repeated = await a.act("sale", data, "retry", 200, retry);
    assert.deepEqual(saved, repeated);
    first.add(retry, repeated);
    for (const s of sites) {
      await wave(
        s.lanes.map(async (c) => {
          const tickets = [...s.sales.values()].filter(
            (x) => x.register === c.register,
          );
          const counted =
            15000 +
            tickets.reduce((sum, x) => sum + x.total, 0) -
            (c.register === "R1" ? 1250 : 0);
          const close = await c.act("close", { counted });
          assert.equal(close.expected, counted);
          assert.deepEqual(
            await c.call("receipts/" + tickets[0].id),
            tickets[0],
          );
        }),
      );
      assert.equal(await s.db.sale.count(), s.sales.size);
      assert.equal(
        await s.db.auditLog.count({
          where: { action: "sale", actorId: { not: null } },
        }),
        s.sales.size,
      );
      assert.equal(
        await s.db.auditLog.count({ where: { action: "payout" } }),
        1,
      );
      for (const p of s.items) {
        const sold = [...s.sales.values()]
          .flatMap((x) => x.items)
          .filter((l) => l.id === p.id)
          .reduce((sum, x) => sum + x.units, 0);
        assert.equal(
          (await s.db.inventory.findUnique({ where: { productId: p.id } }))
            .units,
          p.stock - sold,
        );
      }
      s.pending = await s.db.syncDelivery.findMany({ orderBy: { id: "asc" } });
      assert(s.pending.every((e) => !e.acknowledgedAt));
      assert.equal(await s.cloud.reportingEvent.count(), 0);
    }
    await first.server.stop();
    first.server = await start(first.dir, first.options);
    assert.deepEqual(
      await first.db.syncDelivery.findMany({ orderBy: { id: "asc" } }),
      first.pending,
    );
    console.log("PASS outage restart", first.pending.length);
    assert.equal((await fetch(origin + "/api/v1/dashboard/me")).status, 401);
    outage = false;
    const recovery = performance.now();
    for (const [i, id] of ids.entries()) {
      const denied = await fetch(
        origin + "/api/v1/stores/" + ids[(i + 1) % 5] + "/events",
        {
          method: "POST",
          headers: {
            authorization: "Bearer " + stores.get(id).token,
            "Content-Type": "application/json",
          },
          body: sites[i].pending[0].body,
        },
      );
      assert.equal(denied.status, 403);
    }
    await wave(
      sites.map(async (s) => {
        while (
          await s.db.syncDelivery.count({ where: { acknowledgedAt: null } })
        ) {
          assert(
            performance.now() - recovery < 120000,
            "Queue drain timeout " + s.id,
          );
          await wait(200);
        }
        const elapsed = Math.round(performance.now() - recovery);
        const rows = await s.cloud.reportingEvent.findMany();
        assert.equal(rows.length, s.sales.size);
        for (const r of rows) {
          assert.equal(r.store, s.id);
          assert.equal(r.totalCents, s.sales.get(r.id)?.total);
        }
        assert.deepEqual(
          (await s.cloud.syncEvent.findMany()).map((x) => x.id).sort(),
          s.pending.map((x) => x.id).sort(),
        );
        assert.equal(
          await s.cloud.inventoryMovement.count(),
          await s.db.stockMovement.count(),
        );
        console.log(
          "DRAIN",
          s.id,
          s.sales.size,
          s.total,
          s.pending.length,
          elapsed,
        );
      }),
    );
    const dash = origin + "/api/v1/dashboard/";
    const auth = await fetch(dash + "login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "office", password }),
    });
    assert.equal(auth.status, 200);
    const headers = { cookie: auth.headers.get("set-cookie").split(";")[0] };
    async function overview() {
      const begin = performance.now();
      const result = await (
        await fetch(dash + "overview?from=" + from + "&to=" + date(), {
          headers,
        })
      ).json();
      record("dashboard", performance.now() - begin);
      assert.equal(
        result.sales,
        sites.reduce((n, s) => n + s.sales.size, 0),
      );
      assert.equal(
        result.totalCents,
        sites.reduce((n, s) => n + s.total, 0),
      );
      for (const [i, s] of sites.entries()) {
        const row = result.stores[i];
        assert.equal(row.totalCents, s.total);
        assert.equal(row.shifts.length, 10);
      }
      return result;
    }
    for (let n = 0; n < 40; n++) {
      if (
        (
          await Promise.all(clients.map((c) => c.storeSnapshot.findFirst()))
        ).every((s) => s && s.pending === 0)
      )
        break;
      await wait(1000);
    }
    const live = await overview();
    assert(live.stores.every((r) => !r.stale && r.snapshot.pending === 0));
    await first.server.stop();
    first.server = null;
    await first.cloud.storeSnapshot.update({
      where: { store: first.id },
      data: { receivedAt: new Date(Date.now() - 180000) },
    });
    const delayed = await overview();
    assert.deepEqual(
      delayed.stores.filter((s) => s.stale).map((s) => s.store),
      [first.id],
    );
    console.log("PASS PILOT", live.sales, live.totalCents);
  } catch (e) {
    console.error(
      e.name,
      e.code || "",
      e.stack?.split("\n").find((l) => l.includes("pilot.cjs")),
    );
    throw e;
  } finally {
    metrics();
    console.log("HTTP", statuses);
    for (const s of sites) {
      await s.server?.stop();
      await s.db.$disconnect();
    }
    listener.close();
  }
}
module.exports = { run };
