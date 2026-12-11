# Customer details on sales and return documents

## Customer directory

Sales can add and edit contact records under **Bán hàng → Khách hàng**. A contact stores a generated code, name, phone and optional default address. A shared phone may identify multiple records. Editing a contact leaves the name, phone and address saved on prior sales orders intact. [Customer routes](../../../src/modules/customers/customer.routes.js) · [Customer service](../../../src/modules/customers/customer.service.js)

| Method | Route | Permission | Request | Success |
|---|---|---|---|---|
| GET | /api/customers | customer:read | Optional search up to 100 characters, page 1 to 10000 and limit 1 to 50. Defaults are page 1 and limit 20. | 200 with data.items, data.total, data.page and data.limit. |
| POST | /api/customers | customer:create | Contact fields. | 201 with the contact in data. |
| PUT | /api/customers/:id | customer:update | Contact fields and expectedUpdatedAt, the ISO timestamp from the last read. | 200 with the updated contact in data. |

The contact write body requires a trimmed name of 1 to 160 characters and a phone with up to 30 input characters. The backend strips phone separators and normalizes Vietnamese +84 and 0084 forms. The result must have 8 to 15 digits. Omit address, send null, or send a blank address to clear it. A supplied address accepts up to 500 characters. Each contact response includes id, _id, code, name, phone, address and updatedAt. Create and update responses also include createdAt. Older records may omit address. Invalid fields return 400, missing authentication returns 401, missing permission returns 403, and update returns 404 for a missing ID or 409 for a stale timestamp.

The SIMPLE order form can select or add a customer inline. SIMPLE create and draft update accept optional customerId and continue to accept the order's contact details as snapshots. Omission preserves the draft's existing customer link. Sending null clears the link. The server validates a newly selected ID. Orders entered with contact text alone remain supported. [Sales order input](../../../src/modules/sales-orders/sales.validation.js) · [Draft snapshots](../../../src/modules/sales-orders/sales-draft.service.js)

See the [customer return source and receipt contract](RETURN_WORKFLOWS_NATIVE.md#phone-search-and-direct-receiving) for phone lookup, handling of older sales, and the stock posting step.

## Customer details on documents — 18 November 2026

User decision: customers are not managed as catalogue records. New sales orders require `customerName` (1–160 characters) and allow `customerPhone` (up to 30 characters); the delivery address remains on the order. Creating an order does not query or create a Customer. Sales options return an empty compatibility `customers` array.

Customer-return creation uses a posted SALE Goods Issue line or a verified historical delivery, without a `customerId` or customer catalogue lookup. It works when no Sales Order exists. The server uses customer details on the source when available; otherwise the requester supplies `customerName` (1–160 characters). An order-linked return can combine issue lines from the same purchase request, handling warehouse and intake mode. Standalone and verified historical returns each use one source document. For SO-linked issues, the cap is confirmed customer-received quantity; standalone issues use the effective posted issue quantity less posted undelivered receipts and outstanding failed-delivery claims. CR claims reduce both caps. Warehouse access, source ownership/permissions, evidence, versions and idempotency remain enforced.

Historical verification requires customer name text and optional phone from the external document; verification/evidence remains mandatory. New historical sources with customer snapshots use the current inspection/acceptance/receipt flow without custody. Previously stored sources and custody ledgers retain their legacy behavior. Optional legacy customerId fields and the Customer collection remain readable; no records or collections are deleted or backfilled. Deploy FE and BE together; old clients sending customerId to new creation endpoints must update.

Validation: focused sales/return contract tests and the local direct-sales transaction test passed using an isolated database on the local rs0 replica set (port 27017). The transaction fixture creates a new sale and return with no Customer record, and separately verifies legacy custody compatibility. No Atlas write or migration was performed.
