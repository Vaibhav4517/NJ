import React, { useEffect, useRef } from "react";
import JsBarcode from "jsbarcode";
export const money = (n) =>
  (n / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
export const stamp = (t) => new Date(t).toLocaleString();
export const cents = (v) => Math.round(Number(v) * 100);
export function Label({ p, fields }) {
  const ref = useRef();
  useEffect(() => {
    if (fields.Barcode)
      JsBarcode(ref.current, p.barcode, {
        format: /^[0-9A-Z.-]+$/.test(p.barcode) ? "CODE39" : "CODE128",
        width: 2,
        height: 48,
        margin: 4,
        displayValue: false,
      });
  }, [p.barcode, fields.Barcode]);
  return (
    <article className="label">
      {fields.Name && <b>{p.name}</b>}
      {fields.Size && (
        <span>
          {[p.size, p.container, p.units > 1 ? p.units + "-pack" : "Single"]
            .filter(Boolean)
            .join(" ")}
        </span>
      )}
      {fields.Price && <strong>{money(p.price)}</strong>}
      {fields.Barcode && (
        <>
          <svg ref={ref} />
          <small>{p.barcode}</small>
        </>
      )}
    </article>
  );
}
export function Receipt({ sale }) {
  return (
    <article className="receipt print">
      <small>{sale.header ?? "Cellar Counter"}</small>
      <h2>Sales receipt</h2>
      {sale.isolated && <strong>Isolated cash sale</strong>}
      <p>
        {stamp(sale.time)} · {sale.register}
      </p>
      <p>Receipt {sale.id}</p>
      {sale.items.map((i) => (
        <div className="row" key={JSON.stringify([i.id, i.barcode])}>
          <span>
            {i.qty} × {i.name}
          </span>
          <b>{money(i.qty * i.price)}</b>
        </div>
      ))}
      {[
        ["Subtotal", sale.subtotal],
        ["Discount", -sale.discount],
        ["Tax", sale.tax],
        ["Total", sale.total],
        ...(sale.payments?.map((p, i) => [
          p.method + " " + (i + 1),
          p.received ?? p.amount,
        ]) ?? [[sale.method, sale.received]]),
        ["Change", sale.change],
      ].map(([k, v]) => (
        <div className="row" key={k}>
          <span>{k}</span>
          <b>{money(v)}</b>
        </div>
      ))}
      {sale.note && <p>{sale.note}</p>}
      {sale.portions?.length > 1 && (
        <p>Bill shares {sale.portions.map(money).join(" / ")}</p>
      )}
      <p>{sale.footer}</p>
    </article>
  );
}
export function Input({ label, ...props }) {
  return (
    <label>
      {label}
      <input {...props} />
    </label>
  );
}
export function Check({ label, ...props }) {
  return (
    <label className="check">
      <input type="checkbox" {...props} />
      {label}
    </label>
  );
}
export function Sheet({ title, close, children }) {
  const ref = useRef();
  useEffect(() => {
    ref.current.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <header>
        <h2>{title}</h2>
        <button aria-label="Close" onClick={close}>
          ×
        </button>
      </header>
      {children}
    </dialog>
  );
}
export async function api(path, body) {
  let response, data;
  try {
    response = await fetch(path, {
      signal: AbortSignal.timeout(15000),
      cache: "no-store",
      ...(body === undefined
        ? {}
        : {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }),
    });
    data = await response.json();
  } catch {
    window.dispatchEvent(new Event("store-unavailable"));
    throw Object.assign(
      Error("Store connection interrupted. Checkout is unavailable."),
      { status: 503 },
    );
  }
  if (response.status === 401)
    window.dispatchEvent(new Event("session-expired"));
  if (response.status >= 502)
    window.dispatchEvent(new Event("store-unavailable"));
  if (!response.ok)
    throw Object.assign(Error(data.error || "Request failed"), {
      status: response.status,
    });
  return data;
}
