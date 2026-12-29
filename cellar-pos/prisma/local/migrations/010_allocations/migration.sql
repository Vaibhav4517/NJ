CREATE TABLE AllocationDevice (
 counterId TEXT PRIMARY KEY NOT NULL REFERENCES Counter(id),
 fingerprint TEXT NOT NULL UNIQUE,
 registerId TEXT NOT NULL,
 frozen INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE AllocationOperator (
 sessionId TEXT PRIMARY KEY NOT NULL REFERENCES Session(id),
 counterId TEXT NOT NULL REFERENCES AllocationDevice(counterId),
 username TEXT NOT NULL
);
CREATE TABLE StockAllocation (
 id TEXT PRIMARY KEY NOT NULL,
 counterId TEXT NOT NULL REFERENCES AllocationDevice(counterId),
 productId TEXT NOT NULL REFERENCES Inventory(productId),
 registerId TEXT NOT NULL,
 shiftId TEXT NOT NULL,
 issued INTEGER NOT NULL CHECK(issued>0),
 remaining INTEGER NOT NULL CHECK(remaining BETWEEN 0 AND issued),
 terms TEXT NOT NULL,
 created TEXT NOT NULL
);
CREATE UNIQUE INDEX ActiveAllocation ON StockAllocation(counterId,productId) WHERE remaining>0;
CREATE INDEX ReservedProduct ON StockAllocation(productId,remaining);
CREATE TABLE AllocationAction (
 id TEXT PRIMARY KEY NOT NULL, counterId TEXT NOT NULL,
 actor TEXT NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL, created TEXT NOT NULL
);
CREATE TABLE AllocationReview (
 id TEXT PRIMARY KEY NOT NULL, counterId TEXT NOT NULL, body TEXT NOT NULL,
 reason TEXT NOT NULL, created TEXT NOT NULL, resolution TEXT, reviewer TEXT
);
CREATE INDEX OpenAllocationReviews ON AllocationReview(resolution,created);
CREATE TRIGGER ProtectReservations BEFORE UPDATE OF units ON Inventory
WHEN NEW.units < (SELECT coalesce(sum(remaining),0) FROM StockAllocation WHERE productId=NEW.productId)
BEGIN SELECT RAISE(ABORT,'Stock reserved for counters'); END;
