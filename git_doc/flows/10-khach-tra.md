# Khách trả hàng

[Sổ tay nghiệp vụ](../README.md) · [Tra cứu UC](../USE_CASES.md) · UC-99–UC-104, UC-159–UC-160 · Cất hàng theo UC-70–UC-74

[Report 1 · IV.6 · Hình 5 · Customer Return](https://docs.google.com/document/d/1NkInRSYMBba8Ra-CYzVD7hbh35DRsaz35CrSIqytg4U/edit#heading=h.8fzgyvtgo2mq)

[Sơ đồ draw.io](https://app.diagrams.net/#G1UeysnHTnABBKPdx3u3l9_uALc0WX_7b1#%7B%22pageId%22%3A%22xdE0mqC-eR3rlqpbv-fS%22%7D) · [Canva, trang 12](https://www.canva.com/design/DAHXUFe-xeI/tbZRXDcb09JNnf8A-GyQOQ/edit) · Thứ tự từ trái sang phải là Sales Staff, Store Owner, Warehouse Staff.

## Luồng chính

**Đường đi khi được duyệt và khách trả đủ.** 1 → duyệt → 2 → 3 → 4.

Khách muốn trả lại một phần hoặc toàn bộ hàng đã mua. Sales Staff xác định nguồn bán. Store Owner duyệt trước khi kho nhận hàng. Mỗi đợt nhận có phiếu và lệnh cất riêng.

Chỉ nhân viên bán hàng được lập đề nghị. Chủ cửa hàng xem lịch sử, duyệt, yêu cầu sửa hoặc từ chối. Chỉ nhân viên kho được kiểm tra, nhập hàng và mở lệnh cất hàng. Việc giữ chỗ, bỏ giữ chỗ và xác nhận cất hàng khách trả cần cả `stock_transfer:receive` và `customer_return:post`.

Nếu các lô của dòng xuất có cùng quy cách, tổng theo nguồn hiển thị bằng hộp và viên lẻ. Nếu quy cách khác nhau hoặc chưa đủ thông tin, tổng theo nguồn dùng đơn vị gốc. Chọn lô để xem lượng theo quy cách riêng của lô đó.

Khi lập, sửa đề nghị hoặc nhận hàng, chọn **Hộp** hoặc **Viên** cạnh ô số lượng. Đổi đơn vị giữ số đã gõ và tính lại lượng theo đơn vị mới. Nhấn **+** nếu cùng lô có cả hộp nguyên và viên lẻ. Hai phần dùng chung một dòng nguồn. Nhấn **−** bên cạnh phần cần bỏ. Ví dụ với quy cách 4 viên/hộp, 1 hộp nguyên và 4 viên lẻ có tổng 8 viên, trong đó `cartonQtyBase` là 4.

| Bước | Người thực hiện | Thao tác và kết quả |
|---|---|---|
| 1. Create Customer Return Request | Sales Staff | Tìm khách theo tên hoặc số điện thoại, chọn yêu cầu khách hàng hoàn tất và các dòng đã xuất. Kiểm tra lô và lượng còn được trả. Màn hình lập, sửa và xem đơn khách trả không hiển thị giá bán, thành tiền hoặc tổng tiền hoàn dự kiến. Nhập lượng, lý do rồi gửi duyệt. |
| Duyệt đề nghị? | Store Owner khác người lập | **Duyệt** chuyển sang bước 2 (`OPEN`). **Từ chối** kết thúc đề nghị. **Yêu cầu sửa** đưa về bản nháp. |
| Sửa bản nháp? | Sales Staff đã lập đề nghị | Sửa và gửi lại cho Store Owner hoặc hủy nháp. Người lập cũng có thể rút đề nghị đủ điều kiện trước khi kho bắt đầu nhập. |
| 2. Create Goods Receipt | Warehouse Staff | Đối chiếu hàng thực nhận với lô đã xuất. Ở cột Thực nhận, nhập số hộp nguyên và số viên lẻ trên cùng dòng theo quy cách lô. Ví dụ, nếu một hộp có 4 viên thì 1 hộp và 4 viên lẻ được giữ riêng khi xác nhận. Nếu thiếu quy cách, nhập theo đơn vị gốc. |
| 3. Post Goods Receipt | Warehouse Staff | Ghi sổ phần chấp nhận vào khu tập kết do hệ thống chọn. WMSD tạo lệnh cất riêng. Nhu cầu của yêu cầu khách hàng gốc không thay đổi. |
| 4. Put Away Goods | Warehouse Staff | Mở [lệnh cất từ phiếu nhập](07-cat-hang.md). Chọn ô và xác nhận lượng thực cất. Trước khi nhận, Còn theo đề nghị giữ số hộp và viên lẻ đã đề nghị. Chọn Hộp hoặc Viên ở cột Đơn vị tính rồi nhập một số ở cột SL cất, giống lệnh cất hàng mua. Nếu nhận 1 Hộp + 4 Viên và cất 1 Hộp thì lần sau còn 4 Viên. Mở lại cùng lệnh để cất nốt. |
| Còn lượng khách chưa trả? | Warehouse Staff | Đã nhận đủ thì kết thúc. Nếu còn thiếu, chuyển cho Sales Staff xác định có đợt tiếp theo hay không. |
| Khách có trả tiếp? | Sales Staff | Nếu có, quay lại bước 2 khi hàng tới. Nếu khách ngừng trả, sang bước 5. |
| 5. Close Return Short | Sales Staff | Xử lý xong các đợt, nháp và yêu cầu sửa đang mở. Nhập lý do chốt thiếu. WMSD giải phóng phần khách chưa mang đến và kết thúc yêu cầu. |

**Nguồn khác ở bước 1.** Có thể dùng phiếu xuất độc lập đủ điều kiện hoặc nguồn bán trước đây đã xác minh. Xem KH-01 và KH-02. Chỉ hàng thực nhận đã ghi sổ ở bước 3 mới làm tăng tồn.

## Xét duyệt đề nghị

Nếu trình duyệt không tải được mô-đun giao diện hoặc CSS khi mở chi tiết, trang thử tải lại ngay một lần rồi chờ 1,5 giây trước lần cuối. Quy tắc này áp dụng cho đường dẫn chi tiết không có tham số hoặc chỉ có `queue`, `from`. Nếu vẫn lỗi, bấm **Tải lại trang**. Việc tải lại không gửi quyết định duyệt. Nếu mất kết nối sau khi xác nhận, kiểm tra trạng thái và lịch sử trước khi thao tác tiếp.

`POST /api/customer-returns/:id/review` yêu cầu `customer_return:review`, trạng thái `PENDING_APPROVAL`, `expectedVersion`, `idempotencyKey` và `decision`. Chỉ chủ cửa hàng khác người lập được quyết định. Màn chi tiết dùng `canReview` để hiển thị thao tác và `requestReview` để hiển thị quyết định, lý do gần nhất.

- `APPROVE` duyệt toàn bộ. Kho được lập phiếu nhập.
- `REJECT` chuyển sang `REJECTED`. Không sửa, gửi lại hoặc nhập kho. Phân biệt với từ chối hàng sau khi kiểm thực tế, khi đó có thể phải bàn giao lại cho khách.
- `REVISE` chuyển sang `DRAFT`. Chỉ người lập còn quyền `customer_return:create` được sửa, hủy hoặc gửi lại. Khi gửi lại, hệ thống kiểm tra lại hạn mức và chuyển về `PENDING_APPROVAL`.

**Sửa và gửi duyệt lại.** Chỉ nhân viên bán hàng lập đề nghị khách trả trực tiếp có quyền tạo trong kho tương ứng được sửa khi `canResubmit=true`. Áp dụng cho `PENDING_APPROVAL` và `OPEN` trước khi có bản kiểm nháp hoặc bất kỳ đợt nhận nào. Mở trang sửa rồi quay lại vẫn giữ hiệu lực quyết định hiện tại.

`GET /api/customer-returns/:id/draft/review` loại phần hạn mức của chính đơn đang sửa. **Lưu và gửi duyệt lại** gọi `POST /api/customer-returns/:id/draft/submit` kèm phiên bản và khóa chống lặp. Hệ thống kiểm tra lại từng dòng xuất và lô, thay phần hạn mức cũ bằng hạn mức mới trong cùng giao dịch. Thành công đưa đơn về `PENDING_APPROVAL`, lưu lịch sử và thông báo chủ cửa hàng. Kho phải chờ duyệt mới. Nếu lưu thất bại, quyết định và hạn mức không đổi. Khi phiên bản đã thay đổi, tải lại đơn.

Cả hai quyết định không duyệt phải có `reason` từ 1 đến 2.000 ký tự sau khi bỏ khoảng trắng hai đầu. Hệ thống ghi lịch sử, thông báo cho người lập và giải phóng lượng đang giữ theo nguồn bán. Không phát sinh bút toán kho.

## Quy tắc nghiệp vụ

- **KH-01 · Bước 1–3.** Số lượng được yêu cầu phụ thuộc dòng nguồn sau khi trừ phần đã trả và phần đang được yêu cầu khác giữ. Không cộng lại cùng một phần đã xử lý.
- **KH-02 · Bước 1.** Với bán hàng ngoài hệ thống, Accountant kiểm tra chứng cứ, thông tin khách, sản phẩm, lô và lượng đã bán để xác minh tham chiếu ngoài. Một tham chiếu ngoài tự nó không tạo tồn kho hay khoản thanh toán.
- **KH-03 · Bước 2–3.** Thao tác kết hợp cần đồng thời quyền kiểm tra và ghi sổ. Không tự động nhập lại phần bị từ chối. Tổng các lần nhận không vượt phần đã chấp nhận của nguồn.
- **KH-04 · Bước 2–3.** Khi sửa lần nhận mới nhất, hủy bản nháp hoặc đảo phiếu đã ghi đủ điều kiện trước. Trở về đề nghị, chọn **Sửa lần nhận hàng**, ghi lý do rồi chọn **Mở phiếu nhập thay thế**. Giữ mã lần nhận và lịch sử. Nếu không còn nhận phần thiếu, xử lý phần dư theo trạng thái và quyền của yêu cầu.
- **KH-05 · Bước 3–4.** Hàng đã ghi sổ vào STAGING. Lệnh cất của khách trả được sinh từ nghiệp vụ nhận, không tạo thêm lệnh thủ công trùng nguồn.

## Tác động tồn kho

Đã bán 12 hộp, đã nhận trả 3 và có yêu cầu khác đang giữ 2 hộp chưa nhận. Nếu các điều kiện khác đều đạt thì yêu cầu mới còn tối đa 7 hộp. Duyệt yêu cầu chưa làm tăng tồn vật lý.

## Video thực hành ngày 22/12/2026

[Khách trả hàng · Video 01–08](https://wmsd-returns-demo.kh-ng-gian-l-8977.chatgpt.site/#cfull)

- 01 · Tìm khách theo tên. Hai dòng xuất 16 và 13 hộp cùng lô hiển thị tổng 29 hộp, còn 19 hộp. Kho nhận 6 và 13 hộp theo dòng gốc.
- 02–03 · Chủ cửa hàng yêu cầu sửa. Người lập sửa 2 hộp thành 1 hộp rồi gửi lại. Video 03 minh họa sửa sau duyệt và duyệt lại. Thu hồi trước khi kho bắt đầu nhận sẽ hủy đề nghị.
- 04–08 · Vượt hạn mức, thu hồi, chốt thiếu, nhận hai đợt, hoàn tác lần nhận và hủy nháp.

## Đối chiếu với ứng dụng

Nút **Lịch sử** mở nhật ký đề nghị và các lần kiểm hàng. `GET /api/customer-returns/:id/activity` áp dụng quyền `customer_return:read`, phạm vi kho và giới hạn người xem như trang chi tiết. Trên phiếu nhập, thêm `?documentId=<id phiếu nhập>` để chỉ xem thao tác của phiếu thuộc đề nghị đó.

Nhật ký xếp lần mới nhất lên đầu, kèm người thao tác, vai trò, thời điểm và lý do nếu có. **Xem dữ liệu trước / sau** đối chiếu trạng thái, khách hàng, số điện thoại, ngày hẹn, ghi chú và từng dòng hàng (lô, số lượng, phần nguyên hộp, lý do) khi có dữ liệu đã lưu, đánh dấu ô đã đổi, dòng mới và dòng bị bỏ. Không suy diễn nội dung cũ từ phiên bản hiện tại.

**Lịch nhận lại.** Sales Staff có thể nhập hoặc xóa **Ngày dự kiến nhận lại** trên bản nháp. Ngày mới tính theo giờ Việt Nam và không được trước hôm nay. Danh sách và lịch dùng ngày chung trên đề nghị (`header.plannedDate`). Ngày riêng của dòng hàng vẫn xem trong chi tiết. Khi đã gửi duyệt, đề nghị có ngày hẹn hiện trong **Công việc trong ngày → Nhận hàng khách trả**. Thao tác mở lịch không thay đổi tồn kho hoặc cấp quyền nhận hàng.

**Lập từ danh sách nhập kho.** Chọn **Phiếu nhập kho → Tạo phiếu → Nhập hàng khách trả**. Tìm theo mã đề nghị, tên hoặc số điện thoại khách. Bộ chọn gọi `GET /api/customer-returns?status=OPEN,ACCEPTED,PARTIAL&receivable=true&compact=true`. Với `OPEN`, chỉ trả đề nghị nhập trực tiếp nhiều đợt, nhận hàng đạt chuẩn và người xem phải có cả `customer_return:inspect` và `customer_return:post`. Các đợt `ACCEPTED` và `PARTIAL` vẫn cần quyết định nhận hàng.

Mở từ danh sách phiếu hoặc từ đề nghị đều dùng cùng số lượng thực nhận và bản nháp. Phiếu đã ghi sổ mở được lệnh cất hàng. Khi đổi ngày hẹn rồi gửi lại, lịch chuyển sang ngày mới. Khi hoàn tất, chọn **Hiện cả việc đã xong** để xem lại.

Danh sách chưa lọc có nút mở các đề nghị quá hẹn và nhóm từ hôm nay đến hết 7 ngày tới. Chỉ tính đề nghị chờ duyệt hoặc còn đang xử lý. Lọc hai đầu mút bằng `plannedFrom` và `plannedTo` dạng `YYYY-MM-DD` trên `GET /api/customer-returns`, áp dụng trước phân trang. Bản rút gọn trả thêm `header.plannedDate`. Hồ sơ chưa hẹn vẫn có trong danh sách, không lên lịch.

Danh sách và biểu mẫu dùng chung bố cục với **Yêu cầu khách hàng**. Trên điện thoại, chọn mã đề nghị hoặc **Xem** để mở chi tiết. **Về danh sách** giữ bộ lọc và số trang. Khi tạo đề nghị theo chứng từ bán, chọn **Yêu cầu khách hàng** rồi tìm yêu cầu đã hoàn tất.

Thanh trạng thái đề nghị hiển thị **Nháp → Chờ duyệt → Đang mở → Hoàn tất**. Phiếu nhập có thanh trạng thái riêng.

Khi chọn yêu cầu đã hoàn tất hoặc mở từ phiếu xuất, giao diện gửi `groupSources=true`. Các dòng khác vị trí nhưng cùng phiếu xuất, sản phẩm, lô duy nhất, giá bán và quy cách được gộp khi chọn. Ví dụ xuất 16 và 13 hộp, đã dùng hạn mức 10 hộp thì hiển thị 29 hộp, còn 19 hộp. Khi gửi, hệ thống phân bổ lại theo hạn mức từng dòng gốc để truy vết. Dòng có nhiều lô vẫn hiển thị riêng. Tìm theo tên dùng `customerName`, theo điện thoại dùng `customerPhone`.

Trên máy tính, sản phẩm và chứng từ liên quan nằm bên trái. Thông tin và các nút theo quyền nằm bên phải. Dưới danh sách sản phẩm, người có quyền có thể chọn **Đính kèm ảnh (tùy chọn)** để tải ảnh JPEG hoặc PNG tối đa 5 MB. Đề nghị và phiếu kiểm dùng `GET /api/return-workflows/:id/evidence/:evidenceId/thumbnail` để lấy bản JPEG tối đa 128 × 128 px theo quyền xem chứng cứ. Trình duyệt chỉ yêu cầu ảnh gốc khi bấm phóng to. Nếu ảnh không tải được, chọn **Thử lại** ngay tại ảnh đó. Chọn **Đóng** để quay lại. Tệp PDF đã lưu vẫn tải xuống như trước. Trên điện thoại, cuộn xuống dưới danh sách để xem thông tin và thao tác.

Phiếu nhận hàng khách trả dùng chung khung thông tin, trạng thái, chi tiết hàng hóa và thanh thao tác với nhập mua. Kho vẫn nhập riêng hộp nguyên, viên lẻ và tình trạng bao bì. Số dòng đã nhập là tiến độ kiểm đếm, không phải tổng số viên. Bảng phiếu nhập đã ghi sổ trên máy tính dùng chung phần tổng số lượng với nhập mua. Khi mở từ chứng từ nguồn, màn hình tạo phiếu chỉ có một nút **Quay lại** ở đầu trang. **Lưu nháp** và **Nhập kho** nằm sau chi tiết hàng hóa. Phiếu đã ghi sổ dùng cùng bố cục hai thẻ thông tin với phiếu nhập mua.

Tại `/returns`, danh sách rút gọn (`GET /api/customer-returns?compact=true`) có thêm `header.customerName`. Tên khách lấy từ đề nghị trong phạm vi tài khoản đang xem. Chọn nguồn bán trước khi nhập số lượng và lý do. Nhân viên kho mở phiếu nhập từ đề nghị đã duyệt. Trong `/receipts`, nút **Cất hàng** mở lệnh tương ứng. Trên điện thoại, mỗi dòng cất có thẻ riêng để chọn ô, đơn vị và số lượng.

[customer-arrivals.js](../../src/modules/return-workflows/customer-arrivals.js) · [direct-customer-return.js](../../src/modules/return-workflows/direct-customer-return.js) · [native.read.js](../../src/modules/return-workflows/native.read.js) · [return-reversal.js](../../src/modules/return-workflows/return-reversal.js)
