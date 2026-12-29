-- CreateTable
CREATE TABLE "ApprovedUpdate" (
    "cursor" SERIAL NOT NULL,
    "id" TEXT NOT NULL,
    "store" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "productId" TEXT,
    "baseVersion" INTEGER NOT NULL,
    "patch" JSONB NOT NULL,
    "approvedBy" TEXT NOT NULL,
    "approvedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApprovedUpdate_pkey" PRIMARY KEY ("cursor")
);

-- CreateIndex
CREATE UNIQUE INDEX "ApprovedUpdate_id_key" ON "ApprovedUpdate"("id");

-- AddForeignKey
ALTER TABLE "ApprovedUpdate" ADD CONSTRAINT "ApprovedUpdate_store_fkey" FOREIGN KEY ("store") REFERENCES "StoreBinding"("store") ON DELETE RESTRICT ON UPDATE RESTRICT;
