const { randomUUID } = require("node:crypto");
const { packs } = require("../../../packages/shared/operations.cjs");
function check(ok, msg = "Invalid purchasing input") {
  if (!ok) throw Error(msg);
}
function n(x, min = 0, max = 2147483647) {
  check(
    Number.isSafeInteger(x) && x >= min && x <= max,
    "Invalid quantity or amount",
  );
  return x;
}
function str(x = "", required = false, max = 200) {
  check(
    typeof x === "string" &&
      x.length <= max &&
      !/[\r\n\0]/.test(x) &&
      (!required || x.trim()),
    "Invalid or missing text",
  );
  return x.trim();
}
function date(x) {
  check(
    /^\d{4}-\d\d-\d\d$/.test(x) && new Date(x).toISOString().slice(0, 10) === x,
    "Invalid date",
  );
  return x;
}
const sum = (xs, f) => xs.reduce((t, x) => n(t + f(x)), 0);
const key = (v, l) => JSON.stringify([v, l.product, l.barcode]);
const available = (b) => b.balance - (b.pending || 0);
function totals(b, lines) {
  const subtotal = sum(lines, (l) => l.value),
    discount = n(b.discount ?? 0, 0, subtotal),
    freight = n(b.freight ?? 0),
    tax = n(b.tax ?? 0),
    extra = n(b.extra ?? 0);
  return {
    subtotal,
    discount,
    freight,
    tax,
    extra,
    amount: n(subtotal - discount + freight + tax + extra),
  };
}
function vendor(s, b, store, time) {
  check(!b.id || typeof b.id === "string");
  const prior = b.id ? s.vendors[b.id] : null;
  check(!b.id || Object.hasOwn(s.vendors, b.id), "Unknown vendor");
  const v = {
    ...prior,
    id: prior?.id || randomUUID(),
    store,
    created: prior?.created || time,
    createdBy: prior?.createdBy || b.employee,
    updated: time,
    code:
      prior?.code ||
      "V-" + String(Object.keys(s.vendors).length + 1).padStart(6, "0"),
    active: b.active ?? prior?.active ?? true,
  };
  for (const field of "name contact phone alternate email address city region zip taxRef account terms method notes".split(
    " ",
  ))
    v[field] = str(b[field] ?? prior?.[field], field === "name");
  v.limit = n(b.limit ?? prior?.limit ?? 0);
  const fixed = /^Net (7|15|30|45|60)$/.exec(v.terms);
  v.days = fixed
    ? Number(fixed[1])
    : ["Cash on delivery", "Due immediately"].includes(v.terms)
      ? 0
      : n(b.days ?? prior?.days ?? 0, 0, 3650);
  check(
    typeof v.active === "boolean" &&
      (!v.email || /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(v.email)),
    "Check vendor status or email",
  );
  for (const p of [v.phone, v.alternate])
    check(!p || /^[\d ()+.-]{7,24}$/.test(p), "Invalid phone");
  const norm = (x) => x.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  for (const a of Object.values(s.vendors))
    if (a.id !== v.id) {
      check(norm(a.name) !== norm(v.name), "Duplicate vendor name");
      if (
        (v.email && a.email?.toLowerCase() === v.email.toLowerCase()) ||
        (v.phone && norm(a.phone || "") === norm(v.phone)) ||
        norm(v.name).startsWith(norm(a.name)) ||
        norm(a.name).startsWith(norm(v.name))
      )
        check(
          b.confirmSimilar === true,
          "Similar vendor exists: " + a.name + ". Confirm after checking.",
        );
    }
  if (b.opening !== undefined) n(b.opening);
  if (b.opening) {
    check(!prior, "Opening balance only on creation");
    v.opening = {
      id: randomUUID(),
      vendor: v.id,
      invoice: "Opening " + v.code,
      due: date(b.effective),
      amount: n(b.opening, 1),
      balance: b.opening,
      time,
      employee: b.employee,
    };
  } else delete v.opening;
  return v;
}
function decide(s, b, store, register, id, time, seq) {
  b = { ...b, employee: b.employee ?? null };
  check(typeof b.vendor === "string", "Invalid vendor");
  const v = s.vendors[b.vendor],
    docs = s.purchases,
    op = b.op,
    day = time.slice(0, 10);
  check(Object.hasOwn(s.vendors, b.vendor), "Select vendor");
  const event = {
    op,
    vendor: v.id,
    time,
    docs: [],
    bills: [],
    moves: [],
    links: [],
    notes: str(b.notes),
  };
  const number = (prefix) =>
    [
      prefix,
      store.replace(/^store(\d+)$/, "S0$1"),
      day.slice(0, 4),
      String(seq).padStart(6, "0"),
    ].join("-");
  function create(kind) {
    return {
      id,
      kind,
      number: number(kind),
      vendor: v.id,
      company: v.name,
      address: v.address || "",
      store,
      register,
      employee: b.employee,
      time,
      notes: event.notes,
      status: "Posted",
      revision: 1,
    };
  }
  function get(ref, kind) {
    check(
      typeof ref === "string" && Object.hasOwn(docs, ref),
      "Invalid document",
    );
    const a = docs[ref];
    check(a?.vendor === v.id && a.kind === kind, "Invalid document");
    return structuredClone(a);
  }
  function edit(a) {
    check(a.revision === b.revision, "Document changed. Refresh first.");
    a.revision++;
    a.updated = time;
    a.updatedBy = b.employee;
    return a;
  }
  function link(l, values) {
    const k = key(v.id, l);
    event.links.push({
      ...s.supplies[k],
      vendor: v.id,
      product: l.product,
      barcode: l.barcode,
      units: l.units,
      name: l.name,
      ...values,
    });
  }
  function rows() {
    check(
      Array.isArray(b.lines) && b.lines.length && b.lines.length <= 150,
      "Select lines",
    );
    return b.lines;
  }
  if (op === "order" || op === "amend") {
    check(v.active !== false, "Inactive vendor");
    const a = b.ref ? edit(get(b.ref, "PO")) : create("PO");
    if (op === "amend") {
      check(
        ["Approved", "Sent", "Partially Received"].includes(a.status) &&
          event.notes,
        "Reason and open order required",
      );
      a.amendment = event.notes;
      a.approvedBy = b.employee;
    } else check(!b.ref || a.status === "Draft", "Cannot edit issued order");
    const seen = new Set();
    const lines = rows().map((x, i) => {
      check(
        typeof x.product === "string" && Object.hasOwn(s.products, x.product),
      );
      const p = s.products[x.product],
        pack = p && packs(p).find((k) => k.barcode === x.barcode);
      check(
        pack && !p.hidden && !seen.has(pack.barcode),
        "Unknown or duplicate pack",
      );
      seen.add(pack.barcode);
      const qty = n(x.qty, 1, 1000000),
        cost = n(x.cost);
      const old = a.lines?.[i];
      if (op === "amend" && old) {
        check(
          old.barcode === x.barcode &&
            old.cost === cost &&
            old.product === p.id &&
            qty >= old.qty,
          "Only increase quantity or append approved substitutes",
        );
        return { ...old, qty, value: n(qty * cost) };
      }
      const l = {
        product: p.id,
        name: p.name,
        barcode: pack.barcode,
        units: pack.units,
        qty,
        cost,
        value: n(qty * cost),
        accepted: 0,
        closed: 0,
        sku: str(x.sku),
        vendorBarcode: str(x.vendorBarcode),
      };
      link(l, {
        quoted: cost,
        sku: l.sku,
        vendorBarcode: l.vendorBarcode,
        preferred: p.vendor === v.id,
      });
      return l;
    });
    if (op === "amend") {
      check(lines.length >= a.lines.length);
      delete a.draft;
    }
    Object.assign(a, { lines, ...totals(op === "amend" ? a : b, lines) });
    if (op === "order")
      Object.assign(a, {
        status: "Draft",
        expected: b.expected ? date(b.expected) : "",
        delivery: str(b.delivery),
        terms: v.terms,
        days: v.days || 0,
        notes: event.notes,
      });
    event.docs.push(a);
  } else if (
    [
      "approve",
      "split",
      "sent",
      "close",
      "cancel",
      "receive",
      "saveReceiving",
      "discrepancy",
    ].includes(op)
  ) {
    const a = edit(get(b.ref, "PO"));
    event.docs.push(a);
    if (op === "approve") {
      check(a.status === "Draft");
      a.status = "Approved";
      a.approvedBy = b.employee;
    } else if (op === "split") {
      check(
        ["Approved", "Sent", "Partially Received"].includes(a.status) &&
          event.notes,
        "Open order and reason required",
      );
      const index = n(b.index),
        line = a.lines[index];
      check(
        line?.units > 1 && line.qty > line.accepted + line.closed,
        "Select outstanding cases",
      );
      const single = packs(s.products[line.product]).find((k) => k.units === 1);
      check(single, "Define a single-unit pack first");
      const left = line.qty - line.accepted - line.closed;
      const remainder = line.cost % line.units;
      const base = (line.cost - remainder) / line.units;
      const parts = [];
      // Allocate the extra cents deterministically, without rounding each bottle.
      for (const [size, cost] of [
        [remainder, base + 1],
        [line.units - remainder, base],
      ]) {
        if (!size) continue;
        const qty = n(size * left, 1);
        parts.push({
          ...line,
          barcode: single.barcode,
          units: 1,
          qty,
          cost,
          value: n(qty * cost),
          accepted: 0,
          closed: 0,
          splitFrom: line.barcode,
        });
      }
      line.qty -= left;
      line.value = line.cost * line.qty;
      if (!line.qty) a.lines.splice(index, 1, ...parts);
      else a.lines.push(...parts);
      check(
        a.lines.length <= 150 && sum(a.lines, (l) => l.value) === a.subtotal,
        "Cannot split this order",
      );
      a.amendment = event.notes;
      a.approvedBy = b.employee;
      delete a.draft;
    } else if (op === "sent") {
      check(a.status === "Approved");
      a.status = "Sent";
    } else if (op === "close" || op === "cancel") {
      check(
        event.notes && !["Cancelled", "Closed"].includes(a.status),
        "Provide closure reason",
      );
      check(
        op !== "cancel" || a.lines.every((l) => !l.accepted),
        "Close remaining quantities instead",
      );
      for (const l of a.lines) l.closed = l.qty - l.accepted;
      a.status = op === "close" ? "Closed" : "Cancelled";
      a.reason = event.notes;
      delete a.draft;
    } else {
      check(
        ["Approved", "Sent", "Partially Received"].includes(a.status),
        "Order not open",
      );
      const g = create(op === "discrepancy" ? "ISSUE" : "GRN");
      g.order = a.id;
      g.po = a.number;
      g.reference = str(b.reference);
      check(rows().length === a.lines.length);
      g.lines = a.lines.map((l, i) => {
        const x = b.lines[i],
          delivered = n(x.delivered),
          damaged = n(x.damaged ?? 0),
          rejected = n(x.rejected ?? 0),
          cost = n(x.cost ?? l.cost);
        const accepted = n(delivered - damaged - rejected),
          missing = n(l.qty - l.closed - l.accepted - accepted);
        if (op === "receive") {
          if (cost !== l.cost)
            check(
              b.exception === true && event.notes,
              "Approve price difference with reason",
            );
          l.accepted += accepted;
          if (accepted) {
            event.moves.push({
              product: l.product,
              delta: n(accepted * l.units, 1),
            });
            link(l, { actual: cost, lastDate: time, lastQty: accepted });
          }
        }
        return {
          ...l,
          orderedCost: l.cost,
          cost,
          accepted,
          missing,
          damaged,
          rejected,
          delivered,
          remarks: str(x.remarks),
          value: n(cost * accepted),
        };
      });
      g.amount = sum(g.lines, (l) => l.value);
      if (op === "saveReceiving") a.draft = g.lines;
      else {
        if (op === "receive") {
          check(
            g.lines.some((l) => l.delivered),
            "Enter delivered quantities",
          );
          a.status = a.lines.every((l) => l.accepted + l.closed === l.qty)
            ? "Fully Received"
            : "Partially Received";
          delete a.draft;
        } else check(event.notes, "Describe discrepancy");
        event.docs.unshift(g);
      }
    }
  } else if (op === "invoice" || op === "invoiceDraft") {
    const invoice = str(b.invoice, true),
      invoiceDate = date(b.invoiceDate);
    check(
      !Object.values(docs).some(
        (x) =>
          x.kind === "INV" &&
          x.id !== b.ref &&
          x.vendor === v.id &&
          x.invoice.toLowerCase() === invoice.toLowerCase(),
      ),
      "Duplicate invoice",
    );
    check(
      !Object.values(s.bills).some(
        (x) =>
          x.vendor === v.id &&
          x.invoice.toLowerCase() === invoice.toLowerCase(),
      ),
      "Duplicate invoice",
    );
    const a = b.ref ? edit(get(b.ref, "INV")) : create("INV");
    check(!b.ref || a.status === "Draft", "Invoice already posted");
    const seen = new Set();
    const lines = rows().map((x) => {
      const g = get(x.receipt, "GRN"),
        i = n(x.index),
        l = g.lines[i],
        k = g.id + "/" + i;
      check(l && !seen.has(k), "Invalid or repeated receipt line");
      seen.add(k);
      const qty = n(x.qty, 1),
        cost = n(x.cost),
        left = l.accepted - (s.invoiced[k] || 0) - (s.unbilledReturns[k] || 0);
      check(left > 0, "Already billed or returned");
      const allowed = Math.min(left, qty);
      if (op === "invoice" && cost !== l.cost)
        check(
          b.exception === true && event.notes,
          "Approve price difference with reason",
        );
      return {
        ...l,
        receipt: g.id,
        grn: g.number,
        po: g.po,
        index: i,
        qty,
        cost,
        receivedCost: l.cost,
        allowed,
        disputed: qty - allowed,
        value: n(allowed * cost),
      };
    });
    const days = get(get(lines[0].receipt, "GRN").order, "PO").days || 0;
    Object.assign(a, {
      invoice,
      invoiceDate,
      reference: str(b.reference),
      notes: event.notes,
      due: date(
        b.due ||
          new Date(+new Date(invoiceDate) + days * 86400000)
            .toISOString()
            .slice(0, 10),
      ),
      lines,
      ...totals(b, lines),
    });
    a.submitted = n(a.amount + sum(lines, (l) => l.disputed * l.cost));
    a.status =
      op === "invoiceDraft"
        ? "Draft"
        : lines.some((l) => l.disputed)
          ? "Disputed"
          : "Verified";
    if (op === "invoice") {
      if (a.extra)
        check(
          b.exception === true && event.notes,
          "Approve extra charges with reason",
        );
      a.approvedBy = b.employee;
      for (const line of lines) link(line, { verified: line.cost });
      event.bills.push({
        id: a.id,
        vendor: v.id,
        invoice,
        due: a.due,
        amount: n(a.amount, 1),
        balance: a.amount,
        time,
        employee: b.employee,
      });
    }
    event.docs.push(a);
  } else if (op === "voidBill") {
    const a = edit(get(b.ref, "INV")),
      bill = s.bills[a.id];
    check(
      event.notes &&
        bill &&
        bill.balance === bill.amount &&
        !bill.pending &&
        !Object.values(docs).some((x) => x.kind === "RET" && x.bill === a.id),
      "Only unpaid invoices without checks or returns may be voided with a reason",
    );
    a.status = "Voided";
    a.reason = event.notes;
    event.docs.push(a);
    event.bills.push({ ...bill, balance: 0, voided: true });
  } else if (op === "replacement") {
    const a = edit(get(b.ref, "RET")),
      l = a.lines[0];
    check(
      a.status === "Replacement" && event.notes,
      "Replacement requires delivery confirmation",
    );
    a.status = "Replaced";
    a.confirmation = event.notes;
    event.docs.push(a);
    event.moves.push({ product: l.product, delta: n(a.qty * l.units, 1) });
  } else if (op === "pay" || op === "check" || op === "reverse") {
    const a = op === "pay" ? create("PAY") : edit(get(b.ref, "PAY"));
    if (op === "pay") {
      check(
        ["Cash", "Check", "ACH", "Bank transfer", "Other", "Credit"].includes(
          b.method,
        ),
      );
      Object.assign(a, {
        method: b.method,
        amount: n(b.amount, 1),
        date: date(b.date || day),
        reference: str(b.reference),
        approvedBy: b.employee,
        status: "Settled",
      });
      if (a.method === "Cash") {
        check(s.shifts[register], "Open a shift first");
        a.shift = s.shifts[register].id;
        event.cash = {
          id,
          shift: a.shift,
          amount: a.amount,
          reason: "Vendor " + v.name + " " + a.number,
          time,
          employee: b.employee,
        };
      }
      if (a.method === "Check") {
        a.bank = str(b.bank, true, 60);
        a.check = str(b.check, true, 40);
        check(!/\d{8}/.test(a.bank), "Use a bank nickname");
        a.checkKey = JSON.stringify([
          a.bank.toLowerCase(),
          a.check.toLowerCase(),
        ]);
        check(
          !Object.values(docs).some((x) => x.checkKey === a.checkKey),
          "Check number in use",
        );
        a.status = "Issued";
        a.checkDate = date(b.checkDate || day);
        a.expected = b.expected ? date(b.expected) : "";
      }
      if (a.method === "Credit") {
        const credit = get(b.credit, "RET");
        check(
          credit.status === "Credit" && credit.remaining >= a.amount,
          "Insufficient approved credit",
        );
        credit.remaining -= a.amount;
        credit.revision++;
        a.credit = credit.id;
        event.docs.push(credit);
      }
      let left = a.amount;
      if (b.lines?.length)
        a.lines = rows().map((l) => ({ bill: l.bill, amount: n(l.amount, 1) }));
      else {
        a.lines = [];
        for (const bill of Object.values(s.bills)
          .filter((x) => x.vendor === v.id && available(x) > 0)
          .sort((x, y) => x.due.localeCompare(y.due))) {
          if (!left) break;
          const amount = Math.min(left, available(bill));
          left -= amount;
          a.lines.push({ bill: bill.id, amount });
        }
      }
      check(
        sum(a.lines, (x) => x.amount) === a.amount,
        "Allocations must equal payment",
      );
    } else {
      check(event.notes, "Reason required");
      if (op === "check") {
        check(
          a.method === "Check" &&
            ((a.status === "Issued" &&
              ["Cleared", "Bounced", "Voided", "Cancelled"].includes(
                b.status,
              )) ||
              (a.status === "Cleared" &&
                ["Bounced", "Voided"].includes(b.status))),
          "Invalid check transition",
        );
        if (b.status === "Cleared") a.cleared = day;
      } else {
        check(a.status === "Settled" && a.method !== "Check", "Cannot reverse");
        if (a.method === "Cash") {
          check(
            s.shifts[register]?.id === a.shift,
            "Reverse cash in original open shift",
          );
          event.cash = {
            id,
            shift: a.shift,
            amount: -a.amount,
            reason: "Reversal " + a.number,
            time,
            employee: b.employee,
          };
        }
        if (a.credit) {
          const c = get(a.credit, "RET");
          c.remaining += a.amount;
          c.revision++;
          event.docs.push(c);
        }
      }
      a.reason = event.notes;
      a.status = op === "check" ? b.status : "Reversed";
    }
    const before = docs[a.id]?.status,
      seen = new Set();
    for (const l of a.lines) {
      check(typeof l.bill === "string" && Object.hasOwn(s.bills, l.bill));
      const old = s.bills[l.bill];
      check(
        old?.vendor === v.id && !seen.has(l.bill),
        "Invalid or duplicate invoice",
      );
      seen.add(l.bill);
      if (op === "pay")
        check(
          !old.voided && l.amount <= available(old),
          "Payment exceeds available balance",
        );
      const bill = { ...old };
      if (a.method === "Credit")
        bill.appliedCredit = n(
          (old.appliedCredit || 0) + (op === "reverse" ? -l.amount : l.amount),
        );
      if (before === "Issued") bill.pending -= l.amount;
      if (before === "Cleared" || before === "Settled")
        bill.balance += l.amount;
      if (a.status === "Issued") bill.pending = (bill.pending || 0) + l.amount;
      if (["Settled", "Cleared"].includes(a.status)) bill.balance -= l.amount;
      check(available(bill) >= 0 && bill.balance <= bill.amount);
      Object.assign(l, {
        invoice: bill.invoice,
        original: bill.amount,
        previous: old.amount - old.balance,
        remaining: bill.balance,
      });
      event.bills.push(bill);
    }
    event.docs.unshift(a);
  } else if (op === "return") {
    const g = get(b.receipt, "GRN"),
      i = n(b.index),
      l = g.lines[i],
      k = g.id + "/" + i,
      qty = n(b.qty, 1);
    check(
      l && qty + (s.returned[k] || 0) <= l.accepted,
      "Exceeds accepted quantity",
    );
    const a = create("RET");
    Object.assign(a, {
      receipt: g.id,
      index: i,
      grn: g.number,
      qty,
      reason: str(b.reason, true),
      reference: str(b.reference),
      status: b.status || "Pending",
      bill: b.bill || null,
    });
    check(["Pending", "Credit", "Refund", "Replacement"].includes(a.status));
    if (a.status !== "Pending") check(a.reference, "Supply approval reference");
    if (a.bill) {
      const inv = get(a.bill, "INV"),
        line = inv.lines.find((x) => x.receipt === g.id && x.index === i);
      check(
        s.bills[a.bill] &&
          !s.bills[a.bill].voided &&
          line &&
          Object.values(docs)
            .filter(
              (x) =>
                x.kind === "RET" &&
                x.bill === a.bill &&
                x.receipt === g.id &&
                x.index === i,
            )
            .reduce((t, x) => t + x.qty, 0) +
            qty <=
            line.allowed,
        "Invalid billed quantity",
      );
      a.cost = line.cost;
      a.invoice = inv.invoice;
    } else {
      check(
        qty <= l.accepted - (s.invoiced[k] || 0) - (s.unbilledReturns[k] || 0),
        "Select original invoice",
      );
      a.cost = l.cost;
    }
    a.amount = n(qty * a.cost);
    a.remaining = a.status === "Credit" ? a.amount : 0;
    a.lines = [{ ...l, qty, cost: a.cost, value: a.amount }];
    check(s.products[l.product].stock >= qty * l.units, "Insufficient stock");
    event.moves.push({ product: l.product, delta: -qty * l.units });
    event.docs.push(a);
  } else if (op === "credit") {
    const a = edit(get(b.ref, "RET"));
    check(
      a.status === "Pending" &&
        ["Credit", "Replacement", "Refund"].includes(b.status),
    );
    a.reference = str(b.reference, true);
    a.status = b.status;
    a.remaining = a.status === "Credit" ? a.amount : 0;
    event.docs.push(a);
  } else if (op === "email") {
    const doc = docs[b.ref];
    check(
      doc?.vendor === v.id && doc.revision === b.revision,
      "Refresh document",
    );
    check(/^[\w.+-]+@[\w.-]+\.[a-z]+$/i.test(b.recipient), "Invalid recipient");
    event.mail = {
      id,
      documentId: doc.id,
      recipient: str(b.recipient, true),
      subject: str(b.subject, true),
      message: str(b.message, false, 1000),
      snapshot: JSON.stringify(doc),
      status: "Queued",
      nextTry: time,
    };
  } else throw Error("Unknown purchase operation");
  return event;
}
module.exports = { decide, vendor, available };
