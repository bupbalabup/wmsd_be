# Kiểm kê

[Sổ tay nghiệp vụ](../README.md) · [Tra cứu UC](../USE_CASES.md) · UC-113–UC-122, UC-125–UC-134

[Report 1 · IV.3 · Hình 2 · Stocktake](https://docs.google.com/document/d/1NkInRSYMBba8Ra-CYzVD7hbh35DRsaz35CrSIqytg4U/edit#heading=h.dcd8ct8jr6ns)

## Luồng chính

**Đường đi khi không cần đếm lại.** 1 → 2 → 3 → 4 → 5 → 6 → 8.

Store Owner xác định những vị trí cần kiểm kê. Nhân viên kho đếm theo số liệu đã chụp tại thời điểm kích hoạt. Chủ cửa hàng có thể yêu cầu đếm lại từng dòng hoặc ghi nhận kết quả toàn bộ phiếu.

| Bước | Người thực hiện | Thao tác và kết quả |
|---|---|---|
| 1. Create Stocktake Plan | Store Owner | Chọn vị trí, ngày bắt đầu và chu kỳ tháng, quý hoặc năm. Lập kế hoạch chưa khóa ô. Trước khi tạo phiếu đầu tiên, chủ cửa hàng được đổi ngày bắt đầu và tần suất. Hệ thống tính lại hạn kỳ đầu và kiểm tra ngày kết thúc phải bao gồm ít nhất kỳ thứ hai nếu có đặt ngày kết thúc. Khi đã tạo phiếu, hai trường này bị khóa kể cả khi phiếu bị hủy. |
| 2. Create Stocktake Session | Store Owner | Tạo phiếu cho kỳ cần đếm và xác định phạm vi. Phiếu ở trạng thái `PLANNED`. Kiểm kê đột xuất bắt đầu tại đây. |
| 3. Activate Stocktake Session | Warehouse Staff | Kích hoạt phiếu. Hệ thống chụp số sổ và khóa các ô trong phạm vi. Phiếu chuyển sang `COUNTING`. |
| 4. Count and Enter Actual Quantity | Warehouse Staff | Đếm theo ô, sản phẩm, lô và đơn vị. Nhập số thực đếm, xác nhận ô trống và ghi hàng phát hiện thêm. Hệ thống lưu từng lần đếm. |
| 5. Submit Stocktake Results | Warehouse Staff | Khi các dòng cần đếm đã đủ, gửi kết quả. Phiếu chuyển sang `RECONCILING`. Các ô vẫn khóa và số dư chưa thay đổi. |
| 6. Review Differences | Store Owner | So sánh số sổ đã chụp với lần đếm mới nhất. Cần đếm lại thì chọn dòng và sang bước 7. Nếu đủ căn cứ chốt, sang bước 8. |
| 7. Recount Selected Lines | Warehouse Staff | Chỉ đếm lại các dòng được yêu cầu. Quay lại bước 5 để gửi rồi qua bước 6 để đối chiếu lại. |
| 8. Approve Differences | Store Owner | Ghi nhận toàn bộ phiếu trong một giao dịch. Chỉ dòng lệch làm thay đổi tồn. Phiếu chuyển sang `COMPLETED` và mở khóa mọi vị trí. Nếu có lỗi, giao dịch được hoàn tác và phiếu vẫn khóa. |

**Vòng đếm lại.** Bước 6 → 7 → 5 → 6 có thể lặp nhiều lần. Mọi Warehouse Staff còn quyền tại kho đều có thể tiếp tục. Hệ thống lưu người thực hiện và thời điểm của từng lần đếm.

## Quy tắc nghiệp vụ

- **KK-01 · Bước 1–2.** Kế hoạch đang hoạt động mới được sinh phiếu trong kỳ đủ điều kiện. Mỗi kỳ chỉ có một phiếu chưa hủy. Sửa kế hoạch không thay đổi phạm vi phiếu đã sinh.
- **KK-02 · Bước 2–8.** Không chỉ định người đếm. Mọi Warehouse Staff đang hoạt động cùng kho có thể tiếp tục. Lưu người kích hoạt, người thực hiện mỗi lần đếm và người gửi. Store Owner không đếm thay và không duyệt dòng do mình đếm.
- **KK-03 · Bước 3–4.** Vị trí phải hợp lệ khi kích hoạt. Không cho xuất hoặc chuyển khỏi ô đang bị khóa. Số 0 là kết quả đếm, còn bỏ trống là chưa đếm. Không dùng số dư hiện tại để thay số sổ đã ghi nhận. Thao tác chạm vào ô đang khóa bị từ chối với mã `ERR-STK-400-001`. Thông báo nêu tên ô và số phiếu kiểm kê đang khóa. `details.locations` trả `locationId`, `locationName`, `stocktakeId`, `stocktakeNo` để màn hình dẫn tới phiếu cần hoàn thành.
  - Chủ cửa hàng nhận thông báo khi thủ kho kích hoạt phiếu, gửi kết quả lần đầu hoặc gửi lại sau khi đếm lại. Lần gửi lại ghi rõ số dòng đã đếm lại.
  - Khi chủ cửa hàng yêu cầu đếm lại, thủ kho thuộc kho của phiếu nhận thông báo kèm số dòng và lý do nếu có. Các thông báo đều có mã phiếu và cho phép mở trực tiếp phiếu kiểm kho.
- **KK-04 · Bước 4 và 7.** Nếu phát hiện hàng ngoài sổ, đối chiếu sản phẩm, lô và phạm vi rồi ghi dòng có số sổ 0. Nếu vị trí đã xác nhận trống, sửa xác nhận có lý do và giữ lịch sử. Không nhân đôi dòng đã có.
  - Nhiều nhân viên cùng kho có thể lưu các dòng khác nhau trên cùng phiếu. Mỗi lần đếm ghi người thực hiện và thời điểm. Khi sửa, hệ thống đối chiếu lần đếm trước của chính dòng đó. Nếu người khác đã lưu trước, yêu cầu cũ bị từ chối với mã 409.
  - Khi gửi kết quả, hệ thống vẫn kiểm tra phiên bản toàn phiếu. Chỉ kết quả đã lưu mới được gửi. Sau khi gửi thành công, mọi nhân viên đều bị khóa nhập cho đến khi có yêu cầu đếm lại.
- **KK-05 · Bước 5–6.** Chênh lệch = lượng thực đếm mới nhất − lượng sổ khi kích hoạt. Gửi kết quả không bắt buộc người đếm nhập lý do cho mọi chênh lệch. Chưa hoàn tất chỉ vì tất cả dòng đều khớp.
- **KK-06 · Bước 6–8.** Chỉ yêu cầu đếm lại mới được chọn dòng. API ghi nhận kết quả yêu cầu `all: true` và từ chối danh sách dòng. Với phiếu cũ đã chốt một phần, hệ thống giữ nguyên các dòng đã ghi nhận, không cho đếm lại các dòng đó và chốt tất cả dòng còn lại trong một lần. Dòng khớp không sinh điều chỉnh. Dòng lệch đã duyệt chỉ ghi một lần. Không có bước lập hay duyệt phương án xử lý chênh lệch. Nếu duyệt chênh lệch làm tồn không còn đủ cho yêu cầu khách hàng đã xác nhận, hệ thống gửi [thông báo hụt hàng cho Sales Staff](09-ban-hang.md#thông-báo-hụt-hàng).
- **KK-07 · Bước 2–8.** Khi còn PLANNED, COUNTING hoặc RECONCILING, không thu hồi quyền của nhân viên kho cuối cùng. Xem [quyền truy cập](14-tai-khoan.md).
- **KK-08 · Bước 4–8.** Kiểm kê chỉ xử lý chênh lệch số lượng. Không lập phiếu hàng lỗi trong lúc đếm và không có phần hàng bị chặn chờ bàn giao khi chốt hoặc hủy phiếu. Hàng nghi lỗi vẫn được đếm vào lượng thực tế. Nếu cần trả nhà cung cấp, lập đề nghị theo [trả nhà cung cấp](11-tra-nha-cung-cap.md) và có thể liên kết mã kiểm kê.

## Tác động tồn kho

Khi kiểm đủ 12 viên nhưng có 4 viên nghi lỗi, ghi nhận đủ 12 viên. Dòng khớp sổ nên chốt không sinh điều chỉnh, mở khóa vị trí và giữ nguyên tồn 12. Kiểm kê không chặn riêng 4 viên này.

Sổ ghi 100 viên, lần đầu đếm 97, đếm lại 98. Gửi kết quả vẫn giữ số sổ 100. Sau khi Store Owner duyệt lần cuối, hệ thống ghi giảm 2 viên, không cộng dồn hai lần chênh lệch.

## Đối chiếu với ứng dụng

Các đường dẫn chính trên FE gồm `/stocktake-plans`, `/stocktakes`, `/stocktakes/:id`.

[stocktake-plan.service.js](../../src/modules/stocktake-plans/stocktake-plan.service.js) · [stocktake-commands.service.js](../../src/modules/stocktake-closure/stocktake-commands.service.js) · [stocktake-reconciliation.service.js](../../src/modules/stocktake-closure/stocktake-reconciliation.service.js) · [stocktake-count-sheet.service.js](../../src/modules/stocktake-closure/stocktake-count-sheet.service.js)
