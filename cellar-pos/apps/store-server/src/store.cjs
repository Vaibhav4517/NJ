const path = require("node:path");
const fs = require("node:fs");
const { randomUUID, createHash } = require("node:crypto");
const { PrismaClient: Local } = require("../../../generated/store-sqlite");
const {
  initial,
  seed,
  decide,
  apply,
} = require("../../../packages/shared/domain.cjs");

function fingerprint(body) {
  const normalized = JSON.stringify(body, (_, value) => {
    if (!value || Array.isArray(value) || typeof value !== "object")
      return value;
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, value[key]]),
    );
  });
  return createHash("sha256").update(normalized).digest("hex");
}

class Store {
  constructor(key, directory, registers = ["R1", "R2"]) {
    this.key = key;
    this.registers = registers;
    this.db = new Local({
      datasourceUrl:
        "file:" + path.join(directory, key + ".db").replaceAll("\\", "/"),
    });
    this.state = initial();
    this.seq = 0;
    this.tail = Promise.resolve();
    this.worker = null;
  }
  async init({ seedCatalog = true } = {}) {
    const tables = await this.db.$queryRawUnsafe(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='Entry'",
    );
    if (!tables.length) {
      const ddl = fs.readFileSync(
        path.join(
          __dirname,
          "../../../prisma/local/migrations/001_ledger/migration.sql",
        ),
        "utf8",
      );
      await this.db.$transaction(
        ddl
          .split(";")
          .map((s) => s.trim())
          .filter(Boolean)
          .map((s) => this.db.$executeRawUnsafe(s)),
      );
    }
    const staffDDL = fs
      .readFileSync(
        path.join(
          __dirname,
          "../../../prisma/local/migrations/002_staff/migration.sql",
        ),
        "utf8",
      )
      .trim();
    await this.db.$executeRawUnsafe(staffDDL);
    await require("./projection.cjs").migrate(this.db);
    const [deviceSchema] = await this.db.$queryRawUnsafe(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='CartDraft'",
    );
    if (!deviceSchema) {
      const sql = fs.readFileSync(
        path.join(
          __dirname,
          "../../../prisma/local/migrations/004_device/migration.sql",
        ),
        "utf8",
      );
      await this.db.$transaction(
        sql
          .split(";")
          .map((s) => s.trim())
          .filter(Boolean)
          .map((s) => this.db.$executeRawUnsafe(s)),
      );
    }
    const actorColumns = await this.db.$queryRawUnsafe(
      "SELECT name FROM pragma_table_info('AuditLog') WHERE name='actorId'",
    );
    if (!actorColumns.length) {
      const sql = fs.readFileSync(
        path.join(
          __dirname,
          "../../../prisma/local/migrations/005_employee_links/migration.sql",
        ),
        "utf8",
      );
      await this.db.$transaction(
        sql
          .split(";")
          .map((s) => s.trim())
          .filter(Boolean)
          .map((s) => this.db.$executeRawUnsafe(s)),
      );
    }
    const [authority] = await this.db.$queryRawUnsafe(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='CommandMetadata'",
    );
    if (!authority) {
      const sql = fs.readFileSync(
        path.join(
          __dirname,
          "../../../prisma/local/migrations/006_store_authority/migration.sql",
        ),
        "utf8",
      );
      const statements = sql
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean);
      await this.db.$transaction(
        statements.map((s) => this.db.$executeRawUnsafe(s)),
      );
    }
    // SQLite triggers contain internal semicolons. Keep each definition intact.
    const guards = fs.readFileSync(
      path.join(
        __dirname,
        "../../../prisma/local/migrations/007_receipt_immutability/migration.sql",
      ),
      "utf8",
    );
    for (const trigger of guards.split(/(?=^CREATE TRIGGER)/m))
      await this.db.$executeRawUnsafe(trigger.trim());
    await require("./outbox.cjs").migrateOutbox(this.db);
    const access = await this.db.$queryRawUnsafe(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='AccessGrant'",
    );
    if (!access.length) {
      const sql = fs.readFileSync(
        path.join(
          __dirname,
          "../../../prisma/local/migrations/009_access/migration.sql",
        ),
        "utf8",
      );
      await this.db.$transaction(
        sql
          .split(";")
          .map((s) => s.trim())
          .filter(Boolean)
          .map((s) => this.db.$executeRawUnsafe(s)),
      );
    }
    if (
      !(
        await this.db.$queryRawUnsafe(
          "SELECT name FROM sqlite_master WHERE type='table' AND name='StockAllocation'",
        )
      ).length
    )
      await require("../../../packages/shared/isolation.cjs").migrate(
        this.db,
        path.join(
          __dirname,
          "../../../prisma/local/migrations/010_allocations/migration.sql",
        ),
      );
    if (
      !(
        await this.db.$queryRawUnsafe(
          "SELECT 1 FROM sqlite_master WHERE type='table' AND name='PurchaseDocument'",
        )
      ).length
    ) {
      const ddl = fs.readFileSync(
        path.join(
          __dirname,
          "../../../prisma/local/migrations/011_purchasing/migration.sql",
        ),
        "utf8",
      );
      await this.db.$transaction(
        ddl
          .split(";")
          .filter((x) => x.trim())
          .map((x) => this.db.$executeRawUnsafe(x)),
      );
    }
    const entries = await this.db.entry.findMany({ orderBy: { seq: "asc" } });
    this.writer = entries[0]?.writer ?? randomUUID();
    for (const e of entries) {
      if (
        e.store !== this.key ||
        e.seq !== this.seq + 1 ||
        e.writer !== this.writer
      )
        throw Error("Unexpected local ledger identity or sequence");
      apply(this.state, e.kind, JSON.parse(e.payload), e.register);
      this.seq = e.seq;
    }
    if (!entries.length)
      await this.append(
        randomUUID(),
        "seed",
        () => (seedCatalog ? seed() : []),
        this.registers[0],
      );
    for (const register of this.registers) {
      await this.db.$executeRawUnsafe(
        "INSERT OR IGNORE INTO Register VALUES (?,?)",
        register,
        this.key,
      );
      await this.db.$executeRawUnsafe(
        "INSERT OR IGNORE INTO RegisterSettings VALUES (?,?,true)",
        register,
        register,
      );
    }
    return this;
  }
  async checkoutState(tx, body, register, counterId) {
    if (
      !counterId ||
      !(await tx.counter.findFirst({
        where: { id: counterId, storeId: this.key },
      }))
    )
      throw Error("Registered counter required");
    const shift = await tx.shift.findFirst({
      where: { registerId: register, closed: null },
    });
    if (!shift || shift.id !== this.state.shifts[register]?.id)
      throw Error("Open a shift before checkout");

    if (
      !Array.isArray(body.items) ||
      !body.items.length ||
      body.items.length > 150 ||
      body.items.some((line) => typeof line?.id !== "string")
    )
      throw Error("Invalid ticket items");
    const inventory = await tx.inventory.findMany({
      where: {
        storeId: this.key,
        productId: { in: body.items.map((line) => line.id) },
      },
      include: { Product: true },
    });
    const reservations = await require("./allocations.cjs").reserved(tx);
    const products = Object.create(null);
    for (const { productId, units, Product } of inventory) {
      const product = this.state.products[productId];
      if (product && !Product.hidden)
        products[productId] = {
          ...product,
          stock: units - (reservations[productId] || 0),
        };
    }
    return { ...this.state, products };
  }

  async append(id, kind, prepare, register, metadataFor, received) {
    const result = await this.db.$transaction(async (tx) => {
      if (metadataFor) {
        const prior = await tx.entry.findUnique({
          where: { id },
          include: { command: true },
        });
        if (prior) {
          if (received)
            throw Object.assign(
              Error("Approval ID conflicts with an existing command"),
              { status: 409 },
            );
          const saved = JSON.parse(prior.payload);
          const metadata = metadataFor(saved);
          if (
            prior.kind !== kind ||
            prior.register !== register ||
            prior.store !== this.key ||
            (prior.command &&
              (prior.command.requestHash !== metadata.requestHash ||
                prior.command.counterId !== metadata.counterId))
          )
            throw Object.assign(Error("Conflicting operation ID"), {
              status: 409,
            });
          return { data: saved };
        }
        // Prices, restrictions and loyalty rules come from the replayed ledger.
        // Never use that snapshot if another writer has advanced SQLite.
        const head = await tx.entry.findFirst({
          orderBy: { seq: "desc" },
          select: { seq: true },
        });
        if (head?.seq !== this.seq)
          throw Error("Store ledger changed. Restart the store server.");
      }
      const data = await prepare(tx);
      const entry = {
        id,
        seq: this.seq + 1,
        writer: this.writer,
        store: this.key,
        register,
        time: data.isolated ? data.time : new Date().toISOString(),
        kind,
        payload: JSON.stringify(data),
      };
      await tx.entry.create({ data: entry });
      if (metadataFor)
        await tx.commandMetadata.create({ data: { id, ...metadataFor(data) } });
      await require("./projection.cjs").project(tx, entry, data, true);
      if (
        kind === "product" &&
        this.state.products[data.id]?.price !== undefined &&
        this.state.products[data.id].price !== data.price
      ) {
        await require("./staff.cjs").audit(
          tx,
          { id: data.actorId, username: data.employee ?? "Cloud update" },
          "Price change " +
            data.id +
            ": " +
            this.state.products[data.id].price +
            " to " +
            data.price +
            " cents",
          register,
        );
      }
      if (data.actorId) {
        await tx.$executeRawUnsafe(
          "UPDATE AuditLog SET actorId=? WHERE id=?",
          data.actorId,
          id,
        );
        if (kind === "open")
          await tx.$executeRawUnsafe(
            "UPDATE Shift SET operatorId=? WHERE id=?",
            data.actorId,
            data.id,
          );
      }
      if (kind === "sale" && data.approverId)
        await tx.$executeRawUnsafe(
          "UPDATE ManagerApproval SET approverId=? WHERE saleId=?",
          data.approverId,
          data.id,
        );
      if (kind === "payout" && data.bill)
        await tx.$executeRawUnsafe(
          "UPDATE Payout SET vendorId=(SELECT vendorId FROM VendorBill WHERE id=?) WHERE id=?",
          data.bill,
          id,
        );
      if (kind === "sale" && !data.isolated)
        await tx.$executeRawUnsafe(
          "DELETE FROM CartDraft WHERE registerId=?",
          register,
        );
      if (received) await tx.receivedUpdate.create({ data: received });
      return { entry, data };
    });
    if (result.entry) {
      apply(this.state, kind, JSON.parse(result.entry.payload), register);
      this.seq = result.entry.seq;
    }
    return result.data;
  }

  command(id, kind, body, register, counterId = null, approve = null) {
    // Reuse the committed approval for duplicate requests. Never hash or persist the PIN.
    const metadataFor = (sale) => ({
      counterId,
      requestHash: fingerprint(
        approve
          ? {
              ...body,
              approvedBy: sale.approvedBy,
              approverId: sale.approverId,
            }
          : body,
      ),
    });
    const prepare = async (tx) => {
      const state =
        kind === "sale"
          ? await this.checkoutState(tx, body, register, counterId)
          : this.state;
      if (
        kind === "bill" &&
        [
          ...Object.values(state.bills),
          ...Object.values(state.purchases).filter((x) => x.kind === "INV"),
        ].some(
          (x) =>
            x.vendor === body.vendor &&
            x.invoice.toLowerCase() === body.invoice?.trim().toLowerCase(),
        )
      )
        throw Error("Duplicate invoice");
      const input = approve ? { ...body, ...(await approve(tx)) } : body;
      return {
        ...(kind === "purchase"
          ? require("./purchasing.cjs").decide(
              state,
              input,
              this.key,
              register,
              id,
              new Date().toISOString(),
              this.seq + 1,
            )
          : kind === "vendor"
            ? require("./purchasing.cjs").vendor(
                state,
                input,
                this.key,
                new Date().toISOString(),
              )
            : decide(state, kind, input, register, new Date().toISOString())),
        employee: body.employee ?? null,
        actorId: body.actorId ?? null,
        approverId: kind === "sale" ? (input.approverId ?? null) : null,
      };
    };
    const run = () => this.append(id, kind, prepare, register, metadataFor);
    const result = this.tail.then(run);
    this.tail = result.catch(() => {});
    return result;
  }
  receive(update) {
    const run = async () => {
      const { cursor, id, kind, baseVersion, productId, patch } = update;
      const received = {
        cursor,
        id,
        kind,
        status: "applied",
        body: JSON.stringify(update),
        receivedAt: new Date().toISOString(),
      };
      const register = this.registers[0];
      const prepare = () => {
        try {
          require("../../../packages/shared/updates.cjs").validateUpdate(
            update,
            this.key,
          );
          const product = kind === "product";
          const old = product
            ? this.state.products[productId]
            : this.state.settings;
          const current = old?.version ?? 0;
          if (current !== baseVersion)
            throw Object.assign(
              Error(
                "Version conflict for " +
                  (product ? productId : "settings") +
                  ": expected " +
                  baseVersion +
                  ", current " +
                  current,
              ),
              { status: 409 },
            );
          const input = { ...old, ...patch };
          if (product) {
            // Only the local stock ledger may set inventory. Reprice automatic packs.
            input.stock = old?.stock ?? 0;
            if (!patch.packs && old?.packs)
              input.packs = old.packs.map((p) =>
                p.automatic ? { ...p, price: null } : p,
              );
          }
          const data = decide(
            this.state,
            product ? "product" : "settings",
            input,
            register,
            received.receivedAt,
          );
          if (product && !old) data.id = productId;
          return { ...data, employee: "Cloud approval", approvalId: id };
        } catch (e) {
          if (e.status !== 409) e.invalidUpdate = true;
          throw e;
        }
      };
      try {
        await this.append(
          id,
          kind === "product" ? "product" : "settings",
          prepare,
          register,
          () => ({ requestHash: fingerprint(update), counterId: null }),
          received,
        );
      } catch (e) {
        if (e.status !== 409 && !e.invalidUpdate) throw e;
        await this.db.receivedUpdate.create({
          data: {
            ...received,
            status: "review",
            detail:
              e.status === 409
                ? e.message
                : "Invalid approved patch. Check fields and barcodes.",
          },
        });
      }
    };
    const result = this.tail.then(run);
    this.tail = result.catch(() => {});
    return result;
  }
  async history(id) {
    const rows = await this.db.$queryRawUnsafe(
      "SELECT time,reason,delta FROM StockMovement WHERE productId=? ORDER BY time DESC LIMIT 100",
      id,
    );
    return rows.map((row) => ({
      time: row.time,
      action: row.reason,
      detail: String(row.delta) + " units",
    }));
  }
  async stop() {
    await this.worker?.stop();
    await this.tail;
    await this.db.$disconnect();
  }
}
module.exports = { Store };
