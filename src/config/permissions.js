/**
 * Danh mục quyền nghiệp vụ (operation permission) và ma trận quyền cố định cho 5 vai trò.
 *
 * Report 3 và WBS (15/12/2026). uc chỉ dùng để truy vết nghiệp vụ.
 * Một quyền có thể dùng cho nhiều UC. [] nghĩa là không có UC riêng đang hoạt động.
 * Các chức năng đăng nhập, hồ sơ, tìm kiếm, nhập/xuất và tác vụ nền có thể dùng
 * xác thực hoặc quyền của nghiệp vụ gốc thay vì một mã quyền riêng.
 * Phân quyền thực tế dùng ROLE_PERMISSIONS và kiểm tra kho, trạng thái, phiên bản
 * và người thực hiện tại service.
 */

export const ROLE = {
  OWNER: 'OWNER',
  SALES: 'SALES',
  WAREHOUSE: 'WAREHOUSE',
  ACCOUNTANT: 'ACCOUNTANT',
  ADMIN: 'ADMIN',
};

const { OWNER, SALES, WAREHOUSE, ACCOUNTANT, ADMIN } = ROLE;
const BUSINESS_ROLES = [OWNER, ACCOUNTANT, WAREHOUSE, SALES];

/**
 * Mỗi phần tử: { code, description, uc, roles }
 *  - uc: các use case được truy vết.
 *  - roles: vai trò được cấp mặc định.
 */
const permissions = [
  { code: 'opening_stock:read', description: 'Xem tồn đầu kỳ', uc: ['UC-75', 'UC-76'], roles: [OWNER] },
  { code: 'opening_stock:create', description: 'Nhập và lập tồn đầu kỳ', uc: ['UC-77', 'UC-79', 'UC-150'], roles: [OWNER] },
  { code: 'opening_stock:post', description: 'Chủ cửa hàng xác nhận ghi tồn đầu kỳ và chốt kho', uc: ['UC-78', 'UC-80'], roles: [OWNER] },
 {code:'purchase_custody:decide',description:'Chốt thỏa thuận hàng giữ hộ NCC',uc:[],roles:[ACCOUNTANT]},
 {code:'purchase_custody:execute',description:'Thực hiện xử lý giữ hộ NCC',uc:[],roles:[WAREHOUSE]},

  // ---------- FE-01 và FE-03: Bổ sung hàng, mua hàng, nhập kho (BF-01) ----------
  { code: 'replenishment_request:evaluate', description: 'Xem cảnh báo và đánh giá lại nhu cầu bổ sung theo nguồn/kho', uc: [], roles: [OWNER, SALES] },
  { code: 'notification:read', description: 'Xem thông báo của chính mình trong phạm vi nguồn/kho hiện hành', uc: ['UC-161'], roles: [OWNER, WAREHOUSE, SALES, ACCOUNTANT] },
  { code: 'notification:mark_read', description: 'Đánh dấu đã đọc thông báo của chính mình', uc: ['UC-161'], roles: [OWNER, WAREHOUSE, SALES, ACCOUNTANT] },
  { code: 'replenishment_request:read', description: 'Xem danh sách/chi tiết yêu cầu bổ sung hàng (RR)', uc: ['UC-01', 'UC-02'], roles: [OWNER, ACCOUNTANT, SALES] },
  { code: 'replenishment_request:create', description: 'Tạo yêu cầu bổ sung hàng', uc: ['UC-03'], roles: [SALES] },
  { code: 'replenishment_request:update', description: 'Sửa/gửi lại RR nháp của mình', uc: ['UC-04', 'UC-06'], roles: [SALES] },
  { code: 'replenishment_request:approve', description: 'Duyệt/từ chối/trả lại RR (không phải người lập)', uc: ['UC-05'], roles: [OWNER] },

  { code: 'purchase_order:read', description: 'Xem PO (Warehouse chỉ trong phạm vi nhận hàng)', uc: ['UC-07', 'UC-08'], roles: [OWNER, ACCOUNTANT, WAREHOUSE] },
  { code: 'purchase_order:create', description: 'Lập PO từ RR đã duyệt', uc: ['UC-09'], roles: [ACCOUNTANT] },
  { code: 'purchase_order:update', description: 'Quản lý đơn mua từ RR', uc: ['UC-10', 'UC-11', 'UC-12', 'UC-13', 'UC-14', 'UC-15'], roles: [ACCOUNTANT] },
  { code: 'purchase_order:direct', description: 'Lập và quản lý đơn mua không tham chiếu RR', uc: ['UC-09', 'UC-10', 'UC-11', 'UC-12', 'UC-13', 'UC-14', 'UC-15'], roles: [OWNER, ACCOUNTANT] },

  { code: 'goods_receipt_inspection:read', description: 'Xem phiếu nhập/kiểm nhận', uc: ['UC-16', 'UC-17'], roles: [OWNER, ACCOUNTANT, WAREHOUSE] },
  { code: 'goods_receipt_inspection:create', description: 'Tạo phiếu nhập từ PO tại kho được giao', uc: ['UC-35'], roles: [WAREHOUSE] },
  { code: 'goods_receipt_inspection:update', description: 'Ghi và sửa kết quả kiểm nhận, hủy phiếu nháp nhận mua và giữ hộ NCC', uc: ['UC-36', 'UC-37'], roles: [WAREHOUSE] },
  { code: 'goods_receipt_inspection:post', description: 'Ghi sổ nhập kho sau kiểm nhận', uc: ['UC-38'], roles: [WAREHOUSE] },
  { code: 'stock_reversal:approve', description: 'Duyệt độc lập và ghi đảo giao dịch tồn', uc: [], roles: [OWNER] },
  { code: 'goods_receipt_inspection:reverse', description: 'Đảo phiếu nhập mua và giữ hộ NCC đã ghi sổ', uc: ['UC-39'], roles: [WAREHOUSE] },
  { code: 'purchase_order:approve_exception', description: 'Duyệt chốt thiếu PO đúng phiên bản', uc: [], roles: [OWNER] },


  // ---------- FE-02: Dữ liệu chủ ----------
  { code: 'product:read', description: 'Xem sản phẩm', uc: ['UC-18', 'UC-19'], roles: BUSINESS_ROLES },
  { code: 'product:create', description: 'Tạo sản phẩm/quy cách', uc: ['UC-20', 'UC-150'], roles: [OWNER] },
  { code: 'product:update', description: 'Cập nhật sản phẩm/quy cách/ngưỡng', uc: ['UC-21', 'UC-22', 'UC-23', 'UC-24', 'UC-25', 'UC-63'], roles: [OWNER] },

  { code: 'product_lot:read', description: 'Xem lô hàng', uc: ['UC-26', 'UC-27', 'UC-158'], roles: [OWNER, WAREHOUSE] },
  { code: 'product_lot:create', description: 'Tạo lô hàng', uc: ['UC-28', 'UC-150'], roles: [OWNER, WAREHOUSE] },
  { code: 'product_lot:update', description: 'Cập nhật lô hàng', uc: ['UC-29'], roles: [OWNER, WAREHOUSE] },

  { code: 'supplier:read', description: 'Xem nhà cung cấp', uc: ['UC-30', 'UC-31'], roles: [OWNER, ACCOUNTANT] },
  { code: 'supplier:create', description: 'Tạo nhà cung cấp', uc: ['UC-32'], roles: [ACCOUNTANT] },
  { code: 'supplier:update', description: 'Cập nhật thông tin nhà cung cấp', uc: ['UC-33'], roles: [ACCOUNTANT] },
  { code: 'supplier:activate', description: 'Kích hoạt/ngừng nhà cung cấp', uc: ['UC-34'], roles: [OWNER] },


  // ---------- FE-04: Kho, vị trí, tồn kho, chuyển vị trí (BF-03) ----------
  { code: 'warehouse_location:read', description: 'Xem kho và vị trí', uc: ['UC-45', 'UC-46', 'UC-47'], roles: [OWNER, WAREHOUSE] },
  { code: 'warehouse_location:create', description: 'Tạo vị trí lưu trữ', uc: ['UC-48', 'UC-51', 'UC-55'], roles: [OWNER] },
  { code: 'warehouse_location:update', description: 'Cập nhật vị trí lưu trữ', uc: ['UC-49', 'UC-50', 'UC-52', 'UC-53', 'UC-54', 'UC-55', 'UC-56', 'UC-57', 'UC-58'], roles: [OWNER] },

  { code: 'inventory:read', description: 'Xem tồn theo lô/vị trí/chất lượng (theo phạm vi)', uc: ['UC-59', 'UC-60', 'UC-61', 'UC-62'], roles: BUSINESS_ROLES },

  { code: 'stock_relocation:read', description: 'Xem lệnh chuyển vị trí cùng kho', uc: ['UC-64', 'UC-65'], roles: [OWNER, WAREHOUSE] },
  { code: 'stock_relocation:create', description: 'Tạo, sửa hoặc hủy lệnh chuyển vị trí', uc: ['UC-66', 'UC-67', 'UC-68'], roles: [WAREHOUSE] },
  { code: 'stock_relocation:confirm', description: 'Xác nhận chuyển vị trí thực tế', uc: ['UC-69'], roles: [WAREHOUSE] },

  // ---------- FE-04: Cất hàng (putaway). Điều chuyển liên kho (BF-04) đã gỡ 12/12/2026, xem nhánh backup/warehouse-transfer-bf04 ----------
  { code: 'stock_transfer:read', description: 'Xem lệnh cất hàng (putaway) theo phạm vi', uc: ['UC-70', 'UC-71', 'UC-72', 'UC-73', 'UC-74'], roles: BUSINESS_ROLES },
  { code: 'stock_transfer:receive', description: 'Xác nhận cất hàng từ khu tập kết vào ô lưu trữ', uc: ['UC-70', 'UC-71', 'UC-72', 'UC-73', 'UC-74'], roles: [WAREHOUSE] },

  // ---------- FE-05: Bán hàng, xuất kho, giao hàng (BF-06) ----------
  { code: 'customer_request:read', description: 'Xem yêu cầu khách hàng theo phạm vi', uc: ['UC-81', 'UC-82'], roles: [OWNER, ACCOUNTANT, SALES] },
  { code: 'customer_request:create', description: 'Tạo yêu cầu khách hàng nháp', uc: ['UC-83'], roles: [SALES] },
  { code: 'customer_request:update', description: 'Xác nhận, sửa, mở lại, chốt phần còn lại của yêu cầu khách hàng và lập phiếu xuất bán cho từng lần giao', uc: ['UC-83', 'UC-84', 'UC-85', 'UC-88'], roles: [SALES] },
  { code: 'customer_request:cancel', description: 'Hủy yêu cầu khách hàng và lịch giao chưa xuất kho', uc: ['UC-85'], roles: [SALES] },
  { code: 'delivery_schedule:read', description: 'Xem lịch giao (kho xem theo kho được giao)', uc: [], roles: BUSINESS_ROLES },
  { code: 'delivery_order:read', description: 'Xem DO và báo cáo vấn đề', uc: [], roles: BUSINESS_ROLES },
  { code: 'delivery_order:create', description: 'Tạo DO từ lần giao', uc: [], roles: [WAREHOUSE] },
  { code: 'delivery_order:confirm_issue', description: 'Xác nhận hàng ra khỏi kho', uc: [], roles: [WAREHOUSE] },
  { code: 'delivery_order:confirm_handover', description: 'Xác nhận nhân viên vận chuyển đã lấy hàng', uc: [], roles: [WAREHOUSE] },
  { code: 'delivery_order:report_issue', description: 'Báo cáo vấn đề và chọn vị trí lấy bù', uc: [], roles: [WAREHOUSE] },

  { code: 'issue_request:read', description: 'Xem yêu cầu xuất kho liên kết (WIR)', uc: [], roles: BUSINESS_ROLES },
  { code: 'issue_request:create', description: 'Tạo WIR / nhu cầu ròng tái mở', uc: [], roles: [SALES] },
  { code: 'issue_request:update', description: 'Sửa/hủy phần WIR đủ điều kiện', uc: [], roles: [SALES] },

  { code: 'outbound_delivery:read', description: 'Xem lệnh giao hàng (OD)', uc: [], roles: BUSINESS_ROLES },
  { code: 'outbound_delivery:create', description: 'Lập OD', uc: [], roles: [SALES] },
  { code: 'outbound_delivery:update', description: 'Cập nhật/tái sử dụng cam kết OD', uc: [], roles: [SALES] },

  { code: 'picking_task:read', description: 'Xem nhiệm vụ soạn hàng', uc: [], roles: BUSINESS_ROLES },
  { code: 'picking_task:confirm', description: 'Xác nhận soạn hàng', uc: [], roles: [WAREHOUSE] },

  { code: 'goods_issue:read', description: 'Xem danh sách, lịch giao và chi tiết phiếu xuất bán (GI-S). Phiếu nháp chỉ người lập xem được', uc: ['UC-86', 'UC-87'], roles: BUSINESS_ROLES },
  { code: 'goods_issue:create', description: 'Lập phiếu xuất trả nhà cung cấp từ đơn trả đã sẵn sàng. Kho không lập phiếu xuất thủ công', uc: [], roles: [WAREHOUSE] },
  { code: 'goods_issue:update', description: 'Sales Staff sửa, phát hành phiếu nháp của mình và hủy phiếu chưa xuất. Warehouse Staff sửa ô, lô, số lượng hoặc hủy phiếu đã phát hành chưa xuất', uc: ['UC-89', 'UC-90'], roles: [WAREHOUSE, SALES] },
  { code: 'goods_issue:approve', description: 'Chủ cửa hàng duyệt phiếu xuất bán do nhân viên bán hàng gửi', uc: ['UC-92'], roles: [OWNER] },
  { code: 'goods_issue:post', description: 'Xác nhận xuất kho thực tế khi bàn giao', uc: ['UC-91'], roles: [WAREHOUSE] },

  { code: 'fulfilment_option:read', description: 'Xem phương án đáp ứng thiếu hàng', uc: [], roles: [OWNER, WAREHOUSE, SALES] },
  { code: 'fulfilment_option:select', description: 'Chọn phương án tồn / xác nhận với khách', uc: [], roles: [WAREHOUSE, SALES] },

  { code: 'delivery_confirmation:read', description: 'Xem xác nhận giao hàng (POD)', uc: [], roles: BUSINESS_ROLES },
  { code: 'delivery_confirmation:confirm', description: 'Sales xác nhận khách nhận theo phiếu xuất; POD cũ giữ quyền kho', uc: [], roles: [WAREHOUSE, SALES] },

  { code: 'payment_confirmation:read', description: 'Xem xác nhận thu tiền (PAY-CFM)', uc: [], roles: BUSINESS_ROLES },
  { code: 'payment_confirmation:confirm', description: 'Xác nhận đã thu đủ tiền ngoài sau DELIVERED', uc: [], roles: [SALES] },

  // ---------- FE-06: Hàng lỗi, trả hàng (BF-02, BF-07, BF-08) ----------
  { code: 'defect:read', description: 'Xem hàng lỗi', uc: ['UC-93', 'UC-94'], roles: [OWNER, WAREHOUSE] },
  { code: 'defect:create', description: 'Kiểm tra, cách ly và đề xuất xử lý hàng lỗi', uc: ['UC-95', 'UC-96'], roles: [WAREHOUSE] },
  { code: 'defect:approve', description: 'Duyệt hủy/đổi phẩm cấp/giải phóng ngoài kiểm kê', uc: ['UC-97'], roles: [OWNER] },
  { code: 'defect:execute', description: 'Thực hiện xử lý hàng lỗi đã duyệt', uc: ['UC-98'], roles: [WAREHOUSE] },

  { code: 'customer_return:read', description: 'Xem phiếu khách trả theo phạm vi', uc: ['UC-99', 'UC-100'], roles: BUSINESS_ROLES },
  { code: 'customer_return:create', description: 'Tạo yêu cầu khách trả hàng (CR)', uc: ['UC-101'], roles: [SALES] },
  { code: 'customer_return:accept', description: 'Chốt thiếu đề nghị khách trả hàng', uc: ['UC-102', 'UC-103'], roles: [SALES] },
  { code: 'customer_return:review', description: 'Duyệt hoặc trả lại đề nghị khách trả hàng', uc: ['UC-101'], roles: [OWNER] },
  { code: 'customer_return:inspect', description: 'Kiểm tra hàng khách trả', uc: ['UC-102', 'UC-103'], roles: [WAREHOUSE] },
  { code: 'customer_return:post', description: 'Ghi nhận hàng khách trả', uc: ['UC-104'], roles: [WAREHOUSE] },
  { code: 'failed_delivery:read', description: 'Xem phiếu giao thất bại', uc: [], roles: BUSINESS_ROLES },
  { code: 'failed_delivery:inspect', description: 'Kiểm tra hàng giao thất bại', uc: [], roles: [WAREHOUSE] },
  { code: 'failed_delivery:post', description: 'Nhận hàng giao thất bại', uc: [], roles: [WAREHOUSE] },
  { code: 'goods_receipt_other:read', description: 'Xem phiếu nhập khác', uc: ['UC-16', 'UC-17'], roles: [OWNER, WAREHOUSE] },
  { code: 'goods_receipt_other:create', description: 'Lập, sửa, khôi phục nháp, hủy hoặc gửi duyệt phiếu nhập khác', uc: ['UC-40', 'UC-41', 'UC-42', 'UC-43'], roles: [WAREHOUSE] },
  { code: 'goods_receipt_other:approve', description: 'Duyệt phiếu nhập khác', uc: ['UC-44'], roles: [OWNER] },
  { code: 'goods_receipt_other:post', description: 'Ghi sổ phiếu nhập khác', uc: ['UC-38'], roles: [WAREHOUSE] },
  { code: 'goods_receipt_other:reverse', description: 'Bỏ ghi phiếu nhập khác', uc: ['UC-39'], roles: [WAREHOUSE] },

  { code: 'supplier_return:read', description: 'Xem yêu cầu trả nhà cung cấp (SR)', uc: ['UC-106', 'UC-107'], roles: [OWNER, ACCOUNTANT, WAREHOUSE] },
  { code: 'supplier_return:review', description: 'Duyệt hoặc trả lại đề nghị trả nhà cung cấp', uc: ['UC-108'], roles: [OWNER] },
  { code: 'supplier_return:create', description: 'Lập và sửa đơn trả nhà cung cấp', uc: ['UC-108'], roles: [OWNER, ACCOUNTANT] },
  { code: 'supplier_return:update', description: 'Sửa SR nháp', uc: [], roles: [OWNER, ACCOUNTANT] },
  { code: 'supplier_return:dispatch', description: 'Ghi sổ xuất trả nhà cung cấp theo thỏa thuận', uc: ['UC-110'], roles: [WAREHOUSE] },
  { code: 'supplier_return:record_agreement', description: 'Ghi thỏa thuận NCC / biên nhận (ACK)', uc: [], roles: [ACCOUNTANT] },
  { code: 'supplier_return:close', description: 'Đối chiếu và đóng phần kho SR (không cần Owner)', uc: [], roles: [ACCOUNTANT] },

  // ---------- FE-07: Kiểm kê, điều chỉnh (BF-05) ----------
  { code: 'stocktake:read', description: 'Xem kế hoạch và phiếu kiểm kê', uc: ['UC-113', 'UC-114', 'UC-129', 'UC-130'], roles: [OWNER, WAREHOUSE] },
  { code: 'stocktake:create', description: 'Lập kế hoạch kiểm kê định kỳ và phiếu kiểm kê, tạo phiếu từ kế hoạch, yêu cầu đếm lại (Owner)', uc: ['UC-115', 'UC-116', 'UC-126', 'UC-128', 'UC-131', 'UC-132', 'UC-133', 'UC-134'], roles: [OWNER] },
  { code: 'stocktake:update', description: 'Đếm/đếm lại và ghi kết quả trong phạm vi khóa', uc: ['UC-117', 'UC-119', 'UC-120', 'UC-121', 'UC-122'], roles: [WAREHOUSE] },
  { code: 'stocktake:reconcile', description: 'Đối chiếu kết quả kiểm kê', uc: ['UC-125'], roles: [WAREHOUSE] },
  { code: 'stocktake:export', description: 'Xuất/in phiếu đếm', uc: ['UC-118'], roles: [OWNER, WAREHOUSE] },

  { code: 'stock_adjustment:read', description: 'Xem đề xuất điều chỉnh tồn', uc: ['UC-123'], roles: [OWNER, WAREHOUSE] },
  { code: 'stock_adjustment:create', description: '[Ngừng dùng từ 22/11/2026] Đề xuất phương án điều chỉnh B1 — quy trình phương án đã bị thay bằng duyệt chênh lệch', uc: [], roles: [WAREHOUSE] },
  { code: 'stock_adjustment:update', description: '[Ngừng dùng từ 22/11/2026] Sửa đề xuất / xác nhận đã thực hiện phương án B1', uc: [], roles: [WAREHOUSE] },
  { code: 'stock_adjustment:approve', description: '[Ngừng dùng từ 22/11/2026] Duyệt/trả lại phương án B1', uc: [], roles: [OWNER] },
  { code: 'stock_adjustment:post', description: 'Duyệt và xóa chênh lệch kiểm kê (Clear Difference, UC-93): ghi tồn về số đã đếm và mở khóa phạm vi khi xử lý hết dòng', uc: ['UC-127'], roles: [OWNER] },

  // ---------- FE-08: Báo cáo, truy vết, tham chiếu ngoài, quản trị ----------
  { code: 'report:read', description: 'Xem báo cáo vận hành (theo nhóm báo cáo)', uc: ['UC-148'], roles: [OWNER, ACCOUNTANT, WAREHOUSE] },
  { code: 'stock_movement:read', description: 'Xem nhật ký biến động tồn và truy vết lô', uc: ['UC-152', 'UC-153'], roles: [OWNER, ACCOUNTANT, WAREHOUSE] },
  { code: 'external_reference:read', description: 'Xem tham chiếu chứng từ ngoài (Invoice/Credit Note)', uc: ['UC-159', 'UC-160'], roles: [ACCOUNTANT] },
  { code: 'external_reference:create', description: 'Ghi tham chiếu chứng từ ngoài', uc: ['UC-159', 'UC-160'], roles: [ACCOUNTANT] },

  { code: 'user:read', description: 'Xem tài khoản', uc: ['UC-141', 'UC-142'], roles: [ADMIN] },
  { code: 'user:create', description: 'Tạo tài khoản nhân viên', uc: ['UC-143'], roles: [ADMIN] },
  { code: 'user:update', description: 'Cập nhật/khóa tài khoản nhân viên', uc: ['UC-144', 'UC-145'], roles: [ADMIN] },
  { code: 'warehouse_layout_function:update', description: 'Thêm/sửa/xóa chức năng khu vực Kho 3D', uc: [], roles: [ADMIN] },
  // System administration and owner overview (user decision 23/11/2026).
  { code: 'dashboard:read', description: 'Xem bảng điều hành của Chủ cửa hàng (việc chờ duyệt, cảnh báo tồn, biến động nhập xuất)', uc: ['UC-147'], roles: [OWNER] },
  { code: 'audit_log:read', description: 'Xem nhật ký hệ thống (mọi thao tác đã ghi audit)', uc: ['UC-154', 'UC-155'], roles: [ADMIN, OWNER] },
  // Owner-configured numbers: default low-stock minimum, near level, dashboard rows (user decision 25/11/2026).
  { code: 'system_setting:read', description: 'Xem cấu hình hệ thống (ngưỡng tồn mặc định, mức sắp hết, số dòng bảng điều hành)', uc: ['UC-149'], roles: [ADMIN, OWNER] },
  { code: 'system_setting:update', description: 'Sửa cấu hình hệ thống', uc: ['UC-149'], roles: [OWNER] },
  { code: 'system_monitor:read', description: 'Xem tình trạng server và nhật ký lỗi; đánh dấu lỗi đã xử lý', uc: ['UC-156', 'UC-157'], roles: [ADMIN] },
];

const ownerInheritanceExclusions = new Set([
  'stocktake:update',
  'stocktake:reconcile',
  'customer_request:create',
  'customer_request:update',
  'customer_request:cancel',
  'replenishment_request:create',
  'replenishment_request:update',
  'purchase_order:create',
  'purchase_order:update',
  'goods_receipt_inspection:create',
  'goods_receipt_inspection:update',
  'goods_receipt_inspection:post',
  'goods_receipt_inspection:reverse',
  'goods_receipt_other:create',
  'goods_receipt_other:post',
  'goods_receipt_other:reverse',
]);

export const PERMISSION_CATALOGUE = permissions.map(permission => {
  const roles = permission.roles;
  if (ownerInheritanceExclusions.has(permission.code) || roles.includes(OWNER)
    || !roles.some(role => BUSINESS_ROLES.includes(role))) return permission;
  return { ...permission, roles: [...roles, OWNER] };
});

export const PERMISSION_CODES = PERMISSION_CATALOGUE.map((p) => p.code);

/** Ma trận cố định: { ROLE_CODE: [permissionCode, ...] } */
export const ROLE_PERMISSIONS = Object.values(ROLE).reduce((acc, role) => {
    acc[role] = PERMISSION_CATALOGUE.filter((p) => p.roles.includes(role)).map((p) => p.code);
    return acc;
  }, {});
