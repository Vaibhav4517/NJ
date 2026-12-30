const { randomUUID } = require("node:crypto");
const { packs, validatePacks, settle, operation } = require("./operations.cjs");
const fail = (message) => {
  throw new Error(message);
};
function integer(value, min, max, label) {
  if (!Number.isSafeInteger(value) || value < min || value > max)
    fail("Invalid " + label);
  return value;
}
function field(value, label, limit = 100) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > limit)
    fail("Invalid " + label);
  return value.trim();
}
function initial() {
  return {
    coupons: {},
    rewards: {},
    products: {},
    gifts: {},
    vendorLedger: [],
    purchases: {},
    supplies: {},
    returned: {},
    unbilledReturns: {},
    invoiced: {},
    bills: {},
    vendors: {},
    cardRefs: new Set(),
    customers: {},
    shifts: {},
    holds: {},
    sales: [],
    payouts: [],
    closes: [],
    settings: {
      version: 0,
      header: "Cellar Counter",
      age: 21,
      tax: 6625,
      approvalLimit: 15,
      tiers: [
        { name: "Member", threshold: 0, multiplier: 1 },
        { name: "Silver", threshold: 50000, multiplier: 2 },
        { name: "Gold", threshold: 150000, multiplier: 3 },
      ],
      timezone: "America/New_York",
      startHour: "00:00",
      endHour: "00:00",
      quickCash: [1000, 2000, 5000, 10000],
      coupon: "SAVE10",
      couponPercent: 10,
      rewardEvery: 100,
      receipt: "Thank you for shopping with us.",
    },
  };
}
function seed() {
  const catalog = [
    ["Bourbon 750 ml", "Whiskey", 2999, 48],
    ["Rye whiskey 750 ml", "Whiskey", 2799, 30],
    ["Vodka 1 L", "Vodka", 2399, 60],
    ["Vodka 750 ml", "Vodka", 1899, 40],
    ["Red wine 750 ml", "Wine", 1399, 72],
    ["White wine 750 ml", "Wine", 1299, 60],
    ["Lager 12 oz can", "Beer", 200, 200],
    ["IPA 12 oz can", "Beer", 250, 150],
    ["Hemp seltzer 12 oz", "Hemp drinks", 499, 40],
    ["Lime hemp seltzer 12 oz", "Hemp drinks", 499, 30],
    ["Tonic 1 L", "Mixers", 299, 50],
    ["Ginger beer 1 L", "Mixers", 319, 12],
    ["Blanco tequila 750 ml", "Tequila", 2899, 36],
    ["Spiced rum 1 L", "Rum", 2299, 28],
  ];
  return catalog.map(([name, group, price, stock], i) => ({
    id: "P" + (i + 1),
    name,
    group,
    price,
    stock,
    sold: 0,
    code: "0" + (i + 1),
    restricted: group !== "Mixers",
    quick: i % 3 === 0,
    hidden: false,
  }));
}
function quote(s, b, now = new Date().toISOString()) {
  if (!Array.isArray(b.items) || !b.items.length || b.items.length > 150)
    fail("Add items to the ticket");
  if (b.exempt !== undefined && typeof b.exempt !== "boolean")
    fail("Invalid tax exemption");
  const seen = new Set(),
    required = new Map();
  const items = b.items.map((line) => {
    if (
      !line ||
      typeof line.id !== "string" ||
      (line.barcode != null &&
        (typeof line.barcode !== "string" || !line.barcode))
    )
      fail("Invalid item or barcode");
    const p = s.products[line.id];
    const key = JSON.stringify([line.id, line.barcode ?? null]);
    if (!Object.hasOwn(s.products, line.id) || p.hidden || seen.has(key))
      fail("Product unavailable or repeated");
    seen.add(key);
    const qty = integer(line.qty, 1, 9999, "quantity");
    const pack = line.barcode
      ? packs(p).find((k) => k.barcode === line.barcode)
      : null;
    if (line.barcode && !pack) fail("Pack unavailable");
    const units = qty * (pack?.units ?? 1);
    required.set(p.id, (required.get(p.id) || 0) + units);
    if (required.get(p.id) > p.stock) fail("Insufficient stock for " + p.name);
    return {
      id: p.id,
      name: p.name,
      price: pack?.price ?? p.price,
      units,
      barcode: pack?.barcode ?? null,
      rate: p.taxRate ?? s.settings.tax,
      qty,
      restricted: p.restricted,
    };
  });
  const subtotal = items.reduce((sum, i) => sum + i.qty * i.price, 0);
  if (b.coupon && (typeof b.coupon !== "string" || !b.coupon.trim()))
    fail("Invalid coupon");
  if (b.phone && (typeof b.phone !== "string" || !/^\d{7,15}$/.test(b.phone)))
    fail("Invalid customer phone");
  const code = b.coupon?.trim().toUpperCase();
  const coupon =
    code === s.settings.coupon
      ? {
          percent: s.settings.couponPercent,
          minimum: s.settings.minimum,
          expiry: s.settings.expiry,
          active: true,
        }
      : s.coupons[code];
  if (code && (!coupon?.active || (coupon.memberOnly && !s.customers[b.phone])))
    fail("Unknown or ineligible coupon");
  if (
    code &&
    ((coupon.expiry && coupon.expiry < now.slice(0, 10)) ||
      subtotal < (coupon.minimum ?? 0))
  )
    fail("Coupon expired or minimum spend unmet");
  const percent = b.coupon
    ? coupon.percent
    : integer(b.discount ?? 0, 0, 100, "discount");
  const discount =
    !b.coupon && b.fixedDiscount
      ? integer(b.fixedDiscount, 0, subtotal, "fixed discount")
      : Math.round((subtotal * percent) / 100);
  integer(subtotal, 0, 1000000000, "ticket subtotal");
  let cumulative = 0,
    allocated = 0,
    numerator = 0,
    tax = 0;
  for (const item of items) {
    const value = item.qty * item.price;
    cumulative += value;
    const share = Number(
      (BigInt(cumulative) * BigInt(discount) +
        BigInt(Math.floor(subtotal / 2))) /
        BigInt(subtotal || 1),
    );
    item.discount = share - allocated;
    allocated = share;
    numerator += b.exempt ? 0 : (value - item.discount) * item.rate;
    const next = Math.round(numerator / 100000);
    item.tax = next - tax;
    tax = next;
  }
  return { items, subtotal, discount, tax, total: subtotal - discount + tax };
}
function decide(s, k, b, r, now) {
  const shift = s.shifts[r];
  switch (k) {
    case "product": {
      const old =
        b.id && Object.hasOwn(s.products, b.id) ? s.products[b.id] : null;
      if (b.id && !old) fail("Unknown product");
      if (
        old &&
        b.previousVersion !== undefined &&
        b.previousVersion !== (old.version ?? 1)
      )
        throw Object.assign(
          Error("Product changed. Reopen the product before saving."),
          { status: 409 },
        );
      if (b.vendor && !Object.hasOwn(s.vendors, b.vendor))
        fail("Unknown vendor");
      const code = field(b.code, "barcode suffix", 16);
      if (
        !/^\d+$/.test(code) ||
        Object.values(s.products).some((p) => p.code === code && p.id !== b.id)
      )
        fail("Use a unique numeric barcode suffix");
      if (old && b.previousStock !== undefined && b.previousStock !== old.stock)
        fail("Stock changed. Reopen the product before saving.");
      return {
        id: old?.id ?? randomUUID(),
        version: old ? (old.version ?? 1) + 1 : 1,
        name: field(b.name, "product name"),
        group: field(b.group, "group"),
        price: integer(b.price, 1, 1000000, "price"),
        stock: integer(b.stock, 0, 1000000, "stock"),
        code,
        packs: validatePacks(
          s,
          { id: old?.id, price: b.price },
          b.packs ?? packs({ code, price: b.price }),
        ),
        brand: String(b.brand || ""),
        flavour: String(b.flavour || ""),
        size: String(b.size || ""),
        container: String(b.container || ""),
        taxRate:
          b.taxRate == null
            ? null
            : integer(b.taxRate, 0, 100000, "product tax rate"),
        vendor: b.vendor || null,
        reorder: integer(b.reorder ?? 12, 0, 100000, "reorder level"),
        sold: old?.sold ?? 0,
        restricted: !!b.restricted,
        hidden: !!b.hidden,
        quick: !!b.quick,
      };
    }
    case "customer": {
      const phone = field(b.phone, "phone").replace(/[ ()+-]/g, "");
      if (!/^\d{7,15}$/.test(phone)) fail("Enter a valid phone number");
      if (s.customers[phone] && !b.edit) fail("Phone already registered");
      return {
        phone,
        name: field(b.name, "customer name"),
        email: String(b.email || ""),
        birthday: String(b.birthday || ""),
        address: String(b.address || ""),
        consent: b.consent === true,
        points: s.customers[phone]?.points ?? 0,
      };
    }
    case "open":
      if (shift) fail("Shift already open");
      return {
        id: randomUUID(),
        opening: integer(b.opening, 0, 10000000, "opening float"),
        time: now,
      };
    case "close": {
      if (!shift) fail("Open a shift first");
      const cash = s.sales
        .filter((x) => x.shift === shift.id)
        .reduce(
          (v, x) =>
            v +
            (x.payments
              ? x.payments
                  .filter((p) => p.method === "Cash")
                  .reduce((n, p) => n + p.amount, 0)
              : x.method === "Cash"
                ? x.total
                : 0),
          0,
        );
      const paid = s.payouts
        .filter((x) => x.shift === shift.id)
        .reduce((v, x) => v + x.amount, 0);
      return {
        ...shift,
        closed: now,
        expected: shift.opening + cash - paid,
        counted: integer(b.counted, 0, 1000000000, "drawer count"),
      };
    }
    case "refund": {
      const sale = s.sales.find((x) => x.id === b.saleId);
      if (!shift || !sale || sale.shift !== shift.id || sale.register !== r)
        fail("Select a receipt from the current shift");
      if (s.payouts.some((p) => p.saleId === sale.id))
        fail("Receipt already refunded");
      if (
        !sale.total ||
        sale.phone ||
        !(sale.payments?.length
          ? sale.payments.every((p) => p.method === "Cash")
          : sale.method === "Cash")
      )
        fail("Only cash receipts without a loyalty account can be refunded");
      const reason = field(b.reason, "return reason", 100);
      return {
        saleId: sale.id,
        amount: sale.total,
        reason: "Refund: " + reason,
        shift: shift.id,
        time: now,
        items: sale.items.map((i) => ({ id: i.id, units: i.units ?? i.qty })),
      };
    }
    case "payout":
      if (
        b.bill &&
        (!Object.hasOwn(s.bills, b.bill) ||
          b.amount > s.bills[b.bill].balance - (s.bills[b.bill].pending || 0))
      )
        fail("Payment exceeds outstanding invoice");
      if (!shift) fail("Open a shift first");
      return {
        shift: shift.id,
        bill: b.bill || null,
        employee: b.employee || null,
        amount: integer(b.amount, 1, 10000000, "amount"),
        reason: field(b.reason, "reason"),
        time: now,
      };
    case "hold":
      quote(s, b);
      return {
        id: randomUUID(),
        register: r,
        items: b.items,
        phone: b.phone || "",
        coupon: b.coupon || "",
        discount: b.discount || 0,
        fixedDiscount: b.fixedDiscount || 0,
        note: String(b.note || "").slice(0, 500),
        exempt: !!b.exempt,
        time: now,
      };
    case "discard":
      if (s.holds[b.id]?.register !== r) fail("Unknown held sale");
      return { id: b.id };
    case "sale": {
      if (!shift) fail("Open a shift before checkout");
      const q = quote(s, b, now);
      const localTime = new Intl.DateTimeFormat("en-GB", {
        timeZone: s.settings.timezone || "America/New_York",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).format(new Date(now));
      const { startHour: start, endHour: end } = s.settings;
      if (q.items.some((i) => i.restricted) && start !== end) {
        const allowed =
          start < end
            ? localTime >= start && localTime < end
            : localTime >= start || localTime < end;
        if (!allowed)
          fail("Restricted sales are outside configured selling hours");
      }
      if (q.items.some((i) => i.restricted) && b.ageVerified !== true)
        fail("Verify age before completing this sale");
      if (b.expectedTotal !== undefined && b.expectedTotal !== q.total)
        fail("Price changed. Reopen payment to review the new total.");
      const payment = settle(s, b, q.total, now);
      if (
        !b.coupon &&
        q.discount * 100 > q.subtotal * (s.settings.approvalLimit ?? 15) &&
        !b.approvedBy
      )
        fail("Manager approval required");
      if (b.phone && !s.customers[b.phone])
        fail("Register this customer first");
      if (b.holdId && s.holds[b.holdId]?.register !== r)
        fail("Held sale already removed");
      const customer = b.phone && s.customers[b.phone];
      const tiers = s.settings.tiers ?? initial().settings.tiers;
      const tier = tiers
        .filter((t) => t.threshold <= (customer?.spent ?? 0) + q.total)
        .at(-1);
      return {
        tier: customer ? tier.name : null,
        ...q,
        id: randomUUID(),
        time: now,
        register: r,
        shift: shift.id,
        ...payment,
        employee: b.employee ?? null,
        approvedBy: b.approvedBy ?? null,
        note: String(b.note || "").slice(0, 500),
        phone: b.phone || "",
        points: b.phone
          ? Math.floor((q.total * tier.multiplier) / s.settings.rewardEvery)
          : 0,
        ageVerified: b.ageVerified === true,
        exempt: !!b.exempt,
        holdId: b.holdId || null,
        header: s.settings.header,
        age: s.settings.age,
        footer: s.settings.receipt,
      };
    }
    case "settings":
      if (
        b.previousVersion !== undefined &&
        b.previousVersion !== s.settings.version
      )
        throw Object.assign(
          Error("Settings changed. Reopen settings before saving."),
          { status: 409 },
        );
      if (
        ![b.startHour, b.endHour].every((h) =>
          /^([01]\d|2[0-3]):[0-5]\d$/.test(h),
        )
      )
        fail("Invalid selling hours");
      if (
        !Array.isArray(b.quickCash) ||
        !b.quickCash.length ||
        b.quickCash.length > 6
      )
        fail("Choose one to six cash amounts");
      return {
        header: field(b.header ?? "Cellar Counter", "receipt header", 150),
        age: integer(b.age ?? 21, 1, 120, "minimum age"),
        tiers: (b.tiers ?? s.settings.tiers).map((t, i, all) => {
          if (
            all.length !== 3 ||
            t.name !== ["Member", "Silver", "Gold"][i] ||
            (!i && t.threshold !== 0) ||
            (i && t.threshold <= all[i - 1].threshold)
          )
            fail("Invalid membership thresholds");
          return {
            name: t.name,
            threshold: integer(t.threshold, 0, 100000000, "tier threshold"),
            multiplier: integer(t.multiplier, 1, 100, "points multiplier"),
          };
        }),
        expiry: b.expiry || null,
        minimum: integer(b.minimum ?? 0, 0, 100000000, "coupon minimum"),
        approvalLimit: integer(
          b.approvalLimit ?? 15,
          0,
          100,
          "approval threshold",
        ),
        timezone: new Intl.DateTimeFormat("en", {
          timeZone: b.timezone || "America/New_York",
        }).resolvedOptions().timeZone,
        startHour: b.startHour,
        endHour: b.endHour,
        quickCash: b.quickCash.map((n) =>
          integer(n, 1, 10000000, "quick cash amount"),
        ),
        tax: integer(b.tax, 0, 100000, "tax rate"),
        coupon: field(b.coupon, "coupon", 20).toUpperCase(),
        couponPercent: integer(b.couponPercent, 0, 100, "coupon discount"),
        rewardEvery: integer(b.rewardEvery, 1, 100000, "reward threshold"),
        receipt: field(b.receipt, "receipt footer", 200),
      };
    default:
      return operation(s, k, b, r, now);
  }
}
function apply(s, k, d, r) {
  function ledger(vendor, type, ref, delta, notes = "") {
    s.vendorLedger.push({
      vendor,
      type,
      ref,
      delta,
      time: d.opening?.due || d.time || d.created || d.due,
      amount: d.docs?.[0]?.amount ?? Math.abs(delta),
      employee: d.employee,
      notes,
    });
  }
  if (k === "vendor" && d.opening)
    ledger(d.id, "Opening", d.code, d.opening.amount, d.opening.due);
  if (k === "bill") ledger(d.vendor, "Invoice", d.invoice, d.amount);
  if (k === "payout" && d.bill)
    ledger(
      s.bills[d.bill].vendor,
      "Cash",
      s.bills[d.bill].invoice,
      -d.amount,
      d.reason,
    );
  if (
    k === "purchase" &&
    [
      "voidBill",
      "invoice",
      "pay",
      "reverse",
      "check",
      "return",
      "credit",
    ].includes(d.op)
  ) {
    const a = d.docs[0];
    ledger(
      d.vendor,
      a.kind + " " + a.status,
      a.number,
      d.bills.reduce(
        (t, b) => t + b.balance - (s.bills[b.id]?.balance || 0),
        0,
      ),
      d.notes || a.reason || a.reference,
    );
  }
  switch (k) {
    case "coupon":
      s.coupons[d.code] = d;
      break;
    case "reward":
      s.rewards[d.id] = d;
      break;
    case "points":
    case "redeem":
      s.customers[d.phone].points += d.delta;
      break;
    case "vendor":
      s.vendors[d.id] = d;
      if (d.opening) s.bills[d.opening.id] = d.opening;
      break;
    case "purchase":
      for (const doc of d.docs) {
        s.purchases[doc.id] = doc;
        if (doc.kind === "INV" && doc.status !== "Draft")
          for (const line of doc.lines) {
            const key = line.receipt + "/" + line.index;
            s.invoiced[key] =
              (s.invoiced[key] || 0) +
              (doc.status === "Voided" ? -1 : 1) * line.allowed;
          }
        if (doc.kind === "RET" && d.op === "return") {
          const key = doc.receipt + "/" + doc.index;
          s.returned[key] = (s.returned[key] || 0) + doc.qty;
          if (!doc.bill)
            s.unbilledReturns[key] = (s.unbilledReturns[key] || 0) + doc.qty;
        }
      }
      for (const l of d.links)
        s.supplies[JSON.stringify([l.vendor, l.product, l.barcode])] = l;
      for (const b of d.bills) s.bills[b.id] = b;
      for (const m of d.moves) s.products[m.product].stock += m.delta;
      if (d.cash) s.payouts.push({ ...d.cash, register: r });
      break;
    case "bill":
      s.bills[d.id] = d;
      break;
    case "giftStatus":
      s.gifts[d.code].disabled = d.disabled;
      break;
    case "giftIssue":
      s.gifts[d.code] = d;
      break;
    case "stock":
      s.products[d.id].stock += d.delta;
      break;
    case "seed":
      for (const p of d) s.products[p.id] = { ...p, version: 1 };
      break;
    case "product":
      s.products[d.id] = {
        ...d,
        version: (s.products[d.id]?.version ?? 0) + 1,
      };
      break;
    case "customer":
      s.customers[d.phone] = { ...s.customers[d.phone], ...d };
      break;
    case "open":
      s.shifts[r] = d;
      break;
    case "close":
      s.closes.push({ ...d, register: r });
      delete s.shifts[r];
      break;
    case "refund":
      for (const line of d.items) {
        s.products[line.id].stock += line.units;
        s.products[line.id].sold -= line.units;
      }
      s.payouts.push({ ...d, register: r });
      break;
    case "payout":
      if (d.bill) s.bills[d.bill].balance -= d.amount;
      s.payouts.push({ ...d, register: r });
      break;
    case "hold":
      s.holds[d.id] = d;
      break;
    case "discard":
      delete s.holds[d.id];
      break;
    case "settings":
      s.settings = {
        ...s.settings,
        ...d,
        version: (s.settings.version ?? 0) + 1,
      };
      break;
    case "sale":
      for (const payment of d.payments ?? []) {
        if (payment.method === "Gift")
          s.gifts[payment.code].balance -= payment.amount;
        if (payment.method === "Card") s.cardRefs.add(payment.reference);
      }
      for (const i of d.items) {
        s.products[i.id].stock -= i.units ?? i.qty;
        s.products[i.id].sold += i.units ?? i.qty;
      }
      if (d.phone) {
        const c = s.customers[d.phone];
        c.points += d.points;
        c.spent = (c.spent ?? 0) + d.total;
        c.visits = (c.visits ?? 0) + 1;
        c.tier = d.tier ?? "Member";
      }
      if (d.holdId) delete s.holds[d.holdId];
      s.sales.push(d);
      break;
  }
  return s;
}
module.exports = { initial, seed, decide, apply, quote };
