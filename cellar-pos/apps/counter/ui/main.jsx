import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  api,
  money,
  cents,
  stamp,
  Input,
  Check,
  Sheet,
  Receipt,
} from "./shared";
import "./style.css";
import { PrinterSettings, printDocument } from "./printer";
import {
  BackOffice,
  Journal,
  CustomerProfile,
  RegisterSettings,
  GiftLedger,
} from "./office";
import { Allocations } from "./allocations";
import { Purchasing } from "./purchasing";
import { Checkout } from "./checkout";
import { Login, Staff } from "./staff";
import { packs, packName, PackEditor, LabelSheet } from "./packs";
const price = (p, line) =>
  !p
    ? 0
    : line.barcode
      ? (packs(p).find((k) => k.barcode === line.barcode)?.price ?? 0)
      : p.price;
const empty = () => ({
  items: [],
  phone: "",
  coupon: "",
  discount: 0,
  exempt: false,
  holdId: null,
});
const pages = [
  "Register",
  "Products",
  "Customers",
  "Paid out",
  "Vendors & Purchasing",
  "Back office",
  "Transactions",
  "Customize",
  "Admin",
];
function App() {
  const [identity, setIdentity] = useState(null);
  useEffect(() => {
    api("/api/me")
      .then(setIdentity)
      .catch(() => {});
    const expired = () => setIdentity(null);
    window.addEventListener("session-expired", expired);
    return () => window.removeEventListener("session-expired", expired);
  }, []);
  useEffect(() => {
    if (!identity) return;
    let last = 0;
    const touch = () => {
      if (Date.now() - last > 30000) {
        last = Date.now();
        api("/api/activity", {}).catch(() => {});
      }
    };
    window.addEventListener("keydown", touch);
    window.addEventListener("pointerdown", touch);
    return () => {
      window.removeEventListener("keydown", touch);
      window.removeEventListener("pointerdown", touch);
    };
  }, [identity]);
  if (!identity) return <Login onLogin={setIdentity} />;
  return (
    <Counter
      store={identity.store}
      reg={identity.register}
      identity={identity}
      logout={async () => {
        await api("/api/logout", {});
        setIdentity(null);
      }}
    />
  );
}
function Counter({ store, reg, identity, logout }) {
  const base = "/api/" + store + "/" + reg,
    draftKey = "cart/" + store + "/" + reg;
  const [live, state] = useState(null),
    [page, go] = useState("Register"),
    [modal, open] = useState(""),
    [detail, setDetail] = useState(null);
  const [err, error] = useState(""),
    [busy, setBusy] = useState(false),
    lock = useRef(false);
  const [ageChecked, setAgeChecked] = useState(false);
  const [cart, setCart] = useState(
    () => JSON.parse(localStorage.getItem(draftKey) || "null") || empty(),
  );
  useEffect(() => {
    if (!cart.items.length) setAgeChecked(false);
  }, [cart.items]);
  const [draftReady, ready] = useState(false),
    draftWrites = useRef(Promise.resolve());
  const [connectionError, setConnectionError] = useState("");
  const [connected, setConnected] = useState(false);
  const attemptKey = draftKey + "/attempt";
  const [pending, setPending] = useState(() =>
    JSON.parse(localStorage.getItem(attemptKey) || "null"),
  );
  useEffect(() => {
    const lost = () => {
      setConnected(false);
      setConnectionError(
        "Checkout unavailable. Reconnecting to the store server...",
      );
    };
    window.addEventListener("store-unavailable", lost);
    return () => window.removeEventListener("store-unavailable", lost);
  }, []);
  useEffect(() => {
    let active = true;
    if (draftReady) return;
    if (pending || (!identity.deviceCache && localStorage.getItem(draftKey))) {
      ready(true);
      return;
    }
    if (!connected || draftReady) return;
    async function restore() {
      const device = identity.deviceCache
        ? await api(base + "/device/draft")
        : null;
      if (!active) return;
      if (device?.attempt) {
        localStorage.setItem(attemptKey, JSON.stringify(device.attempt));
        setPending(device.attempt);
      }
      if (localStorage.getItem(draftKey)) return null;
      return device?.cart ?? (await api(base + "/draft"));
    }
    restore()
      .then((saved) => {
        if (!active) return;
        if (saved) {
          setCart({ ...empty(), ...saved });
          setPhone(saved.phone ?? "");
          setCoupon(saved.coupon ?? "");
        }
        ready(true);
      })
      .catch((e) => {
        if (active) {
          error(e.message);
          setConnected(false);
        }
      });
    return () => {
      active = false;
    };
  }, [base, connected, draftReady, pending]);
  const [q, search] = useState(""),
    [group, filter] = useState("All"),
    [mode, setMode] = useState("All"),
    [sort, setSort] = useState("name");
  const [offset, setOffset] = useState(0),
    [minPrice, setMinPrice] = useState(""),
    [maxPrice, setMaxPrice] = useState("");
  const [phone, setPhone] = useState(cart.phone),
    [coupon, setCoupon] = useState(cart.coupon),
    [labels, setLabels] = useState([]);
  const [appearance, setAppearance] = useState(() =>
    JSON.parse(
      localStorage.getItem("appearance") ||
        '{"theme":"auto","accent":"teal","size":100,"compact":false}',
    ),
  );

  const change = (v) => setCart((c) => ({ ...c, ...v }));
  const reset = () => {
    setAgeChecked(false);
    setCart(empty());
    setPhone("");
    setCoupon("");
  };
  const filters = JSON.stringify([
    q,
    page,
    sort,
    group,
    mode,
    minPrice,
    maxPrice,
  ]);
  useEffect(() => setOffset(0), [filters]);
  const [cached, setCached] = useState(null);
  const [cacheFailed, setCacheFailed] = useState(false);
  const useLocal =
    identity.deviceCache &&
    live?.cache?.revision &&
    (!connected || !live.cache.stale) &&
    !cacheFailed &&
    ["Products", "Register"].includes(page);
  const stateURL =
    base +
    "/state?" +
    new URLSearchParams({
      q: useLocal ? "" : q,
      group,
      sort,
      page,
      mode,
      offset,
      min: minPrice ? cents(minPrice) : "",
      max: maxPrice ? cents(maxPrice) : "",
      ids: [...cart.items.map((i) => i.id), ...labels].join(","),
      phone: phone.replace(/\D/g, ""),
      profile: detail?.phone || cart.phone || "",
    });
  const localParams = new URLSearchParams(stateURL.split("?")[1]);
  localParams.set("q", q);
  const localURL = base + "/device/search?" + localParams;
  useEffect(() => {
    if (!useLocal) return;
    let active = true;
    api(localURL)
      .then((data) => {
        if (active) setCached({ ...data, url: localURL });
      })
      .catch(() => {
        if (active) setCacheFailed(true);
      });
    return () => {
      active = false;
    };
  }, [useLocal, localURL, live?.cache?.revision, connected]);
  const displayingLocal =
    useLocal &&
    cached?.url === localURL &&
    cached.cache.revision === live.cache.revision;
  const s = displayingLocal
    ? {
        ...live,
        products: { ...live.products, ...cached.products },
        productIds: cached.productIds,
        totalMatches: cached.totalMatches,
      }
    : live;
  const refresh = async () => state(await api(stateURL));
  useEffect(() => {
    let active = true;
    let timer;
    async function poll() {
      try {
        const data = await api(stateURL);
        if (active) {
          state(data);
          setConnectionError("");
          setConnected(true);
        }
      } catch (e) {
        if (active) {
          setConnected(false);
          setConnectionError(e.message);
          if (identity.deviceCache) {
            const isolation = await api(base + "/device/isolation").catch(
              () => null,
            );
            if (active && isolation)
              state((current) =>
                current ? { ...current, isolation } : current,
              );
          }
        }
      } finally {
        if (active) timer = setTimeout(poll, 3000);
      }
    }
    poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [stateURL]);
  useEffect(() => {
    if (!draftReady || pending) return;
    localStorage.setItem(draftKey, JSON.stringify(cart));
    draftWrites.current = draftWrites.current
      .then(async () => {
        if (identity.deviceCache) await api(base + "/device/draft", cart);
        if (connected) await api(base + "/draft", cart);
      })
      .catch((e) => {
        if (e.status < 502) error(e.message);
      });
  }, [cart, draftKey, draftReady, connected, pending]);
  useEffect(() => {
    localStorage.setItem("appearance", JSON.stringify(appearance));
    Object.assign(document.documentElement.dataset, {
      theme: appearance.theme,
      accent: appearance.accent,
      compact: String(appearance.compact),
    });
    document.documentElement.style.fontSize = appearance.size + "%";
  }, [appearance]);
  async function work(fn) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    error("");
    try {
      await fn();
      await refresh();
    } catch (e) {
      if (!e.status || e.status < 502) error(e.message);
      else setConnectionError(e.message);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const act = (kind, data, id = crypto.randomUUID()) =>
    api(base + "/action/" + kind, { id, data });
  function finishSale(receipt) {
    localStorage.setItem(draftKey, JSON.stringify(empty()));
    localStorage.removeItem(attemptKey);
    setPending(null);
    reset();
    show("Receipt", receipt);
  }
  // An interrupted request may already have committed. Never re-quote or
  // replace its UUID while the result is unknown.
  useEffect(() => {
    if (!pending || !connected || busy) return;
    let active = true;
    api(base + "/completed/" + pending.id)
      .then((receipt) => {
        if (active && receipt && !lock.current) finishSale(receipt);
      })
      .catch((e) => {
        if (active && e.status < 502) error(e.message);
      });
    return () => {
      active = false;
    };
  }, [connected, pending, busy, base]);

  function sendSale(attempt, pin) {
    if (!connected || lock.current) return;
    return work(async () => {
      await draftWrites.current;
      localStorage.setItem(attemptKey, JSON.stringify(attempt));
      setPending(attempt);
      try {
        const data = JSON.parse(attempt.signature);
        const receipt = await act("sale", { ...data, pin }, attempt.id);
        finishSale(receipt);
      } catch (e) {
        // A validation rejection is definitive. Transport failures are not.
        if (e.status === 400) {
          localStorage.removeItem(attemptKey);
          setPending(null);
        } else open("");
        throw e;
      }
    });
  }
  const close = () => {
    if (!lock.current || modal === "Receipt") {
      open("");
      error("");
    }
  };
  function show(name, data) {
    setDetail(data);
    error("");
    open(name);
  }
  function navigate(name) {
    setMinPrice("");
    setMaxPrice("");
    setOffset(0);
    go(name);
    search("");
    filter("All");
    setMode("All");
    error("");
  }
  function selectPack(line, barcode) {
    const product = s.products[line.id];
    const rest = cart.items.filter((x) => x !== line);
    const target = rest.find(
      (x) => x.id === line.id && (x.barcode ?? "") === barcode,
    );
    const updated = target
      ? rest.map((x) => (x === target ? { ...x, qty: x.qty + line.qty } : x))
      : cart.items.map((x) =>
          x === line ? { ...x, barcode: barcode || null } : x,
        );
    const units = updated
      .filter((x) => x.id === line.id)
      .reduce(
        (sum, x) =>
          sum +
          x.qty *
            (packs(product).find((k) => k.barcode === x.barcode)?.units ?? 1),
        0,
      );
    if (
      (connected && units > product.stock - (s.reserved?.[product.id] || 0)) ||
      (target?.qty ?? 0) + line.qty > 9999
    )
      return error("Insufficient units for this pack or quantity.");
    error("");
    change({ items: updated });
  }
  function add(p, pack) {
    if (!p) return;
    pack ??= packs(p).find((k) => k.units === 1 && k.price === p.price);
    const barcode = pack?.barcode ?? null;
    const units = cart.items
      .filter((i) => i.id === p.id)
      .reduce(
        (sum, i) =>
          sum +
          i.qty * (packs(p).find((k) => k.barcode === i.barcode)?.units ?? 1),
        0,
      );
    if (
      connected &&
      units + (pack?.units ?? 1) > p.stock - (s.reserved?.[p.id] || 0)
    ) {
      error("Insufficient stock for " + p.name);
      return;
    }
    const match = (i) => i.id === p.id && (i.barcode ?? null) === barcode;
    const old = cart.items.find(match);
    change({
      items: old
        ? cart.items.map((i) => (match(i) ? { ...i, qty: i.qty + 1 } : i))
        : [...cart.items, { id: p.id, barcode, qty: 1 }],
    });
    error("");
  }
  async function hold() {
    if (!cart.items.length || cart.holdId) return;
    await work(async () => {
      await act("hold", cart);
      reset();
    });
  }
  function pay() {
    if (connected && !pending && !lock.current && cart.items.length) {
      show("Payment");
    }
  }
  useEffect(() => {
    const f = (e) => {
      if (
        connected &&
        draftReady &&
        !lock.current &&
        !pending &&
        !modal &&
        page === "Register" &&
        ["F2", "F12"].includes(e.key)
      ) {
        e.preventDefault();
        if (e.key === "F2") hold();
        else pay();
      }
    };
    window.addEventListener("keydown", f);
    return () => window.removeEventListener("keydown", f);
  });
  if (!s || !draftReady)
    return (
      <main>
        <h1>Opening register…</h1>
        <p>{connectionError || err}</p>
      </main>
    );
  const outage = !connected && (
    <p role="alert" className="error">
      {s.isolation?.lots.some((l) => l.available)
        ? "Isolated mode. Use Allocated cash for reserved units only."
        : "Store server disconnected. Checkout unavailable."}{" "}
      Cached stock is stale. Normal cart saved. Reconnecting automatically.
    </p>
  );
  if (pending) {
    const saved = JSON.parse(pending.signature);
    const otherStaff = pending.user && pending.user !== identity.username;
    return (
      <main className="signin">
        <form
          className="panel"
          onSubmit={(e) => {
            e.preventDefault();
            if (!otherStaff)
              sendSale(
                pending,
                new FormData(e.currentTarget).get("pin") || undefined,
              );
          }}
        >
          <h1>{busy ? "Processing sale..." : "Confirm checkout"}</h1>
          {outage}
          <p>
            {store} / {reg} / {money(saved.expectedTotal)}
          </p>
          <p>
            Do not collect payment again. The counter checks for a receipt when
            it reconnects.
          </p>

          {connected && err && (
            <p className="error" role="alert">
              {err}
            </p>
          )}
          {otherStaff ? (
            <button type="button" onClick={() => work(logout)}>
              Sign in as {pending.user}
            </button>
          ) : (
            <>
              {saved.manager && (
                <Input
                  label="Manager PIN"
                  type="password"
                  name="pin"
                  required
                />
              )}
              <button className="primary" disabled={busy || !connected}>
                Retry same sale
              </button>
            </>
          )}
        </form>
      </main>
    );
  }
  const list = s.productIds.map((id) => s.products[id]).filter(Boolean),
    groups = s.categories,
    shift = s.shifts[reg];
  const pager = (
    <div className="chips">
      <button
        disabled={!offset}
        onClick={() => setOffset(Math.max(0, offset - 60))}
      >
        Previous
      </button>
      <span>
        {s.totalMatches ? Math.min(offset + 1, s.totalMatches) : 0} to{" "}
        {Math.min(offset + 60, s.totalMatches)} of {s.totalMatches}
      </span>
      <button
        disabled={offset + 60 >= s.totalMatches}
        onClick={() => setOffset(offset + 60)}
      >
        Next
      </button>
    </div>
  );
  const holds = Object.values(s.holds).filter((h) => h.register === reg);
  const subtotal = cart.items.reduce(
    (v, i) => v + price(s.products[i.id], i) * i.qty,
    0,
  );
  const discount =
    !cart.coupon && cart.fixedDiscount
      ? cart.fixedDiscount
      : Math.round(
          (subtotal *
            (cart.coupon
              ? (s.coupons[cart.coupon]?.percent ?? s.settings.couponPercent)
              : cart.discount)) /
            100,
        );
  const tax = cart.exempt
      ? 0
      : Math.round(
          (cart.items.reduce(
            (v, i) =>
              v +
              price(s.products[i.id], i) *
                i.qty *
                (s.products[i.id]?.taxRate ?? s.settings.tax),
            0,
          ) *
            (subtotal ? 1 - discount / subtotal : 1)) /
            100000,
        ),
    total = subtotal - discount + tax;
  const restricted = cart.items.some((i) => s.products[i.id]?.restricted);
  function submit(fn) {
    return (e) => {
      e.preventDefault();
      const b = Object.fromEntries(new FormData(e.currentTarget));
      work(() => fn(b));
    };
  }
  async function scan(e) {
    if (e.key !== "Enter") return;
    try {
      const code = encodeURIComponent(q);
      const local = identity.deviceCache
        ? await api(base + "/device/barcode/" + code)
        : null;
      const fresh =
        local &&
        !local.cache.stale &&
        !live.cache?.stale &&
        local.cache.revision === live.cache?.revision;
      const pack =
        (fresh || !connected) && local?.pack
          ? local.pack
          : await api(base + "/barcode/" + code);
      state((prev) => ({
        ...prev,
        products: { ...prev.products, [pack.id]: pack.product },
      }));
      add(pack.product, pack);
      search("");
    } catch (e) {
      if (e.status === 404 && list.length === 1 && !/^\d+$/.test(q))
        add(list[0]);
      else error(e.message);
    }
  }
  function customerForm(b) {
    return act("customer", {
      ...b,
      edit: !!detail?.phone,
      consent: !!b.consent,
    }).then((d) => {
      if (page === "Register") {
        change({ phone: d.phone });
        setPhone(d.phone);
      }
      open("");
    });
  }
  const chips = (choices) => (
    <div className="chips">
      {choices.map((c) => (
        <button
          className={group === c ? "active" : ""}
          key={c}
          onClick={() => filter(c)}
        >
          {c}
        </button>
      ))}
    </div>
  );
  const errBox = err && (
    <p role="alert" className="error">
      {err}
    </p>
  );
  const submitButton = (text) => (
    <button className="primary" disabled={busy}>
      {text}
    </button>
  );
  const field = (name, label, value, type = "text", extra = {}) => (
    <Input
      name={name}
      label={label}
      type={type}
      defaultValue={value}
      required
      {...extra}
    />
  );
  return (
    <>
      <aside>
        <h2>Cellar Counter</h2>
        <nav>
          {pages
            .filter(
              (p) =>
                (p !== "Vendors & Purchasing" ||
                  (identity.deviceCache && s.role !== "Cashier")) &&
                (p !== "Admin" || s.admin) &&
                (!["Paid out", "Products", "Back office"].includes(p) ||
                  s.role !== "Cashier"),
            )
            .map((p) => (
              <button
                key={p}
                className={page === p ? "chosen" : ""}
                onClick={() => navigate(p)}
              >
                {p}
              </button>
            ))}
        </nav>
        <small role="status">
          <strong>Store server</strong>
          <br />
          {connected ? "Connected" : "Disconnected"}
          <br />
          {identity.deviceCache && (
            <>
              <strong>Product cache</strong>
              <br />
              {!connected ||
              cacheFailed ||
              !live.cache?.lastSuccess ||
              live.cache.stale ||
              Date.now() - live.cache.lastSuccess > 30000
                ? "Stale"
                : "Current"}
              {live.cache?.lastSuccess > 0 && (
                <>
                  <br />
                  {new Date(live.cache.lastSuccess).toLocaleTimeString()}
                </>
              )}
              <br />
            </>
          )}
          <strong>Cloud sync</strong>
          <br />
          {!connected ? "Unknown" : s.paused ? "Paused" : s.sync}
          {connected && (
            <>
              <br />
              {s.pending} pending events
              <br />
              Last upload {s.lastSync ? stamp(s.lastSync) : "None"}
              <br />
              Last check {s.lastDownload ? stamp(s.lastDownload) : "None"}
            </>
          )}
        </small>
      </aside>
      <main>
        <header>
          <div>
            <h1>{page}</h1>
          </div>
          <div className="tools">
            <span>
              {identity.username} / {store} / {identity.registerName ?? reg}
            </span>
            <button onClick={() => work(logout)}>Lock register</button>
            <button onClick={() => show("Shift")}>
              {shift ? "Close shift" : "Open shift"}
            </button>
            {s.role !== "Cashier" && s.sync !== "Local only" && (
              <button
                onClick={() =>
                  work(() => api(base + "/offline", { pause: !s.paused }))
                }
              >
                {s.paused ? "Resume sync" : "Pause sync"}
              </button>
            )}
          </div>
        </header>
        {!modal && (outage || errBox)}
        {s.isolation && (
          <div className="tools">
            <button
              className={connected ? "" : "primary"}
              onClick={() => show("Allocations")}
            >
              {connected ? "Allocations" : "Allocated cash"}
            </button>
            <small>
              {s.isolation.frozen
                ? "Frozen"
                : s.isolation.lots.reduce((n, l) => n + l.available, 0) +
                  " allocated units"}{" "}
              / {s.isolation.outbox.length} awaiting confirmation
            </small>
          </div>
        )}
        {connected && (s.problems?.length > 0 || s.reviews > 0) && (
          <section className="error" role="alert">
            <b>Cloud sync needs attention. Local checkout is available.</b>
            {s.problems.map((x) => (
              <p key={x.direction}>
                {x.direction} {x.eventId} {x.problem}{" "}
                {x.retryAt
                  ? "Retry " + stamp(x.retryAt)
                  : "Manager retry required."}
              </p>
            ))}
            {s.issue && (
              <p>
                {s.reviews} update(s) awaiting review. {s.issue.detail} ID{" "}
                {s.issue.id}
              </p>
            )}
            {s.role !== "Cashier" && s.reviews > 0 && (
              <button
                disabled={busy}
                onClick={() =>
                  work(async () =>
                    show("Sync review", await api(base + "/sync")),
                  )
                }
              >
                Review updates
              </button>
            )}
            {s.role !== "Cashier" &&
              s.problems?.length > 0 &&
              s.sync !== "Local only" && (
                <button
                  disabled={busy || s.paused}
                  onClick={() => work(() => api(base + "/sync/retry", {}))}
                >
                  Retry sync
                </button>
              )}
          </section>
        )}
        {connected && (live.cache?.stale || cacheFailed) && (
          <p className="error" role="alert">
            Product cache stale. Using the store server for current prices and
            stock.
          </p>
        )}
        {page === "Register" && (
          <div className="register">
            <section>
              <input
                aria-label="Search or scan"
                placeholder="Search products or scan a barcode"
                value={q}
                onChange={(e) => search(e.target.value)}
                onKeyDown={scan}
              />
              <div className="tabs">
                {["All", "Quick"].map((m) => (
                  <button
                    className={m === mode ? "active" : ""}
                    key={m}
                    onClick={() => setMode(m)}
                  >
                    {m} products
                  </button>
                ))}
              </div>
              {chips(["All", "Popular", ...groups])}
              <div className="grid">
                {list.map((p) => (
                  <article className="tile" key={p.id}>
                    <small>
                      {p.group} {p.restricted ? s.settings.age + "+" : ""}
                    </small>
                    <button
                      disabled={
                        connected && p.stock <= (s.reserved?.[p.id] || 0)
                      }
                      onClick={() => add(p)}
                    >
                      <b>{p.name}</b>
                      <strong>{money(p.price)}</strong>
                    </button>
                    <div className="row">
                      <small>
                        {connected
                          ? p.stock - (s.reserved?.[p.id] || 0)
                          : p.stock}{" "}
                        {connected ? "in stock" : "last recorded"}
                      </small>
                      <button
                        aria-label={"Details for " + p.name}
                        onClick={() => show("Product details", p)}
                      >
                        ⓘ
                      </button>
                    </div>
                  </article>
                ))}
              </div>
              {s.totalMatches > 60 && pager}
              {!list.length && <p>No matching products.</p>}
            </section>
            <section className="ticket">
              <h2>Current sale</h2>
              <Input
                label="Sale note"
                maxLength={500}
                value={cart.note ?? ""}
                onChange={(e) => change({ note: e.target.value })}
              />
              {!cart.items.length && <p>Scan a barcode or select a product.</p>}
              {cart.items.map((i) => {
                const p = s.products[i.id],
                  options = p ? packs(p) : [];
                const remove = () =>
                  change({ items: cart.items.filter((x) => x !== i) });
                return (
                  <div className="line" key={JSON.stringify([i.id, i.barcode])}>
                    <b>{p?.name ?? "Product unavailable"}</b>
                    <div className="line-tools">
                      <select
                        aria-label={"Pack for " + p?.name}
                        value={i.barcode ?? ""}
                        disabled={!p}
                        onChange={(e) => selectPack(i, e.target.value)}
                      >
                        {(!i.barcode ||
                          !options.some(
                            (k) => k.units === 1 && k.price === p.price,
                          )) && <option value="">Single</option>}
                        {options
                          .filter(
                            (k) =>
                              i.barcode || k.units !== 1 || k.price !== p.price,
                          )
                          .map((k) => (
                            <option value={k.barcode} key={k.barcode}>
                              {packName(k.units)}
                              {options.filter((x) => x.units === k.units)
                                .length > 1
                                ? " / " + k.barcode
                                : ""}
                            </option>
                          ))}
                      </select>
                      <button
                        aria-label="Decrease quantity"
                        onClick={() =>
                          i.qty === 1
                            ? remove()
                            : change({
                                items: cart.items.map((x) =>
                                  x === i ? { ...x, qty: x.qty - 1 } : x,
                                ),
                              })
                        }
                      >
                        −
                      </button>
                      {i.qty}
                      <button
                        aria-label="Increase quantity"
                        disabled={!p || i.qty >= 9999}
                        onClick={() =>
                          add(
                            p,
                            options.find((k) => k.barcode === i.barcode),
                          )
                        }
                      >
                        +
                      </button>
                      <strong>{money(i.qty * price(p, i))}</strong>
                      <button aria-label="Remove item" onClick={remove}>
                        ×
                      </button>
                    </div>
                  </div>
                );
              })}
              {restricted && (
                <Check
                  label={"Age " + s.settings.age + "+ verified for this sale."}
                  checked={ageChecked}
                  onChange={(e) => setAgeChecked(e.target.checked)}
                />
              )}
              <div className="row">
                <input
                  aria-label="Coupon"
                  placeholder="Coupon code"
                  value={coupon}
                  onChange={(e) => setCoupon(e.target.value)}
                />
                <button
                  onClick={() => {
                    const v = coupon.trim().toUpperCase();
                    if (v && v !== s.settings.coupon && !s.coupons[v]?.active)
                      error("Unknown coupon");
                    else {
                      change({ coupon: v });
                      error("");
                    }
                  }}
                >
                  Apply
                </button>
              </div>
              <div className="row">
                <input
                  aria-label="Reward phone"
                  placeholder="Reward phone"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                />
                <button
                  onClick={() => {
                    const n = phone.replace(/\D/g, "");
                    if (!n || s.customers[n]) {
                      change({ phone: n });
                      error("");
                    } else error("Customer not found");
                  }}
                >
                  Find
                </button>
                <button onClick={() => show("Customer")}>New</button>
              </div>
              {cart.phone && (
                <small>
                  {s.customers[cart.phone]?.name} ·{" "}
                  {s.customers[cart.phone]?.points} points
                </small>
              )}
              <button onClick={() => show("Discount")}>
                Discount {cart.discount ? cart.discount + "%" : ""}
              </button>
              <Check
                label="Tax exempt"
                checked={cart.exempt}
                onChange={(e) => change({ exempt: e.target.checked })}
              />
              {[
                ["Subtotal", subtotal],
                ["Discount", -discount],
                ["Estimated tax", tax],
                ["Total", total],
              ].map(([k, v]) => (
                <div className="row" key={k}>
                  <span>{k}</span>
                  <b>{money(v)}</b>
                </div>
              ))}
              <button
                className="primary"
                disabled={!connected || busy || !cart.items.length}
                onClick={pay}
              >
                Pay {money(total)} · F12
              </button>
              <div className="tools">
                <button
                  disabled={!cart.items.length || !!cart.holdId}
                  onClick={hold}
                >
                  Hold · F2
                </button>
                <button onClick={() => show("Held sales")}>
                  Held ({holds.length})
                </button>
                <button
                  disabled={!cart.items.length}
                  onClick={() => show("Clear ticket")}
                >
                  Clear
                </button>
              </div>
              <button
                disabled={!s.sales.some((x) => x.register === reg)}
                onClick={() =>
                  show(
                    "Receipt",
                    s.sales.filter((x) => x.register === reg).at(-1),
                  )
                }
              >
                Last receipt
              </button>
            </section>
          </div>
        )}
        {page === "Vendors & Purchasing" && (
          <Purchasing
            {...{ base, connected, act, show, refresh }}
            username={identity.username}
          />
        )}
        {page === "Back office" && (
          <>
            <BackOffice {...{ s, act, refresh, show, shift }} />
            <GiftLedger {...{ base, act }} />
          </>
        )}
        {page === "Transactions" && (
          <Journal
            {...{ base, show }}
            type="sales"
            cached={identity.deviceCache && !connected}
          />
        )}
        {page === "Products" && (
          <section>
            <div className="tools">
              <input
                placeholder="Find a product"
                aria-label="Find a product"
                value={q}
                onChange={(e) => search(e.target.value)}
              />
              <select
                aria-label="Sort products"
                value={sort}
                onChange={(e) => setSort(e.target.value)}
              >
                {["name", "stock", "price", "sold"].map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
              <button onClick={() => show("Edit product", {})}>
                Add product
              </button>
              <button
                disabled={!labels.length}
                onClick={() =>
                  show(
                    "Labels",
                    labels.map((id) => s.products[id]),
                  )
                }
              >
                Print labels ({labels.length})
              </button>
            </div>
            <div className="tools">
              <Input
                label="Minimum price"
                type="number"
                min="0"
                value={minPrice}
                onChange={(e) => setMinPrice(e.target.value)}
              />
              <Input
                label="Maximum price"
                type="number"
                min="0"
                value={maxPrice}
                onChange={(e) => setMaxPrice(e.target.value)}
              />
            </div>
            {pager}
            {chips(["All", "Popular", "Low stock", "Hidden", ...groups])}
            <table>
              <thead>
                <tr>
                  {[
                    "Label",
                    "Product",
                    "Group",
                    "Price",
                    "Stock",
                    "Sold",
                    "Actions",
                  ].map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {list.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <input
                        aria-label={"Select " + p.name}
                        type="checkbox"
                        checked={labels.includes(p.id)}
                        onChange={(e) =>
                          setLabels(
                            e.target.checked
                              ? [...labels, p.id]
                              : labels.filter((id) => id !== p.id),
                          )
                        }
                      />
                    </td>
                    <td>
                      {p.name}
                      {p.hidden ? " (hidden)" : ""}
                    </td>
                    <td>{p.group}</td>
                    <td>{money(p.price)}</td>
                    <td>{p.stock}</td>
                    <td>{p.sold}</td>
                    <td>
                      <button onClick={() => show("Edit product", p)}>
                        Edit
                      </button>
                      <button
                        onClick={() =>
                          work(async () =>
                            show(
                              "History",
                              await api(base + "/history/" + p.id),
                            ),
                          )
                        }
                      >
                        History
                      </button>
                      <button onClick={() => show("Adjust stock", p)}>
                        Adjust stock
                      </button>
                      <button onClick={() => show("Labels", [p])}>Label</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}
        {page === "Customers" && (
          <section>
            <div className="tools">
              <input
                placeholder="Search name or phone"
                aria-label="Search customers"
                value={q}
                onChange={(e) => search(e.target.value)}
              />
              <button onClick={() => show("Customer")}>Add customer</button>
              {pager}
            </div>
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Phone</th>
                  <th>Points</th>
                  <th>Purchases</th>
                </tr>
              </thead>
              <tbody>
                {Object.values(s.customers)
                  .filter((c) =>
                    (c.name + c.phone).toLowerCase().includes(q.toLowerCase()),
                  )
                  .map((c) => (
                    <tr key={c.phone}>
                      <td>{c.name}</td>
                      <td>{c.phone}</td>
                      <td>{c.points}</td>
                      <td>
                        <button onClick={() => show("Customer profile", c)}>
                          View
                        </button>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </section>
        )}
        {page === "Paid out" && (
          <section>
            <button
              className="primary"
              disabled={!shift}
              onClick={() => show("Record paid-out")}
            >
              Record paid-out
            </button>
            {!shift && <p>Open a shift to record a cash expense.</p>}
            <table>
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Reason</th>
                  <th>Register</th>
                  <th>Amount</th>
                </tr>
              </thead>
              <tbody>
                {s.payouts
                  .slice()
                  .reverse()
                  .map((p, i) => (
                    <tr key={i}>
                      <td>{stamp(p.time)}</td>
                      <td>{p.reason}</td>
                      <td>{p.register}</td>
                      <td>
                        <button onClick={() => show("Payout receipt", p)}>
                          {money(p.amount)}
                        </button>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </section>
        )}
        {page === "Customize" && (
          <section className="panel">
            <PrinterSettings />
            <h2>Appearance on this device</h2>
            {[
              ["theme", ["auto", "light", "dark"]],
              ["accent", ["teal", "green", "blue", "violet", "amber"]],
            ].map(([key, options]) => (
              <label key={key}>
                {key}
                <select
                  value={appearance[key]}
                  onChange={(e) =>
                    setAppearance({ ...appearance, [key]: e.target.value })
                  }
                >
                  {options.map((o) => (
                    <option key={o}>{o}</option>
                  ))}
                </select>
              </label>
            ))}
            <Input
              label={"Text size · " + appearance.size + "%"}
              type="range"
              min="85"
              max="125"
              step="5"
              value={appearance.size}
              onChange={(e) =>
                setAppearance({ ...appearance, size: +e.target.value })
              }
            />
            <Check
              label="Compact cards"
              checked={appearance.compact}
              onChange={(e) =>
                setAppearance({ ...appearance, compact: e.target.checked })
              }
            />
            {s.admin && (
              <button
                onClick={() => show("Store settings", s.settings.version)}
              >
                Store settings
              </button>
            )}
          </section>
        )}
        {page === "Admin" &&
          (s.admin ? (
            <section>
              <div className="tools">
                <button
                  onClick={() => show("Store settings", s.settings.version)}
                >
                  Store settings
                </button>
                <button onClick={() => work(logout)}>Sign out</button>
              </div>
              <div className="stats">
                <article>
                  <small>Gross sales</small>
                  <h2>{money(s.revenue)}</h2>
                </article>
                <article>
                  <small>Receipts</small>
                  <h2>{s.saleCount}</h2>
                </article>
                <article>
                  <small>Customers</small>
                  <h2>{s.customerCount}</h2>
                </article>
              </div>
              <Staff />
              <RegisterSettings base={base} />
              <h2>Closed shifts</h2>
              {s.closes
                .slice()
                .reverse()
                .map((x) => (
                  <p key={x.id}>
                    {stamp(x.closed)} · {x.register} · Expected{" "}
                    {money(x.expected)} · Counted {money(x.counted)} · Variance{" "}
                    {money(x.counted - x.expected)}
                  </p>
                ))}
              <Journal {...{ base, show }} type="audit" />
            </section>
          ) : (
            <form
              className="panel"
              onSubmit={submit((b) => api("/api/admin", b))}
            >
              <h2>Administrator sign-in</h2>
              {field("password", "Password", "", "password")}
              {field("code", "Authenticator code", "", "text", {
                pattern: "[0-9]{6}",
              })}
              {submitButton("Sign in")}
            </form>
          ))}
      </main>
      {modal && (
        <Sheet key={modal} title={modal} close={close}>
          {outage || errBox}
          {modal === "Clear ticket" && (
            <>
              <p>Remove all items from this ticket?</p>
              <button
                onClick={() => {
                  reset();
                  open("");
                }}
              >
                Clear ticket
              </button>
              <button onClick={close}>Keep ticket</button>
            </>
          )}
          {modal === "Customer" && (
            <form onSubmit={submit(customerForm)}>
              {field("name", "Name", detail?.name ?? "")}
              {field(
                "phone",
                "Reward phone",
                detail?.phone ?? (page === "Register" ? phone : ""),
                "tel",
                { readOnly: !!detail?.phone },
              )}
              {["email", "birthday", "address"].map((k) => (
                <Input
                  key={k}
                  label={k}
                  name={k}
                  type={
                    k === "birthday" ? "date" : k === "email" ? "email" : "text"
                  }
                  defaultValue={detail?.[k]}
                />
              ))}
              <Check
                label="Marketing consent"
                name="consent"
                defaultChecked={detail?.consent}
              />
              {submitButton("Save customer")}
            </form>
          )}
          {modal === "Sync review" && (
            <>
              <p>
                These updates were set aside. Keeping the local version closes
                the review and leaves the original approval in the audit
                history.
              </p>
              {detail.reviewQueue.map((review) => {
                const update = JSON.parse(review.body);
                return (
                  <fieldset key={review.id}>
                    <legend>
                      {review.kind} / {update.approvedBy}
                    </legend>
                    <p>{review.detail}</p>
                    <small>{review.id}</small>
                    <pre
                      style={{
                        whiteSpace: "pre-wrap",
                        overflowWrap: "anywhere",
                      }}
                    >
                      {JSON.stringify(update.patch, null, 2)}
                    </pre>
                    {s.admin && (
                      <button
                        disabled={busy}
                        onClick={() =>
                          work(async () => {
                            await api(
                              base + "/sync/reviews/" + review.id + "/resolve",
                              { action: "keep-local" },
                            );
                            open("");
                          })
                        }
                      >
                        Keep local version
                      </button>
                    )}
                  </fieldset>
                );
              })}
            </>
          )}
          {modal === "Allocations" && (
            <Allocations {...{ base, s, connected, show }} />
          )}
          {modal === "Payment" && (
            <Checkout
              {...{ base, cart, shift, busy }}
              settings={s.settings}
              role={s.role}
              connected={connected}
              ageChecked={ageChecked}
              onSale={({ pin, ...payment }) =>
                sendSale(
                  {
                    id: crypto.randomUUID(),
                    user: identity.username,
                    signature: JSON.stringify({ ...cart, ...payment }),
                  },
                  pin,
                )
              }
            />
          )}
          {modal === "Receipt" && (
            <>
              <Receipt sale={detail} />
              <button disabled={busy} onClick={() => work(printDocument)}>
                Print receipt
              </button>
              {s.role !== "Cashier" &&
                shift &&
                detail.shift === shift.id &&
                !detail.phone &&
                detail.total > 0 &&
                (detail.payments?.length
                  ? detail.payments.every((p) => p.method === "Cash")
                  : detail.method === "Cash") &&
                (s.refunded?.includes(detail.id) ? (
                  <p>Refunded</p>
                ) : (
                  <form
                    onSubmit={submit(async (b) => {
                      const refund = await act("refund", {
                        saleId: detail.id,
                        reason: b.reason,
                      });
                      show("Cash refund", refund);
                    })}
                  >
                    <p>
                      Return all items to stock and record a full cash payout.
                    </p>
                    <input
                      name="reason"
                      aria-label="Refund reason"
                      placeholder="Refund reason"
                      required
                      maxLength={100}
                    />
                    {submitButton("Refund " + money(detail.total))}
                  </form>
                ))}
            </>
          )}
          {modal === "Cash refund" && (
            <>
              <h2>Return {money(detail.amount)} in cash</h2>
              <p>Refund recorded and items restocked.</p>
            </>
          )}
          {modal === "Product details" && (
            <>
              <h3>{detail.name}</h3>
              <p>
                {detail.group} · {detail.stock} units{" "}
                {connected ? "available" : "last recorded"}
              </p>
              {packs(detail).map((pack) => (
                <button
                  className="record"
                  key={pack.barcode}
                  disabled={connected && detail.stock < pack.units}
                  onClick={() => {
                    add(detail, pack);
                    open("");
                  }}
                >
                  Add {pack.units} units / {pack.barcode} / {money(pack.price)}
                </button>
              ))}
            </>
          )}
          {modal === "Discount" && (
            <form
              onSubmit={submit((b) => {
                change({
                  discount: +b.percent,
                  fixedDiscount: cents(b.fixed || 0),
                  coupon: "",
                });
                setCoupon("");
                open("");
              })}
            >
              {field("percent", "Percentage", cart.discount, "number", {
                min: 0,
                max: 100,
              })}
              {field(
                "fixed",
                "Fixed discount ($, overrides percentage)",
                (cart.fixedDiscount ?? 0) / 100,
                "number",
                { min: 0, step: ".01" },
              )}
              {submitButton("Apply discount")}
            </form>
          )}
          {modal === "Held sales" && (
            <>
              {!holds.length && <p>No held sales for this register.</p>}
              {holds.map((h) => (
                <div className="row" key={h.id}>
                  <span>
                    {stamp(h.time)} · {h.items.reduce((a, i) => a + i.qty, 0)}{" "}
                    units
                  </span>
                  <button
                    disabled={cart.items.length > 0}
                    onClick={() => {
                      setCart({ ...empty(), ...h, holdId: h.id });
                      setPhone(h.phone);
                      setCoupon(h.coupon);
                      open("");
                    }}
                  >
                    Resume
                  </button>
                  <button
                    disabled={cart.holdId === h.id}
                    onClick={() => work(() => act("discard", { id: h.id }))}
                  >
                    Remove
                  </button>
                </div>
              ))}
              {cart.items.length > 0 && (
                <p>Hold or clear your current ticket to resume another.</p>
              )}
            </>
          )}
          {modal === "Shift" && (
            <form
              onSubmit={submit(async (b) => {
                const value = cents(b.cash);
                const d = await act(
                  shift ? "close" : "open",
                  shift ? { counted: value } : { opening: value },
                );
                if (shift) show("Shift reconciliation", d);
                else open("");
              })}
            >
              {field(
                "cash",
                shift ? "Counted drawer cash ($)" : "Opening float ($)",
                "0.00",
                "number",
                { min: 0, step: ".01" },
              )}
              {submitButton(shift ? "Close shift" : "Open shift")}
            </form>
          )}
          {modal === "Payout receipt" && (
            <>
              <article className="print">
                <h3>Cash paid out</h3>
                <p>
                  {stamp(detail.time)} / {detail.employee}
                </p>
                <p>
                  {detail.reason} / {money(detail.amount)}
                </p>
              </article>
              <button onClick={() => work(printDocument)}>Print payout</button>
            </>
          )}
          {modal === "Shift reconciliation" && (
            <>
              <p>
                Expected {money(detail.expected)} · Counted{" "}
                {money(detail.counted)} · Variance{" "}
                {money(detail.counted - detail.expected)}
              </p>
              <button onClick={() => work(printDocument)}>
                Print reconciliation
              </button>
            </>
          )}
          {modal === "Record paid-out" && (
            <form
              onSubmit={submit(async (b) => {
                const payout = await act("payout", {
                  amount: cents(b.amount),
                  reason: b.reason,
                });
                show("Payout receipt", payout);
              })}
            >
              {field("amount", "Amount ($)", "", "number", {
                min: ".01",
                step: ".01",
              })}
              {field("reason", "Reason", "")}
              {submitButton("Record expense")}
            </form>
          )}
          {modal === "Edit product" && (
            <form
              onSubmit={submit(async (b) => {
                await act("product", {
                  ...b,
                  taxRate:
                    b.taxRate === "" ? null : Math.round(+b.taxRate * 1000),
                  id: detail.id,
                  previousStock: detail.stock,
                  previousVersion: detail.version,
                  reorder: +b.reorder,
                  packs: JSON.parse(b.packs),
                  stock: +b.stock,
                  price: cents(b.price),
                  restricted: !!b.restricted,
                  quick: !!b.quick,
                  hidden: !!b.hidden,
                });
                open("");
              })}
            >
              {detail.id && (
                <small>
                  Product {detail.id} / version {detail.version}
                </small>
              )}
              {field("name", "Product name", detail.name)}
              {["brand", "flavour", "size", "container"].map((key) => (
                <Input
                  key={key}
                  label={key}
                  name={key}
                  defaultValue={detail[key]}
                />
              ))}
              <label>
                Supplier
                <select name="vendor" defaultValue={detail.vendor ?? ""}>
                  <option value="">Unassigned</option>
                  {Object.values(s.vendors || {}).map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                    </option>
                  ))}
                </select>
              </label>
              {field(
                "taxRate",
                "Product tax override (%)",
                detail.taxRate != null ? detail.taxRate / 1000 : "",
                "number",
                { required: false, min: 0, max: 100, step: ".001" },
              )}
              {field(
                "reorder",
                "Reorder level",
                detail.reorder ?? 12,
                "number",
                { min: 0 },
              )}
              {field("group", "Category", detail.group || "", "text", {
                list: "categories",
              })}
              <datalist id="categories">
                {groups.map((g) => (
                  <option key={g}>{g}</option>
                ))}
              </datalist>
              <PackEditor product={detail} />
              {field(
                "price",
                "Unit price ($)",
                detail.price ? detail.price / 100 : "",
                "number",
                { min: ".01", step: ".01" },
              )}
              {field("stock", "Units on hand", detail.stock ?? 0, "number", {
                min: 0,
              })}
              <Check
                label={"Age restricted (" + s.settings.age + "+)"}
                name="restricted"
                defaultChecked={detail.restricted ?? true}
              />
              <Check
                label="Quick product"
                name="quick"
                defaultChecked={detail.quick}
              />
              <Check
                label="Hidden"
                name="hidden"
                defaultChecked={detail.hidden}
              />
              {submitButton("Save product")}
            </form>
          )}
          {modal === "Adjust stock" && (
            <form
              onSubmit={submit(async (b) => {
                await act("stock", {
                  id: detail.id,
                  reason: b.reason,
                  delta: +b.delta,
                });
                open("");
              })}
            >
              <p>
                {detail.name} / {detail.stock} units
              </p>
              <label>
                Movement
                <select name="reason">
                  {[
                    "Delivery",
                    "Breakage",
                    "Count correction",
                    "Adjustment",
                  ].map((r) => (
                    <option key={r}>{r}</option>
                  ))}
                </select>
              </label>
              {field("delta", "Signed unit change", 0, "number")}
              {submitButton("Save movement")}
            </form>
          )}
          {modal === "History" && (
            <>
              {!detail.length && <p>No changes since opening inventory.</p>}
              {detail.map((x, i) => (
                <p key={i}>
                  {stamp(x.time)} · {x.action} · {x.detail}
                </p>
              ))}
            </>
          )}
          {modal === "Labels" && (
            <LabelSheet products={detail} {...{ close, work, busy }} />
          )}
          {modal === "Customer profile" && (
            <CustomerProfile
              {...{ base, s, act, refresh, show }}
              customer={detail}
            />
          )}
          {modal === "Customer purchases" && (
            <>
              {!detail.length && <p>No purchases recorded.</p>}
              {detail.map((x) => (
                <button
                  key={x.id}
                  className="record"
                  onClick={() => show("Receipt", x)}
                >
                  {stamp(x.time)} · {money(x.total)}
                </button>
              ))}
            </>
          )}
          {modal === "Store settings" && (
            <form
              onSubmit={submit(async (b) => {
                await act("settings", {
                  ...b,
                  previousVersion: detail,
                  quickCash: b.quickCash.split(",").map(cents),
                  tax: Math.round(+b.tax * 1000),
                  age: +b.age,
                  tiers: s.settings.tiers.map((t, i) => ({
                    ...t,
                    threshold: cents(b["threshold" + i]),
                    multiplier: +b["multiplier" + i],
                  })),
                  approvalLimit: +b.approvalLimit,
                  minimum: cents(b.minimum),
                  couponPercent: +b.couponPercent,
                  rewardEvery: cents(b.rewardEvery),
                });
                open("");
              })}
            >
              <small>Settings version {detail}</small>
              {field(
                "startHour",
                "Restricted sales from (store time)",
                s.settings.startHour,
                "time",
              )}
              {field(
                "endHour",
                "Until (same time allows all day)",
                s.settings.endHour,
                "time",
              )}
              {field(
                "quickCash",
                "Quick cash amounts ($, comma separated)",
                s.settings.quickCash.map((n) => n / 100).join(", "),
              )}
              {field("tax", "Sales tax (%)", s.settings.tax / 1000, "number", {
                min: 0,
                max: 100,
                step: ".001",
              })}
              {field(
                "timezone",
                "Store timezone",
                s.settings.timezone ?? "America/New_York",
              )}
              {field(
                "approvalLimit",
                "Manager approval above (%)",
                s.settings.approvalLimit ?? 15,
                "number",
                { min: 0, max: 100 },
              )}
              {field(
                "expiry",
                "Coupon expires",
                s.settings.expiry ?? "",
                "date",
                { required: false },
              )}
              {field(
                "minimum",
                "Coupon minimum purchase ($)",
                (s.settings.minimum ?? 0) / 100,
                "number",
                { min: 0, step: ".01" },
              )}
              {field("coupon", "Coupon code", s.settings.coupon)}
              {field(
                "couponPercent",
                "Coupon discount (%)",
                s.settings.couponPercent,
                "number",
                { min: 0, max: 100 },
              )}
              {field(
                "rewardEvery",
                "Dollars spent per reward point",
                s.settings.rewardEvery / 100,
                "number",
                { min: ".01", step: ".01" },
              )}
              {s.settings.tiers.map((t, i) => (
                <fieldset key={t.name}>
                  <legend>{t.name}</legend>
                  {field(
                    "threshold" + i,
                    "Lifetime spending threshold ($)",
                    t.threshold / 100,
                    "number",
                    { min: 0, step: ".01" },
                  )}
                  {field(
                    "multiplier" + i,
                    "Points multiplier",
                    t.multiplier,
                    "number",
                    { min: 1, max: 100 },
                  )}
                </fieldset>
              ))}
              {field("age", "Minimum age", s.settings.age, "number", {
                min: 1,
                max: 120,
              })}
              {field(
                "header",
                "Store name / receipt header",
                s.settings.header,
              )}
              {field("receipt", "Receipt footer", s.settings.receipt)}
              {submitButton("Save settings")}
            </form>
          )}
        </Sheet>
      )}
    </>
  );
}
createRoot(document.getElementById("root")).render(<App />);
