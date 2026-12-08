import { z } from 'zod';
import { Supplier, Warehouse, Product, Uom, SystemEvent } from '../../models/runtime.js';
import { findPurchase } from '../../shared/utils/purchase-core.js';
import { requirePermission } from '../../shared/utils/access.js';
import { ApiError, validationError } from '../../shared/utils/ApiError.js';
import { hash } from '../../shared/utils/document-command.js';
import { sendMail } from '../../shared/utils/mailer.js';
import { poPermission } from './purchase-order.service.js';

const esc = value => String(value).replace(/[&<>"']/g, ch => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[ch]);
const number = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 6 });
const date = new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'long' });

export function supplierOrderMail(po, supplier, warehouse, products, units) {
  const draft = po.workflowStatus === 'DRAFT';
  const heading = draft ? 'Dự thảo đơn mua hàng' : 'Đơn mua hàng';
  const subject = `Tân Thương · ${heading} ${po.documentNo}`;
  const greeting = `Kính gửi ${supplier.name},`;
  const intro = draft
    ? 'Tân Thương gửi Quý công ty dự thảo dưới đây để đối chiếu số lượng, đơn giá và khả năng cung ứng. Vui lòng chờ đơn chính thức trước khi giao hàng.'
    : po.workflowStatus === 'PARTIAL'
    ? 'Tân Thương đã nhận một phần đơn hàng. Bảng dưới đây ghi số lượng đặt ban đầu để hai bên đối chiếu. Vui lòng xác nhận lịch giao cho phần còn lại.'
    : 'Tân Thương gửi Quý công ty đơn đặt hàng dưới đây. Vui lòng kiểm tra các mặt hàng và lịch giao dự kiến.';
  const delivery = [warehouse.name, warehouse.address].filter(Boolean).join(' · ');
  const expected = date.format(po.header.expectedOn);
  const money = value => number.format(String(value)) + ' ' + po.currency;
  const unit = code => units.get(code) || code;
  const rows = po.items.map(item => [
    [products.get(String(item.productId)), item.productNameSnapshot].filter(Boolean).join(' · '),
    number.format(String(item.enteredQty)) + ' ' + unit(item.enteredUnit),
    money(item.unitPurchasePrice) + '/' + unit(item.priceUnit), money(item.lineAmount),
  ]);
  const columns = ['Mặt hàng', 'Số lượng', 'Đơn giá', 'Thành tiền'];
  const total = money(po.totalAmount);
  const next = `Khi phản hồi email này, vui lòng giữ mã ${po.documentNo} trong tiêu đề và xác nhận ngày có thể giao. Nếu có mặt hàng cần điều chỉnh, xin ghi rõ mặt hàng và số lượng tương ứng.`;
  const text = [subject, '', greeting, intro, '', 'Ngày giao dự kiến: ' + expected, 'Nơi nhận: ' + delivery,
    '', columns.join(' | '), ...rows.map(row => row.join(' | ')), 'Tổng giá trị đơn: ' + total,
    '', next, '', 'Trân trọng,', 'Bộ phận mua hàng · Tân Thương'].join('\n');
  const cells = (values, header = false) => values.map((value, i) => {
    const tag = header ? 'th' : 'td';
    return `<${tag}${header ? ' scope="col"' : ''} style="padding:10px 6px;border-bottom:1px solid #dce3e6;text-align:${i ? 'right' : 'left'};vertical-align:top">${esc(value)}</${tag}>`;
  }).join('');
  const html = `<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0;background:#f1f4f5;color:#20343b;font:15px/1.55 Arial,sans-serif">
<div style="max-width:660px;margin:auto;background:white">
<div style="background:#123b40;color:white;padding:24px"><strong>TÂN THƯƠNG</strong><div style="font-size:13px">Bộ phận mua hàng</div></div>
<div style="padding:22px"><h1 style="margin:0;font-size:24px">${heading}</h1><div style="color:#346767">${esc(po.documentNo)}</div>
<p>${esc(greeting)}</p><p>${intro}</p>
<div style="background:#eef5f4;padding:14px"><strong>Ngày giao dự kiến</strong><br>${esc(expected)}<br><strong>Nơi nhận</strong><br>${esc(delivery)}</div>
<table width="100%" cellspacing="0" style="border-collapse:collapse;margin-top:18px;font-size:13px"><thead><tr>${cells(columns,true)}</tr></thead><tbody>${rows.map(row => '<tr>'+cells(row)+'</tr>').join('')}</tbody></table>
<p style="text-align:right"><strong>Tổng giá trị đơn &nbsp; ${esc(total)}</strong></p><p>${esc(next)}</p>
<p>Trân trọng,<br><strong>Bộ phận mua hàng · Tân Thương</strong></p></div></div></body></html>`;
  return { subject, text, html };
}

export async function previewSupplierEmail(user, id) {
  const po = await findPurchase(id, user, null, { kind: 'PO' });
  requirePermission(user, poPermission(po));
  if (!['DRAFT', 'OPEN', 'PARTIAL'].includes(po.workflowStatus)) throw validationError('Trạng thái đơn không cho phép gửi email');
  const [supplier, warehouse, products, units] = await Promise.all([
    Supplier.findById(po.header.supplierId).select('name email status').lean(),
    Warehouse.findById(po.header.warehouseId).select('name address').lean(),
    Product.find({ _id: { $in: po.items.map(item => item.productId) } }).select('sku').lean(),
    Uom.find({ code: { $in: po.items.flatMap(item => [item.enteredUnit, item.priceUnit]) } }).select('code name').lean(),
  ]);
  if (supplier?.status !== 'ACTIVE' || !warehouse) throw validationError('Kiểm tra lại nhà cung cấp và kho nhận của đơn');
  const to = supplier.email?.trim();
  if (!z.string().email().safeParse(to).success || /[,;\r\n]/.test(to)) throw validationError('Hãy cập nhật địa chỉ email hợp lệ trong hồ sơ nhà cung cấp.');
  const mail = supplierOrderMail(po, supplier, warehouse, new Map(products.map(p => [String(p._id), p.sku])), new Map(units.map(u => [u.code,u.name])));
  return { to, ...mail, version: po.version, fingerprint: hash([po._id, po.version, to, mail]) };
}

export async function sendSupplierEmail(user, id, { fingerprint, operationKey }) {
  const preview = await previewSupplierEmail(user, id);
  if (preview.fingerprint !== fingerprint) throw new ApiError(409, 'Đơn hàng hoặc thông tin nhận thư đã thay đổi. Hãy mở lại bản xem trước.');
  const filter = { eventKey: hash([String(user._id), id, operationKey]), handlerCode: 'SUPPLIER_ORDER_EMAIL' };
  let event;
  try {
    event = await SystemEvent.create({ ...filter, eventType: 'SEND_SUPPLIER_ORDER_EMAIL', sourceType: 'purchase_orders', sourceId: id,
      sourceVersion: preview.version, occurredAt: new Date(), status: 'PROCESSING', attempts: 1, payloadVersion: 1,
      payload: { actorId: user._id, to: preview.to, fingerprint } });
  } catch (error) {
    if (error.code !== 11000) throw error;
    const prior = await SystemEvent.findOne(filter).lean();
    if (prior?.payload.fingerprint === fingerprint && prior.status === 'COMPLETED') return { to: preview.to };
    throw new ApiError(409, prior?.status === 'FAILED' ? 'Lần gửi trước thất bại. Mở lại bản xem trước để gửi lại.' : 'Yêu cầu gửi này đã được tiếp nhận. Vui lòng kiểm tra trước khi gửi lại.');
  }
  try {
    await sendMail({ ...preview, messageId: '<' + filter.eventKey + '@wmsd.tanthuong.workers.dev>' });
  } catch (error) {
    await SystemEvent.updateOne({ _id: event._id }, { $set: { status: 'FAILED', lastErrorCode: 'MAIL_SEND_FAILED' } });
    throw error;
  }
  await SystemEvent.updateOne({ _id: event._id }, { $set: { status: 'COMPLETED', completedAt: new Date() } });
  return { to: preview.to };
}
