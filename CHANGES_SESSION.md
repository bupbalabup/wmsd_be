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
