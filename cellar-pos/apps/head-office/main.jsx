import React, { useState, useEffect } from "react";
import { createRoot } from "react-dom/client";
import "./style.css";

async function api(path, body) {
  const r = await fetch("/api/v1/dashboard/" + path, {
    signal: AbortSignal.timeout(15000),
    ...(body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {}),
  }).catch(() => null);
  if (!r?.headers.get("Content-Type")?.includes("application/json"))
    throw Error("Can't reach the cloud API. Check your connection and retry.");
  const data = await r.json();
  if (!r.ok)
    throw Object.assign(Error(data.error || "Request failed."), {
      status: r.status,
    });
  return data;
}
const money = (cents) =>
  cents == null
    ? "—"
    : (cents / 100).toLocaleString("en-US", {
        style: "currency",
        currency: "USD",
      });
const stamp = (value) =>
  value
    ? new Date(value).toLocaleString("en-US", {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
        timeZone: "UTC",
      })
    : "—";
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const label = (id) => id.replace(/^store(\d+)$/i, "Store $1");
function Brand() {
  return (
    <div className="brand">
      <svg
        width="32"
        height="36"
        viewBox="0 0 32 36"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
      >
        <path d="M2 33V16a14 14 0 0 1 28 0v17zM12 9h8M14 9v8q-4 2-4 6v10m8-24v8q4 2 4 6v10M10 25h12" />
      </svg>
      Cellar <small>Head office</small>
    </div>
  );
}
function Login({ onUser, message }) {
  const [error, setError] = useState(message),
    [busy, setBusy] = useState(false);
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    try {
      onUser(
        await api("login", Object.fromEntries(new FormData(e.currentTarget))),
      );
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }
  return (
    <main className="login">
      <section>
        <aside>
          <Brand />
          <svg viewBox="0 0 400 330" aria-hidden="true">
            <circle cx="278" cy="102" r="77" fill="#f6c98c" />
            <path d="M0 100Q180 130 400 300V330H0Z" fill="#477665" />
            <path d="M400 135Q160 145 0 330H400Z" fill="#799480" />
            <g stroke="#183d35" strokeWidth="4" fill="#f6eddb">
              <path d="M60 286V95H310V286Z" />
              <path
                d="M77 182H202V265H77ZM218 182H292V286H218Z"
                fill="#24564a"
              />
              <path d="M72 71H298V108H72Z" />
              {Array.from({ length: 9 }, (_, i) => (
                <path
                  key={i}
                  transform={"translate(" + (45 + i * 31) + " 0)"}
                  d={`M${27 - i * 6} 108h25L31 147v6a15.5 15.5 0 0 1-31 0v-6Z`}
                  fill={i % 2 ? "#faebd4" : "#ce744f"}
                />
              ))}
              <path d="M45 147h279M77 223H202M218 249H292M32 287H347" />
            </g>
            <g fill="#e8bb86">
              {Array.from({ length: 10 }, (_, i) => (
                <path
                  key={i}
                  transform={
                    "translate(" +
                    (89 + (i % 5) * 23) +
                    " " +
                    (194 + Math.floor(i / 5) * 41) +
                    ")"
                  }
                  d="M2 26V14L6 9V0H10V9L14 14V26Z"
                />
              ))}
            </g>
          </svg>
        </aside>
        <form onSubmit={submit}>
          <h1>Sign in</h1>
          <p>View sales, stock and store activity.</p>
          <label>
            Username
            <input name="name" autoComplete="username" required />
          </label>
          <label>
            Password
            <input
              type="password"
              autoComplete="current-password"
              name="password"
              required
            />
          </label>
          {error && <p role="alert">{error}</p>}
          <button disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
        </form>
      </section>
    </main>
  );
}
function Health({ row: r }) {
  const status = r.unavailable
    ? "Unavailable"
    : !r.snapshot
      ? "No update"
      : r.stale
        ? "Stale"
        : r.snapshot.needsReview
          ? "Review"
          : r.snapshot.pending
            ? "Queued"
            : "Current";
  return (
    <span
      className={
        "badge " + (status === "Current" ? "ok" : r.unavailable ? "bad" : "")
      }
    >
      {status}
    </span>
  );
}
function Table({ headers, children }) {
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            {headers.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
function Activity({ rows, tab, setTab }) {
  const tabs = ["Low stock", "Recent receipts", "Closed shifts"];
  const entries = rows.flatMap((r) =>
    ([r.snapshot?.lowStock, r.receipts, r.shifts][tab] || []).map((item) => ({
      ...item,
      store: r.store,
      stale: r.stale,
    })),
  );
  entries.sort((a, b) =>
    tab ? b.occurredAt.localeCompare(a.occurredAt) : a.stock - b.stock,
  );
  return (
    <section>
      <nav>
        {tabs.map((title, i) => (
          <button
            key={title}
            aria-pressed={tab === i}
            onClick={() => setTab(i)}
          >
            {title}
          </button>
        ))}
      </nav>
      <p>
        {tab
          ? "Latest 10 per store in this date range · UTC"
          : "Latest reported stock at or below reorder level · All dates"}
      </p>
      {!entries.length ? (
        <p className="empty">
          {!tab && !rows.some((r) => r.snapshot)
            ? "Waiting for the first stock update."
            : "No " + tabs[tab].toLowerCase() + " reported."}
        </p>
      ) : (
        <Table
          headers={[
            "Store",
            ...[
              ["Product", "On hand", "Reorder at"],
              ["Receipt / sale", "Counter", "Sold · UTC", "Tax", "Total"],
              [
                "Shift",
                "Counter",
                "Closed · UTC",
                "Expected",
                "Counted",
                "Variance",
              ],
            ][tab],
          ]}
        >
          {entries.map((r) => (
            <tr key={r.store + (r.id || r.shiftId)}>
              <td>
                {label(r.store)}
                {r.stale && <small> · Stale</small>}
              </td>
              {tab === 0 ? (
                <>
                  <td>{r.name}</td>
                  <td>
                    <b>{r.stock}</b>
                  </td>
                  <td>{r.reorder}</td>
                </>
              ) : (
                <>
                  <td title={r.shiftId || r.receiptId || r.id}>
                    {tab === 1 && !r.receiptId ? "Sale " : ""}
                    {(r.shiftId || r.receiptId || r.id).slice(0, 8)}
                  </td>
                  <td>{r.register}</td>
                  <td>{stamp(r.occurredAt)}</td>
                  {tab === 1 ? (
                    <>
                      <td>{money(r.taxCents)}</td>
                      <td>
                        <b>{money(r.totalCents)}</b>
                      </td>
                    </>
                  ) : (
                    <>
                      <td>{money(r.expectedCents)}</td>
                      <td>{money(r.countedCents)}</td>
                      <td>{money(r.countedCents - r.expectedCents)}</td>
                    </>
                  )}
                </>
              )}
            </tr>
          ))}
        </Table>
      )}
    </section>
  );
}
function Report({ data, tab, setTab }) {
  const rows = data.stores,
    good = rows.filter((r) => !r.unavailable),
    known = good.filter((r) => r.snapshot);
  const max = Math.max(1, ...good.map((r) => r.totalCents));
  if (!rows.length)
    return (
      <section className="empty">No stores assigned to this account.</section>
    );
  return (
    <>
      {good.length !== rows.length && (
        <p role="alert">
          Database unavailable for{" "}
          {rows
            .filter((r) => r.unavailable)
            .map((r) => label(r.store))
            .join(", ")}
          . These stores are excluded from totals.
        </p>
      )}
      {good.some((r) => r.stale) && (
        <p className="warning">
          Some stores have no update in the last 2 minutes. Sales may be
          incomplete. Stock and pending counts reflect the last report.
        </p>
      )}
      <div className="metrics">
        {[
          ["Total sales", good.length ? money(data.totalCents) : "—"],
          ["Receipts", good.length ? data.sales : "—"],
          [
            "Low stock · latest",
            known.length
              ? known.reduce((n, r) => n + r.snapshot.lowStock.length, 0)
              : "—",
          ],
          [
            "Updated within 2 min",
            good.filter((r) => !r.stale).length + " / " + rows.length,
          ],
        ].map(([title, value]) => (
          <section key={title}>
            {title}
            <strong>{value}</strong>
          </section>
        ))}
      </div>
      <section>
        <h2>Store performance</h2>
        <Table
          headers={[
            "Store",
            "Sales",
            "Receipts",
            "Sync status",
            "Pending",
            "Last sync · UTC",
            "Last upload · UTC",
          ]}
        >
          {rows.map((r) => (
            <tr key={r.store}>
              <td>
                <b>{label(r.store)}</b>
              </td>
              <td>
                <b>{money(r.totalCents)}</b>
                {!r.unavailable && (
                  <div className="bar">
                    <i style={{ width: (100 * r.totalCents) / max + "%" }} />
                  </div>
                )}
              </td>
              <td>{r.sales ?? "—"}</td>
              <td>
                <Health row={r} />
              </td>
              <td>{r.snapshot?.pending ?? "—"}</td>
              <td>{stamp(r.snapshot?.receivedAt)}</td>
              <td>{stamp(r.snapshot?.lastUpload)}</td>
            </tr>
          ))}
        </Table>
      </section>
      {good.length > 0 && <Activity rows={good} tab={tab} setTab={setTab} />}
    </>
  );
}
function Dashboard({ user, exit }) {
  const [tab, setTab] = useState(0);
  const [params, setParams] = useState({
    from: day(Date.now() - 6 * 86400000),
    to: day(Date.now()),
  });
  const [data, setData] = useState(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(true);
  useEffect(() => {
    let active = true,
      timer;
    async function refresh() {
      setBusy(true);
      try {
        const response = await api("overview?" + new URLSearchParams(params));
        if (active) {
          setData(response);
          setError("");
        }
      } catch (e) {
        if (active) {
          setData(null);
          if (e.status === 401) exit(e.message);
          else setError(e.message);
        }
      } finally {
        if (active) {
          setBusy(false);
          timer = setTimeout(refresh, 30000);
        }
      }
    }
    refresh();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [params]);
  async function logout() {
    try {
      await api("logout", {});
      exit("");
    } catch (e) {
      if (e.status === 401) exit("");
      else setError("Sign out failed. Check the connection and try again.");
    }
  }
  return (
    <>
      <header>
        <div>
          <Brand />
          <span>{user.name}</span>
          <button onClick={logout}>Sign out</button>
        </div>
      </header>
      <main>
        <div className="heading">
          <h1>Store overview</h1>
          <span aria-live="polite">
            {busy
              ? "Updating…"
              : data
                ? "Checked " + stamp(data.asOf) + " UTC"
                : ""}
          </span>
        </div>
        <form
          className="filters"
          onSubmit={(e) => {
            e.preventDefault();
            const fields = Object.fromEntries(new FormData(e.currentTarget));
            if (!fields.store) delete fields.store;
            setData(null);
            setError("");
            setParams(fields);
          }}
        >
          <label>
            Store
            <select name="store">
              {user.ids.length !== 1 && <option value="">All stores</option>}
              {user.ids.map((id) => (
                <option value={id} key={id}>
                  {label(id)}
                </option>
              ))}
            </select>
          </label>
          <label>
            From · UTC
            <input
              type="date"
              name="from"
              defaultValue={params.from}
              required
            />
          </label>
          <label>
            Through · UTC
            <input type="date" name="to" defaultValue={params.to} required />
          </label>
          <button disabled={busy}>Apply & refresh</button>
        </form>
        {error && (
          <p role="alert">
            {error}{" "}
            <button onClick={() => setParams({ ...params })}>Retry</button>
          </p>
        )}
        {data && (
          <>
            <p className="caption">
              {params.store
                ? label(params.store)
                : user.ids.length === 1
                  ? label(user.ids[0])
                  : "All assigned stores"}{" "}
              · {params.from} to {params.to} · USD
            </p>
            <Report data={data} tab={tab} setTab={setTab} />
          </>
        )}
      </main>
    </>
  );
}
function App() {
  const [user, setUser] = useState(),
    [message, setMessage] = useState("");
  function exit(msg) {
    setMessage(msg);
    setUser(null);
  }
  useEffect(() => {
    api("me")
      .then(setUser)
      .catch((e) => exit(e.status === 401 ? "" : e.message));
  }, []);
  return user === undefined ? (
    <main>Checking session…</main>
  ) : user ? (
    <Dashboard user={user} exit={exit} />
  ) : (
    <Login onUser={setUser} message={message} />
  );
}
createRoot(document.getElementById("root")).render(<App />);
