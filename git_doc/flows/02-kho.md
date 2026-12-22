# Kho, kệ và tồn đầu kỳ

[Danh sách nghiệp vụ](../README.md) · [Bảng UC](../USE_CASES.md) · UC-45–UC-58, UC-75–UC-80

**Mục tiêu.** Thiết lập vị trí lưu hàng và ghi nhận số lượng thực có trước khi vận hành. Store Owner quản lý sơ đồ kho và tồn đầu kỳ.

**Phạm vi.** Thiết lập ô cho [kiểm kê, bước 2](13-kiem-ke.md), [chuyển vị trí, bước 1](08-chuyen-vi-tri.md) và [cất hàng sau khi mua, bước 9](04-mua-hang.md). Tồn đầu kỳ là nghiệp vụ thiết lập riêng.

## Cách xử lý

1. Store Owner chọn kho hoạt động, khai báo mặt bằng và chiều cao sử dụng, rồi lưu bản nháp. Administrator được gán kho quản lý danh mục **Chức năng khu vực kho 3D** trong **Cấu hình hệ thống**. Store Owner tải lại bản nháp, gán chức năng đã có cho từng khu vực rồi áp dụng khi bố trí hợp lệ.
2. Tạo khu vực, kệ, tầng và ô. Cấu hình kích thước, trạng thái, khả năng lấy hàng và giới hạn tải trọng.
3. Chủ cửa hàng lập phiếu theo cùng một mốc kiểm đếm của kho. Nhập tay hoặc tải Excel, rồi chọn ô thực đếm cho từng dòng từ danh sách hoặc bản đồ 3D. Kiểm tra lại cả bảng sau khi sửa. Nếu trùng lô và ô, đối chiếu cảnh báo trước khi lưu nháp.
4. Đối chiếu thực tế rồi xác nhận ghi tồn. Hệ thống kiểm tra lại các ô tại thời điểm ghi. Nếu một dòng không đạt, phiếu vẫn ở trạng thái nháp và hiện lý do. Chủ cửa hàng có thể hủy nháp và lập lại nếu cần sửa. Khi mọi nháp đã xử lý, chủ cửa hàng đóng kỳ khởi tạo.

## Quy tắc nghiệp vụ

- **KHO-01.** Chỉ một kho hoạt động tại một thời điểm. Tài khoản có tối đa một kho được phân công. Không điều chuyển giữa hai kho.
- Chỉ Administrator được đọc và cập nhật danh mục qua `GET` và `PUT /warehouse-layout-functions`. Thao tác chỉ sửa danh mục của bản nháp hiện hành, kiểm tra phiên bản và ghi nhật ký. Chức năng đang dùng trên bản nháp hoặc sơ đồ đã áp dụng không được đổi tên hoặc xóa. Administrator không sửa mặt bằng.
- **KHO-02.** Phân biệt ô STORAGE dùng để lưu hàng, STAGING để tập kết, QUARANTINE để cách ly và CUSTODY để giữ hộ. Không tự chọn ô đang ngừng hoạt động làm đích. Ô trên tầng kệ phải nằm trong giới hạn của kho.
- **KHO-03.** Kéo, xoay hoặc sửa sơ đồ không xác nhận một giao dịch chuyển hàng. Trước khi ngừng dùng hoặc xóa vị trí, kiểm tra tồn, khóa và các tham chiếu đang sử dụng vị trí.
- **KHO-04.** Chỉ Store Owner lập, ghi sổ và đóng tồn đầu kỳ. Phiếu nháp còn mở chặn đóng kỳ. Sau khi đóng, xử lý sai lệch qua kiểm kê.
- **KHO-05.** Khi bật bắt buộc tải trọng, kiểm tra dữ liệu cân nặng và giới hạn của ô. Xem [cách tính sức chứa](07-cat-hang.md).
- **KHO-06.** Mỗi dòng tồn đầu ghi nhận một ô lưu trữ đúng với số đếm tại mốc tồn đầu. Nếu hàng thực tế nằm ở nhiều ô, dùng một dòng cho mỗi ô. Khi mở gợi ý, sức chứa tính cả tồn đang có, phần giữ chỗ còn hiệu lực và lượng của các dòng khác trong bảng. Kiểm tra một đơn vị hàng có vừa ô khi xoay và tổng lượng có vừa sức chứa. Chế độ theo dõi tải trọng hiển thị cảnh báo.
- **KHO-07.** Sơ đồ 3D tô vàng ô có chỗ giữ còn hiệu lực. Chi tiết ô tách số lệnh và thể tích đang giữ cho cất hàng và chuyển vị trí. Nhiều dòng của cùng lệnh tại một ô chỉ tính là một lệnh. Chỉ tính phần chưa sử dụng, bỏ qua chỗ đã nhả hoặc hết hạn.
- **KHO-08.** Thể tích còn trống bằng dung tích ô trừ thể tích hàng thực có và thể tích đang giữ, tối thiểu bằng 0. Nếu ô có một mã hàng, chia thể tích còn trống cho thể tích một đơn vị của mã đó và làm tròn xuống. Ô chưa có hàng dùng mã đang giữ chỗ nếu chỉ có một mã. Khi có nhiều mã thực tế, chỉ hiển thị thể tích. Tải trọng được hiển thị riêng.
- **KHO-09.** Sơ đồ 3D phân loại ô STORAGE theo `fill.state`. EMPTY là ô trống. STOCKED là ô còn hàng và còn chỗ. FULL là ô có thể tích trống bằng 0 hoặc nhỏ hơn một đơn vị của mã hàng trong ô. LOAD_LIMIT là ô còn thể tích nhưng tải trọng còn lại bằng 0, nhỏ hơn một đơn vị hoặc đã vượt giới hạn. UNKNOWN là ô thiếu dữ liệu để tính. FULL được xét trước LOAD_LIMIT. LOAD_LIMIT chỉ áp dụng cho ô có giới hạn tải trọng. Ở ENFORCED, ô này không nhận thêm hàng. Ở MONITOR, hệ thống chỉ cảnh báo. Chú thích và chi tiết ô ghi tên trạng thái, không chỉ dựa vào màu. Chi tiết ô có câu giải thích, thước Thể tích và thước Tải trọng.
- **KHO-10.** Chi tiết kho trả `lockedByStocktake` cho ô đang có khóa kiểm kê LOCKED. Sơ đồ 3D vẽ kết giới có ổ khóa trên ô đó và không cho chọn. Nhãn khi di chuột ghi phần trăm thể tích đã dùng trên dung tích ô và phần trăm tải trọng đã dùng trên tải trọng tối đa, theo dạng "Thể tích: 100% · Tải trọng: 3,5%".
- **KHO-11.** Mọi màn hình gọi kho và vị trí bằng **tên**, không ghép mã vào nhãn. Mã chỉ hiện ở ô nhập **Mã vị trí**, **Mã kho** của biểu mẫu và thay cho tên khi bản ghi chưa có tên. Các API hiển thị trả thêm `warehouseName`, `locationName` (hoặc `fromLocationName`, `toLocationName`, `holdingLocationName`) bên cạnh mã. Vị trí tạo từ ô vẽ lấy tên khu nếu khu chỉ có một ô, nếu không lấy tên ô. Hệ thống không còn ghép "tên khu / tên ô" (quyết định ngày 20/12/2026).

## Tác động tồn kho

Khi ghi tồn thành công, hệ thống cộng toàn bộ phiếu trực tiếp theo lô và ô lưu trữ trong một giao dịch. Lưu nháp và xem gợi ý chỉ phục vụ chuẩn bị phiếu. Khi thử lại cùng thao tác ghi, hệ thống trả kết quả cũ. Đóng kỳ xác nhận kết thúc khởi tạo.

## Đối chiếu với ứng dụng

Các đường dẫn chính trên FE gồm `/warehouses`, `/warehouses/:id/design`, `/settings/opening-stocks`.

[service.js](../../src/modules/warehouse-stock/service.js) · [service.js](../../src/modules/opening-stock/service.js)
