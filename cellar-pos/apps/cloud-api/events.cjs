const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const isId = (v) => typeof v === "string" && uuid.test(v);
const cents = (v) => Number.isInteger(v) && v >= 0 && v <= 2147483647;
const only = (obj, keys) =>
  obj &&
  typeof obj === "object" &&
  !Array.isArray(obj) &&
  Object.keys(obj).every((k) => keys.includes(k));

function parseEvent(body, store, legacy = false) {
  if (
    !body ||
    [body.storeId, body.store].some((id) => id !== undefined && id !== store)
  )
    return null;
  const fields = ["id", "register", "occurredAt", "store", "storeId"];
  if (
    !only(body, [
      ...fields,
      ...(legacy ? ["totalCents"] : ["type", "payload"]),
    ]) ||
    !isId(body.id) ||
    typeof body.register !== "string" ||
    !/^R(?:[1-9]|10)$/.test(body.register) ||
    typeof body.occurredAt !== "string" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(body.occurredAt)
  )
    return null;
  const occurredAt = new Date(body.occurredAt);
  const iso = body.occurredAt.includes(".")
    ? body.occurredAt
    : body.occurredAt.replace("Z", ".000Z");
  if (!Number.isFinite(+occurredAt) || occurredAt.toISOString() !== iso)
    return null;
  const type = legacy ? "sale.completed" : body.type;
  const payload = legacy ? { totalCents: body.totalCents } : body.payload;
  switch (type) {
    case "purchase.recorded":
      if (
        !only(payload, ["operation", "vendorId", "documentId", "amount"]) ||
        !isId(payload.vendorId) ||
        !isId(payload.documentId) ||
        !cents(payload.amount) ||
        ![
          "split",
          "voidBill",
          "replacement",
          "order",
          "approve",
          "amend",
          "sent",
          "close",
          "cancel",
          "receive",
          "saveReceiving",
          "discrepancy",
          "invoice",
          "invoiceDraft",
          "pay",
          "check",
          "reverse",
          "return",
          "credit",
        ].includes(payload.operation)
      )
        return null;
      break;
    case "sale.completed":
      if (
        !only(payload, ["totalCents", "receiptId", "taxCents"]) ||
        (payload.receiptId !== undefined && !isId(payload.receiptId)) ||
        (payload.taxCents !== undefined && !cents(payload.taxCents)) ||
        !require("../../packages/shared/reporting.cjs").saleEvent(
          {
            id: body.id,
            register: body.register,
            occurredAt: body.occurredAt,
            totalCents: payload.totalCents,
          },
          store,
        )
      )
        return null;
      break;
    case "inventory.moved":
      if (
        !only(payload, ["productId", "delta", "sourceId", "reason"]) ||
        (payload.sourceId !== undefined && !isId(payload.sourceId)) ||
        (payload.reason !== undefined &&
          ![
            "Sale",
            "Refund",
            "Delivery",
            "Breakage",
            "Count correction",
            "Adjustment",
            "Opening inventory",
          ].includes(payload.reason)) ||
        typeof payload.productId !== "string" ||
        !/^[A-Za-z0-9_-]{1,80}$/.test(payload.productId) ||
        !Number.isInteger(payload.delta) ||
        !payload.delta ||
        Math.abs(payload.delta) > 2147483647
      )
        return null;
      break;
    case "shift.closed":
      if (
        !only(payload, ["shiftId", "expectedCents", "countedCents"]) ||
        !isId(payload.shiftId) ||
        !Number.isInteger(payload.expectedCents) ||
        Math.abs(payload.expectedCents) > 2147483647 ||
        !cents(payload.countedCents)
      )
        return null;
      break;
    default:
      return null;
  }
  return {
    id: body.id.toLowerCase(),
    register: body.register,
    store,
    occurredAt,
    type,
    payload,
  };
}
module.exports = { parseEvent, isId };
