// 09/12/2026 — Phase 5 integration tests (Report 5.2), driven through the HTTP API on an isolated replica-set database.
// 5A: warehouse 3D data for Mixed SKU locations and whole-location moves into occupied locations.
// 5B: transfer detail and putaway task access by permission and warehouse scope.
// 5D: location load (unitWeightKg x quantity, maxLoadKg), hard block, missing data, reductions, suggestions.
// 5E: destination reservations: reserve, consume, partial, replan, release, TTL expiry, concurrency, idempotency.
// Run: RUN_NATIVE_API_TESTS=1 MONGODB_TEST_PORT=<rs port> node --test test/phase5-capacity.integration.test.js
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as m from '../src/models/runtime.js';
import { enabled, key, openDatabase, closeDatabase, createFixture, startApi, stockAt, okStatus } from './helpers/phase4-fixture.js';
import { BIN, PIECE_MM3, enc, storage, stockInto, otherProduct, otherLot, balancesAt, receiveForPutaway, confirm, version } from './helpers/putaway-fixture.js';

/** Whole-location BF03 move as the 3D view sends it: one line per positive balance of the source. */
async function moveWhole(api, fx, source, destination) {
  const balances = await balancesAt(source);
  const created = await api('POST', '/location-movements', { idempotencyKey: key(), warehouseId: String(fx.warehouse._id), reason: 'Chuyển nguyên hàng từ sơ đồ 3D',
    lines: balances.map((row) => ({ sourceBalanceId: String(row._id), sourceBalanceVersion: row.version, toLocationId: String(destination._id), enteredUnit: 'PIECE', enteredQty: String(row.quantityBase) })) }, fx.worker);
  assert.ok(okStatus(created), JSON.stringify(created.body));
  const id = created.body.data.id;
  const send = async (acceptedRackFit) => {
    const current = (await api('GET', `/location-movements/${enc(id)}`, undefined, fx.worker)).body.data;
    return api('POST', `/location-movements/${enc(id)}/confirm`, { idempotencyKey: key(), expectedVersion: current.version,
      lines: current.items.map((row) => ({ lineId: String(row._id), actualQtyBase: String(row.qtyBase) })), ...(acceptedRackFit && { acceptedRackFit }) }, fx.worker);
  };
  return { balances, send };
}
const detail = async (api, fx) => (await api('GET', `/warehouse-catalogue/${enc(fx.warehouse._id)}`, undefined, fx.worker)).body.data;
const at = (warehouse, location) => warehouse.locations.find((row) => row.id === String(location._id));

describe('Phase 5 — sức chứa, sơ đồ 3D, tải trọng, giữ chỗ ô đích', { skip: !enabled && 'set RUN_NATIVE_API_TESTS=1 (needs local MongoDB replica set)' }, () => {
  let api;
  let stopApi;
  before(async () => { await openDatabase(); ({ api, close: stopApi } = await startApi()); });
  after(async () => { try { await stopApi?.(); } finally { await closeDatabase(); } });

  test('5A: dữ liệu ô 3D liệt kê mọi mã hàng, mọi lô, chất lượng, chủ hàng và thể tích gộp', async () => {
    const fx = await createFixture();
    const [shared, empty] = [await storage(fx, 'MIX', BIN.BIG), await storage(fx, 'EMPTY', BIN.BIG)];
    const fxB = await otherProduct(fx);
    const fxA2 = await otherLot(fx);
    await stockInto(api, fx, shared, 10);
    await stockInto(api, fxB, shared, 5);
    await stockInto(api, fxA2, shared, 2);

    const warehouse = await detail(api, fx);
    const cell = at(warehouse, shared).contents;
    assert.equal(cell.entries.length, 3);
    assert.deepEqual(cell.entries.map((row) => [row.sku, row.lot, row.quantityBase, row.qualityStatus, row.ownerType]).sort(),
      [[fx.product.sku, fx.lot.manufacturerLot, '100', 'GOOD', 'STORE'], [fx.product.sku, fxA2.lot.manufacturerLot, '20', 'GOOD', 'STORE'],
        [fxB.product.sku, fxB.lot.manufacturerLot, '50', 'GOOD', 'STORE']].sort());
    assert.equal(cell.occupiedVolumeMm3, String(170 * PIECE_MM3), 'thể tích gộp mọi số dư');
    assert.equal(cell.capacityVolumeMm3, String(400 * PIECE_MM3));
    assert.equal(cell.remainingVolumeMm3, String(230 * PIECE_MM3));
    assert.equal(cell.maxQuantityBase, undefined, 'nhiều mã hàng: không quy ra số lượng của lô đầu');
    assert.deepEqual([cell.productIds.length, cell.batchIds.length], [2, 3]);
    const blank = at(warehouse, empty);
    assert.equal(blank.contents, undefined);
    assert.equal(blank.capacityVolumeMm3, String(400 * PIECE_MM3), 'ô trống cũng có sức chứa từ máy chủ');
  });

  test('5A: chuyển nguyên ô vào ô đang có hàng; cảnh báo vượt khớp phép tính từ dữ liệu 3D; bỏ qua cảnh báo thì chuyển xong', async () => {
    const fx = await createFixture();
    const [target, source, roomy] = [await storage(fx, 'DST', BIN.BIG), await storage(fx, 'SRC', BIN.BIG), await storage(fx, 'ROOM', BIN.BIG)];
    const fxB = await otherProduct(fx);
    await stockInto(api, fx, target, 10);
    await stockInto(api, fxB, target, 5);
    const fxA2 = await otherLot(fx);
    await stockInto(api, fxA2, source, 20);
    await stockInto(api, fxB, source, 6);

    // Destination holds 150 pieces (two products); the source holds 260 (two products).
    const before = await detail(api, fx);
    const [src, dst] = [at(before, source).contents, at(before, target).contents];
    const expectedExcess = BigInt(dst.occupiedVolumeMm3) + BigInt(src.occupiedVolumeMm3) - BigInt(dst.capacityVolumeMm3);
    assert.equal(expectedExcess, BigInt(10 * PIECE_MM3), '150 + 260 - 400 viên');

    const over = await moveWhole(api, fx, source, target);
    assert.equal(over.balances.length, 2, 'nguồn có hai mã hàng, mọi số dư đều được chuyển');
    const warned = await over.send();
    assert.equal(warned.status, 400, JSON.stringify(warned.body));
    assert.equal(warned.body.code, 'RACK_FIT_WARNING');
    assert.equal(warned.body.details.warnings[0].excessVolumeMm3, String(expectedExcess), 'máy chủ và sơ đồ 3D tính cùng phần vượt');
    assert.equal((await stockAt(source, fxA2.lot)).quantity, 200, 'lần bị cảnh báo không ghi tồn');
    const done = await over.send(warned.body.details.token);
    assert.ok(okStatus(done), JSON.stringify(done.body));
    assert.deepEqual([(await stockAt(target, fx.lot)).quantity, (await stockAt(target, fxA2.lot)).quantity, (await stockAt(target, fxB.lot)).quantity,
      (await stockAt(source, fxA2.lot)).quantity], [100, 200, 110, 0]);

    // An inactive destination is refused by the server too.
    await stockInto(api, fx, roomy, 1);
    const closed = await storage(fx, 'OFF', BIN.BIG, { isActive: false });
    const point = await m.StockHoldingPoint.findOne({ type: 'LOCATION', locationId: roomy._id }).orFail();
    const balance = await m.InventoryBalance.findOne({ holdingPointId: point._id }).orFail();
    const refused = await api('POST', '/location-movements', { idempotencyKey: key(), warehouseId: String(fx.warehouse._id), reason: 'Ô ngưng',
      lines: [{ sourceBalanceId: String(balance._id), sourceBalanceVersion: balance.version, toLocationId: String(closed._id), enteredUnit: 'PIECE', enteredQty: '10' }] }, fx.worker);
    assert.ok(refused.status >= 400 && refused.status < 500, `${refused.status} ${JSON.stringify(refused.body)}`);
  });
  test('5B: chi tiết chuyển kho — có quyền mở được, thiếu quyền 403, kho khác không thấy; cất hàng giữ phạm vi kho', async () => {
    const [fx, fxDest, fxOther] = [await createFixture(), await createFixture(), await createFixture()];
    const bin = await storage(fx, 'SRC', BIN.BIG);
    await stockInto(api, fx, bin, 5);
    const created = await api('POST', '/warehouse-transfers', { idempotencyKey: key(), sourceWarehouseId: String(fx.warehouse._id), destinationWarehouseId: String(fxDest.warehouse._id),
      reason: 'Kiểm tra quyền', lines: [{ productId: String(fx.product._id), lotId: String(fx.lot._id), enteredUnit: 'PIECE', enteredQty: '10' }] }, fx.worker);
    assert.ok(okStatus(created), JSON.stringify(created.body));
    const id = created.body.data.id;
    const role = await m.Role.create({ code: 'ADMIN', name: 'Quản trị viên' });
    const stranger = await m.User.create({ username: 'nt-' + key(), fullName: 'Không quyền', passwordHash: 'test-only-unused', roleId: role._id, warehouseIds: [fx.warehouse._id] })
      .then((row) => m.User.findById(row._id).populate('roleId'));
    const read = (user) => api('GET', `/warehouse-transfers/${enc(id)}`, undefined, user);
    assert.equal((await read(fx.worker)).status, 200, 'thủ kho kho nguồn');
    assert.equal((await read(fxDest.worker)).status, 200, 'thủ kho kho đích');
    assert.equal((await read(fx.owner)).status, 200, 'chủ cửa hàng');
    assert.equal((await read(stranger)).status, 403, 'cùng kho nhưng thiếu stock_transfer:read');
    assert.equal((await read(fxOther.worker)).status, 404, 'thủ kho kho khác không thấy đơn');

    const t = await receiveForPutaway(api, fx, { boxes: 1 });
    const task = (user) => api('GET', `/warehouse-transfers/tasks/${enc(t.task._id)}`, undefined, user);
    assert.equal((await task(fx.worker)).status, 200);
    assert.equal((await task(stranger)).status, 403);
    assert.ok([403, 404].includes((await task(fxOther.worker)).status), 'lệnh cất hàng của kho khác');
  });


  // ---- 5D: weight capacity -------------------------------------------------------------------------------------
  test('5D: tải trọng — chặn cứng khi vượt, chi tiết lỗi đủ số liệu; cất một phần trong giới hạn; giảm tải không bị chặn', async () => {
    const fx = await createFixture();
    await m.Product.updateOne({ _id: fx.product._id }, { $set: { unitWeightKg: '2' } });
    const [heavy, free] = [await storage(fx, 'LOAD', BIN.BIG, { maxLoadKg: '140' }), await storage(fx, 'FREE', BIN.BIG)];
    await stockInto(api, fx, heavy, 5); // 50 pieces = 100 kg

    const t = await receiveForPutaway(api, fx, { boxes: 3 }); // 30 pieces = 60 kg
    const over = await confirm(api, fx, t.task._id, [{ receiptLineId: t.lineId, locationId: String(heavy._id) }]);
    assert.equal(over.status, 400, JSON.stringify(over.body));
    assert.equal(over.body.code, 'BIN_LOAD_EXCEEDED');
    assert.deepEqual(over.body.details, { locationId: String(heavy._id), locationCode: heavy.code, maxLoadKg: '140', occupiedKg: '100', reservedKg: '0', requestedKg: '60', projectedKg: '160' });
    assert.equal((await stockAt(heavy, fx.lot)).quantity, 50, 'không ghi gì khi bị chặn');
    // No override: a capacity token does not lift a load limit.
    const token = await confirm(api, fx, t.task._id, [{ receiptLineId: t.lineId, locationId: String(heavy._id) }], { acceptedRackFit: 'a'.repeat(64) });
    assert.equal(token.body.code, 'BIN_LOAD_EXCEEDED');

    // Suggestions plan only what the load allows (20 pieces = 40 kg), the rest goes elsewhere (whole cartons of 10).
    const advice = (await api('GET', `/warehouse-transfers/tasks/${enc(t.task._id)}/putaway-suggestions`, undefined, fx.worker)).body.data;
    const toHeavy = advice.lines[0].candidates.find((row) => row.locationId === String(heavy._id));
    assert.equal(toHeavy.remainingQuantityBase, '20');
    assert.equal(toHeavy.loadStatus, 'OK');
    const partial = await confirm(api, fx, t.task._id, [{ receiptLineId: t.lineId, locationId: String(heavy._id), qtyBase: '20' }, { receiptLineId: t.lineId, locationId: String(free._id), qtyBase: '10' }]);
    assert.ok(okStatus(partial), JSON.stringify(partial.body));
    assert.equal((await stockAt(heavy, fx.lot)).quantity, 70);

    const cell = at(await detail(api, fx), heavy);
    assert.deepEqual(cell.load, { status: 'OK', maxLoadKg: '140', occupiedKg: '140', reservedKg: '0', remainingKg: '0' });
    assert.equal(at(await detail(api, fx), free).load.status, 'WEIGHT_NOT_CONFIGURED', 'ô không khai báo tải trọng không được coi là đạt');

    // Lower the limit below the load: moving stock out (a reduction) is never blocked.
    await m.WarehouseLocation.updateOne({ _id: heavy._id }, { $set: { maxLoadKg: '10' } });
    const out = moveWhole(api, fx, heavy, free);
    const moved = await (await out).send();
    assert.ok(okStatus(moved), JSON.stringify(moved.body));
    assert.equal((await stockAt(heavy, fx.lot)).quantity, 0);
  });

  test('5D: thiếu khối lượng đơn vị — ô có giới hạn tải báo WEIGHT_NOT_CONFIGURED; Mixed SKU cộng tải mọi mã hàng', async () => {
    const fx = await createFixture();
    const limited = await storage(fx, 'LIM', BIN.BIG, { maxLoadKg: '500' });
    const unweighed = await receiveForPutaway(api, fx, { boxes: 1 });
    const refused = await confirm(api, fx, unweighed.task._id, [{ receiptLineId: unweighed.lineId, locationId: String(limited._id) }]);
    assert.equal(refused.status, 400);
    assert.equal(refused.body.code, 'WEIGHT_NOT_CONFIGURED');
    assert.deepEqual(refused.body.details.missingWeightProductIds, [String(fx.product._id)]);
    assert.equal(refused.body.details.locationCode, limited.code);

    await m.Product.updateOne({ _id: fx.product._id }, { $set: { unitWeightKg: '3.5' } });
    assert.ok(okStatus(await confirm(api, fx, unweighed.task._id, [{ receiptLineId: unweighed.lineId, locationId: String(limited._id) }])));
    const fxB = await otherProduct(fx, { unitWeightKg: '12.25' });
    await stockInto(api, fxB, limited, 2); // 20 x 12.25 = 245 kg
    const cell = at(await detail(api, fx), limited);
    assert.equal(cell.load.occupiedKg, '280', '10 x 3,5 + 20 x 12,25');
    assert.equal(cell.load.remainingKg, '220');
    const tooMuch = await receiveForPutaway(api, fxB, { boxes: 2 }); // +245 kg -> 525 kg
    const res = await confirm(api, fxB, tooMuch.task._id, [{ receiptLineId: tooMuch.lineId, locationId: String(limited._id) }]);
    assert.deepEqual([res.body.code, res.body.details.projectedKg], ['BIN_LOAD_EXCEEDED', '525']);
  });

  // ---- 5E: destination capacity reservation -------------------------------------------------------------------
  const reserve = (fx, taskId, destinations, fields = {}) => version(taskId).then((expectedVersion) =>
    api('POST', `/warehouse-transfers/tasks/${enc(taskId)}/destination-reservations`, { idempotencyKey: key(), expectedVersion, destinations, ...fields }, fx.worker));
  const reservations = async (taskId) => (await m.TransferOrder.findById(taskId).lean()).destinationReservations ?? [];

  test('5E: giữ chỗ → lệnh khác không dùng được chỗ đã giữ; xác nhận tiêu thụ; cất một phần giữ phần còn lại; đổi kế hoạch và hủy giải phóng', async () => {
    const fx = await createFixture();
    const [mid, spare] = [await storage(fx, 'MID', BIN.MID), await storage(fx, 'SPARE', BIN.BIG)]; // MID holds 60 pieces
    const [first, second] = [await receiveForPutaway(api, fx, { boxes: 4 }), await receiveForPutaway(api, fx, { boxes: 3 })];

    const held = await reserve(fx, first.task._id, [{ receiptLineId: first.lineId, locationId: String(mid._id), qtyBase: '40' }]);
    assert.ok(okStatus(held), JSON.stringify(held.body));
    const [row] = await reservations(first.task._id);
    assert.deepEqual([row.status, String(row.reservedQty), String(row.consumedQty)], ['ACTIVE', '40', '0']);
    assert.ok(row.expiresAt > new Date());

    // The other task: suggestions see 20 free pieces, a 30-piece reservation is refused, its confirmation warns.
    const advice = (await api('GET', `/warehouse-transfers/tasks/${enc(second.task._id)}/putaway-suggestions`, undefined, fx.worker)).body.data;
    assert.equal(advice.lines[0].candidates.find((c) => c.locationId === String(mid._id)).remainingQuantityBase, '20');
    const clash = await reserve(fx, second.task._id, [{ receiptLineId: second.lineId, locationId: String(mid._id), qtyBase: '30' }]);
    assert.equal(clash.status, 400);
    assert.equal(clash.body.code, 'DESTINATION_SPACE_INSUFFICIENT');
    assert.equal(clash.body.details.reservedVolumeMm3, String(40 * PIECE_MM3));
    const warned = await confirm(api, fx, second.task._id, [{ receiptLineId: second.lineId, locationId: String(mid._id) }]);
    assert.equal(warned.body.code, 'RACK_FIT_WARNING', 'chỗ đã giữ được tính khi lệnh khác cất vào');
    assert.equal(warned.body.details.warnings[0].reservedVolumeMm3, String(40 * PIECE_MM3));
    // The owner of the reservation still fits: its own reservation is not counted against it.
    const own = (await api('GET', `/warehouse-transfers/tasks/${enc(first.task._id)}/putaway-suggestions`, undefined, fx.worker)).body.data;
    assert.equal(own.lines[0].candidates.find((c) => c.locationId === String(mid._id)).remainingQuantityBase, '60');

    // Partial confirmation (20 of 40) consumes 20, the rest stays ACTIVE.
    const part = await confirm(api, fx, first.task._id, [{ receiptLineId: first.lineId, locationId: String(mid._id), qtyBase: '20' }]);
    assert.ok(okStatus(part), JSON.stringify(part.body));
    let [after] = await reservations(first.task._id);
    assert.deepEqual([after.status, String(after.consumedQty)], ['ACTIVE', '20']);
    const shown = (await api('GET', `/warehouse-transfers/tasks/${enc(first.task._id)}`, undefined, fx.worker)).body.data.destinationReservations;
    assert.deepEqual(shown.map((r) => [r.status, r.reservedQtyBase, r.consumedQtyBase]), [['ACTIVE', '40', '20']]);

    // New plan: the old reservation is released, the new one replaces it.
    assert.ok(okStatus(await reserve(fx, first.task._id, [{ receiptLineId: first.lineId, locationId: String(spare._id), qtyBase: '20' }])));
    const replanned = await reservations(first.task._id);
    assert.deepEqual(replanned.map((r) => [r.status, r.closeReason ?? null, String(r.locationId)]),
      [['RELEASED', 'REPLANNED', String(mid._id)], ['ACTIVE', null, String(spare._id)]]);
    // Over what still waits (20): refused, nothing changes.
    const tooMuch = await reserve(fx, first.task._id, [{ receiptLineId: first.lineId, locationId: String(spare._id), qtyBase: '21' }]);
    assert.equal(tooMuch.status, 400);
    assert.equal((await reservations(first.task._id)).filter((r) => r.status === 'ACTIVE').length, 1);
    // Empty plan: release only.
    assert.ok(okStatus(await reserve(fx, first.task._id, [])));
    assert.deepEqual((await reservations(first.task._id)).map((r) => r.status), ['RELEASED', 'RELEASED']);
    assert.equal((await reservations(first.task._id))[1].closeReason, 'CANCELLED');

    // The second task can now use the room; finishing a TO releases what it had reserved but not used.
    assert.ok(okStatus(await reserve(fx, second.task._id, [{ receiptLineId: second.lineId, locationId: String(spare._id), qtyBase: '30' }])));
    assert.ok(okStatus(await confirm(api, fx, second.task._id, [{ receiptLineId: second.lineId, locationId: String(spare._id), qtyBase: '30' }])));
    assert.deepEqual((await reservations(second.task._id)).map((r) => [r.status, r.closeReason]), [['CONSUMED', 'CONFIRMED']]);
    assert.ok(okStatus(await reserve(fx, first.task._id, [{ receiptLineId: first.lineId, locationId: String(spare._id), qtyBase: '20' }])));
    assert.ok(okStatus(await confirm(api, fx, first.task._id, [{ receiptLineId: first.lineId, locationId: String(mid._id), qtyBase: '20' }])));
    after = (await reservations(first.task._id)).at(-1);
    assert.deepEqual([after.status, after.closeReason, String(after.consumedQty)], ['RELEASED', 'TASK_FINISHED', '0']);
    assert.equal((await m.TransferOrder.findById(first.task._id)).workflowStatus, 'CONFIRMED');
  });

  test('5E: tải trọng gồm cả chỗ đã giữ; TTL hết hạn chỉ sau thời gian ân hạn; phiên bản cũ 409; phát lại cùng khóa', async () => {
    const fx = await createFixture();
    await m.Product.updateOne({ _id: fx.product._id }, { $set: { unitWeightKg: '1' } });
    const bin = await storage(fx, 'W', BIN.BIG, { maxLoadKg: '50' });
    const [a, b] = [await receiveForPutaway(api, fx, { boxes: 4 }), await receiveForPutaway(api, fx, { boxes: 2 })];
    const idem = key();
    const first = await reserve(fx, a.task._id, [{ receiptLineId: a.lineId, locationId: String(bin._id), qtyBase: '40' }], { idempotencyKey: idem });
    assert.ok(okStatus(first), JSON.stringify(first.body));
    // Same key again (a client retry): replayed, not reserved twice.
    const again = await api('POST', `/warehouse-transfers/tasks/${enc(a.task._id)}/destination-reservations`,
      { idempotencyKey: idem, expectedVersion: first.body.data.versionBefore ?? 1, destinations: [{ receiptLineId: a.lineId, locationId: String(bin._id), qtyBase: '40' }] }, fx.worker);
    assert.ok(okStatus(again), JSON.stringify(again.body));
    assert.equal((await reservations(a.task._id)).length, 1);
    const stale = await api('POST', `/warehouse-transfers/tasks/${enc(a.task._id)}/destination-reservations`,
      { idempotencyKey: key(), expectedVersion: 1, destinations: [] }, fx.worker);
    assert.equal(stale.status, 409);

    // 40 kg reserved: the other task may add 10 kg, not 20 kg.
    const heavy = await confirm(api, fx, b.task._id, [{ receiptLineId: b.lineId, locationId: String(bin._id) }]);
    assert.deepEqual([heavy.body.code, heavy.body.details?.reservedKg, heavy.body.details?.projectedKg], ['BIN_LOAD_EXCEEDED', '40', '60']);
    assert.ok(okStatus(await confirm(api, fx, b.task._id, [{ receiptLineId: b.lineId, locationId: String(bin._id), qtyBase: '10' }])));

    // TTL: past expiresAt the room is free for readers at once; the job marks it EXPIRED only after the grace time.
    const { expireDestinationReservations, EXPIRY_GRACE_MS } = await import('../src/modules/transfers/destination-reservations.js');
    const { expiresAt } = (await reservations(a.task._id))[0];
    assert.equal((await expireDestinationReservations({ now: new Date(expiresAt.getTime() + 1000) })).expired, 0, 'trong thời gian ân hạn');
    const cell = at(await detail(api, fx), bin);
    assert.equal(cell.load.reservedKg, '40', 'còn hạn: vẫn giữ');
    await m.TransferOrder.updateOne({ _id: a.task._id }, { $set: { 'destinationReservations.0.expiresAt': new Date(Date.now() - 1000) } });
    assert.equal(at(await detail(api, fx), bin).load.reservedKg, '0', 'quá hạn: không còn chiếm chỗ');
    const versionBefore = await version(a.task._id);
    assert.equal((await expireDestinationReservations({ now: new Date(Date.now() + EXPIRY_GRACE_MS) })).expired, 1);
    assert.deepEqual((await reservations(a.task._id)).map((r) => [r.status, r.closeReason]), [['EXPIRED', 'TTL']]);
    assert.equal(await version(a.task._id), versionBefore, 'không đổi phiên bản lệnh: màn hình đang mở vẫn xác nhận được');
    assert.ok(okStatus(await confirm(api, fx, a.task._id, [{ receiptLineId: a.lineId, locationId: String(bin._id), qtyBase: '40' }])));
  });

  test('5E: hai lệnh giữ cùng một ô cùng lúc — tuần tự hóa theo ô, đúng một lệnh được giữ', async () => {
    const fx = await createFixture();
    const mid = await storage(fx, 'RACE', BIN.MID); // 60 pieces
    const tasks = [await receiveForPutaway(api, fx, { boxes: 4 }), await receiveForPutaway(api, fx, { boxes: 4 })];
    const results = await Promise.all(tasks.map((t) => reserve(fx, t.task._id, [{ receiptLineId: t.lineId, locationId: String(mid._id), qtyBase: '40' }])));
    const ok = results.filter(okStatus), refused = results.filter((r) => !okStatus(r));
    assert.equal(ok.length, 1, JSON.stringify(results.map((r) => [r.status, r.body?.code])));
    assert.deepEqual(refused.map((r) => [r.status, r.body.code]), [[400, 'DESTINATION_SPACE_INSUFFICIENT']]);
    const active = (await m.TransferOrder.find({ _id: { $in: tasks.map((t) => t.task._id) } }).lean()).flatMap((t) => t.destinationReservations ?? []);
    assert.equal(active.filter((r) => r.status === 'ACTIVE').length, 1);
  });

});
