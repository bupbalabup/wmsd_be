# Sức chứa vị trí theo thể tích

Cập nhật 08/12/2026 theo yêu cầu bỏ tính và sắp xếp theo pallet. Quy tắc trong tài liệu này thay thế quy cách pallet và cảnh báo khoảng nâng trước đây.

## Công thức

- Một đơn vị cơ sở = product.lengthMm × product.widthMm × product.heightMm. Với gạch, heightMm là độ dày một viên, không phải chiều cao hộp.
- Thể tích ô = usableLengthMm × usableWidthMm × rack.heightMm. Vị trí sàn dùng warehouse.clearHeightMm.
- Đã dùng = tổng quantityBase × thể tích sản phẩm của các số dư tại ô, gồm mọi tình trạng chất lượng/chủ sở hữu.
- Tối đa theo thể tích = floor(thể tích ô / thể tích đơn vị cơ sở).
- Còn chứa được = max(0, floor((thể tích ô − đã dùng) / thể tích đơn vị cơ sở)).
- Hộp nguyên = floor(số viên / piecesPerCarton). Không dùng kích thước ngoài hộp, đế pallet, số lớp, quy cách xếp hay khoảng nâng để tính sức chứa.

Số lượng này là giới hạn lý thuyết theo thể tích, không bảo đảm xếp vừa theo hình học, hướng xếp hoặc tải trọng. Thiếu kích thước dương thì báo rõ, không coi sức chứa là vô hạn. Mỗi ô lưu trữ chỉ chứa một lô; có thể bổ sung cùng lô và tính cả tồn sẵn có.

## Giao diện và dữ liệu

Tạo kệ/Thêm tầng nhập chiều cao và số ô, không nhập khoảng nâng. Backend cho liftMm = 0. Tạo kệ là khung trong panel phải của màn thiết kế, không mở hộp thoại; chiều cao tầng 1 nhập bằng mét (tối đa 3 chữ số thập phân), màn hình gửi heightMm = mét × 1000. Tạo xong, 2D và 3D tự đưa khung nhìn tới các ô vừa thành kệ. Quy cách stacking và measuredLoad cũ vẫn đọc được để tương thích dữ liệu, nhưng không tham gia tính sức chứa. Không xóa tồn hoặc sửa lô cũ.

Khung kệ 3D (08/12/2026): bốn trụ góc, bốn mặt bên để trống không có thanh giằng; mỗi mức tầng và nóc có dầm đủ bốn cạnh; mỗi tầng có sàn đáy, kể cả tầng sát nền. Nút Xoay 90° (phím R) trên màn thiết kế xoay cả kệ (mọi khoang của kệ có ô đang chọn) một phần tư vòng trên mặt bằng: mỗi ô đổi rộng/dài, nhóm được đẩy lại vào trong khu; chồng lên ô khác hoặc không đủ chỗ thì không đổi. Xoay chỉ sửa bản nháp, phải Lưu bản nháp; khi lưu, kích thước sử dụng của vị trí đồng bộ theo ô như sửa kích thước thông thường.

Sơ đồ kệ vẽ khối hàng theo thể tích đã dùng, không vẽ đế pallet. Hình khối chỉ minh họa mức chiếm chỗ. Khung ô hiển thị thể tích, số lượng tối đa và số lượng còn chứa được. BF03/BF04 hiển thị sức chứa khi chọn đích; BF04 chỉ mở bản đồ khi bấm Chọn vị trí bằng bản đồ 3D.

## Cảnh báo và xác nhận

verifyCapacity tính lại tồn sau thao tác ngay trong giao dịch. BF04 cất hàng và BF03 xác nhận chuyển cho bỏ qua cảnh báo dung lượng. Các ràng buộc lô, quyền, khóa kiểm kê, phiên bản và số lượng vẫn bắt buộc.

Giữ tên API RACK_FIT_WARNING và acceptedRackFit để không phá hợp đồng gửi lệnh. Nội dung đã đổi sang thể tích. Một cảnh báo cho mỗi vị trí, gồm locationId, locationCode, quantityBase, maxQuantityBase, unitVolumeMm3, capacityVolumeMm3, occupiedVolumeMm3, excessVolumeMm3, message. Token gắn với các điều kiện này. Lần đầu bị cảnh báo không ghi tồn. Chấp nhận token đúng mới ghi; token cũ khi dung lượng thay đổi cần xác nhận lại. UI đối chiếu vị trí và thể tích vượt để một lần bấm bỏ qua hoàn tất, không lặp cảnh báo giống nhau.

Các nghiệp vụ khác dùng chung phép tính nhưng giữ cơ chế từ chối khi vượt dung lượng hiện có, không tự bỏ qua.

## Điểm mã nguồn

- src/models/capacity.js — productVolume, locationVolume, volumeCapacity, checkBinCapacity.
- src/shared/utils/stock.js — kiểm tra trong giao dịch và token xác nhận.
- src/shared/utils/rack-contents.js — nội dung và sức chứa cho bản đồ.
- src/modules/transfers/destination-capacity.js — kiểm tra sức chứa kho đích trước xuất.
- FE src/shared/lib/rackFit.ts và features/transfers/live/PutawayFit.tsx — hiển thị và xác nhận cảnh báo.

## Kiểm tra ngày 08/12/2026

Không tạo file test mới. Thực thi ứng dụng thật với bản sao database local có tên test_volume_<ObjectId>, xóa bản sao sau kiểm tra.

- System HTTP BF04 — lập, duyệt bằng người khác, xuất, nhận bằng thủ kho đích, cất thành công; xác nhận số dư đúng ô/lô.
- System UI BF04 — đăng nhập, mở bản đồ, bấm ô trống, thấy đúng một cảnh báo vượt thể tích, bỏ qua; HTTP 400 rồi 200 và 8 viên vào đúng ô.
- System HTTP BF03 — chuyển bình thường, bổ sung cùng lô vượt dung lượng, bỏ qua; thay chiều cao sau cảnh báo làm token cũ bị từ chối.
- Tự kiểm tra hàm — đúng bằng sức chứa, làm tròn xuống, trừ tồn sẵn có, thiếu kích thước, gộp nhiều số dư thành một cảnh báo, từ chối trộn lô.

Các lần thử này không ghi database online. Không tính các bước chuẩn bị hoặc kiểm tra frontend vào số lượng unit test.

## Xem tồn theo ô trong sơ đồ 3D

Khi chọn một ô gắn với vị trí kho, bảng hàng trong ô tra cứu `GET /api/inventory` với `warehouseId`, `locationId`, `view=summary` và `inStockOnly=true`. Bộ lọc chỉ lấy số dư dương trước khi phân trang. Số khả dụng và quyền hiển thị tồn vật lý áp dụng cùng quy tắc với màn Tồn kho.
