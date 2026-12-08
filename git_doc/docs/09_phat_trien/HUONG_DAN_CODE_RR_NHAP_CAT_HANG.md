# Hướng dẫn đọc code: từ Yêu cầu bổ sung (RR) đến Nhập hàng và Cất hàng

> RR duyệt theo đơn vị gốc và có thể tách thành nhiều PO theo hạn mức còn lại từng dòng (hoặc đóng một chiều sang `CLOSED` khi không còn PO nháp). PO tách riêng đơn vị tính giá (`priceUnit`, `priceUnitsPerBase`) khỏi đơn vị đặt, đối chiếu tổng lượng đặt của các PO chưa hủy theo đơn vị gốc và chỉ áp dụng ngoại lệ vượt trần cho thùng. Phiếu nhập mua ghi tồn vào bãi tiếp nhận. Từ 08/12/2026, ghi sổ nhập mua tự sinh yêu cầu cất hàng cho phần hàng tốt. Thủ kho chọn ô lưu trữ ở màn Cất hàng. Các ví dụ BF03 bên dưới vẫn áp dụng cho phiếu cũ chưa có yêu cầu.
>
> Tham chiếu mã nguồn tại BE `cc640d5` và FE `a9626ca`. [Phần 2](#phần-2--giải-phẫu-chi-tiết-từng-hàm-theo-thứ-tự-thực-thi) mô tả luồng chính theo thứ tự gọi. [Phần 2B](#phần-2b--luồng-phụ-và-luồng-liên-quan) tra cứu trạng thái, điều kiện sửa, hủy, đóng, mở lại, đảo phiếu, giữ hộ và bằng chứng. [Phần 4](#phần-4--kiểm-thử-đã-chạy) lưu kết quả theo từng lượt chạy.
>
> Danh mục liên quan gồm [sản phẩm và lô](#2b12-sản-phẩm-và-lô), [nhà cung cấp](#2b13-nhà-cung-cấp), [đơn vị tính](#2b14-đơn-vị-tính) và [quy đổi, làm tròn số lượng](#2b15-quy-đổi-và-làm-tròn-số-lượng).

## Migration đơn vị giá PO

**Bước triển khai bắt buộc:** database có PO lập trước ngày tách đơn vị giá phải chạy `migrate-po-price-unit.mjs` trước khi mở luồng. PO thiếu `priceUnit`/`priceUnitsPerBase` bị chặn phát hành.

Migration chuẩn bị toàn bộ PO, gồm nháp, đã nhận đủ, chốt thiếu và đã hủy, cho hợp đồng đơn vị giá dùng chung. Tăng version mỗi PO đã chuyển. Giữ tổng PO và thành tiền đã lưu để đọc lại khi một dòng phiếu nhận đủ lượng. Kiểm tra mức lệch khi nhận một phần trước khi ghi.

1. Từ repo BE, chạy `node --test test/po-price-unit-migration.test.js` với `RUN_NATIVE_API_TESTS=1` trên replica set localhost. Bộ test tạo database riêng, chạy thử, ghi, chạy lại và phục hồi.
2. Với `MONGODB_URI` của database đã xác nhận, chạy `node scripts/migrate-po-price-unit.mjs`. Báo cáo dry-run nằm trong `db-backups/` và nêu số PO, phiếu nhận, nhóm chuyển đổi, các chênh lệch và các dòng cần xử lý.
3. Khi đã được duyệt ghi Atlas, tạm dừng luồng PO/nhập mua, chuẩn bị bản sao, triển khai BE/FE và chạy lại dry-run. Chạy `node scripts/migrate-po-price-unit.mjs --apply --allow-remote` khi báo cáo có 0 blocker. Kiểm tra nháp, phiếu nhập và kết quả đối soát trước khi mở lại luồng.
4. Để phục hồi, dùng `node scripts/migrate-po-price-unit.mjs --rollback <apply-report> --allow-remote` trong cửa sổ bảo trì. Rollback kiểm tra database, version và giá trị sau chuyển. Nếu phục hồi giá cũ, dùng lại bản BE/FE cũ trước khi mở luồng.

Dry-run 30/11/2026 trên Atlas `wmsd_database` quét 47 PO với 94 dòng và 48 phiếu nhập. Kế hoạch chuyển 1 dòng M1, 11 M2, 71 M3 và 11 M4. Có 13 dòng nhận một phần trên 10 phiếu chênh trong ngưỡng, mức lớn nhất 0,000020 đồng. Có 0 blocker.

Apply đã commit trên Atlas test `wmsd_database` ngày 30/11/2026 theo yêu cầu người dùng. Đã đối chiếu bản sao với cả 47 PO sau ghi. Đủ 94 snapshot giá, mỗi PO tăng version một lần, các trường ngoài giá và metadata cập nhật khớp bản sao. Dry-run hậu kiểm báo 0 PO còn cần chuyển. Đối soát giữ 1 vấn đề đã có từ trước và không phát sinh vấn đề mới. Người dùng deploy BE/FE sau.

## 1. Thông tin quy trình nghiệp vụ

- **Tên quy trình:** Bổ sung hàng qua mua hàng — RR → PO → Hàng đến & Kiểm nhận → Phiếu nhập mua (ghi tồn). Kho mở yêu cầu cất hàng để đưa hàng lên kệ.
- **Bối cảnh:** Kho (hoặc Sales) thấy thiếu hàng, lập **Yêu cầu bổ sung** (RR, mã `YCBS-...`). Owner duyệt số lượng. Kế toán lập **Đơn mua hàng** (PO, `ĐMH-...`) gửi nhà cung cấp. Khi xe hàng đến, thủ kho ghi **Hàng đến kho** (`HĐK-...`) và **Phiếu kiểm nhận** (`PKN-...`), đếm theo lô, chấm chất lượng. Hàng đạt được lập **Phiếu nhập mua** (`PNM-...`), ghi tồn vào **bãi tiếp nhận** (vị trí `RECEIVING`). Thủ kho mở yêu cầu cất hàng và xác nhận vị trí lưu trữ.
- **Lệnh thay đổi chứng từ:** các lệnh RR, PO, kiểm nhận, nhập mua và BF03 dùng `command()` để chạy trong MongoDB transaction, xử lý gửi lại, kiểm `version` khi sửa chứng từ và ghi `audit_logs`. Bút toán thay đổi tồn nằm trong `stock_transactions.movements`.

### Mã chứng từ

Mã phiếu chính là `_id` của document (kiểu chuỗi), sinh bởi `nextDocumentFields()` theo mẫu `<tiền tố>-<mã kho>-<YYMMDD>-<6 số>`, ví dụ `YCBS-K01-261116-000001`. Bảng tiền tố `documentTypes` nằm ở [document-number.js:5](../../../src/shared/utils/document-number.js#L5). Riêng `LCV` (và các phiếu điều chuyển) dùng mã kho rút gọn qua `compactUnit`, ví dụ kho `K-GACH-01` thành `KG1`.

| Loại | Tiền tố | Model | Collection |
|---|---|---|---|
| RR | `YCBS` | `ReplenishmentRequest` | `replenishment_requests` |
| PO | `ĐMH` | `PurchaseOrder` | `purchase_orders` |
| ARR | `HĐK` | `GoodsArrival` | `goods_arrivals` |
| INS | `PKN` | `GoodsInspection` | `goods_inspections` |
| GR | `PNM` | `PurchaseReceipt` (discriminator `PURCHASE`) | `goods_receipts` |
| CRCV | `PNGH` | `CustodyReceipt` (nhánh giữ hộ) | `custody_receipts` |
| CREL | `PXGH` | `CustodyRelease` (trả hàng giữ hộ cho NCC) | `custody_releases` |
| REV | `PĐN` | `StockReversal` (đảo phiếu nhập/giữ hộ) | `stock_reversals` |
| TO | `LCV` | `TransferOrder` (`header.taskKind = 'RELOCATE'`) | `transfer_orders` |

### API theo thứ tự quy trình

Tất cả có tiền tố `/api` ([app.js](../../../src/app.js), [routes.js](../../../src/routes.js)).

| Bước | Method & path | Hàm service | File |
|---|---|---|---|
| 1 | `POST /replenishments` | `createReplenishment` | [replenishment.commands.js:467](../../../src/modules/replenishments/replenishment.commands.js#L467) |
| 1b | `PUT /replenishments/:id` | `updateReplenishment` | [replenishment.commands.js:499](../../../src/modules/replenishments/replenishment.commands.js#L499) |
| 2 | `POST /replenishments/:id/submit` | `submitReplenishment` | [replenishment.commands.js:533](../../../src/modules/replenishments/replenishment.commands.js#L533) |
| 3 | `POST /replenishments/:id/review` | `reviewReplenishment` | [replenishment.commands.js:558](../../../src/modules/replenishments/replenishment.commands.js#L558) |
| 4 | `POST /purchase-orders` | `createPurchaseOrder` | [purchase-order.commands.js:260](../../../src/modules/purchase-orders/purchase-order.commands.js#L260) |
| 5 | `POST /purchase-orders/:id/confirm` | `confirmPurchaseOrder` | [purchase-order.commands.js:335](../../../src/modules/purchase-orders/purchase-order.commands.js#L335) |
| 6 | `POST /purchase-orders/:id/inspections` | `createInspection` | [goods-inspection.service.js:194](../../../src/modules/goods-inspections/goods-inspection.service.js#L194) |
| 6b | `PUT /goods-inspections/:id` | `updateInspection` | [goods-inspection.service.js:237](../../../src/modules/goods-inspections/goods-inspection.service.js#L237) |
| 7 | `POST /goods-inspections/:id/confirm` | `confirmInspection` | [goods-inspection.service.js:277](../../../src/modules/goods-inspections/goods-inspection.service.js#L277) |
| 8 | `POST /goods-receipts/purchase/:id/post` | `postReceipt` | [purchase-receipt.service.js:30](../../../src/modules/goods-receipts/purchase-receipt.service.js#L30) |
| 9a | `GET /goods-receipts/purchase/:id` | `getDocument` → `enriched` | [purchase-read.service.js:375](../../../src/modules/po-receiving/purchase-read.service.js#L375), [enriched:212](../../../src/modules/po-receiving/purchase-read.service.js#L212) |
| 9b | `GET /location-movements/options?warehouseId=…` | `locationMovementOptions` | [location-movement.service.js:332](../../../src/modules/location-movements/location-movement.service.js#L332) |
| 9 | `POST /location-movements` | `createLocationMovement` | [location-movement.service.js:234](../../../src/modules/location-movements/location-movement.service.js#L234) |
| 9c | `PATCH /location-movements/:id` · `POST /location-movements/:id/cancel` | `editLocationMovement` · `cancelLocationMovement` | [location-movement.service.js:408](../../../src/modules/location-movements/location-movement.service.js#L408), [:439](../../../src/modules/location-movements/location-movement.service.js#L439) |
| 10 | `POST /location-movements/:id/confirm` | `confirmLocationMovement` | [location-movement.service.js:469](../../../src/modules/location-movements/location-movement.service.js#L469) |

**Cách tổ chức router sau đợt tách module ngày 25/11/2026:**
- **Bước 4–5 (PO):** [purchase-order.routes.js](../../../src/modules/purchase-orders/purchase-order.routes.js) gom cả route đọc và lệnh (đã xóa `purchase-order.commands.routes.js`), qua [purchase-order.validation.js](../../../src/modules/purchase-orders/purchase-order.validation.js) → [purchase-order.controller.js](../../../src/modules/purchase-orders/purchase-order.controller.js) → `purchase-order.service.js` (đọc) hoặc `purchase-order.commands.js` (lệnh).
- **Bước 6, 6b, 7 (Kiểm nhận):** tách hẳn sang module [goods-inspections/](../../../src/modules/goods-inspections/). File [goods-inspection.routes.js](../../../src/modules/goods-inspections/goods-inspection.routes.js) xuất hai router: `purchaseOrderInspectionRouter` (gắn vào `/purchase-orders` cho bước 6 và `GET /:id/inspection-context`) và `inspectionRouter` (gắn vào `/goods-inspections` cho bước 6b–7, hủy nháp, sửa kết quả kiểm), đi qua `goods-inspection.validation.js` → `goods-inspection.controller.js` → `goods-inspection.service.js` / `goods-inspection.correction.js`.
- **Bước 8 (Phiếu nhập mua):** `receiptRouter` nằm trong [purchase-receipt.routes.js](../../../src/modules/goods-receipts/purchase-receipt.routes.js), được [goods-receipt.routes.js](../../../src/modules/goods-receipts/goods-receipt.routes.js) gắn vào `/goods-receipts/purchase`, đi qua `purchase-receipt.validation.js` → `purchase-receipt.controller.js` → `purchase-receipt.service.js` (riêng preflight/đảo gọi sang `stock-reversal.service.js`).
- **Tầng đọc, hàng đợi & bằng chứng chung:** [po-receiving/](../../../src/modules/po-receiving/) chỉ còn giữ `purchaseReceivingRouter` (3 route đọc của PO: `receiving-summary`, `receiving-trips`, `receiving-operations/:key`), `queueRouter` (`/purchase-receiving/queue`) và `purchaseDocumentRouter` (`/purchase-documents/:id/history` và 4 route bằng chứng), cùng `purchase-read.service.js`, `purchase-evidence.service.js`, `purchase-reconciliation.js`.
- **Giữ hộ NCC & Đảo phiếu:** tách sang [custody/](../../../src/modules/custody/) (`custodyRouter` ở `/custody-receipts`, `custodyReleaseRouter` ở `/custody-releases`) và [stock-reversals/](../../../src/modules/stock-reversals/) (`reversalRouter` ở `/stock-reversals`).
- **Bước 9–10 (Chuyển vị trí BF03):** [location-movement.routes.js](../../../src/modules/location-movements/location-movement.routes.js) với `checkPermission` riêng (`stock_relocation:read/create/confirm`); controller ([location-movement.controller.js](../../../src/modules/location-movements/location-movement.controller.js)) gọi trực tiếp [location-movement.service.js](../../../src/modules/location-movements/location-movement.service.js) (đã bỏ `location-movement.lifecycle.js`).

Các route có quyền cố định thường đi qua `authenticate → checkPermission → validate → controller → service`. Service chọn quyền theo từng trường hợp cho route RR có quyền động, route bằng chứng và route đọc phiếu nhập gộp. Ba router gắn dưới `/purchase-orders` dùng cùng cờ `AUTHENTICATED` để tránh nạp lại `User` trong tầng route. Xem 2.0 và 2B.7.

Vai trò thực hiện theo seed quyền ([permissions.data.js](../../../src/seeds/data/permissions.data.js)): Sales và Thủ kho lập/sửa/gửi RR; Owner duyệt RR; Kế toán lập, phát hành, đổi ngày, chốt thiếu, mở lại, hủy PO và quyết định xử lý hàng giữ hộ (`purchase_custody:decide`); Thủ kho kiểm nhận, ghi nhập, đảo phiếu, thực hiện xử lý giữ hộ (`purchase_custody:execute`) và chuyển vị trí.

> **Đã gỡ (17/11/2026):** `GET /goods-receipts/purchase/:id/putaway-context`, `POST /goods-receipts/purchase/:id/putaway-tasks`, toàn bộ `/api/putaway-tasks` và hàng đợi `stage=AWAITING_PUTAWAY` của `/purchase-receiving/queue`. File `purchase-putaway.service.js` (gồm `createPutaway`, `confirmPutaway`, `placementQuantities`, `linePortionIds`) không còn. Quyết định ghi tại [change_logs.md](../../change_logs.md) mục "17/11/2026 - Chuyển hàng nhập mua bằng BF03".

---

# Phần 1 — Bức tranh tổng quan & bản đồ MongoDB Models

## 1.1. Luồng đi từ đầu đến cuối (End-to-End Flow)

1. **Lập RR (nháp hoặc gửi luôn).** Nhân viên kho/Sales chọn kho, ngày cần hàng, lý do và từng dòng sản phẩm + đơn vị + số lượng. Server quy đổi số lượng sang **đơn vị gốc** (`qtyBase`), tự đánh giá tồn khả dụng, RR đang mở, PO đang về và tồn ở kho khác. Nếu có cảnh báo, người lập phải xác nhận "vẫn cần" kèm giải trình. RR được lưu `DRAFT` (hoặc `SUBMITTED` nếu `action = 'SUBMIT'`), `version = 1`.
2. **Sửa RR** (chỉ người lập, chỉ khi `DRAFT`, chưa có PO). Mỗi lần sửa tăng `version`.
3. **Gửi duyệt RR.** Server đánh giá lại từng dòng theo dữ liệu mới nhất, rồi chụp **ảnh bất biến** (`submissions[]`) gồm kho, sản phẩm, đơn vị, hệ số quy đổi, số lượng. Trạng thái → `SUBMITTED`.
4. **Owner duyệt RR.** Người duyệt phải khác người lập. Với `APPROVE`, xét mọi dòng và gửi lượng gốc `approvedQtyBase` cho từng dòng. Giảm lượng cần lý do riêng trên dòng. Dòng thùng chỉ duyệt lượng tương ứng số thùng nguyên. Quyết định được ghi vào `approval_history`. Owner chỉ chọn duyệt (`APPROVE`) hoặc từ chối có lý do (`REJECT`); RR chuyển sang `APPROVED` hoặc `REJECTED`. Từ 22/11/2026 không còn quyết định `REVISE` / trạng thái `REVISION_REQUIRED`.
5. **Lập PO từ RR đã duyệt.** Mỗi dòng PO trỏ về một dòng RR và quyết định duyệt còn hiệu lực. Từ 29/11/2026 (`ef152df`), **một RR đã duyệt có thể lập nhiều PO** (theo dòng/NCC, mỗi PO vẫn thuộc một RR và một kho); [chỉ mục `replenishmentRequestId`](../../../src/models/purchase-order.model.js#L67) là **non-unique partial index**, áp dụng khi trường là chuỗi hoặc ObjectId. Lệnh hủy PO gỡ trường này và giữ liên kết lịch sử trong `sources[]`. Hạn mức BR-08 xét trên **cả nhóm** dòng PO chưa hủy của cùng dòng RR (`groupWithinApproved`, 2.5). Form PO ở FE tính trần nhập bằng `rrLineAllowance` và `maxEnteredQtyInGroup` từ `purchaseLineLinks[].roundingAllowanceQtyBase`; `touchReplenishment` ghi `updatedAt` của RR để tuần tự hóa các lệnh lập/sửa/phát hành/hủy PO và đóng RR. Kế toán có thể đổi đơn vị đặt bằng `uomCode`, và từ 30/11/2026 bắt buộc chọn riêng **đơn vị tính giá** `priceUnit` (đơn vị gốc hoặc đơn vị diện tích đủ điều kiện), lưu `priceUnitsPerBase` và tính `lineAmount = round(unitPurchasePrice × qtyBase × priceUnitsPerBase, 6)`. Dòng mới hoặc dòng tăng lượng chỉ dùng phần hạn mức còn lại; dòng đặt theo thùng được làm tròn lên bằng thùng của chính nó (mục 2.5). Khi không muốn lập thêm PO cho phần dư của RR, Owner hoặc Kế toán có thể đóng RR sang `CLOSED` (`POST /replenishments/:id/close`) nếu không còn PO `DRAFT`. PO mới lưu `DRAFT`.
6. **Phát hành PO.** Kiểm lại RR vẫn `APPROVED` cùng revision, sản phẩm/NCC/kho còn hoạt động. PO → `OPEN`. Sản phẩm bị tắt **sau** khi phát hành vẫn được kiểm nhận, ghi nhập và giữ hộ.
7. **Hàng đến – lập phiếu kiểm nhận.** Thủ kho ghi thời điểm đến, người giao, dòng PO, **lô thực nhận**, số đếm, chất lượng, quyết định và tình trạng bao bì. [Form Kiểm hàng](../08_api/GOODS_RECEIPTS.md#lựa-chọn-trên-form-kiểm-hàng) dùng bộ lựa chọn tinh gọn và giữ giá trị đã lưu của phiếu cũ khi mở lại. Server "chạm" `updatedAt` của PO (không đổi `version`) để lệnh hủy PO chạy song song phải xung đột, rồi tạo cùng lúc `GoodsArrival` + `GoodsInspection` ở `DRAFT`. Chưa có tồn kho.
8. **Xác nhận kiểm nhận.** Server kiểm tổng lượng `ACCEPT` không vượt phần PO còn được nhận; bắt buộc chọn **vị trí RECEIVING** cho mỗi dòng `ACCEPT`. Sinh **Phiếu nhập mua `DRAFT`** cho phần `ACCEPT`, sinh **Phiếu giữ hộ** cho phần `CUSTODY`. Kiểm nhận → `CONFIRMED`, Hàng đến → `RECORDED`.
9. **Ghi tồn phiếu nhập mua.** Server khóa kho và các vị trí, đối chiếu lại nguồn kiểm nhận, tìm/tạo `stock_holding_points` + `inventory_balances` (chủ hàng `STORE`, chất lượng `GOOD`), cộng tồn, tách **kiện** (`packagingPortions`: thùng nguyên `SEALED` / hàng lẻ `LOOSE`/`OPEN`), ghi `stock_transactions` (`PURCHASE_RECEIPT`), kiểm sức chứa. Phiếu → `POSTED`. PO → `PARTIAL` nếu còn lượng phải giao; hết lượng phải giao thì `COMPLETED`, hoặc `CLOSED` (kèm `closedAt`) nếu có dòng đã chốt thiếu (quyết định 23/11/2026).
10. **Mở yêu cầu cất hàng.** Với phiếu mới, mở yêu cầu từ phiếu nhập hoặc màn Cất hàng rồi chọn ô lưu trữ cho từng dòng. Với phiếu cũ chưa có yêu cầu, dùng BF03 như sau. Chi tiết phiếu nhập đã ghi trả `receivingBalanceId` cho từng dòng và `capabilities.relocate`. Nút **Chuyển vị trí** mở form BF03 với kho và số dư ở bãi tiếp nhận. Thủ kho chọn số dư nguồn (kèm `sourceBalanceVersion`), vị trí đích, đơn vị và **số nguyên** thùng/viên, ghi lý do. Chế độ "Thùng nguyên + viên rời" tách một hàng trên form thành tối đa hai dòng `packagingState: 'SEALED'` và `'LOOSE'` cùng nguồn, đích. Số dư tại vị trí đang có khóa kiểm kê `LOCKED` không được đưa làm nguồn (mọi vai trò; kiểm kê mù đã bỏ từ 22/11/2026). Server tạo `TransferOrder` `taskKind: 'RELOCATE'` ở `OPEN`. Chưa di chuyển tồn; lượng trên lệnh mở được tính là "đang chờ" nên lệnh khác không lấy chồng được. Người lập có thể sửa hoặc hủy lệnh.
11. **Xác nhận cất hàng.** Lệnh PUTAWAY chuyển tồn từ bãi nhận tới các ô đã chọn trong cùng giao dịch. Với lệnh BF03 của phiếu cũ, áp dụng các bước sau. Chỉ **người lập lệnh** được xác nhận. Có thể xác nhận một phần (`PARTIAL`) rồi xác nhận tiếp. Server kiểm số dư nguồn chưa bị ai đổi, khóa kho/vị trí, chuyển tồn bằng `moveStock`, ghi `StockTransaction` `operation: 'RELOCATE'`, kiểm sức chứa. Đủ mọi dòng ⇒ `CONFIRMED`. Hàng ở ô `STORAGE` có `isPickable` được tính vào tồn khả dụng.
12. **Mọi bước** trả về một "biên nhận" `{ id, version, workflowStatus, operationId, resultRefs, replayed }`. Gửi lại cùng `operationKey`/`creationKey` và cùng payload sẽ nhận lại đúng biên nhận cũ (`replayed: true`) thay vì làm lại.

### Sơ đồ trạng thái

```text
RR : DRAFT ─submit─► SUBMITTED ─review─► APPROVED ─close─► CLOSED   (hoặc review REJECT ─► REJECTED; cancel khi chưa có PO ─► CANCELLED)
PO : DRAFT ─confirm─► OPEN ─post GR một phần─► PARTIAL ─post GR đủ─► COMPLETED
     OPEN/PARTIAL ─hết lượng phải giao và có lượng chốt thiếu─► CLOSED
     DRAFT/OPEN ─cancel nếu đủ điều kiện─► CANCELLED
PO CLOSED còn lượng chưa nhận (sau đảo GR) ─reopen─► PARTIAL │ OPEN
ARR: DRAFT ─confirm INS─► RECORDED   (hủy INS nháp ─► CANCELLED)
INS: DRAFT ─confirm─► CONFIRMED      (hủy nháp ─► CANCELLED)
GR : DRAFT ─post─► POSTED ─reverse─► REVERSED   (hủy nháp ─► CANCELLED)
CRCV (giữ hộ NCC): DRAFT ─post─► POSTED ─reverse─► REVERSED   (hủy nháp ─► CANCELLED)
CREL (trả giữ hộ): DRAFT ─post─► POSTED  (nhánh /custody-releases; nhánh trả NCC ở return-workflows hỗ trợ thêm hủy nháp/đảo)
REV (phiếu đảo)  : tạo thẳng ở POSTED trong cùng giao dịch đảo
PO sau khi đảo GR: về PARTIAL nếu còn lượng đã nhận, ngược lại OPEN; PO CLOSED giữ nguyên (Kế toán mở lại bằng reopen)
TO : OPEN ─confirm thiếu─► PARTIAL ─confirm đủ─► CONFIRMED   (cancel khi OPEN/PARTIAL ─► CANCELLED; sửa chỉ khi OPEN)
```

**Phân biệt trạng thái kết thúc hẳn (terminal) và trạng thái còn quay lại được:**
- **Kết thúc hẳn (không đổi trạng thái nữa):** `RR` (`CLOSED`, `REJECTED`, `CANCELLED`), `PO` (`CANCELLED`), `ARR` (`RECORDED`, `CANCELLED`), `INS` (`CONFIRMED`, `CANCELLED` — sửa kiểm đã xác nhận tạo cặp `ARR`/`INS` mới thay thế, không đổi trạng thái bản cũ), `GR`/`CRCV` (`CANCELLED`, `REVERSED`), `REV` (`POSTED`), `TO` (`CONFIRMED`, `CANCELLED`).
- **Có thể quay lại / mở lại:** `PO` `COMPLETED` tự lùi về `PARTIAL`/`OPEN` khi đảo `GR`; `PO` `CLOSED` mở lại về `PARTIAL`/`OPEN` bằng `reopen` nếu còn lượng chưa nhận sau khi đảo `GR`; `GR`/`CRCV` `POSTED` sang `REVERSED` qua lệnh đảo. Chi tiết điều kiện từng hành động xem [Ma trận trạng thái và điều kiện Sửa / Hủy / Đóng–Mở lại / Đảo](#ma-trận-trạng-thái-và-điều-kiện-sửa--hủy--đóngmở-lại--đảo).

### Bản đồ nhánh: luồng phụ gắn vào luồng chính ở đâu

```text
Lập RR ──► Gửi ──► Duyệt ──► Lập PO (1..n) ──► Phát hành ──► Kiểm nhận ──► Xác nhận kiểm ──► Ghi nhập ──► Chuyển vị trí ──► Xác nhận chuyển
  │         │        │         │                 │              │               │                 │              │
  │         │        ├─ đóng RR (2B.2.7)         │              │               ├─ ACCEPT ─► PNM  │              ├─ sửa / hủy lệnh (2.14)
  ├─ sửa (2.2)       │         ├─ sửa PO (2B.3.1)│              ├─ sửa (2.8)    ├─ CUSTODY ─► PNGH ─► nhánh giữ hộ (2B.8)
  ├─ rút / hủy RR (2B.2.5)     ├─ hủy PO (2B.3.5) ──► giải phóng hạn mức dòng RR ├─ REJECT ─► chỉ còn trên phiếu kiểm
  │                  │         │                 ├─ đổi ngày giao (2B.3.2)      │                 │
  │                  └─ REJECT ─► REJECTED       ├─ chốt thiếu (2B.3.3)         ├─ hủy kiểm nháp (2B.4.3)
  │                                              │                              ├─ sửa kết quả kiểm đã xác nhận (2B.5)
  │                                              │                              │                 ├─ hủy phiếu nhập nháp / đổi bãi (2B.4.3, 2B.4.4)
  │                                              │                              │                 └─ đảo phiếu nhập (2B.6) ──► PO CLOSED? ─► mở lại (2B.3.4)
  └─ bằng chứng đính kèm cho PO, kiểm nhận, phiếu nhập, giữ hộ, lệnh chuyển (2B.7)
```

### Chuỗi liên kết chứng từ (`sources[]`)

```text
PO.items[j]  ──requestItemId─────────────────────► RR.items[i]
ARR.items[k] ──purchaseOrderItemId───────────────► PO.items[j]
INS.items[k] ──details.inspectedSourceLineId─────► ARR.items[k]
GR.items[m]  ──inspectionResultId────────────────► INS.items[k]
GR.items[m]  ──purchaseOrderItemId───────────────► PO.items[j]

PURCHASE_RECEIPT movement ──sourceLineId─────────► GR.items[m]
PURCHASE_RECEIPT movement ──toBalanceId──────────► InventoryBalance tại RECEIVING
TO(RELOCATE).items[n] ──details.sourceBalanceId──► InventoryBalance tại RECEIVING
```

Lệnh chuyển vị trí lấy hàng theo `sourceBalanceId`. Cùng bãi tiếp nhận, lô, chất lượng và chủ hàng có thể gộp nhiều phiếu nhập vào một số dư. Vì vậy, gặp một lệnh BF03 trên cùng số dư chỉ xác định được nguồn tồn dùng chung. Khi cần kiểm tra đảo một phiếu cụ thể, xem các kiện của bút toán gốc ở 2B.6.

Các phiếu mua và nhận hàng lưu `sources[]` cấp chứng từ và cấp dòng ở những nơi cần liên kết nghiệp vụ. `sourceLink` ghi `documentId`, `subjectCollection`, `relationCode` và thêm `itemId`, `linkedQty` khi có dòng và lượng nguồn. [document-copy.js](../../../src/shared/utils/document-copy.js)

## 1.2. Các MongoDB Models tham gia

| Tên Model (collection) | Hành động | Mục đích nghiệp vụ trong quy trình |
|---|---|---|
| `User` (`users`) | Find + Populate `roleId.permissionIds` | Nạp lại vai trò, quyền và kho được gán **ở mỗi lệnh**, không tin token cũ. |
| `Warehouse` (`warehouses`) | Find / exists / `findOneAndUpdate($inc stockOperationVersion)` | Kho phải `isActive`; `code` dùng để cấp mã phiếu; `stockOperationVersion` tăng ở mọi lệnh ghi tồn để tuần tự hóa theo kho. |
| `Product` (`products`) | Find / exists | Sản phẩm phải `isActive`; `baseUnit`, `wholeBaseUnits` (chỉ nhận số nguyên đơn vị gốc), `stockThresholds` (định mức theo kho). |
| `Uom` (`uoms`) | Find / exists | Đơn vị nhập; `isCarton` (là đơn vị thùng), `areaMm2` (đơn vị diện tích như m²). |
| `Conversion` (`conversions`) | Find (sort `validFrom`) / Aggregate | Hệ số quy đổi `basePerUnit` theo sản phẩm, đơn vị, (tùy chọn) lô. |
| `ProductBatch` (`product_batches`) | Find / Update (`updatedAt`) | Lô phải `VERIFIED`; `piecesPerCarton` và kích thước thùng; khóa định danh lô khi đưa vào chứng từ. |
| `ReplenishmentRequest` (`replenishment_requests`) | Create / Find / Update | Chứng từ RR, dòng hàng, ảnh gửi duyệt, lượng duyệt. |
| `ApprovalHistory` (`approval_history`) | Create / Find | Quyết định duyệt RR bất biến. PO đọc `itemDecisions[].approvedQtyBase` để giới hạn lượng. |
| `SalesOrder`, `WarehouseIssueRequest`, `Stocktake`, `StocktakeSnapshot` | Find / exists | Chỉ khi dòng RR có nguồn `SALES_SHORTAGE` hoặc `STOCKTAKE_LOW_STOCK`. |
| `PurchaseOrder` (`purchase_orders`) | Create / Find / Update / exists | Đơn mua; trạng thái theo lượng đã nhập. |
| `Supplier` (`suppliers`) | Find / exists | NCC phải `ACTIVE`; chụp `supplierSnapshot`. |
| `GoodsArrival` (`goods_arrivals`) | Create / Update / Find | Hồ sơ hàng đến: thời điểm, người giao, dòng thực nhận theo lô. |
| `GoodsInspection` (`goods_inspections`) | Create / Update / Find | Kết quả kiểm: chất lượng, quyết định sở hữu, bao bì, bãi tiếp nhận. |
| `PurchaseReceipt` (`goods_receipts`, `documentKind: 'PURCHASE'`) | Create / Update / Find | Phiếu nhập mua – chứng từ duy nhất làm tăng tồn sở hữu của cửa hàng. |
| `CustodyReceipt` (`custody_receipts`) | Create | Nhánh hàng `CUSTODY` (giữ hộ NCC), không cộng vào tồn của cửa hàng. |
| `WarehouseLocation` (`warehouse_locations`) | Find / `findOneAndUpdate($inc operationVersion)` | Kiểm vị trí đúng kho, đúng loại (`RECEIVING`, `STORAGE`…); tăng `operationVersion` để khóa vị trí trong transaction. |
| `StocktakeLocationLock` (`stocktake_location_locks`) | exists / Find | Vị trí đang kiểm kê thì không được ghi tồn, không tính tồn khả dụng. |
| `StocktakeCount` (`stocktake_counts`) — đọc | exists | Đảo phiếu nhập bị chặn nếu vị trí đã có lượt đếm kiểm kê sau thời điểm nhập (2B.6). Kiểm kê mù (`blindCountScope`) đã bị gỡ ngày 22/11/2026. |
| `StockReversal` (`stock_reversals`) | Create / Find | Phiếu đảo `PĐN-...` của phiếu nhập mua hoặc giữ hộ (2B.6). |
| `CustodyRelease` (`custody_releases`) | Create / Update / Find | Phiếu trả hàng giữ hộ cho NCC `PXGH-...` (2B.8). |
| `Attachment` (`attachments`) | Create / Update / Find | Tệp bằng chứng `PURCHASE_EVIDENCE` (2B.7). |
| `SupplierReturn` (`supplier_returns`) — đọc | Find | Chặn sửa kết quả kiểm khi có phiếu trả NCC trỏ về phiếu kiểm (2B.5); tính lượng còn trả được của phiếu giữ hộ. |
| `StockHoldingPoint` (`stock_holding_points`) | Find / Create | "Điểm giữ hàng" 1-1 với vị trí (`type: 'LOCATION'`). |
| `InventoryBalance` (`inventory_balances`) | Find / Create / `updateOne` theo `version` | Số dư tồn theo khóa (điểm giữ hàng × lô × chất lượng × chủ hàng) và các kiện. Bước 9 chọn nguồn theo `_id` và `version` của số dư. |
| `StockReservation` (`stock_reservations`) | Find (Update/Create khi chuyển giữ hàng) | Tính phần tồn đã giữ cho đơn bán. |
| `DefectReport` (`defect_reports`) | Find | Tính phần tồn đang bị chặn (`holds`). |
| `TransferOrder` (`transfer_orders`) | Create / Find / Update | Lệnh chuyển vị trí (`taskKind: 'RELOCATE'`). Lệnh `OPEN/PARTIAL` chiếm tồn "đang chờ". |
| `User` (`users`) — đọc | Find | Tên người thực hiện trong chi tiết lệnh chuyển (`performedByName`). |
| `Uom`, `Conversion` — đọc | Find | Danh sách đơn vị và quy đổi cho form BF03 (`locationMovementOptions`). |
| `StockTransaction` (`stock_transactions`, nhúng `movements[]`) | Create / Find | Sổ cái tồn kho append-only; mỗi movement ghi trước/sau của từng balance. |
| `OperationRecord` (`operation_records`) | Create / Find | Biên nhận idempotency của mỗi lệnh. |
| `AuditLog` (`audit_logs`) | Create | Nhật ký ai làm gì, version trước/sau. |
| `SystemEvent` (`system_events`) | Create | Outbox sự kiện `BUSINESS_NOTIFICATION` để gửi thông báo sau. |

### Schema then chốt (rút gọn)

```js
// --- MONGOOSE SCHEMAS (trích) ---
// Dòng hàng dùng chung: src/models/document-item.schema.js
{ lineNo, lineKind, productId: ref('Product'), lotId: ref('Lot'),
  enteredUnit, baseUnitSnapshot, baseUnitsPerUnit /*Decimal, scale 12*/,
  packagingSnapshot, enteredQty, qtyBase /*Decimal*/, productNameSnapshot,
  sources: [DocumentSource] }
// rule: enteredQty × baseUnitsPerUnit == qtyBase (hoặc làm tròn lên số nguyên khi đơn vị diện tích)

// RR: src/models/replenishment-request.model.js
{ _id: 'YCBS-...', documentNo, workflowStatus, version, createdBy,
  closedBy, closedAt, closureReason,
  header: { warehouseId, neededOn, triggerReason, creationKey, submittedBy, submittedAt,
            approvedRevision, latestDecisionId: ref('ApprovalHistory') },
  items: [ DocumentItem + { approvedQtyBase, details: ReplenishmentDetails } ],
  submissions: [ { documentVersion, warehouseCodeSnapshot, lines: [...] } ] }

// PO: src/models/purchase-order.model.js
{ header: { warehouseId, supplierId, expectedOn, approvedRequestRevision, issuedAt, supplierSnapshot },
  items: [ DocumentItem + { priceUnit, priceUnitsPerBase, unitPurchasePrice, lineAmount, requestItemId, cancelledRemainderQtyBase } ],
  replenishmentRequestId /*non-unique partial index từ 29/11/2026*/, totalAmount, currency }

// INS dòng: lineKind 'INSPECTION', details = src/models/inspection-details.schema.js
{ inspectedSourceLineId, qualityCode, ownershipDecision: 'ACCEPT'|'CUSTODY'|'REJECT',
  receivingLocationId, inspectedBy, inspectedAt, packagingCondition }

// GR dòng: src/models/goods-receipt.model.js
{ purchaseOrderItemId, arrivalItemId, inspectionId, inspectionResultId, destinationLocationId, custodyBalanceId }

// Tồn: src/models/inventory-balance.model.js — unique(holdingPointId, batchId, qualityStatus, ownerType, ownerId)
{ holdingPointId, batchId, qualityStatus, ownerType: 'STORE'|'SUPPLIER'|'CUSTOMER', ownerId,
  quantityBase, version, packagingPortions: [ { packagingState: 'SEALED'|'OPEN'|'LOOSE',
  sealedPackCount, quantityBase, packagingSnapshot, measuredVolumeMm3,
  volumeUpperBoundMm3 /*cận trên thể tích khi thùng bị mở lúc xuất*/ } ] }

// Sổ cái: src/models/stock-transaction.model.js — unique(sourceId, operation, eventKey), unique(requestKey)
{ sourceType, sourceId, operation, eventKey, requestKey, requestHash, performedBy,
  movements: [ { sourceLineId, fromBalanceId, toBalanceId, quantityBase,
                 fromBefore, fromAfter, toBefore, toAfter, packagingPortionIds } ] }

// Lệnh chuyển vị trí: src/models/transfer-order.model.js — header.taskKind 'RELOCATE', header.reason, stockTransactionId
// dòng: lineKind 'WAREHOUSE_TASK', details = src/models/warehouse-task-details.schema.js
{ fromLocationId, toLocationId, qualityCode, sourceBalanceId, sourceBalanceVersion,
  packagingState /*'SEALED'|'LOOSE', tùy chọn, không mặc định; lệnh cũ không có*/ }
// (service còn ghi thêm ownerType, ownerId vào details)
```

Ghi chú: `ref()` của Mongoose chỉ là khai báo, **MongoDB không kiểm khóa ngoại**. Toàn bộ kiểm tra "dòng này thuộc phiếu kia" nằm trong service.

---

# Phần 2 — Giải phẫu chi tiết từng hàm (theo thứ tự thực thi)

## 2.0. Hạ tầng chung mà mọi lệnh đi qua

Mọi lệnh ghi (tạo RR, duyệt, lập PO, kiểm nhận, ghi tồn, cất hàng) đều có cùng khung: **route (`authenticate` → `checkPermission` nếu quyền cố định) → `validate(zod)` → controller → service → `command()` → `transaction()` → `work(session, actor)`**. Đọc kỹ phần này một lần, các phần sau chỉ nói phần `work` riêng.

### Hàm: `respondWithData(getData)` và file controller

[catchAsync.js](../../../src/shared/utils/catchAsync.js). Thêm ngày 25/11/2026.

- **Vai trò:** controller của PO, nhận hàng và phiếu nhập chung chỉ là một dòng: lấy `req.user` và `req.validated`, gọi service, trả `{ data }` với HTTP 200.

```js
export const respondWithData = (getData) =>
  catchAsync(async (req, res) => {
    const data = await getData(req);
    formatApiResponse(res, { data });
  });

// src/modules/goods-receipts/purchase-receipt.controller.js:13
export const postPurchaseReceipt = respondWithData((req) =>
  service.postReceipt(req.user, req.validated.params.id, req.validated.body),
);
```

- `POST /purchase-orders` vẫn trả 200 (không phải 201 như RR). Controller RR ([replenishment.controller.js](../../../src/modules/replenishments/replenishment.controller.js)) không dùng hàm này vì phải phân biệt 201/200 khi replay.
- Kiểu Zod dùng chung cho lệnh nằm ở [command-validation.js](../../../src/shared/utils/command-validation.js): `empty`, `key` (khóa thao tác ≤ 160 ký tự), `ver` (`expectedVersion`), `qty` (thập phân dương), `reason`, `evidenceIds`, `optionalEvidenceIds`, `pagination`, `commandBody = { expectedVersion, operationKey }` và `schema(body, params, query)` (mặc định `params = { id: documentIdentifier }`). Các schema dùng chung riêng cho nhóm nhận mua (`optionalText`, `paged`, `documentListQuery`, `reversalBody`, `portion`, `packaging`, `getDocumentSchema`, `receivingHistorySchema`, `reversalPreflightSchema`) nằm ở [purchase-validation.js](../../../src/shared/utils/purchase-validation.js).

### Bốn tiện ích dùng chung của cụm mua/nhận hàng và sơ đồ phụ thuộc (tách 25/11/2026)

Trước 25/11/2026, `po-receiving` chứa cả kiểm nhận, phiếu nhập mua, giữ hộ, đảo phiếu, bằng chứng và tầng đọc (~1.500 dòng), đồng thời import chéo với `purchase-orders`. Sau khi tách theo loại chứng từ, phần lõi dùng chung được đẩy xuống `src/shared/utils/` với nguyên tắc **một chiều** (`shared/utils/` không bao giờ import `modules/`):

```text
  routes.js
    ├── /purchase-orders ──► purchase-orders ──┐
    │                        po-receiving      ├──► shared/utils/:
    │                        goods-inspections ┤      • purchase-core.js       (findPurchase, activePo, cancelDraft, purchaseOrderRef, evidenceFor)
    ├── /goods-inspections ─► goods-inspections ┤      • purchase-validation.js (portion, packaging, reversalBody, documentListQuery)
    ├── /goods-receipts/purchase ─► goods-receipts ┤   • intake-packaging.js    (intakePortions, checkPackagingLines)
    ├── /custody-receipts & /custody-releases ─► custody ┤ • evidence-storage.js (inspectFile, evidenceStorage: cloudinary | local)
    └── /stock-reversals ──► stock-reversals ──┘      • stock.js / document-command.js / conversions.js
```

**Ví dụ đường đi thực tế của một request `POST /api/purchase-orders/ĐMH-K01-261116-000001/inspections`:**
1. [routes.js:78-80](../../../src/routes.js#L78-L80) gắn 3 router lên `/purchase-orders`. Request đi qua `purchaseOrdersRouter` (`authenticate` chạy 1 lần, gắn `req[AUTHENTICATED] = true`, không khớp path → `next()`) → `purchaseReceivingRouter` (thấy `req[AUTHENTICATED]` nên bỏ qua `User.findById`, không khớp path → `next()`) → `purchaseOrderInspectionRouter` trong [goods-inspection.routes.js:67](../../../src/modules/goods-inspections/goods-inspection.routes.js#L67) (khớp `POST /:id/inspections`).
2. Middleware `checkPermission('goods_receipt_inspection:create')` chạy **trước** `validate(createInspectionSchema)` → người thiếu quyền nhận `403` ngay cả khi body thiếu trường.
3. [goods-inspection.controller.js:25](../../../src/modules/goods-inspections/goods-inspection.controller.js#L25) gọi `service.createInspection(req.user, req.validated.params.id, req.validated.body)`.
4. [goods-inspection.service.js:194](../../../src/modules/goods-inspections/goods-inspection.service.js#L194) mở `command()` → `transaction()`, gọi `activePo()` từ [purchase-core.js:79](../../../src/shared/utils/purchase-core.js#L79) để phân giải `ĐMH-...` thành `PurchaseOrder`, dựng dòng bằng `prepare()`, lưu `GoodsArrival` + `GoodsInspection`, ghi `OperationRecord` + `AuditLog` + `SystemEvent` rồi trả biên nhận qua `respondWithData`.

### Hàm: `validate(schema)` (middleware) và các schema Zod

- **Vai trò nghiệp vụ:** chặn payload sai hình dạng trước khi chạm DB. Mọi schema đều `.strict()` nên trường lạ bị từ chối. Số lượng truyền dưới dạng **chuỗi thập phân** (`decimalStringSchema`) để không mất độ chính xác.
- **Ví dụ dòng kiểm nhận** — [goods-inspection.validation.js:28](../../../src/modules/goods-inspections/goods-inspection.validation.js#L28):

```js
const line = z.object({ id: oid.optional(), poLineId: oid, lotId: oid, enteredQty: qty,
  enteredUnit: z.string().trim().min(1).max(60).optional(),
  qualityCode: z.enum(['GOOD','DAMAGED','PENDING','BLOCKED']),
  ownershipDecision: z.enum(['ACCEPT','CUSTODY','REJECT']),
  packagingCondition: z.enum(PACKAGING_CONDITIONS), handlingNote: optionalText(2000),
  receivingLocationId: oid.optional() }).strict();
```

  `arrivedAt` còn bị chặn không được ở tương lai (`iso`, [goods-inspection.validation.js:23](../../../src/modules/goods-inspections/goods-inspection.validation.js#L23)). Kết quả hợp lệ nằm ở `req.validated`.

### Hàm: `command(user, code, permission, targetId, input, authorizeReplay, work)`

[document-command.js:65](../../../src/shared/utils/document-command.js#L65)

- **Vai trò nghiệp vụ:** "người gác cổng" của mọi lệnh: kiểm quyền, chống làm hai lần, ghi biên nhận + audit + sự kiện, tất cả trong cùng transaction với dữ liệu nghiệp vụ.
- **Từ điển biến:**

| Tên biến | Kiểu | Vai trò & dữ liệu |
|---|---|---|
| `user` | User (từ JWT) | Người gọi; chỉ dùng `_id`, sẽ nạp lại từ DB. |
| `code` | string | Mã lệnh, vd `CREATE_REPLENISHMENT`, `POST_PURCHASE_RECEIPT`. |
| `permission` | string | Quyền bắt buộc, vd `goods_receipt_inspection:post`. |
| `targetId` | string \| null | Mã chứng từ đích (null khi tạo mới). |
| `input` | object | Body đã validate; phải có `operationKey`, `creationKey` hoặc `idempotencyKey` tùy schema. |
| `authorizeReplay` | function | Hàm đọc lại chứng từ để kiểm phạm vi khi trả biên nhận cũ. |
| `work` | `(session, actor, operationId) => {document, ...}` | Phần nghiệp vụ riêng. |
| `requestKey` | string | Khóa client gửi (`operationKey`/`creationKey`/`idempotencyKey`). |
| `requestHash` | sha256 | Băm `{code, targetId, input}` — phát hiện "cùng khóa nhưng khác nội dung". |
| `operationKey` | sha256 | Băm `{actor, code, requestKey}` — khóa unique trong `operation_records`. |
| `actor` | User đã populate | Người dùng **hiện tại** trong DB, kèm vai trò và quyền. |
| `prior` | OperationRecord \| null | Biên nhận cũ nếu lệnh đã chạy rồi. |
| Giá trị trả về | `receipt(operation, replayed)` | `{ id, version, workflowStatus, operationId, decisionId?, resultRefs, replayed }`. |

- **Tương tác DB:** `User.findById().populate({ path: 'roleId', populate: { path: 'permissionIds' } })`; `OperationRecord.findOne/save`; `AuditLog.save` (qua `appendAudit`); `SystemEvent.save`. Tất cả dùng chung `session`.
- **Logic từng bước:**

  1. Bắt buộc có khóa thao tác, tính hai mã băm:

  ```js
  const requestKey = input.operationKey ?? input.creationKey ?? input.idempotencyKey;
  if (typeof requestKey !== "string" || !requestKey.trim())
    throw operationConflict("Thiếu mã thao tác");
  const requestHash = hash({ code, targetId: targetId ? String(targetId) : null, input });
  const operationKey = hash({ actor: String(user._id), code, requestKey });
  ```

  *Tại sao:* mạng chập chờn khiến client bấm lại. Cùng người + cùng lệnh + cùng khóa ⇒ cùng `operationKey`. Nếu payload khác (`requestHash` khác) thì đó là lỗi của client, trả 409 thay vì âm thầm làm khác đi.

  2. Trong transaction, nạp lại người dùng và kiểm quyền. Chạy phần đọc biên nhận và xử lý lệnh trong ngữ cảnh audit của người vừa được kiểm quyền.

  ```js
  const actor = await User.findById(user._id)
    .populate({ path: "roleId", populate: { path: "permissionIds" } })
    .session(session);
  requirePermission(actor, permission);
   return withAuditActor(actor, async () => {
     const prior = await OperationRecord.findOne({ operationKey }).session(session);
     if (prior) return replay(prior, actor, session);
     // Chạy work và ghi biên nhận, audit, sự kiện.
   });

  ```

  *Tại sao:* quyền có thể bị thu hồi sau khi đăng nhập; kiểm theo DB tại thời điểm thực thi. Khi replay vẫn gọi `authorizeReplay` để đảm bảo người đó còn được xem chứng từ.

   3. Chạy `work`, rồi ghi biên nhận, audit và sự kiện trong [cùng transaction](../../../src/shared/utils/document-command.js#L91). `subjectType` lấy từ `document.constructor.collection.name`. `resultCode` lấy từ `workflowStatus` hoặc `status` của chứng từ.

  4. Bắt lỗi trùng khóa / commit không rõ kết quả:

  ```js
  if (error.code === 11000 || error.hasErrorLabel?.("UnknownTransactionCommitResult")) {
    ...
    const prior = await OperationRecord.findOne({ operationKey });
    if (prior) return replay(prior, actor);
  }
  throw error;
  ```

  *Tại sao:* hai request song song cùng khóa ⇒ một cái thắng, cái kia đụng unique index `operationKey`; lúc này đọc biên nhận của cái thắng và trả về như replay.

### Hàm: `transaction(work)`

[persistence.js:11](../../../src/shared/utils/persistence.js#L11)

- **Vai trò:** mở MongoDB session, chạy `work` trong `withTransaction` với `readConcern: snapshot`, `writeConcern: majority` ([persistence.js:7](../../../src/shared/utils/persistence.js#L7)).
- **Biến:** `session` (ClientSession, mang thêm `session.documentNumbers` là Map số phiếu đã cấp trong lần chạy), `attempt` (số lần thử lại do trùng mã phiếu, tối đa 20), `runs` (đếm số lần driver tự chạy lại callback).
- **Logic:**

  ```js
  return await session.withTransaction(() => {
    if (runs++) observePlanning("transaction_retry", { reason: "snapshot_conflict" });
    session.documentNumbers = new Map();
    return transactionContext.run(session, () => work(session));
  }, transactionOptions);
  ...
  if (error.code === 11000 && attempt < 20 && isDocumentId(error.keyValue?._id ?? error.keyValue?.documentNo)) { ... continue; }
  ```

  *Tại sao:* mã phiếu là `_id`. Hai giao dịch song song có thể cấp cùng số `...000007`; giao dịch thua bị lỗi 11000 trên `_id` ⇒ chạy lại toàn bộ giao dịch và cấp số mới. `withTransaction` tự chạy lại khi gặp `TransientTransactionError` (xung đột ghi), nên `work` phải **không có tác dụng phụ ngoài DB**.

### Hàm: `nextDocumentFields(Model, type, warehouseId, session)`

[document-number.js:29](../../../src/shared/utils/document-number.js#L29)

- **Vai trò:** cấp mã phiếu tăng dần theo (loại, kho, ngày) mà **không có collection đếm**.
- **Biến:** `config` (`['YCBS','Yêu cầu bổ sung']`), `unit` (= `warehouse.code`), `period` (`YYMMDD` giờ Việt Nam), `patterns` (regex mã hiện tại và mã lịch sử có khoảng trắng), `codes` (mọi `_id` khớp tiền tố trong collection + trong `operation_records.subjectId`), `last`, `sequence`. Trả về `{ _id, documentNo }`.
- **Logic chính:**

  ```js
  if(!session?.inTransaction())throw validationError('Cấp mã phiếu phải nằm trong giao dịch');
  ...
  const query=path?{$or:[{[path+'._id']:numberFilter},{[path+'.documentNo']:numberFilter}]}:{_id:numberFilter};
  const rows=await Model.collection.find(query,{session,projection}).toArray();
  ...
  const history=await operations.find({subjectId:numberFilter},{session,projection:{subjectId:1}}).toArray();
  ...
  const sequence=Math.max(last,session.documentNumbers.get(scope)??0)+1;
  ```

  *Tại sao:* đọc cả `operation_records` để một phiếu đã bị xóa không bị cấp lại số (biên nhận vẫn giữ mã cũ). `session.documentNumbers` giúp một giao dịch cấp nhiều phiếu cùng loại (vd hai phiếu) không trùng số nhau. Với chứng từ **nhúng** (`embeddedPath`, vd phương án xử lý) hàm quét cả `_id` lẫn `documentNo` của phần tử nhúng; chứng từ gốc trong luồng này (RR, PO, HĐK, PKN, PNM, LCV) vẫn chỉ quét `_id`.

- `newBusinessDocument(Model, user, header, items, status)` ([document-number.js:78](../../../src/shared/utils/document-number.js#L78)) gói lại: lấy `warehouseId` từ header, gọi `nextDocumentFields`, tạo `new Model({ ..., workflowStatus: status, version: 1, createdBy, occurredAt, header, items })`. `newDocument()` trong [purchase-core.js:29](../../../src/shared/utils/purchase-core.js#L29) là bí danh cho các chứng từ mua hàng.

### Hàm: `checkVersion(document, expectedVersion)` và `saveVersion(document, previousVersion, session)`

[document-command.js:21](../../../src/shared/utils/document-command.js#L21), [document-command.js:36](../../../src/shared/utils/document-command.js#L36)

- **Vai trò:** khóa lạc quan. Client gửi `expectedVersion` (version lúc mở màn hình). Nếu người khác đã sửa, trả 409 "Chứng từ đã thay đổi, hãy tải lại".
- **Logic `saveVersion`:**

  ```js
  document.version = previousVersion + 1;
  await document.validate();
  const plain = document.toObject();
  delete plain._id;
  const updated = await document.constructor.findOneAndUpdate(
    { _id: document._id, version: previousVersion },
    { $set: plain },
    { session, returnDocument: "after" },
  );
  if (!updated) throw versionConflict("Chứng từ đã thay đổi", previousVersion);
  ```

  *Tại sao:* điều kiện `version: previousVersion` trong filter là chốt chặn cuối cùng ở tầng DB. `validate()` chạy trước để các rule lồng (vd `qtyBase = enteredQty × hệ số`) được kiểm. Ghi đè **toàn bộ** document bằng `$set: plain`.
- Lưu ý: nhiều chỗ gọi `saveVersion(po, po.version, session)` **chỉ để tăng version** của chứng từ cha (PO, GR) — đây là kỹ thuật "chạm" để hai giao dịch song song trên cùng PO xung đột ghi và một trong hai phải chạy lại.

### Hàm: `requirePermission`, `requireWarehouseAccess`, `scopedDocument`

[access.js:14](../../../src/shared/utils/access.js#L14), [access.js:34](../../../src/shared/utils/access.js#L34), [document-command.js:28](../../../src/shared/utils/document-command.js#L28)

- `requirePermission(user, perm)`: user phải `isActive`, có vai trò, và vai trò chứa quyền.
- `requireWarehouseAccess(user, warehouseId)`: Owner qua hết; vai trò khác phải có kho trong `user.warehouseIds`.
- `scopedDocument(Model, id, user, session)`: `findById` + kiểm kho của `header.warehouseId`; không thấy ⇒ 404.

Mục tiếp theo giải thích vì sao một số route RR có `checkPermission` còn một số route chỉ kiểm quyền trong service.

### Kiểm quyền: middleware `checkPermission` và hàm `requirePermission` trong service

Đối chiếu code ngày 25/11/2026 (nhánh `minhtd`, commit `5e7456e`).

**Câu hỏi thường gặp:** trong [replenishment.routes.js](../../../src/modules/replenishments/replenishment.routes.js), route `POST /`, `PUT /:id`, `POST /:id/submit`, `POST /:id/review` có `checkPermission(...)`. Bảy route `POST /evaluate`, `POST /suggestions`, `POST /:id/cancel`, `POST /:id/close`, `GET /options`, `GET /options/lots`, `GET /options/sources` (dòng 12–31) thì không có. Trong `replenishment.commands.js` lại có `requirePermission(...)`. Vậy có phải mỗi chỗ tự viết một hàm kiểm quyền riêng không?

**Trả lời ngắn:** không. `checkPermission` và `requirePermission` cùng gọi một hàm lõi là `hasPermission`, nên luật quyền chỉ có một. Hai hàm chỉ khác **chỗ đặt** và **cách báo lỗi**. Route không gắn `checkPermission` vì quyền cần kiểm phụ thuộc dữ liệu của request, mà middleware chỉ nhận một chuỗi quyền cố định lúc khai báo route. Các route có `checkPermission` vẫn bị kiểm lại trong `command()` khi lệnh chạy trong transaction.

#### a. Các lớp kiểm tra một request RR đi qua

Theo thứ tự thực thi. Lớp sau không thay lớp trước; mỗi lớp chặn một loại sai khác nhau.

| # | Lớp | Hàm, file | Kiểm gì | Sai thì trả |
|---|---|---|---|---|
| 1 | Xác thực | `authenticate` ([auth.js:15](../../../src/middlewares/auth.js#L15)) | JWT hợp lệ. Nạp `User` từ DB **ở mỗi request**, populate `roleId.permissionIds`. User phải `isActive` và có vai trò hợp lệ. Từ 25/11/2026, khi thành công hàm gắn `Symbol` riêng `AUTHENTICATED` vào `req`; router thứ hai, thứ ba cùng tiền tố (vd `/purchase-orders`, `/goods-receipts/purchase`) gặp cờ này thì bỏ qua, nên mỗi request chỉ gọi `User.findById` một lần ở tầng route. `command()` vẫn nạp lại `actor` trong transaction (lớp 5). | 401 `ERR-CORE-401-001` |
| 2 | Quyền cố định ở route | `checkPermission(perm)` ([permission.js:4](../../../src/middlewares/permission.js#L4)) | Middleware kiểm tra `req.user` có quyền mà route yêu cầu. | 403 `ERR-CORE-403-001` |
| 3 | Hình dạng payload | `validate(schema)` ([validate.js](../../../src/middlewares/validate.js)) | Body, query, params đúng schema Zod `.strict()`. | 400 |
| 4 | Quyền tính theo input | `requirePermission(user, perm)` ([access.js:14](../../../src/shared/utils/access.js#L14)) gọi trong service | Quyền được **chọn** dựa trên `requestId`, `mode`, `type` hoặc vai trò người gọi. | 403 `ERR-CORE-403-001` |
| 5 | Quyền lúc ghi | `command()` ([document-command.js:92](../../../src/shared/utils/document-command.js#L92)) | Nạp lại `actor` từ DB **trong transaction**, rồi `requirePermission(actor, permission)` (dòng 95). | 403 `ERR-CORE-403-001` |
| 6 | Phạm vi kho | `requireWarehouseAccess(user, warehouseId)` ([access.js:34](../../../src/shared/utils/access.js#L34)) | Owner qua hết. Vai trò khác phải được gán kho. | 403 `ERR-CORE-403-002` |
| 7 | Phạm vi bản ghi | `readRequest(id, user, session)` ([replenishment.commands.js:46](../../../src/modules/replenishments/replenishment.commands.js#L46)), `replenishmentScope(user)` ([replenishment.access.js:25](../../../src/modules/replenishments/replenishment.access.js#L25)) | Kho của RR nằm trong phạm vi. Sales và Thủ kho chỉ thấy RR **mình lập**. | 404 `ERR-CORE-404-001` (không lộ RR có tồn tại) |
| 8 | Danh tính, trạng thái, phiên bản | trong `work` của từng lệnh | Người lập mới được sửa/gửi; người duyệt khác người lập; trạng thái đúng; chưa có PO; `checkVersion`. | 403, 400 hoặc 409 |

*Tại sao lớp 7 trả 404 thay vì 403:* nếu trả 403, người dùng đoán được mã RR nào đang tồn tại trong kho khác hoặc của người khác. Trả 404 giữ kín việc đó.

#### b. Ba hàm lõi

```js
// access.js:5 — luật quyền duy nhất
export function hasPermission(user, permission, roles = []) {
  const role = currentRole(user);
  return Boolean(user?.isActive && role && rolePermissions(user).includes(permission));
}

// permission.js:4 — dạng middleware Express, quyền cố định lúc khai báo route
const checkPermission = (requiredPermission) => (req, _res, next) => {
  if (!hasPermission(req.user, requiredPermission)) return next(forbiddenError());
  next();
};

// access.js:14 — dạng hàm gọi trong service, ném lỗi
export function requirePermission(user, permission, roles = []) {
  if (!hasPermission(user, permission, roles)) throw forbiddenError();
}
```

- `currentRole(user)` ([userRole.js](../../../src/shared/utils/userRole.js)) chỉ nhận vai trò đã populate và `isActive !== false`.
- `rolePermissions(user)` chỉ lấy quyền `isActive !== false` **và** có trong `PERMISSION_CATALOGUE` của [permissions.data.js](../../../src/seeds/data/permissions.data.js). Mã quyền gõ sai hoặc quyền đã tắt không bao giờ được tính.
- Tham số `roles` của `hasPermission`/`requirePermission` hiện không được dùng (Phần 3, điểm 37).

Vì cả hai dạng cùng gọi `hasPermission`, đổi luật quyền (vd thêm điều kiện) chỉ cần sửa một chỗ.

#### c. Bốn lý do RR kiểm quyền trong service

**Lý do 1 — quyền phụ thuộc dữ liệu của request.** `checkPermission("x")` nhận chuỗi `"x"` khi Express nạp file route, lúc đó chưa có request. Các route dưới đây phục vụ nhiều tình huống trên cùng một đường dẫn, mỗi tình huống cần một quyền khác:

| Route | Hàm | Quyền được chọn theo | Ví dụ |
|---|---|---|---|
| `GET /options` | `getReplenishmentOptions` ([:344](../../../src/modules/replenishments/replenishment.commands.js#L345)) | `requestId` và `mode` | Có `requestId` (form sửa) ⇒ `:update`. `mode=CREATE` (form lập) ⇒ `:create`. `mode=FILTER` (bộ lọc danh sách, hoặc kèm `includePriceUnits=true` cho form PO) ⇒ `:read`. Owner không có `:create` nhưng vẫn mở được bộ lọc. |
| `GET /options/lots` | `getReplenishmentLotOptions` ([:431](../../../src/modules/replenishments/replenishment.commands.js#L439)) | `requestId` | Có ⇒ `:update`, không có ⇒ `:create`. |
| `GET /options/sources` | `getReplenishmentSourceOptions` ([replenishment.sources.js:121](../../../src/modules/replenishments/replenishment.sources.js#L121)) | `requestId` **và** `type` | Hai lần `requirePermission`: một quyền RR (`:update`/`:create`) và một quyền của module nguồn (`stocktake:read` khi `type=stocktakes`, còn lại `sales_order:read`). |
| `POST /evaluate` | `evaluateReplenishment` ([:254](../../../src/modules/replenishments/replenishment.commands.js#L255)) | `input.requestId` | Có ⇒ `:read` (xem lại RR đã lưu), không có ⇒ `:create`. |
| `POST /suggestions` | `suggestReplenishment` ([:270](../../../src/modules/replenishments/replenishment.commands.js#L271)) | `input.requestId` | Có ⇒ `:read` (gợi ý khi mở/sửa RR đã lưu), không có ⇒ `:create` (form lập mới). |
| `POST /:id/cancel` | `cancelReplenishment` ([:659](../../../src/modules/replenishments/replenishment.commands.js#L667)) | vai trò người gọi | Owner ⇒ `:approve` (hủy RR đã duyệt). Người khác ⇒ `:update` (người lập rút RR chưa duyệt). |
| `POST /:id/close` | `closeReplenishment` ([replenishment.commands.js](../../../src/modules/replenishments/replenishment.commands.js)) | quyền người gọi | Có `replenishment_request:approve` ⇒ dùng quyền đó. Không có ⇒ `purchase_order:create` và kiểm thêm `replenishment_request:read` trong `work`. Không kiểm mã vai trò. |

Muốn đưa các trường hợp này lên route thì phải viết thêm một middleware nhận callback đọc `req.query`/`req.body`, tức là chuyển cùng logic sang chỗ khác mà không bớt được dòng nào, và tách logic quyền khỏi hàm dùng nó.

*Tại sao nguồn cần quyền của module khác:* quyền `replenishment_request:create` cho phép lập RR, không cho phép xem đơn bán hay đợt kiểm kê. Nếu không có lần `requirePermission` thứ hai, người có quyền RR đọc được danh sách đơn bán qua đường `/options/sources` dù vai trò của họ không có `sales_order:read`.

**Lý do 2 — `command()` kiểm lại quyền ngay lúc ghi.** `authenticate` nạp user ở đầu request. `command()` nạp lại user **bên trong transaction**, rồi mới kiểm quyền và chạy `work`:

```js
// document-command.js:91
const actor = await User.findById(user._id)
  .populate({ path: "roleId", populate: { path: "permissionIds" } })
  .session(session);
requirePermission(actor, permission);
```

- Lần kiểm này đọc cùng snapshot với dữ liệu nghiệp vụ mà lệnh sắp ghi. Nếu admin thu hồi quyền hoặc khóa tài khoản trong lúc request đang xử lý, hoặc transaction phải chạy lại (xung đột ghi, trùng mã phiếu), lần chạy lại sẽ thấy quyền mới.
- Mọi kiểm tra sau đó trong `work` dùng `actor` (bản mới) chứ không dùng `req.user`.
- Vì vậy route `POST /`, `PUT /:id`, `/submit`, `/review` có **hai** lớp: `checkPermission` chặn sớm (trước khi chạy Zod và mở transaction), `command()` chặn đúng lúc ghi. Hai lớp dùng cùng mã quyền nên không mâu thuẫn.
- Khi request lặp lại một `operationKey` đã chạy, `command()` vẫn kiểm quyền trước, rồi gọi `authorizeReplay` = `replay` ([replenishment.commands.js:61](../../../src/modules/replenishments/replenishment.commands.js#L61)) = `readRequest`. Người đã mất quyền hoặc mất phạm vi kho không lấy lại được biên nhận cũ.

**Lý do 3 — service được gọi từ nhiều nơi, không chỉ qua HTTP.**

- `evaluateLines` ([replenishment.evaluation.js:471](../../../src/modules/replenishments/replenishment.evaluation.js#L471)) phục vụ ba lời gọi với ba quyền khác nhau, truyền qua `options.permission`:
  - `evaluateReplenishment` (xem trước): `:read` hoặc `:create`.
  - `items()` ([:115](../../../src/modules/replenishments/replenishment.commands.js#L115)) khi lập/sửa RR: `:update` nếu có `requestId`, ngược lại `:create`.
  - `assessSavedRequest` ([:236](../../../src/modules/replenishments/replenishment.commands.js#L237)) khi gửi duyệt: `:update`, kèm `strictSourceVersion: true`.
- Test integration gọi thẳng hàm service, không qua route. Nếu quyền chỉ nằm ở route, các lời gọi đó bỏ qua kiểm quyền.
- `readRequest` được dùng lại ở `getReplenishment`, `listReplenishmentSubmissions`, `getReplenishmentSubmission`, `requireEditableRequest` và làm `authorizeReplay`.

**Lý do 4 — nhiều điều kiện cần đọc bản ghi trước.** Middleware chỉ có `req.user` và payload. Các điều kiện sau phải đọc RR, PO hoặc kho từ DB, nên chỉ kiểm được trong service:

- Kho trong payload có được gán cho người gọi không (`requireWarehouseAccess`).
- RR thuộc kho nào, ai lập (`readRequest`).
- Người sửa/gửi là người lập; người duyệt khác người lập.
- RR đang `DRAFT`/`SUBMITTED`/`APPROVED`; đã có PO giữ `replenishmentRequestId` chưa.
- `expectedVersion` còn khớp không.

#### d. Từng hàm RR: kiểm gì, ở đâu, vì sao

Ký hiệu: **R** = `checkPermission` ở route, **S** = `requirePermission` trong service trước `command()`, **C** = `requirePermission` trong `command()`.

| Hàm | R | S / C | Kiểm thêm | Vì sao |
|---|---|---|---|---|
| `getReplenishmentOptions` | — | S: `:update` / `:create` / `:read` | Có `requestId` ⇒ `requireEditableRequest`. Danh sách kho lọc theo `isOwner` hoặc `user.warehouseIds`. | Một endpoint dùng cho form lập, form sửa và bộ lọc danh sách. |
| `getReplenishmentLotOptions` | — | S: `:update` / `:create` | `requireWarehouseAccess(warehouseId)`, `requireEditableRequest`, kho và sản phẩm còn hoạt động. | Lô chỉ cho người đang soạn RR, trong kho được gán. |
| `getReplenishmentSourceOptions` | — | S: quyền RR + `stocktake:read` hoặc `sales_order:read` | `requireEditableRequest`; Sales chỉ thấy đơn bán mình lập; kiểm kê lọc theo kho được gán. | Xem chứng từ nguồn là quyền của module khác. |
| `evaluateReplenishment` | — | S: `:read` / `:create`; `evaluateLines` kiểm lại cùng quyền | `readRequest` khi có `requestId`. `evaluateLines` gọi `requireWarehouseAccess(input.warehouseId)` và yêu cầu RR đang sửa thuộc kho được gán và do người gọi lập (Owner/Kế toán được qua), sai thì 400 "Phiếu đang sửa không thuộc phạm vi". | Xem trước không ghi DB nên không đi qua `command()`; kiểm trong service là lớp duy nhất. |
| `suggestReplenishment` ([:270](../../../src/modules/replenishments/replenishment.commands.js#L271)) | — | S: `:read` / `:create`; `suggestLines` kiểm lại cùng quyền | `readRequest` khi có `requestId`. `suggestLines` kiểm `requireWarehouseAccess`, kho hoạt động, phạm vi phiếu đang sửa và `canReadRelated` cho từng nguồn `SALES_SHORTAGE` (thiếu quyền trả `status: 'SOURCE_UNAVAILABLE'` cho dòng đó). | Quét gợi ý số lượng chỉ đọc (không ghi DB); dùng chung endpoint cho form tạo và form sửa. |
| `cancelReplenishment` | — | C: Owner `:approve`, người khác `:update` | Chưa có PO. `APPROVED` ⇒ chỉ Owner. `DRAFT`/`SUBMITTED` ⇒ chỉ người lập. Bắt buộc lý do. | Hai vai trò khác quyền dùng cùng một endpoint. |
| `closeReplenishment` ([:701](../../../src/modules/replenishments/replenishment.commands.js#L709)) | — | C: `replenishment_request:approve`, hoặc `purchase_order:create` (+ S trong `work`: `replenishment_request:read`) | RR `APPROVED`; không còn PO `DRAFT`; bắt buộc lý do. | Hai vai trò khác quyền dùng cùng endpoint đóng RR một chiều sang `CLOSED`. |
| `listReplenishments` ([service:145](../../../src/modules/replenishments/replenishment.service.js#L145)) | `:read` | S: `:read` | `replenishmentScope`: Owner mọi kho; vai trò khác kho được gán; Sales/Thủ kho chỉ RR mình lập. | Route chặn sớm; service tự bảo vệ khi bị gọi trực tiếp. |
| `getReplenishment` ([service:258](../../../src/modules/replenishments/replenishment.service.js#L258)) | `:read` | S: `:read` | `readRequest`. | Route chặn sớm; service tự bảo vệ khi bị gọi trực tiếp. |
| `listReplenishmentSubmissions`, `getReplenishmentSubmission` ([service:516](../../../src/modules/replenishments/replenishment.service.js#L516), [:534](../../../src/modules/replenishments/replenishment.service.js#L534)) | `:read` | S: `:read` | `readRequest`. | Như trên. |
| `createReplenishment` ([:459](../../../src/modules/replenishments/replenishment.commands.js#L467)) | `:create` | C: `:create`; `items()` gọi `evaluateLines` với `:create` | `header()` gọi `requireWarehouseAccess`. Mỗi dòng có nguồn đi qua `resolveSource`, nơi `canReadRelated` ([replenishment.access.js:41](../../../src/modules/replenishments/replenishment.access.js#L41)) đòi người lập đọc được chứng từ nguồn (đơn bán, yêu cầu xuất, kiểm kê) theo quyền module đó và phạm vi kho; không đọc được ⇒ 403. | Quyền cố định ⇒ có cả R và C. Gắn nguồn không được trở thành đường đọc chứng từ của module khác. |
| `updateReplenishment` ([:491](../../../src/modules/replenishments/replenishment.commands.js#L499)) | `:update` | C: `:update`; `items()` gọi `evaluateLines` với `:update` | `readRequest`, `checkVersion`, người lập, `DRAFT`, chưa có PO; nguồn kiểm như khi lập. | Có quyền `:update` chưa đủ; chỉ sửa được RR của chính mình. |
| `submitReplenishment` ([:525](../../../src/modules/replenishments/replenishment.commands.js#L533)) | `:update` | C: `:update`; `evaluateLines` kiểm lại `:update` | Người lập, `DRAFT`, `assessSavedRequest` với `strictSourceVersion`. | Như trên, thêm chặn nguồn đã đổi. |
| `reviewReplenishment` ([:550](../../../src/modules/replenishments/replenishment.commands.js#L558)) | `:approve` | C: `:approve` | `readRequest`, `checkVersion`, người duyệt khác người lập, `SUBMITTED`, bắt buộc lý do. | Tách bạch trách nhiệm: không tự duyệt RR mình lập. |

#### e. Ví dụ: Sales bị gỡ quyền `replenishment_request:create`

Lấy từ test `RR lot options use RR permission and enforce creator and warehouse scope` ([backend-permissions.integration.test.js:240](https://github.com/minhoa2005/building-material-management/blob/f406cfc338ae99fe5a6821f3d7ed52c78e5ef4a1/test/backend-permissions.integration.test.js#L240)). Sales vẫn còn `:update` và có một RR nháp do mình lập.

| Request | Kết quả | Lý do |
|---|---|---|
| `GET /options?mode=CREATE` | 403 | Không có `requestId` ⇒ cần `:create`. |
| `GET /options/sources?type=saleorders` | 403 | Như trên. |
| `GET /options/sources?type=saleorders&requestId=<RR của mình>` | 200 | Có `requestId` ⇒ cần `:update` (còn) + `sales_order:read` (còn). |
| `GET /options?mode=CREATE&requestId=<RR của mình>` | 200 | Cần `:update`. |
| Sales khác gọi `GET /options?mode=CREATE&requestId=<RR đó>` | 404 | `requireEditableRequest` → `readRequest`: Sales không thấy RR người khác lập. |
| `GET /options/lots?...&requestId=<RR của mình>` | 200 | Cần `:update`. |

Cùng test: Kế toán (không có `:create`) gọi `/options/lots` ⇒ 403 `ERR-CORE-403-001`; Sales gọi `/options/lots` với kho không được gán ⇒ 403 `ERR-CORE-403-002`.

Nếu sáu route trên gắn cứng `checkPermission("replenishment_request:create")`, Sales trong ví dụ này không mở được form sửa RR của chính mình. Nếu gắn `checkPermission("replenishment_request:read")`, người chỉ có quyền đọc lại mở được dữ liệu form lập.

#### f. Khi thêm route hoặc lệnh mới trong module RR

Theo cách code hiện tại:

1. Quyền **cố định** ⇒ gắn `checkPermission(perm)` ở route để chặn sớm. Nếu là lệnh ghi thì vẫn truyền cùng `perm` vào `command()`.
2. Quyền **phụ thuộc input hoặc vai trò** ⇒ không gắn `checkPermission`. Gọi `requirePermission` ở dòng đầu của hàm service, trước mọi truy vấn DB. Lệnh ghi thì tính `permission` trước rồi truyền vào `command()`, như `cancelReplenishment`.
3. Có `warehouseId` trong payload ⇒ `requireWarehouseAccess`. Có id chứng từ ⇒ đọc qua `readRequest` (hoặc `scopedDocument`), không `findById` trần.
4. Điều kiện danh tính, trạng thái, phiên bản ⇒ kiểm trong `work`, sau `readRequest`.
5. Cập nhật bảng API ở [2B.1](#2b1-bản-đồ-api-đầy-đủ) và bảng ở mục d.

#### g. Kiểm chứng

- **Test tự động** (cần MongoDB replica set local, file test tự tạo DB tạm):

  ```powershell
  $env:RUN_NATIVE_API_TESTS='1'; node --test --test-concurrency=1 --test-name-pattern="HTTP permission scope" test/backend-permissions.integration.test.js
  ```

  Chạy ngày 25/11/2026 trên `rs0` cổng 27017: 6 test, 6 đạt, 0 lỗi. Các ca chứng minh nội dung mục này:
  - `RR source options validate type, scope sources and page after filtering`: Sales khác ⇒ 404; RR `SUBMITTED` hoặc đã có PO ⇒ 400; Kế toán được cấp tạm `:create` thì đọc được nguồn.
  - `RR lot options use RR permission and enforce creator and warehouse scope`: các trường hợp ở mục e.
  - `custom role uses current grants and warehouse scope across list, detail and evidence` (không thuộc RR, dùng đơn bán và phiếu giao): gỡ quyền khỏi vai trò hoặc tắt một quyền trong `permissions` thì request kế tiếp nhận 403 `ERR-CORE-403-001` ngay, không cần đăng nhập lại. Đây là cơ chế chung của `authenticate` + `hasPermission` mà RR cũng dùng.
- **Đọc code khi review:** với mỗi route không có `checkPermission`, hàm service tương ứng phải gọi `requirePermission` (hoặc `command()`) **trước** truy vấn DB đầu tiên. Lệnh tìm nhanh, chạy trong `be/`:

  ```powershell
  Select-String -Path src/modules/replenishments/*.js -Pattern 'checkPermission|requirePermission|command\('
  ```

- **Thử bằng HTTP:** gỡ một quyền khỏi vai trò trong collection `roles` (`$pull permissionIds`), gọi lại API bằng token cũ. Kết quả phải là 403 ngay ở request kế tiếp, không cần đăng nhập lại, vì `authenticate` nạp quyền từ DB ở mỗi request.

Chưa kiểm: không thấy test HTTP gọi `POST /evaluate` hoặc `POST /:id/cancel` khi thiếu quyền trong `backend-permissions.integration.test.js` và `native-api.integration.test.js`; chưa chạy test FE. Các chỗ trùng lặp còn lại trong code kiểm quyền RR ghi ở [Phần 3, mục 3.6](#36-kiểm-quyền).

### Hàm: `appendAudit({...})`

`command()` dùng [`withAuditActor`](../../../src/shared/utils/audit-actor-context.js#L9) để giữ mã người thao tác, `username` và `roleCode` tại thời điểm kiểm quyền. [`appendAudit`](../../../src/shared/utils/audit.js#L28) lưu `actorSnapshot` gồm `username` và `roleCode` khi có đủ dữ liệu. Nếu thiếu snapshot trong ngữ cảnh, hàm thử đọc từ `User`. Bản ghi audit còn giữ `eventKey`, mã lệnh, phiên bản trước và sau, `operationId`, `transactionId` nếu có ghi tồn, kho và lý do.

---

## 2.1. Bước 1 — Lập RR: `createReplenishment(user, input)`

[replenishment.commands.js:467](../../../src/modules/replenishments/replenishment.commands.js#L467). Route `POST /api/replenishments` có `checkPermission("replenishment_request:create")` + `validate(createReplenishmentSchema)` ([replenishment.validation.js](../../../src/modules/replenishments/replenishment.validation.js)). Controller trả **201** cho lần đầu, **200** khi replay ([replenishment.controller.js:57](../../../src/modules/replenishments/replenishment.controller.js#L57)).

- **Vai trò nghiệp vụ:** tạo phiếu RR mới (nháp hoặc gửi luôn).
- **Từ điển biến:**

| Tên biến | Kiểu | Vai trò & dữ liệu |
|---|---|---|
| `input.action` | `'SAVE_DRAFT' \| 'SUBMIT'` | Lưu nháp hay gửi duyệt ngay. |
| `input.creationKey` | string ≤160 | Khóa chống tạo trùng; lưu vào `header.creationKey`. |
| `input.warehouseId` | ObjectId string | Kho cần bổ sung. |
| `input.neededOn` | `'YYYY-MM-DD'` | Ngày cần hàng (giờ VN). |
| `input.triggerReason` | string ≤200 | Lý do chung của phiếu. |
| `input.note` | string \| null | Ghi chú. |
| `input.lines[]` | 1–100 dòng | `{ productId, enteredUnit, lotId?, enteredQty, reasonNote?, source?, independentNeedConfirmed?, independentNeedReason? }`. |
| `document` | `ReplenishmentRequest` | Phiếu mới, `workflowStatus: 'DRAFT'`, `version: 1`. |
| Trả về | `{ document }` | `command()` biến thành biên nhận. |

- **Tương tác DB:** `Warehouse` (cấp mã + kiểm), `Product`, `ProductBatch`, `Uom`, `Conversion`, các collection đánh giá tồn; `ReplenishmentRequest.save({ session })`. Có transaction (qua `command`).
- **Logic:**

  ```js
  const document = new ReplenishmentRequest({
    ...await nextDocumentFields(ReplenishmentRequest,'RR',input.warehouseId,session),
    workflowStatus: "DRAFT",
    version: 1,
    createdBy: actor._id,
    note: input.note,
    header: { ...(await header(input, actor, session)), creationKey: input.creationKey },
    items: await items(input, actor, session),
  });
  if (input.action === "SUBMIT") await submission(document, actor, session);
  await document.save({ session });
  ```

  *Tại sao:* mã RR chứa mã kho, nên kho không được đổi sau khi lưu (xem `header()`). Khi `SUBMIT` ngay, vẫn qua đúng hàm `submission()` như luồng gửi riêng, nên ảnh gửi duyệt luôn có. `authorizeReplay` là `replay = readRequest`, dùng lại kiểm phạm vi.

### Hàm: `header(input, user, session, saved)`

[replenishment.commands.js:62](../../../src/modules/replenishments/replenishment.commands.js#L62)

- **Vai trò:** kiểm và chuẩn hóa phần đầu phiếu.
- **Biến:** `saved` (header đã lưu khi sửa; undefined khi tạo), `unchanged` (ngày cần hàng không đổi), `warehouse`. Trả về `{ warehouseId, neededOn: Date(…T00:00:00+07:00), triggerReason }`.
- **Logic:**

  ```js
  requireWarehouseAccess(user, input.warehouseId);
  if (saved && !same(saved.warehouseId, input.warehouseId))
    throw validationError("Không đổi kho sau khi đã cấp mã yêu cầu; hủy và lập yêu cầu mới");
  const unchanged = saved?.neededOn && saigonDateOnly(saved.neededOn) === input.neededOn;
  if (!unchanged && input.neededOn < saigonDateOnly())
    throw validationError("Ngày cần hàng không được trước hôm nay");
  ```

  *Tại sao:* một RR nháp từ tuần trước vẫn sửa được dù ngày cần hàng đã qua, miễn là không đổi ngày đó; đổi sang ngày mới thì không được chọn ngày quá khứ.

### Hàm: `items(input, actor, session, previous = [], requestId)`

[replenishment.commands.js:115](../../../src/modules/replenishments/replenishment.commands.js#L115)

- **Vai trò:** biến các dòng client gửi thành dòng RR chuẩn (quy đổi, ảnh sản phẩm, đánh giá tồn, liên kết nguồn).
- **Từ điển biến:**

| Tên biến | Kiểu | Vai trò |
|---|---|---|
| `previous` | mảng dòng đã lưu | Khi sửa: để giữ `_id` và ảnh quy đổi cũ. |
| `previousById` | `Map<id, item>` | Tra dòng cũ theo id. |
| `seen` | `Set` | Chặn một id xuất hiện hai lần. |
| `staged[]` | `{ value, reasonNote }` | Dòng đã quy đổi (`value` từ `makeItem`) + lý do dòng. |
| `evaluated[]` | kết quả `evaluateLines` | Tồn khả dụng, RR đang mở, PO đang về, cảnh báo… |
| Trả về | mảng item | `{ ...value, sources, details }` sẵn để gán vào `document.items`. |

- **Logic:**

  1. Dòng có `id` phải thuộc phiếu và không trùng; dòng có nguồn chứng từ (SO/kiểm kê) không được đổi nguồn:

  ```js
  if (lineId && (!old || seen.has(lineId)))
    throw validationError("Dòng hàng không thuộc yêu cầu hoặc bị trùng");
  ...
  if (oldSource?.documentId && ( ... ))
    throw validationError("Không đổi nguồn của dòng đã lưu; xóa dòng và chọn nguồn hợp lệ");
  ```

  2. Đơn vị thùng (`Uom.isCarton`) phải nhập số nguyên, nếu không lỗi "Số thùng phải là số nguyên". Sau đó quy đổi dòng bằng `makeItem(line, index + 1, session, { previous: old, lineKind: "REPLENISHMENT" })`. Lý do dòng: bỏ trống ⇒ giữ lý do cũ; `null` ⇒ xóa.

  3. Đánh giá cả danh sách, rồi bắt buộc giải trình nếu có cảnh báo:

  ```js
  const evaluated = await evaluateLines(actor, { ...input, requestId }, session, {
    permission: requestId ? "replenishment_request:update" : "replenishment_request:create",
    items: staged.map(({ value }) => value),
    strictSourceVersion: input.action === "SUBMIT",
  });
  checkWarnings(input.lines, evaluated);
  ```

  4. Dòng có nguồn chứng từ được ghi thêm `sources[]` với `relationCode` `REPLENISHES_DEMAND` (thiếu hàng bán) hoặc `STOCKTAKE_REPLENISHMENT`; `details` lấy từ `evaluatedDetails()`.

### Hàm: `makeItem(input, lineNo, session, options)`

[document-items.js:19](../../../src/shared/utils/document-items.js#L19) — dùng chung cho RR và cho dòng hàng đến/kiểm nhận.

- **Vai trò:** từ (sản phẩm, lô, đơn vị, số lượng nhập) tính ra dòng chứng từ có `qtyBase` chính xác và ảnh lịch sử.
- **Từ điển biến:**

| Tên biến | Kiểu | Vai trò |
|---|---|---|
| `input` | `{ productId, lotId?, enteredUnit, enteredQty }` | Dữ liệu người dùng. |
| `options.previous` | dòng cũ | Nếu cùng sản phẩm/đơn vị/lô ⇒ dùng lại hệ số cũ (`reuseSnapshot`). |
| `options.includeLotLabel` | bool | Ghi thêm `lotLabelSnapshot` (số lô NSX) — dùng ở kiểm nhận. |
| `options.allowInactiveUom` | bool | Cho phép đơn vị thùng đã ngừng (kiểm nhận). |
| `options.purchasing` | bool | Chỉ RR bật: thùng không chọn lô lấy quy đổi cấp lô trước, và lưu quy cách theo `resolvePurchaseConversion` (30/11/2026). |
| `options.allowInactiveProduct` | bool | Cho phép sản phẩm đã tắt; chỉ kiểm nhận bật (PO đã phát hành vẫn nhận được, quyết định 30/11/2026). |
| `product` | `Product` | Phải `isActive`, trừ khi bật `allowInactiveProduct`. |
| `batch` | `ProductBatch` | Lô phải `VERIFIED` và thuộc sản phẩm. |
| `factor` | Decimal | Hệ số quy đổi `basePerUnit`. |
| `packagingSnapshot` | object | Quy cách thùng: `{ packageUnit: 'Thùng', baseUnitsPerPackage, outerLength/Width/HeightMm }` của lô đã chọn. Với `purchasing`, dòng thùng không chọn lô lấy của lô cung cấp hệ số; hệ số cấp sản phẩm thì không có kích thước. |
| `quantity` | Decimal | `qtyBase`. |
| Trả về | item | `{ _id, lineNo, lineKind, productId, lotId, enteredUnit, baseUnitSnapshot, baseUnitsPerUnit, enteredQty, qtyBase, productNameSnapshot, packagingSnapshot, lotLabelSnapshot? }` |

- **Tương tác DB:** `Product.findOne`, `ProductBatch.findOne`, `lockLotIdentity` (update `updatedAt` của lô), `Conversion` (qua `resolveConversion`), `Uom.findOne`.
- **Logic:**

  ```js
  if (input.lotId) {
    batch = await ProductBatch.findOne({ _id: input.lotId, productId: product._id, identificationStatus: 'VERIFIED' }).session(session);
    if (!batch) throw validationError('Lô chưa xác minh hoặc không thuộc sản phẩm');
    await lockLotIdentity(batch._id, session);
    packagingSnapshot = lotPackaging(batch);
  }
  ...
  const quantity = toBaseQuantity(input.enteredQty, factor, product, enteredUom);
  if (!quantity.gt(0) || quantity.decimalPlaces() > 6 || quantity.gte('100000000000000') ||
      (product.wholeBaseUnits && !quantity.isInteger()))
    throw validationError('Số lượng phải quy đổi chính xác sang đơn vị gốc');
  ```

  *Tại sao:* chứng từ lưu **hệ số tại thời điểm lập** (`baseUnitsPerUnit`), nên đổi bảng quy đổi sau này không làm sai phiếu cũ. `lockLotIdentity` ([lotIdentity.js:3](../../../src/shared/utils/lotIdentity.js#L3)) ghi `updatedAt` của lô theo điều kiện `updatedAt` cũ: nếu cùng lúc có người sửa/xóa lô, một trong hai giao dịch xung đột. Sản phẩm `wholeBaseUnits` (vd gạch tính theo viên) không được có số lẻ.

### Hàm: `resolveConversion(product, batch, enteredUnit, session, opts)`, `resolvePurchaseConversion(...)` và `toBaseQuantity(enteredQty, factor, product, uom)`

[conversions.js:25](../../../src/shared/utils/conversions.js#L25), [conversions.js:170](../../../src/shared/utils/conversions.js#L170)

- **Thứ tự tìm hệ số:** đơn vị = đơn vị gốc ⇒ `1`. Nếu đã chọn lô ⇒ quy đổi riêng của lô (`validFrom ≤ now`, mới nhất theo `validFrom` giảm dần rồi `_id` giảm dần), thiếu thì rơi về cấp sản phẩm (`productBatchId: null`) cho mọi đơn vị kể cả thùng; riêng đơn vị thùng phải bằng `piecesPerCarton` của lô, khác thì báo 400 *“Quy đổi thùng cấp sản phẩm (x) khác quy cách lô L (y)”*. Nếu chưa chọn lô: đơn vị thùng của RR/PO (`lotFirstCarton`, quyết định 30/11/2026) ⇒ quy đổi cấp lô mới nhất trước, thiếu mới dùng cấp sản phẩm; đơn vị khác và các module khác ⇒ cấp sản phẩm trước, thiếu mới dùng cấp lô mới nhất. Không có ⇒ lỗi "Thiếu quy đổi…".

  ```js
  const [first, second] = batch
    ? [batch._id, null]
    : lotFirstCarton && uom.isCarton
      ? [{ $ne: null }, null]
      : [null, { $ne: null }];
  const conversion = (await latest(first)) ?? (await latest(second));
  if (batch && uom.isCarton && conversion && !sameId(conversion.productBatchId, batch._id) && !exact(conversion.basePerUnit).eq(batch.piecesPerCarton)) {
    throw validationError(`Quy đổi thùng cấp sản phẩm (${exact(conversion.basePerUnit).toFixed()}) khác quy cách lô ${batch.manufacturerLot} (${batch.piecesPerCarton})`);
  }
  ```

  Số viên/thùng có thể khác theo lô. Khi đã chọn lô mà rơi về quy đổi thùng cấp sản phẩm, hệ số vẫn phải trùng `piecesPerCarton` của lô để không làm sai số lượng nguyên thùng ở bước kiểm nhận/nhập kho. `resolvePurchaseConversion` luôn bật `lotFirstCarton` và trả thêm `packagingSnapshot` (lô đã chọn, lô cung cấp hệ số, hoặc chỉ số viên/thùng khi hệ số cấp sản phẩm). Bước kiểm nhận vẫn bắt buộc chọn lô thực nhận và tính lại theo lô đó.
- `toBaseQuantity` tính lượng gốc và `normalizedEnteredQty` chuẩn hóa lượng diện tích trước khi lưu. Xem công thức, điều kiện làm tròn và ví dụ ở [2B.15](#2b15-quy-đổi-và-làm-tròn-số-lượng).

### Hàm: `evaluateLines(user, input, session, options)`

[replenishment.evaluation.js:471](../../../src/modules/replenishments/replenishment.evaluation.js#L471). Cũng được gọi trực tiếp qua `POST /replenishments/evaluate` để màn hình xem trước.

- **Vai trò nghiệp vụ:** "trợ lý" giúp người lập/duyệt thấy có thật sự cần mua không. Nó **không chặn** mà sinh cảnh báo; việc chặn do `checkWarnings` làm.
- **Từ điển biến:**

| Tên biến | Kiểu | Vai trò |
|---|---|---|
| `options.items` | dòng đã quy đổi | Có ⇒ dùng `qtyBase` sẵn; không có ⇒ tự tính qua `previewQuantity`. |
| `options.strictSourceVersion` | bool | Khi gửi duyệt: nguồn (SO/kiểm kê) phải đúng version người lập đã xem. |
| `own` | RR \| undefined | Phiếu đang sửa (để loại khỏi phép tính "RR đang mở"). |
| `available` | Decimal | Tồn **khả dụng** tại kho (`availableStock`). |
| `threshold` / `minimum` | object / Decimal | Định mức tối thiểu của sản phẩm tại kho (`product.stockThresholds`). |
| `requested` | Decimal | Lượng yêu cầu (đơn vị gốc). |
| `stockLimit` | Decimal | Mốc so sánh: `minimum` nếu > 0, ngược lại chính `requested`. |
| `pending` | `{ pendingRequestQtyBase, relatedRequests }` | Lượng đang được RR khác đề nghị. |
| `incoming` | mảng PO | PO `OPEN/PARTIAL` còn chưa về. |
| `other` | object | Tồn khả dụng ở kho khác (`otherWarehouseOptions`). |
| `warnings` | `('OPEN_REQUEST'\|'INCOMING_PO'\|'STOCK_SUFFICIENT')[]` | Danh sách cảnh báo. |
| Trả về | mảng | Mỗi dòng: `{ lineNo, productId, source, availableQtyBase, minimumQtyBase, targetQtyBase, pendingRequestQtyBase, relatedRequests, incomingQtyBase, incomingPurchaseOrders, otherWarehouse..., warnings, warningRequired, evaluatedAt }`. |

- **Logic cảnh báo:**

  ```js
  const stockLimit = minimum?.gt(0) ? minimum : requested;
  const pending = await openRequests(user, product._id, warehouseId, requestId, session);
  const incoming = await incomingPurchaseOrders(product._id, warehouseId, requestId, session);
  const other = await otherWarehouseOptions(user, product._id, warehouseId, line.lotId, session);
  const warnings = [];
  if (number(pending.pendingRequestQtyBase).gt(0)) warnings.push("OPEN_REQUEST");
  if (incoming.length) warnings.push("INCOMING_PO");
  if (stockLimit != null && available.gte(stockLimit)) warnings.push("STOCK_SUFFICIENT");
  ```

  *Tại sao:* ba rủi ro mua thừa: đã có người xin rồi, đã có hàng đang về, hoặc kho còn đủ (trên định mức, hoặc nếu không có định mức thì đủ cho chính lượng xin). Định mức `0` nghĩa là "không có sàn", nếu so `tồn ≥ 0` thì kho rỗng cũng bị cảnh báo — nên mới dùng `requested` thay thế.

#### Các hàm phụ của `evaluateLines`

- **`resolveSource(line, warehouseId, user, session)`** phân nhánh theo `triggerType` và `documentType`. `MANUAL_OTHER` (mặc định khi thiếu `source`) và `STOCK_THRESHOLD` trả nguyên nguồn. Với `SALES_SHORTAGE`, hàm đọc trực tiếp `SalesOrder` nếu nguồn là đơn bán. Nếu nguồn là `WarehouseIssueRequest`, hàm kiểm yêu cầu xuất rồi lần về `SalesOrder` và dòng hàng tương ứng. Cả hai đường kiểm sản phẩm và trạng thái, rồi lấy phiên bản hiện tại để bước đánh giá so khớp khi cần. Với `STOCKTAKE_LOW_STOCK`, hàm đọc `Stocktake` đã chốt cùng kho và kiểm sản phẩm thuộc dòng kiểm kê hoặc `StocktakeSnapshot`. Ba đường nét đứt ở RR Class biểu thị ba model được đọc theo nhánh. Tham chiếu chứng từ nguồn được lưu theo từng dòng RR. [Mã `resolveSource()`](../../../src/modules/replenishments/replenishment.evaluation.js#L72), [sơ đồ RR Class và phân tích](../04_so_do/WMSD_BF01_Diagrams_Review.md#yeu-cau-bo-sung).
- **`availableStock(productId, warehouseId, lotId, session)`** ([evaluation.js:275](../../../src/modules/replenishments/replenishment.evaluation.js#L275)) — định nghĩa "tồn khả dụng":

  ```js
  const locations = await m.WarehouseLocation.find({ warehouseId, isActive: true, locationType: "STORAGE", isPickable: true })...
  const locks = await m.StocktakeLocationLock.find({ locationId: { $in: locationIds }, status: "LOCKED" })...
  ...
  const balances = await m.InventoryBalance.find({ holdingPointId: {...}, batchId: {...}, qualityStatus: "GOOD", ownerType: "STORE" })
  for (const balance of balances) available = available.plus(positive(await freeQuantity(balance, session)));
  ```

  Tồn khả dụng chỉ tính lô `VERIFIED`, số dư `GOOD/STORE` ở ô `STORAGE` đang hoạt động, `isPickable` và không bị khóa kiểm kê. `freeQuantity` lấy tồn vật lý trừ lượng giữ còn lại, lượng chờ chuyển chưa có giữ hàng và lượng bị chặn do báo lỗi còn hiệu lực. Từng số dư chỉ góp phần dương vào tổng. RR đánh giá từng sản phẩm hoặc lô bằng `availableStock`. Gợi ý số lượng RR (`suggestLines`, có truyền `session`), cảnh báo tồn thấp và dashboard Owner dùng cùng cách tính qua `availableStocks`, gom nhiều cặp sản phẩm và kho trong một lượt đọc. Xem 2B.2.3b và 2B.11. [stock.js](../../../src/shared/utils/stock.js)
- **`openRequests(...)`** ([evaluation.js:166](../../../src/modules/replenishments/replenishment.evaluation.js#L166)): tìm RR `DRAFT/SUBMITTED/APPROVED` (loại `CLOSED`, `REJECTED`, `CANCELLED`) cùng kho, cùng sản phẩm (trừ phiếu đang sửa). `pendingRequestQuantity()` ([dòng 32](../../../src/modules/replenishments/replenishment.evaluation.js#L32)) lấy `approvedQtyBase` nếu đã duyệt, ngược lại `qtyBase`; với RR `APPROVED` có thể có **nhiều PO** (từ 29/11/2026), hàm cộng tổng `qtyBase` trên mọi PO thuộc trạng thái `OPEN`, `PARTIAL`, `COMPLETED`, `CLOSED` theo từng dòng RR rồi lấy `max(0, quantity − covered)` (PO `DRAFT` chưa vào `incomingPurchaseOrders` nên không trừ). Chỉ Owner/Kế toán hoặc chính người lập mới thấy chi tiết từng RR (`relatedRequests`).
- **`incomingPurchaseOrders(...)`** ([evaluation.js:218](../../../src/modules/replenishments/replenishment.evaluation.js#L218)): PO `OPEN/PARTIAL` cùng kho, còn lại = `qtyBase − cancelledRemainderQtyBase − đã nhập (GR POSTED)`.
- **`otherWarehouseOptions(...)`** ([evaluation.js:405](../../../src/modules/replenishments/replenishment.evaluation.js#L405)): chạy `availableStock` cho từng kho khác; kho người dùng không được vào chỉ cộng vào `restrictedOtherWarehouseQtyBase`, không lộ chi tiết.

### Hàm: `checkWarnings(lines, evaluated)` và `evaluatedDetails(line, evaluation)`

[replenishment.commands.js:99](../../../src/modules/replenishments/replenishment.commands.js#L99), [replenishment.commands.js:84](../../../src/modules/replenishments/replenishment.commands.js#L84)

```js
if (evaluated[index].warningRequired &&
    (line.independentNeedConfirmed !== true || !line.independentNeedReason?.trim()))
  invalidLines.push({ lineNo: evaluated[index].lineNo, message: "Cần xác nhận nhu cầu và giải trình cảnh báo" });
...
if (invalidLines.length) throw reviewRequired(evaluated, undefined, invalidLines);
```

*Tại sao:* có cảnh báo vẫn lưu được, nhưng người lập phải chủ động tick "nhu cầu độc lập" và viết lý do. Lỗi trả về **409 `ERR-RR-409-004`** kèm `latestEvaluations` để FE hiển thị ngay số liệu mới nhất.

`evaluatedDetails` ghi vào `item.details` các **ảnh số liệu** lúc đánh giá: `availableQtySnapshot`, `pendingRequestCoverageQtySnapshot`, `incomingCoverageQtySnapshot`, `minimumQtySnapshot`, `targetQtySnapshot`, `evaluatedAt`, `triggerType`, `source`, `reasonNote`, `independentNeed*`. Người duyệt xem lại được bối cảnh khi người lập quyết định.

### Hàm: `submission(document, user, session)`

[replenishment.commands.js:287](../../../src/modules/replenishments/replenishment.commands.js#L287)

- **Vai trò:** chụp ảnh bất biến của phiếu tại version được gửi duyệt.
- **Biến:** `warehouse` (lấy `code`, `name`), `snapshots[]` (mỗi dòng: `lineId, lineNo, productId, productSkuSnapshot, productNameSnapshot, baseUomCodeSnapshot, enteredUomCodeSnapshot, enteredQty, conversionSnapshot, qtyBase, evaluation, triggerType, reasonNote`), `now`.
- **Logic:**

  ```js
  const product = await Product.findById(item.productId).session(session);
  if (!product?.isActive) throw validationError("Sản phẩm đã ngừng sử dụng");
  ...
  document.submissions.push({ documentVersion: document.version, submittedBy: user._id, submittedAt: now,
    warehouseId: warehouse._id, warehouseCodeSnapshot: warehouse.code, ..., lines: snapshots });
  document.workflowStatus = "SUBMITTED";
  ```

  *Tại sao:* sau khi gửi, tên sản phẩm/quy đổi có thể đổi; người duyệt và kiểm toán cần biết **chính xác** người lập đã gửi gì. Schema `submissions` là `appendOnly`.

---

## 2.2. Bước 1b — Sửa RR: `updateReplenishment(user, id, input)`

[replenishment.commands.js:499](../../../src/modules/replenishments/replenishment.commands.js#L499)

- **Vai trò:** người lập chỉnh nháp.
- **Biến:** `input.expectedVersion`, `input.operationKey`, các trường như khi tạo; `lines[].id` để giữ dòng cũ (dòng bị bỏ khỏi danh sách sẽ biến mất khỏi `items`).
- **Logic:**

  ```js
  const document = await readRequest(id, actor, session);
  checkVersion(document, input.expectedVersion);
  if (!same(document.createdBy, actor._id)) throw forbiddenError("Chỉ người lập được sửa");
  if (document.workflowStatus !== "DRAFT") throw validationError("Yêu cầu không còn được sửa");
  if (await PurchaseOrder.exists({ replenishmentRequestId: id }).session(session)) throw validationError("Yêu cầu đã có đơn mua");
  document.items = await items(input, actor, session, document.items, id);
  document.header.set(await header(input, actor, session, document.header));
  ```

  `readRequest` ([dòng 46](../../../src/modules/replenishments/replenishment.commands.js#L46)) = `scopedDocument` + chặn Sales/Warehouse đọc RR của người khác (trả 404 để không lộ tồn tại).

## 2.3. Bước 2 — Gửi duyệt: `submitReplenishment(user, id, input)`

[replenishment.commands.js:533](../../../src/modules/replenishments/replenishment.commands.js#L533)

- **Vai trò:** chuyển RR đã lưu sang `SUBMITTED`.
- **Biến:** `input.evaluations[]` (tùy chọn, `{ lineId, independentNeedConfirmed, independentNeedReason }` — giải trình bổ sung lúc gửi).
- **Logic:**

  ```js
  const document = await readRequest(id, actor, session);
  checkVersion(document, input.expectedVersion);
  if (!same(document.createdBy, actor._id)) throw forbiddenError("Chỉ người lập được gửi");
  if (document.workflowStatus !== "DRAFT") throw validationError("Yêu cầu không thể gửi ở trạng thái hiện tại");
  await assessSavedRequest(document, actor, session, input.evaluations);
  document.version = input.expectedVersion + 1;
  await submission(document, actor, session);
  return { document: await saveVersion(document, input.expectedVersion, session), versionBefore: input.expectedVersion };
  ```

  `version` được tăng **trước** `submission()` để `submissions[].documentVersion` trùng với version sẽ được lưu (`saveVersion` đặt lại cùng giá trị).

### Hàm: `assessSavedRequest(document, actor, session, evaluations)` và `savedAssessmentInput(document, overrides)`

[replenishment.commands.js:237](../../../src/modules/replenishments/replenishment.commands.js#L237), [dòng 199](../../../src/modules/replenishments/replenishment.commands.js#L200)

- Dựng lại input từ dòng đã lưu (kèm giải trình mới trong `evaluations`), chạy lại `evaluateLines` với `strictSourceVersion: true`, rồi `checkWarnings`. Ghi đè `item.details` bằng số liệu mới.
- *Tại sao:* giữa lúc lưu nháp và lúc gửi có thể đã có PO khác về hoặc tồn thay đổi; người lập phải giải trình theo số liệu **lúc gửi**. Dòng có nguồn cũ dạng "legacy" (có `triggerType` khác `MANUAL_OTHER` nhưng không có `source`) bị chặn với thông điệp "Nguồn RR cũ cần được chuẩn hóa".

## 2.4. Bước 3 — Duyệt: `reviewReplenishment(user, id, input)`

[replenishment.commands.js:558](../../../src/modules/replenishments/replenishment.commands.js#L558). Quyền `replenishment_request:approve`.

- **Từ điển biến:**

| Tên biến | Kiểu | Vai trò |
|---|---|---|
| `input.decision` | `'APPROVE'\|'REJECT'` | Quyết định (`REVISE` bị validation từ chối từ 22/11/2026). |
| `input.reason` | string | Căn cứ chung, **bắt buộc**. |
| `input.lines[]` | `{ lineId, approvedQtyBase, reason? }` với `APPROVE` | Lượng duyệt từng dòng theo đơn vị gốc, dưới dạng chuỗi thập phân. [replenishment.validation.js](../../../src/modules/replenishments/replenishment.validation.js) |
| `seen` | `Set` | Kiểm không trùng dòng và đủ dòng. |
| `products` | `Product[]` | Để kiểm `wholeBaseUnits`. |
| `uoms` | `Uom[]` | Nhận diện dòng thùng và diện tích để kiểm lượng duyệt. |
| `approve` | bool | `input.decision === "APPROVE"`. |
| `quantity` | Decimal | Lượng duyệt đơn vị gốc, ghi vào `item.approvedQtyBase`. |
| `positive` | bool | Có ít nhất một dòng > 0. |
| `itemDecisions[]` | `{ itemId, approvedQtyBase, outcome, reason }` | Ghi vào `approval_history`. |
| `approval` | `ApprovalHistory` | Bản ghi quyết định. |

- **Tương tác DB:** `Product.find`, `Uom.find`, `ApprovalHistory.save`, `saveVersion(RR)`.
- **Logic:**

  1. Tách bạch người lập và người duyệt, chỉ duyệt phiếu `SUBMITTED`:

  ```js
  if (same(document.createdBy, actor._id)) throw forbiddenError("Người duyệt phải khác người lập");
  if (document.workflowStatus !== "SUBMITTED") throw validationError("Chỉ duyệt yêu cầu đã gửi");
  ```

  Schema `approval_history` cũng có rule chặn `requestedBy == decidedBy` (trừ một luồng trả hàng đặc thù).

  2. Mỗi dòng `APPROVE` phải gửi `approvedQtyBase`. BE kiểm lượng duyệt từ 0 đến `qtyBase` và kiểm số nguyên nếu sản phẩm có `wholeBaseUnits`.

  3. BE dùng hệ số trên dòng RR để kiểm đơn vị thùng hoặc diện tích. Với thùng, lượng duyệt phải chia hết cho hệ số. Với diện tích làm tròn đến viên, lượng quy đổi ngược phải cho lại đúng lượng gốc.

  4. Mỗi dòng duyệt giảm cần lý do riêng. `APPROVE` cần ít nhất một dòng được duyệt dương. BE ghi `approvedQtyBase` vào dòng RR và `itemDecisions`. Với `REJECT`, lượng trên các dòng là 0.

  5. Lưu quyết định bất biến và cập nhật RR:

  ```js
  const approval = await new ApprovalHistory({
    decisionKey: hash({ id, version: document.version, key: input.operationKey }),
    subjectType: "replenishment_requests", subjectId: document._id, subjectRevision: document.version,
    decisionScope: "REPLENISHMENT", reviewedContent: document.toObject(), decision: input.decision, ...
  }).save({ session });
  document.header.latestDecisionId = approval._id;
  if (input.decision === "APPROVE") document.header.approvedRevision = document.version;
  ```

  *Tại sao:* PO sau này kiểm `latestDecisionId` và `approvedRevision` để biết quyết định còn hiệu lực. `reviewedContent` là toàn bộ phiếu tại thời điểm duyệt. Biên nhận trả thêm `decisionId`.

---

## 2.5. Bước 4 — Lập PO: `createPurchaseOrder(user, input)`

[purchase-order.commands.js:260](../../../src/modules/purchase-orders/purchase-order.commands.js#L260). Route `POST /api/purchase-orders` có `checkPermission("purchase_order:create")` ở route và vẫn kiểm lại trong `command()` khi chạy transaction/replay; giữ HTTP `200`.

- **Từ điển biến:**

| Tên biến | Kiểu | Vai trò |
|---|---|---|
| `input.warehouseId`, `input.supplierId` | ObjectId | Kho nhận, NCC. |
| `input.currency` | `'VND'` | Tiền tệ cố định. |
| `input.expectedOn` | ISO datetime? | Ngày dự kiến giao (không được trước hôm nay). |
| `input.lines[]` | `{ id?, rrLineId, approvalId, enteredQty, uomCode?, priceUnit, unitPurchasePrice, note? }` | Mỗi dòng trỏ một dòng RR và quyết định duyệt. `uomCode` là đơn vị đặt mua (bỏ trống ⇒ giữ đơn vị đã lưu, hoặc đơn vị của RR). Từ 30/11/2026: `priceUnit` là **đơn vị tính giá** bắt buộc (đơn vị gốc hoặc đơn vị diện tích đủ điều kiện), tách khỏi `uomCode`; `unitPurchasePrice` là đơn giá **theo `priceUnit`**. Schema: [purchase-order.validation.js](../../../src/modules/purchase-orders/purchase-order.validation.js). |
| `prepared` | `{ request, supplier, items, total }` | Kết quả `draftItems`. |
| `po` | `PurchaseOrder` | Đơn mới `DRAFT`. |

- **Logic:**

  ```js
  checkExpectedOn(input.expectedOn);
  const prepared = await draftItems(actor, input, session);
  // Serialize concurrent PO creation/update/confirm and RR close/cancel on the same RR.
  await touchReplenishment(prepared.request, session);
  const po = await newDocument(PurchaseOrder, "PO", actor, { warehouseId, supplierId, expectedOn,
    approvedRequestRevision: prepared.request.header.approvedRevision, supplierSnapshot: {...} }, prepared.items);
  po.replenishmentRequestId = prepared.request._id;
  po.totalAmount = prepared.total;
  po.currency = input.currency;
  po.sources = [sourceLink(prepared.request)];
  await po.save({ session });
  ```

  *Tại sao:* từ 29/11/2026 (`ef152df`), một RR đã duyệt được tách thành **nhiều PO** nên bỏ kiểm tra `PurchaseOrder.exists` và chuyển chỉ mục `replenishmentRequestId` sang **non-unique partial index**. Hàm `touchReplenishment(request, session)` ([purchase-order.commands.js:94](../../../src/modules/purchase-orders/purchase-order.commands.js#L94)) ghi `updatedAt = max(now, updatedAt + 1ms)` lên document RR trong cùng transaction để mọi lệnh lập/sửa/phát hành PO và đóng/hủy RR trên cùng RR xung đột ghi (WriteConflict) và chạy lại với ảnh mới, tránh vượt tổng hạn mức hoặc vừa đóng RR vừa tạo PO nháp.

### Hàm: `draftItems(actor, input, session, previous = [], excludePoId = null)` và `orderedByRrLine`

[purchase-order.commands.js](../../../src/modules/purchase-orders/purchase-order.commands.js)

- **Biến:** `source` là dòng RR, `decision` là quyết định trên dòng, `existingByLine` là `Map` từ mã dòng RR sang **danh sách dòng PO** chưa hủy khác (`{ qtyBase, enteredQty, baseUnitsPerUnit, enteredUnit, isCarton }`, `orderedByRrLine`, loại `excludePoId` khi sửa PO nháp). `factor` là hệ số quy đổi, `amount` là lượng đặt theo đơn vị gốc, `priceFactor` là hệ số từ đơn vị gốc sang `priceUnit`.
- **Logic:**

  1. Mỗi dòng phải thuộc **cùng một RR đã duyệt và cùng kho**; dòng đầu tiên nạp `existingByLine`.
  2. Quyết định duyệt phải là quyết định **mới nhất** và đúng revision (`latestDecisionId`, `approvedRevision`).
  3. Một dòng RR chỉ xuất hiện một lần trong cùng một PO (`Gộp lượng của cùng dòng RR`); dòng đã lưu không được đổi dòng RR nguồn. Sản phẩm phải còn hoạt động.
  4. Chọn đơn vị đặt và hệ số:

  ```js
  const uomCode = line.uomCode ?? old?.enteredUnit ?? source.enteredUnit;
  const changedUnit = uomCode !== source.enteredUnit;
  const kept = old && uomCode === old.enteredUnit ? old : null;
  const picked = !kept && changedUnit
    ? await resolvePurchaseConversion(product, null, uomCode, session)
    : null;
  const factor = String(kept?.baseUnitsPerUnit ?? picked?.factor.toFixed() ?? source.baseUnitsPerUnit);
  ```

  Sửa PO nháp mà giữ đơn vị của dòng thì giữ **hệ số đã lưu** trên PO, dù danh mục quy đổi đã đổi (30/11/2026). Đổi sang đơn vị khác mới lấy hệ số RR (cùng đơn vị RR) hoặc `resolvePurchaseConversion` (đơn vị khác; bỏ lô, đơn vị thùng lưu quy cách mới). Đơn vị khác RR được giữ khi sửa thì giữ cả `packagingSnapshot` đã lưu. Số thùng và số theo đơn vị gốc có `wholeBaseUnits` phải là số nguyên.

  5. [Kiểm hạn mức khi lập hoặc sửa PO nháp](../../../src/modules/purchase-orders/purchase-order.commands.js#L194). Dòng mới bị chặn khi tổng các PO khác đã đạt lượng duyệt. Dòng mới hoặc dòng tăng lượng chỉ được dùng phần hạn mức còn lại. Đơn vị khác thùng không được vượt phần này. Đơn vị thùng được làm tròn lên: phần vượt phải nhỏ hơn lượng gốc của một thùng của chính dòng đó, không mượn thùng lớn hơn của PO khác (quyết định người dùng 30/11/2026). Dòng đã lưu được giữ hoặc giảm lượng khi cả nhóm vẫn hợp lệ.

  ```js
  const approved = exact(String(decision.approvedQtyBase));
  const othersTotal = orderedTotal(others);
  const isNewLine = !excludePoId || !old;
  if (isNewLine && othersTotal.gte(approved))
    throw validationError("Dòng yêu cầu bổ sung đã được lập đủ đơn mua");
  const total = othersTotal.plus(amount);
  if ((isNewLine || amount.gt(String(old.qtyBase))) &&
      (enteredUom.isCarton ? total.minus(factor).gte(approved) : total.gt(approved)))
    throw validationError("Sản phẩm hoặc lượng PO vượt nguồn được duyệt");

  // current chứa qtyBase, enteredQty, baseUnitsPerUnit và isCarton của dòng đang lưu.
  if (!groupWithinApproved([...others, current], decision.approvedQtyBase))
    throw validationError(othersTotal.gte(approved)
      ? "Dòng yêu cầu bổ sung đã được lập đủ đơn mua"
      : "Sản phẩm hoặc lượng PO vượt nguồn được duyệt");
  ```

  6. `normalizedEnteredQty` xác định lượng diện tích sẽ lưu. BE tra hệ số đơn vị tính giá bằng `resolvePurchasePriceFactor`, lưu `priceUnit`, `priceUnitsPerBase` và `lineAmount = unitPurchasePrice × amount × priceFactor` (6 chữ số). Kho ghi lô và quy cách thực nhận khi kiểm nhận.

### Hàm: `groupWithinApproved`, `purchasePriceFactorFor`, `resolvePurchasePriceFactor` và `purchaseReceiptAmount`

[conversions.js](../../../src/shared/utils/conversions.js), [purchase-pricing.js](../../../src/shared/utils/purchase-pricing.js)

```js
export function groupWithinApproved(lines, approvedBase) {
  const total = lines.reduce((sum, line) => sum.plus(line.qtyBase.toString()), exact("0"));
  if (total.lte(approvedBase.toString())) return true;
  const nonCartonTotal = lines
    .filter((line) => !line.isCarton)
    .reduce((sum, line) => sum.plus(line.qtyBase.toString()), exact("0"));
  if (nonCartonTotal.gte(approvedBase.toString())) return false;
  return lines.some((line) => line.isCarton && exact(line.enteredQty).isInteger() &&
    total.minus(String(line.baseUnitsPerUnit ?? "0")).lt(approvedBase.toString()));
}
```

**Quy tắc BR-08 theo nhóm.** [`groupWithinApproved`](../../../src/shared/utils/conversions.js#L202) cộng lượng gốc của các dòng PO chưa hủy trên cùng dòng RR. Nếu tổng vượt lượng duyệt, tổng riêng các dòng không phải thùng phải thấp hơn lượng duyệt. Phần vượt phải nhỏ hơn lượng gốc của một thùng thuộc dòng đặt nguyên thùng trong nhóm. `draftItems`, `confirmPurchaseOrder` và `reconcilePurchasing` dùng chung phép kiểm nhóm.

*Ví dụ RR duyệt 10 viên, mỗi thùng 4 viên.* Lập PO 5 viên rồi PO 2 thùng được phép vì sau khi bớt một thùng, tổng còn 9 viên. Nếu lập PO 2 thùng trước, PO 5 viên bị chặn ở bước lưu nháp vì chỉ còn hạn mức 2 viên cho dòng mới không phải thùng. Ví dụ khác cỡ thùng: duyệt 100 viên, đã có PO 1 thùng 60 viên thì PO sau dùng thùng 10 viên được đặt tối đa 4 thùng. Khi cả hai PO đã có nháp hợp lệ, Kế toán có thể phát hành theo bất kỳ thứ tự nào. [Điều kiện lưu nháp](../../../src/modules/purchase-orders/purchase-order.commands.js#L194-L217), [test hai thứ tự phát hành](https://github.com/minhoa2005/building-material-management/blob/f406cfc338ae99fe5a6821f3d7ed52c78e5ef4a1/test/native-api.integration.test.js#L2265-L2291)

- **`purchasePriceFactorFor` & `resolvePurchasePriceFactor`:**
  - Chỉ chấp nhận UOM đang hoạt động là **đơn vị gốc** (`priceUnitsPerBase = 1`) hoặc **đơn vị diện tích không phải thùng** của sản phẩm có chiều dài, rộng dương.
  - Không có conversion cấp sản phẩm hoặc conversion khớp giá trị tự tính thì dùng hình học `(lengthMm × widthMm) / areaMm2`; ngược lại dùng `1 / productConversion`. Cả hai nhánh làm tròn 12 chữ số thập phân. Conversion cấp lô không tham gia tính giá.
  - Kết quả phải hữu hạn, dương, `< 10^12`; sai trả `null` (400 *"Đơn vị tính giá không hợp lệ hoặc thiếu quy đổi diện tích"*).
- **Trần số lượng ở FE.** `rrLineAllowance` tính `remaining` và `looseCap` (phần còn lại, hoặc lượng dòng đã lưu được giữ). `maxEnteredQtyInGroup` đổi trần đó sang đơn vị đặt; dòng thùng làm tròn `remaining` bằng thùng của chính nó. Dòng đã lưu có thể giữ lượng theo điều kiện kiểm nhóm ở trên. FE lấy hệ số thùng từ `purchaseLineLinks[].roundingAllowanceQtyBase`.
- **`purchaseReceiptAmount(poItem, qtyBase)`.** Khi một dòng nhận đủ lượng đặt và PO có `lineAmount`, hàm trả lại thành tiền đã lưu. Các lượng khác dùng `unitPurchasePrice × qtyBase × priceUnitsPerBase` làm tròn 6 chữ số. Khi PO cũ thiếu `priceUnitsPerBase`, hàm tính `unitPurchasePrice × (qtyBase ÷ baseUnitsPerUnit)`, với hệ số mặc định `1` nếu thiếu `baseUnitsPerUnit`. Hàm cũng làm tròn kết quả dự phòng đến 6 chữ số. [Hàm tính thành tiền](../../../src/shared/utils/purchase-pricing.js#L3)

### Hàm: `copyItem(source, quantity, overrides)` và `sourceLink(document, item, quantity, relationCode)`

[document-copy.js:9](../../../src/shared/utils/document-copy.js#L9), [document-copy.js:5](../../../src/shared/utils/document-copy.js#L5)

- `copyItem`: sao dòng nguồn sang chứng từ mới với `_id` mới, giữ `productId, lotId, enteredUnit, baseUnitSnapshot, baseUnitsPerUnit, productNameSnapshot, packagingSnapshot`; `enteredQty = quantity ÷ hệ số` (nếu không chia hết 6 chữ số thập phân thì chỉ chấp nhận khi dòng nguồn vốn đã làm tròn diện tích). Được dùng ở PO, kiểm nhận, phiếu nhập và giữ hộ. Lệnh chuyển vị trí không sao dòng mà dựng dòng mới bằng `makeItem` từ số dư.
- `sourceLink`: tạo `{ documentId, subjectCollection, itemId?, linkedQty?, relationCode }` để lần ngược chuỗi chứng từ.

## 2.6. Bước 5 — Phát hành PO: `confirmPurchaseOrder(user, id, input)`

[purchase-order.commands.js:335](../../../src/modules/purchase-orders/purchase-order.commands.js#L335)

- **Vai trò:** khóa nội dung PO và mở cho kho nhận hàng (`OPEN`).
- **Logic kiểm lại toàn bộ nguồn, đơn vị giá và hạn mức còn lại trên RR:**

  ```js
  if (rr?.workflowStatus !== "APPROVED" || rr.header.approvedRevision !== po.header.approvedRequestRevision)
    throw validationError("Nguồn RR đã đổi");
  ...
  await touchReplenishment(rr, session);
  const existingByLine = await orderedByRrLine(rr._id, session, po._id);
  for (const item of po.items) {
    if (!item.priceUnit || item.priceUnitsPerBase == null || !exact(item.priceUnitsPerBase).gt(0))
      throw validationError("Dòng PO thiếu đơn vị hoặc hệ số tính giá hợp lệ");
    ...
    if (!source || !decision || seen.has(sourceId) || !same(source.productId, item.productId) ||
        !groupWithinApproved([...(existingByLine.get(sourceId) ?? []), current], decision.approvedQtyBase))
      throw validationError("Nguồn duyệt PO không còn hợp lệ");
    seen.add(sourceId);
  }
  ...
  po.workflowStatus = "OPEN";
  po.header.issuedAt = new Date();
  ```

  *Tại sao:* PO nháp có thể nằm vài ngày; trong thời gian đó sản phẩm/NCC/kho có thể ngừng hoạt động hoặc RR bị đóng/hủy hoặc có PO khác trên cùng RR. Phát hành là điểm cam kết với NCC nên phải "chạm" RR (`touchReplenishment`), kiểm lại snapshot đơn vị giá (`priceUnit`, `priceUnitsPerBase > 0`) và kiểm lại trần `groupWithinApproved` trên cả nhóm PO của dòng RR. Hai dòng trong cùng một PO trỏ cùng dòng RR vẫn bị chặn (`seen`).

### Hàm hỗ trợ: `purchaseOrderQuantities(po, session)`

[purchase-order.service.js:11](../../../src/modules/purchase-orders/purchase-order.service.js#L11) — được dùng ở bước 7, 8 và khi đóng PO.

```js
const receipts=await PurchaseReceipt.find({'header.purchaseOrderId':po._id,workflowStatus:{$in:['POSTED','DRAFT']}}).session(session).lean();
...
const cancelled=exact(item.cancelledRemainderQtyBase??'0'),outstanding=exact(item.qtyBase).minus(received).minus(cancelled);
return {lineId, orderedQtyBase, receivedQtyBase, cancelledQtyBase, outstandingQtyBase,
  openDraftCommitmentQtyBase: draft, acceptanceHeadroomQtyBase: outstanding.minus(draft), quantityState:'KNOWN'};
```

| Trường | Ý nghĩa nghiệp vụ |
|---|---|
| `receivedQtyBase` | Tổng lượng trên các phiếu nhập **đã ghi tồn**. |
| `openDraftCommitmentQtyBase` | Tổng lượng trên các phiếu nhập **nháp** (đã kiểm nhận nhưng chưa ghi tồn). |
| `outstandingQtyBase` | Còn phải giao = đặt − đã nhập − đã chốt thiếu. Quyết định PO `PARTIAL`/`COMPLETED`. |
| `acceptanceHeadroomQtyBase` | Còn **được phép nhận thêm** = còn phải giao − phiếu nháp. Chặn nhận vượt PO. |

---

## 2.7. Bước 6 — Hàng đến & lập phiếu kiểm nhận: `createInspection(user, id, input)`

[goods-inspection.service.js:194](../../../src/modules/goods-inspections/goods-inspection.service.js#L194). Route `POST /api/purchase-orders/:id/inspections`, quyền `goods_receipt_inspection:create` (`checkPermission` ở route, kiểm lại trong `command()`). `:id` là mã PO.

- **Vai trò nghiệp vụ:** ghi nhận xe hàng đến và kết quả đếm/kiểm từng lô — **chưa tác động tồn kho**.
- **Từ điển biến:**

| Tên biến | Kiểu | Vai trò |
|---|---|---|
| `input.expectedPoVersion` | int | Version PO thủ kho đang xem. |
| `input.arrivedAt` | ISO datetime | Thời điểm hàng đến (không ở tương lai). |
| `input.deliveryReference`, `input.deliveredBy` | string? | Số phiếu giao của NCC, tên người giao. |
| `input.creationKey` | string | Khóa chống tạo trùng. |
| `input.lines[]` | xem schema `line` ở 2.0 | Mỗi dòng = một lô thực nhận của một dòng PO. |
| `po` | `PurchaseOrder` | PO `OPEN/PARTIAL` đúng version. |
| `arrival` | `GoodsArrival` | `HĐK-...`, header: `purchaseOrderId, warehouseId, supplierId, arrivedAt, deliveryReference, deliveredBy`. |
| `inspection` | `GoodsInspection` | `PKN-...`, header: `arrivalId, warehouseId, participants: [actor]`. |
| Trả về | `{ document: inspection, resultRefs: [{ documentType: 'goods_arrivals', documentId, revision: 1 }] }` | FE nhận cả mã kiểm nhận và mã hàng đến. |

- **Logic:**

  ```js
  const po = await activePo(actor, id, input.expectedPoVersion, session);
  await lockOpenPo(po, session);
  const arrival = await newDocument(GoodsArrival, "ARR", actor, { purchaseOrderId: po._id, warehouseId: po.header.warehouseId,
    supplierId: po.header.supplierId, arrivedAt: new Date(input.arrivedAt), deliveryReference: input.deliveryReference, deliveredBy: input.deliveredBy });
  arrival.sources = [sourceLink(po)];
  const inspection = await newDocument(GoodsInspection, "INS", actor, { arrivalId: arrival._id, warehouseId: po.header.warehouseId, participants: [actor._id] });
  inspection.sources = [sourceLink(arrival)];
  await prepare(po, input, actor, session, arrival, inspection);
  await arrival.save({ session });
  await inspection.save({ session });
  ```

  *Tại sao "chạm" PO:* lệnh hủy PO (`cancelBlocker`, 2B.3.5) chỉ cho hủy khi chưa có `GoodsArrival`. Nếu hủy PO và lập kiểm nhận chạy song song, cả hai cùng ghi một document PO nên một bên phải chạy lại và thấy trạng thái mới. Ghi `updatedAt` thay vì tăng `version` để màn hình khác đang giữ `expectedPoVersion` không bị 409 vô cớ. Đoạn khóa nằm ở `lockOpenPo(po, session)` ([purchase-core.js](../../../src/shared/utils/purchase-core.js)); lệnh sửa kết quả kiểm (2B.5) gọi cùng hàm này ngay sau `activePo` (30/11/2026).

### Hàm: `activePo(user, id, expectedVersion, session)`

[purchase-core.js:79](../../../src/shared/utils/purchase-core.js#L79) — `findPurchase(kind 'PO')` + `checkVersion` + PO phải `OPEN` hoặc `PARTIAL`.

### Hàm: `findPurchase(id, user, session, { kind, readOnly })`

[purchase-core.js:49](../../../src/shared/utils/purchase-core.js#L49) — tìm theo `_id` hoặc `documentNo` trong model ứng với `kind` (`PO`, `INSPECTION`, `GR_PURCHASE`, `TO`, …); kiểm kho, riêng Kế toán ở chế độ chỉ đọc thì xem mọi kho. Bộ lọc `_id`/`documentNo` nằm ở `purchaseIdFilter` ([purchase-core.js:41](../../../src/shared/utils/purchase-core.js#L41)), dùng chung với `purchaseOrderRef` (2B.1).

*Quy ước từ 25/11/2026:* sau khi `findPurchase` trả chứng từ, các truy vấn liên kết dùng `_id` đã phân giải (`po._id`, `document._id`), không dùng `id` thô từ URL. **Ví dụ:** một PO tạo trước 12/11/2026 có `_id = ObjectId('6740...a1')` và `documentNo = 'ĐMH-K01-261110-000001'`; phiếu nhập con lưu `header.purchaseOrderId = ObjectId('6740...a1')`. Khi FE gọi `GET /api/goods-receipts/purchase?purchaseOrderId=ĐMH-K01-261110-000001`, `purchaseOrderRef()` đổi chuỗi `documentNo` thành `ObjectId('6740...a1')` trước khi query — nếu so thẳng chuỗi `documentNo` thì MongoDB không khớp và trả danh sách rỗng.

### Hàm: `prepare(po, input, actor, session, arrival, inspection)` và `assertLooseBaseUnits(items, session)`

[goods-inspection.service.js:70](../../../src/modules/goods-inspections/goods-inspection.service.js#L70), [:54](../../../src/modules/goods-inspections/goods-inspection.service.js#L54) — dùng chung cho tạo và sửa kiểm nhận.

- **Vai trò:** dựng cặp dòng song song: `arrival.items[k]` (thực nhận) và `inspection.items[k]` (kết quả kiểm, `lineKind: 'INSPECTION'`).
- **Từ điển biến:**

| Tên biến | Kiểu | Vai trò |
|---|---|---|
| `row` | dòng input | Một lô của một dòng PO. |
| `source` | dòng PO | `po.items.id(row.poLineId)`. |
| `prior` | dòng kiểm cũ | Khi sửa, giữ `_id` dòng kiểm. |
| `oldArrival` | dòng hàng đến cũ | Giữ hệ số cũ, chặn đổi dòng PO. |
| `product`, `enteredUnit`, `carton` | | Đơn vị đếm: mặc định đơn vị gốc; nếu khác thì **phải là đơn vị thùng** (`Uom.isCarton`). |
| `item` | kết quả `makeItem` | Dòng đã quy đổi theo **quy đổi của lô**. |
| `arrived` | dòng `GoodsArrival` | `item` + `purchaseOrderItemId`, `packagingCondition`, `sources → PO`. |
| `arrivalItems[]`, `inspectionItems[]` | mảng | Gán đè vào `arrival.items`, `inspection.items`. |

- **Logic từng bước:**

  1. Hàng không đạt chỉ được **tạm giữ** (`CUSTODY`), không được nhận sở hữu:

  ```js
  if (row.qualityCode !== 'GOOD' && row.ownershipDecision !== 'CUSTODY')
    throw validationError('Hàng chưa đạt phải tạm giữ chờ trả nhà cung cấp');
  ...
  if (!row.lotId) throw validationError("Kiểm nhận cần lô thực nhận");
  ```

  2. Bãi tiếp nhận (nếu chọn sớm) chỉ cho dòng `ACCEPT` và phải là vị trí `RECEIVING` cùng kho:

  ```js
  if (row.receivingLocationId) {
    if (row.ownershipDecision !== 'ACCEPT') throw validationError('Chỉ chọn bãi tiếp nhận cho hàng được nhận mua');
    await locationAt(row.receivingLocationId, po.header.warehouseId, ['RECEIVING'], session);
  }
  ```

  3. Thủ kho đếm theo thứ họ cầm được — thùng nguyên hoặc đơn vị gốc, **không** đếm theo m²; riêng dòng **Hàng lẻ** (`packagingCondition === 'LOOSE'`) bắt buộc nhập bằng đơn vị gốc (cấm chọn đơn vị thùng `isCarton`), kiểm ngay trong vòng lặp và kiểm lại ở cuối bằng `assertLooseBaseUnits(inspectionItems, session)`:

  ```js
  const enteredUnit = row.enteredUnit ?? product?.baseUnit;
  const carton = enteredUnit !== product?.baseUnit;
  if (!product || (carton && !(await Uom.exists({ code: enteredUnit, isCarton: true }).session(session))))
    throw validationError("Kiểm hàng đếm theo thùng hoặc đơn vị gốc");
  if (carton && row.packagingCondition === "LOOSE")
    throw validationError("Hàng lẻ phải nhập theo đơn vị gốc dùng để đếm hàng rời, ví dụ Viên");
  if (carton && !exact(row.enteredQty).isInteger())
    throw validationError("Số thùng phải là số nguyên; phần lẻ nhập ở dòng riêng theo đơn vị gốc");
  ```

  4. Quy đổi bằng `makeItem(..., { previous: oldArrival, includeLotLabel: true, allowInactiveUom: true, allowInactiveProduct: true })`; dòng khai "nguyên thùng" (`SEALED`) phải chia hết số viên/thùng của lô; ngày đến (theo giờ Việt Nam, so theo ngày lịch) không trước ngày sản xuất của lô.

  ```js
  if (row.packagingCondition === "SEALED" && !exact(item.qtyBase).mod(String(item.packagingSnapshot.baseUnitsPerPackage)).isZero())
    throw validationError("Dòng nguyên thùng phải đủ số viên theo quy cách lô; phần lẻ ghi dòng riêng là hàng lẻ");
  ```

  5. Dòng kiểm sao từ dòng hàng đến, thêm `details`:

  ```js
  details: { inspectedSourceLineId: arrived._id, receivingLocationId: row.receivingLocationId,
    qualityCode: row.qualityCode, ownershipDecision: row.ownershipDecision,
    inspectedBy: actor._id, inspectedAt: new Date(), packagingCondition: row.packagingCondition },
  ```

  *Lưu ý:* ở bước này **chưa kiểm** tổng lượng có vượt PO không — một phiếu nháp không giữ chỗ. Kiểm vượt nằm ở bước xác nhận.

### Hàm: `locationAt(id, warehouseId, kinds, session)`

[stock.js:36](../../../src/shared/utils/stock.js#L36) — `WarehouseLocation.findOne({ _id, warehouseId, isActive: true })` và `locationType` phải nằm trong `kinds`; sai ⇒ "Vị trí không thuộc kho hoặc sai loại".

## 2.8. Bước 6b — Sửa kiểm nhận: `updateInspection(user, id, input)`

[goods-inspection.service.js:237](../../../src/modules/goods-inspections/goods-inspection.service.js#L237)

- `inspectionSource()` ([goods-inspection.service.js:40](../../../src/modules/goods-inspections/goods-inspection.service.js#L40)) đọc kiểm nhận + hàng đến. Cả hai phải `DRAFT`. PO phải còn mở, đúng `expectedPoVersion`. Gọi lại `prepare()` (thay toàn bộ dòng), cập nhật header hàng đến, `saveVersion` cả hai.

## 2.9. Bước 7 — Xác nhận kiểm nhận: `confirmInspection(user, id, input)`

[goods-inspection.service.js:277](../../../src/modules/goods-inspections/goods-inspection.service.js#L277). Route `POST /api/goods-inspections/:id/confirm`, quyền `goods_receipt_inspection:update` (`checkPermission` ở route, kiểm lại trong `command()`).

- **Vai trò nghiệp vụ:** chốt kết quả kiểm; tách hàng được nhận mua và hàng giữ hộ thành hai chứng từ riêng.
- **Từ điển biến:**

| Tên biến | Kiểu | Vai trò |
|---|---|---|
| `input.destinations[]` | `{ inspectionItemId, locationId }` | Vị trí RECEIVING cho **mỗi** dòng `ACCEPT`. |
| `input.expectedPoVersion` | int | Khóa PO. |
| `quantities` | kết quả `purchaseOrderQuantities` | Hạn mức nhận của từng dòng PO. |
| `free` | `Map<poLineId, Decimal>` | Bắt đầu = `acceptanceHeadroomQtyBase`, trừ dần theo từng dòng `ACCEPT`. |
| `accepted` | dòng kiểm | `ownershipDecision === 'ACCEPT'`. |
| `receipt` | `PurchaseReceipt` \| null | `PNM-...` `DRAFT` nếu có dòng `ACCEPT`. |
| `held` | dòng kiểm | `ownershipDecision === 'CUSTODY'`. |
| `custody` | `CustodyReceipt` | `PNGH-...` với `ownerType: 'SUPPLIER'`. |
| `refs[]` | | `resultRefs` trả về mã phiếu nhập và/hoặc phiếu giữ hộ. |

- **Logic:**

  1. Điều kiện đầu vào:

  ```js
  if (inspection.workflowStatus !== "DRAFT" || !inspection.items.length) throw validationError("Chỉ xác nhận hồ sơ nháp có dòng hàng");
  if (inspection.items.some(row => row.details.qualityCode !== 'GOOD' && row.details.ownershipDecision !== 'CUSTODY'))
    throw validationError('Hàng chưa đạt phải tạm giữ chờ trả nhà cung cấp');
  await assertLooseBaseUnits(inspection.items, session);
  ...
  if (accepted.some((row) => row.details.qualityCode !== "GOOD")) throw validationError("Chỉ GOOD được nhận sở hữu");
  if (destinations.length !== accepted.length || new Set(destinations.map((row) => row.inspectionItemId)).size !== accepted.length)
    throw validationError("Chọn vị trí nhập cho từng phần nhận sở hữu");
  ```

  Mỗi vị trí trong `destinations` được kiểm bằng `locationAt(..., ['RECEIVING'])` (đúng kho, đang hoạt động) và ghi lại vào `item.details.receivingLocationId` của dòng kiểm.

  2. Chống nhận vượt PO — trừ dần hạn mức theo dòng PO:

  ```js
  const left = free.get(String(poItem._id)).minus(String(item.qtyBase));
  if (left.lt(0)) throw validationError("Tổng nhận vượt phần PO còn được nhận");
  free.set(String(poItem._id), left);
  ```

  *Tại sao:* một dòng PO có thể về thành nhiều lô ⇒ nhiều dòng kiểm cùng trỏ một dòng PO; hạn mức đã trừ phiếu nháp khác (`acceptanceHeadroomQtyBase`) nên hai xe hàng kiểm song song không vượt được.

  3. Tạo dòng phiếu nhập, giữ đủ liên kết ngược:

  ```js
  receipt.items.push(copyItem(item, item.qtyBase, {
    lineNo: i + 1, lineKind: "STANDARD", purchaseOrderItemId: poItem._id, arrivalItemId: source._id,
    inspectionId: inspection._id, inspectionResultId: item._id, destinationLocationId: destination.locationId,
    sources: [sourceLink(inspection, item, item.qtyBase)],
  }));
  ```

  4. Hàng giữ hộ thành chứng từ riêng, **không** cộng vào tồn của cửa hàng:

  ```js
  const custody = await newDocument(CustodyReceipt, "CRCV", actor, { warehouseId: po.header.warehouseId, ownerType: "SUPPLIER", ownerId: po.header.supplierId });
  ```

  5. Chốt trạng thái và "chạm" PO:

  ```js
  inspection.workflowStatus = "CONFIRMED";
  arrival.workflowStatus = "RECORDED";
  await saveVersion(arrival, arrival.version, session);
  await saveVersion(po, po.version, session);
  ```

  *Tại sao:* tăng version PO để mọi thao tác song song khác trên cùng PO (xác nhận kiểm khác, đóng PO) phải tải lại — hạn mức nhận vừa thay đổi.

- Dòng `REJECT` (hàng `GOOD` bị từ chối tại cửa) **không** đi vào phiếu nhập hay giữ hộ; chỉ còn lại trên phiếu kiểm như bằng chứng.

- Trước khi ghi tồn, có thể đổi bãi tiếp nhận bằng `PATCH /goods-receipts/purchase/:id/destinations` → `changeDestinations()` ([purchase-receipt.service.js:141](../../../src/modules/goods-receipts/purchase-receipt.service.js#L141)), chỉ khi phiếu nhập còn `DRAFT`.

---

## 2.10. Bước 8 — Ghi tồn phiếu nhập mua: `postReceipt(user, id, input)`

[purchase-receipt.service.js:30](../../../src/modules/goods-receipts/purchase-receipt.service.js#L30). Route `POST /api/goods-receipts/purchase/:id/post`, quyền `goods_receipt_inspection:post` (`checkPermission` ở route, kiểm lại trong `command()`).

- **Vai trò nghiệp vụ:** thời điểm **hàng chính thức thành tồn kho của cửa hàng** (tại bãi tiếp nhận).
- **Từ điển biến:**

| Tên biến | Kiểu | Vai trò |
|---|---|---|
| `input.expectedVersion` / `expectedPoVersion` | int | Khóa phiếu nhập và PO. |
| `input.packaging[]` | `{ lineId, portions: [{ packagingState, sealedPackCount?, quantityBase, measuredVolumeMm3?, packagingSnapshot? }] }` | Khai kiện thủ công (tùy chọn). Không khai ⇒ hệ thống tự tách theo quy cách lô. |
| `receipt` | `PurchaseReceipt` | Phiếu `DRAFT`. |
| `quantities` | | Kiểm không phiếu nháp nào làm PO âm hạn mức. |
| `locations` | ObjectId[] | Các vị trí đích, để khóa và kiểm sức chứa. |
| `posting` | `StockTransaction` | Bút toán sổ cái `operation: 'PURCHASE_RECEIPT'`. |
| `inspection`, `source` | | Dòng kiểm gốc của từng dòng phiếu nhập. |
| `target` | `InventoryBalance` | Balance tại (vị trí đích, lô, `GOOD`, `STORE`). |
| `portions` | mảng kiện | Từ `intakePortions`. |
| `remaining` | | Lượng PO còn lại sau khi ghi, quyết định trạng thái PO. |
| Trả về | `{ document, versionBefore, stockTransactionId }` | `stockTransactionId` vào `operation_records` và `audit_logs`. |

- **Tương tác DB:** `Warehouse` (khóa `stockOperationVersion`), `WarehouseLocation` (khóa + kiểm), `StocktakeLocationLock`, `GoodsInspection`, `StockHoldingPoint` (find/create), `InventoryBalance` (find/create/update có version), `ProductBatch`, `Product`, `StockTransaction.save`, `saveVersion(GR)`, `saveVersion(PO)`.
- **Logic:**

  1. Kiểm phiếu, PO, hạn mức, kiện:

  ```js
  if (receipt.workflowStatus !== "DRAFT" || !receipt.items.length) throw validationError("Phiếu không còn nháp hoặc không có lượng nhập");
  const po = await activePo(actor, receipt.header.purchaseOrderId, input.expectedPoVersion, session);
  const quantities = await purchaseOrderQuantities(po, session);
  if (quantities.some((row) => exact(row.acceptanceHeadroomQtyBase).lt(0))) throw validationError("Các phiếu nhập vượt hạn mức PO");
  checkPackagingLines(receipt, input.packaging);
  ```

  2. Khóa kho, khóa vị trí và mở bút toán:

  ```js
  const locations = receipt.items.map((row) => row.destinationLocationId);
  await guardLocations(locations, session);
  const posting = beginStock(receipt, actor, "PURCHASE_RECEIPT", input);
  ```

  3. Với từng dòng: đối chiếu lại dòng kiểm gốc (đúng lô, sản phẩm, lượng, `GOOD` + `ACCEPT`), kiểm vị trí, lấy balance, tính kiện, cộng tồn:

  ```js
  if (!source || source.details.qualityCode !== "GOOD" || source.details.ownershipDecision !== "ACCEPT" ||
      !same(source.lotId, item.lotId) || !same(source.productId, item.productId) || !exact(source.qtyBase).eq(String(item.qtyBase)))
    throw validationError("Nguồn nhận sở hữu không hợp lệ");
  ...
  const target = await balanceAt({ type: "LOCATION", locationId: item.destinationLocationId },
    { batchId: item.lotId, ownerType: "STORE", ownerId: null }, source.details.qualityCode, session);
  const portions = await intakePortions(item, source.details.packagingCondition,
    input.packaging?.find((row) => same(row.lineId, item._id))?.portions, session);
  await receiveStock(target, item, portions, posting, actor, session, source.details.packagingCondition);
  ```

  Trước `balanceAt`, vị trí đích của dòng được kiểm lại bằng `locationAt(item.destinationLocationId, ..., ['RECEIVING'])`.

  *Tại sao:* phiếu nhập nháp có thể bị sửa vị trí; phiếu kiểm là nguồn sự thật về lượng và chất lượng, nên đối chiếu lại tại thời điểm ghi tồn. Dòng có `custodyBalanceId` (hàng giữ hộ được chuyển thành mua) đi nhánh `postOwnedCustody` (giải thích ở 2B.8.5).

  4. Kiểm sức chứa, lưu sổ cái, cập nhật phiếu và PO:

  ```js
  await verifyCapacity(locations, session);
  await posting.save({ session });
  receipt.workflowStatus = "POSTED";
  receipt.stockTransactionId = posting._id;
  receipt.postedBy = actor._id; receipt.postedAt = new Date(); receipt.header.receivedAt = new Date();
  ...
  const remaining = await purchaseOrderQuantities(po, session);
  if (remaining.every((row) => exact(row.outstandingQtyBase).isZero())) {
    // Fully settled with a short-closed line: CLOSED, not COMPLETED (user decision 23/11/2026).
    const shortClosed = remaining.some((row) => exact(row.cancelledQtyBase).gt(0));
    po.workflowStatus = shortClosed ? "CLOSED" : "COMPLETED";
    if (shortClosed) po.header.closedAt = new Date();
  } else po.workflowStatus = "PARTIAL";
  await saveVersion(po, po.version, session);
  ```

  *Tại sao `CLOSED`:* PO có dòng đã chốt thiếu không phải "giao đủ". Khi phần nhận dở cuối cùng về hết, PO kết thúc ở `CLOSED` giống trường hợp chốt thiếu cuối cùng (2B.3.3). PO `CLOSED` chỉ quay lại nhận hàng qua lệnh mở lại (2B.3.4).

### Hàm: `guardLocations(ids, session)` và `guardWarehouses(ids, session)`

[stock.js:18](../../../src/shared/utils/stock.js#L18), [stock.js:12](../../../src/shared/utils/stock.js#L12)

```js
// guardWarehouses: khóa từng kho theo thứ tự id
const warehouse = await Warehouse.findOneAndUpdate({ _id: warehouseId, isActive: true }, { $inc: { stockOperationVersion: 1 } }, { session, returnDocument: 'after', timestamps: false });
if (!warehouse) throw validationError('Kho đã ngừng hoạt động');

// guardLocations: trước tiên khóa kho của các vị trí, rồi khóa từng vị trí
const scoped = await WarehouseLocation.find({ _id: { $in: ids.filter(Boolean) } }).select('warehouseId').session(session);
await guardWarehouses(scoped.map(location => location.warehouseId), session);
for (const locationId of [...new Set(ids.filter(Boolean).map(String))].sort()) {
  const location = await WarehouseLocation.findOneAndUpdate({ _id: locationId, isActive: true }, { $inc: { operationVersion: 1 } }, { session, returnDocument: 'after' });
  if (!location || !await Warehouse.exists({ _id: location.warehouseId, isActive: true }).session(session)) throw validationError('Kho hoặc vị trí đã ngừng hoạt động');
  if (await StocktakeLocationLock.exists({ locationId, status: 'LOCKED' }).session(session)) throw validationError('Vị trí đang khóa kiểm kê');
}
```

*Tại sao:* `$inc operationVersion` biến vị trí thành "khóa": hai giao dịch cùng ghi tồn vào một vị trí sẽ xung đột ghi, một bên chạy lại và thấy tồn mới (quan trọng cho kiểm sức chứa). Sắp xếp id để mọi giao dịch khóa cùng thứ tự. Vị trí đang kiểm kê thì không được động vào. Khóa thêm `Warehouse.stockOperationVersion` làm **mọi lệnh ghi tồn trong cùng một kho chạy tuần tự** với nhau và với lệnh khởi tạo tồn đầu kỳ, kể cả khi chúng chạm các vị trí khác nhau (comment trong code: "Initialization and ordinary stock commands serialize on the same warehouse").

### Hàm: `beginStock(document, user, operation, input)`

[stock.js:131](../../../src/shared/utils/stock.js#L131)

```js
const requestHash = hash({ document: String(document._id), operation, input });
return new StockTransaction({ sourceType: document.constructor.collection.name, sourceId: document._id,
  operation, eventKey: String(document.version), requestKey: hash({ user: String(user._id), document: String(document._id), operation, key: input.operationKey ?? input.idempotencyKey }),
  requestHash, performedBy: user._id, occurredAt: new Date(), recordedAt: new Date(), movements: [] });
```

*Tại sao:* unique `(sourceId, operation, eventKey)` với `eventKey = version` đảm bảo một version của chứng từ chỉ ghi sổ một lần; unique `requestKey` chặn cùng thao tác ghi hai lần.

### Hàm: `balanceAt(pointFields, source, qualityStatus, session)`

[stock.js:51](../../../src/shared/utils/stock.js#L51)

```js
let point = await StockHoldingPoint.findOne(pointFields).session(session);
if (!point) point = await new StockHoldingPoint(pointFields).save({ session });
const fields = { holdingPointId: point._id, batchId: source.batchId, qualityStatus, ownerType: source.ownerType, ownerId: source.ownerId ?? null };
return await InventoryBalance.findOne(fields).session(session) ??
  await new InventoryBalance({ ...fields, quantityBase: '0', version: 0, packagingPortions: [] }).save({ session });
```

*Tại sao:* tồn được lưu theo khóa **(vị trí, lô, chất lượng, chủ hàng)**; balance chỉ được tạo lần đầu khi có hàng vào. Cùng lô vào cùng vị trí từ hai phiếu nhập khác nhau sẽ dồn vào **một** balance. Đây cũng chính là số dư mà Bước 9 (Chuyển vị trí) chọn làm nguồn.

### Hàm: `intakePortions(item, condition, portions, session)`

[intake-packaging.js:6](../../../src/shared/utils/intake-packaging.js#L6) (cùng `checkPackagingLines` ở [dòng 40](../../../src/shared/utils/intake-packaging.js#L40), dùng chung cho cả phiếu nhập mua, giữ hộ và nhập khác)

- **Vai trò:** kiểm phần khai kiện thủ công (nếu có) khớp quy cách lô và khớp tình trạng bao bì đã kiểm.
- **Logic:** không khai kiện mà dòng không phải `SEALED` ⇒ trả `undefined` (để `receiveStock` tự tách). Dòng `SEALED` không khai ⇒ lượng phải chia hết `piecesPerCarton`. Có khai:

  ```js
  if (portion.measuredVolumeMm3 != null || exact(portion.extraOccupiedVolumeMm3 ?? "0").gt(0))
    throw validationError("Thùng nguyên tính thể tích theo kích thước lô, không khai thể tích");
  try { assertBatchPackaging(batch, portion.packagingSnapshot); } catch { throw validationError("Quy cách thùng khác quy cách lô"); }
  if (!portion.sealedPackCount || !exact(portion.quantityBase).eq(perCarton.mul(portion.sealedPackCount)))
    throw validationError("Số viên thùng nguyên khác quy cách lô");
  ...
  if (condition === "SEALED" && opened) throw validationError("Dòng kiểm nguyên thùng chỉ khai thùng nguyên");
  if (condition && condition !== "SEALED" && !opened) throw validationError("Dòng kiểm không nguyên thùng phải có phần hàng mở/lẻ");
  ```

### Hàm: `receiveStock(balance, item, portions, posting, user, session, condition)`

[stock.js:276](../../../src/shared/utils/stock.js#L276)

- **Vai trò:** cộng tồn vào balance, gắn kiện, ghi movement.
- **Từ điển biến:** `batch`, `product`, `amount` (= `item.qtyBase`), `packaging` (kiện cuối cùng), `cartonDims`, `hasCartonSize`, `perCarton`, `fullCartons`, `looseQty`, `received` (kiện có `_id` mới, `createdBy`, thể tích ước tính), `before`.
- **Logic:**

  1. Kiểm lô `VERIFIED`, sản phẩm khớp và còn hoạt động, số nguyên nếu `wholeBaseUnits`. Tham số cuối `{ allowInactiveProduct }` bỏ điều kiện hoạt động; ghi nhập mua (`postReceipt`) và ghi giữ hộ NCC (`postCustodyReceipt`) bật nó. Tồn đầu kỳ, trả hàng, kiểm kê và nhập khác vẫn chặn. **Còn tồn:** hàng đã nhập của sản phẩm đã tắt chưa cất được bằng BF03 (`relocationItems`), do người phụ trách location-movements xử lý.
  2. Không có kiện khai tay ⇒ tự tách theo tình trạng bao bì:

  ```js
  if (condition === 'LOOSE' || ['OPENED', 'TORN', 'UNKNOWN'].includes(condition)) {
    packaging = [{ packagingState: condition === 'LOOSE' ? 'LOOSE' : 'OPEN', quantityBase: amount.toFixed(), packagingSnapshot }];
  } else {
    const fullCartons = amount.dividedToIntegerBy(perCarton);
    const looseQty = amount.mod(perCarton);
    if (fullCartons.gt(0)) packaging.push({ packagingState: 'SEALED', sealedPackCount: fullCartons.toNumber(), quantityBase: fullCartons.mul(perCarton).toFixed(), packagingSnapshot });
    if (looseQty.gt(0)) packaging.push({ packagingState: 'LOOSE', quantityBase: looseQty.toFixed(), packagingSnapshot });
  }
  ```

  *Tại sao:* sức chứa ô kệ tính theo **thể tích**; thùng nguyên tính theo kích thước thùng của lô. Kiện `LOOSE`/`OPEN` không khai thể tích được gán `measuredVolumeMm3 = estimateVolume(...)` ([stock.js:264](../../../src/shared/utils/stock.js#L264)): kiện mở theo số thùng làm tròn lên × kích thước thùng, hàng rời theo số viên × kích thước sản phẩm; thiếu kích thước ⇒ lỗi "Thiếu kích thước lô/sản phẩm, cần nhập thể tích thực đo". Nhờ có thể tích này, dòng BF03 `LOOSE` sau đó tách được kiện rời (xem `splitPortions`).

  3. Tổng kiện phải bằng lượng nhập; cộng tồn có khóa version; ghi movement chỉ có đầu `to`:

  ```js
  balance.quantityBase = before.plus(amount).toFixed();
  balance.packagingPortions.push(...received);
  await saveBalance(balance, balance.version, session);
  posting.movements.push({ transactionId: posting._id, lineNo: posting.movements.length + 1,
    packagingPortionIds: received.map(row=>row._id), sourceLineId: item._id, toBalanceId: balance._id,
    quantityBase: amount.toFixed(), toBefore: before.toFixed(), toAfter: balance.quantityBase });
  ```

  `movements[].toBalanceId` của bút toán này là nguồn của `receivingBalanceId` mà chi tiết phiếu nhập trả về cho Bước 9. `packagingPortionIds` vẫn được ghi (cho biết kiện nào sinh ra từ dòng nào), nhưng lệnh chuyển vị trí hiện **không** dùng nó để giới hạn kiện.

### Hàm: `saveBalance(balance, beforeVersion, session)`

[stock.js:194](../../../src/shared/utils/stock.js#L194) — `updateOne({ _id, version: beforeVersion }, { $set: { quantityBase, packagingPortions }, $inc: { version: 1 } })`; không khớp ⇒ 409 "Tồn đã thay đổi".

### Hàm: `verifyCapacity(locationIds, session)`

[stock.js:248](../../../src/shared/utils/stock.js#L248) — nạp mọi điểm giữ hàng, balance, vị trí, kho, lô của các vị trí liên quan rồi gọi `checkBinCapacity` ([capacity.js](../../../src/models/capacity.js)): ô phải có kích thước, kho phải có `clearHeightMm`; mỗi kiện `SEALED` phải đúng quy cách lô và **thùng vừa ô** (`estimateCartonCapacity`); thể tích = thùng nguyên theo kích thước ngoài, kiện mở/lẻ theo `measuredVolumeMm3` hoặc (mới) `volumeUpperBoundMm3`; tổng không vượt dài × rộng × cao. Chạy **sau** khi cộng tồn (vẫn trong transaction) nên vượt sức chứa ⇒ toàn bộ giao dịch rollback.

---

## 2.11. Bước 9a — Mở form từ phiếu nhập: `enriched(user, document)`

[purchase-read.service.js:212](../../../src/modules/po-receiving/purchase-read.service.js#L212). Được gọi từ `GET /api/goods-receipts/purchase/:id` (`getDocument`).

- **Vai trò nghiệp vụ:** cho màn hình phiếu nhập biết hàng của từng dòng đang nằm ở **số dư nào** và người xem có được bấm **Chuyển vị trí** không. Thay cho `putawayContext` / `placementQuantities` cũ.
- **Từ điển biến:**

| Tên biến | Kiểu | Vai trò |
|---|---|---|
| `posted` | bool | Phiếu ở `POSTED`. |
| `value.reversed` | bool | Phiếu `REVERSED` hoặc bút toán nhập đã có bút toán đảo (`reversedTransactionId`). |
| `posting` | `StockTransaction` (lean) | Bút toán nhập, chỉ lấy `movements.sourceLineId`, `movements.toBalanceId`. |
| `item.receivingBalanceId` | string | Số dư (ở vị trí `RECEIVING`) mà dòng phiếu đã cộng vào. |
| `value.capabilities.relocate` | bool | Hiện nút Chuyển vị trí. |

- **Logic:**

  ```js
  if (kind === 'PURCHASE') {
    value.reversed = document.workflowStatus === 'REVERSED' ||
      Boolean(document.stockTransactionId && await StockTransaction.exists({ reversedTransactionId: document.stockTransactionId }));
    if (posted && !value.reversed && document.stockTransactionId) {
      const posting = await StockTransaction.findById(document.stockTransactionId).select('movements.sourceLineId movements.toBalanceId').lean();
      for (const item of value.items) {
        const movement = posting?.movements.find(move => move.toBalanceId && same(move.sourceLineId, item._id));
        if (movement) item.receivingBalanceId = String(movement.toBalanceId);
      }
    }
  }
  ...
  relocate: kind === 'PURCHASE' && posted && writeWarehouse && !value.reversed && hasPermission(user, 'stock_relocation:create'),
  ```

  *Tại sao:* sau khi gỡ lệnh cất mua, phiếu nhập chỉ cần "chỉ đường" sang BF03. Phiếu đã đảo thì không cho chuyển. Lưu ý `receivingBalanceId` là số dư **dùng chung** theo (vị trí, lô, chất lượng, chủ hàng) nên có thể chứa cả hàng của phiếu khác; FE phải tự kiểm số lượng muốn chuyển.

- **Dữ liệu dòng (từ 20/11/2026):** dòng đầu tiên của `enriched` gọi `enrichLineItems(value.items)` ([document-items.js:116](../../../src/shared/utils/document-items.js#L116)). Hàm gắn thêm vào mỗi dòng, chỉ khi dòng chưa có: `productSkuSnapshot`, `productNameSnapshot`, `productSpec` (`sku`, `name`, `manufacturerCode`, `material`, `surface`, `color`, kích thước, `description`, `baseUnit`), `lotLabelSnapshot`, `lotSpec` (`manufacturerLot`, `tone`, `calibre`, `piecesPerCarton`), `destinationLocationCode`, `destinationLocationName` (vị trí lấy từ `destinationLocationId` hoặc `details.receivingLocationId`). Hàm này thay `addLotLabels` cũ và cũng được dùng ở chi tiết/danh sách PO, `inspectionContext` và chi tiết chung `GET /api/goods-receipts/:id`. Chỉ đọc, không ghi DB.
- **Giá trên phiếu nhập mua.** [`getDocument`](../../../src/modules/po-receiving/purchase-read.service.js#L408-L425) thêm `header.purchaseOrderNo` khi tra được mã PO và `items[].poLineNote` cho dòng nhập khớp dòng PO. Owner và Kế toán còn nhận `unitPurchasePrice`, `poEnteredUnit` và `receivedLineAmount` nếu dòng PO có giá. `poEnteredUnit` lấy `priceUnit`, dự phòng bằng `enteredUnit` trên PO cũ. `receivedLineAmount` dùng `purchaseReceiptAmount` ở mục 2.5.
- **Các `capabilities` khác** mà màn hình kiểm nhận, phiếu nhập và giữ hộ dùng:

| Khả năng | Điều kiện |
|---|---|
| `edit` | Chứng từ `DRAFT` + quyền `:update` trong kho. |
| `confirm` | Kiểm nhận `DRAFT` + `:update`. |
| `correct` | Kiểm nhận `CONFIRMED`, chưa có bản thay thế (`value.replacedBy` rỗng) + `:update`. |
| `post` | `DRAFT` + `:post`; phiếu nhập từ giữ hộ (`custodyDecisionId`) cần thêm `purchase_custody:execute`; phiếu giữ hộ chỉ khi chủ hàng là NCC. |
| `cancel` | `DRAFT` + `:update`; phiếu giữ hộ chỉ khi chủ hàng là NCC. |
| `reversePreflight` | Phiếu nhập mua hoặc giữ hộ NCC `POSTED` + `:post` + `:reverse`. |
| `relocate` | Phiếu nhập mua `POSTED`, chưa đảo + `stock_relocation:create`. |
| `createSupplierReturn` | Phiếu giữ hộ NCC `POSTED` + `supplier_return:create`. |

  Chi tiết kiểm nhận còn trả `replacedBy` (`_id`, `documentNo`, `workflowStatus` của bản kiểm thay thế chưa hủy), `receipts` và `custodyReceipts` sinh từ phiếu kiểm.

## 2.12. Bước 9b — Dữ liệu cho form BF03: `locationMovementOptions(user, warehouseId)`

[location-movement.service.js:332](../../../src/modules/location-movements/location-movement.service.js#L332). Route `GET /api/location-movements/options`, quyền `stock_relocation:create`.

- **Vai trò:** trả mọi thứ form cần mà không ghi gì: danh sách kho người dùng được vào, các vị trí đang hoạt động, điểm giữ hàng, **số dư > 0**, lô, sản phẩm, đơn vị và quy đổi.
- **Tương tác DB (chỉ đọc, không session):**

  ```js
  const locations = await WarehouseLocation.find({ warehouseId, isActive: true }).select(optionFields.location).lean();
  const points = await StockHoldingPoint.find({ locationId: { $in: locations.map(row=>row._id) } }).select(optionFields.point).lean();
  const frozen = await stocktakeLockedLocations(locations.map(row => row._id));
  const frozenPoints = new Set(points.filter(row => frozen.has(String(row.locationId))).map(row => String(row._id)));
  const balances = (await InventoryBalance.find({ holdingPointId: { $in: points.map(row=>row._id) }, quantityBase: { $gt: 0 } })
    .select(optionFields.balance+' packagingPortions.sealedPackCount packagingPortions.quantityBase').lean()).filter(row => !frozenPoints.has(String(row.holdingPointId)));
  ```

  Không có `warehouseId` ⇒ chỉ trả `warehouses`. Có ⇒ `requireWarehouseAccess`. Các trường được chọn lọc (`optionFields`) khai trong [movement-read-fields.js](../../../src/shared/utils/movement-read-fields.js). Số dư trả về có `version` để client gửi lại làm `sourceBalanceVersion`, kèm `packagingPortions.packagingState/sealedPackCount/quantityBase` để form hiện "Thùng nguyên / Trong thùng mở / Hàng rời" và giới hạn riêng phần thùng nguyên, phần rời.


  Từ 22/11/2026, phiếu kiểm kê hiển thị tồn sổ. Lệnh kho vẫn kiểm tra khóa vị trí khi thao tác. Xem [vòng đời kiểm kê](../08_api/STOCKTAKE_LIFECYCLE.md).

  `stocktakeLockedLocations` ([stock.js:30](../../../src/shared/utils/stock.js#L30)) tìm vị trí có khóa kiểm kê `LOCKED`. API loại số dư tại các vị trí đó khỏi nguồn chuyển của mọi vai trò và vẫn trả vị trí kèm `lockedByStocktake` để form vô hiệu hóa lựa chọn.


## 2.13. Bước 9 — Lập lệnh chuyển vị trí: `createLocationMovement(user, input)`

[location-movement.service.js:234](../../../src/modules/location-movements/location-movement.service.js#L234). Route `POST /api/location-movements`: `checkPermission('stock_relocation:create')` + `validate(createSchema)` ([location-movement.validation.js:11](../../../src/modules/location-movements/location-movement.validation.js#L11)). Controller trả 201 lần đầu, 200 khi replay.

- **Vai trò nghiệp vụ:** lập kế hoạch đưa hàng từ bãi tiếp nhận lên kệ (hoặc giữa hai vị trí bất kỳ trong kho). Chưa di chuyển tồn.
- **Từ điển biến:**

| Tên biến | Kiểu | Vai trò |
|---|---|---|
| `input.idempotencyKey` | string ≤64, `[\w.-]` | Khóa chống tạo trùng (`command()` đọc `idempotencyKey` khi không có `operationKey`/`creationKey`). |
| `input.warehouseId` | ObjectId | Kho của lệnh. |
| `input.reason` | string 1–2000 | Lý do chuyển, lưu ở `header.reason`. |
| `input.lines[]` | 1–100 dòng `{ sourceBalanceId, sourceBalanceVersion, toLocationId, enteredUnit, enteredQty, packagingState? }` | Mỗi dòng: lấy từ số dư nào (đúng version đã xem), đến vị trí nào, bao nhiêu (số **nguyên** thùng hoặc viên). `packagingState` (`SEALED`/`LOOSE`, tùy chọn) chỉ định lấy từ thùng nguyên hay hàng rời. Zod cho mỗi cặp (nguồn, đích) tối đa một dòng mỗi loại; trùng loại, hoặc trộn dòng không có loại với dòng có loại, bị từ chối. |
| `document` | `TransferOrder` | `LCV-...`, `OPEN`, `version: 1`, `header: { warehouseId, taskKind: 'RELOCATE', assignedTo: actor, reason }`. |

- **Logic:**

  ```js
  requireWarehouseAccess(actor, input.warehouseId);
  const document = await new TransferOrder({ ...await nextDocumentFields(TransferOrder, 'TO', input.warehouseId, session), workflowStatus: 'OPEN', version: 1, createdBy: actor._id,
    header: { warehouseId: input.warehouseId, taskKind: 'RELOCATE', assignedTo: actor._id, reason: input.reason },
    items: await relocationItems(actor, input.warehouseId, input, session) }).save({ session });
  ```

  `authorizeReplay` là `task(id, …)` ([dòng 60](../../../src/modules/location-movements/location-movement.service.js#L60)): `scopedDocument` + lệnh phải có `taskKind: 'RELOCATE'`.

### Hàm: `relocationItems(user, warehouseId, input, session, excludeTaskId, previous = [])`

[location-movement.service.js:131](../../../src/modules/location-movements/location-movement.service.js#L131) — dùng chung cho tạo và sửa lệnh.

- **Từ điển biến:**

| Tên biến | Kiểu | Vai trò |
|---|---|---|
| `ctx` | `{ balance, point, batch, product, location }` | Bối cảnh số dư nguồn (`sourceContext`). |
| `old` | dòng lệnh cũ | Khi sửa: dòng cùng (nguồn, đích, `packagingState`) để giữ `_id` và hệ số quy đổi cũ. |
| `inPool` | function | Lọc kiện theo `line.packagingState`; dòng không có loại ⇒ mọi kiện. |
| `item` | kết quả `makeItem` | Dòng `lineKind: 'WAREHOUSE_TASK'`, quy đổi theo **lô** của số dư. |
| `packaging` | `Map<balanceId, kiện còn lại>` | Mô phỏng tách kiện qua nhiều dòng lấy cùng một số dư. |
| `totals` | `Map<balanceId, Decimal>` | Tổng lượng lấy từ mỗi số dư trong request. |
| `pending` | Decimal | Lượng các lệnh khác đang chờ trên số dư (`pendingTaskQuantity`, loại trừ chính lệnh khi sửa). |
| Trả về | mảng dòng | Mỗi dòng có `details: { sourceBalanceId, sourceBalanceVersion, fromLocationId, toLocationId, qualityCode, ownerType, ownerId, packagingState? }`. |

- **Logic từng bước:**

  1. Số dư nguồn phải ở một vị trí của đúng kho, sản phẩm còn hoạt động, lô `VERIFIED`, và **chưa bị ai đổi** kể từ lúc mở form:

  ```js
  const ctx = await sourceContext(line.sourceBalanceId, session);
  if (!ctx.location || !ctx.product.isActive || ctx.batch.identificationStatus !== 'VERIFIED' || !same(ctx.location.warehouseId, warehouseId)) throw validationError('Tồn nguồn không hợp lệ');
  if (ctx.balance.version !== line.sourceBalanceVersion) throw versionConflict('Tồn nguồn đã thay đổi', ctx.balance.version);
  ```

  2. Đích là vị trí đang hoạt động cùng kho thuộc **bất kỳ loại** nào trong năm loại, khác nguồn; lượng phải là số nguyên:

  ```js
  await locationAt(line.toLocationId, warehouseId, ['RECEIVING','STORAGE','STAGING','QUARANTINE','CUSTODY'], session);
  if (same(ctx.location._id, line.toLocationId)) throw validationError('Vị trí nguồn và đích trùng nhau');
  if (typeof line.enteredQty !== 'string' || !/^\d+$/.test(line.enteredQty)) throw validationError('Số thùng hoặc viên phải là số nguyên');
  ```

  3. Quy đổi bằng `makeItem` theo lô của số dư (đơn vị thùng ⇒ quy đổi theo lô), kết quả đơn vị gốc cũng phải nguyên:

  ```js
  const item = await makeItem({ ...line, productId: ctx.product._id, lotId: ctx.batch._id }, index + 1, session, { lineKind: 'WAREHOUSE_TASK', previous: old });
  if (!exact(item.qtyBase).isInteger()) throw validationError('Số thùng hoặc viên phải là số nguyên');
  ```

  4. Tách kiện thử trên các kiện của số dư (không giới hạn theo dòng phiếu nhập) thuộc đúng loại `packagingState` của dòng, rồi kiểm không vượt tồn còn lại sau các lệnh khác:

  ```js
  const portions = packaging.get(String(ctx.balance._id)) ?? ctx.balance.packagingPortions;
  const inPool = portion => !line.packagingState || portion.packagingState === line.packagingState;
  const split = splitPortions(portions.filter(inPool), item.qtyBase, user._id, { allowLooseSplit: line.packagingState === 'LOOSE' });
  const kept = new Map(split.kept.map(portion => [String(portion._id), portion]));
  packaging.set(String(ctx.balance._id), portions.flatMap(portion => inPool(portion) ? kept.has(String(portion._id)) ? [kept.get(String(portion._id))] : [] : [portion]));
  const total = (totals.get(String(ctx.balance._id)) ?? exact('0')).plus(item.qtyBase); totals.set(String(ctx.balance._id), total);
  const pending = await pendingTaskQuantity(ctx.balance._id, session, excludeTaskId);
  if (total.plus(pending).gt(String(ctx.balance.quantityBase))) throw validationError('Tồn nguồn đã được lập lệnh khác');
  ```

  *Tại sao:* `splitPortions` không bật `allowOpening` nên không bao giờ tự mở thùng — lỗi ngay lúc lập lệnh thay vì lúc xác nhận. Dòng `SEALED` chỉ lấy nguyên thùng. Dòng `LOOSE` bật `allowLooseSplit`, được tách một kiện `LOOSE` có thể tích đo hoặc cận trên thể tích đã biết; thiếu thể tích thì vẫn bị chặn. Dòng không có loại (lệnh cũ) giữ cách cũ: chỉ lấy trọn kiện hoặc số thùng nguyên. Map `packaging` giữ các kiện ngoài loại của dòng, nên dòng `SEALED` và dòng `LOOSE` cùng nguồn được mô phỏng nối tiếp đúng.

  5. Ghi ảnh số dư vào dòng, khóa kho + vị trí nguồn/đích:

  ```js
  result.push({ ...item, details: { sourceBalanceId: ctx.balance._id, sourceBalanceVersion: ctx.balance.version,
    fromLocationId: ctx.location._id, toLocationId: line.toLocationId, qualityCode: ctx.balance.qualityStatus,
    ownerType: ctx.balance.ownerType, ownerId: ctx.balance.ownerId, ...(line.packagingState && { packagingState: line.packagingState }) } });
  ...
  await guardLocations(result.flatMap(item => [item.details.fromLocationId, item.details.toLocationId]), session);
  ```

  *Tại sao:* lệnh `OPEN` có `sourceBalanceId` nên `pendingTaskQuantity`/`freeQuantity` tự trừ phần này khỏi tồn tự do; đơn bán hay lệnh khác không lấy chồng được.

### Hàm: `pendingTaskQuantity(balanceId, session, excludeTaskId)`

[stock.js:59](../../../src/shared/utils/stock.js#L59) — tổng `qtyBase − đã thực hiện` của mọi `TransferOrder` `OPEN/DRAFT/PARTIAL` có dòng lấy từ balance này (đã thực hiện = tổng movement của lệnh đó từ balance này).

### Hàm: `splitPortions(portions, quantity, actorId, { allowOpening = false, allowLooseSplit = false })`

[stock.js:140](../../../src/shared/utils/stock.js#L140)

- Chế độ mặc định (`allowOpening: false`, `allowLooseSplit: false`) — dùng ở lập và xác nhận dòng chuyển `SEALED` hoặc dòng không có loại:

  ```js
  if (remaining.gte(available)) { taken.push(portion); remaining = remaining.minus(available); continue; }
  if (portion.packagingState !== 'SEALED' || portion.measuredVolumeMm3 != null || ...)
    throw validationError('Phần hàng mở/lẻ cần được đo và tách quy cách trước khi chuyển một phần');
  const packs = remaining.div(String(portion.packagingSnapshot.baseUnitsPerPackage));
  if (!packs.isInteger()) throw validationError('Không tự mở thùng; chọn lượng nguyên thùng hoặc phần hàng lẻ đã đo');
  ```

  Lấy trọn kiện theo thứ tự; chỉ kiện `SEALED` được chia, và chỉ chia theo số thùng nguyên.

- Chế độ `allowLooseSplit: true` — dòng chuyển `LOOSE`: chỉ áp cho kiện `LOOSE`. Kiện bị tách thành hai mảnh `LOOSE` (phần lấy, phần giữ lại), cả hai mang `volumeUpperBoundMm3` = thể tích đo hoặc cận trên của kiện gốc (cộng `extraOccupiedVolumeMm3`), không chia tỷ lệ. Không có thể tích dương đã biết ⇒ lỗi "Thiếu kích thước hoặc giới hạn thể tích đã biết để mở/tách thùng". Cận trên giữ nguyên nên kiểm sức chứa có thể từ chối ô đích chật.
- Chế độ `allowOpening: true` (chỉ luồng **xuất** dùng): ưu tiên lấy kiện lẻ trước, cho phép **mở thùng**; phần thùng bị mở thành kiện `OPEN` với `volumeUpperBoundMm3` = thể tích thùng (cận trên) để `checkBinCapacity` vẫn tính được sức chứa. Luồng nhập/chuyển vị trí trong tài liệu này không bật chế độ này.

## 2.14. Bước 9c — Sửa / hủy lệnh: `editLocationMovement`, `cancelLocationMovement`

[location-movement.service.js:408](../../../src/modules/location-movements/location-movement.service.js#L408), [location-movement.service.js:439](../../../src/modules/location-movements/location-movement.service.js#L439). Route `PATCH /api/location-movements/:id` (mã lệnh `EDIT_RELOCATION`) và `POST /api/location-movements/:id/cancel` (`CANCEL_RELOCATION`). Cả hai dùng quyền `stock_relocation:create` và **chỉ người lập** được làm.

- **Vai trò nghiệp vụ:** điều chỉnh kế hoạch cất hàng trước khi bắt đầu chuyển (`OPEN`), hoặc dừng/hủy phần chưa chuyển khi đang chuyển dở (`PARTIAL`) — ví dụ khi số dư nguồn bị phiếu nhập mới làm tăng `version` (xem rủi ro 3.1 điểm 6) nên không xác nhận tiếp được.
- **Từ điển biến:**

| Tên biến | Kiểu | Vai trò |
|---|---|---|
| `input.expectedVersion` | int | Khóa lạc quan của lệnh `TransferOrder`. |
| `input.idempotencyKey` | string | Khóa chống gửi trùng. |
| `input.reason` | string | Lý do sửa (`header.reason`) hoặc lý do hủy (`cancelReason`). |
| `input.lines[]` | như 2.13 (chỉ `editLocationMovement`) | Danh sách dòng thay thế hoàn toàn `document.items`. |

- **Logic `editLocationMovement`:**

  ```js
  const document = await task(id, actor, session); checkVersion(document, input.expectedVersion);
  if (!same(document.createdBy, actor._id)) throw forbiddenError('Chỉ người lập được sửa lệnh');
  if (document.workflowStatus !== 'OPEN') throw validationError('Lệnh không còn mở');
  document.items = await relocationItems(actor, document.header.warehouseId, input, session, id, document.items);
  document.header.reason = input.reason;
  return { document: await saveVersion(document, input.expectedVersion, session), versionBefore: input.expectedVersion };
  ```

  *Tại sao:* chỉ cho sửa khi `OPEN` vì khi đã `PARTIAL` một phần lượng đã ghi sổ cái (`StockTransaction` trỏ `sourceLineId`); sửa dòng lúc đó sẽ làm lệch đối chiếu đã chuyển/còn lại. Truyền `excludeTaskId = id` để `pendingTaskQuantity` bỏ qua chính lệnh đang sửa (không tự trừ lượng của mình), và truyền `previous = document.items` để giữ nguyên `_id` dòng cũ khi cùng `(sourceBalanceId, toLocationId, packagingState)`.

- **Logic `cancelLocationMovement`:**

  ```js
  const document = await task(id, actor, session); checkVersion(document, input.expectedVersion);
  if (!same(document.createdBy, actor._id)) throw forbiddenError('Chỉ người lập được hủy lệnh');
  if (!['OPEN', 'PARTIAL'].includes(document.workflowStatus)) throw validationError('Lệnh không còn mở');
  await guardLocations(document.items.map(item => item.details.fromLocationId), session);
  document.workflowStatus = 'CANCELLED'; document.cancelReason = input.reason;
  document.cancelledBy = actor._id; document.cancelledAt = new Date();
  return { document: await saveVersion(document, input.expectedVersion, session), versionBefore: input.expectedVersion };
  ```

  *Tại sao khóa vị trí nguồn (`guardLocations`):* để lệnh hủy không chạy chồng với một lệnh xác nhận hoặc lệnh tạo mới đang đọc `pendingTaskQuantity` trên cùng vị trí. Lệnh chuyển sang `CANCELLED` ngay lập tức giải phóng phần lượng "đang chờ", nhưng **không đảo** phần đã chuyển trước đó khi lệnh ở trạng thái `PARTIAL`.
- **Ví dụ thực tế:** Thủ kho lập `LCV-...` chuyển **10 thùng** từ bãi `R-01` lên kệ `A-01-01` (`OPEN`). Lượt 1 xác nhận **6 thùng** ⇒ `LCV` sang `PARTIAL` (4 thùng còn lại đang giữ ở `pendingTaskQuantity`). Sau đó xe mới về nhập thêm hàng cùng lô vào `R-01`, làm `version` của số dư `R-01` tăng lên ⇒ xác nhận 4 thùng còn lại báo 409 *"Tồn đã thay đổi; hủy phần còn lại và lập lại lệnh"*. Thủ kho gọi `POST /location-movements/:id/cancel` ⇒ 6 thùng đã lên `A-01-01` vẫn giữ nguyên, 4 thùng ở `R-01` được giải phóng để lập lệnh mới. BF03 **không có API đảo (`reverse`)** sau khi đã `CONFIRMED`; muốn đưa hàng về lại bãi/ô cũ thì lập một lệnh `RELOCATE` ngược chiều.

## 2.15. Bước 10 — Xác nhận thực chuyển: `confirmLocationMovement(user, id, input)`

[location-movement.service.js:469](../../../src/modules/location-movements/location-movement.service.js#L469). Route `POST /api/location-movements/:id/confirm`, quyền `stock_relocation:confirm`.

- **Từ điển biến:**

| Tên biến | Kiểu | Vai trò |
|---|---|---|
| `input.expectedVersion` | int | Version lệnh. |
| `input.idempotencyKey` | string | Khóa chống xác nhận trùng. |
| `input.lines[]` | `{ lineId, actualQtyBase }` | Lượng **thực chuyển** (đơn vị gốc, số nguyên) từng dòng; có thể ít hơn kế hoạch. |
| `document` | `TransferOrder` | Lệnh `OPEN/PARTIAL`, `taskKind: 'RELOCATE'`. |
| `previous` | `StockTransaction[]` | Các bút toán `RELOCATE` trước đó của lệnh (khi đã xác nhận một phần). |
| `moved(item)` | function → Decimal | Đã chuyển của một dòng. |
| `selected[]` | `{ item, quantity }` | Dòng hợp lệ sẽ chuyển lần này. |
| `before` / `after` | `{ _id, version }[]` | Version các số dư nguồn trước/sau, để cập nhật `sourceBalanceVersion` cho lần xác nhận kế tiếp. |
| `posting` | `StockTransaction` | Bút toán `operation: 'RELOCATE'`, `sourceType: 'transfer_orders'`. |
| `destination` | `InventoryBalance` | Số dư ở vị trí đích (cùng lô, chất lượng, chủ hàng). |
| `complete` | bool | Mọi dòng đã chuyển đủ. |

- **Logic:**

  1. Chỉ người lập được xác nhận; lệnh còn mở; dòng không trùng; lượng > 0 và không vượt phần còn lại:

  ```js
  if (!same(document.createdBy,actor._id)) throw forbiddenError('Chỉ người lập được xác nhận lệnh');
  if (!['OPEN', 'PARTIAL'].includes(document.workflowStatus)) throw validationError('Lệnh không còn mở');
  ...
  if (!item || !/^\d{1,14}$/.test(actual.actualQtyBase) || !exact(actual.actualQtyBase).gt(0) || exact(actual.actualQtyBase).gt(exact(item.qtyBase).minus(moved(item))))
    throw validationError('Lượng thực chuyển phải lớn hơn 0 và không vượt phần còn lại');
  ```

  2. Số dư nguồn phải **đúng version đã chụp** trên dòng và vẫn khớp lô/chất lượng/chủ hàng; đích còn hoạt động trong kho:

  ```js
  if (ctx.balance.version !== item.details.sourceBalanceVersion) throw versionConflict('Tồn đã thay đổi; hủy phần còn lại và lập lại lệnh nếu đã chuyển một phần');
  if (!same(ctx.batch._id, item.lotId) || ctx.balance.qualityStatus !== item.details.qualityCode || ctx.balance.ownerType !== item.details.ownerType || ...) throw validationError('Tồn không khớp lệnh');
  await locationAt(item.details.toLocationId, document.header.warehouseId, null, session);
  ```

  *Tại sao:* lệnh đã giữ chỗ trên số dư; nếu số dư bị thay đổi bởi thao tác khác (nhập thêm, xuất, chuyển khác) thì kiện thực tế có thể khác kế hoạch, nên bắt người dùng lập lại.

  3. Khóa kho/vị trí, chuyển tồn từng dòng:

  ```js
  await guardLocations(locations, session);
  const posting = beginStock(document, actor, 'RELOCATE', input);
  for (const { item, quantity } of selected) {
    const ctx = await sourceContext(item.details.sourceBalanceId, session);
    const destination = await balanceAt({ type: 'LOCATION', locationId: item.details.toLocationId }, ctx.balance, ctx.balance.qualityStatus, session);
    await moveStock(ctx.balance._id, destination._id, quantity, item._id, posting, actor, session, { preserveReservations: true, excludeTaskId: id, packagingState: item.details.packagingState });
  }
  ```

  *Tại sao:* `excludeTaskId: id` loại lượng "chờ" của chính lệnh, nếu không `moveStock` sẽ tưởng tồn đã bị giữ hết. `preserveReservations: true` — hàng đã giữ cho đơn bán thì phần giữ đi theo hàng. Không truyền `portionIds`, nên kiện được lấy từ toàn bộ số dư; `packagingState` của dòng giới hạn kiện theo loại và kiểm lại trên tồn thực. Mỗi loại có `_id` dòng riêng nên lượng kế hoạch/đã chuyển/còn lại của thùng nguyên và hàng rời độc lập; xác nhận một phần có thể chuyển một hoặc cả hai loại.

  4. Kiểm sức chứa, lưu sổ cái, cập nhật version số dư trên dòng và trạng thái lệnh:

  ```js
  await verifyCapacity(locations, session); await posting.save({ session });
  ...
  if (old && old.version === item.details.sourceBalanceVersion) item.details.sourceBalanceVersion = after.find(b => same(b._id, old._id)).version;
  ...
  document.workflowStatus = complete ? 'CONFIRMED' : 'PARTIAL';
  if (complete) { document.header.confirmedBy = actor._id; document.header.confirmedAt = new Date(); }
  document.stockTransactionId = posting._id;
  ```

  *Tại sao:* chính lần xác nhận này làm version số dư nguồn tăng; cập nhật lại `sourceBalanceVersion` để lần xác nhận phần còn lại không tự báo xung đột. `stockTransactionId` trỏ bút toán **gần nhất**; chi tiết lệnh (`getLocationMovement`) đọc mọi bút toán theo `sourceId`.

### Hàm: `moveStock(sourceId, destinationId, quantity, itemId, stockTransaction, user, session, opts)`

[stock.js:200](../../../src/shared/utils/stock.js#L200)

- **Vai trò:** chuyển một lượng giữa hai balance **cùng lô, cùng chủ hàng**, kèm kiện và (tùy chọn) giữ hàng.
- **Từ điển biến:** `source`, `destination` (InventoryBalance), `amount`, `from`, `to` (số dư trước), `reservations`, `reserved`, `pending` (lệnh khác chưa có giữ hàng), `inPool` (lọc kiện theo `portionIds` và `packagingState`; chuyển vị trí không truyền `portionIds`, chỉ truyền `packagingState` của dòng nếu có), `allowOpening` (chỉ luồng xuất bật), `allowLooseSplit` (bật khi `packagingState === 'LOOSE'`), `split`, `kept`, `taken`, `movementId`.
- **Logic:**

  ```js
  if (!source || !destination || !same(source.batchId, destination.batchId) || source.ownerType !== destination.ownerType || ...)
    throw validationError('Không đổi lô hoặc chủ hàng khi chuyển tồn');
  if (!amount.gt(0) || amount.gt(from)) throw validationError('Không đủ tồn nguồn');
  ...
  if (amount.plus(pending).plus(preserveReservations ? '0' : reserved).plus(await heldQuantity(sourceId, session)).gt(from))
    throw validationError('Lượng chuyển thuộc phần hàng đang bị chặn');
  if (amount.plus(pending).plus(preserveReservations ? '0' : reserved).gt(from))
    throw validationError('Tồn đã được giữ hoặc lập lệnh khác');
  ...
  const inPool = row => (portionIds === undefined || portionIds.some(id => same(id, row._id))) && (!packagingState || row.packagingState === packagingState);
  const split = splitPortions(source.packagingPortions.filter(inPool), amount, user._id, { allowOpening, allowLooseSplit: packagingState === 'LOOSE' });
  ...
  retainPortions(source, kept);
  destination.packagingPortions.push(...taken);
  source.quantityBase = from.minus(amount).toFixed(); destination.quantityBase = to.plus(amount).toFixed();
  ...
  await saveBalance(source, source.version, session);
  await saveBalance(destination, destination.version, session);
  stockTransaction.movements.push({ _id: movementId, ..., sourceLineId: itemId, fromBalanceId: sourceId, toBalanceId: destinationId,
    quantityBase: amount.toFixed(), fromBefore: from.toFixed(), fromAfter: source.quantityBase, toBefore: to.toFixed(), toAfter: destination.quantityBase });
  ```

  Khi `preserveReservations`, phần giữ hàng vượt quá lượng tự do được "dời" sang balance đích: tăng `movedQty` của giữ hàng cũ, tạo `StockReservation` mới ở đích có `previousReservationId`. Schema `stock_movements` có rule `before ± quantity = after`, nên sổ cái luôn tự cân.

  `retainPortions(balance, kept)` ([stock.js:185](../../../src/shared/utils/stock.js#L185)) là phần tách riêng từ `moveStock`: xóa kiện đã lấy khỏi số dư nguồn, cập nhật kiện còn lại tại chỗ (giữ nguyên subdocument để không ghi lại `createdAt`), và nay chép thêm `packagingState`, `measuredVolumeMm3`, `volumeUpperBoundMm3`, `extraOccupiedVolumeMm3` — cần cho trường hợp thùng bị mở ở luồng xuất.

## 2.16. Dữ liệu biến đổi qua toàn quy trình — ví dụ số

Giả sử gạch `G60` có đơn vị gốc là viên và đã khai báo quy đổi cấp sản phẩm 4 viên/thùng. Lô thực nhận `L01` cũng có 4 viên/thùng.

| Bước | Collection | Dữ liệu chính sau bước |
|---|---|---|
| Lập RR | `replenishment_requests` | `items[0] = { enteredUnit: 'Thùng', enteredQty: '10', baseUnitsPerUnit: '4', qtyBase: '40', details.availableQtySnapshot: '12' }`, `DRAFT`, v1 |
| Gửi | `replenishment_requests` | `SUBMITTED`, v2, `submissions[0].documentVersion = 2` |
| Duyệt giảm | `approval_history` + RR | Owner gửi `approvedQtyBase: '32'` và lý do giảm. Lượng 32 viên tương đương 8 thùng nguyên. RR sang `APPROVED`, v3, `approvedRevision = 2`. |
| Lập + phát hành PO | `purchase_orders` | `items[0] = { enteredUnit: 'Thùng', enteredQty: '8', qtyBase: '32', requestItemId: RR.items[0]._id }`, `OPEN`. |
| Kiểm nhận | `goods_arrivals`, `goods_inspections` | Dòng 1: lô `L01`, 7 thùng = 28 viên, `GOOD/ACCEPT/SEALED`; dòng 2: 3 viên, `GOOD/ACCEPT/LOOSE` |
| Xác nhận kiểm | `goods_receipts` | GR `DRAFT` hai dòng (28 + 3), `destinationLocationId = R-01` (RECEIVING). Headroom PO = 32 − 31 = 1 |
| Ghi tồn | `inventory_balances`, `stock_transactions` | Balance (R-01, L01, GOOD, STORE): `quantityBase` 0 → 31, kiện `[SEALED×7=28, LOOSE 3]`; 2 movement `to`. PO `PARTIAL` (còn 1) |
| Mở form | (đọc) | Chi tiết PNM trả `items[*].receivingBalanceId` = id balance (R-01, L01, GOOD, STORE), `capabilities.relocate = true` |
| Lập lệnh chuyển | `transfer_orders` | TO `RELOCATE` `OPEN`, `sourceBalanceVersion` = version balance R-01. Dòng 1 (`packagingState: 'SEALED'`): 28 viên = 7 thùng → ô `A-01-01`; dòng 2 (`packagingState: 'LOOSE'`): 3 viên → ô `A-01-02`. Chưa đổi tồn; 31 viên ở R-01 bị tính "đang chờ" |
| Xác nhận chuyển | `inventory_balances`, `stock_transactions` | Bút toán `RELOCATE` 2 movement: R-01 31 → 0; A-01-01 +28 (kiện SEALED×7); A-01-02 +3 (kiện LOOSE). TO `CONFIRMED` |

Sau bước cuối, 31 viên mới được `availableStock()` của RR tính là "tồn khả dụng" (vì nằm ở `STORAGE`, `isPickable`).

---

# Phần 2B — Luồng phụ và luồng liên quan

Phần 2B mô tả các nhánh của luồng RR → PO → kiểm nhận → phiếu nhập → chuyển vị trí. Các lệnh nghiệp vụ dùng `command() → transaction()` như mục 2.0. Tải tệp tạm đi qua `uploadEvidence` ở mục 2B.7. Các truy vấn đánh giá và gợi ý RR đọc trong transaction ở mục 2B.2.3 và 2B.2.3b. [Bản đồ nhánh](#bản-đồ-nhánh-luồng-phụ-gắn-vào-luồng-chính-ở-đâu), [router gốc](../../../src/routes.js).

## 2B.1. Bản đồ API đầy đủ

### Ma trận trạng thái và điều kiện Sửa / Hủy / Đóng–Mở lại / Đảo

Lệnh sửa hoặc chuyển trạng thái gửi `expectedVersion` của chứng từ, kèm `expectedPoVersion` khi schema yêu cầu kiểm PO nguồn. Lệnh tạo RR, PO và kiểm nhận dùng `creationKey`. Tạo kiểm nhận kiểm riêng `expectedPoVersion` của PO nguồn. BF03 dùng `idempotencyKey`, còn các lệnh cập nhật RR, PO và kiểm nhận dùng `operationKey`. [Schema RR](../../../src/modules/replenishments/replenishment.validation.js#L164), [schema PO](../../../src/modules/purchase-orders/purchase-order.validation.js#L121), [schema kiểm nhận](../../../src/modules/goods-inspections/goods-inspection.validation.js#L41-L63), [schema BF03](../../../src/modules/location-movements/location-movement.validation.js#L11).

| Loại phiếu | Trạng thái (`workflowStatus`) | Sửa (Update) & điều kiện | Hủy (Cancel) & điều kiện | Đóng / Mở lại (Close / Reopen) & điều kiện | Đảo (Reverse) & điều kiện |
|---|---|---|---|---|---|
| **RR (`YCBS`)** | `DRAFT` → `SUBMITTED` → `APPROVED` → `CLOSED` \| `REJECTED`; `CANCELLED` | `PUT /:id` (**2.2**): quyền `:update`, chỉ **người lập**, `DRAFT`, chưa có PO giữ `replenishmentRequestId`, không đổi kho. | `POST /:id/cancel` (**2B.2.5**): chưa có PO, bắt buộc lý do. `DRAFT`/`SUBMITTED` ⇒ chỉ **người lập** (`:update`); `APPROVED` ⇒ chỉ **Owner** (`:approve`). `CLOSED`/`REJECTED`/`CANCELLED` không hủy lại. | **Đóng một chiều:** `POST /:id/close` (**2B.2.7**): Owner (`:approve`) hoặc Kế toán (`purchase_order:create` + `replenishment_request:read` trong kho), `APPROVED`, không còn PO `DRAFT`, bắt buộc lý do ⇒ `CLOSED` (khóa lập thêm PO, giữ các PO đã phát hành). | Không có (chưa ghi tồn). |
| **PO (`ĐMH`)** | `DRAFT` → `OPEN` → `PARTIAL` → `COMPLETED` \| `CLOSED`; `CANCELLED` | `PUT /:id` (**2B.3.1**): `:update`, `DRAFT`, không đổi RR nguồn, gửi `priceUnit`, giữ trần `groupWithinApproved` trên nhóm PO của dòng RR. `POST /:id/expected-on` (**2B.3.2**): `:update`, `OPEN`/`PARTIAL`, ngày mới ≥ hôm nay, bắt buộc lý do. | `POST /:id/cancel` (**2B.3.5**): `:update`, `DRAFT`/`OPEN`, chưa chốt thiếu dòng nào, **chưa từng có** `GoodsArrival` hoặc `PurchaseReceipt` liên kết (kể cả phiếu đã `CANCELLED`/`REVERSED`). Gỡ `replenishmentRequestId` để giải phóng hạn mức dòng RR cho PO khác. | **Chốt thiếu / Đóng:** `POST /:id/close-remainder` (**2B.3.3**): `:update`, `OPEN`/`PARTIAL`, không còn `GoodsInspection` `DRAFT`, lượng chốt ≤ `outstanding − openDraftCommitment`, nguyên nếu `wholeBaseUnits`; hết lượng phải giao ⇒ `CLOSED`. **Mở lại:** `POST /:id/reopen` (**2B.3.4**): `:update`, `CLOSED` và còn `outstandingQtyBase > 0` (sau đảo `PNM`) ⇒ về `PARTIAL`/`OPEN`, giữ nguyên phần đã chốt thiếu. | Không có (chưa ghi tồn; đảo `PNM` tự lùi PO `COMPLETED` về `PARTIAL`/`OPEN`, giữ nguyên PO `CLOSED`). |
| **Hàng đến (`HĐK`)** | `DRAFT` → `RECORDED`; `CANCELLED` | Không có route riêng; sửa kèm `PUT /goods-inspections/:id` khi cả hai `DRAFT` (**2.8**). | Tự hủy kèm `POST /goods-inspections/:id/cancel` khi `DRAFT` (**2B.4.3**). | Đóng sang `RECORDED` khi xác nhận `PKN` (**2.9**). | Không có; sửa kiểm đã xác nhận tạo cặp `HĐK`/`PKN` thay thế (**2B.5**). |
| **Kiểm nhận (`PKN`)** | `DRAFT` → `CONFIRMED`; `CANCELLED` | `PUT /:id` (**2.8**): `:update`, cả `PKN` và `HĐK` đều `DRAFT`, PO `OPEN`/`PARTIAL` đúng `expectedPoVersion`, `LOOSE` phải dùng đơn vị gốc. **Sửa sau xác nhận:** `POST /:id/corrections` (**2B.5**): `:update`, `CONFIRMED`, PO `OPEN`/`PARTIAL`, không còn blocker (`PNM`/`PNGH` chưa `CANCELLED`/`REVERSED`, bản thay thế chưa hủy, `SupplierReturn` khác `CANCELLED`/`DRAFT`). | `POST /:id/cancel` (**2B.4.3**): `:update`, `DRAFT`, bắt buộc lý do; tự hủy `HĐK` đi kèm. | Xác nhận sang `CONFIRMED` ở `POST /:id/confirm` (**2.9**). | Không có (chưa ghi tồn). |
| **Phiếu nhập mua (`PNM`)** | `DRAFT` → `POSTED` → `REVERSED`; `CANCELLED` | `PATCH /:id/destinations` (**2B.4.4**): `:update`, chỉ đổi bãi `RECEIVING` khi `DRAFT`, bắt buộc lý do (không sửa dòng/lượng). | `POST /:id/cancel` (**2B.4.3**): `:update`, `DRAFT`, đúng `expectedPoVersion`, bắt buộc lý do; trả hạn mức PO (không hủy `PKN` nguồn). | Ghi tồn sang `POSTED` ở `POST /:id/post` (**2.10**). | `POST /:id/reverse` + `reversal-preflight` (**2B.6**): `:reverse` + `:post`, `POSTED`, giao dịch gốc chưa đảo, đúng `expectedPoVersion`, kiện gốc còn nguyên & ≤ `freeQuantity`, không có `TO` mở / lượt đếm kiểm kê sau nhập / `DefectReport` hold `ACTIVE` / chứng từ phụ thuộc hiệu lực. Sinh `PĐN` ở `POSTED`. |
| **Phiếu giữ hộ (`PNGH`)** | `DRAFT` → `POSTED` → `REVERSED`; `CANCELLED` | Không sửa trực tiếp; có tái kiểm `POST /:id/reinspections` khi `POSTED` (bắt buộc bằng chứng, **2B.8.2**). | `POST /:id/cancel` (**2B.4.3**): `:update`, `DRAFT`, chủ hàng `SUPPLIER`, bắt buộc lý do. | Ghi tồn sang `POSTED` ở `POST /:id/post` (**2B.8.1**). | `POST /:id/reverse` + `reversal-preflight` (**2B.6**, **2B.8.7**): điều kiện như `PNM` nhưng chủ hàng `SUPPLIER`, không đụng PO, và kiểm chứng từ phụ thuộc **trước** (phải hủy/đảo `PNM` sinh từ giữ hộ trước). |
| **Trả giữ hộ (`PXGH`)** | `DRAFT` → `POSTED` *(nhánh `/custody-releases`)* | **Chưa có** trong `/api/custody-releases`. *(Nhánh `SupplierReturn` dùng `posting-draft` ở `return-workflows`.)* | **Chưa có** trong `/api/custody-releases` (**2B.8.7**). *(Nhánh `SupplierReturn` dùng `posting-draft/cancel`.)* | Ghi tồn sang `POSTED` ở `POST /:id/post` (**2B.8.6**). | **Chưa có** trong `/api/custody-releases` (**2B.8.7**). *(Nhánh `SupplierReturn` có đảo ở `return-workflows`.)* |
| **Phiếu đảo (`PĐN`)** | `POSTED` (tạo thẳng, bất biến) | Không có. | Không có. | Không có. | Không có. |
| **Chuyển vị trí (`LCV`)** | `OPEN` → `PARTIAL` → `CONFIRMED`; `CANCELLED` | `PATCH /:id` (**2.14**): `stock_relocation:create`, chỉ **người lập**, chỉ khi `OPEN`, đúng `sourceBalanceVersion`, bắt buộc lý do. | `POST /:id/cancel` (**2.14**): `stock_relocation:create`, chỉ **người lập**, `OPEN`/`PARTIAL`, bắt buộc lý do; giải phóng phần còn lại, không đảo phần đã chuyển. | Xác nhận từng phần (`PARTIAL`) / đủ (`CONFIRMED`) ở `POST /:id/confirm` (**2.15**), chỉ **người lập** (`stock_relocation:confirm`). | Không có (lập lệnh `RELOCATE` ngược chiều). |

Cột "Mục" trỏ tới phần giải thích. Quyền ghi "trong `command()`" nghĩa là route không có `checkPermission`; quyền được kiểm khi lệnh chạy, sau khi nạp lại người dùng từ DB. Từ 25/11/2026, mọi route PO, kiểm nhận, phiếu nhập mua, giữ hộ, phiếu đảo và hàng đợi nhận hàng có `checkPermission` với đúng quyền ghi trong bảng (route cần hai quyền gắn hai middleware), rồi service hoặc `command()` kiểm lại cùng quyền. Thiếu quyền ⇒ 403 trước khi Zod chạy, nên request vừa thiếu quyền vừa sai payload nhận 403, không nhận 400. Chỉ các route bằng chứng và hai route đọc chung `GET /api/goods-receipts`, `GET /api/goods-receipts/:id` còn kiểm quyền hoàn toàn trong service. Lý do một số route kiểm quyền trong service xem [2.0, mục Kiểm quyền](#kiểm-quyền-middleware-checkpermission-và-hàm-requirepermission-trong-service).

### RR — `/api/replenishments` ([replenishment.routes.js](../../../src/modules/replenishments/replenishment.routes.js))

| Method & path | Hàm | Quyền | Mục |
|---|---|---|---|
| `GET /options?mode=CREATE\|FILTER&requestId?&includePriceUnits=true?` | `getReplenishmentOptions` | `replenishment_request:create` / `:read` / `:update` (khi có `requestId`) | 2B.2.1 |
| `GET /options/lots` | `getReplenishmentLotOptions` | `:create` hoặc `:update` | 2B.2.1 |
| `GET /options/sources?type=` | `getReplenishmentSourceOptions` | `:create`/`:update` + `sales_order:read` hoặc `stocktake:read` | 2B.2.2 |
| `POST /evaluate` | `evaluateReplenishment` | `:create` hoặc `:read` | 2B.2.3 |
| `POST /suggestions` | `suggestReplenishment` | `:create` hoặc `:read` | 2B.2.3b |
| `GET /` | `listReplenishments` | `replenishment_request:read` | 2B.2.4 |
| `GET /:id` | `getReplenishment` | `:read` | 2B.2.4 |
| `GET /:id/submissions`, `GET /:id/submissions/:version` | `listReplenishmentSubmissions`, `getReplenishmentSubmission` | `:read` | 2B.2.4 |
| `POST /` | `createReplenishment` | `:create` | 2.1 |
| `PUT /:id` | `updateReplenishment` | `:update` | 2.2 |
| `POST /:id/submit` | `submitReplenishment` | `:update` | 2.3 |
| `POST /:id/review` | `reviewReplenishment` (`APPROVE` hoặc `REJECT`) | `:approve` | 2.4, 2B.2.6 |
| `POST /:id/cancel` | `cancelReplenishment` | trong `command()`: Owner `:approve`, người khác `:update` | 2B.2.5 |
| `POST /:id/close` | `closeReplenishment` | trong `command()`: `replenishment_request:approve`, hoặc `purchase_order:create` (+ `:read`) | 2B.2.7 |

### PO — `/api/purchase-orders` ([purchase-order.routes.js](../../../src/modules/purchase-orders/purchase-order.routes.js), `purchaseReceivingRouter` trong [po-receiving.routes.js](../../../src/modules/po-receiving/po-receiving.routes.js), `purchaseOrderInspectionRouter` trong [goods-inspection.routes.js](../../../src/modules/goods-inspections/goods-inspection.routes.js))

| Method & path | Hàm | Quyền (route + service/`command()`) | Mục |
|---|---|---|---|
| `GET /` | `listPurchaseOrders` | `purchase_order:read` | 2B.3.6 |
| `GET /supplier-options` | `listPurchaseOrderSupplierOptions` | `purchase_order:read` | 2B.3.6 |
| `GET /:id` | `getPurchaseOrder` | `purchase_order:read` | 2B.3.6 |
| `POST /` | `createPurchaseOrder` | `purchase_order:create` | 2.5 |
| `PUT /:id` | `updatePurchaseOrder` | `purchase_order:update` | 2B.3.1 |
| `POST /:id/confirm` | `confirmPurchaseOrder` | `:update` | 2.6 |
| `POST /:id/expected-on` | `rescheduleExpectedOn` | `:update` | 2B.3.2 |
| `POST /:id/close-remainder` | `closeRemainder` | `:update` | 2B.3.3 |
| `POST /:id/reopen` | `reopenPurchaseOrder` | `:update` | 2B.3.4 |
| `POST /:id/cancel` | `cancelPurchaseOrder` | `:update` | 2B.3.5 |
| `GET /:id/inspection-context` | `inspectionContext` (`purchaseOrderInspectionRouter`) | `goods_receipt_inspection:read` | 2B.4.1 |
| `POST /:id/inspections` | `createInspection` (`purchaseOrderInspectionRouter`) | `goods_receipt_inspection:create` | 2.7 |
| `GET /:id/receiving-summary` | `receivingSummary` (`purchaseReceivingRouter`) | `purchase_order:read` | 2B.4.5 |
| `GET /:id/receiving-trips` | `receivingTrips` (`purchaseReceivingRouter`) | `goods_receipt_inspection:read` | 2B.4.5 |
| `GET /:id/receiving-operations/:key` | `receivingOperation` (`purchaseReceivingRouter`) | `goods_receipt_inspection:read` | 2B.4.2 |

### Kiểm nhận — `/api/goods-inspections` (`inspectionRouter` trong [goods-inspection.routes.js](../../../src/modules/goods-inspections/goods-inspection.routes.js))

| Method & path | Hàm | Quyền (route + service/`command()`) | Mục |
|---|---|---|---|
| `GET /`, `GET /:id` | `listDocuments('INSPECTION')`, `getDocument` | `goods_receipt_inspection:read` | 2B.4.5 |
| `GET /:id/history` | `receivingHistory` | `:read` | 2B.4.5 |
| `PUT /:id` | `updateInspection` | `:update` | 2.8 |
| `POST /:id/confirm` | `confirmInspection` | `:update` | 2.9 |
| `POST /:id/cancel` | `cancelDraft(..., 'INSPECTION')` | `:update` | 2B.4.3 |
| `GET /:id/correction-preflight` | `correctionPreflight` | `:update` | 2B.5 |
| `POST /:id/corrections` | `replaceInspection` | `:update` | 2B.5 |

### Phiếu nhập mua — `/api/goods-receipts/purchase` (`receiptRouter` trong [purchase-receipt.routes.js](../../../src/modules/goods-receipts/purchase-receipt.routes.js), gắn qua [goods-receipt.routes.js](../../../src/modules/goods-receipts/goods-receipt.routes.js))

| Method & path | Hàm | Quyền (route + service/`command()`) | Mục |
|---|---|---|---|
| `GET /`, `GET /:id` | `listDocuments('GR_PURCHASE')`, `getDocument` | `goods_receipt_inspection:read` | 2B.4.5, 2.11 |
| `POST /:id/post` | `postReceipt` | `:post` (thêm `purchase_custody:execute` trong service nếu nhập từ hàng giữ hộ) | 2.10 |
| `POST /:id/cancel` | `cancelDraft(..., 'GR_PURCHASE')` | `:update` | 2B.4.3 |
| `PATCH /:id/destinations` | `changeDestinations` | `:update` | 2B.4.4 |
| `GET /:id/reversal-preflight` | `reversalPreflight` | `:reverse` + `:post` | 2B.6 |
| `POST /:id/reverse` | `reverseReceipt` | `:reverse` + `:post` | 2B.6 |

`GET /api/goods-receipts` và `GET /api/goods-receipts/:id` là danh sách chung mọi loại phiếu nhập (mua, khách trả, giao thất bại, điều chuyển, nhập khác); phiếu mua xuất hiện ở đây với `kind=PURCHASE` và lọc được theo `purchaseOrderId`.

### Chuyển vị trí BF03 — `/api/location-movements` ([location-movement.routes.js](../../../src/modules/location-movements/location-movement.routes.js))

| Method & path | Hàm | Quyền (route) | Mục |
|---|---|---|---|
| `GET /options?warehouseId=` | `locationMovementOptions` | `stock_relocation:create` | 2.12 |
| `POST /` | `createLocationMovement` | `stock_relocation:create` | 2.13 |
| `PATCH /:id` | `editLocationMovement` | `stock_relocation:create` | 2.14 |
| `POST /:id/cancel` | `cancelLocationMovement` | `stock_relocation:create` | 2.14 |
| `POST /:id/confirm` | `confirmLocationMovement` | `stock_relocation:confirm` | 2.15 |
| `GET /`, `GET /:id` | `listLocationMovements`, `getLocationMovement` | `stock_relocation:read` | 2B.9 |

### Các router khác của mua hàng

Từ 25/11/2026 các router này được tách về đúng module theo loại chứng từ:
- `queueRouter`, `purchaseDocumentRouter`: [po-receiving.routes.js](../../../src/modules/po-receiving/po-receiving.routes.js)
- `reversalRouter`: [stock-reversal.routes.js](../../../src/modules/stock-reversals/stock-reversal.routes.js)
- `custodyRouter`, `custodyReleaseRouter`: [custody.routes.js](../../../src/modules/custody/custody.routes.js)

Dòng "theo loại chứng từ" là route **không** có `checkPermission`; quyền chọn trong `parent()` của `purchase-evidence.service.js` (2B.7).

| Method & path | Hàm | Quyền | Mục |
|---|---|---|---|
| `GET /api/purchase-receiving/queue?stage=DRAFT_INSPECTION\|AWAITING_POST\|CORRECTION` | `receivingQueue` | `goods_receipt_inspection:read` | 2B.4.5 |
| `GET /api/purchase-documents/:id/history` | `receivingHistory` | `goods_receipt_inspection:read` | 2B.4.5 |
| `GET /api/purchase-documents/:id/evidence` | `listEvidence` | theo loại chứng từ | 2B.7 |
| `POST /api/purchase-documents/:id/evidence/uploads` | `uploadEvidence` | theo loại chứng từ | 2B.7 |
| `POST /api/purchase-documents/:id/evidence/attach` | `attachEvidence` | theo loại chứng từ | 2B.7 |
| `GET /api/purchase-documents/:id/evidence/:evidenceId/download` | `downloadEvidence` | theo loại chứng từ | 2B.7 |
| `GET /api/stock-reversals/:id` | `getReversal` | `goods_receipt_inspection:read` | 2B.6 |
| `GET /api/custody-receipts`, `GET /:id` | `listDocuments('CUSTODY_RECEIPT')`, `getDocument` | `goods_receipt_inspection:read` | 2B.8 |
| `POST /api/custody-receipts/:id/post` | `postCustodyReceipt` | `goods_receipt_inspection:post` | 2B.8.1 |
| `POST /api/custody-receipts/:id/cancel` | `cancelDraft(..., 'CUSTODY_RECEIPT')` | `goods_receipt_inspection:update` | 2B.4.3 |
| `GET /api/custody-receipts/:id/reversal-preflight` | `reversalPreflight` | `:reverse` + `:post` | 2B.6 |
| `POST /api/custody-receipts/:id/reverse` | `reverseReceipt` | `:reverse` + `:post` | 2B.6 |
| `POST /api/custody-receipts/:id/reinspections` | `reinspectCustody` | `goods_receipt_inspection:update` | 2B.8.2 |
| `POST /api/custody-receipts/:id/resolution-decisions` | `decideCustody` | `purchase_custody:decide` | 2B.8.3 |
| `POST /api/custody-receipts/:id/purchase-receipts` | `createCustodyResolution(..., 'ACCEPT')` | `purchase_custody:execute` | 2B.8.4 |
| `POST /api/custody-receipts/:id/releases` | `createCustodyResolution(..., 'RETURN')` | `purchase_custody:execute` | 2B.8.4 |
| `GET /api/custody-releases/:id` | `getDocument('CUSTODY_RELEASE')` | `goods_receipt_inspection:read` | 2B.8 |
| `POST /api/custody-releases/:id/post` | `postCustodyRelease` | `purchase_custody:execute` | 2B.8.6 |

### Hàm dùng chung của các luồng phụ mua hàng

- **`findPurchase(id, user, session, { kind, readOnly })`** ([purchase-core.js:49](../../../src/shared/utils/purchase-core.js#L49)): tìm theo `_id` (mã phiếu) hoặc `documentNo` trong model của `kind` (`PO`, `INSPECTION`, `GR_PURCHASE`, `CUSTODY_RECEIPT`, `CUSTODY_RELEASE`, `TO`, `OTHER`); không truyền `kind` thì thử lần lượt mọi model. Kiểm kho của chứng từ, trừ Kế toán ở chế độ `readOnly`. Lệnh ghi của Kế toán (sửa, chốt thiếu, mở lại PO) vẫn cần kho được gán.
- **`purchaseOrderRef(id)`** ([purchase-core.js:44](../../../src/shared/utils/purchase-core.js#L44), thêm 25/11/2026): đổi tham số lọc `purchaseOrderId` (mã phiếu hoặc `documentNo`) thành `_id` thật của PO để so với `header.purchaseOrderId` đã lưu. Không thấy PO thì trả nguyên giá trị (danh sách rỗng). Hàm **không** kiểm phạm vi kho; bộ lọc kho của danh sách vẫn áp dụng sau đó.

  ```js
  const purchaseIdFilter = id => (/^[a-f\d]{24}$/i.test(id) ? { $or: [{ _id: id }, { documentNo: id }] } : { documentNo: id });
  export async function purchaseOrderRef(id) {
    const po = await PurchaseOrder.findOne(purchaseIdFilter(id)).select('_id').lean();
    return po?._id ?? id;
  }
  ```

  Dùng ở `listDocuments` (kiểm nhận, phiếu nhập mua, giữ hộ, hàng đợi) và danh sách gộp `GET /api/goods-receipts?purchaseOrderId=`.
- **`replayPurchase`** ([purchase-core.js:77](../../../src/shared/utils/purchase-core.js#L77)) là `authorizeReplay` của gần như mọi lệnh mua hàng: đọc lại chứng từ đích bằng `findPurchase` để kiểm phạm vi trước khi trả biên nhận cũ.
- **`evidenceFor(user, document, ids, session, required)`** ([purchase-core.js:63](../../../src/shared/utils/purchase-core.js#L63)): danh sách id bằng chứng không trùng; mỗi id phải là `Attachment` `ATTACHED` của **chính** chứng từ đó. `required = true` thì danh sách không được rỗng ("Thiếu bằng chứng").

## 2B.2. Luồng phụ của RR

### 2B.2.1. Dữ liệu form RR & form PO: `getReplenishmentOptions`, `getReplenishmentLotOptions`, `requireEditableRequest`

[replenishment.commands.js:345](../../../src/modules/replenishments/replenishment.commands.js#L345), [:431](../../../src/modules/replenishments/replenishment.commands.js#L439), [:334](../../../src/modules/replenishments/replenishment.commands.js#L335). Chỉ đọc, không transaction.

- **Vai trò nghiệp vụ:** đổ dữ liệu cho form lập/sửa RR và form lập/sửa PO: kho được vào, sản phẩm đang hoạt động, đơn vị dùng được cho từng sản phẩm kèm hệ số, danh sách đơn vị tính giá (khi `includePriceUnits=true`), và lô `VERIFIED` (phân trang).
- **Từ điển biến:**

| Tên biến | Kiểu | Vai trò |
|---|---|---|
| `mode` | `'CREATE' \| 'FILTER'` | Chọn quyền `:create` (form lập) hay `:read` (bộ lọc danh sách / form PO). |
| `requestId` | mã RR? | Có ⇒ đang sửa (chỉ hợp lệ khi `mode=CREATE`): đòi `:update` và gọi `requireEditableRequest`. |
| `includePriceUnits` | `'true'`? | Từ 30/11/2026 (chỉ hợp lệ khi `mode=FILTER`): trả thêm `products[].priceUnits` và `products[].defaultPriceUnit` cho form tạo/sửa PO. |
| `scope` | filter | Owner thấy mọi kho; vai trò khác chỉ `user.warehouseIds`. |
| `conversions` | aggregate | Quy đổi có `validFrom ≤ now` cho từng cặp (sản phẩm, đơn vị): đơn vị thùng ưu tiên **cấp lô** mới nhất rồi mới đến cấp sản phẩm (30/11/2026); đơn vị khác ưu tiên **cấp sản phẩm** (`productBatchId: null`) rồi mới đến cấp lô (`validFrom` giảm dần, trùng mốc thì `_id` giảm dần). Khi `includePriceUnits=true`, giữ thêm `fromLot` để phần tính giá chỉ đọc conversion cấp sản phẩm (`!fromLot`). |
| `unitsByProduct` | `Map` | Mỗi sản phẩm: đơn vị gốc (`basePerUnit: '1'`) đứng đầu, sau đó các đơn vị có quy đổi. |
| `priceUnits` / `defaultPriceUnit` | mảng / string\|null | Khi `includePriceUnits=true`: mỗi sản phẩm có `priceUnits: [{ code, name, priceUnitsPerBase }]` (gồm đơn vị gốc và các đơn vị diện tích không phải thùng qua `purchasePriceFactorFor`) và `defaultPriceUnit` (ưu tiên đơn vị diện tích đầu tiên nếu có, không thì đơn vị gốc, rỗng thì `null`). |
| Trả về | object | `{ warehouses, products: [{ ..., units, priceUnits?, defaultPriceUnit? }], sources: [] }`; lô trả `{ items: [{ id, manufacturerLot, piecesPerCarton }], total, page, limit }`. |

- **Logic:**

  ```js
  if (requestId) await requireEditableRequest(user, requestId);
  ...
  { $match: { productId: {...}, uomId: {...}, validFrom: { $lte: new Date() } } },
  { $addFields: { fromLot: { $gt: ["$productBatchId", null] } } },
  { $addFields: { fallback: { $ne: ["$fromLot", { $in: ["$uomId", cartonUomIds] }] } } },
  { $sort: { productId: -1, uomId: -1, fallback: 1, validFrom: -1, _id: -1 } },
  { $group: { _id: { productId: "$productId", uomId: "$uomId" }, basePerUnit: { $first: "$basePerUnit" } } },
  ```

  `requireEditableRequest` = `readRequest` + người gọi là người lập + RR `DRAFT` + chưa có PO giữ `replenishmentRequestId`. Lô chỉ lấy `identificationStatus: 'VERIFIED'`, sắp theo `manufacturerLot`.

  *Tại sao:* form chỉ gợi ý; lệnh ghi (`makeItem`, `resolveConversion`, `resolvePurchaseConversion`) vẫn tự tính lại hệ số theo đúng thứ tự ưu tiên trên. Chọn lô trên form RR là tùy chọn kể cả với đơn vị thùng (quyết định 29/11/2026); nếu đã chọn lô thì ưu tiên hệ số của lô, thiếu mới rơi về cấp sản phẩm và vẫn kiểm khớp `piecesPerCarton`.

### 2B.2.2. Chứng từ nguồn: `getReplenishmentSourceOptions(user, query)`

[replenishment.sources.js:121](../../../src/modules/replenishments/replenishment.sources.js#L121). Chỉ đọc.

- **Vai trò nghiệp vụ:** cho người lập chọn chứng từ làm căn cứ cho dòng RR có nguồn `SALES_SHORTAGE` hoặc `STOCKTAKE_LOW_STOCK`.
- **Từ điển biến:** `query.type` (`stocktakes` hoặc mặc định đơn bán), `query.warehouseId`, phân trang. Kết quả mỗi dòng mang `version` của chứng từ.
- **Logic:**
  1. `type=stocktakes` (`stocktakeOptions`, [dòng 62](../../../src/modules/replenishments/replenishment.sources.js#L62)): đợt kiểm kê `COMPLETED/CLOSED` trong kho được vào; danh sách sản phẩm lấy từ dòng kiểm kê và `StocktakeSnapshot` (`snapshotProductsLookup`). Cần `stocktake:read`.
  2. Loại khác (`salesOrderOptions`, [dòng 12](../../../src/modules/replenishments/replenishment.sources.js#L12)): đơn bán chưa `CANCELLED/REJECTED/COMPLETED`; Sales chỉ thấy đơn mình lập. Cần `sales_order:read`.

  *Tại sao mang `version`:* client gửi lại `source.version`. Khi gửi duyệt (`strictSourceVersion`), `resolveSource` so version này với chứng từ hiện tại, nên người lập không gửi duyệt dựa trên một đơn bán hay đợt kiểm kê đã đổi.

### 2B.2.3. Xem trước đánh giá: `evaluateReplenishment(user, input)`

[replenishment.commands.js:255](../../../src/modules/replenishments/replenishment.commands.js#L255). Route `POST /api/replenishments/evaluate`.

- **Vai trò nghiệp vụ:** cho FE hiện cảnh báo `OPEN_REQUEST`, `INCOMING_PO`, `STOCK_SUFFICIENT` trước khi người lập bấm lưu.
- **Biến:** `input.requestId` (có ⇒ quyền `:read` và phải đọc được RR đó), `input.warehouseId`, `input.lines[]` như khi lập.
- **Logic:**

  ```js
  return transaction(async (session) => {
    if (input.requestId) await readRequest(input.requestId, user, session);
    return evaluateLines(user, input, session, { permission: input.requestId ? "replenishment_request:read" : "replenishment_request:create" });
  });
  ```

  *Tại sao có transaction dù không ghi:* `evaluateLines` đọc nhiều collection (RR, PO, phiếu nhập, tồn, giữ hàng). Snapshot read concern của transaction cho một ảnh nhất quán. Không có `command()`, nên không có biên nhận, audit hay `operationKey`.

### 2B.2.3b. Gợi ý số lượng lazy: `suggestReplenishment` và `suggestLines`

[replenishment.commands.js:271](../../../src/modules/replenishments/replenishment.commands.js#L271), [replenishment.evaluation.js:604](../../../src/modules/replenishments/replenishment.evaluation.js#L604). Route `POST /api/replenishments/suggestions` (`validate(suggestReplenishmentSchema)`). Chỉ đọc trong `transaction()`, không ghi DB và không dùng `command()`. Thêm ngày 29/11/2026 ([REPLENISHMENT_COVERAGE](../08_api/REPLENISHMENT_COVERAGE.md#gợi-ý-số-lượng-lazy-29112026)).

- **Vai trò nghiệp vụ:** tính sẵn số lượng đề xuất theo đơn vị gốc ngay khi người dùng thêm dòng, đổi nguồn chứng từ hoặc đổi kho trên form RR — tách khỏi `POST /evaluate` để không làm đổi hợp đồng cảnh báo lúc bấm lưu/gửi.
- **Quyền và đầu vào:** có `requestId` ⇒ `replenishment_request:read` (kèm `readRequest` và kiểm phạm vi phiếu đang sửa); không có ⇒ `replenishment_request:create`. Kiểm `requireWarehouseAccess` và kho `isActive`. Body chỉ cần `{ warehouseId, requestId?, lines: [{ productId, source? }] }` (1–100 dòng).
- **Logic hai nhánh và 4 trạng thái dòng (`status`):**
  1. Sản phẩm không tồn tại hoặc ngừng hoạt động ⇒ `status: 'PRODUCT_INACTIVE'`, `suggestedQtyBase: null` (không làm lỗi các dòng khác).
  2. `source.triggerType === 'SALES_SHORTAGE'` (`basis: 'SALES_SHORTAGE'`): lần từ `SalesOrder` hoặc `WarehouseIssueRequest` về dòng đơn bán, kiểm `canReadRelated`, trạng thái khác `CANCELLED`/`REJECTED`/`COMPLETED` và khớp sản phẩm; nếu không đạt ⇒ `status: 'SOURCE_UNAVAILABLE'`. Nếu đạt ⇒ gọi `lineProgress(so, null, session)` (cache theo `so._id` trong cùng request) và trả `suggestedQtyBase = progressRow.shortageQtyBase`, `availableQtyBase = progressRow.availableQtyBase`, `status: 'OK'`.
  3. Các trường hợp còn lại (`MANUAL_OTHER`, `STOCK_THRESHOLD`, `STOCKTAKE_LOW_STOCK`, hoặc bỏ `source` — `basis: 'MIN_STOCK'`): gom truy vấn tồn bằng một lượt `availableStocks(minStockPairs, session)` tại `warehouseId`. Nếu sản phẩm chưa có định mức `minimumQty > 0` tại kho ⇒ `status: 'NO_THRESHOLD'`, `suggestedQtyBase: null`. Nếu có ⇒ `suggestedQtyBase = max(0, minimumQty − availableQty)`, `status: 'OK'`.

### 2B.2.4. Danh sách, chi tiết và ảnh gửi duyệt

[replenishment.service.js](../../../src/modules/replenishments/replenishment.service.js): `listReplenishments` [dòng 145](../../../src/modules/replenishments/replenishment.service.js#L145), `getReplenishment` [dòng 258](../../../src/modules/replenishments/replenishment.service.js#L258), `listReplenishmentSubmissions` [dòng 516](../../../src/modules/replenishments/replenishment.service.js#L516), `getReplenishmentSubmission` [dòng 534](../../../src/modules/replenishments/replenishment.service.js#L534). Chỉ đọc.

- **Vai trò nghiệp vụ:** màn hình danh sách RR, chi tiết RR (kèm tiến độ đặt mua và đã nhận trên nhiều PO) và lịch sử từng lần gửi duyệt.
- **Từ điển biến:**

| Tên biến | Vai trò |
|---|---|
| `replenishmentScope(user)` ([replenishment.access.js](../../../src/modules/replenishments/replenishment.access.js)) | Owner thấy mọi kho; vai trò khác chỉ kho được gán; Sales và Warehouse chỉ thấy RR mình lập. |
| `query.hasPurchaseOrder` / `query.poCreated` | Lọc RR đã/chưa có PO còn hiệu lực (`pageWithPurchaseOrders`, [dòng 68](../../../src/modules/replenishments/replenishment.service.js#L68)). |
| `query.hasRemainingForPo` | Từ 29/11/2026 (`ef152df`): lọc `true`/`false` theo `hasRemainingApprovedQty(rr, purchaseOrders)` ([dòng 32](../../../src/modules/replenishments/replenishment.service.js#L32)) — `true` khi RR `APPROVED` và còn ít nhất một dòng `approvedQtyBase > tổng qtyBase đã lên PO chưa hủy`. Mỗi dòng danh sách cũng trả cờ `hasRemainingForPo`. |
| `query.approvalDecision` | Lọc theo quyết định (`APPROVE` gồm RR `APPROVED` và `CLOSED`; `REJECT`; `NONE` = chưa có quyết định). |
| `approvals` | `approval_history` của RR, kèm tên người yêu cầu/người quyết định. |
| `cancelledByUser`, `closedByUser` | Cả danh sách và chi tiết trả hai trường này (`closedByUser` khi RR đã đóng). |
| `purchaseOrders` | Danh sách tóm tắt PO liên kết qua `replenishmentRequestId` hoặc `sources[]`, gồm cả PO đã hủy và gỡ `replenishmentRequestId`. Mỗi mục có `_id`, `id` dạng chuỗi, `documentNo`, `workflowStatus` và `access`. |
| `purchaseLineLinks` | Liên kết theo dòng PO chưa hủy, gồm `id`, `replenishmentLineId`, `purchaseLineId`, `linkedQtyBase`, `receivedQtyBase`, `roundingAllowanceQtyBase` và `purchaseOrder`. `receivedQtyBase` cộng từ các phiếu nhập mua `POSTED` theo dòng PO. `roundingAllowanceQtyBase` là hệ số của dòng đặt nguyên thùng, mặc định `"0"` cho các dòng khác. |
| `enteredUomAreaMm2`, `enteredUomIsCarton` | Diện tích đơn vị nhập (nếu là đơn vị m²) và cờ đơn vị thùng (`isCarton`), để FE hiển thị quy đổi. |

  Cả `purchaseOrders[].access` và `purchaseLineLinks[].purchaseOrder.access` là `READABLE` khi người gọi có `purchase_order:read`, hoặc `UNAVAILABLE` khi thiếu quyền. FE dùng cờ này để quyết định có cho mở chi tiết PO từ RR. [DTO chi tiết RR](../../../src/modules/replenishments/replenishment.service.js#L304)

  *Tại sao đọc `sources[]`:* hủy PO gỡ `replenishmentRequestId`, còn `sources[]` giữ liên kết để chi tiết RR vẫn hiển thị lịch sử. Các phép tính hạn mức bỏ qua PO đã hủy (2B.3.5). Ảnh gửi duyệt đọc từ `submissions[]` (append-only) theo `documentVersion`.

### 2B.2.5. Rút / hủy RR: `cancelReplenishment(user, id, input)`

[replenishment.commands.js:667](../../../src/modules/replenishments/replenishment.commands.js#L667). Route `POST /api/replenishments/:id/cancel`, `validate(cancelReplenishmentSchema)`, quyền chọn **trước** khi vào `command()`: Owner dùng `replenishment_request:approve`, người khác dùng `replenishment_request:update`.

- **Vai trò nghiệp vụ:** người lập rút RR chưa duyệt; Owner hủy RR đã duyệt nhưng chưa thành PO.
- **Từ điển biến:**

| Tên biến | Kiểu | Vai trò & dữ liệu |
|---|---|---|
| `input.expectedVersion` | int | Khóa lạc quan. |
| `input.operationKey` | string | Khóa chống gửi trùng. |
| `input.reason` | string | Lý do, bắt buộc (Zod `reasonNote` + kiểm `trim` trong service). |
| `permission` | string | `:approve` nếu người gọi là Owner, ngược lại `:update`. |
| `document` | `ReplenishmentRequest` | RR đọc qua `readRequest` (Sales/Warehouse không thấy RR người khác ⇒ 404). |
| Trả về | `{ document, versionBefore, reason }` | RR ở `CANCELLED`. |

- **Tương tác DB:** `ReplenishmentRequest.findById`, `PurchaseOrder.exists({ replenishmentRequestId })`, `saveVersion(RR)`.
- **Logic:**

  ```js
  if (await PurchaseOrder.exists({ replenishmentRequestId: id }).session(session))
    throw validationError("Yêu cầu đã có PO; xử lý theo luồng PO");
  if (document.workflowStatus === "APPROVED") {
    if (!isOwner(actor)) throw forbiddenError("Owner xử lý phần đã duyệt");
  } else if (!["DRAFT", "SUBMITTED"].includes(document.workflowStatus) || !same(document.createdBy, actor._id))
    throw forbiddenError("Chỉ người lập được rút yêu cầu chưa duyệt");
  if (!input.reason?.trim()) throw validationError("Cần lý do rút/hủy yêu cầu");
  document.workflowStatus = "CANCELLED";
  document.cancelReason = input.reason; document.cancelledBy = actor._id; document.cancelledAt = new Date();
  ```

  *Tại sao:* RR đã có PO thì hàng có thể đang về; hủy phải đi từ PO (hủy PO ở 2B.3.5 sẽ gỡ liên kết, sau đó mới hủy RR được). Lệnh lập PO "chạm" `updatedAt` của RR (2.5), lệnh hủy PO cũng vậy, nên hủy RR song song với lập/hủy PO không cùng commit được. RR `REJECTED` hoặc `CANCELLED` không hủy lại được.

### 2B.2.6. Nhánh từ chối RR: `reviewReplenishment` với `decision: 'REJECT'`

Cùng hàm với 2.4 ([replenishment.commands.js:558](../../../src/modules/replenishments/replenishment.commands.js#L558)), khác ở dữ liệu vào và kết quả.

- **Vai trò nghiệp vụ:** Owner trả lời "không mua" có lý do. Từ 22/11/2026 không còn nhánh trả về sửa (`REVISE`); muốn mua lại thì lập RR mới.
- **Từ điển biến:** `input.decision = 'REJECT'`; `input.reason` bắt buộc (Zod cho phép bỏ trống, service chặn "Cần ghi căn cứ quyết định"); `input.lines` mặc định `[]` và không cần đủ dòng; `approvedQtyBase` của mọi dòng = `'0'`.
- **Logic:**

  ```js
  if (input.decision === "APPROVE" && seen.size !== document.items.length) throw validationError("Phải xét tất cả dòng hàng");
  ...
  const quantity = exact(approve ? decision.approvedQtyBase : "0");
  ...
  reason: decision?.reason || input.reason,
  ...
  document.workflowStatus = input.decision === "APPROVE" ? "APPROVED" : "REJECTED";
  ```

  `approvedRevision` **không** được ghi khi từ chối; `latestDecisionId` vẫn trỏ quyết định `REJECT`. Thông báo `REVIEW_REPLENISHMENT` gửi người lập; chỉ khi `APPROVED` mới gửi thêm cho người có `purchase_order:create`.

  *Tại sao:* PO chỉ nhận quyết định `APPROVE` đúng `approvedRevision` (2.5), nên một RR bị từ chối không thể lọt sang PO dù client gửi `approvalId` cũ.

### 2B.2.7. Đóng đề nghị nhập hàng: `closeReplenishment(user, id, input)`

[replenishment.commands.js](../../../src/modules/replenishments/replenishment.commands.js). Route `POST /api/replenishments/:id/close`, `validate(closeReplenishmentSchema)`, thêm ngày 29/11/2026 (`ef152df`); từ 30/11/2026 kiểm theo quyền, không kiểm mã vai trò.

- **Vai trò nghiệp vụ:** chốt một chiều một RR đang `APPROVED` sang `CLOSED` khi đã đặt đủ theo nhu cầu thực tế hoặc không muốn lập thêm PO cho phần dư; các PO đã phát hành giữ nguyên.
- **Từ điển biến:**

| Tên biến | Kiểu | Vai trò & dữ liệu |
|---|---|---|
| `input.expectedVersion` | int | Khóa lạc quan của RR. |
| `input.operationKey` | string | Khóa chống gửi trùng. |
| `input.reason` | string | Lý do đóng, bắt buộc (1–2000 ký tự). |
| `permission` | string | `replenishment_request:approve` nếu người gọi có, ngược lại `purchase_order:create`. |
| `document` | `ReplenishmentRequest` | Đọc qua `readRequest` (kiểm quyền đọc và phạm vi kho). |
| Trả về | `{ document, versionBefore, reason }` | RR sang `CLOSED`, ghi `closedBy`, `closedAt`, `closureReason`. |

- **Logic:**

  ```js
  const permission = hasPermission(user, "replenishment_request:approve")
    ? "replenishment_request:approve" : "purchase_order:create";
  // trong command():
  if (permission === "purchase_order:create") requirePermission(actor, "replenishment_request:read");
  const document = await readRequest(id, actor, session);
  checkVersion(document, input.expectedVersion);
  if (document.workflowStatus !== "APPROVED") throw validationError("Chỉ được đóng đề nghị ở trạng thái Đã duyệt");
  if (await PurchaseOrder.exists({ replenishmentRequestId: document._id, workflowStatus: "DRAFT" }).session(session))
    throw validationError("Đề nghị còn đơn mua hàng nháp. Xác nhận hoặc hủy đơn nháp trước khi đóng");
  ```

  *Tại sao:* chặn khi còn PO `DRAFT` để tránh bỏ rơi đơn nháp không thể phát hành. Khi RR đã `CLOSED`, `openRequests` không cộng phần dư vào `pendingRequestQtyBase`, `hasRemainingForPo = false`, và các lệnh lập/sửa/phát hành PO trên RR đó bị từ chối. Nút **Đóng đề nghị** ở FE hiện theo cùng điều kiện quyền.

## 2B.3. Luồng phụ của PO

Mọi lệnh ở mục này dùng quyền `purchase_order:update` trong `command()` và `replayPurchase`. Theo seed, chỉ Kế toán có quyền này.

### 2B.3.1. Sửa PO nháp: `updatePurchaseOrder(user, id, input)`

[purchase-order.commands.js:299](../../../src/modules/purchase-orders/purchase-order.commands.js#L299). Route `PUT /api/purchase-orders/:id`, body giống lập PO cộng `expectedVersion`, `operationKey`.

- **Vai trò nghiệp vụ:** Kế toán chỉnh NCC, ngày giao, đơn vị đặt, đơn vị tính giá, số lượng, giá trước khi phát hành.
- **Từ điển biến:**

| Tên biến | Kiểu | Vai trò |
|---|---|---|
| `po` | `PurchaseOrder` | PO `DRAFT` đúng `expectedVersion`. |
| `input.lines[].id` | ObjectId? | Có ⇒ giữ `_id` dòng cũ; dòng cũ phải cùng `requestItemId`. |
| `input.lines[].uomCode` | string? | Bỏ trống ⇒ giữ đơn vị đã lưu (`old.enteredUnit`), không quay về đơn vị RR. |
| `input.lines[].priceUnit` | string | Bắt buộc (từ 30/11/2026); BE tính lại `priceUnitsPerBase` và `lineAmount`. |
| `prepared` | kết quả `draftItems(..., previous = po.items, excludePoId = po._id)` | Dòng mới, NCC, tổng tiền; `excludePoId` loại chính PO đang sửa khỏi tổng đã đặt của RR. |

- **Tương tác DB:** như `draftItems` (2.5) + `touchReplenishment(prepared.request, session)` + `saveVersion(PO)`.
- **Logic:**

  ```js
  if (po.workflowStatus !== "DRAFT") throw validationError("Chỉ sửa trực tiếp PO nháp");
  checkExpectedOn(input.expectedOn, po.header.expectedOn);
  const prepared = await draftItems(actor, input, session, po.items, po._id);
  if (!same(prepared.request._id, po.replenishmentRequestId)) throw validationError("Không đổi RR nguồn của PO");
  await touchReplenishment(prepared.request, session);
  po.items = prepared.items; po.totalAmount = prepared.total; ...
  ```

  *Tại sao:* `checkExpectedOn(next, saved)` ([dòng 48](../../../src/modules/purchase-orders/purchase-order.commands.js#L48)) cho giữ nguyên một ngày đã lưu dù nay đã qua, nhưng ngày mới không được trước hôm nay. Giữ đơn vị đã lưu khi bỏ `uomCode` tránh việc số lượng bị đọc theo đơn vị RR và âm thầm đổi quy mô (comment ở [dòng 169](../../../src/modules/purchase-orders/purchase-order.commands.js#L169)). Truyền `po._id` làm `excludePoId` và gọi `touchReplenishment` giúp kiểm hạn mức các PO khác và tuần tự hóa cập nhật trên cùng RR. Xem hai lớp kiểm ở mục 2.5.

### 2B.3.2. Đổi ngày dự kiến giao: `rescheduleExpectedOn(user, id, input)`

[purchase-order.commands.js:430](../../../src/modules/purchase-orders/purchase-order.commands.js#L430). Route `POST /api/purchase-orders/:id/expected-on`.

- **Vai trò nghiệp vụ:** NCC báo dời lịch sau khi PO đã phát hành.
- **Từ điển biến:** `input.expectedOn` (ISO, bắt buộc), `input.reason` (bắt buộc), `before` (ngày cũ dạng ISO hoặc `null`).
- **Logic:**

  ```js
  if (!["OPEN", "PARTIAL"].includes(po.workflowStatus)) throw validationError("PO không còn mở");
  checkExpectedOn(input.expectedOn);
  const before = po.header.expectedOn?.toISOString() ?? null;
  po.header.expectedOn = input.expectedOn;
  return { document: await saveVersion(...), reason: input.reason,
    auditChanges: [{ field: "header.expectedOn", before, after: po.header.expectedOn.toISOString() }] };
  ```

  *Tại sao:* PO đã phát hành là cam kết với NCC nên không sửa trực tiếp; chỉ ngày giao được đổi, có lý do và giá trị trước/sau trong `audit_logs`. Thông báo `RESCHEDULE_PO_EXPECTED_ON` gửi người có `goods_receipt_inspection:create` để kho biết lịch mới.

### 2B.3.3. Chốt thiếu phần còn lại: `closeRemainder(user, id, input)` và `validateClose(po, lines, session)`

[purchase-order.commands.js:492](../../../src/modules/purchase-orders/purchase-order.commands.js#L492), [:457](../../../src/modules/purchase-orders/purchase-order.commands.js#L462). Route `POST /api/purchase-orders/:id/close-remainder`.

- **Vai trò nghiệp vụ:** NCC không giao đủ; Kế toán chốt "không nhận nữa" phần còn thiếu của từng dòng. Một bước, không cần Owner duyệt, bằng chứng tùy chọn (quyết định 16/11/2026).
- **Từ điển biến:**

| Tên biến | Kiểu | Vai trò |
|---|---|---|
| `input.lines[]` | `{ poLineId, qtyBase }` 1–100 | Lượng chốt thiếu theo đơn vị gốc từng dòng. |
| `input.reason` | string | Lý do; ghi vào `header.closureReason`. |
| `input.evidenceIds` | ObjectId[]? | Bằng chứng tùy chọn, phải đã gắn vào PO. |
| `quantities` | `purchaseOrderQuantities` | `outstandingQtyBase`, `openDraftCommitmentQtyBase` từng dòng. |
| `item.cancelledRemainderQtyBase` | Decimal | Lượng đã chốt thiếu, cộng dồn. |

- **Tương tác DB:** `GoodsArrival.distinct('_id')` tìm các lượt hàng đến của PO, `GoodsInspection.exists` tìm bản `DRAFT` của các lượt đó. Sau đó service kiểm `Attachment`, `PurchaseReceipt` và `Product` trước khi lưu phiên bản PO.
- **Logic:**

  1. Kiểm `expectedVersion` và trạng thái `OPEN/PARTIAL`. Nếu `hasDraftInspection(po, session)` trả `true`, lệnh trả HTTP 400. Kho phải xác nhận hoặc hủy phiếu kiểm nhận nháp trước. Điều kiện áp dụng trên toàn PO, kể cả phiếu kiểm thay thế còn nháp.

  2. Kiểm bằng chứng nếu có, rồi kiểm từng dòng chốt:

  ```js
  if (product?.wholeBaseUnits && !exact(row.qtyBase).isInteger()) throw validationError("Lượng chốt thiếu phải đúng đơn vị gốc của sản phẩm");
  if (!available || seen.has(row.poLineId) ||
      exact(row.qtyBase).gt(exact(available.outstandingQtyBase).minus(available.openDraftCommitmentQtyBase)))
    throw validationError("Lượng chốt thiếu vượt phần chưa cam kết");
  ```

  3. Cộng dồn và đóng PO khi hết lượng phải giao:

  ```js
  item.cancelledRemainderQtyBase = exact(item.cancelledRemainderQtyBase ?? "0").plus(row.qtyBase).toFixed();
  ...
  if (quantities.every((row) => exact(row.outstandingQtyBase).isZero())) { po.workflowStatus = "CLOSED"; po.header.closedAt = new Date(); }
  po.header.closureReason = input.reason;
  ```

  Phiếu kiểm nhận nháp có thể đã ghi số đếm nhưng chưa giữ hạn mức PO. Điều kiện ở bước 1 ngăn đóng PO khi kho còn phải xác nhận kết quả kiểm. Sau xác nhận, phiếu nhập nháp giữ đúng lượng theo dòng qua `openDraftCommitmentQtyBase`. Lệnh chốt thiếu chỉ được dùng phần còn phải giao sau khi trừ lượng đó. Nếu vẫn còn lượng phải giao, PO giữ trạng thái `OPEN/PARTIAL`. Khi xử lý hết, PO vào `CLOSED` và giữ lượng đã chốt. `auditChanges` lưu các dòng, số lượng chốt và bằng chứng.

### 2B.3.4. Mở lại PO đã đóng: `reopenPurchaseOrder(user, id, input)`, `reopenable`, `receivingStatus`

[purchase-order.commands.js:543](../../../src/modules/purchase-orders/purchase-order.commands.js#L543), [purchase-order.service.js:22](../../../src/modules/purchase-orders/purchase-order.service.js#L22), [:24](../../../src/modules/purchase-orders/purchase-order.service.js#L24). Route `POST /api/purchase-orders/:id/reopen`, body `{ expectedVersion, operationKey, reason }`. Thêm ngày 23/11/2026.

- **Vai trò nghiệp vụ:** PO đã `CLOSED` (do chốt thiếu) mà sau đó một phiếu nhập bị đảo thì phần bị đảo trở thành "chưa nhận" nhưng PO đóng nên kho không kiểm/nhập lại được. Kế toán mở lại PO để kho nhận tiếp đúng phần đó.
- **Từ điển biến:**

| Tên biến | Kiểu | Vai trò |
|---|---|---|
| `po` | `PurchaseOrder` | Phải `CLOSED`, đúng `expectedVersion`. |
| `quantities` | `purchaseOrderQuantities` | Tính lại sau đảo phiếu. |
| `reopenable(po, quantities)` | bool | `CLOSED` và có dòng `outstandingQtyBase > 0`. |
| `receivingStatus(quantities)` | `'PARTIAL' \| 'OPEN'` | `PARTIAL` nếu còn dòng có `receivedQtyBase > 0`. |
| Trả về | `{ document, versionBefore, reason, auditChanges }` | `auditChanges: [{ field: 'workflowStatus', before: 'CLOSED', after }]`. |

- **Logic:**

  ```js
  if (po.workflowStatus !== "CLOSED") throw validationError("PO không ở trạng thái đã đóng");
  const quantities = await purchaseOrderQuantities(po, session);
  if (!reopenable(po, quantities)) throw validationError("PO không có lượng chưa nhận để mở lại");
  po.workflowStatus = receivingStatus(quantities);
  po.header.closedAt = undefined;
  ```

  *Tại sao:* chỉ phần bị đảo được nhận lại; `cancelledRemainderQtyBase` và `closureReason` giữ nguyên nên phần đã chốt thiếu vẫn đóng. PO đóng mà không có phiếu bị đảo thì `outstanding = 0` và lệnh bị chặn. Chi tiết PO trả `reopenable` để FE hiện nút "Mở lại đơn". Thông báo `REOPEN_PURCHASE_ORDER` gửi người có `goods_receipt_inspection:create`. Sau khi mở lại, nhập hết phần còn lại thì PO lại về `CLOSED` (vì vẫn có dòng chốt thiếu). PO đã mở lại vẫn không hủy được (`cancelBlocker` chặn vì đã chốt thiếu).

### 2B.3.5. Hủy PO: `cancelPurchaseOrder(user, id, input)` và `cancelBlocker(po, session)`

[purchase-order.commands.js:576](../../../src/modules/purchase-orders/purchase-order.commands.js#L576), [purchase-order.service.js:27](../../../src/modules/purchase-orders/purchase-order.service.js#L27). Route `POST /api/purchase-orders/:id/cancel`, body `{ expectedVersion, operationKey, reason }`.

- **Vai trò nghiệp vụ:** bỏ PO khi chưa có gì thực tế hay tài chính gắn vào, và trả RR về để lập PO khác.
- **Từ điển biến:**

| Tên biến | Kiểu | Vai trò |
|---|---|---|
| `blocker` | string \| null | Lý do không được hủy. |
| `linked` | filter | `GoodsArrival` có `header.purchaseOrderId` hoặc `sources.documentId` = PO. |
| `requestId` | mã RR | `po.replenishmentRequestId` trước khi gỡ. |
| `saved` | `PurchaseOrder` | PO sau `saveVersion`, dùng `version` để gỡ liên kết. |

- **Tương tác DB:** `GoodsArrival.exists`, `PurchaseReceipt.exists`, `ReplenishmentRequest.findById` + `touchReplenishment`, `saveVersion(PO)`, `PurchaseOrder.updateOne($unset replenishmentRequestId)`.
- **Logic:**

  ```js
  // cancelBlocker
  if (!["DRAFT", "OPEN"].includes(po.workflowStatus)) return "Chỉ hủy PO nháp hoặc PO đã phát hành chưa nhận hàng";
  if (po.items.some((item) => exact(item.cancelledRemainderQtyBase ?? "0").gt(0))) return "PO đã chốt thiếu một phần";
  if (await GoodsArrival.exists(linked) || await PurchaseReceipt.exists({ "header.purchaseOrderId": po._id }))
    return "PO đã có chứng từ nhận hàng liên kết";
  // cancelPurchaseOrder
  const rr = await ReplenishmentRequest.findById(po.replenishmentRequestId).session(session);
  if (rr) await touchReplenishment(rr, session);
  po.workflowStatus = "CANCELLED"; po.cancelReason = input.reason; ...
  const saved = await saveVersion(po, input.expectedVersion, session);
  await PurchaseOrder.updateOne({ _id: po._id, version: saved.version }, { $unset: { replenishmentRequestId: 1 } }, { session });
  ```

  *Tại sao:* mọi chứng từ nhận hàng đều bắt đầu bằng `GoodsArrival` hoặc `PurchaseReceipt`, nên kiểm hai collection này là đủ. **Lưu ý quan trọng:** cả `GoodsArrival.exists` và `PurchaseReceipt.exists` trong `cancelBlocker` **không lọc trạng thái** — tức là chỉ cần PO đã từng lập dù chỉ một phiếu kiểm nhận/nhập (kể cả sau đó đã hủy nháp `CANCELLED` hay đảo `REVERSED`), PO sẽ **không hủy được nữa** mà phải xử lý bằng chốt thiếu (`close-remainder`, 2B.3.3). Lập kiểm nhận "chạm" PO (2.7) nên không thể vừa hủy vừa lập kiểm nhận cùng lúc. Khi PO sang `CANCELLED`, lượng trên PO đó được loại khỏi phép tính hạn mức của dòng RR. Nếu RR vẫn `APPROVED`, lượng được giải phóng có thể dùng cho PO mới. Lệnh hủy gỡ `replenishmentRequestId` và giữ `sources[]` để chi tiết RR hiện lịch sử. Chi tiết PO trả `cancellable` theo cùng `cancelBlocker`.

### 2B.3.6. Đọc PO: `getPurchaseOrder`, `listPurchaseOrders`, `listPurchaseOrderSupplierOptions`, `openReceivingWorkIds`

[purchase-order.service.js](../../../src/modules/purchase-orders/purchase-order.service.js): `getPurchaseOrder` [dòng 57](../../../src/modules/purchase-orders/purchase-order.service.js#L57), `listPurchaseOrders` [dòng 134](../../../src/modules/purchase-orders/purchase-order.service.js#L134), `listPurchaseOrderSupplierOptions` [dòng 119](../../../src/modules/purchase-orders/purchase-order.service.js#L119), `openReceivingWorkIds` [dòng 41](../../../src/modules/purchase-orders/purchase-order.service.js#L41). Chỉ đọc.

- **Vai trò nghiệp vụ:** chi tiết và danh sách PO cho Kế toán, Owner và kho.
- **Từ điển biến (chi tiết PO):**

| Trường trả về | Ý nghĩa |
|---|---|
| `quantities` | `purchaseOrderQuantities` từng dòng (2.6). |
| `arrivals`, `receipts` | `GoodsArrival` và `PurchaseReceipt` của PO. |
| `cancellable` | `DRAFT/OPEN` và `cancelBlocker` trả `null`. |
| `reopenable` | `reopenable(po, quantities)` (2B.3.4). |
| `hasOpenReceivingWork` | Trả trên danh sách và chi tiết. Cờ bật khi PO `OPEN/PARTIAL` còn kiểm nhận nháp hoặc phiếu nhập nháp. |
| `hasDraftInspection` | Chi tiết PO trả cờ riêng cho phiếu kiểm nhận `DRAFT`. Lệnh chốt thiếu kiểm lại cờ theo dữ liệu trong transaction. |
| `draftEdit` | Chỉ khi PO `DRAFT`: dòng sẵn cho form sửa (`rrLineId`, `approvalId` = `latestDecisionId` của RR, `enteredQty`, `enteredUomCode`, `priceUnit`, `unitPurchasePrice`, `note`). |
| `history`, `approvals` | Chỉ Owner/Kế toán (`financial(user)`). |

- **Logic:** sau `findPurchase`, bốn truy vấn `GoodsArrival`, `PurchaseReceipt`, `AuditLog`, `ApprovalHistory` lọc theo `po._id` (trước 25/11/2026 lọc theo `id` thô từ URL). Vai trò không phải Owner/Kế toán nhận kết quả qua `redactPrices` (ẩn giá). Dòng PO được gắn `productSpec`, `lotSpec` qua `enrichLineItems` (2.11). `purchaseOrderScope` cho Owner/Kế toán đọc mọi kho, vai trò khác chỉ kho được gán. `listPurchaseOrders` tính `quantities` cho **từng** PO trong bộ lọc để lọc `outstanding=YES/NO`, rồi phân trang trong bộ nhớ. `listPurchaseOrderSupplierOptions` lấy NCC từ `supplierSnapshot` của các PO trong phạm vi, sắp theo tên tiếng Việt.

  `hasOpenReceivingWork` dùng cho cả hai loại nháp. `hasDraftInspection` chỉ báo phiếu kiểm nhận nháp. Một PO có thể có phiếu nhập nháp và trả `hasOpenReceivingWork: true`, `hasDraftInspection: false`. Khi đó chốt thiếu vẫn bị giới hạn theo lượng cam kết của từng dòng.

## 2B.4. Luồng phụ của kiểm nhận và phiếu nhập

### 2B.4.1. Dữ liệu form kiểm nhận: `inspectionContext(user, id)`

[goods-inspection.service.js:431](../../../src/modules/goods-inspections/goods-inspection.service.js#L431). Route `GET /api/purchase-orders/:id/inspection-context`. Chỉ đọc.

- **Vai trò nghiệp vụ:** mọi thứ form kiểm nhận cần: PO (ẩn giá), hạn mức nhận từng dòng, vị trí kho, lô và thông tin sản phẩm.
- **Từ điển biến:**

| Trường trả về | Nguồn |
|---|---|
| `purchaseOrder` | `redactPrices(dto(po))`, dòng đã `enrichLineItems`. |
| `quantities` | `purchaseOrderQuantities(po)`. |
| `locations` | Mọi `WarehouseLocation` `isActive` của kho (FE lọc `RECEIVING`). |
| `batches` | `ProductBatch` `VERIFIED` của các sản phẩm trên PO. |
| `products` | `sku`, `name`, `manufacturerCode`, `material`, `surface`, `color`, `description`, `baseUnit`, dài/rộng/cao. |
| `cartonUnits` | Mã các `Uom` `isCarton` đang hoạt động. |

  *Tại sao trả kích thước và đơn vị thùng:* thủ kho đếm theo thùng hoặc viên (2.7). FE dùng hệ số và kích thước để đổi số đếm sang đơn vị gốc và m² mà không cố định tỷ lệ trong code giao diện. Kế toán đọc được mọi kho (`readOnly`).

### 2B.4.2. Tra kết quả theo khóa thao tác: `receivingOperation(user, id, key)`

[purchase-read.service.js](../../../src/modules/po-receiving/purchase-read.service.js). Route `GET /api/purchase-orders/:id/receiving-operations/:key`. Chỉ đọc.

- **Vai trò nghiệp vụ:** sau lỗi mạng, FE hỏi "lệnh có khóa này đã commit chưa" để không bấm lại một lệnh đã thành công.
- **Logic (30/11/2026):**
  1. Chỉ xét `OperationRecord` của người gọi với khóa đó và `subjectType` thuộc collection chứng từ mua (`purchaseModels`).
  2. Chứng từ đích không tìm thấy hoặc ngoài phạm vi (404/403) thì bỏ qua; lỗi khác vẫn ném.
  3. `purchaseOrderIdOf` xác định PO: chính là PO → `header.purchaseOrderId` → `header.arrivalId` → `GoodsArrival.header.purchaseOrderId` → với chứng từ giữ hộ, đi theo `sources` (phiếu trả giữ hộ → phiếu giữ hộ → phiếu kiểm → hàng đến).
  4. Trả biên nhận đầu tiên khớp PO; không có thì `null`.

### 2B.4.3. Hủy chứng từ nháp: `cancelDraft(user, id, kind, input)`

[purchase-core.js:107](../../../src/shared/utils/purchase-core.js#L107). Ba route dùng chung: `POST /api/goods-inspections/:id/cancel` (`kind = 'INSPECTION'`), `POST /api/goods-receipts/purchase/:id/cancel` (`'GR_PURCHASE'`, body thêm `expectedPoVersion`), `POST /api/custody-receipts/:id/cancel` (`'CUSTODY_RECEIPT'`). Mã lệnh `CANCEL_<kind>`, quyền `goods_receipt_inspection:update`.

- **Vai trò nghiệp vụ:** bỏ một phiếu kiểm nháp (xe hàng ghi nhầm), một phiếu nhập nháp (không ghi tồn phần này) hoặc một phiếu giữ hộ nháp.
- **Từ điển biến:**

| Tên biến | Kiểu | Vai trò |
|---|---|---|
| `kind` | `'INSPECTION' \| 'GR_PURCHASE' \| 'CUSTODY_RECEIPT'` | Loại chứng từ. |
| `document` | chứng từ | Phải `DRAFT`, đúng `expectedVersion`. |
| `input.reason` | string | Bắt buộc, ghi `cancelReason`. |
| `arrival` | `GoodsArrival` | Chỉ với `INSPECTION`: hàng đến đi kèm. |
| `po` | `PurchaseOrder` | Chỉ với `GR_PURCHASE`: kiểm `expectedPoVersion` rồi tăng version. |

- **Logic:**

  ```js
  if (document.workflowStatus !== "DRAFT") throw validationError("Chỉ hủy phiếu nháp");
  if (kind === "CUSTODY_RECEIPT" && document.header.ownerType !== "SUPPLIER") throw validationError("Chỉ hủy phiếu giữ hộ nhà cung cấp");
  document.workflowStatus = "CANCELLED"; ...
  if (kind === "INSPECTION") { /* arrival DRAFT ⇒ CANCELLED cùng lý do */ }
  if (kind === "GR_PURCHASE") { const po = await findPurchase(...); checkVersion(po, input.expectedPoVersion); await saveVersion(po, po.version, session); }
  ```

  *Tại sao:* `GoodsArrival` sinh cùng phiếu kiểm nên phải hủy theo, nếu không sẽ treo ở `DRAFT`. Phiếu nhập nháp đang chiếm `openDraftCommitmentQtyBase` của PO; hủy nó trả lại hạn mức, nên PO được tăng version để các lệnh đang dựa trên hạn mức cũ phải tải lại. Phiếu kiểm nguồn vẫn `CONFIRMED`: muốn nhận lại phần đó phải sửa kết quả kiểm (2B.5), không có lệnh "sinh lại phiếu nhập".

### 2B.4.4. Đổi bãi tiếp nhận trước ghi tồn: `changeDestinations(user, id, input)`

[purchase-receipt.service.js:141](../../../src/modules/goods-receipts/purchase-receipt.service.js#L141). Route `PATCH /api/goods-receipts/purchase/:id/destinations`, mã lệnh `CHANGE_RECEIPT_DESTINATIONS`, quyền `:update`.

- **Vai trò nghiệp vụ:** bãi đã chọn lúc xác nhận kiểm bị đầy hoặc chọn nhầm; đổi trước khi ghi tồn.
- **Từ điển biến:** `input.lines[]` (`{ lineId, receivingLocationId }` 1–100), `input.reason` (bắt buộc, vào audit), `source` (dòng kiểm gốc của dòng phiếu nhập).
- **Logic:**

  ```js
  if (receipt.workflowStatus !== "DRAFT") throw validationError("Không đổi vị trí sau ghi tồn");
  if (new Set(input.lines.map((row) => row.lineId)).size !== input.lines.length) throw validationError("Mỗi dòng chỉ chọn một vị trí");
  ...
  await locationAt(row.receivingLocationId, receipt.header.warehouseId, [source.details.qualityCode === "GOOD" ? "RECEIVING" : "QUARANTINE"], session);
  item.destinationLocationId = row.receivingLocationId;
  ```

  *Tại sao:* sau khi ghi tồn, đổi vị trí là di chuyển hàng thật và phải đi qua BF03 (2.13). Nhánh `QUARANTINE` trong code không xảy ra với phiếu nhập mua vì chỉ hàng `GOOD` được `ACCEPT`. `postReceipt` kiểm lại loại vị trí lúc ghi tồn.

### 2B.4.5. Màn hình đọc của nhận hàng

[purchase-read.service.js](../../../src/modules/po-receiving/purchase-read.service.js). Chỉ đọc; Owner/Kế toán xem giá, vai trò khác qua `redactPrices`.

| Hàm | Vai trò & logic chính |
|---|---|
| `listDocuments(user, kind, query, { inspectionSearch = false } = {})` ([dòng 500](../../../src/modules/po-receiving/purchase-read.service.js#L500)) | Danh sách kiểm nhận, phiếu nhập và giữ hộ lọc theo kho, trạng thái và mã phiếu. Route danh sách kiểm nhận bật `inspectionSearch` để `q` tìm cả mã phiếu, số phiếu giao và tên người giao trước khi phân trang ([`searchInspections`](../../../src/modules/po-receiving/purchase-read.service.js#L445)). Bộ lọc `purchaseOrderId` lấy `_id` qua `purchaseOrderRef`. Phiếu nhập lọc theo `header.purchaseOrderId`, kiểm nhận lần qua `GoodsArrival`, phiếu giữ hộ lần qua phiếu kiểm nhận nguồn. Giữ hộ chỉ lấy chủ hàng NCC. Từng chứng từ trả về qua `enriched`. |
| `getDocument(user, id, kind)` ([dòng 375](../../../src/modules/po-receiving/purchase-read.service.js#L375)) | Gọi `enriched` (2.11). Phiếu nhập mua thêm tên NCC, kho, người ghi tồn, thông tin hàng đến, `purchaseOrderNo`, `poLineNote` và giá theo dòng PO. Kiểm nhận thêm `arrival`, `receipts`, `custodyReceipts`, `replacedBy`. Phiếu nhập/giữ hộ thêm `inspectionResult` từng dòng. |
| `custodyMetadata(document, value)` ([dòng 49](../../../src/modules/po-receiving/purchase-read.service.js#L49)) | Phiếu giữ hộ: mã PO, NCC, phiếu kiểm nguồn, vị trí giữ (`holdingLocationId/Code`), `custodyBalanceId`, `custodyBalanceQty` (tồn vật lý hiện tại của số dư), `custodyStocktakeDeltaQty` (tổng điều chỉnh kiểm kê `STOCKTAKE_CLOSE` từ lúc ghi phiếu nhập giữ hộ, thêm 29/11/2026) và `returnAvailableQty` = min(lượng dòng − lượng cam kết trên `SupplierReturn` khác `CANCELLED`/`REJECTED`/`DRAFT`, `freeQuantity` của số dư); với phiếu trả NCC đã `COMPLETED`, lượng cam kết là `agreedQty − shortClosedQty`; bằng 0 khi phiếu giữ hộ `REVERSED`. |
| `receivingSummary(user, id)` ([dòng 585](../../../src/modules/po-receiving/purchase-read.service.js#L585)) | Đọc PO bằng `getPurchaseOrder` (cần `purchase_order:read`), rồi lọc hàng đến và phiếu nhập theo `po.id` (`_id` đã phân giải). Tổng hợp một PO: `quantities` kèm ảnh dòng, danh sách kiểm nhận/phiếu nhập/giữ hộ (mỗi chứng từ quy về `poLineId`), `tripCount` = số `GoodsArrival`, `openWork` (số kiểm nhận nháp, phiếu nhập nháp). |
| `receivingTrips(user, id, query)` ([dòng 672](../../../src/modules/po-receiving/purchase-read.service.js#L672)) | `findPurchase` PO, rồi `listDocuments('INSPECTION')` với `purchaseOrderId = String(po._id)`. |
| `receivingQueue(user, query)` ([dòng 679](../../../src/modules/po-receiving/purchase-read.service.js#L679)) | `DRAFT_INSPECTION`: kiểm nhận nháp; `AWAITING_POST`: phiếu nhập nháp; `CORRECTION`: kiểm nhận nháp có `previousInspectionId` (đọc hết rồi lọc, phân trang trong bộ nhớ). Hàng đợi `AWAITING_PUTAWAY` đã bỏ từ 17/11/2026. |
| `receivingHistory(user, id, query)` ([dòng 702](../../../src/modules/po-receiving/purchase-read.service.js#L702)) | `audit_logs` của chứng từ (tìm bằng `findPurchase` không `kind`), trả `actorSnapshot` nếu có trên bản ghi và tra tên hiện tại của người thao tác cho `actorName`. Giá chỉ hiển thị với vai trò tài chính. |

## 2B.5. Sửa kết quả kiểm nhận đã xác nhận: `replaceInspection`

[goods-inspection.correction.js](../../../src/modules/goods-inspections/goods-inspection.correction.js): `correctionBlockers` ([dòng 26](../../../src/modules/goods-inspections/goods-inspection.correction.js#L26)), `correctionPreflight` ([dòng 67](../../../src/modules/goods-inspections/goods-inspection.correction.js#L67)), `replaceInspection` ([dòng 81](../../../src/modules/goods-inspections/goods-inspection.correction.js#L81)). Route `GET /api/goods-inspections/:id/correction-preflight` và `POST /api/goods-inspections/:id/corrections` (mã lệnh `REPLACE_GOODS_INSPECTION`, quyền `goods_receipt_inspection:update`).

- **Vai trò nghiệp vụ:** phiếu kiểm đã xác nhận bị sai (đếm nhầm, sai lô, sai chất lượng). Không sửa phiếu cũ mà lập một cặp hàng đến + phiếu kiểm **thay thế** ở `DRAFT`, sau khi đã gỡ hết chứng từ sinh ra từ phiếu cũ.
- **Từ điển biến:**

| Tên biến | Kiểu | Vai trò |
|---|---|---|
| `input` | như form kiểm nhận (2.7) + `expectedVersion`, `operationKey`, `reason`, `evidenceIds?` | Nội dung kiểm mới. `expectedPoVersion` bắt buộc. |
| `inspection`, `arrival` | phiếu kiểm và hàng đến cũ | Phiếu kiểm phải `CONFIRMED`. |
| `blockers[]` | `{ documentType, documentId, documentNo, workflowStatus, action, message }` | Chứng từ còn hiệu lực sinh từ phiếu cũ. |
| `po` | `PurchaseOrder` | `activePo`: PO phải `OPEN/PARTIAL`. |
| `lockOpenPo(po)` | — | Ghi `updatedAt` của PO (không đổi `version`) để chốt thiếu/hủy chạy song song phải xung đột (30/11/2026). |
| `newArrival`, `document` | `GoodsArrival`, `GoodsInspection` mới | `DRAFT`; phiếu kiểm mới có `header.previousInspectionId`, `correctionReason`. |

- **Tương tác DB:** `CustodyReceipt.find`, `PurchaseReceipt.find`, `GoodsInspection.find`, `SupplierReturn.find` (trong `correctionBlockers`), `Attachment` (qua `evidenceFor`), tạo 2 chứng từ mới, `saveVersion(inspection cũ)`.
- **Logic:**

  1. Tìm chứng từ chặn, theo thứ tự xử lý được:

  ```js
  const custodyReceipts = await CustodyReceipt.find({ 'items.sources.documentId': id });
  const receipts = await PurchaseReceipt.find({ workflowStatus: { $nin: ['CANCELLED', 'REVERSED'] },
    $or: [{ 'items.inspectionId': id }, { sources: { $elemMatch: custodyLinked } }, { 'items.sources': { $elemMatch: custodyLinked } }] });
  const ordered = [...receipts.filter(isFromCustody), ...receipts.filter(receipt => !isFromCustody(receipt))];
  ```

  Mỗi phần tử có `action` gợi ý: `CANCEL_RECEIPT`/`REVERSE_RECEIPT` (phiếu nhập `DRAFT`/`POSTED`), `CANCEL_CUSTODY`/`REVERSE_CUSTODY` (phiếu giữ hộ), `USE_REPLACEMENT` (đã có bản thay thế chưa hủy), `null` (phiếu trả NCC `SupplierReturn` ở trạng thái khác `CANCELLED` và `DRAFT` trỏ về phiếu kiểm, hoặc trạng thái khác). Phiếu nhập/giữ hộ chỉ thôi chặn khi `CANCELLED` hoặc `REVERSED`; phiếu trả NCC còn `DRAFT` không chặn sửa kết quả kiểm.

  2. Preflight trả `{ eligible, blockers, inspectionVersion }` (hoặc `reason` khi phiếu không `CONFIRMED`/thiếu hàng đến). Lệnh thật chạy lại cùng hàm trong transaction và trả lỗi kèm danh sách ở `fieldErrors`:

  ```js
  if (blockers.length) throw validationError(`Cần xử lý ${blockers.length} chứng từ trước khi sửa kết quả kiểm`, blockers);
  await evidenceFor(actor, inspection, input.evidenceIds, session);
  const po = await activePo(actor, arrival.header.purchaseOrderId, input.expectedPoVersion, session);
  ```

  3. Tạo cặp chứng từ thay thế qua cùng `prepare()` của 2.7, giữ bản cũ làm lịch sử:

  ```js
  newArrival.sources = [sourceLink(po), sourceLink(arrival, null, null, 'CORRECTION')];
  document.sources = [sourceLink(newArrival), sourceLink(inspection, null, null, 'REPLACES')];
  await prepare(po, input, actor, session, newArrival, document);
  ...
  await saveVersion(inspection, inspection.version, session);
  ```

  *Tại sao:* phiếu kiểm đã xác nhận là nguồn sự thật cho phiếu nhập và tồn (2.10); sửa tại chỗ sẽ làm sai chuỗi `sources[]` và sổ cái. Bắt gỡ hết chứng từ con trước (hủy nháp hoặc đảo phiếu đã ghi) giữ tồn kho đúng. Phiếu nhập sinh từ giữ hộ xếp trước vì phải đảo nó rồi mới đảo được phiếu giữ hộ (2B.6). Bản cũ chỉ tăng version (để lệnh song song phải tải lại); `replacedBy` trong chi tiết cho FE ẩn nút sửa lần hai. Bản mới đi tiếp bước 7 → 8 như thường và hiện ở hàng đợi `CORRECTION`. Vì gọi `activePo`, PO đã `CLOSED` phải được mở lại (2B.3.4) trước khi sửa kết quả kiểm.

## 2B.6. Đảo phiếu nhập hoặc giữ hộ đã ghi tồn: `reverseReceipt`

[stock-reversal.service.js](../../../src/modules/stock-reversals/stock-reversal.service.js): `checkDependentDocuments` ([dòng 20](../../../src/modules/stock-reversals/stock-reversal.service.js#L20)), `eligible` ([dòng 36](../../../src/modules/stock-reversals/stock-reversal.service.js#L36)), `reversalPreflight` ([dòng 103](../../../src/modules/stock-reversals/stock-reversal.service.js#L103)), `getReversal` ([dòng 123](../../../src/modules/stock-reversals/stock-reversal.service.js#L123)), `reverseReceipt` ([dòng 128](../../../src/modules/stock-reversals/stock-reversal.service.js#L128)). Route phiếu nhập mua `GET .../reversal-preflight`, `POST .../reverse` (body thêm `expectedPoVersion`); route giữ hộ tương tự dưới `/api/custody-receipts`. Mã lệnh `REVERSE_PURCHASE_RECEIPT` hoặc `REVERSE_CUSTODY_RECEIPT`.

- **Vai trò nghiệp vụ:** hủy hiệu lực tồn của một phiếu đã ghi (nhập nhầm, hàng phải trả lại toàn bộ...) bằng một bút toán ngược, không xóa phiếu gốc.
- **Quyền:** `command()` kiểm `goods_receipt_inspection:reverse`; `work` và `authorizeReplay` kiểm thêm `:post`. Theo seed, Thủ kho có cả hai và không cần ai duyệt.
- **Từ điển biến:**

| Tên biến | Kiểu | Vai trò |
|---|---|---|
| `receipt` | `PurchaseReceipt` \| `CustodyReceipt` | Phiếu `POSTED`, đúng `expectedVersion`. |
| `custody` | bool | `kind === 'CUSTODY_RECEIPT'`. |
| `original` | `StockTransaction` | Bút toán ghi tồn gốc (`receipt.stockTransactionId`). |
| `balances` | `Map<balanceId, state>` | Mô phỏng trừ dần: `{ location, portions, free, required }`. |
| `portionIds` | `Map<movementId, id[]>` | Kiện được chọn để lấy lại cho từng movement. |
| `restored` | `Map` | Kiện của phiếu giữ hộ đã từng chuyển sang mua rồi bị đảo về (`restoredCustodyPortions`). |
| `reversal` | `StockReversal` | `PĐN-...`, mỗi dòng sao từ dòng phiếu gốc, `sources` `REVERSES` trỏ movement gốc. |
| `posting` | `StockTransaction` | `operation: 'REVERSAL'`, `reversedTransactionId = original._id`. |
| `po` | `PurchaseOrder` \| null | Chỉ phiếu nhập mua; đúng `expectedPoVersion`. |

- **Tương tác DB:** `StockTransaction` (đọc gốc, ghi đảo), `InventoryBalance`/`StockHoldingPoint`/`WarehouseLocation` (qua `sourceContext`), `TransferOrder.exists`, `StocktakeCount.exists`, `DefectReport.exists`, `StockReservation` (qua `freeQuantity`), mọi model có `items` (qua `checkDependentDocuments`), `Attachment`, `StockReversal.save`, `saveVersion(receipt)`, `saveVersion(PO)`.
- **Logic `eligible(receipt, actor, session)`** (dùng cho cả preflight và lệnh thật):

  1. Điều kiện chứng từ:

  ```js
  if (receipt.workflowStatus !== 'POSTED') throw validationError('Phiếu chưa ghi hoặc đã đảo');
  if (custody && receipt.header.ownerType !== 'SUPPLIER') throw validationError('Chỉ đảo phiếu giữ hộ nhà cung cấp');
  if (!original?.movements.length || original.reversedTransactionId || await StockTransaction.exists({ reversedTransactionId: original._id }))
    throw validationError('Giao dịch gốc không đủ điều kiện đảo');
  if (custody) await checkDependentDocuments(receipt, custody, session);
  ```

  2. Duyệt ngược từng movement: kiểm `move.toBalanceId` có tồn tại và `move.fromBalanceId` chỉ được phép xuất hiện khi là phiếu nhập mua chuyển từ giữ hộ (`!custody && item.custodyBalanceId`, sai ⇒ *"Giao dịch không phải nhập mua thuần"*). Mỗi số dư kiểm một lần: cùng kho; không có lệnh chuyển `DRAFT/OPEN/PARTIAL` lấy từ số dư; vị trí chưa có lượt đếm kiểm kê sau thời điểm ghi gốc; không có phần giữ báo lỗi `ACTIVE`:

  ```js
  if (await TransferOrder.exists({ workflowStatus: { $in: ['DRAFT', 'OPEN', 'PARTIAL'] }, 'items.details.sourceBalanceId': move.toBalanceId })) throw validationError('Đã lập lệnh sử dụng nguồn tồn');
  if (await StocktakeCount.exists({ locationId: location._id, recordedAt: { $gte: original.recordedAt } })) throw validationError('Nguồn đã được kiểm kê sau nhập');
  if (await DefectReport.exists({ holds: { $elemMatch: { status: 'ACTIVE', 'allocations.balanceId': move.toBalanceId } } })) throw validationError('Tồn đang bị chặn');
  ```

  3. Chọn đúng kiện của phiếu theo `packagingPortionIds` của movement và mô phỏng tách:

  ```js
  let chosen = ids.size ? state.portions.filter(portion => ids.has(String(portion._id))) : state.portions;
  ...
  if (ids.size && !quantity(chosen).eq(amount)) throw validationError('Lượng theo quy cách gốc đã thay đổi');
  ({ kept } = splitPortions(chosen, amount, actor._id));
  // lỗi 400 ⇒ "Hàng của phiếu đã bị chuyển, xuất hoặc mở thùng tại vị trí ..."
  state.required = state.required.plus(amount);
  if (state.required.gt(state.free)) throw validationError(`Hàng đang được giữ chỗ hoặc chờ chuyển, chỉ còn khả dụng ${state.free.toFixed()}`);
  ```

  Movement cũ không có `packagingPortionIds` thì lấy cả số dư (comment `shortcut` trong code). Với giữ hộ, nếu kiện gốc đã bị tách khi chuyển sang mua rồi được đảo về, `restoredCustodyPortions` bổ sung id kiện mới.

  4. Với phiếu nhập mua, `checkDependentDocuments` chạy **cuối**: bất kỳ chứng từ nào (trừ `stock_reversals`) chưa `CANCELLED/REJECTED/REVERSED` có `sources` trỏ về phiếu ⇒ "Có chứng từ phụ thuộc trong ...". Với giữ hộ, hàm chạy **đầu** và báo riêng "Hủy/Đảo phiếu nhập ... trước" khi còn phiếu nhập sinh từ giữ hộ.

- **Logic `reverseReceipt`:**

  ```js
  await evidenceFor(actor, receipt, input.evidenceIds, session);
  const { original, locations, portionIds } = await eligible(receipt, actor, session);
  await guardLocations(locations, session);
  const po = custody ? null : await findPurchase(receipt.header.purchaseOrderId, actor, session, { kind: 'PO' });
  if (po) checkVersion(po, input.expectedPoVersion);
  ...
  const posting = beginStock(reversal, actor, 'REVERSAL', input);
  posting.reversedTransactionId = original._id;
  for (const move of [...original.movements].reverse()) {
    let target = null;
    if (!custody && item.custodyBalanceId) { /* phiếu nhập từ giữ hộ: trả về số dư NCC gốc */ target = ctx.balance; }
    await transferCustodyStock(move.toBalanceId, target, { ...reversalItem.toObject(), qtyBase: String(move.quantityBase) }, posting, actor, session, portionIds.get(String(move._id)));
  }
  await verifyCapacity(locations, session); await posting.save({ session });
  receipt.workflowStatus = 'REVERSED';
  if (po && po.workflowStatus !== 'CLOSED') po.workflowStatus = receivingStatus(await purchaseOrderQuantities(po, session));
  ```

  *Tại sao:* với phiếu nhập mua (`!custody`), lệnh đảo luôn đọc PO trong phạm vi kho của người thao tác và bắt buộc khớp `expectedPoVersion` trước khi ghi sổ. Đảo theo kiện của chính phiếu cho phép hai phiếu nhập cùng lô vào cùng bãi đảo độc lập (trước 20/11/2026 mọi giao dịch chạm số dư đều chặn). Kiểm `freeQuantity` theo tổng cần đảo trên mỗi số dư để không lấy mất phần đã giữ cho đơn bán hay lệnh chuyển. Lượt đếm kiểm kê sau nhập nghĩa là số dư đã được đối chiếu; đảo lúc này làm sai biên bản kiểm. PO `CLOSED` giữ nguyên vì lượng chốt thiếu đã được duyệt; Kế toán mở lại bằng `reopenPurchaseOrder` (2B.3.4). PO khác trở về `PARTIAL` hoặc `OPEN`, kể cả PO đang `COMPLETED`. Chi tiết phiếu đảo đọc qua `GET /api/stock-reversals/:id` (`getReversal`, kiểm kho trong `header.warehouseIds`). Điều kiện và dữ liệu lịch sử: [GOODS_RECEIPTS](../08_api/GOODS_RECEIPTS.md#hủy-nháp-và-đảo-phiếu).

## 2B.7. Bằng chứng đính kèm

[purchase-evidence.service.js](../../../src/modules/po-receiving/purchase-evidence.service.js) kết hợp lớp lưu trữ và kiểm tệp tách riêng tại [evidence-storage.js](../../../src/shared/utils/evidence-storage.js) (`evidenceStorage`, `inspectFile`, `MAX_BYTES`), dùng chung cho PO, kiểm nhận, phiếu nhập, giữ hộ, lệnh chuyển và nhập khác.

- **Vai trò nghiệp vụ:** lưu ảnh/PDF làm căn cứ (biên bản giao nhận, ảnh hàng vỡ, xác nhận NCC) gắn vào đúng chứng từ.
- **Route:** `purchaseDocumentRouter` trong [po-receiving.routes.js](../../../src/modules/po-receiving/po-receiving.routes.js) gắn `checkPermission('goods_receipt_inspection:read')` cho `GET /:id/history`, nhưng bốn route bằng chứng **không** có `checkPermission`: quyền chỉ biết sau khi đọc chứng từ cha.
- **Quyền — `parent(user, id, write, session)`** ([dòng 10](../../../src/modules/po-receiving/purchase-evidence.service.js#L10)): PO ⇒ `purchase_order:read/update` (ghi không có `:update` thì cần `purchase_order:approve_exception`); lệnh chuyển ⇒ `stock_relocation:read/confirm`; nhập khác ⇒ `goods_receipt_other:read/create` (phiếu `POSTED` cần `:reverse`); giữ hộ: người có `purchase_custody:decide` được ghi; còn lại ⇒ `goods_receipt_inspection:read/update`.
- **Từ điển biến:**

| Tên biến | Kiểu | Vai trò |
|---|---|---|
| `file` | multer buffer | Một tệp JPEG/PNG/PDF ≤ 5 MB (giới hạn ở route và `MAX_BYTES`). |
| `lineId` | ObjectId? | Gắn tệp vào một dòng cụ thể. |
| `attachment` | `Attachment` | `purpose: 'PURCHASE_EVIDENCE'`, `status: 'TEMPORARY'`, `expiresAt` = +24 giờ, `accessCategory` `PURCHASE_PRICE` với PO, `BUSINESS` với loại khác. |
| `storageKey` | string | `sep490/purchase-evidence/<id>` (thêm `.pdf` với PDF). Lưu riêng tư (`type: 'authenticated'`) trên Cloudinary hoặc thư mục cục bộ khi `EVIDENCE_STORAGE_PROVIDER=local` (chỉ bật ngoài `production` để test/local). |

- **Logic:**
  1. `uploadEvidence` ([dòng 23](../../../src/modules/po-receiving/purchase-evidence.service.js#L23)): `inspectFile` ([evidence-storage.js:74](../../../src/shared/utils/evidence-storage.js#L74)) kiểm magic bytes và giải mã thật PNG/JPEG (≤ 10 MP) hoặc PDF (1–2000 trang, không mã hóa), tạo `Attachment` `TEMPORARY`, tải lên `evidenceStorage.upload`. Storage lỗi ⇒ cho `expiresAt` hết hạn ngay để job dọn.
  2. `attachEvidence` ([dòng 34](../../../src/modules/po-receiving/purchase-evidence.service.js#L34)): ngoài transaction tìm tệp theo `ownerDocumentId = parentDoc._id` (chứng từ cha đã phân giải) và kiểm tệp có thật trên storage (`evidenceStorage.exists`); trong `command()` (`ATTACH_PURCHASE_EVIDENCE`) đổi tệp `TEMPORARY` còn hạn của chính người tải sang `ATTACHED`, ghi `ownerRevision`, thêm vào `document.evidenceIds`, tăng version chứng từ:

  ```js
  const write = await Attachment.updateOne({ _id: attachment._id, status: 'TEMPORARY', expiresAt: { $gt: new Date() } },
    { $set: { status: 'ATTACHED', ownerRevision: document.version + 1 }, $unset: { expiresAt: 1, uploadSessionId: 1 } }, { session, runValidators: true });
  if (write.matchedCount !== 1) throw validationError('Tệp vừa được xử lý');
  document.evidenceIds.addToSet(attachment._id);
  ```

     Trong transaction cũng lọc `ownerDocumentId: document._id`. `targetId` truyền vào `command()` vẫn là `id` client gửi, để `requestHash` của lệnh cũ không đổi khi replay.
  3. `listEvidence` / `downloadEvidence` ([dòng 51](../../../src/modules/po-receiving/purchase-evidence.service.js#L51), [dòng 54](../../../src/modules/po-receiving/purchase-evidence.service.js#L54)): lọc `Attachment` theo `document._id` trả từ `parent()`; ẩn tệp `PURCHASE_PRICE` với vai trò không phải Owner/Kế toán; `evidenceStorage.download` trả link ký hạn 60 giây (Cloudinary) hoặc data URL (local).

  *Tại sao lọc theo `document._id` (sửa 25/11/2026):* `Attachment.ownerDocumentId` lưu `_id` của chứng từ. Trước đó ba hàm lọc bằng `id` thô từ URL; gọi bằng `documentNo` của chứng từ lịch sử (`_id` ObjectId) thì danh sách rỗng và không gắn được tệp.
  4. Lệnh nghiệp vụ dùng `evidenceFor` (2B.1): tái kiểm và quyết định giữ hộ **bắt buộc** bằng chứng; đảo phiếu, sửa kết quả kiểm và chốt thiếu PO nhận bằng chứng tùy chọn.
  5. `cleanupPurchaseEvidence` ([dòng 59](../../../src/modules/po-receiving/purchase-evidence.service.js#L59)) chạy qua `node scripts/purchase-maintenance.mjs cleanup-evidence [--apply]` ([purchase-maintenance.mjs](../../../scripts/purchase-maintenance.mjs)); không có `--apply` chỉ đếm. Mỗi tệp hết hạn được "giữ chỗ" bằng `SUPERSEDED` + token trước khi xóa trên storage.

  *Tại sao hai bước tải và gắn:* tải tệp lên storage không thể nằm trong transaction MongoDB. Tách bước cho phép retry gắn an toàn (`command()` có idempotency) và tệp mồ côi tự hết hạn.

## 2B.8. Nhánh hàng giữ hộ nhà cung cấp

Dòng kiểm `CUSTODY` (bắt buộc với hàng không `GOOD`) sinh `CustodyReceipt` `PNGH-...` `DRAFT` ở bước 7. Hàng này **không** thuộc cửa hàng (`ownerType: 'SUPPLIER'`, `ownerId` = NCC), không tính vào tồn khả dụng và không làm PO tiến trạng thái. Từ đây có hai lối ra: Kế toán quyết định **nhận sở hữu** (thành phiếu nhập mua) hoặc **trả NCC** (thành phiếu xuất giữ hộ). [Service giữ hộ](../../../src/modules/custody/custody.service.js).

```text
PNGH DRAFT ─post (2B.8.1)─► PNGH POSTED ─┬─ tái kiểm (2B.8.2, tùy chọn) ─► PKN CONFIRMED (REINSPECTION)
                                          ├─ quyết định ACCEPT (2B.8.3) ─► lập PNM DRAFT (2B.8.4) ─post─► tồn STORE ở RECEIVING (2B.8.5)
                                          ├─ quyết định RETURN (2B.8.3) ─► lập PXGH DRAFT (2B.8.4) ─post─► trừ tồn NCC (2B.8.6)
                                          ├─ trả NCC qua luồng supplier return (2B.11)
                                          └─ đảo phiếu (2B.6)
```

**Hàm phụ trợ** ([custody-stock.js](../../../src/modules/custody/custody-stock.js), [custody.service.js](../../../src/modules/custody/custody.service.js)):

| Hàm | Vai trò |
|---|---|
| `custody(id, actor, session, version)` | Đọc phiếu giữ hộ, kiểm version (nếu có), phải `POSTED` và chủ hàng NCC. |
| `origin(d, item, session)` | Lần ngược dòng giữ hộ → dòng kiểm → hàng đến; NCC của hàng đến phải là chủ hàng. |
| `allocations(d, item, session)` | Movement đúng một cái của dòng trong bút toán ghi giữ hộ ⇒ `toBalanceId` là số dư NCC. |
| `consumed(d, item, session)` | Tổng lượng dòng đã đưa vào `PurchaseReceipt`/`CustodyRelease` chưa `CANCELLED/REVERSED`, **cộng** lượng của `SupplierReturn` trỏ `items.details.originLineId` về dòng này và không ở `DRAFT/CANCELLED/REJECTED` (`COMPLETED` tính `agreedQty − shortClosedQty`, còn lại tính `qtyBase`). Phiếu xuất sinh từ trả NCC trỏ nguồn về phiếu trả nên không đếm trùng. |
| `available(d, item, quantity, session)` | Lượng > 0, đúng đơn vị gốc, `consumed + quantity ≤ item.qtyBase` ("Vượt lượng giữ hộ chưa cam kết"). Gọi `lockSource` của return-workflows trước khi đếm, nên lệnh giữ hộ và lệnh lập trả NCC đụng cùng một `ReturnSourceLock`. **Còn tồn:** phía trả NCC (`effectivePosted`) chưa trừ lượng giữ hộ đã có quyết định; người phụ trách return-workflows xử lý. |

### 2B.8.1. Ghi tồn giữ hộ: `postCustodyReceipt(user, id, input)`

[custody.service.js:73](../../../src/modules/custody/custody.service.js#L73). Route `POST /api/custody-receipts/:id/post`, mã lệnh `POST_PURCHASE_CUSTODY`, quyền `goods_receipt_inspection:post`.

- **Vai trò nghiệp vụ:** đưa hàng không đạt (hoặc tạm giữ) vào vị trí giữ hộ/cách ly, có sổ cái, để theo dõi tới khi trả hoặc nhận.
- **Từ điển biến:**

| Tên biến | Kiểu | Vai trò |
|---|---|---|
| `input.destinations[]` | `{ lineId, locationId }` | Đúng một vị trí cho mỗi dòng; vị trí loại `CUSTODY` hoặc `QUARANTINE`. |
| `input.packaging[]` | như 2.10 | Khai kiện tùy chọn. |
| `input.handedOverBy` | string? | Người bàn giao, tùy chọn ("chưa xác nhận nghĩa nghiệp vụ" theo comment code). |
| `origin` | dòng kiểm gốc | Phải `CUSTODY`, cùng NCC, lô, sản phẩm, lượng. |
| `target` | `InventoryBalance` | Số dư (vị trí, lô, chất lượng của dòng kiểm, `SUPPLIER`, NCC). |
| `posting` | `StockTransaction` | `operation: 'CUSTODY_RECEIPT'`. |

- **Logic:**

  ```js
  if (receipt.workflowStatus !== "DRAFT" || receipt.header.ownerType !== "SUPPLIER" || !receipt.items.length) throw validationError("Phiếu giữ hộ không còn nháp");
  if (input.destinations.length !== receipt.items.length || ...) throw validationError("Chọn vị trí cho mỗi dòng giữ hộ");
  await guardLocations(locations, session);
  ...
  await locationAt(dest.locationId, receipt.header.warehouseId, ["CUSTODY", "QUARANTINE"], session);
  const target = await balanceAt({ type: "LOCATION", locationId: dest.locationId },
    { batchId: item.lotId, ownerType: "SUPPLIER", ownerId: receipt.header.ownerId }, origin.details.qualityCode, session);
  await receiveStock(target, item, portions, posting, actor, session, origin.details.packagingCondition);
  ```

  *Tại sao:* hàng vẫn chiếm chỗ và có thể bị yêu cầu trả, nên phải có tồn và sổ cái, nhưng chủ hàng là NCC nên `availableStock` (chỉ `STORE`) không đếm. Chất lượng của số dư giữ đúng kết quả kiểm (`DAMAGED`, `PENDING`...). Thông báo `POST_PURCHASE_CUSTODY` gửi người có `purchase_custody:decide`.

### 2B.8.2. Tái kiểm hàng giữ hộ: `reinspectCustody(user, id, input)`

[custody.service.js:156](../../../src/modules/custody/custody.service.js#L156). Route `POST /api/custody-receipts/:id/reinspections`, mã lệnh `REINSPECT_PURCHASE_CUSTODY`, quyền `goods_receipt_inspection:update`.

- **Vai trò nghiệp vụ:** kiểm lại phần hàng đang giữ (ví dụ hàng `PENDING` nay xác định là `GOOD`) làm căn cứ cho quyết định nhận sở hữu.
- **Từ điển biến:** `input.lines[]` (`{ custodyItemId, qtyBase, qualityCode }`, không trùng dòng), `input.reason`, `input.evidenceIds` (**bắt buộc**), `inspected` (phiếu kiểm mới).
- **Logic:**

  ```js
  const d = await custody(id, actor, session, input.expectedVersion);
  await evidenceFor(actor, d, input.evidenceIds, session, true);
  const inspected = await newDocument(GoodsInspection, 'INS', actor, { warehouseId, participants: [actor._id], confirmedBy, confirmedAt }, [], 'CONFIRMED');
  for (...) { await available(d, item, line.qtyBase, session); const o = await origin(d, item, session);
    inspected.items.push(copyItem(item, line.qtyBase, { lineKind: 'INSPECTION', sources: [sourceLink(d, item, line.qtyBase, 'REINSPECTION')],
      details: { inspectedSourceLineId: o.arrived._id, qualityCode: line.qualityCode, ownershipDecision: 'CUSTODY', ... } })); }
  await saveVersion(d, d.version, session);
  ```

  *Tại sao:* kết quả tái kiểm là một phiếu kiểm độc lập, sinh thẳng ở `CONFIRMED`, không sửa phiếu kiểm gốc. Tồn chưa đổi chất lượng ở bước này; số dư chỉ đổi chủ/chất lượng khi phiếu nhập từ giữ hộ được ghi (2B.8.5).

### 2B.8.3. Quyết định xử lý: `decideCustody(user, id, input)`

[custody.service.js:194](../../../src/modules/custody/custody.service.js#L194). Route `POST /api/custody-receipts/:id/resolution-decisions`, mã lệnh `DECIDE_PURCHASE_CUSTODY`, quyền `purchase_custody:decide` (Kế toán).

- **Vai trò nghiệp vụ:** Kế toán thỏa thuận với NCC: nhận mua phần nào (`ACCEPT`) hay trả lại phần nào (`RETURN`).
- **Từ điển biến:**

| Tên biến | Kiểu | Vai trò |
|---|---|---|
| `input.decision` | `'ACCEPT' \| 'RETURN'` | Hướng xử lý. |
| `input.lines[]` | `{ custodyItemId, qtyBase, reinspectionId? }` | Lượng từng dòng; `reinspectionId` chọn kết quả tái kiểm làm căn cứ. |
| `input.evidenceIds` | ObjectId[] | **Bắt buộc**. |
| `check` | dòng kiểm | Kết quả kiểm gốc hoặc tái kiểm dùng làm căn cứ `ACCEPT`. |
| `decision` | `ApprovalHistory` | `decisionScope: 'PURCHASE_CUSTODY'`, `decision: 'APPROVE'`, `reviewedContent: { action, lines }`, `subjectRevision = d.version`. |

- **Logic:**

  ```js
  await available(d, item, line.qtyBase, session);
  if (input.decision === 'ACCEPT') {
    check = line.reinspectionId ? /* dòng của phiếu tái kiểm CONFIRMED trỏ về phiếu giữ hộ */ : (await origin(d, item, session)).row;
    if (!check || check.details.qualityCode !== 'GOOD' || exact(line.qtyBase).gt(String(check.qtyBase)))
      throw validationError('Nhận sở hữu cần kết quả GOOD đủ lượng');
  }
  const decision = await new ApprovalHistory({ ..., subjectRevision: d.version, reviewedContent: { action: input.decision, lines: reviewed } }).save({ session });
  await saveVersion(d, d.version, session);
  ```

  *Tại sao:* chỉ hàng có kết quả kiểm `GOOD` mới được nhận sở hữu (cùng quy tắc với 2.7). Quyết định ghi `subjectRevision = d.version` rồi tăng version phiếu giữ hộ; lệnh thực hiện (2B.8.4) đòi `subjectRevision + 1 === version`, nên một quyết định cũ không dùng được sau khi phiếu giữ hộ đã đổi. Thông báo `DECIDE_PURCHASE_CUSTODY` gửi người có `purchase_custody:execute`.

### 2B.8.4. Lập chứng từ thực hiện: `createCustodyResolution(user, id, input, action)`

[custody.service.js:250](../../../src/modules/custody/custody.service.js#L250). Route `POST /api/custody-receipts/:id/purchase-receipts` (`action = 'ACCEPT'`, body thêm `expectedPoVersion` và `destinationLocationId` mỗi dòng) và `POST /api/custody-receipts/:id/releases` (`'RETURN'`). Mã lệnh `CREATE_CUSTODY_ACCEPT` / `CREATE_CUSTODY_RETURN`, quyền `purchase_custody:execute` (Thủ kho).

- **Vai trò nghiệp vụ:** từ quyết định của Kế toán, kho lập phiếu nháp để thực hiện: phiếu nhập mua (`PNM`) hoặc phiếu xuất giữ hộ (`PXGH`).
- **Từ điển biến:**

| Tên biến | Kiểu | Vai trò |
|---|---|---|
| `input.decisionId` | ObjectId | Quyết định ở 2B.8.3, `reviewedContent.action` phải bằng `action`. |
| `approved` | dòng quyết định | Lượng dòng ≤ lượng đã quyết. |
| `move`, `ctx` | movement, số dư | Số dư NCC của dòng, phải đúng chủ hàng và kho. |
| `po`, `q`, `committed` | PO, hạn mức | Chỉ `ACCEPT`: `activePo` và `acceptanceHeadroomQtyBase` của dòng PO. |
| `doc` | `PurchaseReceipt` \| `CustodyRelease` | Chứng từ `DRAFT` mới, `custodyDecisionId` = quyết định. |

- **Logic:**

  ```js
  if (!decision || decision.subjectRevision + 1 !== d.version || decision.reviewedContent.action !== action) throw validationError('Quyết định không đúng nguồn/phiên bản');
  ...
  if (action === 'ACCEPT') {
    po = await activePo(actor, o.arrival.header.purchaseOrderId, input.expectedPoVersion, session);
    if (!q || exact(line.qtyBase).plus(committed).gt(q.acceptanceHeadroomQtyBase)) throw validationError('PO hết hạn mức');
    await locationAt(line.destinationLocationId, d.header.warehouseId, ['RECEIVING'], session);
    overrides = { ..., purchaseOrderItemId, arrivalItemId, inspectionId: approved.reinspectionId || o.inspection._id,
      inspectionResultId: approved.inspectionItemId, destinationLocationId, custodyReceiptRef: {...}, custodyBalanceId: move.toBalanceId };
  }
  doc.items.push(copyItem(item, line.qtyBase, overrides));
  ...
  if (po) await saveVersion(po, po.version, session); await saveVersion(d, d.version, session);
  ```

  *Tại sao:* nhận sở hữu là mua thêm theo PO gốc, nên phải còn hạn mức PO và PO phải mở. `custodyBalanceId` đánh dấu dòng phiếu nhập này lấy hàng từ số dư NCC, không phải hàng mới về. Phiếu nhập này được ghi bằng `postReceipt` (2.10) nhưng đi nhánh `postOwnedCustody`.

### 2B.8.5. Ghi phiếu nhập từ giữ hộ: `postOwnedCustody` và `transferCustodyStock`

[custody-stock.js:145](../../../src/modules/custody/custody-stock.js#L145) (`postOwnedCustody`) và [dòng 91](../../../src/modules/custody/custody-stock.js#L91) (`transferCustodyStock`). Được `postReceipt` gọi cho dòng có `custodyBalanceId`; `capabilities.post` của phiếu này đòi thêm `purchase_custody:execute`.

- **Vai trò nghiệp vụ:** đổi chủ hàng từ NCC sang cửa hàng và đưa hàng sang bãi tiếp nhận, giữ nguyên các kiện đã đo lúc nhập giữ hộ.
- **Từ điển biến:** `d` (phiếu giữ hộ nguồn), `original` (dòng giữ hộ), `decision` (phải `ACCEPT` của đúng phiếu), `move` (movement ghi giữ hộ; `toBalanceId` phải bằng `item.custodyBalanceId`), `checked` (kết quả kiểm `GOOD`), `ids` (kiện gốc + kiện đã trả về qua `restoredCustodyPortions`), `target` (số dư `STORE`/`GOOD` ở `RECEIVING`).
- **Logic:**

  ```js
  requirePermission(actor, 'purchase_custody:execute');
  if (ctx.balance.ownerType !== 'SUPPLIER' || !same(ctx.balance.ownerId, po.header.supplierId) || ... || !same(ctx.balance.batchId, item.lotId)) throw validationError('Sai chủ/lô/kho giữ hộ');
  if (!checked || checked.details.qualityCode !== 'GOOD') throw validationError('Chưa có kết quả GOOD');
  await locationAt(item.destinationLocationId, po.header.warehouseId, ['RECEIVING'], session);
  await guardLocations([ctx.location._id, item.destinationLocationId], session);
  const target = await balanceAt({ type: 'LOCATION', locationId: item.destinationLocationId }, { batchId: item.lotId, ownerType: 'STORE', ownerId: null }, 'GOOD', session);
  await transferCustodyStock(item.custodyBalanceId, target, item, posting, actor, session, ids);
  ```

  `transferCustodyStock(sourceId, target, item, posting, actor, session, preferredIds)`: lượng phải ≤ `freeQuantity` của số dư nguồn; số dư không có phần giữ báo lỗi `ACTIVE`; tách kiện bằng `splitPortions` trên `preferredIds` (nếu có); trừ nguồn theo `version`; nếu có `target` thì cộng đích theo `version` và ghi movement hai đầu, nếu `target = null` thì movement chỉ có đầu `from` (hàng rời kho).

  *Tại sao:* một hàm dùng chung cho ba việc: đổi chủ (giữ hộ → mua), trả NCC (`target = null`) và đảo phiếu (2B.6). Giữ kiện cũ thay vì sinh kiện mới để thể tích đã đo không bị tính lại.

### 2B.8.6. Trả hàng giữ hộ cho NCC: `postCustodyRelease(user, id, input)`

[custody.service.js:322](../../../src/modules/custody/custody.service.js#L322). Route `POST /api/custody-releases/:id/post`, mã lệnh `POST_PURCHASE_CUSTODY_RELEASE`, quyền `purchase_custody:execute`.

- **Vai trò nghiệp vụ:** bàn giao hàng giữ hộ cho NCC mang đi, trừ tồn NCC khỏi kho.
- **Từ điển biến:** `input.recipientName` (bắt buộc), `doc` (`CustodyRelease` `DRAFT`), `decision` (phải `RETURN`), `posting` (`operation: 'CUSTODY_RELEASE'`).
- **Logic:**

  ```js
  if (doc.workflowStatus !== 'DRAFT') throw validationError('Phiếu không còn nháp');
  if (!decision || decision.reviewedContent.action !== 'RETURN') throw validationError('Thiếu thỏa thuận trả');
  for (const item of doc.items) { ... await guardLocations([ctx.location._id], session);
    await transferCustodyStock(move.toBalanceId, null, item, posting, actor, session); await saveVersion(d, d.version, session); }
  doc.header.recipientName = input.recipientName; doc.header.releasedBy = actor._id; doc.header.releasedAt = new Date(); doc.workflowStatus = 'POSTED';
  ```

  *Tại sao:* trả hàng giữ hộ là việc của NCC nhận lại tài sản của chính họ, không phải xuất bán hay trả hàng mua, nên đi chứng từ riêng và không đụng PO.

### 2B.8.7. Hủy, đảo phiếu giữ hộ và giới hạn của phiếu trả giữ hộ (`PXGH`)

- **Hủy phiếu giữ hộ (`PNGH`) `DRAFT`:** `cancelDraft(..., 'CUSTODY_RECEIPT')` ([purchase-core.js:107](../../../src/shared/utils/purchase-core.js#L107), mục 2B.4.3), từ chối nếu chủ hàng không phải NCC.
- **Đảo phiếu giữ hộ (`PNGH`) `POSTED`:** `reverseReceipt(..., 'CUSTODY_RECEIPT')` ([stock-reversal.service.js:128](../../../src/modules/stock-reversals/stock-reversal.service.js#L128), mục 2B.6). Phải hủy/đảo trước mọi phiếu nhập sinh từ giữ hộ. Hàng đã đảo về số dư NCC muốn nhận lại thì đi lại luồng quyết định giữ hộ (2B.8.3), không lập phiếu kiểm mới (giới hạn ghi trong changelog 23/11/2026).
- **Giới hạn hiện tại của phiếu xuất trả giữ hộ (`CustodyRelease` / `PXGH`) theo nhánh giữ hộ trực tiếp:** [custody.routes.js:33-36](../../../src/modules/custody/custody.routes.js#L33-L36) hiện chỉ mở hai route `GET /api/custody-releases/:id` và `POST /api/custody-releases/:id/post` — **không có** API sửa nháp, **không có** API hủy nháp (`cancelDraft` chưa mở cho `CUSTODY_RELEASE`) và **không có** API đảo sau khi ghi tồn. Lưu ý hệ quả: nếu lập nhầm một `PXGH` ở `DRAFT` từ quyết định giữ hộ (`POST /api/custody-receipts/:id/releases`), lượng trên phiếu đó vẫn được `consumed()` ([custody.service.js:29](../../../src/modules/custody/custody.service.js#L29)) tính là đã cam kết nên không dùng để lập phiếu khác từ `PNGH` cho tới khi có API hủy. *(Phân biệt: `PXGH` sinh qua luồng **Trả NCC** (`SupplierReturn`) trong module `return-workflows` đã có `posting-draft`, `posting-draft/cancel` và đảo phiếu xuất trả — xem 2B.11 và [RETURN_WORKFLOWS_NATIVE](../08_api/RETURN_WORKFLOWS_NATIVE.md).)*

## 2B.9. Đọc lệnh chuyển vị trí: `getLocationMovement`, `listLocationMovements`

[location-movement.service.js:266](../../../src/modules/location-movements/location-movement.service.js#L266), [:296](../../../src/modules/location-movements/location-movement.service.js#L296). Route `GET /api/location-movements/:id` và `GET /api/location-movements`, quyền `stock_relocation:read`. Chỉ đọc.

- **Vai trò nghiệp vụ:** xem lệnh chuyển, các lần xác nhận một phần và ai đã thực hiện.
- **Từ điển biến:**

| Tên biến | Vai trò |
|---|---|
| `movementDetailFields`, `relocationLedgerFields` ([movement-read-fields.js](../../../src/shared/utils/movement-read-fields.js)) | Trường được chọn của lệnh và bút toán. |
| `transactions` | Mọi `StockTransaction` có `sourceType: 'transfer_orders'`, `sourceId` = lệnh, sắp theo thời gian. |
| `performedByName` | Tên người thực hiện; người đã bị xóa ⇒ "Không còn trong danh mục". |
| `movementDisplay(documents, includeLines)` ([dòng 67](../../../src/modules/location-movements/location-movement.service.js#L67)) | Gắn tên kho; với chi tiết gắn thêm `fromLocation`, `toLocation`, `lot` của từng dòng. Chỉ gọi **sau** khi đã kiểm phạm vi kho. |
| `query.q` | Tìm theo mã lệnh, tên sản phẩm, SKU hoặc số lô NSX. |

- **Logic:** chi tiết đọc lệnh, kiểm kho bằng `requireWarehouseAccess`, chỉ nhận `taskKind: 'RELOCATE'` (loại khác ⇒ 404). Danh sách lọc `taskKind: 'RELOCATE'`; người không phải Owner chỉ thấy kho được gán; phân trang qua `movementList`, kèm `summary` đếm lệnh đang dở / đã xong (`CONFIRMED`) / đã hủy.

  *Tại sao đọc mọi bút toán:* `document.stockTransactionId` chỉ trỏ lần xác nhận gần nhất (2.15). Lịch sử đầy đủ của các lần xác nhận một phần nằm ở các bút toán cùng `sourceId`.

## 2B.10. Đối soát mua hàng: `reconcilePurchasing(session)`

[purchase-reconciliation.js:6](../../../src/modules/po-receiving/purchase-reconciliation.js#L6). Chỉ đọc, chạy bằng `node scripts/purchase-maintenance.mjs reconcile` (cần `MONGODB_URI`, thoát mã 1 khi có lỗi) và trong `test/native-api.integration.test.js`. Không có API HTTP.

- **Vai trò nghiệp vụ:** phát hiện dữ liệu lệch giữa sổ cái, số dư, kiện và hạn mức mua.
- **Mã lỗi trả về** (`{ ok, checked, issues }`):

| Mã | Điều kiện |
|---|---|
| `MISSING_BALANCE` | Movement trỏ số dư không tồn tại. |
| `LEDGER_BALANCE` | Tổng movement vào/ra của số dư ≠ `quantityBase`. |
| `PACKAGING_BALANCE` | Tổng kiện ≠ `quantityBase`. |
| `RR_ALLOWANCE` | Báo lỗi nếu thiếu dòng RR nguồn hoặc nhóm dòng PO chưa hủy không đạt [`groupWithinApproved`](../../../src/shared/utils/conversions.js#L202). Khi tổng lượng đặt vượt lượng duyệt, cả nhóm phải đạt hai điều kiện. Tổng lượng của các dòng không phải thùng thấp hơn lượng duyệt. Phần vượt nhỏ hơn lượng gốc của một thùng thuộc dòng đặt nguyên thùng trong nhóm. |
| `PO_ALLOWANCE` | `outstandingQtyBase` hoặc `acceptanceHeadroomQtyBase` âm. |

  *Tại sao gom theo nhóm `(rrId, rrLineId)`:* một dòng RR có thể chia sang nhiều PO khác nhau, nên đối soát kiểm tổng lượng đặt trên toàn bộ PO chưa hủy của dòng RR đó thay vì từng PO riêng lẻ. Hàm quét toàn bộ số dư và bút toán, nên chỉ chạy định kỳ hoặc khi điều tra.

## 2B.11. Luồng thượng nguồn và hạ nguồn

**Đầu vào của RR** (`source.triggerType`):

| Nguồn | Từ đâu | Kiểm ở `resolveSource` |
|---|---|---|
| `MANUAL_OTHER` | Người lập tự nhập | Không kiểm. |
| `STOCK_THRESHOLD` | Định mức tồn của sản phẩm theo kho (`product.stockThresholds`) | Không kiểm chứng từ; định mức dùng trong cảnh báo `STOCK_SUFFICIENT`. |
| `SALES_SHORTAGE` | Yêu cầu mua hàng của khách (`SalesOrder`, collection `sales_orders`) hoặc yêu cầu xuất kho (`warehouse_issue_requests`) | Kiểm quyền đọc, trạng thái và sản phẩm. Nguồn yêu cầu xuất phải lần được về dòng `SalesOrder`. Khi gửi duyệt, đối chiếu phiên bản nguồn. |
| `STOCKTAKE_LOW_STOCK` | Đợt kiểm kê `COMPLETED/CLOSED` cùng kho | Có `header.completedAt` và sản phẩm thuộc dòng kiểm kê hoặc snapshot kiểm kê. |

**Thiếu hàng theo yêu cầu của khách.** Khi lập yêu cầu hoặc sửa lịch giao, backend có thể giữ phần tồn khả dụng và ghi chú phần thiếu. `notifySalesShortage` tạo thông báo trong ứng dụng cho Owner và Kế toán đang hoạt động. Màn chi tiết tính tiến độ theo dòng từ lượng xuất đã ghi, lượng giao thất bại đã nhập lại, lượng đã hủy, lượng giữ còn lại và tồn khả dụng theo lô. Nhân viên vẫn lập RR bằng `createReplenishment`. Dòng RR lưu tham chiếu nguồn trong `details.source` và `sources[]` với `REPLENISHES_DEMAND`. Khi PO về, phiếu nhập cộng vào tồn chung ở bãi tiếp nhận. Lệnh nhập và BF03 không tạo phiếu giữ mới cho yêu cầu khách gắn nguồn. [Tạo yêu cầu](../../../src/modules/sales-orders/sales-create.service.js), [sửa lịch giao](../../../src/modules/sales-orders/sales-schedule.service.js), [tiến độ và thông báo](../../../src/modules/sales-orders/sales-progress.service.js).

**Cảnh báo tồn thấp.** `evaluateThresholds` lấy định mức riêng từ `product.stockThresholds`. Khi mức tối thiểu mặc định lớn hơn 0, hàm bổ sung các cặp sản phẩm và kho đã có bản ghi số dư của cửa hàng tại một vị trí trong kho và chưa có định mức riêng. `availableStocks` tính tồn cho cả danh sách và trả Map theo `productId:warehouseId`. `freeQuantities` gom truy vấn phiếu giữ, lệnh chuyển, bút toán thực chuyển và báo cáo lỗi để khấu trừ tồn. Kết quả dùng cho dashboard Owner và danh sách cảnh báo. `BELOW` khi tồn khả dụng dưới `minimumQty`, với `shortageQty = targetQty − availableQty`. `NEAR` hiển thị ngưỡng gần chạm theo cấu hình. Job quét chỉ gửi thông báo cho `BELOW`. `GET /api/stock-alerts` cần `inventory:read`. `POST /api/stock-alerts/scan` cần `product:update`. Người dùng lập RR với nguồn `STOCK_THRESHOLD` khi cần mua thêm. [Cảnh báo](../../../src/modules/stock-alerts/stock-alert.service.js), [truy vấn tồn](../../../src/modules/replenishments/replenishment.evaluation.js#L321), [route](../../../src/modules/dashboard/dashboard.routes.js), [cấu hình](../../../src/modules/settings/system-settings.service.js).

**Danh mục và tồn đầu.** `POST /api/products/import/preview` và `POST /api/products/import` dùng chung cơ chế đối chiếu sản phẩm theo hãng, SKU và màu. Lượt lưu tạo sản phẩm, lô và hệ số quy đổi mới trong cùng transaction. Kiểm nhận dùng lô `VERIFIED` theo sản phẩm và lưu quy cách thực tế của lô trên dòng. Tồn đầu tham chiếu danh mục có sẵn; từ 29/11/2026, khi xem trước hoặc lập phiếu tồn đầu theo đơn vị thùng, nếu quy đổi thùng cấp sản phẩm khác `piecesPerCarton` của lô thì `opening-stock/service.js` giữ nguyên lỗi 400 *"Quy đổi thùng cấp sản phẩm (x) khác quy cách lô L (y)"* thay vì ghi đè bằng *"Thiếu quy đổi..."*. Khi ghi phiếu tồn đầu, service cộng hàng `GOOD/STORE` vào ô `STORAGE` hợp lệ của kho đã chọn, ghi bút toán `OPENING` tại mốc chốt của kho và kiểm sức chứa. Một kho có thể có nhiều phiếu trước khi chốt. Các dòng cùng lô và ô được cộng tồn khi ghi từng phiếu. Phiếu tồn đầu dùng chung số dư và sổ cái với nhập mua, nên hàng trong ô đủ điều kiện góp vào tồn khả dụng của RR tại 2.1. [Import danh mục](../../../src/modules/products/product-import.service.js), [ghi tồn đầu](../../../src/modules/opening-stock/service.js), [hợp đồng import và tồn đầu](../08_api/EXCEL_AND_OPENING_STOCK.md#catalogue-import-and-partial-opening-stock-27112026).

**Vị trí và sức chứa.** Lưu sơ đồ kho có thể tạo `WarehouseLocation` từ ô mới nếu người thao tác có `warehouse_location:create`. Backend gán loại vị trí từ chức năng khu, chẳng hạn `RECEIVING` cho khu nhận và `STORAGE` cho khu lưu trữ, rồi bật `isPickable` cho ô lưu trữ mới. Khi đồng bộ kích thước một ô đã gắn với vị trí, backend kiểm khóa kiểm kê, lệnh chuyển đang mở và sức chứa của hàng hiện có. Phiếu nhập mua, BF03 và RR đọc dữ liệu vị trí từ danh mục kho. [Lưu sơ đồ](../../../src/modules/warehouse-stock/layout.js), [đồng bộ vị trí](../../../src/modules/warehouse-stock/service.js#L153).

**Các module khác dùng chứng từ của quy trình:**

| Module | Dùng gì | Ghi chú |
|---|---|---|
| Chuyển vị trí BF03 | Số dư ở bãi tiếp nhận do phiếu nhập tạo | Phần 2.11–2.15, 2B.9. |
| Báo cáo hàng lỗi ([`createDefect`](../../../src/modules/return-workflows/native.service.js#L22)) | Dòng phiếu nhập mua (`sourceKind: 'RECEIPT'`) và số dư vật lý cùng kho, cùng lô | Lệnh kiểm dòng nguồn có tồn tại và số dư có lượng chưa bị chặn. `itemById` kiểm kho, còn nhánh `RECEIPT` chưa có bộ lọc riêng theo trạng thái của phiếu nguồn. Hàng bị giữ làm giảm `freeQuantity` và có thể chặn đảo phiếu. |
| Trả nhà cung cấp ([`createSupplierReturn`](../../../src/modules/return-workflows/native.service.js#L315)) | Dòng `PurchaseReceipt` `POSTED` hoặc `CustodyReceipt` NCC `POSTED` | Phiếu nhập mua lần về PO để kiểm NCC. Với phiếu giữ hộ, kiểm chủ hàng NCC. Đề nghị giữ riêng hạn mức theo chứng từ nguồn và lượng vật lý theo số dư cùng lô. |
| Cảnh báo tồn thấp, dashboard Owner | `availableStocks` | Dùng cùng điều kiện tồn khả dụng của RR ở 2.1. |
| Báo cáo vận hành ([operational-reports.service.js](../../../src/modules/operational-reports/operational-reports.service.js)) | Nhóm `purchases` (PO + phiếu nhập `POSTED`), `receipts` | Owner và Kế toán. Từ 23/11/2026 lượng chưa nhận trừ thêm lượng chốt thiếu và không ép PO `CLOSED` về 0 ([OPERATIONAL_REPORTS](../08_api/OPERATIONAL_REPORTS.md)). |
| Nhà cung cấp ([supplier.service.js](../../../src/modules/suppliers/supplier.service.js)) | Danh sách PO, phiếu nhập mua, trả NCC của một NCC | |
| Tồn kho và lịch sử movement ([warehouse-stock/service.js](../../../src/modules/warehouse-stock/service.js)) | Mọi `stock_transactions` của kho, gồm bút toán luồng này sinh ra: `PURCHASE_RECEIPT`, `CUSTODY_RECEIPT`, `CUSTODY_RELEASE`, `REVERSAL`, `RELOCATE` | Liên kết ngược về chứng từ nguồn khi người xem có quyền đọc loại chứng từ đó. |
| Chuyển liên kho BF04 ([transfer.service.js](../../../src/modules/transfers/transfer.service.js)) | Tồn theo lô tại kho nguồn, các phần giữ hàng và vị trí khả dụng | Có hồ sơ điều chuyển và luồng nhận riêng. Dùng chung số dư, sổ cái và điều kiện khóa kiểm kê với luồng nhập mua. |
| Truy vết theo lô ([native.trace.js](../../../src/modules/return-workflows/native.trace.js)) | Phiếu có `items.lotId` trùng và bút toán có dòng nguồn tương ứng | `GET /api/lots/:id/trace/records` kiểm `stock_movement:read` và phạm vi dữ liệu. Với Kế toán, danh sách model chỉ gồm chứng từ mua, nhập, giữ hộ và trả NCC. Kết quả theo lô có thể gồm nhiều phiếu cùng lô. |
| Đánh giá RR | `incomingPurchaseOrders`, `openRequests` đọc PO và phiếu nhập `POSTED` | Mục 2.1. |

Khi xử lý trả NCC (cập nhật 28/11/2026), yêu cầu trả NCC có thể lưu ở trạng thái nháp (`DRAFT`, chưa tạo giữ hàng/claim và không chặn sửa kiểm nhận ở 2B.5 hay trừ `returnAvailableQty` ở 2B.4.5), có bước kiểm hàng trước khi xuất (`preDispatchInspections`), sinh phiếu xuất nháp (`SupplierReturnIssue` cho hàng cửa hàng hoặc `CustodyRelease` cho hàng giữ hộ qua `posting-draft` / `posting-draft/cancel`), hỗ trợ đảo phiếu xuất trả (`reversals`), và cho phép Kế toán chốt thiếu khi đóng (`shortClose: true` → `shortClosedQty`). Khi ghi ACK trên dòng đã giao, tiền tố `XNNCC` lấy chung một dãy số từ cả hai loại phiếu và thao tác cấp mã giữ khóa kho trong transaction. Bước đóng kiểm lượng đã giao khớp thỏa thuận (sau khi tính phần từ chối/chốt thiếu hợp lệ) và toàn bộ số đã giao có phản hồi `ACCEPTED` còn hiệu lực. [Xử lý trả NCC](../../../src/modules/return-workflows/native.service.js), [cấp số ACK](../../../src/shared/utils/document-number.js), [hợp đồng trả hàng](../08_api/RETURN_WORKFLOWS_NATIVE.md).

**Thông báo:** mỗi lệnh qua `command()` ghi một `SystemEvent` `handlerCode: 'BUSINESS_NOTIFICATION'` `PENDING`. [Notification worker](../../../src/modules/notifications/worker.js) chỉ xử lý mã lệnh có trong [quy tắc thông báo](../../../src/modules/notifications/rules.js), từ thời điểm bắt đầu được cấu hình và bỏ qua sự kiện demo. Các quy tắc của luồng này: `CREATE_REPLENISHMENT`/`SUBMIT_REPLENISHMENT` (khi `SUBMITTED` ⇒ người có `replenishment_request:approve`), `REVIEW_REPLENISHMENT` (người lập; khi `APPROVED` thêm `purchase_order:create`), `CONFIRM_PURCHASE_ORDER`, `RESCHEDULE_PO_EXPECTED_ON`, `REOPEN_PURCHASE_ORDER` (người có `goods_receipt_inspection:create`), `POST_PURCHASE_CUSTODY` (`purchase_custody:decide`), `DECIDE_PURCHASE_CUSTODY` (`purchase_custody:execute`). Kiểm nhận, ghi nhập, đảo phiếu, chốt thiếu và chuyển vị trí không có quy tắc nên không sinh thông báo.

**Frontend** (checkout `fe` cạnh `be`, không liên kết vì nằm ngoài repo này): `fe/src/features/replenishments`, `purchase-orders`, `receiving` (tách ngày 25/11/2026: `receivingApi.ts`, `receivingMappers.ts`, `PurchaseEvidenceField.tsx`), `inspections`, `receipts`, `custody`, `location-moves`, `supplier-returns`.

## 2B.12. Sản phẩm và lô

Sản phẩm giữ đơn vị gốc, kích thước một viên và định mức theo kho. Lô thuộc một sản phẩm và giữ số viên/thùng, kích thước ngoài của thùng, `tone` và `calibre`. RR đọc danh mục để tính nhu cầu, PO dùng hệ số đặt hàng và kho kiểm nhận theo lô thực nhận. [Product](../../../src/models/product.model.js), [ProductBatch](../../../src/models/product-batch.model.js).

| API | Quyền | Xử lý chính |
|---|---|---|
| `GET /api/products` | `product:read` | Lọc trạng thái, ngành hàng hoặc tìm theo SKU, tên, hãng. |
| `GET /api/products/options` | `product:read` | Lấy ngành hàng, kho và UOM đang hoạt động cho form. |
| `GET /api/products/:id` | `product:read` | Đọc sản phẩm và `currentConversions`. Chi tiết không nhận `batchId`. |
| `POST /api/products` | `product:create` | Tạo một sản phẩm, có thể kèm quy đổi cấp sản phẩm, định mức theo kho và ảnh. |
| `PUT /api/products/:id` | `product:update` | Sửa thông tin danh mục theo `expectedUpdatedAt`. |
| `PATCH /api/products/:id/status` | `product:update` | Đổi `isActive`, yêu cầu lý do và `expectedUpdatedAt`. |
| `GET /api/products/:id/warehouse-policies`, `PUT /api/products/:id/warehouse-policies/:warehouseId` | `product:update` | Đọc định mức và lưu mức tối thiểu, mức mục tiêu theo đơn vị gốc. Khi lưu, kiểm kho đang hoạt động và quyền truy cập kho. |
| `POST /api/products/import/preview`, `POST /api/products/import` | `product:create`, thêm `product_lot:create` khi có dòng lô | Xem trước và tạo hàng loạt sản phẩm, lô và quy đổi mới. Chi tiết ở 2B.11. |
| `GET /api/products/:id/conversions`, `POST /api/products/:id/conversions` | Đọc bằng `product:read`, thêm phiên bản bằng `product:update` | Xem lịch sử và thêm hệ số có hiệu lực theo sản phẩm hoặc lô. Xem 2B.15. |

Các thao tác sản phẩm đi từ route qua controller đến service. Quyền mặc định cho Owner tạo và cập nhật sản phẩm. [Route](../../../src/modules/products/product.routes.js), [service](../../../src/modules/products/product.service.js), [quyền mặc định](../../../src/seeds/data/permissions.data.js).

1. **Tạo sản phẩm.** `createProduct` kiểm ngành hàng và đơn vị gốc đang hoạt động, rồi lưu `Product` với `isActive: true`. Khóa định danh là **hãng + SKU + màu**. Mỗi quy đổi khai tay và định mức gửi kèm được xử lý trong transaction tạo sản phẩm. `syncAreaConversions` bổ sung hệ số diện tích đủ điều kiện. [Tạo sản phẩm](../../../src/modules/products/product.service.js#L220).
2. **Sửa hoặc ngừng sử dụng.** API giữ cố định SKU, hãng, màu, `baseUnit` và `wholeBaseUnits`. Đổi chiều dài hoặc chiều rộng có thể sinh phiên bản quy đổi diện tích mới nếu bản mới nhất do hệ thống tự sinh và hệ số thay đổi. `updateCatalogue` so `expectedUpdatedAt` với bản hiện tại và trả 409 nếu lệch. Lệnh đổi trạng thái ghi lý do vào audit. PO kiểm sản phẩm đang hoạt động khi lập hoặc sửa nháp và khi phát hành. [Sửa sản phẩm](../../../src/modules/products/product.service.js#L329), [đổi trạng thái](../../../src/modules/products/product.service.js#L387), [kiểm khi phát hành PO](../../../src/modules/purchase-orders/purchase-order.commands.js#L399-L403).
3. **Tạo và xác minh lô.** `POST /api/lots` cần `product_lot:create`. `PUT /api/lots/:id` cần `product_lot:update` và `expectedUpdatedAt`. Service kiểm khóa duy nhất `productId + manufacturerLot`. Khi lô `VERIFIED`, `syncLotConversions` đồng bộ hệ số cho các UOM đánh dấu `isCarton`. Lô đã có tham chiếu chứng từ hoặc tồn bị khóa các trường nhận diện và quy cách, gồm mã lô, tone, calibre, số viên/thùng và kích thước thùng. Route đọc gồm `GET /api/lots`, `GET /api/lots/:id` và `GET /api/lots/:id/movements`. Route movement cần thêm `stock_movement:read`. [Route lô](../../../src/modules/lots/lot.routes.js), [tạo lô](../../../src/modules/lots/lot.service.js#L178), [sửa lô](../../../src/modules/lots/lot.service.js#L208).

## 2B.13. Nhà cung cấp

Nhà cung cấp (NCC) có mã định danh, thông tin liên hệ và trạng thái `ACTIVE`, `SUSPENDED` hoặc `TERMINATED`. Kế toán có quyền mặc định tạo và sửa NCC. Owner có quyền mặc định đổi trạng thái. Cả hai vai trò có quyền đọc theo seed. [Schema](../../../src/models/supplier.model.js), [quyền mặc định](../../../src/seeds/data/permissions.data.js).

| API | Quyền | Xử lý chính |
|---|---|---|
| `GET /api/suppliers`, `GET /api/suppliers/:id` | `supplier:read` | Danh sách lọc theo trạng thái hoặc tìm theo mã, tên. Chi tiết đọc theo ID. |
| `GET /api/suppliers/names` | `supplier:read` | Lấy ID và tên của NCC `ACTIVE`. |
| `POST /api/suppliers` | `supplier:create` | Chuẩn hóa mã bằng cách cắt khoảng trắng và viết hoa, lưu trạng thái `ACTIVE` và audit. Mã trùng trả 409 với lỗi ở `body.code`. |
| `PUT /api/suppliers/:id` | `supplier:update` | Sửa tên, liên hệ, điện thoại, email, địa chỉ, mã số thuế và ghi chú. Yêu cầu `expectedUpdatedAt`. Mã NCC cố định. |
| `PATCH /api/suppliers/:id/status` | `supplier:activate` | Lưu trạng thái, lý do và audit theo `expectedUpdatedAt`. |
| `GET /api/suppliers/:id/history` | `supplier:read` | Đọc audit theo NCC. |
| `GET /api/suppliers/:id/documents?kind=…` | `supplier:read` cùng quyền đọc loại phiếu | Hỗ trợ `PO`, `GR_PURCHASE` và `SUPPLIER_RETURN`. Trả thông tin tóm tắt của phiếu. Service giới hạn kho với vai trò ngoài Owner và Kế toán. |

Khi lập hoặc sửa PO nháp, `draftItems` chỉ nhận NCC `ACTIVE`. PO lưu `header.supplierId` cùng bản chụp mã, tên và số điện thoại trong `header.supplierSnapshot`. Phát hành PO kiểm lại NCC hiện còn `ACTIVE`. Khi hàng đến, backend lấy NCC từ PO để tạo hồ sơ hàng đến. Nhánh trả NCC kiểm phiếu nhập thuộc PO của đúng NCC hoặc phiếu giữ hộ thuộc đúng chủ hàng. Xem 2B.8 và 2B.11. [Route NCC](../../../src/modules/suppliers/supplier.routes.js), [service NCC](../../../src/modules/suppliers/supplier.service.js), [lệnh PO](../../../src/modules/purchase-orders/purchase-order.commands.js), [tạo kiểm nhận](../../../src/modules/goods-inspections/goods-inspection.service.js#L194).

## 2B.14. Đơn vị tính

`Uom` định nghĩa mã, tên, trạng thái và loại đơn vị. `Product.baseUnit` lưu **mã** UOM. Bản ghi `Conversion` dùng `uomId` để gắn hệ số cho một sản phẩm hoặc lô. `areaMm2` là số mm² trên một đơn vị diện tích. Ví dụ `1000000` cho m². `isCarton` phân biệt đơn vị thùng. [Schema UOM](../../../src/models/uom.model.js), [schema quy đổi](../../../src/models/conversion.model.js).

| API | Quyền | Xử lý chính |
|---|---|---|
| `GET /api/uoms` | `uom:read` | Phân trang, lọc tùy chọn theo `isActive`. |
| `GET /api/uoms/:id` | `uom:read` | Đọc đơn vị theo ID. |
| `POST /api/uoms` | `uom:create` | Nhận `code`, `name` và `areaMm2` dương dạng chuỗi nếu có. Mã chuẩn hóa viết hoa. Mã trùng trả 409. |
| `PUT /api/uoms/:id` | `uom:update` | Chỉ sửa tên, theo `expectedUpdatedAt`. |
| `PATCH /api/uoms/:id/status` | `uom:activate` | Cập nhật `isActive` với lý do và `expectedUpdatedAt`. |

Các route UOM kiểm quyền trong handler sau Zod. Quyền tạo, sửa và đổi trạng thái mặc định thuộc Owner. Mã và `areaMm2` cố định sau khi tạo. API CRUD hiện không có trường thiết lập `isCarton`. Đơn vị tạo qua API lấy mặc định `false`. Danh mục seed có đơn vị thùng với cờ này. Thêm UOM diện tích chỉ tạo bản ghi UOM và audit. Sản phẩm cũ lấy hệ số khi được cấu hình riêng hoặc khi chạy cơ chế đồng bộ của sản phẩm. [Route UOM](../../../src/modules/uoms/uom.routes.js), [seed đơn vị](../../../src/seeds/rebuild/data.js), [đồng bộ hệ số](../../../src/shared/utils/conversions.js).

## 2B.15. Quy đổi và làm tròn số lượng

`basePerUnit` là số **đơn vị gốc trên một đơn vị nhập**. Ví dụ `4` có nghĩa 1 thùng = 4 viên. Backend dùng số thập phân chính xác qua `ExactDecimal` và lưu `qtyBase` để tính tồn, hạn mức duyệt, lượng còn phải giao và bút toán. Dòng chứng từ lưu `enteredUnit`, `enteredQty`, `baseUnitSnapshot`, `baseUnitsPerUnit`, `qtyBase` và ảnh đóng gói khi có lô. [Kiểu số](../../../src/models/model-utils.js), [schema dòng](../../../src/models/document-item.schema.js).

### Hệ số có hiệu lực và lịch sử

- **Thêm phiên bản.** `POST /api/products/:id/conversions` nhận `uomId`, `basePerUnit` dạng chuỗi với tối đa 12 chữ số thập phân, `validFrom` và tùy chọn `productBatchId`, `verificationReference`. Service kiểm UOM và sản phẩm đang hoạt động, từ chối tạo hệ số cho chính đơn vị gốc. Mốc mới phải sau mốc mới nhất trong cùng bộ `productId + productBatchId + uomId`. Kho lưu phiên bản cũ để đọc lịch sử. Nếu cấu hình thùng cho lô, lô phải `VERIFIED`, hệ số khớp `piecesPerCarton` và mốc hiệu lực không ở tương lai. [Validation](../../../src/modules/products/product.validation.js), [ghi hệ số](../../../src/shared/utils/conversions.js).
- **Đọc để lập phiếu.** `resolveConversion` kiểm UOM theo mã rồi dùng hệ số `1` cho đơn vị gốc. Với đơn vị khác, quy đổi dự phòng hai chiều (29/11/2026): đã chọn lô thì lấy bản của lô (`validFrom ≤ now`, mới nhất theo `validFrom` giảm dần rồi `_id` giảm dần), thiếu mới rơi về cấp sản phẩm (đơn vị thùng phải khớp `piecesPerCarton` của lô, khác thì báo 400); chưa chọn lô thì đơn vị thùng của RR/PO lấy bản cấp lô mới nhất trước (30/11/2026), còn lại lấy cấp sản phẩm trước (`validFrom` giảm dần, `_id` giảm dần). [Tra hệ số](../../../src/shared/utils/conversions.js#L25).
- **Đọc để hiển thị.** `GET /api/products/:id` trả `currentConversions` từ lô `VERIFIED` mới nhất. Nếu lô đó chưa có hệ số hiện hành của UOM đang hoạt động, API chuyển cả kết quả sang cấp sản phẩm. `GET /api/products/:id/conversions` đọc lịch sử, có thể lọc bằng `uomId` và `productBatchId`. Dùng `productBatchId=null` để lấy cấp sản phẩm. [Đọc danh mục](../../../src/modules/products/product.service.js#L186), [đọc lịch sử](../../../src/modules/products/product.service.js#L520).

### Ba phép tính cần phân biệt

| Bước | Công thức và điều kiện | Ví dụ |
|---|---|---|
| Tự sinh hệ số diện tích | `basePerUnit = roundHalfUp(areaMm2 ÷ (lengthMm × widthMm), 12)`. Áp dụng cho UOM diện tích đang hoạt động khi đơn vị gốc tồn tại và thuộc loại thường. | Gạch `600 × 600 mm`, `1 m² = 1.000.000 mm²` → `2.777777777778` viên/m². |
| Quy đổi lượng nhập sang lượng gốc | Tính `enteredQty × factor`. Chỉ áp dụng `ceil(roundHalfUp(tích, 6))` nếu đơn vị nhập là diện tích, khác đơn vị gốc và sản phẩm có `wholeBaseUnits = true`. Các trường hợp còn lại giữ tích để kiểm theo quy tắc của chứng từ. | `10 m² × 2.777777777778` → `27,777778` sau làm tròn 6 chữ số → **28 viên**. `0,36 m²` ra **1 viên** vì tích rất gần `1` được làm tròn về `1` trước khi lấy `ceil`. |
| Chuẩn hóa lượng diện tích lưu trên phiếu | Khi áp dụng quy tắc nguyên viên của diện tích, lấy `roundHalfUp(qtyBase ÷ factor, 6)`. Tính lại chiều xuôi và kiểm kết quả bằng đúng `qtyBase`. Nếu lệch, BE trả lỗi xác thực. | Nhập `10 m²` theo ví dụ trên thì lưu `enteredQty = "10.08"` và `qtyBase = "28"`. |

Phần thập phân trong JSON dùng dấu chấm. `makeItem` yêu cầu lượng gốc dương, nhỏ hơn `10^14`, tối đa 6 chữ số thập phân và nguyên nếu sản phẩm đặt `wholeBaseUnits = true`. Trường hợp quy đổi đơn vị thường ra lượng gốc lẻ của sản phẩm nguyên viên bị từ chối. [Công thức](../../../src/shared/utils/conversions.js#L170), [kiểm lượng và lưu dòng](../../../src/shared/utils/document-items.js#L19).

### Quy đổi qua từng chứng từ

| Chặng | Hệ số và lượng được dùng |
|---|---|
| **RR lập hoặc sửa nháp** | `makeItem` tra hệ số. Khi sửa cùng sản phẩm, UOM và lô, dùng snapshot của dòng cũ. Nhập theo thùng phải là số thùng nguyên. Lượng diện tích lưu theo phép chuẩn hóa ở trên. |
| **RR duyệt** | Owner gửi `approvedQtyBase`. Lượng duyệt tối đa bằng lượng đề nghị. Với dòng thùng, lượng duyệt phải chia hết cho hệ số trên RR. Với dòng diện tích thuộc quy tắc nguyên viên, backend kiểm lượng duyệt có thể biểu diễn bằng lượng diện tích 6 chữ số và quy đổi lại chính xác. |
| **PO lập hoặc sửa nháp** | Sửa nháp giữ đơn vị của dòng thì giữ hệ số đã lưu trên PO. Còn lại: Dùng snapshot của RR nếu chọn cùng UOM với RR. Nếu chọn UOM khác RR, bỏ lô và gọi `resolvePurchaseConversion(product, null, uomCode, session)` — đơn vị thùng ưu tiên quy đổi cấp lô mới nhất rồi cấp sản phẩm và lưu quy cách; đơn vị khác ưu tiên cấp sản phẩm. Khi sửa bỏ `uomCode`, giữ UOM đã lưu trên PO rồi vẫn chọn hệ số theo hai quy tắc vừa nêu. `draftItems` kiểm phần còn lại theo lượng gốc (dòng thùng làm tròn bằng thùng của chính nó) và dùng `groupWithinApproved` cho cả nhóm PO chưa hủy của dòng RR. Xem mục 2.5. Từ 30/11/2026, PO tách riêng `priceUnit` (đơn vị gốc hoặc đơn vị diện tích không phải thùng) và lưu `priceUnitsPerBase` qua `resolvePurchasePriceFactor`; PO lưu lượng diện tích đã chuẩn hóa và tính `lineAmount = roundHalfUp(unitPurchasePrice × qtyBase × priceUnitsPerBase, 6)`. |
| **PO phát hành** | Kiểm lại lượng trên snapshot của PO với quyết định duyệt RR. |
| **Kiểm nhận** | Chọn lô thật. Kho đếm theo hộp nguyên hoặc theo đơn vị gốc. `LOOSE` phải nhập theo đơn vị gốc dùng để đếm hàng rời. Với `SEALED`, lượng gốc phải là bội số của quy cách hộp. Sửa cùng sản phẩm, lô và mã giữ quy đổi của dòng kiểm. Với lựa chọn mới, mã đã tắt chỉ được dùng khi chính dòng PO đang mở nhận dùng mã đó, mã là đơn vị gốc hoặc hộp và còn quy đổi hiệu lực cho lô thực nhận. [Quy tắc trên form Kiểm hàng](../08_api/GOODS_RECEIPTS.md#lựa-chọn-trên-form-kiểm-hàng). |
| **Ghi phiếu nhập và BF03** | Phiếu nhập lấy lượng gốc từ kết quả kiểm. BF03 đọc lượng và kiện ở số dư đã ghi, xác nhận lượng thực chuyển bằng số nguyên theo đơn vị gốc. Phần chuyển theo thùng nguyên tuân theo số viên/thùng của kiện. |
| **Tồn đầu** | Chọn đơn vị gốc hoặc thùng. Lượng nhập dạng thùng lẻ có thể tách thành thùng nguyên và phần rời theo đơn vị gốc khi lượng gốc hợp lệ. Nếu quy đổi thùng cấp sản phẩm khác `piecesPerCarton` của lô, service giữ nguyên lỗi 400 lệch quy cách. Xem hợp đồng tồn đầu ở 2B.11. |

**Ví dụ trần thùng.** RR duyệt **10 viên** trên dòng tính theo viên. Đổi sang thùng **4 viên/thùng**, PO **3 thùng = 12 viên** được phép vì 2 thùng chỉ phủ 8 viên. PO **4 thùng** bị từ chối vì 3 thùng đã phủ đủ. PO **2,5 thùng** bị từ chối vì số thùng phải nguyên. Nếu chọn lô thực nhận **3 viên/thùng**, kiểm nhận **3 thùng** ghi **9 viên**. Với PO đặt 12 viên và chưa chốt thiếu, ghi nhập 9 viên để lại **3 viên** phải giao. [Lệnh RR](../../../src/modules/replenishments/replenishment.commands.js), [lệnh PO](../../../src/modules/purchase-orders/purchase-order.commands.js), [kiểm trần thùng](../../../src/shared/utils/conversions.js#L202), [kiểm nhận](../../../src/modules/goods-inspections/goods-inspection.service.js#L70).

**Ví dụ trần diện tích.** RR duyệt **278 viên** gạch 600 × 600 mm. Đặt **100,08 m²** quy đổi ra 278 viên và nằm trong hạn mức. Đặt **100,09 m²** quy đổi ra 279 viên và bị từ chối. Khi giá tính theo m², lượng dùng tính tiền là lượng gốc nhân hệ số `priceUnitsPerBase`. [Lập dòng PO](../../../src/modules/purchase-orders/purchase-order.commands.js#L104).

### Ví dụ xuyên suốt từ RR theo m² đến nhập theo lô

Gạch 600 × 600 mm có đơn vị gốc là viên và `wholeBaseUnits = true`. Hệ số diện tích là **2,777777777778 viên/m²**. Quy đổi thùng cấp sản phẩm là **8 viên/thùng**. Lô thực nhận đã xác minh có **6 viên/thùng**. PO có một dòng và chưa chốt thiếu.

| Bước | Người dùng nhập hoặc chọn | Lượng lưu và tác động |
|---|---|---|
| 1. Lập RR | Nhân viên nhập **10 m²**. | BE quy đổi lên **28 viên**, rồi chuẩn hóa diện tích. Dòng RR lưu `enteredUnit` là đơn vị m², `enteredQty = "10.08"`, `baseUnitsPerUnit = "2.777777777778"` và `qtyBase = "28"`. |
| 2. Duyệt RR | Owner duyệt **27 viên** và nhập lý do giảm trên dòng. | RR lưu thêm `items[].approvedQtyBase = "27"`. Lịch sử duyệt lưu `itemDecisions[].approvedQtyBase = "27"`. Dòng đề nghị vẫn có `enteredQty = "10.08"` và `qtyBase = "28"`. |
| 3. Lập và phát hành PO | Kế toán đổi đơn vị sang thùng và đặt **4 thùng**. | Dòng PO lưu `enteredUnit` là đơn vị thùng, `enteredQty = "4"`, `baseUnitsPerUnit = "8"` và `qtyBase = "32"`. Mức 32 viên hợp lệ vì **3 thùng chỉ có 24 viên**, chưa đủ 27 viên đã duyệt. Sau phát hành, PO ở `OPEN` và còn phải giao 32 viên. |
| 4. Lập phiếu kiểm nhận | Kho chọn lô thực nhận **6 viên/thùng** và đếm **4 thùng nguyên**. | Dòng hàng đến và dòng kiểm nhận lưu `enteredQty = "4"`, `baseUnitsPerUnit = "6"`, `qtyBase = "24"` và `packagingSnapshot.baseUnitsPerPackage = "6"`. Phiếu kiểm nháp chưa giữ hạn mức PO và chưa cộng tồn. |
| 5. Xác nhận kiểm nhận | Kho xác nhận cả **24 viên** là `GOOD/ACCEPT` và chọn bãi tiếp nhận. | Phiếu nhập mua `DRAFT` lưu `enteredQty = "4"`, `baseUnitsPerUnit = "6"` và `qtyBase = "24"`. Khi đọc PO, backend tính đã ghi nhập **0**, cam kết nháp **24**, còn phải giao **32** và còn được phép nhận thêm **8 viên**. |
| 6. Ghi phiếu nhập mua | Kho ghi nhập phiếu nháp. | Phiếu sang `POSTED`. Bút toán ghi **24 viên** vào bãi tiếp nhận. Khi đọc PO, backend tính đã ghi nhập **24**, cam kết nháp **0** và còn phải giao **8 viên**. PO sang `PARTIAL`. |

Cùng đếm **4 thùng**, lượng đặt là **32 viên** theo hệ số cấp sản phẩm, còn lượng ghi nhập là **24 viên** theo quy cách lô. Phần phải giao còn lại tính theo `outstandingQtyBase = 32 − 24 − 0 = 8` viên. [Duyệt RR](../../../src/modules/replenishments/replenishment.commands.js#L558), [lập PO](../../../src/modules/purchase-orders/purchase-order.commands.js#L260), [kiểm nhận](../../../src/modules/goods-inspections/goods-inspection.service.js#L70), [ghi nhập](../../../src/modules/goods-receipts/purchase-receipt.service.js#L30), [tính lượng PO](../../../src/modules/purchase-orders/purchase-order.service.js#L11).

#### Nhánh A. NCC giao bổ sung đủ 8 viên

Kho lập lượt hàng đến và phiếu kiểm nhận mới trên **cùng dòng PO**. Giả sử NCC giao đúng **1 thùng nguyên và 2 viên rời** thuộc cùng lô 6 viên/thùng. Kho ghi hai dòng theo bao bì thực tế và chọn `GOOD/ACCEPT` cho cả hai.

| Dòng kiểm | Đơn vị và lượng nhập | Số lượng lưu trên dòng |
|---|---|---|
| Thùng nguyên (`SEALED`) | **1 thùng** | `enteredQty = "1"`, `baseUnitsPerUnit = "6"`, `qtyBase = "6"`. |
| Viên rời (`LOOSE`) | **2 viên** | `enteredQty = "2"`, `baseUnitsPerUnit = "1"`, `qtyBase = "2"`. |

| Bước | Trạng thái chứng từ | Lượng PO sau thao tác, tính theo viên |
|---|---|---|
| 7A. Lưu lượt giao bổ sung | Hàng đến và kiểm nhận đều `DRAFT`. PO vẫn `PARTIAL`. | Đã ghi nhập **24**, cam kết trên phiếu nhập nháp **0**, còn phải giao **8**, còn được phép nhận thêm **8**. |
| 8A. Xác nhận kiểm nhận | Chọn bãi tiếp nhận cho cả hai dòng. Hàng đến sang `RECORDED`, kiểm nhận sang `CONFIRMED`, phiếu nhập mua mới ở `DRAFT`. Phiếu nhập giữ hai dòng **6 + 2 viên**. PO vẫn `PARTIAL`. | Đã ghi nhập **24**, cam kết nháp **8**, còn phải giao **8**, còn được phép nhận thêm **0**. |
| 9A. Ghi phiếu nhập bổ sung | Phiếu nhập sang `POSTED` và cộng **8 viên** vào bãi tiếp nhận. PO sang `COMPLETED`. | Đã ghi nhập **32**, cam kết nháp **0**, chốt thiếu **0**, còn phải giao **0**. |

Nếu NCC mang **2 thùng nguyên** của lô này, lượng đếm là **12 viên**. Lệnh xác nhận chặn nhận sở hữu cả 12 viên vì PO chỉ còn hạn mức 8 viên. Kho ghi thùng nguyên và viên rời theo đúng bao bì thực tế của lượng được nhận. [Đếm và quy đổi theo lô](../../../src/modules/goods-inspections/goods-inspection.service.js#L70), [kiểm hạn mức khi xác nhận](../../../src/modules/goods-inspections/goods-inspection.service.js#L277), [cập nhật trạng thái khi ghi nhập](../../../src/modules/goods-receipts/purchase-receipt.service.js#L120).

#### Nhánh B. NCC ngừng giao 8 viên còn lại

Kế toán chốt đủ **8 viên** trên dòng PO đang `PARTIAL`. Lệnh yêu cầu xử lý hết phiếu kiểm nhận nháp trước. Lượng được chốt tối đa bằng lượng còn phải giao trừ lượng cam kết trên phiếu nhập nháp. Trong ví dụ này, cả hai loại nháp đều đã được xử lý và lượng cam kết còn **0**.

| Bước | Thao tác và trạng thái | Lượng PO sau thao tác, tính theo viên |
|---|---|---|
| 7B. Kiểm trước khi chốt | Đọc phiên bản hiện tại của PO `PARTIAL` và xác nhận 8 viên chưa được cam kết. | Đã đặt **32**, đã ghi nhập **24**, cam kết nháp **0**, chốt thiếu **0**, còn phải giao **8**. |
| 8B. Chốt thiếu | Gọi `POST /api/purchase-orders/:id/close-remainder` với `expectedVersion`, `operationKey`, lý do và `lines: [{ poLineId, qtyBase: "8" }]`. Bằng chứng là tùy chọn. | BE lưu `items[].cancelledRemainderQtyBase = "8"`. Đã đặt **32**, đã ghi nhập **24**, chốt thiếu **8**, còn phải giao **0** theo phép tính `32 − 24 − 8`. |
| 9B. Kết quả | PO sang `CLOSED` và lưu thời điểm đóng, lý do cùng audit. Phiếu nhập đợt đầu vẫn ở `POSTED`. | Tồn ghi từ PO vẫn là **24 viên**. |

[Kiểm điều kiện chốt thiếu](../../../src/modules/purchase-orders/purchase-order.commands.js#L462), [lệnh chốt thiếu](../../../src/modules/purchase-orders/purchase-order.commands.js#L492), [tính số lượng theo dòng PO](../../../src/modules/purchase-orders/purchase-order.service.js#L11).

---


# Phần 3 — Các điểm cần lưu ý / Rủi ro tiềm ẩn

Các điểm dưới đây rút ra từ đọc code. Lượt cập nhật 24/11/2026 chạy bộ test hiện có của luồng (Phần 4); các test đó kiểm hành vi đúng của lệnh, **không** có test riêng cho từng rủi ro dưới đây. Điểm 30–34 là giới hạn đã biết, ghi trong [change_logs.md](../../change_logs.md) mục 23/11/2026 hoặc thấy khi đối chiếu code.

### 3.1. Giao dịch và đồng thời

1. **Lệnh nghiệp vụ ghi cùng transaction.** `command` gom chứng từ, tồn, sổ cái, biên nhận và audit của thao tác trong MongoDB. Upload bằng chứng là request riêng, tải file lên storage trước khi gắn vào chứng từ. Dữ liệu từ các màn đọc như `locationMovementOptions` và `inspectionContext` có thể thay đổi trước khi người dùng gửi lệnh. Service kiểm lại điều kiện ghi khi xử lý lệnh.
2. **`withTransaction` có thể chạy lại `work` nhiều lần** khi xung đột ghi. Code trong `work` hiện không có tác dụng phụ ngoài DB, nhưng nếu sau này thêm gửi email/gọi API bên ngoài vào trong `work` thì sẽ bị gửi trùng. Dùng `SystemEvent` (outbox) thay vì gọi trực tiếp.
3. **Vòng `for` trong `command()` không bao giờ lặp lại** ([document-command.js:89](../../../src/shared/utils/document-command.js#L89)): nhánh `catch` hoặc `return` replay hoặc `throw`. Biến `attempt` vô tác dụng; việc thử lại thật sự nằm trong `transaction()`. Không sai, nhưng dễ gây hiểu nhầm khi đọc.
4. **Tạo `StockHoldingPoint`/`InventoryBalance` lần đầu đồng thời**: hai giao dịch cùng ghi tồn lần đầu vào cùng (vị trí, lô) có thể cùng `new ...().save()` ⇒ một bên lỗi 11000 trên unique index của balance. `transaction()` chỉ tự thử lại 11000 khi khóa là **mã phiếu**; `command()` chỉ cứu 11000 khi đã có biên nhận. Trong luồng này, `postReceipt` và `confirmLocationMovement` đều gọi `guardLocations` (nay kèm `guardWarehouses`) **trước** `balanceAt`, nên hai giao dịch cùng kho đã xung đột ghi ở bản ghi kho và được `withTransaction` chạy lại trước khi tới bước tạo balance. Rủi ro chỉ còn ở luồng nào tạo balance mà không khóa kho/vị trí trước. Đổi lại, khóa theo kho làm **mọi lệnh ghi tồn trong cùng kho** (nhập, chuyển, xuất, kiểm kê) chạy tuần tự; kho bận có thể thấy nhiều lượt thử lại hơn.
5. **Khóa lạc quan theo phiên bản.** FE gửi `expectedVersion`, `expectedPoVersion` hoặc `sourceBalanceVersion` theo schema của từng thao tác. Sau lỗi 409, tải lại dữ liệu và sinh khóa mới nếu payload đổi vì phiên bản mới. Quy tắc cho lệnh tạo phiếu ở mục 2B.1.
6. **Xác nhận chuyển vị trí có thể gặp xung đột phiên bản khi dùng chung số dư.** Phiếu nhập khác ghi cùng lô, chất lượng và chủ hàng tại cùng bãi có thể tăng `sourceBalanceVersion`. Khi xác nhận dòng dùng số dư đó, backend trả 409. Người lập có thể tải dữ liệu nguồn mới và sửa lệnh ở `OPEN`. Khi lệnh đã `PARTIAL`, người lập có thể hủy phần còn lại và lập lệnh mới cho lượng chưa chuyển. [Lệnh sửa](../../../src/modules/location-movements/location-movement.service.js#L408), [lệnh hủy](../../../src/modules/location-movements/location-movement.service.js#L439), [lệnh xác nhận](../../../src/modules/location-movements/location-movement.service.js#L469).

### 3.2. Toàn vẹn số liệu

7. **Hạn mức nhận được trừ khi xác nhận kiểm nhận.** Tổng số đếm của nhiều bản kiểm nháp có thể vượt phần PO còn được nhận. Lệnh xác nhận kiểm lại lượng `ACCEPT` và tạo phiếu nhập nháp để giữ hạn mức. Trong thời gian còn bản kiểm nháp, lệnh chốt thiếu bị chặn theo 2B.3.3.
8. **Dòng `GOOD` + `REJECT`** được chấp nhận ở `prepare()` nhưng ở `confirmInspection()` không đi vào phiếu nhập hay giữ hộ. Nếu hàng bị từ chối nhưng thực tế vẫn nằm trong kho (chờ NCC lấy), nó **không có trong tồn**, không chiếm sức chứa và không ai theo dõi được ngoài phiếu kiểm.
9. **Hàng mới ghi nhập vẫn nằm ngoài tồn khả dụng để bán.** Trong khoảng từ ghi nhập đến chuyển lên ô `STORAGE` đủ điều kiện, lượng đó nằm ngoài kết quả đánh giá RR và cảnh báo tồn thấp. Cảnh báo `INCOMING_PO` cũng chỉ tính lượng chưa nhập trên PO `OPEN/PARTIAL`. Vì thế hệ thống có thể báo tồn dưới ngưỡng ngay sau khi PO vừa nhận đủ. Xem 2.1 và 2B.11.
10. **Không còn gì theo dõi "hàng nhập chưa lên kệ".** Sau khi gỡ lệnh cất mua, phiếu nhập kết thúc ở `POSTED`; `receivingSummary` bỏ `unplacedReceiptLines/unplacedQtyBase`, hàng đợi bỏ `AWAITING_PUTAWAY`, đối soát bỏ `PLACEMENT_CAP`. Lệnh `RELOCATE` chỉ trỏ tới số dư, không trỏ tới phiếu nhập, nên hệ thống không trả lời được "phiếu PNM-... đã lên kệ bao nhiêu". Hàng có thể nằm ở bãi tiếp nhận vô thời hạn mà không có cảnh báo.
11. **Thùng không vừa ô kệ chỉ bị phát hiện lúc xác nhận.** Lệnh cất mua cũ gọi `estimateCartonCapacity` ngay khi **lập** lệnh. BF03 không kiểm lúc lập; việc kiểm nằm trong `verifyCapacity → checkBinCapacity` khi **xác nhận** (thùng nguyên phải vừa kích thước ô, tổng thể tích không vượt). Thủ kho có thể lập lệnh, mang hàng tới ô rồi mới bị từ chối.
12. **BF03 không ràng buộc loại vị trí hay chất lượng như lệnh cất cũ.** Đích có thể là `RECEIVING`, `STORAGE`, `STAGING`, `QUARANTINE` hoặc `CUSTODY`; nguồn có thể là số dư bất kỳ chất lượng/chủ hàng (kể cả hàng giữ hộ NCC). `moveStock` giữ nguyên lô, chất lượng và chủ hàng, nên tồn không bị đổi bản chất, nhưng hàng `GOOD` của cửa hàng có thể bị đặt vào ô `CUSTODY` mà không có cảnh báo.
13. **Lượng chuyển chỉ nhận số nguyên** (`/^\d+$/` ở `relocationItems`, `/^\d{1,14}$/` ở xác nhận và Zod). Sản phẩm có `wholeBaseUnits = false` (lượng gốc thập phân) không chuyển được phần lẻ thập phân qua BF03.
14. **`submission()` ghi `conversionVersion: document.version`** ([replenishment.commands.js:303](../../../src/modules/replenishments/replenishment.commands.js#L303)) — đây là version của phiếu RR, không phải version của bản ghi `Conversion`. Ai đọc ảnh gửi duyệt nên dựa vào `conversionSnapshot` (= `baseUnitsPerUnit`), không dựa vào `conversionVersion`.
15. Với `REJECT`, `reviewReplenishment` ghi `approvedQtyBase = '0'` và quyết định tương ứng trên mọi dòng. PO đọc quyết định `APPROVE` của đúng bản RR đã duyệt.
16. `reviewedContent` chụp RR sau khi đã ghi lượng duyệt. Nội dung lúc gửi duyệt nằm ở `submissions[]`.
17. `RR_ALLOWANCE` và lệnh phát hành PO dùng phép kiểm nhóm `groupWithinApproved`. Khi lập hoặc sửa nháp, `draftItems` còn áp dụng điều kiện phần còn lại cho dòng mới và dòng tăng lượng. Xem 2.5 và 2B.10.
18. **Hệ số của dòng PO và lô thực nhận.** Khi sửa nháp và giữ đơn vị đặt đã lưu, PO giữ hệ số của chính dòng đó. Các trường hợp còn lại chọn hệ số theo đơn vị đặt và đơn vị trên RR như mục 2.5. Khi lô thực nhận có số viên mỗi thùng khác hệ số trên PO, cùng số thùng cho ra lượng gốc khác nhau. Kiểm nhận dùng quy cách của lô thực nhận.

### 3.3. Kiểm tra null/undefined và đầu vào

19. `prepare()` truy cập `item.packagingSnapshot.baseUnitsPerPackage` cho dòng `SEALED`; an toàn vì `lotId` là bắt buộc nên `makeItem` luôn tạo `packagingSnapshot`. Nếu sau này cho phép kiểm không có lô, dòng này sẽ lỗi.
20. **Đã sửa ngày 25/11/2026.** Trước đó `createPurchaseOrder` và các route lệnh PO, kiểm nhận, phiếu nhập, giữ hộ không có `checkPermission` ở tầng route; request thiếu quyền chạy hết Zod rồi mới bị 403 trong `command()`. Nay các route này có `checkPermission` (2B, bảng route), test `refactor-regression.integration.test.js` kiểm 403 đến trước 400. Còn lại: bốn route bằng chứng và hai route đọc chung `/api/goods-receipts` kiểm quyền trong service vì quyền phụ thuộc chứng từ.
21. Cấp mã phiếu quét toàn bộ `_id` cùng tiền tố trong ngày bằng regex (`$in: [RegExp]`) mỗi lần tạo phiếu. Với lượng phiếu lớn trong một ngày/kho, chi phí tăng tuyến tính; số trùng được xử lý bằng thử lại tối đa 20 lần.
22. Controller BF03 truyền `req.body` (không phải `req.validated.body`) vào service. Hiện an toàn vì middleware `validate` gán lại `req.body = parsed.body` ([validate.js](../../../src/middlewares/validate.js)); nếu middleware đổi cách làm, service sẽ nhận payload chưa qua Zod.

### 3.4. Tách bạch trách nhiệm

23. RR: người duyệt ≠ người lập (kiểm ở service và rule schema `approval_history`). PO, kiểm nhận, ghi tồn **không** có ràng buộc người khác người: cùng một người có quyền `goods_receipt_inspection:update` và `:post` có thể vừa kiểm vừa ghi tồn. Lệnh chuyển vị trí còn ngược lại: **chỉ người lập** được sửa, hủy và xác nhận (`assignedTo` cũng là người lập), nên người lập vắng mặt thì lệnh đứng yên và giữ tồn "đang chờ" cho tới khi chính họ hủy. Đây là hiện trạng code, không phải quyết định nghiệp vụ được ghi trong tài liệu này.

### 3.5. Luồng phụ

24. **Thông báo phụ thuộc loại sự kiện.** Worker chỉ nhận các loại có quy tắc gửi và bỏ qua sự kiện trước mốc bắt đầu.
25. **Hủy phiếu nhập nháp giải phóng hạn mức PO.** Phiếu kiểm vẫn `CONFIRMED`. Để nhận lại phần đó, dùng sửa kết quả kiểm (2B.5).
26. **Đảo phiếu kiểm phần đóng gói theo giao dịch gốc.** Các phiếu cùng số dư có thể đảo độc lập nếu phần hàng còn nguyên và đủ lượng khả dụng. Lệnh chuyển đang mở, lượt đếm kiểm kê và phần giữ do báo lỗi vẫn có thể chặn trên số dư hoặc vị trí chung (2B.6).
27. **Chốt thiếu giữ lại lượng đã chốt.** PO có lượng chốt thiếu bị chặn hủy. Lệnh mở lại chỉ cho xử lý lượng cần nhận sau đảo phiếu nhập. Xem 2B.3.3–2B.3.5.
28. **Hủy PO giải phóng hạn mức dòng RR** (`$unset replenishmentRequestId`): hạn mức của PO đã hủy được trả lại cho dòng RR (nếu RR vẫn `APPROVED`) để lập PO khác, và PO đã hủy không còn tính trong `incomingPurchaseOrders`. Nếu RR vẫn `APPROVED` và chưa đóng (`CLOSED`), `openRequests` cộng lại phần chưa lên PO (trên tổng các PO chưa hủy còn lại) vào `pendingRequestQtyBase` cho tới khi lập PO mới, đóng RR hoặc Owner hủy RR.
29. **RR nguồn thiếu hàng bán không gắn hàng về cho đơn bán.** Nhập về xong, đơn bán vẫn phải giữ hàng theo luồng bán thông thường.
30. **Đảo phiếu nhập sinh từ giữ hộ trả hàng về số dư NCC.** Muốn nhận lại phần đó phải đi lại luồng quyết định giữ hộ (2B.8.3–2B.8.5), không lập phiếu kiểm mới (giới hạn ghi ngày 23/11/2026, chưa sửa).
31. **`pendingRequestQuantity` và phần chốt thiếu trên PO trong mô hình 1 RR – nhiều PO.** Từ 29/11/2026 (`ef152df`), `pendingRequestQuantity` trừ tổng `qtyBase` của tất cả PO `OPEN/PARTIAL/COMPLETED/CLOSED` trên cùng dòng RR, nhưng `DRAFT` PO chưa trừ và RR `CLOSED` bị loại khỏi `openRequests`. Cả `orderedByRrLine`, `hasRemainingApprovedQty`, `pendingRequestQuantity` và `reconcilePurchasing` đều tính theo `row.qtyBase` gốc của PO, **không** trừ `cancelledRemainderQtyBase` — tức lượng đã chốt thiếu trên PO-1 vẫn tính là đã tiêu thụ hạn mức RR và không mở lại hạn mức cho PO-2. **Đã chốt 30/11/2026:** giữ nguyên hành vi này, phần chốt thiếu không trả lại hạn mức cho RR.
32. **Sửa kết quả kiểm và chốt thiếu chạy chồng (đã sửa 30/11/2026).** `replaceInspection` gọi `lockOpenPo` ngay sau `activePo`, nên hai transaction cùng ghi một PO và một bên phải chạy lại với dữ liệu mới.
33. **Sửa kết quả kiểm cần PO đang mở.** PO `CLOSED` (kể cả do chốt thiếu rồi nhận đủ phần còn lại) phải được mở lại trước; mà mở lại chỉ được khi có phiếu nhập bị đảo (`reopenable`). Kết quả: kiểm nhận của PO đã `CLOSED`/`COMPLETED` chỉ sửa được sau khi đảo phiếu nhập liên quan.
34. **Màn hình đọc tính trong bộ nhớ.** `listPurchaseOrders` gọi `purchaseOrderQuantities` cho mọi PO khớp bộ lọc rồi mới phân trang; `listReplenishments` với `hasRemainingForPo` tải toàn bộ RR khớp bộ lọc kèm `$lookup` PO rồi lọc trong Node; `receivingQueue` với `stage=CORRECTION` đọc mọi kiểm nhận nháp rồi lọc. Dữ liệu lớn sẽ chậm.

### 3.6. Kiểm quyền

Ghi ngày 25/11/2026, chưa sửa. Giải thích đầy đủ ở [2.0, mục Kiểm quyền](#kiểm-quyền-middleware-checkpermission-và-hàm-requirepermission-trong-service).

35. **`canAccessWarehouse` có hai bản.** [replenishment.access.js:16](../../../src/modules/replenishments/replenishment.access.js#L16) viết lại hàm cùng tên của [access.js:30](../../../src/shared/utils/access.js#L30). Khác nhau một trường hợp: `warehouseId == null` thì bản RR trả `false` cho mọi vai trò, bản chung trả `true` cho Owner. Gộp về bản chung sẽ đổi kết quả của trường hợp này, nên cần quyết định trước khi gộp.
36. **`replenishmentScope` tự kiểm quyền đọc.** [replenishment.access.js:27](../../../src/modules/replenishments/replenishment.access.js#L27) dùng `rolePermissions(user).includes(READ_PERMISSION)` thay vì `hasPermission`, nên bỏ qua điều kiện `user.isActive`. Hiện chưa thành lỗ hổng vì `authenticate` chặn tài khoản bị khóa, route `GET /` có `checkPermission(READ_PERMISSION)` và `listReplenishments` gọi `requirePermission` trước `replenishmentScope`.
37. **Tham số `roles` thừa.** `hasPermission(user, permission, roles = [])` và `requirePermission(user, permission, roles = [])` nhận `roles` nhưng không dùng.
38. **Quyền `replenishment_request:evaluate` không được kiểm.** Seed quyền ([permissions.data.js:43](../../../src/seeds/data/permissions.data.js#L43)) có mã này cho Owner, Thủ kho, Sales, nhưng BE không gọi nó ở đâu. `POST /evaluate` kiểm `:read` hoặc `:create`. Gỡ `:evaluate` khỏi một vai trò không làm thay đổi gì ở API.

---

# Phần 4 — Kiểm thử đã chạy

### Kiểm chứng đợt sửa sau rà soát ngày 30/11/2026

MongoDB local, database test riêng. `node --test` 12 file liên quan (quy đổi, migration giá PO, chính sách giữ hộ, quyết định RR, API native, hồi quy, cảnh báo và đánh giá RR, phiếu nhập, trả hàng, tái hiện nhận trùng): **143/143 đạt**. Jest PurchaseOrder và Replenishment: **66/66 đạt**. FE `vitest run src/features/replenishments`: **68/68 đạt**; `tsc --noEmit` và eslint thư mục detail đạt. Chưa kiểm giao diện trên trình duyệt.

### Kiểm chứng tách đơn vị giá PO và 1 RR – nhiều PO ngày 29–30/11/2026

Ghi nhận từ [change_logs.md](../../change_logs.md) mục 29/11/2026 và 30/11/2026 (chưa chạy lại trong lượt cập nhật tài liệu này):
- **30/11/2026 — Tách đơn vị giá PO (`priceUnit`/`priceUnitsPerBase`, `includePriceUnits=true`, `defaultPriceUnit`):** 66 test Jest PO/RR, 82 test API/quy đổi/hồi quy và 6 test migration/seed/model đạt trên local; 62 test FE, typecheck và lint các file TS/TSX sửa đạt; Chromium kiểm luồng tạo ở 1440/390 px và quyền thủ kho bằng API giả lập. Migration `po-price-unit` đã kiểm dry-run, apply, apply lại và rollback trên localhost, và đã apply lên Atlas test `wmsd_database` (47 PO, 94 dòng, 0 blocker, hậu kiểm 0 PO còn cần chuyển).
- **29/11/2026 — 1 RR lập nhiều PO & đóng RR (`ef152df`):** đã bổ sung ca test trong `test/native-api.integration.test.js` và `test/jest/PurchaseOrder/purchase-order.jest.js`, cùng script migration `scripts/migrate-multi-po-rr.mjs` (đổi non-unique partial index trên `replenishmentRequestId` và backfill `purchaseOrderItemId` cho dữ liệu seed/lịch sử).
- **Tổng số route của 5 bảng chính ở 2B.1:** tăng lên **52 route** sau khi thêm `POST /api/replenishments/:id/close` (`ef152df`).

### Kiểm chứng quy đổi hai chiều, bỏ bắt buộc lô thùng RR và gợi ý số lượng ngày 29/11/2026

Ghi nhận từ [change_logs.md](../../change_logs.md) mục 29/11/2026 (chạy trên MongoDB local `127.0.0.1:27017`, replica set `rs0`):
- **BE `test/jest/Replenishment/replenishment.jest.js`** (`RUN_NATIVE_API_TESTS=1`): **35/35 đạt** (`UTC-RR-035` kiểm quy đổi hai chiều, tie-break `_id: -1` khi trùng `validFrom` giữa `getReplenishmentOptions` và `resolveConversion`, sửa nháp RR bỏ `lotId` tính lại theo hệ số dự phòng và xóa `packagingSnapshot`, tạo PO đổi `PIECE → BOX` dùng hệ số dự phòng cấp lô).
- **BE `test/opening-stock.test.js`** (`RUN_OPENING_TESTS=1`): **2/2 đạt** (xác nhận `preview` giữ nguyên thông báo lỗi `khác quy cách lô`).
- **BE `test/native-api.integration.test.js`** (`RUN_NATIVE_API_TESTS=1`): **38/38 đạt**.
- **Giới hạn:** chưa chạy full suite BE/FE và chưa kiểm tra trực tiếp trên trình duyệt; mục `POST /api/replenishments/suggestions` (commit `fd10577`) có ca tích hợp tại [replenishment-evaluation.integration.test.js](https://github.com/minhoa2005/building-material-management/blob/f406cfc338ae99fe5a6821f3d7ed52c78e5ef4a1/test/replenishment-evaluation.integration.test.js).

### Kiểm chứng quy đổi thùng RR/PO ưu tiên lô ngày 30/11/2026

MongoDB local `127.0.0.1:27017`, replica set `rs0`, database test riêng được xóa sau khi chạy:
- **Jest `test/jest/Replenishment` và `test/jest/PurchaseOrder`:** 71/71 đạt (thêm `UTC-RR-036`–`038`, `UTC-PO-031`–`032`; sửa `UTC-RR-035`).
- **`native-api.integration.test.js`:** 45/45 đạt sau khi đổi kỳ vọng hệ số thùng của `options`.
- **Ca chính qua HTTP:** RR `YCBS-TEST377175-261130-000001` (10 thùng = 40 viên, hệ số 4) giữ nguyên sau khi thêm lô 5 viên/thùng rồi sửa; RR mới `YCBS-TEST377175-261130-000002` để trống lô lưu 10 thùng = 50 viên với đủ kích thước 630 × 610 × 50 mm. Mã phiếu thuộc database test đã xóa.
- **Trình duyệt:** form sửa RR cũ hiện 10 thùng = 40 viên, dòng mới hiện 10 thùng = 50 viên (database local riêng, đã xóa).
- **Giới hạn:** chưa chạy full suite.

### Kiểm chứng danh mục và quy đổi tại `4c359a4`

**59/59 ca đạt** trên backend local, gồm kiểm tra quyền và hợp đồng HTTP của danh mục, tạo NCC, import sản phẩm và lô, lịch sử hệ số, quy đổi diện tích, và nhận hàng theo hệ số lô thực tế. Các ca tích hợp dùng MongoDB local `127.0.0.1:27017`, replica set `rs0`. Các ví dụ diện tích và trần thùng ở 2B.15 được kiểm trực tiếp bằng hàm quy đổi của backend.

```powershell
$env:RUN_NATIVE_API_TESTS='1'
$env:RUN_OPENING_TESTS='1'
$env:MONGODB_TEST_PORT='27017'
$env:MONGODB_TEST_REPLICA_SET='rs0'
node --test --test-concurrency=1 `
  test/product-create-extended.test.js test/product-conversion-validation.test.js `
  test/supplier-create.test.js test/product-lookup.test.js `
  test/product-import.test.js test/native-api.integration.test.js
```

### Kiểm chứng backend tại `c8474b7` ngày 28/11/2026

| Bộ kiểm thử | Môi trường | Kết quả và phạm vi |
|---|---|---|
| Jest RR và PO | MongoDB local `127.0.0.1:27017`, replica set `rs0` | **64/64 đạt**. Bao gồm `UTC-PO-024`, chặn chốt thiếu khi còn kiểm nhận nháp. |
| Node test cho luồng và các module liên quan | Cùng replica set `rs0` | **93/93 đạt**. Gồm kiểm nhận, phiếu nhập gộp, đảo phiếu, giữ hộ, BF03, bằng chứng, truy vấn tồn khả dụng, import danh mục và tồn đầu. Ca tích hợp RR xác nhận danh sách và chi tiết trả thông tin người hủy. |
| Node test xác nhận từng phần BF03 | MongoDB tạm `127.0.0.1:27018`, replica set `hieudt-test` | **1/1 đạt**. Kiểm giữ lịch sử chuyến đã chuyển, hủy phần còn lại và hai lệnh xác nhận chạy đồng thời. |

```powershell
$env:RUN_NATIVE_API_TESTS='1'
$env:RUN_GOODS_RECEIPT_TESTS='1'
$env:RUN_OPENING_TESTS='1'
$env:MONGODB_TEST_PORT='27017'
$env:MONGODB_TEST_REPLICA_SET='rs0'

npm run test:jest -- --runInBand --runTestsByPath test/jest/Replenishment/replenishment.jest.js test/jest/PurchaseOrder/purchase-order.jest.js

node --test --test-concurrency=1 `
  test/native-api.integration.test.js test/refactor-regression.integration.test.js `
  test/goods-receipt.integration.test.js test/replenishment-evaluation.integration.test.js `
  test/replenishment-warnings.integration.test.js test/replenishment-review-decision.test.js `
  test/receiving-custody-policy.test.js test/location-movements.test.js `
  test/purchase-evidence.test.js test/stock-receipt-volume.test.js `
  test/stock-availability-bulk.test.js test/product-import.test.js test/product-lookup.test.js `
  test/opening-stock.test.js test/opening-stock-setup.test.js

# Khi replica set hieudt-test đã sẵn sàng tại 127.0.0.1:27018
$env:RUN_RELOCATION_PARTIAL_TESTS='1'
node --test test/location-movement-partial.integration.test.js
```

Đối chiếu với route Express đang gắn trong app tại `c8474b7` khớp 50 route của năm bảng RR, PO, kiểm nhận, nhập mua và BF03 ở 2B.1 (từ commit `fd10577` ngày 29/11/2026 tăng lên **51 route** sau khi thêm `POST /api/replenishments/suggestions`). Phạm vi kiểm chứng của lượt này là backend local và các bộ test trong bảng. Các kết quả bên dưới thuộc các lượt chạy trước.

### Lượt chạy 24/11/2026

Ngày 24/11/2026, máy local, MongoDB replica set `rs0` cổng 27017. Mỗi file test integration tự tạo database tạm tên ngẫu nhiên và xóa khi xong; không dùng database của ứng dụng.

```powershell
$env:RUN_NATIVE_API_TESTS='1'; $env:RUN_RELOCATION_PARTIAL_TESTS='1'; node --test --test-concurrency=1 test/native-api.integration.test.js test/location-movement-partial.integration.test.js test/replenishment-evaluation.integration.test.js test/replenishment-review-decision.test.js test/replenishment-warnings.integration.test.js test/receiving-custody-policy.test.js test/location-movements.test.js test/purchase-evidence.test.js test/stock-receipt-volume.test.js
```

Kết quả: 79 test, **78 đạt**, 1 lỗi, 0 bỏ qua. Ca lỗi là `BF03 confirms partial quantities, preserves history, cancels only the remainder and serializes competing confirmations` trong `location-movement-partial.integration.test.js`: file này kết nối cố định `127.0.0.1:27018` replica set `hieudt-test`, máy chạy không có MongoDB ở cổng đó nên hết thời gian chờ kết nối (5 giây). Đây là lỗi môi trường, không phải kết quả của code; luồng xác nhận một phần của BF03 vẫn có các ca đạt trong `native-api.integration.test.js` (xác nhận nguyên thùng và chạy lại cùng khóa chỉ ghi một lần, đảo phiếu khi đã có lệnh chuyển đã xác nhận).

Các ca đạt bao phủ những nhánh tài liệu mô tả:

- **RR (2.1–2.4, 2B.2):** cảnh báo đánh giá (định mức, RR đang mở, PO đang về, tồn khả dụng loại giữ hàng/khóa kiểm kê/bãi tiếp nhận, kho ngoài phạm vi), kiểm nguồn đơn bán/yêu cầu xuất/kiểm kê, gửi duyệt đánh giá lại và chặn nguồn đã đổi, duyệt chỉ nhận `APPROVE`/`REJECT`, chặn thùng lẻ và chuẩn hóa m², replay biên nhận lập/hủy, danh sách và chi tiết RR.
- **PO (2.5–2.6, 2B.3):** một dòng PO cho một dòng RR, vượt trần chỉ cho thùng nguyên, giữ đơn vị qua sửa/phát hành/đối soát, vòng đời HTTP (sửa nháp, đổi ngày, lịch sử, chốt thiếu), chốt thiếu một phần rồi nhận đủ ⇒ `CLOSED`, mở lại PO về `OPEN` và `PARTIAL` (kể cả hai lệnh song song), hủy PO giải phóng RR, lập PO song song với hủy RR không cùng commit.
- **Kiểm nhận, ghi nhập, đảo phiếu (2.7–2.10, 2B.4–2B.6):** quy đổi kế hoạch PO và quy đổi lô thực tế, hàng không `GOOD` bắt buộc vào giữ hộ, ghi nhập cập nhật PO và trả số dư cho BF03, hàng đợi phiếu nhập nháp, ước tính thể tích và khai kiện, chặn hai vị trí cho một dòng, sửa kết quả kiểm trả đủ danh sách chặn và thành công sau khi đảo/hủy, đảo phiếu trả hạn mức PO một lần, đảo theo kiện trên số dư dùng chung, đảo mở lại PO `COMPLETED` nhưng giữ PO `CLOSED`, cờ `hasOpenReceivingWork`.
- **Giữ hộ (2B.8):** nhận sở hữu, đảo sở hữu và trả NCC giữ nguyên hàng vật lý và nguồn; đảo giữ hộ sau tái kiểm; chặn đảo khi lệnh chuyển đã dùng kiện gốc; chặn quyết định cũ, sai vai trò, nhận trùng song song; trả NCC từ phiếu giữ hộ đã ghi.
- **BF03 và bằng chứng (2.12–2.15, 2B.7):** xác nhận nguyên thùng và chạy lại cùng khóa chỉ ghi một lần, tách kiện `SEALED`/`LOOSE`, kiểm nội dung tệp PNG/JPEG/PDF thật.

Chưa chạy: toàn bộ suite `npm test`, test frontend, kiểm tra trên trình duyệt, và `location-movement-partial.integration.test.js` trên replica set `hieudt-test`.

### Lượt chạy 25/11/2026 sau đợt tách controller

Cùng máy và MongoDB `rs0` cổng 27017, chỉ các test chạm phần code đổi (route, controller, validation, `authenticate`, `_id` đã phân giải):

```powershell
$env:RUN_NATIVE_API_TESTS='1'; $env:RUN_GOODS_RECEIPT_TESTS='1'; node --test --test-concurrency=1 test/refactor-regression.integration.test.js test/goods-receipt.integration.test.js test/backend-permissions.integration.test.js test/purchase-evidence.test.js test/public-routing.test.js test/receiving-custody-policy.test.js
```

Kết quả: 19 test, **19 đạt**, 0 lỗi. [refactor-regression.integration.test.js](https://github.com/minhoa2005/building-material-management/blob/f406cfc338ae99fe5a6821f3d7ed52c78e5ef4a1/test/refactor-regression.integration.test.js) gọi HTTP bằng `documentNo` của một PO có `_id` ObjectId: chi tiết PO, `receiving-summary`, `receiving-trips`, `receiving-operations/:key`, ba danh sách lọc `purchaseOrderId` (kiểm nhận, phiếu nhập mua, hàng đợi), danh sách gộp `GET /goods-receipts`, liệt kê, tải và gắn bằng chứng, `POST /purchase-orders` trả 200 và replay. Phần không cần DB kiểm `authenticate` chỉ nạp người dùng một lần và 403 đến trước 400 trên các route có `checkPermission`.

Lượt này không chạy lại `native-api.integration.test.js` và các test RR/BF03 của lượt 24/11/2026 vì code RR và BF03 không đổi; kết quả do người thực hiện đợt tách ghi ở [change_logs.md](../../change_logs.md) mục 25/11/2026.

### Lượt chạy 25/11/2026 sau đợt tách module `po-receiving` (commit `5105f36`)

Ghi nhận từ [change_logs.md](../../change_logs.md) (mục "25/11/2026 — Tách module `po-receiving` theo loại chứng từ"):
- **Đối chiếu route trước/sau tách:** `discoverRoutes(app)` khớp tuyệt đối `307/307` route và `257/257` cặp `(method, path, checkPermission...)` (`0` diff).
- **BE unit tests** (`purchase-evidence.test.js`, `purchase-evidence.local.test.js`, `receiving-custody-policy.test.js`): `9/9` đạt.
- **BE integration tests** trên MongoDB local `rs0` (`native-api.integration.test.js`, `refactor-regression.integration.test.js`, `goods-receipt.integration.test.js`): `38/38` đạt.
- **FE:** `npx tsc --noEmit` và `npm run build` đạt (`0` lỗi); `vitest` cho `purchase-orders`, `receiving`, `inspections`, `receipts`, `custody` đạt `146/148` (2 ca fail có sẵn trên nhánh `minhtd` thuộc `CUSTOMER_RETURN`, không liên quan đợt tách).

---

## Phụ lục — Vị trí file

| Khâu | File |
|---|---|
| Khung lệnh, version, biên nhận | [src/shared/utils/document-command.js](../../../src/shared/utils/document-command.js) |
| Transaction, phân trang, serialize | [src/shared/utils/persistence.js](../../../src/shared/utils/persistence.js) |
| Cấp mã phiếu | [src/shared/utils/document-number.js](../../../src/shared/utils/document-number.js) |
| Quy đổi đơn vị & đơn vị giá PO | [src/shared/utils/conversions.js](../../../src/shared/utils/conversions.js), [document-items.js](../../../src/shared/utils/document-items.js), [purchase-pricing.js](../../../src/shared/utils/purchase-pricing.js) |
| Migration multi-PO & đơn vị giá PO | [src/migrations/po-price-unit.js](../../../src/migrations/po-price-unit.js), [scripts/migrate-po-price-unit.mjs](../../../scripts/migrate-po-price-unit.mjs), [scripts/migrate-multi-po-rr.mjs](../../../scripts/migrate-multi-po-rr.mjs) |
| Sao dòng, liên kết nguồn | [src/shared/utils/document-copy.js](../../../src/shared/utils/document-copy.js) |
| Tồn kho, kiện, sổ cái | [src/shared/utils/stock.js](../../../src/shared/utils/stock.js) |
| Route → controller dùng chung | [src/middlewares/auth.js](../../../src/middlewares/auth.js), [src/middlewares/permission.js](../../../src/middlewares/permission.js), [src/shared/utils/catchAsync.js](../../../src/shared/utils/catchAsync.js) (`respondWithData`), [src/shared/utils/command-validation.js](../../../src/shared/utils/command-validation.js) |
| RR | [src/modules/replenishments/](../../../src/modules/replenishments/) |
| PO | [src/modules/purchase-orders/](../../../src/modules/purchase-orders/): `purchase-order.routes.js`, `.validation.js`, `.controller.js`, `.service.js` (đọc), `.commands.js` (lệnh) |
| Kiểm nhận và sửa kết quả kiểm | [src/modules/goods-inspections/](../../../src/modules/goods-inspections/): `goods-inspection.routes.js`, `.validation.js`, `.controller.js`, `.service.js`, `.correction.js` |
| Phiếu nhập mua | [src/modules/goods-receipts/](../../../src/modules/goods-receipts/): `purchase-receipt.routes.js`, `.validation.js`, `.controller.js`, `.service.js` |
| Đảo phiếu nhập / giữ hộ | [src/modules/stock-reversals/](../../../src/modules/stock-reversals/): `stock-reversal.routes.js`, `.validation.js`, `.controller.js`, `.service.js` |
| Giữ hộ NCC | [src/modules/custody/](../../../src/modules/custody/): `custody.routes.js`, `.validation.js`, `.controller.js`, `.service.js`, `custody-stock.js` |
| Tiện ích nhận hàng dùng chung | [purchase-core.js](../../../src/shared/utils/purchase-core.js), [intake-packaging.js](../../../src/shared/utils/intake-packaging.js), [evidence-storage.js](../../../src/shared/utils/evidence-storage.js), [purchase-validation.js](../../../src/shared/utils/purchase-validation.js) |
| Bằng chứng đính kèm | [purchase-evidence.service.js](../../../src/modules/po-receiving/purchase-evidence.service.js) |
| Đọc, hàng đợi, lịch sử nhận hàng | [purchase-read.service.js](../../../src/modules/po-receiving/purchase-read.service.js) |
| Đối soát, dọn bằng chứng | [purchase-reconciliation.js](../../../src/modules/po-receiving/purchase-reconciliation.js), [scripts/purchase-maintenance.mjs](../../../scripts/purchase-maintenance.mjs) |
| Danh sách phiếu nhập chung | [src/modules/goods-receipts/goods-receipt.routes.js](../../../src/modules/goods-receipts/goods-receipt.routes.js), [goods-receipt.controller.js](../../../src/modules/goods-receipts/goods-receipt.controller.js), [goods-receipt.service.js](../../../src/modules/goods-receipts/goods-receipt.service.js), [goods-receipt.validation.js](../../../src/modules/goods-receipts/goods-receipt.validation.js) |
| Trả NCC, báo cáo lỗi từ phiếu nhập | [src/modules/return-workflows/native.service.js](../../../src/modules/return-workflows/native.service.js) |
| Chuyển vị trí (lên kệ) | [src/modules/location-movements/](../../../src/modules/location-movements/) · [API BF03](../08_api/location-movements/README.md) |
| Cảnh báo tồn thấp (dùng `availableStock`) | [src/modules/stock-alerts/stock-alert.service.js](../../../src/modules/stock-alerts/stock-alert.service.js) |
| Quy tắc thông báo | [src/modules/notifications/rules.js](../../../src/modules/notifications/rules.js) |
| Mã nguồn của luồng | [Luồng mua và nhận](../../../src/modules/po-receiving/purchase-read.service.js), [Đánh giá nhu cầu bổ sung](../../../src/modules/replenishments/replenishment.evaluation.js), [Chuyển vị trí](../../../src/modules/location-movements/location-movement.service.js), [Đọc đơn mua](../../../src/modules/purchase-orders/purchase-order.service.js) |
| Model | [src/models/](../../../src/models/) |
