# Tóm tắt thay đổi (cập nhật liên tục)

Chưa commit/push. BE = `building-material-management`, FE = `FE/NameUi`. Cập nhật lần cuối: 12/12/2026.

## 1. Nghiệp vụ / code
- Một kho duy nhất; gỡ BF04 (chuyển kho). Code cũ ở nhánh `backup/warehouse-transfer-bf04`.
- 3 đơn vị cố định Hộp/Viên/Mét vuông (shim `src/shared/utils/units.js`); bỏ collection units.
- Bỏ collection customers và `customerId` (khách nhập tay trên đơn bán).
- Role cố định 5 vai trò: **giữ** collection `roles` (users trỏ `roleId`); không có API tạo role.
- `listUsers` sắp xếp `createdAt` + `_id` → danh sách tài khoản không còn mất dòng khi phân trang.
- Admin không tự khoá mình: đã có sẵn (BE 400 + FE vô hiệu nút), không sửa.

## 2. Seed — đã xoá
- `src/seeds/` toàn bộ; `src/migrations/rebuild/deploy.js`, `product-categories.js`.
- Scripts: add-product-categories, demo-return-workflows, deploy-reviewed-db, generate-fe06-thunder, migrate-seed-passwords, prepare-trung-demo, seed-bf03, start-fe06-thunder, start-trung-demo (.mjs/.ps1).
- npm scripts: seed, seed:goods-receipts, test:fe06:pack, test:fe06:server, db:demo, db:local:seed, db:local:verify, db:deploy, db:categories, demo:returns, test:db-rebuild.
- `local-mongo.mjs`: bỏ demo/seed/verify, dọn import thừa.
- Test: 2 test tích hợp trả hàng (phụ thuộc seed) và 8 test của hieudt.
- Docs: 3 tài liệu seed, 3 file JSON dữ liệu mẫu, `docs/api/fe06-iteration1/seed-ids.json`.
- Chuyển chỗ (không xoá): `src/seeds/data/permissions.data.js` → `src/config/permissions.js`.

## 3. Tài liệu
- Sửa: README, AGENTS/CLAUDE/GEMINI (giống hệt nhau), git_doc README/MODEL_MAP/5 tài liệu 09_phat_trien (ghi chú "chỉ còn là lịch sử"), changelog (`git_doc/change_logs.md`, `src/models/CHANGELOG.md`).
- Còn nhắc seed ở dạng lịch sử: context.md, docs/rtm.md, docs/ai-log.md, một số tài liệu git_doc cũ. Thư mục `.local/` (git ignore) giữ nguyên.

## 4. Sheet Project_Tracking (Drive)
- Xoá toàn bộ UC Cancelled; đánh lại UC-01..UC-161; sửa In-Charge theo lịch sử code.

## 5. Report 1 (Google Doc)
- Thêm LI-12..LI-18; sửa LI-04, LI-10, FE-08 (role cố định); thêm dòng Change Log 12/12/2026.
- Section IV (hình quy trình bán hàng cũ): đã sửa ngày 14/12, xem mục 26.

## 6. Kiểm tra gần nhất
- `app.js` nạp được; `npm test` 2/2 pass; `docs:check` pass (trước đợt dọn file cuối).

## 7. Lỗi "Unsupported unit filter operator 0" (đã sửa)
- `src/shared/utils/units.js`: thiếu `$or` (ngữ cảnh kiểm hàng theo PO dùng) → thêm `$or/$and/$eq`, mảng.
- GET 145 route trên bản sao DB local: không có 500. Chưa thử thao tác ghi / giao diện. FE không đổi.

## 8. Rà toàn bộ đơn vị tính (12/12/2026)
- `units.js`: truy vấn chọn trường bị mất `_id` → phiếu xuất không có lựa chọn quy đổi. Đã sửa.
- FE `inspectionQuantities.ts`: `"M2"` → `"Mét vuông"`; sửa chú thích trong `products/types.ts`.
- Chạy thử luồng ghi trên DB tạm: sản phẩm → xuất kho OK. Chưa thử trả hàng, duyệt kiểm kê, giao diện, dữ liệu Atlas.

## 9. Đơn vị là const, bỏ ObjectId (13/12/2026)
- `units.js`: chỉ còn const `UNITS` + `findUnit`; bỏ `Uom` giả lập và ObjectId. `conversions.uomId` lưu mã.
- Gỡ toàn bộ `Object.freeze` trong `src/`, `scripts/`.
- Script mới `scripts/migrate-conversion-unit-codes.mjs`; **đã ghi vào Atlas**: 770 quy đổi. Sao lưu: `E:\Doan\db-backups\conversions-uomId-2026-12-13.json`.
- Đã chạy thử luồng nghiệp vụ trên DB tạm; FE không đổi.
- **Cần làm:** commit/push để máy khác đọc được dữ liệu mới. Nhánh `HieuDT` sau `origin/main` 4 commit (trùng `change_logs.md`).

## 12. Thuộc tính sản phẩm bắt buộc (13/12/2026)
- Dài, Rộng, Độ dày, Khối lượng mỗi viên bắt buộc khi tạo và sửa (BE + FE); bỏ mặc định ngầm 600×600×10 mm.

## 10. Đơn xuất theo Hộp + Viên, Khả dụng theo ĐVT (13/12/2026)
- BE: thêm `lineProgress[].pickLots`, `sourceOptions[].piecesPerCarton` (`sales-read.service.js`, `direct-sales.service.js`, `sellable-stock.js`).
- FE: hộp thoại lập lệnh xuất, phiếu xuất (chi tiết/sửa/xác nhận/in), cột "Khả dụng"; file mới `shared/lib/cartonQuantity.ts`, `goods-issues/issueQuantity.ts`.
- tsc, eslint, 49 test liên quan đạt; đã xem trên trình duyệt với DB tạm (không ghi Atlas). Chưa commit.

## 11. Dọn dữ liệu trên Atlas (13/12/2026)
- Đã xoá 18.780 bản ghi: đơn phiếu, tồn, nhật ký, dữ liệu mẫu, 28 NCC, 2 kho, 16 tài khoản. Giữ: vai trò, danh mục, cài đặt, 3 sản phẩm (6 lô, 8 quy đổi), KHO-ANH-01 (289 vị trí), 14 tài khoản.
- Sao lưu trước khi xoá: `E:\Doan\db-backups\atlas-before-cleanup-apply-2026-12-13.ejson` (có mật khẩu băm, không đưa lên git).
- Đã sửa thêm: ngưỡng tồn TS25-VGP802 chuyển sang KHO-ANH-01; gỡ `calibre` ở 3 lô (bản gốc: `atlas-threshold-calibre-2026-12-13.ejson`).

## 13. Report 1 đồng bộ với code (13/12/2026)
- Sửa FE-01, FE-03, bỏ "calibre", FE-08, bảng viết tắt, số hình; thêm dòng Change Log. Chưa sửa Figure 1 và tiêu đề hình Figure 3.

## 14. Report 3 và Project Tracking (13/12/2026)

- Project Tracking: sửa mô tả UC-01/03/04 (chỉ Sales), UC-26/27 (bỏ calibre), UC-72/73 (Khu tập kết).
- Report 3: sửa BR-09, Quick Search, một kho mỗi tài khoản, khối lượng mỗi viên, đơn vị cố định, quyền Owner, dẫn chiếu UC.
- Chưa làm: đánh số lại UC/FE, bỏ phần ngoài phạm vi, thêm BF-03 và UC thiếu, danh sách màn hình, mã SC.

## 15. Phiếu nhập và chuyển kho trong tài liệu (13/12/2026)

- Report 1 FE-03, GAP-01, GAP-03 và Tracking UC-17: bỏ phân hàng đạt/lỗi.
- Report 3: xoá III.8.2, I.2.4, 15 UC chuyển kho ở danh mục và ma trận; sửa BR-07, BR-08.
- Chưa làm: phần chuyển kho còn lại, đơn vị tính, giao hàng, BF-03, UC thiếu, đánh số lại; UC Spec.

## 16. Đổi mã UC trong Report 3 (13/12/2026)

- Danh mục UC và ma trận quyền: mã theo Project Tracking; xoá 6 dòng đơn vị tính và giao hàng.
- Đã đổi 399 dẫn chiếu UC ở mục I, III, IV, V bằng Apps Script.
- Chưa làm: mục II; 12 dòng chuyển kho và đơn vị tính còn mã cũ.

## 17. Xoá phần thừa trong Report 3 (13/12/2026)

- Mục I, III, IV, V: xoá 3 khối, 22 dòng (chuyển kho, đơn vị tính, giao hàng), viết lại 58 câu, đánh lại III.14–17.
- Mục II không đổi. Chưa làm: mục lục, sơ đồ dạng ảnh, mã UC cũ ở mục II.

## 18. Chỉnh mục III Report 3 theo template (13/12/2026)

- Notification Center thành III.15; Background Job III.16; External API III.17; sửa dẫn chiếu.
- Mục 4.2: 160 thành 139 use case.

## 19. Sửa mục II Report 3 (13/12/2026)

- Xoá 31 mục (chuyển kho, đơn vị tính, giao hàng), đổi mã UC theo Tracking, đánh lại số mục.
- Code BE/FE vẫn còn module giao hàng, khác với tài liệu.
- Chưa làm: mã màn hình SC trong mục II, mục lục.

## 20. Mô tả đủ và rà UC spec mục II Report 3 (13/12/2026)

- Đủ 139/139 UC theo khung bảng mẫu 4 cột: sửa 63 bảng, dựng lại 24 bảng 2 cột, thêm UC-93..98 (mục 9.28–9.33).
- Nội dung sai đã sửa theo code: UC-04, UC-05 (duyệt phải đúng lượng đề nghị, bắt buộc lý do), UC-06 (thêm đóng đề nghị), tác nhân UC-81/82 (bỏ Warehouse Staff)...
- Chưa làm: mục lục; 6 mục tóm tắt không phải UC (4.1, 4.3, 5.9, 8.8, 9.1, 9.2); ma trận quyền UC-109/111/112 đang ghi "—" dù code cấp quyền cho Accountant.
- Code BE/FE không đổi trong lượt này.

## 21. Đặc tả toàn bộ UC trong Project Tracking (13/12/2026)

- Report 3: thêm 22 UC còn thiếu (15, 23, 54–58, 61, 70–74, 80, 92, 120–123, 149–151) vào mục II, bảng danh mục và ma trận quyền; tổng 161 UC.
- Xoá 6 mục tóm tắt không phải UC (4.1, 4.3, 5.9, 8.8, 9.1, 9.2), đánh lại số mục.
- Chưa làm: mục lục, sơ đồ use case (mục 4.3), ma trận quyền UC-109/111/112.
- Code BE/FE không đổi trong lượt này.
- Ma trận quyền UC-109, 111, 112: cột Accountant ghi "Historical compatibility" (trước là "—"). Store Owner giữ "—" dù code cho kế thừa quyền.

## 22. Rà Report 1 và đánh số đề mục phần Proposed Solution (13/12/2026)

- Report 1 mục IV: thêm 8 đề mục đánh số (1. Solution Overview … 8. Supplier Return Process), cập nhật mục lục.
- Rà toàn bộ Report 1 và 6 sơ đồ; các điểm lệch mới được báo lại, chưa sửa nội dung.
- Code BE/FE không đổi trong lượt này.

## 23. Số điện thoại bắt buộc khi tạo đơn bán (13/12/2026)

- BE: `POST /sales-orders` và lưu đơn nháp bắt buộc `customerPhone` (1–30 ký tự); cập nhật đơn đã xác nhận không cho xoá trắng.
- FE: ô Số điện thoại có dấu * và báo "Nhập số điện thoại."; đơn nháp cũ chưa có số phải nhập trước khi lưu.
- Kết quả test: BE 91/91 (mongod tạm dạng replica set) và 59/59 sau khi thêm ca thiếu số; FE 43/43.
- Nút "Tạo yêu cầu mua hàng": không bị xoá; từ commit dd0fb38 chỉ hiện khi còn thiếu sau khi tính hàng chờ cất và PO đang về. Chưa đổi.

## 24. Đơn bán: báo "Kho hết hàng" và số chưa cất (13/12/2026)

- FE: cột Khả dụng khi kệ còn 0 hiện "Kho hết hàng"; hàng đã nhận nhưng chưa cất hiện "Chưa cất: N hộp" theo đơn vị của dòng (trước là "Chờ cất: N viên").
- Test giao diện đơn bán: thêm 1 ca. Không đổi API.

## 25. Report 1, Report 3 và Figure 1 theo mã nguồn (13/12/2026)
- Thêm `E:\Doan\Diagrams\RP1_Figure1_Sales_and_Goods_Issue.drawio` và ảnh PNG (luồng bán và xuất kho hiện tại, không giao hàng). Chưa chèn ảnh vào Report 1.
- Report 1: viết lại bảng Figure 1; thêm 2 dòng cho bảng Figure 4 (cất hàng, đóng PO); đánh lại bước bảng Figure 5, 6 theo sơ đồ; FE-09 15 giây; bổ sung phạm vi FE-01, 02, 05, 06, 08; sửa cách xử lý GAP-05 theo luồng xác nhận đơn và phiếu xuất (14/12/2026).
- Report 3: mã FE khớp Report 1 (FE-05..09), sửa nhóm FE trong danh mục UC; xác nhận đơn chỉ tính hàng tại kệ, số điện thoại bắt buộc, một kho hoạt động; UC-99 thêm tìm theo số phiếu xuất và lý do; thêm mục I.2.2 di chuyển hàng, đánh lại 2.3–2.6; làm mới mục lục. Giữ nguyên nội dung lịch giao. Chưa có hình cho mục 2.2.

## 26. Việc còn lại trên Report 1 và Report 3 (14/12/2026)

Đã sửa đợt này (Report 3): thông báo làm mới 15 giây; tham chiếu II.6 → II.5, II.10.1 → II.9.26–II.9.31; JOB-02 trỏ III.15.1. Report 1: người dùng đã tự cập nhật mục lục.

### Report 1 — người dùng tự sửa, chưa xong
- [x] Figure 1: đã thay trong Report 1 bằng `E:\Doan\Diagrams\RP1_Figure1_minimal.png` (sơ đồ cũ, chỉ đổi phần giao hàng thành Goods Issue); bảng rút còn 14 dòng; làm mới mục lục (14/12).
- [ ] Figure 4, lỗi chữ: "Sale Staff" → "Sales Staff"; "6.Confirm" → "6. Confirm"; "Create Good Receipt" → "Create goods receipt".
- [ ] Figure 4, cho khớp bảng: "View reject reason" → "View rejection reason"; "Close PO" → "Close purchase order"; cột "Owner" → "Store Owner"; ô "Further Delivery Agreed?" đổi viền nét liền.
- [ ] Figure 4: thêm "9. Put away goods" (Warehouse Staff) giữa bước 8 và "Any Outstanding Quantity?"; "Close purchase order" thành bước 10.
- [ ] Sau khi sửa Figure 4: tách dòng bước 9 trong bảng, đổi Close Purchase Order thành 10, nhánh "no" của Further Delivery Agreed trỏ bước 10 (nhờ agent làm).
- [ ] Bảng Figure 2 và 4: "Owner" → "Store Owner".

### Report 3 — sơ đồ chưa sửa
- [x] Figure 5 (mục I.2.4): còn quy trình cũ (Outbound Delivery, Transfer Order, hãng vận chuyển, chứng từ thanh toán, "Inventory Staff"). Có thể dùng Figure 1 mới của Report 1; sửa luôn chú thích "Historical warehouse issue illustration". (sửa 14/12)
- [x] Figure 1, context diagram: bỏ luồng Transfer, delivery records, "roles & permissions". (sửa 14/12)
- [x] Figure 23.3, màn hình Warehouse Staff: bỏ Stock Transfer, Transfer Putaway, Stock Transfer Report, Failed Delivery, Units of Measure. (sửa 14/12)
- [ ] Use case Admin: bỏ "Admin-assisted Password Reset" (code không có).
- [x] Mục I.2.2: thêm hình di chuyển hàng trong kho. (sửa 14/12)
- [ ] Đánh lại số hình: thiếu Figure 3 và 8; hình ERD chưa có chú thích "Figure 9". (Figure 3 đã thêm 14/12)
- [ ] Chưa kiểm nội dung: ERD, use case Accountant / Store Owner / Warehouse Staff / Sales Staff, luồng màn hình Admin / Owner / Sales Staff / Accountant.

### Tài liệu duyệt tiếp
- [ ] Các report khác (Report 4, 5, …) chưa rà trong đợt này.

## 27. Rà Report 4 (14/12/2026) — đã sửa một phần

### Nội dung sai (cần sửa)
- [x] Mục II.9 "Inter-Warehouse Transfer" (class + sequence): chức năng đã bỏ, xoá cả mục; kéo theo dòng 09/11 chỉ là lịch sử.
- [x] Số UC cũ: II.1 "UC-113–116, 118, 120" → UC-99–104 (113–120 nay là kiểm kê); 1.2.1 UC-115 → UC-101; 1.2.2 "UC-116, 118, 120" → UC-102–104; 1.2.3 UC-120 → UC-73; II.2 "UC-122–124, 126" → UC-106–108, 110; 2.2.1 UC-124 → UC-108; 2.2.2–2.2.3 UC-126 → UC-110; II.3 "UC-172–174" → UC-158–160.
- [x] II.6.1: bỏ câu "Historical UC-158–160 are retained in Report 3"; II.6.2: bỏ "UC-170".
- [x] II.6.1: "can be assigned several warehouses" → tối đa một kho.
- [ ] Thiếu thiết kế chi tiết bán hàng và xuất kho (không có II.5; số mục nhảy 4 → 6).
- [ ] Mục III (bảo mật, hiệu năng) chỉ viết cho trả hàng, chưa cho toàn hệ thống.
- [x] Mục IV còn nguyên chữ mẫu "[Provide any other design specifications here…]": đã xoá (mục 29).

### Hình thức
- [x] Chân trang ghi tổng số trang "/13" trong khi tài liệu 61 trang.
- [x] Bìa "Aug 2026" (Report 3 ghi Nov 2026).
- [x] Change Log: dòng 06/12 nằm ngoài bảng.
- [x] Có một tiêu đề trống giữa 4.1.2.2 và 4.1.2.3.
- [x] I.1 nói Docker Compose chạy web + api, nhưng máy này không thấy file docker-compose.yml (DOCKER.md ghi nó ở thư mục gốc, ngoài Git) — xác nhận lại.

### Đã đối chiếu khớp
- 54 collection đều có trong code; quyền audit/monitor/setting đúng; sơ đồ kiến trúc, package backend và các sơ đồ trả hàng/mua hàng đã lướt qua không thấy chức năng đã bỏ.
- Chưa soi: chữ bên trong sơ đồ (chỉ xem lướt), package frontend, sơ đồ kiểm kê và di chuyển vị trí, mục 3 có hình hay không.

Đã sửa trên Drive (14/12/2026): xoá mục II.9, cập nhật số UC, câu gán kho, bỏ hai câu UC cũ, bỏ nhắc Docker, cập nhật mục lục. Hình kiến trúc ở I.1 vẫn còn ô Docker Compose và luồng Transfer (người dùng tự sửa).

Sửa thêm (14/12/2026): ngày ở bìa thành Sep 2026; chân trang dùng trường tổng số trang (61); đưa dòng 06/12 vào bảng Change Log; bỏ kiểu tiêu đề trên sơ đồ 4.1.2.2 (tiêu đề trống); ngắt trang trước mục 3.2; cập nhật mục lục.

Bìa Report 3 đổi thành Sep 2026 cho khớp Report 4 (14/12/2026).

## 28. Rà cách vẽ sơ đồ Report 4, lấy mục II.8 làm chuẩn (14/12/2026) — đã sửa mục II.8, còn lại chưa

- [x] Chuẩn II.8.1: mũi tên tam giác rỗng nét đứt (realization) đang dùng cho quan hệ gọi/sử dụng; bội số ghi giữa đường.
- [x] Chuẩn II.8.2: thiếu lifeline controller dù class diagram có.
- [ ] Vẽ lại tuần tự: 6.1.2, 6.2.2, 7.1.2, 7.1.3, 3.2.1–3.2.3 (không actor/stereotype/khung alt đúng kiểu).
- [ ] Thiếu thanh activation: mọi sơ đồ tuần tự ngoài 8.2.
- [ ] Class: 7.1.1 chỉ có entity; 6.1.1, 6.2.1 không ghi visibility, bội số; 3.1 trộn route/projection/document.
- [ ] Quá nhỏ, nên tách: 4.1.1, 4.2.1, 4.3.2.1.
- [ ] Nội dung: 6.1.1 ghi warehouseIds 0..* (code tối đa 1); 2.2.3 có nhãn tiếng Việt "Xuất kho".

### Danh sách sơ đồ cần vẽ lại (Report 4)
| # | Sơ đồ | Loại | Lý do chính | Trạng thái |
|---|---|---|---|---|
| 1 | II.8.1 | Class | Sai ký hiệu quan hệ, bội số | Đã thay (14/12) |
| 2 | II.8.2 | Sequence | Thiếu controller, sai tên trang | Đã thay (14/12), tách 2 hình |
| 3 | II.6.1.2, II.6.2.2 | Sequence | Không actor, stereotype, khung alt | Chưa |
| 4 | II.7.1.2, II.7.1.3 | Sequence | Actor vẽ thành ô, chữ quá nhỏ | Chưa |
| 5 | II.7.1.1 | Class | Thiếu controller, service; tô màu | Chưa |
| 6 | II.6.1.1, II.6.2.1 | Class | Không visibility, bội số; warehouseIds 0..* | Chưa |
| 7 | II.3.1, II.3.2.1–3.2.3 | Class + Sequence | Không stereotype; class trộn route/projection | Chưa |
| 8 | II.4.1.1, II.4.2.1, II.4.3.2.1 | Class + Sequence | Quá dày, nên tách | Chưa |
| 9 | Mục 1, 2, 4 còn lại | Sequence | Thiếu thanh activation | Chưa (sửa nhẹ) |

### Đã làm cho mục II.8 (14/12/2026)
- Nguồn và PNG ở `E:\Doan\Diagrams`: `RP4_8_1_Relocation_Class`, `RP4_8_2a_Relocation_Create_Sequence`, `RP4_8_2b_Relocation_Confirm_Cancel_Sequence` (`.drawio` + `.png`).
- Report 4 trên Drive: thay ảnh 8.1 và 8.2, thêm ảnh xác nhận/huỷ dưới tiêu đề 8.2.1 và 8.2.2; ngắt trang trước mục 8 và 8.2; cập nhật mục lục (63 trang).
- Theo góp ý: message tuần tự viết mức thiết kế (không đường dẫn API, mã HTTP); hộp class giữ đủ ba ngăn, ngăn không có nội dung để trống. Áp dụng cho các sơ đồ vẽ sau.
- Hai ảnh cũ còn trong lịch sử phiên bản của Google Docs.

## 29. Ba chỗ chữ trong Report 4 (14/12/2026)

- [x] Xoá mục IV còn nguyên câu mẫu; cập nhật mục lục.
- [x] Change Log dòng 09/11: còn BF-03 ở mục 8.1 và 8.2.
- [x] Mục III.1.2: bỏ cụm "across warehouses".
- Hình mục 8 trong Report 4 hiện là bộ ở `E:\Doan\Diagrams\RP4_8_Relocation_Compact` do HieuDT tự vẽ và đưa lên.
- [ ] Còn lại: hình kiến trúc còn ô Docker Compose; phần II nhảy từ 4 sang 6; 6.1.1 ghi warehouseIds 0..*; phần III chủ yếu nói về trả hàng.

## 30. Rà toàn bộ Report 4 theo code (14/12/2026)

Đã đọc hết phần chữ, xem 51/52 hình (chưa xem 3.2.3); đối chiếu 54 collection, quyền, route và phần lớn tên hàm. Chưa soát từng thuộc tính trong ERD và các class diagram quá nhỏ.

- [x] Sửa chữ: "stock/transfers" trong bảng kiến trúc; thêm catalogue quyền vào config/ và src/worker.js vào dòng server; "Xuất kho" ở III.1.2; III.2 trỏ Report 3 mục IV.
- [ ] Thiếu mục II.5: chưa có thiết kế chi tiết Sales Order và Goods Issue (BF-06).
- [ ] Phần III chủ yếu viết về trả hàng.
- [ ] Hình I.1 còn ô Docker Compose và chữ Transfers.
- [ ] Hình 6.1.1 ghi warehouseIds 0..* (code tối đa 1).
- [ ] Hình 2.2.3 có message tiếng Việt "Xuất kho".
- [ ] Hình 4.3.2.2 ghi Transfer controller/service (code là putaway.controller/service).
- [ ] Hình khó đọc khi in: 4.1.1, 4.2.1, 4.1.2.3-4.1.2.5, 4.3.2.1, 3.7, 3.8, 8.2.2.
- [ ] Message còn đường dẫn API hoặc mã HTTP: 1.2.x, 2.2.x, 3.2.x, 4.x, 7.1.x.
- [ ] Link draw.io còn nằm trong mục I.1, I.2.

## Report 1 Figure 1 (14/12/2026)
- Trả nhãn hành động/điều kiện về đúng bản cũ (RP1_Copy/Figure_1), bỏ chữ Completed/Cancelled; giữ bố cục đường nối mới. Bản Codex lưu ở Diagrams/RP1_Figure1_Sales_and_Goods_Issue.codex.bak. Chưa thay ảnh trong Google Doc.
- Bản tối giản (đúng ý người dùng): Diagrams/RP1_Figure1_minimal.drawio/.png = sơ đồ trong Report 1, chỉ thay các bước Delivery Order bằng Create/Post Goods Issue. Chưa thay ảnh trong Google Doc.
- ĐÃ THAY trong Google Doc Report 1: ảnh Figure 1 = Diagrams/RP1_Figure1_minimal.png; bảng rút còn 14 dòng khớp sơ đồ; làm mới mục lục.

## Report 3 (14/12/2026)
- [x] Codex đã sửa Google Doc phần A (chữ) và B (8 hình) theo E:\Doan\Report3_Duyet.md; đã sửa chú thích Figure 5 và cập nhật mục lục.
- [ ] Phần C chưa làm: Figure 2 thiếu bước cất hàng (11), III.8 thiếu màn hình cất hàng (16), sơ đồ use case cũ (40), liên kết mục lục trùng (85).
- Figure 1 Report 3: sửa trên đúng sơ đồ gốc (Diagrams/RP3_Figure1_Context_edit.drawio/.png), bỏ RP3_Copy/Context.png. Đã đưa vào Google Doc 14/12.
