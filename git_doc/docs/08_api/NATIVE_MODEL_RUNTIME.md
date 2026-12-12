14 November 2026 — explicit user decision: purchase inspection lines whose quality is not GOOD must use CUSTODY. Create/update and confirmation reject ACCEPT or REJECT for these lines, including historical drafts. GOOD retains existing decisions. Confirm creates draft receipts; posting custody records supplier-owned stock. Posted custody detail offers supplier-return creation from the actual line/balance, without a defect report. See RETURN_WORKFLOWS_NATIVE.md for agreement, CustodyRelease dispatch and ACK/closure.

> 10/11/2026: [18 UC HieuDT](HIEUDT_ITERATIONS_NATIVE.md) bổ sung lệnh sửa/hủy SO, WIR/OD, soạn từng phần, chốt kiểm kê và báo cáo. FE đã nối các màn tương ứng vào API. GI posting/POD/thanh toán và các UC chuẩn bị kiểm kê ngoài phạm vi không được suy là đã hoàn tất.

> Quyết định 09/11/2026 bổ sung [Conversion theo sản phẩm và lô](CONVERSIONS.md). [Iteration 1 native](ITERATION1_NATIVE_2026-11-06.md) tiếp tục áp dụng cho NCC, giữ hộ và đảo nhập.

# Hợp đồng runtime theo model mới — 06/11/2026

Nguồn quyết định: người dùng yêu cầu đồng bộ toàn project, xác nhận bỏ src/models/legacy, rebuild, embedded và duyệt danh sách 42 file phụ thuộc cùng 6 lệnh cũ. Đây là hợp đồng hiện hành; các test pack và báo cáo trước lần chuyển là bằng chứng lịch sử, không phải payload cho runtime này.

## Lưu trữ và bảo vệ thao tác

The runtime uses one registry: `src/models/index.js` exports `registerModels(connection)`; `runtime.js` supplies API models. There are 58 collection schemas (`*.model.js`) and five GoodsReceipt kinds in one collection. Nested schemas do not create collections. `registerReviewedModels` is a compatibility alias. Pure historical transforms and synthetic fixtures under `src/migrations/rebuild` and `src/seeds/rebuild` remain for regression checks.

Vi phạm validator MongoDB trả 400. Xung đột khóa duy nhất chưa có mã lỗi riêng trả 409.

API trả decimal dưới dạng chuỗi; ObjectId thành chuỗi. Chứng từ có _id/id, documentNo, documentKind, workflowStatus, version, header, items và sources. items có _id ổn định, productId, lotId khi có, enteredQty, enteredUnit, baseUnitsPerUnit, qtyBase, baseUnitSnapshot. Sources dùng subjectCollection, documentId, itemId, linkedQty, relationCode. Không gửi conversionId hoặc dòng BusinessDocument cũ.

Các mapper cũ cho product, lot, supplier và replenishment không thuộc runtime hiện hành. DTO được tạo bởi các service native; tài liệu function-guide ngày 05/11 chỉ là ảnh chụp lịch sử. Các tiện ích `scopedWarehouseIds`, `isPastCalendarDate`, `multiplyBaseQuantity` và `sha256Text` không còn được sử dụng và đã được gỡ khỏi mã hiện hành.

Lệnh ghi chứng từ kiểm quyền hiện tại, kho, trạng thái, nguồn và expectedVersion trong transaction. creationKey/operationKey được gắn actor và hash nội dung; thử lại dùng nguyên key lẫn payload. AuditLog, OperationRecord và BusinessEvent PENDING ghi cùng giao dịch. Lệnh ghi tồn cập nhật balance, packagingPortions, StockTransaction.movements, nguồn và hạn mức nguyên tử; kiểm khóa kiểm kê và sức chứa. Catalogue sửa bằng expectedUpdatedAt.

## Tài khoản, danh mục

User có một roleId và warehouseIds; email/phone/fullName được lưu trực tiếp. GET /users/options trả vai trò hoạt động và kho hoạt động. GET /roles/permissions trả danh mục để chọn quyền; tạo role (`POST /roles`, `access_control:create`) không tạo permission mới, và mã role trùng trả 409 `ERR-CORE-409-002` "Mã vai trò đã tồn tại" (từ 24/11/2026; trước đó lộ lỗi E11000 dưới dạng 500). `PUT /roles/:code/permissions` (từ 29/11/2026) chuẩn hoá danh sách mã quyền (bỏ trùng, tối đa 300, body `.strict()`), tra danh mục bằng một truy vấn và trả 400 liệt kê mọi mã không hợp lệ; vai trò `ADMIN` luôn phải giữ `access_control:read` và `access_control:update`, nếu không trả 400 và không lưu gì. Tạo vai trò và `PUT /roles/:code/permissions` ghi audit `CREATE_ROLE` / `UPDATE_ROLE_PERMISSIONS`. Vai trò tùy chỉnh được xét theo quyền thay vì chỉ tên vai trò. Giá mua hiển thị theo quyền được nêu ở [hợp đồng mua và nhập](#mua-và-nhập).

Middleware nạp role và permission hiện hành từ DB cho mỗi request. Route khai báo mã quyền thao tác, ví dụ `GET /api/roles` dùng `access_control:read` mặc định của Admin. Service kiểm thêm kho, người lập, nguồn và trạng thái theo nghiệp vụ. Thiếu quyền thao tác trả `ERR-CORE-403-001`; các endpoint có kiểm kho trực tiếp trả `ERR-CORE-403-002` khi ngoài phân công.

Product dùng manufacturerCode, sku, color, categoryId, baseUnit, wholeBaseUnits, lengthMm/widthMm/heightMm, stockThresholds nhúng và imageUrls (mảng URL String có thứ tự, mặc định rỗng). `imageUrls[0]` là ảnh đại diện. POST `/api/products` nhận trường này tùy chọn; PUT `/api/products/:id` giữ ảnh hiện tại nếu bỏ trường, thay toàn bộ mảng nếu gửi và xóa hết khi gửi `[]`. BE chỉ nhận URL HTTPS tuyệt đối có hostname, không chứa thông tin đăng nhập; tối đa 5 URL, tối đa 2.048 ký tự/URL, không trùng sau khi trim. List/detail luôn trả mảng, gồm `[]` với bản ghi cũ. Quyền tạo/sửa giữ nguyên `product:create`/`product:update`; cập nhật dùng `expectedUpdatedAt` và ghi audit. Lô dùng productId, manufacturerLot, identificationStatus VERIFIED/UNKNOWN, piecesPerCarton, cartonLengthMm/cartonWidthMm/cartonHeightMm. Từ 10/12/2026, form tạo lô trong hộp thoại "Chọn số lô" của phiếu nhập kho mở ra trống, không lấy số đơn vị gốc mỗi hộp hay kích thước hộp từ lô trước. Khi người dùng nhập số đơn vị gốc mỗi hộp, form tự điền quy cách hộp: dài và rộng bằng `lengthMm`/`widthMm` của sản phẩm, cao bằng số đơn vị gốc × `heightMm` (độ dày một đơn vị). Người dùng vẫn sửa được kích thước trước khi lưu. Đơn vị cố định dùng mã Hộp, Viên hoặc Mét vuông. API từ chối mã cũ và ObjectId. Quy cách đóng gói sử dụng Hộp. See [Conversion](CONVERSIONS.md) for effective factors and snapshots. Supplier dùng contactName, taxCode, notes và status ACTIVE/SUSPENDED/TERMINATED; tạo mới ACTIVE. Tồn lô dùng quantityBase/qualityStatus; biến động dùng quantityBase.

### Tạo sản phẩm

Từ 13/12/2026, cả tạo và sửa sản phẩm đều bắt buộc `lengthMm`, `widthMm`, `heightMm` (độ dày) và `unitWeightKg`. `POST /api/products` yêu cầu `unitWeightKg`, khối lượng của một đơn vị gốc tính bằng kg. Gửi chuỗi thập phân lớn hơn 0 với độ chính xác tối đa ba chữ số thập phân, ví dụ `"8.4"`. Quy tắc áp dụng cho cả JSON và trường `payload` của yêu cầu multipart. Bỏ trường, gửi `null` hoặc giá trị không hợp lệ trả HTTP 400 với `fieldErrors[].path` là `body.unitWeightKg`.

### Sửa và đổi trạng thái sản phẩm

Cả hai API cần `product:update` và trả sản phẩm đã lưu cùng `updatedAt` mới. Gửi `expectedUpdatedAt` dạng ISO 8601 có múi giờ từ dữ liệu vừa đọc. Bản ghi đã được cập nhật trả HTTP 409. Mỗi lần cập nhật thành công ghi audit trong cùng giao dịch.

- `PUT /api/products/:id` nhận `name`, `categoryId`, `lengthMm`, `widthMm`, `heightMm`, `manufacturerCode`, `color` và `baseUnit`. Kích thước là chuỗi số dương theo mm, tối đa ba chữ số thập phân. Nhóm sản phẩm phải hoạt động. `material`, `surface`, `origin` và `description` nhận chuỗi hoặc `null`. Bỏ các trường này sẽ xóa giá trị tương ứng.
- Hãng, SKU và màu cố định từ lúc tạo. Client gửi lại hãng, màu và đơn vị gốc hiện tại cùng `wholeBaseUnits`. `wholeBaseUnits` có mặc định `true` nếu bỏ trường. Đổi hãng hoặc màu trả 400 với `fieldErrors[].path` tương ứng `body.manufacturerCode` hoặc `body.color`. Schema sửa từ chối `sku` và `isActive`.
- `PATCH /api/products/:id/status` nhận `expectedUpdatedAt`, `isActive` kiểu boolean và `reason` có 1 đến 2.000 ký tự sau trim. `false` đánh dấu ngừng kinh doanh. Audit lưu lý do. Việc lập lệnh [chuyển vị trí](location-movements/README.md) yêu cầu sản phẩm đang hoạt động.

## Mua và nhập

Sales lập RR thủ công theo quyền mặc định. Hợp đồng RR mô tả quyền hủy theo trạng thái, cách xử lý nguồn lịch sử và các API tạo, sửa, gợi ý và đánh giá. [Hợp đồng RR](REPLENISHMENT_COVERAGE.md)

Chi tiết đơn mua bổ sung `items[].productSpec.wholeBaseUnits` (boolean) từ danh mục sản phẩm. Nếu cờ là `true`, lượng chốt thiếu theo đơn vị gốc phải là số nguyên. Trường chỉ có trong phản hồi đọc khi tìm thấy sản phẩm. [API kiểm hàng và phiếu nhập](GOODS_RECEIPTS.md)

20 November 2026 — creating an inspection performs a guaranteed timestamp write on the same PO, conditional on its current version and OPEN/PARTIAL state. It leaves the public version unchanged and contends with cancellation; transaction retry rechecks state and linked receiving documents. An inspection cannot commit alongside cancellation of its source PO.

RR lưu header/items/submissions; duyệt tạo ApprovalHistory độc lập người lập, kiểm đầy đủ từng dòng và lượng nguyên nếu sản phẩm yêu cầu. Từ 29/11/2026 (quyết định user): một RR đã duyệt có thể lập **nhiều PO** (mỗi PO vẫn thuộc một NCC và một kho), hạn mức từng dòng RR được kiểm trên tổng lượng đặt của tất cả PO chưa hủy cùng RR; `GET /api/replenishments` hỗ trợ lọc `hasRemainingForPo` (`true`/`false`) và trả cờ `hasRemainingForPo`; `GET /api/replenishments/:id` trả `purchaseLineLinks` (gồm `linkedQtyBase`, `receivedQtyBase` từ phiếu nhập `POSTED` (từ 10/12/2026, dòng PO đặt theo hộp tính số hộp đã nhận nhân hệ số PO, kèm `countsCartons`, `receivedCount`), `roundingAllowanceQtyBase` là hệ số hộp khi dòng PO đặt nguyên hộp, không thì `"0"`, từ 30/11/2026, và thông tin PO) để hiển thị tiến độ và tính hạn mức còn lại; `POST /api/replenishments/:id/close` cho phép người có `replenishment_request:approve`, hoặc có `purchase_order:create` cùng `replenishment_request:read` trong kho (kiểm theo quyền, không theo mã vai trò; quyết định user 30/11/2026), đóng một chiều RR `APPROVED` sang `CLOSED` kèm `reason` bắt buộc khi không còn PO `DRAFT` (khóa lập thêm PO mới, loại phần dư khỏi `pendingRequestQtyBase`, giữ nguyên các PO đã phát hành). PO lưu nguồn, snapshot giá, trạng thái, phiên bản và ngày nhận dự kiến chung `header.expectedOn`. Lập, sửa nháp và phát hành PO kiểm nguồn RR đã duyệt, quyết định mới nhất, trần lượng còn lại từng dòng và trạng thái danh mục. Cảnh báo RR được xem riêng qua `POST /api/replenishments/evaluate`. Từ 16/11/2026: `currency` chỉ nhận `VND`; `expectedOn` khi lập PO, đổi ngày dự kiến hoặc đổi sang ngày khác lúc sửa nháp không được trước hôm nay theo giờ Việt Nam (giữ nguyên ngày đã lưu thì vẫn sửa được); `lineAmount` làm tròn 6 số lẻ; phát hành kiểm cả kho còn hoạt động; chốt thiếu kiểm số nguyên với sản phẩm đếm nguyên đơn vị gốc. Mọi ObjectId trong payload được chuẩn hóa chữ thường trước khi kiểm trùng.

Người lập chốt với NCC trước khi ghi PO vào hệ thống. PO có một NCC và một kho. PO `RR` dùng nguồn đã duyệt và hạn mức từng dòng. PO `DIRECT` đi từ `DRAFT` sang `OPEN` mà không có bước duyệt. [Quy tắc nghiệp vụ](../02_nghiep_vu/WMSD_Quy_tac_nghiep_vu_mua_va_nhap_hang.md#4-đơn-mua-hàng-po)

| Loại PO | Quyền tạo | Quyền quản lý, gồm gắn bằng chứng | Vai trò mặc định |
| --- | --- | --- | --- |
| `RR` | `purchase_order:create` | `purchase_order:update` | Accountant |
| `DIRECT` | `purchase_order:direct` | `purchase_order:direct` | Owner, Accountant |

Lệnh ghi kiểm quyền theo loại PO và quyền truy cập kho, kể cả khi gửi lại cùng khóa. Danh sách và chi tiết PO yêu cầu `purchase_order:read`. Owner và Accountant đọc PO ở mọi kho. Khi ghi, Owner có phạm vi mọi kho, các tài khoản khác cần được gán kho của PO. Giá, lịch sử và quyết định trong chi tiết PO, giá trong phản hồi nhận hàng và bằng chứng loại `PURCHASE_PRICE` yêu cầu `purchase_order:update` hoặc `purchase_order:direct`, cùng với quyền đọc của API tương ứng.

Owner đọc được PO từ RR với `canManage: false`. Các lệnh tạo, quản lý, ghi bằng chứng và xem trước hoặc gửi email NCC cho PO từ RR trả HTTP `403` cho Owner. Giá và lịch sử vẫn hiển thị theo quyền `purchase_order:direct`.

Danh sách và chi tiết PO trả `sourceMode` (`RR` hoặc `DIRECT`) và `canManage` (boolean theo quyền ghi và kho). `sourceMode` xét liên kết RR trên đầu phiếu, `sources` hoặc dòng, nên PO từ RR vẫn có dạng `RR` sau khi hủy. `canManage` thể hiện quyền, còn trạng thái hợp lệ tùy lệnh. Chi tiết nháp trả `draftEdit.sourceMode`. Dòng `RR` có `rrLineId` và `approvalId`, dòng `DIRECT` có `productId`. Nháp `DIRECT` trả thêm `draftEdit.products` với thông tin đơn vị và giá cho sản phẩm đã lưu. [Nguồn DTO](../../../src/modules/purchase-orders/purchase-order.service.js)

Các API lựa chọn cho PO độc lập yêu cầu `purchase_order:direct`.

| API | Dữ liệu trả về |
| --- | --- |
| `GET /api/purchase-orders/product-options?q=<từ khóa>` | `{ items }` gồm tối đa 20 sản phẩm hoạt động khớp SKU, tên hoặc kích thước. `q` có 1 đến 200 ký tự sau khi bỏ khoảng trắng đầu cuối. |
| `GET /api/purchase-orders/product-options/:productId` | Chi tiết sản phẩm hoạt động. `units` có `code`, `name`, `isCarton`, `basePerUnit` và `areaMm2` khi có. Dùng đơn vị có `isCarton` trong `units` làm đơn vị đặt mặc định, hoặc dùng `baseUnit` khi thiếu quy đổi đóng gói. `priceUnits` có `code`, `name`, `priceUnitsPerBase`. `defaultPriceUnit` có thể là `null`. Sản phẩm thiếu hoặc ngừng hoạt động trả 404. |
| `GET /api/purchase-orders/warehouse-options` | `{ warehouses: [{ id, code, name }] }` gồm các kho hoạt động, theo mã tăng dần. Owner thấy mọi kho, tài khoản khác thấy kho được gán. |

Chọn nhà cung cấp qua danh mục NCC với quyền `supplier:read`. [Cấu hình quyền](../09_phat_trien/PURCHASE_FLOW_PERMISSIONS.md#quyền-po-độc-lập)

| Lệnh PO | Hành vi |
| --- | --- |
| `POST /api/purchase-orders` | Tạo `DRAFT`, dùng `creationKey`. Gửi `warehouseId`, `supplierId`, `currency: "VND"`, `lines` và `expectedOn` tùy chọn theo ISO 8601 có múi giờ. PO `RR` dùng kho trùng với RR. Dòng RR đã lập đủ PO trả 400 `Dòng yêu cầu bổ sung đã được lập đủ đơn mua`. |
| `PUT /api/purchase-orders/:id` | Gửi toàn bộ nội dung nháp cùng `expectedVersion` và `operationKey`. Giữ nguyên kho và dạng PO. Chi tiết nháp trả `draftEdit.lines[].priceUnit` và trả `draftEdit.lines[].unitPurchasePrice` cho người có quyền xem giá. Với phiên bản hiện tại của PO đã phát hành, trả 400 `Chỉ sửa trực tiếp PO nháp`. |
| `POST /api/purchase-orders/:id/confirm` | Phát hành nháp sang `OPEN` và ghi `header.issuedAt`. |
| `POST /api/purchase-orders/:id/expected-on` | Đổi ngày dự kiến khi PO `OPEN` hoặc `PARTIAL`. Gửi `expectedVersion`, `operationKey`, `expectedOn` dạng ISO 8601 có múi giờ và `reason`. Phiên bản cũ trả 409. Trạng thái khác trả 400 khi phiên bản khớp. |
| `POST /api/purchase-orders/:id/close-remainder` | Chốt thiếu một bước khi PO còn mở. Gửi `expectedVersion`, `operationKey`, `reason`, `lines: [{ poLineId, qty, unit }]` và `evidenceIds` tùy chọn. Xem [Đơn vị khi chốt thiếu PO](#đơn-vị-khi-chốt-thiếu-po). Hết phần chưa nhận thì PO `CLOSED`. AuditLog `CLOSE_PO_REMAINDER` lưu dòng, lý do và bằng chứng. |
| `POST /api/purchase-orders/:id/reopen` | Mở lại PO `CLOSED` khi còn lượng phải nhận sau khi đảo phiếu nhập. Gửi `expectedVersion`, `operationKey`, `reason`. PO về `PARTIAL` nếu còn lượng đã nhận, nếu không về `OPEN`. Gỡ `header.closedAt` và giữ lý do đóng cùng lượng chốt thiếu. Chi tiết PO trả `reopenable`. |
| `POST /api/purchase-orders/:id/return-to-draft` | Thu hồi PO `OPEN` về `DRAFT`. Gửi `expectedVersion`, `operationKey`, `reason`. Trả 400 khi còn chứng từ nhận chưa hủy hoặc đã chốt thiếu. Với PO `RR`, RR nguồn phải còn `APPROVED`. Gỡ `header.issuedAt`, giữ mã PO và ghi lý do vào audit. Chi tiết PO trả `returnableToDraft`. |
| `POST /api/purchase-orders/:id/cancel` | Hủy PO `DRAFT` hoặc `OPEN` đủ điều kiện. Gửi `expectedVersion`, `operationKey`, `reason`. PO chuyển `CANCELLED`. Với PO `RR`, gỡ `replenishmentRequestId` để giải phóng hạn mức và giữ liên kết lịch sử. Chi tiết PO trả `cancellable`. |

`lines` có từ 1 đến 100 dòng. Mỗi dòng bắt buộc có `enteredQty`, `priceUnit` và `unitPurchasePrice` (chuỗi thập phân không âm với tối đa 6 chữ số lẻ cho giá). Dòng `RR` phải gửi `rrLineId` và `approvalId`, có thể bỏ `uomCode`. Dòng `DIRECT` phải gửi `productId` và `uomCode`, mỗi sản phẩm xuất hiện một lần. Trộn hai dạng, đổi dạng, đổi kho, lặp ID dòng hoặc đổi sản phẩm trên ID dòng `DIRECT` đã lưu đều trả 400. Dòng không gửi lại khi `PUT` bị xóa. [Schema PO](../../../src/modules/purchase-orders/purchase-order.validation.js)

Từ 08/12/2026, tạo hoặc sửa PO nháp theo một dòng RR còn tồn tại ở đúng kho trả HTTP 400 `Đề nghị <mã RR> không ở trạng thái Duyệt` nếu RR nguồn có trạng thái khác `APPROVED`. Gửi quyết định cũ khi RR đã được duyệt lại trả HTTP 400 `Đề nghị đã được sửa. Hãy tải lại trang`. Nếu dòng nguồn không còn hoặc sai kho, API trả `Một PO phải thuộc một RR đã duyệt và cùng kho`. Xem [quy tắc sửa RR đã duyệt](REPLENISHMENT_COVERAGE.md#sửa-đề-nghị-đã-duyệt-08122026).

Khi tạo hoặc sửa PO nháp, mỗi dòng RR xuất hiện tối đa một lần trong `lines[]`. Gửi trùng `rrLineId` trả 400 “Gộp lượng của cùng dòng RR”. Khi sửa, giữ `lines[].id` của từng dòng đã lưu và bỏ `id` cho dòng mới. `lines[].note` là chuỗi tùy chọn từ 1 đến 2000 ký tự sau khi bỏ khoảng trắng đầu cuối. Gửi lại `note` khi cần giữ ghi chú trong lệnh `PUT`. Chi tiết PO trả ghi chú tại `items[].note`, và nháp trả thêm tại `draftEdit.lines[].note`. Kho chọn lô thực nhận bằng `lotId` khi kiểm hàng. Dòng PO không lưu `lotId`, kể cả khi dòng RR đã chọn lô (quyết định user 03/12/2026); PO cũ còn `lotId` giữ nguyên. Ngày dự kiến giao dùng chung `header.expectedOn`.

`uomCode` có 1 đến 60 ký tự sau khi bỏ khoảng trắng đầu cuối. Khi dòng `RR` bỏ trường này, BE dùng đơn vị đã lưu nếu có `id` hoặc dùng đơn vị của RR. Giữ đơn vị của dòng đã lưu cũng giữ hệ số và quy cách đã chụp. Đơn vị trùng với dòng nguồn `RR` dùng hệ số đã lưu của RR khi chưa có snapshot trên PO. Cần có quy đổi danh mục cho đơn vị đặt mới. Đơn vị đóng gói ưu tiên quy đổi cấp lô mới nhất đã hiệu lực rồi đến cấp sản phẩm. `draftEdit.lines[].enteredUomCode` trả mã đã lưu. [Quy tắc quy đổi](CONVERSIONS.md)

Khi lập hoặc sửa RR và PO, số lượng theo đơn vị có `isCarton` hoặc theo đơn vị gốc của sản phẩm có `wholeBaseUnits` phải nguyên. Với đơn vị diện tích khác đơn vị gốc của sản phẩm nguyên viên, BE tính `qtyBase = ceil(round(enteredQty × baseUnitsPerUnit, 6))`, rồi lưu `enteredQty = round(qtyBase ÷ baseUnitsPerUnit, 6)`. Quy đổi lại phải ra cùng `qtyBase`. Ví dụ 20 m² gạch 600×600 được lưu thành 20,16 m² và 56 viên. PO tính `lineAmount = HALF_UP(unitPurchasePrice × qtyBase × priceUnitsPerBase, 6)`. Tổng PO cộng các thành tiền đã làm tròn.

`POST /api/replenishments/:id/review` với `decision: "APPROVE"` yêu cầu một mục `{ lineId, approvedQtyBase }` cho mỗi dòng, `approvedQtyBase` là chuỗi thập phân bằng đúng `qtyBase` đã lưu (quyết định 03/12/2026, thay quy tắc duyệt giảm H01 cho quyết định mới). Lệch lượng, thiếu dòng, lặp hoặc sai ID trả HTTP 400 và giữ RR `SUBMITTED`; muốn đổi lượng thì dùng `REVISE`. Trường `reason` từng dòng vẫn được schema nhận nhưng FE không gửi. Chi tiết RR trả `approvedQtyBase` trên dòng và trong `approvals[].lines[]`; RR cũ duyệt giảm giữ nguyên lượng, lý do và hạn mức PO.

Khi tạo, sửa, phát hành hoặc đối soát PO (`RR_ALLOWANCE`), BE cộng `qtyBase` của **mọi dòng PO chưa hủy** trên cùng dòng RR rồi so với `approvedQtyBase` (quyết định user 30/11/2026). Tổng chỉ được vượt trần ít hơn một hộp của một dòng hộp nguyên (`uoms.isCarton = true`) trong nhóm, nên kết quả không phụ thuộc thứ tự phát hành. Khi lập hoặc sửa nháp, dòng mới hoặc dòng tăng lượng còn phải nằm trong phần chưa đặt; dòng đặt theo hộp được làm tròn lên bằng hộp của chính nó, không mượn hộp lớn hơn của PO khác (quyết định user 30/11/2026), nên thứ tự lập có thể ảnh hưởng kết quả. Dòng đã lưu được giữ hoặc giảm lượng khi cả nhóm vẫn hợp lệ. Ví dụ duyệt 30 viên với 4 viên/hộp thì được đặt 8 hộp; duyệt 10 viên thì 5 viên + 2 hộp hợp lệ. Ở phép kiểm nhóm, nhóm đã có dòng hộp được phép có dòng lẻ nếu tổng vượt duyệt ít hơn một hộp. Nhóm không có dòng hộp phải nằm trong lượng duyệt. Phần chốt thiếu trên PO không trả lại hạn mức cho RR. Khi nhận, so hạn mức theo đơn vị đếm của dòng PO. Tồn lô dùng lượng gốc thực nhận.

FE lấy đơn vị đặt qua `GET /api/replenishments/options?mode=FILTER` bằng quyền `replenishment_request:read`. Thêm `includePriceUnits=true` để trả `products[].priceUnits[{code,name,priceUnitsPerBase}]` và `products[].defaultPriceUnit` cho form PO. `defaultPriceUnit` là đơn vị diện tích nếu sản phẩm có, không thì đơn vị gốc, hoặc `null` khi không có lựa chọn nào; FE dùng giá trị này làm mặc định cho dòng PO mới thay vì tự dò theo mã Uom (quyết định người dùng 30/11/2026). Chọn đơn vị giá gốc hoặc diện tích đủ điều kiện. Hệ số diện tích lấy từ kích thước sản phẩm hoặc nghịch đảo conversion cấp sản phẩm khai báo tay, tuyệt đối theo quy tắc làm tròn của backend. Conversion cấp lô chỉ tham gia vào đơn vị đặt. FE dùng đúng hệ số BE trả về và BE lưu snapshot trên PO. Mở đơn giữ snapshot đã lưu. PO hiện có cần qua [migration đơn vị giá](../09_phat_trien/HUONG_DAN_CODE_RR_NHAP_CAT_HANG.md#migration-đơn-vị-giá-po).

Khi tạo hoặc sửa PO, số lượng sai quy tắc đơn vị, quy đổi hoặc hạn mức trả 400.

**Đơn vị đếm của dòng PO (quyết định người dùng 10/12/2026).** Dòng PO đặt theo đơn vị thùng/hộp (`isCartonLine`) được so theo hộp, không theo đơn vị gốc: dòng PO dùng hệ số đã lưu khi đặt, có thể kế thừa hệ số RR khi cùng đơn vị, còn mỗi lô nhận có số viên/hộp riêng. Ví dụ PO 10.000 Hộp quy đổi 4 viên/hộp, nhận 10.000 Hộp lô 6 viên/hộp (60.000 Viên) là khớp PO, không phải vượt 5.000 Hộp. `quantities[]` của `GET /api/purchase-orders`, `GET /api/purchase-orders/:id`, `receiving-summary` và context phiếu nhập kho có thêm `quantityUnit` và `countsCartons`; các trường `orderedQtyBase`, `receivedQtyBase`, `cancelledQtyBase`, `outstandingQtyBase`, `openDraftCommitmentQtyBase`, `acceptanceHeadroomQtyBase` giữ tên nhưng tính theo `quantityUnit` (số hộp khi `countsCartons`). Lượng đặt và chốt thiếu đổi ra hộp bằng hệ số PO; mỗi dòng phiếu nhập đổi ra hộp bằng `packagingSnapshot.baseUnitsPerPackage` của lô (thiếu thì dùng hệ số PO), cộng theo từng cỡ hộp trước rồi chia, làm tròn 6 chữ số. Nhận kho, nhận hàng giữ hộ, chốt thiếu, mở lại và trạng thái PO đều dùng cách đếm này. Dữ liệu cũ không cần chuyển đổi. Code: [po-line-count.js](../../../src/shared/utils/po-line-count.js).

Hủy PO đang mở, chốt thiếu và thu hồi PO về nháp cập nhật nguồn cung trong phép tính [khả dụng đơn bán](sales-orders/README.md#availability-and-commitments). Khi tổng nguồn thấp hơn lượng cam kết, BE ghi thông báo cho người tạo SO trong cùng giao dịch.

Trạng thái PO: `DRAFT`, `OPEN`, `PARTIAL`, `COMPLETED` (nhận đủ, không dòng nào chốt thiếu), `CLOSED` (hết phần chưa nhận và có dòng đã chốt thiếu), `CANCELLED` (đã hủy trước khi nhận hàng). `PARTIAL` chỉ đặt khi có phiếu nhập `POSTED`. Ghi sổ phiếu nhập làm hết phần chưa nhận thì PO `COMPLETED`, hoặc `CLOSED` kèm `header.closedAt` nếu có dòng `cancelledRemainderQtyBase > 0` (quyết định user, 2026-11-23; trước đó trường hợp này lên `COMPLETED`). Đảo phiếu nhập tính lại `PARTIAL`/`OPEN` cho PO `OPEN`, `PARTIAL` hoặc `COMPLETED`, còn PO `CLOSED` giữ nguyên `CLOSED` (quyết định user, 2026-11-11). Người có quyền quản lý PO mở lại bằng `POST /api/purchase-orders/:id/reopen`. `GET /api/purchase-orders` và `GET /api/purchase-orders/:id` trả thêm `hasOpenReceivingWork`: `true` khi PO `OPEN`/`PARTIAL` còn phiếu nhập nháp hoặc kiểm nhận nháp, để FE hiện nhãn “Đang nhận hàng” mà không thêm trạng thái PO. `GET /api/purchase-orders/:id` còn trả `hasDraftInspection`: `true` khi PO có phiếu kiểm nhận `DRAFT`, khớp điều kiện chặn của `close-remainder`.

Từ 05/12/2026 (QĐ-02): `GET /api/replenishments`, `GET /api/replenishments/:id`, `GET /api/purchase-orders`, `GET /api/purchase-orders/:id` và `GET /api/purchase-orders/:id/inspection-context` (`purchaseOrder.items[]`, thêm ngày 05/12/2026) gắn `items[].fallbackPiecesPerCarton` (chuỗi) cho dòng thiếu `packagingSnapshot.baseUnitsPerPackage`. Giá trị là `piecesPerCarton` của lô mới nhất theo `createdAt` còn `InventoryBalance.quantityBase > 0` tại vị trí thuộc kho của chứng từ; không có thì lấy lô mới nhất của sản phẩm; sản phẩm chưa có lô thì không có trường. Trường chỉ để hiển thị, không lưu. `GET /api/replenishments/:id` còn trả `items[].lotSpec` (`manufacturerLot`, `tone`, `piecesPerCarton`) và `items[].productSpec` cho dòng có lô, vì RR là chứng từ duy nhất giữ lô.

Từ 06/12/2026 (plan "Đơn vị tính lấy từ danh mục", Phần 2): cùng các API trên gắn thêm `items[].fallbackPackageUnit` (chuỗi) cạnh `fallbackPiecesPerCarton`. Đó là mã đơn vị thùng của chính lô đã cho `fallbackPiecesPerCarton`, tra theo `cartonUnitCode` ([CONVERSIONS](CONVERSIONS.md)); không tra được thì không có trường và FE chỉ hiện theo đơn vị gốc. Từ 07/12/2026: các API đọc chi tiết kiểm nhận và phiếu nhập (`purchase-read.service.js`, `goods-receipt.service.js`) cũng gọi `addFallbackPiecesPerCarton` để gắn cặp đồng bộ cho dòng thiếu `packagingSnapshot`, trong đó `addFallbackPiecesPerCarton` ưu tiên tra theo `item.lotId` của chính dòng trước khi dự phòng sang lô mới nhất còn tồn tại kho của sản phẩm. `GET` chi tiết chứng từ trả hàng (`native.read.js`, nguồn của màn nhận hàng từ chứng từ) trả thêm `items[].packageUnit`: `packagingSnapshot.packageUnit` của dòng, không có thì mã đơn vị thùng của lô. Các trường chỉ để hiển thị, không lưu. Snapshot do backend tạo mới lưu mã đơn vị thùng thật thay cho chữ "Thùng".

**Tra và nhận diện đơn vị trong luồng mua (06/12/2026, plan "Đơn vị tính lấy từ danh mục", quyết định 5).** Dòng chứng từ lưu và tra đơn vị theo `code`; giao diện hiện `name`.

| Tình huống | Xử lý |
|---|---|
| Đổi lựa chọn (tạo dòng, đổi sản phẩm, đơn vị hoặc lô) | `findUom` tra mã đang hoạt động. Mã thiếu hoặc đã tắt trả 400 với thông báo “Đơn vị X không tồn tại hoặc đã ngừng hoạt động”. Kiểm PO đang mở nhận có thể dùng mã đã tắt của chính dòng PO nếu mã là đơn vị gốc hoặc hộp và còn quy đổi hợp lệ cho lô thực nhận. |
| Giữ sản phẩm, lô và đơn vị của dòng đã lưu | RR và phiếu kiểm giữ `baseUnitsPerUnit` và `packagingSnapshot` của dòng. Phiếu kiểm dùng mã đã lưu khi payload bỏ `enteredUnit` và giữ ID liên kết với dòng hàng đến. PO giữ quy đổi của dòng PO nháp, hoặc lấy quy đổi của dòng RR đã duyệt khi lấy đơn vị từ RR. |
| Nhận diện dòng theo hộp | `isCartonLine` ưu tiên mã nhập thuộc danh mục `isCarton`, gồm mã đã tắt. Ngoài tập mã đó, mã trùng đơn vị gốc là đơn vị gốc. Mã cũ khác đơn vị gốc chỉ tính là hộp nếu trùng mã đóng gói trong snapshot và hai hệ số dương, bằng nhau. Dùng cho lượng nguyên, BR-08, phát hành, đối soát và cờ `enteredUomIsCarton` trên RR và PO nháp. Phiếu kiểm chỉ có đơn vị gốc hoặc hộp. Dòng kiểm giữ nguyên chỉ tính theo đơn vị gốc khi mã trùng `baseUnitSnapshot` và nằm ngoài tập mã hộp. |
| Tên đơn vị thùng của dòng (FE) | `packagingSnapshot.packageUnit`, không có thì `fallbackPackageUnit`, không có nữa thì chỉ hiện theo đơn vị gốc. Không gõ cứng "Thùng". |
| Hiện một mã ra màn hình (FE) | `name` trong `GET /api/uoms/lookup` (chỉ yêu cầu `authenticate`, trả toàn bộ `{ code, name, isCarton, isActive }`, gồm cả đơn vị đã tắt); mã không có trong danh mục hiện chính mã đó. Ô chọn đơn vị: `label = name`, `value = code`; giá trị đã lưu không có trong danh sách thành một lựa chọn bị khoá. |

Chi tiết PO nháp trả `draftEdit.lines[].baseUnitsPerUnit` (chuỗi thập phân nếu dòng có hệ số), `baseUnitSnapshot` (mã đơn vị gốc đã lưu), `enteredUomIsCarton` (boolean) và `enteredUomAreaMm2` (chuỗi thập phân hoặc `null`). FE sử dụng các trường của dòng PO khi người dùng giữ đơn vị của dòng. Xem [context kiểm hàng](GOODS_RECEIPTS.md#kiểm-hàng-hàng-tạm-giữ-và-hàng-đợi-ghi-nhập) và lịch sử migration mã đơn vị.

`GET /api/purchase-orders` phân trang tại MongoDB khi không lọc theo lượng còn nhận. Backend đọc các phiếu nhập `POSTED` và `DRAFT` của cả trang bằng một truy vấn để tính số lượng cho từng PO. Khi lọc `outstanding=YES` hoặc `NO`, backend đọc phiếu nhập theo nhóm PO khớp các điều kiện khác, tính lượng còn nhận rồi mới phân trang để giữ đúng tổng kết quả. `outstanding=UNKNOWN` trả trang rỗng vì lượng luôn được tính từ dữ liệu chứng từ.

Từ 08/12/2026, `status` của `GET /api/purchase-orders` nhận một hoặc nhiều trạng thái cách nhau bằng dấu phẩy (tối đa 30 ký tự), ví dụ `status=COMPLETED,CLOSED`, và lọc bằng `$in`. FE dùng giá trị này cho tab "Hoàn thành": `COMPLETED` và `CLOSED` vẫn là hai trạng thái lưu riêng nhưng cùng hiện nhãn "Hoàn thành" (`PLAN_chuan_hoa_trang_thai_2026-12-08.md`, S2). Một trạng thái lọc như trước.

`POST /api/purchase-orders/:id/supplier-confirmations` và `POST /api/purchase-orders/:id/amendments` đã được gỡ và trả 404. DTO PO bỏ thông tin xác nhận NCC trên đầu phiếu và dòng. Chi tiết FE hiện vẫn có cột “NCC xác nhận” với giá trị rỗng từ bộ ánh xạ phía FE.

Quyết định người dùng ngày 11/11/2026 bỏ `items[].deliverySchedule` khỏi PO. Đánh giá RR hiển thị `header.expectedOn` cùng lượng PO chưa nhận và phát cảnh báo cho PO `OPEN`/`PARTIAL` cùng kho và sản phẩm còn lượng dương. Ngày dự kiến có thể sau hạn cần hoặc vắng mặt. Lệnh đổi ngày ghi AuditLog `RESCHEDULE_PO_EXPECTED_ON` với lý do, hai phiên bản và giá trị `header.expectedOn` trước/sau.

**Đọc RR (30/11/2026).** `GET /api/replenishments?approvalDecision=APPROVE` gồm RR `APPROVED` và `CLOSED`. Danh sách trả thêm `closedByUser` như chi tiết. `purchaseLineLinks[].purchaseOrder.access` là `READABLE` khi người gọi có `purchase_order:read`, ngược lại `UNAVAILABLE`. `POST /api/replenishments/:id/review` không còn nhận `evaluations` (chỉ lệnh gửi duyệt nhận). `POST /api/replenishments/evaluate` với `requestId` có kho khác `warehouseId` trả 400 `Phiếu đang sửa không thuộc phạm vi`.

`GET /api/purchase-orders/:id/receiving-operations/:key` chỉ xét biên nhận của chứng từ mua, bỏ qua chứng từ ngoài phạm vi, và xác định PO qua chính chứng từ, `header.purchaseOrderId`, `header.arrivalId` hoặc nguồn giữ hộ; không khớp trả `null`.

**Sản phẩm đã tắt (30/11/2026).** PO đã phát hành vẫn được lập, sửa phiếu nhập, ghi nhập mua và ghi giữ hộ NCC. Lập, sửa, phát hành PO và RR mới vẫn bị chặn. Còn tồn: BF03 chưa cất được hàng của sản phẩm đã tắt. Ngày đến của phiếu kiểm so với ngày sản xuất lô theo ngày lịch Việt Nam.

`GET /api/purchase-orders/:id/receiving-summary` trả `documents` thay `schedules` và giữ `quantities`, `tripCount`, `openWork`. Mỗi chứng từ có `kind` (`INSPECTION` hoặc `GR_PURCHASE`), `id`, `documentNo`, `workflowStatus`, `occurredAt` nếu có, `createdAt` và `lines: [{ poLineId, qtyBase }]`. `qtyBase` là chuỗi thập phân. Phiếu kiểm lần theo dòng hàng đến để lấy dòng PO. `poLineId` là `null` nếu dòng chứng từ thiếu liên kết. Danh sách sắp mới nhất theo `occurredAt` hoặc `createdAt` nếu thiếu `occurredAt`, rồi theo ID giảm dần khi cùng thời điểm. Thông tin giá dùng cùng quyền xem giá với PO. FE hiện dùng `GET /api/purchase-orders/:id/receiving-trips` có phân trang và chưa nối `documents` hay lệnh đổi ngày.

PO cũ chưa ghi lại có thể còn `deliverySchedule` trong MongoDB. DTO và đánh giá RR bỏ qua trường này. `saveVersion` thay cả mảng `items` bằng dữ liệu đã lọc nên lần ghi phiên bản tiếp theo loại trường cũ trên PO đó. Không cần chạy migration.

PO `OPEN` hoặc `PARTIAL` cho phép tạo phiếu nhập kho qua `POST /purchase-orders/:id/inspections`. Nháp lưu thành GoodsArrival và GoodsInspection. Lệnh `POST /goods-inspections/:id/receive` kiểm quyền cập nhật, quyền ghi tồn, phiên bản và hạn mức PO. Lệnh ghi GR, tồn và hồ sơ nguồn trong cùng transaction. Xem [API phiếu nhập kho](GOODS_RECEIPTS.md#phiếu-nhập-kho-theo-po).

Khi ghi nhập mua hoặc tạm giữ, `packaging` gồm các phần tử `{lineId, portions: [{packagingState, quantityBase, measuredVolumeMm3, ...}]}`. Mỗi ID xuất hiện một lần và phải thuộc phiếu. Tổng lượng các phần kiện bằng lượng nhập. Dòng kiểm `SEALED` chỉ nhận lượng chia hết quy cách lô và chỉ chứa phần `SEALED`. Với quy cách `SEALED` do client gửi, `sealedPackCount` và `packagingSnapshot` phải khớp lô. BE từ chối khai thể tích cho phần `SEALED`. Khi client khai quy cách cho dòng kiểm `OPENED`, `TORN`, `UNKNOWN` hoặc `LOOSE`, quy cách phải có ít nhất một phần `OPEN` hoặc `LOOSE`. Kiểm sức chứa tính hộp nguyên theo kích thước lô và số hộp. Với hộp nguyên lịch sử có lưu số đo, BE dùng giá trị lớn hơn giữa số đo và thể tích tính theo lô. `PATCH .../destinations` từ chối hai đích cho cùng dòng.

Khi bỏ qua `packaging`, nhập mua và tạm giữ dùng tình trạng bao bì của dòng kiểm nhận nguồn. `OPENED`, `TORN` và `UNKNOWN` tạo một phần `OPEN` cho toàn bộ dòng. `LOOSE` (hàng lẻ, viên rời) tạo một phần `LOOSE`. `SEALED` tạo phần nguyên hộp. Các luồng không truyền tình trạng bao bì tách hộp nguyên và ghi số lượng dư thành một phần `LOOSE`.

BE điền `measuredVolumeMm3` khi phần `OPEN` hoặc `LOOSE` chưa có giá trị hay giới hạn thể tích đã biết. Với `OPEN`, lấy `ceil(quantityBase / piecesPerCarton)` nhân thể tích ngoài thùng của lô. Với `LOOSE`, lấy `quantityBase` nhân thể tích một đơn vị gốc từ `Product.lengthMm × widthMm × heightMm`. BE tính bằng Decimal và làm tròn đến 3 chữ số thập phân. Giá trị client gửi được dùng trực tiếp. Nếu thiếu kích thước dương cần cho công thức, lệnh trả 400 `Thiếu kích thước lô/sản phẩm, cần nhập thể tích thực đo`. For [DIRECT customer returns](RETURN_WORKFLOWS_NATIVE.md#reassessment-claim-and-packaging-correction--20-november-2026), an inspected measurement travels with the whole portion; a partial receipt can use `volumeUpperBoundMm3` for capacity.

GET receipt/custody bổ sung inspectionResult trên từng item để hiển thị chất lượng và tình trạng bao bì từ kiểm nhận; đây là dữ liệu đọc, không thêm field lưu trên item. GET inspection bổ sung arrival, receipts, custodyReceipts. FE chuyển các DTO này thành dòng bảng hiển thị, không ghi trở lại dạng cũ.

For custody lines with a recorded destination balance, `GET /custody-receipts/:id` includes `custodyBalanceQty` and `custodyStocktakeDeltaQty` as base-unit decimal strings. The first is the current physical balance. The second is the signed net stocktake adjustment for that balance since the receipt was posted. Both are balance-level figures. The original receipt quantity stays in `qtyBase`, and `returnAvailableQty` remains the eligible quantity for the receipt line.

Phiếu nhập mua kết thúc ở `POSTED` và cập nhật lượng đã nhận của PO ngay trong luồng ghi nhập. Kho chuyển hàng từ bãi tiếp nhận lên kệ bằng TransferOrder `RELOCATE`. Xem [DTO số dư và quyền trên phiếu](GOODS_RECEIPTS.md#chi-tiết-phiếu-nhập-mua) và [hợp đồng BF03](location-movements/README.md).

Preflight đảo nhập đối chiếu phần đóng gói của giao dịch gốc và lượng khả dụng cộng dồn trên từng số dư. Warehouse đảo nhập mua trực tiếp, tạo `StockReversal POSTED` và khôi phục hạn mức PO. GR từ giữ hộ đảo `STORE` về số dư `SUPPLIER` gốc. Warehouse có thể hủy phiếu giữ hộ NCC `DRAFT` hoặc đảo phiếu `POSTED` theo quyền tại kho. Bằng chứng tùy chọn cho các lệnh đảo nhập mua, nhập khác và giữ hộ NCC. [Điều kiện, quyền và API](GOODS_RECEIPTS.md#hủy-nháp-và-đảo-phiếu).

**Tạo và sửa lô (04/12/2026, QĐ-01).** Khi nhận `manufacturerLot`, `POST /api/lots` và `PUT /api/lots/:id` chuyển mã thành chữ hoa, cắt khoảng trắng ở hai đầu và gộp khoảng trắng bên trong. Ví dụ ` ab   001 ` được lưu thành `AB 001`. API trả 409 nếu mã mới trùng một lô khác cùng sản phẩm, kể cả lô cũ khác kiểu chữ. Tạo lô `VERIFIED` yêu cầu `tone`. Lô `UNKNOWN` có thể để trống Tone. Lô đã có chứng từ hoặc tồn giữ nguyên nhận diện. Từ 10/12/2026 (quyết định người dùng), `piecesPerCarton` không đổi được sau khi lô đã tạo, kể cả khi lô chưa có chứng từ hay tồn: `PUT /api/lots/:id` trả lỗi kiểm tra nếu gửi giá trị khác, gửi lại đúng giá trị đang lưu thì vẫn được. Gửi lại cùng mã của lô đã khóa khi sửa ghi chú giữ nguyên giá trị đang lưu. [Nhập danh mục Excel](EXCEL_AND_OPENING_STOCK.md#catalogue-import-api).

`GET /api/lots` tiếp tục lọc theo sản phẩm, mã lô, Tone, trạng thái xác minh và kho. Bộ lọc danh sách và payload tạo/sửa dùng schema strict. Nếu gửi `calibre` qua GET, POST hoặc PUT, API trả HTTP 400 và nêu trường thừa. Các phản hồi lô, bộ chọn kiểm kê và `GET /api/sales-orders/options` loại khóa cũ khỏi dữ liệu đọc trong thời gian DB còn giữ giá trị. [Migration lô](../09_phat_trien/LOT_CALIBRE_MIGRATION.md).

### Chi tiết và lịch sử lô

`GET /api/lots/:id` yêu cầu `product_lot:read`. `stock[]` gồm các số dư khác 0 tại điểm `LOCATION` trong phạm vi kho. Mỗi dòng có `balanceId`, `warehouse`, `location`, `quality`, `ownerType`, `ownerId` và `quantityBase` dạng chuỗi thập phân. `warehouse` và `location` có `{ id, code, name }`. Các dòng cùng ô được giữ riêng theo chất lượng và chủ sở hữu. `ownerId` là `null` với `STORE`. Phản hồi còn có `product`, `uomCode`, `uomName`, `piecesPerCarton`, ba kích thước thùng theo mm, `tone`, `manufacturedOn`, `identificationStatus`, `verifiedBy`, `verifiedAt`, `verificationReference` và `notes`. Dữ liệu xác minh lịch sử thiếu có thể trống. `identityLocked` phản ánh tham chiếu của lô, kể cả số dư 0 và chứng từ nháp. `PUT /api/lots/:id` yêu cầu `product_lot:update` và `expectedUpdatedAt`. Phiên bản cũ trả 409. Người có quyền vẫn sửa được ghi chú khi lô đã khóa định danh.

`GET /api/lots/:id/movements?page=1&limit=10` yêu cầu cả `product_lot:read` và `stock_movement:read`. Mặc định `page=1`, `limit=10`, tối đa 100 dòng mỗi trang. `data` có `{ items, total, page, limit }`. `total` đếm dòng biến động thấy được trước khi phân trang. Sắp xếp giảm dần theo `occurredAt`, ID biến động rồi ID giao dịch. Lô hợp lệ có thể trả `items: []`, thiếu quyền trả 403, lô không tồn tại trả 404.

| Trường của mỗi dòng | Hợp đồng cho giao diện |
|---|---|
| `id`, `occurredAt`, `operation` | ID dòng dùng làm khóa, thời điểm ghi nghiệp vụ và mã thao tác gốc từ giao dịch cha. |
| `quantityBase` | Lượng đã ghi dạng chuỗi thập phân, theo đơn vị gốc của lô. |
| `from`, `to` | Mỗi đầu có `balanceId`, `warehouse`, `location`, `quality`, `ownerType`, `ownerId`, `before`, `after`. `before` và `after` lấy từ biến động đã ghi, với `"0"` cho tồn bằng 0 và `null` khi thiếu. Số dư hiện tại bằng 0 vẫn có lịch sử. Đầu không có hoặc ngoài phạm vi điểm `LOCATION` của lô trả `null`, gồm các trường tương thích `fromBalanceId`, `fromBefore`, `fromAfter` hoặc `toBalanceId`, `toBefore`, `toAfter` tương ứng. |
| `sourceType`, `sourceId`, `document` | Tra theo loại và `_id` hoặc `documentNo` đã lưu, kể cả ObjectId lịch sử. `document` có `{ id, documentNo, documentKind }` khi có liên kết xác định được và người dùng có quyền đọc phiếu trong phạm vi kho. Thiếu phiếu hoặc thiếu quyền trả `document: null` và giữ dòng. Khi đó `sourceId` dạng mã chữ trả `null`, còn ObjectId gốc có thể được trả dưới dạng chuỗi tương thích. Giao diện dùng `document` để hiện mã và mở phiếu. |

Dữ liệu đọc dựa trên các liên kết đã lưu. API theo lô giới hạn ở các vị trí vật lý của lô, còn `/api/stock-movements` có phạm vi gồm hàng đang chuyển. Ca HTTP `LOT-API-01` đến `LOT-API-11` dựng DB thử cô lập trên MongoDB local `rs0`. [Bộ test Chi tiết lô](../../../test/lot-detail.integration.test.js).

### Đơn vị khi chốt thiếu PO

PO phải ở trạng thái `OPEN` hoặc `PARTIAL` và đã xử lý hết phiếu kiểm nhận nháp. Gửi từ 1 đến 100 dòng, mỗi `poLineId` chỉ xuất hiện một lần. `qty` là chuỗi số thập phân dương trong đơn vị đếm của dòng, tối đa 6 chữ số thập phân. `unit` là mã `quantities[].quantityUnit` từ `GET /api/purchase-orders/:id`. Lượng chốt tối đa bằng lượng còn phải nhận trừ lượng cam kết trên phiếu nhập nháp. Với sản phẩm yêu cầu đơn vị gốc nguyên, BE chỉ kiểm số nguyên khi dòng PO đếm theo đơn vị gốc. Dòng đếm hộp vẫn nhận phần hộp. Rủi ro tạo phần viên lẻ và sai số quy đổi được ghi tại [BF01-01 đến BF01-03](../02_nghiep_vu/WMSD_Quy_tac_nghiep_vu_mua_va_nhap_hang.md#10-điểm-cần-lưu-ý-và-chưa-chốt).

Ví dụ `{ "poLineId": "507f1f77bcf86cd799439011", "qty": "3", "unit": "BOX" }` trên PO có hệ số 4 viên/hộp sẽ cộng 12 viên vào `cancelledRemainderQtyBase`. Với dòng đếm theo đơn vị gốc, BE cộng trực tiếp `qty`.

Payload có trường cũ `qtyBase` trả HTTP 400. Nếu mã `unit` khác đơn vị đếm của dòng PO, API trả HTTP 409 với thông báo “Đơn vị chốt thiếu không khớp, hãy tải lại trang”. Cả hai trường hợp đều giữ nguyên PO. [Schema của yêu cầu](../../../src/modules/purchase-orders/purchase-order.validation.js).

### Tìm chứng từ theo sản phẩm

Từ 11/12/2026, `GET /api/replenishments`, `GET /api/purchase-orders` và `GET /api/goods-receipts` nhận `skuOrName` tùy chọn, dài 1–200 ký tự sau khi cắt khoảng trắng. Từ khóa khớp một phần mã hoặc tên theo danh mục hiện tại, gồm cả sản phẩm đã ngừng hoạt động. Cách so khớp giống danh mục Sản phẩm, bỏ qua hoa thường và dấu tiếng Việt, chấp nhận nhiều khoảng trắng giữa các từ và hiểu ký tự đặc biệt theo nghĩa đen.

BE lọc theo sản phẩm trên toàn bộ dòng chứng từ, đồng thời áp dụng quyền và bộ lọc đang gửi, kể cả `search` của RR/PO hoặc `q` của phiếu nhập. Một dòng khớp là đủ để trả nguyên chứng từ cùng các tổng hiện có. Lọc sản phẩm trước đếm và phân trang, kể cả trước khi tính `outstanding` của PO. Từ khóa không khớp sản phẩm nào trả `items: []` và `total: 0`. Xem [hạn mức RR](REPLENISHMENT_COVERAGE.md#tùy-chọn-nhập-phiếu) và [phạm vi phiếu nhập](GOODS_RECEIPTS.md#tìm-theo-sản-phẩm).

`skuOrName` thuộc hợp đồng API danh sách. Triển khai BE trước FE để các truy vấn mới được schema chấp nhận. API xuất phiếu nhập tiếp tục dùng bộ lọc đã công bố. [Hợp đồng API xuất](GOODS_RECEIPTS.md#api-xuất-phiếu-nhập-kho-11122026)

## Chuyển kho và bán

Contract cập nhật 07/11: [BF03](location-movements/README.md) và
[BF04](putaway/PUTAWAY_API.md). BF03 không có trạng thái PARTIAL, lượng thực lấy
từ ledger. BF04 có `/options` với `sourceWarehouseIds` cho kho được thao tác;
warehouses dùng chọn kho đích; tồn/vị trí vẫn scope. Một nguồn sinh một ITR,
một ITR sinh một TO bằng lock và unique partial index. Nhận toàn hàng hỏng dùng
destinations rỗng, sinh TO hoàn tất không có movement. Replay TO kiểm lại quyền
dispatch/receive. Giữ ID và createdAt của packagingPortions còn lại khi chuyển.

Chuyển ô dùng TransferOrder RELOCATE, một lần xác nhận toàn lệnh bởi người lập. Chuyển liên kho đi TR → duyệt → Dispatch → PICK và bàn giao → transit → Receipt bởi người khác → PUTAWAY → đóng. PICK bắt buộc recipientName, biển số nếu có. Hàng không đạt chuyển vào QUARANTINE. Mỗi bước giữ hạn mức và kiểm quyền/kho/version.

API đơn bán tạo nháp với `header.flow = SIMPLE`. Xác nhận giữ số lượng theo nhu cầu đơn. Khi Sales lập lệnh xuất, phiếu Nháp mới khóa ô bằng `StockReservation` theo từng dòng phiếu. Kho ghi sổ để cập nhật tiến độ. Sales có thể chốt lượng thiếu khi đơn đã giao một phần và hết phiếu Nháp. Owner và Accountant xem được mọi đơn. Sales xem đơn do mình lập và cần kho được phân công để lập lệnh xuất. Warehouse đọc phiếu xuất trong phạm vi kho qua API phiếu xuất. [Hợp đồng đơn bán](sales-orders/README.md)

Quyền phiên lấy từ catalogue theo một trong năm vai trò cố định. Quyền `outbound_delivery:read` tiếp tục chịu phạm vi kho của lệnh giao và yêu cầu xuất nguồn đối với người dùng bị giới hạn theo kho. DTO trong phạm vi này lọc dữ liệu giá, tham chiếu nội bộ và thông tin bằng chứng.

## Bằng chứng và việc đang làm

Dùng endpoint upload riêng của từng nghiệp vụ với xác thực, permission và scope của chứng từ. Route upload chung `POST /api/upload` đã được gỡ. Router hàng lỗi và trả hàng áp dụng xác thực theo route của nhóm, nên `/api/health` và các route xác thực công khai vẫn được xử lý bởi router tương ứng.

07/11: 5/5 integration native đạt, 64 unit/model test đạt (14 profile cần môi
trường bị skip khi chạy mặc định); FE build và 3/3 BF03 presentation test đạt.
Đây là service transaction và build verification, chưa là browser E2E. Số liệu
toàn suite FE bên dưới là bằng chứng lịch sử, không phải kết quả chạy lại lượt này.

Ba test tích hợp native trên DB local riêng đã qua: mua/nhập/xếp từng phần và replay; đảo nhập độc lập; chuyển kho đủ bước. FE build đã qua tại mốc kiểm tra trước các chỉnh sửa tiếp theo. Toàn suite FE hiện có 102 test thất bại/264 qua, 2 lỗi không bắt: nhiều fixture và kỳ vọng vẫn theo hợp đồng cũ; đang chuyển và chưa tuyên bố hoàn thành. Các kiểm tra cần chạy lại sau chỉnh sửa cuối. Không ghi dữ liệu Atlas, không commit/push.

## Historical return-source decision — 7 November 2026

The user confirmed Accountant verification with uploaded evidence for historical customer-delivery sources. This scope is implemented in [the native return contract](RETURN_WORKFLOWS_NATIVE.md). It does not settle broader new-SO external-source gates. Trungph return workflows now use the native registry; local automated verification and rollout limits are recorded in that contract and the PR evidence. No Atlas data or connection change.

## Cảnh báo bổ sung hàng — 11/11/2026

[Hợp đồng RR](REPLENISHMENT_COVERAGE.md) mô tả cảnh báo RR đang mở, PO còn hàng chưa nhận và tồn khả dụng đủ ngưỡng. Lưu và gửi RR cần xác nhận kèm giải trình khi có cảnh báo. Quyết định duyệt và lệnh PO dùng bản RR đã gửi hoặc đã duyệt. Guard coverage theo kho/sản phẩm đã được gỡ khỏi runtime.
