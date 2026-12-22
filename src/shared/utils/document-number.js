import { escapeRegex } from "./domain.js";
import { validationError } from "./ApiError.js";
import { currentTransactionSession } from "./transaction-context.js";

export const documentTypes = {
  GI_OTHER: ["PXK", "Phiếu xuất khác"],
  CRQ: ["YCKH", "Yêu cầu khách hàng"],
  DS: ["LG", "Lịch giao hàng"],
  WIR: ["YCX", "Yêu cầu xuất kho"],
  OD: ["LGH", "Lệnh giao hàng"],
  GI: ["PXB", "Phiếu xuất bán"],
  PICK: ["LSH", "Lệnh soạn hàng"],
  TO: ["LCV", "Lệnh chuyển vị trí"],
  ITR: ["YCNB", "Yêu cầu chuyển nội bộ"],
  ADJ: ["ĐCKK", "Điều chỉnh kiểm kê"],
  HO: ["BBBG", "Biên bản bàn giao"],
  RR: ["YCBS", "Yêu cầu bổ sung"],
  PO: ["ĐMH", "Đơn mua hàng"],
  ARR: ["HĐK", "Hàng đến kho"],
  INS: ["PKN", "Phiếu kiểm nhận"],
  GR: ["PNM", "Phiếu nhập mua"],
  OTHER: ["PNK", "Phiếu nhập khác"],
  CR: ["ĐTK", "Đề nghị khách trả hàng"],
  CR_GR: ["PNKT", "Nhập khách trả"],
  FD: ["GHTB", "Giao hàng thất bại"],
  FD_GR: ["PNGHTB", "Nhập giao thất bại"],
  SR: ["ĐTNCC", "Đề nghị trả nhà cung cấp"],
  SR_GI: ["PXNCC", "Xuất trả nhà cung cấp"],
  ACK: ["XNNCC", "Xác nhận nhà cung cấp"],
  CRCV: ["PNGH", "Nhập giữ hộ"],
  CREL: ["PXGH", "Xuất giữ hộ"],
  REV: ["PĐN", "Phiếu đảo nhập"],
  SCRAP: ["PHH", "Phiếu hủy hàng"],
  QUALITY: ["PĐCL", "Đổi chất lượng"],
  ST: ["KK", "Đợt kiểm kê"],
  ST_PLAN: ["PAXLKK", "Phương án kiểm kê"],
  ST_SCHEDULE: ["KHKK", "Kế hoạch kiểm kê"],
  OPENING: ["TDK", "Tồn đầu kỳ"],
  INVOICE: ["HĐBH", "Hóa đơn bán hàng"],
  CANCEL: ["HỦYYCKH", "Hủy yêu cầu khách hàng"],
  POD: ["XNGH", "Xác nhận giao hàng"],
  PAY: ["XNTT", "Xác nhận thanh toán"],
};
export const modelDocumentTypes = {
  CustomerRequest: "CRQ",
  DeliverySchedule: "DS",
  WarehouseIssueRequest: "WIR",
  DeliveryOrder: "OD",
  SalesGoodsIssue: "GI",
  TransferOrder: "TO",
  InternalTransferRequirement: "ITR",
  StockAdjustment: "ADJ",
  ReplenishmentRequest: "RR",
  PurchaseOrder: "PO",
  GoodsArrival: "ARR",
  GoodsInspection: "INS",
  PurchaseReceipt: "GR",
  OtherGoodsReceipt: "OTHER",
  GoodsReceipt: "OTHER",
  CustomerReturn: "CR",
  CustomerReturnReceipt: "CR_GR",
  FailedDelivery: "FD",
  FailedDeliveryReceipt: "FD_GR",
  SupplierReturn: "SR",
  SupplierReturnIssue: "SR_GI",
  CustodyReceipt: "CRCV",
  CustodyRelease: "CREL",
  StockReversal: "REV",
  StockScrapRecord: "SCRAP",
  StockQualityChange: "QUALITY",
  Stocktake: "ST",
  StocktakePlan: "ST_SCHEDULE",
  OpeningStock: "OPENING",
};
// Lấy chuỗi ngày YYMMDD theo múi giờ Việt Nam (Asia/Ho_Chi_Minh) để nhúng vào mã chứng từ.
export function numberPeriod(now = new Date()) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Ho_Chi_Minh",
      year: "2-digit",
      month: "2-digit",
      day: "2-digit",
    })
      .formatToParts(now)
      .map((v) => [v.type, v.value]),
  );
  return p.year + p.month + p.day;
}
const shortWarehouseCodeTypes = new Set([
  "ITR",
  "TO",
  "YCNB",
  "LCV",
]);
// Rút gọn mã kho cho một số loại phiếu nội bộ (ví dụ K-GACH-01 -> KG1) và bỏ khoảng trắng để mã phiếu gọn hơn.
function compactUnit(unit) {
  const match = String(unit)
    .trim()
    .toUpperCase()
    .match(/^K-GACH-0?(\d+)$/);
  return match ? `KG${match[1]}` : String(unit).trim().replace(/\s+/g, "");
}
function numberParts(type, unit, period) {
  const normalizedUnit = shortWarehouseCodeTypes.has(type)
    ? compactUnit(unit)
    : unit;
  return {
    unit: normalizedUnit,
    prefix: [type, normalizedUnit, period, ""].join("-"),
  };
}
export function formatDocumentNumber(type, unit, period, sequence) {
  if (!Number.isSafeInteger(sequence) || sequence < 1)
    throw validationError("Số thứ tự phiếu vượt giới hạn");
  return (
    numberParts(type, unit, period).prefix + String(sequence).padStart(6, "0")
  );
}
// No counter collection. The immutable unique document _id arbitrates concurrent
// allocations. The complete transaction is retried on a duplicate coded ID.
export async function nextDocumentFields(
  Model,
  type,
  warehouseId,
  session = currentTransactionSession(),
  now = new Date(),
  embeddedPath,
) {
  if (!session?.inTransaction())
    throw validationError("Cấp mã phiếu phải nằm trong giao dịch");
  const config = documentTypes[type ?? modelDocumentTypes[Model.modelName]];
  if (!config) throw validationError("Loại phiếu chưa hỗ trợ cấp mã");
  const warehouse =
    warehouseId &&
    (await Model.db.model("Warehouse").findById(warehouseId).session(session));
  if (warehouseId && !warehouse)
    throw validationError("Không tìm thấy kho cấp mã");
  if (
    !warehouse &&
    !["CRQ", "DS", "POD", "PAY", "CANCEL", "INVOICE"].includes(type)
  )
    throw validationError("Chứng từ phải có kho cấp mã");
  const unit = warehouse ? warehouse.code : "KD";
  const period = numberPeriod(now),
    parts = numberParts(config[0], unit, period),
    prefix = parts.prefix,
    path = embeddedPath ?? (type === "HO" ? "handovers" : null);
  // Earlier versions used spaced separators and the original warehouse code.
  const patterns = [...new Set([unit, parts.unit])].flatMap((codeUnit) =>
    ["-", " - "].map((separator) => {
      const historicalPrefix = [config[0], codeUnit, period, ""].join(
        separator,
      );
      return new RegExp(`^${escapeRegex(historicalPrefix)}([0-9]+)$`);
    }),
  );
  const numberFilter = { $in: patterns };
  const projection = path
    ? { [path + "._id"]: 1, [path + ".documentNo"]: 1 }
    : { _id: 1 };
  // Embedded documents such as resolution plans keep an ObjectId `_id` and store the allocated number in `documentNo`,
  // so both fields are scanned; root documents still allocate from `_id` alone.
  const query = path
    ? {
        $or: [
          { [path + "._id"]: numberFilter },
          { [path + ".documentNo"]: numberFilter },
        ],
      }
    : { _id: numberFilter };
  const rows = await Model.collection
    .find(query, { session, projection })
    .toArray();
  // Supplier acknowledgements share one printed number series across both shipment types.
  if (type === "ACK") {
    const releases = await Model.db
      .model("CustodyRelease")
      .collection.find(query, { session, projection })
      .toArray();
    rows.push(...releases);
  }
  const codes = path
    ? rows.flatMap((r) => (r[path] ?? []).flatMap((v) => [v._id, v.documentNo]))
    : rows.map((r) => r._id);
  // Retained operation receipts prevent reusing a deleted root document number.
  const operations = Model.db.collection("operation_records");
  const history = await operations
    .find(
      { subjectId: numberFilter },
      { session, projection: { subjectId: 1 } },
    )
    .toArray();
  codes.push(...history.map((r) => r.subjectId));
  let last = 0;
  for (const code of codes) {
    if (typeof code !== "string") continue;
    for (const pattern of patterns) {
      const match = pattern.exec(code);
      if (match) {
        last = Math.max(last, Number(match[1]));
        break;
      }
    }
  }
  if (!Number.isSafeInteger(last))
    throw validationError("Mã phiếu cuối vượt giới hạn");
  session.documentNumbers ??= new Map();
  const scope = Model.collection.name + ":" + prefix;
  const sequence = Math.max(last, session.documentNumbers.get(scope) ?? 0) + 1;
  if (!Number.isSafeInteger(sequence))
    throw validationError("Số thứ tự phiếu vượt giới hạn");
  session.documentNumbers.set(scope, sequence);
  const id = formatDocumentNumber(config[0], unit, period, sequence);
  return { _id: id, documentNo: id };
}
export async function newBusinessDocument(
  Model,
  user,
  header,
  items = [],
  status = "DRAFT",
  note,
  type,
) {
  const warehouseId =
    header.warehouseId ??
    header.sourceWarehouseId ??
    header.requestedWarehouseId ??
    header.warehouseIds?.[0];
  return new Model({
    ...(await nextDocumentFields(
      Model,
      type ?? modelDocumentTypes[Model.modelName],
      warehouseId,
    )),
    workflowStatus: status,
    version: 1,
    createdBy: user._id,
    occurredAt: new Date(),
    header,
    items,
    ...(note != null && { note }),
  });
}

// Sinh mã phiếu đi kèm dùng chung kho, ngày và số thứ tự của chứng từ gốc (chỉ thay tiền tố loại phiếu).
export function pairedDocumentFields(type, order) {
  const config = documentTypes[type];
  if (!config) throw validationError("Loại phiếu chưa hỗ trợ cấp mã");
  // Type prefixes contain no hyphen, so everything from the first one is unit, period and sequence.
  const id = config[0] + order.documentNo.slice(order.documentNo.indexOf("-"));
  return { _id: id, documentNo: id };
}
