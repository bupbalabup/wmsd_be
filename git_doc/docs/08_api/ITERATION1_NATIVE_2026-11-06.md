# Đồng bộ Iteration 1 native — quyết định 06/11/2026

Nguồn: người dùng phê duyệt kế hoạch trong chat và yêu cầu triển khai. Các quyết định này thay các phần tương ứng trong phiếu duyệt cũ.

## Danh mục hàng hoá (09/12/2026)

Trong Hàng hoá → Phân loại, `category` mang nhãn Công dụng. Mỗi giá trị trả về `productCount`, số sản phẩm sử dụng giá trị (gồm cả sản phẩm ngừng kinh doanh). Bấm số lượng để mở danh sách sản phẩm liên quan. `GET /api/products` hỗ trợ lọc theo `categoryId`, `origin`, `brand`, `material` hoặc `surface`, có phân trang. Các bộ lọc tên so khớp toàn bộ giá trị danh mục. Tham số `skuOrName` tìm chuỗi con không dấu trong mã hàng hoặc tên sản phẩm, kết hợp với bộ lọc nhóm trước khi phân trang.

Owner đọc `GET /api/products/catalog` với quyền `product:read`. Mỗi nhóm `category/material/surface/brand/origin` trả về tên và trạng thái, riêng phân loại có thêm ID. `PUT /api/products/catalog` yêu cầu Owner và `product:update`, nhận `{kind, name, isActive, id?}`. Dùng ID để sửa phân loại. Trạng thái và tên thuộc tính được lưu trong AppSetting theo từng giá trị. Danh sách bao gồm cả thuộc tính trên sản phẩm hiện có. Ngừng dùng ẩn lựa chọn khi tạo sản phẩm và giữ lịch sử.

POST/PUT sản phẩm nhận đúng một trong hai trường `categoryId` hoặc `categoryName`. Với tên mới, Owner tạo phân loại và gán ID cho sản phẩm trong cùng giao dịch. Nếu tên đã tồn tại, dùng phân loại đang hoạt động tương ứng. Dropdown chỉ hiện hành động tạo khi tìm không thấy kết quả.

Trên form tạo và sửa, nhập thuộc tính mới chỉ chọn tạm. POST/PUT sản phẩm ghi các thuộc tính mới vào danh mục trong cùng giao dịch lưu sản phẩm. Hủy form hoặc lưu thất bại không tạo giá trị trong danh mục.

Form tạo sản phẩm dùng đơn vị Viên và số lượng nguyên. Cả dài, rộng và độ dày đều nhập, sửa và hiển thị bằng cm. Owner sửa thương hiệu, chất liệu, bề mặt và xuất xứ bằng cách chọn từ danh mục. PUT sản phẩm giữ kiểm tra trùng hãng/SKU/màu và phiên bản cập nhật. Chi tiết liệt kê lô qua GET /api/lots?productId=… theo quyền đọc lô. API tiếp tục nhận cả ba kích thước bằng mm. Hãng và xuất xứ chuẩn hoá chữ cái đầu mỗi từ khi tạo.

## Model hiện hành

Registry có 60 collection, gồm Uom. UOM chỉ quản lý mã/tên/isActive/timestamps, mã bất biến; không có conversion collection. Product.baseUnit là mã được BE kiểm ở danh mục hoạt động, không phải ObjectId. Dòng chứng từ giữ hệ số và đơn vị snapshot. Ngừng dùng UOM không đổi lịch sử. Custom UOM chỉ dùng với factor=1 khi là đơn vị gốc; BOX/Thùng lấy số viên từ lô, M2/m² theo kích thước; không chấp nhận làm tròn.

Product thêm surface(100), origin(100), description(2000) tùy chọn. nominalSize chỉ được tính khi đọc, giữ nguyên decimal lengthMm x widthMm, không lưu. Hãng/SKU/màu và categoryId giữ nguyên. Lô không tone/calibre. Supplier thêm taxCode(50), notes(2000), statusReason(2000); status ACTIVE/SUSPENDED/TERMINATED, mặc định ACTIVE, contactName giữ tên mới. Catalogue dùng expectedUpdatedAt, chứng từ dùng expectedVersion.

PurchaseReceipt và CustodyRelease có custodyDecisionId → ApprovalHistory. GR từ giữ hộ dùng custodyReceiptRef gồm documentId/itemId/revision, custodyBalanceId và sources. StockTransaction.movements[].packagingPortionIds giữ ID phần bao bì đã ghi nhận để đảo đúng phần, kể cả balance đã chứa tồn cũ. ApprovalHistory quyết định giữ hộ có decisionScope PURCHASE_CUSTODY, reviewedContent.action ACCEPT/RETURN và reviewedContent.lines. Quyết định bất biến, phân biệt người lập phiếu với Accountant quyết định.

## API và quyền

- GET /api/uoms và GET /:id: uom:read. POST /api/uoms: code,name; uom:create. PUT /:id: expectedUpdatedAt,name; uom:update. PATCH /:id/status: expectedUpdatedAt,isActive,reason; uom:activate. Owner có quyền quản lý; business roles đọc. Không có DELETE hoặc đổi mã.
- Sản phẩm native dùng manufacturerCode/categoryId/baseUnit/heightMm và metadata mới. Không nhận baseUomId, conversionId, thicknessMm hoặc nominalSize ghi vào.
- Form tạo sản phẩm dùng `GET /api/products/options` với quyền `product:read`. Danh mục đang hoạt động hiển thị theo tên và bắt buộc chọn. Khi gửi `POST /api/products`, FE dùng `categories[].id` cho `categoryId` và `uoms[].code` cho `baseUnit`. BE kiểm lại trạng thái của cả hai danh mục khi tạo.
- NCC dùng contactName/status/taxCode/notes, expectedUpdatedAt. names yêu cầu supplier:read và chỉ trả ACTIVE.
- `POST /api/suppliers`: nếu MongoDB báo lỗi `11000` cho unique key `code`, API trả HTTP `409`, `code: "ERR-CORE-409-002"`, `message: "Mã nhà cung cấp đã tồn tại"` và `fieldErrors: [{ path: "body.code", message: "Mã nhà cung cấp đã tồn tại" }]`. FE hiển thị lỗi dưới ô mã NCC và giữ dữ liệu form. Unique index vẫn chặn tạo đồng thời cùng mã; lỗi DB khác tiếp tục theo xử lý hiện có. Xem [service](../../../src/modules/suppliers/supplier.service.js) và [test](https://github.com/minhoa2005/building-material-management/blob/f406cfc338ae99fe5a6821f3d7ed52c78e5ef4a1/test/supplier-create.test.js).
- `GET /api/purchase-orders/supplier-options` dùng `purchase_order:read` để lấy bộ lọc NCC cho danh sách PO. Query `warehouseId` là tùy chọn và dùng cùng scope với danh sách PO. Response `data: [{ id, code, name }]` lấy từ snapshot trên PO, gộp theo ID NCC và lấy snapshot mới nhất trong phạm vi. Kết quả gồm NCC lịch sử có snapshot đầy đủ. Form tạo/sửa PO tiếp tục dùng danh sách NCC đang hoạt động từ API danh mục.
- RR → PO là một–một, unique index bảo vệ cả hai lệnh đồng thời. PO có giá, currency và tổng decimal; Owner/Accountant xem giá, các vai trò khác bị redaction. Confirm kiểm lại quyết định duyệt, lượng, sản phẩm và NCC.
- Quyết định 11/11/2026 cho phép sửa nội dung PO ở trạng thái nháp. Khi `OPEN` hoặc `PARTIAL`, Accountant có thể đổi ngày dự kiến chung cho phần chưa nhận. Khi ngừng chờ phần đó, dùng quy trình đóng. Xem [hợp đồng PO hiện hành](NATIVE_MODEL_RUNTIME.md#mua-và-nhập).
- Kiểm nhận ACCEPT chỉ GOOD; confirm tạo GR/CustodyReceipt DRAFT, không ghi tồn. Post GR trực tiếp ghi STORE/GOOD tại RECEIVING. Post custody ghi SUPPLIER vào CUSTODY/QUARANTINE; REJECT không ghi tồn. Lượng giữ hộ không tính đã nhập sở hữu PO.

### Giữ hộ

Các POST dưới /api/custody-receipts/:id đều có expectedVersion,operationKey.

Hợp đồng hiện hành bổ sung hủy phiếu giữ hộ NCC `DRAFT` và đảo phiếu `POSTED`. Xem [quyền và payload](GOODS_RECEIPTS.md#hủy-nháp-và-đảo-phiếu).

| Đường dẫn | Body bổ sung | Quyền |
|---|---|---|
| reinspections | reason,evidenceIds,lines[{custodyItemId,qtyBase,qualityCode}] | goods_receipt_inspection:update |
| resolution-decisions | reason,evidenceIds,decision ACCEPT/RETURN,lines[{custodyItemId,qtyBase,reinspectionId?}] | purchase_custody:decide — Accountant |
| purchase-receipts | decisionId,expectedPoVersion,lines[{custodyItemId,qtyBase,destinationLocationId}] | purchase_custody:execute — Warehouse |
| releases | decisionId,lines[{custodyItemId,qtyBase}] | purchase_custody:execute — Warehouse |

POST /api/custody-releases/:id/post có expectedVersion,operationKey,recipientName; cùng quyền execute. GET /api/custody-releases/:id dùng quyền đọc nhận mua. Decision command trả decisionId, replay trả cùng ID. Kết quả kiểm lại là GoodsInspection CONFIRMED mới, không tạo chuyến vật lý mới. Quyết định áp dụng đúng source version; một lần lập phiếu tiêu thụ quyết định, lượng còn lại lập quyết định mới. Tổng lượng đã thực hiện và nháp không vượt nguồn. ACCEPT cần GOOD, headroom PO và PO mở. RETURN vẫn được thực hiện khi PO đã đóng.

GR từ giữ hộ trừ SUPPLIER và cộng STORE trong một transaction, giữ packaging và tổng lượng vật lý; không nhập từ bên ngoài lần hai. Quy tắc tách bao bì giữ nguyên: thùng niêm phong chia theo nguyên thùng; phần mở/lẻ phải chọn trọn phần và giữ thể tích đã ghi. Trả NCC chỉ giảm SUPPLIER, không giảm lượng PO nhận sở hữu. Kho, người dùng, chứng cứ, nguồn, trạng thái, version, freeze và capacity được kiểm phía BE.

Đợt FE 07/11 dùng bộ lọc NCC của PO và lấy `batches` trực tiếp từ `inspection-context`. DTO nhận mua trả `capabilities.writeWarehouse` để tách quyền xem xuyên kho của Accountant với quyền thao tác trong kho được giao. Capability đảo nhập kiểm cả `post` và `reverse`; post GR từ giữ hộ kiểm thêm `purchase_custody:execute`. FE kiểm grant của từng lệnh giữ hộ và từng bước put-away. Các modal quyết định giữ hộ, kiểm lại và đảo nhập dùng danh sách tệp đã gắn, gửi `evidenceIds` và dùng version trả về khi gắn tệp mới.

### Đảo nhập

`POST /api/goods-receipts/purchase/:id/reverse` nhận `expectedVersion`, `expectedPoVersion`, `operationKey`, `reason` và `evidenceIds?`. Warehouse cần cả quyền đảo và ghi nhận tại kho. Lệnh tạo `StockReversal POSTED` trong cùng transaction.

Đảo nhập trực tiếp giảm `STORE`. Đảo nhập từ giữ hộ chuyển `STORE` về số dư `SUPPLIER` gốc. Unique index trên `reversedTransactionId` và khóa thao tác bảo vệ hạn mức PO khỏi ghi lặp. Điều kiện hiện hành kiểm phần đóng gói của phiếu, lượng khả dụng và chứng từ phụ thuộc. Trường `approvalDecision` giữ cho hồ sơ lịch sử. [Điều kiện chi tiết và API](GOODS_RECEIPTS.md#hủy-nháp-và-đảo-phiếu).

## Mapping FE đợt sau

Checklist chuyển các form cũ sang hợp đồng native: baseUomId→baseUnit code; thicknessMm→heightMm; brand→manufacturerCode; category text→categoryId; contactPerson→contactName; cooperationStatus→status; expectedVersion catalogue→expectedUpdatedAt. Không giả conversionId tương ứng UOM; bỏ endpoint conversion cũ. Render nominalSize chỉ đọc. Đổi /po-inspections thành /goods-inspections. Nhận mua cần ownershipDecision/qualityCode/packagingCondition và destinations. Tình trạng `LOOSE` ghi nhận hàng lẻ. Xem [tình trạng bao bì và cách ước tính thể tích](NATIVE_MODEL_RUNTIME.md#mua-và-nhập). Đảo nhập không cần review bước hai. Trạng thái nối form tạo sản phẩm ghi ở mục API và quyền.

## Dữ liệu và giới hạn triển khai

Script scripts/migrate-iteration1-native.mjs mặc định dry-run, chỉ nhận DB loopback có tên wmsd_api_test_* hoặc wmsd_migration_test_*. PENDING→SUSPENDED (chưa xác nhận hoạt động), INACTIVE→SUSPENDED; ACTIVE giữ nguyên, không suy TERMINATED. Seed UOM từ baseUnit và snapshot đơn vị đang dùng, báo mã không có quy tắc quy đổi. Không đổi snapshot, không gộp PO, chặn legacy thiếu nguồn hoặc nhiều PO cùng RR. --apply chỉ ghi test DB local. Không chạy Atlas hoặc DB demo đang dùng.

Lệnh: node scripts/migrate-iteration1-native.mjs --uri=mongodb://127.0.0.1:27017/wmsd_migration_test_example?replicaSet=rs0 [--apply]. Bổ sung quyền vào catalogue/role mặc định; DB đang dùng cần đồng bộ quyền trước rollout có kiểm soát.

[Kết quả kiểm chứng](ITERATION1_NATIVE_VERIFICATION.md). [Data Dictionary mới](../03_thiet_ke/DB_Current_2026-11-06_60/WMSD_Data_Dictionary.md), [sơ đồ quan hệ](../03_thiet_ke/DB_Current_2026-11-06_60/Iteration1_Model_Relationships.svg).
