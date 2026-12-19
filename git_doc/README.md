# Sổ tay nghiệp vụ WMSD

[Tra theo mã UC](USE_CASES.md) · [Tra theo dữ liệu](MODEL_MAP.md) · [Quy tắc dùng chung](PROJECT_GUIDE.md)

## Sáu quy trình chính của Tân Thương Tile

Chọn **số hình** để xem sơ đồ trong [Report 1, phần IV](https://docs.google.com/document/d/1NkInRSYMBba8Ra-CYzVD7hbh35DRsaz35CrSIqytg4U/edit#heading=h.osiqbvmxzpx6). Chọn **tên quy trình** để đọc cách thực hiện. Số bước và vai trò theo từng sơ đồ. Các quyết định không có số được giữ tại điểm rẽ nhánh. Mỗi chương nêu thêm điều kiện thực hiện, thay đổi tồn kho và liên kết tới code.

| Hình | Quy trình | Đường đi thường gặp | Nhánh cần chú ý |
|---|---|---|---|
| [1](https://docs.google.com/document/d/1NkInRSYMBba8Ra-CYzVD7hbh35DRsaz35CrSIqytg4U/edit#heading=h.8z5y4yrr2o57) | [Bán hàng và xuất kho](flows/09-ban-hang.md) | 1 → 2 → 3 → 4 → 5 → 6 → 7 | Thiếu hàng sang bước 8. Xuất chưa đủ quay lại bước 4. |
| [2](https://docs.google.com/document/d/1NkInRSYMBba8Ra-CYzVD7hbh35DRsaz35CrSIqytg4U/edit#heading=h.dcd8ct8jr6ns) | [Kiểm kê](flows/13-kiem-ke.md) | 1 → 2 → 3 → 4 → 5 → 6 → 8 | Đếm lại theo 6 → 7 → 5 → 6. |
| [3](https://docs.google.com/document/d/1NkInRSYMBba8Ra-CYzVD7hbh35DRsaz35CrSIqytg4U/edit#heading=h.2frw8njkofwd) | [Chuyển vị trí trong kho](flows/08-chuyen-vi-tri.md) | 1 → 2 | Chuyển từng phần và đổi ô cho phần dư tại bước 2. |
| [4a và 4b](https://docs.google.com/document/d/1NkInRSYMBba8Ra-CYzVD7hbh35DRsaz35CrSIqytg4U/edit#heading=h.pqlhgocvq3pp) | [Mua hàng, nhận hàng và cất hàng](flows/04-mua-hang.md) | 4a từ bước 1, 4b từ bước 5 | Mỗi đợt giao lặp 7 → 8 → 9. Phân biệt nhận đủ với chốt thiếu. |
| [5](https://docs.google.com/document/d/1NkInRSYMBba8Ra-CYzVD7hbh35DRsaz35CrSIqytg4U/edit#heading=h.8fzgyvtgo2mq) | [Khách trả hàng](flows/10-khach-tra.md) | 1 → duyệt → 2 → 3 → 4 | Đợt trả tiếp theo quay lại bước 2. Ngừng trả thì chốt ở bước 5. |
| [6](https://docs.google.com/document/d/1NkInRSYMBba8Ra-CYzVD7hbh35DRsaz35CrSIqytg4U/edit#heading=h.kfyfozwtkfw2) | [Trả hàng cho nhà cung cấp](flows/11-tra-nha-cung-cap.md) | 1 → 2 → 4 → 5 → 6 | Sửa đề nghị theo 2 → 3 → 2. Lấy và đóng gói cùng ở bước 5. |

## Ví dụ liên kết bán hàng, nhập mua và cất hàng

Khách đặt 50 hộp. Kệ chỉ còn 30 hộp có thể bán. Tại Hình 1, bước 2, Sales Staff kiểm tra hàng đang chờ cất và các đơn mua còn mở. Nếu chưa có nguồn bổ sung, nhân viên đề nghị mua 20 hộp ở bước 8. Store Owner duyệt ở bước 9. Accountant tiếp tục tại Hình 4a, bước 5.

Kho nhận đủ 20 hộp và ghi sổ ở bước 8 của Hình 4a. Nếu mới cất được 12 hộp ở bước 9, còn 8 hộp tại khu tập kết. Giả sử không có cam kết hoặc thay đổi khác, khi kiểm tra lại yêu cầu khách hàng chỉ có 42 hộp trên kệ đủ điều kiện. Sau khi cất nốt 8 hộp, Sales Staff kiểm tra lại trước khi xác nhận đơn.

## Chi tiết từng bước và nghiệp vụ hỗ trợ

| Nội dung | Use case chính |
|---|---|
| [Danh mục, lô và quy đổi](flows/01-danh-muc.md) | UC-18–UC-34 |
| [Kho, kệ và tồn đầu kỳ](flows/02-kho.md) | UC-45–UC-58, UC-75–UC-80 |
| [Tồn kho, cam kết và cảnh báo](flows/03-ton-kho.md) | UC-59–UC-63 |
| [Nhận hàng mua và đảo phiếu](flows/05-nhap-mua.md) | UC-16–UC-17, UC-35–UC-39 |
| [Phiếu nhập khác và khôi phục nháp](flows/06-nhap-khac.md) | UC-40–UC-44 |
| [Sức chứa và cất hàng](flows/07-cat-hang.md) | UC-70–UC-74 |
| [Phát hiện và xử lý hàng lỗi](flows/12-hang-loi.md) | UC-93–UC-98 |
| [Tài khoản, phân quyền và thu hồi quyền kho](flows/14-tai-khoan.md) | UC-135–UC-145 |
| [Báo cáo, truy vết và tiện ích](flows/15-bao-cao.md) | UC-146–UC-158, UC-161 |

## Tra nhanh theo tình huống

- Đã nhận hàng nhưng chưa bán được. Hàng ở ô tập kết bán được ngay, nên kiểm tra [phiếu nhập đã ghi sổ chưa](flows/05-nhap-mua.md), ô có bị khóa kiểm kê không và [lượng đã cam kết](flows/03-ton-kho.md).
- Nhân viên nghỉ việc khi đang chuyển hàng. Kiểm tra [quyền kho](flows/14-tai-khoan.md) và [lượng đã chuyển](flows/08-chuyen-vi-tri.md).
- Kiểm kê khớp nhưng vị trí vẫn khóa. Xem [bước chốt của chủ cửa hàng](flows/13-kiem-ke.md).
- Nhập khác sai số lượng. Nếu còn nháp, [xem lịch sử và khôi phục](flows/06-nhap-khac.md). Nếu đã ghi sổ, kiểm tra điều kiện đảo.
