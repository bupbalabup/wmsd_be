# Sức chứa vị trí theo thể tích

Cập nhật 08/12/2026 theo yêu cầu bỏ tính và sắp xếp theo pallet. Quy tắc trong tài liệu này thay thế quy cách pallet và cảnh báo khoảng nâng trước đây. Cập nhật 09/12/2026 theo chỉ thị duyệt triển khai: một ô lưu trữ được chứa nhiều mã hàng và nhiều lô (Mixed SKU), có gợi ý vị trí cất hàng; tải trọng (kg) hoãn lại.

## Công thức

- Một đơn vị cơ sở = product.lengthMm × product.widthMm × product.heightMm. Với gạch, heightMm là độ dày một viên, không phải chiều cao hộp.
- Thể tích ô = usableLengthMm × usableWidthMm × rack.heightMm. Vị trí sàn dùng warehouse.clearHeightMm.
- Đã dùng = tổng quantityBase × thể tích sản phẩm của các số dư tại ô, gồm mọi tình trạng chất lượng/chủ sở hữu.
- Tối đa theo thể tích = floor(thể tích ô / thể tích đơn vị cơ sở).
- Còn chứa được = max(0, floor((thể tích ô − đã dùng) / thể tích đơn vị cơ sở)).
- Hộp nguyên = floor(số viên / piecesPerCarton). Không dùng kích thước ngoài hộp, đế pallet, số lớp, quy cách xếp hay khoảng nâng để tính sức chứa.

Số lượng này là giới hạn lý thuyết theo thể tích, không bảo đảm xếp vừa theo hình học, hướng xếp hoặc tải trọng. Thiếu kích thước dương thì báo rõ, không coi sức chứa là vô hạn.

## Nhiều mã hàng, nhiều lô trong một ô (09/12/2026)

Quy tắc "mỗi ô lưu trữ chỉ chứa một lô" (08/12/2026) đã bị thay thế. Một ô STORAGE được chứa nhiều mã hàng và nhiều lô. Áp dụng như nhau cho nhập mua, nhập khác, cất hàng BF04, chuyển vị trí BF03 và mọi thao tác ghi tồn khác vào ô lưu trữ.

- Mỗi số dư vẫn tách theo mã hàng, lô, chất lượng, ownerType/ownerId, phần đóng gói và điểm giữ hàng. Không gộp số dư khác lô; truy vết lô giữ nguyên.
- Thể tích đã dùng cộng mọi số dư dương tại ô (mọi mã hàng, lô, chất lượng, chủ sở hữu), mỗi số dư nhân thể tích sản phẩm của chính nó.
- Vẫn giữ: tách chất lượng (hàng lỗi vào QUARANTINE), hạn chế chủ sở hữu, hàng cách ly/khóa, khóa kiểm kê, ô ngưng hoạt động và ô kệ chưa thiết lập (rackSetupPending) không nhận hàng.
- Ô chỉ có một mã hàng (một hay nhiều lô): cảnh báo giữ các trường số lượng như trước. Ô nhiều mã hàng: không có "số lượng tối đa" của một mã; cảnh báo báo theo m³ với maxQuantityBase = null, unitVolumeMm3 = null, quantityBase = null và productCount. Có nhiều lô thì kèm batchIds.
- Sơ đồ ô (rack-contents) trả thêm mixed, batchIds, productIds và lots[]; các trường cũ mô tả lô đầu tiên để màn hình cũ vẫn đọc được.

## Kích thước một đơn vị và thể tích

fitsDimensions so sánh ba cạnh đã sắp xếp của một đơn vị cơ sở với ba chiều của ô (cho phép xoay theo trục). Kết quả false nghĩa là một đơn vị không lọt ô theo chiều nào đó, tách biệt với "thiếu thể tích". Kết quả true không bảo đảm xếp vừa thực tế. Nhân viên không phải nhập hướng xếp hay sơ đồ từng hộp; không theo dõi từng hộp.

## Gợi ý vị trí cất hàng (09/12/2026)

GET /api/warehouse-transfers/tasks/:id/putaway-suggestions chỉ đọc, không ghi và không giữ chỗ; lệnh xác nhận vẫn kiểm tra lại mọi ô trong giao dịch. Thứ tự ưu tiên (Existing SKU First): 1 ô có cùng mã hàng cùng lô, 2 cùng mã hàng lô khác, 3 ô đang có mã hàng khác, 4 ô trống. Trong mỗi nhóm dùng Best Fit: ô có sức chứa nhỏ nhất mà nhận đủ toàn bộ lượng còn lại; hòa thì theo mã dãy kệ, tầng, khoang, mã ô. Không ô nào nhận đủ thì chia nhiều ô (lấp ô lớn nhất trong nhóm rồi tiếp tục) và báo unplacedQtyBase. Ô một đơn vị không lọt (fitsDimensions = false) bị loại và đếm vào dimensionMismatchCount. Ô thiếu kích thước, ô có tồn mà sản phẩm thiếu kích thước, ô đang khóa kiểm kê không được gợi ý (đếm trong excluded). Hợp đồng chi tiết trong [BF04_API.md](transfers/BF04_API.md). Màn cất hàng: nút "Gợi ý vị trí" điền sẵn các ô; mỗi ô có nhãn P1–P4 theo nhóm ưu tiên, nhãn mất khi người dùng đổi ô; lượng chưa có chỗ báo bằng hộp và tên đơn vị trong danh mục.

## Giao diện và dữ liệu

Tạo kệ/Thêm tầng nhập chiều cao và số ô, không nhập khoảng nâng. Backend cho liftMm = 0. Tạo kệ là khung trong panel phải của màn thiết kế, không mở hộp thoại; chiều cao tầng 1 nhập bằng mét (tối đa 3 chữ số thập phân), màn hình gửi heightMm = mét × 1000. Tạo xong, 2D và 3D tự đưa khung nhìn tới các ô vừa thành kệ. Quy cách stacking và measuredLoad cũ vẫn đọc được để tương thích dữ liệu, nhưng không tham gia tính sức chứa. Không xóa tồn hoặc sửa lô cũ.

Khung kệ 3D (08/12/2026): bốn trụ góc, bốn mặt bên để trống không có thanh giằng; mỗi mức tầng và nóc có dầm đủ bốn cạnh; mỗi tầng có sàn đáy, kể cả tầng sát nền. Nút Xoay 90° (phím R) trên màn thiết kế xoay cả kệ (mọi khoang của kệ có ô đang chọn) một phần tư vòng trên mặt bằng: mỗi ô đổi rộng/dài, nhóm được đẩy lại vào trong khu; chồng lên ô khác hoặc không đủ chỗ thì không đổi. Xoay chỉ sửa bản nháp, phải Lưu bản nháp; khi lưu, kích thước sử dụng của vị trí đồng bộ theo ô như sửa kích thước thông thường.

Sơ đồ kệ vẽ khối hàng theo thể tích đã dùng, không vẽ đế pallet. Hình khối chỉ minh họa mức chiếm chỗ. Khung ô hiển thị thể tích, số lượng tối đa và số lượng còn chứa được. BF03/BF04 hiển thị sức chứa khi chọn đích; BF04 chỉ mở bản đồ khi bấm Chọn vị trí bằng bản đồ 3D.

## Cảnh báo và xác nhận

verifyCapacity tính lại tồn sau thao tác ngay trong giao dịch. BF04 cất hàng và BF03 xác nhận chuyển cho bỏ qua cảnh báo dung lượng. Các ràng buộc lô, quyền, khóa kiểm kê, phiên bản và số lượng vẫn bắt buộc.

Giữ tên API RACK_FIT_WARNING và acceptedRackFit để không phá hợp đồng gửi lệnh. Nội dung đã đổi sang thể tích. Một cảnh báo cho mỗi vị trí, gồm locationId, locationCode, quantityBase, maxQuantityBase, unitVolumeMm3, capacityVolumeMm3, occupiedVolumeMm3, excessVolumeMm3, message; ô nhiều mã hàng thêm productCount và để null các trường số lượng của một mã (09/12/2026). Cảnh báo trả HTTP 400 với code RACK_FIT_WARNING. Token gắn với các điều kiện này. Lần đầu bị cảnh báo không ghi tồn. Chấp nhận token đúng mới ghi; token cũ khi dung lượng thay đổi cần xác nhận lại. UI đối chiếu vị trí và thể tích vượt để một lần bấm bỏ qua hoàn tất, không lặp cảnh báo giống nhau.

Các nghiệp vụ khác dùng chung phép tính nhưng giữ cơ chế từ chối khi vượt dung lượng hiện có, không tự bỏ qua.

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
