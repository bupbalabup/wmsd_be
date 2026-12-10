# Báo cáo nhập xuất tồn (UC-113)

Chủ cửa hàng, Thủ kho và Kế toán dùng hai báo cáo đọc tồn vật lý tại các vị trí của kho đang hoạt động. Các endpoint dùng Bearer token và yêu cầu quyền `report:read`. Vai trò tùy chỉnh có quyền này nhận danh sách nhóm rỗng và bị từ chối khi chạy báo cáo.

## Endpoint

| Endpoint | Công dụng | Nội dung `data` |
| --- | --- | --- |
| `GET /api/reports/options` | Lấy phạm vi và loại báo cáo cho hộp thoại tham số | `groups` là mảng mã nhóm theo thứ tự bên dưới. `warehouses` là mảng `{ _id, id, code, name }` sắp theo mã kho, với `id` và `_id` cùng là chuỗi ObjectId. |
| `GET /api/reports` | Chạy báo cáo theo kỳ | `{ group, capturedAt, rows }`. `capturedAt` là mốc ISO 8601 ở UTC. Kiểu dòng tùy theo nhóm. |

| `group` | Tên báo cáo |
| --- | --- |
| `stockBalance` | Báo cáo tổng hợp tồn kho |
| `stockLedger` | Báo cáo chi tiết xuất nhập tồn |

Chủ cửa hàng dùng mọi kho đang hoạt động. Thủ kho và Kế toán dùng các kho đang hoạt động được gán cho tài khoản. Khi phạm vi rỗng, `warehouses` và `rows` tương ứng là `[]`.

Hộp thoại **Chọn tham số** lấy danh sách kho từ `/api/reports/options`. Khi có từ hai kho hợp lệ, ô **Kho** cho chọn nhiều và mặc định **Tất cả**. Khi còn một kho hợp lệ, hộp thoại hiện tên kho đó và khóa ô **Kho**.

## Bộ lọc kho và kỳ báo cáo

| Query | Bắt buộc | Định dạng và giá trị mặc định |
| --- | --- | --- |
| `group` | Không | `stockBalance` hoặc `stockLedger`. Mặc định `stockBalance`. |
| `from`, `to` | Có | ISO 8601 có múi giờ, gồm cả hai mốc. `from` phải nhỏ hơn hoặc bằng `to`. Lọc theo `occurredAt` của giao dịch ghi tồn. |
| `warehouseIds` | Không | Một chuỗi ObjectId cách nhau bằng dấu phẩy. Cắt khoảng trắng, chuẩn hóa chữ thường, bỏ trùng, tối đa 20 ID khác nhau. Bỏ tham số để lấy tất cả kho hợp lệ. |
| `productId` | Không | Một ObjectId sản phẩm, dùng được với cả hai nhóm. Bỏ tham số để lấy mọi sản phẩm có số dư hoặc phát sinh trong kỳ. |

Ví dụ kỳ tháng 10 theo giờ Việt Nam, chọn tất cả kho hợp lệ.

```http
GET /api/reports?group=stockBalance&from=2026-09-30T17:00:00.000Z&to=2026-10-31T16:59:59.999Z
```

## Số dư trong kỳ

Báo cáo đọc số dư và giao dịch trong cùng một snapshot MongoDB. Tồn chỉ lấy từ các điểm `LOCATION` thuộc kho được chọn. Hàng đang vận chuyển nằm ngoài tồn tại vị trí kho. Di chuyển cùng sản phẩm giữa các ô nội kho không làm tăng nhập và xuất. Bút toán `OPENING` đúng mốc `from` được cộng vào tồn đầu kỳ.

Báo cáo lùi các giao dịch sau `to` khỏi số dư hiện tại để tính tồn cuối kỳ, kể cả khi có `productId`. Các cột nhập và xuất chỉ cộng giao dịch trong kỳ. Các phép tính dùng chuỗi thập phân theo đơn vị gốc. Hệ số Hộp dùng cho cách hiển thị, lấy phiên bản cấp sản phẩm mới nhất đã có hiệu lực. [Quy tắc quy đổi Hộp](CONVERSIONS.md#hệ-số-hiển-thị-hộp-cho-báo-cáo-và-tra-cứu-tồn)

### Dòng tổng hợp

Mỗi sản phẩm có số dư hoặc phát sinh trong kỳ có một dòng, sắp theo SKU.

| Trường | Kiểu trên API | Ý nghĩa |
| --- | --- | --- |
| `id` | Chuỗi ObjectId | ID sản phẩm, truyền vào `productId` để mở sổ chi tiết cùng kỳ và cùng kho. |
| `sku`, `product`, `unit` | Chuỗi | Mã, tên sản phẩm và mã đơn vị gốc. |
| `displayUnit`, `displayFactor` | Chuỗi | Mã đơn vị hiển thị và số đơn vị gốc trên mỗi đơn vị hiển thị. Nếu thiếu quy đổi Hộp cấp sản phẩm thì trả đơn vị gốc và `"1"`. |
| `openingQtyBase`, `incomingQtyBase`, `outgoingQtyBase`, `closingQtyBase` | Chuỗi thập phân | Tồn đầu, nhập, xuất và tồn cuối. Tồn cuối bằng tồn đầu cộng nhập trừ xuất. |

### Dòng sổ chi tiết

Mỗi sản phẩm trong tập kết quả có một dòng đầu kỳ, các dòng giao dịch trong kỳ theo thời gian tăng dần, rồi một dòng cuối kỳ. Các biến động cùng giao dịch, kho và lô được gộp vào một dòng. Khi trùng thời điểm, sổ sắp theo ID dòng.

| Trường | Kiểu trên API | Ý nghĩa |
| --- | --- | --- |
| `id` | Chuỗi | Khóa dòng báo cáo. |
| `productId` | Chuỗi ObjectId | ID sản phẩm. |
| `sku`, `product`, `unit`, `displayUnit`, `displayFactor` | Chuỗi | Cùng ý nghĩa với dòng tổng hợp. |
| `occurredAt` | Chuỗi ISO 8601 | Thời điểm giao dịch hoặc mốc đầu/cuối kỳ. |
| `operation` | Chuỗi | Loại giao dịch. Dòng số dư dùng `OPENING` và `CLOSING`. |
| `documentNo` | Chuỗi hoặc `null` | Mã chứng từ, dùng ID nguồn khi không tra được mã. Dòng số dư trả `null`. |
| `warehouseCode`, `manufacturerLot` | Chuỗi hoặc `null` | Mã kho và số lô nhà sản xuất. Dòng số dư trả `null` vì là tổng trên các kho đã chọn. |
| `incomingQtyBase`, `outgoingQtyBase` | Chuỗi thập phân | Lượng nhập và xuất. Dòng số dư trả `"0"` ở cả hai trường. |
| `balanceQtyBase` | Chuỗi thập phân | Tồn lũy kế theo sản phẩm. Giá trị ở dòng cuối kỳ bằng `closingQtyBase` của báo cáo tổng hợp cùng dữ liệu và tham số. |

## Mã lỗi

| HTTP | Điều kiện |
| --- | --- |
| `400 ERR-CORE-400-001` | Nhóm không hợp lệ, thiếu hoặc sai kỳ, `from` sau `to`, ID sai, danh sách kho rỗng hoặc vượt giới hạn, tham số lặp, hoặc khóa ngoài hợp đồng như `warehouseId`. |
| `401 ERR-CORE-401-001` | Thiếu token, token không hợp lệ, tài khoản bị vô hiệu hóa hoặc tài khoản mất vai trò. |
| `403 ERR-CORE-403-001` | Thiếu quyền hoặc vai trò không được chạy nhóm báo cáo. |
| `403 ERR-CORE-403-002` | Chọn kho ngoài phạm vi, đã ngừng hoạt động hoặc không tồn tại. |
| `422` | Sổ chi tiết vượt 20.000 dòng, tính cả dòng đầu và cuối kỳ. Thông báo `Hãy chọn sản phẩm hoặc thu hẹp kỳ`. |
| `500` | Tồn lũy kế cuối kỳ lệch tồn cuối dùng cho báo cáo tổng hợp. Phản hồi lỗi thay cho bảng số liệu. |

## Nhóm đã ngừng phục vụ

Từ 10/12/2026, theo Q2 và mục 5.13 của kế hoạch Báo cáo nhập xuất tồn và Tra cứu hàng tồn, API báo cáo tập trung vào hai bảng nhập xuất tồn theo kỳ. Các mã cũ bên dưới trả `400`. Dữ liệu nghiệp vụ tiếp tục xem từ trang tương ứng theo quyền của tài khoản.

| Nhóm cũ | Trang xem dữ liệu |
| --- | --- |
| `inventory` | Tra cứu hàng tồn (`/inventory/lookup`) và Tồn kho theo lô & vị trí (`/inventory`). |
| `purchases` | Đơn mua hàng (`/purchase-orders`). |
| `receipts` | Phiếu nhập kho (`/receipts`). |
| `issues` | Phiếu xuất kho (`/goods-issues`). |
| `sales` | Đơn bán (`/orders`). |
| `transfers` | Điều chuyển kho (`/transfers`). |
| `defects` | Hàng lỗi (`/defective-goods`). |
| `returns` | Khách trả hàng (`/returns`). |
| `supplierReturns` | Trả nhà cung cấp (`/supplier-returns`). |
| `stocktakes` | Phiếu kiểm kê (`/stocktakes`). |
| `adjustments` | Phiếu điều chỉnh tồn (`/adjustments`). |

[Mã nguồn báo cáo](../../../src/modules/operational-reports/) · [Ca tích hợp HTTP](../../../test/stock-lookup-reports.integration.test.js)
