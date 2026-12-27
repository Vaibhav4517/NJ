import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import "./style.css";
const dollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});

function Dashboard() {
  const [token, setToken] = useState(""),
    [stores, setStores] = useState(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  async function load(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setStores(null);
    try {
      const response = await fetch("/api/v1/report/sales", {
        headers: { Authorization: "Bearer " + token },
        cache: "no-store",
      });
      if (!response.ok)
        throw Error(
          response.status === 403
            ? "Reporting token rejected."
            : "Sales report is unavailable.",
        );
      setStores((await response.json()).stores);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <main>
      <header>
        <h1>Head-office sales</h1>
        <p>Recorded sales by store</p>
      </header>
      <form onSubmit={load}>
        <label>
          Reporting token
          <input
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            required
            autoComplete="off"
          />
        </label>
        <button disabled={busy}>{busy ? "Loading…" : "Load report"}</button>
      </form>
      {error && <p role="alert">{error}</p>}
      {stores?.length === 0 && <p>No reporting stores configured.</p>}
      {!!stores?.length && (
        <table>
          <thead>
            <tr>
              <th>Store</th>
              <th>Sales</th>
              <th>Total</th>
              <th>Last event received</th>
            </tr>
          </thead>
          <tbody>
            {stores.map((s) => (
              <tr key={s.store}>
                <th scope="row">{s.store}</th>
                {s.unavailable ? (
                  <td colSpan={3}>Database unavailable</td>
                ) : (
                  <>
                    <td>{s.sales}</td>
                    <td>{dollars.format(s.totalCents / 100)}</td>
                    <td>
                      {s.lastReceivedAt
                        ? new Date(s.lastReceivedAt).toLocaleString()
                        : "No events received"}
                    </td>
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </main>
  );
}
createRoot(document.getElementById("root")).render(<Dashboard />);
