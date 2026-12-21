# Tồn kho, cam kết và cảnh báo

[Danh sách nghiệp vụ](../README.md) · [Bảng UC](../USE_CASES.md) · UC-59–UC-63

**Mục tiêu.** Giúp nhân viên trả lời hai câu hỏi riêng. Kho đang có bao nhiêu hàng và còn có thể nhận thêm bao nhiêu hàng cho yêu cầu khách hàng?

**Phạm vi.** Dùng tại [bán hàng, bước 2–4 và 7](09-ban-hang.md), [chuyển vị trí, bước 1–2](08-chuyen-vi-tri.md) và [trả nhà cung cấp, bước 1 và 5](11-tra-nha-cung-cap.md).

## Cách xử lý

1. Chọn kho hoặc xem tất cả kho được phép. Nhập mã sản phẩm, tên sản phẩm, mã lô, mã hoặc tên vị trí vào cùng một ô tìm kiếm. Có thể gõ tên không dấu. Xem tồn vật lý và tồn khả dụng rồi mở chi tiết theo lô, ô, chủ sở hữu và chất lượng.
2. Đối chiếu lượng trên kệ và ở ô tập kết với phần đã cam kết cho yêu cầu khách hàng, phần đã giữ trên phiếu và lượng của lệnh kho đang chờ. Xem chứng từ nguồn trước khi quyết định có thể bán tiếp.
3. Store Owner đặt ngưỡng tồn theo sản phẩm và kho. Hệ thống quét định kỳ hoặc chủ cửa hàng yêu cầu quét lại. Cảnh báo tồn dưới ngưỡng (`LOW_STOCK`) chỉ gửi in-app và email cho `OWNER` và `WAREHOUSE` (khớp quyền `/inventory/stock-alerts`), hiển thị tên kho thay cho mã kho; nếu người nhận đã đọc thông báo in-app trước khi cron gửi thì bản sao email được chuyển sang `SKIPPED`. Mở danh sách cảnh báo để đánh giá việc mua bổ sung.

## Quy tắc nghiệp vụ

- **TON-01.** Tồn vật lý bao gồm hàng đang tập kết. Để bán, xét hàng thuộc cửa hàng, chất lượng GOOD, lô đủ điều kiện, nằm trong ô STORAGE hoạt động và cho phép lấy, hoặc trong ô STAGING hoạt động. Hàng nhập vào ô tập kết bán và xuất được ngay sau khi phiếu nhập ghi sổ, không chờ cất lên kệ. Loại phần không thể sử dụng do kiểm kê hoặc nghiệp vụ đang giữ hàng. Hàng chất lượng khác GOOD không được bán; WMSD không có phiếu giữ hàng lỗi riêng.
- **TON-02.** Một cam kết cấp sản phẩm và phần đã giữ theo lô cho chính cam kết đó phải được đối chiếu để tránh trừ hai lần. Kiểm tra lại lúc xác nhận đơn và trước khi ghi sổ xuất. Đề nghị bổ sung (RR) và cảnh báo tồn thấp (`GET /stock-alerts`, `scanLowStock`) áp dụng cùng quy tắc khả dụng sau cam kết này: trừ phần còn phải giao của `CustomerRequest` ở trạng thái `CONFIRMED`/`PARTIAL` (không tính `DRAFT`), cộng lại `StockReservation` thuộc chính các đơn đó trước khi trừ để chống trừ trùng. Khi cam kết vượt tồn đủ điều kiện, tồn khả dụng mang giá trị âm để gợi ý nhập và lượng cần bổ sung cộng bù cả phần hụt cam kết. Khi đánh giá dòng RR có chọn cụ thể lô (`lotId`), tồn khả dụng lấy `min(tồn tự do của lô, khả dụng ròng toàn sản phẩm)`. Tồn ở kho khác (`otherWarehouseOptions`) chỉ xét tồn tự do thuần tại kho đó, không trừ lặp cam kết.
- **TON-03.** Tồn tối thiểu không âm. Mức mục tiêu không thấp hơn mức tối thiểu. Thay ngưỡng không tự tạo đơn mua.
- **TON-04.** Hàng đang mua về là nguồn dự kiến, chưa bán được. Hàng đã nhận còn ở staging đã thuộc lượng bán được. Phiếu xuất bán được lấy từ ô tập kết, và [cất hàng](07-cat-hang.md) chỉ chuyển phần còn tự do ở đó.
- **TON-05.** Lệnh chuyển vị trí giữ hàng ở ô nguồn. Chi tiết tồn kho ghi nhận lượng giữ còn lại ở mục “Đã giữ”. Mục “Nhiệm vụ chưa xong” chỉ tính phần chưa có bản ghi giữ tương ứng. Khi chuyển từng phần, số dư nguồn và lượng giữ cùng giảm theo số thực chuyển.

## Tác động tồn kho

Tra cứu và quét cảnh báo không ghi sổ. Ví dụ có 100 viên đủ điều kiện trên kệ và 20 viên ở staging. Một đơn đã cam kết 30 viên, trong đó 10 viên đã được chọn cho phiếu xuất còn mở (nháp, chờ xuất hoặc đang xuất). Nếu không có ràng buộc nào khác, còn 90 viên có thể cam kết trên tổng 120 viên của kho.

## Đối chiếu với ứng dụng

Các đường dẫn chính trên FE gồm `/inventory` và `/inventory/stock-alerts`.

Trang **Tồn kho** dùng `GET /inventory?view=summary&availableOnly=true` để đối chiếu tồn vật lý và tồn khả dụng trên cùng một dòng. Nhân viên bán hàng thấy cả hai số lượng trong phạm vi hàng được xem. Mã sản phẩm, kho và vị trí nằm dưới tên sản phẩm. Chọn tên để mở hồ sơ sản phẩm hoặc bấm **Xem** để mở chi tiết số dư theo quyền.

Nút **Xuất Excel** dùng `GET /inventory/export` với cùng từ khóa, phạm vi kho và quyền xem. API chỉ trả về các dòng còn khả dụng, tối đa 10.000 dòng mỗi lượt. Nếu còn dữ liệu, trình duyệt lấy tiếp các trang trước khi tạo tệp. Giới hạn của danh sách thông thường vẫn là 100 dòng mỗi trang.

[warehouse-stock](../../src/modules/warehouse-stock) · [stock-alert.service.js](../../src/modules/stock-alerts/stock-alert.service.js) · [replenishment.evaluation.js](../../src/modules/replenishments/replenishment.evaluation.js) · [background.js](../../src/modules/notifications/background.js)
