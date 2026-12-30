# Vendor mail

Leave SMTP_ENABLED=false for development. Email requests remain queued on the private store server. Automated tests inject an in-memory sendMail transport and use reserved example.test addresses.

On an authorized host configure SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM and optionally STORE_ADDRESS in apps/store-server/.env. Use port 465 for implicit TLS or 587 for required STARTTLS. Protect the file and backups. Inspect queued requests before enabling SMTP_ENABLED=true and restarting the store server. Enabling delivery processes existing requests.

Preview a document, expand Email PDF, confirm the address and edit the subject and message. Sent means the SMTP server accepted the message. It does not guarantee inbox delivery. Temporary connection failures retry with backoff. Failed and Delivery Unknown require manual review. Check provider logs using the command UUID with @cellar.local before resending. Resend is a new confirmed message. An interrupted Sending attempt becomes Delivery Unknown on startup. Never resend unverified restored messages automatically.
