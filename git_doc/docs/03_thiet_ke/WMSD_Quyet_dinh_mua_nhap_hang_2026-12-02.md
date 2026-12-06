# Quyết định nghiệp vụ luồng mua và nhập hàng sau buổi review (02/12/2026)

Ngày chốt: 02/12/2026. Người quyết định: người dùng (phụ trách luồng RR → PO → kiểm hàng → nhập hàng). Phạm vi: các quyết định chốt sau buổi review của hội đồng, dùng làm căn cứ sửa code, vẽ lại sơ đồ và viết test case.

Quy tắc nghiệp vụ chi tiết nằm ở [WMSD_Quy_tac_nghiep_vu_mua_va_nhap_hang.md](WMSD_Quy_tac_nghiep_vu_mua_va_nhap_hang.md). Mỗi quyết định dưới đây ghi mã quy tắc tương ứng trong tài liệu đó.

**Trạng thái chung:** tất cả quyết định đã chốt về nghiệp vụ. QĐ-03, QĐ-05, QĐ-06, QĐ-07 đã triển khai ngày 03/12/2026; QĐ-04 code đã khớp sẵn. QĐ-01, QĐ-08 đã triển khai ngày 04/12/2026. QĐ-02 đã triển khai ngày 05/12/2026 cho RR, PO và kiểm hàng; màn hình tồn kho thuộc module khác, chưa đổi. **QĐ-09 (chốt ngày 04/12/2026) chưa triển khai**.

## 1. Nhận xét của hội đồng liên quan đến luồng này

| Nhận xét | Quyết định xử lý |
| --- | --- |
| Mã lô phải chọn từ danh sách có sẵn trước khi hàng về, không gắn với đợt giao thực tế | QĐ-01, QĐ-03 |
| Phiếu nhập sai phải hủy toàn bộ để làm lại, không cho sửa | QĐ-05, QĐ-06, QĐ-07, QĐ-08, QĐ-09 |
| Đơn vị tính lẫn lộn giữa Thùng và Viên giữa PO, kiểm hàng và hiển thị | QĐ-02 |
| Không quản lý sức chứa bãi khi nhập | Đang thiết kế lại (mục 3) |
| Không có quy tắc FIFO / gợi ý vị trí | Đang thiết kế lại (mục 3) |
| Lưu vết người duyệt để lịch sử chứng từ không sai khi đổi nhân sự | Đã có `ApprovalHistory.authoritySnapshot`. QĐ-05 giữ nguyên lịch sử duyệt khi RR bị yêu cầu sửa |

## 2. Các quyết định đã chốt

### QĐ-01. Chọn hoặc tạo lô bằng modal khi kiểm hàng

Áp dụng cho bước kiểm hàng. Mã quy tắc: BR-KH-20.

1. Nhấn chọn lô trên dòng kiểm thì mở modal có ô **"Số lô in trên thùng"**. Nhân viên chép đúng số lô (mã shade) in trên nhãn thùng, không tự đặt tên.
2. Khi nhập, hệ thống tìm lô theo **sản phẩm của dòng + số lô**, sau khi bỏ khoảng trắng thừa và không phân biệt hoa thường. Cặp này khớp unique index `(productId, manufacturerLot)` của `ProductBatch`.
3. **Lô đã tồn tại:** modal hiện tông màu, cỡ gạch và số viên/thùng của lô để nhân viên so với nhãn thùng. Không tự chọn khi nhân viên chưa xác nhận.
4. **Lô chưa tồn tại:** các trường thông tin lô hiện ngay bên dưới. **Tông màu và cỡ gạch là bắt buộc**, vì đây là hai thông tin quyết định gạch có lệch màu, lệch kích thước hay không.
5. Nhấn Lưu thì hệ thống tạo lô mới và chọn lô đó cho dòng đang kiểm.

Cách hiểu "lô gắn với đợt giao": **lô** là số lô của nhà máy. Hai đợt giao cùng số lô là gạch cùng màu và dùng chung một lô. **Đợt nhập** là dòng hàng trong hồ sơ hàng đến và phiếu nhập (ARR/GR), mang ngày nhận và PO. Từ một lô truy được các đợt nhập của nó qua các chứng từ này.

### QĐ-02. Hiển thị số lượng theo "thùng + viên lẻ"

Mã quy tắc: BR-CM-08.

- Mọi màn hình trong luồng (RR, PO, kiểm hàng, phiếu nhập, tồn kho) hiển thị số lượng theo dạng **"X thùng + Y viên"**. Phần viên chỉ hiện khi thùng bị lẻ.
- Quy đổi dùng **số viên/thùng của lô**, vì mỗi lô có thể có quy cách khác nhau.
- **Không** hiển thị m².
- Dùng chung một hàm định dạng cho mọi màn hình.
- **Triển khai 05/12/2026.** Số viên/thùng lấy theo thứ tự: lô của dòng (chỉ RR còn giữ lô), `packagingSnapshot` của dòng, rồi `fallbackPiecesPerCarton` do server trả. `fallbackPiecesPerCarton` là số viên/thùng của lô mới nhất (theo `createdAt`) còn tồn dương trong kho của chứng từ; không có thì lấy lô mới nhất của sản phẩm (người dùng chốt 03/12/2026). Không có số viên/thùng thì hiện theo đơn vị gốc. Hàm định dạng chung ở FE là `formatCartons`. Ô gợi ý quy đổi khi nhập lượng RR và tổng kiểm hàng hiện thêm tổng viên, ví dụ "2 Thùng + 2 Viên = 10 Viên". Cột "Thực nhận / Còn nhận" trên phiếu kiểm (desktop và thẻ mobile) cũng dùng `formatCartons` theo quy cách của dòng PO (`packagingSnapshot`, rồi `fallbackPiecesPerCarton` do inspection-context trả). Màn hình tồn kho (`warehouse-stock`) thuộc module của đồng đội, chưa đổi. Chênh lệch so với PO trên phiếu kiểm (`describeVariance`) chưa được màn hình nào dùng, chưa đổi.

### QĐ-03. Lô chọn ở RR là tùy chọn và chỉ nằm trên RR

Mã quy tắc: mục 10 của tài liệu quy tắc.

- Chọn lô ở RR **không bắt buộc**. Trường hợp thực tế: khách mua bổ sung cho công trình và cần đúng lô cũ để không lệch màu.
- Nếu có chọn lô thì nhà cung cấp giao đúng lô đó. Nếu không thì tùy thỏa thuận ngoài hệ thống.
- **Sửa ngày 03/12/2026 (người dùng):** lô **không** mang sang PO. Không có "lô yêu cầu" và không so lô nhận với lô đã chọn ở RR khi kiểm hàng. Quyết định này thay phần "mang sang PO" chốt ngày 02/12/2026.
- Dòng PO luôn không có `lotId`. Quy cách thùng của dòng vẫn giữ theo `packagingSnapshot`. PO lập trước đó còn `lotId` thì giữ nguyên.

### QĐ-04. PO là bản ghi nội bộ của thỏa thuận đã chốt với nhà cung cấp

Mã quy tắc: BR-PO-18. Code hiện tại đã khớp, không cần sửa.

- Kế toán chốt số lượng, đơn giá và ngày giao với nhà cung cấp **ngoài hệ thống**, sau đó mới lập PO và nhập đúng số đã chốt.
- PO không gửi và không in cho nhà cung cấp. Không có bước nhà cung cấp xác nhận.
- "Phát hành" PO (`DRAFT → OPEN`) nghĩa là chốt nội bộ để kho bắt đầu nhận hàng.

### QĐ-05. Duyệt RR tách "Yêu cầu sửa" và "Từ chối"

Mã quy tắc: BR-RR-13.

| Quyết định | Ý nghĩa | Kết quả |
| --- | --- | --- |
| Duyệt | Đồng ý mua | RR `APPROVED` |
| Yêu cầu sửa | Đề nghị hợp lý nhưng cần chỉnh (số lượng, sản phẩm, lý do) | RR trở lại cho người lập sửa và gửi duyệt lại. Giữ nguyên mã RR |
| Từ chối | Đề nghị không hợp lý | RR `REJECTED`, là trạng thái cuối, không sửa |

Mỗi quyết định, kể cả "Yêu cầu sửa", ghi một bản `ApprovalHistory` kèm lý do. Người lập xem được lý do của lần xét trước khi sửa.

### QĐ-06. Người lập được sửa RR đang chờ duyệt

Mã quy tắc: BR-RR-14.

- Người lập được sửa RR `SUBMITTED` khi chưa có quyết định, không phải hủy RR rồi lập lại.
- Sửa xong, hệ thống đánh giá lại nguồn nhu cầu và lưu thêm một bản chụp `submissions`. RR được tăng version.
- Người duyệt đang mở bản cũ sẽ bị từ chối do lệch `expectedVersion` và phải tải lại.

### QĐ-07. Đưa PO đã phát hành về nháp khi chưa có hàng đến

Mã quy tắc: BR-PO-19.

- Lệnh **"Đưa PO về nháp"** (`OPEN → DRAFT`) chỉ dùng khi PO **chưa có hàng đến, phiếu kiểm hay phiếu nhập nào chưa bị hủy**, chưa chốt thiếu và RR nguồn còn `APPROVED`. Lệnh bắt buộc có lý do và ghi nhật ký.
- Sau khi về nháp, Kế toán sửa và phát hành lại bằng chức năng sửa và phát hành PO đang có.
- Mốc "chưa có hàng đến" trùng với điều kiện hủy PO (BR-PO-17), vì khi hàng đã về thì PO là căn cứ đối chiếu với nhà cung cấp.

Khi PO đã nhận một phần thì **không sửa PO**:

| Tình huống | Cách xử lý |
| --- | --- |
| Nhà cung cấp giao thiếu hoặc ngừng giao phần còn lại | Chốt thiếu (BR-PO-14) |
| Cần mua thêm | Lập PO mới từ phần RR còn lại, trong lượng đã duyệt |
| Giá thay đổi sau khi nhập kho | Không sửa. Giá đã gắn với phiếu nhập đã ghi tồn |

### QĐ-08. Mở lại phiếu kiểm đã xác nhận khi phiếu nhập còn nháp

Mã quy tắc: BR-KH-21.

- Điều kiện: GR và phiếu giữ hộ (CRCV) sinh từ phiếu kiểm **đều còn `DRAFT` hoặc đã `CANCELLED`**, PO còn `OPEN`/`PARTIAL`. Phiếu trả nhà cung cấp chỉ lập từ phiếu đã ghi tồn nên không cần kiểm riêng.
- Lệnh **"Mở lại phiếu kiểm"** chạy trong một transaction: hủy GR nháp và CRCV nháp (ghi lý do), đưa phiếu kiểm và hồ sơ hàng đến về `DRAFT`. **Giữ nguyên mã phiếu kiểm.**
- Nhân viên sửa và xác nhận lại bằng luồng hiện có. Lần xác nhận sinh GR mới với mã mới. GR nháp cũ vẫn còn trong lịch sử ở trạng thái `CANCELLED`.
- GR đã ghi tồn thì vẫn phải **đảo phiếu** (mục 8 tài liệu quy tắc).
- Bổ sung ngày 03/12/2026: "Sửa kết quả kiểm" (BR-KH-17) chỉ còn dùng khi GR/CRCV đã ghi tồn rồi đảo.

### QĐ-09. Phiếu nhập đã đảo chỉ ghi lại bằng "Sửa kết quả kiểm"

Chốt ngày 04/12/2026. Mã quy tắc: BR-KH-22, BR-KH-23. **Chưa triển khai.**

Vấn đề: sau khi đảo GR đã ghi tồn, cùng một lần giao có thể được ghi lại bằng hai cách: lập đợt kiểm mới từ PO, hoặc sửa kết quả kiểm trên phiếu cũ. Hệ thống không phân biệt được đợt kiểm mới là ghi lại lần giao cũ hay là lần giao mới, nên nếu làm cả hai thì một lần giao bị ghi hai lần (giao 4 viên thành đã nhận 8). Đảo GR rồi kiểm lại từ PO trong khi phiếu giữ hộ cũ vẫn `POSTED` thì hàng lỗi bị giữ hộ hai lần.

Cách sửa phiếu kiểm đã xác nhận, mỗi tình huống chỉ một cách:

| Phiếu nhập sinh từ phiếu kiểm | Cách sửa |
| --- | --- |
| Còn nháp | Mở lại phiếu kiểm (QĐ-08) |
| Đã ghi tồn | Đảo phiếu, rồi sửa kết quả kiểm trên phiếu cũ |

- Lập đợt kiểm mới từ PO bị chặn khi PO còn phiếu kiểm "Cần kiểm lại" (có phiếu nhập hoặc phiếu giữ hộ đã đảo, chưa có bản thay thế). Lần giao không có thật thì sửa kết quả kiểm với các dòng từ chối (`REJECT`). Lần giao mới thật trên cùng PO phải chờ phiếu cũ được xử lý xong.
- Phiếu kiểm vẫn ở `CONFIRMED`, không thêm trạng thái. Màn hình hiện một nhãn xử lý suy ra từ GR và phiếu giữ hộ sinh trực tiếp từ phiếu kiểm: **Đã thay bằng …**, **Cần kiểm lại**, **Cần mở lại**, **Chờ ghi tồn**, **Hoàn tất**. Thứ tự và điều kiện ở BR-KH-22.
- GR còn nháp tính là "Chờ ghi tồn", không phải "Hoàn tất", vì hàng chưa vào kho và phiếu kiểm vẫn mở lại được.
- GR nhận sở hữu từ hàng giữ hộ và phiếu trả giữ hộ không làm đổi nhãn. Luồng nhập lại hàng tạm giữ không nằm trong quyết định này.
- Chấp nhận: sửa phiếu cũ xong rồi lại lập đợt kiểm mới cho cùng lần giao đó thì hệ thống không phát hiện.
- Chưa chốt: lọc danh sách phiếu kiểm theo nhãn.

## 3. Đang thiết kế lại, chưa chốt

| Nội dung | Ghi chú |
| --- | --- |
| Bãi tiếp nhận | Cửa hàng nhỏ dùng một bãi, gạch xếp chồng, không chia ô. Cách quản lý sức chứa chưa chốt. `verifyCapacity` hiện yêu cầu vị trí có kích thước, cần sửa cùng lúc |
| FIFO và gợi ý vị trí | Phía luồng nhập hàng cần lưu đủ ngày nhập theo từng lô |

## 4. Điểm mở đã chốt ngày 03/12/2026

| Nội dung | Ghi chú |
| --- | --- |
| Trạng thái của RR bị yêu cầu sửa | Về `DRAFT`, không thêm trạng thái mới |
| Lô thừa khi bỏ phiếu kiểm | Giữ lại, không xử lý: đây là lô thật của nhà máy và dùng lại được |
| Lô nhận khác lô chọn ở RR | Không so sánh: bỏ "lô yêu cầu" (xem QĐ-03) |
| Quy cách khi chưa có lô | Dùng `packagingSnapshot` của dòng; nếu không có thì số viên/thùng của lô mới nhất đang được sử dụng của sản phẩm |
