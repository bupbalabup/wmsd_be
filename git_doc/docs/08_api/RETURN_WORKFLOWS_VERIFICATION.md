# WHMS Goods Issue, Return and Notification Verification

## 12 December 2026 Atlas demo rerun

Sales selected the original Sales Order `ĐBH-KD-261212-000005` and submitted customer return `ĐTK-8C071E31-261212-000009` with one carton and four loose pieces. The Owner approved the request. Warehouse entered the two packaging portions and confirmed **1 Hộp + 4 Viên**. The receipt has one line of eight pieces, four of them in sealed packaging.

On supplier return `ĐTNCC-8C071E31-261212-000004`, Warehouse picked four pieces and confirmed packing to the automatically selected staging area. One click on **Xuất kho** posted `PXNCC-8C071E31-261212-000004` and completed the request. The Accounting view offered no follow-up action.


## 12 December 2026 Atlas related documents

The local browser reopened existing Atlas fixtures at 1440 and 390 px. The request, **Chứng từ liên quan**, inspection detail and posted receipt displayed `4 Viên`, `1 Hộp` and `1 Hộp + 4 Viên` on their corresponding lines. The mixed fixture `ĐTK-8C071E31-261212-000005` showed the combination once in the inspection summary and once on the inspection detail. The posted supplier issue continued to show `4 Viên`. The reference purchase order and receipt showed `3 Hộp`.

## 12 December 2026 Atlas unit display

The local browser used the connected Atlas test warehouse. The customer request and posted receipt displayed these quantities at both 1440 and 390 px.

| Display | Request | Receipt |
|---|---|---|
| 4 Viên | `ĐTK-8C071E31-261212-000003` | `PNKT-8C071E31-261212-000003` |
| 1 Hộp | `ĐTK-8C071E31-261212-000004` | `PNKT-8C071E31-261212-000004` |
| 1 Hộp + 4 Viên | `ĐTK-8C071E31-261212-000005` | `PNKT-8C071E31-261212-000005` |

Customer return creation rejected a carton subtotal that did not match the lot's four-piece carton. Warehouse confirmed four loose pieces on supplier return `ĐTNCC-8C071E31-261212-000002`. After staging, one click on **Xuất kho** posted `PXNCC-8C071E31-261212-000002` with four loose pieces and completed the return. The Accounting view at 390 px showed zero follow-up actions.

## 11 December 2026 Atlas rehearsal

### Tự chọn khu tập kết khi đóng gói

Kế toán lập `ĐTNCC-8C071E31-261211-000002`. API chặn Kho tạo phiếu xuất trước khi Chủ cửa hàng duyệt. Sau duyệt, Kho tạo `PXNCC-8C071E31-261211-000002` và chọn 2 viên của lô `L-8c071e39` tại ô `KE-01`. Tồn tại ô kệ vẫn là 12 sau bước lấy hàng. Xuất trước khi đóng gói bị chặn.

Khi kho thử nghiệm thiếu ô tập kết hoạt động, lệnh đóng gói trả 400 và giữ trạng thái PICKED, tồn tại kệ vẫn là 12. Sau khi khôi phục `TAP-KET` và thêm một ô thử có mã đứng sau, lệnh đóng gói chọn `TAP-KET`, chuyển 2 viên ra tập kết và để lại 10 viên ở kệ. Một lần bấm **Xuất kho** đưa tồn tập kết về 0, ghi đúng một giao dịch xuất và hoàn tất đơn trả. Máy chủ từ chối lần xuất lại. Kế toán mở đơn đã hoàn tất và thấy không còn thao tác nghiệp vụ.

### Customer and supplier returns

Both browser workflows ran against Atlas from a locally hosted frontend and API. Synthetic warehouse `REHEARSAL-8C071E31` used its own accounts, product, lot, storage location and staging location. The purchase receipt and original sale were created through the API to supply the return fixtures.

| Case | Observed result |
|---|---|
| Supplier stock return | Accounting submitted `ĐTNCC-8C071E31-261211-000001`. The Owner approved it. Warehouse created `PXNCC-8C071E31-261211-000001`, picked and packed four pieces, then clicked **Xuất kho** once. One POST returned 200. The request became COMPLETED, the issue became POSTED, and the staging balance went from four to zero with one stock movement. Accounting had zero follow-up buttons. |
| Supplier guards | Accounting could not post (403). A second Warehouse post with a new command key was rejected (400) and the stock movement count stayed at one. Atlas rejected nine pieces against a limit of eight (400) and stored no request. |
| Customer direct intake | Sales found `ĐBH-KD-261211-000001` by phone and created `ĐTK-8C071E31-261211-000001`. The Owner approved it. Warehouse used **Chốt kiểm và nhập kho** and receipt `PNKT-8C071E31-261211-000001` posted three pieces to `KE-01`. The storage balance went from six to nine. |
| Customer allowance and partial intake | Four pieces were rejected (400) after three of the six sold had already been received. A new request for the remaining three, `ĐTK-8C071E31-261211-000002`, stayed open after a one-piece receipt and completed after a second two-piece receipt. |

The browser workflow ran at 1440 px with the fixture users' normal role permissions. The Accounting completion detail showed the creation date and posted issue count at 390 px without horizontal overflow. The handover date and inspection-round count were removed from this stock-return screen. Cross-warehouse filtering, legacy custody, mixed intake and exceptional recovery cases remain pending for the Atlas rehearsal.

## 25 November 2026 rehearsal

Verification run 25 November 2026; workflow contract and repository status reconciled 26 November 2026. The implementation was developed on the existing `trungph` branches. Existing user data and unrelated changes were left intact.

## Workflow contract at the November rehearsal

- New Sales Orders use the delivery schedule and FIFO reservations. Warehouse posts the scheduled Goods Issue; Sales records customer receipt on that issue with recipient, actual time, quantity and evidence. SO-linked Customer Returns are limited by confirmed customer-received quantity and outstanding claims.
- Standalone SALE is also active: Sales enters an external order reference and submits without creating a Sales Order; a Store Owner other than the creator approves the same issue; Warehouse picks the actual lot and posts it. Customer Return allowance for a standalone issue is capped by posted quantity less undelivered returns and outstanding claims.
- Return-source options use active stock transactions to show the actual issued lot or lots and remaining quantity per lot. Sales may split one source across lots. The selected lot is retained through inspection, decision and Goods Receipt.
- A Supplier Return links to a posted Purchase Receipt. `GI_SUPPLIER_RETURN` records the outbound stock dispatch. The Accountant records the supplier's response as `ACK_SR` on the Supplier Return; Goods Issue has no vendor confirmation field. Closing the return does not move stock.

## Automated verification

| Repository | Check | Result |
|---|---|---|
| Backend | `npm test` | 302 passed, 139 skipped, 0 failed (441 total). |
| Backend | `RUN_HIEUDT_TESTS=1 npm run test:returns` | 26 passed, 0 failed on the isolated `hieudt-test` replica set. |
| Backend | `RUN_GOODS_ISSUE_TESTS=1 RUN_HIEUDT_TESTS=1 node --test test/direct-sales.integration.test.js` | 1 passed. Covers direct and legacy sources, lot caps, multi-lot Customer Return receipt, stock and notifications. |
| Backend | `RUN_GOODS_ISSUE_TESTS=1 MONGODB_TEST_PORT=27020 MONGODB_TEST_REPLICA_SET=whmsRehearsal node --test test/goods-issues.integration.test.js` | 4 passed. The legacy Goods Issue test now seeds its historical pre-schedule Sales Order directly and covers request-based issue, role scope, once-only posting and manual issue approval. |
| Backend | Local evidence provider tests | Passed in `npm test`; the Cloudinary live test is skipped without credentials. |
| Backend | `npm run docs:check` | Passed: 3 instruction files identical, 62 collections, 1094 local links and change-log signals. |
| Frontend | `pnpm exec vitest run src/features/goods-issues src/features/return-workflows` | 60 passed across 8 files. |
| Frontend | Focused ESLint, `pnpm typecheck`, `pnpm build` | Passed. |
| Frontend | `pnpm test` | 760 passed, 9 failed across 5 files (769 total). The failures are the same unrelated baseline failures: 4 Create Account tests, 1 profile email-OTP timeout, 1 replenishment table test, 1 transfer-receipt test and 2 transfer-flow tests. |

The 60-test feature run above and the demo-specific FE run of 27/32 in [TRUNG_DEMO_LOCAL](../09_phat_trien/TRUNG_DEMO_LOCAL.md#nghi%E1%BB%87m-thu-k%E1%BA%BF-ho%E1%BA%A1ch-xu%E1%BA%A5t-b%C3%A1n-v%C3%A0-tr%E1%BA%A3-h%C3%A0ng--25112026) are separate results. In the demo-specific run, five jsdom/Ant Design interaction cases failed; no visual layout review was completed for that acceptance run.

## Browser rehearsal and isolated fixtures

All rehearsal records are synthetic and explicitly marked as demo-only. Supplier actions were simulated; no customer or supplier was contacted.

| Flow | Fixture and observed result |
|---|---|
| Customer Return | `ĐTK-K-GACH-01-261125-000002` completed at version 5. Warehouse inspected one piece of lot `AP6601-260928-B`; Sales approved one; Warehouse posted `PNKT-K-GACH-01-261125-000001` to `G-01-2` as good stock. The original lot is visible on both the return and receipt. The lot balance moved from 104 to 105 exactly once. |
| Supplier Return | `ĐTNCC-K-GACH-01-261125-000002` completed at version 9 after agreement, dispatch, simulated supplier acknowledgement and close. Source lot balance `AP6601-261001-A` moved from 330 to 329 on dispatch; acknowledgement and close added no stock movement. |

Warehouse, Sales and Accountant roles completed the functional browser actions listed in the fixture table. Each stage produced the expected in-app notification for the other responsible role; the worker's per-user event keys prevent duplicate deliveries. Supplier notifications after acknowledgement and closure returned to the Warehouse requester. Customer Return inspection, approval and receipt notifications reached Sales/Warehouse as expected. This functional rehearsal is separate from the visual layout review, which was not run for the demo-specific acceptance result above.

The earlier open rehearsal fixtures remain available for another demo: `ĐTK-K-GACH-01-261125-000001` (open Customer Return) and `ĐTNCC-K-GACH-01-261125-000001` (Supplier Return awaiting agreement).

## Data and runtime

- Atlas `wmsd_database` was connected and queried read-only for database/collection metadata (60 collections). No Atlas documents, stock, indexes or permissions were changed.
- All writes and browser rehearsal actions used local database `wmsd_trung_rehearsal_20261125` on `127.0.0.1:27020` (`whmsRehearsal`). Test suites used separate isolated local databases.
- The local backend ran with `EVIDENCE_STORAGE_PROVIDER=local`, private evidence under the ignored `.local/evidence-storage` directory, and outbound email disabled. Cloudinary remains the default provider for other environments; the live Cloudinary integration was not exercised.
- Frontend and backend rehearsal servers use `127.0.0.1:3342` and `127.0.0.1:3341`. The browser was left signed out after completing role checks.

## GitHub status

The implementation has since been integrated into the backend and frontend `main` branches. The records and browser actions above were local; no remote database write or production rollout was performed.
