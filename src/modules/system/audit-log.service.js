import { z } from "zod";
import mongoose from "mongoose";
import { AuditLog, User } from "../../models/runtime.js";
import { notFoundError } from "../../shared/utils/ApiError.js";
import { requirePermission } from "../../shared/utils/access.js";
import { escapeRegex } from "../../shared/utils/domain.js";
import { isDocumentId } from "../../models/document-identity.js";
import { SNAPSHOT_FIELD as CUSTOMER_REQUEST_SNAPSHOT } from "../customer-requests/customer-request.snapshot.js";

// System audit log screen (user decision 23/11/2026): read-only search over every audit event.

export const ACTION_LABELS = {
  LOGIN: "Đăng nhập", RESET_PASSWORD: "Đặt lại mật khẩu", CHANGE_PASSWORD: "Đổi mật khẩu", CHANGE_EMAIL: "Đổi email",
  UPDATE_PROFILE: "Cập nhật hồ sơ", LOCK_USER: "Khoá tài khoản", UNLOCK_USER: "Mở khoá tài khoản",
  UPDATE_SALES_POLICY: "Cập nhật chính sách bán hàng", UPDATE_SYSTEM_SETTINGS: "Cập nhật cấu hình hệ thống", SYNC_API_CATALOGUE: "Đồng bộ danh mục API",
  CREATE_API_ENDPOINT: "Thêm API", UPDATE_API_ENDPOINT: "Sửa API", DELETE_API_ENDPOINT: "Xoá API",
  RESOLVE_ERROR_LOG: "Đánh dấu lỗi đã xử lý", CREATE_ROLE: "Tạo vai trò", UPDATE_ROLE_PERMISSIONS: "Cập nhật quyền vai trò",
  CREATE_WAREHOUSE: "Tạo kho",
  UPDATE_WAREHOUSE: "Cập nhật kho",
  SAVE_WAREHOUSE_LAYOUT: "Lưu sơ đồ kho",
  APPLY_WAREHOUSE_LAYOUT: "Áp dụng sơ đồ kho",
  SET_WEIGHT_ENFORCEMENT: "Cập nhật chế độ kiểm soát tải trọng",
  CREATE_STORAGE_LOCATION: "Tạo vị trí lưu trữ",
  UPDATE_STORAGE_LOCATION: "Cập nhật vị trí lưu trữ",
  DELETE_STORAGE_LOCATION: "Xóa vị trí lưu trữ",
  CREATE_LOCATION_FROM_LAYOUT_SLOT: "Tạo vị trí từ sơ đồ kho",
  SYNC_LOCATION_SIZE_FROM_LAYOUT: "Đồng bộ kích thước vị trí từ sơ đồ",
  SET_LOCATION_MAX_LOAD: "Cập nhật tải trọng tối đa của vị trí",
  CREATE_RACK: "Tạo kệ",
  CREATE_RACK_TIER: "Tạo tầng kệ",
  DELETE_RACK_CELLS: "Xóa ô kệ",
  CREATE_RELOCATION: "Tạo lệnh chuyển vị trí",
  EDIT_RELOCATION: "Sửa lệnh chuyển vị trí",
  CONFIRM_RELOCATION: "Xác nhận chuyển vị trí",
  CANCEL_RELOCATION: "Hủy lệnh chuyển vị trí",
  CREATE_TRANSFER_REQUIREMENT: "Tạo yêu cầu di chuyển hàng",
  CONFIRM_TRANSFER_TASK: "Xác nhận di chuyển hàng",
  RESERVE_PUTAWAY_DESTINATIONS: "Giữ chỗ cất hàng",
  RESERVATION_EXPIRED: "Hết hạn giữ hàng",
  RELEASE_PUTAWAY_RESERVATION: "Giải phóng chỗ giữ để cất hàng",
  CREATE_CUSTOMER_REQUEST: "Tạo yêu cầu khách hàng",
  UPDATE_CUSTOMER_REQUEST: "Cập nhật yêu cầu khách hàng",
  REOPEN_CUSTOMER_REQUEST: "Mở lại yêu cầu khách hàng",
  CONFIRM_CUSTOMER_REQUEST: "Xác nhận yêu cầu khách hàng",
  APPROVE_CUSTOMER_REQUEST: "Duyệt yêu cầu khách hàng",
  REQUEST_CUSTOMER_REQUEST_REVISION: "Yêu cầu sửa đơn khách hàng",
  CANCEL_CUSTOMER_REQUEST: "Hủy yêu cầu khách hàng",
  CLOSE_SHORT_CUSTOMER_REQUEST: "Đóng yêu cầu khách hàng khi chưa giao đủ",
  CREATE_CUSTOMER_REQUEST_GOODS_ISSUE: "Tạo phiếu xuất từ yêu cầu khách hàng",
  CREATE_MANUAL_GOODS_ISSUE: "Tạo phiếu xuất kho thủ công",
  CREATE_GOODS_ISSUE: "Tạo phiếu xuất kho",
  UPDATE_GOODS_ISSUE: "Cập nhật phiếu xuất kho",
  APPROVE_GOODS_ISSUE: "Duyệt phiếu xuất kho",
  CANCEL_GOODS_ISSUE: "Hủy phiếu xuất kho",
  POST_GOODS_ISSUE: "Ghi sổ phiếu xuất kho",
  RELEASE_GOODS_ISSUE: "Phát hành phiếu xuất kho",
  CREATE_GOODS_ISSUE_PICKING: "Tạo lệnh soạn hàng",
  CONFIRM_SALES_PICKING: "Xác nhận soạn hàng bán",
  CREATE_REPLENISHMENT: "Tạo yêu cầu mua hàng",
  UPDATE_REPLENISHMENT: "Cập nhật yêu cầu mua hàng",
  SUBMIT_REPLENISHMENT: "Gửi duyệt yêu cầu mua hàng",
  REVIEW_REPLENISHMENT: "Xét duyệt yêu cầu mua hàng",
  CANCEL_REPLENISHMENT: "Hủy yêu cầu mua hàng",
  CLOSE_REPLENISHMENT: "Đóng yêu cầu mua hàng",
  CREATE_PURCHASE_ORDER: "Tạo đơn mua hàng",
  UPDATE_PURCHASE_ORDER: "Cập nhật đơn mua hàng",
  CONFIRM_PURCHASE_ORDER: "Xác nhận đơn mua hàng",
  REOPEN_PURCHASE_ORDER: "Mở lại đơn mua hàng",
  RESCHEDULE_PO_EXPECTED_ON: "Đổi ngày nhận hàng dự kiến",
  CANCEL_PURCHASE_ORDER: "Hủy đơn mua hàng",
  RETURN_PURCHASE_ORDER_TO_DRAFT: "Chuyển đơn mua hàng về nháp",
  CLOSE_PO_REMAINDER: "Đóng phần chưa nhận của đơn mua hàng",
  CREATE_GOODS_INSPECTION: "Tạo phiếu kiểm hàng",
  UPDATE_GOODS_INSPECTION: "Cập nhật phiếu kiểm hàng",
  CANCEL_INSPECTION: "Hủy phiếu kiểm hàng",
  CANCEL_GR_PURCHASE: "Hủy phiếu nhập mua",
  CANCEL_CUSTODY_RECEIPT: "Hủy phiếu tạm giữ",
  RECEIVE_GOODS_INSPECTION: "Nhập kho theo phiếu kiểm hàng",
  ATTACH_PURCHASE_EVIDENCE: "Đính kèm chứng từ nhập mua",
  POST_PURCHASE_RECEIPT: "Ghi sổ phiếu nhập mua",
  REVERSE_PURCHASE_RECEIPT: "Đảo phiếu nhập mua",
  CREATE_OTHER_RECEIPT: "Tạo phiếu nhập khác",
  UPDATE_OTHER_RECEIPT: "Cập nhật phiếu nhập khác",
  SUBMIT_OTHER_RECEIPT: "Gửi duyệt phiếu nhập khác",
  APPROVE_OTHER_RECEIPT: "Duyệt phiếu nhập khác",
  POST_OTHER_RECEIPT: "Ghi sổ phiếu nhập khác",
  CANCEL_OTHER_RECEIPT: "Hủy phiếu nhập khác",
  RESTORE_OTHER_RECEIPT: "Khôi phục phiếu nhập khác",
  REVERSE_OTHER_RECEIPT: "Đảo phiếu nhập khác",
  ATTACH_OTHER_EVIDENCE: "Đính kèm chứng từ nhập khác",
  CREATE_CUSTODY_ACCEPT: "Tạo phiếu nhận mua hàng giữ hộ",
  CREATE_CUSTODY_RETURN: "Tạo phiếu trả hàng giữ hộ",
  POST_PURCHASE_CUSTODY: "Ghi sổ nhận hàng giữ hộ",
  DECIDE_PURCHASE_CUSTODY: "Quyết định xử lý hàng giữ hộ",
  REINSPECT_PURCHASE_CUSTODY: "Kiểm tra lại hàng giữ hộ",
  POST_PURCHASE_CUSTODY_RELEASE: "Ghi sổ trả hàng giữ hộ",
  REVERSE_CUSTODY_RECEIPT: "Đảo phiếu nhận hàng giữ hộ",
  CREATE_PRODUCT: "Tạo sản phẩm",
  UPDATE_PRODUCT: "Cập nhật sản phẩm",
  CHANGE_PRODUCT_STATUS: "Đổi trạng thái sản phẩm",
  CREATE_PRODUCT_CONVERSION: "Tạo quy đổi đơn vị sản phẩm",
  CONFIGURE_STOCK_THRESHOLD: "Thiết lập ngưỡng tồn kho",
  IMPORT_PRODUCT: "Nhập dữ liệu sản phẩm",
  IMPORT_BATCH: "Nhập dữ liệu lô hàng",
  CREATE_PRODUCT_BATCH: "Tạo lô hàng",
  UPDATE_PRODUCT_BATCH: "Cập nhật lô hàng",
  CREATE_SUPPLIER: "Tạo nhà cung cấp",
  UPDATE_SUPPLIER: "Cập nhật nhà cung cấp",
  CHANGE_SUPPLIER_STATUS: "Đổi trạng thái nhà cung cấp",
  CREATE_OPENING_STOCK: "Tạo phiếu tồn đầu kỳ",
  OPENING_STOCK_POST: "Ghi sổ tồn đầu kỳ",
  OPENING_STOCK_CANCEL: "Hủy phiếu tồn đầu kỳ",
  CLOSE_OPENING_STOCK: "Chốt tồn đầu kỳ",
  CREATE_STOCKTAKE_PLAN: "Tạo kế hoạch kiểm kê",
  UPDATE_STOCKTAKE_PLAN: "Cập nhật kế hoạch kiểm kê",
  PAUSE_STOCKTAKE_PLAN: "Tạm dừng kế hoạch kiểm kê",
  RESUME_STOCKTAKE_PLAN: "Tiếp tục kế hoạch kiểm kê",
  END_STOCKTAKE_PLAN: "Kết thúc kế hoạch kiểm kê",
  GENERATE_STOCKTAKE_FROM_PLAN: "Tạo phiếu kiểm kê từ kế hoạch",
  CREATE_STOCKTAKE: "Tạo phiếu kiểm kê",
  UPDATE_STOCKTAKE: "Cập nhật phiếu kiểm kê",
  ACTIVATE_STOCKTAKE: "Bắt đầu kiểm kê",
  CANCEL_STOCKTAKE: "Hủy phiếu kiểm kê",
  CLOSE_STOCKTAKE: "Chốt kiểm kê",
  RECORD_STOCKTAKE_COUNT: "Ghi nhận kết quả đếm",
  REGISTER_STOCKTAKE_DISCOVERY: "Ghi nhận hàng phát hiện khi kiểm kê",
  SET_STOCKTAKE_COUNT_REASON: "Ghi lý do chênh lệch kiểm kê",
  RECOUNT_STOCKTAKE_LINES: "Yêu cầu đếm lại",
  RECONCILE_STOCKTAKE: "Đối chiếu kết quả kiểm kê",
  CREATE_CR: "Tạo đề nghị khách trả hàng",
  DRAFT_CR: "Lưu nháp đề nghị khách trả hàng",
  WITHDRAW_CR: "Thu hồi đề nghị khách trả hàng",
  REVIEW_CR_REQUEST: "Xét duyệt đề nghị khách trả hàng",
  SUBMIT_DRAFT_CR: "Gửi duyệt đề nghị khách trả hàng",
  SHORT_CLOSE_CR: "Đóng phần hàng khách chưa trả",
  DRAFT_INSPECT_CR: "Lưu nháp kiểm tra hàng khách trả",
  CANCEL_INSPECT_DRAFT_CR: "Hủy nháp kiểm tra hàng khách trả",
  REPLACE_CR_INSPECTION: "Thay kết quả kiểm tra hàng khách trả",
  INSPECT_CR: "Kiểm tra hàng khách trả",
  INSPECT_AND_RECEIVE_CR: "Kiểm tra và nhận hàng khách trả",
  REASSESS_CR: "Đánh giá lại hàng khách trả",
  DECIDE_CR: "Quyết định xử lý hàng khách trả",
  EXCEPTION_CR: "Duyệt ngoại lệ trả hàng",
  SAVE_CR_RECEIPT_DRAFT: "Lưu nháp phiếu nhập hàng khách trả",
  CANCEL_CR_RECEIPT_DRAFT: "Hủy nháp phiếu nhập hàng khách trả",
  RECEIVE_CR: "Nhận hàng khách trả",
  REVERSE_CR_RECEIPT: "Đảo phiếu nhập hàng khách trả",
  HANDBACK_CR: "Bàn giao lại hàng cho khách",
  CREATE_FD: "Ghi nhận giao hàng thất bại",
  INSPECT_FD: "Kiểm tra hàng giao thất bại",
  RECEIVE_FD: "Nhận hàng giao thất bại",
  CREATE_SR: "Tạo đề nghị trả nhà cung cấp",
  DRAFT_SR: "Lưu nháp đề nghị trả nhà cung cấp",
  SUBMIT_DRAFT_SR: "Gửi duyệt đề nghị trả nhà cung cấp",
  REVIEW_SR_REQUEST: "Xét duyệt đề nghị trả nhà cung cấp",
  WITHDRAW_SR: "Thu hồi đề nghị trả nhà cung cấp",
  CLOSE_SR: "Đóng đề nghị trả nhà cung cấp",
  SHORT_CLOSE_SR: "Đóng phần hàng chưa trả nhà cung cấp",
  DRAFT_INSPECT_SR: "Lưu nháp kiểm tra hàng trả nhà cung cấp",
  CANCEL_INSPECT_SR: "Hủy kiểm tra hàng trả nhà cung cấp",
  CONFIRM_INSPECT_SR: "Xác nhận kiểm tra hàng trả nhà cung cấp",
  CREATE_SR_ISSUE: "Tạo phiếu xuất trả nhà cung cấp",
  CANCEL_SR_ISSUE: "Hủy phiếu xuất trả nhà cung cấp",
  SAVE_SR_DISPATCH_DRAFT: "Lưu nháp phiếu xuất trả nhà cung cấp",
  CANCEL_SR_DISPATCH_DRAFT: "Hủy nháp phiếu xuất trả nhà cung cấp",
  PICK_SR: "Lấy hàng trả nhà cung cấp",
  PACK_SR: "Đóng gói hàng trả nhà cung cấp",
  POST_SR: "Ghi sổ xuất trả nhà cung cấp",
  DISPATCH_SR: "Xuất hàng trả nhà cung cấp",
  REVERSE_SR_DISPATCH: "Đảo phiếu xuất trả nhà cung cấp",
  RECORD_EXTERNAL_REFERENCE: "Ghi nhận mã tham chiếu",
  VERIFY_HISTORICAL_DELIVERY: "Xác minh lịch sử giao hàng",
};
export const SUBJECT_LABELS = {
  users: "Tài khoản", roles: "Vai trò", app_settings: "Cài đặt", api_endpoints: "Danh mục API", error_logs: "Nhật ký lỗi",
  purchase_orders: "Đơn mua hàng", replenishment_requests: "Yêu cầu mua hàng", goods_receipts: "Phiếu nhập kho",
  warehouse_locations: "Vị trí kho", transfer_orders: "Lệnh di chuyển hàng", internal_transfer_requirements: "Yêu cầu di chuyển hàng",
  opening_stocks: "Phiếu tồn đầu kỳ", stocktake_plans: "Kế hoạch kiểm kê", stock_adjustments: "Điều chỉnh tồn kho",
  stock_thresholds: "Ngưỡng tồn kho", conversions: "Quy đổi đơn vị", goods_inspections: "Phiếu kiểm hàng",
  custody_receipts: "Phiếu nhận giữ hộ", custody_releases: "Phiếu trả hàng giữ hộ", failed_deliveries: "Giao hàng thất bại",
  supplier_return_issues: "Phiếu xuất trả nhà cung cấp", stock_reversals: "Phiếu đảo giao dịch",
  customer_requests: "Yêu cầu khách hàng", sales_goods_issues: "Phiếu xuất kho",
  stocktakes: "Kiểm kê", customer_returns: "Hàng khách trả", supplier_returns: "Trả hàng NCC",
  products: "Sản phẩm", suppliers: "Nhà cung cấp", product_batches: "Lô hàng", warehouses: "Kho",
};

export const listQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  actorId: z.string().regex(/^[a-f\d]{24}$/i).optional(),
  action: z.string().trim().max(100).optional(),
  subjectType: z.string().trim().max(80).optional(),
  result: z.enum(["SUCCESS", "REJECTED", "FAILED"]).optional(),
  search: z.string().trim().max(200).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

// Credentials must never be readable from the audit screen, including events written before this rule existed.
// Match whole words of a camelCase/snake_case key so `passwordHash` and `tokenCount` are hidden but `passed` or `bypass` are not.
const SENSITIVE_WORDS = new Set(["password", "passwd", "pass", "hash", "token", "tokens", "otp", "secret", "salt"]);
const isSensitiveKey = (key) => String(key).replace(/([a-z\d])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z\d]+/).some((word) => SENSITIVE_WORDS.has(word));
// Contact details and return prices of a return snapshot are available only in its own history.
const SCOPED_KEYS = new Set(["customerName", "customerPhone", "unitReturnPrice"]);
export const REDACTED = "[ĐÃ ẨN]";
export function redact(value, key = "") {
  // Contact details and delivery addresses are available only through the scoped request history.
  if (key === CUSTOMER_REQUEST_SNAPSHOT || key === 'otherReceiptVersion' || SCOPED_KEYS.has(key) || isSensitiveKey(key)) return value == null ? value : REDACTED;
  if (Array.isArray(value)) return value.map((item) => redact(item, key));
  if (value && typeof value === "object" && !(value instanceof Date)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redact(v, k)]));
  return value;
}

const actorMap = async (ids) => {
  const users = await User.find({ _id: { $in: [...new Set(ids.filter(Boolean).map(String))] } }).select("username fullName").lean();
  return new Map(users.map((u) => [String(u._id), u]));
};

const dto = (event, actors) => {
  const actor = actors.get(String(event.actorId));
  return {
    id: String(event._id),
    occurredAt: event.occurredAt,
    action: event.action,
    actionLabel: ACTION_LABELS[event.action] ?? event.action,
    result: event.result,
    actorType: event.actorType,
    actor: actor ? { id: String(actor._id), username: actor.username, fullName: actor.fullName } : null,
    actorSnapshot: event.actorSnapshot?.username ? { username: event.actorSnapshot.username, roleCode: event.actorSnapshot.roleCode } : null,
    subjectType: event.subjectType,
    subjectLabel: SUBJECT_LABELS[event.subjectType] ?? event.subjectType,
    subjectId: String(event.subjectId),
    reason: event.action === "RESOLVE_ERROR_LOG" ? "Đã đánh dấu sự cố là đã xử lý." : event.reason ?? null,
    changeCount: event.changes?.length ?? 0,
    versionBefore: event.versionBefore ?? null,
    versionAfter: event.versionAfter ?? null,
  };
};

export async function listAuditLogs(user, query) {
  requirePermission(user, "audit_log:read");
  const filter = {};
  if (query.actorId) filter.actorId = new mongoose.Types.ObjectId(query.actorId);
  if (query.action) filter.action = query.action;
  if (query.subjectType) filter.subjectType = query.subjectType;
  if (query.result) filter.result = query.result;
  if (query.from || query.to) filter.occurredAt = { ...(query.from && { $gte: query.from }), ...(query.to && { $lte: query.to }) };
  if (query.search) {
    const pattern = new RegExp(escapeRegex(query.search), "i");
    filter.$or = [{ reason: pattern }, { action: pattern }, { subjectType: pattern }];
    const actions = Object.keys(ACTION_LABELS).filter(code => pattern.test(ACTION_LABELS[code]));
    if (actions.length) filter.$or.push({ action: { $in: actions } });
    // Free text that is not an ObjectId or document code cannot be cast to subjectId (was a 500).
    if (mongoose.isObjectIdOrHexString(query.search) || isDocumentId(query.search)) filter.$or.push({ subjectId: query.search });
  }
  const [events, total] = await Promise.all([
    AuditLog.find(filter).sort({ occurredAt: -1, _id: -1 }).skip((query.page - 1) * query.limit).limit(query.limit).select("-changes.before -changes.after").lean(),
    AuditLog.countDocuments(filter),
  ]);
  const actors = await actorMap(events.map((e) => e.actorId));
  return { items: events.map((e) => dto(e, actors)), total, page: query.page, limit: query.limit };
}

export async function auditLogOptions(user) {
  requirePermission(user, "audit_log:read");
  const [actions, subjectTypes, actorIds] = await Promise.all([
    AuditLog.distinct("action"), AuditLog.distinct("subjectType"), AuditLog.distinct("actorId"),
  ]);
  const actors = await actorMap(actorIds);
  return {
    actions: actions.sort().map((code) => ({ value: code, label: ACTION_LABELS[code] ?? code })),
    subjectTypes: subjectTypes.sort().map((code) => ({ value: code, label: SUBJECT_LABELS[code] ?? code })),
    actors: [...actors.values()].map((u) => ({ value: String(u._id), label: `${u.fullName} (${u.username})` })).sort((a, b) => a.label.localeCompare(b.label)),
  };
}

export async function getAuditLog(user, id) {
  requirePermission(user, "audit_log:read");
  if (!/^[a-f\d]{24}$/i.test(id)) throw notFoundError("Không tìm thấy bản ghi nhật ký");
  const event = await AuditLog.findById(id).lean();
  if (!event) throw notFoundError("Không tìm thấy bản ghi nhật ký");
  const actors = await actorMap([event.actorId]);
  return { ...dto(event, actors), changes: (event.changes ?? []).map((c) => ({ field: c.field, before: redact(c.before ?? null, c.field), after: redact(c.after ?? null, c.field) })) };
}
