# Chuyển vị trí trong kho

[Sổ tay nghiệp vụ](../README.md) · [Tra cứu UC](../USE_CASES.md) · UC-64–UC-69

[Report 1 · IV.4 · Hình 3 · Storage Location Relocation](https://docs.google.com/document/d/1NkInRSYMBba8Ra-CYzVD7hbh35DRsaz35CrSIqytg4U/edit#heading=h.2frw8njkofwd)

## Luồng chính

**Đường đi khi chuyển đủ trong một lượt.** 1 → 2.

Warehouse Staff chuyển một lô từ ô lưu trữ này sang ô khác trong cùng kho. Trên sơ đồ, “Transfer Order” là lệnh chuyển vị trí nội bộ (`RELOCATE`).

| Bước | Người thực hiện | Thao tác và kết quả |
|---|---|---|
| 1. Create Transfer Order | Warehouse Staff | Chọn ô nguồn, lô, số lượng, ô đích khác nguồn và lý do. WMSD kiểm tra hàng khả dụng, lượng giữ, việc đang mở, khóa kiểm kê và [sức chứa ô đích](07-cat-hang.md). Khi lưu lệnh `OPEN`, hệ thống giữ hàng ở nguồn và tự động giữ chỗ ở ô lưu trữ đích theo từng dòng. Tồn vật lý chưa thay đổi. |
| 2. Confirm Transfer Order | Warehouse Staff | Nhập lượng thực chuyển ngay trên bảng và tách dòng theo ô đích khi cần. Mỗi lần xác nhận giảm ở nguồn và tăng đúng lượng đó tại đích. Chuyển đủ thì lệnh `CONFIRMED` và kết thúc. |

**Trong bước 2.** Nếu chỉ chuyển được một phần, lệnh ở `PARTIAL`. Tiếp tục bước 2 cho phần dư, có thể đổi ô đích. Hủy phần còn lại cần lý do và giữ nguyên các lượt đã xác nhận. Đây là các trường hợp của cùng một lệnh, không có bước 3 trên Hình 3.

**Phạm vi quyền.** Warehouse Staff lập và xử lý lệnh trong kho được giao. Store Owner chỉ xem danh sách, chi tiết và lịch sử, kể cả với lệnh cũ do mình lập. Quyền sửa và hủy được mô tả tại CV-01, CV-05 và CV-06.

## Quy tắc nghiệp vụ

| Mã | Bước | Điều kiện |
|---|---|---|
| CV-01 | 1 | Chỉ người lập được sửa OPEN. Lệnh đã có chuyến xác nhận không thể sửa kế hoạch gốc. |
| CV-02 | 2 | Warehouse Staff đang hoạt động cùng kho có thể tiếp tục xác nhận lệnh đang mở, kể cả lệnh do Store Owner lập trước đây. |
| CV-03 | 2 | Mỗi lượng thực chuyển là số nguyên dương theo đơn vị gốc, phù hợp quy cách. Không tách hộp nguyên tùy ý. Tổng một dòng không vượt lượng còn lại. Không lặp một ô đích trong cùng dòng và lượt. |
| CV-04 | 1–2 | Lần đầu chuyển một dòng khi lệnh OPEN phải có ô đã lên kế hoạch. Muốn đổi hoàn toàn trước lần đầu, người lập sửa kế hoạch. Khi PARTIAL có thể chọn ô khác cho phần dư. |
| CV-05 | 2 | Thông thường chỉ người lập hủy. Nếu người lập không còn tài khoản, bị khóa, mất quyền xử lý hoặc mất quyền kho, Warehouse Staff cùng kho có thể hủy thay. Không mở quyền sửa thay. |
| CV-06 | 2 | Màn chi tiết nhận `canCancel`. Khi thực hiện, BE kiểm tra lại quyền hiện tại và phiên bản. Nếu người lập vừa được cấp lại quyền thì đồng nghiệp không thể hủy thay. |
| CV-07 | 1–2 | Kiểm tra lô, chủ sở hữu, chất lượng, giữ hàng, số dư hiện tại, khóa kiểm kê và dung tích đích. Lưu người thực hiện từng chuyến, người hủy và lý do. Không ghi đè người lập. Nếu ô nguồn hoặc ô đích vừa bị khóa kiểm kê, thông báo lỗi nêu tên ô và số phiếu kiểm kê theo KK-03 của [kiểm kê](13-kiem-ke.md). |
| CV-08 | 1 | Mỗi dòng giữ phần hàng tự do tại đúng số dư nguồn. Nếu hàng đã được giữ cho nhu cầu khác và được phép chuyển cùng lô, hệ thống giữ nguyên liên kết ban đầu và chỉ giữ thêm phần còn thiếu. Một lượng hàng chỉ được trừ một lần khi tính tồn khả dụng. |
| CV-09 | 1–2 | Sửa lệnh OPEN nhả giữ cũ và giữ theo kế hoạch mới trong cùng giao dịch. Mỗi lượt xác nhận chỉ dùng lượng giữ của dòng đã chuyển. Hủy chỉ nhả phần còn lại. Nếu thao tác bị từ chối, lượng giữ trước đó không đổi. |
| CV-10 | 1 | Chỉ giữ chỗ ở ô `STORAGE`. Cộng tất cả các dòng cùng ô, hàng thực tế và phần giữ chỗ còn hiệu lực của các lệnh cất hàng và chuyển vị trí khác. Kiểm tra kích thước, thể tích và tải trọng theo cấu hình kho. Nếu thiếu chỗ thì từ chối cả lệnh. |
| CV-11 | 1–2 | Giữ chỗ mặc định 30 phút theo `DESTINATION_RESERVATION_TTL_MINUTES`. Hết hạn chỉ nhả chỗ ở đích. Lệnh và phần hàng giữ ở nguồn vẫn còn. Khi xác nhận, kiểm tra lại sức chứa và chỉ tính mỗi lượng hàng một lần. |
| CV-12 | 2 | Chuyển một phần vào ô dự kiến thì giữ phần dư theo hạn cũ. Nếu tách dòng hoặc đổi đích làm thay đổi kế hoạch, nhả chỗ thừa và giữ lại đúng phần dư tại ô mặc định của dòng. Với lệnh PARTIAL, ô đầu tiên trong lượt là ô mặc định mới. Hủy hoặc hoàn thành thì nhả mọi chỗ chưa dùng. |

## Tác động tồn kho

Ô nguồn có 100 hộp tự do. A lập lệnh chuyển cả 100 hộp đến B1. B chuyển 40 hộp vào B1 và 20 hộp vào B2. Hệ thống giữ 40 hộp còn ở nguồn và giữ chỗ cho 40 hộp ở B1. Nếu A mất quyền và B hủy phần dư, 40 hộp đó lại khả dụng và B1 được nhả chỗ. Hai ô đích vẫn có 60 hộp đã chuyển. Tổng trong kho không đổi.

## Đối chiếu với ứng dụng

Các đường dẫn chính trên FE gồm `/location-moves`, `/location-moves/create`, `/location-moves/:id`.

[location-movement.service.js](../../src/modules/location-movements/location-movement.service.js) · [warehouse-work.js](../../src/shared/utils/warehouse-work.js) · [location-space.js](../../src/shared/utils/location-space.js)
