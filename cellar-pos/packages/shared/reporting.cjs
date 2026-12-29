function saleEvent(input, store) {
  if (
    !input ||
    typeof input.id !== "string" ||
    (input.store !== undefined && input.store !== store) ||
    (input.storeId !== undefined && input.storeId !== store) ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(input.id) ||
    typeof input.register !== "string" ||
    !/^R(?:[1-9]|10)$/.test(input.register) ||
    !Number.isSafeInteger(input.totalCents) ||
    input.totalCents < 0 ||
    input.totalCents > 2147483647 ||
    typeof input.occurredAt !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T.*Z$/.test(input.occurredAt) ||
    !Number.isFinite(Date.parse(input.occurredAt))
  )
    return null;
  return {
    id: input.id.toLowerCase(),
    store,
    register: input.register,
    totalCents: input.totalCents,
    occurredAt: new Date(input.occurredAt),
  };
}
module.exports = { saleEvent };
