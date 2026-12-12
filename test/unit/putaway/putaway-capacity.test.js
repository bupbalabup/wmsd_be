// 09/12/2026 — Unit tests (Report 5.1) for Mixed SKU capacity and putaway recommendation helpers.
// Functions: allocateBins, putawayPriority, fitsDimensions, checkBinCapacity (src/models/capacity.js),
// putawayParts (transfer.service.js), putawayProgress (putaway-progress.js). No database is used.
// Phase 5D/5E (09/12/2026): productWeight, locationLoadCheck, binRoom, allocateBins with load limits (capacity.js),
// consumeDestinationReservations (destination-reservations.js), maxLoadKg / unitWeightKg request validation.
// Run: node --test test/unit/putaway/putaway-capacity.test.js
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { allocateBins, binRoom, checkBinCapacity, fitsDimensions, locationLoadCheck, productWeight, putawayPriority, rackGeometry } from '../../../src/models/capacity.js';
import { consumeDestinationReservations } from '../../../src/modules/transfers/destination-reservations.js';
import { createBody as locationBody, weightEnforcementBody } from '../../../src/modules/warehouse-stock/validation.js';
import { releaseReservationBody } from '../../../src/modules/transfers/transfer.validation.js';
import { createProductSchema, updateProductSchema } from '../../../src/modules/products/product.validation.js';
import { putawayParts } from '../../../src/modules/transfers/transfer.service.js';
import { putawayProgress } from '../../../src/modules/transfers/putaway-progress.js';
import { exact } from '../../../src/models/model-utils.js';

const bin = (id, freeVolume, fields = {}) => ({ id, freeVolume: String(freeVolume), ...fields });
const demand = (fields = {}) => ({ key: 'L1', productId: 'P1', batchId: 'B1', qtyBase: '10', unitVolume: '1', ...fields });
const plan = (bins, demands) => allocateBins(bins, demands, { priority: putawayPriority });

describe('allocateBins + putawayPriority (Existing SKU First, Best Fit)', () => {
  test('ô cùng mã hàng cùng lô được chọn trước ô trống dù ô trống vừa khít hơn', () => {
    const [result] = plan([bin('EMPTY', 10), bin('SAME', 100, { productIds: ['P1'], batchIds: ['B1'] })], [demand()]);
    assert.deepEqual(result.parts, [{ binId: 'SAME', qtyBase: '10', priority: 1 }]);
    assert.equal(result.unplacedQtyBase, '0');
  });

  test('thứ tự nhóm: cùng mã khác lô (2) trước ô trống (3) trước ô có mã khác (4)', () => {
    const bins = [bin('EMPTY', 50), bin('OTHER', 50, { productIds: ['P9'], batchIds: ['B9'] }), bin('LOT2', 50, { productIds: ['P1'], batchIds: ['B2'] })];
    assert.equal(plan(bins, [demand()])[0].parts[0].binId, 'LOT2');
    assert.equal(plan(bins.slice(0, 2), [demand()])[0].parts[0].binId, 'EMPTY');
    assert.equal(plan(bins.slice(0, 1), [demand()])[0].parts[0].priority, 3);
    assert.equal(plan(bins.slice(1, 2), [demand()])[0].parts[0].priority, 4);
  });

  test('best fit trong một nhóm: ô nhỏ nhất chứa đủ toàn bộ; hòa thì theo dãy kệ, tầng, khoang, mã ô', () => {
    const bins = [bin('BIG', 100), bin('FIT-B', 12, { rackCode: 'R1', level: 2, bay: 1, code: 'B' }),
      bin('FIT-A', 12, { rackCode: 'R1', level: 1, bay: 3, code: 'A' }), bin('SMALL', 5)];
    const [result] = plan(bins, [demand()]);
    assert.deepEqual(result.parts, [{ binId: 'FIT-A', qtyBase: '10', priority: 3 }]);
  });

  test('không ô nào chứa đủ: chia nhiều ô (lấp ô lớn nhất trước) và báo lượng chưa xếp được', () => {
    const [result] = plan([bin('A', 4), bin('B', 3)], [demand()]);
    assert.deepEqual(result.parts.map(part => [part.binId, part.qtyBase]), [['A', '4'], ['B', '3']]);
    assert.equal(result.unplacedQtyBase, '3');
  });

  test('ô sau khi nhận phần đầu được tính là đã có mã hàng cho phần sau', () => {
    const bins = [bin('A', 6), bin('B', 6)];
    const result = plan(bins, [demand({ key: 'L1', qtyBase: '4' }), demand({ key: 'L2', batchId: 'B2', qtyBase: '1' })]);
    assert.equal(result[0].parts[0].binId, 'A');
    assert.deepEqual(result[1].parts[0], { binId: 'A', qtyBase: '1', priority: 2 });
  });

  test('eligible loại ô không vừa kích thước một đơn vị; thể tích đơn vị không hợp lệ thì không xếp', () => {
    const [skipped] = plan([bin('NARROW', 100), bin('OK', 100)], [demand({ eligible: candidate => candidate.id !== 'NARROW' })]);
    assert.equal(skipped.parts[0].binId, 'OK');
    const [invalid] = plan([bin('OK', 100)], [demand({ unitVolume: '0' })]);
    assert.deepEqual(invalid, { key: 'L1', parts: [], unplacedQtyBase: '10' });
  });

  test('hàm thuần: không đổi dữ liệu đầu vào', () => {
    const bins = [bin('A', 20, { productIds: ['P9'] })];
    const snapshot = JSON.stringify(bins);
    plan(bins, [demand()]);
    assert.equal(JSON.stringify(bins), snapshot);
  });

  test('putawayPriority trả 1/2/3/4 theo nội dung ô', () => {
    const d = { productId: 'P1', batchId: 'B1' };
    assert.equal(putawayPriority({ productIds: new Set(['P1']), batchIds: new Set(['B1']) }, d), 1);
    assert.equal(putawayPriority({ productIds: new Set(['P1']), batchIds: new Set(['B2']) }, d), 2);
    assert.equal(putawayPriority({ productIds: new Set(['P2']), batchIds: new Set(['B3']) }, d), 4);
    assert.equal(putawayPriority({ productIds: new Set(), batchIds: new Set() }, d), 3);
  });
});

describe('fitsDimensions (kiểm tra kích thước tách khỏi thể tích)', () => {
  const warehouse = { clearHeightMm: '1000' };
  test('đơn vị xoay được theo trục nào cũng vừa thì true', () => {
    assert.equal(fitsDimensions({ lengthMm: 900, widthMm: 300, heightMm: 300 }, { usableLengthMm: 400, usableWidthMm: 950 }, warehouse), true);
  });
  test('một cạnh vượt mọi chiều của ô thì false dù thể tích đủ', () => {
    assert.equal(fitsDimensions({ lengthMm: 1200, widthMm: 10, heightMm: 10 }, { usableLengthMm: 1000, usableWidthMm: 1000 }, warehouse), false);
  });
  test('thiếu kích thước thì null (để quy tắc thể tích báo)', () => {
    assert.equal(fitsDimensions({ lengthMm: 100, widthMm: 100 }, { usableLengthMm: 1000, usableWidthMm: 1000 }, warehouse), null);
  });
});

describe('checkBinCapacity (Mixed SKU)', () => {
  const warehouse = { _id: 'W', clearHeightMm: '1000' };
  const location = { _id: 'LOC', code: 'S-01', warehouseId: 'W', usableLengthMm: '1000', usableWidthMm: '1000' }; // 1 m³
  const products = [{ _id: 'P1', baseUnit: 'PIECE', lengthMm: '100', widthMm: '100', heightMm: '1000' }, // 0.01 m³
    { _id: 'P2', baseUnit: 'PIECE', lengthMm: '100', widthMm: '100', heightMm: '500' }]; // 0.005 m³
  const batches = [{ _id: 'B1', productId: 'P1' }, { _id: 'B2', productId: 'P1' }, { _id: 'B3', productId: 'P2' }];
  const balance = (id, batchId, qty) => ({ _id: id, holdingPointId: 'HP', batchId, quantityBase: String(qty), packagingPortions: [{ quantityBase: String(qty) }] });
  const data = balances => ({ inventory_balances: balances, stock_holding_points: [{ _id: 'HP', type: 'LOCATION', locationId: 'LOC' }],
    warehouse_locations: [location], product_batches: batches, products, warehouses: [warehouse] });

  test('một ô chứa nhiều mã hàng và nhiều lô trong sức chứa: không lỗi, thể tích cộng mọi tồn', () => {
    const used = checkBinCapacity(data([balance('X1', 'B1', 40), balance('X2', 'B2', 20), balance('X3', 'B3', 60)]));
    assert.equal(used.get('LOC').toFixed(), String(40 * 1e7 + 20 * 1e7 + 60 * 5e6));
  });

  test('cùng mã hàng nhiều lô vượt sức chứa ở ô đích: cảnh báo giữ trường số lượng và liệt kê lô', () => {
    const warnings = [];
    checkBinCapacity(data([balance('X1', 'B1', 80), balance('X2', 'B2', 30)]), new Set(['LOC']), warning => warnings.push(warning));
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0].maxQuantityBase, '100');
    assert.equal(warnings[0].quantityBase, '110');
    assert.deepEqual(warnings[0].batchIds, ['B1', 'B2']);
    assert.match(warnings[0].message, /tối đa theo thể tích 100 PIECE, dự kiến 110 PIECE/);
  });

  test('nhiều mã hàng vượt sức chứa: cảnh báo theo m³, không có số lượng tối đa của một mã', () => {
    const warnings = [];
    checkBinCapacity(data([balance('X1', 'B1', 90), balance('X3', 'B3', 40)]), new Set(['LOC']), warning => warnings.push(warning));
    assert.equal(warnings[0].productCount, 2);
    assert.equal(warnings[0].maxQuantityBase, null);
    assert.equal(warnings[0].excessVolumeMm3, '100000000');
    assert.match(warnings[0].message, /2 mã hàng dự kiến chiếm 1\.1 m³, sức chứa 1 m³/);
  });

  test('ô không phải đích của thao tác mà vượt sức chứa thì chặn, trừ khi đã chấp nhận theo đúng hình học ô', () => {
    const over = [balance('X1', 'B1', 90), balance('X3', 'B3', 40)];
    assert.throws(() => checkBinCapacity(data(over)), /vượt dung lượng vị trí/);
    const accepted = over.map(row => ({ ...row, fitAcceptedFor: rackGeometry(location) }));
    assert.doesNotThrow(() => checkBinCapacity(data(accepted)));
  });
});

describe('putawayParts (cất hàng một phần theo lượng còn lại)', () => {
  const rows = [{ _id: 'R1', qtyBase: '100', productNameSnapshot: 'Gạch', baseUnitSnapshot: 'PIECE' }, { _id: 'R2', qtyBase: '50' }];
  const remaining = new Map([['R1', exact('60')], ['R2', exact('0')]]);

  test('một vị trí không nhập số lượng lấy toàn bộ lượng còn lại; dòng không chọn được để lại', () => {
    const [entry, ...rest] = putawayParts(rows, [{ receiptLineId: 'R1', locationId: 'S1' }], remaining);
    assert.deepEqual(entry.parts, [{ locationId: 'S1', qtyBase: '60' }]);
    assert.equal(rest.length, 0);
  });

  test('tổng nhỏ hơn lượng còn lại được chấp nhận (cất một phần)', () => {
    const [entry] = putawayParts(rows, [{ receiptLineId: 'R1', locationId: 'S1', qtyBase: '20' }, { receiptLineId: 'R1', locationId: 'S2', qtyBase: '15' }], remaining);
    assert.deepEqual(entry.parts.map(part => part.qtyBase), ['20', '15']);
  });

  test('vượt lượng còn chờ cất, dòng đã cất đủ, thiếu số lượng khi chia, không chọn gì, dòng lạ: đều bị từ chối', () => {
    assert.throws(() => putawayParts(rows, [{ receiptLineId: 'R1', locationId: 'S1', qtyBase: '61' }], remaining), /vượt lượng còn chờ cất 60/);
    assert.throws(() => putawayParts(rows, [{ receiptLineId: 'R2', locationId: 'S1' }], remaining), /đã cất đủ/);
    assert.throws(() => putawayParts(rows, [{ receiptLineId: 'R1', locationId: 'S1', qtyBase: '5' }, { receiptLineId: 'R1', locationId: 'S2' }], remaining), /Nhập số lượng/);
    assert.throws(() => putawayParts(rows, [], remaining), /ít nhất một dòng/);
    assert.throws(() => putawayParts(rows, [{ receiptLineId: 'R9', locationId: 'S1' }], remaining), /không khớp/);
  });

  test('không truyền lượng còn lại (client cũ, cất một lần): mặc định là toàn bộ dòng', () => {
    const [entry] = putawayParts(rows, [{ receiptLineId: 'R1', locationId: 'S1' }]);
    assert.equal(entry.parts[0].qtyBase, '100');
  });
});

describe('putawayProgress (lượng còn lại lấy từ sổ kho)', () => {
  const receipt = { _id: 'GR', documentKind: 'PURCHASE', items: [{ _id: 'R1', qtyBase: '100' }] };
  const task = { items: [{ _id: 'T1', sources: [{ documentId: 'GR', itemId: 'R1' }] }, { _id: 'T2', sources: [{ documentId: 'GR', itemId: 'R1' }] }] };
  const postings = [{ _id: 'S1', movements: [{ sourceLineId: 'T1', quantityBase: '30', toBalanceId: 'X' }] },
    { _id: 'S2', movements: [{ sourceLineId: 'T2', quantityBase: '25', toBalanceId: 'Y' }] }];

  test('tổng hợp mọi lần cất', () => {
    const [line] = putawayProgress(task, receipt, postings);
    assert.deepEqual([line.previouslyConfirmedQtyBase, line.confirmedQtyBase, line.remainingQtyBase], ['55', '0', '45']);
  });
  test('theo một lần cất cụ thể (dùng cho phát lại idempotent): tách trước đó và lần này', () => {
    const [line] = putawayProgress(task, receipt, postings, 'S2');
    assert.deepEqual([line.requestedQtyBase, line.previouslyConfirmedQtyBase, line.confirmedQtyBase, line.remainingQtyBase], ['100', '30', '25', '45']);
  });
});

describe('tải trọng ô (Phase 5D)', () => {
  const A = { _id: 'A', unitWeightKg: '2.5' }, B = { _id: 'B', unitWeightKg: '0.125' }, N = { _id: 'N' };
  test('productWeight: khối lượng x số lượng; thiếu khối lượng trả null', () => {
    assert.equal(productWeight(A, '4').toFixed(), '10');
    assert.equal(productWeight(N, '4'), null);
  });
  test('locationLoadCheck cộng mọi mã hàng, chỗ đã giữ và lượng thêm; vượt là EXCEEDED', () => {
    const check = locationLoadCheck({ maxLoadKg: '20', occupied: [{ product: A, quantityBase: '4' }, { product: B, quantityBase: '8' }],
      reserved: [{ product: A, quantityBase: '2' }], requested: [{ product: B, quantityBase: '40' }] });
    assert.deepEqual([check.status, check.occupiedKg, check.reservedKg, check.requestedKg, check.projectedKg, check.remainingKg], ['EXCEEDED', '11', '5', '5', '21', '4']);
    assert.equal(locationLoadCheck({ maxLoadKg: '21', occupied: [{ product: A, quantityBase: '4' }], requested: [{ product: B, quantityBase: '8' }] }).status, 'OK');
  });
  test('thiếu dữ liệu không bao giờ là đạt: ô không có giới hạn, hoặc mã hàng thiếu khối lượng', () => {
    assert.deepEqual(Object.values((({ status, reason }) => ({ status, reason }))(locationLoadCheck({ occupied: [{ product: A, quantityBase: '1' }] }))),
      ['WEIGHT_NOT_CONFIGURED', 'LOCATION_MAX_LOAD_MISSING']);
    const missing = locationLoadCheck({ maxLoadKg: '100', occupied: [{ product: N, quantityBase: '1' }], requested: [{ product: A, quantityBase: '1' }] });
    assert.deepEqual([missing.status, missing.reason, missing.missingWeightProductIds, missing.projectedKg], ['WEIGHT_NOT_CONFIGURED', 'PRODUCT_WEIGHT_MISSING', ['N'], null]);
  });
  test('binRoom và allocateBins: tải trọng là giới hạn cứng, thể tích vẫn áp dụng; mã thiếu khối lượng không vào ô có giới hạn', () => {
    assert.equal(binRoom(bin('L', 100, { freeLoadKg: '7.5' }), '1', '2.5').toFixed(), '3');
    assert.equal(binRoom(bin('L', 2, { freeLoadKg: '100' }), '1', '2.5').toFixed(), '2');
    assert.equal(binRoom(bin('L', 100, { freeLoadKg: '100' }), '1', undefined).toFixed(), '0');
    assert.equal(binRoom(bin('U', 100), '1', undefined).toFixed(), '100', 'ô không có giới hạn tải chỉ theo thể tích');
    const [result] = allocateBins([bin('LIGHT', 100, { freeLoadKg: '10' }), bin('OPEN', 100)], [demand({ qtyBase: '10', unitWeightKg: '2' })], { priority: () => 0 });
    assert.deepEqual(result.parts, [{ binId: 'OPEN', qtyBase: '10', priority: 0 }]);
    const [split] = allocateBins([bin('LIGHT', 100, { freeLoadKg: '10' })], [demand({ qtyBase: '10', unitWeightKg: '2' })]);
    assert.deepEqual([split.parts, split.unplacedQtyBase], [[{ binId: 'LIGHT', qtyBase: '5', priority: 0 }], '5']);
  });
  test('tạo sản phẩm yêu cầu khối lượng đơn vị dương', () => {
    const body = {
      sku: 'TILE-01', name: 'Gạch thử', manufacturerCode: 'Test', categoryId: 'a'.repeat(24),
      baseUnit: 'PIECE', lengthMm: '600', widthMm: '600', heightMm: '10', color: 'Trắng',
    };
    const parse = (weight) => createProductSchema.safeParse({ body: { ...body, ...weight }, query: {}, params: {} });
    assert.equal(parse({ unitWeightKg: '8.425' }).data?.body.unitWeightKg, '8.425');
    for (const weight of [{}, ...[null, '', '0', '-1', '8.1234'].map(unitWeightKg => ({ unitWeightKg }))]) {
      const result = parse(weight);
      assert.equal(result.success, false);
      assert.ok(result.error.issues.some(issue => issue.path.join('.') === 'body.unitWeightKg'));
    }
  });
  test('dữ liệu nhập: maxLoadKg dương, tối đa 3 chữ số thập phân, null để bỏ giới hạn; unitWeightKg tương tự', () => {
    const base = { warehouseId: 'a'.repeat(24), code: 'S1', name: 'Ô 1', locationType: 'STORAGE', usableLengthMm: '600', usableWidthMm: '600', isPickable: true, isActive: true, idempotencyKey: 'k1' };
    assert.equal(locationBody.safeParse({ ...base, maxLoadKg: '1200.125' }).data?.maxLoadKg, '1200.125');
    assert.equal(locationBody.safeParse({ ...base, maxLoadKg: 50 }).data?.maxLoadKg, '50');
    assert.equal(locationBody.safeParse({ ...base, maxLoadKg: null }).success, true);
    for (const bad of ['0', '-1', '1.2345', 'abc', 0]) assert.equal(locationBody.safeParse({ ...base, maxLoadKg: bad }).success, false, String(bad));
    // Only the unitWeightKg issues matter here; the other product fields are left out on purpose.
    const error = (value) => updateProductSchema.shape.body.safeParse({ unitWeightKg: value }).error.issues.some((issue) => issue.path.includes('unitWeightKg'));
    assert.equal(error('2.125'), false);
    assert.equal(error(null), false);
    assert.equal(error(undefined), false, 'không gửi thì giữ nguyên');
    assert.equal(error('1.0001'), true);
    assert.equal(error('0'), true);
  });
  test('dữ liệu nhập 09/12/2026: lệnh đổi chế độ tải trọng của kho và lệnh bỏ một giữ chỗ', () => {
    const switchBody = { mode: 'ENFORCED', reason: 'Triển khai', expectedUpdatedAt: '2026-12-09T00:00:00.000Z', idempotencyKey: 'k1' };
    assert.equal(weightEnforcementBody.safeParse(switchBody).success, true);
    for (const bad of [{ mode: 'ON' }, { reason: ' ' }, { reason: undefined }]) assert.equal(weightEnforcementBody.safeParse({ ...switchBody, ...bad }).success, false, JSON.stringify(bad));
    const release = { idempotencyKey: 'k1', expectedVersion: 3, reasonCode: 'PLAN_CHANGED' };
    assert.equal(releaseReservationBody.safeParse(release).success, true);
    assert.equal(releaseReservationBody.safeParse({ ...release, reasonCode: 'OTHER' }).success, false, 'Lý do khác cần ghi chú');
    assert.equal(releaseReservationBody.safeParse({ ...release, reasonCode: 'OTHER', note: 'Khách đổi ý' }).success, true);
    assert.equal(releaseReservationBody.safeParse({ ...release, reasonCode: 'WHATEVER' }).success, false);
  });
});

describe('consumeDestinationReservations (Phase 5E)', () => {
  const row = (fields) => ({ receiptLineId: 'R1', locationId: 'L1', reservedQty: '40', consumedQty: '0', status: 'ACTIVE', ...fields });
  test('xác nhận tiêu thụ đúng dòng và ô; một phần giữ ACTIVE; đủ thì CONSUMED', () => {
    const task = { destinationReservations: [row(), row({ locationId: 'L2', reservedQty: '10' })] };
    consumeDestinationReservations(task, [{ receiptLineId: 'R1', locationId: 'L1', qtyBase: '25' }, { receiptLineId: 'R1', locationId: 'L2', qtyBase: '10' }], { complete: false });
    assert.deepEqual(task.destinationReservations.map((r) => [r.status, r.consumedQty, r.closeReason]), [['ACTIVE', '25', undefined], ['CONSUMED', '10', 'CONFIRMED']]);
  });
  test('lệnh hoàn tất giải phóng phần còn lại; cất vào ô không giữ chỗ không đụng giữ chỗ khác', () => {
    const task = { destinationReservations: [row(), row({ status: 'RELEASED' })] };
    consumeDestinationReservations(task, [{ receiptLineId: 'R1', locationId: 'L9', qtyBase: '40' }], { complete: true });
    assert.deepEqual(task.destinationReservations.map((r) => [r.status, r.consumedQty, r.closeReason ?? null]), [['RELEASED', '0', 'TASK_FINISHED'], ['RELEASED', '0', null]]);
  });
});
