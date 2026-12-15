## Return lists and quantities

Customer Return and Supplier Return use the purchasing filter bar. On phones, open **Bộ lọc** to search or clear filters. Selecting a status filters the list. Opening a record and returning to the list preserves the search, status and page.

Supplier Return shows the stock order stages from draft and owner review through picking, packing and completion. Posting the issue completes the order. The list omits the former agreement and acknowledgement queues. The supplier product lookup provides the base unit and available quantity before a lot is chosen. The request uses that unit. Picking uses the selected lot's packaging and sends the quantity in base units.

For Customer Return, the receipt counter counts the visible rows after a split. A carton row and a loose-piece row both count towards entry progress. Confirmation still groups quantities for the same source line and lot.

## Concurrent reads

The Customer Return list and detail, issue-line quantities and lot trace share matching reads only while a database request is pending in the same server process. Results and errors are discarded from the pending map on settlement. The list key includes the effective filter, including the creator for Sales. For Warehouse Staff, concurrent detail reads of the same Customer Return and warehouse assignment share the initial document lookup after checking read permission. Each caller still passes the warehouse and ownership checks before receiving data. Transactional reads bypass this lookup sharing. Sales links and action flags are evaluated for the caller. Trace requests are separated by role, warehouse assignments, lot, section, page and limit.

The source picker computes the posted total and lot quantities from one set of active transactions. Posting still validates the source within the write transaction. Lot trace combines the scoped collection scans with `$unionWith` and explicitly filters receipt kinds in each discriminator branch. Pagination still sorts by occurrence, creation time and ID.

GET requests for the Customer Return list and detail, workflow options, lot trace records and unread count use an 8 ms window to batch account and role reads. Each request verifies its own token and receives a separate account document. The batch is detached before the database call. No account or permission result is cached between batches. Return detail loads source links alongside related documents after checking access.

On direct navigation without query parameters, the app starts the matching RTK Query request for the Customer Return list, detail or lot trace during startup after checking route access. The production build starts this query from a separate module while the UI loads. The page reuses the same store entry. Customer Return list and detail requests use the high fetch priority hint. The Inter stylesheet loads without blocking the first render.

## Customer return list

`GET /customer-returns?compact=true` returns only `_id`, `documentNo`, `workflowStatus`, `createdAt` and `note` (when present) for table rows. The same filters, scope, ordering and pagination apply. Read sharing distinguishes compact and full results and price visibility. Omitting `compact` keeps full rows for other consumers, including receipt selection and Excel export.

`GET /customer-returns?search=PXB-MN1312-261213-000003&status=COMPLETED` matches the original sales goods issue number stored in the return line's `RETURN_SOURCE` link. Search also covers line reasons, return numbers and notes. Text matches are literal, case-insensitive substrings. Status, warehouse scope and Sales ownership still apply before pagination. The phone lookup on the creation form is separate.

## Phone search and direct receiving

The customer return creation screen starts with an empty order picker. **Tìm theo số điện thoại** searches within the caller's authorized sale and warehouse scope. It matches either the sale's saved phone or the linked customer's current phone. Multiple matching completed sales stay selectable. Selecting a sale fills the contact name, phone and address from the original order when recorded. Missing values can fall back to the linked customer. Source-specific links continue to open their authorized sale or goods issue directly.

Sales orders complete through their posted goods issues. The issue posting records the pickup quantity in the existing handover snapshot. Older sales that use delivery records retain their historical read-only customer-receipt evidence (write endpoints for failed deliveries — `POST /failed-deliveries`, `/:id/inspect`, `/:id/receipt` — are retired and return 404; `GET` endpoints stay read-only). Phone return lookup matches `COMPLETED` sales orders. The server caps a return against the lower of the stock quantity still effectively posted and the recorded eligible quantity. Cumulative claims and received quantities uphold the cap through partial returns, resubmission and concurrent requests. A request holds return allowance and has zero stock effect. [Source commands](../../../src/modules/return-workflows/native.service.js) · [Lookup](../../../src/modules/return-workflows/native.lookup.js)

The customer request form uses one expected receipt date and accepts cartons and loose pieces together for the selected source and lot. Separate allocations retain their original issue line and lot. **Đã nhận lại** shows net posted receipts after reversals. The sale-price snapshot and currency determine the line estimates where the sale recorded a positive price. Current sales carry no commercial price, so those requests show missing price information. The estimate has no payment effect. The accepted return stores the source price fields and the customer address when available.

Customer request creation and draft commands accept optional `cartonQtyBase` per line. It counts the base units entered as whole cartons. Send `"0"` for an explicitly loose quantity. A positive value must fit the line total and divide evenly by the selected lot's carton size. Request details return it under `details.cartonQtyBase`. Direct receipts record their own `cartonQtyBase` from the sealed portions actually received. Quantity limits, inventory postings and partial-return claims still use `qtyBase`.

**Tạo phiếu nhập kho** opens an approved customer return. Warehouse Staff enter received quantities by source line and lot. A saved draft keeps the sealed and loose entries editable on the request without moving stock. Posting combines portions with the same line and note into one receipt line while retaining their packaging breakdown.

The return order lookup accepts customerPhone, a complete phone of up to 30 characters, on GET /api/return-workflows/lookup with kind=return-orders. An empty request without a direct sale reference returns an empty result. The same phone filter on a customer-return sources lookup supports standalone and verified historical sources. Posted source lookups return returnAllowance.receivedQty as a decimal string. When priced, they also return salePrice with amount, unit, baseUnitsPerUnit and currencyCode.

For current ACCEPTED_ONLY returns, POST /api/customer-returns/:id/inspect with receiveNow: true, expectedVersion, idempotencyKey and the arrival lines requires both customer_return:inspect and customer_return:post. The [direct receipt service](../../../src/modules/return-workflows/direct-customer-return.js) records the arrival, posts accepted stock to the active STAGING location and opens a putaway task in one transaction. Warehouse Staff open **Cất hàng** from the posted receipt and confirm storage bins and quantities. A completed return may still have an open putaway task. Reversal of an eligible receipt cancels the untouched task and its requirement. Legacy inspection records remain available for traceability.

## Store stock supplier returns

Accounting creates a store stock order without a purchase order, receipt line, lot or bin reference. The product picker uses effective posted receipts to establish the supplier's catalogue. The return limit uses the lower of remaining eligible purchases and the selected warehouse's available good store stock. The server validates the limit when saving a draft and submitting. Draft or returned-for-revision orders can be edited and resubmitted by their Accounting creator. [Stock return service](../../../src/modules/return-workflows/supplier-stock-return.js)

The Owner approves the request before Warehouse can create the linked goods issue. Pick selects the actual product, lot, bin and quantity and reserves the selected stock. Pack uses the same staging rule as purchase receiving. It selects the active STAGING bin with the lowest code in the issuing warehouse, then moves and reserves the picked stock there. If the warehouse has no active staging bin, the return stays PICKED and the API returns 400. Warehouse clicks **Xuất kho** on the packed issue. The command posts the packed quantities and sets the return to COMPLETED in the same transaction. The posted goods issue is the record of the actual outbound quantity. Accounting can read the posted quantities and return price for reconciliation. The Owner can read the return price during approval. Warehouse reads physical quantities. The legacy receipt-linked agreement and acknowledgement workflow continues for its original records. [Supplier return diagram](../04_so_do/WMSD_Mainflows_VI_EN.drawio)

| Method | Route | Request fields | Permission and result |
|---|---|---|---|
| GET | /api/return-workflows/lookup | kind=supplier-stock-products, supplierId, warehouseId, optional search, page and limit. | Accounting with supplier_return:create. Returns product id, SKU, name, unit and availableQty. |
| POST | /api/supplier-returns | stockOrder: true, supplierId, warehouseId, note, idempotencyKey, lines and optional saveDraft: true. | Accounting with supplier_return:create. Creates DRAFT or PENDING_APPROVAL. |
| POST | /api/supplier-returns/:id/draft/edit or /draft/submit | Same order fields and expectedVersion. | Creator in DRAFT or REVISION_REQUIRED. Saves or submits the order. |
| POST | /api/supplier-returns/:id/review | expectedVersion, idempotencyKey, decision APPROVE or REVISE, reason on REVISE. | Owner with supplier_return:review. Moves to READY or REVISION_REQUIRED. |
| POST | /api/supplier-returns/:id/stock/issue | expectedVersion and idempotencyKey. | Warehouse with supplier_return:dispatch and goods_issue:create. Moves READY to ISSUE_DRAFT. |
| POST | /api/supplier-returns/:id/stock/pick | expectedVersion, idempotencyKey and lines with lineId, balanceId, qtyBase and optional cartonQtyBase. | Warehouse with supplier_return:dispatch. Moves ISSUE_DRAFT to PICKED. |
| POST | /api/supplier-returns/:id/stock/pack | expectedVersion and idempotencyKey. The old optional stagingLocationId is accepted for retries. The server resolves the destination for new commands. | Warehouse with supplier_return:dispatch. Moves PICKED to PACKED. |
| POST | /api/supplier-returns/:id/stock/post | expectedVersion and idempotencyKey. | Warehouse with supplier_return:dispatch. Moves PACKED to COMPLETED. |

Each order line requires productId, qtyBase and unitReturnPrice. Quantities and VND unit prices use decimal strings with up to six decimal places. Quantities are positive and prices can be zero. A request includes 1 to 100 distinct products. Pick allocations can split an item across eligible balances without exceeding the approved amount. The lookup accepts kind=balances, stockOrderPick=true, warehouseId and productId for these allocations. Commands return the versioned command receipt with resultRefs for the stock issue. Invalid or unavailable stock and invalid states return 400. Permission and warehouse checks can return 403, missing records return 404, and stale versions return 409. [Request validation](../../../src/modules/return-workflows/native.validation.js)

The supplier stock request shows the product's base unit next to quantity and return price per base unit. After Warehouse selects the lot and storage bin, the picking control uses the lot's carton size and catalogue unit. It sends the exact base-unit total in `qtyBase` and the entered sealed-carton portion in `cartonQtyBase`. Warehouse reserves and moves stock by the total base quantity. The posted issue records the carton subtotal from the sealed stock actually dispatched. Legacy request and issue lines can omit the carton subtotal.

The workflow router applies authentication, permissions and validation before calling the [return workflow controller](../../../src/modules/return-workflows/workflow.controller.js). The controller calls the read or write service and formats the HTTP response.


### Return requests and list filters

Customer and supplier return details share one layout from draft to completion. The header keeps the document number and permitted actions in the same place. **Thông tin chung** sits next to **Theo dõi tình trạng**, which shows the status, inspection rounds and posted stock documents. Draft stock links appear when available. Customer inspection replacements keep their original round number.

For a legacy receipt-linked return from store stock, the request header sets the warehouse and supplier. Each product row selects its own stock balance by lot and bin, then selects a source receipt line for that stock. Changing the balance clears the row's source, quantity, unit and defect hold. A store-stock draft can edit these selections and add or remove rows. Save changes to the source rows before sending so the review checks the saved lines and their current stock allowances. The create and draft endpoints continue to take `balanceId` per line.

The first tab, **Tiến độ mặt hàng**, shows quantities in the main table. Customer lines show quantity received into stock and quantity not yet brought in. Supplier lines show the agreed, dispatched, confirmed and remaining quantities. The row expander shows additional quantities and the line return reason when available. **Chứng từ liên quan** shows inspection rounds, their linked receipts or issues, and the stock document register with supplier acknowledgements. **Lịch sử & chứng cứ** shows activity, actor snapshots when available, evidence and supplier agreement history.

Item rows use the first image saved in the product catalog. Source lookup, the return detail response and its linked document lines expose it as `productImageUrl`. Standalone stock documents expose it as `productSpec.imageUrl`. Item rows show a SKU placeholder when the image is absent or fails to load.

The supplier agreement popup shows every request line with its item, lot, requested quantity and the quantity the supplier agrees to receive. Accounting enters an explicit quantity for each line and saves them together. The separate acknowledgement popup lets Accounting record an individual posted dispatch line or part of its quantity.

For editable drafts, **Sửa bản nháp** opens a separate `/returns/:id/edit` or `/supplier-returns/:id/edit` page. Save, submit or cancel returns to the request detail. The existing server permissions and draft commands also apply on the edit route.

The customer return creation and draft edit screens let Sales enter an optional contact number. The detail shows it under **Thông tin chung**. In the draft line table, **Lý do trả** aligns with **Số lượng đề nghị** and wraps longer reasons.

Customer return detail shows the general note under **Lý do / chứng từ nguồn**. The cancellation dialog collects its own reason. **Thu hồi đề nghị** is in the request toolbar whenever the current user can withdraw the request.

Supplier return detail follows the purchase order layout. The action bar sits above the general information and status panels. The progress, related documents and history tabs stay below them. Desktop uses tables and phones use per-line cards on the create and edit forms, the progress tab, and both the editable and saved warehouse inspection. These screens retain supplier sources, locations, agreement quantities and the original lot’s packaging units.

Supplier return detail shows the current agreement reference and links to readable purchase and custody receipts. Expanded dispatch rows in **Chứng từ liên quan** show each acknowledgement with its dispatch line, time, quantity, outcome, and note. The agreement history shows the verifier's display name when available.

The lists at `/returns`, `/supplier-returns` and `/defective-goods` show a **Kho** filter using the existing `warehouseId` parameter and warehouse permissions. Users can combine it with text search, status and other filters on the screen. Changing the warehouse resets pagination. **Xóa bộ lọc** clears all active filters. Excel export uses the selected warehouse. The retired `/failed-deliveries` route uses the same filter component when enabled.

The return request and inspection queues store search, filters and page in the URL. Links from a queue to a request or inspection carry those settings back through the list link. If an action removes the final row on the current request page, the list opens the last available page with the same filters.

### Customer-return request approval

A new customer-return request enters `PENDING_APPROVAL` on direct submission or on `POST /customer-returns/:id/draft/submit`. Submission reserves the source's remaining return allowance. Warehouse can start inspection only after approval changes the request to `OPEN`. Existing requests already in warehouse processing retain their status.

`POST /customer-returns/:id/review` requires the Owner role, `customer_return:review`, the current `expectedVersion` and an `idempotencyKey`. The request accepts `decision: "APPROVE"` for the complete submitted request or `decision: "REVISE"` with a nonblank `reason`. It accepts no quantity override. Approval leaves the submitted quantities unchanged. Returning for revision releases the reservation and moves the request to `REVISION_REQUIRED`. Only the original requester can edit, resubmit or cancel from that state. Resubmission revalidates and reserves the source allowance again. Pending requests can also be withdrawn by their creator.

Each review is recorded in `approval_history` with scope `CUSTOMER_RETURN_REQUEST`. Detail exposes the latest review as `requestReview`. Warehouse acceptance and stock posting still follow the inspected quantities per arrival. Submit and resubmit notify the Owner. Approval notifies the requester and Warehouse, and a revision request notifies the original requester. [Return notification destinations](NOTIFICATIONS.md#return-workflow-notifications)

Run the existing permission catalogue synchronization with `npm run seed:sync-permissions` for the environment before using the workflow. For an existing local database, `scripts/sync-iteration1-permissions.mjs --uri=<local-database-uri> --apply` adds the new Owner permission.

### Legacy inspection API

The historical inspection endpoint is retained for compatibility. Current Warehouse navigation starts from the return request. There is no separate inspection queue in the UI.

`GET /return-workflows/inspections` accepts `page`, `limit`, `search` (literal return document code), `warehouseId`, `flow` (`CUSTOMER`, `STORE`, `CUSTODY`, `MIXED`) and `status` (`WAITING`, `DRAFT`, `CONFIRMED`, `DISPATCHED`, `CANCELLED`). Filters apply before pagination. It returns summary rows in `data` and `total`, `page`, `limit` in `meta`. Access requires either the customer-return read and inspect pair or the supplier-return read and dispatch pair. Each row is restricted by the permission pair for its flow and the warehouse scope of the parent return.

The queue shows submitted customer requests and inspection-required supplier requests with verified remaining quantities. It lists embedded inspection drafts, confirmed customer batches grouped by parent version, and saved supplier inspections, including dispatched and cancelled revisions. Links open the existing editor for actionable records or the selected saved result in read-only mode. Customers' cancelled drafts are tracked in the return audit history. Legacy supplier returns that do not require an inspection are excluded from the waiting queue.

The **Bước tiếp theo** column uses the inspection state and its linked documents. The [inspection list service](../../../src/modules/return-workflows/inspection-list.js) can add the following action fields to a row.

| `nextAction` | When it appears | Destination |
|---|---|---|
| `OPEN_RECEIPT_DRAFT` | A draft receipt references the saved batch, and the operator can post customer returns. | The receipt identified by `postingDraftId`. |
| `OPEN_DISPATCH_DRAFT` | A confirmed supplier batch has two linked drafts or one linked draft the operator can open with `goods_issue:read`. | The draft identified by `postingDraftId`, or the combined dispatch editor for two drafts. |
| `REVIEW_REVERSED_RECEIPT` | A reversed receipt references the current customer batch, and the request is accepted or partial. An actionable draft takes precedence. | The original inspection, with the receipt history and any available correction action. |
| `REVIEW_REVERSED_DISPATCH` | At least one dispatch linked to a saved supplier inspection has been reversed. | The original inspection and its linked dispatches, including both when the batch spans store stock and custody. |
| `REPLACE_INSPECTION` | A customer inspection has been reopened for replacement. | The replacement editor for the same inspection round. |

When `nextAction` is absent, the row offers the existing start, resume or view action. Customer receipt actions use the inspection IDs saved on receipt lines. Reversing a receipt keeps the inspected quantities attached to their original round. A subsequent arrival can use the remaining unarrived quantities after Warehouse has handled the original round.

The list reads existing records and has no schema migration or stock effect. Saving or posting still uses the parent workflow's existing checks and commands.

### Return inspection and stock screens

Customer and supplier return screens use the original lot's saved packaging conversion and the fixed unit labels Hộp, Viên and Mét vuông. Lines without a carton size and source totals spanning multiple lots display base units. Source lookup returns the packaging code and size for each issued lot.

**Chứng từ liên quan** and the inspection detail group inspected portions within the same return line, lot, quality and note. They add the recorded sealed-carton quantity and the loose or open quantity using the lot conversion. A four-piece sealed carton and four loose pieces display as **1 Hộp + 4 Viên** on one line, matching the posted receipt for that quantity. Different return lines, quality results or notes stay separate. The inspection detail shows the packaging conditions and uses cards on mobile.

The [source lookup](../../../src/modules/return-workflows/native.lookup.js) includes optional `baseUnitsPerPackage` on each `sourceLots[]` entry for a sales issue. It also exposes a carton size at the source-row level when the issue has one lot. Supplier receipt and stock lookups use saved source packaging or the size recorded on that same lot. The [detail response](../../../src/modules/return-workflows/native.read.js) exposes the matching size on return lines and related document lines where available. It also returns the read-only `packageUnit` code, using the saved snapshot first and the fixed carton label when the lot supports cartons.

Return request allowances, inspection quantities, and return receipt and dispatch rows use this display. Entry units remain selectable where the source has a saved conversion, including square metres for eligible requests. Quantity validation and stock commands continue to use exact base quantities.

Attachments are optional throughout customer returns and supplier returns from store stock or custody. Inspection drafts and confirmations, customer receipt and handback, supplier agreement, dispatch, acknowledgement and correction, and reversals accept omitted `evidenceIds` or an empty array. Supplied IDs must be unique and refer to attachments on the return. The existing reason, quantity, recipient and reversal checks apply. Verification of a historical source and the separate failed-delivery and defect workflows keep their evidence requirements.

The customer and supplier return inspection editors follow the purchase receiving layout. The table shows product, lot, quantity checked, quality, packaging and notes on each row. A split adds another row to the same table. Customer return rows show the decision derived from the selected quality. Good goods create a receipt draft on confirmation. Warehouse records handback when the customer collects refused goods. Supplier return rows show the source position, quantity agreed by the supplier, agreed remainder and reason for return. The recorded condition does not reduce the agreed quantity available for dispatch.

The return list uses a single toolbar for reload, creation and export. Return details follow the purchase-order layout with a dedicated action toolbar, general information and status panels, and quantity progress as the first tab. A separate request-lines tab carries source references and return-specific fields. The status panel shows the number of posted stock documents and the active draft links.

Draft return receipts and dispatches expose the save and post controls above the goods lines. Warehouse still fills the destination or handover details and evidence before posting. Mixed store-owned and supplier-owned stock can be posted together from the shared dispatch screen. Confirmed inspection pages link directly to the receipt or issue for their own batch. Supplier confirmation dialogs link to the return request and any visible source receipts. Dispatch, acknowledgement and reversal link to the relevant issues and inspection batches when available. The supplier acknowledgement popup shows each posted issue line in a compact table with the remaining quantity and the outcome control. The table scrolls for long lists, and evidence and notes appear beside each other on wider screens. The correction selector appears when a saved acknowledgement is available. The existing permissions and posting commands apply.

Saved inspections use the same general information and status panels as their editors. The timestamp and inspection results come from the saved batch. Supplier agreement quantities and reasons on the page come from the current request. The receipt or issue links back to its recorded inspection when the document has a batch link and the viewer has warehouse inspection access.

### Return request statuses

| Customer return status | Meaning |
|---|---|
| `DRAFT` | Sales is preparing the request. |
| `CANCELLED` | Sales cancelled the draft or withdrew an eligible submitted request. |
| `OPEN` | Warehouse can inspect a customer delivery. The request returns to this status after a settled arrival when more goods are due. |
| `ACCEPTED` | At least one inspected portion was accepted. Eligible quantities can be posted from the receipt draft. |
| `REJECTED` | None of the inspected portion was accepted. Warehouse records the return to the customer on collection. |
| `PARTIAL` | The accepted or rejected quantities from the current arrival still require stock receipt or handback. |
| `COMPLETED` | All arrivals have been handled, or Sales closed the quantity the customer confirmed they will no longer bring. |

Older customer return statuses remain visible on saved records in **Tất cả** and on the detail page. An older custody request at `INSPECTED` can be finished by Warehouse using **Sửa kết quả kiểm**. Confirmation uses the quantity already checked in custody and applies the result without a second custody receipt.

Supplier returns use the same parent statuses for both source types. Posted dispatches use PXNCC for store-owned stock and PXGH for supplier-owned custody.

| Supplier return status | Meaning |
|---|---|
| `DRAFT` | Warehouse is preparing the request. |
| `CANCELLED` | Warehouse cancelled the draft or withdrew an eligible submitted request. |
| `PENDING_APPROVAL` | Store Owner must approve the entire request or return it for revision. |
| `REVISION_REQUIRED` | The original requester can edit and resubmit. Its earlier reservations and source commitment are released. |
| `AGREEMENT_PENDING` | Accountant must verify the agreement for all lines together. |
| `READY` | Every line has been verified and at least one has a positive agreed quantity. Warehouse can inspect and dispatch the agreed portion. |
| `REFUSED` | Every line was verified at zero before dispatch. The request ends and releases its reservations. |
| `PARTIAL` | A dispatch has been posted and the dispatched quantities still differ from the agreement. |
| `DISPATCHED` | All agreed quantities have been dispatched and at least one still awaits acknowledgement. |
| `ACKNOWLEDGED` | Every dispatched quantity has a recorded outcome. Rejected or damaged quantities still need reconciliation before closing. |
| `COMPLETED` | Accountant closed the reconciled request or closed the outstanding dispatch quantity after matching the posted dispatches to accepted acknowledgements. |

### Planned dates and batch traceability

Customer-return create and draft edit or submit accept optional `lines[].plannedDate` in `YYYY-MM-DD`. The line stores it as `items[].details.plannedDate`; an explicit `null` clears it. An unchanged date can remain in the past, but a new or changed date must be today or later in `Asia/Ho_Chi_Minh`. A split during partial inspection preserves the source line's date. Older requests without a line date display the saved `header.plannedDate` on their lines. Supplier returns still use the header date for planned handover.

The customer return detail presents the request line dates in the desktop progress table and mobile cards. Inspection screens show quality and packaging. Owner approval appears on the request. Confirmation before approval, inspection or receipt posting shows applicable source records. The receipt confirmation also shows the quantities being posted and links to the relevant inspection batches and the receipt draft when available.

**Các đợt kiểm** links each checked arrival or dispatch batch to its stock documents. Receipt lines retain their inspection ID on new drafts and posted documents. Older receipts can use their source line when it identifies a single inspection. Supplier inspections retain draft and posted dispatch IDs, including both documents for a mixed dispatch. **Chứng từ liên quan** lists stock documents and lets users expand the goods lines and supplier acknowledgements. No backfill is required.

### Draft stock documents

Confirming a customer inspection creates a linked DRAFT PNKT for eligible undamaged quantities. Confirmation of a supplier inspection opens a linked DRAFT PXNCC for store stock or PXGH for custody. A mixed inspection opens both drafts. Draft creation, edits and cancellation do not post stock, consume claims or change reservations. Posting uses the existing draft document number and rechecks final quantities, permissions, evidence and inventory state. A legacy request with no draft can still post through its existing endpoint.

Warehouse can save details at `POST /{customer-returns|supplier-returns}/:id/posting-draft` and cancel the active draft or batch at `POST /{resource}/:id/posting-draft/cancel`. Both commands require the parent expected version and an idempotency key. PNKT can store quantity, quality, destination, note and evidence. Supplier draft quantities follow the confirmed inspection. Warehouse can edit recipient, note and evidence. Cancel requires a reason. Reopening a confirmed supplier inspection cancels its unposted draft batch in the same transaction. The eventual posted document is the stock ledger source.



### Return drafts, inspections, short closure and reversals (28 November 2026)

Every new customer return and every submitted customer draft uses direct intake and supports multiple arrivals. The header sets `inspectionMode: ACCEPTED_ONLY` for these requests. Warehouse records only the quantity it accepts each time, with the packaging needed for posting. The client sends that quantity as `qtyReceived` with `qualityCode: GOOD`. The API rejects positive quantities marked damaged, and handback is unavailable for this mode. The quantity left off a batch remains available for a later batch or short closure. The receipt draft does not affect stock until Warehouse posts it. Requests created under the earlier flow can still complete recorded handbacks.

This also applies to verified historical sources and older posted issues with a verifiable source lot. The server sets the mode. Each inspection may include several rows with the same `returnLineId`. Their combined arrival quantity cannot exceed the unarrived balance. The service allocates independent checked lines and transfers matching portions of the existing source claim atomically. Warehouse inspection confirmation applies the outcome and creates a PNKT draft for eligible undamaged quantities. In the earlier direct intake mode, damaged portions are refused regardless of the recorded cause. Warehouse records handback on the same request when the customer collects those refused goods. Direct handback creates no stock movement. Existing custody balances and stock history remain available for reconciliation. Both former customer decision endpoints have been removed.

Only one arrival can be processed at a time. After its receipt is posted and any legacy handback is finished, the request returns to `OPEN` if more goods are due, or becomes `COMPLETED`. Sales can call `POST /customer-returns/:id/short-close` with the expected version, idempotency key and reason in `note` after all arrivals are processed. It releases the remaining unarrived claims, stores the closure attribution and quantities, and creates no stock transaction. It rejects open inspection drafts or stock posting drafts. The receipt and handback permissions remain assigned to Warehouse. Reversal of the most recently checked arrival is supported through the existing preflight. Earlier arrivals require reconciliation.

Warehouse can attach evidence while editing a customer-return inspection. The refreshed attachment list and document version preserve the quantities, assessments and notes currently entered in that form. Saving or cancelling an inspection draft refreshes the editor from the persisted draft state.

Return evidence uploads read multipart filenames as UTF-8. The request history, saved inspection and lot trace download the protected file using the original name stored with its attachment. When a legacy attachment has no recorded name, the download uses `chung-cu` with the extension for its media type. The API still issues the same short-lived download link after verifying access to the attachment.

### Replace the latest customer-return inspection

The Warehouse inspection action follows the purchase receiving correction sequence. Cancel the active draft receipt or reverse all posted receipts for the latest inspected arrival. Then use **Sửa kết quả kiểm** on the return or its latest inspection to open the replacement editor. The confirmed replacement keeps the same arrival sequence, links to the superseded result, and creates a receipt draft for the newly checked eligible quantity. The old inspection and posting references remain readable. Opening a replacement does not move stock.

| Field | Wire type | Required | Meaning |
|---|---|---|---|
| `expectedVersion` | Positive integer | Yes | Current version of the return, including any draft cancellation or receipt reversal. |
| `inspectionVersion` | Positive integer | Yes | `returnVersion` of the confirmed arrival to replace. |
| `idempotencyKey` | String, 16 to 120 characters | Yes | Replay key for the same operation and payload. |
| `note` | String, 1 to 2000 characters after trimming | Yes | Reason for opening the replacement. |

`POST /api/customer-returns/:id/inspection/replace` accepts the fields above under `customer_return:inspect` and the return's warehouse scope. Detail gives eligible warehouse users `inspectionCorrection.inspectionVersion` and `blockers[]` (receipt `id`, `documentNo` and `status`), plus a reason when completed handback requires reconciliation. An open draft receipt, a posted receipt for the same arrival, a later inspection, a completed handback for that arrival or a short-closed request prevents replacement. A stale parent version returns 409. An identical retry returns the existing result. Sales cannot short-close while a replacement is pending. Reversal of the latest eligible receipt also works when its partial return is already back in `OPEN` awaiting another arrival.

New inspection parts record their originating request line. During replacement, their allowance returns to that line in the same transaction and the superseded parts remain available in inspection history. Older parts without that link remain editable as independent rows in the replacement. Earlier arrivals keep their existing reconciliation path.

Supplier inspection rows may carry a `parts` array of positive quantities and condition notes. The row and each part accept optional `qualityCode` (`GOOD` or `DAMAGED`) and `packagingCondition` (`SEALED`, `LOOSE`, `OPENED`, `TORN` or `UNKNOWN`). These fields describe the checked goods and do not change their inventory quality. The parts must sum to the reported `qtyBase`, and the total is bounded by the agreement and current source stock. Each part becomes a separate draft and posted issue line linked to the original request line. This applies to store-owned stock and supplier-owned stock in custody.

Create a customer or supplier request with `saveDraft: true` to save a versioned draft. The creator can edit, submit or cancel at `POST /{return-resource}/:id/draft/{edit|submit|cancel}`. Edits and submission use the creation body plus `expectedVersion`. Cancellation takes `expectedVersion`, `idempotencyKey` and `note`. Draft saves create no claims or reservations. Submission revalidates source, warehouse, quantity and stock in the same transaction that creates claims or reservations.

Customer return creation, draft editing and draft submission accept optional `customerPhone`, a string trimmed to at most 30 characters. Omission uses the existing draft value when present, then the source contact. Send an empty string to clear the return contact. Other types, including null, fail validation. Detail returns the value as `header.customerPhone` when stored. It is local to the return, so a write has no effect on the source order or issue.

The customer return create, draft edit and detail screens label this field **Số điện thoại liên hệ cho lần trả hàng (không bắt buộc)**. When the source supplies a customer name, the return uses that name and the create form locks it.

On the customer return create screen, **Còn đề nghị** updates as Sales enters quantities. It subtracts all current form parts that share the source line or the selected lot on that line, then shows the smaller remaining allowance. **Còn theo dòng** and **Còn theo lô** continue to show the source allowance returned by the API. Saving a draft or submitting still uses the original quantity checks.

The supplier return form from stock shows the remaining source allowance as the user types. For lines that draw from ordinary available stock, it also subtracts the total entered for the selected lot and location balance, using the smaller remainder. The return action on a custody receipt subtracts the entered quantity from that line's `returnAvailableQty`. On inspection, the customer return table labels the comparison against the request or reinspection limit. The supplier return table shows **Còn theo thỏa thuận** alongside the quantity checked this round.

Customer return creation, draft editing and draft submission accept optional `note`, a string trimmed to at most 2,000 characters. Omission preserves the draft note on edit or submission. An empty string clears it. Detail returns it as `note`. The separate `lines[].reason` still records the reason for each line.

Supplier return detail includes `sourceDocuments[]` with `id`, `documentNo` and `kind` (`PURCHASE` or `CUSTODY_RECEIPT`) for same-warehouse source receipts when the reader has `goods_receipt_inspection:read`. Each agreement retains `verifiedBy` and adds `verifiedByName` when the user record is available. Acknowledgements link to the dispatch line through `items[].details.dispatchLineId`.

`GET /{return-resource}/:id/draft/review` gives the draft creator a fresh per-line view of the source allowance or physical stock, existing claims or reservations and available quantity. Defect-linked rows rely on the hold-specific validation at submission. `POST /{return-resource}/:id/withdraw` takes `expectedVersion`, `idempotencyKey` and a reason in `note`. Only the creator can withdraw. Customer returns must be open without an inspection or saved inspection draft. Supplier returns must be awaiting Owner approval or the first agreement and have no inspection. The transaction releases outstanding claims or reservations and records cancellation. Neither withdrawal moves stock.

Customer inspection and reassessment accept `saveDraft: true`, with a warehouse-only pending snapshot and a separate `inspection/cancel` action. Confirming applies the warehouse inspection outcome. New supplier requests require an embedded, independently identified pre-dispatch inspection for store stock or custody. The `inspection` command saves or confirms an inspection batch, and `inspection/undo` creates a new draft from the superseded confirmation. Unposted drafts can be cancelled. Dispatch must match the confirmed lines exactly. Old supplier records remain usable with their earlier dispatch contract.

For returns with an inspection requirement, the first agreement leaves the request waiting until all rows have been verified. A verified quantity of zero is a refusal. Both saving a draft inspection and confirming one require a verified result on every row. The inspection queue shows requests ready for inspection once all rows have a result and an agreed quantity remains.

An optional `relatedStocktakeId` (document identity string) is accepted on supplier creation and draft edit or submission. Selecting a reference requires `stocktake:read`. The stocktake must be non-cancelled and in the request warehouse, and the request must include store-owned stock. Omitting the field on a draft update clears it. The warehouse and supplier scopes, mandatory reason, original receipt line, and defect hold checks still apply. This reference does not reserve or move stock. `GET /api/return-workflows/lookup?kind=stocktakes&purpose=supplier-returns&warehouseId=…` provides the picker under `supplier_return:create` and `stocktake:read`. Authorized detail readers receive `relatedStocktake: { id, documentNo }` for navigation. The defect workflow's stocktake lookup still selects locked sessions.

A supplier inspection caps quantities at the agreed remainder and the current physical stock at the source, summed per balance. On confirmation, the UI opens a single returned PXNCC or PXGH reference directly. It shows separate links when there are two references. A pending customer reassessment pauses receipt drafting, receipt posting and handback. Confirming applies the updated warehouse inspection to the request.

For Kế toán, `POST /supplier-returns/:id/close` with `shortClose: true` and a reason closes a verified shortfall after all quantities actually shipped have accepted acknowledgements. Original agreements stay intact, each line records `shortClosedQty`, and unused reservations and source availability are released without a stock movement.

For both resources, `GET /:id/reversal-preflight?documentId=...` reports posting eligibility. `reverse-receipt` (direct customer return) or `reverse-dispatch` (supplier return) rechecks it and posts a linked reversal with a reason and optional evidence. Supplier reversals require explicit confirmation that goods are still onsite and no acknowledgement exists. They restore the recorded stock portions and exact reservation debits to the source. Defect-linked dispatches, legacy dispatches without snapshots and customer receipts that used the legacy custody ledger require separate reconciliation. There is no migration or historical backfill.

When a supplier dispatch leaves stock on its source pallet, its reversal can restore the recorded portions to that same balance. If a later movement empties the balance, reversal requires a free slot again. The reversal rejects a slot occupied by a different balance and checks capacity on the restored stock. [Rack storage rules](RACK_STORAGE.md)


28 November 2026 — Return detail lines expose optional current catalog productSku and productImageUrl alongside the historical product name. The detail query reuses its product lookup. No migration is required.

## Purchase request and goods issue links

Sales starts a linked return from **Tạo đề nghị khách trả hàng** on the purchase request. The goods issue detail links back to its purchase request. An order-linked return can combine issue lines from the same purchase request, handling warehouse and intake mode. Standalone and verified historical returns each use one source document. Each line retains the issue, issue line, actual lot and quantity claimed.

- `GET /return-workflows/lookup?kind=return-orders&warehouseId=…` searches purchase requests with posted sales issues visible in that warehouse. The form can also look up one exact `salesOrderId` without specifying a warehouse. Both lookups use the existing return-source permissions and pagination. Fulfilled requests remain searchable. Each option includes the purchase request's recorded `customerName` and `customerPhone` and the matching posted issues' visible `warehouseIds`. When opened from a purchase request, the form fills the recorded contact and selects the warehouse if only one matches. When multiple warehouses match, Sales chooses one per return.
- `kind=sources&purpose=customer-returns` accepts an optional `salesOrderId` and returns that identity on linked lines. `documentId` can narrow the result to one issue. Available quantities use recorded customer receipts and outstanding claims. A warehouse completion can create a receipt for the open balance.
- The Customer Return form sends `withoutSalesOrder=true` on `kind=sources&purpose=customer-returns` until Sales chooses a purchase request. This filter shows eligible standalone sales issues and verified historical delivery sources. The lookup rejects combining it with `salesOrderId`. With a purchase request selected, the form uses `salesOrderId` to show that request's shipments. Clearing or changing the request clears the entered source lines.
- `POST /customer-returns` accepts optional `salesOrderId` as a document identifier. When supplied, every line must resolve to that request. Mismatches fail validation and the transaction rolls back. When omitted, the server derives the grouping from the source lines. The optional `salesOrderReference` remains a manual text field.
- Return detail includes `sourceOrders` and `sourceIssues` arrays of readable `{id, documentNo}` references derived from the saved source lines. The goods issue list supports `salesOrderId` and `warehouseId` together.

See the [transaction tests](https://github.com/minhoa2005/building-material-management/blob/10e963e8bb435f70bf9ebd7e47a5c7d96e952bb5/test/customer-return-order-links.integration.test.js) and [original design review](CUSTOMER_RETURN_PURCHASE_REQUEST_LINK_PLAN.md).

## Partial returns and unresolved cases

### Customer returns

For a request covering 10 tiles, Warehouse records how many arrived and posts the eligible undamaged tiles from the generated receipt draft. Each return line carries its own quantities.

| What happened | Where the other 4 are | Next action |
|---|---|---|
| Only 6 arrived and all were eligible | With the customer. The request keeps its claim for the other 4. | Record the next arrival on the same request, or have Sales short-close the unarrived quantity. |
| 10 were offered, but Warehouse accepts 6 on an accepted-only request | The other 4 stay open on the request. | Record another accepted batch later, or short-close the remainder. |
| Earlier direct intake already recorded all 10, with 6 eligible and 4 refused | At the warehouse, still customer-owned. | Record Handback when the customer collects the 4. Record the recipient and evidence. No Goods Issue is needed because those tiles never entered store stock. |
| Inspection accepted 10 and Warehouse posted a receipt for 6 | At the warehouse, approved and awaiting stock posting. | Post the remaining 4 on another receipt under the same return. The return stays `PARTIAL` until then. |

**Who confirmed delivery?** For a direct Goods Issue, completing a line with no delivered quantity entered records the open quantity as received. Completion can use the order's customer name and the completion time, with an empty evidence list. This records the warehouse operator's entry. It does not establish that the customer signed for the goods. [Goods Issue completion](../../../src/modules/goods-issues/direct-sales.service.js) · [Customer inspection, decision and receipt](../../../src/modules/return-workflows/native.service.js)

### Supplier returns

New store stock and supplier custody requests both start at `PENDING_APPROVAL` when submitted. `POST /supplier-returns/:id/review` requires `supplier_return:review`, the Owner role, `expectedVersion`, `idempotencyKey` and `decision` (`APPROVE` or `REVISE`). Only an Owner other than the creator may review. `REVISE` requires a reason. A request cannot be approved by line or quantity. Detail returns the latest review as `requestReview`, and the decision is recorded in `approval_history` with scope `SUPPLIER_RETURN_REQUEST` and the reviewed revision.

Submission reserves stock without moving it. Returning a request for revision releases the reservation and source allowance. Resubmission checks current availability again. Approval opens Accounting's supplier agreement step. Once Accounting verifies all lines, the request can enter the Warehouse inspection queue. Dispatch for new requests requires a confirmed inspection. Existing submitted documents keep their current states. Existing databases need the Owner permission `supplier_return:review`, which the permission sync script can add.

| What happened | Current result |
|---|---|
| Proposed 10, supplier agreed to 6 | Ship 6. The other 4 stay at the warehouse. Closure after acceptance of the 6 releases the unused reservation. |
| Agreed 10, shipped 6 | Accounting records the supplier's acceptance of 6. The request stays `PARTIAL` while 4 agreed tiles await dispatch. Warehouse ships the remaining 4 under the same request, Accounting records the second acknowledgement and closes. An older `ACKNOWLEDGED` request with a positive agreed remainder can also resume dispatch. |
| Shipped 10, supplier confirmed 6, response pending on 4 | Accounting can record the later response against the dispatched line. Closure waits for acceptance of the full dispatched quantity. |
| Shipped 10, supplier rejected 4 and physically sent them back | Accounting can record the rejection. Closure remains blocked. The supplier-return workflow has no receipt for the goods coming back or settlement action to close that dispute. Correcting a mistaken acknowledgement does not receive stock. |
| Supplier-owned goods held in custody, 6 of 10 already handed over | Accounting can revise the agreement down to 6. The server rejects any quantity below the 6 already dispatched. Posted store issues and supplier custody releases both count. |

[Agreement, dispatch, acknowledgement and closure](../../../src/modules/return-workflows/native.service.js) · [Available workflow actions](../../../src/modules/return-workflows/workflow.routes.js)

### Other review findings

| Area | Current behavior and operational consequence |
|---|---|
| Multi-line approvals | A line-by-line decision must include every customer return or selected defect plan line exactly once. Enter zero for each refused line. An incomplete list fails before approval is saved. Existing whole-document decisions that omit the lines array retain their behavior. [Decision handlers](../../../src/modules/return-workflows/native.service.js) |
| Defects returned to suppliers | Supplier dispatch updates the defect report in the same transaction as the stock movement. A remaining active hold keeps the report partial. Resolving the last hold closes the report. This applies to new dispatches. [Defect execution and supplier dispatch](../../../src/modules/return-workflows/native.service.js) |
| Lot trace | Both lot trace views follow a visible direct Goods Issue to its customer purchase request via `salesOrderId`. Legacy deliveries follow the warehouse issue request chain. The Accountant's purchasing-only view keeps its existing scope. [Lot document traversal](../../../src/modules/return-workflows/native.trace.js) |
| Historical delivery evidence | Verification requires an uploaded file and a verified product and lot. The unique document key includes source system, reference kind and reference number. Recording the same paper slip under a different number falls outside that duplicate check. Accounting must reconcile the identifiers against the evidence. [Historical verification](../../../src/modules/return-workflows/native.read.js) · [Reference index](../../../src/models/external-reference.model.js) |

## Customer details on documents — 18 November 2026

User decision: customers are not managed as catalogue records. New sales orders require `customerName` (1–160 characters) and `customerPhone` (1–30 characters; required since 13 December 2026, also when a draft is saved again); the delivery address remains on the order. Creating an order does not query or create a Customer. Sales options return an empty compatibility `customers` array.

Customer-return creation uses a posted SALE Goods Issue line or a verified historical delivery; it does not require a Sales Order or a customer catalogue. Sales may select a warehouse-created standalone SALE issue when it has an external reference and belongs to the selected warehouse; this path does not require a customer-receipt confirmation. The server uses customer details already present on the source, or requires `customerName` (1–160 characters) when the Goods Issue has no customer name. Multiple lines and split parts are supported under the source rules above. Warehouse and eligible-source scope, source quantity, existing claims, evidence, versions and idempotency remain enforced.

Historical verification requires customer name text and optional phone from the external document; verification/evidence remains mandatory. New historical sources with customer snapshots use the current inspection/acceptance/receipt flow without custody. Previously stored sources and custody ledgers retain their legacy behavior. Optional legacy customerId fields and the Customer collection remain readable; no records or collections are deleted or backfilled. Deploy FE and BE together; old clients sending customerId to new creation endpoints must update.

Validation: focused sales/return contract tests and the local direct-sales transaction test passed using an isolated database on the local rs0 replica set (port 27017). The transaction fixture creates a new sale and return with no Customer record, and separately verifies legacy custody compatibility. No Atlas write or migration was performed.

Current contract: [customer document snapshots](CUSTOMER_DOCUMENT_SNAPSHOTS.md).

# Current customer returns — 18 November 2026

Latest user decision: Customer Return starts from a posted SALE Goods Issue, whether or not it has a Sales Order. No Sales Order setup is needed for the return flow. New CR uses `header.intakeMode=DIRECT`: Sales requests → Warehouse inspects actual quantity, packaging, use, damage and evidence → Sales accepts/rejects → Warehouse receives only accepted quantity as STORE stock. Inspection changes no stock and requires no custody location. Rejected handback appends `handbacks[]` with item, quantity, recipient, operator/time and evidence; it changes no stock. Reassessment is blocked after a posted receipt or handback.

For an SO-linked issue, the return limit remains confirmed customer-received quantity less CR claims. For a standalone posted SALE issue, the limit is posted issue quantity less posted undelivered returns, CR claims. The source issue and entered customer name (when needed) are saved on the return. Verified historical sources remain supported. Warehouse records physical facts; Sales checks eligibility and accepts/rejects. This flow does not issue a refund. See [current Goods Issue contract](GOODS_ISSUES.md).

Legacy documents without `intakeMode=DIRECT` retain the dated custody behavior below so existing posted balances/history remain valid. Supplier custody is unaffected.

15 November 2026 — quantity handling across customer returns, supplier returns and defects (explicit user request to implement the four reviewed Minh patterns). Detail items now include read-only `progress`: requested, inspected/accepted/received/handedBack/custodyRemaining/handbackAvailable for CR; agreed/dispatched/acknowledged for SR; processed/remaining/proposable for defects. Pending inspection/agreement/approval is absent rather than a fabricated zero. Counts use the latest inspection and decision, posted receipts/releases/issues only, and current non-superseded accepted ACKs. Defect plans expose `remainingQtyBase` per plan line after execution. FE selects submitted plans for decision and approved plans with remaining quantities for execution, sends their exact planId, and can resume older outstanding plans. Stocktake-bound holds expose zero ordinary proposable quantity and remain in stocktake resolution. These are DTO fields, not persisted schema additions.

CR creation accepts up to 100 lines under the source rules above. Each part has its own item ID, claim, reason, inspection and decision. Warehouse then inspects each part separately; it cannot change the lot or source of a posted request. Aggregate source caps and concurrent locks still apply inside the existing transaction. Defect proposals similarly allow multiple outcomes for one defect source, with the aggregate including all earlier submitted/approved plans and earlier rows of the same new proposal. Supplier proposal and receipt source uniqueness rules stay in force. Partial physical movements use separate posted documents with current remaining caps.

Customer rejected parts can be handed back in REJECTED, ACCEPTED, PARTIAL or COMPLETED states, but only up to current inspected quantity minus approved quantity minus prior handbacks. Approved quantities cannot be handed back through this action. This supports an accepted part entering store stock while the refused part remains customer-owned until handover. Permission, evidence, recipient, version and idempotency checks continue to apply.

FE quantities for physical actions and customer-return receipt entry start blank. Source/request and defect-plan rows can be split into independent blank parts, and combined quantities are validated before submission and by the backend. Carton input uses the saved source conversion and sends base-unit decimal strings. An eligible request can use a saved area conversion for entry. The return display follows the carton and base-unit rules under [Return inspection and stock screens](#return-inspection-and-stock-screens).

14 November 2026 — non-GOOD purchase intake must enter supplier custody. An unused GOOD item can also be explicitly marked CUSTODY at intake; it remains supplier-owned, outside STORE stock. Posted supplier custody DTO adds header.supplierId, capabilities.createSupplierReturn (permission, assigned warehouse, posted supplier ownership), and per-item custodyBalanceId / returnAvailableQty. Advisory quantity is capped by original quantity less supplier-return commitments and free physical stock at the original receiving balance; commands enforce current limits atomically. Warehouse selects “Tạo đề nghị trả NCC” on a custody line and enters quantity/reason. The proposal uses that exact custody item/balance, creates no DefectReport, and starts at PENDING_APPROVAL. Owner approval → Accountant agreement → Warehouse inspection and dispatch creates CustodyRelease → Accountant ACK/close. Supplier-owned goods do not create SupplierReturnIssue. After relocation or STORE acceptance, use the regular supplier-return form with the current balance. No schema change or migration.

# Trungph return workflows on native models

12 November 2026: stock consumption preserves retained packaging subdocument identities and creation timestamps when earlier custody arrivals are removed. Balance validation, version guards, ledger and transaction boundaries remain enforced. The multiple-arrival custody regression reproduces the former immutable-timestamp failure and verifies the later portion remains unchanged after receipt.

Updated 7 November 2026. Scope: Trungph's three iterations, carried forward by function name through the [UC crosswalk](../07_ra_soat/UC_RENUMBER_2026-10-30.md). This implementation uses the single 59-collection registry and does not restore BusinessDocument, DocumentLine, UOM, separate holds/plans/ACKs or standalone movements.

## Scope and routes

All routes below are under `/api`, require active authentication, and recheck the current operation permission. Owner can access all warehouse scopes; other users require an assigned warehouse. Custom roles use the same permission checks. Requester/reviewer identity checks apply independently of role changes.

| Function / current UC | HTTP routes |
|---|---|
| Defect search/detail, UC-73/74 | GET `/defects`, `/defects/:id` |
| Detection/hold and proposal, UC-75/76 | POST `/defects`; POST `/defects/:id/proposals` |
| Decision/execution, UC-77/78 | POST `/defects/:id/decision`, `/execute` |
| Customer return list/detail/request, UC-79/80/81 | GET `/customer-returns`, `/:id`; POST `/customer-returns` |
| Customer inspection with automatic outcome, UC-84 | POST `/customer-returns/:id/inspect`, `/reassess` |
| Sales closes outstanding customer quantity | POST `/customer-returns/:id/short-close` |
| CR receipt, UC-86 | POST `/customer-returns/:id/receipt` |
| Customer handback (DIRECT: event only; legacy: custody release) | POST `/customer-returns/:id/handback` |
| Supplier return search/detail/proposal, UC-88/89/90 | GET/POST `/supplier-returns`; GET `/supplier-returns/:id` |
| Store Owner review of supplier return requests | POST `/supplier-returns/:id/review` |
| Actual supplier dispatch / closure, UC-91/92 | POST `/supplier-returns/:id/dispatch`, `/close` |
| Supplier agreement and later acknowledgement (original UC-107 scope) | POST `/supplier-returns/:id/agreement`, `/acknowledgement` |
| Lot trace, UC-116 | GET `/lots/:id/trace`, `/lots/:id/trace/evidence/:evidenceId` |
| Verified historical delivery, UC-122 | POST `/external-references/historical` |
| External result references, UC-123 | GET/POST `/external-references` |
| Shared source options and evidence | GET `/return-workflows/options`; POST `/return-workflows/:id/evidence`; GET `/return-workflows/:id/evidence/:evidenceId` |

The older 19-UC assignment is covered by these functions; split UCs are shown separately. Retired supplier Owner approval is not restored.

Customer Return receipts post only the quantity actually received. A partial posting leaves the return `PARTIAL`; detail exposes the posted and remaining quantities in `items[].progress` and the positive remainder in `receivableLines`. After an uncertain response, resubmit the same payload, version and idempotency key: replay returns the original receipt reference without another stock movement. Posting the final eligible remainder completes the return. Posted Customer Return receipts have no reversal or generic reopen command.

Return evidence download checks the authorized parent first and matches attached business evidence against that parent's stored `_id`, as the evidence list and upload do. The document identifier can be a current string ID or a historical ObjectId, not an arbitrary display-label alias. Evidence belonging to a different parent returns `404` without generating a download URL.

## In-app notification handoff

Supplier-return events notify the next actor after creation, agreement and dispatch. Recording the supplier's acknowledgement (`ACK_SR`) now notifies the original request creator that the supplier responded; closing a completed return (`CLOSE_SR`) sends that creator a final closure notice. Notifications use the existing durable business-event worker and per-recipient deduplication. The recipient must still have `notification:read`, permission to read the source record and access to its warehouse; the notification links to the supplier-return detail.

## Posted Goods Issue source lots — 25 November 2026

`POST /customer-returns` optionally accepts `salesOrderReference` (trimmed plain text, at most 100 characters). Nonblank values are stored as `header.salesOrderReference` and returned in the request detail. This is neither a Sales Order ID nor a lookup, and omitting it does not change eligibility, stock posting, permissions or the requirement for a verified source line. The customer return and receiving screens can be used without enabling the Sales Order screens. For a no-order demo, use an eligible posted standalone SALE issue or an existing verified historical delivery.

For a direct or legacy standalone SALE Goods Issue, `lookup?kind=sources&purpose=customer-returns` returns `sourceLots` from the active, non-reversed stock movements for that issue line. Each lot includes its ID, manufacturer lot, issued base quantity and remaining quantity after existing Customer Return claims. This lets Sales split one return request across the lots the customer actually received. A single-lot source can default to that lot; a multi-lot source requires an explicit lot on each return line. The create payload accepts optional `lotId` for Goods Issue sources, and the server validates both the full source claim and the selected lot claim transactionally. The saved request line retains the selected lot, which the warehouse receipt uses for stock posting and traceability. No new collection or migration is required.

This does not add a receipt-confirmation field to Goods Issue. SO-linked returns remain capped by the quantity Sales confirmed as received. Standalone SALE issues created with an external reference remain capped by their posted issue quantity and existing customer-return claims. New standalone manual SALE creation is supported through the Goods Issue form; Supplier receipt/acceptance remains a separate `ACK_SR` event on the Supplier Return, not a Goods Issue field.

The customer-return source lookup also returns `returnAllowance` with `basis`, `basisQty` and `claimedQty`. Quantities are decimal strings in base units. `RECEIVED` uses recorded customer receipts on the shipment line. `ISSUE` uses the standalone issue allowance after failed-delivery deductions. `HISTORICAL` uses the verified eligible quantity and includes prior historical returns in `claimedQty`. Claims include submitted returns and quantities already returned, with released portions deducted. Each `sourceLots` entry also exposes `claimedQty` for that lot. Its `quantityBase` is issued quantity. For a selected lot, the form uses the lower of the line and lot `availableQty` values.

On the customer-return creation form and draft editor, the quantity cell subtracts other parts on the same source line and, where selected, the same lot. It shows the remaining allowance as the user types. A combined overage marks the affected rows and disables saving or sending the request. The server rechecks the combined source and lot limits for draft creation, draft edits and submission. Drafts do not hold source allowance. The draft review response provides `sourceAvailable` for the full source line and `available` for the selected line and lot.

The customer-return creation form converts the chosen entry unit to base units before sending `qtyBase`. The source supplies the carton conversion and the square-metre conversion when recorded. The request payload and server-side eligibility checks are unchanged.

## Standalone sale snapshot and source search — 25 November 2026

Standalone SALE headers may retain optional plain-text `customerName` and
`customerPhone`. `lookup?kind=sources&purpose=customer-returns` projects the
external reference and these snapshots for posted SALE lines, and searches by
both PXB number and external reference. Customer Return creation copies the
selected source snapshot and keeps the existing per-lot and source claim caps.
The source remains selectable by its document/line identity; customer name or
phone alone never selects a source.

## Reassessment claim and packaging correction — 20 November 2026

CR approval keeps already RECEIVED quantity charged to its source. When reacquiring a released allowance, the command checks both the source-line total and the original lot's remaining allowance for stock-backed direct returns. A reduction appends RELEASED for the unresolved reduction only; an increase appends REACQUIRED after taking the same source-item lock used by creation and checking the current cumulative source allowance. This applies to issue and verified historical sources and to split lines. Reductions are applied before increases, which are checked and saved sequentially. Approval cannot fall below quantity already received.

For each return_quantity_claims record, remaining = claimedQtyBase - RECEIVED - RELEASED + REACQUIRED; cumulative source charge = claimedQtyBase - RELEASED + REACQUIRED. Every event prefix must keep remaining nonnegative and reacquisition within the released allowance. Events remain append-only; the original claimed quantity and event history are not rewritten. Existing claims without REACQUIRED retain their meaning.

DIRECT inspections save the observed packaging state and optional OPEN/LOOSE measurement on each inspection portion without posting stock. Explicit portions must sum to the inspected quantity and match the declared condition when known. Without explicit portions, SEALED maps to SEALED, LOOSE to LOOSE, and OPENED/TORN/UNKNOWN to OPEN. Reassessment retains compatible recorded portions when no replacement is supplied.

SEALED inspection, approval and receipt require complete cartons. The server prefers the saved item or inspection snapshot and checks it against the verified lot of that product. For a historical return without a snapshot, the server uses the verified lot's fixed carton size and dimensions and saves the snapshot on the new inspection and receipt. Missing or incompatible carton specifications are rejected; client packaging does not replace them.

Partial receipts consume the remaining inspected portions in order, skipping quantities already posted. A whole measured portion keeps the original measurement. A fragment without its own measurement uses the original measurement as `volumeUpperBoundMm3`, not as an actual measurement; several fragments can therefore reserve more space than the original portion. Receipt-supplied portions must match inspected quantities and states, and cannot override a whole portion's measurement. Unmeasured OPEN/LOOSE portions keep the existing estimation path. Old inspection records remain readable and cannot recover a measurement that was never saved. No new collection, index, migration or backfill is required.

## Nhập kho từ chứng từ nguồn

Kho dùng **Lập phiếu nhập** trên hồ sơ khách trả hoặc giao thất bại, hoặc tìm nguồn từ **Phiếu nhập kho**. API danh sách nhận `status` phân tách bằng dấu phẩy và `receivable=true`. Khách trả lọc `ACCEPTED,PARTIAL` và có tham chiếu quyết định. Giao thất bại lọc `INSPECTED,PARTIAL`. Chi tiết trả `receivableLines` theo dòng gốc, gồm lượng còn được nhập và phẩm cấp hợp lệ. Giao thất bại có thêm tình trạng bao bì đã kiểm.

Form gọi lệnh `/receipt` của nguồn với `expectedVersion`, `idempotencyKey`, minh chứng đã đính kèm và các dòng có lượng thực nhận. ĐVT là đơn vị gốc. Form nhận hàng giao thất bại ánh xạ `SEALED` thành `SEALED`, `LOOSE` thành `LOOSE`, các tình trạng còn lại thành `OPEN`. Khi nhận lại hàng giao thất bại hoặc kiểm hàng khách trả vào khu giữ hộ, mỗi phần `OPEN` hoặc `LOOSE` có thể kèm `measuredVolumeMm3`. Nếu không có giá trị, BE dùng [công thức ước tính](NATIVE_MODEL_RUNTIME.md#mua-và-nhập). Kiểm nhận và đánh giá lại chấp nhận tình trạng bao bì `LOOSE` (hàng lẻ). Lệnh thành công trả ID phiếu nhập trong `resultRefs` và cập nhật tồn trong cùng giao dịch. Kiểm hàng, ra quyết định và bàn giao lại khách thực hiện ở hồ sơ nguồn.

## Payload and response rules

Quantities are exact decimal strings, never JS floating-point numbers. IDs identify a native parent document and stable embedded item. `items[].sources[]` identifies the source collection/document/item and linked quantity. Client DTO adapters may call display rows `lines`; storage remains `items[]`.

All business creations use a stable `idempotencyKey`; commands also require `expectedVersion` on the parent. Reuse the original payload/key after a lost response. Changing payload requires a new key. Operation records bind actor, operation, target and payload hash. Replays recheck permission and scope. Command results are `{id, version, workflowStatus, operationId, resultRefs, replayed}` in the usual `data` envelope. Lists use `data.items` with `data.total/page/limit`; detail responses include `relatedDocuments`, scoped attachment metadata and audit history.

- Stocktake locks in option lists (22 Nov 2026): `GET /return-workflows/options` flags balances and locations of a location locked by an active stocktake with `lockedByStocktake: true`, and `lookup?kind=balances` adds `lockedByStocktake` and returns `availableQty: "0"` for them; rows are kept so a stocktake-sourced defect can still reference the counted balance. See [HIEUDT_WAREHOUSE_SCOPE.md](HIEUDT_WAREHOUSE_SCOPE.md#option-lists-and-stocktake-locks-22-nov-2026).
- Defect creation: `warehouseId, balanceId, quantity, sourceKind, reason`, optional matching source item and optional initial disposition. `sourceKind=STOCKTAKE` requires the actual locked session and forbids ordinary disposition. [Superseded 22 Nov 2026: blind count removed — a non-Owner may now create a stocktake-sourced defect while the session is `COUNTING`, `kind=balances` returns real quantities without `blindCount`, and `kind=stocktakes` also offers `COUNTING` sessions to non-Owners; `redactMovement` was removed from the lot trace.] Historical rule (18 Nov 2026): while that session is `COUNTING`, a non-Owner is refused before any quantity check ("Đợt kiểm kê đang đếm…"; user decision 18 Nov 2026), because repeated over-quantity refusals would reveal the blind book; the condition goes into the count note and the defect is recorded once the session is reconciled. During `COUNTING` the balance lookup (`kind=balances`) returns such balances with null quantities and `blindCount: true`, and the session lookup (`kind=stocktakes`) does not offer a `COUNTING` session to a non-Owner. Source-free inspection is MANUAL. Detection may be followed later by `/proposals` with `lines[{lineId,qtyBase,outcome,targetQuality?}]`, evidence and note.
- Decisions: `expectedVersion, idempotencyKey, decision, reason`, optional per-item `lines[{lineId,qtyBase}]`. The form checks eligibility per line. On a mixed multi-arrival customer return, the confirmed warehouse inspection determines the accepted and refused quantities. Defect approval binds the plan and approved quantity; CR approval binds the actual current inspection snapshot. Installed/customer-damaged/verified-overdue or unknown facts cannot be approved as an eligible return.
- CR creation: `warehouseId, salesOrderId?, customerName?, idempotencyKey, lines[{salesIssueLineId OR historicalExternalLineId,lotId?,qtyBase,reason}]`. `customerName` is required only when the posted Goods Issue has no name snapshot. `lotId` is available for Goods Issue sources and must identify a lot recorded on its active issue movements; the server also enforces the per-lot claim. Never use both source types. Creation claims quantity but does not receive inventory.
- CR inspection takes version, operation key, note, evidence and `lines[{returnLineId,qtyReceived,qualityCode,packagingCondition,assessmentReason?,portions?}]`. Quality is `GOOD` or `DAMAGED`. Packaging is `SEALED`, `LOOSE`, `OPENED`, `TORN` or `UNKNOWN`. The optional `assessmentReason` is a note on the line. The request note supplies the stored reason when the line note is omitted. The older assessment payload remains accepted for existing callers. `custodyLocationId` applies to custody-backed requests. Zero records non-arrival and carries no packaging portions. The API normalizes exact decimal zero forms such as `0.0` to `0`. Reassessment uses the same observed quantity and appends facts without receiving twice.
- Receipt: version/key/note, optional evidence and `lines[{lineId,qtyBase,locationId,qualityCode,portions?}]`. GOOD uses an appropriate receiving/storage location; defective STORE goods require quarantine. DIRECT customer receipt posts only accepted quantity as STORE stock. Legacy customer receipt consumes existing customer custody and transfers ownership, not a second physical arrival. It does not reopen demand or refund money.
- FD inspection records actual quantity/quality/packaging without stock. FD receipt, source claim consumption, stock movement and original SO/WIR/OD reopening commit together. Shared source cap is effective POD + posted FD returns + unresolved FD claims <= valid PGI. Claims do not reopen demand.
- Supplier proposal: warehouse/supplier/key/note and `lines[{originLineId,balanceId,qtyBase,defectHoldId?}]`. Source must trace to a posted receipt from that supplier's PO, or that supplier's custody receipt. Proposal reserves quantity and records PROPOSED details without inventing agreement facts. Returning held goods requires the explicit evidenced hold; unrelated holds are not consumed.
- Agreement: version/key/note/reference, optional evidence and `lines[{lineId,qtyBase}]`. Every request line must appear exactly once in each verification or revision. A missing or foreign line returns HTTP 400 and saves no agreement. Enter zero for a refused line. A whole-unit product requires a whole base quantity. A revised agreement cannot go below the quantity already dispatched. Before dispatch, a complete agreement with at least one positive quantity sets `READY`. All zeros set terminal `REFUSED`, release active reservations and free source allowance in the same transaction. Inspection and dispatch require agreement on every line.
- Supplier dispatch / custody handback: version/key/note/evidence, actual `recipientName`, and source item quantities. Store-owned goods use SupplierReturnIssue; supplier-owned goods use CustodyRelease. Neither uses Owner approval.
- ACK: version/key/note, optional evidence and actual dispatch `lines[{lineId,qtyBase,outcome}]`. Whole-unit products require whole base quantities. Outcome is ACCEPTED, REJECTED or DAMAGED. Once all lines have agreements and the agreed quantities are fully dispatched, the request remains `DISPATCHED` while any quantity awaits acknowledgement. It becomes `ACKNOWLEDGED` when all dispatched quantities have an outcome. Unacknowledged quantity remains missing, independently of rejected quantity. Optional `supersedesAcknowledgementId` corrects one earlier acknowledgement of exactly the same source quantity, preserves its facts as SUPERSEDED, and retains the reconciliation reason/evidence.
- Closure requires every agreed quantity dispatched and accepted acknowledgements for every dispatched portion; disputes block closure. Explicit verified refusal plus the closure reason accounts for an unshipped portion. Unused reservations are released; defect holds remain until actually resolved. Closure never posts stock.

## Selection and review interface

The frontend requests `GET /return-workflows/options?compact=true` for warehouses and permissions only. Growing catalogs are not bundled into that response. Full options include the verified lot records in `lots[]`. Both these records and `lot` in `GET /lots/:id/trace` include the lot code, Tone and carton specifications. The API omits legacy `calibre` keys before the stored field is removed.

`GET /return-workflows/lookup` accepts `kind`, `search` (literal text, maximum 100 characters), `page`, and `limit` (default 10, maximum 25). Kinds are customers, suppliers, parties, lots, locations, balances, sources, documents, document-lines, evidence, stocktakes and holds. Optional identity filters are warehouseId, customerId, supplierId, lotId, balanceId and documentId; locationKinds is a bounded comma-separated set. `sources` uses a workflow `purpose` and optional defect sourceKind. Responses use array `data` plus `meta.total/page/limit`. Queries recheck permissions and warehouse assignments, preserve Sales source ownership, and project only selection metadata. Source rows show advisory remaining claim quantity; balances show advisory free quantity. Actual commands still lock and revalidate all limits transactionally.

Large choices open searchable, paginated record tables. Changing warehouse, partner, balance or source clears dependent choices and entered source quantities. Quantities use exact decimal validation and the selected product's whole-unit rule. Detection can create a hold without a disposal proposal; no scrap direction is preselected. Actual quantities, supplier acknowledgement outcomes and actual receiving quality require deliberate entry. Stock changes and decisions receive a scope/consequence review before submission. Row identity is stable after partial-operation row removal. An evidence upload inside a command refreshes the version without remounting its form.

`GET /return-workflows/:id/context` returns only the currently authorized parent identity, version, warehouse and evidence-upload permission for external-reference creation. Existing parent evidence is searchable without granting upload permission. After evidence upload, the reference form waits for this version before submitting. External-reference lists now include pagination totals and bounded search. No payment or stock action is added.

`GET /lots/:id/trace/records?section=documents|movements|reservations|evidence|history&page=1&limit=10` loads one bounded trace section. It uses the same warehouse and Accountant purchasing restrictions as the existing trace route, scanning only source identities before fetching the selected page. In the `documents` section, `recordType` distinguishes `CUSTOMER_RETURN_REQUEST` from `CUSTOMER_RETURN_RECEIPT`, whose `documentKind` is the same. Private storage fields and financial snapshots are excluded. The older full trace endpoint remains compatible. See the [UX review and verification record](RETURN_WORKFLOWS_UX_REVIEW_2026-11-07.md).

The trace document list includes `taskKind` for transfer orders. Only `PUTAWAY` opens the putaway task. A posted sale issue opens its goods issue and a purchase receipt opens the receipt with `kind=PURCHASE`. History shows `actorName` from the recorded username. Older events without a username display a dash.

`GET /external-references` includes `returnId` on a credit note linked directly to a readable customer return in the same warehouse. The source link opens that request. References without an accessible matching request have no link.

## Packaging, locks and stock

`InventoryBalance` uses holdingPointId/batchId/qualityStatus/ownerType/ownerId/quantityBase plus packagingPortions. STORE has no external owner ID; CUSTOMER/SUPPLIER stock has its actual owner. Every stock-changing command preserves exact quantities, acquires sorted location operation guards, checks LOCKED stocktake scopes, updates balance versions and packaging, records StockTransaction.movements, and checks destination capacity within its transaction.

`portions` declares actual SEALED/OPEN/LOOSE packaging. Incoming open/loose goods follow the receiving contract from main: use measuredVolumeMm3 when supplied, otherwise estimate from verified batch/product dimensions and reject missing dimensions. The user's outbound decision permits fractional-carton supplier dispatch and SCRAP execution: the shared split helper may open cartons or split known open portions, retaining conservative volumeUpperBoundMm3 on both fragments and no fabricated measurement. It prefers existing loose stock, preserves whole-base quantities, source caps and stock guards, and rejects a split without known volume/dimensions. Other movements keep the default whole-carton or whole-measured-portion restriction. See [Goods Issue outbound packaging](GOODS_ISSUES.md).

An active defect hold blocks its unresolved quantity, not automatically the entire balance. Reservations and pending tasks also reduce availability. Ordinary movements cannot consume held portions. Authorized defect execution and explicitly linked supplier returns consume only their selected hold. Existing multi-balance holds require explicit reconciliation before these execution commands; the API does not guess how a prior scalar resolution event should be allocated between balances.

**Supplier custody allowance.** Supplier return creation and source lookup subtract active purchase custody resolution documents and any approval still valid for the current custody receipt version. Creating a resolution invalidates that approval for further use, so the same quantity is counted once. The purchase custody receipt applies these deductions to its displayed return allowance. Custody commands and supplier return submission lock the same source line before checking quantities. A wholly refused supplier request releases its commitment.

## Historical-source decision and external results

In this implementation session the user explicitly confirmed: **“Yes—Accountant verifies with evidence.”** This authorizes the historical CR source workflow, not a broader new-sales-order verification gate. Broader D07/D08 decisions outside this scope remain open.

Historical creation is multipart with `file` and JSON `payload`: key/sourceSystem/referenceNo/referenceDate/correlationId/customerId/warehouseId/note and `lines[{productId,lotId,qtyBase,enteredUnit,baseUnitsPerUnit,returnedQty?}]`. Accountant verifies actual customer, warehouse, product/batch, historical conversion, delivered quantity and prior returns against uploaded evidence. No fake SO, GI or POD is created. Existing competing WMS source chains are rejected. Quantity claims serialize on the external source item and include prior returns. Sales can use only verified records with the required facts/evidence.

Ordinary external references remain linked to an authorized WMS parent/version and attachment; matched quantities are capped by source item and reference kind. Unique source identity/correlation indexes prevent duplicates. Invoice/Credit Note/refund/reconciliation references never execute money transfers, post stock or complete an SO.

Evidence accepts real bounded JPEG/PNG/PDF content through the existing file inspector, stores authenticated Cloudinary files by default, and retains owner/revision, checksum, actor and access category. Isolated local demos may explicitly set `EVIDENCE_STORAGE_PROVIDER=local`; files stay under `.local/evidence-storage` (or `EVIDENCE_LOCAL_DIR`) and retrieval rechecks current parent/warehouse access before returning the file for preview. Do not enable local storage in a deployed environment. Price-restricted evidence and internal storage keys are excluded from these DTOs. Synthetic seed metadata is not proof of a real inspection or delivery; acceptance uses real uploads.

`POST /return-workflows/:id/evidence` returns the attachment `_id` and its numeric `ownerRevision`, the version immediately before the upload. Attaching the file advances the parent to `ownerRevision + 1` in the same transaction. Return forms select the uploaded attachment and use the advanced version immediately when `ownerRevision` matches the form's known version, even while the detail request is still refreshing. A revision gap still goes through the command's existing version check.

## Supplier return issues in the goods issue register

`GET /api/goods-issues` includes store-owned supplier return issues (PXNCC) and supplier-owned custody releases linked to a supplier return (PXGH). It applies the same document number, source reference, warehouse, status and issue date filters across the register, then sorts and paginates the combined results. Use `issueKind=SUPPLIER_RETURN` or `issueKind=SUPPLIER_CUSTODY_RELEASE` for the individual types. Sales-order, delivery-order and warehouse-issue-request filters scope the list to their sales issue records.

Both the list and the supplier return reference link open `/goods-issues/:id`, using the actual issue identifier. `GET /api/goods-issues/:id` returns the issue status, source request, warehouse, recipient and stock lines. Reading a supplier return issue requires both `goods_issue:read` and `supplier_return:read`, with the supplier return warehouse scope. Supplier dispatch permissions and checks apply to save and post. For a single active draft, those commands accept `postingDraftId` and validate that it identifies the active draft and its stock ownership. A mixed inspection with two active drafts still posts both through one dispatch using the shared inspection.

## Compatibility and rollout

No Atlas write, reseed, index creation or connection change is part of this port. The inspected Atlas database was `wmsd_database`; the old checkout selected `sep490`. Use a native isolated local database first. Never point these APIs at the old generic-document database. Existing defect rows with no derivable warehouse scope fail closed. No warehouse ID is guessed or backfilled.

New model fields are additive: supplier details have PROPOSED/VERIFIED phase, sourceBalanceId and optional defectHoldId; verified metadata remains mandatory in VERIFIED phase. Disposition details retain targetQuality. External references optionally store customer/warehouse/status/evidence/note and historical item conversion/lot/prior returns. CustodyRelease may embed supplier acknowledgements for supplier-owned handbacks. No new collection is introduced. Old external references without complete verified historical facts are not silently made return sources.

Before a separate approved rollout, review current native indexes and affected historical records against their real sources. Existing data is not rewritten by this feature. Runtime registry disables automatic collection/index creation. Keep real evidence, secrets and backups outside Git.

## Verification

Run `npm test`, `npm run test:returns`, `npm run docs:check`, and frontend `npm run build` plus the return-workflow tests. `test:returns` uses an isolated local replica set and a random `returns_test_<ObjectId>` database; it checks that exact name before dropping only its own database and never reads `MONGODB_URI`. It defaults to `127.0.0.1:27017` (`rs0`); set `RUN_HIEUDT_TESTS=1` to use `127.0.0.1:27018` (`hieudt-test`). It does not call Cloudinary. Current branch results and the known frontend full-suite failures are recorded in [verification evidence](RETURN_WORKFLOWS_VERIFICATION.md).

The suite exercises native model/validation contracts; actual defect, CR/FD, SR and historical claim transactions; partial execution; replay; stale versions; concurrent caps; freeze rollback; wrong roles/scope; rejected custody handback; custom permissions; HTTP authentication/options/trace; and acknowledgement correction. Shared native purchase/receiving/reversal/transfer tests remain separate. These are local automated checks, not an Atlas rollout or a real-image browser acceptance claim. Record current run results and any pre-existing FE suite failures in the PR evidence.
