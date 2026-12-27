import React, { useEffect, useRef } from "react";
import JsBarcode from "jsbarcode";
export const money = (n) =>
  (n / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
export const stamp = (t) => new Date(t).toLocaleString();
export const cents = (v) => Math.round(Number(v) * 100);
export function Label({ p }) {
  const ref = useRef();
  useEffect(() => {
    JsBarcode(
      ref.current,
      p.barcode ?? p.packs?.[0]?.barcode ?? "010" + p.code,
      {
        format: "CODE128",
        width: 2,
        height: 46,
      },
    );
  }, [p]);
  return (
    <article className="label">
      <b>{p.name}</b>
      <strong>{money(p.price)}</strong>
      <svg ref={ref} />
    </article>
  );
}
export function Receipt({ sale }) {
  return (
    <article className="receipt print">
      <small>{sale.header ?? "Cellar Counter"}</small>
      <h2>Sales receipt</h2>
      <p>
        {stamp(sale.time)} · {sale.register}
      </p>
      <p>Receipt {sale.id}</p>
      {sale.items.map((i) => (
        <div className="row" key={i.id}>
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
  const response = await fetch(
    path,
    body === undefined
      ? {}
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
  );
  if (response.status === 401)
    window.dispatchEvent(new Event("session-expired"));
  const data = await response.json();
  if (!response.ok) throw Error(data.error || "Request failed");
  return data;
}
