# Báo cáo, truy vết và tiện ích

[Danh sách nghiệp vụ](../README.md) · [Bảng UC](../USE_CASES.md) · UC-146–UC-158, UC-161

**Mục tiêu.** Giúp người dùng tìm được chứng từ gốc, đối chiếu biến động và xác định ai đã thực hiện thao tác.

**Phạm vi.** Đối chiếu biến động sau [xuất bán, bước 7](09-ban-hang.md), [nhận mua, bước 8](04-mua-hang.md) và [chốt kiểm kê, bước 8](13-kiem-ke.md). Báo cáo đọc dữ liệu đã ghi nhận.

## Cách xử lý

1. Tìm nhanh theo mã hoặc tên. Mở kết quả trong chức năng sở hữu bản ghi. Mỗi vai trò nghiệp vụ mở màn tổng quan của mình để xem việc đang chờ, sau đó mới đến số liệu phạm vi. Store Owner còn xem cảnh báo tồn và các quyết định gần đây trên bảng điều hành.
2. Chọn phạm vi kho và kỳ báo cáo. Xem bảng cân đối tồn hoặc sổ biến động. Mở dòng giao dịch để theo dõi chứng từ, lô và vị trí liên quan.
   Trong **Nhật ký biến động tồn**, nhập mã sản phẩm, tên sản phẩm, mã lô hoặc vị trí vào một ô tìm kiếm. Hệ thống đối chiếu cả mã và tên vị trí nguồn, đích trong phạm vi được xem. Tên sản phẩm và tên vị trí có thể gõ không dấu. `GET /stock-movements` kết hợp `q` với kho, loại giao dịch và khoảng ngày rồi đếm và phân trang theo từng dòng biến động.
   Bấm số chứng từ nguồn để xem chi tiết nếu có màn hình tương ứng và quyền truy cập. Máy chủ chỉ tra cứu chứng từ theo từng loại trên trang kết quả, đối chiếu cả quyền đọc và phạm vi kho. `GET /stock-movements/options?view=summary` trả danh sách kho và loại giao dịch cho bộ lọc.
3. Tra cứu một lô từ lần nhận, các lượt cất và chuyển vị trí đến xuất bán, trả hàng hoặc điều chỉnh. Đối chiếu lượng theo cùng đơn vị gốc.
4. Khi cần điều tra thao tác, người đủ quyền xem nhật ký hệ thống. Administrator xem tình trạng hệ thống, mở chi tiết lỗi và ghi nhận xử lý. Người nhận thông báo mở chứng từ liên quan theo quyền hiện tại.
   Trong nhật ký quản trị, có thể tìm thao tác theo tên tiếng Việt hoặc mã gốc. Bộ lọc hiển thị tên thao tác và gửi mã gốc cho máy chủ.

## Truy xuất nguồn gốc lô

Mở **Lô hàng → Truy xuất nguồn gốc**. Đổi tab hoặc chọn **Xóa lọc** để xem lại từ trang đầu. Khoảng ngày tính cả hai ngày theo giờ Việt Nam.

| Tab | Tìm theo | Lọc thêm theo |
| --- | --- | --- |
| Chứng từ | Mã chứng từ | Loại chứng từ và trạng thái |
| Biến động thực tế | Mã chứng từ | Loại biến động |
| Giữ chỗ | Mã phiếu xuất hoặc mã chứng từ giữ chỗ gắn với lô | Trạng thái giữ chỗ |
| Chứng cứ | Tên tệp | Loại tệp |
| Lịch sử thao tác | Tên đăng nhập | Thao tác |

`GET /lots/:id/trace/records` nhận `section`, `q`, `kind`, `status`, `from`, `to`, `page` và `limit`. Máy chủ tìm theo chuỗi con, không phân biệt hoa thường, rồi đếm và phân trang. Dùng ngày dạng `YYYY-MM-DD`. Danh sách `kinds` và `statuses` lấy từ các bản ghi người dùng được xem trong tab của lô. Yêu cầu khách hàng ẩn không tính vào tổng chứng từ. Khi yêu cầu khách hàng chưa chỉ định lô, hệ thống đối chiếu dòng phiếu xuất để xác định phần giữ chỗ.

## Quy tắc nghiệp vụ

- **BC-01.** Tìm nhanh chỉ trả kết quả từ nhóm người dùng được đọc. Mở trực tiếp đường dẫn vẫn phải qua kiểm tra của nghiệp vụ đích.
- **BC-02.** Theo dịch vụ báo cáo, Store Owner, Warehouse Staff và Accountant có thể xem hai nhóm `stockBalance` và `stockLedger`. Phạm vi dữ liệu theo quyền kho. Không tự suy ra quyền truy cập chứng từ chi tiết từ quyền xem báo cáo.
- **BC-03.** Store Owner cấu hình các ngưỡng số và số dòng hiển thị. Đổi cấu hình không sửa giao dịch kho đã ghi sổ.
- **BC-04.** Với nhập tệp, kiểm tra mẫu, dòng lỗi và quyền tạo trước khi lưu. Xuất Excel hoặc in PDF sử dụng dữ liệu được phép xem. Không coi bản xuất là chứng từ nguồn mới.
- **BC-05.** Phân biệt nhật ký thao tác, giao dịch kho và nhật ký lỗi kỹ thuật. Thông báo đã đọc không có nghĩa là chứng từ đã được duyệt; nếu thông báo in-app được đọc (`readAt`) trước khi tác vụ nền gửi email, bản sao email được chuyển sang `SKIPPED`. Lịch sử phiếu nhập khác là dữ liệu nghiệp vụ riêng.
- **BC-06.** Khi đối chiếu một kỳ cần giữ cùng kho, mặt hàng, lô, đơn vị và thời điểm cắt số liệu. Cất và chuyển giữa hai ô tạo các dòng tăng, giảm theo vị trí nhưng triệt tiêu ở tổng kho.

- **BC-06.** USA-03 và SEC-04. Trong **Giám sát máy chủ**, nhật ký lỗi mở mặc định ở **Tất cả**, tiếp theo là **Chưa xử lý** và **Đã xử lý**. Bộ lọc ngày của `GET /system/error-logs` áp dụng cho lần gần nhất mỗi lỗi xuất hiện (`lastSeenAt`). Có thể chọn riêng `from`, riêng `to` hoặc cả hai theo định dạng `YYYY-MM-DD`, tính cả ngày đầu và ngày cuối theo giờ Việt Nam. Màn giám sát hiển thị nguồn, số lần và hướng xử lý; thẻ **Tác vụ nền** hiển thị thêm trạng thái tác vụ thông báo nghiệp vụ (`NOTIFICATIONS_START_AT`), gộp email `PENDING` và `PROCESSING` vào cột email chờ, và chỉ đếm sự kiện `system_events` có handler xử lý (`NOTIFICATION_RULE_EVENT_TYPES` hoặc `SUPPLIER_ORDER_EMAIL`). Khi báo sự cố, dùng tám ký tự cuối của ID và thời điểm xảy ra. Khi đánh dấu đã xử lý, nhật ký kiểm toán chỉ ghi mã tra cứu của sự cố, không chép lỗi kỹ thuật.
- **BC-07.** Màn tổng quan theo vai trò lấy số việc từ `GET /dashboard/work-queue?view=owner|warehouse|sales|accountant`. Mỗi nhóm việc gọi lại đúng hàm danh sách với bộ lọc mà link mở, nên số trên màn bằng tổng dòng của danh sách đã lọc và theo cùng phạm vi kho. Nhóm chỉ hiện khi người dùng có quyền thao tác của nhóm và quyền đọc danh sách đó. Quyền mở từng màn khớp vai trò của route FE: `owner` cần `dashboard:read`; `warehouse` cần `stock_transfer:receive`; `sales` cần `customer_request:create`; `accountant` cần `purchase_order:create` hoặc `dashboard:read`. Administrator không có màn tổng quan. Tổng quan kho chỉ trả số liệu phạm vi: số ô lưu trữ đang có hàng trên tổng ô lưu trữ hoạt động và số mặt hàng đang có tồn. Quyết định gần đây chỉ gồm thao tác duyệt, chốt và ghi sổ tồn đầu kỳ không bị từ chối, kèm link chứng từ.

  Trên tổng quan của Store Owner, nhóm **Yêu cầu khách hàng chờ duyệt** mở `/customer-requests` với bộ lọc `status=pending_approval` để xử lý [bản sửa của yêu cầu khách hàng](09-ban-hang.md). Nhóm **Đề nghị nhập hàng chờ duyệt** mở `/replenishments` với bộ lọc `status=submitted` để xử lý [đề nghị bổ sung](04-mua-hang.md). Mở từng chứng từ để xem bản mới nhất và ra quyết định.

  Trên **Tổng quan bán hàng**, các nhóm yêu cầu khách hàng chỉ tính đơn thuộc kho được phân công, kể cả đơn do Sales Staff khác trong kho lập. Nhóm **Yêu cầu cần giao hôm nay** chỉ tính yêu cầu đã xác nhận (`CONFIRMED`) hoặc giao một phần (`PARTIAL`) có ngày giao dự kiến là hôm nay theo giờ Việt Nam, khớp với [Công việc trong ngày](09-ban-hang.md). Đơn nháp và đơn chờ duyệt chưa tính vào lịch giao.

  Nhóm phiếu cần giao hôm nay của kho (`issues-today`), yêu cầu cần giao hôm nay của bán hàng (`requests-today`) và đề nghị đã duyệt còn hàng cần đặt mua của kế toán (`replenishments-approved`) cho xem nhanh tối đa ba chứng từ đầu tiên trong cùng danh sách. Mỗi dòng trong `items` của nhóm gồm `id`, `documentNo` và `href` mở chi tiết. Khi có dữ liệu, `caption` là tên khách hàng với phiếu xuất và yêu cầu giao hàng, hoặc tên người lập đề nghị nhập hàng (nếu thiếu thì dùng tên kho). Số việc `count` vẫn là tổng số chứng từ khớp bộ lọc.

  Khi có trạng thái, dòng xem nhanh của kho và bán hàng trả `status` theo `workflowStatus` của chứng từ. Phiếu xuất có trạng thái `RELEASED` hoặc `IN_PROGRESS`, yêu cầu khách hàng có trạng thái `CONFIRMED` hoặc `PARTIAL`. Dòng xem nhanh của kế toán trả ngày cần hàng `neededOn` nếu có, theo định dạng `YYYY-MM-DD` tại Việt Nam.

## Tác động tồn kho

Xem, lọc, tải báo cáo hoặc đánh dấu thông báo không thay đổi tồn. Ví dụ đầu kỳ 100 viên, nhập 40, xuất 25, điều chỉnh giảm 2, chuyển nội bộ 15. Cuối kỳ toàn kho là 113 viên.

## Đối chiếu với ứng dụng

Các đường dẫn chính trên FE gồm `/owner`, `/warehouse`, `/accountant`, `/sales-overview`, `/reports/stock-balance`, `/inventory/movements`, `/lots/:id/trace`, `/system/audit-logs`, `/system/monitor`, `/notifications`.

[operational-reports.service.js](../../src/modules/operational-reports/operational-reports.service.js) · [period-stock-balance.js](../../src/modules/operational-reports/period-stock-balance.js) · [search.service.js](../../src/modules/search/search.service.js) · [native.trace.js](../../src/modules/return-workflows/native.trace.js) · [dashboard.routes.js](../../src/modules/dashboard/dashboard.routes.js) · [work-queue.service.js](../../src/modules/dashboard/work-queue.service.js) · [audit-log.service.js](../../src/modules/system/audit-log.service.js) · [monitor.service.js](../../src/modules/system/monitor.service.js) · [system-settings.service.js](../../src/modules/settings/system-settings.service.js) · [notifications](../../src/modules/notifications)
