# Kho, kệ và tồn đầu kỳ

[Danh sách nghiệp vụ](../README.md) · [Bảng UC](../USE_CASES.md) · UC-45–UC-58, UC-75–UC-80

**Mục tiêu.** Thiết lập vị trí lưu hàng và ghi nhận số lượng thực có trước khi vận hành. Store Owner quản lý sơ đồ kho và tồn đầu kỳ.

**Phạm vi.** Thiết lập ô cho [kiểm kê, bước 2](13-kiem-ke.md), [chuyển vị trí, bước 1](08-chuyen-vi-tri.md) và [cất hàng sau khi mua, bước 9](04-mua-hang.md). Tồn đầu kỳ là nghiệp vụ thiết lập riêng.

## Cách xử lý

1. Chọn kho hoạt động, khai báo mặt bằng và chiều cao sử dụng. Lưu bản thiết kế rồi áp dụng khi bố trí hợp lệ.
2. Tạo khu vực, kệ, tầng và ô. Cấu hình kích thước, trạng thái, khả năng lấy hàng và giới hạn tải trọng.
3. Lập phiếu tồn đầu kỳ theo cùng một mốc kiểm đếm của kho. Nhập hoặc tải dữ liệu, kiểm tra sản phẩm, lô, vị trí, quy cách và số lượng.
4. Đối chiếu thực tế rồi ghi sổ phiếu hợp lệ. Hủy nháp không dùng. Khi mọi nháp đã xử lý, chủ cửa hàng đóng kỳ khởi tạo.

## Quy tắc nghiệp vụ

- **KHO-01.** Chỉ một kho hoạt động tại một thời điểm. Tài khoản có tối đa một kho được phân công. Không điều chuyển giữa hai kho.
- **KHO-02.** Phân biệt ô STORAGE dùng để lưu hàng, STAGING để tập kết, QUARANTINE để cách ly và CUSTODY để giữ hộ. Không tự chọn ô đang ngừng hoạt động làm đích. Ô trên tầng kệ phải nằm trong giới hạn của kho.
- **KHO-03.** Kéo, xoay hoặc sửa sơ đồ không xác nhận một giao dịch chuyển hàng. Trước khi ngừng dùng hoặc xóa vị trí, kiểm tra tồn, khóa và các tham chiếu đang sử dụng vị trí.
- **KHO-04.** Chỉ Store Owner lập, ghi sổ và đóng tồn đầu kỳ. Phiếu nháp còn mở chặn đóng kỳ. Sau khi đóng, xử lý sai lệch qua kiểm kê.
- **KHO-05.** Khi bật bắt buộc tải trọng, kiểm tra dữ liệu cân nặng và giới hạn của ô. Xem [cách tính sức chứa](07-cat-hang.md).
- **KHO-06.** Sơ đồ 3D tô vàng ô có chỗ giữ còn hiệu lực. Chi tiết ô tách số lệnh và thể tích đang giữ cho cất hàng và chuyển vị trí. Nhiều dòng của cùng lệnh tại một ô chỉ tính là một lệnh. Chỉ tính phần chưa sử dụng, bỏ qua chỗ đã nhả hoặc hết hạn.
- **KHO-07.** Thể tích còn trống bằng dung tích ô trừ thể tích hàng thực có và thể tích đang giữ, tối thiểu bằng 0. Nếu ô có một mã hàng, chia thể tích còn trống cho thể tích một đơn vị của mã đó và làm tròn xuống. Ô chưa có hàng dùng mã đang giữ chỗ nếu chỉ có một mã. Khi có nhiều mã thực tế, chỉ hiển thị thể tích. Tải trọng được hiển thị riêng.

- **KHO-08.** Sơ đồ 3D phân loại ô STORAGE theo `fill.state`. EMPTY là ô trống. STOCKED là ô còn hàng và còn chỗ. FULL là ô có thể tích trống bằng 0 hoặc nhỏ hơn một đơn vị của mã hàng trong ô. LOAD_LIMIT là ô còn thể tích nhưng tải trọng còn lại bằng 0, nhỏ hơn một đơn vị hoặc đã vượt giới hạn. UNKNOWN là ô thiếu dữ liệu để tính. FULL được xét trước LOAD_LIMIT. LOAD_LIMIT chỉ áp dụng cho ô có giới hạn tải trọng. Ở ENFORCED, ô này không nhận thêm hàng. Ở MONITOR, hệ thống chỉ cảnh báo. Chú thích và chi tiết ô ghi tên trạng thái, không chỉ dựa vào màu. Chi tiết ô có câu giải thích, thước Thể tích và thước Tải trọng.
- **KHO-09.** Chi tiết kho trả `lockedByStocktake` cho ô đang có khóa kiểm kê LOCKED. Sơ đồ 3D vẽ kết giới có ổ khóa trên ô đó và không cho chọn. Nhãn khi di chuột ghi phần trăm thể tích đã dùng trên dung tích ô và phần trăm tải trọng đã dùng trên tải trọng tối đa, theo dạng "Thể tích: 100% · Tải trọng: 3,5%".
- **KHO-10.** Mọi màn hình gọi kho và vị trí bằng **tên**, không ghép mã vào nhãn. Mã chỉ hiện ở ô nhập **Mã vị trí**, **Mã kho** của biểu mẫu và thay cho tên khi bản ghi chưa có tên. Các API hiển thị trả thêm `warehouseName`, `locationName` (hoặc `fromLocationName`, `toLocationName`, `holdingLocationName`) bên cạnh mã. Vị trí tạo từ ô vẽ lấy tên khu nếu khu chỉ có một ô, nếu không lấy tên ô. Hệ thống không còn ghép "tên khu / tên ô" (quyết định ngày 20/12/2026).

## Tác động tồn kho

Chỉ các dòng được ghi sổ mới xác lập số dư. Không cộng lại cùng một lượng khi người dùng gửi lại cùng thao tác. Đóng kỳ không tạo thêm một lần nhập.

## Đối chiếu với ứng dụng

Các đường dẫn chính trên FE gồm `/warehouses`, `/warehouses/:id/design`, `/settings/opening-stocks`.

[service.js](../../src/modules/warehouse-stock/service.js) · [service.js](../../src/modules/opening-stock/service.js)
