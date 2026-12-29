const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { PrismaClient } = require("../../../generated/store-sqlite");

function privateDirectory(directory) {
  const folder = path.join(directory, "counter-cache");
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (fs.lstatSync(folder).isSymbolicLink())
    throw Error("Invalid counter cache directory");
  if (process.platform === "win32") {
    const system = path.join(process.env.SystemRoot, "System32");
    const run = (file, args) =>
      execFileSync(path.join(system, file), args, {
        windowsHide: true,
        encoding: "utf8",
      });
    const sid = run("whoami.exe", ["/user", "/fo", "csv", "/nh"]).match(
      /S-1-[0-9-]+/,
    )?.[0];
    if (!sid) throw Error("Unable to protect local database");
    run("icacls.exe", [
      folder,
      "/inheritance:r",
      "/grant:r",
      "*" + sid + ":(OI)(CI)F",
    ]);
  } else fs.chmodSync(folder, 0o700);
  return folder;
}

async function openCache(directory, { storeId, counterId, serverOrigin }) {
  const file = path.join(privateDirectory(directory), "counter.db");
  if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink())
    throw Error("Invalid cache file");
  fs.closeSync(fs.openSync(file, "a", 0o600));
  if (process.platform !== "win32") fs.chmodSync(file, 0o600);
  const db = new PrismaClient({
    datasourceUrl: "file:" + file.replaceAll("\\", "/"),
  });
  const rows = (sql, ...args) => db.$queryRawUnsafe(sql, ...args);
  const run = (sql, ...args) => db.$executeRawUnsafe(sql, ...args);
  try {
    const [{ user_version }] = await rows("PRAGMA user_version");
    if (Number(user_version) > 2) throw Error("Newer counter database version");
    if (!Number(user_version)) {
      const sql = fs.readFileSync(
        path.join(
          __dirname,
          "../../../prisma/counter/migrations/001_cache/migration.sql",
        ),
        "utf8",
      );
      await db.$transaction(
        sql
          .split(";")
          .map((x) => x.trim())
          .filter(Boolean)
          .map((x) => run(x)),
      );
    }
    if (Number(user_version) < 2)
      await require("../../../packages/shared/isolation.cjs").migrate(
        db,
        path.join(
          __dirname,
          "../../../prisma/counter/migrations/002_allocations/migration.sql",
        ),
      );
    await run(
      "INSERT OR IGNORE INTO Device(id,storeId,counterId,serverOrigin) VALUES(1,?,?,?)",
      storeId,
      counterId,
      serverOrigin,
    );
    const [device] = await rows("SELECT storeId,counterId FROM Device");
    if (device.storeId !== storeId || device.counterId !== counterId)
      throw Error("Cache belongs to another device or store");
    await run("UPDATE Device SET serverOrigin=?", serverOrigin);
  } catch (e) {
    await db.$disconnect();
    throw e;
  }

  async function status(now = Date.now()) {
    const [info] = await rows("SELECT revision,lastSuccess FROM Device");
    const lastSuccess = Number(info.lastSuccess);
    return {
      revision: info.revision,
      lastSuccess,
      stale: !lastSuccess || now - lastSuccess > 30000 || now < lastSuccess,
    };
  }
  async function replace({ revision, products, settings }) {
    if (!revision || !Array.isArray(products)) throw Error("Invalid catalog");
    const catalog = JSON.stringify(
      products.map((p) => ({
        ...p,
        searchText: [p.name, p.group, p.brand, p.code].join(" ").toLowerCase(),
      })),
    );
    // Replace the complete snapshot atomically, including removed/changed barcodes.
    await db.$transaction([
      run("DELETE FROM CachedBarcode"),
      run("DELETE FROM CachedProduct"),
      run(
        "INSERT INTO CachedProduct SELECT value->>'$.id',value->>'$.name',value->>'$.searchText',value->>'$.price',value->>'$.taxRate',coalesce(value->>'$.restricted',0),coalesce(value->>'$.hidden',0),json_remove(value,'$.searchText') FROM json_each(?)",
        catalog,
      ),
      run(
        "INSERT INTO CachedBarcode SELECT k.value->>'$.barcode',p.id,k.value->>'$.units',k.value->>'$.price' FROM CachedProduct p,json_each(p.snapshot,'$.packs') k",
      ),
      run(
        "UPDATE Device SET revision=?,lastSuccess=?,taxSettings=?",
        revision,
        Date.now(),
        JSON.stringify(settings),
      ),
    ]);
  }
  async function barcode(code) {
    const [hit] = await rows(
      "SELECT b.barcode,b.units,b.price,p.snapshot FROM CachedBarcode b JOIN CachedProduct p ON p.id=b.productId WHERE b.barcode=? AND p.hidden=0",
      code,
    );
    if (!hit) return null;
    const product = JSON.parse(hit.snapshot);
    return {
      id: product.id,
      product,
      barcode: hit.barcode,
      units: Number(hit.units),
      price: Number(hit.price),
    };
  }
  async function search(q, role) {
    const group = q.group || "All",
      term = String(q.q || "").toLowerCase();
    const order = {
      sold: "snapshot->>'$.sold' DESC",
      stock: "snapshot->>'$.stock'",
      price: "price",
    }[q.sort];
    const where =
      " WHERE (? OR hidden=0) AND (? OR snapshot->>'$.quick'=1) AND price BETWEEN ? AND ? AND (instr(searchText,?)>0 OR id IN (SELECT productId FROM CachedBarcode WHERE barcode=?)) AND (?='All' OR snapshot->>'$.group'=? OR (?='Hidden' AND hidden=1) OR (?='Low stock' AND snapshot->>'$.stock'<=coalesce(snapshot->>'$.reorder',12)) OR (?='Popular' AND id IN (SELECT id FROM CachedProduct WHERE snapshot->>'$.sold'>0 ORDER BY snapshot->>'$.sold' DESC LIMIT 8)))";
    const args = [
      Number(role !== "Cashier" && q.page === "Products"),
      Number(q.mode !== "Quick"),
      Number(q.min || 0),
      Number(q.max || 100000000),
      term,
      String(q.q || ""),
      group,
      group,
      group,
      group,
      group,
    ];
    const matches = await rows(
      "SELECT snapshot FROM CachedProduct" +
        where +
        " ORDER BY " +
        (typeof order === "string" ? order + "," : "") +
        "name LIMIT 60 OFFSET ?",
      ...args,
      Math.max(0, parseInt(q.offset) || 0),
    );
    const [count] = await rows(
      "SELECT count(*) AS n FROM CachedProduct" + where,
      ...args,
    );
    const extra = await rows(
      "SELECT snapshot FROM CachedProduct WHERE id IN (SELECT value FROM json_each(?))",
      JSON.stringify(
        String(q.ids || "")
          .split(",")
          .slice(0, 350),
      ),
    );
    const items = matches.map((x) => JSON.parse(x.snapshot));
    return {
      totalMatches: Number(count.n),
      productIds: items.map((p) => p.id),
      products: Object.fromEntries(
        [...items, ...extra.map((x) => JSON.parse(x.snapshot))].map((p) => [
          p.id,
          p,
        ]),
      ),
    };
  }
  async function restore(register) {
    const [draft] = await rows(
      "SELECT cart FROM Draft WHERE registerId=?",
      register,
    );
    const [op] = await rows(
      "SELECT id,staff,payload FROM PendingOperation WHERE registerId=? AND kind='checkout' AND status='unconfirmed'",
      register,
    );
    return {
      cart: draft ? JSON.parse(draft.cart) : null,
      attempt: op ? { id: op.id, user: op.staff, signature: op.payload } : null,
    };
  }
  async function begin(register, staff, { id, data }) {
    const { pin, ...safe } = data;
    if (safe.payments)
      for (const line of safe.payments) {
        if (line.method === "Card") {
          require("../../../packages/shared/operations.cjs").approvalReference(
            line.reference,
          );
          if (
            Object.keys(line).some(
              (k) =>
                !["method", "amount", "attemptId", "reference"].includes(k),
            )
          )
            throw Error("Unexpected card payment field");
        }
      }
    const payload = JSON.stringify(safe);
    const previous = (await restore(register)).attempt;
    if (
      previous &&
      (previous.id !== id ||
        previous.user !== staff ||
        previous.signature !== payload)
    )
      throw Error("Resolve the previous checkout before starting another");
    await run(
      "INSERT INTO PendingOperation(id,registerId,staff,kind,status,payload,created) VALUES(?,?,?,'checkout','unconfirmed',?,?) ON CONFLICT(id) DO NOTHING",
      id,
      register,
      staff,
      payload,
      Date.now(),
    );
  }
  async function remember(register, sale, id) {
    if (!sale?.id || sale.register !== register) return;
    const writes = [
      run(
        "INSERT OR IGNORE INTO ReceiptCopy VALUES(?,?,?,?)",
        sale.id,
        register,
        sale.time,
        JSON.stringify(sale),
      ),
      run(
        "DELETE FROM ReceiptCopy WHERE registerId=? AND id NOT IN (SELECT id FROM ReceiptCopy WHERE registerId=? ORDER BY soldAt DESC LIMIT 100)",
        register,
        register,
      ),
    ];
    if (id)
      writes.push(
        run(
          "DELETE FROM Draft WHERE registerId=? AND EXISTS (SELECT 1 FROM PendingOperation WHERE id=? AND registerId=?)",
          register,
          id,
          register,
        ),
        run(
          "DELETE FROM PendingOperation WHERE id=? AND registerId=?",
          id,
          register,
        ),
      );
    await db.$transaction(writes);
  }
  return {
    file,
    db,
    status,
    replace,
    barcode,
    search,
    restore,
    begin,
    remember,
    touch: (revision) =>
      run(
        "UPDATE Device SET lastSuccess=? WHERE revision=?",
        Date.now(),
        revision,
      ),
    save: (register, cart) =>
      run(
        "INSERT INTO Draft VALUES(?,?,?) ON CONFLICT(registerId) DO UPDATE SET cart=excluded.cart,updated=excluded.updated",
        register,
        JSON.stringify(cart),
        Date.now(),
      ),
    reject: (register, id) =>
      run(
        "DELETE FROM PendingOperation WHERE registerId=? AND id=? AND kind='checkout'",
        register,
        id,
      ),
    recent: async (register, offset) =>
      (
        await rows(
          "SELECT snapshot FROM (SELECT id,snapshot,soldAt,registerId FROM ReceiptCopy UNION ALL SELECT id,snapshot,soldAt,registerId FROM IsolatedReceipt) WHERE registerId=? GROUP BY id ORDER BY soldAt DESC LIMIT 50 OFFSET ?",
          register,
          Math.max(0, parseInt(offset) || 0),
        )
      ).map((row) => JSON.parse(row.snapshot)),
    receipt: async (register, id) => {
      const [copy] = await rows(
        "SELECT snapshot FROM (SELECT registerId,id,snapshot FROM IsolatedReceipt UNION ALL SELECT registerId,id,snapshot FROM ReceiptCopy) WHERE registerId=? AND id=?",
        register,
        id,
      );
      return copy ? JSON.parse(copy.snapshot) : null;
    },
    close: () => db.$disconnect(),
  };
}
module.exports = { openCache };
