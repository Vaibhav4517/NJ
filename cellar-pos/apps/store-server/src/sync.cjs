const { requireSecret } = require("../../../packages/shared/config.cjs");

function configuration(url, token) {
  if (!url && !token) return null;
  let origin;
  try {
    origin = new URL(url);
  } catch {
    throw Error("Set SYNC_CLOUD_URL to a cloud API origin");
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname);
  if (
    (origin.protocol !== "https:" && !(local && origin.protocol === "http:")) ||
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash
  )
    throw Error("Use HTTPS for SYNC_CLOUD_URL except on loopback");
  return {
    origin: origin.origin,
    token: requireSecret(token, "SYNC_STORE_TOKEN"),
  };
}
const failure = (message, blocked = false) =>
  Object.assign(Error(message), { syncError: true, blocked });
const orderBy = [{ sequence: "asc" }, { position: "asc" }];
const pending = { acknowledgedAt: null };
async function syncStatus(store) {
  const db = store.db;
  const [count, progress, reviews, issue] = await Promise.all([
    db.syncDelivery.count({ where: pending }),
    db.syncProgress.findMany(),
    db.receivedUpdate.count({ where: { status: "review" } }),
    db.receivedUpdate.findFirst({
      where: { status: "review" },
      orderBy: { cursor: "asc" },
      select: { id: true, detail: true },
    }),
  ]);
  const upload = progress.find((x) => x.direction === "upload"),
    download = progress.find((x) => x.direction === "download");
  const problems = progress.filter((x) => x.problem);
  const paused = !!store.worker?.paused;
  const sync = !store.worker
    ? "Local only"
    : paused
      ? "Paused"
      : problems.length || reviews
        ? "Needs attention"
        : count
          ? "Queued"
          : download?.lastSuccess
            ? "Synced"
            : "Connecting";
  return {
    pending: count,
    sync,
    paused,
    lastSync: upload?.lastSuccess ?? null,
    lastDownload: download?.lastSuccess ?? null,
    problems,
    reviews,
    issue,
  };
}

function worker(store, { origin, token }) {
  const db = store.db,
    controller = new AbortController();
  const endpoint = origin + "/api/v1/stores/" + encodeURIComponent(store.key);
  let current,
    timer,
    stopped = false;
  const now = () => new Date().toISOString();
  async function request(path, body) {
    const response = await fetch(endpoint + path, {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: "Bearer " + token,
        "X-Store-ID": store.key,
        "Content-Type": "application/json",
      },
      body,
      redirect: "error",
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
    });
    if (!response.ok) {
      const status = response.status;
      await response.body?.cancel();
      if (status === 408 || status === 429 || status >= 500)
        throw failure("Cloud HTTP " + status + ". Check service availability.");
      if (status === 403 || status === 401)
        throw failure("Check store ID and cloud token, then retry.", true);
      if (status === 409)
        throw failure(
          "Event ID conflict. Compare the cloud journal with this store.",
          true,
        );
      throw failure(
        "Cloud rejected request (HTTP " +
          status +
          "). Inspect event and API version.",
        true,
      );
    }
    const data = await response.json();
    if (data?.storeId !== store.key)
      throw failure("Unexpected cloud store identity. Check routing.", true);
    return data;
  }
  function success(tx, direction, time) {
    const fields = {
      lastSuccess: time,
      failures: 0,
      retryAt: null,
      problem: null,
      eventId: null,
    };
    return tx.syncProgress.upsert({
      where: { direction },
      create: { direction, ...fields },
      update: fields,
    });
  }
  async function deliver(row) {
    let event;
    try {
      event = JSON.parse(row.body);
    } catch {}
    if (event?.id !== row.id || event?.storeId !== store.key)
      throw failure("Malformed outbox event. Inspect the local journal.", true);
    const ack = await request("/events", row.body);
    if (ack.id !== row.id || !["accepted", "duplicate"].includes(ack.status))
      throw failure(
        "Unexpected acknowledgment. Check cloud API version.",
        true,
      );
    const time = now();
    await db.$transaction(async (tx) => {
      await tx.syncDelivery.update({
        where: { id: row.id },
        data: { acknowledgedAt: time, outcome: ack.status },
      });
      if (
        !(await tx.syncDelivery.findFirst({
          where: { parentId: row.parentId, ...pending },
          select: { id: true },
        }))
      )
        await tx.syncEvent.update({
          where: { id: row.parentId },
          data: { acknowledgedAt: new Date(time) },
        });
      await success(tx, "upload", time);
    });
  }
  async function transfer(direction, force) {
    const progress = await db.syncProgress.findUnique({ where: { direction } });
    if (
      !force &&
      progress?.problem &&
      (!progress.retryAt || progress.retryAt > now())
    )
      return;
    let eventId = null,
      failures = progress?.failures ?? 0;
    try {
      if (direction === "upload") {
        // Catch up without waiting five seconds between full batches. Bound
        // work so that downloads and status updates still get a turn.
        const deadline = Date.now() + 4000;
        for (let page = 0; page < 4; page++) {
          const batch = await db.syncDelivery.findMany({
            where: pending,
            orderBy,
            take: 50,
          });
          for (const row of batch) {
            if (stopped || service.paused) return;
            eventId = row.id;
            await deliver(row);
            failures = 0;
          }
          if (batch.length < 50 || Date.now() >= deadline) break;
        }
        if (eventId) nextSnapshot = 0;
      } else {
        let cursor =
          (
            await db.receivedUpdate.findFirst({
              orderBy: { cursor: "desc" },
              select: { cursor: true },
            })
          )?.cursor ?? 0;
        const { updates } = await request("/updates?after=" + cursor);
        if (!Array.isArray(updates) || updates.length > 50)
          throw failure("Unexpected update feed. Check API version.", true);
        for (const update of updates) {
          if (stopped || service.paused) return;
          if (
            update?.store !== store.key ||
            !Number.isInteger(update.cursor) ||
            update.cursor <= cursor ||
            typeof update.kind !== "string" ||
            typeof update.id !== "string"
          )
            throw failure(
              "Invalid update cursor or identity. Inspect cloud approvals.",
              true,
            );
          eventId = update.id;
          await store.receive(update);
          cursor = update.cursor;
        }
        await success(db, direction, now());
      }
      if (eventId || progress?.problem)
        require("../../../packages/shared/health.cjs").log({
          service: "sync",
          store: store.key,
          event: "transfer_ok",
          direction,
        });
    } catch (e) {
      if (stopped) return;
      failures++;
      const delay = Math.min(300000, 2000 * 2 ** Math.min(failures - 1, 8));
      const retryAt = e.blocked
        ? null
        : new Date(
            Date.now() + Math.min(300000, delay + Math.random() * delay * 0.2),
          ).toISOString();
      const problem = e.syncError
        ? e.message
        : e.code?.startsWith?.("P")
          ? "Local storage error. Check SQLite disk and migrations."
          : "Connection interrupted. Check cloud network and URL.";
      require("../../../packages/shared/health.cjs").log({
        service: "sync",
        store: store.key,
        event: "transfer_failed",
        direction,
        failures,
        retryAt,
        blocked: !retryAt,
      });
      const fields = { eventId, problem, failures, retryAt };
      await db.syncProgress.upsert({
        where: { direction },
        create: { direction, ...fields },
        update: fields,
      });
    }
  }
  let nextSnapshot = 0;
  async function publishStatus() {
    if (Date.now() < nextSnapshot) return;
    nextSnapshot = Date.now() + 30000;
    const s = await syncStatus(store);
    const lowStock = Object.values(store.state.products)
      .filter((p) => !p.hidden && p.stock <= (p.reorder ?? 12))
      .map(({ id, name, stock, reorder }) => ({
        id,
        name,
        stock,
        reorder: reorder ?? 12,
      }));
    await request(
      "/snapshot",
      JSON.stringify({
        storeId: store.key,
        pending: s.pending,
        lastUpload: s.lastSync,
        needsReview: !!(s.problems.length || s.reviews),
        lowStock,
      }),
    );
  }
  const service = {
    paused: false,
    run(force = false) {
      if (current) return current;
      if (stopped || service.paused) return Promise.resolve();
      current = (async () => {
        await transfer("upload", force);
        if (!stopped && !service.paused) await transfer("download", force);
        if (!stopped && !service.paused)
          await publishStatus().catch(() => {
            if (!stopped)
              require("../../../packages/shared/health.cjs").log({
                service: "sync",
                store: store.key,
                event: "snapshot_failed",
                hint: "Check cloud API and migration 005",
              });
          });
      })().finally(() => {
        current = null;
      });
      return current;
    },
    async pause(paused) {
      await db.syncProgress.upsert({
        where: { direction: "upload" },
        create: { direction: "upload", paused },
        update: { paused },
      });
      service.paused = paused;
    },
    async start() {
      service.paused =
        (await db.syncProgress.findUnique({ where: { direction: "upload" } }))
          ?.paused ?? false;
      const tick = () =>
        service
          .run()
          .catch(() =>
            console.error("Sync state unavailable. Check local database."),
          );
      timer = setInterval(tick, 5000);
      timer.unref();
      tick();
    },
    async stop() {
      stopped = true;
      clearInterval(timer);
      controller.abort();
      await current?.catch(() => {});
    },
  };
  return service;
}
module.exports = { worker, configuration, syncStatus };
