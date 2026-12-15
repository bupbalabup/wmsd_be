# Quy đổi đơn vị theo sản phẩm và lô

Từ 13/12/2026, các mã hợp lệ là `Hộp`, `Viên` và `Mét vuông`. Trường `uomId` giữ tên cũ, giá trị là mã chuỗi. Đơn vị đóng gói chỉ nhận `Hộp`. Khi đơn vị gốc là Hộp, lô phải có `piecesPerCarton = 1` vì trường này biểu diễn số đơn vị gốc mỗi hộp.

Khi chưa chọn lô, danh sách và API lập dòng bỏ qua quy đổi từ lô không tồn tại, chưa xác minh, khác sản phẩm hoặc sai hệ số hộp. Khi chọn lô, hệ số hộp phải khớp quy cách. Khi đếm kiểm kê, máy chủ đối chiếu hệ số hiện hành của sản phẩm và lô, từng phép nhân và tổng. Không dùng đơn vị diện tích quy đổi để đếm sản phẩm bắt buộc nguyên đơn vị gốc.

Quyết định ngày 09/11/2026 bổ sung model `Conversion`. Cấu hình cấp sản phẩm dùng cho số lượng dự kiến khi chưa chọn lô (đơn vị hộp của RR và PO đổi từ 30/11/2026, xem dưới). Nếu đã chọn lô, dùng hệ số có hiệu lực của lô trước.

Theo yêu cầu ngày 29/11/2026, `resolveConversion` tra hệ số theo cả hai chiều, nên người dùng không phải khai báo riêng quy đổi hộp cấp sản phẩm sau khi đã tạo lô:

- **Đã chọn lô:** dùng hệ số của lô. Nếu lô chưa có, dùng hệ số cấp sản phẩm, áp dụng cho mọi đơn vị kể cả hộp. Với đơn vị hộp, hệ số cấp sản phẩm phải bằng `piecesPerCarton` của lô; khác thì API trả 400 *“Quy đổi hộp đã lưu (x) khác quy cách lô L (y)”*, vì hộp nguyên của lô luôn chứa đúng số viên đã xác minh.
- **Chưa chọn lô, đơn vị hộp của RR và PO** (quyết định người dùng 30/11/2026, thay thứ tự 29/11 cho phạm vi này): dùng quy đổi hộp cấp lô có `validFrom` đã đến hiệu lực mới nhất trong các lô của sản phẩm (khi trùng `validFrom`, dùng `_id` giảm dần). Nếu không có quy đổi cấp lô đã hiệu lực, dùng hệ số cấp sản phẩm. Dòng vẫn để trống `lotId`.
- **Chưa chọn lô, đơn vị khác và các module khác:** dùng hệ số cấp sản phẩm. Nếu chưa có, dùng hệ số của lô có `validFrom` hiệu lực mới nhất.
- `GET /api/replenishments/options` chọn hệ số theo đúng hai quy tắc chưa chọn lô ở trên (hộp: lô trước; đơn vị khác: cấp sản phẩm trước), nên form RR và PO hiện đúng hệ số BE sẽ lưu. **Hộp** xuất hiện ngay khi sản phẩm có lô đầu tiên.
- **Quy cách lưu trên dòng hộp RR/PO** (`packagingSnapshot`): đã chọn lô thì lấy số viên/hộp và ba kích thước ngoài của lô đó; chưa chọn lô mà hệ số đến từ lô thì lấy của chính lô cung cấp hệ số; hệ số cấp sản phẩm thì chỉ lưu `packageUnit (mã trong danh mục)` và `baseUnitsPerPackage`, không có kích thước. PO giữ đơn vị RR thì kế thừa hệ số và quy cách RR. PO đổi sang đơn vị hộp thì tra theo quy tắc này lúc lập và giữ nguyên khi sửa nháp mà không đổi đơn vị. Dòng đã lưu chỉ tính lại khi đổi sản phẩm, lô hoặc đơn vị; dòng lưu trước thay đổi này không được bổ sung quy cách.
- Các danh mục khác trả toàn bộ hệ số cấp sản phẩm và cấp lô cho frontend tự chọn (xuất kho, bán hàng, chuyển kho, di chuyển vị trí, kiểm kê). Thay đổi này chưa áp dụng cho các danh mục đó.

`GET /api/products/:id` trả `currentConversions` theo một phạm vi đơn nhất. Endpoint không nhận query parameters. Gửi `batchId` trả 400.

- API chọn lô `VERIFIED` được tạo gần nhất theo `createdAt` giảm dần và dùng `_id` giảm dần khi trùng thời điểm. Nếu sản phẩm chưa có lô đã xác minh hoặc lô được chọn chưa có hệ số hiệu lực cho UOM đang hoạt động, API trả cấu hình mặc định cấp sản phẩm với `productBatchId: null`.
- Trong phạm vi được trả về, mỗi UOM đang hoạt động có tối đa một hệ số theo `validFrom` mới nhất đã đến hiệu lực. Mỗi kết quả thuộc cùng một phạm vi. Nếu phạm vi cuối cùng chưa có hệ số hiện hành, API trả mảng rỗng.

Trang chi tiết sản phẩm mặc định mở tab **Quy cách đóng gói & Quy đổi**, hiển thị hệ số hiện hành từ `currentConversions`. Tab **Lịch sử quy đổi** đọc danh sách phiên bản từ endpoint riêng bên dưới.

- `GET /api/products/:id/conversions` cần `product:read`. Query hỗ trợ `page`, `limit`, `uomId`, `productBatchId`. Dùng `productBatchId=null` để lọc riêng cấp sản phẩm. `isCurrent` xác định phiên bản hiệu lực mới nhất trong từng bộ khóa.
- `POST /api/products/:id/conversions` cần `product:update`. Body yêu cầu `uomId` (mã đơn vị: `Hộp`, `Viên` hoặc `Mét vuông`; từ 13/12/2026 không còn là ObjectId), `basePerUnit` dạng chuỗi decimal và `validFrom` dạng ISO có múi giờ hoặc ngày YYYY-MM-DD theo UTC. `verificationReference` và `productBatchId` là tùy chọn. Tạo phiên bản mới phải có mốc lớn hơn mốc mới nhất, kể cả phiên bản tương lai. Xung đột trả 409. `POST /api/products` tiếp tục nhận mảng `conversions` cấp sản phẩm.
- Cả hai API chấp nhận bỏ qua `verificationReference`, gửi `null` hoặc gửi chuỗi trắng. Backend lưu nội dung đã cắt khoảng trắng đầu/cuối nếu có, tối đa 500 ký tự. Khi để trống, backend lưu **Quy cách gắn theo lô** nếu có `productBatchId`, **Cập nhật quy cách thủ công** nếu đã có phiên bản cấp sản phẩm cho UOM đó, hoặc **Khai báo khi tạo sản phẩm** nếu đây là phiên bản cấp sản phẩm đầu tiên cho UOM đó. Model yêu cầu trường này khi lưu. Quy đổi hộp đồng bộ tự động khi xác minh lô vẫn ghi căn cứ từ lô.
- Bản ghi trả `id` của Conversion, `productId`, `productBatchId`, `version`, `uom`, `basePerUnit`, `validFrom`, `verificationReference`, `createdBy`, `isCurrent`. `productVersion` giữ giá trị tương thích 1.
- Lịch sử quy đổi giữ bản ghi và trả `uom: null` khi tham chiếu đơn vị tính không còn khớp danh mục. Các bản ghi này vẫn được tính trong phân trang và chỉ hiển thị ở tab lịch sử. Giao diện ghi “Không tìm thấy đơn vị tính” ở cột đơn vị.
- UOM của cấu hình mới phải đang hoạt động. Quy đổi hộp của lô đã xác minh phải khớp `piecesPerCarton` và có hiệu lực ngay hoặc trong quá khứ. Khi tạo, xác minh hoặc sửa số viên/hộp của lô chưa được sử dụng, BE đồng bộ hệ số hộp cho các UOM đã đánh dấu `isCarton`.

Dòng chứng từ giữ `lotId`, `enteredQty`, `enteredUnit`, `baseUnitSnapshot`, `baseUnitsPerUnit`, `qtyBase` và snapshot đóng gói hiện có. Khi sản phẩm, lô và mã đơn vị khớp dòng đã lưu, RR và phiếu kiểm giữ hệ số và quy cách của chính dòng đó. Nếu payload sửa phiếu kiểm bỏ `enteredUnit`, BE dùng mã của dòng kiểm trước, rồi mới dùng đơn vị gốc hiện tại. Phiếu kiểm giữ liên kết với dòng hàng đến và chuyển quy đổi đã xác nhận xuống phiếu nhập. PO giữ quy đổi của dòng PO nháp khi giữ mã đơn vị, hoặc dùng quy đổi của RR khi lấy đơn vị từ RR đã duyệt. Giới hạn PO và phần còn lại tính theo `qtyBase`.

RR và PO nhận diện dòng hộp theo `enteredUnit`. Mã thuộc danh mục `isCarton` được nhận diện kể cả khi ngừng hoạt động. Với mã khác, dòng có mã nhập trùng đơn vị gốc là dòng đơn vị gốc. Mã cũ còn lại chỉ được nhận diện là hộp nếu trùng `packagingSnapshot.packageUnit` và hai hệ số dương, bằng nhau. Dòng hộp phải nhập số nguyên. BR-08 chỉ cho phép làm tròn khi có dòng hộp nguyên đủ điều kiện. Ví dụ gạch 500 × 500 mm, 4 viên/hộp cũng có hệ số 4 viên/m². Dòng `M2` với 1,25 m² vẫn quy đổi thành 5 viên.

Khi tạo dòng hoặc đổi sản phẩm, lô hay mã, BE tra danh mục và lấy quy đổi hiện hành. Khi kiểm PO đang mở nhận, có thể dùng mã đã ngừng hoạt động nếu chính dòng PO dùng mã đó, mã là đơn vị gốc hoặc hộp và quy đổi của lô thực nhận hợp lệ. Mã thiếu hoặc đã ngừng hoạt động ngoài ngoại lệ nhận lỗi danh mục. Dòng kiểm giữ quy đổi chỉ được tính là đếm theo đơn vị gốc nếu mã khớp `baseUnitSnapshot` và nằm ngoài tập mã hộp. Các dòng kiểm còn lại phải có số hộp nguyên, kể cả khi bao bì đã mở. Hàng lẻ phải dùng đơn vị gốc dùng để đếm hàng rời.

Từ 06/12/2026 (plan "Đơn vị tính lấy từ danh mục", Phần 2), `packageUnit` của snapshot do backend tạo là **mã** đơn vị hộp trong danh sách cố định `src/shared/utils/units.js`, không còn chữ "Thùng" gõ cứng. Hàm `cartonUnitCode` (`src/shared/utils/conversions.js`) chọn mã theo thứ tự: đơn vị nhập là đơn vị thùng thì lấy chính nó; không thì đơn vị `isCarton` trong quy đổi của lô (`productBatchId` của lô); không có thì quy đổi `isCarton` cấp sản phẩm; không có thì đơn vị `isCarton` đang hoạt động đầu tiên; không có nữa thì báo "Chưa cấu hình đơn vị thùng". Quy tắc này dùng cho RR, PO, kiểm hàng, nhận hàng (`receiveStock`), tồn đầu kỳ và trả hàng trực tiếp. FE hiện `name` của mã đó. API tiếp tục đọc giá trị được lưu trên snapshot cũ (ví dụ "Thùng"). Danh mục từ `GET /api/products/options` cung cấp `isCarton` để frontend kiểm hệ số nguyên cho sản phẩm tính theo đơn vị nguyên.

## Hệ số hiển thị Hộp cho Báo cáo và Tra cứu tồn

`productCartonFactors(productIds, session)` trong `src/shared/utils/conversions.js` trả `Map` theo ID chuỗi của sản phẩm. Mỗi giá trị có `displayUnit` là mã UOM được đánh dấu `isCarton` và `displayFactor` là số đơn vị gốc trên mỗi hộp dưới dạng chuỗi thập phân. Hàm đọc bản quy đổi cấp sản phẩm (`productBatchId: null`) với `validFrom` đã có hiệu lực mới nhất, dùng `_id` giảm dần nếu trùng mốc hiệu lực. Sản phẩm thiếu bản quy đổi phù hợp vắng mặt trong `Map` và hiển thị theo đơn vị gốc khi các route dùng hàm này ở Phase 5 và 7.

## Đơn vị diện tích (M2) — cập nhật 14/11/2026

Quyết định ngày 14/11/2026 (yêu cầu của người dùng, không có cấu hình hệ thống mới).

- `areaMm2` là diện tích mm² của một đơn vị trong danh sách cố định `src/shared/utils/units.js`; chỉ `Mét vuông` có giá trị (`1000000`). Không còn collection hay API quản lý đơn vị (12/12/2026); `conversions.uomId` lưu mã đơn vị (13/12/2026).
- Hệ số tự sinh: `areaMm2 / (lengthMm × widthMm)`, làm tròn 12 chữ số thập phân `ROUND_HALF_UP`, lưu ở `basePerUnit` cấp sản phẩm (`productBatchId = null`) với `verificationReference = "Tự tính từ kích thước sản phẩm"`. Không đảo chiều hệ số. Sản phẩm thiếu kích thước, hoặc có đơn vị gốc là hộp hay đơn vị diện tích, không được sinh.
- `createProduct` sinh quy đổi cho mọi UOM có `areaMm2` đang hoạt động mà input chưa khai báo và trả chúng trong `conversions`. `updateProduct` đổi `lengthMm`/`widthMm` thì thêm phiên bản mới, nhưng chỉ khi phiên bản mới nhất vẫn là bản tự sinh; quy đổi nhập tay không bị ghi đè. Ví dụ 600×600 → `2.777777777778`.
- Với đơn vị có `areaMm2` khác đơn vị gốc và sản phẩm có `wholeBaseUnits`, `toBaseQuantity` tính `qtyBase = ceil(round(enteredQty × factor, 6))`. Ví dụ 20 m² gạch 600×600 ra 56 viên.
- Khi lưu qua `makeItem` hoặc ghi nháp PO, `normalizedEnteredQty` tính lại `enteredQty = round(qtyBase ÷ factor, 6)` và kiểm tra `toBaseQuantity` vẫn ra đúng `qtyBase`. Ví dụ 56 viên được lưu cùng 20,16 m². Nếu quy đổi ngược sai, API trả lỗi xác thực. Cách xử lý số lượng theo hộp của RR và PO được mô tả trong [hợp đồng mua và nhập](NATIVE_MODEL_RUNTIME.md#mua-và-nhập).
- `GET /api/replenishments/options` trả `areaMm2` trong `units[]` và `wholeBaseUnits` trên sản phẩm. Chi tiết RR trả `productWholeBaseUnits` và `enteredUomAreaMm2` trên từng dòng để FE quy đổi theo hệ số đã lưu. `currentConversions` được sắp xếp ổn định theo `uomId`.

### Dòng PO theo đơn vị diện tích — cập nhật 14/11/2026

- Mỗi dòng RR có tối đa một dòng PO (quyết định của người dùng ngày 14/11/2026; tách theo lô làm khi kiểm hàng và nhập kho). Dòng PO tính `qtyBase` bằng `toBaseQuantity` như `makeItem`, giữ `enteredQty` người dùng nhập và không được vượt `approvedQtyBase`. Ví dụ RR duyệt 278 viên (cỡ 600×600): 100,08 m² → 278 viên được chấp nhận; 100,09 m² → 279 viên bị từ chối.
- FE modal tạo PO tính "còn được đặt" của dòng diện tích với 6 chữ số (100,08) để khớp BE; modal sửa PO đã dùng 6 chữ số.
- `document-item.schema.js` chấp nhận `qtyBase` bằng `enteredQty × baseUnitsPerUnit` hoặc bằng `ceil(round(tích, 6))` là số nguyên. `copyItem` (luồng sao chép hạ nguồn) giữ `qtyBase` làm chuẩn khi dòng nguồn đã được làm tròn; nguồn không lệch vẫn phải quy đổi chính xác. Hai thay đổi này cần cho mọi chứng từ M2.

Xem [quy trình backfill](../09_phat_trien/CONVERSION_BACKFILL.md) trước khi triển khai BE trên cơ sở dữ liệu hiện có.
