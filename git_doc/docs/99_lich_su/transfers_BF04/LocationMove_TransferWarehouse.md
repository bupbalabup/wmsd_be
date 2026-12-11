# Nghiệp vụ chuyển vị trí và chuyển kho — LocationMove & TransferWarehouse

**BF04 · TransferWarehouse (chuyển kho) là luồng nghiệp vụ chính duy nhất của phần kho HieuDT.** BF03 · LocationMove (chuyển vị trí trong cùng kho) là luồng hỗ trợ. Trong BF04, bước cất hàng sử dụng nhiệm vụ PUTAWAY liên kết với phiếu nhận; thủ kho không cần lập thêm một lệnh BF03. Tài liệu mô tả luồng đang triển khai, đối chiếu ngày 06/12/2026.

| Câu hỏi | LocationMove · BF03 | TransferWarehouse · BF04 |
|---|---|---|
| Khi nào dùng? | Hàng đã ở trong kho và cần đổi ô, ví dụ từ khu nhận sang kệ lưu trữ. | Kho A cần gửi hàng cho kho B; hai kho phải đang hoạt động và khác nhau. |
| Ai chịu trách nhiệm? | Nhân viên có quyền tại kho lập lệnh và tự xác nhận lượng thực chuyển. | Người lập yêu cầu, Owner duyệt, nhân viên kho nguồn bàn giao, nhân viên kho đích nhận và cất. |
| Khi nào tồn thay đổi? | Khi xác nhận một lượt chuyển, ô nguồn giảm và ô đích tăng cùng số lượng. | Khi bàn giao, hàng từ kho nguồn sang trạng thái đang chuyển. Khi nhận, lượng thực nhận vào kho đích. Khi cất, hàng đổi vị trí trong kho đích. |
| Khi nào xong? | Lượng đã chuyển đủ cho mọi dòng. | Đã xử lý lượng được duyệt, hàng đang chuyển, nhiệm vụ cất và chênh lệch liên quan; hoặc đóng phần còn thiếu theo nghiệp vụ có lý do. |

## Luồng chính — BF04 · TransferWarehouse

| Bước | Người thực hiện và quyết định | Kết quả quan sát được |
|---|---|---|
| 1. Yêu cầu | Người có quyền chọn kho nguồn, kho đích, mặt hàng, lượng cần chuyển và lý do. | Yêu cầu chờ duyệt (`PENDING_APPROVAL`). |
| 2. Duyệt | Owner khác người lập xem xét từng dòng. Có thể duyệt, yêu cầu sửa hoặc từ chối. | Chỉ yêu cầu `APPROVED` mới được lập phiếu xuất. Lượng duyệt giới hạn tổng lượng xuất qua các đợt. |
| 3. Chuẩn bị xuất | Kho nguồn chọn lô, tồn nguồn, khu tập kết và lập phiếu xuất nháp. Từ phiếu xuất, kho tạo nhiệm vụ lấy hàng (`PICK`). | Hàng được giữ cho phiếu. Hàng vẫn ở kho nguồn cho tới khi xác nhận bàn giao. |
| 4. Bàn giao | Kho nguồn xác nhận lượng thực lấy. Hệ thống tính khả năng lưu lượng này ở kho đích. | Đủ chỗ thì ghi xuất và theo dõi hàng đang chuyển. Thiếu chỗ thì báo lượng chưa bố trí được; phiếu lấy, tồn nguồn và lượng giữ hàng vẫn ở trạng thái trước lần xác nhận. |
| 5. Nhận | Nhân viên kho đích khác người xuất đối chiếu phiếu và ghi nhận lượng thực nhận theo chất lượng. Có thể nhận nhiều đợt. | Hàng tốt vào khu tập kết (`STAGING`; từ 09/12/2026 không còn vào khu nhận `RECEIVING`), hàng hỏng vào khu cách ly (`QUARANTINE`). Lượng đang chuyển giảm đúng theo lượng đã nhận. |
| 6. Cất | Với hàng tốt, hệ thống sinh nhiệm vụ cất (`PUTAWAY`). Kho đích chọn ô thực tế, có thể chia một dòng sang nhiều ô, rồi xác nhận. | Hệ thống kiểm lại từng ô và tổng lượng phân bổ. Tồn chuyển từ khu nhận sang ô lưu trữ. Đơn đủ điều kiện tự hoàn thành (`COMPLETED`). |

Nếu giao thiếu hoặc có chênh lệch, kho đối chiếu số đã xuất, thực nhận và còn đang chuyển. Chênh lệch mở cần được xử lý trước khi đóng đơn. Nếu dừng chuyển phần còn lại, người có quyền ghi lý do đóng một phần. Lịch sử giữ riêng số lượng thực tế ở từng bước.

## Luồng hỗ trợ — BF03 · LocationMove

1. **Lập lệnh.** Người lập chọn kho, ô nguồn, lô, ô đích khác ô nguồn, số lượng và lý do. Hàng có thể gồm thùng nguyên và viên rời. Hệ thống lưu kế hoạch ở trạng thái `OPEN`; số dư hai ô vẫn như trước.
2. **Chuyển thực tế.** Người lập xác nhận số lượng thực chuyển theo dòng. Hệ thống kiểm quyền, phiên bản lệnh, tồn nguồn, khóa kiểm kê, quy cách đóng gói và sức chứa đích. Một lượt cất pallet mới cần ô trống đủ kích thước. Nếu điều kiện thay đổi, hệ thống báo lỗi để nhân viên chọn lại ô hoặc sửa lượng.
3. **Ghi sổ.** Trong cùng giao dịch, hệ thống trừ nguồn, cộng đích và lưu lịch sử theo lệnh, lô và người thực hiện. Tổng lượng của lô trong kho được bảo toàn, kể cả khi còn hàng ở ô nguồn.
4. **Kết thúc hoặc xử lý phần dư.** Đủ mọi dòng thì lệnh thành `CONFIRMED`. Nếu mới chuyển một phần, lệnh thành `PARTIAL`; người lập có thể xác nhận chuyến sau hoặc hủy phần còn lại có lý do. Hủy phần dư giữ nguyên các lượt đã ghi sổ. Gửi lại cùng yêu cầu sau khi mất kết nối chỉ ghi nhận lượt đó một lần.

Phiếu xuất trực tiếp từ SO SIMPLE khóa số lượng theo từng dòng phiếu tại ô nguồn. BF03 bảo vệ lượng khóa ngay khi lập, sửa và xác nhận lệnh. Kho có thể đổi ô nguồn trên phiếu Nháp để dời khóa trước khi lập lệnh chuyển phần hàng đó. Khi phân bổ xuất điều chuyển, BE kiểm phần tăng ròng tại các ô thuộc tập tính khả dụng của đơn bán. [Hợp đồng phiếu xuất](../08_api/GOODS_ISSUES.md) · [Hợp đồng BF04](../08_api/transfers/BF04_API.md#sales-availability-during-allocation)

## Quyết định một ô có đủ chỗ

- **Chọn ô ứng viên.** Khi dự tính trước bàn giao, hệ thống xét các ô lưu trữ đang hoạt động ở kho đích, bỏ qua ô có hàng, ô chờ cấu hình kệ và ô bị khóa kiểm kê. Phép tính dành chỗ cho cả hàng đang trên đường tới kho và hàng tốt của cửa hàng đang chờ cất ở khu nhận.
- **Kiểm hình học.** Thùng giữ thẳng đứng, có thể xoay ngang 90°. Với ô kệ, hệ thống kiểm đáy pallet và trừ khoảng nâng xe cùng chiều cao đế khỏi chiều cao ô. Số lớp xếp được bằng phần nguyên của chiều cao còn lại chia chiều cao mỗi lớp, tối đa bằng giới hạn của lô. Mỗi lớp có số thùng theo quy cách. Với lô thiếu quy cách xếp, hệ thống dùng kích thước thực đo của khối hàng nếu có.
- **Phân bổ.** Hệ thống xét trước dòng có ít ô phù hợp, ưu tiên ô nhỏ nhất chứa đủ cả dòng. Nếu một ô không đủ, hệ thống thử chia qua nhiều ô. Kết quả là phương án khả thi tại thời điểm xuất. Địa chỉ ô được chốt khi nhân viên cất hàng và hệ thống kiểm lại trong giao dịch.

**Ví dụ.** Kho B có hai ô trống, mỗi ô vừa một thùng. Chuyến đầu từ kho A gửi hai thùng và đang trên đường. Dù nhìn trên kệ vẫn thấy hai ô trống, chuyến sau chưa thể tính hai ô đó là chỗ còn dư. Khi chuyến đầu đến, kho B nhận hai thùng vào khu nhận, sau đó cất một thùng vào mỗi ô. Nếu số đo thực tế cho thấy pallet cao quá ô dù chỉ 1 mm, giao dịch cất bị chặn và hàng vẫn ở khu nhận.

## Khi owner hoặc nhân viên còn xử lý chứng từ

Tài khoản được lưu theo ID trên chứng từ để tra cứu người lập, người duyệt và người được giao. Khi quản trị viên khóa tài khoản hoặc đổi vai trò, hệ thống kiểm tra các trách nhiệm kho đang mở. Khi gỡ phân công một kho, hệ thống kiểm các chứng từ thuộc kho bị gỡ. Phạm vi kiểm gồm yêu cầu chuyển chưa kết thúc, lệnh chuyển vị trí/lấy/cất đang mở hoặc còn dở, phiếu xuất chuyển nháp và phiếu tồn đầu nháp. Nếu còn việc, API trả `409` kèm mã chứng từ. Quản trị viên có thể mở đúng phiếu, phối hợp hoàn tất hoặc hủy theo nghiệp vụ rồi thực hiện lại thay đổi.

## Nguồn đối chiếu

| Nội dung | Tài liệu nghiệp vụ và API | Kiểm chứng trong dự án |
|---|---|---|
| BF03, quyền người lập, chuyển nhiều lượt | [Hợp đồng LocationMove](../08_api/location-movements/README.md) | [Service xử lý lệnh](../../../src/modules/location-movements/location-movement.service.js) · [Kiểm thử hệ thống BF03 qua HTTP](../../../test/LocationMovement.system.test.js) |
| BF04, bàn giao, nhận, cất và đóng đơn | [Hợp đồng TransferWarehouse](../08_api/transfers/BF04_API.md) | [Service chuyển kho](../../../src/modules/transfers/transfer.service.js) · [Kiểm thử hệ thống BF04 qua HTTP](../../../test/WarehouseTransfer.system.test.js) |
| Sức chứa và trường hợp hai chuyến cùng cần chỗ | [Quy tắc lưu theo ô kệ](../08_api/RACK_STORAGE.md) | [Phép tính trước bàn giao](../../../src/modules/transfers/destination-capacity.js) · [Kiểm sức chứa vật lý](../../../src/models/capacity.js) |
| Gỡ phân công, đổi vai trò và khóa tài khoản | [Trạng thái và quyền tài khoản](../08_api/USER_ACCESS_STATUS.md) | [Kiểm tra trách nhiệm đang mở](../../../src/shared/utils/warehouse-work.js) |
