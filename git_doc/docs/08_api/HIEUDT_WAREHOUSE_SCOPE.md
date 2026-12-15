# HieuDT — phạm vi 20 UC được giao ngày 12/11/2026

Bản này đối chiếu bảng người dùng dán mới nhất; thay cách xác định phạm vi HieuDT theo bảng 18 UC cũ. Những chức năng bán/kiểm kê/báo cáo đã làm trước được giữ nguyên. Nguồn thiết kế: phiếu duyệt kho/vị trí 05, H06–H08 ở phiếu 16 và H09–H11 ở phiếu 17. Không thêm collection/model, không seed hoặc ghi DB nhóm.

**Phân loại ngày 06/12/2026.** **Cập nhật 12/12/2026:** BF04 chuyển kho đã gỡ (một kho); BF03 chuyển vị trí và cất hàng mua là luồng kho còn lại. [Bối cảnh cũ](../99_lich_su/transfers_BF04/LocationMove_TransferWarehouse.md).

## Đối chiếu màn hình và API

Tất cả API có tiền tố /api, yêu cầu xác thực và quyền thật từ session.

| UC | Màn hình FE | API |
|---|---|---|
| 38 | /warehouses | GET /warehouses; GET /warehouse-catalogue; GET /warehouse-locations |
| 39 | /warehouses/locations/:id | GET /warehouse-locations/:id; DELETE /warehouse-locations/:id (từ 29/11/2026) |
| 40 | /warehouses/create; /warehouses/locations/create | POST /warehouse-catalogue; POST /warehouse-locations |
| 41–42 | /warehouses/locations/:id/edit | PATCH /warehouse-locations/:id |
| 43 | /inventory | GET /inventory/options; GET /inventory |
| 44 | /inventory/:id | GET /inventory/:id; GET /stock-movements?balanceId= |
| — | /inventory/lookup | GET /inventory/lookup (từ 10/12/2026 thay `/inventory/availability`, [hợp đồng](INVENTORY_AVAILABILITY.md#stock-lookup)) |
| 47–48 | /location-moves; /location-moves/:id | GET /location-movements; GET /location-movements/:id |
| 49 | /location-moves/create; /location-moves/:id/edit | POST /location-movements; PATCH /location-movements/:id |
| 50 | /location-moves/:id | POST /location-movements/:id/confirm |
| 51–52 | /transfers; /transfers/:id | GET /warehouse-transfers; GET /warehouse-transfers/:id |
| 53 | /transfers/create; /transfers/:id/edit | POST /warehouse-transfers; PUT /warehouse-transfers/:id |
| 54 | /transfers/:id | POST /warehouse-transfers/:id/review |
| 55 | /transfers/:id | POST /warehouse-transfers/:id/outbound-deliveries; /documents/:id/internal-requirements; /tasks/:id/confirm; /dispatches/:id/cancel |
| 56 | /transfers/:id | POST /warehouse-transfers/dispatches/:id/differences; /differences/:id/review |
| 114–115 | /inventory/movements; /inventory/movements/:id | GET /stock-movements/options; /stock-movements; /stock-movements/:id |
| 120 | /transfers/:id | POST /warehouse-transfers/dispatches/:id/receipts; /documents/:id/internal-requirements; /tasks/:id/confirm |

## Kho, vị trí và tồn kho

`GET /api/warehouse-overview` (quyền `inventory:read`, theo kho được phân công) trả `warehouseCount`, `locationCount`, `balanceCount`, `openRelocations`, `pendingTransfers` và từ 25/11/2026 thêm `openPutaways`, `openPicks` (nhiệm vụ `transfer_orders` loại PUTAWAY/PICK ở trạng thái OPEN/PARTIAL) và `draftIssues` (phiếu xuất `sales_goods_issues` DRAFT). FE "Tổng quan kho" hiện các số này thành danh sách việc cần làm có liên kết.

Chủ cửa hàng (`OWNER`) có phạm vi toàn bộ kho, kể cả khi `warehouseIds` rỗng hoặc kho vừa được tạo. Đối với [thiết kế Kho 3D](../10_Kho3D/STAGE2_ZONES.md#api-và-quyền), quyền sửa kho của Chủ cửa hàng bao gồm quản lý chức năng khu vực. Các vai trò khác vẫn theo quyền thao tác và phạm vi kho được phân công.

GET /warehouses vẫn trả options theo phạm vi; GET /warehouse-catalogue trả danh sách kho cửa hàng với số vị trí; GET /warehouse-catalogue/:id trả chi tiết. POST/PATCH /warehouse-catalogue dùng warehouse_location:create/update để Owner quản lý kho. Mã kho bất biến sau tạo; tên/địa chỉ/mô tả/kích thước/trạng thái được sửa bằng expectedUpdatedAt + idempotencyKey. Không thể ngừng kho còn tồn, reservation, nhiệm vụ mở; thay đổi kích thước vẫn kiểm tra sức chứa thực. Kho được phân công mới hiển thị cho non-Owner; Owner xem toàn bộ. Danh sách vị trí lọc q literal theo mã/tên/khu vực/mô tả, warehouseId, active=true|false, type, page, limit≤100. Chỉ dùng trường mô hình đã duyệt: areaCode, không tạo aisle/rack giả.

Đọc vị trí dùng warehouse_location:read; tạo dùng warehouse_location:create; sửa/trạng thái dùng warehouse_location:update. Owner mặc định có quyền, custom role theo grant và kho. POST nhận warehouseId, code≤50, name≤160, locationType, usableLengthMm/usableWidthMm chuỗi dương, isPickable, isActive, areaCode/description tùy chọn và idempotencyKey. PATCH thêm expectedVersion. Không đổi warehouseId sau tạo. Chỉ STORAGE được isPickable. Chiều cao lấy clearHeightMm thực của kho.

Từ 18/11/2026, giao diện kho và vị trí nhập/hiển thị kích thước bằng mét, chấp nhận dấu phẩy hoặc chấm thập phân (ví dụ `2,125` m gửi `"2125"` mm). API và sức chứa giữ các đơn vị mm và mm³. Chiều cao tại form vị trí chỉ đọc, lấy từ kho được chọn; sửa tại biểu mẫu cập nhật kho. Ô **Cho phép lấy hàng** chỉ bật cho **Vị trí lưu trữ** (STORAGE) và tự bỏ tick khi đổi loại. Khi có nhiệm vụ mở, so sánh giá trị kích thước theo số chính xác; thay đổi cách viết số không tính là đổi kích thước. Dữ liệu cũ giữ nguyên giá trị vật lý.

Lệnh danh mục dùng command/transaction: tải lại actor/quyền, optimistic version, idempotency receipt, audit/outbox. Khóa operationVersion của vị trí cạnh tranh với lệnh ghi tồn/khóa kiểm kê. Không sửa khi freeze; không ngừng/đổi loại/đổi khả năng lấy hàng nếu còn tồn dương, reservation chưa dùng hoặc nhiệm vụ mở; không đổi mã/kích thước khi còn nhiệm vụ. Sau sửa kiểm lại sức chứa thực. Không sinh giao dịch hoặc sửa quantityBase.

GET chi tiết trả warehouse, stock theo lô/chất lượng/chủ hàng, locked, openTaskCount, capacity={capacityMm3,occupiedMm3}. Thiếu kích thước trả null; thiếu quy cách thực đo trả occupiedMm3=null, không suy ra số giả.

POST /warehouse-locations và PATCH đầy đủ nhận thêm `layoutBinding: {slotIds: string[], expectedUpdatedAt: string}` khi người dùng sửa liên kết. Danh sách là toàn bộ ô của vị trí trong bản nháp kho đã chọn. Bỏ qua trường này để giữ liên kết hiện tại, gửi mảng rỗng để bỏ gán. Dùng updatedAt của kho từ lúc chọn ô. Cần quyền sửa thiết kế warehouse_location:update. Lưu vị trí và liên kết trong cùng transaction, kiểm phiên bản kho, ô tồn tại và chưa thuộc vị trí khác, vị trí đang hoạt động khi gán mới. Bản đã áp dụng chỉ thay đổi khi áp dụng thiết kế. Từ 25/11/2026, khi lệnh có `usableLengthMm/usableWidthMm` và vị trí gắn với đúng một ô trong bản nháp, ô đó nhận kích thước mới nếu vẫn vừa khu vực và pallet trong ô (cập nhật `layout3d` và `updatedAt` của kho trong cùng transaction); không vừa thì giữ nguyên ô. Chiều ngược lại (lưu thiết kế → vị trí) mô tả tại [Kho 3D chặng 2](../10_Kho3D/STAGE2_ZONES.md#api-và-quyền).


Chi tiết kho cũng cung cấp vị trí để gán cho ô trên [thiết kế Kho 3D](../10_Kho3D/STAGE2_ZONES.md). Lưu liên kết chỉ ghi ID trong thiết kế; không sửa danh mục vị trí, sức chứa hoặc tồn.

Đọc tồn dùng inventory:read. Bộ lọc warehouseId/locationId/productId/batchId/balanceId/quality/ownerType/q/page/limit. Options lấy sản phẩm/lô/vị trí từ các số dư thuộc phạm vi. Tồn theo từng sản phẩm giữ đơn vị gốc, không cộng gạch khác đơn vị thành KPI tổng. Các số lượng là decimal strings:

- physicalQtyBase: tồn ở điểm vật lý; IN_TRANSIT không tính vật lý.
- transitQtyBase: lượng còn ở điểm giữ IN_TRANSIT liên kết dòng phiếu xuất của kho nguồn.
- custodyQtyBase: lượng CUSTOMER/SUPPLIER; không coi là hàng cửa hàng.
- heldQtyBase: hold thực còn hiệu lực.
- reservedQtyBase: reservation còn lại sau consumed/released/moved.
- pendingQtyBase: lượng nhiệm vụ còn mở chưa được reservation bao phủ; không trừ reservation hai lần.
- usableQtyBase: hàng GOOD/STORE, lô VERIFIED, sản phẩm/kho/vị trí hoạt động, không freeze, trừ hold; gồm hàng tốt ở khu nhận/tập kết.
- availableQtyBase: khả dụng cấp hàng ở STORAGE pickable; trừ reservation, nhiệm vụ chưa được bao phủ và hold, chặn hàng lỗi/giữ hộ/transit/freeze.

Sales chỉ nhận availableQtyBase và định danh catalogue, không nhận tồn vật lý, hold, reservation hoặc tồn giữ hộ. Kho scope áp trước lookup/pagination. Chi tiết không thấy số dư trả 404, kho không có quyền trả 403; không fallback localStorage.

**Update 22 Nov 2026 — blind count removed.** User decision 22 Nov 2026 following lecturer feedback (separate plan/slip, remove blind count, simplified reconciliation, drop closing reason) supersedes the paragraph below. While a stocktake is `COUNTING`, every reader receives the real quantities: `GET /inventory` (+ `/:id`), `GET /warehouse-locations/:id` (`stock[].quantityBase`, `capacity.occupiedMm3`), `GET /stock-movements` (quantity and before/after), `GET /reports?group=inventory`, `GET /lots/:id`, `/lots/:id/movements`, the lot trace endpoints, and the option/lookup endpoints; no `null` quantities and no `blindCount`/`frozen` redaction flags are returned any more (`frozen: true` availability handling of locked bins is unchanged), and `blindCountedLocations` was removed from `GET /transfers/options`. `src/shared/utils/blind-count.js` was deleted. Option lists no longer hide balances of counting locations from non-Owners (they never hid them from Owners); writes into a locked bin are still refused. The paragraph below is kept as dated history only.

### Option lists and stocktake locks (22 Nov 2026)

User decision 22 Nov 2026 ("fix all" for the remaining stocktake items). Stock in a location with an active `StocktakeLocationLock` (`status: LOCKED`) cannot be moved by any writer (`guardLocations` refuses it with `Vị trí đang khóa kiểm kê`), so selection aids must not offer it, **for every role** (Owner included). One helper, `stocktakeLockedLocations(locationIds, session)` in `src/shared/utils/stock.js`, returns the locked location ids; every module below uses it. Writers and their `guardLocations` are unchanged.

Rule: a locked location contributes **zero selectable quantity**. Lists that only ever contain selectable stock drop the row; lists that describe locations/balances with an availability field (or that other screens still need) keep the row, set `availableQtyBase: "0"` where the field exists and add `lockedByStocktake: true`:

| Endpoint | Shape for stock in a locked location |
|---|---|
| `GET /goods-issues/options?deliveryOrderId=` `lines[]` (reserved picking lines) | line omitted |
| Manual goods-issue detail `stockSources[]` (`GET /goods-issues/:id`) | source omitted |
| `GET /direct-sales/options` `stockSources[]` | source omitted |
| `GET /sales-orders/options` `balances[]` | kept, `lockedByStocktake: true`, `availableQtyBase: "0"`; `locations[]` get `lockedByStocktake` |
| `GET /location-movements/options` `balances[]` | balance omitted (not a relocation source); `locations[]` kept with `lockedByStocktake` (also a refused destination) |
| `GET /transfers/options` (`mode=stock`) `balances[]` | kept, `lockedByStocktake: true`, `availableQtyBase: "0"`; `locations[]` get `lockedByStocktake` (`mode=locations` flags locations too) |
| `GET /return-workflows/options` `balances[]` | kept, `lockedByStocktake: true` (no availability field in this shape; a stocktake-sourced defect must still reference the counted balance); `locations[]` get `lockedByStocktake` |
| `GET /return-workflows/lookup?kind=balances` | row kept, `lockedByStocktake: true`, `availableQty: "0"`, `qtyBase` unchanged (physical quantity) |

`GET /inventory` already reported `frozen` and zero `availableQtyBase` for locked locations. Releasing the lock (reconcile → approve, or cancel) makes the stock selectable again. Proof: isolated Mongo script (see the change log entry of 22 Nov 2026, follow-up): with one locked and one unlocked location, the locked one disappears from / is zeroed in the options above for the Warehouse role, an all-permission role and (where the endpoint allows it) Sales; the unlocked one stays selectable; cancelling the slip restores the locked one.

**[Superseded 22/11/2026] Đếm mù ngoài màn kiểm kê (quyết định người dùng 18/11/2026).** Khi một đợt kiểm kê đang `COUNTING`, số dư hiện tại của các vị trí bị đợt đó khóa bằng đúng số sổ đóng băng, nên mọi vai trò trừ Owner nhận các số lượng này là `null` kèm `blindCount: true` (helper `src/shared/utils/blind-count.js`). Áp dụng cho: `GET /inventory` và `/inventory/:id` (mọi trường `*QtyBase` trừ `transitQtyBase`, `frozen: true`); `GET /warehouse-locations/:id` (`stock[].quantityBase` và `capacity.occupiedMm3`, vì thể tích chia cho thể tích thùng cũng suy ra số sổ); `GET /stock-movements` và `/stock-movements/:id` (`quantityBase` cùng `before/after` của cả hai đầu tồn khi một đầu bị ẩn, vì cộng dồn lịch sử cũng ra số sổ và chênh lệch before/after ở đầu còn lại bằng lượng đã chuyển); `GET /reports?group=inventory` (các cột số lượng của dòng, kèm `blindCount: true`; bảng, CSV và Excel ghi "Ẩn khi đang kiểm kê"); `GET /lots/:id` (`balances[].quantityBase`, bỏ `packagingPortions`), `GET /lots/:id/movements`, và truy xuất nguồn gốc lô đang dùng ở route `/lots/:id/trace` (`GET /return-workflows/lots/:id/trace` mục `movements`, `GET /return-workflows/lots/:id/trace/records?section=movements`): `quantityBase` cùng before/after của cả hai đầu tồn là `null` kèm `blindCount: true` (helper `redactMovement`). Các API chọn tồn không đưa ra số dư của vị trí đang đếm (vị trí đã bị khóa, không dùng được): `GET /location-movements/options`, `GET /transfers/options` (trả thêm `blindCountedLocations` = số vị trí bị bỏ; form điều chuyển ghi "Chưa tính N vị trí đang kiểm kê" dưới tổng tồn kho nguồn), `GET /sales-orders/options`, nguồn tồn của bán trực tiếp và của chi tiết phiếu xuất thủ công. Riêng luồng hàng lỗi/trả hàng (`GET /return-workflows/lookup?kind=balances` và options của `native.read.js`) vẫn trả dòng số dư, với `qtyBase`/`availableQty`/`quantityBase` là `null` và `blindCount: true`, vì phiếu hàng lỗi có nguồn Kiểm kê phải trỏ đúng vào số dư của vị trí đang đếm; lệnh tạo phiếu vẫn kiểm số lượng thật ở server. Ở các màn đọc tồn, dòng số dư vẫn được liệt kê (biết có hàng của lô nào, không biết bao nhiêu). Hết `COUNTING` (đối chiếu, hủy) thì số lượng hiện lại. Owner không bị ẩn. Lệnh tạo hàng lỗi nguồn Kiểm kê bị từ chối với người không phải Owner khi đợt còn `COUNTING`, trước mọi phép kiểm số lượng, để không dò được số sổ qua thông báo "vượt lượng" (xem [RETURN_WORKFLOWS_NATIVE.md](RETURN_WORKFLOWS_NATIVE.md)). Đánh giá bổ sung hàng (replenishment) vốn đã bỏ các vị trí đang khóa kiểm kê khỏi tồn khả dụng. Giới hạn còn lại (chấp nhận): before/after của các giao dịch khác ở một vị trí đang hiển thị (ví dụ B) vẫn hiện, nên ghép các giao dịch liền kề của B về lý thuyết vẫn suy được lượng của một lần chuyển A→B.
### Inventory list and detail performance — 17 November 2026

User decision: the list shows an overview; secondary quantities and history belong on the detail page. `GET /api/inventory?view=summary&page=1&limit=20` returns `items`, `total`, `page`, `limit` and `capturedAt`. Each summary item contains `id`, `product`, `sku`, `batch`, `warehouse`, `location`, `unit`, `availableQtyBase`; non-Sales also receive `quality`, `ownerType` and `physicalQtyBase`. Summary omits catalogue IDs, versions, detailed quantities and the duplicate warehouse catalogue. Existing filters, literal search, product-name/ID ordering, scope and exact decimal strings remain unchanged. Missing `view` or `view=full` preserves the detailed row contract for Excel export and existing consumers; its warehouse catalogue now selects only `_id`, code, name, isActive and clearHeightMm. Since 10/12/2026 (user request: the stock list must show cartons, not pieces) every row, summary or full, also carries `piecesPerCarton`: the lot's base units per carton as a string, or `null` when the lot has no carton size. The FE shows quantities as "12 Hộp + 4 Viên" with it; quantities stay in base units.

Balance reads exclude packaging portions and unused metadata before lookups. Product/batch joins project only identity, labels, base unit and eligibility flags. The current page batches reservation, open-task, posted-task-movement and active-hold reads (at most four queries), with a single lock query for its locations. Summary reads stock deductions only for eligible pickable rows. Full/detail reads keep usable, held, pending, reserved, transit, custody, version and freeze values. Read calculations reuse exact reservation/partial-task/hold semantics, including released/consumed holds and execution reservations that must not be counted twice. Snapshot transactions remain; operations sharing a transaction session run sequentially. No stock cache, schema, index, permission or write-command change.

`GET /api/inventory/:id` starts with an indexed balance ID match and projected joins to its own holding point, location or source dispatch, warehouse, batch and product. It checks the resulting warehouse scope and Sales visibility, then calculates only that balance; it does not call the list, load all warehouses/locations/dispatches, sort or count the inventory. Unauthorized/missing detail returns 404; permission denial remains 403. Inventory options reuse their scoped warehouse query and select compact context fields without warehouse 3D layouts or stock packaging.

The FE requests summary for the interactive list and keeps the default full API for Excel. The list has seven columns: SKU/product, lot, warehouse/location, quality/owner, physical, available and an explicit detail link. Sales sees five columns without unavailable physical/quality/owner fields. Details retain permitted quantities; the stock-movement request starts only when an authorized user opens “Xem lịch sử biến động”, with independent pagination. History is not loaded on the list, a failed detail read or without its permission. Deploy paired FE/BE for summary validation and DTO support. No database migration or online write is required.

## Nhật ký tồn

stock_movement:read; list/options/detail áp phạm vi điểm giữ của kho trước phân trang. Bộ lọc q (sản phẩm/SKU/lô/vị trí/operation), warehouseId/locationId/productId/batchId/balanceId, operation, from/to ISO có múi giờ, page/limit. Options.operations lấy distinct từ giao dịch thật được phép xem. Từ/đến ngày gồm hai đầu, ngày đảo hoặc trường lạ bị từ chối 400.

Mỗi hàng là một movements[] đã ghi trong StockTransaction: id dòng, transactionId, operation, occurredAt, recordedAt, performedBy từ User, quantityBase, from/to và before/after. Đầu tồn ngoài scope trả null; không lộ số lượng đầu ngoài kho. source chỉ trả mã/loại/lý do khi người đọc có quyền chứng từ nguồn tương ứng; PICK/PUTAWAY BF04 và receipt TRANSFER dùng stock_transfer:read. Thiếu chứng từ/lý do hiển thị chưa có thông tin, không tự điền người hoặc nguyên nhân.

## BF03/BF04

Từ 15/12/2026, nhân viên kho có quyền xác nhận [lệnh BF03](location-movements/README.md) nhập số thực chuyển trực tiếp trên bảng tiến độ. Dấu **+** tách một dòng sang nhiều ô trong cùng lượt. Các ô trên một dòng phải khác nhau, tổng các phần không vượt lượng chưa chuyển. Lượt đầu phải gồm ô theo kế hoạch. Khi lệnh đã chuyển một phần, nhân viên cùng kho có thể chọn đích mới cho lượng còn lại. Chỉ người lập được hủy phần này. Lịch sử ghi số thực nhận tại từng ô theo từng lượt. Giao dịch kiểm tra khóa kiểm kê và sức chứa, giữ đúng lô, chất lượng, chủ hàng và lượng giữ. Tìm kiếm hỗ trợ tên sản phẩm, SKU và lô. Cả BF03 và [cất hàng](putaway/PUTAWAY_API.md) đều chặn hàng quá kích thước ô trên FE và BE. [Lịch sử BF04](../99_lich_su/transfers_BF04/BF04_API.md).

BF04 options của Sales chỉ trả catalogue kho, không trả locations/holdingPoints/balances/batches/products hoặc sourceWarehouseIds tác nghiệp; đã xác minh đọc trên DB review local. BF04 trả REVISE -> REVISION_REQUIRED; chỉ người lập có quyền update và kho nguồn được sửa/gửi lại chưa duyệt, giữ ID dòng tương ứng. Phiếu xuất DRAFT giữ nguồn thật ngay lúc tạo, chuyển reservation sang PICK task khi sinh TO. Xác nhận PICK + bàn giao là giao dịch nguyên tử đã duyệt; không tạo GI thứ hai. Hủy draft do người lập giải phóng reservation, hủy task/requirement mở, trả hạn mức dòng TR, giữ lịch sử và không ghi tồn.

Detail thêm progress theo dòng dispatch và lineProgress theo dòng TR: dispatchedQtyBase, receivedGoodQtyBase, receivedDamagedQtyBase, transitQtyBase, unresolvedQtyBase. Số nhận lấy phiếu POSTED trừ đảo thực, số transit lấy số dư điểm giữ, không dùng số kế hoạch hoặc tổng UI.

Nhận độc lập, cho phép nhiều lần và tách GOOD/DAMAGED cùng dòng; lượng chưa nhận còn transit. Theo quyết định 17/11, ghi nhận GOOD tại RECEIVING tự tạo ITR/TO PUTAWAY chờ chọn đích. Từ 09/12/2026 (quyết định người dùng) hàng GOOD chỉ nhận vào ô STAGING (khu tập kết dùng chung cho nhập và xuất) và TO PUTAWAY chỉ lấy hàng từ đó; ô RECEIVING không còn nhận hàng GOOD. Nhân viên kho đích mở trang TO riêng để chọn STORAGE và xác nhận; không tạo/chọn đích trong đơn chuyển. Hàng lỗi nhận QUARANTINE kèm lý do; phiếu toàn hàng lỗi không tạo TO rỗng. Tự COMPLETED khi xuất và nhận hiệu lực đủ duyệt, không còn transit/hồ sơ chênh lệch, mọi ITR/TO liên quan đã xong. Thiếu lượng thì giữ mở hoặc dừng chuyển tiếp có lý do sau khi phần đã giao được xử lý xong. Đơn phiếu, Nhiệm vụ và Báo cáo được mở từ ba nút trên trang đơn.

UC56 báo lượng chưa nhận bằng stock_transfer:update và tài khoản thực sự được phân công kho đích, kể cả khi thử lại lệnh; quyền Owner xem toàn kho không tự cấp quyền tạo báo cáo. Dùng expectedVersion của dispatch; chưa vượt transit hoặc trùng hồ sơ mở. Lưu StockDiscrepancy sẵn có với mã CLCK do server cấp, nguồn dispatch và từng sourceLineId. Duyệt dùng stock_transfer:approve_variance, người duyệt khác người báo. APPROVE cần receiptId của phiếu POSTED cùng dispatch được lập sau báo, lượng thực chưa đảo đủ và chưa dùng cho hồ sơ khác. Ghi ApprovalHistory + resolutionEvents liên kết giao dịch thực, không sửa lượng phiếu đã post. REJECT/REVISE lưu lịch sử quyết định và giữ hồ sơ OPEN. Sau RESOLVED, hệ thống xét tự hoàn thành TR. Lượng thiếu chưa có chứng từ xử lý tiếp tục mở; không tự ghi mất hàng/write-off.

FE dùng trang riêng cho tạo/sửa/xem, header/breadcrumb/trạng thái, tìm kiếm/dropdown/phân trang; bảng cuộn ngang trên điện thoại. Lệnh chưa rõ kết quả giữ đúng key/payload để thử lại. Cache tồn/options/overview/nhật ký được làm mới sau các lệnh kho. Không dùng số kho/KPI/tồn/hàng mẫu làm fallback khi API lỗi. Nhãn enum/brand/giao diện là cấu hình hiển thị hợp lệ.

## Kiểm chứng và triển khai

Xem [hướng dẫn kiểm thử local](../09_phat_trien/HIEUDT_LOCAL_TESTS.md). Không có migration schema; giữ collection/index và liên kết tài liệu cũ. Đích review vẫn loopback 27018; không thay DB nhóm hoặc tự triển khai.

## UI kho và vị trí theo từng kho — 12/11/2026
Danh sách /warehouses chỉ liệt kê kho, không tải toàn bộ vị trí. /warehouses/:id dùng warehouse-catalogue/:id để đọc kho và warehouse-locations?warehouseId=:id để đọc vị trí phân trang theo kho đang xem. Các bộ lọc tìm kiếm/loại/trạng thái giữ warehouseId từ URL. Thêm vị trí chọn sẵn kho theo query warehouseId; BE vẫn kiểm quyền/phạm vi khi lưu. Không đổi API hoặc dữ liệu.

## Xóa vị trí trống — 29/11/2026
Theo yêu cầu của người dùng ngày 29/11/2026, trang chi tiết vị trí có nút "Xóa vị trí" và hộp thoại xác nhận; vị trí phải không còn hàng.

`DELETE /warehouse-locations/:id`, body `{expectedVersion, idempotencyKey}` (strict). Mã lệnh `DELETE_STORAGE_LOCATION`, dùng quyền `warehouse_location:update` (không thêm quyền mới; hiện chỉ Chủ cửa hàng có quyền này) và phạm vi kho của vị trí. Lệnh chạy trong một transaction qua `command()` nên có OperationRecord, audit (`code` → null) và SystemEvent; gửi lại cùng khóa trả về biên nhận cũ với `workflowStatus: 'DELETED'`.

Điều kiện, kiểm theo thứ tự:
- Kho của vị trí đang hoạt động (`guardWarehouses`), `expectedVersion` khớp; lệnh tăng `operationVersion` để tranh chấp với lệnh tồn và kích hoạt kiểm kê trên cùng vị trí.
- Không còn số dư dương: lỗi "Vị trí còn hàng…".
- Chưa từng có điểm giữ hàng (StockHoldingPoint) tại vị trí: lỗi "Vị trí đã từng chứa hàng nên phải giữ lại lịch sử…". Lý do: sổ tồn và chứng từ cũ trỏ tới vị trí qua điểm giữ hàng, nên xóa sẽ làm mất nguồn của lịch sử.
- Không có trong phiếu điều chuyển (mọi trạng thái), khóa/ảnh chụp/lần đếm kiểm kê, phạm vi đợt hoặc kế hoạch kiểm kê, phiếu tồn đầu kỳ: lỗi "Vị trí đã được dùng trong …".

Mỗi lỗi từ chối có câu chính dạng `Không xóa được vị trí <mã>: <lý do>.` và một dòng lưu ý tiếng Việt giải thích vì sao trong `details.note` (bắt đầu bằng "Lưu ý:"); sai phiên bản trả 409 với `ERR-CORE-409-001`, các lỗi khác 400 với `ERR-CORE-400-001`. FE hiện câu chính và dòng lưu ý trong hộp thoại; nút bị tắt cũng có tooltip hai dòng cùng kiểu. Vị trí không xóa được thì dùng "Ngừng hoạt động" như trước. Khi xóa, mọi ô 3D trong `layout3d` (bản nháp) đang gắn vị trí được bỏ `locationId` và `updatedAt` của kho tăng trong cùng transaction; ô vẫn còn trên bản vẽ. Bản đã áp dụng (`layout3dApplied`) không đổi tới lần áp dụng thiết kế sau.

FE: `DeleteLocationAction` trên /warehouses/locations/:id, nút tắt kèm lý do khi vị trí còn hàng, đang khóa kiểm kê hoặc còn nhiệm vụ mở; lỗi từ server hiện trong hộp thoại; xóa xong về /warehouses/:warehouseId?tab=locations.

Kiểm chứng: `test/WarehouseLocation.workflow.integration.test.js` thêm ca xóa (Nhân viên bán hàng và Nhân viên kho bị từ chối, vị trí còn hàng/đã có lịch sử bị từ chối, sai phiên bản bị từ chối, vị trí trống bị xóa và ô 3D bỏ liên kết); FE `DeleteLocationAction.test.tsx`.

## Hàng trong kho theo sản phẩm — 29/11/2026
Yêu cầu của người dùng: trang /warehouses/:id hiển thị cả các sản phẩm đang có trong kho, số lượng theo thùng. API mới `GET /warehouse-catalogue/:id/products?page&limit≤100&q` (inventory:read, kiểm phạm vi kho như GET /warehouse-catalogue/:id). Theo yêu cầu cùng ngày của người dùng, Nhân viên bán hàng cũng xem được, nhưng chỉ phần hàng bán được: chủ hàng cửa hàng, chất lượng GOOD, lô VERIFIED, sản phẩm đang hoạt động (cùng điều kiện với bộ lọc bán hàng của /inventory). Đọc số dư > 0 tại các vị trí của kho, không tính hàng đang chuyển; gộp theo sản phẩm và từng lô.

- `cartons` là tổng `sealedPackCount` của các phần đóng gói SEALED trên số dư; `looseQtyBase` là phần còn lại (thùng đã mở hoặc hàng rời) theo đơn vị gốc. Không quy đổi lại bằng hệ số nên không làm tròn hay suy ra thùng.
- Mỗi dòng: productId, sku, product, unit (đơn vị gốc), packageUnit (đơn vị thùng ghi trên bao bì), cartons, looseQtyBase, quantityBase, custodyQtyBase (phần của chủ hàng không phải cửa hàng), locationCount, lots[{batchId, batch, cartons, looseQtyBase, quantityBase, locations[mã vị trí]}].
- Trả thêm total (sau lọc q theo SKU/tên/lô), productCount và totalCartons (toàn kho, không theo q).

FE /warehouses/:id được bố trí lại: tiêu đề phẳng với mã, địa chỉ, trạng thái; một dải bốn số liệu (hộp nguyên, sản phẩm, vị trí hoạt động, kích thước); mỗi sản phẩm một ô số lượng gồm hộp nguyên, phần lẻ và phần giữ hộ; hai tab Hàng trong kho và Vị trí lưu trữ (giữ `?tab=locations` trên URL). Hai bảng cho chọn 5/10/20/50 bản ghi mỗi trang. Bảng ô bản nháp chưa gán được thay bằng thông báo số ô chưa gán và nút mở bản vẽ. Kiểm thử: `test/InventoryMovement.workflow.integration.test.js` (MongoDB local 27018) thêm ca số hộp, lọc, phạm vi kho và phạm vi xem của vai trò bán hàng.
