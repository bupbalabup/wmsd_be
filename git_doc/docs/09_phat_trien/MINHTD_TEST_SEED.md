# Seed Integration và System Test của MinhTD

Bộ seed tổng hợp chuẩn bị dữ liệu cho luồng RR → PO → kiểm nhận → nhập mua, danh mục, Nhập khác và các ca phối hợp trả hàng. Script tạo danh mục, vai trò, tài khoản, kho và hai khóa kiểm kê phục vụ ca lỗi. Chứng từ nghiệp vụ được tạo qua HTTP của ứng dụng để có trạng thái, phiên bản, liên kết và sổ biến động theo hợp đồng hiện hành.

## Nạp dữ liệu

Chạy tại thư mục `be` với MongoDB replica set local. Cấu hình mặc định là `127.0.0.1:27017`, replica set `rs0`.

```powershell
node scripts/local-mongo.mjs status
node scripts/seed-minhtd-tests.mjs
```

Script dùng database `wmsd_test_minhtd_v2`. Khi cần một bộ mới, truyền tên khác theo mẫu `wmsd_test_minhtd_<tên_lượt>`, ví dụ `node scripts/seed-minhtd-tests.mjs wmsd_test_minhtd_luot02`. Script từ chối database đã có collection và không xóa dữ liệu. Một lần nạp bị gián đoạn có thể để lại database thử ở trạng thái `PREPARING`. Chỉ sử dụng database có `minhtd_seed_manifest` ở trạng thái `READY`. Có thể chọn cổng hoặc replica set local qua `MONGODB_TEST_PORT` và `MONGODB_TEST_REPLICA_SET`.

Mở `.local/minhtd-test/<tên database>/manifest.json` để lấy mã chứng từ, ID sản phẩm, lô, kho và hai payload mẫu cho tham chiếu ngoài. Thư mục cùng cấp có `minhtd-bien-ban.png` để tải qua form minh chứng và `evidence/` để phục vụ các tệp đã đính kèm.

### Bộ Hộp cho lượt thủ công 12/12/2026

Bộ Hộp đang phục vụ lượt thủ công dùng database `wmsd_test_minhtd_hop_luot02_20261212`, frontend `http://127.0.0.1:4190` và API `http://127.0.0.1:3190/api`. Manifest nằm tại `.local/minhtd-test/wmsd_test_minhtd_hop_luot02_20261212/manifest.json`. Lượt trước vẫn có thể tra cứu trong database `wmsd_test_minhtd_hop_20261212`. Khi cần dựng lượt mới với database trống trên máy này, chạy lệnh sau tại `be` và chọn tên chưa dùng.

```powershell
node .local/minhtd-test/seed-minhtd-boxes.mjs wmsd_test_minhtd_hop_luot03_20261212
```

Script local này dùng cặp BE/FE đang nghiệm thu. Tất cả danh mục dùng L4 = 4 viên/hộp và L6 = 6 viên/hộp. Các phiếu RR, PO, PKN, Nhập khác của bộ thủ công đã lưu theo Hộp. Dữ liệu nguồn các ca phối hợp trả hàng giữ quy cách và lượng gốc của ca.

Database ở trạng thái `READY` với 8 tài khoản, 4 kho, 28 sản phẩm, 56 lô và 37 mục chứng từ. Ví dụ `PKN-MTD-A-261212-000005` là nháp 4 hộp lô `MTD-DRAFT-L6`, tương đương 24 viên. Hai SKU dành cho luồng tạo mới `MTD-P` và `MTD-P-INT` đều có tồn đầu 0.

## Mở ứng dụng với bộ seed

Từ thư mục `be`, chạy API cho lượt Hộp hiện hành. Nếu dùng một lượt khác, đổi tên database cho cả URI và thư mục evidence.

```powershell
$env:MONGODB_URI = 'mongodb://127.0.0.1:27017/wmsd_test_minhtd_hop_luot02_20261212?replicaSet=rs0&directConnection=true'
$env:EVIDENCE_STORAGE_PROVIDER = 'local'
$env:EVIDENCE_LOCAL_DIR = Join-Path (Get-Location) '.local/minhtd-test/wmsd_test_minhtd_hop_luot02_20261212/evidence'
$env:PORT = '3190'
node src/index.js
```

Trong terminal khác tại thư mục `fe`, trỏ Vite sang API đó rồi mở `http://127.0.0.1:4190`.

```powershell
$env:VITE_API_URL = '/api'
$env:VITE_API_PROXY_TARGET = 'http://127.0.0.1:3190'
npm run dev -- --host 127.0.0.1 --port 4190 --strictPort
```

Mật khẩu chung của các tài khoản tổng hợp trên database thử là `MinhTDTest123!`.

| Vai trò | Tài khoản | Phạm vi |
| --- | --- | --- |
| Chủ cửa hàng | `qa_chu` | Các kho thử |
| Kế toán | `qa_ketoan_a`, `qa_ketoan_b` | Kho A hoặc B tương ứng |
| Sales | `qa_sales_a`, `qa_sales_b` | Kho A hoặc B tương ứng |
| Kho vận | `qa_kho_a`, `qa_kho_b` | Kho A hoặc B tương ứng |
| Kho vận cho ca lỗi | `qa_kho_edge` | `MTD-NO-STAGE` và `MTD-LOCK` |

## Chọn dữ liệu theo ca

Dùng mục `documents` của manifest bộ Hộp để tìm mã phiếu có sẵn. Tìm theo mã chính xác trên giao diện hoặc dùng mã làm ID trong API. Với ca kiểm thao tác tạo, bắt đầu từ SKU/lô và ghi lại mã chứng từ mới trong bằng chứng.

| Ca | Mục trong manifest và cách dùng |
| --- | --- |
| `ST-MTD-FR-01`, `IT-MTD-GR-01` | Ca System dùng SKU `MTD-P` và lô `MTD-P-L6`. Ca Integration dùng SKU `MTD-P-INT` và lô `MTD-P-INT-L6`. Cả hai bắt đầu ở kho `MTD-A`, NCC `MTD-NCC`, tồn đầu 0. Tạo RR và PO 10 hộp, nhập 6 rồi 4 hộp cùng lô L6. |
| RR và lập PO theo Hộp | `RR_DRAFT` là nháp 10 hộp. `RR_SUBMITTED` dùng để duyệt hoặc yêu cầu sửa theo ca. `RR_SUBMITTED_REJECT_QTY` dùng để kiểm hộp thoại chỉ duyệt đủ lượng và RR chờ duyệt chưa lập được PO. `RR_APPROVED_6_OF_10_ORDERED` đã duyệt 10, có PO nháp 6 và còn đặt 4 hộp. |
| Chốt thiếu, đóng và lọc PO | `PO_PARTIAL_6_OF_10` và `PO_PARTIAL_BOUNDARY_OVER` đều đặt 10 hộp, đã nhận 6 hộp L6, mỗi đơn dùng một SKU riêng. Dùng lần lượt cho chốt thiếu 4 và 5 hộp. `PO_PARTIAL_WITH_DRAFT` có thêm PKN nháp 2 hộp. Khi lọc nhiều trạng thái, chọn phạm vi dữ liệu của ca hoặc xác định danh sách PO đủ điều kiện trước khi kiểm phân trang. |
| Sửa nháp, trùng tham chiếu và kiểm version | `INS_DRAFT_4` là PKN 4 hộp với mã giao `GIAO-01`, dùng cho ca sửa và ghi nhập hoặc kiểm trùng tham chiếu. `INS_VERSION_DRAFT_4` là nháp 4 hộp riêng để mở cùng lúc ở hai phiên. |
| Biên quy cách hộp | System dùng `PO_CARTON_BOUNDARY_10` và `PO_CARTON_BOUNDARY_11`. Integration dùng `PO_CARTON_IT_10` và `PO_CARTON_IT_11`. Cả bốn PO đặt 10 hộp theo quy cách **6 viên/hộp**. Chọn lô **L4** của đúng SKU khi kiểm nhận. |
| Hai phiên nhập cùng PO và màn hình nhỏ | `INS_COMPETING_DRAFTS` gồm PO 4 hộp và hai nháp độc lập cùng nhận 4 hộp L6. `PO_MOBILE` là PO 10 hộp đã mở cho ca mobile nhập nháp 2 hộp L6. |
| Đảo nhập và ca bị chặn vì đã cất | `GR_REVERSIBLE` nhận 6/10 hộp L6 tại `STAGING-A`, lệnh cất còn trống. `PO_CLOSED_REVERSIBLE` đã nhận 6/10 và chốt 4 hộp, có PNM đủ điều kiện đảo cho ca mở lại. `GR_MOVED_TO_STORAGE` đã cất tới `STORAGE-A`. |
| Thiếu tập kết và kiểm kê khóa | Dùng lần lượt `INS_NO_STAGING` và `INS_LOCKED_STAGING` để thử hai trạng thái kho riêng. |
| Nhập khác | Luồng đầy đủ dùng `MTD-OTHER`, L6 và `STAGING-A`. Nhập 4 hộp khi tạo rồi sửa thành 6 hộp, với 0 viên lẻ. Ca từ chối và hủy dùng hai phiếu riêng `OTHER_REJECT_PENDING` và `OTHER_CANCEL_DRAFT`. Ca kiểm trạng thái, minh chứng và khóa dùng `OTHER_NO_EVIDENCE`, `OTHER_PENDING`, `OTHER_APPROVED`, `OTHER_APPROVED_ONE_LOCATION_LOCKED`, `OTHER_POSTED_IN_B`. |
| `ITC-CR-005`, `ITC-CR-007` | `CR_READY_TO_INSPECT` đã duyệt đề nghị. `CR_READY_TO_POST` đã kiểm và có nháp PNKT 4 viên. |
| `ITC-RT-002`, `ITC-RT-003` | `historyVerificationInput` dùng làm JSON trường `payload` kèm file PNG khi xác minh. `HISTORY_RECORDED_NO_EVIDENCE` là dữ liệu nguồn mơ hồ đang `RECORDED`. `resultReferenceInput` có sẵn dòng 4 viên và ID tệp đã gắn. |

Khi một ca thay đổi tồn hoặc đóng chứng từ, lấy lại baseline trước ca sau hoặc tạo database với tên mới để chạy độc lập.

## Đối chiếu ngày 11/12/2026

Đã nạp trên MongoDB local `rs0` ở checkout hiện tại và checkout `origin/main`. Lượt mặc định có 8 tài khoản, 4 kho, 21 sản phẩm, 42 lô và 28 mục dữ liệu theo ca. Seed đăng nhập thật cho cả tám tài khoản, kiểm Kho B bị chặn đọc phiếu A, đối chiếu điều kiện đảo của phiếu trước/sau cất, và xác nhận các lệnh ghi tại vị trí bị khóa giữ nguyên trạng thái. Trên lượt diễn tập riêng, API chấp nhận tham chiếu ngoài 4 viên, chặn 5 viên, xác minh được nguồn lịch sử có tệp và giữ sổ biến động nguyên vẹn. Các báo cáo Integration và System giữ trạng thái theo từng lần chạy thực tế.

[Script seed](../../../scripts/seed-minhtd-tests.mjs) · [MongoDB local](MONGODB_LOCAL.md)
