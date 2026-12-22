# Quy tắc chung của WMSD

[Sổ tay nghiệp vụ](README.md) · [Bảng UC](USE_CASES.md) · [Mô hình dữ liệu](MODEL_MAP.md)

## Lịch sử chứng từ

Tại chi tiết đơn hoặc phiếu, người có quyền xem bấm **Lịch sử** để xem các thao tác mới nhất trước. Quyền đọc, giới hạn kho, quyền xem bản nháp và điều kiện người lập giữ nguyên như khi mở chi tiết. Chủ cửa hàng có thể mở hồ sơ người thao tác.

Các [tuyến đọc lịch sử](../src/modules/document-activity/activity.routes.js) nhận `GET /<loại chứng từ>/:id/activity`. Máy chủ xác định chứng từ và kiểm tra quyền trước khi đọc nhật ký theo đúng loại và mã. [Dịch vụ lịch sử](../src/modules/document-activity/activity.service.js) chỉ trả về các trường phục vụ hiển thị. Các mốc tạo, ghi sổ, hủy có thể lấy từ chứng từ khi thiếu sự kiện tương ứng. Chỉ hiển thị thay đổi đã ghi nhận. Lịch sử chi tiết của lệnh chuyển vị trí, cất hàng và yêu cầu khách hàng vẫn dùng các API riêng.

## Trách nhiệm

| Vai trò | Việc chính | Giới hạn cần nhớ |
|---|---|---|
| Store Owner | Chính sách, danh mục, tồn đầu kỳ, duyệt chứng từ và chốt kiểm kê | Duyệt riêng từng [bản sửa yêu cầu khách hàng](flows/09-ban-hang.md) và [đề nghị bổ sung](flows/04-mua-hang.md). Không đếm thay nhân viên, không tự duyệt dòng mình đếm. Không thay Warehouse Staff ghi sổ OTHER. |
| Warehouse Staff | Nhập, cất, chuyển, xuất, kiểm đếm và xử lý hàng | Kiểm tra kho, trạng thái và quyền của từng hành động. Không lập phiếu xuất bán (Sales Staff lập từ yêu cầu khách hàng); lập phiếu xuất khác và phiếu xuất trả từ đơn trả nhà cung cấp đã duyệt. |
| Sales Staff | Đề nghị bổ sung, yêu cầu khách hàng, lập phiếu xuất liên kết (chọn ngày giao, lưu nháp rồi phát hành) và đề nghị khách trả | Chỉ xem và xử lý yêu cầu khách hàng cùng phiếu xuất liên kết trong kho được gán, kể cả bản nháp do đồng nghiệp cùng kho lập. Đề nghị bổ sung chưa gửi chỉ người lập thấy. Chỉ người lập sửa và gửi lại đề nghị trả hàng khi chủ cửa hàng yêu cầu sửa. Không tự ghi sổ xuất. |
| Accountant | Đơn mua, nhà cung cấp, đề nghị trả nhà cung cấp và xác minh tham chiếu | Không trực tiếp điều chỉnh số đếm. |
| Administrator | Tài khoản, gán vai trò, phạm vi kho và theo dõi kỹ thuật | Quyền quản trị không cấp quyền nghiệp vụ kho. |

Mỗi tài khoản mang đúng một vai trò. [Danh mục quyền](../src/config/permissions.js) liệt kê các vai trò được cấp từng quyền. Store Owner không kế thừa quyền của vai trò khác. Quyền xem chung, lập đơn mua trực tiếp và duyệt chứng từ vẫn áp dụng theo danh mục. Sau khi kiểm tra quyền thao tác, service kiểm tra thêm [phạm vi kho](../src/shared/utils/access.js), trạng thái và người thực hiện. Mã UC chỉ dùng để truy vết.

## Chứng từ và giao dịch

- **Chứng từ.** Mã sinh trong giao dịch theo loại, mã kho hoặc bộ phận, ngày và số thứ tự. Giữ nguyên định danh sau khi tạo. Khi đọc dữ liệu cũ, dùng [kiểu định danh của ứng dụng](../src/models/document-identity.js). Dòng nhúng có ID ổn định để liên kết từng phần.
- **Phiên bản.** Trạng thái mô tả bước xử lý. Phiên bản nhận diện nội dung. Hai lần lưu có thể cùng DRAFT nhưng khác phiên bản. Với lệnh yêu cầu `expectedVersion`, gửi số người dùng đã xem.
- **Thử lại.** [Bộ xử lý lệnh](../src/shared/utils/document-command.js) đối chiếu người dùng, loại thao tác, khóa và nội dung. Nếu mất phản hồi, gửi lại nguyên yêu cầu với cùng `operationKey` hoặc `idempotencyKey` theo schema từng API. Khi sửa nội dung, lấy phiên bản hiện tại và dùng khóa mới.
- **Tính nhất quán.** Khi thao tác làm đổi tồn, kiểm tra nguồn, đích, quyền, khóa, lượng còn lại và quy cách trong cùng giao dịch. Một dòng không hợp lệ thì không lưu dang dở các dòng khác.
- **Phạm vi.** Mỗi kho có thể có nhiều ô. Một ô có thể có nhiều lô. Tách biệt người sở hữu hàng, người tạo phiếu, người được quyền thao tác và người thực hiện thực tế.

## Đối chiếu số lượng

| Thao tác | Tồn vật lý toàn kho | Điểm cần kiểm tra |
|---|---|---|
| Đặt mua, gửi duyệt, lưu nháp | Không đổi | Nhu cầu, phần có thể đặt hoặc nhận |
| Ghi sổ nhập | Tăng theo lượng nhận | Chất lượng và điểm tập kết hoặc cách ly |
| Giữ hàng hoặc giữ chỗ | Không đổi | Giữ hàng giảm lượng có thể sử dụng. Giữ chỗ giảm dung tích dành cho việc khác. |
| Cất hoặc chuyển nội bộ | Không đổi | Nguồn giảm bằng đích tăng theo cùng đơn vị gốc |
| Phiếu xuất đã ghi sổ | Giảm theo lượng xuất | Lô, vị trí và cam kết được tiêu thụ |
| Gửi kiểm kê | Không đổi | Chờ chốt, các ô vẫn khóa |
| Chốt kiểm kê | Tăng hoặc giảm theo chênh lệch đã duyệt | Dòng khớp không sinh điều chỉnh |
| Đảo đủ điều kiện | Bù giao dịch gốc | Phụ thuộc, liên kết gốc và lần đảo trước |

## Thông báo lỗi

[Middleware lỗi](../src/middlewares/errorHandler.js) trả trạng thái HTTP, thông báo tiếng Việt, mã lỗi và trường liên quan khi có. Với lỗi kiểm tra dữ liệu, giữ vị trí trường, dòng và tên sheet để người nhập sửa đúng chỗ. Không trả stack cho trình duyệt. Lỗi máy chủ được ghi nội bộ để [tra cứu sự cố](flows/15-bao-cao.md).

## Kiểm thử dữ liệu mua hàng cũ

Bộ kiểm thử [chuyển đổi phiếu mua hàng](../test/phase4-migration.integration.test.js) dùng [bản lưu script ngày 07/12/2026](../test/helpers/purchase-flow-2026-12-07.js) trong thư mục test. Chỉ chạy trên replica set MongoDB cục bộ với database riêng do `openDatabase()` tạo. Đặt `RUN_NATIVE_API_TESTS=1` rồi chạy `node --test test/phase4-migration.integration.test.js`. Không dùng script này để cập nhật dữ liệu vận hành.

## Kiểm thử giao diện NameUi

Vitest sử dụng jsdom 26.1.0, cùng phiên bản với môi trường Jest của dự án. Chạy `pnpm test:coverage --maxWorkers=2 --testTimeout=180000` để đối chiếu với CI. GitHub Actions phân chia các file test thành mười phần chạy song song, lưu báo cáo blob rồi dùng `vitest run --merge-reports=ci-reports --coverage` để tổng hợp kết quả và LCOV phục vụ kiểm tra độ bao phủ. Các ca T6-01a và T6-01c chờ nút tạo yêu cầu mua hàng xuất hiện sau khi API kiểm tra tồn kho trả dữ liệu mới rồi kiểm tra việc lưu nháp và lượng thiếu. Testing Library sử dụng thời gian chờ truy vấn bất đồng bộ 5 giây để các yêu cầu trì hoãn hoàn thành trên CI. Test T7-02 và hai ca Công việc trong ngày kiểm tra đường dẫn của đề nghị trả hàng sau khi dữ liệu tải xong. Cuối mỗi file test, `test/setup.ts` dọn cây React và chờ công việc còn lại trước khi đóng môi trường jsdom. Kiểm thử phân trang báo cáo tồn kho đọc hàng và ô từ bảng HTML để tránh lặp phép truy vấn accessibility tốn thời gian, vẫn kiểm tra số thứ tự, dữ liệu từng ô và file Excel.

## Đọc và cập nhật tài liệu

Bắt đầu tại [route API](../src/routes.js), theo controller đến service, model rồi đến màn hình gọi API trong NameUi. So sánh kết quả quan sát được với điều kiện và ví dụ trong chương tương ứng. Khi có khác biệt, ghi rõ điểm chưa thống nhất để người phụ trách quyết định. Chỉ cập nhật bản hiện hành đã xác minh.
