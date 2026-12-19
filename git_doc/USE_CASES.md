# Tra cứu use case

[Danh sách nghiệp vụ](README.md) · [Cấu hình quyền](../src/config/permissions.js)

Tra [sáu quy trình chính theo sơ đồ](README.md) để theo dõi toàn bộ nghiệp vụ. Bảng dưới đây dẫn đến phần xử lý cụ thể của từng UC. Một UC có thể đi qua nhiều quyền. Đăng nhập và hồ sơ dùng đường dẫn xác thực. Tìm nhanh và xuất dữ liệu áp dụng quyền của chức năng nguồn. Không suy ra quyền người dùng chỉ từ mã UC. Ghi sổ và đảo phiếu nhập khác cũng dùng UC-38 và UC-39.

| Mã | Tên use case | Nhóm | Nghiệp vụ chính |
|---|---|---|---|
| UC-01 | View replenishment request list | FE-01 | [Mua hàng, nhận hàng và cất hàng](flows/04-mua-hang.md) |
| UC-02 | View replenishment request details | FE-01 | [Mua hàng, nhận hàng và cất hàng](flows/04-mua-hang.md) |
| UC-03 | Create Replenishment Request | FE-01 | [Mua hàng, nhận hàng và cất hàng](flows/04-mua-hang.md) |
| UC-04 | Update Replenishment Request | FE-01 | [Mua hàng, nhận hàng và cất hàng](flows/04-mua-hang.md) |
| UC-05 | Review Replenishment Request | FE-01 | [Mua hàng, nhận hàng và cất hàng](flows/04-mua-hang.md) |
| UC-06 | Cancel or Close Replenishment Request | FE-01 | [Mua hàng, nhận hàng và cất hàng](flows/04-mua-hang.md) |
| UC-07 | View purchase order list | FE-01 | [Mua hàng, nhận hàng và cất hàng](flows/04-mua-hang.md) |
| UC-08 | View purchase order details | FE-01 | [Mua hàng, nhận hàng và cất hàng](flows/04-mua-hang.md) |
| UC-09 | Create Purchase Order | FE-01 | [Mua hàng, nhận hàng và cất hàng](flows/04-mua-hang.md) |
| UC-10 | Update Purchase Order | FE-01 | [Mua hàng, nhận hàng và cất hàng](flows/04-mua-hang.md) |
| UC-11 | Reschedule Purchase Order Expected Date | FE-01 | [Mua hàng, nhận hàng và cất hàng](flows/04-mua-hang.md) |
| UC-12 | Close Purchase Order Remainder | FE-01 | [Mua hàng, nhận hàng và cất hàng](flows/04-mua-hang.md) |
| UC-13 | Reopen Purchase Order | FE-01 | [Mua hàng, nhận hàng và cất hàng](flows/04-mua-hang.md) |
| UC-14 | Cancel Purchase Order | FE-01 | [Mua hàng, nhận hàng và cất hàng](flows/04-mua-hang.md) |
| UC-15 | Send Purchase Order to Supplier by Email | FE-01 | [Mua hàng, nhận hàng và cất hàng](flows/04-mua-hang.md) |
| UC-16 | View goods receipt list | FE-01 | [Nhận hàng mua và đảo phiếu](flows/05-nhap-mua.md) |
| UC-17 | View goods receipt details | FE-01 | [Nhận hàng mua và đảo phiếu](flows/05-nhap-mua.md) |
| UC-18 | View product list | FE-02 | [Danh mục, lô và quy đổi](flows/01-danh-muc.md) |
| UC-19 | View product details | FE-02 | [Danh mục, lô và quy đổi](flows/01-danh-muc.md) |
| UC-20 | Create Product | FE-02 | [Danh mục, lô và quy đổi](flows/01-danh-muc.md) |
| UC-21 | Update Product Information | FE-02 | [Danh mục, lô và quy đổi](flows/01-danh-muc.md) |
| UC-22 | Change Product Status | FE-02 | [Danh mục, lô và quy đổi](flows/01-danh-muc.md) |
| UC-23 | Manage Product Categories | FE-02 | [Danh mục, lô và quy đổi](flows/01-danh-muc.md) |
| UC-24 | Define Packaging Conversion Version | FE-02 | [Danh mục, lô và quy đổi](flows/01-danh-muc.md) |
| UC-25 | Configure Warehouse Stock Policy | FE-02 | [Danh mục, lô và quy đổi](flows/01-danh-muc.md) |
| UC-26 | View lot list | FE-02 | [Danh mục, lô và quy đổi](flows/01-danh-muc.md) |
| UC-27 | View lot details | FE-02 | [Danh mục, lô và quy đổi](flows/01-danh-muc.md) |
| UC-28 | Create Product Lot | FE-02 | [Danh mục, lô và quy đổi](flows/01-danh-muc.md) |
| UC-29 | Update Product Lot Information | FE-02 | [Danh mục, lô và quy đổi](flows/01-danh-muc.md) |
| UC-30 | View supplier list | FE-02 | [Danh mục, lô và quy đổi](flows/01-danh-muc.md) |
| UC-31 | View supplier details | FE-02 | [Danh mục, lô và quy đổi](flows/01-danh-muc.md) |
| UC-32 | Create Supplier | FE-02 | [Danh mục, lô và quy đổi](flows/01-danh-muc.md) |
| UC-33 | Update Supplier Information | FE-02 | [Danh mục, lô và quy đổi](flows/01-danh-muc.md) |
| UC-34 | Change Supplier Cooperation Status | FE-02 | [Danh mục, lô và quy đổi](flows/01-danh-muc.md) |
| UC-35 | Create Purchase Receipt Draft | FE-03 | [Nhận hàng mua và đảo phiếu](flows/05-nhap-mua.md) |
| UC-36 | Update Purchase Receipt Draft | FE-03 | [Nhận hàng mua và đảo phiếu](flows/05-nhap-mua.md) |
| UC-37 | Cancel Purchase Receipt Draft | FE-03 | [Nhận hàng mua và đảo phiếu](flows/05-nhap-mua.md) |
| UC-38 | Post Goods Receipt | FE-03 | [Nhận hàng mua và đảo phiếu](flows/05-nhap-mua.md) |
| UC-39 | Reverse Goods Receipt | FE-03 | [Nhận hàng mua và đảo phiếu](flows/05-nhap-mua.md) |
| UC-40 | Create Other Goods Receipt | FE-03 | [Phiếu nhập khác và khôi phục nháp](flows/06-nhap-khac.md) |
| UC-41 | Update Other Goods Receipt | FE-03 | [Phiếu nhập khác và khôi phục nháp](flows/06-nhap-khac.md) |
| UC-42 | Cancel Other Goods Receipt | FE-03 | [Phiếu nhập khác và khôi phục nháp](flows/06-nhap-khac.md) |
| UC-43 | Submit Other Goods Receipt | FE-03 | [Phiếu nhập khác và khôi phục nháp](flows/06-nhap-khac.md) |
| UC-44 | Review Other Goods Receipt | FE-03 | [Phiếu nhập khác và khôi phục nháp](flows/06-nhap-khac.md) |
| UC-45 | View Warehouse List | FE-04 | [Kho, kệ và tồn đầu kỳ](flows/02-kho.md) |
| UC-46 | View Warehouse Details | FE-04 | [Kho, kệ và tồn đầu kỳ](flows/02-kho.md) |
| UC-47 | View storage location details | FE-04 | [Kho, kệ và tồn đầu kỳ](flows/02-kho.md) |
| UC-48 | Create Warehouse | FE-04 | [Kho, kệ và tồn đầu kỳ](flows/02-kho.md) |
| UC-49 | Update Warehouse Information | FE-04 | [Kho, kệ và tồn đầu kỳ](flows/02-kho.md) |
| UC-50 | Design Warehouse Layout | FE-04 | [Kho, kệ và tồn đầu kỳ](flows/02-kho.md) |
| UC-51 | Create Storage Location | FE-04 | [Kho, kệ và tồn đầu kỳ](flows/02-kho.md) |
| UC-52 | Update Storage Location Information | FE-04 | [Kho, kệ và tồn đầu kỳ](flows/02-kho.md) |
| UC-53 | Change Storage Location Status | FE-04 | [Kho, kệ và tồn đầu kỳ](flows/02-kho.md) |
| UC-54 | Delete Storage Location | FE-04 | [Kho, kệ và tồn đầu kỳ](flows/02-kho.md) |
| UC-55 | Create Rack | FE-04 | [Kho, kệ và tồn đầu kỳ](flows/02-kho.md) |
| UC-56 | Update Rack Tier | FE-04 | [Kho, kệ và tồn đầu kỳ](flows/02-kho.md) |
| UC-57 | Set Storage Location Maximum Load | FE-04 | [Kho, kệ và tồn đầu kỳ](flows/02-kho.md) |
| UC-58 | Switch Weight Enforcement Mode | FE-04 | [Kho, kệ và tồn đầu kỳ](flows/02-kho.md) |
| UC-59 | View stock by lot, location, and quality status | FE-04 | [Tồn kho, cam kết và cảnh báo](flows/03-ton-kho.md) |
| UC-60 | View inventory balance details | FE-04 | [Tồn kho, cam kết và cảnh báo](flows/03-ton-kho.md) |
| UC-61 | Look Up Stock by Product | FE-04 | [Tồn kho, cam kết và cảnh báo](flows/03-ton-kho.md) |
| UC-62 | View Low-Stock Alerts | FE-04 | [Tồn kho, cam kết và cảnh báo](flows/03-ton-kho.md) |
| UC-63 | Scan Low-Stock Alerts | FE-04 | [Tồn kho, cam kết và cảnh báo](flows/03-ton-kho.md) |
| UC-64 | View location movement list | FE-04 | [Chuyển vị trí trong kho](flows/08-chuyen-vi-tri.md) |
| UC-65 | View location movement details | FE-04 | [Chuyển vị trí trong kho](flows/08-chuyen-vi-tri.md) |
| UC-66 | Create location movement | FE-04 | [Chuyển vị trí trong kho](flows/08-chuyen-vi-tri.md) · Giữ hàng tại nguồn và tự động giữ chỗ ở ô lưu trữ đích. |
| UC-67 | Update Location Movement | FE-04 | [Chuyển vị trí trong kho](flows/08-chuyen-vi-tri.md) · Cập nhật lượng giữ ở nguồn và chỗ giữ ở đích theo kế hoạch mới. |
| UC-68 | Cancel Location Movement | FE-04 | [Chuyển vị trí trong kho](flows/08-chuyen-vi-tri.md) · Nhả hàng và chỗ cho phần chưa chuyển. |
| UC-69 | Confirm actual location movement | FE-04 | [Chuyển vị trí trong kho](flows/08-chuyen-vi-tri.md) · Giảm lượng giữ theo lượt và chuyển chỗ giữ khi đổi ô cho phần dư. |
| UC-70 | View Put-away Task List | FE-04 | [Sức chứa và cất hàng](flows/07-cat-hang.md) |
| UC-71 | View Put-away Task Details | FE-04 | [Sức chứa và cất hàng](flows/07-cat-hang.md) |
| UC-72 | Create Put-away Task from Posted Receipt | FE-04 | [Sức chứa và cất hàng](flows/07-cat-hang.md) |
| UC-73 | Confirm Put-away | FE-04 | [Sức chứa và cất hàng](flows/07-cat-hang.md) |
| UC-74 | Reserve or Release Destination Space | FE-04 | [Sức chứa và cất hàng](flows/07-cat-hang.md) |
| UC-75 | View Opening Stock List | FE-04 | [Kho, kệ và tồn đầu kỳ](flows/02-kho.md) |
| UC-76 | View Opening Stock Details | FE-04 | [Kho, kệ và tồn đầu kỳ](flows/02-kho.md) |
| UC-77 | Create Opening Stock Document | FE-04 | [Kho, kệ và tồn đầu kỳ](flows/02-kho.md) |
| UC-78 | Post Opening Stock Document | FE-04 | [Kho, kệ và tồn đầu kỳ](flows/02-kho.md) |
| UC-79 | Cancel Opening Stock Document | FE-04 | [Kho, kệ và tồn đầu kỳ](flows/02-kho.md) |
| UC-80 | Close Opening Stock | FE-04 | [Kho, kệ và tồn đầu kỳ](flows/02-kho.md) |
| UC-81 | View Customer Request List | FE-05 | [Yêu cầu khách hàng và phiếu xuất](flows/09-ban-hang.md) |
| UC-82 | View Customer Request Details | FE-05 | [Yêu cầu khách hàng và phiếu xuất](flows/09-ban-hang.md) |
| UC-83 | Create Customer Request | FE-05 | [Yêu cầu khách hàng và phiếu xuất](flows/09-ban-hang.md) |
| UC-84 | Update Eligible Customer Request Remainder | FE-05 | [Yêu cầu khách hàng và phiếu xuất](flows/09-ban-hang.md) |
| UC-85 | Cancel Eligible Customer Request Remainder | FE-05 | [Yêu cầu khách hàng và phiếu xuất](flows/09-ban-hang.md) |
| UC-86 | View goods issue list | FE-05 | [Yêu cầu khách hàng và phiếu xuất](flows/09-ban-hang.md) |
| UC-87 | View goods issue details | FE-05 | [Yêu cầu khách hàng và phiếu xuất](flows/09-ban-hang.md) |
| UC-88 | Create goods issue | FE-05 | [Yêu cầu khách hàng và phiếu xuất](flows/09-ban-hang.md) |
| UC-89 | Update goods issue | FE-05 | [Yêu cầu khách hàng và phiếu xuất](flows/09-ban-hang.md) |
| UC-90 | Cancel Goods Issue | FE-05 | [Yêu cầu khách hàng và phiếu xuất](flows/09-ban-hang.md) |
| UC-91 | Post Goods Issue | FE-05 | [Yêu cầu khách hàng và phiếu xuất](flows/09-ban-hang.md) |
| UC-92 | Approve Goods Issue | FE-05 | [Yêu cầu khách hàng và phiếu xuất](flows/09-ban-hang.md) |
| UC-93 | View defective goods list | FE-06 | [Phát hiện và xử lý hàng lỗi](flows/12-hang-loi.md) |
| UC-94 | View defective goods details | FE-06 | [Phát hiện và xử lý hàng lỗi](flows/12-hang-loi.md) |
| UC-95 | Record Defective Goods | FE-06 | [Phát hiện và xử lý hàng lỗi](flows/12-hang-loi.md) |
| UC-96 | Submit Defective Goods Disposition Proposal | FE-06 | [Phát hiện và xử lý hàng lỗi](flows/12-hang-loi.md) |
| UC-97 | Review Defective Goods Disposition | FE-06 | [Phát hiện và xử lý hàng lỗi](flows/12-hang-loi.md) |
| UC-98 | Record approved defective goods disposition | FE-06 | [Phát hiện và xử lý hàng lỗi](flows/12-hang-loi.md) |
| UC-99 | View customer return list | FE-06 | [Danh sách, lịch nhận lại và nhắc hẹn khách trả](flows/10-khach-tra.md) |
| UC-100 | View customer return details | FE-06 | [Khách trả hàng và xác minh nguồn](flows/10-khach-tra.md) |
| UC-101 | Create Customer Return Request | FE-06 | [Nguồn bán và quy cách từng lô khách trả](flows/10-khach-tra.md) |
| UC-102 | Create Customer Return Receipt | FE-06 | [Khách trả hàng và xác minh nguồn](flows/10-khach-tra.md) |
| UC-103 | Correct Customer Return Arrival | FE-06 | [Khách trả hàng và xác minh nguồn](flows/10-khach-tra.md) |
| UC-104 | Post Customer Return Receipt | FE-06 | [Khách trả hàng và xác minh nguồn](flows/10-khach-tra.md) |
| UC-106 | View supplier return request list | FE-06 | [Danh sách, lịch bàn giao và nhắc hẹn trả nhà cung cấp](flows/11-tra-nha-cung-cap.md) |
| UC-107 | View supplier return request details | FE-06 | [Trả hàng tồn cho nhà cung cấp](flows/11-tra-nha-cung-cap.md) |
| UC-108 | Create Supplier Return Request | FE-06 | [Kế toán hoặc chủ cửa hàng lập đề nghị theo sản phẩm, chủ cửa hàng khác người lập duyệt](flows/11-tra-nha-cung-cap.md) |
| UC-110 | Pick, Pack and Post Supplier Return Issue | FE-06 | [Kiểm tra nguồn lô khi lấy hàng trước khi đóng gói và ghi sổ xuất trả](flows/11-tra-nha-cung-cap.md) |
| UC-113 | View stocktake list | FE-07 | [Kế hoạch, kiểm đếm và xử lý chênh lệch](flows/13-kiem-ke.md) |
| UC-114 | View stocktake details | FE-07 | [Kế hoạch, kiểm đếm và xử lý chênh lệch](flows/13-kiem-ke.md) |
| UC-115 | Create Stocktake Session | FE-07 | [Kế hoạch, kiểm đếm và xử lý chênh lệch](flows/13-kiem-ke.md) |
| UC-116 | Update Stocktake Session | FE-07 | [Kế hoạch, kiểm đếm và xử lý chênh lệch](flows/13-kiem-ke.md) |
| UC-117 | Activate Stocktake Session | FE-07 | [Kế hoạch, kiểm đếm và xử lý chênh lệch](flows/13-kiem-ke.md) |
| UC-118 | Print Stocktake Count Sheet | FE-07 | [Kế hoạch, kiểm đếm và xử lý chênh lệch](flows/13-kiem-ke.md) |
| UC-119 | Record Stocktake Count | FE-07 | [Kế hoạch, kiểm đếm và xử lý chênh lệch](flows/13-kiem-ke.md) |
| UC-120 | Record Discovered Stock | FE-07 | [Kế hoạch, kiểm đếm và xử lý chênh lệch](flows/13-kiem-ke.md) |
| UC-121 | Correct Empty Location | FE-07 | [Kế hoạch, kiểm đếm và xử lý chênh lệch](flows/13-kiem-ke.md) |
| UC-122 | Attach Stocktake Evidence | FE-07 | [Kế hoạch, kiểm đếm và xử lý chênh lệch](flows/13-kiem-ke.md) |
| UC-123 | View Stocktake Resolution Plans | FE-07 | [Kế hoạch, kiểm đếm và xử lý chênh lệch](flows/13-kiem-ke.md) |
| UC-125 | Submit Stocktake Results | FE-07 | [Kế hoạch, kiểm đếm và xử lý chênh lệch](flows/13-kiem-ke.md) |
| UC-126 | Request Stocktake Recount | FE-07 | [Kế hoạch, kiểm đếm và xử lý chênh lệch](flows/13-kiem-ke.md) |
| UC-127 | Approve Stocktake Differences | FE-07 | [Kế hoạch, kiểm đếm và xử lý chênh lệch](flows/13-kiem-ke.md) |
| UC-128 | Cancel Stocktake Session | FE-07 | [Kế hoạch, kiểm đếm và xử lý chênh lệch](flows/13-kiem-ke.md) |
| UC-129 | View Stocktake Plan List | FE-07 | [Kế hoạch, kiểm đếm và xử lý chênh lệch](flows/13-kiem-ke.md) |
| UC-130 | View Stocktake Plan Details | FE-07 | [Kế hoạch, kiểm đếm và xử lý chênh lệch](flows/13-kiem-ke.md) |
| UC-131 | Create Stocktake Plan | FE-07 | [Kế hoạch, kiểm đếm và xử lý chênh lệch](flows/13-kiem-ke.md) |
| UC-132 | Update Stocktake Plan | FE-07 | [Kế hoạch, kiểm đếm và xử lý chênh lệch](flows/13-kiem-ke.md) |
| UC-133 | Change Stocktake Plan Status | FE-07 | [Kế hoạch, kiểm đếm và xử lý chênh lệch](flows/13-kiem-ke.md) |
| UC-134 | Generate Stocktake Session from Plan | FE-07 | [Kế hoạch, kiểm đếm và xử lý chênh lệch](flows/13-kiem-ke.md) |
| UC-135 | Sign in to the system | FE-08 | [Tài khoản, phân quyền và thu hồi quyền kho](flows/14-tai-khoan.md) |
| UC-136 | Sign Out | FE-08 | [Tài khoản, phân quyền và thu hồi quyền kho](flows/14-tai-khoan.md) |
| UC-137 | View and Update Own Profile | FE-08 | [Tài khoản, phân quyền và thu hồi quyền kho](flows/14-tai-khoan.md) |
| UC-138 | Change Own Password | FE-08 | [Tài khoản, phân quyền và thu hồi quyền kho](flows/14-tai-khoan.md) |
| UC-139 | Change Own Email with OTP | FE-08 | [Tài khoản, phân quyền và thu hồi quyền kho](flows/14-tai-khoan.md) |
| UC-140 | Reset Own Password by Email | FE-08 | [Tài khoản, phân quyền và thu hồi quyền kho](flows/14-tai-khoan.md) |
| UC-141 | View account list | FE-08 | [Tài khoản, phân quyền và thu hồi quyền kho](flows/14-tai-khoan.md) |
| UC-142 | View account details | FE-08 | [Tài khoản, phân quyền và thu hồi quyền kho](flows/14-tai-khoan.md) |
| UC-143 | Create Staff Account | FE-08 | [Tài khoản, phân quyền và thu hồi quyền kho](flows/14-tai-khoan.md) |
| UC-144 | Update Staff Account Information | FE-08 | [Tài khoản, phân quyền và thu hồi quyền kho](flows/14-tai-khoan.md) |
| UC-145 | Change Staff Account Status | FE-08 | [Tài khoản, phân quyền và thu hồi quyền kho](flows/14-tai-khoan.md) |
| UC-146 | Quick Search | FE-08 | [Báo cáo, truy vết và tiện ích](flows/15-bao-cao.md) |
| UC-147 | View Store Owner Dashboard | FE-08 | [Báo cáo, truy vết và tiện ích](flows/15-bao-cao.md) |
| UC-148 | View Operational Reports | FE-08 | [Báo cáo, truy vết và tiện ích](flows/15-bao-cao.md) |
| UC-149 | Configure System Settings | FE-08 | [Báo cáo, truy vết và tiện ích](flows/15-bao-cao.md) |
| UC-150 | Import Data from File | FE-08 | [Báo cáo, truy vết và tiện ích](flows/15-bao-cao.md) |
| UC-151 | Export Data to Excel or PDF | FE-08 | [Báo cáo, truy vết và tiện ích](flows/15-bao-cao.md) |
| UC-152 | View stock movement log | FE-08 | [Báo cáo, truy vết và tiện ích](flows/15-bao-cao.md) |
| UC-153 | View stock movement details | FE-08 | [Báo cáo, truy vết và tiện ích](flows/15-bao-cao.md) |
| UC-154 | View Audit Log List | FE-08 | [Báo cáo, truy vết và tiện ích](flows/15-bao-cao.md) |
| UC-155 | View Audit Log Details | FE-08 | [Báo cáo, truy vết và tiện ích](flows/15-bao-cao.md) |
| UC-156 | View and Resolve Error Logs | FE-08 | [Báo cáo, truy vết và tiện ích](flows/15-bao-cao.md) |
| UC-157 | View System Monitor | FE-08 | [Báo cáo, truy vết và tiện ích](flows/15-bao-cao.md) |
| UC-158 | Trace a product lot through source documents | FE-08 | [Báo cáo, truy vết và tiện ích](flows/15-bao-cao.md) |
| UC-159 | Verify Historical External Return Source | FE-08 | [Khách trả hàng và xác minh nguồn](flows/10-khach-tra.md) |
| UC-160 | Record External Document Reference | FE-08 | [Khách trả hàng và xác minh nguồn](flows/10-khach-tra.md) |
| UC-161 | View Notifications | FE-09 | [Báo cáo, truy vết và tiện ích](flows/15-bao-cao.md) |
