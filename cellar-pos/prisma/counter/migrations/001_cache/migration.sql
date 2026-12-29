CREATE TABLE Device (
  id INTEGER PRIMARY KEY CHECK(id=1),
  storeId TEXT NOT NULL, counterId TEXT NOT NULL, serverOrigin TEXT NOT NULL,
  revision TEXT, lastSuccess BIGINT, taxSettings TEXT
);
CREATE TABLE CachedProduct (
  id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL COLLATE NOCASE,
  searchText TEXT NOT NULL, price INTEGER NOT NULL, taxRate INTEGER,
  restricted INTEGER NOT NULL, hidden INTEGER NOT NULL, snapshot TEXT NOT NULL
);
CREATE INDEX ProductName ON CachedProduct(name);
CREATE TABLE CachedBarcode (
  barcode TEXT PRIMARY KEY NOT NULL,
  productId TEXT NOT NULL REFERENCES CachedProduct(id) ON DELETE CASCADE,
  units INTEGER NOT NULL, price INTEGER NOT NULL
);
CREATE INDEX BarcodeProduct ON CachedBarcode(productId);
CREATE TABLE Draft (registerId TEXT PRIMARY KEY NOT NULL, cart TEXT NOT NULL, updated BIGINT NOT NULL);
CREATE TABLE ReceiptCopy (
  id TEXT PRIMARY KEY NOT NULL, registerId TEXT NOT NULL, soldAt TEXT NOT NULL, snapshot TEXT NOT NULL
);
CREATE INDEX RecentReceipt ON ReceiptCopy(registerId, soldAt DESC);
CREATE TABLE PendingOperation (
  id TEXT PRIMARY KEY NOT NULL, registerId TEXT NOT NULL, staff TEXT NOT NULL,
  kind TEXT NOT NULL, status TEXT NOT NULL, payload TEXT NOT NULL,
  allocationId TEXT, allocationVersion INTEGER, created BIGINT NOT NULL
);
CREATE INDEX PendingQueue ON PendingOperation(status, created);
CREATE UNIQUE INDEX UnconfirmedCheckout ON PendingOperation(registerId) WHERE kind='checkout' AND status='unconfirmed';
PRAGMA user_version=1;
