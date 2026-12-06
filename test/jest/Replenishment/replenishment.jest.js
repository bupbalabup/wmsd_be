import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import * as models from '../../../src/models/runtime.js';
import * as rr from '../../../src/modules/replenishments/replenishment.commands.js';
import { getReplenishment, listReplenishments } from '../../../src/modules/replenishments/replenishment.service.js';
import { createPurchaseOrder } from '../../../src/modules/purchase-orders/purchase-order.commands.js';
import {
  approvalLines, approveRequest, commandInput, createCartonLot, createProduct, createPurchasingFixture, createPurchasingUser,
  createRequest, createWarehouse, dateInSaigon, id, key, purchaseInput,
  purchasingEnabled, requestInput, requestLine, reviewInput, startPurchasingDatabase,
  stopPurchasingDatabase,
} from '../../fixtures/purchasing.js';

jest.setTimeout(30_000);
const suite = purchasingEnabled ? describe : describe.skip;

suite('Replenishment (Report 5.1)', () => {
  let fixture;

  beforeAll(startPurchasingDatabase);
  afterAll(stopPurchasingDatabase);
  beforeEach(async () => { fixture = await createPurchasingFixture(); });

  const create = (overrides) => createRequest(fixture, overrides);
  const submit = (request) => rr.submitReplenishment(fixture.worker, id(request), commandInput(request));
  const review = (request, fields) => rr.reviewReplenishment(fixture.owner, id(request), reviewInput(request, fields));
  const cancel = (request, actor = fixture.worker, reason = 'Duplicate request') =>
    rr.cancelReplenishment(actor, id(request), commandInput(request, { reason }));
  const reload = (request) => models.ReplenishmentRequest.findById(request._id).orFail();
  const submitted = (overrides = {}) => create({ action: 'SUBMIT', ...overrides });

  function updateInput(request, overrides = {}) {
    return commandInput(request, {
      warehouseId: id(fixture.warehouse),
      neededOn: dateInSaigon(),
      triggerReason: request.header.triggerReason,
      lines: request.items.map((item) => requestLine(fixture, {
        id: id(item), productId: String(item.productId), enteredQty: String(item.enteredQty),
      })),
      ...overrides,
    });
  }

  async function twoLines() {
    const second = await createProduct();
    return [requestLine(fixture), requestLine(fixture, { productId: id(second) })];
  }

  test('UTC-RR-001 saves a draft and assigns its warehouse document number', async () => {
    const request = await create();
    expect(request.workflowStatus).toBe('DRAFT');
    expect(request.version).toBe(1);
    expect(request.documentNo).toMatch(new RegExp(`^YCBS-${fixture.warehouse.code}-\\d{6}-\\d{6}$`));
    expect(id(request)).toBe(request.documentNo);
    expect(String(request.createdBy)).toBe(id(fixture.worker));
    expect(request.items).toHaveLength(1);
    expect(String(request.items[0].qtyBase)).toBe('10');
  });

  test('UTC-RR-002 submits a new request and captures its snapshots', async () => {
    const request = await submitted();
    expect(request.workflowStatus).toBe('SUBMITTED');
    expect(request.version).toBe(1);
    expect(request.submissions).toHaveLength(1);
    expect(request.submissions[0]).toMatchObject({
      documentVersion: 1,
      warehouseCodeSnapshot: fixture.warehouse.code,
      lines: [expect.objectContaining({
        productSkuSnapshot: fixture.product.sku,
        baseUomCodeSnapshot: 'PIECE',
        enteredUomCodeSnapshot: 'PIECE',
      })],
    });
  });

  test('UTC-RR-003 rejects yesterday as the need date', async () => {
    await expect(create({ neededOn: dateInSaigon(-1) })).rejects.toMatchObject({
      statusCode: 400, message: 'Ngày cần hàng không được trước hôm nay',
    });
  });

  test('UTC-RR-004 rejects an inactive assigned warehouse', async () => {
    await models.Warehouse.updateOne({ _id: fixture.warehouse._id }, { isActive: false });
    await expect(create()).rejects.toMatchObject({ statusCode: 400, message: 'Kho không hợp lệ' });
  });

  test('UTC-RR-005 rejects an active warehouse outside the worker scope', async () => {
    const other = await createWarehouse(`OTHER${key().slice(-6).toUpperCase()}`);
    await expect(create({ warehouseId: id(other) })).rejects.toMatchObject({
      statusCode: 403, message: 'Bạn không được phân công kho này',
    });
  });

  test('UTC-RR-006 rejects a fractional carton', async () => {
    await expect(create({ lines: [requestLine(fixture, { enteredUnit: 'BOX', enteredQty: '2.5' })] }))
      .rejects.toMatchObject({ statusCode: 400, message: 'Số thùng phải là số nguyên' });
  });

  test('UTC-RR-035 converts a carton line without a lot by the newest lot conversion, else the product level', async () => {
    const request = await create({ lines: [requestLine(fixture, { enteredUnit: 'BOX', enteredQty: '3' })] });
    expect(request.items[0].lotId).toBeUndefined();
    expect(String(request.items[0].baseUnitsPerUnit)).toBe('4');
    expect(String(request.items[0].qtyBase)).toBe('12');

    const lotOnly = await createProduct();
    const box = await models.Uom.findOne({ code: 'BOX' }).orFail();
    for (const [lot, pieces, validFrom] of [['LOT-OLD', 6, new Date(1000)], ['LOT-NEW', 8, new Date(2000)]]) {
      const batch = await models.ProductBatch.create({
        productId: lotOnly._id, manufacturerLot: lot, identificationStatus: 'VERIFIED',
        piecesPerCarton: pieces, cartonLengthMm: '620', cartonWidthMm: '620', cartonHeightMm: '50',
      });
      await models.Conversion.create({
        productId: lotOnly._id, productBatchId: batch._id, uomId: box._id, basePerUnit: String(pieces),
        validFrom, version: 1, verificationReference: 'Lot fixture', createdBy: fixture.owner._id,
      });
    }
    const fallback = await create({ lines: [requestLine(fixture, { productId: id(lotOnly), enteredUnit: 'BOX', enteredQty: '3' })] });
    expect(String(fallback.items[0].baseUnitsPerUnit)).toBe('8');
    expect(String(fallback.items[0].qtyBase)).toBe('24');

    // Same validFrom (e.g. bulk catalogue import): options and resolveConversion both break ties by _id descending.
    const sameValidFrom = new Date(3000);
    const tieProduct = await createProduct();
    for (const [lot, pieces] of [['LOT-TIE-A', 6], ['LOT-TIE-B', 10]]) {
      const batch = await models.ProductBatch.create({
        productId: tieProduct._id, manufacturerLot: lot, identificationStatus: 'VERIFIED',
        piecesPerCarton: pieces, cartonLengthMm: '620', cartonWidthMm: '620', cartonHeightMm: '50',
      });
      await models.Conversion.create({
        productId: tieProduct._id, productBatchId: batch._id, uomId: box._id, basePerUnit: String(pieces),
        validFrom: sameValidFrom, version: 1, verificationReference: 'Bulk import tie fixture', createdBy: fixture.owner._id,
      });
    }
    const options = await rr.getReplenishmentOptions(fixture.worker, 'CREATE');
    const tieBox = options.products.find((p) => p.id === id(tieProduct))?.units.find((u) => u.code === 'BOX');
    expect(tieBox?.basePerUnit).toBe('10');
    const tieRequest = await create({ lines: [requestLine(fixture, { productId: id(tieProduct), enteredUnit: 'BOX', enteredQty: '2' })] });
    expect(String(tieRequest.items[0].baseUnitsPerUnit)).toBe('10');
    expect(String(tieRequest.items[0].qtyBase)).toBe('20');

    // Updating a draft to clear lotId on a carton line recalculates the factor and spec from the newest lot conversion.
    const sixLot = await models.ProductBatch.create({
      productId: fixture.product._id, manufacturerLot: 'LOT-CLEAR-6', identificationStatus: 'VERIFIED',
      piecesPerCarton: 6, cartonLengthMm: '620', cartonWidthMm: '620', cartonHeightMm: '50',
    });
    await models.Conversion.create({
      productId: fixture.product._id, productBatchId: sixLot._id, uomId: box._id, basePerUnit: '6',
      validFrom: new Date(4000), version: 1, verificationReference: 'Lot 6 fixture', createdBy: fixture.owner._id,
    });
    const withLot = await create({
      lines: [requestLine(fixture, {
        enteredUnit: 'BOX', enteredQty: '3', lotId: id(sixLot),
        independentNeedConfirmed: true, independentNeedReason: 'Separate draft for lot clear check',
      })],
    });
    expect(String(withLot.items[0].qtyBase)).toBe('18');
    // QĐ-02: the RR is the only document that keeps the lot, so its detail shows the lot label and carton size.
    expect((await getReplenishment(fixture.worker, id(withLot))).items[0].lotSpec).toMatchObject({ manufacturerLot: 'LOT-CLEAR-6', piecesPerCarton: 6 });
    await rr.updateReplenishment(fixture.worker, id(withLot), updateInput(withLot, {
      lines: [requestLine(fixture, {
        id: id(withLot.items[0]), enteredUnit: 'BOX', enteredQty: '3',
        independentNeedConfirmed: true, independentNeedReason: 'Separate draft for lot clear check',
      })],
    }));
    const cleared = await reload(withLot);
    expect(cleared.items[0].lotId).toBeUndefined();
    expect(String(cleared.items[0].packagingSnapshot.baseUnitsPerPackage)).toBe('6');
    expect(String(cleared.items[0].packagingSnapshot.outerLengthMm)).toBe('620');
    expect(String(cleared.items[0].baseUnitsPerUnit)).toBe('6');
    expect(String(cleared.items[0].qtyBase)).toBe('18');

    // A PO switching from PIECE to BOX on a lot-only product resolves BOX via the newest lot fallback.
    const approved = await approveRequest(fixture, {
      lines: [requestLine(fixture, {
        productId: id(tieProduct), enteredUnit: 'PIECE', enteredQty: '15',
        independentNeedConfirmed: true, independentNeedReason: 'Separate approved RR for PO unit switch',
      })],
    });
    const createdPo = await createPurchaseOrder(fixture.accountant, purchaseInput(fixture, approved, {
      lines: [{
        rrLineId: id(approved.items[0]),
        approvalId: String(approved.header.latestDecisionId),
        uomCode: 'BOX',
        enteredQty: '2',
        priceUnit: 'PIECE',
        unitPurchasePrice: '100000',
      }],
    }));
    const po = await models.PurchaseOrder.findById(createdPo.id).orFail();
    expect(String(po.items[0].baseUnitsPerUnit)).toBe('10');
    expect(String(po.items[0].qtyBase)).toBe('20');
  });

  test('UTC-RR-007 requires acknowledgement when an open request covers the same product', async () => {
    fixture.product.stockThresholds.push({ warehouseId: fixture.warehouse._id, minimumQty: '5', targetQty: '10' });
    await fixture.product.save();
    await create();
    await expect(create({ lines: [requestLine(fixture, { source: { triggerType: 'STOCK_THRESHOLD' } })] }))
      .rejects.toMatchObject({
        statusCode: 409,
        code: 'ERR-RR-409-004',
        details: {
          requiresReview: true,
          latestEvaluations: [expect.objectContaining({ lineNo: 1, warningRequired: true, warnings: ['OPEN_REQUEST'] })],
          invalidLines: [expect.objectContaining({ lineNo: 1 })],
        },
      });
    expect(await models.ReplenishmentRequest.countDocuments({ 'header.warehouseId': fixture.warehouse._id })).toBe(1);
  });

  test('UTC-RR-008 replays the same creation input and rejects a changed payload with the same key', async () => {
    const input = requestInput(fixture);
    const created = await rr.createReplenishment(fixture.worker, input);
    await expect(rr.createReplenishment(fixture.worker, input)).resolves.toEqual({ ...created, replayed: true });
    await expect(rr.createReplenishment(fixture.worker, {
      ...input, lines: [requestLine(fixture, { enteredQty: '20' })],
    })).rejects.toMatchObject({ statusCode: 409, message: 'Operation key đã được dùng với nội dung khác' });
    const requests = await models.ReplenishmentRequest.find({ 'header.warehouseId': fixture.warehouse._id });
    expect(requests.map(id)).toEqual([created.id]);
    expect(String(requests[0].items[0].qtyBase)).toBe('10');
  });

  test('UTC-RR-009 edits the retained line and removes the omitted line', async () => {
    const draft = await create({ lines: await twoLines() });
    const retained = draft.items[0];
    await expect(rr.updateReplenishment(fixture.worker, id(draft), updateInput(draft, {
      lines: [requestLine(fixture, { id: id(retained), enteredQty: '15' })],
    }))).resolves.toMatchObject({ version: 2 });
    const saved = await reload(draft);
    expect(saved.items.map(id)).toEqual([id(retained)]);
    expect(String(saved.items[0].qtyBase)).toBe('15');
  });

  test('UTC-RR-010 hides another creator’s draft during update', async () => {
    const draft = await create();
    const sales = await createPurchasingUser('SALES', fixture.warehouse);
    await expect(rr.updateReplenishment(sales, id(draft), updateInput(draft))).rejects.toMatchObject({
      statusCode: 404, message: 'Không tìm thấy dữ liệu',
    });
  });

  test('UTC-RR-011 edits a submitted request, resubmits it and refuses the stale approval', async () => {
    const request = await submitted();
    await expect(rr.updateReplenishment(fixture.worker, id(request), updateInput(request, {
      lines: [requestLine(fixture, { id: id(request.items[0]), enteredQty: '15' })],
    }))).resolves.toMatchObject({ workflowStatus: 'SUBMITTED', version: 2 });
    const saved = await reload(request);
    expect(saved.submissions.map((snapshot) => snapshot.documentVersion)).toEqual([1, 2]);
    expect(String(saved.submissions[1].lines[0].qtyBase)).toBe('15');
    await expect(review(request)).rejects.toMatchObject({ statusCode: 409 });
  });

  test('UTC-RR-042 refuses editing a submitted request by another user or after review', async () => {
    const request = await submitted();
    const otherWorker = await createPurchasingUser('WAREHOUSE', fixture.warehouse);
    await expect(rr.updateReplenishment(otherWorker, id(request), updateInput(request))).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(rr.updateReplenishment(fixture.owner, id(request), updateInput(request))).rejects.toMatchObject({
      statusCode: 403,
    });
    await review(request);
    const approved = await reload(request);
    await expect(rr.updateReplenishment(fixture.worker, id(approved), updateInput(approved))).rejects.toMatchObject({
      statusCode: 400, message: 'Yêu cầu không còn được sửa',
    });
  });

  test('UTC-RR-043 re-checks coverage warnings when editing a submitted request', async () => {
    await submitted();
    const second = await submitted({ lines: [requestLine(fixture, {
      independentNeedConfirmed: true, independentNeedReason: 'Urgent order',
    })] });
    await expect(rr.updateReplenishment(fixture.worker, id(second), updateInput(second, {
      lines: [requestLine(fixture, { id: id(second.items[0]), enteredQty: '12' })],
    }))).rejects.toMatchObject({ statusCode: 409 });
    await expect(rr.updateReplenishment(fixture.worker, id(second), updateInput(second, {
      lines: [requestLine(fixture, {
        id: id(second.items[0]), enteredQty: '12',
        independentNeedConfirmed: true, independentNeedReason: 'Updated urgent order',
      })],
    }))).resolves.toMatchObject({ workflowStatus: 'SUBMITTED', version: 2 });
  });

  test('UTC-RR-039 returns a request for changes, then accepts the edited resubmission', async () => {
    const request = await submitted();
    const reviseInput = reviewInput(request, { decision: 'REVISE', reason: 'Reduce the quantity' });
    const decision = await rr.reviewReplenishment(fixture.owner, id(request), reviseInput);
    expect(decision).toMatchObject({ workflowStatus: 'DRAFT', version: 2 });
    // Replaying the same REVISE operationKey returns the recorded decision.
    await expect(rr.reviewReplenishment(fixture.owner, id(request), reviseInput))
      .resolves.toMatchObject({ workflowStatus: 'DRAFT', version: 2, replayed: true });
    const returned = await reload(request);
    expect(returned.header.approvedRevision).toBeUndefined();
    expect(returned.items[0].approvedQtyBase).toBeUndefined();
    const history = await models.ApprovalHistory.findById(returned.header.latestDecisionId).orFail();
    expect(history).toMatchObject({ decision: 'REVISE', reason: 'Reduce the quantity' });
    expect(history.itemDecisions).toEqual([]);
    expect((await listReplenishments(fixture.worker, { page: 1, limit: 10, approvalDecision: 'REVISE' })).items.map(id))
      .toEqual([id(request)]);

    await rr.updateReplenishment(fixture.worker, id(returned), updateInput(returned, {
      lines: [requestLine(fixture, { id: id(returned.items[0]), enteredQty: '8' })],
    }));
    const edited = await reload(request);
    await submit(edited);
    const resubmitted = await reload(request);
    expect(resubmitted.workflowStatus).toBe('SUBMITTED');
    expect(resubmitted.documentNo).toBe(request.documentNo);
    expect(resubmitted.submissions).toHaveLength(2);
    expect(String(resubmitted.submissions[1].lines[0].qtyBase)).toBe('8');
    await expect(review(resubmitted)).resolves.toMatchObject({ workflowStatus: 'APPROVED' });
  });

  test('UTC-RR-012 returns the current version for a stale edit', async () => {
    const draft = await create();
    const stale = updateInput(draft);
    await rr.updateReplenishment(fixture.worker, id(draft), updateInput(draft, {
      lines: [requestLine(fixture, { id: id(draft.items[0]), enteredQty: '15' })],
    }));
    await expect(rr.updateReplenishment(fixture.worker, id(draft), stale)).rejects.toMatchObject({
      statusCode: 409, message: 'Chứng từ đã thay đổi, hãy tải lại', details: { currentVersion: 2 },
    });
    expect(String((await reload(draft)).items[0].qtyBase)).toBe('15');
  });

  test('UTC-RR-013 rejects changing the warehouse of a numbered request', async () => {
    const draft = await create();
    const other = await createWarehouse(`OTHER${key().slice(-6).toUpperCase()}`);
    await fixture.worker.updateOne({ $addToSet: { warehouseIds: other._id } });
    await expect(rr.updateReplenishment(fixture.worker, id(draft), updateInput(draft, {
      warehouseId: id(other),
    }))).rejects.toMatchObject({
      statusCode: 400, message: 'Không đổi kho sau khi đã cấp mã yêu cầu; hủy và lập yêu cầu mới',
    });
  });

  test('UTC-RR-014 submits a saved draft and snapshots the new version', async () => {
    const draft = await create();
    await expect(submit(draft)).resolves.toMatchObject({ workflowStatus: 'SUBMITTED', version: 2 });
    const request = await reload(draft);
    expect(String(request.header.submittedBy)).toBe(id(fixture.worker));
    expect(request.submissions.map((snapshot) => snapshot.documentVersion)).toEqual([2]);
  });

  test('UTC-RR-015 rejects submission after the product is deactivated', async () => {
    const draft = await create();
    await fixture.product.updateOne({ isActive: false });
    await expect(submit(draft)).rejects.toMatchObject({ statusCode: 400, message: 'Sản phẩm không hoạt động' });
    const saved = await reload(draft);
    expect(saved).toMatchObject({ workflowStatus: 'DRAFT', version: 1 });
    expect(saved.submissions ?? []).toHaveLength(0);
  });

  test('UTC-RR-016 rejects a second submission with a fresh key', async () => {
    const request = await submitted();
    await expect(submit(request)).rejects.toMatchObject({
      statusCode: 400, message: 'Yêu cầu không thể gửi ở trạng thái hiện tại',
    });
  });

  test('UTC-RR-017 approves the submitted revision and increments the document version', async () => {
    const draft = await create();
    await submit(draft);
    const request = await reload(draft);
    const decision = await review(request);
    expect(decision).toMatchObject({ workflowStatus: 'APPROVED', version: 3 });
    const saved = await reload(draft);
    expect(saved.header.approvedRevision).toBe(2);
    expect(String(saved.header.latestDecisionId)).toBe(decision.decisionId);
    const history = await models.ApprovalHistory.findById(decision.decisionId).orFail();
    expect(history).toMatchObject({ decision: 'APPROVE', subjectRevision: 2 });
    expect(String(saved.items[0].approvedQtyBase)).toBe('10');
    expect(history.itemDecisions.map((row) => [String(row.itemId), String(row.approvedQtyBase), row.outcome]))
      .toEqual([[id(request.items[0]), '10', 'APPROVE']]);
    expect(String(history.reviewedContent.items[0]._id)).toBe(id(request.items[0]));
  });

  test('UTC-RR-018 approves every line at its requested quantity', async () => {
    const lines = [...await twoLines(), requestLine(fixture, { enteredUnit: 'BOX', enteredQty: '2' })];
    const request = await submitted({ lines });
    const decision = await review(request);
    const saved = await reload(request);
    expect(decision.workflowStatus).toBe('APPROVED');
    expect(saved.items).toHaveLength(3);
    for (const [index, item] of saved.items.entries()) {
      expect(String(item.qtyBase)).toBe(String(request.items[index].qtyBase));
      expect(String(item.approvedQtyBase)).toBe(String(item.qtyBase));
    }
    const history = await models.ApprovalHistory.findById(decision.decisionId).orFail();
    expect(history.itemDecisions.map((row) => [String(row.itemId), String(row.approvedQtyBase)]))
      .toEqual(saved.items.map((item) => [id(item), String(item.qtyBase)]));
  });

  test('UTC-RR-044 refuses an approval whose lines differ from the request and keeps it submitted', async () => {
    const request = await submitted({ lines: await twoLines() });
    const exactLines = approvalLines(request);
    const [first, second] = exactLines;
    const withQuantity = (offset) => [first, { ...second, approvedQtyBase: String(Number(second.approvedQtyBase) + offset) }];
    for (const lines of [
      withQuantity(-1), withQuantity(1), [first], [first, first],
      [first, { ...second, lineId: key() }],
    ]) {
      await expect(review(request, { lines })).rejects.toMatchObject({ statusCode: 400 });
    }
    expect(await reload(request)).toMatchObject({ workflowStatus: 'SUBMITTED', version: request.version });
    expect(await models.ApprovalHistory.countDocuments({ subjectId: request._id })).toBe(0);
  });

  test('UTC-RR-045 replays an approval with the same operationKey without a second decision', async () => {
    const request = await submitted();
    const input = reviewInput(request);
    const first = await rr.reviewReplenishment(fixture.owner, id(request), input);
    await expect(rr.reviewReplenishment(fixture.owner, id(request), input))
      .resolves.toMatchObject({ decisionId: first.decisionId, replayed: true });
    expect(await models.ApprovalHistory.countDocuments({ subjectId: request._id })).toBe(1);
  });

  test('UTC-RR-019 rejects a submitted request and records the decision', async () => {
    const request = await submitted();
    const decision = await review(request, { decision: 'REJECT', reason: 'No longer needed' });
    const saved = await reload(request);
    expect(saved.workflowStatus).toBe('REJECTED');
    expect(String(saved.items[0].approvedQtyBase)).toBe('0');
    expect(saved.header.approvedRevision).toBeUndefined();
    expect(await models.ApprovalHistory.findById(decision.decisionId).orFail())
      .toMatchObject({ decision: 'REJECT' });
  });

  test('UTC-RR-020 rejects self-approval despite both permissions', async () => {
    const dual = await createPurchasingUser('RR_DUAL', fixture.warehouse);
    const request = await createRequest(fixture, { action: 'SUBMIT' }, dual);
    await expect(rr.reviewReplenishment(dual, id(request), reviewInput(request))).rejects.toMatchObject({
      statusCode: 403, message: 'Người duyệt phải khác người lập',
    });
  });

  test('UTC-RR-021 rejects approval of a draft', async () => {
    const draft = await create();
    await expect(review(draft)).rejects.toMatchObject({ statusCode: 400, message: 'Chỉ duyệt yêu cầu đã gửi' });
  });

  test('UTC-RR-022 requires a nonblank decision reason', async () => {
    const request = await submitted();
    await expect(review(request, { decision: 'REJECT', reason: '   ' })).rejects.toMatchObject({
      statusCode: 400, message: 'Cần ghi căn cứ quyết định',
    });
  });

  // 03/12/2026: per-line quantity checks (former UTC-RR-024..027) moved to RR creation/submission.
  test('UTC-RR-023 rejects review by a user without the approval permission', async () => {
    const request = await submitted();
    const reviewer = await createPurchasingUser('ACCOUNTANT', fixture.warehouse);
    await expect(rr.reviewReplenishment(reviewer, id(request), reviewInput(request))).rejects.toMatchObject({ statusCode: 403 });
    const saved = await reload(request);
    expect(saved).toMatchObject({ workflowStatus: 'SUBMITTED', version: request.version });
    expect(saved.items[0].approvedQtyBase).toBeUndefined();
  });

  test('UTC-RR-028 allows the creator to cancel a draft with a reason', async () => {
    const draft = await create();
    await expect(cancel(draft)).resolves.toMatchObject({ workflowStatus: 'CANCELLED' });
    const saved = await reload(draft);
    expect(saved.cancelReason).toBe('Duplicate request');
    expect(String(saved.cancelledBy)).toBe(id(fixture.worker));
  });

  test('UTC-RR-029 allows the Owner to cancel an approved RR without a PO', async () => {
    const approved = await approveRequest(fixture);
    await expect(cancel(approved, fixture.owner)).resolves.toMatchObject({ workflowStatus: 'CANCELLED' });
    expect((await reload(approved)).workflowStatus).toBe('CANCELLED');
  });

  test('UTC-RR-030 denies cancellation of an approved RR by its worker', async () => {
    const approved = await approveRequest(fixture);
    await expect(cancel(approved)).rejects.toMatchObject({ statusCode: 403, message: 'Owner xử lý phần đã duyệt' });
  });

  test('UTC-RR-031 rejects cancellation of an approved RR with a linked PO', async () => {
    const approved = await approveRequest(fixture);
    await createPurchaseOrder(fixture.accountant, purchaseInput(fixture, approved));
    await expect(cancel(approved, fixture.owner)).rejects.toMatchObject({
      statusCode: 400, message: 'Yêu cầu đã có PO; xử lý theo luồng PO',
    });
  });

  test('UTC-RR-032 rejects cancellation without a reason', async () => {
    const draft = await create();
    await expect(cancel(draft, fixture.worker, '')).rejects.toMatchObject({
      statusCode: 400, message: 'Cần lý do rút/hủy yêu cầu',
    });
  });

  test('UTC-RR-033 filters the list by creator and warehouse scope', async () => {
    const workerRequest = await create();
    const sales = await createPurchasingUser('SALES', fixture.warehouse);
    const product = await createProduct();
    const salesRequest = await createRequest(fixture, {
      lines: [requestLine(fixture, { productId: id(product) })],
    }, sales);
    const query = { page: 1, limit: 10, warehouseId: id(fixture.warehouse) };
    const listIds = async (actor) => (await listReplenishments(actor, query)).items.map((item) => item.id).sort();
    expect(await listIds(fixture.worker)).toEqual([id(workerRequest)]);
    const all = [id(workerRequest), id(salesRequest)].sort();
    expect(await listIds(fixture.accountant)).toEqual(all);
    expect(await listIds(fixture.owner)).toEqual(all);
  });

  test('UTC-RR-034 hides another creator’s request in detail', async () => {
    const sales = await createPurchasingUser('SALES', fixture.warehouse);
    const request = await createRequest(fixture, {}, sales);
    await expect(getReplenishment(fixture.worker, id(request))).rejects.toMatchObject({
      statusCode: 404, message: 'Không tìm thấy dữ liệu',
    });
  });

  test('UTC-RR-036 keeps a saved carton factor and gives a new blank-lot line the newest lot factor and spec', async () => {
    const carton = { enteredUnit: 'BOX', enteredQty: '10' };
    const saved = await create({ lines: [requestLine(fixture, carton)] });
    await createCartonLot(fixture, 'LOT-OLDER', 6, { validFrom: new Date(1000) });
    await createCartonLot(fixture, 'LOT-NEWEST', 5, { validFrom: new Date(2000), outerLengthMm: '630' });

    await rr.updateReplenishment(fixture.worker, id(saved), updateInput(saved, {
      lines: [requestLine(fixture, {
        ...carton, id: id(saved.items[0]), independentNeedConfirmed: true, independentNeedReason: 'Keep saved factor',
      })],
    }));
    const kept = await reload(saved);
    expect(String(kept.items[0].baseUnitsPerUnit)).toBe('4');
    expect(String(kept.items[0].qtyBase)).toBe('40');
    expect(String(kept.items[0].packagingSnapshot.baseUnitsPerPackage)).toBe('4');
    expect(kept.items[0].packagingSnapshot.outerLengthMm).toBeUndefined();

    const options = await rr.getReplenishmentOptions(fixture.worker, 'CREATE');
    expect(options.products.find((p) => p.id === id(fixture.product)).units.find((u) => u.code === 'BOX').basePerUnit).toBe('5');

    const added = await create({ lines: [requestLine(fixture, {
      ...carton, independentNeedConfirmed: true, independentNeedReason: 'Second need',
    })] });
    const [line] = added.items;
    expect(line.lotId).toBeUndefined();
    expect(String(line.baseUnitsPerUnit)).toBe('5');
    expect(String(line.qtyBase)).toBe('50');
    expect(line.packagingSnapshot.packageUnit).toBe('BOX');
    expect(['baseUnitsPerPackage', 'outerLengthMm', 'outerWidthMm', 'outerHeightMm']
      .map((field) => String(line.packagingSnapshot[field]))).toEqual(['5', '630', '610', '50']);
  });

  test('UTC-RR-037 ignores a future lot conversion and stores a product-level carton without sizes', async () => {
    await createCartonLot(fixture, 'LOT-FUTURE', 9, { validFrom: new Date(Date.now() + 86_400_000) });
    const options = await rr.getReplenishmentOptions(fixture.worker, 'CREATE');
    expect(options.products.find((p) => p.id === id(fixture.product)).units.find((u) => u.code === 'BOX').basePerUnit).toBe('4');

    const request = await create({ lines: [requestLine(fixture, { enteredUnit: 'BOX', enteredQty: '10' })] });
    const { packagingSnapshot } = request.items[0];
    expect(String(request.items[0].qtyBase)).toBe('40');
    expect(packagingSnapshot.packageUnit).toBe('BOX');
    expect(String(packagingSnapshot.baseUnitsPerPackage)).toBe('4');
    expect([packagingSnapshot.outerLengthMm, packagingSnapshot.outerWidthMm, packagingSnapshot.outerHeightMm])
      .toEqual([undefined, undefined, undefined]);
  });

  test('UTC-RR-038 uses the chosen lot, else the product level only when it matches that lot', async () => {
    await createCartonLot(fixture, 'LOT-NEWEST', 5, { validFrom: new Date(2000) });
    const own = await createCartonLot(fixture, 'LOT-OWN', 6, { validFrom: new Date(1000) });
    const matching = await createCartonLot(fixture, 'LOT-MATCH', 4);
    const mismatched = await createCartonLot(fixture, 'LOT-MISMATCH', 7);
    const withLot = (lot) => create({ lines: [requestLine(fixture, {
      enteredUnit: 'BOX', enteredQty: '2', lotId: id(lot),
      independentNeedConfirmed: true, independentNeedReason: 'Lot check',
    })] });

    expect(String((await withLot(own)).items[0].qtyBase)).toBe('12');
    const fallback = await withLot(matching);
    expect(String(fallback.items[0].qtyBase)).toBe('8');
    expect(String(fallback.items[0].packagingSnapshot.outerWidthMm)).toBe('610');
    await expect(withLot(mismatched)).rejects.toMatchObject({ statusCode: 400 });
  });

  test('UTC-RR-040 refuses "request changes" without a reason, by creator, with stale version, or when not waiting', async () => {
    const request = await submitted();
    await expect(review(request, { decision: 'REVISE', reason: '  ' }))
      .rejects.toMatchObject({ statusCode: 400, message: 'Cần ghi căn cứ quyết định' });
    const dual = await createPurchasingUser('RR_DUAL', fixture.warehouse);
    const selfCreated = await createRequest(fixture, {
      action: 'SUBMIT', lines: [requestLine(fixture, {
        independentNeedConfirmed: true, independentNeedReason: 'Dual self request',
      })],
    }, dual);
    await expect(rr.reviewReplenishment(dual, id(selfCreated), reviewInput(selfCreated, { decision: 'REVISE', reason: 'Self revise' })))
      .rejects.toMatchObject({ statusCode: 403, message: 'Người duyệt phải khác người lập' });
    await expect(review(request, { decision: 'REVISE', reason: 'Stale', expectedVersion: request.version - 1 }))
      .rejects.toMatchObject({ statusCode: 409 });
    const draft = await create({ lines: [requestLine(fixture, {
      independentNeedConfirmed: true, independentNeedReason: 'Second need',
    })] });
    await expect(review(draft, { decision: 'REVISE', reason: 'Fix it' }))
      .rejects.toMatchObject({ statusCode: 400, message: 'Chỉ duyệt yêu cầu đã gửi' });
    expect((await reload(request)).workflowStatus).toBe('SUBMITTED');
  });

  // QĐ-02: a line without its own carton snapshot shows cartons by the newest lot in use.
  test('UTC-RR-041 gives a request line without a carton snapshot the carton of the newest lot in stock', async () => {
    const used = await createCartonLot(fixture, 'LOT-IN-USE', 6);
    const otherWarehouseLot = await createCartonLot(fixture, 'LOT-OTHER-WH', 8);
    const unused = await createCartonLot(fixture, 'LOT-NEWER-EMPTY', 5);
    await models.ProductBatch.collection.updateOne({ _id: used._id }, { $set: { createdAt: new Date(1000) } });
    await models.ProductBatch.collection.updateOne({ _id: otherWarehouseLot._id }, { $set: { createdAt: new Date(1500) } });
    await models.ProductBatch.collection.updateOne({ _id: unused._id }, { $set: { createdAt: new Date(2000) } });
    const location = await models.WarehouseLocation.create({
      warehouseId: fixture.warehouse._id, code: 'ST-RR', locationType: 'STORAGE',
      isPickable: true, usableLengthMm: '5000', usableWidthMm: '5000',
    });
    const point = await models.StockHoldingPoint.create({ type: 'LOCATION', locationId: location._id });
    const balance = await models.InventoryBalance.create({
      holdingPointId: point._id, batchId: used._id, qualityStatus: 'GOOD', ownerType: 'STORE',
      quantityBase: '12', version: 1,
    });
    // Stock in another warehouse must not override this warehouse's fallback carton.
    const otherWh = await createWarehouse(`WH2${key().slice(-6).toUpperCase()}`);
    const otherLoc = await models.WarehouseLocation.create({
      warehouseId: otherWh._id, code: 'ST-OTHER', locationType: 'STORAGE',
      isPickable: true, usableLengthMm: '5000', usableWidthMm: '5000',
    });
    const otherPoint = await models.StockHoldingPoint.create({ type: 'LOCATION', locationId: otherLoc._id });
    await models.InventoryBalance.create({
      holdingPointId: otherPoint._id, batchId: otherWarehouseLot._id, qualityStatus: 'GOOD', ownerType: 'STORE',
      quantityBase: '24', version: 1,
    });
    const request = await create({ lines: [requestLine(fixture, {
      independentNeedConfirmed: true, independentNeedReason: 'Stock is reserved',
    })] });
    expect(request.items[0].packagingSnapshot?.baseUnitsPerPackage).toBeUndefined();
    expect(String((await getReplenishment(fixture.worker, id(request))).items[0].fallbackPiecesPerCarton)).toBe('6');
    const listed = (await listReplenishments(fixture.worker, { page: 1, limit: 10 })).items.find((row) => row.id === id(request));
    expect(String(listed.items[0].fallbackPiecesPerCarton)).toBe('6');

    await models.InventoryBalance.updateOne({ _id: balance._id }, { quantityBase: '0' });
    expect(String((await getReplenishment(fixture.worker, id(request))).items[0].fallbackPiecesPerCarton)).toBe('5');

    const carton = await create({ lines: [requestLine(fixture, {
      enteredUnit: 'BOX', enteredQty: '1', independentNeedConfirmed: true, independentNeedReason: 'Carton line',
    })] });
    const [line] = (await getReplenishment(fixture.worker, id(carton))).items;
    expect(line.packagingSnapshot.baseUnitsPerPackage).toBeDefined();
    expect(line.fallbackPiecesPerCarton).toBeUndefined();

    const noLotProduct = await createProduct(`NL-${key().slice(-6)}`);
    const withoutLots = await create({ lines: [requestLine(fixture, {
      productId: id(noLotProduct), enteredUnit: 'PIECE', enteredQty: '4',
      independentNeedConfirmed: true, independentNeedReason: 'No lot product',
    })] });
    expect((await getReplenishment(fixture.worker, id(withoutLots))).items[0].fallbackPiecesPerCarton).toBeUndefined();
  });

  // 06/12/2026 (plan "Đơn vị tính lấy từ danh mục", Phần 1): a carton line keeps reading as cartons after its unit code
  // left the catalogue (Atlas renamed "Thùng" to "Hộp"), because the line's own snapshot says so.
  test('UTC-RR-046 still flags a saved carton line as cartons after its unit code left the catalogue', async () => {
    const request = await create({ lines: [requestLine(fixture, { enteredUnit: 'BOX', enteredQty: '3' })] });
    expect(String(request.items[0].packagingSnapshot.baseUnitsPerPackage)).toBe('4');
    await models.Uom.collection.updateOne({ code: 'BOX' }, { $set: { code: 'HOP' } });
    try {
      const [line] = (await getReplenishment(fixture.worker, id(request))).items;
      expect(line.enteredUnit).toBe('BOX');
      expect(line.enteredUomIsCarton).toBe(true);
    } finally {
      await models.Uom.collection.updateOne({ code: 'HOP' }, { $set: { code: 'BOX' } });
    }
  });

  // 06/12/2026 (plan "Đơn vị tính lấy từ danh mục", Phần 2): snapshots store the carton unit's catalogue code
  // (the fixture carton is code BOX, name "Thùng"), never the typed word "Thùng".
  test('UTC-RR-047 stores the catalogue carton code on lot, newest-lot and product-level snapshots', async () => {
    const lot = await createCartonLot(fixture, 'LOT-PICKED', 6, { validFrom: new Date(1000) });
    const line = (fields) => requestLine(fixture, {
      independentNeedConfirmed: true, independentNeedReason: 'Carton code check', ...fields,
    });
    const lotCarton = await create({ lines: [line({ enteredUnit: 'BOX', enteredQty: '2', lotId: id(lot) })] });
    expect(lotCarton.items[0].packagingSnapshot.packageUnit).toBe('BOX');
    const lotPieces = await create({ lines: [line({ enteredUnit: 'PIECE', enteredQty: '12', lotId: id(lot) })] });
    expect(lotPieces.items[0].packagingSnapshot.packageUnit).toBe('BOX');
    expect(String(lotPieces.items[0].packagingSnapshot.baseUnitsPerPackage)).toBe('6');
    const newestLot = await create({ lines: [line({ enteredUnit: 'BOX', enteredQty: '2' })] });
    expect(newestLot.items[0].packagingSnapshot.packageUnit).toBe('BOX');
    expect(String(newestLot.items[0].packagingSnapshot.baseUnitsPerPackage)).toBe('6');

    const productLevel = await createProduct();
    await models.Conversion.create({
      productId: productLevel._id, productBatchId: null, uomId: (await models.Uom.findOne({ code: 'BOX' }))._id,
      basePerUnit: '4', validFrom: new Date(0), version: 1, verificationReference: 'Product carton', createdBy: fixture.owner._id,
    });
    const plain = await create({ lines: [line({ productId: id(productLevel), enteredUnit: 'BOX', enteredQty: '2' })] });
    expect(plain.items[0].packagingSnapshot).toMatchObject({ packageUnit: 'BOX' });
    expect(String(plain.items[0].packagingSnapshot.baseUnitsPerPackage)).toBe('4');
  });

  test('UTC-RR-048 names the fallback carton unit next to fallbackPiecesPerCarton on detail and list', async () => {
    await createCartonLot(fixture, 'LOT-FALLBACK', 6);
    const request = await create({ lines: [requestLine(fixture)] });
    expect(request.items[0].packagingSnapshot?.baseUnitsPerPackage).toBeUndefined();
    const [detailLine] = (await getReplenishment(fixture.worker, id(request))).items;
    expect(String(detailLine.fallbackPiecesPerCarton)).toBe('6');
    expect(detailLine.fallbackPackageUnit).toBe('BOX');
    const listed = (await listReplenishments(fixture.worker, { page: 1, limit: 10 })).items.find((row) => row.id === id(request));
    expect(listed.items[0].fallbackPackageUnit).toBe('BOX');

    const carton = await create({ lines: [requestLine(fixture, {
      enteredUnit: 'BOX', enteredQty: '1', independentNeedConfirmed: true, independentNeedReason: 'Carton line',
    })] });
    expect((await getReplenishment(fixture.worker, id(carton))).items[0].fallbackPackageUnit).toBeUndefined();

    const noLotProduct = await createProduct();
    const withoutLots = await create({ lines: [requestLine(fixture, {
      productId: id(noLotProduct), enteredQty: '4', independentNeedConfirmed: true, independentNeedReason: 'No lot product',
    })] });
    expect((await getReplenishment(fixture.worker, id(withoutLots))).items[0].fallbackPackageUnit).toBeUndefined();
  });
});
