const { randomBytes, randomUUID } = require("node:crypto");
const {
  isolatedReceipt,
  rows,
} = require("../../../packages/shared/isolation.cjs");
const write = (db, s, ...a) => db.$executeRawUnsafe(s, ...a);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
function check(value, message) {
  if (!value) throw Error(message);
}

async function isolation(db, { target, storeId, counterId, serviceToken }) {
  await write(
    db,
    "INSERT OR IGNORE INTO Installation VALUES(1,?)",
    randomBytes(32).toString("hex"),
  );
  const [{ secret }] = await rows(db, "SELECT secret FROM Installation");
  let permit,
    loading,
    uploading,
    warning = "",
    offline = false,
    terminalRevision = 0,
    uncertain = false;
  const controller = new AbortController();
  async function request(path, body, cookie) {
    const response = await fetch(new URL("/api/" + path, target), {
      headers: {
        "x-pos-session": serviceToken,
        "x-store-id": storeId,
        "x-counter-id": counterId,
        "x-installation": secret,
        "Content-Type": "application/json",
        ...(cookie ? { cookie } : {}),
      },
      redirect: "error",
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]),
      method: body ? "POST" : "GET",
      body: body && JSON.stringify(body),
    });
    check(response.headers.get("x-store-id") === storeId, "Wrong store");
    const result = await response.json();
    check(response.ok, result.error || "Allocation request failed");
    return result;
  }
  const path = (register) => storeId + "/" + register + "/allocations";
  function refresh(session, cookie) {
    if (loading) return loading;
    loading = (async () => {
      const revision = terminalRevision;
      const data = await request(
        path(session.register) + "/mine",
        null,
        cookie,
      );
      check(
        data.counterId === counterId && data.register === session.register,
        "Allocation identity mismatch",
      );
      await db.$transaction(async (tx) => {
        for (const lot of data.lots) {
          // Never replace a consumed or surrendered balance with an older server value.
          await write(
            tx,
            "INSERT OR IGNORE INTO LocalAllocation VALUES(?,?,?,?,?,?)",
            lot.id,
            lot.registerId,
            lot.productId,
            lot.shiftId,
            lot.remaining,
            lot.terms,
          );
        }
      });
      permit = { ...data, cookie: session.cookie };
      if (revision === terminalRevision && !data.terminalPending)
        uncertain = false;
      warning = "";
    })()
      .catch((e) => {
        warning = e.message;
        if (e.name !== "TimeoutError" && e.name !== "TypeError") permit = null;
      })
      .finally(() => {
        loading = null;
      });
    return loading;
  }
  function sync() {
    if (uploading) return uploading;
    uploading = (async () => {
      const pending = await rows(
        db,
        "SELECT * FROM IsolatedOutbox WHERE status IN ('pending','review') ORDER BY status,seq LIMIT 50",
      );
      for (const row of pending) {
        const result = await request("isolated", JSON.parse(row.body));
        check(
          result.id === row.id &&
            ["accepted", "review"].includes(result.status),
          "Unexpected store acknowledgment",
        );
        await write(
          db,
          "UPDATE IsolatedOutbox SET status=?,detail=?,acknowledged=? WHERE id=?",
          result.status,
          result.detail ?? null,
          result.status === "accepted" ? new Date().toISOString() : null,
          row.id,
        );
      }
    })()
      .catch(() => {
        warning = "Pending receipts will retry automatically.";
      })
      .finally(() => {
        uploading = null;
      });
    return uploading;
  }
  const timer = setInterval(sync, 5000);
  timer.unref();
  await sync();
  function eligible(session) {
    return (
      permit &&
      permit.cookie === session.cookie &&
      permit.register === session.register &&
      !uncertain &&
      !permit.terminalPending &&
      !permit.frozen &&
      permit.shiftId &&
      session.until > Date.now()
    );
  }
  async function status(session) {
    const lots = await rows(
      db,
      "SELECT * FROM LocalAllocation WHERE registerId=? AND remaining>0",
      session.register,
    );
    const outbox = await rows(
      db,
      "SELECT id,status,detail FROM IsolatedOutbox WHERE status<>'accepted' ORDER BY seq",
    );
    return {
      counterId,
      warning:
        uncertain || permit?.terminalPending
          ? "Resolve pending terminal activity before isolated checkout."
          : warning,
      frozen: !!permit?.frozen,
      offline,
      ready: !!eligible(session),
      outbox,
      lots: lots.map((l) => ({
        ...l,
        terms: undefined,
        product: JSON.parse(l.terms).product,
        available:
          eligible(session) && l.shiftId === permit.shiftId ? l.remaining : 0,
      })),
    };
  }
  async function sale(session, { id, ticket }, preview) {
    check(typeof id === "string" && uuid.test(id), "Invalid operation ID");
    const input = JSON.stringify({
      ticket,
      actor: session.id,
      register: session.register,
    });
    return db.$transaction(async (tx) => {
      const [saved] = await rows(
        tx,
        "SELECT * FROM IsolatedReceipt WHERE id=?",
        id,
      );
      if (saved) {
        check(saved.request === input, "Conflicting receipt ID");
        return JSON.parse(saved.snapshot);
      }
      check(
        offline && eligible(session),
        "A disconnected counter with an active staff session and shift is required",
      );
      const { sessionId, shiftId } = permit;
      const register = session.register;
      check(
        !(
          await rows(
            tx,
            "SELECT 1 FROM PendingOperation WHERE registerId=? AND status='unconfirmed'",
            register,
          )
        ).length,
        "Resolve the previous online payment before isolated checkout",
      );
      const lots = await rows(
        tx,
        "SELECT * FROM LocalAllocation WHERE registerId=? AND remaining>0",
        register,
      );
      const identity = {
        register,
        username: session.username,
        actorId: session.id,
        counterId,
        shiftId,
      };
      const receipt = isolatedReceipt(
        lots,
        ticket,
        identity,
        id,
        new Date().toISOString(),
      );
      if (preview) return receipt;
      for (const [i, line] of receipt.items.entries()) {
        check(
          await write(
            tx,
            "UPDATE LocalAllocation SET remaining=remaining-? WHERE id=? AND remaining>=?",
            line.units,
            receipt.allocationIds[i],
            line.units,
          ),
          "Insufficient allocated stock",
        );
      }
      const body = JSON.stringify({
        id,
        identity,
        store: storeId,
        sessionId,
        receipt,
        ticket,
      });
      check(
        Buffer.byteLength(body) < 48000,
        "Ticket too large for synchronization",
      );
      await write(
        tx,
        "INSERT INTO IsolatedReceipt VALUES(?,?,?,?,?)",
        id,
        register,
        receipt.time,
        input,
        JSON.stringify(receipt),
      );
      await write(
        tx,
        "INSERT INTO IsolatedOutbox(id,body) VALUES(?,?)",
        id,
        body,
      );
      return receipt;
    });
  }
  async function move(session, cookie, input) {
    check(
      session.role === "Manager" || session.role === "Admin",
      "Manager required",
    );
    const id = input.id;
    check(typeof id === "string" && uuid.test(id), "Invalid transfer ID");
    const body = await db.$transaction(async (tx) => {
      const [old] = await rows(
        tx,
        "SELECT * FROM IsolatedOutbox WHERE id=? AND status='sealed'",
        id,
      );
      if (old) {
        const original = JSON.parse(old.body);
        if (input.release) return { ...original, kind: "release", counterId };
        return original;
      }
      const [lot] = await rows(
        tx,
        "SELECT * FROM LocalAllocation WHERE id=? AND registerId=? AND remaining>0",
        input.lotId,
        session.register,
      );
      check(lot && !offline, "Connect the original counter before transfer");
      check(
        !(
          await rows(
            tx,
            "SELECT 1 FROM IsolatedOutbox WHERE status IN ('pending','review')",
          )
        ).length,
        "Resolve queued receipts before transfer",
      );
      const transfer = {
        id,
        lotId: lot.id,
        units: lot.remaining,
        kind: input.target ? "transfer" : "release",
        counterId: input.target || counterId,
      };
      await write(
        tx,
        "UPDATE LocalAllocation SET remaining=0 WHERE id=?",
        lot.id,
      );
      await write(
        tx,
        "INSERT INTO IsolatedOutbox(id,body,status) VALUES(?,?,'sealed')",
        id,
        JSON.stringify(transfer),
      );
      return transfer;
    });
    const result = await request(path(session.register), body, cookie);
    check(result.id === id, "Unexpected transfer acknowledgment");
    await write(
      db,
      "UPDATE IsolatedOutbox SET status='accepted',acknowledged=? WHERE id=?",
      new Date().toISOString(),
      id,
    );
    return result;
  }
  return {
    refresh,
    sync,
    status,
    sale,
    move,
    terminal: () => {
      terminalRevision++;
      uncertain = true;
    },
    connection: (online) => {
      offline = !online;
    },
    stop: async () => {
      clearInterval(timer);
      controller.abort();
      await Promise.allSettled([loading, uploading]);
    },
  };
}
module.exports = { isolation };
