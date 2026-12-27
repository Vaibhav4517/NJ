-- AlterTable
ALTER TABLE "SyncEvent" ADD COLUMN "acknowledgedAt" DATETIME;

-- CreateTable
CREATE TABLE "Counter" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "storeId" TEXT NOT NULL,
    "registeredAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Counter_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "CommandMetadata" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "counterId" TEXT,
    "requestHash" TEXT NOT NULL,
    CONSTRAINT "CommandMetadata_id_fkey" FOREIGN KEY ("id") REFERENCES "Entry" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "CommandMetadata_counterId_fkey" FOREIGN KEY ("counterId") REFERENCES "Counter" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "Counter_storeId_idx" ON "Counter"("storeId");

-- CreateIndex
CREATE INDEX "CommandMetadata_counterId_idx" ON "CommandMetadata"("counterId");

-- CreateIndex
CREATE INDEX "Customer_name_idx" ON "Customer"("name");

-- CreateIndex
CREATE INDEX "Payment_saleId_idx" ON "Payment"("saleId");

-- CreateIndex
CREATE INDEX "Product_name_idx" ON "Product"("name");

-- CreateIndex
CREATE INDEX "Product_categoryId_hidden_name_idx" ON "Product"("categoryId", "hidden", "name");

-- CreateIndex
CREATE INDEX "SaleItem_saleId_idx" ON "SaleItem"("saleId");

-- CreateIndex
CREATE INDEX "SyncEvent_acknowledgedAt_version_idx" ON "SyncEvent"("acknowledgedAt", "version");

