# Quy tắc nghiệp vụ: luồng mua hàng và nhập hàng (BF-01)

Ngày lập: 02/12/2026. Phạm vi: Yêu cầu bổ sung (RR) → Đơn mua hàng (PO) → Phiếu nhập kho → Ghi tồn → Đảo phiếu nhập.

Nguồn đối chiếu: mã nguồn `be/` tại checkout ngày 02/12/2026 (các module `replenishments`, `purchase-orders`, `goods-inspections`, `goods-receipts`, `custody`, `stock-reversals` và `shared/utils/purchase-core.js`). Cập nhật 08/12/2026 theo [plan đổi luồng mua nhập hàng 07/12/2026](../../../../PLAN_doi_luong_mua_nhap_hang_2026-12-07.md) (bản 16, quyết định D1–D27, Phase 1–5 đã có code BE; Phase 6 hoãn). Mã `D<số>` trong file này trỏ về mục 0 của plan. Tài liệu này mô tả **hành vi code đang thực thi**. Quyết định nghiệp vụ của người dùng được ghi kèm ngày quyết định (ví dụ BR-PO-18). Quy tắc ghi "chưa triển khai" là quyết định đã chốt nhưng code chưa làm. Danh sách quyết định sau buổi review 02/12/2026 và lý do: [WMSD_Quyet_dinh_mua_nhap_hang_2026-12-02.md](WMSD_Quyet_dinh_mua_nhap_hang_2026-12-02.md). Chỗ nào code và catalogue quyền lệch nhau được ghi ở [mục 10](#10-điểm-cần-lưu-ý-và-chưa-chốt). Quy tắc quy đổi đơn vị, làm tròn, tính tiền kèm ví dụ số nằm ở [quy tắc nghiệp vụ và quy đổi](../../../../docs/rr-po-nhap-hang/quy-tac-nghiep-vu-va-quy-doi.md) và [luồng code](../../../../docs/rr-po-nhap-hang/luong-code.md). File này không lặp lại các công thức đó.

Mã quy tắc `BR-<nhóm>-<số>` dùng để tham chiếu từ test case và báo cáo. Nhóm: `RR`, `PO`, `KH` (kiểm hàng), `GR` (phiếu nhập mua), `GH` (giữ hộ), `DP` (đảo phiếu), `CM` (quy tắc chung).

## 1. Tổng quan

```text
RR (DRAFT → SUBMITTED → APPROVED)
  └─ PO (DRAFT → OPEN → PARTIAL → COMPLETED | CLOSED)        1 RR có thể có nhiều PO
       └─ Phiếu nhập kho INS + ARR (DRAFT)
            └─ Nhập kho → INS CONFIRMED, ARR RECORDED, GR POSTED và tồn STORE
Giữ hộ NCC tiếp tục xử lý các phiếu CRCV đã có và các quyết định nhận sở hữu hoặc trả hàng.
Đảo phiếu (REV) áp dụng cho GR hoặc CRCV đã POSTED
```

| Vai trò | Quyền chính trong luồng |
| --- | --- |
| Nhân viên kho (`WAREHOUSE`) | Xem PO trong phạm vi kho. Không xem RR (D25): biết hàng sắp về qua PO. Lập, sửa, nhập kho và hủy phiếu nhập nháp. Ghi tồn phiếu giữ hộ. Đảo phiếu. Lập GR hoặc phiếu trả từ quyết định giữ hộ |
| Nhân viên bán hàng (`SALES`) | Lập, sửa, gửi RR của mình, kể cả sửa RR đã duyệt chưa có PO (D2, D3) |
| Chủ cửa hàng (`OWNER`) | Duyệt, yêu cầu sửa, từ chối RR. Hủy RR đã duyệt. Lập và quản lý **PO độc lập** (`purchase_order:direct`), chỉ đọc PO từ RR (D16). Xem toàn bộ chứng từ mua và giá |
| Kế toán (`ACCOUNTANT`) | Lập, sửa, phát hành, thu hồi, hủy, hoãn ngày, chốt thiếu, mở lại PO từ RR và PO độc lập. Chốt quyết định xử lý hàng giữ hộ. Xem giá |

Bộ quyền gốc: [permissions.data.js](../../../src/seeds/data/permissions.data.js#L36). Mỗi chứng từ có trạng thái `workflowStatus`, phiên bản `version` và mã chứng từ cấp trong transaction (xem [DOCUMENT_IDENTITIES](../08_api/DOCUMENT_IDENTITIES.md)).

## 2. Quy tắc chung (CM)

| Mã | Quy tắc |
| --- | --- |
| BR-CM-01 | Mọi lệnh ghi chạy trong một transaction qua `command()`: kiểm quyền, kiểm phạm vi kho, kiểm `expectedVersion`, lưu kết quả theo `operationKey`. Gửi lại cùng người, loại lệnh, chứng từ và nội dung thì nhận kết quả cũ. Lệch phiên bản thì bị từ chối ([document-command.js](../../../src/shared/utils/document-command.js)) |
| BR-CM-02 | Lệnh Nhập kho, ghi tồn GR từ giữ hộ, nhận sở hữu từ hàng giữ hộ, đảo GR, hủy GR nháp đều kèm `expectedPoVersion`. PO phải còn `OPEN` hoặc `PARTIAL` ([purchase-core.js::activePo](../../../src/shared/utils/purchase-core.js#L79)) |
| BR-CM-03 | Nhân viên kho chỉ thao tác chứng từ thuộc kho được giao. Owner và Kế toán xem được mọi kho. Kế toán đọc chứng từ nhận hàng không bị chặn theo kho ([purchaseWarehouseFilter, findPurchase](../../../src/shared/utils/purchase-core.js#L32)) |
| BR-CM-04 | Số lượng nghiệp vụ dùng đơn vị gốc (`qtyBase`), dạng số thập phân chính xác. Sản phẩm `wholeBaseUnits` chỉ nhận số nguyên. Đơn vị thùng luôn là số nguyên |
| BR-CM-05 | Chứng từ chỉ sửa khi `DRAFT`, với ngoại lệ RR theo BR-RR-06 và BR-RR-14. Chứng từ đã ghi không sửa tại chỗ. Muốn thay đổi phải đảo hoặc lập chứng từ thay thế |
| BR-CM-06 | Giá và thành tiền của PO, GR, chứng từ nhận hàng và bằng chứng loại giá chỉ trả cho người có `purchase_order:update` hoặc `purchase_order:direct` (mặc định `OWNER`, `ACCOUNTANT`). Người khác bị che ([canSeePrices](../../../src/shared/utils/purchase-permissions.js), [redactPrices](../../../src/modules/sales-orders/sales-read.service.js)). Phiếu nhập kho không có đơn giá, thành tiền, giá vốn (D12) |
| BR-CM-07 | Bằng chứng đính kèm (`evidenceIds`) phải thuộc đúng chứng từ đích, ở trạng thái `ATTACHED`, không trùng ([evidenceFor](../../../src/shared/utils/purchase-core.js#L63)) |
| BR-CM-08 | **Hiển thị số lượng** (quyết định 02/12/2026, triển khai 05/12/2026 cho RR, PO, kiểm hàng, phiếu nhập): hiển thị "X thùng + Y viên", phần viên chỉ hiện khi thùng bị lẻ. Số viên/thùng lấy theo lô của dòng, rồi `packagingSnapshot`, rồi `fallbackPiecesPerCarton` (lô mới nhất còn tồn trong kho, không có thì lô mới nhất của sản phẩm). Không hiển thị m². Hàm định dạng chung `formatCartons` ở FE. Màn hình tồn kho chưa đổi (module khác) |
| BR-CM-09 | Danh mục cấp quyền cho năm vai trò cố định. Lệnh nghiệp vụ kiểm quyền và phạm vi chứng từ. `OWNER` và `ACCOUNTANT` có phạm vi đọc PO ở mọi kho. [Ma trận quyền](../09_phat_trien/PURCHASE_FLOW_PERMISSIONS.md#quyền-có-hiệu-lực) |

## 3. Yêu cầu bổ sung hàng (RR)

Trạng thái: `DRAFT` → `SUBMITTED` → `APPROVED` | `REJECTED`, hoặc về lại `DRAFT` khi bị yêu cầu sửa. Người lập lưu sửa RR `APPROVED` theo BR-RR-14 để chuyển về `SUBMITTED`. Nhánh phụ: `CANCELLED`, `CLOSED` (chỉ từ `APPROVED`). Code: [replenishment.commands.js](../../../src/modules/replenishments/replenishment.commands.js).

| Mã | Quy tắc |
| --- | --- |
| BR-RR-01 | Chỉ `SALES` lập, sửa và gửi RR do mình lập (D2). `OWNER`, `ACCOUNTANT` và `SALES` đọc RR theo phạm vi được cấp. `WAREHOUSE` theo dõi hàng sắp về qua PO (D25) |
| BR-RR-02 | Kho phải đang hoạt động và thuộc phạm vi người lập. Sau khi cấp mã RR không đổi kho. Muốn đổi thì hủy và lập RR mới |
| BR-RR-03 | Ngày cần hàng không được trước hôm nay theo giờ Việt Nam. Ngày đã lưu giữ nguyên thì không bị kiểm lại |
| BR-RR-04 | API tạo, sửa và gợi ý chỉ nhận nguồn dòng `MANUAL_OTHER` (D1, D22). Dòng khi tạo hoặc lưu lại có nguồn `MANUAL_OTHER` và `sources: []`. Chi tiết, bản chụp gửi duyệt và API đánh giá vẫn hỗ trợ nguồn dòng lịch sử còn lưu. Theo S23 ngày 09/12/2026, người tạo SO `SIMPLE` đang Nháp có thể lập RR với `header.salesOrderId` bất biến, cần quyền sửa SO, tạo RR và vào kho nhận. Mỗi SO có tối đa một RR `DRAFT`, `SUBMITTED`, `APPROVED` hoặc `CLOSED`. RR `CANCELLED` và `REJECTED` giữ liên kết lịch sử và cho phép lập RR thay thế |
| BR-RR-05 | Hệ thống đánh giá từng dòng (tồn khả dụng, RR đang xử lý, PO đang về). Dòng bị cảnh báo chỉ lưu hoặc gửi được khi người lập xác nhận nhu cầu độc lập và nhập lý do giải trình |
| BR-RR-06 | Người lập phải còn quyền `replenishment_request:update` và quyền vào kho để gửi RR `DRAFT` hoặc sửa RR `DRAFT`, `SUBMITTED`, `APPROVED` (BR-RR-14). Mọi PO còn hiệu lực, kể cả nháp, chặn sửa RR |
| BR-RR-07 | Khi gửi, hệ thống đánh giá lại nhu cầu và lưu bản chụp gửi duyệt (`submissions`). Khi gửi thẳng nháp lịch sử còn chứng từ nguồn, hệ thống kiểm phiên bản nguồn đã lưu. Sản phẩm phải còn hoạt động |
| BR-RR-08 | Duyệt cần quyền `replenishment_request:approve` (Owner), người duyệt **khác** người lập, RR đang `SUBMITTED`, có căn cứ quyết định |
| BR-RR-09 | Duyệt là duyệt toàn bộ phiếu: phải xét **mọi** dòng và lượng duyệt mỗi dòng bằng đúng lượng đề nghị (quyết định 03/12/2026, thay quy tắc duyệt giảm H01 cho quyết định mới). Lệch lượng thì từ chối lệnh, RR vẫn `SUBMITTED`; muốn đổi lượng dùng "Yêu cầu sửa". Quyết định duyệt giảm đã có giữ nguyên lượng, lý do và hạn mức PO |
| BR-RR-10 | Từ chối ghi lượng duyệt mọi dòng bằng 0. Mỗi quyết định ghi `ApprovalHistory`. RR lưu `latestDecisionId` và `approvedRevision` |
| BR-RR-11 | Hủy RR cần lý do và chưa có PO liên kết. RR `DRAFT` hoặc `SUBMITTED` yêu cầu người lập có `replenishment_request:update`. RR `APPROVED` yêu cầu `replenishment_request:approve`. Gửi lại cùng mã thao tác kiểm theo trạng thái trước khi hủy |
| BR-RR-12 | Đóng RR chỉ từ `APPROVED`, cần lý do, và không còn PO nháp của RR. Người đóng có quyền duyệt RR, hoặc có cả quyền lập PO và quyền đọc RR. RR đóng thì không cấp hạn mức cho PO mới. PO đã phát hành vẫn nhận hàng bình thường |
| BR-RR-13 | **Tách "Yêu cầu sửa" và "Từ chối"** (quyết định 02/12/2026, 03/12/2026): người duyệt có ba lựa chọn. Duyệt → `APPROVED`. Yêu cầu sửa → `DRAFT` (không thêm trạng thái mới), giữ nguyên mã RR, không ghi lượng duyệt; người lập sửa và gửi duyệt lại. Từ chối → `REJECTED`, trạng thái cuối, không sửa. Mỗi quyết định đều có lý do và ghi `ApprovalHistory`. Lần gửi lại vẫn qua BR-RR-07 và BR-RR-08 |
| BR-RR-14 | Lưu RR `SUBMITTED` hoặc `APPROVED` sẽ đánh giá lại nhu cầu, thêm bản chụp `submissions`, tăng `version` và gửi duyệt lại ở trạng thái `SUBMITTED`. Khi sửa sau duyệt (D3, 08/12/2026), quyết định cũ hết hiệu lực, lịch sử duyệt được giữ và nhật ký ghi lần sửa. Người có quyền duyệt và người có quyền lập PO trong kho nhận thông báo. Lượt duyệt dựa trên bản cũ bị từ chối do lệch `expectedVersion`. Chỉ đổi khi bấm lưu: mở màn sửa rồi thoát thì RR vẫn `APPROVED`. Chi tiết RR trả `approvalEdits` (người sửa, thời điểm, version) đọc từ nhật ký; quyết định Duyệt không còn hiện hành hiện nhãn "Hết hiệu lực". **Không có lệnh hủy duyệt**: Owner muốn bỏ RR đã duyệt thì hủy RR (BR-RR-11), Sales lập RR mới (D3) |
| BR-RR-15 | RR mà người lập không còn `replenishment_request:update` (ví dụ RR cũ do Thủ kho lập) không ai sửa được. RR `APPROVED` vẫn lập PO được, hoặc Owner hủy. RR `DRAFT`/`SUBMITTED` của Thủ kho được script dọn dữ liệu hủy trước khi triển khai (D20) |

## 4. Đơn mua hàng (PO)

Trạng thái: `DRAFT` → `OPEN` → `PARTIAL` → `COMPLETED` hoặc `CLOSED`. Nhánh phụ: `CANCELLED` (từ `DRAFT` hoặc `OPEN`). Code: [purchase-order.commands.js](../../../src/modules/purchase-orders/purchase-order.commands.js), [purchase-order.service.js](../../../src/modules/purchase-orders/purchase-order.service.js).

**Bối cảnh nghiệp vụ (quyết định của người dùng ngày 02/12/2026):** PO trong hệ thống là **bản ghi nội bộ của thỏa thuận đã chốt** với nhà cung cấp, không phải chứng từ gửi cho nhà cung cấp. Trình tự thực tế:

1. Với PO từ RR, RR được duyệt xác định mặt hàng và hạn mức được đặt. Với PO độc lập, Owner hoặc Kế toán chọn mặt hàng cần mua trực tiếp.
2. Người lập làm việc với nhà cung cấp ngoài hệ thống để chốt số lượng, đơn giá và ngày giao.
3. Người lập ghi thỏa thuận vào PO nháp. Người có quyền quản lý mở đơn để kho nhận hàng.

Hệ thống không gửi PO, không in PO cho nhà cung cấp và không có bước nhà cung cấp xác nhận. "Phát hành" (`DRAFT → OPEN`) nghĩa là chốt PO nội bộ để kho bắt đầu nhận hàng theo PO đó.

### 4.1. Lập, sửa, phát hành

| Mã | Quy tắc |
| --- | --- |
| BR-PO-01 | Mỗi PO có một kho hoạt động và một NCC `ACTIVE`. Kế toán lập PO từ RR `APPROVED` (`purchase_order:create`/`update`). Owner và Kế toán lập PO độc lập (`purchase_order:direct`), **không có bước duyệt** (D5, D16) |
| BR-PO-02 | Dòng PO từ RR trỏ một dòng RR (`rrLineId`) và quyết định duyệt mới nhất (`approvalId`) của đúng bản duyệt (`approvedRevision`). Một PO dùng một RR và mỗi dòng RR xuất hiện tối đa một lần. Một RR có thể sinh nhiều PO, kể cả khác NCC. PO độc lập chọn theo `productId`, mỗi sản phẩm xuất hiện tối đa một lần |
| BR-PO-03 | Hạn mức mỗi dòng RR: tổng `qtyBase` trên mọi PO chưa hủy (kể cả nháp) không vượt lượng duyệt, trừ ngoại lệ làm tròn theo thùng: phần vượt phải nhỏ hơn hệ số thùng của ít nhất một dòng đặt nguyên thùng. Dòng RR đã được lập đủ thì không thêm dòng PO mới. Dòng thêm hoặc tăng lượng dùng hệ số thùng của chính nó, không mượn thùng của PO khác. Công thức chi tiết: [mục 3.1 tài liệu quy đổi](../../../../docs/rr-po-nhap-hang/quy-tac-nghiep-vu-va-quy-doi.md#31-hạn-mức-đặt-theo-từng-dòng-rr) |
| BR-PO-04 | Lượng đặt phải lớn hơn 0 sau quy đổi, tối đa 6 chữ số thập phân. Thùng và sản phẩm đếm nguyên phải là số nguyên. Sản phẩm phải còn hoạt động |
| BR-PO-05 | Mỗi dòng có đơn vị tính giá (`priceUnit`), hệ số (`priceUnitsPerBase`) và `lineAmount = round6(đơn giá × qtyBase × hệ số)`. Tổng PO là tổng các `lineAmount`. Tiền tệ chỉ nhận `VND` |
| BR-PO-06 | Ngày dự kiến giao không được trước hôm nay, trừ khi giữ nguyên ngày đã lưu |
| BR-PO-07 | Chỉ sửa nội dung PO `DRAFT`. Giữ kho đã cấp mã, dạng PO, RR nguồn nếu có và sản phẩm hoặc dòng RR của mỗi ID dòng đã lưu. Dòng `DIRECT` luôn gửi đơn vị đặt. Dòng `RR` bỏ đơn vị khi sửa sẽ dùng đơn vị đã lưu |
| BR-PO-08 | Xác nhận đơn (`DRAFT → OPEN`; nút "Xác nhận", trước 08/12/2026 là "Mở đơn") kiểm PO có dòng, giá và hệ số hợp lệ, số đơn vị đóng gói nguyên, sản phẩm, NCC và kho còn hoạt động. PO từ RR kiểm thêm bản duyệt đang hiệu lực và hạn mức. PO độc lập kiểm mỗi sản phẩm xuất hiện một lần. Lệnh ghi `issuedAt` |
| BR-PO-09 | Các lệnh tạo, sửa, mở, thu hồi và hủy PO từ RR ghi lên RR trong giao dịch. Nếu tạo PO đồng thời với sửa RR, giao dịch gặp xung đột thử lại và kiểm trạng thái RR hoặc PO liên kết vừa được lưu. Lập hoặc sửa PO nháp từ RR không còn `APPROVED` báo "Đề nghị <mã RR> không ở trạng thái Duyệt"; dùng quyết định duyệt cũ sau khi RR được sửa và duyệt lại báo "Đề nghị đã được sửa. Hãy tải lại trang" |
| BR-PO-18 | PO chỉ lập **sau khi** đã chốt với nhà cung cấp ngoài hệ thống. Số lượng, đơn vị, đơn giá và ngày dự kiến giao trên PO là số đã thỏa thuận, không phải số đề xuất để thương lượng. PO không được gửi cho nhà cung cấp qua hệ thống (quyết định 02/12/2026) |
| BR-PO-20 | **Quyền theo dạng PO** (D16): PO từ RR dùng `purchase_order:update`, PO độc lập dùng `purchase_order:direct`, cho mọi lệnh ghi (sửa, mở đơn, thu hồi, hủy, hoãn ngày, chốt thiếu, mở lại, gắn bằng chứng) và khi gửi lại cùng mã thao tác. PO được tính là từ RR khi có `replenishmentRequestId`, nguồn RR ở đầu phiếu hoặc liên kết RR ở dòng, nên PO từ RR đã hủy vẫn giữ dạng RR. Chi tiết và danh sách trả `sourceMode` (`RR`/`DIRECT`) và `canManage` (đủ quyền theo dạng và quyền vào kho) |
| BR-PO-21 | **PO độc lập**: mọi dòng cùng dạng `DIRECT`, mỗi sản phẩm tối đa một dòng (D24), còn ít nhất một dòng. Không kiểm hạn mức RR. Lượng thùng phải nguyên ngay khi lưu nháp. Sửa nháp giữ sản phẩm của mỗi ID dòng, không đổi dạng PO và không đổi kho đã cấp mã. Đơn vị đặt mặc định là đơn vị `isCarton` của sản phẩm, không có thì đơn vị gốc (D11). Đối soát không kiểm `RR_ALLOWANCE` cho PO độc lập |

**Payload lập và sửa PO.** Bỏ `lotId` khỏi từng phần tử `lines[]` khi gọi `POST /api/purchase-orders` hoặc `PUT /api/purchase-orders/:id`. API trả HTTP `400` nếu nhận trường này. Chọn lô trên dòng RR là tùy chọn. Lô này chỉ dùng trong RR. Dòng PO lưu quy cách thùng qua `packagingSnapshot` khi có dữ liệu quy đổi. [QĐ-03](WMSD_Quyet_dinh_mua_nhap_hang_2026-12-02.md#qđ-03-lô-chọn-ở-rr-là-tùy-chọn-và-chỉ-nằm-trên-rr) · [Schema tạo và sửa PO](../../../src/modules/purchase-orders/purchase-order.validation.js)

### 4.2. Tiến độ nhận và trạng thái

Theo từng dòng PO, bằng đơn vị gốc:

| Chỉ tiêu | Cách tính |
| --- | --- |
| Đã nhập | Tổng dòng của GR `POSTED` tham chiếu dòng PO |
| Đã cam kết | Tổng dòng của GR `DRAFT` tham chiếu dòng PO |
| Đã chốt thiếu | `cancelledRemainderQtyBase` |
| Còn phải nhận | `đặt − đã nhập − đã chốt thiếu` |
| Còn được phép chốt nhận (`acceptanceHeadroom`) | `còn phải nhận − đã cam kết` |

| Mã | Quy tắc |
| --- | --- |
| BR-PO-10 | Trạng thái PO theo **lượng đã ghi tồn**, không theo phiếu kiểm. Còn lượng phải nhận và đã có ghi tồn: `PARTIAL`. Chưa có ghi tồn: `OPEN` |
| BR-PO-11 | Hết lượng phải nhận ở mọi dòng: `COMPLETED` nếu không có lượng chốt thiếu, `CLOSED` nếu có (ghi `closedAt`) |
| BR-PO-12 | Phiếu nhập kho nháp không giữ lượng PO. GR nháp từ quyết định mua hàng giữ hộ vẫn giữ lượng và làm giảm `acceptanceHeadroom` |

### 4.3. Vận hành PO đã phát hành

| Mã | Quy tắc |
| --- | --- |
| BR-PO-13 | **Hoãn ngày giao**: PO `OPEN` hoặc `PARTIAL`, ngày mới không trước hôm nay, bắt buộc có lý do, ghi vào nhật ký kiểm toán (giá trị trước và sau) |
| BR-PO-14 | **Chốt thiếu** áp dụng cho PO `OPEN` hoặc `PARTIAL` đã hết phiếu kiểm nhận nháp. Lượng chốt dùng đơn vị đếm của dòng PO và tối đa bằng `còn phải nhận − đã cam kết`. Với sản phẩm yêu cầu đơn vị gốc nguyên, lượng chốt theo đơn vị gốc phải là số nguyên. Mỗi dòng xuất hiện một lần. Người có quyền quản lý chốt trong một bước, có lý do và có thể gắn bằng chứng. Quy đổi lượng chốt về đơn vị gốc theo hệ số PO trước khi cộng dồn vào `cancelledRemainderQtyBase`. Khi mọi dòng hết lượng phải nhận, PO chuyển `CLOSED`. [Hợp đồng API](../08_api/NATIVE_MODEL_RUNTIME.md#đơn-vị-khi-chốt-thiếu-po) |
| BR-PO-15 | Chốt thiếu không hoàn tác bằng thao tác riêng. Phần chốt thiếu vẫn tính vào hạn mức RR (lượng đặt ban đầu được giữ) |
| BR-PO-16 | **Mở lại**: chỉ PO `CLOSED` còn lượng phải nhận dương, thường sau khi đảo GR (quyết định 23/11/2026). Chỉ phần lượng bị đảo nhận lại được, phần đã chốt thiếu vẫn đóng. Trạng thái về `OPEN` hoặc `PARTIAL` theo BR-PO-10 |
| BR-PO-17 | **Hủy**: chỉ PO `DRAFT` hoặc `OPEN`, chưa chốt thiếu dòng nào, chưa có hàng đến hay GR liên kết (kể cả nháp). Cần lý do. PO hủy gỡ liên kết `replenishmentRequestId` để giải phóng hạn mức RR, lịch sử vẫn nằm trong `sources[]` |
| BR-PO-19 | **Thu hồi đơn** (tên cũ "Đưa về nháp", D4; mã lệnh `RETURN_PURCHASE_ORDER_TO_DRAFT` giữ nguyên) đưa PO `OPEN` về `DRAFT` khi chưa chốt thiếu và mọi chứng từ nhận hàng đã hủy. PO từ RR còn cần RR nguồn `APPROVED`. Lệnh yêu cầu lý do, ghi nhật ký, xóa `issuedAt` và giữ mã PO. Sau khi sửa, mở lại theo BR-PO-08. Với PO đã nhận một phần, giao thiếu dùng chốt thiếu, mua thêm lập PO mới |

## 5. Phiếu nhập kho theo PO (KH)

Lưu nháp tạo đồng thời hồ sơ hàng đến `ARR` và phiếu nhập `INS`. Lệnh Nhập kho ghi tồn cùng lúc với xác nhận bộ hồ sơ. Xem [payload, quyền và kết quả](../08_api/GOODS_RECEIPTS.md#phiếu-nhập-kho-theo-po).

| Mã | Quy tắc |
| --- | --- |
| BR-KH-01 | Chỉ lập và sửa phiếu khi PO `OPEN` hoặc `PARTIAL` và đúng phiên bản. Tạo, sửa và Nhập kho khóa dòng PO để tuần tự hóa việc ghi trên cùng PO. |
| BR-KH-02 | Tạo cần `goods_receipt_inspection:create`. Sửa và hủy cần `goods_receipt_inspection:update`. Nhập kho cần cả `goods_receipt_inspection:update` và `goods_receipt_inspection:post` trong kho. |
| BR-KH-03 | Thời điểm nhận nằm trong quá khứ hoặc hiện tại và từ ngày sản xuất lô trở đi theo lịch Việt Nam. |
| BR-KH-04 | Phiếu có từ 1 đến 100 dòng. Mỗi dòng dùng lô thực nhận đã xác minh đúng sản phẩm. Có thể tách cùng dòng PO theo lô hoặc đơn vị. |
| BR-KH-05 | Phiếu nhập không còn cột Chất lượng, Bao bì, Quyết định, Bãi tiếp nhận (D7). BE ghi mọi dòng `GOOD` và `ACCEPT` và bỏ qua các giá trị đó nếu client cũ gửi lên. Chỉ nhập hàng đạt: từ chối hàng hỏng lúc giao và ghi chú trên dòng nếu cần. Lỗi phát hiện sau khi nhập đi đường biên bản lỗi rồi trả NCC (module khác). Phiếu nhập không sinh phiếu giữ hộ |
| BR-KH-07, BR-KH-08 | Nguyên hay lẻ xác định theo đơn vị nhập (D26). Đơn vị đóng gói `isCarton` ghi nguyên thùng (`SEALED`), phải là số nguyên và phù hợp quy cách lô. Đơn vị gốc ghi hàng lẻ (`LOOSE`) kể cả khi lượng đủ thùng; muốn có thùng nguyên và phần lẻ thì tách hai dòng. Lỗi chia hết số viên/thùng của lô hoặc thiếu kích thước thùng chỉ báo lúc Nhập kho. |
| BR-KH-09, BR-KH-13 | BE chọn vị trí `STAGING` (khu tập kết) hoạt động có mã nhỏ nhất trong kho PO lúc Nhập kho (09/12/2026, quyết định người dùng: hàng tốt chỉ nhập vào khu tập kết; trước đó dùng `RECEIVING`). Kho không có khu tập kết hoạt động thì lệnh bị từ chối. |
| BR-KH-10 | Sửa khi INS và ARR đều `DRAFT`, giữ nguồn của dòng đã lưu. |
| BR-KH-11 | Hủy nháp có lý do và hủy luôn ARR nháp. |
| BR-KH-12, BR-KH-14 | Nhập kho kiểm hai phiên bản INS và PO. Tổng lượng nhận theo dòng PO phải nằm trong hạn mức còn nhận. |
| BR-KH-15, BR-KH-16 | Nhập kho đưa INS về `CONFIRMED`, ARR về `RECORDED`, GR về `POSTED` và ghi tồn trong một giao dịch. Lỗi ở bất kỳ bước nào giữ phiếu ở nháp. |
| BR-KH-20 | Kho chọn hoặc tạo lô theo số lô in trên thùng. Lô mới `VERIFIED` cần tông màu và cỡ gạch. Mã lô cùng sản phẩm được đối chiếu không phân biệt hoa thường. |
| BR-KH-22 | Danh sách, chi tiết và lịch sử PO dùng trạng thái hiển thị `displayStatus` do BE tính (D21): `DRAFT` Nháp, `RECEIVED` Hoàn tất (có GR `POSTED`), `REVERSED` Đã đảo (mọi GR chưa hủy đã đảo), `CANCELLED` Đã hủy, `CONFIRMED` Sẵn sàng (dự phòng cho phiếu cũ có phiếu giữ hộ đã ghi). Nhãn theo `PLAN_chuan_hoa_trang_thai_2026-12-08.md` (S3, S4); trước 08/12/2026 là Đã nhập kho và Đã chốt. Kèm `receiptCode`, `receiptId` của GR làm số phiếu chính và đường dẫn sang trang GR để đảo. Tìm được phiếu theo mã GR. Bộ lọc trạng thái danh sách vẫn theo trạng thái lưu (`DRAFT`, `CONFIRMED`, `CANCELLED`). |
| BR-KH-23 | Số chứng từ giao là tùy chọn (D23). Chống ghi trùng chuyến (D19): so khớp sau khi bỏ khoảng trắng hai đầu, không phân biệt hoa thường, kiểm sau khi khóa PO. Trên cùng PO, số của phiếu còn hiệu lực bị chặn ở tạo, sửa và Nhập kho. Sau khi hủy hoặc đảo hết GR còn hiệu lực có thể dùng lại số trên phiếu mới. |

Các mã BR-KH-17, BR-KH-18, BR-KH-19 và BR-KH-21 mô tả việc mở lại hoặc sửa kết quả kiểm của quy trình trước 08/12/2026. Quy trình hiện hành nhập lại bằng một phiếu mới từ PO sau khi đảo GR (D9). API cũ `POST /goods-inspections/:id/confirm`, `/reopen`, `/corrections`, `GET /:id/correction-preflight` và `POST /goods-receipts/purchase/:id/destinations` đã bị gỡ (D18). `POST /goods-receipts/purchase/:id/post` và `/cancel` được giữ cho GR sinh từ quyết định giữ hộ.

**Dữ liệu cũ** (D17, D27): BE không còn hỗ trợ phiếu của quy trình kiểm hàng cũ. Script `src/migrations/purchase-flow-2026-12-07.js` (`--dry-run`, `--apply`, `--check`) phải chạy trên mỗi DB trước khi triển khai: hủy phiếu nháp có dòng không đạt, phiếu nháp của PO đã đóng, GR và phiếu giữ hộ nháp sinh từ phiếu kiểm, phiếu đã chốt chưa có tồn; chuẩn hóa nháp hợp lệ theo D26; giữ nguyên phiếu đã ảnh hưởng tồn. "Hủy" là chuyển `CANCELLED`, không xóa bản ghi. [Trình tự chạy](../09_phat_trien/PURCHASE_FLOW_PERMISSIONS.md#dọn-dữ-liệu-trước-khi-chuyển-luồng-nhập)

## 6. Phiếu nhập mua (GR)

Trạng thái: `DRAFT` → `POSTED` → `REVERSED`, hoặc `DRAFT` → `CANCELLED`. Code: [purchase-receipt.service.js](../../../src/modules/goods-receipts/purchase-receipt.service.js).

| Mã | Quy tắc |
| --- | --- |
| BR-GR-01 | GR được sinh và ghi tồn qua lệnh Nhập kho, hoặc được lập nháp từ quyết định nhận sở hữu hàng giữ hộ (BR-GH-07) |
| BR-GR-02 | BE gán bãi tiếp nhận cho phiếu lập từ PO. Đích của GR mua từ giữ hộ được chọn lúc lập GR |
| BR-GR-03 | Hủy GR nháp cần lý do và `expectedPoVersion`. Hủy giải phóng lượng cam kết trên PO |
| BR-GR-04 | Ghi tồn cần quyền `goods_receipt_inspection:post`, GR `DRAFT` có dòng, PO còn `OPEN` hoặc `PARTIAL` |
| BR-GR-05 | Trước khi ghi tồn kiểm lại hạn mức: không dòng PO nào có `acceptanceHeadroom < 0` |
| BR-GR-06 | Dòng nhập trực tiếp phải khớp phiếu kiểm nguồn: phiếu `CONFIRMED` đúng hồ sơ hàng đến, dòng kiểm là `GOOD` + `ACCEPT`, cùng lô, cùng sản phẩm, cùng `qtyBase`. Sai một điều kiện thì từ chối cả phiếu |
| BR-GR-07 | Ghi tồn cộng vào số dư `STORE` (chủ hàng là cửa hàng) theo vị trí, lô và chất lượng, tại khu tập kết `STAGING` (09/12/2026, trước đó bãi `RECEIVING`). Lượng chia theo phần bao gói (`SEALED`, `OPEN`, `LOOSE`) và tổng các phần phải bằng lượng nhập. Sinh một giao dịch tồn `PURCHASE_RECEIPT` |
| BR-GR-08 | Khóa và kiểm vị trí: kho và vị trí hoạt động, không bị khóa kiểm kê. Kiểm sức chứa thể tích sau khi cộng. Vượt sức chứa hoặc sai quy cách thì cả lệnh ghi tồn bị từ chối |
| BR-GR-09 | Sau ghi tồn: GR `POSTED` (ghi `stockTransactionId`, `postedBy`, `postedAt`, `receivedAt`). PO được tính lại theo BR-PO-10 và BR-PO-11 trong cùng transaction |
| BR-GR-10 | Hàng ghi tồn ở bãi tiếp nhận. Hệ thống sinh yêu cầu và nhiệm vụ cất hàng, giao cho người nhập để chọn ô lưu trữ |

## 7. Hàng giữ hộ nhà cung cấp (GH)

Hàng không `GOOD` (hoặc dòng chọn `CUSTODY`) không thuộc sở hữu cửa hàng. Hàng nằm trong số dư chủ hàng `SUPPLIER`, tách khỏi tồn của cửa hàng. Phiếu giữ hộ (`CRCV`): `DRAFT` → `POSTED` → `REVERSED`, hoặc `DRAFT` → `CANCELLED`. Code: [custody.service.js](../../../src/modules/custody/custody.service.js), [custody-stock.js](../../../src/modules/custody/custody-stock.js).

| Mã | Quy tắc |
| --- | --- |
| BR-GH-01 | Phiếu giữ hộ đã có tiếp tục qua quy trình giữ hộ. Chỉ hủy được khi `DRAFT`, loại chủ hàng `SUPPLIER` |
| BR-GH-02 | Ghi tồn giữ hộ cần quyền `goods_receipt_inspection:post`. Mỗi dòng có đúng một vị trí, loại `CUSTODY` hoặc `QUARANTINE` trong kho của phiếu |
| BR-GH-03 | Dòng phải khớp dòng kiểm nguồn: phiếu kiểm `CONFIRMED` cùng kho, quyết định `CUSTODY`, nhà cung cấp của hàng đến trùng chủ hàng, cùng lô, sản phẩm và `qtyBase` |
| BR-GH-04 | Ghi tồn giữ hộ cộng vào số dư chủ hàng `SUPPLIER` theo chất lượng đã kiểm, có kiểm sức chứa như GR. Người bàn giao (`handedOverBy`) là tùy chọn |
| BR-GH-05 | Các lệnh dưới đây chỉ áp dụng cho phiếu giữ hộ `POSTED` của nhà cung cấp, và chỉ trên lượng **chưa cam kết**. Lượng đã cam kết là tổng các GR, phiếu trả giữ hộ chưa hủy hoặc đảo, cộng các phiếu trả nhà cung cấp đang xử lý. Vượt lượng chưa cam kết thì từ chối. Việc tính lượng khóa cùng khóa với lúc lập phiếu trả nhà cung cấp |
| BR-GH-06 | **Kiểm lại** (`goods_receipt_inspection:update`): bắt buộc có bằng chứng. Sinh phiếu kiểm mới `CONFIRMED` với quyết định `CUSTODY` và chất lượng mới. Không đổi tồn |
| BR-GH-07 | **Chốt quyết định** (`purchase_custody:decide`, Kế toán): bắt buộc bằng chứng và lý do. Quyết định `ACCEPT` (nhận sở hữu) hoặc `RETURN` (trả nhà cung cấp). `ACCEPT` chỉ cho dòng có kết quả `GOOD` (kết quả kiểm gốc hoặc kiểm lại) và lượng không vượt lượng đã kiểm. Quyết định ghi `ApprovalHistory` và nâng phiên bản phiếu giữ hộ |
| BR-GH-08 | **Thực hiện** (`purchase_custody:execute`, nhân viên kho): quyết định phải đúng phiếu, đúng hành động và đúng phiên bản (`subjectRevision + 1 = version` hiện tại). Lượng không vượt lượng đã chốt trong quyết định. Tồn nguồn phải là số dư `SUPPLIER` đúng chủ hàng và đúng kho |
| BR-GH-09 | Thực hiện `ACCEPT` sinh GR `DRAFT` liên kết số dư giữ hộ (`custodyBalanceId`), cần PO còn mở và còn `acceptanceHeadroom`, bãi nhận loại `STAGING` (09/12/2026, trước đó `RECEIVING`). Khi ghi GR này, hàng chuyển chủ hàng từ `SUPPLIER` sang `STORE` tại bãi nhận. Dòng này không cần phiếu kiểm gốc `GOOD + ACCEPT` |
| BR-GH-10 | Thực hiện `RETURN` sinh phiếu trả giữ hộ (`CREL`) `DRAFT`. Ghi phiếu trả (`purchase_custody:execute`, có tên người nhận) chuyển hàng ra khỏi tồn giữ hộ, kiểm sức chứa, phiếu `POSTED`. Không cần PO còn mở |

## 8. Đảo phiếu nhập (DP)

Áp dụng cho GR và phiếu giữ hộ `POSTED`. Đảo sinh chứng từ đảo (`REV`) và một giao dịch tồn `REVERSAL` trỏ về giao dịch gốc. Code: [stock-reversal.service.js](../../../src/modules/stock-reversals/stock-reversal.service.js).

| Mã | Quy tắc |
| --- | --- |
| BR-DP-01 | Cần cả hai quyền `goods_receipt_inspection:reverse` và `goods_receipt_inspection:post`. Cần lý do. Bằng chứng tùy chọn. Cần `expectedVersion` của phiếu và, với GR, `expectedPoVersion` |
| BR-DP-02 | Chỉ đảo chứng từ `POSTED`, giao dịch tồn gốc có dòng biến động, chưa từng bị đảo. Phiếu giữ hộ chỉ đảo khi chủ hàng là nhà cung cấp |
| BR-DP-03 | Không đảo khi còn chứng từ phụ thuộc chưa hủy, chưa từ chối, chưa đảo, tham chiếu phiếu này qua `sources`. Với phiếu giữ hộ, GR sinh từ hàng giữ hộ phải xử lý trước: GR nháp thì hủy, GR đã ghi thì đảo |
| BR-DP-04 | Mỗi số dư bị trừ phải thuộc đúng kho của phiếu và không có: lệnh chuyển kho đang mở (`DRAFT`, `OPEN`, `PARTIAL`) dùng số dư đó, phiên kiểm kê đếm tại vị trí đó sau thời điểm ghi tồn, hạn chế (hold) khiếm khuyết đang hiệu lực |
| BR-DP-05 | Lượng đảo không được vượt lượng **tự do** của số dư (tồn vật lý trừ giữ chỗ, lệnh chuyển chờ, phần bị giữ). Hàng của phiếu đã bị chuyển, xuất hoặc mở thùng thì không đảo được |
| BR-DP-06 | Đảo phiếu có `custodyBalanceId` trả hàng về số dư giữ hộ của nhà cung cấp, không đưa về tồn sạch |
| BR-DP-07 | Sau đảo: phiếu `REVERSED`. Với GR, PO được tính lại trạng thái (BR-PO-10), **trừ** PO đang `CLOSED` giữ nguyên `CLOSED` cho đến khi Kế toán mở lại (BR-PO-16) |
| BR-DP-08 | Có lệnh kiểm tra trước (`reversal-preflight`) trả `eligible` và lý do chưa đảo được, không ghi dữ liệu |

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
| PO | `DRAFT`, `OPEN` → `CANCELLED` | Hủy | Chưa nhận, chưa chốt thiếu |
| PO | `OPEN` → `PARTIAL` | Ghi GR | Còn lượng phải nhận |
| PO | `OPEN`, `PARTIAL` → `COMPLETED` | Ghi GR | Nhận đủ, không chốt thiếu |
| PO | `OPEN`, `PARTIAL` → `CLOSED` | Ghi GR hoặc chốt thiếu | Hết lượng phải nhận, có chốt thiếu |
| PO | `CLOSED` → `OPEN` / `PARTIAL` | Mở lại | Còn lượng phải nhận sau đảo |
| Phiếu nhập kho | `DRAFT` → `CONFIRMED` | Nhập kho | Cùng transaction ghi GR `POSTED` và tồn tại bãi tiếp nhận |
| Phiếu nhập kho | `DRAFT` → `CANCELLED` | Hủy | Có lý do |
| GR, phiếu giữ hộ | `DRAFT` → `POSTED` | Ghi tồn | Khớp nguồn, đủ sức chứa |
| GR, phiếu giữ hộ | `DRAFT` → `CANCELLED` | Hủy | Có lý do |
| GR, phiếu giữ hộ | `POSTED` → `REVERSED` | Đảo | BR-DP-01 đến BR-DP-06 |

## 10. Điểm cần lưu ý và chưa chốt

| Mục | Hiện trạng trong code | Ghi chú |
| --- | --- | --- |
| Quyền chốt thiếu PO | Chốt thiếu và gắn bằng chứng dùng `purchase_order:update` trên PO từ RR hoặc `purchase_order:direct` trên PO độc lập | `purchase_order:approve_exception` còn trong catalogue nhưng không còn code BE nào kiểm. Gỡ khỏi catalogue hay không chưa chốt. [Cấu hình quyền](../09_phat_trien/PURCHASE_FLOW_PERMISSIONS.md#quyền-po-độc-lập) |
| Quyền đảo phiếu | Catalogue có `stock_reversal:approve` (Owner, "duyệt độc lập") nhưng lệnh đảo kiểm `reverse` và `post`, cả hai gán cho nhân viên kho. Không có bước Owner duyệt | Người ghi và người đảo có thể là cùng một người. Cần xác nhận với người dùng đây có phải chủ ý |
| Nháp và hạn mức PO | Hai nháp có thể cùng ghi một lượng PO còn lại | Lệnh Nhập kho kiểm lại hạn mức với dữ liệu hiện tại |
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

Tài liệu này được lập bằng cách đọc code, **chưa chạy test hay API** trong lượt viết. Lượt cập nhật 08/12/2026 đối chiếu plan đổi luồng với code BE (`receiveInspection`, `isRrPo`, `canSeePrices`, quyền RR trong catalogue) và không chạy lại test; kết quả test của từng phase ghi ở [change_logs](../../change_logs.md). Các ca kiểm thử đã có nằm ở [TEST_CASES_UI_RR_PO_KiemHang_NhapHang.md](../../../../TEST_CASES_UI_RR_PO_KiemHang_NhapHang.md) và [bộ ca kiểm thử UI](../../../../docs/rr-po-nhap-hang/test/test-cases.md). Khi code đổi quy tắc ở các module trên, cập nhật file này cùng lượt (xem [DOCUMENTATION_RULES](../../DOCUMENTATION_RULES.md)).
