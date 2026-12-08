# Replenishment request backend — UC-01–UC-06

> Hợp đồng RR native quy định quyền mặc định, dữ liệu nguồn lịch sử và vòng đời RR hiện hành. Từ 08/12/2026, người lập có thể sửa RR đã duyệt khi chưa có PO còn hiệu lực. Lưu sẽ gửi duyệt lại. Chi tiết RR trả `approvalEdits` cùng lịch sử quyết định. Phần còn lại của trang mô tả runtime trước khi chuyển DB. [Hợp đồng RR hiện hành](../REPLENISHMENT_COVERAGE.md) · [PROJECT_GUIDE](../../../PROJECT_GUIDE.md)

This module reads and writes `BusinessDocument` / `DocumentLine` REPLENISHMENT
discriminators. It never changes stock, reservations, allocations, posting batches,
stock movements, approvals of other kinds, notifications or POs.

The former `docs/api/iteration-1/README.md` reference is absent from this checkout. The routes, scope and DTO contract maintained below are the available module reference.

Luồng nhập kho sau PO dùng [hợp đồng phiếu nhập kho](../GOODS_RECEIPTS.md#phiếu-nhập-kho-theo-po).

## Routes

| Method/path | Permission | Notes |
|---|---|---|
| GET `/api/replenishments` | read | scoped list, max 3 current-line preview |
| GET `/api/replenishments/options?mode=CREATE|FILTER` | create/update or read | warehouse lookup only |
| POST `/api/replenishments` | create | SAVE_DRAFT or direct SUBMIT |
| GET `/api/replenishments/:id` | read | current lines, approvals, live stock, submission summary |
| PUT `/api/replenishments/:id` | update | creator edits DRAFT or SUBMITTED; saving a SUBMITTED request re-assesses it and adds a submission snapshot (03/12/2026) |
| POST `/:id/submit` | update | saved RR submit + snapshot |
| POST `/:id/review` | approve | Owner decision: APPROVE, REJECT or REVISE (reason required); REVISE returns the request to DRAFT without approved quantities (03/12/2026). APPROVE is all-or-nothing: `lines` must carry every line at its requested quantity (03/12/2026) |
| GET `/:id/submissions` | read | paged snapshots, newest version first |
| GET `/:id/submissions/:version` | read | immutable snapshot + approval; unavailable when historical data is missing |

Routes are declared before `/:id` where needed. Validation is strict, quantities are
decimal strings and dates are Asia/Saigon calendar dates on the wire.

## Scope

- Owner reads/reviews all warehouses.
- Accountant reads assigned warehouses.
- Sales/Warehouse read only their own records in assigned warehouses.
- RR write is creator-only, with the current Warehouse/Sales role and permission;
  the current/new warehouse must be active and assigned.
- Review requires a different userId from both `createdBy` and submittedBy, even
  after a role change.

## Manual form

- Every new line has `triggerType=MANUAL_OTHER` and a nonblank reason.
- One to 100 current lines.
- Product must be active; selected conversion must be the current version for the
  same product/UOM; quantity is calculated exactly and whole-piece output must be
  integral.
- A RR may include a product above minimum; no shortage/coverage check is made.
- New source/SO/stocktake RR creation is not part of this iteration.

## State, version and history

```text
DRAFT -> SUBMITTED -> APPROVED | REJECTED
                  -> DRAFT (REVISE)
```

- 22/11/2026 (user decision): the Owner only approves or rejects with a reason.
  `REVISE` / `REVISION_REQUIRED` were removed; old RR in that state are moved to
  `REJECTED` by `npm run rr:drop-revision -- --apply` (local DB only). Approval
  history keeps its recorded `REVISE` decisions.
- Create v1; edit/submit increment version; review does not.
- DRAFT and SUBMITTED can be edited by the creator; only DRAFT can be submitted.
- 03/12/2026 (user decision, supersedes the removal note above): `REVISE` is a
  review decision again. It returns the request to `DRAFT` (no new status),
  keeps the request code, sets `header.latestDecisionId` and leaves
  `header.approvedRevision` unset. The list filter `approvalDecision=REVISE`
  returns drafts that carry such a decision.
- Omitted current lines are soft-deleted via `details.removedAt`; IDs are never
  reused and a new line number exceeds all historical line numbers.
- Submit stores an immutable ReplenishmentSubmission for that exact version with
  warehouse/product/UOM/conversion/quantity/reason snapshots.
- Review uses that snapshot, not current conversions/stock.
- 03/12/2026 (replaces the H01 reduced approval for new decisions): APPROVE needs
  one `{ lineId, approvedQtyBase }` per line with `approvedQtyBase` equal to the
  stored `qtyBase`. A different quantity, a missing, repeated or foreign line
  returns HTTP 400 and the request stays SUBMITTED. Use REVISE to change quantities.
- `approvedQtyBase` is still stored on lines and in `itemDecisions`, which PO reads.
  Earlier reduced approvals keep their quantities, reasons and PO allowance.

## Transactions and idempotency

RR commands write document/lines, snapshot when submitting, approval when reviewing,
BusinessOperation and AuditEvent under one MongoDB transaction
(`snapshot` read concern, `majority` write concern). No parallel operations run in
the transaction.

- `creationKey` is unique per creator; same payload replays the committed receipt,
  changed payload/action conflicts.
- Existing-document commands hash `operationKey` per actor and compare a canonical
  payload (action, actor, target, expectedVersion, ordered line business fields).
- Replay is checked before expectedVersion, so a lost-response retry returns the
  previous result. A changed payload uses a new key.
- Conditional document filters include `_id`, state, version and creator.

## Read behavior

List filters intersect role scope; removed lines are excluded from count/preview.
Detail returns:

- current line snapshots and approved quantity only from the APPROVE decision for
  the current version;
- live availability as an independent reference;
- approval history and submission count/history availability.

A sourced historical RR remains readable and keeps source links; manual commands
on its current non-MANUAL_OTHER lines return `ERR-RR-409-003`. It is never converted
to manual. Missing historical submission snapshots return `available=false`; the
reader does not invent history from current data.

## Tests

- `test/replenishment.test.js`
- `test/replenishment-read.test.js`
- `test/replenishment-read.integration.test.js`
- `test/iteration1-replenishment.integration.test.js`
- `test/iteration1-foundation.test.js`
