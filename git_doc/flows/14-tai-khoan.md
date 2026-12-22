# Tài khoản, phân quyền và thu hồi quyền kho

[Danh sách nghiệp vụ](../README.md) · [Bảng UC](../USE_CASES.md) · UC-135–UC-145

**Mục tiêu.** Administrator quản lý một vai trò cố định và tối đa một kho hoạt động cho mỗi tài khoản. Mỗi người tự quản lý hồ sơ và thông tin đăng nhập của mình.

**Phạm vi.** Quyền kho quyết định ai được tiếp tục [chuyển vị trí, bước 2](08-chuyen-vi-tri.md), [kiểm kê, bước 3–5 và 7](13-kiem-ke.md) và [cất hàng, bước 9](04-mua-hang.md).

## Cách xử lý

1. Administrator tạo tài khoản bằng tên đăng nhập và email chưa sử dụng. Chọn vai trò. Màn hình tự gán kho đang hoạt động và không cho đổi. Hệ thống tạo mật khẩu ban đầu và gửi email.
2. Người dùng đăng nhập bằng thông tin hợp lệ, xem hồ sơ, đổi mật khẩu hoặc xác minh địa chỉ email mới bằng OTP. Khi quên mật khẩu, dùng luồng khôi phục qua email. Đăng xuất khi kết thúc.
3. Khi đổi vai trò, gỡ phân công kho hoặc vô hiệu hóa tài khoản, kiểm tra công việc thuộc phạm vi bị mất trước khi lưu thay đổi.
4. Nếu còn đồng nghiệp đủ quyền, nhóm tiếp tục trên chứng từ cũ. Nếu bị chặn, Administrator xem mã chứng từ, phân công người phù hợp hoặc chờ hoàn tất rồi thử lại.

## Liên kết trong email

Thư tạo tài khoản và cấp lại mật khẩu mở trang đăng nhập. Thư thông báo mở đúng chứng từ và giữ tham số của thao tác cần xử lý. Đặt `APP_URL` thành địa chỉ HTTPS của giao diện trên cả máy chủ API và tiến trình gửi thư nền. Nếu địa chỉ bị thiếu, sai định dạng, dùng HTTP hoặc trỏ về localhost, thư gửi qua SMTP dùng `https://wmsd.tanthuong.workers.dev`. Chỉ bản xem trước bằng `MAIL_TRANSPORT=console` ngoài môi trường production mới dùng được localhost.

## Quy tắc nghiệp vụ

| Mã | Trường hợp | Quyết định |
|---|---|---|
| TK-01 | Khóa tài khoản | Cần lý do. Hộp thoại khóa tải `GET /api/users/:id/open-work` (quyền `user:update`), cảnh báo tổng số và danh sách phiếu đang dở do tài khoản lập, được giao hoặc đang thao tác. Administrator phải xác nhận đã xem mới khóa được. Cảnh báo này không thay cho các điều kiện chặn TK-02 đến TK-05. Administrator không tự khóa tài khoản của mình. Tài khoản bị khóa không đăng nhập được. |
| TK-02 | Việc cá nhân | Lệnh cá nhân đang OPEN hoặc PARTIAL như lấy hàng và tồn đầu kỳ nháp của người lập cần hoàn tất hoặc hủy theo nghiệp vụ trước khi mất quyền. |
| TK-03 | Việc chung | Kiểm tra RELOCATE và PUTAWAY đang OPEN hoặc PARTIAL, kiểm kê PLANNED, COUNTING hoặc RECONCILING, phiếu OTHER ở DRAFT, PENDING_APPROVAL hoặc APPROVED. |
| TK-04 | Nhân viên cuối cùng | Khi còn việc chung, phải còn ít nhất một Warehouse Staff khác hoạt động trong kho. Nếu không, trả HTTP 409, mã `LAST_WAREHOUSE_STAFF` và mã chứng từ. Store Owner không thay thế điều kiện này. |
| TK-05 | Cùng lúc thu hồi nhiều người | Kiểm tra thay đổi trong giao dịch theo kho để hai yêu cầu không cùng dựa vào một người sắp bị gỡ quyền. Nếu bị từ chối, giữ nguyên tài khoản. |
| TK-06 | Tiếp tục công việc | Giữ nguyên người lập và lịch sử. Quyền xác nhận và quyền hủy lệnh khác nhau. Xem [UC-68 và UC-69](08-chuyen-vi-tri.md). |
| TK-07 | Không còn việc | Không bắt buộc giữ một nhân viên chỉ vì kho còn tồn tại. Việc gỡ quyền không xóa tài khoản hay lịch sử chứng từ. |
| TK-08 | Đăng nhập sai nhiều lần | Sai 5 lần trong 15 phút với cùng tên đăng nhập từ cùng địa chỉ thì tạm chặn cặp này 5 phút. API trả HTTP 429, mã `LOGIN_TEMPORARILY_BLOCKED` và số giây chờ. Đăng nhập đúng xóa bộ đếm. Bộ đếm nằm trong bộ nhớ máy chủ và mất khi khởi động lại. |

## Tác động tồn kho

Không có giao dịch kho khi sửa tài khoản. Ví dụ kho có A và B, đang chờ chủ cửa hàng đối chiếu kiểm kê. Có thể gỡ A nếu A không còn việc cá nhân. Gỡ tiếp B sẽ bị chặn vì có thể cần đếm lại.

## Đối chiếu với ứng dụng

Các đường dẫn chính trên FE gồm `/profile`, `/accounts`, `/accounts/:id`.

[auth.routes.js](../../src/modules/auth/auth.routes.js) · [user.service.js](../../src/modules/users/user.service.js) · [warehouse-work.js](../../src/shared/utils/warehouse-work.js) · [access.js](../../src/shared/utils/access.js) · [permissions.js](../../src/config/permissions.js)
