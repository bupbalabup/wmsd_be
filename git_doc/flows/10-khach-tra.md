# Khách trả hàng

[Sổ tay nghiệp vụ](../README.md) · [Tra cứu UC](../USE_CASES.md) · UC-99–UC-104, UC-159–UC-160 · Cất hàng theo UC-70–UC-74

[Report 1 · IV.6 · Hình 5 · Customer Return](https://docs.google.com/document/d/1NkInRSYMBba8Ra-CYzVD7hbh35DRsaz35CrSIqytg4U/edit#heading=h.8fzgyvtgo2mq)

## Luồng chính

**Đường đi khi được duyệt và khách trả đủ.** 1 → duyệt → 2 → 3 → 4.

Khách muốn trả lại một phần hoặc toàn bộ hàng đã mua. Sales Staff xác định nguồn bán. Store Owner duyệt trước khi kho nhận hàng. Mỗi đợt nhận có phiếu và lệnh cất riêng.

Nếu các lô của dòng xuất có cùng quy cách, tổng theo nguồn hiển thị bằng hộp và viên lẻ. Nếu quy cách khác nhau hoặc chưa đủ thông tin, tổng theo nguồn dùng đơn vị gốc. Chọn lô để xem lượng theo quy cách riêng của lô đó.

| Bước | Người thực hiện | Thao tác và kết quả |
|---|---|---|
| 1. Create Customer Return Request | Sales Staff | Tìm khách theo số điện thoại, chọn yêu cầu khách hàng hoàn tất và các dòng đã xuất. Kiểm tra lô và lượng còn được trả. Màn hình lập, sửa và xem đơn khách trả không hiển thị giá bán, thành tiền hoặc tổng tiền hoàn dự kiến. Nhập lượng, lý do rồi gửi duyệt. |
| Duyệt đề nghị? | Store Owner | Đồng ý thì sang bước 2. Nếu trả về, ghi lý do để người lập quyết định sửa hay hủy. |
| Sửa đề nghị? | Sales Staff | Nếu sửa, gửi lại cho Store Owner duyệt. Nếu hủy, giải phóng lượng đã giữ cho yêu cầu và kết thúc. Người lập cũng có thể rút đề nghị đủ điều kiện trước khi kho bắt đầu nhập. |
| 2. Create Goods Receipt | Warehouse Staff | Đối chiếu hàng thực nhận với lô đã xuất. Ở cột Thực nhận, nhập số hộp nguyên và số viên lẻ trên cùng dòng theo quy cách lô. Ví dụ, nếu một hộp có 4 viên thì 1 hộp và 4 viên lẻ được giữ riêng khi xác nhận. Nếu thiếu quy cách, nhập theo đơn vị gốc. |
| 3. Post Goods Receipt | Warehouse Staff | Ghi sổ phần chấp nhận vào khu tập kết do hệ thống chọn. WMSD tạo lệnh cất riêng. Nhu cầu của yêu cầu khách hàng gốc không thay đổi. |
| 4. Put Away Goods | Warehouse Staff | Mở [lệnh cất từ phiếu nhập](07-cat-hang.md). Chọn ô và xác nhận lượng thực cất. Trước khi nhận, Còn theo đề nghị giữ số hộp và viên lẻ đã đề nghị. Chọn Hộp hoặc Viên ở cột Đơn vị tính rồi nhập một số ở cột SL cất, giống lệnh cất hàng mua. Nếu nhận 1 Hộp + 4 Viên và cất 1 Hộp thì lần sau còn 4 Viên. Mở lại cùng lệnh để cất nốt. |
| Còn lượng khách chưa trả? | Warehouse Staff | Đã nhận đủ thì kết thúc. Nếu còn thiếu, chuyển cho Sales Staff xác định có đợt tiếp theo hay không. |
| Khách có trả tiếp? | Sales Staff | Nếu có, quay lại bước 2 khi hàng tới. Nếu khách ngừng trả, sang bước 5. |
| 5. Close Return Short | Sales Staff | Xử lý xong các đợt, nháp và yêu cầu sửa đang mở. Nhập lý do chốt thiếu. WMSD giải phóng phần khách chưa mang đến và kết thúc yêu cầu. |

**Nguồn khác ở bước 1.** Có thể dùng phiếu xuất độc lập đủ điều kiện hoặc nguồn bán trước đây đã xác minh. Xem KH-01 và KH-02. Chỉ hàng thực nhận đã ghi sổ ở bước 3 mới làm tăng tồn.

## Quy tắc nghiệp vụ

- **KH-01 · Bước 1–3.** Số lượng được yêu cầu phụ thuộc dòng nguồn sau khi trừ phần đã trả và phần đang được yêu cầu khác giữ. Không cộng lại cùng một phần đã xử lý.
- **KH-02 · Bước 1.** Với bán hàng ngoài hệ thống, Accountant hoặc Store Owner có quyền kiểm tra chứng cứ, thông tin khách, sản phẩm, lô và lượng đã bán. Một tham chiếu ngoài tự nó không tạo tồn kho hay khoản thanh toán.
- **KH-03 · Bước 2–3.** Thao tác kết hợp cần đồng thời quyền kiểm tra và ghi sổ. Không tự động nhập lại phần bị từ chối. Tổng các lần nhận không vượt phần đã chấp nhận của nguồn.
- **KH-04 · Bước 2–3.** Khi sửa lần nhận mới nhất, hủy bản nháp hoặc đảo phiếu đã ghi đủ điều kiện trước. Giữ mã lần nhận và lịch sử. Nếu không còn nhận phần thiếu, xử lý phần dư theo trạng thái và quyền của yêu cầu.
- **KH-05 · Bước 3–4.** Hàng đã ghi sổ vào STAGING. Lệnh cất của khách trả được sinh từ nghiệp vụ nhận, không tạo thêm lệnh thủ công trùng nguồn.

## Tác động tồn kho

Đã bán 12 hộp, đã nhận trả 3 và có yêu cầu khác đang giữ 2 hộp chưa nhận. Nếu các điều kiện khác đều đạt thì yêu cầu mới còn tối đa 7 hộp. Duyệt yêu cầu chưa làm tăng tồn vật lý.

## Đối chiếu với ứng dụng

**Lịch nhận lại.** Sales Staff có thể nhập hoặc xóa **Ngày dự kiến nhận lại** trên bản nháp. Ngày mới tính theo giờ Việt Nam và không được trước hôm nay. Danh sách và lịch dùng ngày chung trên đề nghị (`header.plannedDate`). Ngày riêng của dòng hàng vẫn xem trong chi tiết. Khi đã gửi duyệt, đề nghị có ngày hẹn hiện trong **Lịch giao nhận hàng → Nhận hàng khách trả**. Thao tác mở lịch không thay đổi tồn kho hoặc cấp quyền nhận hàng.

Danh sách chưa lọc có nút mở các đề nghị quá hẹn và nhóm từ hôm nay đến hết 7 ngày tới. Chỉ tính đề nghị chờ duyệt hoặc còn đang xử lý. Lọc hai đầu mút bằng `plannedFrom` và `plannedTo` dạng `YYYY-MM-DD` trên `GET /api/customer-returns`, áp dụng trước phân trang. Bản rút gọn trả thêm `header.plannedDate`. Hồ sơ chưa hẹn vẫn có trong danh sách, không lên lịch.

Danh sách và biểu mẫu dùng chung bố cục với **Yêu cầu khách hàng**. Trên điện thoại, chọn mã đề nghị hoặc **Xem** để mở chi tiết. **Về danh sách** giữ bộ lọc và số trang. Khi tạo đề nghị theo chứng từ bán, chọn **Yêu cầu khách hàng** rồi tìm yêu cầu đã hoàn tất.

Khi tạo, sửa hoặc xem đề nghị, góc phải đầu trang hiển thị hai bước liền nhau và tô đậm bước hiện tại. Bản nháp hiển thị **Nháp** → Chờ duyệt. Sau khi gửi, màn hình hiển thị bước trước và bước hiện tại, ví dụ Đang mở → **Hoàn tất**. Nếu thiếu chỗ, cả cặp xuống dòng bên dưới nút quay lại. Các trạng thái ngoài luồng chính hiển thị bằng nhãn riêng.

Trên máy tính, sản phẩm và chứng từ liên quan nằm bên trái. Thông tin và các nút theo quyền nằm bên phải. Khi mở **Lịch sử & chứng cứ**, danh sách sản phẩm vẫn hiển thị. Trên điện thoại, cuộn xuống dưới danh sách để xem thông tin và thao tác.

Phiếu nhận hàng khách trả dùng chung khung thông tin, trạng thái, chi tiết hàng hóa và thanh thao tác với nhập mua. Kho vẫn nhập riêng hộp nguyên, viên lẻ và tình trạng bao bì. Số dòng đã nhập là tiến độ kiểm đếm, không phải tổng số viên. Bảng phiếu nhập đã ghi sổ trên máy tính dùng chung phần tổng số lượng với nhập mua. Khi mở từ chứng từ nguồn, màn hình tạo phiếu chỉ có một nút **Quay lại** ở đầu trang. **Lưu nháp** và **Nhập kho** nằm sau chi tiết hàng hóa. Phiếu đã ghi sổ dùng cùng bố cục hai thẻ thông tin với phiếu nhập mua.

Tại `/returns`, danh sách rút gọn (`GET /api/customer-returns?compact=true`) có thêm `header.customerName`. Tên khách lấy từ đề nghị trong phạm vi tài khoản đang xem. Chọn nguồn bán trước khi nhập số lượng và lý do. Nhân viên kho mở phiếu nhập từ đề nghị đã duyệt. Trong `/receipts`, nút **Cất hàng** mở lệnh tương ứng. Trên điện thoại, mỗi dòng cất có thẻ riêng để chọn ô, đơn vị và số lượng. Chứng từ ngoài vẫn được xác minh tại `/external-references`.

[customer-arrivals.js](../../src/modules/return-workflows/customer-arrivals.js) · [direct-customer-return.js](../../src/modules/return-workflows/direct-customer-return.js) · [native.read.js](../../src/modules/return-workflows/native.read.js) · [return-reversal.js](../../src/modules/return-workflows/return-reversal.js)
