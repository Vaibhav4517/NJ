CREATE TABLE AccessGrant (
  userId TEXT NOT NULL,
  storeId TEXT NOT NULL,
  validUntil TEXT NOT NULL,
  lastStep INTEGER NOT NULL DEFAULT -1,
  PRIMARY KEY(userId,storeId),
  FOREIGN KEY(userId,storeId) REFERENCES UserStore(userId,storeId) ON DELETE CASCADE
);
INSERT INTO AccessGrant(userId,storeId,validUntil)
SELECT userId,storeId,strftime('%Y-%m-%dT%H:%M:%fZ','now','+30 days') FROM UserStore;
CREATE TABLE SecurityEvent (
  id TEXT PRIMARY KEY NOT NULL,
  employee TEXT,
  actorId TEXT,
  action TEXT NOT NULL,
  registerId TEXT NOT NULL,
  time TEXT NOT NULL
);
CREATE INDEX SecurityEvent_time ON SecurityEvent(time);
