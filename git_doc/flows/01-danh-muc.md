# Danh mục, lô và quy đổi

[Danh sách nghiệp vụ](../README.md) · [Bảng UC](../USE_CASES.md) · UC-18–UC-34

**Mục tiêu.** Nhận diện đúng loại gạch, lô sản xuất, đơn vị bán và nhà cung cấp trước khi nhập hoặc xuất. Store Owner quản lý sản phẩm. Warehouse Staff có thể khai báo lô trong phạm vi được phép. Accountant duy trì thông tin nhà cung cấp.

**Phạm vi.** Dùng trước khi chọn sản phẩm ở [bán hàng, bước 1](09-ban-hang.md) và [mua hàng, bước 5](04-mua-hang.md). Khi nhận hoặc trả hàng cần đối chiếu cả lô và quy cách.

## Cách xử lý

1. Store Owner tạo danh mục, chọn danh mục cho sản phẩm và khai báo mã hàng, nhà sản xuất, màu, đơn vị gốc và kích thước.
2. Khai báo quy đổi theo sản phẩm hoặc lô. Khi nhận hàng, đối chiếu mã lô, quy cách đóng hộp và thông tin thực tế trước khi xác minh.
3. Accountant lập hồ sơ nhà cung cấp, cập nhật liên hệ và trạng thái hợp tác. Khi tạo đơn mua, chọn nhà cung cấp còn đủ điều kiện.
4. Chứng từ lưu số lượng, đơn vị người dùng nhập và số lượng sau quy đổi. Khi tra cứu chứng từ, đọc quy cách đã lưu trên chính dòng đó.

## Quy tắc nghiệp vụ

- **DM-01.** Mỗi sản phẩm thuộc một danh mục. Không dùng tên hiển thị để gộp hai sản phẩm khác mã, màu hoặc nhà sản xuất.
- **DM-02.** Mã lô của nhà sản xuất phải phân biệt được trong cùng sản phẩm. Lô chưa xác minh không thể được dùng như lô đủ điều kiện bán.
- **DM-03.** Dùng Hộp, Viên hoặc Mét vuông theo đơn vị gốc và hệ số hợp lệ. Không gộp quy cách của hai lô. Khi hệ số đã được dùng, tạo phiên bản phù hợp cho lần sau và bảo toàn dữ liệu chứng từ trước đó.
- **DM-04.** Khi nhập danh mục từ Excel, kiểm tra trước các dòng. Việc tạo lô đi kèm cần quyền tạo lô. Không suy ra số dư kho từ danh mục sản phẩm.
- **DM-05.** Ngừng sử dụng sản phẩm hoặc nhà cung cấp vẫn phải giữ liên kết trên phiếu đã phát sinh. Không cho ngừng sản phẩm còn trong yêu cầu khách hàng `CONFIRMED`, `PARTIAL` hoặc đơn mua `OPEN`, `PARTIAL`, vì sản phẩm đã ngừng không xuất hay cất hàng được nữa. Hộp thoại **Ngừng bán** tải `GET /api/products/:id/open-orders`, liệt kê các đơn đang chặn và khóa nút xác nhận. Máy chủ kiểm tra lại khi đổi trạng thái, trả HTTP 409 với mã `PRODUCT_HAS_CONFIRMED_ORDERS` và danh sách đơn. Mở bán lại không bị chặn.

## Tác động tồn kho

Không phát sinh nhập, xuất hoặc chuyển vị trí. Ví dụ, 3 hộp ở lô 4 viên/hộp và 2 hộp ở lô 6 viên/hộp tương ứng 24 viên. Cần giữ hai dòng lô để biết thực tế đang có những hộp nào.

## Đối chiếu với ứng dụng

Các đường dẫn chính trên FE gồm `/products`, `/categories`, `/lots`, `/suppliers`, `/products/import`.

[product.service.js](../../src/modules/products/product.service.js) · [product-import.service.js](../../src/modules/products/product-import.service.js) · [lot.service.js](../../src/modules/lots/lot.service.js) · [suppliers](../../src/modules/suppliers) · [conversions.js](../../src/shared/utils/conversions.js)
