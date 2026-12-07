# Lưu hàng theo kệ, tầng và ô

Quyết định ngày 05/12/2026. Một ô STORAGE chứa tối đa một pallet, một lô. Một lô có thể ở nhiều ô. Mã vị trí và ID hiện có tiếp tục được dùng trong phiếu, nhật ký và kiểm kê. Khu nhận, tập kết, cách ly và giữ hộ có chức năng riêng.

## Dữ liệu và thiết lập

Trong danh mục vị trí, nhập mã kệ, số tầng, ô ngang, chiều cao thông thủy và khoảng chừa nâng. API vị trí nhận `rack: {code, level, bay, heightMm, liftMm}`. Chỉ số tầng và ô bắt đầu từ 1. Bộ kho/kệ/tầng/ô là duy nhất. Giao dịch lưu vị trí tuần tự hóa theo kho, kiểm chiều cao đồng nhất trong tầng và tổng chiều cao các tầng. Hai ô ở hai tầng có thể có chiều cao khác nhau.

**Thêm cả tầng — 07/12/2026.** `POST /api/warehouse-locations/rack-tier` (quyền `warehouse_location:create`, kho trong phạm vi người dùng) nhận `{warehouseId, rackCode, level, bayCount, heightMm, liftMm, idempotencyKey}`. `level` phải bằng tầng cao nhất hiện có cộng 1, nếu không trả 400 "Kệ đã thay đổi. Hãy tải lại để chọn tầng kế tiếp.". `liftMm` phải nhỏ hơn `heightMm`. `bayCount` không vượt số khoang đang hoạt động của kệ. Các ô mới `{rackCode}-T{level}-O{bay}` lấy mặt đáy, khu và cờ lấy hàng từ ô đang hoạt động cùng khoang, rồi được tạo trong một giao dịch sau khi kiểm tổng chiều cao các tầng so với chiều cao kho. Thử lại cùng khóa trả cùng kết quả. Màn hình thiết kế kho gọi API này từ nút **Thêm tầng**.

Vị trí STORAGE mới tạo thiếu cấu hình kệ mang cờ `rackSetupPending`. Hoàn tất cấu hình trong danh mục vị trí trước lần cất đầu tiên. Khi thêm ô ngang cùng tầng, biểu mẫu điền chiều cao từ ô đã có.

Khai báo `stacking` lúc đăng ký lô. Các trường gồm `cartonsPerLayer`, `maxLayers`, `lengthMm`, `widthMm`, `baseHeightMm`, `layerHeightMm`. Số thùng đầy bằng số thùng mỗi lớp nhân số lớp tối đa. Chiều cao mặc định gồm đế và các lớp cần để xếp lượng thực tế. Khi tự đo, nhập `measuredLoad: {lengthMm,widthMm,heightMm}` gồm cả đế. Giữ nguyên kích thước thực đo khi di chuyển nguyên khối, đo lại nếu tách phần của một khối chưa có quy cách. Giảm lượng trong ô giữ số đo gần nhất theo hướng thận trọng. Tất cả kích thước API tính bằng mm.

**Tạo kệ từ ô — 07/12/2026 (quyết định của người dùng).** `POST /api/warehouse-locations/rack` (quyền `warehouse_location:update`, kho trong phạm vi người dùng) nhận `{warehouseId, rackCode, locationIds (1–100, theo thứ tự khoang), heightMm, liftMm, idempotencyKey}`; `liftMm < heightMm`. Các vị trí lưu trữ đang hoạt động, chưa thuộc kệ, không còn hàng, không có nhiệm vụ mở hay khóa kiểm kê trở thành tầng 1 của kệ, khoang 1..n (hoặc nối tiếp sau khoang lớn nhất nếu mã kệ đã có; khi đó `heightMm` phải bằng tầng 1 hiện có). Kho phải có chiều cao thông thủy và tổng chiều cao các tầng không vượt nó. Mỗi vị trí đổi mã và tên thành `{rackCode}-T01-O{bay}`, bỏ cờ `rackSetupPending`; ô 3D gắn với vị trí đổi tên theo, trong cả bản nháp và bản đã áp dụng, `updatedAt` của kho tăng. Một vị trí không đạt thì không vị trí nào đổi (400 "Không tạo được kệ: ô … …"). Vị trí còn hàng vẫn cấu hình kệ ở trang sửa vị trí để nhập kích thước pallet đã đo. Lệnh ghi `OperationRecord` `CREATE_RACK`. Màn thiết kế kho gọi API này từ nút **Tạo kệ từ N ô** (chọn một hoặc nhiều ô ở 2D, hoặc ô sàn ở 3D); sau đó dùng **Thêm tầng**. Ô chưa có vị trí nằm trong khu lưu trữ (chức năng khu không phải tập kết, cách ly, ký gửi/giữ hộ hay nhận hàng) cũng dùng được nếu người dùng có thêm quyền `warehouse_location:create`: màn hình lưu bản nháp với `createLocationForSlots` để tạo vị trí trước, rồi gọi API này với các vị trí vừa tạo (hai lệnh riêng; nếu tạo kệ bị từ chối, vị trí mới vẫn còn và có thể tạo kệ lại).

**Xóa ô kệ — 07/12/2026 (quyết định của người dùng).** `POST /api/warehouse-locations/rack-cells/delete` (quyền `warehouse_location:update`, kho trong phạm vi người dùng) nhận `{warehouseId, locationIds (1–200, không trùng), idempotencyKey}`. Mỗi ô được chọn kéo theo mọi ô cùng kệ, cùng khoang ở tầng cao hơn, nên khoang không bị hở tầng. Thao tác là tất cả hoặc không: một ô trong tập này còn hàng thì trả 400 "Không xóa được: ô … đang có hàng." (`details.cells` liệt kê ô); ô đã từng chứa hàng hoặc có trong chứng từ bị từ chối như `DELETE /warehouse-locations/:id`. Ô 3D gắn với ô bị xóa mất liên kết trong cả bản nháp và bản đã áp dụng, `updatedAt` của kho tăng. Lệnh ghi một `OperationRecord` `DELETE_RACK_CELLS` và nhật ký kiểm toán với mã từng ô. Màn hình thiết kế kho gọi API này khi nhấn **Delete**: ở 3D với các ô kệ đang chọn (Ctrl/Shift + bấm để chọn nhiều), ở mặt bằng 2D với các ô bản vẽ đang chọn (Ctrl + bấm hoặc Shift + kéo khung để chọn nhiều). Xóa ô bản vẽ gắn kệ xóa toàn bộ kệ đó: mọi khoang, mọi tầng cùng mã kệ và mọi ô bản vẽ của kệ (quyết định người dùng 07/12/2026; màn hình gửi ô thấp nhất của từng khoang); nút **Xóa ô** trong khung ô và nút **Xóa khu vực** cũng đi qua API này, nên đều bị chặn khi còn hàng. Ô bản vẽ không gắn kệ chỉ rời khỏi bản nháp; bản vẽ đổi cần Lưu bản nháp và Áp dụng thiết kế như mọi chỉnh sửa khác.

## Vận hành

BF03 sử dụng `lines[].measuredLoad` lúc xác nhận. BF04 sử dụng `destinations[].measuredLoad` lúc xác nhận cất hàng. Phiếu nhận giữ nguyên bước nhận vào khu RECEIVING trước khi cất. Tồn đầu kỳ hỗ trợ ba cột kích thước thực đo gồm đế trong mẫu nhập. Thùng nguyên và viên rời cùng một dòng nguồn có thể vào cùng một ô trong một lần ghi sổ. Một lượt cất mới phải chọn ô trống dù cùng lô. Backend kiểm tra bên trong giao dịch ghi tồn. Hệ thống xét cả hai hướng xoay ngang và trừ khoảng nâng khỏi chiều cao tầng. Từ 06/12/2026, nếu pallet, thùng hoặc thể tích hàng vượt sức chứa, API trả HTTP 400 và hủy ghi sổ trong giao dịch. Người dùng chọn ô khác, chia lượng hoặc sửa số đo theo thực tế. Ngoại lệ duy nhất từ 07/12/2026 (quyết định người dùng, thay câu 06/12 "token cũ không cho phép ghi vượt") là thiếu khoảng nâng khi cất hàng BF04 vào ô đích, xem mục bên dưới. Ô sàn STORAGE cũ kiểm thêm tổng số thùng nguyên cùng kích thước theo lưới hai hướng. Có thể chuyển hàng đã được chấp nhận theo quy tắc cũ ra khỏi ô nguồn.

Khi xác nhận lấy hàng BF04, hệ thống tính sức chứa tại kho nhận theo số lượng thực xuất sau điều chỉnh. Mỗi ô trống, hoạt động, đã cấu hình và ngoài phạm vi khóa kiểm kê được tính một lần. Với ô kệ, số lớp khả dụng bằng phần nguyên của (chiều cao ô − khoảng nâng − chiều cao đế) / chiều cao lớp, giới hạn bởi quy cách lô. Hệ thống kiểm cả đáy pallet, kích thước thùng và số viên/thùng. Lô thiếu quy cách xếp cần số đo khối nguồn để xét ô kệ. Ô sàn cũ dùng lưới thùng đứng, cho xoay ngang.

Phép tính xét cả hàng đang vận chuyển tới kho và hàng tốt của cửa hàng còn ở khu nhận. Hệ thống xét dòng có ít ô phù hợp trước, chọn ô nhỏ nhất đủ chứa hoặc chia lượng sang nhiều ô. Nếu chưa tìm được cách xếp, kho nguồn thấy số lượng còn thiếu chỗ và phiếu chưa xuất. Đây là ước tính thận trọng tại thời điểm xuất, không giữ riêng địa chỉ ô. Khi cất, thủ kho chọn ô thực tế và hệ thống kiểm lại trong giao dịch.

Bản vẽ 2D đặt hình chiếu của một cột ô (cùng kệ, cùng ô ngang), gán một vị trí của cột vào hình chiếu. 3D hiển thị các tầng ở trên cùng hình chiếu, dùng tồn kho của từng vị trí. Bấm tầng kệ hoặc khối hàng để xem mã ô, lô, số thùng nguyên. Lối đi bố trí trên mặt bằng để xe nâng tiếp cận. Sơ đồ vận hành không dùng shuttle.

Khi hoàn tác phiếu xuất trả nhà cung cấp hoặc hoàn tất phiếu xuất bán giao trực tiếp, hệ thống cho phép đưa hàng về số dư gốc nếu pallet xuất một phần vẫn còn trong ô. Nếu số dư đã về 0 sau lần xuất, ô phải trống. Hệ thống chặn ô có số dư khác và kiểm tra sức chứa theo quy cách xếp của lô và tổng lượng sau khi nhập lại. Số đo pallet và xác nhận sức chứa của lần xếp cũ hết hiệu lực khi nhập thêm vào pallet. Nếu lô thiếu quy cách xếp hoặc tải sau khi nhập vượt sức chứa, giao dịch trả lỗi và giữ nguyên tồn kho, chứng từ và giữ chỗ. [Hoàn tác chứng từ trả hàng](RETURN_WORKFLOWS_NATIVE.md#return-drafts-inspections-short-closure-and-reversals-28-november-2026) · [Hoàn tất phiếu xuất bán](GOODS_ISSUES.md)

### Cảnh báo thiếu khoảng nâng khi cất hàng BF04 — 07/12/2026

Chỉ áp dụng cho `POST /warehouse-transfers/tasks/:id/confirm` của nhiệm vụ PUTAWAY và chỉ cho ô đích của lần cất. Khi mặt đáy pallet vừa ô nhưng chiều cao khối gồm đế lớn hơn chiều cao tầng trừ khoảng nâng, API không ghi sổ và trả HTTP 400, `code: "RACK_FIT_WARNING"`, `details: {token, changed, warnings[]}`. Mỗi cảnh báo gồm `locationId, locationCode, loadHeightMm, rackHeightMm, liftMm, availableMm, deficitMm`. Ví dụ tầng 369 mm, khoảng nâng 120 mm, còn 249 mm, pallet 250 mm gồm đế thì `deficitMm` là 1. `token` là băm của từng ô đích: ô, lô, lượng, hình học ô và chiều cao khối. Gửi lại cùng lệnh với `acceptedRackFit` bằng token đó thì giao dịch ghi tồn và đánh dấu `fitAcceptedFor` của số dư bằng hình học ô. Nếu điều kiện đổi giữa hai lần gửi, token mới khác token đã gửi, API trả lại cảnh báo với `changed: true` và không ghi. Vượt mặt đáy, vượt chiều cao tầng hoặc vượt ở ô không phải ô đích BF04 vẫn bị chặn như trước. FE tự gửi lại một lần khi cảnh báo của máy chủ trùng ô và số mm người dùng đã thấy, nên một lần bấm **Bỏ qua cảnh báo và cất hàng** hoàn tất. Nếu khác, FE hiện "Điều kiện thực tế đã thay đổi" cùng số liệu mới để người dùng kiểm lại.

## Chuyển đổi dữ liệu

1. Chạy `node scripts/audit-rack-locations.mjs mongodb://127.0.0.1:27326/TEN_DB?replicaSet=wireframe` với DB cục bộ đã chọn. Lưu kết quả trước khi ánh xạ. Mỗi dòng liệt kê ID vị trí, lô và lượng cơ sở. Dòng cuối tổng hợp theo kho/lô.
2. Giữ ID và sửa vị trí cũ khi ánh xạ 1–1. Với ô đang có hàng, kiểm đếm thực tế và xác nhận một pallet; có thể nhập số đo khi lô cũ thiếu quy cách. Giao dịch yêu cầu một số dư dương, hết giữ hàng, hết nhiệm vụ và vượt qua kiểm tra sức chứa.
3. Với khoang cũ có nhiều lô, nhiều pallet, hoặc nhiều số dư cần phân tách, tạo ô đích và chuyển tồn qua BF03 theo kiểm đếm thực tế. Kết thúc các nhiệm vụ đang mở trước khi sửa địa chỉ. Vị trí sàn cũ vẫn có thể tra cứu và xuất hàng. Chiều cao của kho áp dụng cho địa điểm chưa có tầng kệ.
4. Chạy lại lệnh kiểm tra, so tổng kho/lô và đối chiếu phiếu chuyển. Mọi thay đổi tồn chạy qua API có quyền, phiên bản và lịch sử.

## Kiểm thử

Hai system test dùng HTTP API thực, database ngẫu nhiên riêng trên replica set localhost cổng 27326. Đặt RUN_WAREHOUSE_SYSTEM_TESTS=1, chạy lần lượt `node --test test/LocationMovement.system.test.js` và `node --test test/WarehouseTransfer.system.test.js`. `node --test test/RackCapacity.unit.test.js` kiểm trực tiếp các hàm tính quy cách và sức chứa. Kết quả kiểm giao diện ghi riêng.

### Bằng chứng chạy ngày 05/12/2026

| Mức | Ca nghiệp vụ đã chạy | Kết quả quan sát |
| --- | --- | --- |
| 5.1 · Warehouse Location | 5 ca gọi trực tiếp `rackLoadSize` và `checkBinCapacity` | Tám thùng thành hai lớp; chặn thùng thứ chín; vừa khít; thiếu 1 mm chiều cao; thiếu chiều rộng. |
| 5.2 · Warehouse Location | Chủ kho xác nhận tải thực đo và ánh xạ ô cũ, sau đó tạo ô kế tiếp cùng tầng | ID vị trí, ID lô, số lượng không đổi. Danh mục trả về đúng lô, số thùng và chiều cao thực đo. Chiều cao không đồng nhất bị từ chối. |
| 5.3 · BF03, HTTP API | Chuyển toàn bộ 8 thùng và chuyển lẻ 1 thùng trong ca riêng | Ô nguồn được giải phóng khi hết hàng; ca lẻ giữ phần còn lại. Ô đích ghi đúng lô. |
| 5.3 · BF04, HTTP API | Yêu cầu, duyệt, xuất, lấy, nhận, cất | Đơn hoàn thành và hàng xuất hiện tại ô đích trong kho nhận. |
| 5.3 · BF03, HTTP API | Cùng lô tranh một ô; chuyển lô khác vào ô đã chiếm; vượt khoảng nâng rồi sửa số đo | Chỉ một giao dịch thắng; thử lại cùng khóa không tăng tồn; lỗi giữ nguyên số dư; kích thước vừa khít được chấp nhận. |
| 5.3 · BF03, HTTP API | Kiểm tra chiều rộng vượt ô, thay đổi số đo, xác nhận rồi gửi lại | Đổi số đo phải xác nhận lại. Gửi lại cùng khóa chỉ ghi một giao dịch. |
| 5.3 · BF04, HTTP API | Cất pallet cao hơn khoảng khả dụng 1 mm tại kho nhận | Ô vẫn trống khi cảnh báo xuất hiện. Sau xác nhận, ô chứa đúng 4 viên và đơn hoàn thành. |
| UI bổ sung cho BF03 | Thủ kho đăng nhập trên Chromium, mở sơ đồ WebGL và chọn ô sau khi chuyển | Ô K02-T01-O03 hiển thị lô LOT và 8 thùng nguyên. Ảnh trong thư mục outputs của workspace: BF03-rack-3d.png. |

Cấu hình chạy UI cùng test BF03 qua bốn biến môi trường: `WMS_FRONTEND` trỏ tới checkout frontend, `PLAYWRIGHT_MODULE` trỏ tới entry ESM Playwright, `RACK_UI_EVIDENCE` trỏ tới file PNG đầu ra và `CHROMIUM_EXECUTABLE` tùy chọn trỏ tới Chromium cài sẵn. Vite chỉ lắng nghe localhost trong thời gian kiểm thử.

Bộ tích hợp LocationMovement và WarehouseTransfer đã chạy lại theo thứ tự BF03, BF04. Bộ tồn đầu kỳ cũng đã chạy với MongoDB cô lập, từ xem trước, ghi sổ ở các ô riêng đến chốt kho. Kết quả đối chiếu khi chuyển đổi ô cũ giữ nguyên tổng lượng theo kho và lô. Chi tiết ô kệ hiển thị số thùng nguyên và thể tích bao ngoài của cả khối gồm đế.

### Màn hình vận hành 3D

Chọn **Xem kệ và pallet** trong bản thiết kế. Trang `/warehouses/:id/design?view=rack` ưu tiên mặt bằng đã áp dụng, hiển thị tồn hiện tại của từng ô. Chi tiết kho bổ sung `contents.cartonsPerLayer` và `contents.balanceIds` để vẽ thùng theo lớp và điền nguồn cho BF03. Từ 07/12/2026, `contents` có thêm `cartonLengthMm` và `cartonWidthMm` của lô (tùy chọn, chỉ để vẽ hộp đúng kích thước trên đế pallet). Các khe đế pallet, thùng và băng đóng gói là biểu diễn đồ họa. Nhân viên có quyền lập lệnh có thể chọn ô có hàng rồi bấm **Chuyển hàng từ ô này**.

### Đơn vị đóng gói trên giao diện kho

`GET /api/uoms/packaging-unit` dành cho người dùng đã đăng nhập. API trả về mã và tên khi danh mục có đúng một đơn vị đóng gói đang hoạt động. Khi chưa xác định được đơn vị, giao diện dùng nhãn “Đơn vị đóng gói”.
