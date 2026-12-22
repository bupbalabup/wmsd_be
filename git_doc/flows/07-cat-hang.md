# Sức chứa và cất hàng

[Danh sách nghiệp vụ](../README.md) · [Bảng UC](../USE_CASES.md) · UC-70–UC-74

**Mục tiêu.** Đưa phần hàng tốt đang tập kết vào ô lưu trữ đủ chỗ. Chỉ Warehouse Staff được phân công vào kho có thể mở lệnh, giữ chỗ và xác nhận cất hàng. Nhân viên cùng kho có thể tiếp tục công việc. Quyền xem phiếu nhập không cấp quyền mở lệnh cất.

**Phạm vi.** Chi tiết [Hình 4a và 4b, bước 9](04-mua-hang.md) và [Hình 5, bước 4](10-khach-tra.md). [Chuyển vị trí, bước 1–2](08-chuyen-vi-tri.md) dùng chung phép kiểm tra sức chứa. [Nhập khác](06-nhap-khac.md) cũng có thể phát sinh lệnh cất.

## Cách xử lý

1. Phiếu mua, khách trả hoặc nhập khác đã ghi sổ có dòng GOOD đủ điều kiện thì phát sinh yêu cầu cất và lệnh PUTAWAY. Mở lại sử dụng lệnh hiện có.
2. Kiểm tra các dòng theo lô, số đã cất và còn lại. Xem ô gợi ý, tách dòng để chọn nhiều ô hoặc giữ chỗ cho kế hoạch. Mọi nguồn (mua, khách trả, nhập khác) nhập lượng cất giống nhau: cột **Đơn vị tính** chọn Hộp hoặc đơn vị gốc, cột **SL cất** nhập một số theo đơn vị đó. Không được vượt lượng còn chờ cất. Với hàng khách trả, lượng đầy đủ của dòng hiển thị theo số hộp nguyên và viên lẻ ghi trên phiếu nhập. Nếu phiếu có viên lẻ, đơn vị mặc định là đơn vị gốc. Sau mỗi lượt, kho chỉ chuyển phần đã chọn. Lệnh còn mở nếu chưa cất đủ. API vẫn nhận `cartonQtyBase` để kiểm tra riêng hộp nguyên và viên lẻ của hàng khách trả, nhưng màn hình không gửi trường này (quyết định ngày 20/12/2026).
3. Nhập lượng thực cất từng ô. Hệ thống kiểm tra lại các ô trong cùng lượt. Khi thành công, mỗi dòng ghi một lần chuyển từ số dư ô tập kết sang số dư ô đích trong cùng kho. Ô tập kết giảm, ô đích tăng đúng lượng cất và tổng tồn kho không đổi. Màn cất hàng hiển thị ô tập kết nguồn của từng dòng. Bước xác nhận nêu lượng giảm ở ô tập kết và lượng tăng ở ô đích.
4. Lệnh PARTIAL còn hàng để cất tiếp. Khi hết phần còn lại, lệnh thành CONFIRMED và yêu cầu nội bộ thành COMPLETED. Nếu phần còn lại ở ô tập kết đã được xuất bán hết, lệnh tự đóng theo CAT-10.

## Quy tắc nghiệp vụ

- **CAT-01.** UC-72 chỉ cho tạo thủ công phần việc thiếu từ PURCHASE và OTHER hợp lệ, đã ghi sổ và chưa đảo. CUSTOMER_RETURN mở lệnh đã tạo lúc ghi sổ. Phiếu không có hàng tốt không cần lệnh.
- **CAT-02.** Chỉ xét ô STORAGE cùng kho, hoạt động, kệ hoàn chỉnh và không bị khóa kiểm kê. Loại ô không đủ dữ liệu để tính chỗ trống. Không quy đổi ô không rõ kích thước thành ô vô hạn. Nếu ô đã chọn bị khóa trước khi giữ chỗ hoặc xác nhận cất, thông báo lỗi nêu tên ô và số phiếu kiểm kê theo KK-03 của [kiểm kê](13-kiem-ke.md).
- **CAT-03.** Kiểm tra một đơn vị hàng bằng cách sắp xếp ba cạnh hàng và ba cạnh ô từ nhỏ đến lớn. Mỗi cạnh hàng phải nhỏ hơn hoặc bằng cạnh ô tương ứng. Cho phép xoay. Không mô phỏng cách xếp nhiều kiện trong không gian 3D.
- **CAT-04.** Dùng mm và mm³. Chiều cao hữu dụng lấy theo tầng kệ hoặc chiều cao sử dụng của kho. Tính trên tất cả lô có số dư dương và phần giữ chỗ còn hiệu lực.
- **CAT-05.** Trừ chỗ đã giữ của công việc khác. Khi thay kế hoạch của cùng lệnh, không trừ trùng phần đang thay. Giữ chỗ không di chuyển tồn. Nhả chỗ phải có lý do. Khi xác nhận, tính phần đã tiêu thụ và phần còn hiệu lực.
- **CAT-06.** Thể tích là giới hạn cứng. Chế độ MONITOR chỉ cảnh báo về tải trọng. Ở ENFORCED phải có tải trọng cho phép và dữ liệu cân nặng cần thiết. Không đủ dữ liệu thì không cho đặt.
- **CAT-07.** Ưu tiên cùng lô, cùng sản phẩm khác lô, ô trống, sau cùng mới đến ô có sản phẩm khác. Trong cùng nhóm, ưu tiên ô nhỏ nhất có thể nhận hết. Nếu không có, chọn ô còn nhận được nhiều nhất rồi chia phần dư.
- **CAT-08.** Cộng mọi dòng cùng đích trong lượt, kiểm tra lại sức chứa lúc giữ chỗ và ghi nhận. Một ô vi phạm thì không ghi dở lượt đó. Áp dụng cùng giới hạn cho [chuyển vị trí](08-chuyen-vi-tri.md).

- **CAT-09.** Bộ chọn vị trí hiển thị hai thước Thể tích và Tải trọng gồm phần đã dùng, phần đang giữ và lượng sắp cất. Phần vượt sức chứa được tô riêng và ghi bằng chữ. Khi lượng chọn vượt chỗ của một ô, sơ đồ 3D tô cảnh báo cho ô đó và nêu lượng còn nhận được cùng phần vượt. Người dùng phải đọc cảnh báo rồi bấm **Chọn** để lấy ô đó. Lượng được đặt vẫn theo CAT-06 và CAT-08. Vượt tải trọng ở MONITOR chỉ cảnh báo.
- **CAT-10.** Hàng ở ô tập kết đã bán được ([TON-01](03-ton-kho.md)), nên phiếu xuất bán có thể lấy hoặc giữ một phần trước khi cất. Mỗi lệnh chỉ cất hàng của phiếu nhập mình. Khi nhiều phiếu nhập cùng lô còn hàng chung ở ô tập kết, phần đã xuất bán hoặc đang giữ được trừ vào lượng còn phải cất của phiếu nhập ghi sổ trước, hết mới tới phiếu sau. Số lượng nhập trên phiếu và sổ nhập không đổi. Màn cất hàng nêu phần đã xuất bán hoặc đang giữ cho phiếu xuất. Một dòng coi như xong khi phần của phiếu nhập đó không còn ở ô tập kết, vì đã cất hoặc đã xuất bán. Hàng mới giữ, chưa xuất, vẫn tính là còn ở ô. Khi phiếu xuất bán hoặc lượt cất hàng ghi sổ, lệnh cất còn mở mà phiếu nhập không còn hàng ở ô tập kết tự thành CONFIRMED, yêu cầu nội bộ thành COMPLETED và giữ chỗ còn lại được nhả.

## Tính lượng tối đa có thể nhận

| Đại lượng | Cách tính |
|---|---|
| Dung tích ô | Dài × rộng × cao hữu dụng |
| Đã dùng | Tổng của số lượng gốc × thể tích một đơn vị theo từng sản phẩm |
| Thể tích trống | Lớn hơn giữa 0 và dung tích ô trừ đã dùng trừ thể tích giữ chỗ cần tính |
| Giới hạn thể tích | Làm tròn xuống thể tích trống chia thể tích đơn vị |
| Giới hạn cân nặng | Với ENFORCED, làm tròn xuống kg còn trống chia kg mỗi đơn vị |
| Số lượng được đặt | Lấy giới hạn thấp nhất, số còn phải cất và quy cách thực tế. Không vừa ba cạnh thì bằng 0 |

## Tác động tồn kho

Ô còn 0,12 m³. Mỗi đơn vị chiếm 0,01 m³, nặng 5 kg và vừa các cạnh ô. Theo thể tích nhận được 12 đơn vị. Nếu bắt buộc tải trọng và chỉ còn 45 kg, ô nhận tối đa 9. Khi cất 9 trong 12 đơn vị, 3 đơn vị còn lại vẫn ở staging. Tổng tồn kho không đổi.

## Đối chiếu với ứng dụng

Các đường dẫn chính trên FE gồm `/putaways`, `/receipts/:id/putaway`, `/transfer-tasks/:id`.

Danh sách `GET /api/putaway/tasks` lọc theo `status`: mặc định OPEN, còn `ALL` lấy mọi trạng thái. Tham số `q` khớp mã lệnh cất (LCV), mã yêu cầu (YCNB), mã phiếu nhận hoặc mã sản phẩm. Màn `/putaways` hiện cả mã yêu cầu và mã lệnh cất. Lệnh cất dùng chung tiền tố LCV với lệnh chuyển vị trí nhưng chỉ có trong danh sách này, không có trong [chuyển vị trí](08-chuyen-vi-tri.md).

[putaway.service.js](../../src/modules/putaway/putaway.service.js) · [destination-capacity.js](../../src/modules/putaway/destination-capacity.js) · [bin-candidates.js](../../src/modules/putaway/bin-candidates.js) · [destination-reservations.js](../../src/modules/putaway/destination-reservations.js) · [capacity.js](../../src/models/capacity.js) · [stock.js](../../src/shared/utils/stock.js)
