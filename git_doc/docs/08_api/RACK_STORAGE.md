# Sức chứa vị trí theo thể tích

Cập nhật 08/12/2026 theo yêu cầu bỏ tính và sắp xếp theo pallet. Quy tắc trong tài liệu này thay thế quy cách pallet và cảnh báo khoảng nâng trước đây. Cập nhật 09/12/2026 theo chỉ thị duyệt triển khai: một ô lưu trữ được chứa nhiều mã hàng và nhiều lô (Mixed SKU), có gợi ý vị trí cất hàng; tải trọng (kg) hoãn lại.

## Công thức

- Một đơn vị cơ sở = product.lengthMm × product.widthMm × product.heightMm. Với gạch, heightMm là độ dày một viên, không phải chiều cao hộp.
- Thể tích ô = usableLengthMm × usableWidthMm × rack.heightMm. Vị trí sàn dùng warehouse.clearHeightMm.
- Đã dùng = tổng quantityBase × thể tích sản phẩm của các số dư tại ô, gồm mọi tình trạng chất lượng/chủ sở hữu.
- Tối đa theo thể tích = floor(thể tích ô / thể tích đơn vị cơ sở).
- Còn chứa được = max(0, floor((thể tích ô − đã dùng) / thể tích đơn vị cơ sở)).
- Hộp nguyên = floor(số viên / piecesPerCarton). Không dùng kích thước ngoài hộp, đế pallet, số lớp, quy cách xếp hay khoảng nâng để tính sức chứa.

Ô tập kết (`STAGING`) không giới hạn thể tích (09/12/2026, quyết định người dùng): lệnh ghi không kiểm sức chứa ở ô này, `GET /api/warehouse-locations/:id` trả `capacity.capacityMm3 = null`, `capacity.unlimited = true` và vẫn trả thể tích đã chiếm. Từ 09/12/2026 (quyết định người dùng, thay quy tắc "Tiếp nhận hoặc Tập kết" cùng ngày) hàng tốt chỉ nhập và cất từ ô Tập kết.

Kiểm sức chứa kho đích trước khi xuất điều chuyển tính hàng đang đi đường, hàng tốt đang ở ô Tập kết và lượng sắp xuất. Mỗi lượng tính một lần; phần đã giữ ô đích chỉ trừ vào chỗ trống của ô, không tính lại là hàng chờ cất (sửa 10/12/2026).

Số lượng này là giới hạn lý thuyết theo thể tích, không bảo đảm xếp vừa theo hình học, hướng xếp hoặc tải trọng. Thiếu kích thước dương thì báo rõ, không coi sức chứa là vô hạn.

## Nhiều mã hàng, nhiều lô trong một ô (09/12/2026)

Quy tắc "mỗi ô lưu trữ chỉ chứa một lô" (08/12/2026) đã bị thay thế. Một ô STORAGE được chứa nhiều mã hàng và nhiều lô. Áp dụng như nhau cho nhập mua, nhập khác, cất hàng BF04, chuyển vị trí BF03 và mọi thao tác ghi tồn khác vào ô lưu trữ.

- Mỗi số dư vẫn tách theo mã hàng, lô, chất lượng, ownerType/ownerId, phần đóng gói và điểm giữ hàng. Không gộp số dư khác lô; truy vết lô giữ nguyên.
- Thể tích đã dùng cộng mọi số dư dương tại ô (mọi mã hàng, lô, chất lượng, chủ sở hữu), mỗi số dư nhân thể tích sản phẩm của chính nó.
- Vẫn giữ: tách chất lượng (hàng lỗi vào QUARANTINE), hạn chế chủ sở hữu, hàng cách ly/khóa, khóa kiểm kê, ô ngưng hoạt động và ô kệ chưa thiết lập (rackSetupPending) không nhận hàng.
- Ô chỉ có một mã hàng (một hay nhiều lô): cảnh báo giữ các trường số lượng như trước. Ô nhiều mã hàng: không có "số lượng tối đa" của một mã; cảnh báo báo theo m³ với maxQuantityBase = null, unitVolumeMm3 = null, quantityBase = null và productCount. Có nhiều lô thì kèm batchIds.
- Sơ đồ ô trả `entries[].productDimensions` cho từng số dư. Khi chuyển nguyên ô, giao diện kiểm từng mã hàng trước khi chọn đích. Các trường cũ ở cấp ô vẫn mô tả lô đầu tiên.

## Kích thước một đơn vị và thể tích

Theo quyết định ngày 14/12/2026, FE và BE đều kiểm tra kích thước khi tạo, sửa và xác nhận chuyển vị trí BF03, kể cả đổi đích cho lượng còn lại. Cất hàng cũng kiểm tra khi giữ chỗ và xác nhận. Quy tắc áp dụng cho đích `STORAGE` ở cả hai chế độ tải trọng.

Với mỗi mã hàng, `fitsDimensions` so sánh ba cạnh của một đơn vị cơ sở theo thông số sản phẩm với chiều dài và rộng sử dụng của ô, cùng chiều cao tầng kệ hoặc chiều cao thông thủy của kho đối với ô sàn. Sắp xếp hai bộ cạnh theo thứ tự tăng dần cho phép xoay theo trục. Cạnh bằng giới hạn vẫn đạt. Chưa mô phỏng cách xếp nhiều đơn vị trong không gian.

Ví dụ, hàng 1.200 × 900 × 10 mm không lọt ô 1.000 × 800 × 500 mm dù còn thể tích. BE trả HTTP 400 `DIMENSION_MISMATCH` nếu hàng quá cỡ hoặc `DIMENSIONS_MISSING` nếu thiếu kích thước. `acceptedRackFit` không thể bỏ qua hai lỗi này. FE khóa ô cả trong danh sách lẫn trên sơ đồ, kể cả khi chưa có gợi ý từ máy chủ.

## Gợi ý vị trí cất hàng (09/12/2026)

GET /api/putaway/tasks/:id/putaway-suggestions chỉ đọc, không ghi và không giữ chỗ; (09/12/2026: kho `ENFORCED` mà sản phẩm chưa có `unitWeightKg` thì mọi ô có giới hạn tải báo `PRODUCT_WEIGHT_MISSING` thay vì `NO_ROOM`, và dòng hàng có `reason: PRODUCT_WEIGHT_MISSING`) lệnh xác nhận vẫn kiểm tra lại mọi ô trong giao dịch. Thứ tự ưu tiên (Existing SKU First): 1 ô có cùng mã hàng cùng lô, 2 cùng mã hàng lô khác, 3 ô trống, 4 ô đang có mã hàng khác (ô ghép). Thứ tự 3 và 4 đổi ngày 10/12/2026 theo yêu cầu người dùng; trước đó ô ghép đứng trước ô trống. Trong mỗi nhóm dùng Best Fit: ô có sức chứa nhỏ nhất mà nhận đủ toàn bộ lượng còn lại; hòa thì theo mã dãy kệ, tầng, khoang, mã ô. Không ô nào nhận đủ thì chia nhiều ô (lấp ô lớn nhất trong nhóm rồi tiếp tục) và báo unplacedQtyBase. Ô một đơn vị không lọt (fitsDimensions = false) bị loại và đếm vào dimensionMismatchCount. Ô thiếu kích thước, ô có tồn mà sản phẩm thiếu kích thước, ô đang khóa kiểm kê không được gợi ý (đếm trong excluded). Hợp đồng chi tiết trong [hợp đồng cất hàng](putaway/PUTAWAY_API.md). Màn cất hàng: nút "Gợi ý vị trí" điền sẵn các ô; mỗi ô có nhãn P1–P4 theo nhóm ưu tiên, nhãn mất khi người dùng đổi ô; lượng chưa có chỗ báo bằng hộp và tên đơn vị trong danh mục.

## Giao diện và dữ liệu

Tạo kệ/Thêm tầng nhập chiều cao và số ô, không nhập khoảng nâng. Backend cho liftMm = 0. Tạo kệ là khung trong panel phải của màn thiết kế, không mở hộp thoại; chiều cao tầng 1 nhập bằng mét (tối đa 3 chữ số thập phân), màn hình gửi heightMm = mét × 1000. Tạo xong, 2D và 3D tự đưa khung nhìn tới các ô vừa thành kệ. Quy cách stacking và measuredLoad cũ vẫn đọc được để tương thích dữ liệu, nhưng không tham gia tính sức chứa. Không xóa tồn hoặc sửa lô cũ.

Khung kệ 3D (08/12/2026): bốn trụ góc, bốn mặt bên để trống không có thanh giằng; mỗi mức tầng và nóc có dầm đủ bốn cạnh; mỗi tầng có sàn đáy, kể cả tầng sát nền. Nút Xoay 90° (phím R) trên màn thiết kế xoay cả kệ (mọi khoang của kệ có ô đang chọn) một phần tư vòng trên mặt bằng: mỗi ô đổi rộng/dài, nhóm được đẩy lại vào trong khu; chồng lên ô khác hoặc không đủ chỗ thì không đổi. Xoay chỉ sửa bản nháp, phải Lưu bản nháp; khi lưu, kích thước sử dụng của vị trí đồng bộ theo ô như sửa kích thước thông thường.

Sơ đồ kệ vẽ khối hàng theo thể tích đã dùng, không vẽ đế pallet. Hình khối chỉ minh họa mức chiếm chỗ. Khung ô hiển thị thể tích, số lượng tối đa và số lượng còn chứa được. BF03/BF04 hiển thị sức chứa khi chọn đích; BF04 chỉ mở bản đồ khi bấm Chọn vị trí bằng bản đồ 3D.

## Cảnh báo và xác nhận

Trong giao dịch, `verifyCapacity` tính lại thể tích sau khi cộng lượng thực chuyển. Cất hàng và chuyển vị trí cho phép xác nhận cảnh báo vượt tổng thể tích. Kích thước từng đơn vị, lô, quyền, khóa kiểm kê, phiên bản, số lượng và quy tắc tải trọng vẫn bắt buộc.

Giữ tên API RACK_FIT_WARNING và acceptedRackFit để không phá hợp đồng gửi lệnh. Nội dung đã đổi sang thể tích. Một cảnh báo cho mỗi vị trí, gồm locationId, locationCode, quantityBase, maxQuantityBase, unitVolumeMm3, capacityVolumeMm3, occupiedVolumeMm3, excessVolumeMm3, message; ô nhiều mã hàng thêm productCount và để null các trường số lượng của một mã (09/12/2026). Cảnh báo trả HTTP 400 với code RACK_FIT_WARNING. Token gắn với các điều kiện này. Lần đầu bị cảnh báo không ghi tồn. Chấp nhận token đúng mới ghi; token cũ khi dung lượng thay đổi cần xác nhận lại. UI đối chiếu vị trí và thể tích vượt để một lần bấm bỏ qua hoàn tất, không lặp cảnh báo giống nhau.

Các nghiệp vụ khác dùng chung phép tính nhưng giữ cơ chế từ chối khi vượt dung lượng hiện có, không tự bỏ qua.

## Sơ đồ 3D theo Mixed SKU (09/12/2026, Phase 5A)

Nguồn: chỉ thị Phase 5 của người dùng ngày 09/12/2026 (cho phép sửa `features/warehouse-3d`). Chuyển nguyên ô trên sơ đồ 3D nhận cả ô đích đang có hàng (mọi mã hàng, mọi lô). Giao diện chỉ từ chối ô không phải STORAGE trên kệ, ô ngưng hoạt động và chính ô nguồn; khóa kiểm kê, chất lượng, chủ hàng, sức chứa được lệnh BF03 kiểm lại trong giao dịch.

`GET /api/warehouse-catalogue/:id` trả mỗi vị trí STORAGE: `capacityVolumeMm3` (cả ô trống), `contents.entries[]` (mỗi số dư dương: SKU, tên, lô, chất lượng, chủ hàng và tên chủ hàng, số lượng, đơn vị), `contents.occupiedVolumeMm3` và `remainingVolumeMm3` cộng thể tích mọi số dư. Khi ô có nhiều mã hàng, `maxQuantityBase`/`remainingQuantityBase` để trống vì quy về số lượng của một mã sẽ sai. Sửa kèm: `warehouseDetail` trước đây không chọn `warehouseId` nên ô ngoài kệ luôn `capacityUnknown`.

Giao diện (`RackPanel`, `RackEntries`, `RackMoveDialog`, `rackMoveFit.ts`) liệt kê mọi dòng tồn trong ô (mục mở rộng "Hàng trong ô") và tính phần vượt khi chuyển nguyên ô bằng chính số liệu máy chủ: vượt = thể tích đang dùng ở ô đích + chỗ lệnh cất khác đang giữ + thể tích hàng chuyển − sức chứa. Số này trùng với `excessVolumeMm3` của `RACK_FIT_WARNING`, nên nút bỏ qua cảnh báo dùng được ngay.

## Tải trọng ô và giữ chỗ ô đích (09/12/2026, Phase 5D/5E)

Màn Thêm sản phẩm và API tạo sản phẩm yêu cầu khối lượng mỗi viên. [Hợp đồng tạo sản phẩm](NATIVE_MODEL_RUNTIME.md#tạo-sản-phẩm)

**Trường mới:** `products.unitWeightKg` (kg cho một đơn vị gốc) và `warehouse_locations.maxLoadKg` (kg), số dương, tối đa 3 chữ số thập phân. Trong schema cả hai tùy chọn để tài liệu cũ vẫn hợp lệ; không có migration, tài liệu cũ không bị gán giá trị đoán. **Chính sách triển khai theo giai đoạn (chỉ thị người dùng 09/12/2026, thay quyết định "bắt buộc khai báo ngay" cùng ngày):** không bắt mọi ô hiện có khai báo `maxLoadKg` ngay; hệ thống không tự điền hay đoán số liệu tải. Nhập qua `PUT /api/products/:id` (13/12/2026: `unitWeightKg` bắt buộc khi tạo và sửa, không còn cho bỏ trống hoặc xóa) và form vị trí `POST /api/warehouse-locations` và `PATCH /api/warehouse-locations/:id`: `maxLoadKg` tùy chọn, trừ khi kho đang ở chế độ ENFORCED thì ô STORAGE đang hoạt động thiếu trường bị từ chối 400 "Kho X đang bắt buộc kiểm tải trọng: vị trí lưu trữ phải khai báo tải trọng tối đa (kg)". Giao diện: ô "Khối lượng một đơn vị cơ bản (kg)" khi sửa sản phẩm, ô "Tải trọng tối đa (kg)" (tùy chọn, "Để trống nếu chưa có số liệu được duyệt") trong form vị trí STORAGE. Nhập `unitWeightKg` ở trang tạo sản phẩm (ô "Khối lượng mỗi viên (kg)", gửi trong `POST /api/products`) hoặc ở form Sửa sản phẩm; trang chi tiết sản phẩm hiện giá trị này hoặc "Chưa khai báo" (09/12/2026). Màn cất hàng tự giảm SL cất về chỗ còn lại của ô được chọn (thể tích, và tải trọng khi kho `ENFORCED`), không vượt lượng chưa chia; nhập theo hộp thì làm tròn xuống hộp nguyên (09/12/2026). Lệnh xác nhận vẫn kiểm lại trên máy chủ.

**Màn cất hàng (FE, 09/12/2026):** chọn ô, kể cả đổi sang ô khác, thì SL cất của dòng bằng chỗ còn lại của ô (thể tích, và tải trọng khi kho `ENFORCED`), không quá lượng chưa chia, làm tròn xuống hộp nguyên; người dùng vẫn giảm được. Dưới ô hiện "Sức chứa tối đa:", "Hộp: …" và "Trọng tải: còn/tối đa kg". Danh sách không ghi mã P1–P4 (đã xếp theo ưu tiên); ô đã chọn ở dòng khác và ô không phù hợp nằm cuối. Bản đồ 3D mở ra zoom vào kệ của ô đang chọn. Máy chủ vẫn kiểm tra lại thể tích và tải trọng khi xác nhận.

**Nguồn cất hàng (09/12/2026, quyết định người dùng):** hàng tốt chỉ nhập vào ô Tập kết và dòng cất chỉ lấy tồn nhận hàng tốt (chủ STORE) đang ở ô Tập kết (`INBOUND_LOCATION_TYPES = ['STAGING']`). Ô Tiếp nhận không còn nhận hàng tốt; tồn cũ đang nằm ở ô Tiếp nhận phải chuyển vị trí (BF03) sang ô Tập kết trước khi cất. Dòng "Trọng tải" trên màn cất hiện tải đã dùng sau lần cất / tải tối đa.

**Chế độ kiểm tải theo kho** (`warehouses.weightEnforcement`, thiếu trường = `MONITOR`):

- `MONITOR` (mặc định, mọi kho hiện có): không chặn thao tác kho vì tải trọng. Phép đọc vẫn báo `EXCEEDED` hoặc `WEIGHT_NOT_CONFIGURED`; thiếu dữ liệu không bao giờ hiện là đạt. Gợi ý cất hàng không giới hạn số lượng theo tải.
- `ENFORCED`: ô STORAGE (ô kệ có `rack`, và ô sàn không có `rack` — `maxLoadKg` của ô sàn là giới hạn tải sàn đã duyệt) bị chặn cứng `BIN_LOAD_EXCEEDED` và `WEIGHT_NOT_CONFIGURED` khi tăng tồn. Loại ô khác (RECEIVING, STAGING, QUARANTINE, CUSTODY) giữ quy tắc vận hành hiện có: không có `maxLoadKg` thì không giới hạn tải.
- **Báo cáo sẵn sàng** `GET /api/warehouse-catalogue/:id/weight-readiness` (`warehouse_location:read`, đúng kho): `weightEnforcement`, `eligibleStorageLocations {total, rack, floor}` (ô STORAGE đang hoạt động), `configuredMaxLoad`, `missingMaxLoad`, `stockedProducts {total, withUnitWeight, missing[]}`, `catalogueProducts {total, withUnitWeight}`, `readyLocations`, `notReadyLocations`, `overloadedLocations`, `canEnforce` và `locations[]` (`locationCode, kind RACK|FLOOR, maxLoadKg, status, occupiedKg, remainingKg, ready, reasons, missingWeightProductIds`). Ô sẵn sàng = có `maxLoadKg` và mọi mã hàng đang có/đã giữ có `unitWeightKg`.
- **Đổi chế độ** `POST /api/warehouse-catalogue/:id/weight-enforcement` (`warehouse_location:update`; Chủ kho có quyền, Nhân viên kho không) `{ mode, reason, expectedUpdatedAt, idempotencyKey }`: lệnh `SET_WEIGHT_ENFORCEMENT` có OperationRecord và AuditLog (lý do, trước/sau). Chỉ bật `ENFORCED` khi báo cáo `canEnforce`; nếu không 400 `WEIGHT_NOT_CONFIGURED` với `details { notReadyLocations, missingMaxLoad, missingWeightProductIds, locations }`. Về `MONITOR` lúc nào cũng được (gỡ chặn ngay). Cùng khóa và thân lệnh trả kết quả gốc; `expectedUpdatedAt` cũ trả 409.
- Giao diện: tab "Tải trọng" ở chi tiết kho (`WeightReadinessPanel`) hiện chế độ, số liệu, ô chưa sẵn sàng (liên kết tới trang sửa vị trí) và mã hàng thiếu khối lượng (liên kết tới sản phẩm); nút "Bật kiểm tải trọng" khóa khi chưa đủ cấu hình.

**Công thức** (một nơi tính: `locationLoadCheck` trong `src/models/capacity.js`, dữ liệu do `src/shared/utils/location-space.js` nạp):

- tải đang có = Σ(số lượng mọi số dư dương ở ô × `unitWeightKg` của sản phẩm), mọi mã hàng, lô, chất lượng, chủ hàng;
- tải đã giữ = Σ(phần còn mở của giữ chỗ ACTIVE, chưa hết hạn, của **lệnh khác** × `unitWeightKg`); lệnh đang xác nhận không tự trừ chỗ của mình;
- tải thêm = lượng thao tác này đưa vào × `unitWeightKg`;
- tải dự kiến = đang có + đã giữ + thêm; vượt khi dự kiến > `maxLoadKg`.

**Trạng thái:** `OK`, `EXCEEDED`, `WEIGHT_NOT_CONFIGURED` với lý do `LOCATION_MAX_LOAD_MISSING` (ô chưa khai báo giới hạn) hoặc `PRODUCT_WEIGHT_MISSING` (ô có giới hạn nhưng có mã hàng chưa khai báo khối lượng). Thiếu dữ liệu không bao giờ được coi là đạt.

**Khi ghi tồn (chỉ kho ENFORCED):** chỉ các thao tác tăng tồn ở ô (`receiveStock`, ô đích của `moveStock`, ô đích custody) gọi kiểm tải trước khi ghi (`assertStorageDestinationReady` → `assertLocationLoad`). Thao tác giảm tải không bao giờ bị chặn, kể cả khi ô đang quá tải.

- Vượt: HTTP 400 `code: BIN_LOAD_EXCEEDED`, `details` = `{ locationId, locationCode, maxLoadKg, occupiedKg, reservedKg, requestedKg, projectedKg }`. Chặn cứng, không có token bỏ qua (`acceptedRackFit` không áp dụng).
- Ô có `maxLoadKg` mà có mã hàng (đang có, đã giữ hoặc đưa vào) thiếu `unitWeightKg`: HTTP 400 `code: WEIGHT_NOT_CONFIGURED`, `details.missingWeightProductIds`.
- Lỗi thiếu khối lượng sản phẩm có `details.reason = PRODUCT_WEIGHT_MISSING`.
- Ô STORAGE không có `maxLoadKg` trong kho ENFORCED: mọi thao tác tăng tồn bị chặn 400 `WEIGHT_NOT_CONFIGURED`, `details: { locationId, locationCode, reason: LOCATION_MAX_LOAD_MISSING }`; gợi ý cất hàng, phân bổ ô BF04 và giữ chỗ coi ô đó không còn tải. Giảm tải vẫn được.
- Ảnh hưởng dữ liệu hiện có: không có. Mọi kho hiện có ở `MONITOR`, không thao tác nào bị chặn vì tải trọng cho đến khi Chủ kho bật `ENFORCED` sau khi báo cáo sẵn sàng đủ. Ô tạo từ bản vẽ 3D hoặc "Thêm tầng" trong kho đã ENFORCED chưa có `maxLoadKg` nên chưa nhận hàng cho đến khi nhập tải trọng. Seed demo (`src/seeds`) chưa có hai trường này.
- Chưa kiểm tải: hàng hỏng trả về trong giao hàng (`delivery-stock.js`) và chênh lệch tăng khi chốt kiểm kê (ghi nhận số đếm thực tế).

Cảnh báo `RACK_FIT_WARNING` chỉ áp dụng cho tổng thể tích. Tải trọng chặn thao tác ở chế độ `ENFORCED`. Phần lệnh khác đang giữ chỗ được cộng vào tải trọng và phần thể tích của ô tăng tồn trong giao dịch (`reservedVolumeMm3`).

**Đọc:** `GET /api/warehouse-catalogue/:id` thêm mỗi vị trí STORAGE `reservedVolumeMm3` và `load: { status, reason?, maxLoadKg, occupiedKg, reservedKg, remainingKg }`; bảng ô 3D hiện dòng "Tải trọng" và "Lệnh cất khác đang giữ". Gợi ý cất hàng và kiểm chỗ BF04 (`storageBins`, `allocateBins`, `binRoom`) trừ chỗ lệnh khác đã giữ và, chỉ ở kho ENFORCED, giới hạn số lượng theo tải còn lại; ô có giới hạn tải không nhận mã thiếu khối lượng. Ứng viên gợi ý có `loadStatus`, `load` và `maxByLoadBase`; `excluded.loadBlocked` đếm ô hết tải. `GET /api/warehouse-catalogue/:id` thêm `weightEnforcement` và `load.enforced` cho từng ô.

**Nhập tải trọng cho nhiều ô (09/12/2026, yêu cầu người dùng):**
- **API:** `POST /api/warehouse-locations/max-load`. Body `{ warehouseId, locationIds (1–500, không trùng), maxLoadKg: "500" | null, idempotencyKey }`, quyền `warehouse_location:update`, đúng kho.
- **Cách lưu:** một lệnh, được hết hoặc không được gì. Các ô cùng nhận một giá trị; `null` bỏ giới hạn.
- **Áp cùng quy tắc với form vị trí:**
  - ô đang khóa kiểm kê bị từ chối;
  - kho ENFORCED không cho bỏ giới hạn của ô STORAGE đang hoạt động;
  - hàng đang có phải còn vừa (`verifyCapacity`).
- **Ghi nhận:** mỗi ô đổi tăng `version` và `operationVersion`. Audit `SET_LOCATION_MAX_LOAD` ghi giá trị cũ và mới của từng ô.
- **Giao diện (màn Thiết kế kho):** khi chọn một hoặc nhiều ô, panel phải có khối "Tải trọng tối đa · N ô", nút "Lưu cho N ô" và nút "Bỏ giới hạn".
  - Chọn ô kệ trong 3D: áp dụng cho các ô đó.
  - Chọn ô trên mặt bằng: một khoang kệ tính là mọi tầng của khoang đó, ô sàn là chính vị trí của nó.
- Mã: `setLocationsMaxLoad`, `locationsMaxLoadBody`, FE `CellsMaxLoad.tsx`.

**Ô mặt bằng của tầng trên (09/12/2026):** mỗi khoang kệ chỉ có một ô trên mặt bằng, gắn với vị trí tầng 1; các tầng trên dùng chung ô đó.
- `GET /api/warehouse-locations/:id` trả thêm `bayLocationIds`: id các vị trí khác cùng kệ và cùng khoang (rỗng với ô không thuộc kệ).
- Trang chi tiết vị trí hiện ô của khoang ở mục "Ô trên bản vẽ kho", kèm câu "Tầng N dùng chung ô mặt bằng với khoang B của kệ K".
- Thống kê "Vị trí gán ô" và danh sách vị trí trên màn thiết kế cũng tính các tầng này là đã gán ô. Khi bản nháp trùng bản đã áp dụng, trang vị trí chỉ hiện một dòng "Đang dùng"; màn thiết kế ghi "Đã áp dụng" hoặc "Đã lưu nháp, chưa áp dụng".

Giữ chỗ ô đích cho lệnh cất hàng: xem [BF04_API.md](putaway/PUTAWAY_API.md).

## Điểm mã nguồn

- src/models/capacity.js — productVolume, locationVolume, volumeCapacity, checkBinCapacity; 09/12/2026 thêm fitsDimensions, putawayPriority, allocateBins (Best Fit thuần, không ghi DB).
- src/shared/utils/stock.js — kiểm tra trong giao dịch và token xác nhận.
- src/shared/utils/rack-contents.js — nội dung và sức chứa cho bản đồ.
- src/modules/transfers/destination-capacity.js — kiểm tra sức chứa kho đích trước xuất (dùng allocateBins) và storageBins (danh sách ô còn trống cho gợi ý).
- src/modules/transfers/putaway-suggestions.js — API gợi ý vị trí cất hàng.
- FE src/shared/lib/rackFit.ts và features/transfers/live/PutawayFit.tsx — hiển thị và xác nhận cảnh báo.

## Kiểm tra ngày 08/12/2026

Không tạo file test mới. Thực thi ứng dụng thật với bản sao database local có tên test_volume_<ObjectId>, xóa bản sao sau kiểm tra.

- System HTTP BF04 — lập, duyệt bằng người khác, xuất, nhận bằng thủ kho đích, cất thành công; xác nhận số dư đúng ô/lô.
- System UI BF04 — đăng nhập, mở bản đồ, bấm ô trống, thấy đúng một cảnh báo vượt thể tích, bỏ qua; HTTP 400 rồi 200 và 8 viên vào đúng ô.
- System HTTP BF03 — chuyển bình thường, bổ sung cùng lô vượt dung lượng, bỏ qua; thay chiều cao sau cảnh báo làm token cũ bị từ chối.
- Tự kiểm tra hàm — đúng bằng sức chứa, làm tròn xuống, trừ tồn sẵn có, thiếu kích thước, gộp nhiều số dư thành một cảnh báo, từ chối trộn lô.

Các lần thử này không ghi database online. Không tính các bước chuẩn bị hoặc kiểm tra frontend vào số lượng unit test.

## Kiểm tra ngày 09/12/2026

Người dùng yêu cầu tạo test. Chạy trên replica set MongoDB tạm ở localhost (cổng 27018, database wmsd_api_test_phase4_<ObjectId> tự xóa sau test), không ghi database online.

- Unit test test/putaway-capacity.test.js: 21/21 đạt — allocateBins, putawayPriority, fitsDimensions, checkBinCapacity (Mixed SKU), putawayParts, putawayProgress.
- Integration test test/putaway-mixed-partial.integration.test.js: 9/9 đạt — gợi ý, cất một phần, phát lại, phiên bản cũ, vượt lượng còn lại, hoàn tác khi lỗi, Mixed SKU, BF04 liên kho, hồi quy BF03 và nhập khác.
- Toàn bộ test backend (test/*.test.js): 101 test, 98 đạt, 0 lỗi, 3 bỏ qua có sẵn trong file test.

Riêng màn thiết kế 3D (features/warehouse-3d/RackMoveDialog.tsx) chưa sửa theo chỉ thị, vẫn chặn chọn ô đang có hàng phía giao diện; backend đã cho phép.

## Xem tồn theo ô trong sơ đồ 3D

Khi chọn một ô gắn với vị trí kho, bảng hàng trong ô tra cứu `GET /api/inventory` với `warehouseId`, `locationId`, `view=summary` và `inStockOnly=true`. Bộ lọc chỉ lấy số dư dương trước khi phân trang. Số khả dụng và quyền hiển thị tồn vật lý áp dụng cùng quy tắc với màn Tồn kho.
