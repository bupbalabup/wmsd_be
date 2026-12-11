import { exact } from '../../models/model-utils.js';
import { Customer } from '../../models/runtime.js';
import { notFoundError, validationError } from '../../shared/utils/ApiError.js';
import { findUom, isCartonLine, loadCartonCodes } from '../../shared/utils/conversions.js';
import { checkVersion, command, same, saveVersion } from '../../shared/utils/document-command.js';
import { keepsItemConversion, makeItem } from '../../shared/utils/document-items.js';
import { saigonDateOnly } from '../../shared/utils/domain.js';
import { orderSource } from './sales-read.service.js';

export async function draftHeader(input, saved, session) {
  const unchanged = saved?.neededOn && saigonDateOnly(saved.neededOn) === input.neededOn;
  if (!unchanged && input.neededOn < saigonDateOnly()) {
    throw validationError('Ngày giao dự kiến không được trước hôm nay');
  }
  const customerId = input.customerId === undefined ? saved?.customerId : input.customerId;
  if (input.customerId && !same(input.customerId, saved?.customerId)
      && !await Customer.exists({ _id: customerId }).session(session)) {
    throw validationError('Khách hàng đã chọn không tồn tại');
  }
  return {
    ...(customerId !== undefined && { customerId }),
    customerName: input.customerName,
    customerPhone: input.customerPhone,
    deliveryAddressSnapshot: input.deliveryAddress,
    neededOn: new Date(`${input.neededOn}T00:00:00+07:00`),
  };
}

export async function resolveDraftItem(line, lineNo, session, previous, cartonCodes) {
  // Match RR carton validation even when a saved UOM has left the catalogue.
  const kept = keepsItemConversion(line, previous);
  const enteredUom = await findUom(line.enteredUnit, session, kept ? { allowInactive: true, required: false } : {});
  const carton = kept ? isCartonLine(previous, cartonCodes) : enteredUom.isCarton;
  if (carton && !exact(line.enteredQty).isInteger()) {
    const label = enteredUom?.name?.toLocaleLowerCase('vi-VN');
    throw validationError(label ? `Số ${label} phải là số nguyên` : 'Số lượng đóng gói phải là số nguyên');
  }

  const item = await makeItem(line, lineNo, session, {
    previous, enteredUom, lineKind: 'SALES_ORDER', purchasing: true,
  });
  return { item, carton };
}

export async function buildDraftItems(lines, session, previous = []) {
  const oldById = new Map(previous.map(item => [String(item._id), item]));
  const lineIds = new Set();
  const productIds = new Set();
  const cartonCodes = previous.length ? await loadCartonCodes(session) : undefined;
  const items = [];

  for (const [index, line] of lines.entries()) {
    const old = oldById.get(line.id);
    if (line.id && (!old || lineIds.has(line.id))) {
      throw validationError('Dòng hàng không thuộc đơn hoặc bị trùng');
    }
    if (line.id) lineIds.add(line.id);
    if (productIds.has(line.productId)) {
      throw validationError('Mỗi sản phẩm chỉ nhập một dòng');
    }
    productIds.add(line.productId);

    const { item } = await resolveDraftItem(line, index + 1, session, old, cartonCodes);
    items.push({ ...item, unitSellingPrice: '0', lineAmount: '0', details: {} });
  }
  return items;
}

export async function authorizeDraftReplay(id, actor, session) {
  const order = await orderSource(actor, id, session, { replay: true });
  if (!same(order.createdBy, actor._id)) throw notFoundError();
  return order;
}

export function updateDraftSalesOrder(user, id, input) {
  return command(user, 'UPDATE_SALES_ORDER', 'sales_order:update', id, input, authorizeDraftReplay, async (session, actor) => {
    const order = await authorizeDraftReplay(id, actor, session);
    checkVersion(order, input.expectedVersion);
    const statusBefore = order.workflowStatus;
    if (order.header.flow !== 'SIMPLE' || statusBefore !== 'DRAFT') {
      throw validationError('Đơn không còn ở trạng thái Nháp');
    }

    const header = await draftHeader(input, order.header, session);
    order.items = await buildDraftItems(input.lines, session, order.items);
    order.header.set(header);
    order.note = input.note ?? null;
    order.updatedBy = actor._id;
    return {
      document: await saveVersion(order, input.expectedVersion, session),
      versionBefore: input.expectedVersion,
      statusBefore,
    };
  });
}
