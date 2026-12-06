# Lưu hàng theo kệ, tầng và ô

Quyết định ngày 05/12/2026. Một ô STORAGE chứa tối đa một pallet, một lô. Một lô có thể ở nhiều ô. Mã vị trí và ID hiện có tiếp tục được dùng trong phiếu, nhật ký và kiểm kê. Khu nhận, tập kết, cách ly và giữ hộ có chức năng riêng.

## Dữ liệu và thiết lập

Trong danh mục vị trí, nhập mã kệ, số tầng, ô ngang, chiều cao thông thủy và khoảng chừa nâng. API vị trí nhận `rack: {code, level, bay, heightMm, liftMm}`. Chỉ số tầng và ô bắt đầu từ 1. Bộ kho/kệ/tầng/ô là duy nhất. Giao dịch lưu vị trí tuần tự hóa theo kho, kiểm chiều cao đồng nhất trong tầng và tổng chiều cao các tầng. Hai ô ở hai tầng có thể có chiều cao khác nhau.

Vị trí STORAGE mới tạo thiếu cấu hình kệ mang cờ `rackSetupPending`. Hoàn tất cấu hình trong danh mục vị trí trước lần cất đầu tiên. Khi thêm ô ngang cùng tầng, biểu mẫu điền chiều cao từ ô đã có.

Khai báo `stacking` lúc đăng ký lô. Các trường gồm `cartonsPerLayer`, `maxLayers`, `lengthMm`, `widthMm`, `baseHeightMm`, `layerHeightMm`. Số thùng đầy bằng số thùng mỗi lớp nhân số lớp tối đa. Chiều cao mặc định gồm đế và các lớp cần để xếp lượng thực tế. Khi tự đo, nhập `measuredLoad: {lengthMm,widthMm,heightMm}` gồm cả đế. Giữ nguyên kích thước thực đo khi di chuyển nguyên khối, đo lại nếu tách phần của một khối chưa có quy cách. Giảm lượng trong ô giữ số đo gần nhất theo hướng thận trọng. Tất cả kích thước API tính bằng mm.

## Vận hành

BF03 sử dụng `lines[].measuredLoad` lúc xác nhận. BF04 sử dụng `destinations[].measuredLoad` lúc xác nhận cất hàng. Phiếu nhận giữ nguyên bước nhận vào khu RECEIVING trước khi cất. Tồn đầu kỳ hỗ trợ ba cột kích thước thực đo gồm đế trong mẫu nhập. Thùng nguyên và viên rời cùng một dòng nguồn có thể vào cùng một ô trong một lần ghi sổ. Một lượt cất mới phải chọn ô trống dù cùng lô. Backend kiểm tra bên trong giao dịch ghi tồn. Hệ thống xét cả hai hướng xoay ngang và trừ khoảng nâng khỏi chiều cao tầng. Từ 06/12/2026, nếu pallet, thùng hoặc thể tích hàng vượt sức chứa, API trả HTTP 400 và hủy ghi sổ trong giao dịch. Người dùng chọn ô khác, chia lượng hoặc sửa số đo theo thực tế. Token xác nhận cảnh báo cũ không cho phép ghi vượt. Ô sàn STORAGE cũ kiểm thêm tổng số thùng nguyên cùng kích thước theo lưới hai hướng. Có thể chuyển hàng đã được chấp nhận theo quy tắc cũ ra khỏi ô nguồn.

Khi xác nhận lấy hàng BF04, hệ thống tính sức chứa tại kho nhận theo số lượng thực xuất sau điều chỉnh. Mỗi ô trống, hoạt động, đã cấu hình và ngoài phạm vi khóa kiểm kê được tính một lần. Với ô kệ, số lớp khả dụng bằng phần nguyên của (chiều cao ô − khoảng nâng − chiều cao đế) / chiều cao lớp, giới hạn bởi quy cách lô. Hệ thống kiểm cả đáy pallet, kích thước thùng và số viên/thùng. Lô thiếu quy cách xếp cần số đo khối nguồn để xét ô kệ. Ô sàn cũ dùng lưới thùng đứng, cho xoay ngang.

Phép tính xét cả hàng đang vận chuyển tới kho và hàng tốt của cửa hàng còn ở khu nhận. Hệ thống xét dòng có ít ô phù hợp trước, chọn ô nhỏ nhất đủ chứa hoặc chia lượng sang nhiều ô. Nếu chưa tìm được cách xếp, kho nguồn thấy số lượng còn thiếu chỗ và phiếu chưa xuất. Đây là ước tính thận trọng tại thời điểm xuất, không giữ riêng địa chỉ ô. Khi cất, thủ kho chọn ô thực tế và hệ thống kiểm lại trong giao dịch.

Bản vẽ 2D đặt hình chiếu của một cột ô (cùng kệ, cùng ô ngang), gán một vị trí của cột vào hình chiếu. 3D hiển thị các tầng ở trên cùng hình chiếu, dùng tồn kho của từng vị trí. Bấm tầng kệ hoặc khối hàng để xem mã ô, lô, số thùng nguyên. Lối đi bố trí trên mặt bằng để xe nâng tiếp cận. Sơ đồ vận hành không dùng shuttle.

Khi hoàn tác phiếu xuất trả nhà cung cấp hoặc hoàn tất phiếu xuất bán giao trực tiếp, hệ thống cho phép đưa hàng về số dư gốc nếu pallet xuất một phần vẫn còn trong ô. Nếu số dư đã về 0 sau lần xuất, ô phải trống. Hệ thống chặn ô có số dư khác và kiểm tra sức chứa theo quy cách xếp của lô và tổng lượng sau khi nhập lại. Số đo pallet và xác nhận sức chứa của lần xếp cũ hết hiệu lực khi nhập thêm vào pallet. Nếu lô thiếu quy cách xếp hoặc tải sau khi nhập vượt sức chứa, giao dịch trả lỗi và giữ nguyên tồn kho, chứng từ và giữ chỗ. [Hoàn tác chứng từ trả hàng](RETURN_WORKFLOWS_NATIVE.md#return-drafts-inspections-short-closure-and-reversals-28-november-2026) · [Hoàn tất phiếu xuất bán](GOODS_ISSUES.md)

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

Chọn **Xem kệ và pallet** trong bản thiết kế. Trang `/warehouses/:id/design?view=rack` ưu tiên mặt bằng đã áp dụng, hiển thị tồn hiện tại của từng ô. Chi tiết kho bổ sung `contents.cartonsPerLayer` và `contents.balanceIds` để vẽ thùng theo lớp và điền nguồn cho BF03. Các khe đế pallet, thùng và băng đóng gói là biểu diễn đồ họa. Nhân viên có quyền lập lệnh có thể chọn ô có hàng rồi bấm **Chuyển hàng từ ô này**.

### Đơn vị đóng gói trên giao diện kho

`GET /api/uoms/packaging-unit` dành cho người dùng đã đăng nhập. API trả về mã và tên khi danh mục có đúng một đơn vị đóng gói đang hoạt động. Khi chưa xác định được đơn vị, giao diện dùng nhãn “Đơn vị đóng gói”.
