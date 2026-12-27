const { timingSafeEqual, createHash } = require("node:crypto");
const DEFAULT_STORES = ["store1", "store2"];
const DEFAULT_REGISTERS = ["R1", "R2"];
const validStore = (id) =>
  typeof id === "string" &&
  /^[a-z][a-z0-9-]{0,30}$/.test(id) &&
  id !== "constructor";
function sameSecret(a, b) {
  if (typeof a !== "string" || !b) return false;
  return timingSafeEqual(
    ...[a, b].map((value) => createHash("sha256").update(value).digest()),
  );
}
function requireSecret(value, name) {
  if (typeof value !== "string" || value.length < 32)
    throw Error(name + " must contain at least 32 characters");
  return value;
}
module.exports = {
  DEFAULT_STORES,
  DEFAULT_REGISTERS,
  validStore,
  sameSecret,
  requireSecret,
};
