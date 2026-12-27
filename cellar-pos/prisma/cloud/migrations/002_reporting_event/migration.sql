CREATE TABLE "ReportingEvent" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "store" TEXT NOT NULL,
  "register" TEXT NOT NULL,
  "occurredAt" TIMESTAMP(3) NOT NULL,
  "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "totalCents" INTEGER NOT NULL
);
CREATE INDEX "ReportingEvent_store_occurredAt_idx" ON "ReportingEvent"("store", "occurredAt");
