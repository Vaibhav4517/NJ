CREATE TRIGGER IF NOT EXISTS receipt_no_update
BEFORE UPDATE ON Receipt
BEGIN
  SELECT RAISE(ABORT, 'Receipt snapshots are immutable');
END;

CREATE TRIGGER IF NOT EXISTS receipt_no_delete
BEFORE DELETE ON Receipt
BEGIN
  SELECT RAISE(ABORT, 'Receipt snapshots are immutable');
END;
