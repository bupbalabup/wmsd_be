import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import * as models from '../../../src/models/runtime.js';
import * as po from '../../../src/modules/purchase-orders/purchase-order.commands.js';
import { getReplenishmentOptions } from '../../../src/modules/replenishments/replenishment.commands.js';
import { getPurchaseOrder, listPurchaseOrders, purchaseOrderQuantities } from '../../../src/modules/purchase-orders/purchase-order.service.js';
import { cancelDraft } from '../../../src/shared/utils/purchase-core.js';
import { createInspection, confirmInspection } from '../../../src/modules/goods-inspections/goods-inspection.service.js';
import { postReceipt } from '../../../src/modules/goods-receipts/purchase-receipt.service.js';
import { reverseReceipt } from '../../../src/modules/stock-reversals/stock-reversal.service.js';
import {
  approveRequest, commandInput, createProduct, createPurchasingFixture, createRequest, createWarehouse,
  dateInSaigon, id, key, purchaseInput, purchasingEnabled, requestLine,
  createCartonLot,
  startPurchasingDatabase, stopPurchasingDatabase,
} from '../../fixtures/purchasing.js';

jest.setTimeout(30_000);
const suite = purchasingEnabled ? describe : describe.skip;

suite('PurchaseOrder (Report 5.1)', () => {
  let fixture;

  beforeAll(startPurchasingDatabase);
  afterAll(stopPurchasingDatabase);
  beforeEach(async () => { fixture = await createPurchasingFixture(); });

  const loadOrder = (orderId) => models.PurchaseOrder.findById(orderId).orFail();
  const create = (request, fields) => po.createPurchaseOrder(fixture.accountant, purchaseInput(fixture, request, fields));
  const confirm = (order) => po.confirmPurchaseOrder(fixture.accountant, id(order), commandInput(order));
  const close = (order, qtyBase) => po.closeRemainder(fixture.accountant, id(order), commandInput(order, {
    reason: 'Supplier cannot deliver the remainder',
    lines: [{ poLineId: id(order.items[0]), qtyBase }],
  }));
  const reopen = (order) => po.reopenPurchaseOrder(fixture.accountant, id(order), commandInput(order, {
    reason: 'Receive the corrected delivery',
  }));
  const cancel = (order) => po.cancelPurchaseOrder(fixture.accountant, id(order), commandInput(order, {
    reason: 'Wrong supplier',
  }));

  async function draftOrder(request) {
    request ??= await approveRequest(fixture);
    const created = await create(request);
    return loadOrder(created.id);
  }

  async function openOrder() {
    const order = await draftOrder();
    await confirm(order);
    return loadOrder(id(order));
  }

  function lineInput(request, changes) {
    const { lines: [line] } = purchaseInput(fixture, request);
    return { ...line, ...changes };
  }

  function editInput(order, request, lines) {
    const { creationKey, ...fields } = purchaseInput(fixture, request);
    return commandInput(order, { ...fields, lines });
  }

  async function inspect(order, quantity) {
    const [lot, location] = await Promise.all([
      models.ProductBatch.create({
        productId: fixture.product._id,
        manufacturerLot: 'B1',
        identificationStatus: 'VERIFIED',
        piecesPerCarton: 4,
        cartonLengthMm: '620',
        cartonWidthMm: '620',
        cartonHeightMm: '50',
      }),
      models.WarehouseLocation.create({
        warehouseId: fixture.warehouse._id,
        code: 'IN',
        locationType: 'RECEIVING',
        usableLengthMm: '5000',
        usableWidthMm: '5000',
      }),
    ]);
    const created = await createInspection(fixture.worker, id(order), {
      creationKey: key(),
      expectedPoVersion: order.version,
      arrivedAt: new Date().toISOString(),
      lines: [{
        poLineId: id(order.items[0]),
        lotId: id(lot),
        enteredUnit: 'PIECE',
        enteredQty: quantity,
        qualityCode: 'GOOD',
        ownershipDecision: 'ACCEPT',
        packagingCondition: 'LOOSE',
      }],
    });
    const inspection = await models.GoodsInspection.findById(created.id).orFail();
    return { inspection, location };
  }

  async function receive(order, quantity) {
    return postInspection(order, await inspect(order, quantity));
  }

  async function postInspection(order, { inspection, location }) {
    const confirmed = await confirmInspection(fixture.worker, id(inspection), commandInput(inspection, {
      expectedPoVersion: order.version,
      destinations: [{ inspectionItemId: id(inspection.items[0]), locationId: id(location) }],
    }));
    const reference = confirmed.resultRefs.find((ref) => ref.documentType === 'goods_receipts');
    const draft = await models.PurchaseReceipt.findById(reference.documentId).orFail();
    const current = await loadOrder(id(order));
    await postReceipt(fixture.worker, id(draft), commandInput(draft, { expectedPoVersion: current.version }));
    return models.PurchaseReceipt.findById(draft._id).orFail();
  }

  async function partialOrder() {
    const order = await openOrder();
    const receipt = await receive(order, '6');
    return { order: await loadOrder(id(order)), receipt };
  }

  test('UTC-PO-001 creates a numbered draft PO with the RR source and total', async () => {
    const request = await approveRequest(fixture);
    const order = await draftOrder(request);
    expect(order.workflowStatus).toBe('DRAFT');
    expect(order.documentNo).toMatch(new RegExp(`^ĐMH-${fixture.warehouse.code}-\\d{6}-\\d{6}$`));
    expect(id(order)).toBe(order.documentNo);
    expect(String(order.replenishmentRequestId)).toBe(id(request));
    expect(String(order.totalAmount)).toBe('500000');
  });

  test('UTC-PO-002 permits the smallest whole-carton order covering the approval', async () => {
    const request = await approveRequest(fixture);
    const receipt = await create(request, { lines: [
      lineInput(request, { uomCode: 'BOX', enteredQty: '3', unitPurchasePrice: '200000' }),
    ] });
    const order = await loadOrder(receipt.id);
    expect(order.workflowStatus).toBe('DRAFT');
    expect(order.items[0].enteredUnit).toBe('BOX');
    expect(String(order.items[0].qtyBase)).toBe('12');
  });

  test.each([
    ['UTC-PO-003', 'four cartons against an approval of ten pieces', 'BOX', '4', '200000', 'Sản phẩm hoặc lượng PO vượt nguồn được duyệt'],
    ['UTC-PO-004', 'eleven pieces against an approval of ten', 'PIECE', '11', '50000', 'Sản phẩm hoặc lượng PO vượt nguồn được duyệt'],
    ['UTC-PO-010', 'a fractional carton', 'BOX', '1.5', '200000', 'Số thùng phải là số nguyên'],
  ])('%s rejects %s', async (_caseId, _title, uomCode, enteredQty, unitPurchasePrice, message) => {
    const request = await approveRequest(fixture);
    await expect(create(request, { lines: [lineInput(request, { uomCode, enteredQty, unitPurchasePrice })] }))
      .rejects.toMatchObject({ statusCode: 400, message });
    expect(await models.PurchaseOrder.exists({ replenishmentRequestId: request._id })).toBeNull();
  });

  test('uses the same area price factor for options and writes, ignoring lot-only conversions', async () => {
    const area = await models.Uom.findOne({ code: 'M2' });
    const conversion = {
      productId: fixture.product._id, uomId: area._id, basePerUnit: '4',
      validFrom: new Date('2020-01-01'), version: 1, verificationReference: 'Test',
    };
    const priceFactor = async () => {
      const options = await getReplenishmentOptions(fixture.accountant, 'FILTER', undefined, true);
      return options.products.find(row => row.id === id(fixture.product)).priceUnits.find(unit => unit.code === 'M2');
    };
    expect(await priceFactor()).toMatchObject({ priceUnitsPerBase: '0.36' });
    const options = await getReplenishmentOptions(fixture.accountant, 'FILTER', undefined, true);
    expect(options.products.find(row => row.id === id(fixture.product)).defaultPriceUnit).toBe('M2');
    await models.Conversion.create({ ...conversion, productBatchId: new models.Conversion()._id });
    expect(await priceFactor()).toMatchObject({ priceUnitsPerBase: '0.36' });
    const request = await approveRequest(fixture);
    const payload = purchaseInput(fixture, request, {
      lines: [lineInput(request, { uomCode: 'BOX', enteredQty: '3', priceUnit: 'M2', unitPurchasePrice: '200000' })],
    });
    const created = await po.createPurchaseOrder(fixture.accountant, payload);
    expect(String((await loadOrder(created.id)).totalAmount)).toBe('864000');
    await expect(po.createPurchaseOrder(fixture.accountant, {
      ...payload, lines: [{ ...payload.lines[0], priceUnit: 'PIECE' }],
    })).rejects.toMatchObject({ statusCode: 409 });
    await models.Conversion.create(conversion);
    expect(await priceFactor()).toMatchObject({ priceUnitsPerBase: '0.25' });
    const order = await loadOrder(created.id);
    await expect(po.updatePurchaseOrder(fixture.accountant, created.id, editInput(order, request, [
      lineInput(request, { id: id(order.items[0]), enteredQty: '10', priceUnit: 'BOX' }),
    ]))).rejects.toMatchObject({ statusCode: 400 });
    await po.updatePurchaseOrder(fixture.accountant, created.id, editInput(order, request, [
      lineInput(request, { id: id(order.items[0]), enteredQty: '10', priceUnit: 'M2', unitPurchasePrice: '200000' }),
    ]));
    expect(String((await loadOrder(created.id)).totalAmount)).toBe('500000');
  });

  test('UTC-PO-005 rejects an unapproved source RR', async () => {
    const approved = await approveRequest(fixture);
    const product = await createProduct();
    const submitted = await createRequest(fixture, {
      action: 'SUBMIT',
      lines: [requestLine(fixture, { productId: id(product) })],
    });
    await expect(create(approved, { lines: [
      lineInput(approved, { rrLineId: id(submitted.items[0]), enteredQty: '5', unitPurchasePrice: '1' }),
    ] })).rejects.toMatchObject({ statusCode: 400, message: 'Một PO phải thuộc một RR đã duyệt và cùng kho' });
  });

  test('UTC-PO-006 rejects a second PO exceeding the approved quantity of an already-ordered RR line', async () => {
    const request = await approveRequest(fixture);
    await draftOrder(request);
    await expect(create(request)).rejects.toMatchObject({ statusCode: 400, message: 'Dòng yêu cầu bổ sung đã được lập đủ đơn mua' });
    expect(await models.PurchaseOrder.countDocuments({ replenishmentRequestId: request._id })).toBe(1);
  });

  test('UTC-PO-007 rejects a suspended supplier', async () => {
    await fixture.supplier.updateOne({ status: 'SUSPENDED' });
    const request = await approveRequest(fixture);
    await expect(create(request)).rejects.toMatchObject({
      statusCode: 400, message: 'Kho hoặc nhà cung cấp không hoạt động',
    });
  });

  test('UTC-PO-008 rejects an expected delivery date in the past', async () => {
    const request = await approveRequest(fixture);
    await expect(create(request, { expectedOn: `${dateInSaigon(-1)}T00:00:00+07:00` }))
      .rejects.toMatchObject({ statusCode: 400, message: 'Ngày dự kiến giao không được trước hôm nay' });
  });

  test('UTC-PO-009 rejects two lines from the same approved RR line', async () => {
    const request = await approveRequest(fixture);
    const line = lineInput(request, { enteredQty: '5' });
    await expect(create(request, { lines: [line, { ...line }] }))
      .rejects.toMatchObject({ statusCode: 400, message: 'Gộp lượng của cùng dòng RR' });
  });

  test('UTC-PO-011 edits the draft quantity and unit price and recalculates the total', async () => {
    const request = await approveRequest(fixture);
    const order = await draftOrder(request);
    const payload = editInput(order, request, [
      lineInput(request, { id: id(order.items[0]), enteredQty: '8', unitPurchasePrice: '55000' }),
    ]);
    await expect(po.updatePurchaseOrder(fixture.accountant, id(order), payload)).resolves.toMatchObject({ version: 2 });
    const updated = await loadOrder(id(order));
    expect(id(updated.items[0])).toBe(id(order.items[0]));
    expect(String(updated.items[0].qtyBase)).toBe('8');
    expect(String(updated.totalAmount)).toBe('440000');
  });

  test('UTC-PO-012 rejects editing an open PO', async () => {
    const request = await approveRequest(fixture);
    const draft = await draftOrder(request);
    await confirm(draft);
    const order = await loadOrder(id(draft));
    const payload = editInput(order, request, [lineInput(request, { id: id(order.items[0]) })]);
    await expect(po.updatePurchaseOrder(fixture.accountant, id(order), payload))
      .rejects.toMatchObject({ statusCode: 400, message: 'Chỉ sửa trực tiếp PO nháp' });
  });

  test('UTC-PO-013 rejects changing the source RR of a draft PO', async () => {
    const order = await draftOrder();
    const product = await createProduct();
    const other = await approveRequest(fixture, { lines: [requestLine(fixture, { productId: id(product) })] });
    const payload = editInput(order, other, [lineInput(other)]);
    await expect(po.updatePurchaseOrder(fixture.accountant, id(order), payload))
      .rejects.toMatchObject({ statusCode: 400, message: 'Không đổi RR nguồn của PO' });
  });

  test('UTC-PO-014 rejects an edit based on an older version', async () => {
    const request = await approveRequest(fixture);
    const order = await draftOrder(request);
    const line = lineInput(request, { id: id(order.items[0]), enteredQty: '8' });
    await po.updatePurchaseOrder(fixture.accountant, id(order), editInput(order, request, [line]));
    await expect(po.updatePurchaseOrder(fixture.accountant, id(order), editInput(order, request, [line])))
      .rejects.toMatchObject({
        statusCode: 409, message: 'Chứng từ đã thay đổi, hãy tải lại', details: { currentVersion: 2 },
      });
  });

  test('UTC-PO-015 confirms a valid draft and records its issue time', async () => {
    const draft = await draftOrder();
    await expect(confirm(draft)).resolves.toMatchObject({ workflowStatus: 'OPEN', version: 2 });
    expect((await loadOrder(id(draft))).header.issuedAt).toBeInstanceOf(Date);
  });

  test('UTC-PO-016 rejects confirming an already open PO with a fresh key', async () => {
    const order = await openOrder();
    await expect(confirm(order)).rejects.toMatchObject({ statusCode: 400, message: 'PO không phải nháp có dòng hàng' });
  });

  test('UTC-PO-017 rejects confirmation when the supplier becomes suspended after drafting', async () => {
    const draft = await draftOrder();
    await fixture.supplier.updateOne({ status: 'SUSPENDED' });
    await expect(confirm(draft)).rejects.toMatchObject({ statusCode: 400, message: 'NCC đã ngừng hoạt động' });
    expect((await loadOrder(id(draft))).workflowStatus).toBe('DRAFT');
  });

  test('UTC-PO-018 rejects confirmation when the product becomes inactive after drafting', async () => {
    const draft = await draftOrder();
    await fixture.product.updateOne({ isActive: false });
    await expect(confirm(draft)).rejects.toMatchObject({ statusCode: 400, message: 'Sản phẩm đã ngừng hoạt động' });
    expect((await loadOrder(id(draft))).workflowStatus).toBe('DRAFT');
  });

  test('UTC-PO-019 reschedules a PO and records the previous and new date in the audit log', async () => {
    const order = await openOrder();
    const expectedOn = new Date(`${dateInSaigon(7)}T00:00:00+07:00`).toISOString();
    const input = commandInput(order, { expectedOn, reason: 'Supplier delay' });
    const result = await po.rescheduleExpectedOn(fixture.accountant, id(order), input);
    expect((await loadOrder(id(order))).header.expectedOn.toISOString()).toBe(expectedOn);
    const audit = await models.AuditLog.findOne({
      subjectId: order._id, action: 'RESCHEDULE_PO_EXPECTED_ON', versionAfter: result.version,
    }).orFail();
    expect(audit.reason).toBe(input.reason);
    expect(audit.changes[0]).toMatchObject({
      field: 'header.expectedOn', before: order.header.expectedOn.toISOString(), after: expectedOn,
    });
  });

  test('UTC-PO-020 rejects rescheduling a draft', async () => {
    const draft = await draftOrder();
    await expect(po.rescheduleExpectedOn(fixture.accountant, id(draft), commandInput(draft, {
      expectedOn: `${dateInSaigon(7)}T00:00:00+07:00`, reason: 'Supplier delay',
    }))).rejects.toMatchObject({ statusCode: 400, message: 'PO không còn mở' });
  });

  test('UTC-PO-021 closes a PO when all of its unreceived quantity is short-closed', async () => {
    const { order } = await partialOrder();
    await expect(close(order, '4')).resolves.toMatchObject({ workflowStatus: 'CLOSED' });
    const saved = await loadOrder(id(order));
    expect(saved.header.closedAt).toBeInstanceOf(Date);
    expect(String(saved.items[0].cancelledRemainderQtyBase)).toBe('4');
    const [quantity] = await purchaseOrderQuantities(saved);
    expect(quantity).toMatchObject({ receivedQtyBase: '6', outstandingQtyBase: '0' });
  });

  test('UTC-PO-022 leaves a partially received PO open when some quantity remains', async () => {
    const { order } = await partialOrder();
    await expect(close(order, '2')).resolves.toMatchObject({ workflowStatus: 'PARTIAL' });
    const saved = await loadOrder(id(order));
    expect(String(saved.items[0].cancelledRemainderQtyBase)).toBe('2');
    const [quantity] = await purchaseOrderQuantities(saved);
    expect(quantity.outstandingQtyBase).toBe('2');
  });

  test('UTC-PO-023 rejects short-closing more than the outstanding quantity', async () => {
    const { order } = await partialOrder();
    await expect(close(order, '5')).rejects.toMatchObject({
      statusCode: 400, message: 'Lượng chốt thiếu vượt phần chưa cam kết',
    });
  });

  test('UTC-PO-024 rejects short-closing quantity held by a draft inspection', async () => {
    const order = await openOrder();
    const { inspection } = await inspect(order, '4');
    expect(inspection.workflowStatus).toBe('DRAFT');
    await expect(close(await loadOrder(id(order)), '1')).rejects.toMatchObject({
      statusCode: 400, message: 'PO còn phiếu kiểm nhận nháp. Xác nhận hoặc hủy phiếu kiểm trước khi chốt thiếu',
    });
  });

  test('UTC-PO-025 reopens a short-closed PO after reversing its only receipt', async () => {
    const { order, receipt } = await partialOrder();
    const closed = await close(order, '4');
    await reverseReceipt(fixture.worker, id(receipt), commandInput(receipt, {
      expectedPoVersion: closed.version,
      reason: 'Incorrect delivery receipt',
    }));
    const reversed = await loadOrder(id(order));
    expect(reversed.workflowStatus).toBe('CLOSED');
    await expect(reopen(reversed)).resolves.toMatchObject({ workflowStatus: 'OPEN' });
    const saved = await loadOrder(id(order));
    expect(saved.header.closedAt).toBeUndefined();
    expect(String(saved.items[0].cancelledRemainderQtyBase)).toBe('4');
    const [quantity] = await purchaseOrderQuantities(saved);
    expect(quantity).toMatchObject({ receivedQtyBase: '0', outstandingQtyBase: '6' });
  });

  test('UTC-PO-026 rejects reopening a PO that is already open', async () => {
    const order = await openOrder();
    await expect(reopen(order)).rejects.toMatchObject({ statusCode: 400, message: 'PO không ở trạng thái đã đóng' });
  });

  test('UTC-PO-027 rejects reopening a closed PO with nothing outstanding', async () => {
    const { order } = await partialOrder();
    await close(order, '4');
    await expect(reopen(await loadOrder(id(order)))).rejects.toMatchObject({
      statusCode: 400, message: 'PO không có lượng chưa nhận để mở lại',
    });
  });

  test('UTC-PO-028 cancels an open PO with no receiving work and frees its RR for a new PO', async () => {
    const request = await approveRequest(fixture);
    const draft = await draftOrder(request);
    await confirm(draft);
    const order = await loadOrder(id(draft));
    await expect(cancel(order)).resolves.toMatchObject({ workflowStatus: 'CANCELLED' });
    const saved = await loadOrder(id(order));
    expect(saved.replenishmentRequestId).toBeUndefined();
    const replacement = await create(request);
    expect(replacement).toMatchObject({ workflowStatus: 'DRAFT' });
    expect(replacement.id).not.toBe(id(order));
  });

  test('UTC-PO-029 rejects cancellation when a draft inspection and arrival are linked', async () => {
    const order = await openOrder();
    await inspect(order, '4');
    await expect(cancel(await loadOrder(id(order)))).rejects.toMatchObject({
      statusCode: 400, message: 'PO đã có chứng từ nhận hàng liên kết',
    });
  });

  test('UTC-PO-030 rejects cancellation of a partially received PO', async () => {
    const { order } = await partialOrder();
    await expect(cancel(order)).rejects.toMatchObject({
      statusCode: 400, message: 'Chỉ hủy PO nháp hoặc PO đã phát hành chưa nhận hàng',
    });
  });

  test('UTC-PO-031 inherits the RR carton factor and spec when the PO keeps the RR unit', async () => {
    const request = await approveRequest(fixture, { lines: [requestLine(fixture, { enteredUnit: 'BOX', enteredQty: '10' })] });
    await createCartonLot(fixture, 'LOT-AFTER-RR', 5, { validFrom: new Date(2000) });
    const created = await create(request, { lines: [lineInput(request, { uomCode: 'BOX', enteredQty: '10' })] });
    const [line] = (await loadOrder(created.id)).items;
    expect(String(line.baseUnitsPerUnit)).toBe('4');
    expect(String(line.qtyBase)).toBe('40');
    expect(String(line.packagingSnapshot.baseUnitsPerPackage)).toBe('4');
    expect(line.packagingSnapshot.outerLengthMm).toBeUndefined();
    expect(line.lotId).toBeUndefined();
  });

  test('UTC-PO-032 stores the newest lot carton when the unit changes and keeps it on later edits', async () => {
    const request = await approveRequest(fixture, { lines: [requestLine(fixture, { enteredQty: '20' })] });
    await createCartonLot(fixture, 'LOT-AT-ORDER', 5, { validFrom: new Date(2000), outerLengthMm: '630' });
    const carton = { uomCode: 'BOX', enteredQty: '4' };
    const created = await create(request, { lines: [lineInput(request, carton)] });
    const order = await loadOrder(created.id);
    await createCartonLot(fixture, 'LOT-LATER', 10, { validFrom: new Date(3000) });
    await po.updatePurchaseOrder(fixture.accountant, created.id, editInput(order, request, [
      lineInput(request, { ...carton, id: id(order.items[0]) }),
    ]));
    const [line] = (await loadOrder(created.id)).items;
    expect(line.lotId).toBeUndefined();
    expect(String(line.baseUnitsPerUnit)).toBe('5');
    expect(String(line.qtyBase)).toBe('20');
    expect(String(line.packagingSnapshot.baseUnitsPerPackage)).toBe('5');
    expect(String(line.packagingSnapshot.outerLengthMm)).toBe('630');
  });

  // 02/12/2026 (QĐ-03 sửa lại): the lot stays on the RR line and never reaches the PO.
  test('UTC-PO-033 never copies the RR lot to the PO, even when the PO keeps the RR unit', async () => {
    const lot = await createCartonLot(fixture, 'LOT-ON-RR', 4, { validFrom: new Date(2000) });
    const request = await approveRequest(fixture, { lines: [requestLine(fixture, {
      enteredUnit: 'BOX', enteredQty: '2', lotId: id(lot),
    })] });
    expect(String(request.items[0].lotId)).toBe(id(lot));
    const created = await create(request, { lines: [lineInput(request, { uomCode: 'BOX', enteredQty: '2' })] });
    const order = await loadOrder(created.id);
    expect(order.items[0].lotId).toBeUndefined();
    await po.updatePurchaseOrder(fixture.accountant, created.id, editInput(order, request, [
      lineInput(request, { id: id(order.items[0]), uomCode: 'BOX', enteredQty: '2' }),
    ]));
    expect((await loadOrder(created.id)).items[0].lotId).toBeUndefined();
  });

  // QĐ-07: an issued PO with no live receiving work goes back to draft, is edited and issued again.
  const returnToDraft = (order, reason = 'Supplier changed the price') =>
    po.returnPurchaseOrderToDraft(fixture.accountant, id(order), commandInput(order, { reason }));

  test('UTC-PO-034 returns an open PO without arrivals to draft, then edits and re-issues it', async () => {
    const request = await approveRequest(fixture);
    const draft = await draftOrder(request);
    await confirm(draft);
    const order = await loadOrder(id(draft));
    expect((await getPurchaseOrder(fixture.accountant, id(order))).returnableToDraft).toBe(true);

    const result = await returnToDraft(order);
    expect(result).toMatchObject({ workflowStatus: 'DRAFT', version: order.version + 1 });
    const returned = await loadOrder(id(order));
    expect(returned.workflowStatus).toBe('DRAFT');
    expect(returned.header.issuedAt).toBeUndefined();
    expect(returned.documentNo).toBe(order.documentNo);
    expect(String(returned.replenishmentRequestId)).toBe(id(request));
    const audit = await models.AuditLog.findOne({
      subjectId: order._id, action: 'RETURN_PURCHASE_ORDER_TO_DRAFT',
    }).orFail();
    expect(audit.reason).toBe('Supplier changed the price');
    expect((await getPurchaseOrder(fixture.accountant, id(order))).returnableToDraft).toBe(false);

    await po.updatePurchaseOrder(fixture.accountant, id(order), editInput(returned, request, [
      lineInput(request, { id: id(returned.items[0]), unitPurchasePrice: '45000' }),
    ]));
    const edited = await loadOrder(id(order));
    expect(String(edited.totalAmount)).toBe('450000');
    await expect(confirm(edited)).resolves.toMatchObject({ workflowStatus: 'OPEN' });
    expect((await loadOrder(id(order))).header.issuedAt).toBeInstanceOf(Date);
  });

  test('UTC-PO-035 replays a repeated return-to-draft and refuses a stale version', async () => {
    const order = await openOrder();
    const input = commandInput(order, { reason: 'Wrong price' });
    const first = await po.returnPurchaseOrderToDraft(fixture.accountant, id(order), input);
    await expect(po.returnPurchaseOrderToDraft(fixture.accountant, id(order), input))
      .resolves.toMatchObject({ id: first.id, version: first.version });
    await expect(returnToDraft(order)).rejects.toMatchObject({ statusCode: 409 });
  });

  test('UTC-PO-036 refuses to return a PO that is still a draft', async () => {
    const draft = await draftOrder();
    await expect(returnToDraft(draft)).rejects.toMatchObject({ statusCode: 400 });
  });

  test('UTC-PO-041 refuses to return an open PO with a live arrival to draft', async () => {
    const order = await openOrder();
    await inspect(order, '4');
    const linked = await loadOrder(id(order));
    expect((await getPurchaseOrder(fixture.accountant, id(linked))).returnableToDraft).toBe(false);
    await expect(returnToDraft(linked)).rejects.toMatchObject({ statusCode: 400 });
    expect((await loadOrder(id(order))).workflowStatus).toBe('OPEN');
  });

  test('UTC-PO-037 returns an open PO to draft once its only arrival is cancelled', async () => {
    const order = await openOrder();
    const { inspection } = await inspect(order, '4');
    await cancelDraft(fixture.worker, id(inspection), 'INSPECTION', commandInput(inspection, {
      expectedPoVersion: (await loadOrder(id(order))).version, reason: 'Wrong truck',
    }));
    expect((await models.GoodsArrival.findById(inspection.header.arrivalId).orFail()).workflowStatus).toBe('CANCELLED');
    const current = await loadOrder(id(order));
    expect((await getPurchaseOrder(fixture.accountant, id(current))).returnableToDraft).toBe(true);
    await expect(returnToDraft(current)).resolves.toMatchObject({ workflowStatus: 'DRAFT' });
  });

  test('UTC-PO-038 refuses return-to-draft after a short closure', async () => {
    const shortClosed = await openOrder();
    await close(shortClosed, '4');
    const closedPart = await loadOrder(id(shortClosed));
    expect(String(closedPart.items[0].cancelledRemainderQtyBase)).toBe('4');
    expect((await getPurchaseOrder(fixture.accountant, id(closedPart))).returnableToDraft).toBe(false);
    await expect(returnToDraft(closedPart)).rejects.toMatchObject({ statusCode: 400 });
  });

  test('UTC-PO-042 refuses return-to-draft for a partially received PO', async () => {
    const { order: partial } = await partialOrder();
    expect(partial.workflowStatus).toBe('PARTIAL');
    expect((await getPurchaseOrder(fixture.accountant, id(partial))).returnableToDraft).toBe(false);
    await expect(returnToDraft(partial)).rejects.toMatchObject({ statusCode: 400 });
  });

  test('UTC-PO-043 refuses return-to-draft when a draft GR exists or the source RR is no longer approved', async () => {
    const withReceipt = await openOrder();
    const { inspection, location } = await inspect(withReceipt, '4');
    await confirmInspection(fixture.worker, id(inspection), commandInput(inspection, {
      expectedPoVersion: withReceipt.version,
      destinations: [{ inspectionItemId: id(inspection.items[0]), locationId: id(location) }],
    }));
    const openWithGr = await loadOrder(id(withReceipt));
    expect(openWithGr.workflowStatus).toBe('OPEN');
    expect((await getPurchaseOrder(fixture.accountant, id(openWithGr))).returnableToDraft).toBe(false);
    await expect(returnToDraft(openWithGr)).rejects.toMatchObject({ statusCode: 400 });

    const secondRequest = await approveRequest(fixture, { lines: [requestLine(fixture, {
      independentNeedConfirmed: true, independentNeedReason: 'Second PO',
    })] });
    const closedDraft = await draftOrder(secondRequest);
    await confirm(closedDraft);
    const closedSource = await loadOrder(id(closedDraft));
    await models.ReplenishmentRequest.updateOne({ _id: closedSource.replenishmentRequestId }, { workflowStatus: 'CLOSED' });
    expect((await getPurchaseOrder(fixture.accountant, id(closedSource))).returnableToDraft).toBe(false);
    await expect(returnToDraft(closedSource)).rejects.toMatchObject({ statusCode: 400 });
  });

  // QĐ-02: a line without its own carton snapshot shows cartons by the newest lot in use.
  async function stock(lot, quantityBase, warehouse = fixture.warehouse) {
    const location = await models.WarehouseLocation.create({
      warehouseId: warehouse._id, code: `ST-${key().slice(-6)}`, locationType: 'STORAGE',
      isPickable: true, usableLengthMm: '5000', usableWidthMm: '5000',
    });
    const point = await models.StockHoldingPoint.create({ type: 'LOCATION', locationId: location._id });
    return models.InventoryBalance.create({
      holdingPointId: point._id, batchId: lot._id, qualityStatus: 'GOOD', ownerType: 'STORE',
      quantityBase, version: 1,
    });
  }
  const createdAt = (lot, time) => models.ProductBatch.collection.updateOne({ _id: lot._id }, { $set: { createdAt: new Date(time) } });

  test('UTC-PO-039 gives a line without a carton snapshot the carton of the newest lot in stock', async () => {
    const used = await createCartonLot(fixture, 'LOT-IN-USE', 6);
    const otherWhLot = await createCartonLot(fixture, 'LOT-OTHER-WH', 8);
    const unused = await createCartonLot(fixture, 'LOT-NEWER-EMPTY', 5);
    await createdAt(used, 1000);
    await createdAt(otherWhLot, 1500);
    await createdAt(unused, 2000);
    const order = await draftOrder();
    const balance = await stock(used, '12');
    const otherWh = await createWarehouse(`WH2${key().slice(-6).toUpperCase()}`);
    await stock(otherWhLot, '24', otherWh);
    expect(order.items[0].packagingSnapshot?.baseUnitsPerPackage).toBeUndefined();

    const detail = await getPurchaseOrder(fixture.accountant, id(order));
    expect(String(detail.items[0].fallbackPiecesPerCarton)).toBe('6');
    const listed = await listPurchaseOrders(fixture.accountant, { page: 1, limit: 10 });
    const row = listed.items.find((item) => item.id === id(order));
    expect(String(row.items[0].fallbackPiecesPerCarton)).toBe('6');

    await models.InventoryBalance.updateOne({ _id: balance._id }, { quantityBase: '0' });
    expect(String((await getPurchaseOrder(fixture.accountant, id(order))).items[0].fallbackPiecesPerCarton)).toBe('5');

    const noLotProduct = await createProduct(`NL-${key().slice(-6)}`);
    const req = await approveRequest(fixture, { lines: [requestLine(fixture, {
      productId: id(noLotProduct), enteredUnit: 'PIECE', enteredQty: '10',
    })] });
    const noLotOrder = await draftOrder(req);
    expect((await getPurchaseOrder(fixture.accountant, id(noLotOrder))).items[0].fallbackPiecesPerCarton).toBeUndefined();
  });

  test('UTC-PO-040 omits the fallback carton when the PO line has its own carton snapshot', async () => {
    await createCartonLot(fixture, 'LOT-ANY', 6);
    const request = await approveRequest(fixture, { lines: [requestLine(fixture, { enteredUnit: 'BOX', enteredQty: '10' })] });
    const created = await create(request, { lines: [lineInput(request, { uomCode: 'BOX', enteredQty: '10' })] });
    const detail = await getPurchaseOrder(fixture.accountant, created.id);
    expect(String(detail.items[0].packagingSnapshot.baseUnitsPerPackage)).toBe('4');
    expect(detail.items[0].fallbackPiecesPerCarton).toBeUndefined();
    expect(detail.items[0].fallbackPackageUnit).toBeUndefined();
  });

  // 06/12/2026 (plan "Đơn vị tính lấy từ danh mục", Phần 1): on Atlas the carton unit's code changed from "Thùng"
  // to "Hộp" while old documents still store "Thùng". A kept unit must use the saved snapshot, not the catalogue.
  async function withRenamedCarton(work) {
    await models.Uom.collection.updateOne({ code: 'BOX' }, { $set: { code: 'HOP' } });
    try {
      return await work();
    } finally {
      await models.Uom.collection.updateOne({ code: 'HOP' }, { $set: { code: 'BOX' } });
    }
  }
  const cartonRequest = (enteredQty = '10') =>
    approveRequest(fixture, { lines: [requestLine(fixture, { enteredUnit: 'BOX', enteredQty })] });

  test('UTC-PO-044 creates a PO that keeps the RR carton unit after that unit code left the catalogue', async () => {
    const request = await cartonRequest();
    await withRenamedCarton(async () => {
      const created = await create(request, { lines: [lineInput(request, { uomCode: 'BOX', enteredQty: '10' })] });
      const [line] = (await loadOrder(created.id)).items;
      expect(line.enteredUnit).toBe('BOX');
      expect(String(line.baseUnitsPerUnit)).toBe('4');
      expect(String(line.qtyBase)).toBe('40');
      expect(String(line.packagingSnapshot.baseUnitsPerPackage)).toBe('4');
    });
  });

  test('UTC-PO-045 edits a draft line that keeps its saved carton unit after that unit code left the catalogue', async () => {
    const request = await cartonRequest();
    const created = await create(request, { lines: [lineInput(request, { uomCode: 'BOX', enteredQty: '10' })] });
    const order = await loadOrder(created.id);
    await withRenamedCarton(async () => {
      await po.updatePurchaseOrder(fixture.accountant, created.id, editInput(order, request, [
        lineInput(request, { id: id(order.items[0]), uomCode: 'BOX', enteredQty: '9' }),
      ]));
    });
    const [line] = (await loadOrder(created.id)).items;
    expect(String(line.qtyBase)).toBe('36');
    expect(String(line.baseUnitsPerUnit)).toBe('4');
  });

  test('UTC-PO-046 still refuses a fractional carton count on a kept carton unit that left the catalogue', async () => {
    const request = await cartonRequest();
    await withRenamedCarton(async () => {
      await expect(create(request, { lines: [lineInput(request, { uomCode: 'BOX', enteredQty: '1.5' })] }))
        .rejects.toMatchObject({ statusCode: 400, message: 'Số thùng phải là số nguyên' });
    });
    expect(await models.PurchaseOrder.exists({ replenishmentRequestId: request._id })).toBeNull();
  });

  test('UTC-PO-047 refuses a newly picked unit missing from the catalogue with the shared unit message', async () => {
    const request = await approveRequest(fixture);
    await expect(create(request, { lines: [lineInput(request, { uomCode: 'NOPE', enteredQty: '10' })] }))
      .rejects.toMatchObject({ statusCode: 400, message: 'Đơn vị NOPE không tồn tại hoặc đã ngừng hoạt động' });
  });

  // 06/12/2026 (plan "Đơn vị tính lấy từ danh mục", Phần 2): every packaging snapshot stores the carton unit's
  // catalogue code (the fixture carton is code BOX, name "Thùng"), never the typed word "Thùng".
  test('UTC-PO-048 stores the catalogue carton code in every snapshot from RR through PO, inspection and receipt to stock', async () => {
    const request = await cartonRequest('3');
    expect(request.items[0].packagingSnapshot.packageUnit).toBe('BOX');
    const created = await create(request, { lines: [lineInput(request, { uomCode: 'BOX', enteredQty: '3' })] });
    expect((await loadOrder(created.id)).items[0].packagingSnapshot.packageUnit).toBe('BOX');
    await confirm(await loadOrder(created.id));
    const order = await loadOrder(created.id);

    const inspected = await inspect(order, '12');
    const [inspectionLine] = inspected.inspection.items;
    expect(inspectionLine.packagingSnapshot.packageUnit).toBe('BOX');
    const receipt = await postInspection(order, inspected);
    expect(receipt.workflowStatus).toBe('POSTED');
    expect(receipt.items[0].packagingSnapshot.packageUnit).toBe('BOX');
    const balance = await models.InventoryBalance.findOne({ batchId: inspectionLine.lotId }).orFail();
    expect(balance.packagingPortions.map((portion) => portion.packagingSnapshot?.packageUnit)).toEqual(['BOX']);
  });

  test('UTC-PO-049 stores the catalogue carton code when a PO line switches a piece RR line to cartons', async () => {
    const request = await approveRequest(fixture);
    const created = await create(request, { lines: [lineInput(request, { uomCode: 'BOX', enteredQty: '3' })] });
    const [line] = (await loadOrder(created.id)).items;
    expect(line.packagingSnapshot.packageUnit).toBe('BOX');
    expect(String(line.packagingSnapshot.baseUnitsPerPackage)).toBe('4');
  });

  test('UTC-PO-050 names the fallback carton unit next to fallbackPiecesPerCarton on detail and list', async () => {
    await createCartonLot(fixture, 'LOT-FALLBACK', 6);
    const order = await draftOrder();
    expect(order.items[0].packagingSnapshot?.baseUnitsPerPackage).toBeUndefined();
    const [detailLine] = (await getPurchaseOrder(fixture.accountant, id(order))).items;
    expect(String(detailLine.fallbackPiecesPerCarton)).toBe('6');
    expect(detailLine.fallbackPackageUnit).toBe('BOX');
    const listed = (await listPurchaseOrders(fixture.accountant, { page: 1, limit: 10 })).items.find((row) => row.id === id(order));
    expect(listed.items[0].fallbackPackageUnit).toBe('BOX');
  });
});
