const { decide, initial } = require("./domain.cjs");
const { isDeepStrictEqual } = require("node:util");

// Both sides price from the immutable product and tax snapshot issued with each lot.
function isolatedReceipt(lots, ticket, identity, id, time) {
  const { register, username, actorId, counterId, shiftId } = identity;
  const { items, received, ageVerified } = ticket;
  if (
    !Array.isArray(items) ||
    !items.length ||
    items.length > 40 ||
    !Number.isSafeInteger(received) ||
    typeof ageVerified !== "boolean" ||
    Object.keys(ticket).some(
      (k) => !["items", "received", "ageVerified"].includes(k),
    )
  )
    throw Error("Only allocated items and cash are accepted");
  const state = initial();
  state.products = Object.create(null);
  state.shifts[register] = { id: shiftId };
  let settings;
  const lines = items.map((line) => {
    if (
      !line ||
      Object.keys(line).some((k) => !["lot", "qty", "barcode"].includes(k))
    )
      throw Error("Invalid allocated item");
    const lot = lots.find((l) => l.id === line.lot);
    if (
      !lot ||
      lot.registerId !== register ||
      lot.shiftId !== shiftId ||
      lot.remaining <= 0
    )
      throw Error("Allocation unavailable for this shift");
    const { product, rules } = JSON.parse(lot.terms);
    if (settings && !isDeepStrictEqual(settings, rules))
      throw Error("Different tax or store rules. Use separate receipts.");
    settings = rules;
    state.products[product.id] = { ...product, stock: lot.remaining };
    return { id: product.id, qty: line.qty, barcode: line.barcode };
  });
  Object.assign(state.settings, settings);
  const receipt = decide(
    state,
    "sale",
    { items: lines, method: "Cash", received, ageVerified, employee: username },
    register,
    time,
  );
  return {
    ...receipt,
    id,
    actorId,
    approverId: null,
    isolated: true,
    counterId,
    allocationIds: items.map((i) => i.lot),
  };
}
async function migrate(db, filename) {
  const sql = require("node:fs").readFileSync(filename, "utf8");
  const [tables, ...triggers] = sql.split(/(?=^CREATE TRIGGER)/m);
  await db.$transaction(
    [...tables.split(";"), ...triggers]
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => db.$executeRawUnsafe(s)),
  );
}
async function rows(db, sql, ...args) {
  const result = await db.$queryRawUnsafe(sql, ...args);
  return result.map((row) =>
    Object.fromEntries(
      Object.entries(row).map(([k, v]) => [
        k,
        typeof v === "bigint" ? Number(v) : v,
      ]),
    ),
  );
}
module.exports = { isolatedReceipt, migrate, rows };
