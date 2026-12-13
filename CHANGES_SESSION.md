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
- Chưa sửa: Section IV (hình quy trình bán hàng cũ) — user hoãn.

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
