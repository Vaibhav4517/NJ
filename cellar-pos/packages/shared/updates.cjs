const fields = {
  product: [
    "name",
    "group",
    "code",
    "price",
    "packs",
    "brand",
    "size",
    "flavour",
    "container",
    "hidden",
    "quick",
    "restricted",
    "reorder",
    "taxRate",
  ],
  tax: ["tax"],
  configuration: [
    "age",
    "header",
    "receipt",
    "timezone",
    "startHour",
    "endHour",
    "approvalLimit",
    "quickCash",
  ],
};
function validateUpdate(update, store) {
  const { id, kind, productId, patch, baseVersion, approvedBy } = update;
  if (
    update.store !== store ||
    typeof id !== "string" ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id) ||
    !Number.isSafeInteger(baseVersion) ||
    baseVersion < 0 ||
    baseVersion > 2147483647 ||
    typeof approvedBy !== "string" ||
    !approvedBy.trim() ||
    approvedBy.length > 80 ||
    typeof kind !== "string" ||
    !Object.hasOwn(fields, kind) ||
    !patch ||
    typeof patch !== "object" ||
    Array.isArray(patch) ||
    !Object.keys(patch).length ||
    Object.keys(patch).some((k) => !fields[kind].includes(k)) ||
    (kind === "product"
      ? typeof productId !== "string" ||
        !/^[A-Za-z0-9_-]{1,80}$/.test(productId) ||
        Object.hasOwn(Object.prototype, productId)
      : productId != null)
  )
    throw Error("Invalid approval fields or store identity");
  for (const key of ["hidden", "quick", "restricted"])
    if (key in patch && typeof patch[key] !== "boolean")
      throw Error("Invalid product flag");
  if (
    "tax" in patch &&
    (!Number.isInteger(patch.tax) || patch.tax < 0 || patch.tax > 100000)
  )
    throw Error("Invalid tax rate");
  if ("price" in patch && (!Number.isInteger(patch.price) || patch.price < 1))
    throw Error("Invalid unit price");
  return {
    id,
    store,
    kind,
    productId: productId ?? null,
    baseVersion,
    patch,
    approvedBy,
  };
}
module.exports = { validateUpdate };
