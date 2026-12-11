# Kiểm tra sức chứa và gợi ý vị trí cất hàng: phân tích khoảng trống và đề xuất

Ngày 09/12/2026. Trạng thái: **ĐÃ DUYỆT VÀ TRIỂN KHAI (09/12/2026)**, xem mục 5. Mục 1–4 là bản khảo sát và đề xuất ban đầu (Phase 1–3), giữ làm lịch sử; số dòng trong đó có thể đã lệch so với mã nguồn hiện tại. Không ghi Atlas.

> Quyết định của người dùng ngày 09/12/2026 (chỉ thị duyệt và triển khai) khác đề xuất ban đầu ở ba điểm: cho phép một ô chứa nhiều mã hàng và nhiều lô (Mixed SKU); làm C (cất hàng một phần BF04, thay quyết định 17/11 "xác nhận một lần"); hoãn B (tải trọng). Quy tắc hiện hành: [RACK_STORAGE.md](RACK_STORAGE.md) và [BF04_API.md](putaway/PUTAWAY_API.md).

Khi lập đề xuất, quy tắc sức chứa là RACK_STORAGE.md bản 08/12/2026 (mỗi ô một lô). Bản hiện hành đã cập nhật theo mục 5.

Nguyên tắc: dùng lại trước, mở rộng sau, chỉ tạo mới khi thật cần. Không tạo collection tồn kho, giữ hàng hay danh mục trùng lặp.

## 1. Phase 1 — Hiện trạng đã khảo sát

### 1.1 Mô hình dữ liệu (BE `src/models`)

| Khái niệm | Hiện thực | Bằng chứng |
|---|---|---|
| Kho | `warehouses`: `lengthMm/widthMm/clearHeightMm`, `stockOperationVersion`, `layout3d`/`layout3dApplied` (Mixed) | `warehouse.model.js:18-29` |
| Khu/Layout/Slot 3D | Nằm trong `layout3d` (functions/zones/slots, `maxStackHeight`), không phải collection riêng | `warehouse.model.js:27-29`, `modules/warehouse-stock/layout.js:23,36` |
| Vị trí/Bin | `warehouse_locations`: `locationType` RECEIVING/STORAGE/STAGING/QUARANTINE/CUSTODY, `isPickable`, `operationVersion`, `rackSetupPending`, `usableLengthMm/usableWidthMm` | `warehouse-location.model.js:23-43` |
| Kệ/tầng/ô | `warehouse_locations.rack` nhúng `{code, level, bay, heightMm, liftMm}`; unique `(warehouseId, rack.code, rack.level, rack.bay)`; ô kệ phải là STORAGE | `rack-slot.schema.js:5`, `warehouse-location.model.js:40,48-52` |
| Sản phẩm/SKU | `products`: `sku`, `baseUnit` (mã UoM), `wholeBaseUnits`, kích thước một đơn vị cơ sở `lengthMm/widthMm/heightMm`. **Không có trọng lượng** | `product.model.js:10-24` |
| Lô và quy cách thùng | `product_batches`: `piecesPerCarton`, `cartonLength/Width/HeightMm`, `stacking` cũ (chỉ đọc, không tính sức chứa) | `product-batch.model.js:28-32`, `stacking.schema.js:6-7` |
| UoM/quy đổi | `uoms` (`isCarton`, `areaMm2`), `conversions` theo sản phẩm + lô tùy chọn, có phiên bản | `uom.model.js:5`, `conversion.model.js:5-18` |
| Quy cách trên số dư | `packagingPortions[]` (SEALED/OPEN/LOOSE, `packagingSnapshot`, `sealedPackCount`, `measuredVolumeMm3`, `volumeUpperBoundMm3`) | `packaging-portion.schema.js:19-34`, `packaging.schema.js:8-16` |
| Số dư tồn | `inventory_balances` theo `(holdingPointId, batchId, qualityStatus, ownerType, ownerId)` unique; `quantityBase`, `version`, `fitAcceptedFor`, `measuredLoad` | `inventory-balance.model.js:18-48` |
| Điểm giữ hàng | `stock_holding_points` LOCATION hoặc IN_TRANSIT | `stock-holding-point.model.js:8-10` |
| Sổ biến động | `stock_transactions` append-only, `movements[]` nhúng với before/after; unique `requestKey`, `(sourceId, operation, eventKey)` | `stock-transaction.model.js:9-43`, `stock-movement.schema.js:17-56` |
| Giữ hàng | `stock_reservations`: `reservedQty/consumedQty/releasedQty/movedQty` theo `balanceId` | `stock-reservation.model.js:18-36` |
| Lệnh cất hàng | `internal_transfer_requirements` (ITR) + `transfer_orders` (TO) `header.taskKind='PUTAWAY'`; dòng TO `details.fromLocationId/toLocationId/sourceBalanceId/sourceBalanceVersion`; `workflowStatus` là text tự do | `transfer-order-header.schema.js:9`, `warehouse-task-details.schema.js:16-23`, `transfer-order.model.js:27` |
| Index sức chứa riêng | Không có. Sức chứa được tính từ kích thước vị trí và số dư | — |

### 1.2 Dịch vụ và luồng

- **Công thức sức chứa (một nguồn sự thật)**: `availableHeight` lấy `rack.heightMm`, ô sàn lấy `warehouse.clearHeightMm`; `productVolume`, `locationVolume`, `volumeCapacity` (`maxQuantityBase`, `remainingQuantityBase`) — `src/models/capacity.js:2-17`.
- **Kiểm tra trong giao dịch**: `checkBinCapacity` cộng thể tích mọi số dư > 0 tại ô (mọi chất lượng/chủ hàng), chặn hai lô khác nhau trong ô STORAGE, vượt dung lượng thì ném lỗi hoặc gọi callback cảnh báo cho ô đích — `capacity.js:39-70`. `verifyCapacity` nạp dữ liệu trong session, trả `RACK_FIT_WARNING` kèm token băm, ghi `fitAcceptedFor` khi token khớp — `src/shared/utils/stock.js:754-788`.
- **Khóa đồng thời**: `guardLocations` tăng `warehouses.stockOperationVersion` và `warehouse_locations.operationVersion`, từ chối vị trí ngừng hoạt động hoặc khóa kiểm kê — `stock.js:28-74`. Hai giao dịch cùng ghi một ô sẽ xung đột ghi trong MongoDB transaction.
- **Một lô một ô**: `assertEmptyRackDestination` chặn lô khác và ô chưa cấu hình kệ — `stock.js:588-603`; `moveStock` gọi khi đổi điểm giữ hàng — `stock.js:635`; `receiveStock` gọi khi nhập — `stock.js:829`.
- **Lượng khả dụng**: `freeQuantity = quantityBase − giữ hàng còn lại − TO đang chờ chưa giữ − hàng bị chặn` — `stock.js:172-189`; `remainingReservation` — `stock.js:20-24`.
- **Nhập mua**: hàng GOOD vào ô RECEIVING, QUARANTINE cho hàng lỗi — `modules/goods-receipts/purchase-receipt.service.js:91-95`; `verifyCapacity` không có đích ghi đè (vượt là từ chối) — `:120`; tự tạo ITR/TO PUTAWAY — `:128`.
- **Nhập khác**: GOOD có thể vào RECEIVING hoặc thẳng STORAGE — `other-receipt.service.js:52-53`; kiểm sức chứa cứng — `:239,:283`.
- **BF04 nhận hàng**: `receiveTransfer` ghi GOOD vào RECEIVING rồi `automaticPutaway` — `modules/transfers/transfer.service.js:907`.
- **Tạo lệnh cất**: `automaticPutaway` tạo ITR/TO rỗng, "không tự bịa vị trí" — `transfer.service.js:395-405` (chú thích `:402`).
- **Chọn đích và chia ô**: `putawayParts` cho mỗi dòng một ô hoặc chia nhiều ô, tổng phải bằng lượng dòng, mọi dòng tốt phải có đích — `transfer.service.js:407-418`; `planPutaway` kiểm số dư nguồn GOOD/STORE ở RECEIVING, đích STORAGE cùng kho, số nguyên — `:419-452`.
- **Xác nhận cất**: `confirmTask` (idempotency + `expectedVersion`) → `planPutaway` → `guardLocations` → `moveStock` từng dòng → `verifyCapacity(..., destinations, {accepted})` → ITR COMPLETED, TO CONFIRMED một lần — `transfer.service.js:737-845` (`:754,:757,:802,:811,:840-841`). Body: `destinations[{receiptLineId, locationId, qtyBase?, measuredLoad?}]`, `acceptedRackFit` — `transfer.validation.js:42-52`.
- **Hoàn tất BF04 phụ thuộc cất xong**: `putawayBlocker` yêu cầu mọi TO CONFIRMED — `transfer-completion.js:44-59`.
- **Kiểm đủ chỗ ở kho đích khi xuất BF04**: `checkDestinationSpace` — trừ hàng đang chuyển và hàng ở RECEIVING, loại ô khóa kiểm kê/khác lô, sắp các ô theo sức chứa tăng dần, chọn ô nhỏ nhất đủ chứa, nếu không có thì lấy ô lớn nhất và chia tiếp (best-fit tham lam) — `modules/transfers/destination-capacity.js:13-68` (`:26,:49,:51,:58-64`). Kết quả chỉ dùng để chặn xuất, **không trả ra thành gợi ý**.
- **Dữ liệu chọn đích**: `transferOptions(mode='locations')` trả `rackOccupied`, `occupiedBatchId`, `occupiedVolumeMm3`, `lockedByStocktake` — `transfer.service.js:337-348`; `rackContents` tính thể tích đã dùng theo ô — `src/shared/utils/rack-contents.js:4-26`.
- **BF03 chuyển vị trí**: nhiều lần trên cùng lệnh OPEN → PARTIAL → CONFIRMED; kiểm sức chứa có token — `modules/location-movements/location-movement.service.js:577,602`.
- **Chi tiết vị trí**: `verifyLocationVolume` trả `capacityMm3/occupiedMm3` — `modules/warehouse-stock/service.js:115,118-124`.
- **Lỗi**: `validationError`/`ApiError(400, ..., {code:'RACK_FIT_WARNING'})`, phản hồi chuẩn qua `errorHandler`.

### 1.3 Frontend (`E:\Doan\CODE\FE\NameUi`)

- `src/shared/lib/rackFit.ts:8-14` `slotCapacity` **tính lại cùng công thức thể tích ở client** để báo ngay; `:23-30` `putawayFit`; `:31-35` `fitsSlot`.
- `features/transfers/live/PutawayDialog.tsx:91` tải `mode:'locations'`; `:101` cho phép ô đang chứa **cùng lô**; `:105-108` cảnh báo client; `:113-123` gửi xác nhận + `acceptedRackFit`; `:177-178` nút "Chia thêm vị trí" (chia tay).
- `features/transfers/live/PutawayLocationField.tsx:28-36` lý do không chọn được; `:45-50` danh sách ô (chỉ theo mã, không xếp hạng); `:54` "Chọn vị trí bằng bản đồ 3D".
- `features/transfers/live/PutawayFit.tsx:20-49` xử lý `RACK_FIT_WARNING` và một lần bấm bỏ qua.
- `features/location-moves/live/MoveForm.tsx:124,502` BF03 dùng cùng `fitsSlot/slotCapacity`.
- `features/warehouse-3d/RackMoveDialog.tsx:31` dùng `slotCapacity` — **không sửa** (phiên khác đang làm `warehouse-3d`).
- Không có màn hình nào hiển thị gợi ý vị trí cất hàng.

## 2. Phase 2 — Phân tích khoảng trống

| Yêu cầu | Hiện thực (file:line) | Phân loại | Khoảng trống | Đề xuất |
|---|---|---|---|---|
| Bin Capacity | `capacity.js:2-17` (thể tích ô = dài × rộng × `rack.heightMm` hoặc `clearHeightMm`); `warehouse-location.model.js:41-42`; `rack-contents.js:4-26`; FE `rackFit.ts:8-14` | EXISTS BUT NEEDS IMPROVEMENT | Công thức đúng một nguồn ở BE nhưng FE sao chép lại; không có API trả sức chứa còn lại theo sản phẩm cho một ô; không có giới hạn tải | API gợi ý trả `remainingQuantityBase` do server tính; FE hiển thị số server, giữ `rackFit.ts` chỉ cho phản hồi tức thời |
| Weight Validation | Không có trường trọng lượng ở `product.model.js:10-24`, `rack-slot.schema.js:5`, `warehouse-location.model.js:23-43`; tài liệu cũ ghi chưa quyết định đơn vị sức chứa (`03_thiet_ke/DB_Rebuild_Review/history/05_Duyet_kho_vi_tri_don_vi_tinh_v0.1.md:104`) | NOT EXISTS | Không kiểm được quá tải kệ với hàng nặng (gạch, xi măng) | **Cần quyết định**: thêm 2 trường tùy chọn `products.unitWeightKg`, `warehouse_locations.maxLoadKg`; chỉ kiểm khi cả hai có giá trị (mục 3.2-B) |
| Volume Validation | `checkBinCapacity` `capacity.js:39-70`; `verifyCapacity` `stock.js:754-788`; gọi ở nhập mua `purchase-receipt.service.js:120`, nhập khác `other-receipt.service.js:239,283`, BF04 `transfer.service.js:811`, BF03 `location-movement.service.js:577` | EXISTS | Dùng thể tích sản phẩm × số lượng, cố ý bỏ qua `measuredVolumeMm3`/thùng (quyết định 08/12) | Giữ nguyên; tái dùng cho gợi ý |
| Footprint Estimation | Chỉ minh họa: `rack-contents.js:22` tính `heightMm = thể tích đã dùng / (dài × rộng)`; `measuredLoad` cũ không tham gia (`inventory-balance.model.js:25`) | PARTIALLY EXISTS | Một sản phẩm dài hơn ô vẫn "vừa" theo thể tích | Thêm hàm thuần `footprintFit(product, location)` (cho phép xoay trên mặt bằng); trả cờ cảnh báo trong gợi ý, **không chặn** để giữ quy tắc 08/12 |
| Height/Stacking | `availableHeight` `capacity.js:2`; `liftMm` mặc định 0 `rack-slot.schema.js:5`; `stacking` cũ không dùng `product-batch.model.js:28`; `layout3d.maxStackHeight` chỉ dùng trong thiết kế `layout.js:23,36` | PARTIALLY EXISTS | Ô sàn dùng cả `clearHeightMm`, không dùng `maxStackHeight`; không kiểm một đơn vị có cao hơn ô | Gộp vào `footprintFit`: cạnh nhỏ nhất còn lại của sản phẩm ≤ chiều cao khả dụng. Không đổi `availableHeight` (đổi sẽ làm đổi sức chứa dữ liệu cũ) |
| Mixed SKU | `capacity.js:55`; `stock.js:588-603`; `destination-capacity.js:26,49`; FE `PutawayDialog.tsx:101`, `MoveForm.tsx:124` | EXISTS | Ô STORAGE chỉ một lô (do đó một SKU); RECEIVING/STAGING được trộn | Giữ nguyên; gợi ý loại ô khác lô |
| Existing SKU First | FE cho phép ô cùng lô `PutawayDialog.tsx:101`; BE cho phép bổ sung cùng lô `stock.js:597-602`; `checkDestinationSpace` không ưu tiên cùng lô `destination-capacity.js:51` | PARTIALLY EXISTS | Không xếp hạng ưu tiên ô đang có cùng lô; người dùng phải tự tìm | Xếp hạng 1: ô STORAGE đang chứa cùng lô còn chỗ; (cùng SKU khác lô không được vào chung ô theo quy tắc một lô) |
| Best Fit | `destination-capacity.js:51,58-64` (ô nhỏ nhất đủ chứa) | PARTIALLY EXISTS | Chỉ dùng nội bộ để chặn xuất BF04; không có gợi ý cho người cất | Tách thuật toán thành hàm thuần `allocateBins` dùng chung cho `checkDestinationSpace` và API gợi ý |
| Multi-bin Allocation | Chia tay `putawayParts` `transfer.service.js:407-418`; FE `PutawayDialog.tsx:177-178`; tự chia trong kiểm tra `destination-capacity.js:58-64` | EXISTS BUT NEEDS IMPROVEMENT | Người dùng tự chia và tự tính số lượng từng ô | Gợi ý trả sẵn phương án chia `[{locationId, qtyBase}]`, FE điền vào các dòng "Chia thêm vị trí" |
| Partial Putaway | BF04 xác nhận một lần, mọi dòng tốt phải có đích, tổng chia = lượng dòng: `transfer.service.js:411,415,755,840-841`; BF03 có PARTIAL `location-movement.service.js:602` | NOT EXISTS (BF04) / EXISTS (BF03) | Không cất được một phần khi thiếu ô; trái với quyết định 17/11 "confirm once" | **Cần quyết định**. Khuyến nghị giữ nguyên trong vòng này (mục 3.2-C mô tả phương án nếu người dùng muốn) |
| Reservation | Giữ hàng tồn: `stock_reservations` `stock-reservation.model.js:18-36`, `freeQuantity` `stock.js:172-189`. Giữ chỗ ô đích: không có; an toàn nhờ `guardLocations` + `verifyCapacity` trong giao dịch `stock.js:40-74,754-788` | PARTIALLY EXISTS | Hai người có thể cùng được gợi ý một ô; người xác nhận sau nhận cảnh báo/lỗi | Không thêm collection giữ chỗ. Gợi ý chỉ là tham khảo; xác nhận vẫn kiểm lại trong giao dịch. Ghi rõ trong API |
| Putaway Confirmation | `confirmTask` `transfer.service.js:737-845`; `taskConfirmBody` `transfer.validation.js:42-52`; token `stock.js:784-787`; FE `PutawayFit.tsx:20-49` | EXISTS | Không ghi nhận người dùng có theo gợi ý hay không | Giữ nguyên hợp đồng; không thêm trường |

### Bộ thay đổi nhỏ nhất

1. **A — Gợi ý vị trí cất (không đổi schema)**: hàm thuần mới trong `src/models/capacity.js` (`footprintFit`, `rankPutawayBins`, `allocateBins`), refactor `destination-capacity.js` để dùng `allocateBins` (giữ hành vi), một endpoint đọc `GET /api/transfers/tasks/:id/putaway-suggestions`, FE thêm nút "Gợi ý vị trí" trong `PutawayDialog`.
2. **B — Kiểm tải trọng (tùy chọn, cần duyệt)**: 2 trường tùy chọn, mở rộng `checkBinCapacity`, script điền dữ liệu không phá hủy.
3. **C — Cất một phần BF04 (không khuyến nghị lúc này)**: chỉ làm nếu người dùng thay quyết định 17/11.

## 3. Phase 3 — Thiết kế

### 3.1 Schema hiện tại (phần liên quan)

```text
products            { sku, baseUnit, wholeBaseUnits, lengthMm, widthMm, heightMm (Decimal128 > 0), ... }
product_batches     { productId, piecesPerCarton, cartonLengthMm/WidthMm/HeightMm, stacking? (legacy) }
warehouses          { clearHeightMm, stockOperationVersion, layout3d, layout3dApplied }
warehouse_locations { warehouseId, code, locationType, isPickable, isActive, operationVersion,
                      rackSetupPending, rack?{code,level,bay,heightMm,liftMm}, usableLengthMm, usableWidthMm }
stock_holding_points{ type LOCATION|IN_TRANSIT, locationId | dispatchLineId }
inventory_balances  { holdingPointId, batchId, qualityStatus, ownerType, ownerId, quantityBase, version,
                      fitAcceptedFor, measuredLoad, packagingPortions[] }
stock_reservations  { demandRef, executionRef, balanceId, reservedQty, consumedQty, releasedQty, movedQty, version }
stock_transactions  { sourceType, sourceId, operation, requestKey, movements[] (append-only) }
internal_transfer_requirements / transfer_orders { header.taskKind PUTAWAY, items[].details.{from,to}LocationId, workflowStatus }
```

### 3.2 Thay đổi schema đề xuất

| Mã | Thay đổi | Lý do | Bắt buộc? |
|---|---|---|---|
| A | **Không đổi schema** | Gợi ý tính từ dữ liệu sẵn có | — |
| B1 | `products.unitWeightKg`: `decimal({positive:true, scale:3, required:false})`, mặc định không có | Trọng lượng một đơn vị cơ sở (viên/bao). Đặt ở sản phẩm cùng chỗ với kích thước đơn vị; không đặt ở lô vì không đổi theo lô | Chỉ khi duyệt B |
| B2 | `warehouse_locations.maxLoadKg`: `decimal({positive:true, scale:3, required:false})` | Tải tối đa của một ô (ô kệ hoặc ô sàn). Đặt ở vị trí vì vị trí là đơn vị sức chứa hiện hành; không đặt trong `rack` để ô sàn cũng dùng được | Chỉ khi duyệt B |
| C | Không đổi schema; TO PUTAWAY thêm giá trị `workflowStatus='PARTIAL'` (trường là text) | Tái dùng mô hình BF03 | Chỉ khi duyệt C |

Không thêm collection, index hay quan hệ. Không đụng `inventory_balances`, `stock_transactions`, `stock_reservations`.

Quy tắc B: tải đã dùng = Σ `quantityBase × unitWeightKg` các số dư > 0 tại ô. Chỉ kiểm khi ô có `maxLoadKg` **và** mọi sản phẩm trong ô có `unitWeightKg`; thiếu một trong hai thì trả `weightUnknown=true` trong gợi ý, không chặn. Đề xuất vượt tải là **lỗi cứng không bỏ qua được** (an toàn kệ), khác với cảnh báo thể tích — đây là điểm cần người dùng quyết định.

### 3.3 Phân tích ảnh hưởng

| Thành phần | A | B | C |
|---|---|---|---|
| `src/models/capacity.js` | Thêm 3 hàm thuần | `checkBinCapacity` thêm phép kiểm tải | — |
| `modules/transfers/destination-capacity.js` | Dùng `allocateBins` (hành vi giữ nguyên) | Lọc ô theo tải còn lại | — |
| `modules/transfers/transfer.service.js` + routes/controller/validation | Thêm hàm đọc `putawaySuggestions` | — | `confirmTask`, `putawayParts`, `putawayBlocker` |
| Products/locations API + FE form | — | Thêm 2 trường nhập | — |
| Mọi lệnh gọi `verifyCapacity` (nhập, BF03, BF04, kiểm kê, trả hàng, đảo phiếu) | Không đổi | Có thể bị từ chối mới khi có dữ liệu tải | — |
| FE `PutawayDialog.tsx`, `PutawayLocationField.tsx`, `transfers/live/api.ts` | Nút gợi ý, nhãn xếp hạng | Hiển thị tải | Nút cất một phần |
| FE `warehouse-3d/*` | Không sửa | Không sửa | Không sửa |
| Hiệu năng | 1 endpoint đọc, truy vấn theo kho, tối đa ~7 truy vấn (vị trí, khóa kiểm kê, điểm giữ, số dư, lô, sản phẩm, kho) | +0 truy vấn (cùng tài liệu) | — |

### 3.4 Tương thích ngược

- A: chỉ thêm endpoint đọc. Body `POST /transfers/tasks/:id/confirm`, `RACK_FIT_WARNING`, `acceptedRackFit` và token giữ nguyên. FE cũ vẫn chạy.
- B: trường tùy chọn, dữ liệu cũ không có giá trị ⇒ không kiểm tải ⇒ hành vi như cũ. Token cảnh báo thể tích không đổi vì tải là lỗi cứng riêng. Tồn đang vượt tải (nếu sau này nhập `maxLoadKg` nhỏ hơn tải hiện có) chỉ bị chặn khi thao tác **tăng** tải ô đó; thao tác lấy ra vẫn chạy (cần giống cách `fitAcceptedFor` không chặn ô không phải đích).
- C: TO cũ vẫn CONFIRMED; `putawayBlocker` vẫn yêu cầu CONFIRMED nên BF04 không tự hoàn tất khi còn PARTIAL.
- Một nguồn sự thật: số lượng tồn = `inventory_balances.quantityBase`; giữ hàng = `stock_reservations`; sức chứa còn lại = tính từ `warehouse_locations` + số dư bằng `capacity.js` (không lưu); xác nhận cất = `transfer_orders.workflowStatus` + `stock_transactions`. Không lưu bản sao sức chứa hay "đã gợi ý".

### 3.5 Thay đổi API

**Mới (A)** `GET /api/transfers/tasks/:id/putaway-suggestions?receiptLineId=<oid>` (tùy chọn lọc một dòng)

- Quyền: `stock_transfer:read` + `stock_transfer:receive` + quyền kho của TO (giống `getPutawayTask`, `transfer.service.js:296-300`). Chỉ cho TO PUTAWAY đang OPEN.
- Không ghi DB, không giữ chỗ. Xác nhận vẫn kiểm lại trong giao dịch.
- Phản hồi:

```json
{
  "taskId": "TO-...", "version": 3, "generatedAt": "2026-12-09T08:00:00Z",
  "lines": [{
    "receiptLineId": "...", "lotId": "...", "qtyBase": "120", "baseUnit": "VIEN",
    "plan": [{ "locationId": "...", "locationCode": "K01-T01-O02", "qtyBase": "80" },
             { "locationId": "...", "locationCode": "K01-T02-O01", "qtyBase": "40" }],
    "unplacedQtyBase": "0",
    "candidates": [{
      "locationId": "...", "locationCode": "K01-T01-O02",
      "reason": "SAME_LOT" | "EMPTY",
      "remainingQuantityBase": "80", "maxQuantityBase": "200",
      "footprintFits": true, "weight": { "remainingKg": "350.000", "unknown": false }
    }]
  }]
}
```

- Thứ tự xếp hạng: (1) ô STORAGE đang chứa cùng lô còn chỗ; (2) ô trống; trong mỗi nhóm dùng best-fit (sức chứa còn lại nhỏ nhất mà vẫn ≥ lượng cần), rồi `rack.code`, `rack.level`, `rack.bay`, `code`. Loại: ô không hoạt động, `rackSetupPending`, khóa kiểm kê, ô chứa lô khác, sức chứa còn lại = 0, `footprintFits=false` xếp cuối (vẫn hiện để người dùng thấy lý do). Các dòng cùng TO được phân bổ lần lượt để không gợi ý trùng chỗ.
- Mã `plan` có cùng dạng với `destinations[]` của `POST /transfers/tasks/:id/confirm`, nên FE chỉ cần chép sang.

**Không đổi**: `POST /transfers/tasks/:id/confirm`, `GET /transfers/options?mode=locations`, `GET /transfers/tasks/:id`.

**B**: `POST/PATCH` sản phẩm nhận `unitWeightKg`; `POST/PATCH /warehouse-locations` nhận `maxLoadKg`. Lỗi mới khi vượt tải: HTTP 400 `{code:'BIN_LOAD_EXCEEDED', details:{locationId, locationCode, maxLoadKg, loadKg}}`.

**C**: `confirmTask` cho phép `destinations` chỉ gồm một phần dòng/lượng + `shortReason`; trạng thái `OPEN → PARTIAL → CONFIRMED`.

### 3.6 Migration và rollback

- **A**: không cần migration.
- **C**: không cần migration (trạng thái là text).
- **B**: không cần backfill vì trường tùy chọn. Script dưới đây chỉ dùng khi người dùng có dữ liệu trọng lượng/tải để nạp. Theo mẫu `scripts/migrate-po-price-unit.mjs` (DRY_RUN mặc định, `--apply`, `--rollback <file>`, chặn URI không phải loopback trừ khi có `--allow-remote` và chỉ thị rollout rõ ràng).

`scripts/migrate-putaway-load-fields.mjs` (đề xuất, chưa tạo):

```js
// node scripts/migrate-putaway-load-fields.mjs --input load-fields.json            (dry run)
// node scripts/migrate-putaway-load-fields.mjs --input load-fields.json --apply
// node scripts/migrate-putaway-load-fields.mjs --rollback reports/putaway-load-<ts>.ejson
// load-fields.json: { "products": [{ "_id": "...", "unitWeightKg": "2.150" }],
//                     "locations": [{ "_id": "...", "maxLoadKg": "1000" }] }
import 'dotenv/config';
import mongoose from 'mongoose';
import { isLoopbackMongoUri } from '../src/config/local-mongo.js';
import { Product, WarehouseLocation } from '../src/models/runtime.js';
const D = mongoose.Types.Decimal128;

async function apply(input, session) {
  const report = { products: [], locations: [] };
  for (const [Model, rows, field, key] of [
    [Product, input.products ?? [], 'unitWeightKg', 'products'],
    [WarehouseLocation, input.locations ?? [], 'maxLoadKg', 'locations'],
  ]) for (const row of rows) {
    // Non-destructive: only set where the field is absent. Never overwrite existing values.
    const result = await Model.updateOne(
      { _id: row._id, [field]: { $exists: false } },
      { $set: { [field]: D.fromString(String(row[field])) } },
      { session, timestamps: false });
    if (result.modifiedCount === 1) report[key].push({ _id: row._id, value: String(row[field]) });
  }
  return report; // saved as EJSON before commit is reported to the user
}

async function rollback(report, session) {
  // Only unset values this run wrote and that nobody changed since.
  for (const [Model, rows, field] of [
    [Product, report.products, 'unitWeightKg'],
    [WarehouseLocation, report.locations, 'maxLoadKg'],
  ]) for (const row of rows)
    await Model.updateOne({ _id: row._id, [field]: D.fromString(row.value) },
      { $unset: { [field]: '' } }, { session, timestamps: false });
}
// main(): parse args, refuse non-loopback URI without --allow-remote, validate every value > 0
// with at most 3 decimals, run apply/rollback inside session.withTransaction(transactionOptions),
// write the report file atomically (tmp + rename) as migrate-po-price-unit.mjs does.
```

Tương đương mongosh (cho một bản ghi, chạy trên DB local):

```js
db.products.updateOne({ _id: ObjectId("..."), unitWeightKg: { $exists: false } },
  { $set: { unitWeightKg: NumberDecimal("2.150") } });
// rollback
db.products.updateOne({ _id: ObjectId("..."), unitWeightKg: NumberDecimal("2.150") },
  { $unset: { unitWeightKg: "" } });
```

Cam kết: script chỉ chạm `products` và `warehouse_locations`, chỉ ghi trường mới khi chưa có, không xóa hoặc sửa `inventory_balances`, `stock_transactions`, `stock_reservations`, `transfer_orders`, `internal_transfer_requirements`; lịch sử tồn, cất hàng và giữ hàng được giữ nguyên. Rollback chỉ `$unset` đúng giá trị script đã ghi.

### 3.7 Kế hoạch kiểm thử

Theo AGENTS.md: không tạo file test mới nếu người dùng chưa yêu cầu rõ. Chạy luồng chính trước, dùng DB local `rs0` tách riêng (`test_putaway_<ObjectId>`), xóa sau khi kiểm. Không ghi Atlas.

| Mức | Trường hợp | Kiểm |
|---|---|---|
| UT 5.1 `allocateBins` (Transfers/BF04) | Một ô đủ; best-fit chọn ô nhỏ nhất đủ chứa; chia nhiều ô khi không ô nào đủ; còn dư `unplaced`; cùng lô xếp trước | Kết quả trả về |
| UT 5.1 `footprintFit` | Vừa khi xoay 90°; quá dài; cao hơn ô; thiếu kích thước | Cờ trả về |
| UT 5.1 `rankPutawayBins` | Loại ô khóa kiểm kê, chưa cấu hình, khác lô | Thứ tự, lý do |
| UT 5.1 `checkDestinationSpace` sau refactor | Bộ test sẵn có của destination-capacity/BF04 cho cùng kết quả | Không hồi quy |
| UT 5.1 `checkBinCapacity` (chỉ B) | Đúng bằng tải; vượt tải → lỗi cứng; thiếu trọng lượng → không kiểm; ô không phải đích đang quá tải không chặn lệnh lấy ra | Lỗi/giá trị |
| IT 5.2 BF04 (luồng chính) | Lập → duyệt (người khác) → xuất → nhận → gọi gợi ý → xác nhận đúng `plan` → BF04 COMPLETED; số dư đúng ô/lô, sổ biến động khớp | Trạng thái lưu, số dư |
| IT 5.2 BF04 thay thế | Hai TO cùng được gợi ý một ô; TO sau nhận `RACK_FIT_WARNING`/lỗi một lô; idempotency replay | Không ghi đôi |
| ST 5.3 HTTP | Gợi ý cho người không có quyền kho → 403; TO đã CONFIRMED → 400 | Mã lỗi |
| ST 5.3 UI (Thủ kho đích) | Bấm "Gợi ý vị trí", các dòng chia được điền sẵn, xác nhận thành công | Ảnh màn hình |
| BF03 hỗ trợ | Chọn đích BF03 không đổi hành vi | Không hồi quy |
| FE | `tsc` + ESLint file đổi; kiểm thành phần tính riêng, không tính vào số UT | — |

## 4. Quyết định chờ người dùng (lịch sử, đã trả lời ở mục 5)

1. Duyệt **A** (gợi ý vị trí, không đổi schema)? — khuyến nghị: Có.
2. Làm **B** (tải trọng) không? Nếu có: vượt tải là lỗi cứng (khuyến nghị) hay cảnh báo bỏ qua được như thể tích?
3. Làm **C** (cất một phần BF04, thay quyết định 17/11 "xác nhận một lần")? — khuyến nghị: Chưa.
4. Xếp hạng ô: cùng lô → best-fit → kệ/tầng/ô thấp trước. Có muốn ưu tiên tầng thấp cho hàng nặng không?

Ở thời điểm đề xuất chưa có code, migration hay ghi database nào.

## 5. Quyết định đã duyệt và trạng thái triển khai — 09/12/2026

| Câu hỏi | Quyết định | Đã triển khai |
| --- | --- | --- |
| Ô một lô hay nhiều lô | Mixed SKU: một ô STORAGE chứa nhiều mã hàng, nhiều lô; mỗi số dư vẫn tách theo mã, lô, chất lượng, chủ sở hữu, phần đóng gói, điểm giữ hàng | `capacity.js` bỏ lỗi "một lô"; `stock.js` đổi `assertEmptyRackDestination` thành `assertStorageDestinationReady` (chỉ chặn ô kệ chưa thiết lập; giữ tên cũ làm bí danh); `opening-stock`, `destination-capacity`, `rack-contents` và FE (`rackFit`, `PutawayLocationField`, `PutawayDialog`, `MoveForm`, `MoveSlotMap`) bỏ chặn ô đang có hàng |
| A — gợi ý vị trí | Có. Ưu tiên cùng mã cùng lô → cùng mã khác lô → mã khác → ô trống; Best Fit trong nhóm; hòa theo dãy kệ, tầng, khoang, mã ô; chia nhiều ô; báo lượng chưa xếp; không ghi, không giữ chỗ | `GET /api/warehouse-transfers/tasks/:id/putaway-suggestions` (`putaway-suggestions.js`), `allocateBins`/`putawayPriority` thuần trong `capacity.js`; kiểm tra sức chứa đích trước xuất BF04 dùng chung `allocateBins` (giữ hành vi); nút "Gợi ý vị trí" trong PutawayDialog |
| B — tải trọng | Hoãn. Không thêm `unitWeightKg`/`maxLoadKg`, không migration, không seed | Không làm; mục 3.6 không áp dụng |
| C — cất một phần BF04 | Có. `OPEN → PARTIAL → CONFIRMED`, nhiều lần xác nhận, lượng còn lại tính từ sổ kho, idempotent, chống phiên bản cũ, lỗi chỉ hoàn tác lần hiện tại, BF04 chỉ hoàn thành khi cất hết hàng tốt | `transfer.service.js` (`putawayParts`, `planPutaway`, `confirmTask`, `getPutawayTask`), `putaway-progress.js`, `transfer-completion.js`; FE PutawayDialog, danh sách cất hàng, trang chuyển kho |
| Kích thước | Giữ tính thể tích, `RACK_FIT_WARNING`, token bỏ qua và kiểm tra trong giao dịch. Không lọt kích thước tách khỏi thiếu thể tích; thể tích không bảo đảm xếp vừa | `fitsDimensions`; gợi ý loại ô không lọt và báo `dimensionMismatchCount` |

Không đổi schema, index hay collection. Không có migration. `PARTIAL` là giá trị đã có của `transfer_orders.workflowStatus` (BF03 dùng sẵn).

Kiểm tra: test/putaway-capacity.test.js (21 unit), test/putaway-mixed-partial.integration.test.js (9 integration) và toàn bộ test backend (101 test: 98 đạt, 3 bỏ qua có sẵn, 0 lỗi) trên replica set local tạm; FE: typecheck, eslint và test/features/transfers/putawayAllocation.test.ts (6 kiểm tra giao diện, không tính vào số unit test).

### 5.1 Tồn đọng màn 3D (kiểm tra 09/12/2026; đã sửa cùng ngày trong Phase 5A)

Đã xử lý theo chỉ thị Phase 5 ngày 09/12/2026: sơ đồ 3D nhận ô đích đang có hàng, liệt kê mọi lô và tính cảnh báo bằng thể tích máy chủ. Tải trọng (phương án B) và giữ chỗ ô đích cũng đã triển khai. Xem [RACK_STORAGE.md](RACK_STORAGE.md) mục "Sơ đồ 3D theo Mixed SKU" và "Tải trọng ô và giữ chỗ ô đích", [BF04_API.md](putaway/PUTAWAY_API.md). Nội dung dưới đây là ghi nhận lúc kiểm tra.

Module `features/warehouse-3d` chưa theo quy tắc Mixed SKU:

- `RackViewer.tsx` (dòng 27 và 47): khi chuyển hàng trên sơ đồ, chỉ ô **trống** (`!slot.contents`) được chọn làm đích.
- `RackMoveDialog.tsx` (dòng 48): trước khi lập lệnh BF03, từ chối nếu ô đích `rackOccupied` ("Hãy chọn lại hàng và ô trống").
- `RackPanel.tsx` (dòng 46) và `RackMoveDialog.tsx` (dòng 96): hiện `load.lot`, tức chỉ lô đầu tiên của ô. Cảnh báo sức chứa trong hộp thoại dùng `load.quantityBase` và kích thước sản phẩm của lô đầu, nên với ô nhiều lô/mã hàng con số hiển thị thấp hơn thực tế. Lệnh vẫn chuyển mọi số dư của ô nguồn.

Chênh lệch: backend (BF03 `confirm`, `verifyCapacity`) cho phép ô đích đang có hàng nếu đủ thể tích; màn chuyển vị trí thường (`MoveForm`) cũng đã cho phép; riêng sơ đồ 3D chặn ở giao diện. Không gây sai dữ liệu, chỉ hạn chế thao tác.

Đề xuất sửa sau (cần duyệt riêng): bỏ điều kiện `!slot.contents` và `dest.rackOccupied`, chỉ chặn ô ngưng hoạt động, khóa kiểm kê hoặc chưa thiết lập kệ; tính cảnh báo bằng tổng thể tích mọi lô của ô nguồn (`lots[]` từ rack-contents) so với sức chứa còn lại của ô đích; RackPanel và RackMoveDialog liệt kê `lots[]` (mã hàng, lô, số lượng) thay cho một lô.

Còn lại / rủi ro: màn thiết kế 3D (`features/warehouse-3d/RackMoveDialog.tsx`) không được sửa theo chỉ thị nên vẫn chặn chọn ô đang có hàng phía giao diện (backend cho phép); nhãn ô trên sơ đồ 3D chỉ hiện lô đầu tiên; gợi ý dựa trên thể tích nên không bảo đảm xếp vừa thực tế.
