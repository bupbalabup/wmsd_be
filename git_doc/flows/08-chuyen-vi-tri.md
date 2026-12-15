# Chuyển vị trí trong kho

[Sổ tay nghiệp vụ](../README.md) · [Tra cứu UC](../USE_CASES.md) · UC-64–UC-69

[Report 1 · IV.4 · Hình 3 · Storage Location Relocation](https://docs.google.com/document/d/1NkInRSYMBba8Ra-CYzVD7hbh35DRsaz35CrSIqytg4U/edit#heading=h.2frw8njkofwd)

## Luồng chính

**Đường đi khi chuyển đủ trong một lượt.** 1 → 2.

Warehouse Staff chuyển một lô từ ô lưu trữ này sang ô khác trong cùng kho. Trên sơ đồ, “Transfer Order” là lệnh chuyển vị trí nội bộ (`RELOCATE`).

| Bước | Người thực hiện | Thao tác và kết quả |
|---|---|---|
| 1. Create Transfer Order | Warehouse Staff | Chọn ô nguồn, lô, số lượng, ô đích khác nguồn và lý do. WMSD kiểm tra hàng khả dụng, lượng giữ, việc đang mở, khóa kiểm kê và [sức chứa ô đích](07-cat-hang.md). Lưu lệnh `OPEN` chưa chuyển hàng. |
| 2. Confirm Transfer Order | Warehouse Staff | Nhập lượng thực chuyển ngay trên bảng và tách dòng theo ô đích khi cần. Mỗi lần xác nhận giảm ở nguồn và tăng đúng lượng đó tại đích. Chuyển đủ thì lệnh `CONFIRMED` và kết thúc. |

**Trong bước 2.** Nếu chỉ chuyển được một phần, lệnh ở `PARTIAL`. Tiếp tục bước 2 cho phần dư, có thể đổi ô đích. Hủy phần còn lại cần lý do và giữ nguyên các lượt đã xác nhận. Đây là các trường hợp của cùng một lệnh, không có bước 3 trên Hình 3.

**Phạm vi quyền.** Hình 3 thể hiện Warehouse Staff. Nhân viên cùng kho có thể xác nhận tiếp. Store Owner có quyền có thể lập lệnh và chỉ xác nhận lệnh của mình. Quyền sửa và hủy được mô tả tại CV-01, CV-05 và CV-06.

## Quy tắc nghiệp vụ

| Mã | Bước | Điều kiện |
|---|---|---|
| CV-01 | 1 | Chỉ người lập được sửa OPEN. Lệnh đã có chuyến xác nhận không thể sửa kế hoạch gốc. |
| CV-02 | 2 | Warehouse Staff đang hoạt động cùng kho có thể xác nhận lệnh của nhau. Store Owner chỉ xác nhận lệnh do mình lập. |
| CV-03 | 2 | Mỗi lượng thực chuyển là số nguyên dương theo đơn vị gốc, phù hợp quy cách. Không tách hộp nguyên tùy ý. Tổng một dòng không vượt lượng còn lại. Không lặp một ô đích trong cùng dòng và lượt. |
| CV-04 | 1–2 | Lần đầu chuyển một dòng khi lệnh OPEN phải có ô đã lên kế hoạch. Muốn đổi hoàn toàn trước lần đầu, người lập sửa kế hoạch. Khi PARTIAL có thể chọn ô khác cho phần dư. |
| CV-05 | 2 | Thông thường chỉ người lập hủy. Nếu người lập không còn tài khoản, bị khóa, mất quyền xử lý hoặc mất quyền kho, Warehouse Staff cùng kho có thể hủy thay. Không mở quyền sửa thay. |
| CV-06 | 2 | Màn chi tiết nhận `canCancel`. Khi thực hiện, BE kiểm tra lại quyền hiện tại và phiên bản. Nếu người lập vừa được cấp lại quyền thì đồng nghiệp không thể hủy thay. |
| CV-07 | 1–2 | Kiểm tra lô, chủ sở hữu, chất lượng, giữ hàng, số dư hiện tại, khóa kiểm kê và dung tích đích. Lưu người thực hiện từng chuyến, người hủy và lý do. Không ghi đè người lập. |

## Tác động tồn kho

A lập 100 hộp. B chuyển 40 hộp vào ô B1, 20 vào B2. Còn 40 hộp ở nguồn. Nếu A mất quyền và B hủy phần dư, hai ô đích vẫn giữ 60 hộp đã chuyển. Mỗi chuyến giảm nguồn và tăng đích đúng bằng nhau. Tổng trong kho không đổi.

## Đối chiếu với ứng dụng

Các đường dẫn chính trên FE gồm `/location-moves`, `/location-moves/create`, `/location-moves/:id`.

[location-movement.service.js](../../src/modules/location-movements/location-movement.service.js) · [warehouse-work.js](../../src/shared/utils/warehouse-work.js) · [location-space.js](../../src/shared/utils/location-space.js)
