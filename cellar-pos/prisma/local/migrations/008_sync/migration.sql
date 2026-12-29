-- CreateTable
CREATE TABLE "SyncDelivery" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "parentId" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "position" INTEGER NOT NULL,
    "body" TEXT NOT NULL,
    "acknowledgedAt" TEXT,
    "outcome" TEXT,
    CONSTRAINT "SyncDelivery_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "SyncEvent" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

-- CreateTable
CREATE TABLE "SyncProgress" (
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "direction" TEXT NOT NULL PRIMARY KEY,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "retryAt" TEXT,
    "problem" TEXT,
    "eventId" TEXT,
    "lastSuccess" TEXT
);

-- CreateTable
CREATE TABLE "ReceivedUpdate" (
    "cursor" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "detail" TEXT,
    "body" TEXT NOT NULL,
    "receivedAt" TEXT NOT NULL,
    "resolvedBy" TEXT,
    "resolvedAt" TEXT
);

-- CreateIndex
CREATE INDEX "SyncDelivery_acknowledgedAt_sequence_position_idx" ON "SyncDelivery"("acknowledgedAt", "sequence", "position");

-- CreateIndex
CREATE INDEX "SyncDelivery_parentId_idx" ON "SyncDelivery"("parentId");

-- CreateIndex
CREATE UNIQUE INDEX "SyncDelivery_sequence_position_key" ON "SyncDelivery"("sequence", "position");

-- CreateIndex
CREATE UNIQUE INDEX "ReceivedUpdate_id_key" ON "ReceivedUpdate"("id");
