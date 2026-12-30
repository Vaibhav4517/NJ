# Purchasing API

Use the existing authenticated store session, counter UUID and X-POS-Session header. The base is /api/{store}/{register}. Only managers and admins can access the LAN purchasing routes. All monetary request fields are integer cents.

GET /purchasing accepts vendor, term, search, kind, check, pending, from, to, status and offset. Document and bill pages contain up to 40 rows. GET /purchasing?document=UUID includes recent revisions and mail status. Add &pdf=1 for a base64 PDF. GET /purchasing?report=Statement&vendor=UUID returns report rows. Use reportNames from the first response. CSV export requests all matching rows using csv=1.

POST /action/vendor uses the existing envelope with name, contact, days, terms, optional opening and effective date. POST /action/purchase expects a new UUID for each new operation. On transport failure retry the same ID and body. Example data objects follow. Replace identifiers with actual store records.

```json
[
 {"op":"order","vendor":"VENDOR_UUID","lines":[{"product":"P1","barcode":"03001","qty":10,"cost":22350}]},
 {"op":"approve","vendor":"VENDOR_UUID","ref":"PO_UUID","revision":1},
 {"op":"receive","vendor":"VENDOR_UUID","ref":"PO_UUID","revision":2,"lines":[{"delivered":10,"damaged":2,"rejected":0}]},
 {"op":"invoice","vendor":"VENDOR_UUID","invoice":"INV-17","invoiceDate":"2026-12-01","lines":[{"receipt":"GRN_UUID","index":0,"qty":8,"cost":22350}]},
 {"op":"pay","vendor":"VENDOR_UUID","method":"ACH","amount":40000,"lines":[{"bill":"BILL_UUID","amount":40000}]}
]
```

Wrap one object per call as `{id, data}`. Responses include docs, bills, moves and links. Receipt indexes start at zero. The first document is the current workflow result. Receiving returns the GRN first and updated order second. Other operations include split (provide zero-based index and notes), amend, sent, cancel, close, discrepancy, saveReceiving, invoiceDraft, voidBill, check, reverse, return, credit, replacement and email. Supply the latest revision on transitions and a reason in notes. Validation errors require review before starting a new command. No endpoint initiates a bank transfer.
