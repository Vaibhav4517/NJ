-- CreateTable
CREATE TABLE "StoreSnapshot" (
    "store" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUpload" TIMESTAMP(3),
    "pending" INTEGER NOT NULL,
    "needsReview" BOOLEAN NOT NULL,
    "lowStock" JSONB NOT NULL,

    CONSTRAINT "StoreSnapshot_pkey" PRIMARY KEY ("store")
);

-- AddForeignKey
ALTER TABLE "StoreSnapshot" ADD CONSTRAINT "StoreSnapshot_store_fkey" FOREIGN KEY ("store") REFERENCES "StoreBinding"("store") ON DELETE RESTRICT ON UPDATE RESTRICT;
