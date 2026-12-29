-- CreateTable
CREATE TABLE "StoreBinding" (
    "slot" INTEGER NOT NULL DEFAULT 1,
    "store" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StoreBinding_singleton" CHECK ("slot" = 1),
    CONSTRAINT "StoreBinding_pkey" PRIMARY KEY ("slot")
);

-- CreateTable
CREATE TABLE "SyncEvent" (
    "id" TEXT NOT NULL,
    "store" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "register" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "payload" JSONB NOT NULL,

    CONSTRAINT "SyncEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InventoryMovement" (
    "eventId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "delta" INTEGER NOT NULL,

    CONSTRAINT "InventoryMovement_pkey" PRIMARY KEY ("eventId")
);

-- CreateTable
CREATE TABLE "ShiftClose" (
    "eventId" TEXT NOT NULL,
    "shiftId" TEXT NOT NULL,
    "expectedCents" INTEGER NOT NULL,
    "countedCents" INTEGER NOT NULL,

    CONSTRAINT "ShiftClose_pkey" PRIMARY KEY ("eventId")
);

-- CreateTable
CREATE TABLE "SyncAudit" (
    "id" BIGSERIAL NOT NULL,
    "store" TEXT NOT NULL,
    "eventId" TEXT,
    "outcome" TEXT NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SyncAudit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "StoreBinding_store_key" ON "StoreBinding"("store");

-- CreateIndex
CREATE INDEX "SyncEvent_type_occurredAt_idx" ON "SyncEvent"("type", "occurredAt");

-- CreateIndex
CREATE INDEX "SyncEvent_receivedAt_id_idx" ON "SyncEvent"("receivedAt", "id");

-- CreateIndex
CREATE INDEX "InventoryMovement_productId_idx" ON "InventoryMovement"("productId");

-- CreateIndex
CREATE UNIQUE INDEX "ShiftClose_shiftId_key" ON "ShiftClose"("shiftId");

-- CreateIndex
CREATE INDEX "SyncAudit_eventId_recordedAt_idx" ON "SyncAudit"("eventId", "recordedAt");

-- CreateIndex
CREATE INDEX "SyncAudit_recordedAt_idx" ON "SyncAudit"("recordedAt");

-- AddForeignKey
ALTER TABLE "SyncEvent" ADD CONSTRAINT "SyncEvent_store_fkey" FOREIGN KEY ("store") REFERENCES "StoreBinding"("store") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "InventoryMovement" ADD CONSTRAINT "InventoryMovement_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "SyncEvent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShiftClose" ADD CONSTRAINT "ShiftClose_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "SyncEvent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SyncAudit" ADD CONSTRAINT "SyncAudit_store_fkey" FOREIGN KEY ("store") REFERENCES "StoreBinding"("store") ON DELETE RESTRICT ON UPDATE RESTRICT;
