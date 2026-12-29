CREATE TABLE Installation (id INTEGER PRIMARY KEY CHECK(id=1), secret TEXT NOT NULL);
CREATE TABLE LocalAllocation (
 id TEXT PRIMARY KEY NOT NULL, registerId TEXT NOT NULL, productId TEXT NOT NULL,
 shiftId TEXT NOT NULL, remaining INTEGER NOT NULL CHECK(remaining>=0), terms TEXT NOT NULL
);
CREATE INDEX LocalBalance ON LocalAllocation(registerId,remaining);
CREATE TABLE IsolatedReceipt (
 id TEXT PRIMARY KEY NOT NULL, registerId TEXT NOT NULL, soldAt TEXT NOT NULL,
 request TEXT NOT NULL, snapshot TEXT NOT NULL
);
CREATE INDEX IsolatedTime ON IsolatedReceipt(registerId,soldAt);
CREATE TABLE IsolatedOutbox (
 seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, body TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending', detail TEXT, acknowledged TEXT
);
CREATE INDEX IsolatedPending ON IsolatedOutbox(status,seq);
PRAGMA user_version=2;
CREATE TRIGGER ImmutableIsolatedSale BEFORE UPDATE ON IsolatedReceipt BEGIN SELECT RAISE(ABORT,'Immutable sale'); END;
CREATE TRIGGER RetainIsolatedSale BEFORE DELETE ON IsolatedReceipt BEGIN SELECT RAISE(ABORT,'Immutable sale'); END;
