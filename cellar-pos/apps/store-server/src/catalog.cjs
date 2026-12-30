function statePage(store, query, role, register) {
  const s = store.state,
    manager = role !== "Cashier";
  const term = String(query.q || "").toLowerCase(),
    group = query.group || "All";
  const catalog = Object.values(s.products),
    customers = Object.values(s.customers);
  const categories = [...new Set(catalog.map((p) => p.group))];
  const popular = new Set(
    catalog
      .filter((p) => p.sold > 0)
      .sort((a, b) => b.sold - a.sold)
      .slice(0, 8)
      .map((p) => p.id),
  );
  const hits = catalog.filter(
    (p) =>
      ((manager && query.page === "Products") || !p.hidden) &&
      (query.mode !== "Quick" || p.quick) &&
      (group === "All" ||
        group === p.group ||
        (group === "Low stock" && p.stock <= (p.reorder ?? 12)) ||
        (group === "Hidden" && p.hidden) ||
        (group === "Popular" && popular.has(p.id))) &&
      (p.name + " " + p.group + " " + p.brand + " " + p.code)
        .toLowerCase()
        .includes(term) &&
      (!query.min || p.price >= Number(query.min)) &&
      (!query.max || p.price <= Number(query.max)),
  );
  const sort = query.sort;
  hits.sort((a, b) =>
    sort === "sold"
      ? b.sold - a.sold
      : sort === "stock" || sort === "price"
        ? a[sort] - b[sort]
        : a.name.localeCompare(b.name),
  );
  const offset = Math.max(0, parseInt(query.offset) || 0),
    visible = hits.slice(offset, offset + 60);
  const ids = new Set([
    ...visible.map((p) => p.id),
    ...String(query.ids || "")
      .split(",")
      .slice(0, 350),
  ]);
  const products = Object.fromEntries(
    [...ids]
      .filter((id) => Object.hasOwn(s.products, id))
      .map((id) => [id, s.products[id]]),
  );
  const matches =
    query.page === "Customers"
      ? customers.filter((c) => (c.name + c.phone).toLowerCase().includes(term))
      : [];
  const phones = new Set([
    ...matches.slice(offset, offset + 60).map((c) => c.phone),
    query.phone,
    query.profile,
  ]);
  return {
    catalogRevision: store.writer + "/" + store.seq,
    products,
    productIds: visible.map((p) => p.id),
    categories,
    totalMatches: query.page === "Customers" ? matches.length : hits.length,
    customers: Object.fromEntries(
      [...phones]
        .filter((p) => Object.hasOwn(s.customers, p))
        .map((p) => [p, s.customers[p]]),
    ),
    customerCount: customers.length,
    coupons: s.coupons,
    settings: s.settings,
    shifts: manager ? s.shifts : { [register]: s.shifts[register] },
    refunded: manager
      ? s.payouts
          .filter((p) => p.saleId && p.shift === s.shifts[register]?.id)
          .map((p) => p.saleId)
      : [],
    rewards: s.rewards,
    holds: Object.fromEntries(
      Object.entries(s.holds).filter(([, h]) => h.register === register),
    ),
    bills: manager && query.page === "Back office" ? s.bills : {},
    vendors:
      manager &&
      ["Products", "Back office", "Vendors & Purchasing"].includes(query.page)
        ? s.vendors
        : {},
    payouts: manager && query.page === "Paid out" ? s.payouts.slice(-100) : [],
    closes: manager && query.page === "Admin" ? s.closes.slice(-100) : [],
    sales: s.sales.filter((x) => x.register === register).slice(-1),
    revenue:
      manager && query.page === "Admin"
        ? s.sales.reduce((n, x) => n + x.total, 0)
        : null,
    saleCount: manager ? s.sales.length : null,
    role,
    admin: role === "Admin",
  };
}
module.exports = { statePage };
