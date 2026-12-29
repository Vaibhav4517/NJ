import React, { useState, useEffect, useRef } from "react";
import { api, money, cents, stamp } from "./shared";
import { packs } from "./packs";

export function Allocations({ base, connected, s, show }) {
  const endpoint = base + "/allocations",
    local = base + "/device/isolation";
  const [data, setData] = useState(s.isolation),
    [report, setReport] = useState(),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const lock = useRef(false),
    [items, setItems] = useState([]),
    [quote, setQuote] = useState(null),
    [attempt, setAttempt] = useState(null);
  const manager = s.role !== "Cashier";
  async function load() {
    setData(await api(local));
    if (manager && connected) setReport(await api(endpoint));
  }
  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, [connected, s.isolation]);
  async function run(fn) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e.message);
    } finally {
      lock.current = false;
      setBusy(false);
      await load().catch(() => {});
    }
  }
  const action = (body) => api(endpoint, { ...body, id: crypto.randomUUID() });
  const form = (fn) => (e) => {
    e.preventDefault();
    const values = Object.fromEntries(new FormData(e.currentTarget));
    run(() => fn(values));
  };
  const device = (d) => d.registerId + " / " + d.counterId.slice(0, 8);
  const destinations = report?.devices.filter(
    (d) => !d.frozen && d.counterId !== data.counterId,
  );
  const move = (body) => api(local + "/move", body);
  async function submit(order) {
    setAttempt(order);
    try {
      const receipt = await api(local + "/sale", order);
      show("Receipt", receipt);
    } catch (e) {
      if (e.status === 409) setAttempt(null);
      throw e;
    }
  }
  const available = data.lots.filter((l) => l.available > 0);
  return (
    <div className="allocations">
      <strong>
        {connected ? "Connected" : "Isolated mode · Cash only"} ·{" "}
        {data.counterId.slice(0, 8)}
      </strong>
      <p>
        {data.outbox.length} awaiting confirmation ·{" "}
        {available.reduce((sum, l) => sum + l.available, 0)} units available for
        isolated checkout
      </p>
      {data.warning && <p>{data.warning}</p>}
      {data.frozen && (
        <p className="error">Counter frozen. Contact your manager.</p>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {data.outbox.map((row) => (
        <p key={row.id}>
          {row.status} · {row.id.slice(0, 8)} {row.detail}{" "}
          {connected && manager && row.status === "sealed" && (
            <>
              <button
                disabled={busy}
                onClick={() => run(() => move({ id: row.id }))}
              >
                Retry transfer
              </button>
              <button
                disabled={busy}
                onClick={() => run(() => move({ id: row.id, release: true }))}
              >
                Return if uncommitted
              </button>
            </>
          )}
        </p>
      ))}
      {!connected && (
        <section>
          <p>
            Start a separate cash ticket here. Your normal cart stays saved. Do
            not retry any uncertain terminal payment.
          </p>
          {attempt ? (
            <button disabled={busy} onClick={() => run(() => submit(attempt))}>
              Recover same cash sale
            </button>
          ) : (
            <>
              {!available.length && <p>No confirmed units for this shift.</p>}
              {available.map((l) => (
                <fieldset key={l.id}>
                  <legend>
                    {l.product.name} · {l.available} allocated
                  </legend>
                  {packs(l.product).map((p) => (
                    <button
                      key={p.barcode}
                      disabled={busy || p.units > l.available}
                      onClick={() => {
                        setQuote(null);
                        const existing = items.find(
                          (i) => i.lot === l.id && i.barcode === p.barcode,
                        );
                        if (existing)
                          setItems(
                            items.map((i) =>
                              i === existing ? { ...i, qty: i.qty + 1 } : i,
                            ),
                          );
                        else
                          setItems([
                            ...items,
                            { lot: l.id, barcode: p.barcode, qty: 1 },
                          ]);
                      }}
                    >
                      + {p.units} unit(s) · {money(p.price)}
                    </button>
                  ))}
                </fieldset>
              ))}
              {items.map((i, index) => (
                <div className="row" key={index}>
                  {data.lots.find((l) => l.id === i.lot)?.product.name} ·{" "}
                  {i.barcode} × {i.qty}
                  <button
                    onClick={() => {
                      setQuote(null);
                      setItems(items.filter((x) => x !== i));
                    }}
                  >
                    Remove
                  </button>
                </div>
              ))}
              {items.length > 0 && !quote && (
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() =>
                    run(async () =>
                      setQuote(
                        await api(local + "/quote", {
                          id: crypto.randomUUID(),
                          ticket: {
                            items,
                            ageVerified: true,
                            received: 1000000000,
                          },
                        }),
                      ),
                    )
                  }
                >
                  Review cash total
                </button>
              )}
              {quote && (
                <form
                  onSubmit={form((v) =>
                    submit({
                      id: crypto.randomUUID(),
                      ticket: {
                        items,
                        ageVerified: !!v.age,
                        received: cents(v.cash),
                      },
                    }),
                  )}
                >
                  <h2>
                    {money(quote.total)} including {money(quote.tax)} tax
                  </h2>
                  {quote.restricted && (
                    <label>
                      <input name="age" type="checkbox" required /> Age{" "}
                      {quote.age}+ verified
                    </label>
                  )}
                  <label>
                    Cash received
                    <input
                      name="cash"
                      required
                      type="number"
                      min={quote.total / 100}
                      step=".01"
                      defaultValue={(quote.total / 100).toFixed(2)}
                    />
                  </label>
                  <button className="primary" disabled={busy}>
                    Complete isolated cash sale
                  </button>
                </form>
              )}
            </>
          )}
        </section>
      )}
      {connected &&
        data.lots.map((l) => (
          <fieldset key={l.id}>
            <legend>
              {l.product.name} · {l.remaining} reserved
            </legend>
            <p>{l.available} available for this shift</p>
            {manager && (
              <form
                onSubmit={form((v) =>
                  move({
                    id: crypto.randomUUID(),
                    lotId: l.id,
                    target: v.target,
                  }),
                )}
              >
                <select name="target">
                  <option value="">Return to shared stock</option>
                  {destinations?.map((d) => (
                    <option key={d.counterId} value={d.counterId}>
                      {device(d)}
                    </option>
                  ))}
                </select>
                <button disabled={busy}>Move all {l.remaining} units</button>
              </form>
            )}
          </fieldset>
        ))}
      {connected && manager && report && (
        <>
          <h3>Reserve on this counter</h3>
          <form
            onSubmit={form((v) =>
              action({
                kind: "issue",
                counterId: data.counterId,
                productId: v.productId,
                units: Number(v.units),
              }),
            )}
          >
            <label>
              Product from current results
              <select name="productId" required>
                {s.productIds.map((id) => (
                  <option key={id} value={id}>
                    {s.products[id].name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Units
              <input type="number" name="units" min="1" required />
            </label>
            <button disabled={busy}>Reserve units</button>
          </form>
          <h3>Reconciliation · {report.reviews.length} to review</h3>
          {report.reviews.map((r) => (
            <fieldset key={r.id}>
              <legend>
                {money(r.total)} · {stamp(r.created)}
              </legend>
              <p>{r.reason}</p>
              <small>
                {r.counterId} / {r.id}
              </small>
              <form
                onSubmit={form((v) =>
                  api(endpoint + "/resolve", { id: r.id, note: v.note }),
                )}
              >
                <input
                  required
                  minLength="5"
                  name="note"
                  placeholder="Receipt and drawer checks"
                />
                <button disabled={busy}>Accept verified cash receipt</button>
              </form>
            </fieldset>
          ))}
          <h3>Store allocations</h3>
          {report.devices.map((d) => (
            <fieldset key={d.counterId}>
              <legend>
                {device(d)} {d.frozen ? "· Frozen" : ""}
              </legend>
              {report.balances
                .filter((l) => l.counterId === d.counterId)
                .map((l) => (
                  <div key={l.id}>
                    <p>
                      {l.name} · {l.remaining} reserved at server
                    </p>
                    {s.admin && !!d.frozen && (
                      <details>
                        <summary>Permanent loss adjustment</summary>
                        <p>
                          Only after verified destruction. This writes off all
                          remaining units and permanently retires this device.
                        </p>
                        <form
                          onSubmit={form((v) =>
                            action({
                              ...v,
                              kind: "writeoff",
                              counterId: d.counterId,
                              lotId: l.id,
                              units: l.remaining,
                            }),
                          )}
                        >
                          <input
                            name="reason"
                            required
                            minLength="10"
                            placeholder="Destruction evidence"
                          />
                          <input
                            name="confirm"
                            required
                            pattern="DESTROYED"
                            placeholder="Type DESTROYED"
                          />
                          <button disabled={busy}>
                            Write off {l.remaining} units
                          </button>
                        </form>
                      </details>
                    )}
                  </div>
                ))}
              <form
                onSubmit={form((v) =>
                  action({
                    counterId: d.counterId,
                    kind: d.frozen ? "recover" : "freeze",
                    reason: v.reason,
                  }),
                )}
              >
                <input
                  name="reason"
                  minLength="5"
                  placeholder="Incident or recovery details"
                  required
                />
                <button disabled={busy}>
                  {d.frozen
                    ? "Confirm device recovered"
                    : "Freeze lost counter"}
                </button>
              </form>
            </fieldset>
          ))}
        </>
      )}
    </div>
  );
}
