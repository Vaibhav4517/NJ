const fs = require("node:fs");
const path = require("node:path");
const { randomBytes, scrypt } = require("node:crypto");
const derive = require("node:util").promisify(scrypt);
const filename = path.join(__dirname, ".dashboard-users.json");
function valid(user, stores) {
  return (
    typeof user?.name === "string" &&
    /^[a-zA-Z0-9._-]{1,64}$/.test(user.name) &&
    Array.isArray(user.ids) &&
    (user.role === "office" ||
      (user.role === "store" && user.ids.length === 1)) &&
    user.ids.every((id) => stores.has(id)) &&
    new Set(user.ids).size === user.ids.length &&
    /^[a-f0-9]{32}$/.test(user.salt) &&
    /^[a-f0-9]{64}$/.test(user.hash)
  );
}
function readUsers(stores) {
  const users = new Map();
  if (fs.existsSync(filename)) {
    for (const u of JSON.parse(fs.readFileSync(filename, "utf8"))) {
      if (!valid(u, stores) || users.has(u.name))
        throw Error("Invalid dashboard user or store assignment");
      users.set(u.name, u);
    }
  }
  return users;
}
async function account(name, role, ids, password) {
  const salt = randomBytes(16).toString("hex");
  return {
    name,
    role,
    ids,
    salt,
    hash: (await derive(password, salt, 32)).toString("hex"),
  };
}
async function add() {
  const { configuration, loadEnv } = require("./config.cjs");
  loadEnv();
  const { stores } = configuration();
  const [name, role, list] = process.argv.slice(2);
  const users = readUsers(stores);
  const password = randomBytes(20).toString("base64url");
  const u = await account(name, role, list ? list.split(",") : [], password);
  if (!valid(u, stores) || users.has(name) || (!u.ids.length && stores.size))
    throw Error("Use a new username, office or store, and assigned store IDs");
  const tmp = filename + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify([...users.values(), u], null, 2), {
    flag: "wx",
    mode: 0o600,
  });
  fs.renameSync(tmp, filename);
  console.log(
    "Save this dashboard password securely and restart the cloud API.\n" +
      password,
  );
}
if (require.main === module)
  add().catch(() => {
    console.error(
      "Cannot create account. Check cloud configuration, username, role, store IDs and account file.",
    );
    process.exitCode = 1;
  });
module.exports = { readUsers, valid, account, derive };
