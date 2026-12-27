const test = require("node:test"),
  assert = require("node:assert/strict");
const { initial, seed, apply, decide } = require("../packages/shared/domain.cjs");
function fixture() {
  const s = initial(),
    now = "2026-06-10T16:00:00.000Z";
  const run = (k, b, r = "R1") => {
    const d = decide(s, k, b, r, now);
    apply(s, k, d, r);
    return d;
  };
  apply(s, "seed", seed(), "R1");
  return { s, run };
}
const order = {
  items: [{ id: "P1", qty: 2 }],
  ageVerified: true,
  method: "Cash",
  received: 10000,
};
test("checkout, rewards, cash change and shift reconciliation", () => {
  const { s, run } = fixture();
  run("open", { opening: 5000 });
  run("customer", { phone: "5551234567", name: "Sam" });
  const sale = run("sale", { ...order, coupon: "SAVE10", phone: "5551234567" });
  assert.deepEqual(
    [sale.subtotal, sale.discount, sale.tax, sale.total, sale.change],
    [5998, 600, 358, 5756, 4244],
  );
  assert.equal(s.products.P1.stock, 46);
  assert.equal(s.customers["5551234567"].points, 57);
  run("payout", { amount: 500, reason: "Delivery" });
  const close = run("close", { counted: 10256 });
  assert.equal(close.expected, 10256);
  assert.equal(s.shifts.R1, undefined);
});
test("closed shift, stock, age, cash, duplicate lines and unknown coupon are rejected", () => {
  const { s, run } = fixture();
  assert.throws(() => run("sale", order), /shift/);
  run("open", { opening: 0 });
  for (const b of [
    { ageVerified: false },
    { received: 0 },
    { items: [{ id: "P1", qty: 49 }] },
    { items: [...order.items, ...order.items] },
    { coupon: "missing" },
  ]) {
    assert.throws(() => run("sale", { ...order, ...b }));
    assert.equal(s.products.P1.stock, 48);
  }
});
test("held sale belongs to one register and is consumed once", () => {
  const { s, run } = fixture();
  const h = run("hold", order);
  run("open", { opening: 0 }, "R2");
  assert.throws(() => run("sale", { ...order, holdId: h.id }, "R2"), /Held/);
  run("open", { opening: 0 });
  run("sale", { ...order, holdId: h.id });
  assert.equal(s.holds[h.id], undefined);
  assert.throws(() => run("sale", { ...order, holdId: h.id }), /Held/);
});
test("overnight selling window closes at configured local time", () => {
  const { s, run } = fixture();
  run("open", { opening: 0 });
  run("settings", { ...s.settings, startHour: "20:00", endHour: "04:00" });
  assert.throws(() => run("sale", order), /hours/);
  const drink = run("sale", {
    ...order,
    items: [{ id: "P11", qty: 1 }],
    exempt: true,
    ageVerified: false,
  });
  assert.equal(drink.tax, 0);
});
test("coupon membership, minimum spend and expiry; mixed tax rules and split settlement", () => {
  const {s,run}=fixture();
  run("open",{opening:0});
  const customer=run("customer",{phone:"5550001234",name:"Member"});
  run("coupon",{code:"MEMBER10",percent:10,minimum:500,expiry:"2026-06-10",active:true,memberOnly:true});
  const cart={...order,items:[{id:"P11",qty:1}],coupon:"MEMBER10"};
  assert.throws(()=>run("sale",cart),/coupon/i);
  assert.throws(()=>run("sale",{...cart,phone:customer.phone}),/minimum/i);
  const valid={...cart,phone:customer.phone,items:[{id:"P11",qty:2}]};
  assert.equal(run("sale",valid).discount,60);
  assert.throws(()=>decide(s,"sale",valid,"R1","2026-06-11T16:00:00.000Z"),/expired/i);
  run("product",{...s.products.P11,taxRate:0});
  const mixed=run("sale",{...order,discount:10,items:[{id:"P11",qty:1},{id:"P1",qty:1}]});
  assert.equal(mixed.items[0].tax,0);
  assert.equal(mixed.items.reduce((n,l)=>n+l.discount,0),mixed.discount);
  assert.equal(mixed.items.reduce((n,l)=>n+l.tax,0),mixed.tax);
  assert.throws(()=>run("sale",{...order,payments:[{method:"Cash",amount:1,received:1}]}),/settle/i);
});
test("gift status, expiry and split gift balance are validated before commit",()=>{
  const {s,run}=fixture();run("open",{opening:0});
  run("giftIssue",{code:"EXP-1",balance:1000,expiry:"2026-06-09"});
  const cart={...order,items:[{id:"P11",qty:1}],exempt:true,method:"Gift",giftCode:"EXP-1"};
  assert.throws(()=>run("sale",cart),/Gift card/);
  run("giftIssue",{code:"VALID",balance:200});
  run("giftStatus",{code:"VALID",disabled:true});
  assert.throws(()=>run("sale",{...cart,giftCode:"VALID"}),/Gift card/);
  run("giftStatus",{code:"VALID",disabled:false});
  assert.throws(()=>run("sale",{...cart,payments:[{method:"Gift",code:"VALID",amount:150},{method:"Gift",code:"VALID",amount:149}]}),/balance/);
  assert.equal(s.gifts.VALID.balance,200);
});
