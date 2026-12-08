# Đổi mã đơn vị cũ trên chứng từ mua và tồn kho

Script này thuộc plan "Đơn vị tính lấy từ danh mục", Phần 4 ([plan](../../../../PLAN_don_vi_thung_tu_danh_muc.md)). Dùng nó khi `code` của một đơn vị trong `uoms` đã bị đổi, nhưng chứng từ cũ vẫn ghi mã cũ. Ví dụ đơn vị thùng trên Atlas đổi `code` từ "Thùng" thành "Hộp" ngày 13/11/2026.

## Phạm vi

Chỉ đổi luồng mua và tồn kho (quyết định người dùng 06/12/2026, lựa chọn A):

| Collection | Trường đổi khi bằng mã cũ |
|---|---|
| `replenishment_requests`, `purchase_orders`, `goods_arrivals`, `goods_inspections`, `goods_receipts` | `items[].enteredUnit`, `items[].priceUnit`, `items[].packagingSnapshot.packageUnit` |
| `inventory_balances` | `packagingPortions[].packagingSnapshot.packageUnit` (giữ `packagingKey`) |

Không đổi:

- Chứng từ module khác: `sales_orders`, `transfer_orders`, `warehouse_transfer_requests`, `custody_receipts`.
- Collection append-only: `stock_transactions`, `audit_logs`.
- Lịch sử gửi duyệt RR `submissions[].lines[].enteredUnit` / `enteredUomCodeSnapshot`: chỉ để hiển thị, màn lịch sử sẽ hiện mã cũ.
- Mã snapshot không phải mã cũ và không có trong danh mục (ví dụ `BOX`): script chỉ báo trong `manualCheck`.

## Cách chạy

Chạy trong thư mục `be/`. `--local` đọc `MONGODB_URI` (phải là localhost), `--atlas` đọc `MONGODB_TARGET_URI`. Mã mới đọc từ `uoms` theo `--uom-id`, không gõ tay.

```powershell
node scripts/rename-unit-code-snapshots.mjs --local --from Thùng --uom-id <_id>
node scripts/rename-unit-code-snapshots.mjs --local --from Thùng --uom-id <_id> --apply
node scripts/rename-unit-code-snapshots.mjs --local --from Thùng --uom-id <_id>
```

1. Lần đầu chỉ xem trước: in số tài liệu và số dòng sẽ đổi theo collection, ghi báo cáo, không ghi DB.
2. `--apply` chạy trong một transaction `snapshot`: lập kế hoạch, ghi từng đường dẫn bằng `$set` (lọc theo `_id` + `version`, tăng `version` 1), lập lại kế hoạch phải ra 0, không thì huỷ cả transaction.
3. Lần chạy lại phải ra 0 ở cả 6 collection.

Script dừng trước khi ghi khi:

| Mã lỗi | Nguyên nhân |
|---|---|
| `INVALID_ARGUMENTS` | Thiếu hoặc thừa tham số, dùng cả `--local` và `--atlas` |
| `INVALID_UOM_ID` | `--uom-id` không phải ObjectId |
| `LOCAL_URI_MUST_BE_LOOPBACK` | `--local` với URI không phải localhost |
| `MONGODB_TARGET_URI_REQUIRED` | `--atlas` thiếu biến môi trường |
| `UOM_NOT_FOUND` | Không có đơn vị theo `--uom-id` |
| `SAME_CODE` | Mã mới trùng mã cũ |
| `FROM_CODE_STILL_IN_CATALOGUE` | Mã cũ vẫn còn trong `uoms`, kể cả đã tắt |

Báo cáo ghi vào `git_doc/outputs/unit-code-rename_<local|atlas>_<db>_<preview|applied>_<giờ>.json`, gồm mọi đường dẫn đã đổi và `version` trước khi đổi. Không có lệnh rollback: muốn đảo thì đọc báo cáo và sửa tay. Chạy ngược `--from Hộp` sẽ bị chặn vì "Hộp" còn trong danh mục.

Màn hình đang mở một chứng từ bị đổi sẽ gặp xung đột phiên bản khi lưu, vì `version` đã tăng. Nên chạy khi không ai đang sửa RR/PO/phiếu kiểm.

## Kết quả đã chạy (06/12/2026)

Local, DB diễn tập `wmsd_unit_rename_rehearsal_261206` (chép `uoms` và 7 collection từ `wmsd_demo_tile_shop_v9`, đổi `code` đơn vị thùng thành "Hộp"): xem trước, `--apply`, chạy lại ra 0. `sales_orders` vẫn giữ 2 dòng "Thùng".

Atlas `wmsd_database`, người dùng cho phép ngày 06/12/2026:

```powershell
node scripts/rename-unit-code-snapshots.mjs --atlas --from Thùng --uom-id 6845204b853f0030798315ae --apply
```

| Collection | Tài liệu | Dòng |
|---|---|---|
| `replenishment_requests` | 102 | 154 |
| `purchase_orders` | 84 | 129 |
| `goods_inspections` | 115 | 182 |
| `goods_receipts` | 189 | 255 |
| `inventory_balances` | 527 | 620 |

Số đã đổi khớp lần xem trước. Chạy lại xem trước ra 0. Báo cáo: `git_doc/outputs/unit-code-rename_atlas_wmsd_database_applied_2026-12-06T15-12-51.770Z.json`.

Còn mở: `goods_receipts` `PNĐC-KG2-261113-000001` (phiếu nhập điều chuyển), dòng `6af6cd8457836911b5a7b096`, `packageUnit = "BOX"`, chưa ai kiểm tay.

## Kiểm thử

```powershell
node --test test/unit-code-rename.test.js
```

Phần chạy trên DB tạm cần Mongo local replica set `rs0` và `RUN_NATIVE_API_TESTS=1`. Ngày 06/12/2026: 6/6.
