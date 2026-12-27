CREATE TABLE "Entry" ("seq" INTEGER NOT NULL PRIMARY KEY, "id" TEXT NOT NULL, "writer" TEXT NOT NULL, "store" TEXT NOT NULL, "register" TEXT NOT NULL, "time" TEXT NOT NULL, "kind" TEXT NOT NULL, "payload" TEXT NOT NULL);
CREATE UNIQUE INDEX "Entry_id_key" ON "Entry"("id");
