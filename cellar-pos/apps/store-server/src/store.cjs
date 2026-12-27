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
  constructor(key, directory, url, registers = ["R1", "R2"]) {
    this.key = key;
    this.registers = registers;
    this.db = new Local({
      datasourceUrl:
        "file:" + path.join(directory, key + ".db").replaceAll("\\", "/"),
    });
    this.remote = null;
    if (url) {
      const { PrismaClient: Cloud } = require("../../../generated/cloud-api");
      this.remote = new Cloud({ datasourceUrl: url });
    }
    this.state = initial();
    this.seq = 0;
    this.sent = 0;
    this.tail = Promise.resolve();
    this.paused = new Set();
    this.status = this.remote ? "Waiting for sync" : "Local only";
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
        seedCatalog ? seed() : [],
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
  async append(id, kind, data, register, metadata) {
    const entry = {
      id,
      seq: this.seq + 1,
      writer: this.writer,
      store: this.key,
      register,
      time: new Date().toISOString(),
      kind,
      payload: JSON.stringify(data),
    };
    await this.db.$transaction(async (tx) => {
      await tx.entry.create({ data: entry });
      if (metadata)
        await tx.commandMetadata.create({ data: { id, ...metadata } });
      await require("./projection.cjs").project(tx, entry, data, true);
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
      if (kind === "sale")
        await tx.$executeRawUnsafe(
          "DELETE FROM CartDraft WHERE registerId=?",
          register,
        );
    });
    apply(this.state, kind, JSON.parse(entry.payload), register);
    this.seq = entry.seq;
    return data;
  }
  command(id, kind, body, register, counterId = null) {
    const requestHash = fingerprint(body);
    const run = async () => {
      const prior = await this.db.entry.findUnique({
        where: { id },
        include: { command: true },
      });
      if (prior) {
        if (
          prior.kind !== kind ||
          prior.register !== register ||
          (prior.command &&
            (prior.command.requestHash !== requestHash ||
              prior.command.counterId !== counterId))
        )
          throw Object.assign(Error("Conflicting operation ID"), {
            status: 409,
          });
        return JSON.parse(prior.payload);
      }
      return this.append(
        id,
        kind,
        {
          ...decide(this.state, kind, body, register, new Date().toISOString()),
          employee: body.employee ?? null,
          actorId: body.actorId ?? null,
          approverId: kind === "sale" ? (body.approverId ?? null) : null,
        },
        register,
        { requestHash, counterId },
      );
    };
    const result = this.tail.then(run);
    this.tail = result.catch(() => {});
    return result;
  }
  async sync() {
    if (!this.remote || this.syncing) return;
    this.syncing = true;
    try {
      // Registers sync independently so pausing one till does not block the other.
      let sent = 0;
      for (const register of this.registers) {
        const last = await this.remote.entry.findFirst({
          where: { register },
          orderBy: { seq: "desc" },
        });
        if (last) {
          const local = await this.db.entry.findUnique({
            where: { seq: last.seq },
          });
          if (
            last.writer !== this.writer ||
            last.store !== this.key ||
            last.id !== local?.id
          ) {
            this.status = "Database belongs to another ledger";
            return;
          }
        }
      }
      for (const register of this.registers) {
        if (this.paused.has(register)) continue;
        const last = await this.remote.entry.findFirst({
          where: { register },
          orderBy: { seq: "desc" },
        });
        const batch = await this.db.entry.findMany({
          where: { register, seq: { gt: last?.seq ?? 0 } },
          orderBy: { seq: "asc" },
          take: 200,
        });
        if (batch.length) await this.remote.entry.createMany({ data: batch });
      }
      sent = await this.remote.entry.count();
      this.sent = sent;
      this.status = this.sent === this.seq ? "Synced" : "Queued";
    } catch {
      this.status = "Sync unavailable";
    } finally {
      this.syncing = false;
    }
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
    await this.tail;
    await this.db.$disconnect();
    await this.remote?.$disconnect();
  }
}
module.exports = { Store };
