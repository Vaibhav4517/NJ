import React, { useState, useEffect } from "react";
import { api, Input, money, cents, stamp, Sheet } from "./shared";
export function Journal({ base, type, show, cached = false }) {
  const [offset, page] = useState(0),
    [rows, set] = useState([]),
    [err, fail] = useState("");
  useEffect(() => {
    let active = true;
    set([]);
    fail("");
    api(base + "/" + (cached ? "device/recent" : type) + "?offset=" + offset)
      .then((v) => active && set(v))
      .catch((e) => active && fail(e.message));
    return () => {
      active = false;
    };
  }, [type, base, offset, cached]);
  return (
    <section>
      <h2>
        {cached
          ? "Recent receipt copies on this counter"
          : type === "audit"
            ? "Audit history"
            : "Transaction history"}
      </h2>
      {err && <p role="alert">{err}</p>}
      {!rows.length && <p>No entries on this page.</p>}
      {rows.map((x) =>
        type === "sales" ? (
          <button
            className="record"
            key={x.id}
            onClick={() => show("Receipt", x)}
          >
            {stamp(x.time)} / {x.register} / {money(x.total)}
          </button>
        ) : (
          <p key={x.id}>
            {stamp(x.time)} / {x.action} / {x.employee || "System"}
          </p>
        ),
      )}
      <button disabled={!offset} onClick={() => page(offset - 50)}>
        Previous
      </button>
      <button disabled={rows.length < 50} onClick={() => page(offset + 50)}>
        Next
      </button>
    </section>
  );
}
export function CustomerProfile({ base, customer, show, act, s, refresh }) {
  const [history, set] = useState({ sales: [], points: [] }),
    [offset, page] = useState(0),
    [err, fail] = useState("");
  const load = () =>
    api(base + "/customer/" + customer.phone + "?offset=" + offset).then(set);
  useEffect(() => {
    load().catch((e) => fail(e.message));
  }, [customer.phone, offset]);
  const submit = (kind) => async (e) => {
    e.preventDefault();
    const f = e.currentTarget,
      b = Object.fromEntries(new FormData(f));
    try {
      await act(kind, { ...b, phone: customer.phone, delta: Number(b.delta) });
      await refresh();
      await load();
      f.reset();
      fail("Saved");
    } catch (e) {
      fail(e.message);
    }
  };
  const c = s.customers[customer.phone];
  return (
    <>
      <h3>{c.name}</h3>
      <p>
        {c.phone} / {c.tier || "Member"} / {c.points} points
      </p>
      <p>
        {c.visits || 0} visits / Lifetime {money(c.spent || 0)} / Average{" "}
        {money(c.visits ? Math.round(c.spent / c.visits) : 0)}
      </p>
      <button onClick={() => show("Customer", c)}>Edit profile</button>
      <form onSubmit={submit("redeem")}>
        <label>
          Reward
          <select name="reward" required defaultValue="">
            <option value="">Select reward</option>
            {Object.values(s.rewards)
              .filter((r) => r.active)
              .map((r) => (
                <option key={r.id} value={r.id} disabled={c.points < r.cost}>
                  {r.name} / {r.cost} points
                </option>
              ))}
          </select>
        </label>
        <button>Redeem reward</button>
      </form>
      {s.role !== "Cashier" && (
        <form onSubmit={submit("points")}>
          <Input
            label="Bonus or adjustment (+/- points)"
            name="delta"
            type="number"
            required
          />
          <Input label="Reason" name="reason" required />
          <button>Adjust points</button>
        </form>
      )}
      <h3>Points history</h3>
      {history.points.map((x) => (
        <p key={x.id}>
          {x.delta} points / {x.saleId || "Adjustment or redemption"}
        </p>
      ))}
      <h3>Purchases</h3>
      {history.sales.map((x) => (
        <button
          key={x.id}
          className="record"
          onClick={() => show("Receipt", x)}
        >
          {stamp(x.time)} / {money(x.total)}
        </button>
      ))}
      <button disabled={!offset} onClick={() => page(offset - 25)}>
        Previous
      </button>
      <button
        disabled={Math.max(history.sales.length, history.points.length) < 25}
        onClick={() => page(offset + 25)}
      >
        Next
      </button>
      <p role="status">{err}</p>
    </>
  );
}
export function BackOffice({ s, act, refresh, show, shift }) {
  const [mode, open] = useState(""),
    [detail, select] = useState(null),
    [err, fail] = useState(""),
    [busy, wait] = useState(false);
  const form = (name, d = null) => {
    select(d);
    open(name);
    fail("");
  };
  const save = async (e) => {
    e.preventDefault();
    if (busy) return;
    wait(true);
    const b = Object.fromEntries(new FormData(e.currentTarget));
    try {
      let kind = mode,
        data = b;
      if (mode === "vendor") data = { ...b, id: detail?.id };
      if (mode === "bill") data = { ...b, amount: cents(b.amount) };
      if (mode === "payout")
        data = {
          bill: detail.id,
          amount: cents(b.amount),
          reason: "Invoice " + detail.invoice,
        };
      if (mode === "giftIssue") data = { ...b, balance: cents(b.balance) };
      if (mode === "coupon")
        data = {
          ...b,
          percent: Number(b.percent),
          minimum: cents(b.minimum),
          active: !!b.active,
          memberOnly: !!b.memberOnly,
        };
      if (mode === "reward")
        data = {
          ...b,
          id: detail?.id,
          cost: Number(b.cost),
          active: !!b.active,
        };
      const result = await act(kind, data);
      await refresh();
      open("");
      fail("Saved");
      if (mode === "payout") show("Payout receipt", result);
    } catch (e) {
      fail(e.message);
    } finally {
      wait(false);
    }
  };
  const names = {
    vendor: "Vendor",
    bill: "Vendor bill",
    payout: "Pay invoice",
    giftIssue: "Issue gift card",
    reward: "Reward",
    coupon: "Coupon",
  };
  return (
    <section>
      <div className="tools">
        {[
          "vendor",
          "bill",
          "giftIssue",
          ...(s.admin ? ["reward", "coupon"] : []),
        ].map((k) => (
          <button key={k} onClick={() => form(k)}>
            {names[k]}
          </button>
        ))}
      </div>
      <h2>Vendors</h2>
      {Object.values(s.vendors).map((v) => (
        <button key={v.id} className="record" onClick={() => form("vendor", v)}>
          {v.name} / {v.contact} / {v.terms}
        </button>
      ))}
      <h2>Vendor bills</h2>
      {Object.values(s.bills).map((b) => (
        <article key={b.id}>
          <b>
            {s.vendors[b.vendor]?.name} / {b.invoice}
          </b>
          <p>
            Due {b.due} / {money(b.balance)} outstanding of {money(b.amount)} /{" "}
            {b.balance === 0
              ? "Paid"
              : b.balance === b.amount
                ? "Unpaid"
                : "Part paid"}
          </p>
          <button
            disabled={!shift || !b.balance}
            onClick={() => form("payout", b)}
          >
            Pay from drawer
          </button>
        </article>
      ))}
      {s.admin && (
        <>
          <h2>Coupons</h2>
          {Object.values(s.coupons).map((c) => (
            <button key={c.code} onClick={() => form("coupon", c)}>
              {c.code} / {c.percent}%
            </button>
          ))}
          <h2>Reward catalog</h2>
          {Object.values(s.rewards).map((r) => (
            <button key={r.id} onClick={() => form("reward", r)}>
              {r.name} / {r.cost} points
            </button>
          ))}
        </>
      )}
      {!mode && <p role="status">{err}</p>}
      {mode && (
        <Sheet title={names[mode]} close={() => !busy && open("")}>
          <form onSubmit={save}>
            {mode === "vendor" && (
              <>
                <Input
                  label="Vendor name"
                  required
                  name="name"
                  defaultValue={detail?.name}
                />
                <Input
                  label="Contact details"
                  name="contact"
                  defaultValue={detail?.contact}
                />
                <Input
                  label="Payment terms"
                  name="terms"
                  defaultValue={detail?.terms}
                />
              </>
            )}
            {mode === "bill" && (
              <>
                <label>
                  Vendor
                  <select required name="vendor">
                    {Object.values(s.vendors).map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name}
                      </option>
                    ))}
                  </select>
                </label>
                <Input name="invoice" required label="Invoice number" />
                <Input name="due" required label="Due date" type="date" />
              </>
            )}
            {["bill", "payout"].includes(mode) && (
              <Input
                label="Amount ($)"
                type="number"
                name="amount"
                min=".01"
                max={mode === "payout" ? detail.balance / 100 : undefined}
                step=".01"
                required
              />
            )}
            {mode === "giftIssue" && (
              <>
                <Input name="code" required label="Gift card code" />
                <Input
                  name="balance"
                  label="Initial balance ($)"
                  required
                  type="number"
                  min=".01"
                  step=".01"
                />
                <Input name="expiry" label="Expiry" type="date" />
              </>
            )}
            {mode === "coupon" && (
              <>
                <Input
                  label="Code"
                  name="code"
                  required
                  defaultValue={detail?.code}
                  readOnly={!!detail}
                />
                <Input
                  label="Discount (%)"
                  name="percent"
                  required
                  min="0"
                  max="100"
                  type="number"
                  defaultValue={detail?.percent}
                />
                <Input
                  label="Minimum purchase ($)"
                  name="minimum"
                  type="number"
                  step=".01"
                  min="0"
                  defaultValue={(detail?.minimum || 0) / 100}
                />
                <Input
                  label="Expiry"
                  name="expiry"
                  type="date"
                  defaultValue={detail?.expiry}
                />
                <label>
                  <input
                    type="checkbox"
                    name="active"
                    defaultChecked={detail?.active ?? true}
                  />
                  Active
                </label>
                <label>
                  <input
                    type="checkbox"
                    name="memberOnly"
                    defaultChecked={detail?.memberOnly}
                  />
                  Members only
                </label>
              </>
            )}
            {mode === "reward" && (
              <>
                <Input
                  name="name"
                  label="Reward name"
                  required
                  defaultValue={detail?.name}
                />
                <Input
                  name="cost"
                  label="Points cost"
                  min="1"
                  type="number"
                  required
                  defaultValue={detail?.cost}
                />
                <label>
                  <input
                    type="checkbox"
                    name="active"
                    defaultChecked={detail?.active ?? true}
                  />
                  Available
                </label>
              </>
            )}
            <p role="alert">{err}</p>
            <button className="primary" disabled={busy}>
              Save
            </button>
          </form>
        </Sheet>
      )}
    </section>
  );
}
export function RegisterSettings({ base }) {
  const [rows, set] = useState([]),
    [error, fail] = useState("");
  const refresh = () => api(base + "/registers").then(set);
  useEffect(() => {
    refresh().catch((e) => fail(e.message));
  }, []);
  return (
    <section>
      <h2>Register configuration</h2>
      {rows.map((r) => (
        <form
          key={r.registerId}
          onSubmit={async (e) => {
            e.preventDefault();
            const b = Object.fromEntries(new FormData(e.currentTarget));
            try {
              await api(base + "/registers", {
                id: r.registerId,
                name: b.name,
                enabled: !!b.enabled,
              });
              await refresh();
              fail("Register saved");
            } catch (err) {
              fail(err.message);
            }
          }}
        >
          <Input
            label={r.registerId + " display name"}
            name="name"
            defaultValue={r.name}
            required
          />
          <label>
            <input type="checkbox" name="enabled" defaultChecked={r.enabled} />
            Enabled
          </label>
          <button>Save register</button>
        </form>
      ))}
      <p role="status">{error}</p>
    </section>
  );
}
export function GiftLedger({ base, act }) {
  const [gift, set] = useState(null),
    [error, fail] = useState("");
  const load = (code) =>
    api(base + "/gift/" + encodeURIComponent(code)).then(set);
  return (
    <section>
      <h2>Gift card history</h2>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          set(null);
          try {
            await load(new FormData(e.currentTarget).get("code"));
            fail("");
          } catch (err) {
            fail(err.message);
          }
        }}
      >
        <Input name="code" label="Gift card code" required />
        <button>Look up card</button>
      </form>
      {gift && (
        <>
          <p>
            {gift.code} / {money(gift.balance)} /{" "}
            {gift.disabled ? "Disabled" : "Active"} /{" "}
            {gift.expiry || "No expiry"}
          </p>
          <button
            onClick={async () => {
              try {
                await act("giftStatus", {
                  code: gift.code,
                  disabled: !gift.disabled,
                });
                await load(gift.code);
              } catch (err) {
                fail(err.message);
              }
            }}
          >
            {gift.disabled ? "Enable" : "Disable"} card
          </button>
          {gift.GiftCardTransaction.map((t) => (
            <p key={t.id}>
              {money(t.delta)} / {t.saleId || "Issued"}
            </p>
          ))}
        </>
      )}
      <p role="alert">{error}</p>
    </section>
  );
}
