# Quy tắc nghiệp vụ: luồng mua hàng và nhập hàng (BF-01)

Ngày lập: 02/12/2026. Phạm vi: Yêu cầu bổ sung (RR) → Đơn mua hàng (PO) → Hàng đến và phiếu kiểm nhận → Phiếu nhập mua (GR) và hàng giữ hộ nhà cung cấp → Đảo phiếu nhập.

Nguồn đối chiếu: mã nguồn `be/` tại checkout ngày 02/12/2026 (các module `replenishments`, `purchase-orders`, `goods-inspections`, `goods-receipts`, `custody`, `stock-reversals` và `shared/utils/purchase-core.js`). Tài liệu này mô tả **hành vi code đang thực thi**. Quyết định nghiệp vụ của người dùng được ghi kèm ngày quyết định (ví dụ BR-PO-18). Quy tắc ghi "chưa triển khai" là quyết định đã chốt nhưng code chưa làm. Danh sách quyết định sau buổi review 02/12/2026 và lý do: [WMSD_Quyet_dinh_mua_nhap_hang_2026-12-02.md](WMSD_Quyet_dinh_mua_nhap_hang_2026-12-02.md). Chỗ nào code và catalogue quyền lệch nhau được ghi ở [mục 10](#10-điểm-cần-lưu-ý-và-chưa-chốt). Quy tắc quy đổi đơn vị, làm tròn, tính tiền kèm ví dụ số nằm ở [quy tắc nghiệp vụ và quy đổi](../../../../docs/rr-po-nhap-hang/quy-tac-nghiep-vu-va-quy-doi.md) và [luồng code](../../../../docs/rr-po-nhap-hang/luong-code.md). File này không lặp lại các công thức đó.

Mã quy tắc `BR-<nhóm>-<số>` dùng để tham chiếu từ test case và báo cáo. Nhóm: `RR`, `PO`, `KH` (kiểm hàng), `GR` (phiếu nhập mua), `GH` (giữ hộ), `DP` (đảo phiếu), `CM` (quy tắc chung).

## 1. Tổng quan

```text
RR (DRAFT → SUBMITTED → APPROVED)
  └─ PO (DRAFT → OPEN → PARTIAL → COMPLETED | CLOSED)        1 RR có thể có nhiều PO
       └─ Hàng đến (ARR) + Phiếu kiểm (INS)                  tạo cùng lúc, DRAFT → CONFIRMED / RECORDED
            ├─ Phiếu nhập mua (GR, DRAFT → POSTED)           dòng GOOD + ACCEPT, ghi tồn STORE tại bãi RECEIVING
            └─ Phiếu giữ hộ (CRCV, DRAFT → POSTED)           dòng CUSTODY, ghi tồn thuộc NCC
                 ├─ Quyết định ACCEPT → GR mới (nhận sở hữu)
                 └─ Quyết định RETURN → Phiếu trả giữ hộ (CREL)
Đảo phiếu (REV) áp dụng cho GR hoặc CRCV đã POSTED
```

| Vai trò | Quyền chính trong luồng |
| --- | --- |
| Nhân viên kho (`WAREHOUSE`) | Lập, sửa, gửi RR của mình. Lập, sửa, xác nhận, hủy phiếu kiểm. Ghi tồn GR và phiếu giữ hộ. Đảo phiếu. Lập GR hoặc phiếu trả từ quyết định giữ hộ |
| Nhân viên bán hàng (`SALES`) | Lập, sửa, gửi RR của mình |
| Chủ cửa hàng (`OWNER`) | Duyệt, yêu cầu sửa, từ chối RR. Hủy RR đã duyệt. Xem toàn bộ chứng từ mua và giá |
| Kế toán (`ACCOUNTANT`) | Lập, sửa, phát hành, hủy, hoãn ngày, chốt thiếu, mở lại PO. Chốt quyết định xử lý hàng giữ hộ. Xem giá |

Bộ quyền gốc: [permissions.data.js](../../../src/seeds/data/permissions.data.js#L36). Mỗi chứng từ có trạng thái `workflowStatus`, phiên bản `version` và mã chứng từ cấp trong transaction (xem [DOCUMENT_IDENTITIES](../08_api/DOCUMENT_IDENTITIES.md)).

## 2. Quy tắc chung (CM)

| Mã | Quy tắc |
| --- | --- |
| BR-CM-01 | Mọi lệnh ghi chạy trong một transaction qua `command()`: kiểm quyền, kiểm phạm vi kho, kiểm `expectedVersion`, lưu kết quả theo `operationKey`. Gửi lại cùng người, loại lệnh, chứng từ và nội dung thì nhận kết quả cũ. Lệch phiên bản thì bị từ chối ([document-command.js](../../../src/shared/utils/document-command.js)) |
| BR-CM-02 | Lệnh chốt kiểm, ghi tồn GR, nhận sở hữu từ hàng giữ hộ, đảo GR, hủy GR nháp đều kèm `expectedPoVersion`. PO phải còn `OPEN` hoặc `PARTIAL` ([purchase-core.js::activePo](../../../src/shared/utils/purchase-core.js#L79)) |
| BR-CM-03 | Nhân viên kho chỉ thao tác chứng từ thuộc kho được giao. Owner và Kế toán xem được mọi kho. Kế toán đọc chứng từ nhận hàng không bị chặn theo kho ([purchaseWarehouseFilter, findPurchase](../../../src/shared/utils/purchase-core.js#L32)) |
| BR-CM-04 | Số lượng nghiệp vụ dùng đơn vị gốc (`qtyBase`), dạng số thập phân chính xác. Sản phẩm `wholeBaseUnits` chỉ nhận số nguyên. Đơn vị thùng luôn là số nguyên |
| BR-CM-05 | Chứng từ chỉ sửa khi `DRAFT`. Chứng từ đã ghi không sửa tại chỗ. Muốn thay đổi phải đảo hoặc lập chứng từ thay thế |
| BR-CM-06 | Giá và thành tiền của PO, GR chỉ trả về cho `OWNER` và `ACCOUNTANT`. Các vai trò khác bị che ([redactPrices](../../../src/modules/sales-orders/sales-read.service.js)) |
| BR-CM-07 | Bằng chứng đính kèm (`evidenceIds`) phải thuộc đúng chứng từ đích, ở trạng thái `ATTACHED`, không trùng ([evidenceFor](../../../src/shared/utils/purchase-core.js#L63)) |
| BR-CM-08 | **Hiển thị số lượng** (quyết định 02/12/2026, triển khai 05/12/2026 cho RR, PO, kiểm hàng, phiếu nhập): hiển thị "X thùng + Y viên", phần viên chỉ hiện khi thùng bị lẻ. Số viên/thùng lấy theo lô của dòng, rồi `packagingSnapshot`, rồi `fallbackPiecesPerCarton` (lô mới nhất còn tồn trong kho, không có thì lô mới nhất của sản phẩm). Không hiển thị m². Hàm định dạng chung `formatCartons` ở FE. Màn hình tồn kho chưa đổi (module khác) |

## 3. Yêu cầu bổ sung hàng (RR)

Trạng thái: `DRAFT` → `SUBMITTED` → `APPROVED` | `REJECTED`, hoặc về lại `DRAFT` khi bị yêu cầu sửa. Nhánh phụ: `CANCELLED`, `CLOSED` (chỉ từ `APPROVED`). Code: [replenishment.commands.js](../../../src/modules/replenishments/replenishment.commands.js).

| Mã | Quy tắc |
| --- | --- |
| BR-RR-01 | Chỉ `WAREHOUSE` và `SALES` lập RR. Người lập chỉ thấy RR do mình lập |
| BR-RR-02 | Kho phải đang hoạt động và thuộc phạm vi người lập. Sau khi cấp mã RR không đổi kho. Muốn đổi thì hủy và lập RR mới |
| BR-RR-03 | Ngày cần hàng không được trước hôm nay theo giờ Việt Nam. Ngày đã lưu giữ nguyên thì không bị kiểm lại |
| BR-RR-04 | Mỗi dòng có một nguồn nhu cầu: `SALES_SHORTAGE`, `STOCKTAKE_LOW_STOCK`, `STOCK_THRESHOLD` hoặc `MANUAL_OTHER`. Dòng đã gắn chứng từ nguồn không đổi nguồn. Muốn đổi thì xóa dòng và thêm dòng mới |
| BR-RR-05 | Hệ thống đánh giá từng dòng (tồn khả dụng, RR đang xử lý, PO đang về). Dòng bị cảnh báo chỉ lưu hoặc gửi được khi người lập xác nhận nhu cầu độc lập và nhập lý do giải trình |
| BR-RR-06 | Chỉ người lập được gửi RR `DRAFT`, và sửa RR `DRAFT` hoặc `SUBMITTED` (BR-RR-14). RR đã có PO liên kết thì không sửa |
| BR-RR-07 | Khi gửi, hệ thống đánh giá lại nghiêm ngặt phiên bản nguồn và lưu bản chụp nội dung gửi duyệt (`submissions`). Sản phẩm phải còn hoạt động |
| BR-RR-08 | Duyệt cần quyền `replenishment_request:approve` (Owner), người duyệt **khác** người lập, RR đang `SUBMITTED`, có căn cứ quyết định |
| BR-RR-09 | Duyệt là duyệt toàn bộ phiếu: phải xét **mọi** dòng và lượng duyệt mỗi dòng bằng đúng lượng đề nghị (quyết định 03/12/2026, thay quy tắc duyệt giảm H01 cho quyết định mới). Lệch lượng thì từ chối lệnh, RR vẫn `SUBMITTED`; muốn đổi lượng dùng "Yêu cầu sửa". Quyết định duyệt giảm đã có giữ nguyên lượng, lý do và hạn mức PO |
| BR-RR-10 | Từ chối ghi lượng duyệt mọi dòng bằng 0. Mỗi quyết định ghi `ApprovalHistory`. RR lưu `latestDecisionId` và `approvedRevision` |
| BR-RR-11 | Hủy RR cần lý do và chưa có PO liên kết. RR `DRAFT` hoặc `SUBMITTED`: chỉ người lập hủy. RR `APPROVED`: chỉ Owner hủy. RR `REJECTED` không hủy |
| BR-RR-12 | Đóng RR chỉ từ `APPROVED`, cần lý do, và không còn PO nháp của RR. Người đóng có quyền duyệt RR, hoặc có cả quyền lập PO và quyền đọc RR. RR đóng thì không cấp hạn mức cho PO mới. PO đã phát hành vẫn nhận hàng bình thường |
| BR-RR-13 | **Tách "Yêu cầu sửa" và "Từ chối"** (quyết định 02/12/2026, 03/12/2026): người duyệt có ba lựa chọn. Duyệt → `APPROVED`. Yêu cầu sửa → `DRAFT` (không thêm trạng thái mới), giữ nguyên mã RR, không ghi lượng duyệt; người lập sửa và gửi duyệt lại. Từ chối → `REJECTED`, trạng thái cuối, không sửa. Mỗi quyết định đều có lý do và ghi `ApprovalHistory`. Lần gửi lại vẫn qua BR-RR-07 và BR-RR-08 |
| BR-RR-14 | **Sửa RR đang chờ duyệt** (quyết định 02/12/2026): người lập được sửa RR `SUBMITTED` khi chưa có quyết định. Lưu là gửi lại: hệ thống đánh giá lại nguồn, lưu thêm bản chụp `submissions` và tăng version. RR vẫn `SUBMITTED`. Lượt duyệt dựa trên bản cũ bị từ chối do lệch `expectedVersion` |

## 4. Đơn mua hàng (PO)

Trạng thái: `DRAFT` → `OPEN` → `PARTIAL` → `COMPLETED` hoặc `CLOSED`. Nhánh phụ: `CANCELLED` (từ `DRAFT` hoặc `OPEN`). Code: [purchase-order.commands.js](../../../src/modules/purchase-orders/purchase-order.commands.js), [purchase-order.service.js](../../../src/modules/purchase-orders/purchase-order.service.js).

**Bối cảnh nghiệp vụ (quyết định của người dùng ngày 02/12/2026):** PO trong hệ thống là **bản ghi nội bộ của thỏa thuận đã chốt** với nhà cung cấp, không phải chứng từ gửi cho nhà cung cấp. Trình tự thực tế:

1. RR được duyệt cho biết cần mua mặt hàng nào, bao nhiêu.
2. Kế toán làm việc với nhà cung cấp **ngoài hệ thống** (điện thoại, Zalo, báo giá giấy) để chốt số lượng, đơn giá và ngày giao.
3. Sau khi hai bên đã chốt, Kế toán mới lập PO trong hệ thống và nhập đúng số lượng, giá đã thỏa thuận.

Hệ thống không gửi PO, không in PO cho nhà cung cấp và không có bước nhà cung cấp xác nhận. "Phát hành" (`DRAFT → OPEN`) nghĩa là chốt PO nội bộ để kho bắt đầu nhận hàng theo PO đó.

### 4.1. Lập, sửa, phát hành

| Mã | Quy tắc |
| --- | --- |
| BR-PO-01 | Kế toán lập PO từ RR `APPROVED`. Một PO thuộc đúng một RR và đúng một kho. Nhà cung cấp phải `ACTIVE`, kho phải hoạt động |
| BR-PO-02 | Mỗi dòng PO trỏ một dòng RR (`rrLineId`) kèm `approvalId` là quyết định duyệt **mới nhất** của đúng bản duyệt (`approvedRevision`). Một PO chỉ có một dòng cho mỗi dòng RR. Một RR có thể sinh nhiều PO, kể cả khác nhà cung cấp |
| BR-PO-03 | Hạn mức mỗi dòng RR: tổng `qtyBase` trên mọi PO chưa hủy (kể cả nháp) không vượt lượng duyệt, trừ ngoại lệ làm tròn theo thùng: phần vượt phải nhỏ hơn hệ số thùng của ít nhất một dòng đặt nguyên thùng. Dòng RR đã được lập đủ thì không thêm dòng PO mới. Dòng thêm hoặc tăng lượng dùng hệ số thùng của chính nó, không mượn thùng của PO khác. Công thức chi tiết: [mục 3.1 tài liệu quy đổi](../../../../docs/rr-po-nhap-hang/quy-tac-nghiep-vu-va-quy-doi.md#31-hạn-mức-đặt-theo-từng-dòng-rr) |
| BR-PO-04 | Lượng đặt phải lớn hơn 0 sau quy đổi, tối đa 6 chữ số thập phân. Thùng và sản phẩm đếm nguyên phải là số nguyên. Sản phẩm phải còn hoạt động |
| BR-PO-05 | Mỗi dòng có đơn vị tính giá (`priceUnit`), hệ số (`priceUnitsPerBase`) và `lineAmount = round6(đơn giá × qtyBase × hệ số)`. Tổng PO là tổng các `lineAmount`. Tiền tệ chỉ nhận `VND` |
| BR-PO-06 | Ngày dự kiến giao không được trước hôm nay, trừ khi giữ nguyên ngày đã lưu |
| BR-PO-07 | Chỉ sửa trực tiếp PO `DRAFT`. Không đổi RR nguồn của PO, không đổi nguồn của dòng đã lưu. Dòng sửa mà bỏ trống đơn vị thì giữ đơn vị cũ |
| BR-PO-08 | Phát hành (`DRAFT → OPEN`) kiểm lại toàn bộ: PO có dòng, RR vẫn `APPROVED` đúng `approvedRevision`, quyết định duyệt còn hiệu lực, hạn mức từng dòng, mỗi dòng có đơn vị và hệ số tính giá dương, sản phẩm, nhà cung cấp và kho còn hoạt động. Ghi `issuedAt` |
| BR-PO-09 | Tạo, sửa, phát hành, hủy PO và đóng, hủy RR cùng "chạm" bản ghi RR để các thao tác đồng thời trên một RR xung đột với nhau thay vì cùng thành công |
| BR-PO-18 | PO chỉ lập **sau khi** đã chốt với nhà cung cấp ngoài hệ thống. Số lượng, đơn vị, đơn giá và ngày dự kiến giao trên PO là số đã thỏa thuận, không phải số đề xuất để thương lượng. PO không được gửi cho nhà cung cấp qua hệ thống (quyết định 02/12/2026) |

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
| BR-PO-12 | Phiếu kiểm nháp không giữ lượng PO. GR nháp (sinh khi chốt kiểm) mới giữ lượng và làm giảm `acceptanceHeadroom` |

### 4.3. Vận hành PO đã phát hành

| Mã | Quy tắc |
| --- | --- |
| BR-PO-13 | **Hoãn ngày giao**: PO `OPEN` hoặc `PARTIAL`, ngày mới không trước hôm nay, bắt buộc có lý do, ghi vào nhật ký kiểm toán (giá trị trước và sau) |
| BR-PO-14 | **Chốt thiếu**: PO `OPEN` hoặc `PARTIAL`, không còn phiếu kiểm nháp nào của PO, lượng chốt mỗi dòng không vượt `còn phải nhận − đã cam kết`, đúng tính nguyên của đơn vị gốc, không trùng dòng. Do Kế toán làm một bước, không cần Owner duyệt, bằng chứng tùy chọn (quyết định 16/11/2026). Có lý do. Cộng dồn vào `cancelledRemainderQtyBase`. Khi mọi dòng hết lượng phải nhận thì PO `CLOSED` |
| BR-PO-15 | Chốt thiếu không hoàn tác bằng thao tác riêng. Phần chốt thiếu vẫn tính vào hạn mức RR (lượng đặt ban đầu được giữ) |
| BR-PO-16 | **Mở lại**: chỉ PO `CLOSED` còn lượng phải nhận dương, thường sau khi đảo GR (quyết định 23/11/2026). Chỉ phần lượng bị đảo nhận lại được, phần đã chốt thiếu vẫn đóng. Trạng thái về `OPEN` hoặc `PARTIAL` theo BR-PO-10 |
| BR-PO-17 | **Hủy**: chỉ PO `DRAFT` hoặc `OPEN`, chưa chốt thiếu dòng nào, chưa có hàng đến hay GR liên kết (kể cả nháp). Cần lý do. PO hủy gỡ liên kết `replenishmentRequestId` để giải phóng hạn mức RR, lịch sử vẫn nằm trong `sources[]` |
| BR-PO-19 | **Đưa PO về nháp** (quyết định 02/12/2026): PO `OPEN` được đưa về `DRAFT` khi mọi hàng đến và phiếu nhập liên kết đều đã `CANCELLED`, chưa chốt thiếu, và RR nguồn vẫn `APPROVED` (RR đã đóng thì PO nháp không sửa hay phát hành lại được). Bắt buộc có lý do, ghi nhật ký, xóa `issuedAt`, giữ mã PO. Sau đó sửa và phát hành lại theo BR-PO-07, BR-PO-08. PO đã nhận một phần thì không sửa: giao thiếu dùng chốt thiếu (BR-PO-14), mua thêm lập PO mới, giá không đổi sau khi đã nhập kho |

## 5. Hàng đến và kiểm nhận (KH)

Mỗi lần kiểm tạo đồng thời một hồ sơ **hàng đến** (`ARR`) và một **phiếu kiểm** (`INS`). Trạng thái phiếu kiểm: `DRAFT` → `CONFIRMED` | `CANCELLED`. Hồ sơ hàng đến: `DRAFT` → `RECORDED` | `CANCELLED`. Phiếu kiểm `CONFIRMED` có thêm một nhãn xử lý suy ra từ GR và phiếu giữ hộ của nó (BR-KH-22), không lưu thành trạng thái. Code: [goods-inspection.service.js](../../../src/modules/goods-inspections/goods-inspection.service.js), [goods-inspection.validation.js](../../../src/modules/goods-inspections/goods-inspection.validation.js).

### 5.1. Lập và sửa phiếu kiểm nháp

| Mã | Quy tắc |
| --- | --- |
| BR-KH-01 | Chỉ kiểm cho PO `OPEN` hoặc `PARTIAL`, `expectedPoVersion` khớp, và PO không còn phiếu kiểm "Cần kiểm lại" (BR-KH-23, chưa triển khai). Lập phiếu kiểm khóa dòng PO để thao tác chốt thiếu hoặc hủy PO đồng thời bị xung đột |
| BR-KH-02 | Quyền lập: `goods_receipt_inspection:create`. Quyền sửa, xác nhận, hủy: `goods_receipt_inspection:update`. Đều thuộc nhân viên kho, trong kho của PO |
| BR-KH-03 | Thời điểm đến không ở tương lai, và không trước ngày sản xuất của lô theo lịch Việt Nam |
| BR-KH-04 | Phiếu có từ 1 đến 100 dòng. Mỗi dòng gắn một dòng PO và gửi `lotId` của **lô thực nhận đã xác minh** (`VERIFIED`) đúng sản phẩm. Lô chọn ở RR không ràng buộc lô thực nhận. Nhiều dòng kiểm có thể cùng tham chiếu một dòng PO để ghi các lô hoặc tình trạng khác nhau |
| BR-KH-05 | Chất lượng (`qualityCode`): `GOOD`, `DAMAGED`, `PENDING`, `BLOCKED`. Quyết định sở hữu (`ownershipDecision`): `ACCEPT`, `CUSTODY`, `REJECT`. Tình trạng bao bì: `SEALED`, `LOOSE`, `OPENED`, `TORN`, `UNKNOWN` |
| BR-KH-06 | Hàng không `GOOD` **bắt buộc** `CUSTODY` (tạm giữ chờ trả nhà cung cấp). `ACCEPT` chỉ dành cho `GOOD`. `REJECT` chỉ đi với `GOOD` và không sinh chứng từ nào |
| BR-KH-07 | Nhân viên đếm theo thùng nguyên hoặc đơn vị gốc, không đếm theo đơn vị PO (như m²). Số thùng là số nguyên, phần lẻ ghi ở dòng riêng theo đơn vị gốc. Hàng `LOOSE` phải theo đơn vị gốc đếm rời |
| BR-KH-08 | Dòng `SEALED` phải có `qtyBase` là bội của số viên/thùng của lô. Phần lẻ ghi dòng riêng là `LOOSE` |
| BR-KH-09 | Bãi tiếp nhận (`receivingLocationId`) chỉ chọn cho dòng `ACCEPT`, phải là vị trí loại `RECEIVING` trong kho của PO |
| BR-KH-10 | Sửa nháp: cả phiếu kiểm và hồ sơ hàng đến phải còn `DRAFT`, PO còn mở, không đổi dòng PO nguồn của dòng đã lưu. Nội dung sửa thay toàn bộ dòng |
| BR-KH-11 | Hủy nháp cần lý do. Hủy phiếu kiểm cũng hủy hồ sơ hàng đến đang `DRAFT` đi kèm |
| BR-KH-20 | **Chọn hoặc tạo lô bằng modal** (quyết định 02/12/2026, triển khai 04/12/2026): nhân viên nhập "số lô in trên thùng". Hệ thống tìm theo sản phẩm của dòng + số lô (bỏ khoảng trắng thừa, không phân biệt hoa thường). Lô đã có: hiện tông màu, cỡ gạch, số viên/thùng để so với nhãn thùng trước khi chọn. Lô chưa có: hiện các trường thông tin lô, tông màu và cỡ gạch bắt buộc, nhấn Lưu thì tạo lô và chọn cho dòng kiểm. Không dòng nào được chọn lô sẵn, kể cả khi sản phẩm chỉ có một lô. API tạo lô lưu mã chữ hoa sau khi gộp khoảng trắng thừa, chặn số lô trùng không phân biệt hoa thường (409) và bắt buộc tông màu, cỡ gạch với lô `VERIFIED` |

### 5.2. Xác nhận phiếu kiểm

| Mã | Quy tắc |
| --- | --- |
| BR-KH-12 | Chỉ xác nhận phiếu `DRAFT` có dòng, PO còn mở, `expectedPoVersion` khớp |
| BR-KH-13 | Mỗi dòng `ACCEPT` phải có đúng một vị trí nhập (`destinations`) loại `RECEIVING` trong kho PO. Số vị trí bằng số dòng `ACCEPT`, không trùng dòng |
| BR-KH-14 | Cộng dồn lượng `ACCEPT` theo từng dòng PO không vượt `acceptanceHeadroom`. Vượt thì từ chối toàn bộ lệnh |
| BR-KH-15 | Kết quả sinh ra trong **cùng một transaction**: một GR `DRAFT` chứa mọi dòng `ACCEPT`, và một phiếu giữ hộ `DRAFT` (loại `SUPPLIER`, chủ hàng là nhà cung cấp của PO) chứa mọi dòng `CUSTODY`. Dòng `REJECT` không sinh gì |
| BR-KH-16 | Sau khi xác nhận: phiếu kiểm `CONFIRMED`, hàng đến `RECORDED`. Tồn kho **chưa** thay đổi. Tồn chỉ đổi khi ghi GR hoặc phiếu giữ hộ |

### 5.3. Thay thế kết quả kiểm đã xác nhận

| Mã | Quy tắc |
| --- | --- |
| BR-KH-17 | Chỉ thay phiếu `CONFIRMED`, qua tạo phiếu kiểm mới (kèm hồ sơ hàng đến mới) tham chiếu `previousInspectionId` và có lý do. Chỉ dùng khi GR hoặc phiếu giữ hộ đã ghi tồn rồi đảo: không còn phiếu `DRAFT`/`POSTED` và có ít nhất một phiếu `REVERSED` (quyết định 03/12/2026). Còn lại dùng mở lại phiếu kiểm (BR-KH-21). Phiếu được xét là GR và phiếu giữ hộ sinh trực tiếp từ phiếu kiểm, như BR-KH-22 (quyết định 04/12/2026, chưa triển khai: code hiện còn tính cả GR nhận sở hữu từ hàng giữ hộ) |
| BR-KH-18 | Phiếu cũ chỉ được thay khi không còn chứng từ cản trở: GR chưa xử lý (nháp thì hủy, đã ghi thì đảo), phiếu giữ hộ chưa xử lý (nếu có GR sinh từ hàng giữ hộ thì xử lý GR trước), phiếu kiểm thay thế đã tồn tại, phiếu trả nhà cung cấp đã vượt `DRAFT` |
| BR-KH-19 | Hệ thống trả danh sách chứng từ cản trở kèm hành động cần làm (`blockers`) qua lệnh kiểm tra trước (preflight) |
| BR-KH-21 | **Mở lại phiếu kiểm** (quyết định 02/12/2026, triển khai 04/12/2026): khi mọi GR và phiếu giữ hộ sinh từ phiếu kiểm đều `DRAFT` hoặc `CANCELLED` (kể cả khi không có phiếu nào), PO còn `OPEN`/`PARTIAL`, lệnh mở lại chạy trong một transaction: hủy GR nháp và phiếu giữ hộ nháp (có lý do), đưa phiếu kiểm và hồ sơ hàng đến về `DRAFT`, giữ nguyên mã phiếu kiểm. Xác nhận lại sinh GR mới. GR đã ghi tồn vẫn phải đảo phiếu. Phiếu trả nhà cung cấp chỉ lập từ phiếu đã ghi tồn nên không cần kiểm riêng |

Cách sửa một phiếu kiểm đã xác nhận, tại mỗi thời điểm chỉ có tối đa một cách:

| Trạng thái GR/CRCV phụ thuộc | Mở lại | Sửa kết quả kiểm |
| --- | --- | --- |
| Tất cả `DRAFT`/`CANCELLED`, hoặc không có phiếu nào (chỉ có dòng từ chối) | Được | Không |
| Có phiếu `POSTED` | Không | Không (đảo phiếu trước) |
| Không còn `DRAFT`/`POSTED`, có ít nhất một `REVERSED` | Không | Được |

Phiếu nhập đã đảo chỉ được ghi lại bằng "Sửa kết quả kiểm" trên phiếu kiểm cũ, không bằng đợt kiểm mới từ PO (BR-KH-23).

### 5.4. Nhãn xử lý và chặn ghi nhận trùng

Quyết định 04/12/2026 ([QĐ-09](WMSD_Quyet_dinh_mua_nhap_hang_2026-12-02.md#qđ-09-phiếu-nhập-đã-đảo-chỉ-ghi-lại-bằng-sửa-kết-quả-kiểm)), **chưa triển khai**.

| Mã | Quy tắc |
| --- | --- |
| BR-KH-22 | **Nhãn xử lý của phiếu kiểm `CONFIRMED`**: suy ra khi đọc từ GR và phiếu giữ hộ sinh trực tiếp từ phiếu kiểm, không lưu thành trạng thái, không đổi schema. Phiếu kiểm vẫn `CONFIRMED`. GR nhận sở hữu từ hàng giữ hộ (BR-GH-09) và phiếu trả giữ hộ (BR-GH-10) không làm đổi nhãn: chúng chỉ là chứng từ cản trở khi đảo phiếu giữ hộ (BR-DP-03). Nhãn lấy theo dòng đầu tiên khớp trong bảng dưới |
| BR-KH-23 | **Chặn đợt kiểm mới khi còn phiếu kiểm cần kiểm lại**: lệnh lập phiếu kiểm từ PO bị từ chối khi PO còn phiếu kiểm nhãn "Cần kiểm lại". Thông báo nêu mã các phiếu đó và hướng dẫn dùng "Sửa kết quả kiểm" (BR-KH-17). Không áp dụng cho phiếu kiểm sinh từ sửa kết quả kiểm hoặc kiểm lại hàng giữ hộ (BR-GH-06). Lần giao không có thật thì sửa kết quả kiểm với các dòng `REJECT`. Lần giao mới thật trên cùng PO phải chờ phiếu cũ được xử lý xong |

| Thứ tự | Điều kiện | Nhãn | Việc cần làm |
| --- | --- | --- | --- |
| 1 | Có phiếu kiểm thay thế chưa hủy trỏ về (`previousInspectionId`) | Đã thay bằng `<mã phiếu thay thế>` | Không. Phiếu cũ là lịch sử |
| 2 | Có ít nhất một phiếu `REVERSED` | Cần kiểm lại | Hủy phiếu còn nháp, đảo phiếu còn `POSTED`, rồi sửa kết quả kiểm (BR-KH-17, BR-KH-18) |
| 3 | Có phiếu và mọi phiếu đều `CANCELLED` | Cần mở lại | Mở lại phiếu kiểm (BR-KH-21) |
| 4 | Còn phiếu `DRAFT` | Chờ ghi tồn | Ghi tồn GR hoặc phiếu giữ hộ |
| 5 | Còn lại: mọi phiếu chưa hủy đều `POSTED`, hoặc phiếu kiểm không sinh phiếu nào (chỉ có dòng `REJECT`) | Hoàn tất | Không |

Lý do: sau khi đảo GR hoặc phiếu giữ hộ, hệ thống không phân biệt được đợt kiểm mới là ghi lại lần giao cũ hay là lần giao mới. Nếu cho phép cả đợt kiểm mới lẫn sửa phiếu cũ thì một lần giao bị ghi hai lần: lượng PO đã nhận và tồn tăng gấp đôi (giao 4 viên thành 8), hoặc hàng lỗi bị nhận giữ hộ hai lần khi phiếu giữ hộ cũ vẫn `POSTED`. Ví dụ: PO 8 viên, giao 4 viên, GR đã ghi rồi đảo. Phiếu kiểm cũ mang nhãn "Cần kiểm lại", lệnh lập đợt kiểm mới bị từ chối. Người dùng sửa kết quả kiểm 4 viên, ghi GR mới, PO đã nhận 4.

Trường hợp có GR ghi tồn và phiếu khác bị hủy riêng (ví dụ phiếu giữ hộ nháp bị hủy vì nhà cung cấp mang hàng lỗi về ngay) được tính là "Hoàn tất" theo dòng 5.

## 6. Phiếu nhập mua (GR)

Trạng thái: `DRAFT` → `POSTED` → `REVERSED`, hoặc `DRAFT` → `CANCELLED`. Code: [purchase-receipt.service.js](../../../src/modules/goods-receipts/purchase-receipt.service.js).

| Mã | Quy tắc |
| --- | --- |
| BR-GR-01 | GR chỉ được sinh từ xác nhận phiếu kiểm (dòng `GOOD` + `ACCEPT`) hoặc từ quyết định nhận sở hữu hàng giữ hộ (BR-GH-07). Không lập GR trực tiếp |
| BR-GR-02 | Khi `DRAFT`, được đổi bãi tiếp nhận từng dòng (`goods_receipt_inspection:update`). Bãi phải là vị trí `RECEIVING` trong kho của phiếu. Mỗi dòng chọn một bãi. Sau ghi tồn không đổi |
| BR-GR-03 | Hủy GR nháp cần lý do và `expectedPoVersion`. Hủy giải phóng lượng cam kết trên PO |
| BR-GR-04 | Ghi tồn cần quyền `goods_receipt_inspection:post`, GR `DRAFT` có dòng, PO còn `OPEN` hoặc `PARTIAL` |
| BR-GR-05 | Trước khi ghi tồn kiểm lại hạn mức: không dòng PO nào có `acceptanceHeadroom < 0` |
| BR-GR-06 | Dòng nhập trực tiếp phải khớp phiếu kiểm nguồn: phiếu `CONFIRMED` đúng hồ sơ hàng đến, dòng kiểm là `GOOD` + `ACCEPT`, cùng lô, cùng sản phẩm, cùng `qtyBase`. Sai một điều kiện thì từ chối cả phiếu |
| BR-GR-07 | Ghi tồn cộng vào số dư `STORE` (chủ hàng là cửa hàng) theo vị trí, lô và chất lượng, tại bãi `RECEIVING`. Lượng chia theo phần bao gói (`SEALED`, `OPEN`, `LOOSE`) và tổng các phần phải bằng lượng nhập. Sinh một giao dịch tồn `PURCHASE_RECEIPT` |
| BR-GR-08 | Khóa và kiểm vị trí: kho và vị trí hoạt động, không bị khóa kiểm kê. Kiểm sức chứa thể tích sau khi cộng. Vượt sức chứa hoặc sai quy cách thì cả lệnh ghi tồn bị từ chối |
| BR-GR-09 | Sau ghi tồn: GR `POSTED` (ghi `stockTransactionId`, `postedBy`, `postedAt`, `receivedAt`). PO được tính lại theo BR-PO-10 và BR-PO-11 trong cùng transaction |
| BR-GR-10 | Hàng đã ghi tồn nằm ở bãi tiếp nhận. Đưa lên vị trí lưu trữ bằng lệnh chuyển vị trí (BF03), không thuộc luồng này |

## 7. Hàng giữ hộ nhà cung cấp (GH)

Hàng không `GOOD` (hoặc dòng chọn `CUSTODY`) không thuộc sở hữu cửa hàng. Hàng nằm trong số dư chủ hàng `SUPPLIER`, tách khỏi tồn của cửa hàng. Phiếu giữ hộ (`CRCV`): `DRAFT` → `POSTED` → `REVERSED`, hoặc `DRAFT` → `CANCELLED`. Code: [custody.service.js](../../../src/modules/custody/custody.service.js), [custody-stock.js](../../../src/modules/custody/custody-stock.js).

| Mã | Quy tắc |
| --- | --- |
| BR-GH-01 | Phiếu giữ hộ chỉ sinh từ xác nhận phiếu kiểm. Chỉ hủy được khi `DRAFT`, loại chủ hàng `SUPPLIER` |
| BR-GH-02 | Ghi tồn giữ hộ cần quyền `goods_receipt_inspection:post`. Mỗi dòng có đúng một vị trí, loại `CUSTODY` hoặc `QUARANTINE` trong kho của phiếu |
| BR-GH-03 | Dòng phải khớp dòng kiểm nguồn: phiếu kiểm `CONFIRMED` cùng kho, quyết định `CUSTODY`, nhà cung cấp của hàng đến trùng chủ hàng, cùng lô, sản phẩm và `qtyBase` |
| BR-GH-04 | Ghi tồn giữ hộ cộng vào số dư chủ hàng `SUPPLIER` theo chất lượng đã kiểm, có kiểm sức chứa như GR. Người bàn giao (`handedOverBy`) là tùy chọn |
| BR-GH-05 | Các lệnh dưới đây chỉ áp dụng cho phiếu giữ hộ `POSTED` của nhà cung cấp, và chỉ trên lượng **chưa cam kết**. Lượng đã cam kết là tổng các GR, phiếu trả giữ hộ chưa hủy hoặc đảo, cộng các phiếu trả nhà cung cấp đang xử lý. Vượt lượng chưa cam kết thì từ chối. Việc tính lượng khóa cùng khóa với lúc lập phiếu trả nhà cung cấp |
| BR-GH-06 | **Kiểm lại** (`goods_receipt_inspection:update`): bắt buộc có bằng chứng. Sinh phiếu kiểm mới `CONFIRMED` với quyết định `CUSTODY` và chất lượng mới. Không đổi tồn |
| BR-GH-07 | **Chốt quyết định** (`purchase_custody:decide`, Kế toán): bắt buộc bằng chứng và lý do. Quyết định `ACCEPT` (nhận sở hữu) hoặc `RETURN` (trả nhà cung cấp). `ACCEPT` chỉ cho dòng có kết quả `GOOD` (kết quả kiểm gốc hoặc kiểm lại) và lượng không vượt lượng đã kiểm. Quyết định ghi `ApprovalHistory` và nâng phiên bản phiếu giữ hộ |
| BR-GH-08 | **Thực hiện** (`purchase_custody:execute`, nhân viên kho): quyết định phải đúng phiếu, đúng hành động và đúng phiên bản (`subjectRevision + 1 = version` hiện tại). Lượng không vượt lượng đã chốt trong quyết định. Tồn nguồn phải là số dư `SUPPLIER` đúng chủ hàng và đúng kho |
| BR-GH-09 | Thực hiện `ACCEPT` sinh GR `DRAFT` liên kết số dư giữ hộ (`custodyBalanceId`), cần PO còn mở và còn `acceptanceHeadroom`, bãi nhận loại `RECEIVING`. Khi ghi GR này, hàng chuyển chủ hàng từ `SUPPLIER` sang `STORE` tại bãi nhận. Dòng này không cần phiếu kiểm gốc `GOOD + ACCEPT` |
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
| RR | `DRAFT`, `SUBMITTED` → `CANCELLED` | Hủy | Người lập, chưa có PO |
| RR | `APPROVED` → `CANCELLED` | Hủy | Owner, chưa có PO |
| RR | `APPROVED` → `CLOSED` | Đóng | Không còn PO nháp |
| RR | `SUBMITTED` → `DRAFT` | Yêu cầu sửa | Owner, có lý do (BR-RR-13) |
| RR | `SUBMITTED` → `SUBMITTED` (version mới) | Sửa khi chờ duyệt | Người lập, chưa có quyết định (BR-RR-14) |
| PO | `OPEN` → `DRAFT` | Đưa về nháp | Không còn hàng đến, phiếu nhập chưa hủy; chưa chốt thiếu; RR còn `APPROVED` (BR-PO-19) |
| Phiếu kiểm | `CONFIRMED` → `DRAFT` | Mở lại | GR và phiếu giữ hộ còn nháp hoặc đã hủy, PO còn mở (BR-KH-21) |
| PO | `DRAFT` → `OPEN` | Phát hành | Kiểm lại nguồn RR, hạn mức, giá |
| PO | `DRAFT`, `OPEN` → `CANCELLED` | Hủy | Chưa nhận, chưa chốt thiếu |
| PO | `OPEN` → `PARTIAL` | Ghi GR | Còn lượng phải nhận |
| PO | `OPEN`, `PARTIAL` → `COMPLETED` | Ghi GR | Nhận đủ, không chốt thiếu |
| PO | `OPEN`, `PARTIAL` → `CLOSED` | Ghi GR hoặc chốt thiếu | Hết lượng phải nhận, có chốt thiếu |
| PO | `CLOSED` → `OPEN` / `PARTIAL` | Mở lại | Còn lượng phải nhận sau đảo |
| Phiếu kiểm | `DRAFT` → `CONFIRMED` | Xác nhận | Có vị trí nhập, trong hạn mức |
| Phiếu kiểm | `DRAFT` → `CANCELLED` | Hủy | Có lý do |
| GR, phiếu giữ hộ | `DRAFT` → `POSTED` | Ghi tồn | Khớp nguồn, đủ sức chứa |
| GR, phiếu giữ hộ | `DRAFT` → `CANCELLED` | Hủy | Có lý do |
| GR, phiếu giữ hộ | `POSTED` → `REVERSED` | Đảo | BR-DP-01 đến BR-DP-06 |

## 10. Điểm cần lưu ý và chưa chốt

| Mục | Hiện trạng trong code | Ghi chú |
| --- | --- | --- |
| Quyền chốt thiếu PO | Catalogue có `purchase_order:approve_exception` (Owner, mô tả "Duyệt chốt thiếu PO đúng phiên bản") nhưng lệnh chốt thiếu chỉ kiểm `purchase_order:update` của Kế toán | Đúng theo quyết định 16/11/2026 (một bước, không Owner duyệt). Nên dọn mã quyền hoặc ghi rõ là dự phòng |
| Quyền đảo phiếu | Catalogue có `stock_reversal:approve` (Owner, "duyệt độc lập") nhưng lệnh đảo kiểm `reverse` và `post`, cả hai gán cho nhân viên kho. Không có bước Owner duyệt | Người ghi và người đảo có thể là cùng một người. Cần xác nhận với người dùng đây có phải chủ ý |
| Dòng `GOOD` + `REJECT` | Lưu trong phiếu kiểm nhưng không sinh GR, phiếu giữ hộ hay biến động tồn | Chưa có chứng từ trả hàng cho phần hàng đạt nhưng từ chối. Cần xác nhận cách xử lý nghiệp vụ |
| Phiếu kiểm nháp và PO | Phiếu kiểm nháp không giữ lượng PO. Hai phiếu nháp có thể cùng đếm một lượng PO còn lại, chỉ bị chặn ở lúc xác nhận phiếu thứ hai | Chấp nhận được vì lượng chỉ cam kết khi chốt kiểm |
| Chốt thiếu và PO có phiếu kiểm nháp | Chốt thiếu bị chặn khi PO còn phiếu kiểm nháp (quyết định 27/11/2026) | Cần xác nhận hoặc hủy phiếu kiểm trước |
| Đơn giá bằng 0 | API cho phép đơn giá PO bằng 0 | Chưa có quy tắc chặn hàng tặng hay miễn phí |
| Lọc phiếu kiểm theo nhãn xử lý | Nhãn BR-KH-22 chỉ suy ra khi đọc | Chưa chốt có cần lọc danh sách theo nhãn không. Nếu cần thì phải tính nhãn trong truy vấn danh sách hoặc chuyển sang lưu trạng thái |
| Ghi trùng sau khi đã sửa kết quả kiểm | BR-KH-23 chỉ chặn khi phiếu cũ còn "Cần kiểm lại" | Chấp nhận (quyết định 04/12/2026): sửa phiếu cũ xong rồi lại lập đợt kiểm mới cho cùng lần giao đó thì hệ thống không phát hiện, giống việc ghi một lần giao hai lần. Đối chiếu số phiếu giao của nhà cung cấp (`deliveryReference`) chưa bàn |
| Dữ liệu lô trên PO cũ | PO đã lưu có thể còn `items[].lotId`. Khi lưu sửa PO nháp, hệ thống dựng lại `items` và bỏ `lotId` khỏi các dòng được ghi lại | Không có migration xóa `lotId` hàng loạt. Xem payload lập và sửa PO ở mục 4.1 |

## 11. Kiểm chứng

Tài liệu này được lập bằng cách đọc code, **chưa chạy test hay API** trong lượt viết. Các ca kiểm thử đã có nằm ở [TEST_CASES_UI_RR_PO_KiemHang_NhapHang.md](../../../../TEST_CASES_UI_RR_PO_KiemHang_NhapHang.md) và [bộ ca kiểm thử UI](../../../../docs/rr-po-nhap-hang/test/test-cases.md). Khi code đổi quy tắc ở các module trên, cập nhật file này cùng lượt (xem [DOCUMENTATION_RULES](../../DOCUMENTATION_RULES.md)).
