## 2026-12-09 — Kết nối MongoDB khi chạy backend Node

Ưu tiên MONGODB_URI_LOCAL và dùng MONGODB_URI khi chưa cấu hình biến local. Backend dừng khởi động nếu thiếu cấu hình hoặc kết nối thất bại để tránh truy vấn đăng nhập bị treo.

## 22/12/2026

### Tải trang xét duyệt trả hàng khi mạng gián đoạn

NameUi `f6534b71` bổ sung một lần thử sau 1,5 giây nếu tài nguyên của trang chi tiết trả hàng vẫn không tải được sau lần thử đầu. [Khách trả](flows/10-khach-tra.md) và [Trả nhà cung cấp](flows/11-tra-nha-cung-cap.md) ghi cách xử lý khi hết lượt. Không tự gửi lại quyết định duyệt.

Đã tái hiện lỗi bằng cách ngắt hai lượt tải mô-đun trong trình duyệt thử nghiệm. Bản dựng mới mở được cả hai đề nghị BV23-K39 và BV23-N39 sau hai lỗi, dừng sau lỗi thứ ba. Đạt 31 kiểm thử frontend, kiểm tra lint các tệp thay đổi và build. Không có log kỹ thuật của lần lỗi ban đầu để kết luận nguyên nhân chính xác.

### Ổn định kiểm thử giao diện NameUi

Đồng bộ phiên bản jsdom với Jest và cập nhật cả hai lockfile. T6-01a chờ nút tạo yêu cầu mua hàng sau khi thay đổi số lượng, giữ các kiểm tra dữ liệu lưu nháp và đường dẫn điều hướng. Ca này chạy đạt riêng, build và lint đạt. Hai ca T6-01a và T6-01c đều đạt khi chạy lại, thời gian chờ truy vấn bất đồng bộ của Testing Library là 5 giây. Frontend main `aca5888a` chia bộ kiểm thử thành năm phần, giới hạn thời gian từng ca 180 giây và tổng hợp báo cáo coverage bằng Vitest. Đã kiểm tra cục bộ việc tạo blob, đọc lại kết quả và tạo LCOV. CI đang chạy. Sửa thêm T7-02 để chờ liên kết đề nghị khách trả và kiểm tra đúng URL, cùng xử lý tác vụ React còn sót trước khi jsdom kết thúc. Các ca liên quan đã đạt khi chạy riêng trên frontend `cda6f2ea`. Frontend `e205362b` điều chỉnh hai kiểm thử Công việc trong ngày chờ liên kết và cân bằng thời gian bằng mười nhóm chạy song song. Ba ca kiểm thử lịch và quyền truy cập đã chạy đạt riêng. Frontend `fef86cc3` tối ưu cách kiểm tra hàng và ô bảng của báo cáo tồn kho. Toàn bộ 13 ca StockBalancePagination đạt cục bộ trong 102 giây. Backend CI `51009059855` đã đạt.

### Kiểm thử xác nhận yêu cầu bán và dữ liệu mua hàng cũ

T3 kiểm tra đơn đã mở lại được xác nhận trực tiếp, giữ đúng nhu cầu, không khóa ô và nhả lượng khi hủy. Bộ kiểm thử chuyển đổi dùng bản lưu của script đã gỡ khỏi ứng dụng, giới hạn ở database thử nghiệm. Đã chạy `npm run test:coverage` với MongoDB replica set và các cờ CI. Có 729 kiểm thử đạt, 5 kiểm thử vai trò tùy chỉnh được bỏ qua, không có lỗi. Không đổi logic vận hành.

### Tích hợp hai luồng trả hàng với main

Đã kiểm tra trên backend `48004d4` và frontend `07d4f2ff`. Khi bật MongoDB, backend có 724 kiểm thử đạt, 5 lỗi và 5 bỏ qua. Bản main sạch có cùng 5 lỗi ở nhóm chuyển đổi dữ liệu mua hàng cũ và T3 về trạng thái xác nhận bán hàng. Frontend có 369 kiểm thử đạt, 1 lỗi và 11 bỏ qua. T6-01a về nút tạo yêu cầu mua hàng cũng lỗi trên main sạch. Build và lint giao diện đạt.

### Sửa đề nghị và gửi duyệt lại

[Trang thực hành](https://wmsd-returns-demo.kh-ng-gian-l-8977.chatgpt.site) có 8 video quay mới và 7 video ngoại lệ từ 21/12. Đã kiểm tra phát, chuyển mốc và bố cục 390 px trên cả 15 video. Trên dữ liệu mẫu, người lập ở cả hai luồng sửa được bản nháp và gửi lại sau khi chủ cửa hàng yêu cầu sửa. Người lập được sửa đơn chờ duyệt và đơn đã duyệt trước khi kho xử lý. Đã thay hai video sau duyệt bằng thao tác sửa và gửi lại. Thử với MongoDB và Chrome trên dữ liệu mẫu, bao gồm người khác cùng vai trò, vượt hạn mức, từ chối, yêu cầu sửa, gửi trùng và thao tác đồng thời với kho. Mỗi lần tranh chấp chỉ một thao tác thành công, thao tác còn lại nhận 409. Build và lint giao diện đạt. 85 kiểm thử giao diện liên quan và 429 kiểm thử backend đạt, 5 bỏ qua. Trang video độc lập với triển khai ứng dụng kho.

## 21/12/2026

### Gộp dòng xuất bán và xuất trả trực tiếp

- Khách trả hàng hỗ trợ tìm tên hoặc điện thoại. Khi chọn yêu cầu hoặc mở từ phiếu, các dòng tương thích khác vị trí được gộp để chọn và phân bổ về dòng gốc khi lưu.
- Xuất trả tồn kho trừ tồn ngay tại ô đã chọn. Hai luồng dùng thanh trạng thái chung trên đề nghị và phiếu kho. Vẫn xử lý phiếu cũ đã lấy hoặc tập kết.
- Kiểm tra trên bản sao cục bộ bằng Chrome và MongoDB. Đã gửi 19 hộp trên 29 hộp bán ra, phân bổ 6 và 13. Xuất trả giảm từ 24 xuống 20 viên, thử lại không trừ lặp và vượt hạn mức bị chặn. Backend đạt 419 kiểm thử, bỏ qua 5. Giao diện đạt 84 kiểm thử trả hàng, nhập và xuất kho. Lint và build giao diện đạt. Chưa triển khai lên máy chủ hoặc quay lại video.

### Tích hợp bộ chọn đơn vị trả hàng với main

Đã giữ các thay đổi phân quyền mới trên main và kiểm tra lại hai luồng trả hàng. Cả 49 kiểm thử giao diện trả hàng đều đạt với thời gian chờ mặc định. Bản dựng, TypeScript và ESLint đều đạt. Máy chủ đạt 418 kiểm thử, bỏ qua 5.

Toàn bộ kiểm thử giao diện với giới hạn 180 giây mỗi ca có 365 ca đạt, 11 ca bỏ qua và 1 ca lỗi. Ca T6-01a trong `CustomerRequestReplenishment.test.tsx` không tìm thấy nút tạo yêu cầu mua sau khi sửa số lượng. Lỗi cũng xảy ra trên main trước khi tích hợp và khi chạy riêng. Không sửa luồng bán hàng trong lần này.

### Đối chiếu vai trò trên sơ đồ trả hàng

Đã sửa hai nhãn trên sơ đồ trả nhà cung cấp trong draw.io và thay hình ở trang 13 của bản Canva hiện tại. Kế toán lập đề nghị, chủ cửa hàng duyệt và nhân viên kho thực hiện xuất trả. Sơ đồ khách trả và trang 12 đã đúng vai trò. Đã kiểm tra lại các nhãn sau khi lưu. Không đổi quy trình hoặc quyền trong ứng dụng.

### Video ôn tập hai luồng trả hàng

Quay lại 14 video giao diện với dữ liệu mô phỏng và cập nhật [trang ôn tập công khai](https://wmsd-returns-study.acutefjord128.chatgpt.site/). Mỗi video có mốc thao tác, vai trò và câu hỏi ôn tập. Các ngoại lệ kiểm tra qua API được ghi riêng. Video không có âm thanh.

Kiểm tra phát và tua cả 14 video trên Chrome với màn hình mô phỏng điện thoại. Trang tải trọn từng video được chọn để tua đúng mốc kể cả khi máy chủ không hỗ trợ tải từng đoạn. Chưa thử trên thiết bị iOS thật.

### Kiểm tra trước buổi bảo vệ và thống nhất cách nhập số lượng trả hàng

Hai luồng dùng ô số lượng và danh sách đơn vị như đơn mua. Khi cần phân biệt hộp nguyên và viên lẻ, có thể thêm phần thứ hai trên cùng dòng. Đã sửa lỗi ô nhập bị thu hẹp, mất đơn vị đang chọn và hiện mã dữ liệu thay cho lô, vị trí khi chuyển giữa giao diện máy tính và điện thoại.

Đã chạy trên Chrome với dữ liệu mẫu riêng ở 390, 1280 và 1440 px, từ đề nghị và màn hình lập phiếu chung. Đã kiểm tra nháp, lịch, phân quyền, sửa và từ chối, hạn mức, nhận nhiều đợt, chốt thiếu, đảo và sửa lần nhận, hủy sau lấy hoặc tập kết, xuất thiếu, ảnh đính kèm và gửi đồng thời. Hai lần gửi cùng khóa chỉ ghi kho một lần. Hủy sau tập kết khôi phục lượng khả dụng tại ô nguồn.

Đạt 310 kiểm thử giao diện, bỏ qua 11, với giới hạn 180 giây mỗi ca. Đạt 366 kiểm thử đơn vị máy chủ, bỏ qua 5, và 14 kiểm thử bổ sung về trả hàng. Đã kiểm tra bản dựng, kiểu và ESLint. Chưa kiểm tra dịch vụ lưu ảnh từ xa hoặc môi trường triển khai.

### Thông báo kiểm kho

Chủ cửa hàng thấy người kích hoạt phiếu và phân biệt được lần gửi kết quả đầu tiên với lần gửi lại. Thông báo cho thủ kho giữ số dòng và lý do tại thời điểm yêu cầu đếm lại, kể cả khi phiếu đã chuyển trạng thái.

### Phân quyền lập, duyệt và xử lý kho cho hai luồng trả hàng

Chỉ nhân viên bán hàng lập đề nghị khách trả, chỉ kế toán lập đề nghị trả nhà cung cấp. Chủ cửa hàng duyệt, từ chối, yêu cầu sửa và xem lịch sử. Chỉ nhân viên kho kiểm tra, nhập, cất, lập phiếu xuất, lấy hàng, đóng gói và xuất trả. Lệnh cất hàng khách trả kiểm tra quyền cả khi giữ hoặc bỏ giữ chỗ. Quyền cất hàng mua và nhập khác giữ nguyên.

Phiếu xuất trả chỉ còn một nút **Lịch sử**. Trước khi lấy hàng, người xem phiếu nháp thấy sản phẩm và số lượng đã duyệt. Không chuyển người lập các bản nháp cũ. Bản nháp do chủ cửa hàng lập trước đây không thể sửa hoặc gửi lại theo quyền mới.

Đã kiểm tra trên Chrome với dữ liệu mẫu cục bộ, gồm chủ cửa hàng duyệt và xem lịch sử, nhân viên kho lập phiếu từ màn hình chung, truy cập trực tiếp lệnh cất hàng và phiếu xuất trả. API trả HTTP 403 cho các thao tác kho đã thử bằng tài khoản bán hàng, kế toán và chủ cửa hàng. Đạt 96 kiểm thử giao diện liên quan và 366 kiểm thử đơn vị máy chủ, bỏ qua 5 ca máy chủ. Bản dựng, kiểm tra kiểu và ESLint trên các tệp giao diện đã sửa đều đạt. Chưa triển khai lên môi trường dùng chung.

### Kiểm tra lập phiếu trả hàng từ màn hình kho và lịch

Nhân viên kho có thể chọn đề nghị đã duyệt ngay trên màn hình tạo phiếu nhập hoặc xuất. Phiếu nhập khách trả tiếp tục được từ bản nháp. Phiếu xuất trả nhà cung cấp mở thẳng bước lấy hàng sau khi tạo. Cả hai luồng vẫn lập phiếu được từ đề nghị gốc. Đã sửa lỗi tràn bảng trên màn hình nhỏ, mất tên nhà cung cấp và hiển thị sai số hộp, viên lẻ khi đổi kích thước cửa sổ.

Đã kiểm tra trên Chrome ở chiều rộng 390, 1280 và 1440 px với API và dữ liệu mẫu cục bộ. Đã nhập và cất hàng, lấy hàng, đóng gói và xuất kho từ cả hai điểm vào. Đã kiểm tra liên kết từ lịch, yêu cầu sửa, gửi lại với ngày mới, từ chối và bộ lọc việc đã xong. Bản dựng, kiểm tra kiểu, ESLint trên các tệp liên quan và 95 kiểm thử giao diện đều đạt. Bộ kiểm thử đơn vị máy chủ đạt 362, bỏ qua 5.

Khi chạy toàn bộ kiểm thử giao diện, 306 ca đạt, 11 ca bỏ qua và 3 ca bán hàng, mua hàng vượt giới hạn 15 giây. Cả 3 ca đều đạt khi chạy lại với giới hạn 125 giây. Không thay đổi cấu hình kiểm thử chung.

Đợt kiểm tra này phát hiện chủ cửa hàng kế thừa quyền thao tác kho từ đề nghị đã duyệt. Đã xử lý trong mục phân quyền ở trên.

### Bộ video thực hành hai luồng trả hàng

Quay lại 8 clip trên ứng dụng với dữ liệu mẫu cục bộ. Trang `index.html` và `tra-code.html` chỉ còn khách trả hàng và trả nhà cung cấp. Cập nhật lời trình bày, vai trò, dữ liệu nhập, câu hỏi và liên kết mã nguồn theo hai luồng.

Đã kiểm tra phát và tua tới 90 mốc trong 8 clip trên Chrome, 2 trang thuyết trình, 19 thẻ câu hỏi và 82 liên kết mã nguồn trên máy quay. Video không có âm thanh, lời gợi ý nằm dưới trình phát. Mỗi clip dùng bản sao dữ liệu riêng. Đường dẫn VS Code phụ thuộc máy cục bộ.

Đã xuất bản bản riêng tư **WMSD · Customer & Supplier Returns** trên Sites, giữ nguyên trang cũ. Đã đối chiếu 8 video và 2 tệp HTML với bản kiểm thử cục bộ. Sites xác nhận triển khai thành công. Các kiểm tra phát video thực hiện trên bản cục bộ.

## 20/12/2026

### Tách ảnh thu nhỏ và ảnh gốc khi trả hàng

Cả hai luồng dùng API riêng cho ảnh thu nhỏ. Chỉ khi người dùng bấm phóng to, trình duyệt mới yêu cầu ảnh gốc. Thử lại ảnh nhỏ không tải ảnh gốc. Máy chủ cục bộ đọc ảnh để thu nhỏ, còn với Cloudinary máy chủ yêu cầu bản JPEG đã thu nhỏ.

Đạt 369 kiểm thử máy chủ, bỏ qua 5. Đạt 70 kiểm thử giao diện, TypeScript và ESLint. Đã kiểm tra hai đề nghị trên trình duyệt với API mô phỏng và ảnh thu nhỏ tạo từ kho cục bộ. Ảnh mẫu 2840 × 3157 px có bản thu nhỏ 115 × 128 px. Chưa kiểm tra trực tiếp trên Cloudinary.

### Ảnh thu nhỏ trên đề nghị và phiếu kiểm trả hàng

Hai luồng trả hàng hiển thị ảnh thu nhỏ thay cho tên tệp. Bấm ảnh để phóng to hoặc thử tải lại từng ảnh khi gặp lỗi. PDF giữ cách tải cũ. Giao diện dùng ảnh gốc qua API hiện có nên trang nhiều ảnh có thể tốn thêm băng thông.

Đạt 70 kiểm thử giao diện liên quan, TypeScript và ESLint. Đã kiểm tra hai màn đề nghị trên trình duyệt với ảnh mẫu, gồm nhiều ảnh và quyền chỉ xem. Chưa thử kho lưu trữ thật.

### Xem ảnh đính kèm trong hai luồng trả hàng

Bấm tên ảnh trên đề nghị hoặc phiếu kiểm để xem ngay trong hộp thoại. Phiếu kiểm chỉ hiện ảnh của đợt kiểm đó. Giữ nguyên quyền xem, API cấp đường dẫn và cách tải PDF.

Đạt 70 kiểm thử giao diện liên quan, TypeScript và ESLint. Đã mở và đóng ảnh trong trình duyệt ở cả hai luồng bằng dữ liệu mẫu, gồm ảnh dạng dữ liệu nội tuyến và ảnh từ máy chủ cục bộ trả về dưới dạng tệp đính kèm. Chưa thử với kho lưu trữ thật.

### Đính kèm ảnh trên đề nghị trả hàng

Bỏ thẻ lịch sử và chứng cứ ở hai màn chi tiết đề nghị. Giữ nút **Lịch sử** ở đầu trang, đưa **Đính kèm ảnh (tùy chọn)** và các tệp đã lưu lên trên dãy thẻ. Giao diện trả hàng nhận ảnh JPEG, PNG tối đa 5 MB. Bảng thỏa thuận nhà cung cấp nằm trong **Chứng từ liên quan**. Giữ nguyên API, quyền và dữ liệu cũ.

Đạt 68 kiểm thử giao diện liên quan, TypeScript và ESLint. Kiểm tra hai luồng trên trình duyệt bằng dữ liệu mẫu với quyền tải lên và chỉ xem. Đã thử gửi ảnh qua API mô phỏng, chưa thử với kho lưu trữ thật.

### Lịch sử thao tác trả hàng

Thêm nút **Lịch sử** như màn Chuyển vị trí cho hai luồng trả hàng. Màn kiểm hàng dùng nhật ký đề nghị. Phiếu nhập khách trả và phiếu xuất trả nhà cung cấp lọc riêng theo từng phiếu. Nhật ký ghi người thao tác, vai trò, thời điểm, quyết định và lý do. Chỉ hiển thị dữ liệu trước và sau đã lưu.

Đạt 368 kiểm thử máy chủ, bỏ qua 5. Đạt 66 kiểm thử giao diện liên quan, TypeScript và ESLint trên các tệp thay đổi. Đã thử mở, đối chiếu và đóng hộp thoại trên trình duyệt với dữ liệu mẫu. Chưa kiểm thử HTTP với MongoDB replica set. Không bổ sung hồi tố dữ liệu cũ.

### Xét duyệt đề nghị khách trả và trả nhà cung cấp

Chủ cửa hàng khác người lập có thể duyệt, từ chối hoặc yêu cầu sửa. Từ chối kết thúc đề nghị. Yêu cầu sửa đưa về nháp để người lập sửa, hủy hoặc gửi lại. Cả hai thao tác cần lý do và giải phóng phần đang giữ. Đã cập nhật quyền, bộ lọc, thông báo, sơ đồ Draw.io và trang 22–23 trên Canva.

Kiểm thử máy chủ đạt 365, bỏ qua 5. Đạt 59 kiểm thử giao diện liên quan, TypeScript, ESLint các tệp thay đổi và kiểm tra tài liệu. Đã thử chuyển dữ liệu hai lần trên MongoDB cục bộ tách biệt và đối chiếu phân quyền đọc nháp, bộ lọc đã xử lý. Chưa chạy kiểm thử HTTP với replica set hoặc kiểm tra giao diện ứng dụng trên trình duyệt. Chưa triển khai hay chuyển dữ liệu vận hành. Xem [hướng dẫn chuyển dữ liệu](MODEL_MAP.md) trước khi nâng cấp.

## 19/12/2026

### Phân quyền lập đề nghị trả nhà cung cấp

Kế toán và chủ cửa hàng dùng chung màn lập đề nghị trả tồn kho theo sản phẩm. Nhân viên kho không còn quyền lập hoặc sửa đề nghị, vẫn chọn sản phẩm, lô và ô khi xuất trả. Giữ quy tắc người lập không được tự duyệt. Danh sách chọn hiển thị tên dài trên nhiều dòng. Tra cứu tồn khả dụng theo nhóm thay cho truy vấn từng dòng.

Đã kiểm tra Chrome với ba vai trò trên bản sao cục bộ, quyền mở URL trực tiếp, HTTP 403 khi kho lập hoặc sửa, giá tham chiếu và lượng khả dụng tại ba ô của một lô. Đạt 47 kiểm thử máy chủ, 51 kiểm thử giao diện và định tuyến, TypeScript và ESLint các tệp giao diện thay đổi. Chưa triển khai hoặc ghi chứng từ trên hệ thống vận hành. Bản nháp do kho lập trước đây không tự chuyển sang người lập khác.

### Lịch giao nhận và nhắc hẹn trả hàng

Dùng chung lịch tháng cho yêu cầu khách hàng, phiếu xuất bán, đơn mua, khách trả và trả NCC theo quyền. Thêm ngày bàn giao tùy chọn cho đơn trả tồn kho của Kế toán. Cả hai danh sách trả hàng có bộ lọc ngày hẹn và liên kết mở các đề nghị quá hẹn hoặc đến hạn từ hôm nay đến hết 7 ngày tới. Đặt trạng thái ở góc phải đầu trang, dùng hai bước liền nhau cho trình tự chính. Giữ nguyên phê duyệt và quy tắc tồn kho.

Đã kiểm tra Chrome trên dữ liệu thử riêng ở 320, 390, 768, 1280 và 1440 px. Đã lập, lưu sửa, xóa ngày, gửi duyệt, mở từ lịch, duyệt và đối chiếu thao tác kho của hai loại đề nghị. Đã thử quyền truy cập, lọc ngày, chuyển tháng bằng bàn phím và tải lại khi một nguồn lỗi. Đạt 172 kiểm thử giao diện, 91 kiểm thử máy chủ chọn lọc, TypeScript, ESLint tệp giao diện thay đổi, build và kiểm tra tài liệu. Mỗi nhóm trên lịch giới hạn 100 chứng từ với cảnh báo. Nhắc hẹn trong ứng dụng. Chưa thử trên điện thoại thật, dữ liệu vận hành hoặc ghi sổ kho trong đợt này.

### Rút gọn trạng thái đề nghị khách trả

Đặt hai bước liền nhau ở bên phải tiêu đề khi tạo, sửa và xem đề nghị. Giữ nguyên thành phần tiến trình dùng chung của bán hàng và bổ sung hàng. Không đổi nghiệp vụ.

Đã kiểm tra vị trí, bước hiện tại và khả năng nhìn thấy cả hai nhãn trong 25 trường hợp Chrome với dữ liệu giả lập từ 320 đến 1440 px. Đạt 32 kiểm thử giao diện, TypeScript và ESLint các tệp sửa. Chưa thử trên thiết bị thật hoặc dữ liệu trực tiếp.

### Hiển thị đủ tiến trình đề nghị khách trả

Chuyển thanh trạng thái từ cột thông tin lên dưới tiêu đề khi tạo, sửa và xem đề nghị. Thanh hiển thị đủ bốn bước, xuống hai hàng khi thiếu chỗ và không tự cuộn. Giữ nguyên các màn hình khác và nghiệp vụ kho.

Đã kiểm tra 25 trường hợp trên Chrome với dữ liệu giả lập ở 320, 390, 768, 1280 và 1440 px. Cả 32 kiểm thử giao diện trả hàng, TypeScript và ESLint các tệp sửa đều đạt. Chưa kiểm tra thiết bị thật hoặc giao dịch trực tiếp.

### Đồng bộ giao diện trả hàng với bán, mua và kho

Hai luồng trả dùng chung bố cục danh sách và biểu mẫu với yêu cầu khách hàng và đơn mua. Khách trả giữ sản phẩm trên màn hình khi xem lịch sử, dùng thanh tiến trình tự cuộn đến bước hiện tại và đặt thao tác ở cột thông tin. Phiếu nhập dùng chung khung nhận hàng, bỏ nút quay lại trùng lặp. Phiếu xuất trả dùng thanh thao tác và hộp thoại xuất bán, giữ riêng bước chọn lô rồi chọn vị trí. Không đổi API, phân quyền hoặc quy tắc ghi sổ.

Đã đối chiếu 67 cặp màn hình, trạng thái và trang tra cứu liên quan trên Chrome ở 1440 và 390 px bằng dữ liệu cục bộ. Đạt 167 kiểm thử giao diện trong 15 tệp, build và ESLint các tệp thay đổi. Đã kiểm tra nút quay lại, thứ tự thao tác và khả năng nhìn thấy bước hiện tại. Chưa thử trên điện thoại thật hoặc ghi sổ lại toàn bộ hai luồng.

### Bố cục danh sách và chứng từ kho

Hai luồng trả hàng dùng chung thẻ danh sách với đơn mua, khung nhập hàng với nhập mua, bảng tổng phiếu nhập, đầu trang và bảng lấy hàng với xuất bán. Phiếu xuất trả hiển thị lượng đã duyệt và vẫn chọn lô trước khi chọn ô. Đổi nhãn nguồn bán sang “Yêu cầu khách hàng”. Không đổi API hoặc quy tắc tồn kho.

Đã kiểm tra 80 màn hình và trạng thái gồm cả màn hình đối chiếu trên Chrome ở 1440 và 390 px với dữ liệu cục bộ. Kiểm tra quay lại danh sách có lọc ở trang 2 dùng phân trang giả lập. Đạt 166 kiểm thử giao diện chọn lọc, build và ESLint tệp thay đổi. Chưa kiểm tra thiết bị thật hoặc ghi sổ lại toàn bộ luồng trong lần rà soát này.

## 18/12/2026

Đồng bộ biểu mẫu tạo, sửa và duyệt đề nghị trả với đơn bán, đơn mua và phiếu kho. Danh sách rút gọn khách trả có tên khách. Danh sách trả NCC lấy tên theo nhóm nhà cung cấp trong trang. Điều chỉnh thao tác nhận hàng, cất hàng khách trả, lấy hàng, kiểm hàng, xác minh thỏa thuận và ghi biên nhận. Màn hình hẹp dùng thẻ cho các dòng thao tác. Lịch sử lập, hủy và ghi sổ phiếu xuất trả hiển thị tiếng Việt.

Đã đối chiếu bằng Chrome với dữ liệu cục bộ ở 1440 và 390 px. Kiểm tra trực quan gồm tạo, sửa, duyệt, trả lại để sửa, nhận một phần, chốt thiếu, phiếu nhập và cất hàng, phiếu xuất, hủy, lịch sử và luồng theo thỏa thuận. Đã kiểm tra chọn lô rồi chọn ô và xem hộp thoại xác nhận. 150 test giao diện và 51 test máy chủ chọn lọc đạt, build và ESLint tệp thay đổi đạt. Chưa chạy trên điện thoại thật hoặc dữ liệu vận hành. Các hộp thoại chỉ được kiểm tra đến trước bước xác nhận cuối trong trình duyệt.

Đề nghị trả tồn kho có nút tạo hoặc mở phiếu xuất trên thanh thao tác. Kho chọn lô rồi chọn vị trí theo lô, đối chiếu số lượng và hủy phiếu trước khi xuất nếu cần. Sau khi tập kết, hủy phiếu hoàn hàng về ô nguồn và giữ nguyên phê duyệt. Chặn đường hủy nháp chung để tránh bỏ sót giữ tồn. Căn chỉnh nút trên màn hình chi tiết khách trả và trả NCC ở màn hình nhỏ.

Kiểm tra trên MongoDB cục bộ với dữ liệu thử gồm tra lô và ô, lấy lại sau hủy, hoàn hàng, hoàn tác giao dịch khi ô thiếu chỗ và chặn hủy sau xuất. Backend đạt 315 test đơn vị, bỏ qua 5. Frontend đạt 98 test chọn lọc, TypeScript, ESLint các tệp thay đổi và build Vite. Chưa chạy trên Atlas hoặc kiểm tra trực quan trên thiết bị. Khi nhiều NCC nhập cùng lô đã trộn, không xác định được phiếu nhập của từng viên.

## 17/12/2026

Truy xuất nguồn gốc lô hỗ trợ tìm và lọc trên máy chủ ở cả năm tab. Giao diện hiển thị tên tiếng Việt, không đếm đơn bán ẩn trong danh sách chứng từ và nhận diện giữ chỗ theo dòng phiếu xuất khi đơn bán chưa có lô. Đã kiểm tra trên Atlas demo với hai lô, phạm vi Kế toán, phân trang và lọc theo ngày Việt Nam. Build đạt, 36 test backend và 26 test frontend đạt, 11 test frontend bỏ qua. Mã chưa có bản dịch hiển thị “Khác”.

Thực nhận của phiếu khách trả dùng hai ô hộp nguyên và viên lẻ. Khi mở nháp, gộp cặp nguyên và lẻ liền nhau cùng dòng nguồn, chất lượng và ghi chú. Build và 33 test giao diện đạt. Đã chạy trọn luồng trên Atlas demo với hai mặt hàng từ đề nghị, duyệt, lưu và mở nháp đến ghi sổ và cất đủ 12 viên. Tập kết về 0. Phiếu nhập, chứng từ liên quan và tồn kệ giữ đúng 1 hộp nguyên và 4 viên lẻ ở dòng đầu. Lượt đầu phát hiện Còn theo đề nghị hiện 8 Viên, Cất hàng hiện 2 Hộp.

Đã sửa Còn theo đề nghị và tiến độ chi tiết theo bao bì của dòng khách trả. Cất hàng đọc thêm phiếu nhập riêng cho khách trả. Chạy lại trên Atlas với ĐTK-MN1312-261217-000004, mở lại nháp, ghi sổ PNKT-MN1312-261217-000003 và cất đủ theo LCV-MN1312-261217-000003. Cùng lô hiện 1 Hộp + 4 Viên đến ô A01-01. Tập kết về 0. Build và 109 test giao diện đạt, gồm mua và nhập. Đã cập nhật video trong index.html. Lượt này chỉ cất đủ.

SL cất khách trả dùng hai ô Hộp và Viên. Máy chủ kiểm tra riêng phần nguyên hộp và hàng lẻ, lưu quy cách từng lần chuyển và hiển thị trong lịch sử. Giữ bộ chọn đơn vị cho nhập mua. Hai lượt thử trên Atlas với ĐTK-MN1312-261217-000005 và 000006 đều chuyển 1 hộp và 2 viên, mở lại lệnh rồi chuyển nốt 2 viên lẻ. Mặt hàng thứ hai cất đủ 1 hộp ngay lần đầu. TK-01 về 0, lệnh CONFIRMED. Video trong index.html dùng đơn 000006. Typecheck, build, 112 test giao diện và 91 test máy chủ đạt. Chưa chạy lại mua nhập trên Atlas.

Bỏ giá bán, thành tiền và tổng tiền hoàn trả dự kiến trên form và chi tiết khách trả. Không đổi đơn bán hay dữ liệu giá. Build và 11 test giao diện trả hàng đạt, gồm đơn cũ có giá. Kiểm tra trên Chrome với Atlas QA ở hai độ rộng màn hình, chọn 1 hộp và 4 viên khi lập đơn và xem đơn đã hoàn tất. Không gửi đơn mới hoặc lưu sửa đổi.

Trả NCC loại chuyển hàng ra tập kết khỏi lượng đã xuất theo dòng và lô. Trên Atlas QA, hai lượt xuất 2 viên từ 40 cho hạn mức 36 thay vì 32. Xuất thêm 2 còn 34. Gửi lại cùng lệnh không trừ lần hai, lấy vượt lượng duyệt và xuất lại bằng lệnh mới bị chặn. Không sửa giao dịch cũ. Chưa kiểm thử mọi chuỗi đảo phiếu lịch sử.

## 15/12/2026

Chốt phiếu kiểm kê khớp sổ giữ nguyên lượng hàng lỗi và cho phép kho đề xuất xử lý sau khi mở khóa. Đổi phẩm cấp ưu tiên phần có sẵn đúng số lượng. Trên Atlas QA, phiếu kiểm đủ 12 viên có 4 viên bị giữ đã chốt thành công. Hai lần đổi phẩm cấp, mỗi lần 2 viên, để lại 8 viên tốt và 4 viên hỏng. Dòng lệch có hàng bị giữ vẫn không được tự động điều chỉnh. Chứng cứ của ứng dụng thử nghiệm lưu cục bộ.
