import React, { useState, useEffect } from "react";
import { api, Input, Check, money, cents } from "./shared";

export function Checkout({
  base,
  cart,
  shift,
  settings,
  role,
  onSale,
  busy,
  connected,
  ageChecked,
}) {
  const [quote, setQuote] = useState(null),
    [error, fail] = useState(""),
    [lines, setLines] = useState([]),
    [count, divide] = useState(1);
  const [attempts, setAttempts] = useState([]),
    [working, setWorking] = useState(false);
  const refresh = () => api(base + "/attempts").then(setAttempts);
  useEffect(() => {
    if (!connected) return;
    fail("");
    if (!quote)
      api(base + "/quote", cart)
        .then((q) => {
          setQuote(q);
          setLines([
            {
              id: crypto.randomUUID(),
              method: "Cash",
              value: (q.total / 100).toFixed(2),
            },
          ]);
        })
        .catch((e) => fail(e.message));
    refresh().catch((e) => fail(e.message));
  }, [connected]);
  if (!quote) return <p role="status">{error || "Pricing ticket..."}</p>;
  const remaining = quote.total - lines.reduce((n, x) => n + cents(x.value), 0);
  const update = (id, props) =>
    setLines((rows) => rows.map((x) => (x.id === id ? { ...x, ...props } : x)));
  const approve = async (x, status) => {
    if (!connected || working) return;
    setWorking(true);
    fail("");
    try {
      await api(base + "/attempts", {
        id: x.id,
        amount: cents(x.value),
        reference: status === "Approved" ? x.reference?.trim() : null,
        status,
      });
      update(x.id, { status });
      await refresh();
    } catch (e) {
      fail(e.message);
    } finally {
      setWorking(false);
    }
  };
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        if (!connected || busy || working) return;
        const f = Object.fromEntries(new FormData(e.currentTarget));
        fail("");
        const payments = lines.map((x) => ({
          method: x.method,
          amount: cents(x.value),
          ...(x.method === "Cash"
            ? { received: cents(x.received || x.value) }
            : x.method === "Gift"
              ? { code: x.code }
              : { reference: x.reference?.trim(), attemptId: x.id }),
        }));
        if (lines.some((x) => x.method === "Card" && x.status !== "Approved")) {
          fail("Record each terminal approval first");
          return;
        }
        await onSale({
          payments,
          expectedTotal: quote.total,
          portions: count,
          ageVerified: !!f.age,
          manager: f.manager,
          pin: f.pin,
        });
      }}
    >
      <h3>Amount due {money(quote.total)}</h3>
      <Input
        label="Number of bill shares"
        type="number"
        min="1"
        max="100"
        value={count}
        onChange={(e) =>
          divide(Math.min(100, Math.max(1, Number(e.target.value) || 1)))
        }
      />
      {count > 1 && (
        <p>
          {Array.from({ length: count }, (_, i) =>
            money(
              Math.floor(quote.total / count) +
                (i < quote.total % count ? 1 : 0),
            ),
          ).join(" / ")}
        </p>
      )}
      {lines.map((x, i) => (
        <fieldset key={x.id}>
          <legend>Payment {i + 1}</legend>
          <label>
            Tender
            <select
              value={x.method}
              disabled={!!x.status}
              onChange={(e) => update(x.id, { method: e.target.value })}
            >
              <option>Cash</option>
              <option>Card</option>
              <option>Gift</option>
            </select>
          </label>
          <Input
            label="Applied amount ($)"
            type="number"
            step=".01"
            min="0"
            required
            value={x.value}
            disabled={!!x.status}
            onChange={(e) => update(x.id, { value: e.target.value })}
          />
          {x.method === "Cash" && (
            <>
              <Input
                label="Cash received ($)"
                type="number"
                step=".01"
                min={x.value}
                value={x.received ?? x.value}
                onChange={(e) => update(x.id, { received: e.target.value })}
              />
              <div className="chips">
                {settings.quickCash
                  .filter((n) => n >= cents(x.value))
                  .map((n) => (
                    <button
                      type="button"
                      key={n}
                      onClick={() =>
                        update(x.id, { received: (n / 100).toFixed(2) })
                      }
                    >
                      {money(n)}
                    </button>
                  ))}
              </div>
            </>
          )}
          {x.method === "Gift" && (
            <Input
              label="Gift card code"
              required
              value={x.code ?? ""}
              onChange={(e) => update(x.id, { code: e.target.value })}
            />
          )}
          {x.method === "Card" && (
            <>
              {!x.status && (
                <button
                  type="button"
                  disabled={!connected || working}
                  onClick={() => approve(x, "Pending")}
                >
                  Start terminal payment
                </button>
              )}
              {x.status === "Pending" && (
                <>
                  <Input
                    label="Terminal approval reference"
                    value={x.reference ?? ""}
                    onChange={(e) =>
                      update(x.id, { reference: e.target.value })
                    }
                  />
                  <button
                    type="button"
                    disabled={!connected || working}
                    onClick={() => approve(x, "Approved")}
                  >
                    Record approval
                  </button>
                  <button
                    type="button"
                    disabled={!connected || working}
                    onClick={() => approve(x, "Failed")}
                  >
                    Record failure
                  </button>
                </>
              )}
              {x.status && <p>Terminal payment {x.status.toLowerCase()}</p>}
            </>
          )}
          {(lines.length > 1 || x.status === "Failed") && (
            <button
              type="button"
              disabled={x.status === "Pending"}
              onClick={() => setLines(lines.filter((p) => p.id !== x.id))}
            >
              Remove payment
            </button>
          )}
        </fieldset>
      ))}
      <button
        type="button"
        onClick={() =>
          setLines([
            ...lines,
            {
              id: crypto.randomUUID(),
              method: "Cash",
              value: (Math.max(0, remaining) / 100).toFixed(2),
            },
          ])
        }
      >
        Add tender
      </button>
      {attempts
        .filter((a) => !lines.some((l) => l.id === a.id))
        .map((a) => (
          <button
            type="button"
            key={a.id}
            onClick={() =>
              setLines([
                ...lines.filter((x) => !(lines.length === 1 && !x.status)),
                { ...a, method: "Card", value: (a.amount / 100).toFixed(2) },
              ])
            }
          >
            Resume {a.status.toLowerCase()} card payment {money(a.amount)}{" "}
            {a.reference}
          </button>
        ))}
      <p>Remaining {money(remaining)}</p>
      {quote.items.some((i) => i.restricted) && (
        <Check
          required
          name="age"
          defaultChecked={ageChecked}
          label={"I verified the customer is " + settings.age + " or older"}
        />
      )}
      {((cart.exempt && role === "Cashier") ||
        (!cart.coupon &&
          quote.discount * 100 >
            quote.subtotal * (settings.approvalLimit ?? 15))) && (
        <>
          <Input required label="Approving manager" name="manager" />
          <Input required label="Manager PIN" type="password" name="pin" />
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {!shift && <p>Open a shift before checkout.</p>}
      <button
        className="primary"
        disabled={!connected || !shift || busy || working || remaining !== 0}
      >
        Complete sale
      </button>
    </form>
  );
}
