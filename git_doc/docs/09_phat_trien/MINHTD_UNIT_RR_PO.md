# Hướng dẫn unit test RR và PO của MinhTD

Phạm vi gồm 34 mã `UTC-RR-001` đến `UTC-RR-034` và 30 mã `UTC-PO-001` đến `UTC-PO-030` trong [Report 5.1 Unit Test](https://docs.google.com/spreadsheets/d/1cn1yrr5ky36zpQ43LihxNYWZo5H4dR3WSqfkVcBTqs8/edit). Tên mỗi bài chạy chứa mã report. Một số tên có thêm mã `UT-MTD` đã dùng trong repo, nên cùng một bài chạy có thể tìm được bằng cả hai mã.

## Chạy test

Mở PowerShell trong thư mục backend. Nếu checkout chưa có dependencies, chạy `npm ci` trước khi chạy test.

```powershell
Set-Location 'D:\Ky_9\SEP490\src\be'

# Chạy cả RR và PO
node --test test/unit/replenishments/replenishment.test.js test/unit/purchase-orders/purchase-order.test.js

# Chạy riêng RR hoặc PO
node --test test/unit/replenishments/replenishment.test.js
node --test test/unit/purchase-orders/purchase-order.test.js

# Chạy đúng một mã ca trong Report 5.1
node --test --test-name-pattern "UTC-PO-006" test/unit/purchase-orders/purchase-order.test.js
```

Hai suite dùng `node:test` và mock Mongoose. Chỉ cần Node và dependencies của backend. Có thể chạy khi server, MongoDB và frontend đang tắt. Các tác vụ được gọi trực tiếp qua hàm backend với dữ liệu giả lập tại kho `KTEST`.

Kết quả `ok` nghĩa là các assertion của bài chạy đều đúng. Với ca từ chối, `ok` thường có nghĩa hàm đã trả đúng lỗi nghiệp vụ. Nếu thấy `not ok`, đọc tên ca và chênh lệch giữa `actual` và `expected`. Tổng số bài chạy cao hơn tổng mã trên sheet vì hai suite còn giữ các bài hồi quy chỉ có mã nội bộ.

Kết quả đối chiếu ngày 15/12/2026 là **91/91 bài chạy đạt**, gồm 46 bài RR và 45 bài PO. Log có đủ 64 mã Report 5.1.

## Đọc một test từ sheet sang code

| Cột trong Report 5.1 | Chỗ đọc trong code |
| --- | --- |
| Pre-conditions | Dữ liệu ở đầu `test()`, ví dụ `actor('ACCOUNTANT')`, `purchaseOrder({ workflowStatus: 'PARTIAL' })` và `mockReceiving(t, po)`. |
| Input parameters | Lệnh gọi hàm đang kiểm tra, ví dụ `closeRemainder(user, po._id, closeInput(po, '4'))`. |
| Expected Results | Các lệnh `assert` kiểm tra trạng thái trả về, dữ liệu chuẩn bị ghi hoặc lỗi. |
| Round, Test date, Tester | Kết quả đã ghi trên sheet. Khi đọc log, đối chiếu bằng mã trước khi dùng kết quả của một lần chạy cho báo cáo. |

### Ví dụ 1 — `UTC-PO-021` chốt đủ lượng còn thiếu

1. Tìm `UTC-PO-021` trong [purchase-order.test.js](../../../test/unit/purchase-orders/purchase-order.test.js). Ca nằm trong bảng dữ liệu dùng chung với `UTC-PO-022`.
2. Fixture tạo đơn đặt 10 viên, trạng thái `PARTIAL`. Mock trả một phiếu nhập đã ghi 6 viên, nên còn 4 viên.
3. Test gọi `closeRemainder` với ID dòng PO, `qty='4'`, `unit='Viên'`, phiên bản hiện tại và lý do.
4. Assertion kiểm ba điều độc lập. Kết quả trả về là `CLOSED`, dòng PO lưu `cancelledRemainderQtyBase=4` và header có `closedAt`. Ca `UTC-PO-022` dùng cùng setup nhưng chốt 2 viên, vì vậy PO vẫn `PARTIAL` và `closedAt` để trống.

### Ví dụ 2 — `UTC-RR-012` chặn ghi bằng phiên bản cũ

1. Tìm mã trong [replenishment.test.js](../../../test/unit/replenishments/replenishment.test.js). RR đang ở phiên bản 2. Lần gọi đầu gửi `expectedVersion=1` với dữ liệu sửa hợp lệ.
2. `assert.rejects` kiểm lỗi 409 và `details.currentVersion=2`. `writes.mock.callCount() === 0` xác nhận không gọi lệnh lưu RR bằng phiên bản cũ.
3. Test gửi lại cùng nội dung với `expectedVersion=2`. Lần này RR lên phiên bản 3, ID dòng giữ nguyên và số lượng đổi thành 12 viên. Hai lần gọi giúp phân biệt lỗi do phiên bản với lỗi do dữ liệu.

### Ví dụ 3 — `UTC-RR-008` chống tạo trùng khi thử lại

Test lưu một RR và giữ bản ghi thao tác trong mock. Lần gọi lại có cùng `creationKey` và dữ liệu trả đúng ID, phiên bản và `operationId` cũ với `replayed=true`. Nếu dùng lại key nhưng đổi lượng thành 20 viên, hàm trả 409. Hai mảng ghi nhận cuối test chỉ có một RR và một bản ghi thao tác.

## Tra nhanh theo nhóm ca

| Mã trên sheet | Hàm và điểm cần đọc |
| --- | --- |
| `UTC-RR-001–008` | `createReplenishment`. Tạo nháp, tạo rồi gửi, mốc ngày Việt Nam, kho, số hộp nguyên, cảnh báo RR đang mở và gửi lặp cùng key. |
| `UTC-RR-009–013` | `updateReplenishment`. Bỏ dòng giữ ID dòng còn lại, người lập, chỉnh phiếu đã gửi, phiên bản cũ và kho đã chốt theo mã. |
| `UTC-RR-014–016` | `submitReplenishment`. Gửi nháp và lưu snapshot, chặn sản phẩm ngừng hoạt động và chặn gửi lại sai trạng thái. |
| `UTC-RR-017–027` | `reviewReplenishment`. Duyệt đủ lượng, từ chối, quyền tự duyệt, trạng thái, lý do, xét đủ dòng và số lượng không khớp. |
| `UTC-RR-028–032` | `cancelReplenishment`. Người lập hủy nháp, Owner hủy RR đã duyệt, kiểm quyền, PO còn liên kết và lý do. |
| `UTC-RR-033–034` | `listReplenishments`, `getReplenishment`. Lọc hồ sơ theo vai trò và từ chối đọc RR của người khác trong cùng kho. |
| `UTC-PO-001–010` | `createPurchaseOrder`. Tạo nháp từ RR, quy đổi hộp, hạn mức nhiều PO, nguồn chưa duyệt, nhà cung cấp, ngày giao và dòng trùng. |
| `UTC-PO-011–014` | `updatePurchaseOrder`. Giữ ID dòng, tính lại tiền, trạng thái, nguồn RR bất biến và xung đột phiên bản. |
| `UTC-PO-015–018` | `confirmPurchaseOrder`. Kiểm nguồn duyệt, điều kiện mở đơn và trạng thái sản phẩm, nhà cung cấp. |
| `UTC-PO-019–020` | `rescheduleExpectedOn`. Lưu ngày cũ, ngày mới và lý do trong audit, hoặc chặn khi đơn còn nháp. |
| `UTC-PO-021–024` | `closeRemainder`. Chốt hết hay một phần, chặn vượt lượng và chặn khi còn nháp nhận hàng. |
| `UTC-PO-025–027` | `reopenPurchaseOrder`. Mở lại sau khi phiếu nhập đã đảo, kiểm trạng thái và lượng còn nhận. |
| `UTC-PO-028–030` | `cancelPurchaseOrder`. Hủy đơn chưa nhận và gỡ liên kết RR, chặn khi có chứng từ nhận hoặc đơn đã nhận một phần. |

## Các điểm cần lưu ý khi so với sheet

- `UTC-PO-006` kiểm hạn mức **theo từng dòng RR**. PO đầu dùng 4/10 viên, PO tiếp theo có thể đặt 6 viên. Lệnh tạo sau khi đã đặt đủ mới bị chặn.
- `UTC-PO-001–004` và `UTC-PO-010` dùng mã hiện hành `ĐMH`, `Viên` và `Hộp`. Đơn vị số lượng đặt và đơn vị tính giá là hai trường riêng. Fixture hộp 4 viên dùng giá 50.000 đồng/viên, tương đương 200.000 đồng/hộp.
- `UTC-PO-028` kiểm lệnh hủy phát sinh đúng lệnh gỡ `replenishmentRequestId`. `UT-MTD-PO-25` kiểm PO đã hủy không chiếm hạn mức khi lập PO mới. `UTC-PO-006` kiểm việc lập thêm PO khi RR vẫn còn hạn mức.
- `UTC-RR-015` trả **Sản phẩm không hoạt động** từ bước đánh giá lại dòng hàng, trước bước lưu snapshot gửi duyệt.
- `UTC-RR-033–034` dùng Sales, Accountant và Owner theo quyền đọc RR đang cấp trong backend. Warehouse Staff mặc định bị chặn ngay ở tầng quyền đọc, trước bộ lọc theo người lập.
- `UTC-RR-005` mô phỏng quyền đã bị thu hồi với `KTEST`. `UTC-RR-013` dùng ID giả thứ hai chỉ để đi tới nhánh bảo vệ kho bất biến của chứng từ đã cấp mã.
- `UTC-RR-007` gửi nguồn `MANUAL_OTHER` theo schema tạo RR hiện hành. Điều kiện có RR đang mở vẫn sinh `OPEN_REQUEST` và yêu cầu người dùng xác nhận nhu cầu độc lập.

## Ca hồi quy bổ sung

| Mã nội bộ | Hành vi đã kiểm |
| --- | --- |
| `UT-MTD-RR-23` | Sửa RR đã duyệt chưa có PO sẽ gửi lại, giữ ID dòng và bỏ hiệu lực duyệt cũ. |
| `UT-MTD-RR-24` | Thủ kho mặc định bị từ chối đọc danh sách và chi tiết RR trước khi truy vấn chứng từ. |
| `UT-MTD-PO-25` | PO đã hủy không chiếm hạn mức của dòng RR. |
| `UT-MTD-PO-26` | PO đang mở có phiếu nhập nháp liên kết không hủy được, kể cả khi không tìm thấy hồ sơ hàng đến. |
| `UT-MTD-PO-27–28` | Thu hồi được PO khi hồ sơ nhận đã hủy. Hồ sơ nhận còn hiệu lực chặn thu hồi. |

## Viết thêm một ca tương tự

1. Chọn một hành vi cần kiểm và một mã report.
2. Dựng người dùng, chứng từ và các bản ghi liên quan từ [unit-purchasing.js](../../../test/helpers/unit-purchasing.js). Dùng thời gian cố định khi test liên quan tới ngày.
3. Dùng `read()` để giả kết quả truy vấn. Dùng `captureSaves()` để kiểm tài liệu mới và `captureVersionWrites()` để kiểm dữ liệu cập nhật qua `$set`. Các helper nằm trong [unit-persistence.js](../../../test/helpers/unit-persistence.js).
4. Gọi hàm thật. Với ca Pass nghiệp vụ, kiểm giá trị trả về và dữ liệu cần lưu. Với ca bị chặn, kiểm mã lỗi và xác nhận số lần ghi bằng 0.
5. Chạy riêng mã vừa sửa, sau đó chạy cả hai suite. Nếu log báo `Unmocked query in unit test`, kiểm đúng model và phương thức backend vừa gọi rồi chỉ bổ sung dữ liệu giả cần thiết cho ca đó.

Kết quả unit chứng minh hành vi của hàm và dữ liệu gửi tới các mock. Việc ghi qua transaction MongoDB thật và thao tác trên giao diện được kiểm riêng trong Report 5.2 và 5.3.
