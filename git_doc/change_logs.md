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
