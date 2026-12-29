const { randomUUID } = require("node:crypto");
function amount(value, min = 0, max = 1000000000) {
  if (!Number.isSafeInteger(value) || value < min || value > max)
    throw Error("Invalid amount or quantity");
  return value;
}
function label(value, max = 100) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max)
    throw Error("Invalid text field");
  return value.trim();
}
function packs(p) {
  return (
    p.packs ??
    [
      ["010", 1],
      ["020", 6],
      ["030", 12],
    ].map(([prefix, units]) => ({
      barcode: prefix + p.code,
      units,
      price: p.price * units,
      automatic: true,
    }))
  );
}
function validatePacks(state, p, input) {
  const codes = new Set(
    Object.values(state.products)
      .filter((x) => x.id !== p.id)
      .flatMap((x) => packs(x).map((k) => k.barcode)),
  );
  if (!Array.isArray(input) || !input.length || input.length > 32)
    throw Error("Choose 1 to 32 packs");
  return input.map((k) => {
    const barcode = label(k.barcode, 64);
    if (!/^[A-Za-z0-9.-]+$/.test(barcode) || codes.has(barcode))
      throw Error("Duplicate or invalid pack barcode");
    codes.add(barcode);
    return {
      barcode,
      units: amount(k.units, 1, 10000),
      price: amount(k.price ?? p.price * k.units, 1, 10000000),
      ...(k.price == null || (k.automatic && k.price === p.price * k.units)
        ? { automatic: true }
        : {}),
    };
  });
}
function splitBill(total, count) {
  amount(count, 1, 100);
  return Array.from(
    { length: count },
    (_, i) => Math.floor(total / count) + (i < total % count ? 1 : 0),
  );
}
function approvalReference(value) {
  if (
    typeof value !== "string" ||
    !/^[A-Za-z0-9._/-]{1,64}$/.test(value) ||
    /^\d{3,4}$/.test(value) ||
    /(?:\d[._/-]*){12}/.test(value)
  )
    throw Error("Use only the terminal approval reference, never card details");
  return value;
}

function settle(state, b, total, now) {
  const lines = b.payments ?? [
    {
      method: b.method,
      amount: total,
      received: b.received,
      reference: b.reference,
      code: b.giftCode,
    },
  ];
  if (!Array.isArray(lines) || !lines.length || lines.length > 100)
    throw Error("Choose a tender");
  const cards = new Set(),
    gifts = new Map();
  const payments = lines.map((x) => {
    const value = amount(x.amount, total === 0 ? 0 : 1, total);
    if (x.method === "Cash")
      return {
        method: "Cash",
        amount: value,
        received: amount(x.received ?? value, value, Number.MAX_SAFE_INTEGER),
      };
    if (x.method === "Card") {
      if (
        Object.keys(x).some(
          (key) =>
            !["method", "amount", "attemptId", "reference"].includes(key),
        )
      )
        throw Error("Unexpected card payment field");
      const reference = approvalReference(x.reference);
      if (
        typeof x.attemptId !== "string" ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x.attemptId)
      )
        throw Error("Approved terminal attempt required");
      if (cards.has(reference) || state.cardRefs.has(reference))
        throw Error("Approval reference already recorded");
      cards.add(reference);
      return {
        method: "Card",
        amount: value,
        reference,
        attemptId: x.attemptId,
      };
    }
    if (x.method === "Gift") {
      const code = label(x.code, 50),
        gift = Object.hasOwn(state.gifts, code) && state.gifts[code];
      const used = (gifts.get(code) || 0) + value;
      if (
        !gift ||
        gift.disabled ||
        (gift.expiry && gift.expiry < now.slice(0, 10)) ||
        used > gift.balance
      )
        throw Error("Gift card unavailable or insufficient balance");
      gifts.set(code, used);
      return { method: "Gift", amount: value, code };
    }
    throw Error("Invalid tender");
  });
  if (payments.reduce((n, p) => n + p.amount, 0) !== total)
    throw Error("Payments must settle the outstanding balance");
  const change = payments.reduce(
    (n, p) => n + (p.received ?? p.amount) - p.amount,
    0,
  );
  return {
    payments,
    method: payments.length === 1 ? payments[0].method : "Split",
    received: total + change,
    change,
    portions: splitBill(total, b.portions ?? 1),
  };
}
function operation(s, k, b, r, now) {
  switch (k) {
    case "coupon": {
      const code = label(b.code, 30).toUpperCase();
      if (!/^[A-Z0-9-]+$/.test(code) || code === s.settings.coupon)
        throw Error("Choose a unique supplementary coupon code");
      if (b.expiry && !/^\d{4}-\d{2}-\d{2}$/.test(b.expiry))
        throw Error("Invalid coupon expiry");
      return {
        code,
        percent: amount(b.percent, 0, 100),
        minimum: amount(b.minimum),
        expiry: b.expiry || null,
        active: !!b.active,
        memberOnly: !!b.memberOnly,
      };
    }
    case "reward":
      return {
        id: b.id || randomUUID(),
        name: label(b.name),
        cost: amount(b.cost, 1),
        active: b.active !== false,
      };
    case "points":
    case "redeem": {
      const c = s.customers[b.phone];
      if (!c) throw Error("Unknown customer");
      const reward = k === "redeem" && s.rewards[b.reward];
      if (k === "redeem" && !reward?.active) throw Error("Reward unavailable");
      const delta = reward ? -reward.cost : amount(b.delta, -1000000, 1000000);
      if (!delta || c.points + delta < 0)
        throw Error("Insufficient points or invalid adjustment");
      return {
        phone: c.phone,
        delta,
        reward: reward?.id ?? null,
        reason: reward ? reward.name : label(b.reason),
      };
    }
    case "stock": {
      const p = s.products[b.id];
      if (
        !p ||
        !["Delivery", "Breakage", "Count correction", "Adjustment"].includes(
          b.reason,
        )
      )
        throw Error("Select product and movement reason");
      const delta = amount(b.delta, -1000000, 1000000);
      if (
        !delta ||
        p.stock + delta < 0 ||
        (b.reason === "Delivery" && delta < 0) ||
        (b.reason === "Breakage" && delta > 0)
      )
        throw Error("Invalid movement quantity");
      return { id: b.id, delta, reason: b.reason, time: now };
    }
    case "giftStatus": {
      if (!Object.hasOwn(s.gifts, b.code) || typeof b.disabled !== "boolean")
        throw Error("Invalid gift card");
      return { code: b.code, disabled: b.disabled };
    }
    case "giftIssue": {
      const code = label(b.code, 50);
      if (!/^[A-Z0-9-]{3,50}$/.test(code) || Object.hasOwn(s.gifts, code))
        throw Error("Gift card code unavailable");
      if (b.expiry && !/^\d{4}-\d{2}-\d{2}$/.test(b.expiry))
        throw Error("Invalid expiry");
      return { code, balance: amount(b.balance, 1), expiry: b.expiry || null };
    }
    case "vendor": {
      if (b.id && !Object.hasOwn(s.vendors, b.id))
        throw Error("Unknown vendor");
      return {
        id: b.id || randomUUID(),
        name: label(b.name),
        contact: String(b.contact || "").slice(0, 200),
        terms: String(b.terms || "").slice(0, 100),
      };
    }
    case "bill": {
      if (
        !Object.hasOwn(s.vendors, b.vendor) ||
        !b.due ||
        !/^\d{4}-\d{2}-\d{2}$/.test(b.due)
      )
        throw Error("Select a vendor and due date");
      const invoice = label(b.invoice);
      if (
        Object.values(s.bills).some(
          (x) => x.vendor === b.vendor && x.invoice === invoice,
        )
      )
        throw Error("Invoice already recorded");
      return {
        id: randomUUID(),
        invoice,
        vendor: b.vendor,
        due: b.due,
        amount: amount(b.amount, 1),
        balance: b.amount,
      };
    }
    default:
      throw Error("Unknown action");
  }
}
module.exports = {
  approvalReference,
  packs,
  validatePacks,
  settle,
  splitBill,
  operation,
};
