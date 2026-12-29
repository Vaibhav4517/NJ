// Offline console for the operator with filesystem access to the store database.
const path = require("node:path");
const fs = require("node:fs");
const { randomUUID, randomBytes } = require("node:crypto");
const { Secret } = require("otpauth");
const { PrismaClient } = require("../generated/store-sqlite");
const { validStore } = require("../packages/shared/config.cjs");
const { hash, assign, audit } = require("../apps/store-server/src/staff.cjs");

async function provision(file, store, name, mode) {
  if (
    !validStore(store) ||
    typeof name !== "string" ||
    !/^[a-z][a-z0-9_]{1,39}$/.test(name) ||
    !["create", "reset", "disable"].includes(mode) ||
    !fs.existsSync(file)
  )
    throw Error("Invalid arguments");
  const db = new PrismaClient({
    datasourceUrl: "file:" + path.resolve(file).replaceAll("\\", "/"),
  });
  const password = randomBytes(20).toString("base64url");
  const secret = new Secret({ size: 20 }).base32;
  try {
    await db.$transaction(async (tx) => {
      const prior = await tx.user.findUnique({ where: { username: name } });
      if (
        !(await tx.store.findUnique({ where: { id: store } })) ||
        (mode === "create" ? !!prior : prior?.role !== "Admin")
      )
        throw Error("Invalid target");
      const data =
        mode === "disable"
          ? { enabled: false }
          : { enabled: true, passwordHash: hash(password) };
      const row = prior
        ? await tx.user.update({ where: { id: prior.id }, data })
        : await tx.user.create({
            data: { ...data, id: randomUUID(), username: name, role: "Admin" },
          });
      await assign(tx, row.id, store);
      await audit(
        tx,
        null,
        "Local console: " + mode + " administrator " + name,
        "console",
      );
    });
    if (mode !== "disable") return { password, secret };
  } finally {
    await db.$disconnect();
  }
}
if (require.main === module) {
  const [, , mode, store, name, directory] = process.argv;
  if (!directory || !validStore(store))
    throw Error(
      "Expected create/reset/disable, store ID, username and data directory",
    );
  provision(path.join(directory, store + ".db"), store, name, mode)
    .then((result) => {
      if (!result) return console.log("Administrator disabled");
      console.log(
        "Save the password privately and enroll the TOTP secret. Update the server environment before restarting.",
      );
      console.log("Password: " + result.password);
      console.log(
        (name === "admin"
          ? "ADMIN_TOTP_SECRET"
          : "ADMIN_MFA_" + name.toUpperCase()) +
          "=" +
          result.secret,
      );
    })
    .catch(() => {
      console.error(
        "Check the operation, administrator, store ID, data directory and migration 009.",
      );
      process.exitCode = 1;
    });
}
module.exports = { provision };
