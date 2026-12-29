const { statfs } = require("node:fs/promises");
const log = (entry) =>
  console.info(JSON.stringify({ time: new Date(), ...entry }));
async function disk(directory) {
  const stats = await statfs(directory);
  return Math.floor((stats.bavail * stats.bsize) / 1048576);
}
function observe(app, service, emit = log) {
  const failures = [];
  const count = () => {
    while (failures.length && failures[0] < Date.now() - 300000)
      failures.shift();
    return failures.length;
  };
  app.use("/api", (req, res, next) => {
    const started = Date.now();
    res.once("finish", () => {
      if (res.statusCode >= 500) {
        failures.push(Date.now());
        if (failures.length > 1000) failures.shift();
        emit({
          service,
          event: "request_error",
          time: new Date(),
          status: res.statusCode,
          method: req.method,
          durationMs: Date.now() - started,
          errors5m: count(),
        });
      }
    });
    next();
  });
  return count;
}
async function bounded(read) {
  let timer;
  try {
    return await Promise.race([
      read(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error("timeout")), 5000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
async function health(
  res,
  service,
  directory,
  errors,
  sources,
  logEntry = log,
) {
  const [freeMiB, stores] = await Promise.all([
    disk(directory).catch(() => null),
    Promise.all(
      [...sources].map(async ([store, read]) => {
        try {
          return { store, ok: true, ...(await bounded(read)) };
        } catch {
          return { store, ok: false };
        }
      }),
    ),
  ]);
  const ok = freeMiB !== null && stores.every((s) => s.ok);
  const info = {
    time: new Date(),
    service,
    ok,
    freeMiB,
    errors5m: errors(),
    stores,
  };
  logEntry({ event: "health", ...info });
  return res.status(ok ? 200 : 503).json(info);
}
module.exports = { health, observe, log, disk };
