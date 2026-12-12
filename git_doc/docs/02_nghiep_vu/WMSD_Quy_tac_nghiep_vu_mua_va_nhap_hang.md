# Quy tắc nghiệp vụ: luồng mua hàng và nhập hàng (BF-01)

Ngày lập 02/12/2026. Rà soát 12/12/2026 trên nhánh `minhtd` với BE `e3d6f70`, FE `cdb50f01` và các thay đổi cục bộ. Phạm vi gồm RR, PO, nhập theo PO và đảo phiếu nhập mua. **Đã bỏ giữ hộ nhà cung cấp khỏi luồng nhập mua.** Mục 7 chỉ lưu thông tin tra cứu chứng từ cũ, ngoài phạm vi nghiệm thu BF-01.

**Căn cứ kiểm thử.** Ưu tiên quyết định nghiệp vụ mới nhất đã chốt. Giữ mã BR để truy vết. Những điểm lệch và câu hỏi ở [mục 10](#10-điểm-cần-lưu-ý-và-chưa-chốt) cần được xem xét riêng trước khi dùng làm kết quả mong đợi.

Nguồn đối chiếu gồm [quyết định 02/12](WMSD_Quyet_dinh_mua_nhap_hang_2026-12-02.md), [D1–D27 ngày 07–08/12](../../../../PLAN_doi_luong_mua_nhap_hang_2026-12-07.md), [RR từ SO](../08_api/REPLENISHMENT_COVERAGE.md), [nhập vào khu tập kết](../08_api/GOODS_RECEIPTS.md), [đơn vị đếm PO ngày 10/12](../08_api/NATIVE_MODEL_RUNTIME.md) và [quy đổi, tính tiền, ví dụ](../../../../docs/rr-po-nhap-hang/quy-tac-nghiep-vu-va-quy-doi.md).

Mã quy tắc `BR-<nhóm>-<số>` dùng để tham chiếu từ test case và báo cáo. Nhóm: `RR`, `PO`, `KH` (kiểm hàng), `GR` (phiếu nhập mua), `GH` (giữ hộ), `DP` (đảo phiếu), `CM` (quy tắc chung).

## 1. Tổng quan

```text
RR (DRAFT → SUBMITTED → APPROVED) hoặc đặt độc lập không qua RR
  └─ PO (DRAFT → OPEN → PARTIAL → COMPLETED | CLOSED)        1 RR có thể có nhiều PO
       └─ Phiếu nhập kho INS + ARR (DRAFT)
            └─ Nhập kho → INS CONFIRMED, ARR RECORDED, GR POSTED và tồn STORE
Đảo phiếu (REV) áp dụng cho GR đã POSTED khi đủ điều kiện
```

| Vai trò | Quyền chính trong luồng |
| --- | --- |
| Nhân viên kho (`WAREHOUSE`) | Xem PO trong phạm vi kho. Không xem RR (D25): biết hàng sắp về qua PO. Lập, sửa, nhập kho và hủy phiếu nhập nháp. Đảo phiếu nhập mua khi đủ điều kiện |
| Nhân viên bán hàng (`SALES`) | Lập, sửa, gửi RR của mình, kể cả sửa RR đã duyệt chưa có PO (D2, D3) |
| Chủ cửa hàng (`OWNER`) | Duyệt, yêu cầu sửa, từ chối RR. Hủy RR đã duyệt. Lập và quản lý **PO độc lập** (`purchase_order:direct`), chỉ đọc PO từ RR (D16). Xem chứng từ mua và giá |
| Kế toán (`ACCOUNTANT`) | Lập, sửa, phát hành, thu hồi, hủy, hoãn ngày, chốt thiếu, mở lại PO từ RR và PO độc lập. Xem giá |

Bộ quyền gốc: [permissions.data.js](../../../src/seeds/data/permissions.data.js#L36). Mỗi chứng từ có trạng thái `workflowStatus`, phiên bản `version` và mã chứng từ cấp trong transaction (xem [DOCUMENT_IDENTITIES](../08_api/DOCUMENT_IDENTITIES.md)).

## 2. Quy tắc chung (CM)

| Mã | Quy tắc |
| --- | --- |
| BR-CM-01 | Các lệnh chứng từ qua [command](../../../src/shared/utils/document-command.js#L99) chạy trong giao dịch. Tạo dùng `creationKey`, lệnh trên chứng từ thường dùng `operationKey` và `expectedVersion`. Cùng người, loại lệnh và khóa, nếu cùng đích và nội dung thì sau khi kiểm lại quyền trả biên nhận cũ. Đổi nội dung với khóa cũ hoặc dùng phiên bản cũ cho lệnh mới đều bị chặn. Email có cơ chế riêng (BR-PO-22) |
| BR-CM-02 | Tạo, sửa và nhập phiếu theo PO cần `expectedPoVersion` và PO `OPEN` hoặc `PARTIAL`. Hủy GR nháp và đảo GR cũng kiểm phiên bản PO nhưng không đòi PO mở. Hủy INS nháp chỉ cần phiên bản INS, mã thao tác và lý do. [PO còn mở](../../../src/shared/utils/purchase-core.js#L79) · [Hủy](../../../src/shared/utils/purchase-core.js#L119) · [Đảo](../../../src/modules/stock-reversals/stock-reversal.service.js#L136) |
| BR-CM-03 | Nhân viên kho chỉ thao tác chứng từ thuộc kho được giao. Owner và Kế toán đọc PO và chứng từ nhận hàng ở mọi kho. RR theo BR-RR-01. Khi ghi vẫn kiểm phạm vi kho ([purchaseWarehouseFilter, findPurchase](../../../src/shared/utils/purchase-core.js#L32)) |
| BR-CM-04 | Số lượng nghiệp vụ dùng đơn vị gốc (`qtyBase`), dạng số thập phân chính xác. Sản phẩm `wholeBaseUnits` chỉ nhận số nguyên. Số hộp nhập trực tiếp trên RR, PO và phiếu nhập phải nguyên. Tiến độ quy từ viên lẻ có thể là phần hộp (mục 4.2) |
| BR-CM-05 | Chứng từ chỉ sửa khi `DRAFT`, với ngoại lệ RR theo BR-RR-06 và BR-RR-14. Chứng từ đã ghi không sửa tại chỗ. Muốn thay đổi phải đảo hoặc lập chứng từ thay thế |
| BR-CM-06 | Giá và thành tiền của PO, GR, chứng từ nhận hàng và bằng chứng loại giá chỉ trả cho người có `purchase_order:update` hoặc `purchase_order:direct` (mặc định `OWNER`, `ACCOUNTANT`). Người khác bị che ([canSeePrices](../../../src/shared/utils/purchase-permissions.js), [redactPrices](../../../src/modules/sales-orders/sales-read.service.js)). Form nhập theo PO không thu giá (D12). Khi đọc GR, người đủ quyền có thể xem giá trị tính từ lượng thực nhập và giá PO (BR-GR-11) |
| BR-CM-07 | Bằng chứng đính kèm (`evidenceIds`) phải thuộc đúng chứng từ đích, ở trạng thái `ATTACHED`, không trùng ([evidenceFor](../../../src/shared/utils/purchase-core.js#L63)) |
| BR-CM-08 | Hạn mức RR tính theo đơn vị gốc. Tiến độ PO hiển thị theo `quantityUnit` (mục 4.2). Sổ kho ghi lượng gốc theo lô thực nhận. Quy cách của dòng được ưu tiên. `fallbackPiecesPerCarton` chỉ hỗ trợ hiển thị khi thiếu quy cách, không thay đổi lượng đã ghi |
| BR-CM-09 | Danh mục cấp quyền cho năm vai trò cố định. Lệnh nghiệp vụ kiểm quyền và phạm vi chứng từ. `OWNER` và `ACCOUNTANT` có phạm vi đọc PO ở mọi kho. [Ma trận quyền](../09_phat_trien/PURCHASE_FLOW_PERMISSIONS.md#quyền-có-hiệu-lực) |

## 3. Yêu cầu bổ sung hàng (RR)

Trạng thái: `DRAFT` → `SUBMITTED` → `APPROVED` | `REJECTED`, hoặc về lại `DRAFT` khi bị yêu cầu sửa. Người lập lưu sửa RR `APPROVED` theo BR-RR-14 để chuyển về `SUBMITTED`. Nhánh phụ: `CANCELLED` (BR-RR-11), `CLOSED` (chỉ từ `APPROVED`). Code: [replenishment.commands.js](../../../src/modules/replenishments/replenishment.commands.js).

| Mã | Quy tắc |
| --- | --- |
| BR-RR-01 | Chỉ `SALES` lập, sửa và gửi RR do mình lập (D2). `OWNER`, `ACCOUNTANT` và `SALES` đọc RR theo [phạm vi](../../../src/modules/replenishments/replenishment.access.js#L25). Owner xem mọi kho, Kế toán xem kho được giao, Sales chỉ xem RR của chính mình tại kho được giao. `WAREHOUSE` theo dõi hàng sắp về qua PO (D25) |
| BR-RR-02 | Kho phải đang hoạt động và thuộc phạm vi người lập. Sau khi cấp mã RR không đổi kho. Muốn đổi thì hủy và lập RR mới |
| BR-RR-03 | Ngày cần hàng không được trước hôm nay theo giờ Việt Nam. Ngày đã lưu giữ nguyên thì không bị kiểm lại |
| BR-RR-04 | API tạo, sửa và gợi ý chỉ nhận nguồn dòng `MANUAL_OTHER` (D1, D22). Dòng khi tạo hoặc lưu lại có nguồn `MANUAL_OTHER` và `sources: []`. Chi tiết, bản chụp gửi duyệt và API đánh giá vẫn hỗ trợ nguồn dòng lịch sử còn lưu. Theo S23 ngày 09/12/2026, người tạo SO `SIMPLE` đang Nháp có thể lập RR với `header.salesOrderId` bất biến, cần quyền sửa SO, tạo RR và vào kho nhận. Mỗi SO có tối đa một RR `DRAFT`, `SUBMITTED`, `APPROVED` hoặc `CLOSED`. RR `CANCELLED` và `REJECTED` giữ liên kết lịch sử và cho phép lập RR thay thế |
| BR-RR-05 | Hệ thống đánh giá từng dòng (tồn khả dụng, RR đang xử lý, PO đang về). Dòng bị cảnh báo chỉ lưu hoặc gửi được khi người lập xác nhận nhu cầu độc lập và nhập lý do giải trình |
| BR-RR-06 | Người lập phải còn quyền `replenishment_request:update` và quyền vào kho để gửi RR `DRAFT` hoặc sửa RR `DRAFT`, `SUBMITTED`, `APPROVED` (BR-RR-14). Mọi PO còn hiệu lực, kể cả nháp, chặn sửa RR |
| BR-RR-07 | Khi gửi, hệ thống đánh giá lại nhu cầu và lưu bản chụp gửi duyệt (`submissions`). Khi gửi thẳng nháp lịch sử còn chứng từ nguồn, hệ thống kiểm phiên bản nguồn đã lưu. Sản phẩm phải còn hoạt động |
| BR-RR-08 | Duyệt cần quyền `replenishment_request:approve` (Owner), người duyệt **khác** người lập, RR đang `SUBMITTED`, có căn cứ quyết định |
| BR-RR-09 | Duyệt là duyệt toàn bộ phiếu: phải xét **mọi** dòng và lượng duyệt mỗi dòng bằng đúng lượng đề nghị (quyết định 03/12/2026, thay quy tắc duyệt giảm H01 cho quyết định mới). Lệch lượng thì từ chối lệnh, RR vẫn `SUBMITTED`; muốn đổi lượng dùng "Yêu cầu sửa". Quyết định duyệt giảm đã có giữ nguyên lượng, lý do và hạn mức PO |
| BR-RR-10 | Từ chối ghi lượng duyệt mọi dòng bằng 0. Mỗi quyết định ghi `ApprovalHistory`. RR lưu `latestDecisionId` cho cả ba kết quả. Chỉ khi duyệt mới đặt `approvedRevision` bằng phiên bản được xét |
| BR-RR-11 | Hủy RR cần lý do và chưa có PO liên kết. RR `DRAFT` hoặc `SUBMITTED` yêu cầu người lập có `replenishment_request:update`. RR `APPROVED` yêu cầu `replenishment_request:approve`. Gửi lại cùng mã thao tác kiểm theo trạng thái trước khi hủy |
| BR-RR-12 | Đóng RR chỉ từ `APPROVED`, cần lý do, và không còn PO nháp của RR. Người đóng có quyền duyệt RR, hoặc có cả quyền lập PO và quyền đọc RR. RR đóng thì không cấp hạn mức cho PO mới. PO đã phát hành vẫn nhận hàng bình thường |
| BR-RR-13 | **Tách "Yêu cầu sửa" và "Từ chối"** (quyết định 02/12/2026, 03/12/2026): người duyệt có ba lựa chọn. Duyệt → `APPROVED`. Yêu cầu sửa → `DRAFT` (không thêm trạng thái mới), giữ nguyên mã RR, không ghi lượng duyệt; người lập sửa và gửi duyệt lại. Từ chối → `REJECTED`, trạng thái cuối, không sửa. Mỗi quyết định đều có lý do và ghi `ApprovalHistory`. Lần gửi lại vẫn qua BR-RR-07 và BR-RR-08 |
| BR-RR-14 | Lưu RR `SUBMITTED` hoặc `APPROVED` sẽ đánh giá lại nhu cầu, thêm bản chụp `submissions`, tăng `version` và gửi duyệt lại ở trạng thái `SUBMITTED`. Khi sửa sau duyệt (D3, 08/12/2026), quyết định cũ hết hiệu lực, lịch sử duyệt được giữ và nhật ký ghi lần sửa. Người có quyền duyệt và người có quyền lập PO trong kho nhận thông báo. Lượt duyệt dựa trên bản cũ bị từ chối do lệch `expectedVersion`. Chỉ đổi khi bấm lưu: mở màn sửa rồi thoát thì RR vẫn `APPROVED`. Chi tiết RR trả `approvalEdits` (người sửa, thời điểm, version) đọc từ nhật ký; quyết định Duyệt không còn hiện hành hiện nhãn "Hết hiệu lực". **Không có lệnh hủy duyệt**: Owner muốn bỏ RR đã duyệt thì hủy RR (BR-RR-11), Sales lập RR mới (D3) |
| BR-RR-15 | RR mà người lập không còn `replenishment_request:update` (ví dụ RR cũ do Thủ kho lập) không ai sửa được. RR `APPROVED` vẫn lập PO được, hoặc Owner hủy. RR `DRAFT`/`SUBMITTED` của Thủ kho được script dọn dữ liệu hủy trước khi triển khai (D20) |
| BR-RR-16 | Danh sách tìm theo mã hoặc tên sản phẩm (`skuOrName`). Tab **Đã có đơn mua** lấy RR có PO chưa hủy. Một RR đặt một phần có thể xuất hiện ở cả hai tab. Tab **Lập đơn mua** lọc RR `APPROVED` còn ít nhất một dòng chưa đặt hết, tính cả PO nháp. Dòng còn hạn mức nhưng sản phẩm ngừng hoạt động hoặc bị thiếu được liệt kê trong `blockedRemainingLines`. Chỉ khi còn dòng có sản phẩm hoạt động thì `hasOrderableRemainingForPo` mới đúng. [Danh sách RR](../../../src/modules/replenishments/replenishment.service.js#L234) |
| BR-RR-17 | `INCOMING_PO` chỉ tính lượng còn nhận dương từ PO `OPEN` và `PARTIAL` trong kho đang xét, loại PO của chính RR khi có mã loại trừ. Dòng hộp quy về lượng gốc theo hệ số PO. Đây là lượng dự kiến, có thể khác lượng thực nhận. [Đánh giá](../../../src/modules/replenishments/replenishment.evaluation.js#L223) |

## 4. Đơn mua hàng (PO)

Trạng thái: `DRAFT` → `OPEN` → `COMPLETED` hoặc `CLOSED`, có thể qua `PARTIAL`. Nhánh phụ: `CANCELLED` (từ `DRAFT` hoặc `OPEN`). Code: [purchase-order.commands.js](../../../src/modules/purchase-orders/purchase-order.commands.js), [purchase-order.service.js](../../../src/modules/purchase-orders/purchase-order.service.js).

**Bối cảnh nghiệp vụ.** PO ghi nhận thỏa thuận với nhà cung cấp. Ngày 12/12/2026 đã chốt cho phép gửi email thủ công theo BR-PO-18 và BR-PO-22.

1. Với PO từ RR, RR được duyệt xác định mặt hàng và hạn mức được đặt. Với PO độc lập, Owner hoặc Kế toán chọn mặt hàng cần mua trực tiếp.
2. Người lập làm việc với nhà cung cấp ngoài hệ thống để chốt số lượng, đơn giá và ngày giao.
3. Người lập ghi thỏa thuận vào PO nháp. Người có quyền quản lý mở đơn để kho nhận hàng.

Phát hành (`DRAFT → OPEN`) chốt PO nội bộ để kho bắt đầu nhận hàng. Không cần NCC xác nhận trên hệ thống. Gửi email là thao tác riêng, không chuyển trạng thái PO.

### 4.1. Lập, sửa, phát hành

| Mã | Quy tắc |
| --- | --- |
| BR-PO-01 | Mỗi PO có một kho hoạt động và một NCC `ACTIVE`. Kế toán lập PO từ RR `APPROVED` (`purchase_order:create`/`update`). Owner và Kế toán lập PO độc lập (`purchase_order:direct`), **không có bước duyệt** (D5, D16) |
| BR-PO-02 | Dòng PO từ RR trỏ một dòng RR (`rrLineId`) và quyết định duyệt mới nhất (`approvalId`) của đúng bản duyệt (`approvedRevision`). Một PO dùng một RR và mỗi dòng RR xuất hiện tối đa một lần. Một RR có thể sinh nhiều PO, kể cả khác NCC. PO độc lập chọn theo `productId`, mỗi sản phẩm xuất hiện tối đa một lần |
| BR-PO-03 | Hạn mức mỗi dòng RR: tổng `qtyBase` trên mọi PO chưa hủy (kể cả nháp) không vượt lượng duyệt, trừ ngoại lệ làm tròn theo thùng. Khi vượt, tổng các dòng ngoài thùng phải nhỏ hơn lượng duyệt và phần vượt phải nhỏ hơn hệ số thùng của ít nhất một dòng đặt nguyên thùng. Dòng RR đã được lập đủ thì không thêm dòng PO mới. Dòng thêm hoặc tăng lượng dùng hệ số thùng của chính nó, không mượn thùng của PO khác. Công thức chi tiết: [mục 3.1 tài liệu quy đổi](../../../../docs/rr-po-nhap-hang/quy-tac-nghiep-vu-va-quy-doi.md#31-hạn-mức-đặt-theo-từng-dòng-rr) |
| BR-PO-04 | Lượng đặt phải lớn hơn 0 sau quy đổi, tối đa 6 chữ số thập phân. Thùng và sản phẩm đếm nguyên phải là số nguyên. Sản phẩm phải còn hoạt động |
| BR-PO-05 | Mỗi dòng có đơn vị tính giá (`priceUnit`), hệ số (`priceUnitsPerBase`) và `lineAmount = round6(đơn giá × qtyBase × hệ số)`. Tổng PO là tổng các `lineAmount`. Tiền tệ chỉ nhận `VND` |
| BR-PO-06 | Ngày dự kiến giao không được trước hôm nay, trừ khi giữ nguyên ngày đã lưu |
| BR-PO-07 | Chỉ sửa nội dung PO `DRAFT`. Giữ kho đã cấp mã, dạng PO, RR nguồn nếu có và sản phẩm hoặc dòng RR của mỗi ID dòng đã lưu. Dòng `DIRECT` luôn gửi đơn vị đặt. Dòng `RR` bỏ đơn vị khi sửa sẽ dùng đơn vị đã lưu |
| BR-PO-08 | Xác nhận đơn (`DRAFT → OPEN`; nút "Xác nhận", trước 08/12/2026 là "Mở đơn") kiểm PO có dòng, giá và hệ số hợp lệ, số đơn vị đóng gói nguyên, sản phẩm, NCC và kho còn hoạt động. PO từ RR kiểm thêm bản duyệt đang hiệu lực và hạn mức. PO độc lập kiểm mỗi sản phẩm xuất hiện một lần. Lệnh ghi `issuedAt` |
| BR-PO-09 | Các lệnh tạo, sửa, mở, thu hồi và hủy PO từ RR ghi lên RR trong giao dịch. Nếu tạo PO đồng thời với sửa RR, giao dịch gặp xung đột thử lại và kiểm trạng thái RR hoặc PO liên kết vừa được lưu. Lập hoặc sửa PO nháp từ RR không còn `APPROVED` báo "Đề nghị <mã RR> không ở trạng thái Duyệt"; dùng quyết định duyệt cũ sau khi RR được sửa và duyệt lại báo "Đề nghị đã được sửa. Hãy tải lại trang" |
| BR-PO-18 | Người lập chốt số lượng, đơn vị, giá và ngày dự kiến giao với NCC ngoài hệ thống trước khi lập PO. Quyết định 12/12/2026 thay phần cấm gửi PO ngày 02/12. Người quản lý có thể gửi thủ công bản dự thảo khi PO nháp, đơn chính thức khi đang mở hoặc bản đối chiếu khi đã nhận một phần. Gửi thư không đổi trạng thái PO và không yêu cầu NCC xác nhận trên hệ thống. |
| BR-PO-20 | **Quyền theo dạng PO** (D16): PO từ RR dùng `purchase_order:update`, PO độc lập dùng `purchase_order:direct`, cho mọi lệnh ghi (sửa, mở đơn, thu hồi, hủy, hoãn ngày, chốt thiếu, mở lại, gắn bằng chứng) và khi gửi lại cùng mã thao tác. PO được tính là từ RR khi có `replenishmentRequestId`, nguồn RR ở đầu phiếu hoặc liên kết RR ở dòng, nên PO từ RR đã hủy vẫn giữ dạng RR. Chi tiết và danh sách trả `sourceMode` (`RR`/`DIRECT`) và `canManage` (đủ quyền theo dạng và quyền vào kho) |
| BR-PO-21 | **PO độc lập**: mọi dòng cùng dạng `DIRECT`, mỗi sản phẩm tối đa một dòng (D24), còn ít nhất một dòng. Không kiểm hạn mức RR. Lượng thùng phải nguyên ngay khi lưu nháp. Sửa nháp giữ sản phẩm của mỗi ID dòng, không đổi dạng PO và không đổi kho đã cấp mã. Đơn vị đặt mặc định là đơn vị `isCarton` của sản phẩm, không có thì đơn vị gốc (D11). Đối soát không kiểm `RR_ALLOWANCE` cho PO độc lập |
| BR-PO-22 | Người có quyền quản lý đúng dạng PO tại kho có thể xem trước và chủ động gửi email cho NCC hoạt động có địa chỉ hợp lệ khi PO `DRAFT`, `OPEN` hoặc `PARTIAL`. Chặn gửi với PO `COMPLETED`, `CLOSED` hoặc `CANCELLED`. Nếu bản xem trước thay đổi thì phải tải lại. Tạo, xác nhận hoặc chỉ xem trước không tự gửi. [Dịch vụ email](../../../src/modules/purchase-orders/supplier-email.js#L57) · [Hợp đồng](../08_api/NOTIFICATIONS.md#email-đơn-mua-gửi-nhà-cung-cấp) |

**Payload lập và sửa PO.** Bỏ `lotId` khỏi từng phần tử `lines[]` khi gọi `POST /api/purchase-orders` hoặc `PUT /api/purchase-orders/:id`. API trả HTTP `400` nếu nhận trường này. Chọn lô trên dòng RR là tùy chọn. Lô không được mang sang PO dưới dạng `lotId`. Nếu chọn cùng đơn vị với RR, PO có thể kế thừa hệ số và `packagingSnapshot` từ RR. Khi sửa giữ nguyên đơn vị, ưu tiên hệ số trên dòng PO đã lưu. [QĐ-03](WMSD_Quyet_dinh_mua_nhap_hang_2026-12-02.md#qđ-03-lô-chọn-ở-rr-là-tùy-chọn-và-chỉ-nằm-trên-rr) · [Schema tạo và sửa PO](../../../src/modules/purchase-orders/purchase-order.validation.js)

### 4.2. Tiến độ nhận và trạng thái

**Đơn vị đếm theo dòng (quyết định 10/12).** Dòng đặt theo hộp đếm bằng hộp. Dòng còn lại đếm theo đơn vị gốc. Đọc `quantityUnit` và `countsCartons` trong `quantities[]` kể cả khi các trường mang tên `*QtyBase`. Lượng đặt và chốt thiếu lưu theo đơn vị gốc với hệ số PO. Với dòng đếm hộp, khi đọc tiến độ, chia hai lượng này cho hệ số PO. Lượng đã nhận và cam kết được cộng riêng theo từng quy cách lô rồi chia cho số viên/hộp của lô, thiếu hệ số lô thì dùng hệ số PO. [Cách đếm](../../../src/shared/utils/po-line-count.js#L44) · [Truy vấn](../../../src/modules/purchase-orders/purchase-order.service.js#L67)

Ví dụ PO đặt 10 hộp dự kiến 6 viên/hộp. Nhận 10 hộp thực tế 4 viên/hộp thì PO đủ 10 hộp, sổ lô tăng 40 viên. Nhận 11 hộp bị chặn dù chỉ có 44 viên. Không lấy 60 trừ 40 để kết luận còn thiếu 20 viên. Khi nhận viên lẻ, xem sai số ở mục 10.

Các chỉ tiêu dưới đây đều dùng đơn vị đếm của dòng.

| Chỉ tiêu | Cách tính |
| --- | --- |
| Đã nhập | Tổng dòng của GR `POSTED` tham chiếu dòng PO |
| Đã cam kết | Tổng dòng của GR `DRAFT` tham chiếu dòng PO |
| Đã chốt thiếu | `cancelledRemainderQtyBase` quy sang đơn vị đếm của dòng |
| Còn phải nhận | `đặt − đã nhập − đã chốt thiếu` |
| Còn được phép chốt nhận (`acceptanceHeadroom`) | `còn phải nhận − đã cam kết` |

| Mã | Quy tắc |
| --- | --- |
| BR-PO-10 | Trạng thái PO theo lượng đã ghi tồn. Tab **Hoàn thành** gộp `COMPLETED` và `CLOSED`. Danh sách hỗ trợ tìm theo mã hoặc tên sản phẩm. Còn lượng phải nhận và đã có ghi tồn: `PARTIAL`. Chưa có ghi tồn: `OPEN` |
| BR-PO-11 | Hết lượng phải nhận ở mọi dòng: `COMPLETED` nếu không có lượng chốt thiếu, `CLOSED` nếu có (ghi `closedAt`) |
| BR-PO-12 | Nháp nhập theo PO (INS) không giữ lượng PO. Khi kiểm hạn mức, BE vẫn trừ lượng đã cam kết trên GR nháp nếu dữ liệu cũ có phát sinh |

### 4.3. Vận hành PO đã phát hành

| Mã | Quy tắc |
| --- | --- |
| BR-PO-13 | **Hoãn ngày giao**: PO `OPEN` hoặc `PARTIAL`, ngày mới không trước hôm nay, bắt buộc có lý do, ghi vào nhật ký kiểm toán (giá trị trước và sau) |
| BR-PO-14 | **Chốt thiếu** áp dụng cho PO `OPEN` hoặc `PARTIAL` đã hết phiếu kiểm nhận nháp. Lượng chốt dương, tối đa 6 chữ số thập phân, gửi đúng `unit` của dòng PO (sai đơn vị trả 409) và tối đa bằng `còn phải nhận − đã cam kết`. Với sản phẩm yêu cầu đơn vị gốc nguyên, lượng chốt theo đơn vị gốc phải là số nguyên. Mỗi dòng xuất hiện một lần. Người có quyền quản lý chốt trong một bước, có lý do và có thể gắn bằng chứng. Quy đổi lượng chốt về đơn vị gốc theo hệ số PO trước khi cộng dồn vào `cancelledRemainderQtyBase`. Khi mọi dòng hết lượng phải nhận, PO chuyển `CLOSED`. Dòng đếm theo hộp có thể tạo lượng chốt lẻ theo viên, xem BF01-03. [Hợp đồng API](../08_api/NATIVE_MODEL_RUNTIME.md#đơn-vị-khi-chốt-thiếu-po) |
| BR-PO-15 | Chốt thiếu không hoàn tác bằng thao tác riêng. Phần chốt thiếu vẫn tính vào hạn mức RR (lượng đặt ban đầu được giữ) |
| BR-PO-16 | **Mở lại**: chỉ PO `CLOSED` còn lượng phải nhận dương, thường sau khi đảo GR (quyết định 23/11/2026). Chỉ phần lượng bị đảo nhận lại được, phần đã chốt thiếu vẫn đóng. Trạng thái về `OPEN` hoặc `PARTIAL` theo BR-PO-10 |
| BR-PO-17 | **Hủy**: chỉ PO `DRAFT` hoặc `OPEN`, chưa chốt thiếu dòng nào, chưa có hàng đến hay GR liên kết. Hiện cả chứng từ đã hủy cũng chặn hủy PO, khác điều kiện thu hồi ở BR-PO-19 (mục 10). Cần lý do. PO hủy gỡ liên kết `replenishmentRequestId` để giải phóng hạn mức RR, lịch sử vẫn nằm trong `sources[]` |
| BR-PO-19 | **Thu hồi đơn** (tên cũ "Đưa về nháp", D4; mã lệnh `RETURN_PURCHASE_ORDER_TO_DRAFT` giữ nguyên) đưa PO `OPEN` về `DRAFT` khi chưa chốt thiếu và mọi chứng từ nhận hàng đã hủy. PO từ RR còn cần RR nguồn `APPROVED`. Lệnh yêu cầu lý do, ghi nhật ký, xóa `issuedAt` và giữ mã PO. Sau khi sửa, mở lại theo BR-PO-08. Với PO đã nhận một phần, giao thiếu dùng chốt thiếu, mua thêm lập PO mới |

## 5. Phiếu nhập kho theo PO (KH)

Lưu nháp tạo đồng thời hồ sơ hàng đến `ARR` và phiếu nhập `INS`. Lệnh Nhập kho ghi tồn cùng lúc với xác nhận bộ hồ sơ. Xem [payload, quyền và kết quả](../08_api/GOODS_RECEIPTS.md#phiếu-nhập-kho-theo-po).

| Mã | Quy tắc |
| --- | --- |
| BR-KH-01 | Chỉ lập và sửa phiếu khi PO `OPEN` hoặc `PARTIAL` và đúng phiên bản. Tạo, sửa và Nhập kho khóa dòng PO để tuần tự hóa việc ghi trên cùng PO. |
| BR-KH-02 | Tạo cần `goods_receipt_inspection:create`. Sửa và hủy cần `goods_receipt_inspection:update`. Nhập kho cần cả `goods_receipt_inspection:update` và `goods_receipt_inspection:post` trong kho. |
| BR-KH-03 | Thời điểm nhận nằm trong quá khứ hoặc hiện tại và từ ngày sản xuất lô trở đi theo lịch Việt Nam. |
| BR-KH-04 | Phiếu có từ 1 đến 100 dòng. Mỗi dòng dùng lô thực nhận đã xác minh đúng sản phẩm. PO đã phát hành vẫn cho nhập khi sản phẩm bị tắt sau đó. [Lưu dòng](../../../src/modules/goods-inspections/goods-inspection.service.js#L140) · [Ghi tồn](../../../src/shared/utils/stock.js#L867) Có thể tách cùng dòng PO theo lô hoặc đơn vị. |
| BR-KH-05 | Phiếu nhập không còn cột Chất lượng, Bao bì, Quyết định, Bãi tiếp nhận (D7). Các trường cũ nếu gửi vẫn qua kiểm tra định dạng, sau đó bị bỏ qua. BE ghi mọi dòng `GOOD` và `ACCEPT`. Chỉ nhập hàng đạt: từ chối hàng hỏng lúc giao và ghi chú trên dòng nếu cần. Lỗi phát hiện sau khi nhập đi đường biên bản lỗi rồi trả NCC (module khác). Phiếu nhập không sinh phiếu giữ hộ |
| BR-KH-07, BR-KH-08 | Nguyên hay lẻ xác định theo đơn vị nhập (D26). Đơn vị đóng gói `isCarton` ghi nguyên thùng (`SEALED`), phải là số nguyên và phù hợp quy cách lô. Đơn vị gốc ghi hàng lẻ (`LOOSE`) kể cả khi lượng đủ thùng; muốn có thùng nguyên và phần lẻ thì tách hai dòng. Khi lưu nháp, nếu đã có hệ số trong snapshot, BE kiểm chia hết ngay. Ghi tồn kiểm lại lô và quy cách thực tế. [Lưu nháp](../../../src/modules/goods-inspections/goods-inspection.service.js#L126) |
| BR-KH-09, BR-KH-13 | BE chọn vị trí `STAGING` (khu tập kết) hoạt động có mã nhỏ nhất trong kho PO lúc Nhập kho (09/12/2026, quyết định người dùng: hàng tốt chỉ nhập vào khu tập kết; trước đó dùng `RECEIVING`). Kho không có khu tập kết hoạt động thì lệnh bị từ chối. |
| BR-KH-10 | Sửa khi INS và ARR đều `DRAFT`, giữ nguồn của dòng đã lưu. |
| BR-KH-11 | Hủy nháp có lý do và hủy luôn ARR nháp. |
| BR-KH-12, BR-KH-14 | Nhập kho kiểm hai phiên bản INS và PO. Tổng nhận theo đơn vị đếm từng dòng PO không vượt `acceptanceHeadroomQtyBase` (mục 4.2). Lưu nháp không giữ hạn mức. [Kiểm tra lúc nhập](../../../src/modules/goods-inspections/goods-inspection.service.js#L286) |
| BR-KH-15, BR-KH-16 | Nhập kho đưa INS về `CONFIRMED`, ARR về `RECORDED`, GR về `POSTED` và ghi tồn trong một giao dịch. Lỗi ở bất kỳ bước nào giữ phiếu ở nháp. |
| BR-KH-20 | Chọn hoặc tạo lô theo số in trên hộp. Mã lô được chuẩn hóa chữ hoa và khoảng trắng. Lô `VERIFIED` bắt buộc có tông màu (`tone`). Đã bỏ cỡ gạch (`calibre`), kể cả khi đọc danh sách lô cũ cho form nhập. [Kiểm tra lô](../../../src/modules/lots/lot.validation.js#L13) · [Dữ liệu form](../../../src/modules/goods-inspections/goods-inspection.service.js#L378) |
| BR-KH-22 | Danh sách, chi tiết và lịch sử PO dùng trạng thái hiển thị `displayStatus` do BE tính (D21): `DRAFT` Nháp, `RECEIVED` Hoàn tất (có GR `POSTED`), `REVERSED` Đã đảo (mọi GR chưa hủy đã đảo), `CANCELLED` Đã hủy, `CONFIRMED` Sẵn sàng (dự phòng cho phiếu cũ có phiếu giữ hộ đã ghi). Nhãn theo `PLAN_chuan_hoa_trang_thai_2026-12-08.md` (S3, S4); trước 08/12/2026 là Đã nhập kho và Đã chốt. Kèm `receiptCode`, `receiptId` của GR làm số phiếu chính và đường dẫn sang trang GR để đảo. Tìm được phiếu theo mã GR. Bộ lọc trạng thái danh sách vẫn theo trạng thái lưu (`DRAFT`, `CONFIRMED`, `CANCELLED`). |
| BR-KH-23 | Số chứng từ giao là tùy chọn (D23). Chống ghi trùng chuyến (D19): so khớp sau khi bỏ khoảng trắng hai đầu, không phân biệt hoa thường, kiểm sau khi khóa PO. Trên cùng PO, số của phiếu còn hiệu lực bị chặn ở tạo, sửa và Nhập kho. Sau khi hủy hoặc đảo hết GR còn hiệu lực có thể dùng lại số trên phiếu mới. |

Các mã BR-KH-17, BR-KH-18, BR-KH-19 và BR-KH-21 mô tả việc mở lại hoặc sửa kết quả kiểm của quy trình trước 08/12/2026. Quy trình hiện hành nhập lại bằng một phiếu mới từ PO sau khi đảo GR (D9). API cũ `POST /goods-inspections/:id/confirm`, `/reopen`, `/corrections`, `GET /:id/correction-preflight` và `POST /goods-receipts/purchase/:id/destinations` đã bị gỡ (D18). `POST /goods-receipts/purchase/:id/post` và `/cancel` được giữ cho GR sinh từ quyết định giữ hộ.

**Dữ liệu cũ** (D17, D27): BE không còn hỗ trợ phiếu của quy trình kiểm hàng cũ. Script `src/migrations/purchase-flow-2026-12-07.js` (`--dry-run`, `--apply`, `--check`) phải chạy trên mỗi DB trước khi triển khai: hủy phiếu nháp có dòng không đạt, phiếu nháp của PO đã đóng, GR và phiếu giữ hộ nháp sinh từ phiếu kiểm, phiếu đã chốt chưa có tồn; chuẩn hóa nháp hợp lệ theo D26; giữ nguyên phiếu đã ảnh hưởng tồn. "Hủy" là chuyển `CANCELLED`, không xóa bản ghi. [Trình tự chạy](../09_phat_trien/PURCHASE_FLOW_PERMISSIONS.md#dọn-dữ-liệu-trước-khi-chuyển-luồng-nhập)

## 6. Phiếu nhập mua (GR)

Trạng thái: `DRAFT` → `POSTED` → `REVERSED`, hoặc `DRAFT` → `CANCELLED`. Code: [purchase-receipt.service.js](../../../src/modules/goods-receipts/purchase-receipt.service.js).

| Mã | Quy tắc |
| --- | --- |
| BR-GR-01 | Lệnh Nhập kho sinh GR và ghi tồn trong cùng một giao dịch. Thủ kho chỉ nhập hàng đạt, không tạo phiếu giữ hộ |
| BR-GR-02 | BE gán khu tập kết `STAGING` cho phiếu lập từ PO theo BR-KH-09 |
| BR-GR-03 | Chỉ áp dụng với GR nháp có sẵn ngoài luồng nhập trực tiếp. Hủy GR nháp cần lý do và `expectedPoVersion`. Hủy giải phóng lượng cam kết trên PO |
| BR-GR-04 | Ghi tồn cần quyền `goods_receipt_inspection:post`, GR `DRAFT` có dòng, PO còn `OPEN` hoặc `PARTIAL` |
| BR-GR-05 | Trước khi ghi tồn kiểm lại hạn mức: không dòng PO nào có `acceptanceHeadroom < 0` |
| BR-GR-06 | Dòng nhập trực tiếp phải khớp phiếu kiểm nguồn: phiếu `CONFIRMED` đúng hồ sơ hàng đến, dòng kiểm là `GOOD` + `ACCEPT`, cùng lô, cùng sản phẩm, cùng `qtyBase`. Sai một điều kiện thì từ chối cả phiếu |
| BR-GR-07 | Ghi tồn cộng vào số dư `STORE` (chủ hàng là cửa hàng) theo vị trí, lô và chất lượng, tại khu tập kết `STAGING` (09/12/2026, trước đó bãi `RECEIVING`). Lượng nhập trực tiếp chia thành `SEALED` hoặc `LOOSE` theo BR-KH-07, tổng các phần bằng lượng nhập. Hệ thống tồn còn hỗ trợ `OPEN` ở luồng khác. Sinh một giao dịch tồn `PURCHASE_RECEIPT` |
| BR-GR-08 | Kho và vị trí phải hoạt động, không bị khóa kiểm kê. Kiểm lô, tính nguyên, quy cách và tổng lượng bao gói. **Khu tập kết STAGING không áp trần thể tích** theo quyết định 09/12. Vẫn phải có dữ liệu kích thước cần cho phép tính. Sức chứa ô lưu trữ được xét khi cất hàng. [Kiểm tra số dư và ngoại lệ STAGING](../../../src/models/capacity.js#L88) |
| BR-GR-09 | Sau ghi tồn: GR `POSTED` (ghi `stockTransactionId`, `postedBy`, `postedAt`, `receivedAt`). PO được tính lại theo BR-PO-10 và BR-PO-11 trong cùng transaction |
| BR-GR-10 | Khi có dòng cần cất, trong cùng giao dịch ghi GR, tạo yêu cầu (ITR) và nhiệm vụ cất (TO) giao cho người nhập. Ban đầu chưa có dòng đích. Hàng vẫn ở khu tập kết. [Tạo việc cất hàng](../../../src/modules/transfers/transfer.service.js#L404) |
| BR-GR-11 | Giá trị dòng GR cho người có quyền xem giá dùng lượng gốc thực nhận. Nếu lượng đó bằng lượng gốc đặt và có `lineAmount` thì dùng số tiền đã lưu. Trường hợp khác tính theo đơn giá và hệ số giá PO. Nhận đủ số hộp có thể cho giá trị khác PO nếu quy cách lô khác. [Công thức](../../../src/shared/utils/purchase-pricing.js#L3) · [Chi tiết GR](../../../src/modules/po-receiving/purchase-read.service.js#L439) |

## 7. Hàng giữ hộ nhà cung cấp (GH)

> **Chỉ tra cứu dữ liệu cũ.** Các quy tắc BR-GH dưới đây nằm ngoài luồng nhập mua và ngoài phạm vi quyết định BF01-06.

Phần này áp dụng cho chứng từ giữ hộ NCC đã có. Quy trình nhập theo PO hiện tại chỉ ghi hàng đạt và không sinh giữ hộ. Hàng giữ hộ chưa thuộc sở hữu cửa hàng. Hàng nằm trong số dư chủ hàng `SUPPLIER`, tách khỏi tồn của cửa hàng. Phiếu giữ hộ (`CRCV`): `DRAFT` → `POSTED` → `REVERSED`, hoặc `DRAFT` → `CANCELLED`. Code: [custody.service.js](../../../src/modules/custody/custody.service.js), [custody-stock.js](../../../src/modules/custody/custody-stock.js).

| Mã | Quy tắc |
| --- | --- |
| BR-GH-01 | Phiếu giữ hộ đã có tiếp tục qua quy trình giữ hộ. Chỉ hủy được khi `DRAFT`, loại chủ hàng `SUPPLIER` |
| BR-GH-02 | Ghi tồn giữ hộ cần quyền `goods_receipt_inspection:post`. Mỗi dòng có đúng một vị trí, loại `CUSTODY` hoặc `QUARANTINE` trong kho của phiếu |
| BR-GH-03 | Dòng phải khớp dòng kiểm nguồn: phiếu kiểm `CONFIRMED` cùng kho, quyết định `CUSTODY`, nhà cung cấp của hàng đến trùng chủ hàng, cùng lô, sản phẩm và `qtyBase` |
| BR-GH-04 | Ghi tồn giữ hộ cộng vào số dư chủ hàng `SUPPLIER` theo chất lượng đã kiểm, có kiểm sức chứa tại vị trí giữ hộ. Người bàn giao (`handedOverBy`) là tùy chọn |
| BR-GH-05 | Các lệnh dưới đây chỉ áp dụng cho phiếu giữ hộ `POSTED` của nhà cung cấp, và chỉ trên lượng **chưa cam kết**. Lượng đã cam kết là tổng các GR, phiếu trả giữ hộ chưa hủy hoặc đảo, cộng các phiếu trả nhà cung cấp đang xử lý. Vượt lượng chưa cam kết thì từ chối. Việc tính lượng khóa cùng khóa với lúc lập phiếu trả nhà cung cấp |
| BR-GH-06 | **Kiểm lại** (`goods_receipt_inspection:update`): bắt buộc có bằng chứng. Sinh phiếu kiểm mới `CONFIRMED` với quyết định `CUSTODY` và chất lượng mới. Không đổi tồn |
| BR-GH-07 | **Chốt quyết định** (`purchase_custody:decide`, Kế toán và Owner theo catalogue): bắt buộc bằng chứng và lý do. Quyết định `ACCEPT` (nhận sở hữu) hoặc `RETURN` (trả nhà cung cấp). `ACCEPT` chỉ cho dòng có kết quả `GOOD` (kết quả kiểm gốc hoặc kiểm lại) và lượng không vượt lượng đã kiểm. Quyết định ghi `ApprovalHistory` và nâng phiên bản phiếu giữ hộ |
| BR-GH-08 | **Thực hiện** (`purchase_custody:execute`, nhân viên kho và Owner theo catalogue): quyết định phải đúng phiếu, đúng hành động và đúng phiên bản (`subjectRevision + 1 = version` hiện tại). Lượng không vượt lượng đã chốt trong quyết định. Tồn nguồn phải là số dư `SUPPLIER` đúng chủ hàng và đúng kho |
| BR-GH-09 | Thực hiện `ACCEPT` sinh GR `DRAFT` liên kết số dư giữ hộ (`custodyBalanceId`), cần PO còn mở và còn `acceptanceHeadroom`, khu tập kết `STAGING` (09/12/2026, trước đó `RECEIVING`). Khi ghi GR này, hàng chuyển chủ hàng từ `SUPPLIER` sang `STORE` tại bãi nhận. Dòng này không cần phiếu kiểm gốc `GOOD + ACCEPT` |
| BR-GH-10 | Thực hiện `RETURN` sinh phiếu trả giữ hộ (`CREL`) `DRAFT`. Ghi phiếu trả (`purchase_custody:execute`, có tên người nhận) chuyển hàng ra khỏi tồn giữ hộ, kiểm sức chứa, phiếu `POSTED`. Không cần PO còn mở |

## 8. Đảo phiếu nhập (DP)

Trong BF-01, chỉ xét GR mua `POSTED`. Các điều kiện riêng của mã xử lý dùng chung cho chứng từ cũ ở mục 7 không áp dụng cho phiếu nhập mới. Đảo sinh chứng từ đảo (`REV`) và một giao dịch tồn `REVERSAL` trỏ về giao dịch gốc. Code: [stock-reversal.service.js](../../../src/modules/stock-reversals/stock-reversal.service.js).

| Mã | Quy tắc |
| --- | --- |
| BR-DP-01 | **Đã chốt 12/12/2026 (BF01-06).** Thủ kho được đảo phiếu nhập mua do chính mình ghi tại kho được giao khi đủ điều kiện, không cần Owner duyệt. Cần cả `goods_receipt_inspection:reverse` và `goods_receipt_inspection:post`. Bắt buộc nhập lý do và gửi `expectedVersion` của phiếu cùng `expectedPoVersion` của PO. Bằng chứng tùy chọn. Hệ thống lưu chứng từ đảo và giao dịch tồn để truy vết. |
| BR-DP-02 | Chỉ đảo chứng từ `POSTED`, giao dịch tồn gốc có dòng biến động, chưa từng bị đảo. Phiếu giữ hộ chỉ đảo khi chủ hàng là nhà cung cấp |
| BR-DP-03 | Không đảo khi còn chứng từ phụ thuộc chưa hủy, chưa từ chối, chưa đảo, tham chiếu phiếu này qua `sources`. Với phiếu giữ hộ, GR sinh từ hàng giữ hộ phải xử lý trước: GR nháp thì hủy, GR đã ghi thì đảo |
| BR-DP-04 | Mỗi số dư bị trừ phải thuộc đúng kho của phiếu và không có: lệnh chuyển kho đang mở (`DRAFT`, `OPEN`, `PARTIAL`) dùng số dư đó, phiên kiểm kê đếm tại vị trí đó sau thời điểm ghi tồn, hạn chế (hold) khiếm khuyết đang hiệu lực |
| BR-DP-05 | Lượng đảo không được vượt lượng **tự do** của số dư (tồn vật lý trừ giữ chỗ, lệnh chuyển chờ, phần bị giữ). Nếu có mã phần bao gói gốc, phần hàng đó phải còn nguyên. Khi thiếu mã trên giao dịch lịch sử, BE xét cả số dư nên không đảm bảo truy đúng phần hàng gốc |
| BR-DP-06 | Đảo phiếu có `custodyBalanceId` trả hàng về số dư giữ hộ của nhà cung cấp, không đưa về tồn sạch |
| BR-DP-07 | Sau đảo: phiếu `REVERSED`. Với GR, PO được tính lại trạng thái (BR-PO-10), **trừ** PO đang `CLOSED` giữ nguyên `CLOSED` cho đến khi người có quyền quản lý dạng PO đó mở lại (BR-PO-16) |
| BR-DP-08 | Có lệnh kiểm tra trước (`reversal-preflight`) trả `eligible` và lý do chưa đảo được, không ghi dữ liệu |
| BR-DP-09 | Nếu ITR và TO cất hàng cùng `OPEN` và đều chưa có dòng, cho phép đảo khi các điều kiện khác đạt. Hệ thống hủy cả hai trong giao dịch đảo. Khi đã có dòng hoặc đã cất, phải kiểm tra chứng từ phụ thuộc và tình trạng nguồn. [Điều kiện](../../../src/modules/stock-reversals/stock-reversal.service.js#L100) · [Xử lý](../../../src/modules/stock-reversals/stock-reversal.service.js#L194) |
| BR-DP-10 | **Đã chốt 12/12/2026 (BF01-07).** Khi đủ điều kiện đảo GR, việc giảm nguồn cho đơn bán không tự hủy SO. Khi mở hoặc tải lại chi tiết SO đang có cam kết, hệ thống tính lại khả dụng và hiển thị lượng còn thiếu nếu có. Hoãn thông báo tự động cho Sales từ lệnh đảo GR. Không thay đổi thông báo khi hủy, thu hồi hoặc chốt thiếu PO. [Tính lượng thiếu](../../../src/modules/sales-orders/sales-read.service.js#L164) · [Hiển thị trên SO](../../../../fe/src/features/sales-execution/pages.tsx#L758) |

## 9. Ma trận chuyển trạng thái

| Chứng từ | Từ → Đến | Lệnh | Điều kiện then chốt |
| --- | --- | --- | --- |
| RR | `DRAFT` → `SUBMITTED` | Gửi | Người lập, đánh giá nguồn đạt |
| RR | `SUBMITTED` → `APPROVED` / `REJECTED` | Duyệt | Owner, khác người lập, xét mọi dòng |
| RR | `DRAFT`, `SUBMITTED` → `CANCELLED` | Hủy | Người lập có quyền `update`, chưa có PO |
| RR | `APPROVED` → `CANCELLED` | Hủy | Có quyền `approve`, chưa có PO |
| RR | `APPROVED` → `CLOSED` | Đóng | Không còn PO nháp |
| RR | `SUBMITTED` → `DRAFT` | Yêu cầu sửa | Owner, có lý do (BR-RR-13) |
| RR | `SUBMITTED` → `SUBMITTED` (version mới) | Sửa khi chờ duyệt | Người lập, chưa có quyết định (BR-RR-14) |
| RR | `APPROVED` → `SUBMITTED` | Sửa sau duyệt | Người lập, chưa có PO còn hiệu lực kể cả nháp; quyết định cũ hết hiệu lực (BR-RR-14, D3) |
| PO | `OPEN` → `DRAFT` | Thu hồi đơn | Không còn hàng đến, phiếu nhập chưa hủy; chưa chốt thiếu; RR còn `APPROVED` (BR-PO-19) |
| PO | `DRAFT` → `OPEN` | Xác nhận (phát hành) | Giá, sản phẩm, NCC, kho; PO từ RR kiểm thêm bản duyệt và hạn mức; PO độc lập kiểm trùng sản phẩm |
| PO | `DRAFT`, `OPEN` → `CANCELLED` | Hủy | Chưa chốt thiếu, không có ARR hoặc GR liên kết kể cả đã hủy (xem mục 10) |
| PO | `OPEN`, `PARTIAL` → `PARTIAL` | Ghi GR | Còn lượng phải nhận |
| PO | `OPEN`, `PARTIAL` → `COMPLETED` | Ghi GR | Nhận đủ, không chốt thiếu |
| PO | `OPEN`, `PARTIAL` → giữ nguyên | Chốt thiếu một phần | Còn lượng phải nhận |
| PO | `OPEN`, `PARTIAL` → `CLOSED` | Ghi GR hoặc chốt thiếu | Hết lượng phải nhận, có chốt thiếu |
| PO | `CLOSED` → `OPEN` / `PARTIAL` | Mở lại | Còn lượng phải nhận sau đảo |
| Phiếu nhập kho | `DRAFT` → `CONFIRMED` | Nhập kho | Cùng giao dịch ghi GR `POSTED` và tồn tại khu tập kết |
| Phiếu nhập kho | `DRAFT` → `CANCELLED` | Hủy | Có lý do |
| GR mua | `DRAFT` → `POSTED` | Ghi tồn | Khớp nguồn, đúng quy cách, kiểm sức chứa theo loại vị trí |
| GR mua | `POSTED` → `REVERSED` | Đảo | BR-DP-01 đến BR-DP-09 |
| PO | `COMPLETED`, `PARTIAL` → `OPEN` hoặc `PARTIAL` | Đảo GR | Theo lượng còn ghi sổ. PO `CLOSED` giữ nguyên cho đến khi mở lại |

## 10. Điểm cần lưu ý và chưa chốt

**Đã chốt 8/8 vấn đề ngày 12/12/2026.** [Kế hoạch triển khai](../../../../PLAN_chot_huong_sua_BF01_2026-12-12.md) ghi tiêu chí nghiệm thu mới. BF01-01 đến BF01-04 và BF01-08 chờ sửa code. BF01-05 đến BF01-07 giữ nguyên hành vi hiện tại. Các công thức theo hộp ở mục 4.2 và điều kiện hủy cũ mô tả bản đang chạy. Khi kiểm thử bản sửa, dùng cột quyết định bên dưới. [Bằng chứng trước khi sửa](../../../../docs/rr-po-nhap-hang/doc-drift-report.md)

| Mục | Hiện trạng trong code | Quyết định hoặc ghi chú |
| --- | --- | --- |
| BF01-01 · Nhận viên lẻ nhiều quy cách | `receivedCount` làm tròn 6 số lẻ trên từng nhóm. Tổng đúng 1 hộp có thể ra 1,000001 hoặc 0,999999 | Cho nhận hộp và viên lẻ. Cộng theo viên nguyên trên từng dòng PO qua tất cả các lần nhận. |
| BF01-02 · Hàng đang về | Đặt 1 hộp 6 viên, đã nhận 1 viên cùng quy cách. Quy về lượng gốc còn 4,999998 viên | Lấy lượng viên còn phải nhận trực tiếp cho RR và nguồn SO. Trường hợp này còn đúng 5 viên. |
| BF01-03 · Chốt thiếu | BE chấp nhận 0,1 hộp × 6 = 0,6 viên cho sản phẩm nguyên viên | Chốt thiếu theo viên nguyên dương trong hạn mức, kể cả khi PO đặt theo hộp. |
| BF01-04 · Hủy PO | Chỉ có ARR đã hủy vẫn chặn hủy PO, nhưng có thể thu hồi đơn | Cho hủy PO nháp hoặc đang mở khi chưa chốt thiếu, chưa từng ghi tồn và mọi ARR, GR liên kết nếu có đều đã hủy. Trả đúng hạn mức RR một lần. |
| BF01-05 · Email | Gửi thủ công theo trạng thái PO | Đã chốt ngày 12/12/2026, giữ nguyên chức năng theo BR-PO-18 và BR-PO-22 |
| BF01-06 · Quyền đảo phiếu nhập mua | Thủ kho đủ quyền có thể tự đảo phiếu mình đã ghi theo BR-DP-01 | Đã chốt ngày 12/12/2026. Giữ nguyên luồng không cần Owner duyệt. |
| BF01-07 · Đảo GR | Không phát thông báo thiếu nguồn SO như khi hủy, thu hồi hoặc chốt thiếu PO | Giữ cảnh báo khi xem SO, không tự hủy SO. Hoãn thông báo tự động do đảo GR theo BR-DP-10. |
| BF01-08 · Giá trị nhập | Đủ hộp nhưng khác quy cách có thể chênh tiền giữa PO và GR | Với dòng đặt hộp, chặn lô khác số viên/hộp đã lưu trên PO, kể cả khi nhận lẻ. Giữ nguyên cách tính giá. |
| Quyền chốt thiếu PO | Chốt thiếu và gắn bằng chứng dùng `purchase_order:update` trên PO từ RR hoặc `purchase_order:direct` trên PO độc lập | `purchase_order:approve_exception` còn trong catalogue nhưng không còn code BE nào kiểm. Gỡ khỏi catalogue hay không chưa chốt. [Cấu hình quyền](../09_phat_trien/PURCHASE_FLOW_PERMISSIONS.md#quyền-po-độc-lập) |
| Nháp và hạn mức PO | Hai nháp có thể cùng ghi một lượng PO còn lại | Lệnh Nhập kho kiểm lại hạn mức với dữ liệu hiện tại và phiên bản PO. Ca đối chứng IT-MTD-GR-04 chỉ được ghi một lần |
| Chốt thiếu và PO có phiếu nhập nháp | Chốt thiếu bị chặn khi PO còn phiếu nhập kho nháp | Cần Nhập kho hoặc hủy phiếu trước |
| Đơn giá bằng 0 | API cho phép đơn giá PO bằng 0 | Chưa có quy tắc chặn hàng tặng hay miễn phí |
| Lọc phiếu kiểm theo nhãn xử lý | Nhãn BR-KH-22 chỉ suy ra khi đọc | Chưa chốt có cần lọc danh sách theo nhãn không. Nếu cần thì phải tính nhãn trong truy vấn danh sách hoặc chuyển sang lưu trạng thái |
| Ghi trùng khi bỏ trống số giao | BR-KH-23 đối chiếu khi có số chứng từ giao | Phiếu không điền số có thể trùng chuyến |
| Hàng hỏng nhập nhầm | Phiếu nhập không còn chất lượng (D7): hàng hỏng nhập nhầm thành tồn đạt | Xử lý bằng đảo phiếu (khi chưa lập kế hoạch cất) hoặc biên bản lỗi rồi trả NCC |
| Đảo sau khi cất hàng | Nhập kho tự tạo yêu cầu và nhiệm vụ cất hàng rỗng. Đảo bị chặn ngay khi nhiệm vụ cất có ô đích, không chỉ sau khi cất xong | Đảo trước khi lập kế hoạch cất |
| PO độc lập trùng RR | PO độc lập không cảnh báo khi đã có RR duyệt cho cùng sản phẩm | Để sau (Q8 của plan). RR mới vẫn cảnh báo `INCOMING_PO` |
| PO cũ không có liên kết RR | PO không có liên kết RR ở đầu phiếu, nguồn hay dòng được xếp `DIRECT` | Đếm trên từng DB trước triển khai, xem [trình tự](../09_phat_trien/PURCHASE_FLOW_PERMISSIONS.md#trình-tự-trước-triển-khai-po-độc-lập) |
| Thủ kho không lập RR | Thủ kho thấy tồn thấp nhưng không lập và không xem RR (D2, D25) | Báo Sales hoặc Owner ngoài hệ thống |
| Cảnh báo sức chứa khi tạo RR | Chưa làm | Hoãn chờ kích thước sản phẩm và Bin (D13) |
| Dữ liệu lô trên PO cũ | PO đã lưu có thể còn `items[].lotId`. Khi lưu sửa PO nháp, hệ thống dựng lại `items` và bỏ `lotId` khỏi các dòng được ghi lại | Không có migration xóa `lotId` hàng loạt. Xem payload lập và sửa PO ở mục 4.1 |

## 11. Kiểm chứng

Ngày 12/12/2026, `npm run test:unit` đạt 140/140 bài của BE. Kiểm tra riêng bằng hàm thật với dữ liệu giả lập phát hiện BF01-01 đến BF01-04. Chưa chạy HTTP, MongoDB thật, trình duyệt hay gửi email trong đợt này. Không dùng kết quả unit để kết luận các ca tích hợp đã đạt.

Lịch sử ngày 02/12/2026 chỉ đọc code. Lượt cập nhật 08/12/2026 đối chiếu plan đổi luồng với code BE (`receiveInspection`, `isRrPo`, `canSeePrices`, quyền RR trong catalogue) và không chạy lại test; kết quả test của từng phase ghi ở [change_logs](../../change_logs.md). Các ca kiểm thử đã có nằm ở [TEST_CASES_UI_RR_PO_KiemHang_NhapHang.md](../../../../TEST_CASES_UI_RR_PO_KiemHang_NhapHang.md) và [bộ ca kiểm thử UI](../../../../docs/rr-po-nhap-hang/test/test-cases.md). Khi code đổi quy tắc ở các module trên, cập nhật file này cùng lượt (xem [DOCUMENTATION_RULES](../../DOCUMENTATION_RULES.md)).
