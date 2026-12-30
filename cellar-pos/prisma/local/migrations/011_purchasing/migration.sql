CREATE TABLE PurchaseDocument (
 id TEXT PRIMARY KEY NOT NULL, vendorId TEXT NOT NULL REFERENCES Vendor(id),
 number TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, status TEXT NOT NULL,
 time TEXT NOT NULL, body TEXT NOT NULL, checkKey TEXT UNIQUE
);
CREATE INDEX PurchaseDocument_vendorId_kind_time_idx ON PurchaseDocument(vendorId,kind,time);
CREATE INDEX PurchaseDocument_status_time_idx ON PurchaseDocument(status,time);
CREATE INDEX Vendor_name_idx ON Vendor(name);
CREATE INDEX VendorBill_due_idx ON VendorBill(due);
CREATE TABLE VendorProduct (
 vendorId TEXT NOT NULL REFERENCES Vendor(id), productId TEXT NOT NULL REFERENCES Product(id),
 barcode TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(vendorId,productId,barcode)
);
CREATE INDEX VendorProduct_productId_idx ON VendorProduct(productId);
CREATE TABLE PurchaseAllocation (
 paymentId TEXT NOT NULL REFERENCES PurchaseDocument(id), billId TEXT NOT NULL REFERENCES VendorBill(id),
 amount INTEGER NOT NULL CHECK(amount>0), PRIMARY KEY(paymentId,billId)
);
CREATE TABLE EmailOutbox (
 id TEXT PRIMARY KEY NOT NULL REFERENCES Entry(id), documentId TEXT NOT NULL REFERENCES PurchaseDocument(id),
 recipient TEXT NOT NULL, subject TEXT NOT NULL, message TEXT NOT NULL, snapshot TEXT NOT NULL,
 status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, nextTry TEXT NOT NULL
);
CREATE INDEX EmailOutbox_status_nextTry_idx ON EmailOutbox(status,nextTry);
