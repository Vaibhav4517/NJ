CREATE TABLE IF NOT EXISTS "User" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "username" TEXT NOT NULL UNIQUE,
  "passwordHash" TEXT NOT NULL,
  "pinHash" TEXT,
  "role" TEXT NOT NULL REFERENCES Role(id),
  "register" TEXT,
  "enabled" BOOLEAN NOT NULL DEFAULT true
);
