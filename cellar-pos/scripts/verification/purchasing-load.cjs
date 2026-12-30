// No configurable data directory, cloud credentials or external endpoint.
const fs = require("node:fs/promises"),
  os = require("node:os"),
  path = require("node:path");
const { randomUUID: id } = require("node:crypto");
const { Store } = require("../../apps/store-server/src/store.cjs");
const { seed } = require("../../packages/shared/domain.cjs");
const count = Number(process.argv[2] || 2),
  large = process.argv.includes("--full");
if (![2, 5, 10].includes(count)) throw Error("Choose 2, 5 or 10");
async function main() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "vendor-load-"));
  const registers = Array.from({ length: count }, (_, i) => "R" + (i + 1));
  const store = await new Store("store1", dir, registers).init();
  const run = (kind, data, r = "R1", counter, op = id()) =>
    store.command(op, kind, { ...data, employee: "Test " + r }, r, counter);
  try {
    const vendors = [],
      catalog = seed();
    for (let i = 0; i < (large ? 100 : 10); i++)
      vendors.push(
        (
          await run("vendor", {
            name: "Wholesale " + String(i).padStart(3, "0"),
          })
        ).id,
      );
    if (large)
      for (let i = 14; i < 10000; i += 50) {
        const batch = Array.from(
          { length: Math.min(50, 10000 - i) },
          (_, j) => ({
            ...catalog[(i + j) % 14],
            code: String(100000 + i + j),
            id: "P" + (i + j + 1),
            name: catalog[(i + j) % 14].name + " Lot " + (i + j),
          }),
        );
        await store.append(id(), "seed", () => batch, "R1");
      }
    const lines = [{ product: "P11", barcode: "010011", qty: 10, cost: 177 }];
    const supplier = (i) => vendors[i % vendors.length];
    for (let i = 0; i < (large ? 1000 : 10); i++)
      await run("purchase", { op: "order", vendor: supplier(i), lines });
    for (let i = 0; i < (large ? 5000 : 20); i++) {
      const vendor = supplier(i),
        bill = await run("bill", {
          vendor,
          invoice: "INV-" + i,
          due: "2026-02-01",
          amount: 5012 + i,
        });
      if (i % 5 === 0)
        await run("purchase", {
          vendor,
          op: "pay",
          method: "ACH",
          amount: 1000,
          lines: [{ bill: bill.id, amount: 1000 }],
        });
    }
    const vendor = vendors[0],
      buy = (op, b, r, cmd) =>
        run("purchase", { op, vendor, ...b }, r, null, cmd);
    const po = (await buy("order", { lines })).docs[0];
    await buy("approve", { ref: po.id, revision: 1 });
    const bill = await run("bill", {
      vendor,
      invoice: "RACE",
      amount: 50000,
      due: "2026-01-01",
    });
    const counters = [];
    for (const r of registers) {
      const counter = id();
      counters.push(counter);
      await store.db.counter.create({
        data: { id: counter, storeId: store.key },
      });
      await run("open", { opening: 50000 }, r);
    }
    const times = [],
      start = process.cpuUsage(),
      initial = store.state.products.P11.stock,
      seq = store.seq;
    let rejected = 0,
      failed = 0,
      locks = 0;
    async function measure(f) {
      const t = performance.now();
      try {
        await f();
      } catch (e) {
        if (/Document changed|Payment exceeds/.test(e.message)) rejected++;
        else {
          failed++;
          if (/locked|busy|P1008|P2028/i.test(e.message)) locks++;
          console.error(e.code || e.message);
        }
      } finally {
        times.push(performance.now() - t);
      }
    }
    const concurrent = (f) =>
      Promise.all(registers.map((r, i) => measure(() => f(r, i))));
    await concurrent((r) => buy("order", { lines }, r));
    await concurrent((r) =>
      buy(
        "receive",
        { ref: po.id, revision: 2, lines: [{ delivered: 10 }] },
        r,
      ),
    );
    await concurrent((r) =>
      buy(
        "pay",
        {
          method: "ACH",
          amount: 50000,
          lines: [{ bill: bill.id, amount: 50000 }],
        },
        r,
      ),
    );
    await Promise.all([
      concurrent((r, i) =>
        run(
          "sale",
          { method: "Cash", items: [{ id: "P11", qty: 1 }], received: 1000 },
          r,
          counters[i],
        ),
      ),
      concurrent(() =>
        store.db.inventory.findUniqueOrThrow({ where: { productId: "P11" } }),
      ),
    ]);
    const cpu = process.cpuUsage(start);
    times.sort((a, b) => a - b);
    const qty = (
      await store.db.inventory.findUniqueOrThrow({
        where: { productId: "P11" },
      })
    ).units;
    const result = {
      registers: count,
      products: Object.keys(store.state.products).length,
      requests: times.length,
      p50: times[Math.ceil(times.length * 0.5) - 1],
      p95: times[Math.ceil(times.length * 0.95) - 1],
      expectedConflicts: rejected,
      failed,
      locks,
      rss: process.memoryUsage().rss,
      cpuMs: (cpu.user + cpu.system) / 1000,
      duplicateRecords: Math.max(0, store.seq - seq - (2 * count + 2)),
      inventoryMismatch: Number(qty !== initial + 10 - count),
      balanceMismatch: Number(store.state.bills[bill.id].balance !== 0),
    };
    console.log(result);
    if (
      failed ||
      result.duplicateRecords ||
      result.inventoryMismatch ||
      result.balanceMismatch ||
      rejected !== 2 * (count - 1)
    )
      process.exitCode = 1;
  } finally {
    await store.stop();
    await fs.rm(dir, { recursive: true, force: true });
  }
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
