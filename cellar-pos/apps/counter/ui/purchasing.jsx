import React, { useState, useEffect, useRef } from "react";
import { api, money } from "./shared";
import "./purchasing.css";
const tabs = [
  "Dashboard",
  "Vendors",
  "Purchase Orders",
  "Receive Products",
  "Bills & Dues",
  "Payments",
  "Checks",
  "Purchase Returns",
  "Reports",
];
const kinds = ["", "", "PO", "PO", "INV", "PAY", "PAY", "RET", ""];
const today = () => new Date().toISOString().slice(0, 10);
const cash = (n) => (n / 100).toFixed(2);
function cents(x) {
  const [a, b = ""] = String(x || 0).split(".");
  if (!/^\d+(\.\d{0,2})?$/.test(String(x || 0)))
    throw Error("Use dollars with at most two decimal places");
  return Number(a) * 100 + Number(b.padEnd(2, "0"));
}
const values = (e) => Object.fromEntries(new FormData(e.currentTarget));
const opts = (arr) => arr.map((x) => <option key={x}>{x}</option>);
function Field({ name, label = name, type = "text", value, required = false }) {
  return (
    <label>
      {label}
      <input
        name={name}
        type={type}
        defaultValue={value ?? ""}
        required={required}
        min={type === "number" ? 0 : undefined}
        step={type === "number" ? ".01" : undefined}
      />
    </label>
  );
}
function Data({ rows }) {
  if (!rows?.length) return <p>No entries yet.</p>;
  const keys = [...new Set(rows.flatMap(Object.keys))].filter(
    (k) =>
      ![
        "id",
        "vendor",
        "product",
        "order",
        "bill",
        "employeeId",
        "receipt",
        "checkKey",
      ].includes(k) &&
      rows.some((x) => typeof x[k] !== "object" && x[k] != null),
  );
  return (
    <div className="buy-scroll">
      <table>
        <thead>
          <tr>
            {keys.map((k) => (
              <th key={k}>{k}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {keys.map((k) => (
                <td key={k} data-label={k}>
                  {typeof r[k] === "number" &&
                  /^(amount|paid|remaining|previous|original|discount|subtotal|tax|freight|extra|credit|debit|balance|cost|value|orderedCost|receivedCost|actual|quoted|submitted)$/.test(
                    k,
                  )
                    ? money(r[k])
                    : String(r[k] ?? "")}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
function VendorForm({ v, submit }) {
  const [terms, setTerms] = useState(v?.terms || "Due immediately");
  const choices = {
    "Cash on delivery": 0,
    "Due immediately": 0,
    "Net 7": 7,
    "Net 15": 15,
    "Net 30": 30,
    "Net 45": 45,
    "Net 60": 60,
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const x = values(e);
        submit("vendor", {
          ...x,
          id: v?.id,
          limit: cents(x.limit),
          opening: cents(x.opening),
          days: Object.hasOwn(choices, terms) ? choices[terms] : +x.days,
          active: !!x.active,
          confirmSimilar: !!x.confirmSimilar,
        });
      }}
    >
      <h3>{v?.code || "New vendor"}</h3>
      <div className="buy-fields">
        {"name contact phone alternate email address city region zip taxRef account method notes"
          .split(" ")
          .map((k) => (
            <Field
              key={k}
              name={k}
              type={k === "email" ? "email" : "text"}
              value={v?.[k]}
              required={k === "name"}
            />
          ))}
        <label>
          Payment terms
          <select
            name="terms"
            value={terms}
            onChange={(e) => setTerms(e.target.value)}
          >
            {opts([...new Set([...Object.keys(choices), "Custom", terms])])}
          </select>
        </label>
        {!Object.hasOwn(choices, terms) && (
          <Field
            name="days"
            label="Net days (0 for COD)"
            type="number"
            value={v?.days || 0}
          />
        )}
        <Field
          name="limit"
          type="number"
          label="Credit limit $"
          value={cash(v?.limit || 0)}
        />
        {!v && (
          <>
            <Field name="opening" type="number" label="Opening payable $" />
            <Field name="effective" type="date" value={today()} />
          </>
        )}
        <label>
          <input
            type="checkbox"
            name="active"
            defaultChecked={v?.active !== false}
          />{" "}
          Active
        </label>
        <label>
          <input type="checkbox" name="confirmSimilar" /> Confirm similar
          contact
        </label>
      </div>
      <button>Save vendor</button>
    </form>
  );
}
function Lines({ mode, a, data, submit, search, show, draftKey, base }) {
  const order = mode === "order" || mode === "amend",
    receive = mode === "receive";
  const [saved] = useState(() =>
    JSON.parse(localStorage.getItem(draftKey) || "null"),
  );
  const [lines, set] = useState(
    () =>
      saved?.lines ??
      (order
        ? (a?.lines || []).map((l) => ({ ...l, rate: cash(l.cost) }))
        : receive
          ? a.lines.map((l, i) => ({
              ...l,
              delivered: 0,
              damaged: 0,
              rejected: 0,
              ...a.draft?.[i],
              accepted: l.accepted,
              rate: cash(a.draft?.[i]?.cost ?? l.cost),
            }))
          : (a?.lines || data.received.filter((l) => l.left)).map((l) => ({
              ...l,
              qty: a ? l.qty : l.left,
              rate: cash(l.cost),
            }))),
  );
  const change = (i, p) =>
    set((rows) => rows.map((l, j) => (i === j ? { ...l, ...p } : l)));
  function add(l) {
    const i = lines.findIndex((x) => x.barcode === l.barcode);
    if (i < 0)
      set([...lines, { ...l, rate: cash(l.quoted ?? l.actual ?? 0), qty: 1 }]);
    else change(i, { qty: +lines[i].qty + 1 });
  }
  const input = (l, i, k, decimal = false) => (
    <input
      aria-label={l.name + " " + k}
      type="number"
      min="0"
      step={decimal ? ".01" : "1"}
      value={l[k] ?? 0}
      onChange={(e) => {
        if (!decimal || /^\d*(\.\d{0,2})?$/.test(e.target.value))
          change(i, { [k]: e.target.value });
      }}
    />
  );
  const count = (l) =>
    receive ? l.delivered - l.damaged - l.rejected : +l.qty;
  const amount = (l) => count(l) * cents(l.rate);
  const total = lines.reduce((t, l) => t + amount(l), 0);
  const [charges, charge] = useState(
    saved?.charges ??
      Object.fromEntries(
        ["discount", "tax", "freight", "extra"].map((k) => [
          k,
          cash(a?.[k] || 0),
        ]),
      ),
  );
  useEffect(() => {
    if (lines.length)
      localStorage.setItem(draftKey, JSON.stringify({ lines, charges }));
    else localStorage.removeItem(draftKey);
  }, [lines, charges, draftKey]);
  const grand =
    total +
    (receive
      ? 0
      : Object.entries(charges).reduce(
          (t, [k, x]) => t + cents(x) * (k === "discount" ? -1 : 1),
          0,
        ));
  return (
    <>
      <h3>
        {order
          ? "Purchase order"
          : receive
            ? "Verify delivery"
            : "Match supplier invoice"}{" "}
        {a?.number}
      </h3>
      {saved && <small>Recovered local line draft</small>}
      {(order || receive) && (
        <div className="tools">
          <input
            placeholder="Scan barcode or search"
            onChange={(e) => order && search(e.target.value)}
            onKeyDown={async (e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              const input = e.target,
                code = input.value;
              let l = (order ? data.products : lines).find(
                (l) => l.barcode === code || l.vendorBarcode === code,
              );
              if (!l && order)
                try {
                  l = (
                    await api(
                      base + "/purchasing?search=" + encodeURIComponent(code),
                    )
                  ).products.find((x) => x.barcode === code);
                } catch {}
              if (
                !order &&
                lines.filter((x) => x.barcode === code).length > 1
              ) {
                alert(
                  "Multiple cost tiers. Enter received quantities on their individual rows.",
                );
                return;
              }
              if (l) {
                if (order) add(l);
                else change(lines.indexOf(l), { delivered: +l.delivered + 1 });
                input.value = "";
                search("");
              } else alert("Select a matching product first");
            }}
          />
          {order ? (
            <button onClick={() => show("Edit product", {})}>+ Product</button>
          ) : (
            <>
              <button
                onClick={() =>
                  set(
                    lines.map((l) => ({
                      ...l,
                      delivered: l.qty - l.accepted - l.closed,
                      damaged: 0,
                      rejected: 0,
                    })),
                  )
                }
              >
                Receive all remaining
              </button>
              <button
                onClick={() =>
                  set(
                    lines.map((l) => ({
                      ...l,
                      delivered: 0,
                      damaged: 0,
                      rejected: 0,
                    })),
                  )
                }
              >
                Clear quantities
              </button>
            </>
          )}
        </div>
      )}
      {order && (
        <div className="buy-options">
          {data.products.map((l) => (
            <button key={l.barcode} onClick={() => add(l)}>
              + {l.name} {l.size} · {l.units} pack · {l.barcode} · stock{" "}
              {l.stock} · last {l.lastQty || 0} × {money(l.actual || 0)}
            </button>
          ))}
        </div>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const b = values(e),
            op = e.nativeEvent.submitter.value;
          const items = lines
            .map((l) =>
              order
                ? {
                    product: l.product,
                    barcode: l.barcode,
                    qty: +l.qty,
                    cost: cents(l.rate),
                    sku: l.sku,
                    vendorBarcode: l.vendorBarcode,
                  }
                : receive
                  ? {
                      delivered: +l.delivered,
                      damaged: +l.damaged,
                      rejected: +l.rejected,
                      cost: cents(l.rate),
                      remarks: l.remarks,
                    }
                  : {
                      receipt: l.receipt,
                      index: l.index,
                      qty: +l.qty,
                      cost: cents(l.rate),
                    },
            )
            .filter((l) => receive || l.qty);
          if (
            op === "receive" &&
            !confirm(
              "Accept " +
                lines.reduce((t, l) => t + count(l) * l.units, 0) +
                " base units worth " +
                money(total) +
                "? Inventory will increase immediately.",
            )
          )
            return;
          submit(op, {
            ...b,
            ref: a?.id,
            revision: a?.revision,
            exception: !!b.exception,
            lines: items,
            ...Object.fromEntries(
              Object.entries(charges).map(([k, x]) => [k, cents(x)]),
            ),
          });
        }}
      >
        <div className="buy-fields">
          {order ? (
            <>
              <Field name="expected" type="date" value={a?.expected} />
              <Field
                name="delivery"
                label="Delivery address"
                value={a?.delivery}
              />
            </>
          ) : (
            <>
              <Field name="reference" label="Vendor reference" />
              {!receive && (
                <>
                  <Field name="invoice" required value={a?.invoice} />
                  <Field
                    name="invoiceDate"
                    type="date"
                    required
                    value={a?.invoiceDate || today()}
                  />
                  <Field
                    name="due"
                    type="date"
                    label="Due (blank uses terms)"
                    value={a?.due}
                  />
                </>
              )}
            </>
          )}
        </div>
        <div className="buy-scroll">
          <table>
            <thead>
              <tr>
                <th>Product / barcode</th>
                <th>Pack</th>
                <th>Prior / ordered</th>
                {receive ? (
                  <>
                    <th>Received</th>
                    <th>Left</th>
                    <th>Delivered</th>
                    <th>Damaged</th>
                    <th>Rejected</th>
                    <th>Accept</th>
                  </>
                ) : (
                  <th>Qty</th>
                )}
                <th>Cost $</th>
                <th>Change</th>
                <th>Value</th>
                <th>
                  {order ? "SKU / barcode" : receive ? "Remarks" : "Match"}
                </th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => {
                const prior = order
                  ? l.actual
                  : receive
                    ? l.cost
                    : (l.receivedCost ?? l.cost);
                return (
                  <tr key={i}>
                    <td>
                      {l.name}
                      <br />
                      {l.barcode} {l.grn}
                    </td>
                    <td>{l.units}</td>
                    <td>
                      {money(prior || 0)} {receive && " × " + l.qty}
                    </td>
                    {receive ? (
                      <>
                        <td>{l.accepted}</td>
                        <td>{l.qty - l.accepted - l.closed}</td>
                        <td>{input(l, i, "delivered")}</td>
                        <td>{input(l, i, "damaged")}</td>
                        <td>{input(l, i, "rejected")}</td>
                        <td>{count(l)}</td>
                      </>
                    ) : (
                      <td>{input(l, i, "qty")}</td>
                    )}
                    <td>{input(l, i, "rate", true)}</td>
                    <td>
                      {prior
                        ? money(cents(l.rate) - prior) +
                          " " +
                          Math.round(((cents(l.rate) - prior) * 100) / prior) +
                          "%"
                        : "—"}
                    </td>
                    <td>{money(amount(l))}</td>
                    <td>
                      {order ? (
                        <>
                          <input
                            placeholder="SKU"
                            value={l.sku || ""}
                            onChange={(e) => change(i, { sku: e.target.value })}
                          />
                          <input
                            placeholder="Vendor barcode"
                            value={l.vendorBarcode || ""}
                            onChange={(e) =>
                              change(i, { vendorBarcode: e.target.value })
                            }
                          />
                        </>
                      ) : receive ? (
                        <input
                          placeholder="Remarks"
                          value={l.remarks || ""}
                          onChange={(e) =>
                            change(i, { remarks: e.target.value })
                          }
                        />
                      ) : (
                        <span>
                          {l.po} · accepted {l.accepted}, billed {l.billed || 0}
                          , damaged {l.damaged}, missing {l.missing}{" "}
                          {l.qty > (l.left ?? l.allowed) &&
                            " • Disputed excess"}
                        </span>
                      )}
                    </td>
                    {!receive && (
                      <td>
                        <button
                          type="button"
                          onClick={() => set(lines.filter((x) => x !== l))}
                        >
                          Remove
                        </button>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="buy-fields">
          {!receive &&
            Object.entries(charges).map(([k, x]) => (
              <label key={k}>
                {k} $
                <input
                  type="number"
                  min="0"
                  step=".01"
                  value={x}
                  onChange={(e) => {
                    if (/^\d*(\.\d{0,2})?$/.test(e.target.value))
                      charge({ ...charges, [k]: e.target.value });
                  }}
                />
              </label>
            ))}
          <Field
            name="notes"
            label="Notes / approval reason"
            value={a?.notes}
          />
          {!order && (
            <label>
              <input name="exception" type="checkbox" /> Approve cost exceptions
            </label>
          )}
        </div>
        <h3>
          {receive ? "Accepted value" : "Submitted total"} {money(grand)}
        </h3>
        {order ? (
          <button value={mode}>
            {mode === "amend" ? "Approve amendment" : "Save draft"}
          </button>
        ) : receive ? (
          <>
            <button value="saveReceiving">Save receiving draft</button>
            <button value="discrepancy">Report discrepancy</button>
            <button value="receive">Confirm receiving</button>
          </>
        ) : (
          <>
            <button value="invoiceDraft">Save invoice draft</button>
            <button value="invoice">Verify bill</button>
          </>
        )}
      </form>
    </>
  );
}
function Pay({ data, submit, bill, check }) {
  const [method, set] = useState(check ? "Check" : "ACH");
  const invoices = bill
    ? [
        bill,
        ...data.open.filter(
          (b) => b.id !== bill.id && b.vendor === bill.vendor,
        ),
      ]
    : data.open;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const x = values(e),
          lines = invoices
            .map((l) => ({ bill: l.id, amount: cents(x[l.id]) }))
            .filter((l) => l.amount);
        if (
          confirm(
            "Record " +
              method +
              " " +
              money(cents(x.amount)) +
              "? No bank transfer will be initiated.",
          )
        )
          submit("pay", { ...x, method, amount: cents(x.amount), lines });
      }}
    >
      <h3>Pay vendor</h3>
      <div className="buy-fields">
        <label>
          Method
          <select value={method} onChange={(e) => set(e.target.value)}>
            {opts(["Cash", "Check", "Bank transfer", "ACH", "Other", "Credit"])}
          </select>
        </label>
        <Field
          name="amount"
          type="number"
          required
          label="Payment $"
          value={cash(bill?.free || 0)}
        />
        <Field name="date" type="date" value={today()} />
        <Field name="reference" />
        <Field name="notes" />
        {method === "Check" && (
          <>
            <Field name="bank" label="Bank nickname" required />
            <Field name="check" label="Check number" required />
            <Field name="checkDate" type="date" value={today()} />
            <Field name="expected" label="Expected clearance" type="date" />
          </>
        )}
        {method === "Credit" && (
          <select name="credit">
            {data.credits.map((a) => (
              <option key={a.id} value={a.id}>
                {a.reference} · {money(a.remaining)}
              </option>
            ))}
          </select>
        )}
      </div>
      <p>Leave all allocations blank to pay oldest dues first.</p>
      <div className="buy-fields">
        {invoices.map((b) => (
          <Field
            key={b.id}
            name={b.id}
            type="number"
            label={b.invoice + " · available " + money(b.free)}
            value={bill?.id === b.id ? cash(b.free) : ""}
          />
        ))}
      </div>
      <button>Record {method === "Check" ? "pending check" : "payment"}</button>
    </form>
  );
}
function Returns({ data, submit }) {
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const x = values(e),
          l = data.received[+x.line];
        submit("return", {
          ...x,
          receipt: l.receipt,
          index: l.index,
          qty: +x.qty,
        });
      }}
    >
      <div className="buy-fields">
        <label>
          Accepted product
          <select name="line" required>
            {data.received.map(
              (l, i) =>
                l.returnable > 0 && (
                  <option key={i} value={i}>
                    {l.grn} · {l.name} ×{l.units} · {l.returnable} left
                  </option>
                ),
            )}
          </select>
        </label>
        <label>
          Original bill
          <select name="bill">
            <option value="">Not billed</option>
            {data.returnBills.map((b) => (
              <option key={b.id} value={b.id}>
                {b.invoice}
              </option>
            ))}
          </select>
        </label>
        <Field name="qty" type="number" required />
        <label>
          Reason
          <select name="reason">
            {opts([
              "Damaged",
              "Expired",
              "Incorrect product",
              "Quality issue",
              "Excess delivery",
              "Other",
            ])}
          </select>
        </label>
        <label>
          Outcome
          <select name="status">
            {opts(["Pending", "Credit", "Refund", "Replacement"])}
          </select>
        </label>
        <Field name="reference" label="Approval reference" />
      </div>
      <button>Record return</button>
    </form>
  );
}
function save(name, content, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([content], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
export function Purchasing({ base, connected, act, show, refresh, username }) {
  const root = base + "/purchasing?",
    key = root + username;
  const [vendor, pick] = useState(""),
    [tab, go] = useState(0),
    [mode, open] = useState(""),
    [a, select] = useState(null),
    [data, set] = useState(null),
    [msg, tell] = useState(""),
    [busy, wait] = useState(false),
    [rev, reload] = useState(0),
    [term, find] = useState(""),
    [search, scan] = useState(""),
    [status, filter] = useState(""),
    [offset, page] = useState(0),
    [from, start] = useState(""),
    [to, end] = useState(""),
    [report, choose] = useState("Statement"),
    [retry, pending] = useState(() =>
      JSON.parse(localStorage.getItem(key) || "null"),
    );
  const lock = useRef(false);
  const draftKey =
    key +
    "/lines/" +
    vendor +
    "/" +
    mode +
    "/" +
    (a?.id || "new") +
    "/" +
    (a?.revision || 0);

  const url =
    root +
    new URLSearchParams({
      vendor,
      kind: kinds[tab],
      term,
      offset,
      from,
      to,
      status,
      search,
      check: tab === 6 ? "1" : "",
      pending: tab === 3 ? "1" : "",
    });
  const reportURL =
    root + new URLSearchParams({ vendor, report, from, to, offset });
  const docURL = root + new URLSearchParams({ document: a?.id });
  useEffect(() => {
    if (!connected) return;
    let active = true;
    const timer = setTimeout(
      () =>
        Promise.all([
          api(url),
          tab === 8 ? api(reportURL) : null,
          mode === "view" ? api(docURL) : null,
        ])
          .then(([d, r, h]) => {
            if (active) set({ ...d, report: r, history: h });
          })
          .catch((e) => active && tell(e.message)),
      160,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [url, reportURL, mode, docURL, rev, connected, tab]);
  const v = data?.vendors.find((v) => v.id === vendor);
  function edit(name, doc = null) {
    open(name);
    select(doc);
    scan("");
    tell("");
  }
  function move(i, id = vendor) {
    if (
      mode &&
      mode !== "view" &&
      !confirm("Discard the current form and any saved local lines?")
    )
      return;
    localStorage.removeItem(draftKey);
    pick(id);
    go(i);
    find("");
    filter("");
    page(0);
    edit("");
    reload((x) => x + 1);
    set(null);
  }
  async function submit(op, fields, attempt) {
    if (!connected) {
      tell("Reconnect to post. Draft lines are saved locally.");
      return;
    }
    if (lock.current || (retry && !attempt)) return;
    const call = attempt || {
      id: crypto.randomUUID(),
      kind: op === "vendor" ? "vendor" : "purchase",
      body: op === "vendor" ? fields : { ...fields, op, vendor },
    };
    lock.current = true;
    wait(true);
    try {
      localStorage.setItem(key, JSON.stringify(call));
      const result = await act(call.kind, call.body, call.id);
      pending(null);
      localStorage.removeItem(key);
      localStorage.removeItem(draftKey);
      if (op === "vendor") {
        pick(result.id);
        edit("");
      } else if (op !== "email") {
        const doc = result.docs[0];
        pick(doc.vendor);
        edit("view", doc);
      }
      tell(op === "email" ? "Email queued" : "Saved successfully");
      set(null);
      reload((x) => x + 1);
      refresh().catch(() => {});
    } catch (e) {
      if (e.status < 500) {
        localStorage.removeItem(key);
        pending(null);
      } else pending(call);
      tell(e.message);
    } finally {
      lock.current = false;
      wait(false);
    }
  }
  async function download(csv = false) {
    try {
      const r = await api(
        (tab === 8 ? reportURL : docURL) + (csv ? "&csv=1" : "&pdf=1"),
      );
      if (csv) {
        const keys = [...new Set(r.rows.flatMap(Object.keys))];
        const quote = (x) =>
          '"' +
          String(x ?? "")
            .replace(/^[=+@-]/, "'$&")
            .replaceAll('"', '""') +
          '"';
        save(
          report + ".csv",
          [keys, ...r.rows.map((row) => keys.map((k) => row[k]))]
            .map((row) => row.map(quote).join(","))
            .join("\r\n"),
          "text/csv",
        );
      } else
        save(
          (tab === 8 ? report : a.number) + ".pdf",
          Uint8Array.from(atob(r.pdf), (c) => c.charCodeAt(0)),
          "application/pdf",
        );
    } catch (e) {
      tell(e.message);
    }
  }
  function action(op, status, index) {
    const field = document.getElementById("buy-approval");
    const notes =
      field.value.trim() || (["approve", "sent"].includes(op) ? op : "");
    if (!notes) {
      field.focus();
      tell("Enter the reason or approval reference first.");
      return;
    }
    if (confirm("Confirm " + (status || op) + " for " + a.number + "?"))
      submit(op, {
        ref: a.id,
        revision: a.revision,
        index,
        status,
        notes,
        ...(op === "credit" ? { reference: notes } : {}),
      });
  }
  const count =
    tab === 8 ? data?.report?.count : tab === 4 ? data?.billCount : data?.count;
  return (
    <section className="buy">
      <h2>Vendors &amp; Purchasing</h2>
      {!connected && (
        <p role="alert">Store server unreachable. Posting is disabled.</p>
      )}
      {retry && (
        <button
          disabled={busy || !connected}
          onClick={() => submit(retry.body.op || retry.kind, null, retry)}
        >
          Retry unconfirmed request
        </button>
      )}
      <p role="status">{busy ? "Saving…" : msg}</p>
      <fieldset
        disabled={
          busy ||
          !!retry ||
          (!connected && !["order", "receive", "invoice"].includes(mode))
        }
      >
        <div className="tools">
          {tabs.map((t, i) => (
            <button key={t} aria-pressed={i === tab} onClick={() => move(i)}>
              {t}
            </button>
          ))}
        </div>
        {!data ? (
          <p>
            <button onClick={() => reload((x) => x + 1)}>Retry</button> Loading…
          </p>
        ) : (
          <>
            <div className="tools">
              <select
                aria-label="Vendor"
                value={vendor}
                onChange={(e) => move(tab, e.target.value)}
              >
                <option value="">All vendors</option>
                {data.vendors.map((v) => (
                  <option value={v.id} key={v.id}>
                    {v.name}
                    {v.active === false ? " · inactive" : ""}
                  </option>
                ))}
              </select>
              {mode ? (
                <button onClick={() => move(tab)}>Back to list</button>
              ) : (
                <>
                  <button onClick={() => edit("vendor")}>+ New Vendor</button>
                  {v && (
                    <>
                      <button onClick={() => edit("vendor", v)}>
                        Edit vendor
                      </button>
                      <button onClick={() => edit("order")}>
                        + New Purchase Order
                      </button>
                      <button onClick={() => edit("invoice")}>
                        Verify Bill
                      </button>
                      <button onClick={() => edit("pay")}>Pay Vendor</button>
                      <button onClick={() => edit("check")}>
                        Record Check
                      </button>
                      <button onClick={() => move(8)}>View Statement</button>
                    </>
                  )}
                  <button onClick={() => reload((x) => x + 1)}>Refresh</button>
                </>
              )}
            </div>
            {mode === "vendor" ? (
              <VendorForm v={a} submit={submit} />
            ) : ["order", "amend", "invoice", "receive"].includes(mode) ? (
              <Lines
                key={draftKey}
                {...{ mode, a, data, submit, show, draftKey, base }}
                search={scan}
              />
            ) : ["pay", "check"].includes(mode) ? (
              <Pay
                data={data}
                bill={a}
                check={mode === "check"}
                submit={submit}
              />
            ) : mode === "view" ? (
              <>
                <article className="buy-print">
                  <h3>
                    {a.number} · {a.company} · {a.status}
                  </h3>
                  <Data rows={[a]} />
                  <Data rows={a.lines} />
                </article>
                <div className="tools">
                  <input
                    key={a.id + a.revision}
                    id="buy-approval"
                    aria-label="Approval reason"
                    placeholder="Reason / approval reference"
                  />
                  {a.kind === "PO" && (
                    <>
                      <button
                        onClick={() =>
                          edit("order", {
                            ...a,
                            id: undefined,
                            revision: undefined,
                          })
                        }
                      >
                        Duplicate
                      </button>
                      {a.status === "Draft" && (
                        <>
                          <button onClick={() => edit("order", a)}>
                            Edit draft
                          </button>
                          <button onClick={() => action("approve")}>
                            Approve order
                          </button>
                        </>
                      )}
                      {a.status === "Approved" && (
                        <button onClick={() => action("sent")}>
                          Mark sent
                        </button>
                      )}
                      {["Approved", "Partially Received", "Sent"].includes(
                        a.status,
                      ) && (
                        <>
                          {a.lines.map(
                            (l, i) =>
                              l.units > 1 &&
                              l.accepted + l.closed < l.qty && (
                                <button
                                  key={i}
                                  onClick={() => action("split", null, i)}
                                >
                                  Split {l.name} ({l.units}) into singles
                                </button>
                              ),
                          )}
                          <button onClick={() => edit("receive", a)}>
                            Receive Products
                          </button>
                          <button onClick={() => edit("amend", a)}>
                            Approve amendment
                          </button>
                        </>
                      )}
                      {!["Closed", "Cancelled"].includes(a.status) && (
                        <button
                          onClick={() =>
                            action(
                              a.lines.some((l) => l.accepted)
                                ? "close"
                                : "cancel",
                            )
                          }
                        >
                          Close remaining
                        </button>
                      )}
                    </>
                  )}
                  {a.kind === "GRN" && (
                    <button onClick={() => edit("invoice")}>Verify Bill</button>
                  )}
                  {a.kind === "RET" && a.status === "Replacement" && (
                    <button onClick={() => action("replacement")}>
                      Confirm replacement delivery
                    </button>
                  )}
                  {a.kind === "INV" &&
                    !["Draft", "Voided"].includes(a.status) &&
                    data.open.some((b) => b.id === a.id) && (
                      <button onClick={() => action("voidBill")}>
                        Void unpaid bill
                      </button>
                    )}
                  {a.kind === "INV" &&
                    (a.status === "Draft" ||
                      data.open.some((b) => b.id === a.id)) &&
                    (a.status === "Draft" ? (
                      <button onClick={() => edit("invoice", a)}>
                        Verify draft
                      </button>
                    ) : (
                      <button
                        onClick={() =>
                          edit(
                            "pay",
                            data.open.find((b) => b.id === a.id),
                          )
                        }
                      >
                        Pay Vendor
                      </button>
                    ))}
                  {a.kind === "PAY" && a.status === "Settled" && (
                    <button onClick={() => action("reverse")}>Reverse</button>
                  )}
                  {a.kind === "PAY" &&
                    ["Issued", "Cleared"].includes(a.status) &&
                    (a.status === "Issued"
                      ? ["Cleared", "Bounced", "Voided", "Cancelled"]
                      : ["Bounced", "Voided"]
                    ).map((x) => (
                      <button key={x} onClick={() => action("check", x)}>
                        {x}
                      </button>
                    ))}
                  {a.kind === "RET" &&
                    a.status === "Pending" &&
                    ["Credit", "Replacement", "Refund"].map((x) => (
                      <button key={x} onClick={() => action("credit", x)}>
                        {x}
                      </button>
                    ))}
                  <button onClick={() => window.print()}>Print</button>
                  <button onClick={() => download()}>Download PDF</button>
                </div>
                <details>
                  <summary>Email PDF / resend</summary>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const x = values(e);
                      if (confirm("Queue PDF to " + x.recipient + "?"))
                        submit("email", {
                          ...x,
                          ref: a.id,
                          revision: a.revision,
                        });
                    }}
                  >
                    <div className="buy-fields">
                      <Field
                        name="recipient"
                        type="email"
                        required
                        value={v?.email}
                      />
                      <Field name="subject" required value={a.number} />
                      <Field
                        name="message"
                        value={"Please see attached " + a.number}
                      />
                    </div>
                    <button>Send Email</button>
                  </form>
                  <Data rows={data.history?.mail} />
                </details>
                <h4>History</h4>
                <Data rows={data.history?.history} />
              </>
            ) : (
              <>
                {[0, 1, 4].includes(tab) && (
                  <div className="buy-cards">
                    {Object.entries(data.summary).map(([k, x]) => (
                      <div key={k}>
                        {k}
                        <strong>{x}</strong>
                      </div>
                    ))}
                  </div>
                )}
                <div className="tools">
                  {tab !== 8 && (
                    <input
                      placeholder="Search"
                      value={term}
                      onChange={(e) => {
                        find(e.target.value);
                        page(0);
                      }}
                    />
                  )}
                  {tab > 1 && (
                    <>
                      {["From", "To"].map((k, i) => (
                        <label key={k}>
                          {k}
                          <input
                            type="date"
                            value={i ? to : from}
                            onChange={(e) => {
                              (i ? end : start)(e.target.value);
                              page(0);
                            }}
                          />
                        </label>
                      ))}
                    </>
                  )}
                  {[2, 4].includes(tab) && (
                    <button onClick={() => move(3)}>Pending deliveries</button>
                  )}
                </div>
                {tab <= 1 ? (
                  <>
                    {v && (
                      <>
                        <Data rows={[v]} />
                        <h4>Products</h4>
                        <Data rows={data.products} />
                      </>
                    )}
                    {data.vendors
                      .filter((x) =>
                        [x.name, x.email, x.phone]
                          .join(" ")
                          .toLowerCase()
                          .includes(term.toLowerCase()),
                      )
                      .map((x) => (
                        <button
                          key={x.id}
                          className="record"
                          onClick={() => move(1, x.id)}
                        >
                          {x.name} · {x.code} · {x.phone}
                        </button>
                      ))}
                  </>
                ) : tab === 8 ? (
                  <>
                    <div className="tools">
                      <select
                        value={report}
                        onChange={(e) => {
                          choose(e.target.value);
                          page(0);
                        }}
                      >
                        {opts(data.reportNames)}
                      </select>
                      <button onClick={() => download()}>Download PDF</button>
                      <button onClick={() => download(true)}>CSV</button>
                      <button onClick={() => window.print()}>Print</button>
                    </div>
                    <article className="buy-print">
                      <h3>{report} · amounts in cents on export</h3>
                      <Data rows={data.report?.rows} />
                    </article>
                  </>
                ) : (
                  <>
                    {tab === 7 && v && <Returns {...{ data, submit }} />}
                    {tab === 4 && (
                      <>
                        <select
                          value={status}
                          onChange={(e) => {
                            filter(e.target.value);
                            page(0);
                          }}
                        >
                          <option value="">All bills</option>
                          {opts([
                            "Unpaid",
                            "Partially Paid",
                            "Paid",
                            "Overdue",
                            "Disputed",
                            "Voided",
                          ])}
                        </select>
                        <details>
                          <summary>Received not billed</summary>
                          <Data rows={data.received.filter((l) => l.left)} />
                        </details>
                        {data.bills.map((b) => (
                          <div key={b.id} className="tools">
                            <strong>
                              {
                                data.vendors.find((x) => x.id === b.vendor)
                                  ?.name
                              }{" "}
                              · {b.invoice}
                            </strong>{" "}
                            {b.status} {b.disputed && " · Disputed"} ·{" "}
                            {money(b.amount)} · due {b.due} · {b.days} days
                            overdue · balance {money(b.balance)} · reserved{" "}
                            {money(b.pending || 0)}
                            <small>
                              {b.po} {b.invoiceDate} / Paid {money(b.paid)} /
                              Credits {money(b.appliedCredit)} / Available{" "}
                              {money(b.free)}
                            </small>
                            {b.free > 0 && (
                              <button
                                onClick={() => {
                                  pick(b.vendor);
                                  edit("pay", b);
                                }}
                              >
                                Pay now
                              </button>
                            )}
                          </div>
                        ))}
                      </>
                    )}
                    {data.docs.length === 0 && <p>No matching documents.</p>}
                    {data.docs.map((x) => (
                      <button
                        className="record"
                        key={x.id}
                        onClick={() => {
                          pick(x.vendor);
                          edit("view", x);
                        }}
                      >
                        {x.number} · {x.company} · {x.status} ·{" "}
                        {money(x.amount)} · {x.time.slice(0, 10)}
                      </button>
                    ))}
                  </>
                )}
                {tab > 1 && (
                  <div className="tools">
                    <button
                      disabled={!offset}
                      onClick={() => page(offset - 40)}
                    >
                      Previous
                    </button>
                    <button
                      disabled={
                        offset + 40 >=
                        Math.max(count, tab === 4 ? data.count : 0)
                      }
                      onClick={() => page(offset + 40)}
                    >
                      Next
                    </button>
                  </div>
                )}
              </>
            )}
          </>
        )}
      </fieldset>
    </section>
  );
}
