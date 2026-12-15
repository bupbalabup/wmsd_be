# WMSD · Hướng dẫn agent backend

## Quy trình chung

1. Đọc [README](README.md) và tài liệu của luồng đang sửa. Đối chiếu đúng màn hình, API, quyền, trạng thái và test liên quan. Phân biệt yêu cầu đã duyệt, hành vi đang chạy và đề xuất.
2. Kiểm tra nhánh, trạng thái và diff. Trước khi sửa code, đồng bộ main bằng `git pull --ff-only origin main` nếu an toàn. Với thay đổi chỉ có tài liệu, có thể làm trên bản hiện tại. Giữ nguyên thay đổi của người khác. Nếu phát sinh xung đột, báo đúng tệp và tiếp tục phần độc lập.
3. Khi thay đổi nghiệp vụ, cập nhật trực tiếp mục mô tả hiện hành trong cùng lượt. Dùng tiếng Việt rõ ràng, giữ nguyên tên hàm, trạng thái và mã UC. Không tạo nhật ký thay đổi, bản sao theo ngày hay yêu cầu cập nhật chúng. Lịch sử sửa mã đã có Git.
4. Chỉ sửa báo cáo, WBS, sơ đồ, dữ liệu từ xa, commit hoặc push khi người dùng yêu cầu đúng phạm vi. Không đưa khóa, tệp môi trường hay dữ liệu thật vào tài liệu.
5. Nêu phần đã thay đổi, kiểm tra đã chạy, điều chưa xác minh và ảnh hưởng dữ liệu. Không ghi một ca là đạt nếu chưa chạy.

## Quy ước nghiệp vụ chung

- Khi mô tả nghiệp vụ, mở sơ đồ Main Flow tương ứng trong Report 1, phần IV. Giữ số bước, vai trò, điều kiện rẽ nhánh, vòng lặp và điểm kết thúc. Đối chiếu với bảng mô tả, FE và BE. Ghi rõ chỗ khác nhau. Tách chức năng hỗ trợ và quy tắc chi tiết khỏi luồng chính. Không tự gán số bước hoặc coi một màn hình là một nghiệp vụ độc lập.
- WMSD có năm vai trò cố định. Chỉ một kho hoạt động tại một thời điểm. Mỗi tài khoản có tối đa một kho được gán. Phân biệt quyền thao tác, phạm vi kho và quyền trên từng chứng từ.
- Dùng Warehouse Staff cho nhân viên kho. Phân biệt sở hữu hàng, người tạo và người thực hiện. Không thêm bước giao người đếm hoặc bàn giao lệnh chung. Không đưa điều chuyển liên kho vào BF03.
- Không đổi lượng đã ghi sổ bằng cách sửa đè. Giữ liên kết nguồn, lô, quy cách, đơn vị gốc, lịch sử, người thực hiện và phiên bản. Dùng nghiệp vụ hủy, đảo hoặc điều chỉnh phù hợp.
- Với nhập mua, khách trả và nhập khác, hệ thống đưa hàng tốt vào `STAGING` mặc định của kho. Không yêu cầu chọn ô nhận trên phiếu. Sau khi ghi sổ, hiển thị **Cất hàng** cho nguồn đủ điều kiện. Không yêu cầu tính trước tổng chỗ trống của kho khi nhập.
- Khi cất hoặc chuyển vị trí, kiểm tra kích thước, thể tích và tải trọng theo chế độ. Không cho vượt thể tích. Xác nhận trên bảng theo lượng thực hiện và giữ phần còn lại cho lượt sau.

## Kiểm thử

- Chỉ tạo file test mới khi người dùng yêu cầu rõ. Ưu tiên sửa ca hiện có. Chạy luồng thành công trước, sau đó quyền, điều kiện biên, lỗi và thử lại. Với BF03, đi từ nhập mua qua cất hàng đến chuyển vị trí trong cùng kho.
- Report 5.1 kiểm tra trực tiếp một hàm BE có tên, chuẩn bị đầu vào, cô lập phụ thuộc và xác minh kết quả, lỗi hoặc tác động. Ghi tên module và hàm. Kiểm tra component FE được theo dõi riêng.
- Report 5.2 kiểm tra luồng liên kết nhiều module hoặc dịch vụ với lưu trữ. Nêu người thực hiện, trạng thái ban đầu, thứ tự thao tác, thay đổi đã lưu và kết quả cuối.
- Report 5.3 FR đi qua ứng dụng thật với DB riêng, từ điểm vào công khai đến kết quả người dùng thấy. Ghi rõ UI hay HTTP. Ca mô tả thao tác giao diện cần bằng chứng UI.
- Mỗi ca được tính một lần ở đúng cấp. Không tính hàm thiết lập hay nhóm test. Chạy các kiểm tra liên quan, mở rộng khi thay đổi phần dùng chung. Không tự ý chạy kiểm thử trên dữ liệu đang vận hành.

## Thao tác trong BE

- Đọc [sổ tay nghiệp vụ](git_doc/README.md), [quy tắc chung](git_doc/PROJECT_GUIDE.md) và [bảng dữ liệu](git_doc/MODEL_MAP.md). Xác minh contract FE nếu đổi payload, quyền hoặc phản hồi. Với máy có cả hai repo, tìm thư mục NameUi trong nhánh FE của workspace.
- Giữ cấu trúc ESM. Route kiểm tra đầu vào, controller tiếp nhận yêu cầu và service kiểm tra quyền cùng trạng thái trong giao dịch. Kiểm tra quyền hiệu lực bằng ROLE_PERMISSIONS và giới hạn riêng tại service.
- Mỗi model và schema nhúng có tệp riêng. Không tái tạo kho model cũ. Kiểm tra [quy tắc mã chứng từ](src/shared/utils/document-number.js), liên kết theo dòng, khả năng đọc dữ liệu trước đó và giao dịch đồng thời. Đổi cấu trúc dữ liệu ngoài phạm vi cần được duyệt trước.
- Dùng mã chứng từ làm `_id` bất biến, sinh trong giao dịch. Tham chiếu qua `DocumentIdentity` để đọc được cả `ObjectId` cũ. Danh mục và dòng nhúng dùng `ObjectId`. Không tạo lại `document_sequences`. Khi bổ sung loại chứng từ, đồng bộ bộ sinh mã, schema, kiểm tra đầu vào, bảng dữ liệu và kiểm tra cấp mã đồng thời.
- Cập nhật [chương nghiệp vụ](git_doc/README.md) và [bảng UC](git_doc/USE_CASES.md) khi đổi luồng. Khi đổi model, kiểm tra đăng ký, liên kết, chỉ mục và bảng dữ liệu. Chạy `npm run docs:check` và test liên quan.
- Giữ AGENTS.md, CLAUDE.md và GEMINI.md trong BE giống hệt nhau. Cả hai repo dùng cùng nội dung cho các mục chung và có chỉ dẫn kỹ thuật riêng.
