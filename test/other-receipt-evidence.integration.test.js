// 09/12/2026 — Phase 5C integration test (Report 5.2): Other Receipt end to end with the real evidence upload API.
// Evidence goes through POST /purchase-documents/:id/evidence/uploads and /evidence/attach with the existing local
// storage provider (EVIDENCE_STORAGE_PROVIDER=local, a temporary folder); nothing is written to the database by hand.
// Then submit → approve → post into RECEIVING, and a BF03 location move puts the goods into a Mixed SKU location.
// Run: RUN_NATIVE_API_TESTS=1 MONGODB_TEST_PORT=<rs port> node --test test/other-receipt-evidence.integration.test.js
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, rename, writeFile, stat, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { once } from 'node:events';

// The storage provider and folder are read when evidence-storage.js loads, so set them before importing the app.
const storageRoot = await mkdtemp(join(tmpdir(), 'wmsd-evidence-'));
process.env.EVIDENCE_STORAGE_PROVIDER = 'local';
process.env.EVIDENCE_LOCAL_DIR = join(storageRoot, 'store');

const { PNG } = await import('pngjs');
const jwt = (await import('jsonwebtoken')).default;
const m = await import('../src/models/runtime.js');
const { createApp } = await import('../src/app.js');
const { cleanupPurchaseEvidence } = await import('../src/modules/po-receiving/purchase-evidence.service.js');
const { enabled, key, openDatabase, closeDatabase, createFixture, startApi, stockAt, okStatus } = await import('./helpers/phase4-fixture.js');
const { BIN, enc, storage, stockInto, otherProduct } = await import('./helpers/putaway-fixture.js');

const png = (width = 2) => PNG.sync.write(new PNG({ width, height: 2 }));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const exists = (path) => stat(path).then(() => true, () => false);

describe('Nhập khác — tải chứng cứ thật, ghi tồn vào khu nhận, cất vào ô Mixed SKU', { skip: !enabled && 'set RUN_NATIVE_API_TESTS=1 (needs local MongoDB replica set)' }, () => {
  let api, stopApi, server, base;
  before(async () => {
    await openDatabase();
    ({ api, close: stopApi } = await startApi());
    server = createApp({ logRequests: false }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = `http://127.0.0.1:${server.address().port}/api`;
  });
  after(async () => {
    try { await stopApi?.(); await new Promise((resolve) => server.close(resolve)); } finally { await closeDatabase(); await rm(storageRoot, { recursive: true, force: true }); }
  });
  /** Multipart upload exactly as the browser sends it (field `file`). */
  async function upload(id, actor, bytes, name = 'bien-ban.png', type = 'image/png') {
    const form = new FormData();
    if (bytes) form.append('file', new Blob([bytes], { type }), name);
    const token = jwt.sign({ userId: String(actor._id) }, process.env.JWT_SECRET || 'wmsd_default_super_secret_jwt_key_2026');
    const response = await fetch(`${base}/purchase-documents/${enc(id)}/evidence/uploads`, { method: 'POST', headers: { authorization: 'Bearer ' + token }, body: form });
    return { status: response.status, body: await response.json().catch(() => null) };
  }
  const receipt = (id) => m.OtherGoodsReceipt.findById(id).orFail();
  async function step(id, path, actor, fields = {}) {
    return api('POST', `/goods-receipts/other/${enc(id)}/${path}`, { expectedVersion: (await receipt(id)).version, operationKey: key(), ...fields }, actor);
  }
  const fileOf = (attachment) => join(process.env.EVIDENCE_LOCAL_DIR, ...attachment.storageKey.split('/'));

  test('luồng chính: tải chứng cứ → gắn → gửi duyệt → duyệt → ghi tồn vào khu nhận → BF03 cất vào ô Mixed SKU; sổ kho khớp tồn', async () => {
    const fx = await createFixture();
    const dock = await m.WarehouseLocation.create({
      warehouseId: fx.warehouse._id, code: 'DOCK', locationType: 'RECEIVING', usableLengthMm: '10000', usableWidthMm: '10000',
    });
    const mixed = await storage(fx, 'MIX', BIN.BIG);
    await stockInto(api, fx, mixed, 3); // product A already in the location
    const fxB = await otherProduct(fx);

    const created = await api('POST', '/goods-receipts/other', { operationKey: key(), warehouseId: String(fx.warehouse._id), reason: 'Hàng tặng kèm',
      lines: [{ productId: String(fxB.product._id), lotId: String(fxB.lot._id), enteredUnit: 'PIECE', enteredQty: '40', destinationLocationId: String(dock._id), qualityCode: 'GOOD' }] }, fx.worker);
    assert.ok(okStatus(created), JSON.stringify(created.body));
    const id = created.body.data.id;

    // Without evidence the receipt cannot be submitted.
    const bare = await step(id, 'submit', fx.worker);
    assert.equal(bare.status, 400);
    assert.match(bare.body.message, /Thiếu bằng chứng/);

    // Upload: real API, local storage, metadata checked against the bytes sent.
    const bytes = png();
    const uploaded = await upload(id, fx.worker, bytes);
    assert.equal(uploaded.status, 200, JSON.stringify(uploaded.body));
    assert.deepEqual([uploaded.body.data.mediaType, uploaded.body.data.sizeBytes], ['image/png', bytes.length]);
    const temporary = await m.Attachment.findById(uploaded.body.data.attachmentId).orFail();
    assert.deepEqual([temporary.status, temporary.purpose, temporary.ownerDocumentType, String(temporary.ownerDocumentId), temporary.originalName, temporary.checksum, String(temporary.uploadedBy), temporary.accessCategory],
      ['TEMPORARY', 'PURCHASE_EVIDENCE', 'goods_receipts', id, 'bien-ban.png', sha256(bytes), String(fx.worker._id), 'BUSINESS']);
    assert.ok(temporary.expiresAt > new Date());
    assert.deepEqual(await readFile(fileOf(temporary)), bytes, 'tệp nằm đúng chỗ trong bộ lưu trữ local');

    const attachKey = key();
    const attach = async (operationKey = key()) => api('POST', `/purchase-documents/${enc(id)}/evidence/attach`,
      { expectedVersion: (await receipt(id)).version, operationKey, attachmentId: String(temporary._id) }, fx.worker);
    const attached = await attach(attachKey);
    assert.ok(okStatus(attached), JSON.stringify(attached.body));
    const kept = await m.Attachment.findById(temporary._id).orFail();
    assert.deepEqual([kept.status, kept.expiresAt, kept.uploadSessionId], ['ATTACHED', undefined, undefined]);
    assert.deepEqual((await receipt(id)).evidenceIds.map(String), [String(temporary._id)]);
    // Same attachment again with a new key: refused; the receipt keeps one evidence.
    const again = await attach();
    assert.equal(again.status, 400, JSON.stringify(again.body));
    assert.equal((await receipt(id)).evidenceIds.length, 1);
    const listed = await api('GET', `/purchase-documents/${enc(id)}/evidence`, undefined, fx.worker);
    assert.deepEqual(listed.body.data.items.map((row) => [row.id ?? row._id, row.storageKey]), [[String(temporary._id), undefined]], 'không lộ đường dẫn lưu trữ');
    const download = await api('GET', `/purchase-documents/${enc(id)}/evidence/${enc(temporary._id)}/download`, undefined, fx.worker);
    assert.equal(download.status, 200);
    assert.equal(download.body.data.url, `data:image/png;base64,${bytes.toString('base64')}`);

    // Submit, approve (owner), post into RECEIVING.
    for (const [path, actor, fields] of [['submit', fx.worker, {}], ['approve', fx.owner, { decision: 'APPROVE', reason: 'Đồng ý' }], ['post', fx.worker, {}]]) {
      const res = await step(id, path, actor, fields);
      assert.ok(okStatus(res), `${path}: ${res.status} ${JSON.stringify(res.body)}`);
    }
    const posted = await receipt(id);
    assert.equal(posted.workflowStatus, 'POSTED');
    assert.equal((await stockAt(dock, fxB.lot)).quantity, 40, 'hàng nằm ở khu nhận');
    const receiptPosting = await m.StockTransaction.findById(posted.stockTransactionId).orFail();
    assert.deepEqual(receiptPosting.movements.map((move) => String(move.quantityBase)), ['40']);

    // No putaway TO is opened for an Other Receipt (current rule); a BF03 move takes the goods to storage.
    assert.equal(await m.InternalTransferRequirement.countDocuments({ 'header.sourceDocumentId': posted._id }), 0);
    const dockPoint = await m.StockHoldingPoint.findOne({ type: 'LOCATION', locationId: dock._id }).orFail();
    const source = await m.InventoryBalance.findOne({ holdingPointId: dockPoint._id, batchId: fxB.lot._id }).orFail();
    const move = await api('POST', '/location-movements', { idempotencyKey: key(), warehouseId: String(fx.warehouse._id), reason: 'Cất hàng nhập khác',
      lines: [{ sourceBalanceId: String(source._id), sourceBalanceVersion: source.version, toLocationId: String(mixed._id), enteredUnit: 'PIECE', enteredQty: '40' }] }, fx.worker);
    assert.ok(okStatus(move), JSON.stringify(move.body));
    const order = await m.TransferOrder.findById(move.body.data.id).orFail();
    const confirmed = await api('POST', `/location-movements/${enc(order._id)}/confirm`, { idempotencyKey: key(), expectedVersion: order.version,
      lines: [{ lineId: String(order.items[0]._id), actualQtyBase: '40' }] }, fx.worker);
    assert.ok(okStatus(confirmed), JSON.stringify(confirmed.body));
    assert.deepEqual([(await stockAt(dock, fxB.lot)).quantity, (await stockAt(mixed, fxB.lot)).quantity, (await stockAt(mixed, fx.lot)).quantity], [0, 40, 30]);

    // Ledger: for every balance touched, Σ in − Σ out over all postings equals the stored quantity.
    const balanceIds = (await m.InventoryBalance.find({ batchId: { $in: [fx.lot._id, fxB.lot._id] } }).lean());
    for (const balance of balanceIds) {
      const postings = await m.StockTransaction.find({ $or: [{ 'movements.toBalanceId': balance._id }, { 'movements.fromBalanceId': balance._id }] }).lean();
      let net = 0;
      for (const move of postings.flatMap((row) => row.movements)) {
        if (String(move.toBalanceId) === String(balance._id)) net += Number(move.quantityBase);
        if (String(move.fromBalanceId) === String(balance._id)) net -= Number(move.quantityBase);
      }
      assert.equal(net, Number(balance.quantityBase), `sổ kho khớp số dư ${balance._id}`);
    }
  });

  test('chứng cứ không hợp lệ, thiếu tệp, tải trùng, lỗi lưu trữ và dọn tệp tạm', async () => {
    const fx = await createFixture({ locationType: 'RECEIVING' });
    const created = await api('POST', '/goods-receipts/other', { operationKey: key(), warehouseId: String(fx.warehouse._id), reason: 'Kiểm tra tệp',
      lines: [{ productId: String(fx.product._id), lotId: String(fx.lot._id), enteredUnit: 'PIECE', enteredQty: '5', destinationLocationId: String(fx.locations[0]._id), qualityCode: 'GOOD' }] }, fx.worker);
    assert.ok(okStatus(created), JSON.stringify(created.body));
    const id = created.body.data.id;
    const count = () => m.Attachment.countDocuments({ ownerDocumentId: id });

    const text = await upload(id, fx.worker, Buffer.from('không phải ảnh'), 'ghi-chu.txt', 'text/plain');
    assert.equal(text.status, 400);
    const fakePng = await upload(id, fx.worker, Buffer.concat([png().subarray(0, 8), Buffer.from('hỏng')]), 'gia.png');
    assert.equal(fakePng.status, 400, 'đuôi .png nhưng nội dung hỏng');
    const missing = await upload(id, fx.worker, undefined);
    assert.equal(missing.status, 400);
    assert.equal(await count(), 0, 'tệp bị từ chối không tạo bản ghi');

    // The same bytes twice: two separate temporary uploads; only attached ones count as evidence.
    const bytes = png(3);
    const [first, second] = [await upload(id, fx.worker, bytes), await upload(id, fx.worker, bytes)];
    assert.deepEqual([first.status, second.status], [200, 200]);
    assert.notEqual(first.body.data.attachmentId, second.body.data.attachmentId);
    assert.equal((await receipt(id)).evidenceIds.length, 0);

    // Another user's upload cannot be attached by this user.
    const colleague = await m.User.create({ username: 'kho2-' + key(), fullName: 'Thủ kho 2', passwordHash: 'test-only-unused', roleId: fx.worker.roleId._id, warehouseIds: [fx.warehouse._id] })
      .then((row) => m.User.findById(row._id).populate('roleId'));
    const foreign = await upload(id, colleague, png(4));
    assert.equal(foreign.status, 200, JSON.stringify(foreign.body));
    const stolen = await api('POST', `/purchase-documents/${enc(id)}/evidence/attach`, { expectedVersion: (await receipt(id)).version, operationKey: key(), attachmentId: foreign.body.data.attachmentId }, fx.worker);
    assert.equal(stolen.status, 404);

    // Storage failure: the storage folder is replaced by a file, so writing fails; the record is expired at once.
    const store = process.env.EVIDENCE_LOCAL_DIR;
    await rename(store, store + '.bak');
    await writeFile(store, 'not a folder');
    try {
      const failed = await upload(id, fx.worker, png(5));
      assert.ok(failed.status >= 500, `${failed.status} ${JSON.stringify(failed.body)}`);
    } finally { await rm(store, { force: true }); await rename(store + '.bak', store); }
    const broken = await m.Attachment.findOne({ ownerDocumentId: id, status: 'TEMPORARY', expiresAt: { $lte: new Date() } }).orFail();
    assert.ok(!(await exists(fileOf(broken))));

    // Cleanup after expiry removes every unattached upload and its file; attached evidence is never touched.
    const keep = first.body.data.attachmentId;
    assert.ok(okStatus(await api('POST', `/purchase-documents/${enc(id)}/evidence/attach`, { expectedVersion: (await receipt(id)).version, operationKey: key(), attachmentId: keep }, fx.worker)));
    const secondRow = await m.Attachment.findById(second.body.data.attachmentId).orFail();
    assert.ok(await exists(fileOf(secondRow)));
    const { removed } = await cleanupPurchaseEvidence({ now: new Date(Date.now() + 2 * 86_400_000), limit: 50 });
    assert.ok(removed >= 3, `removed ${removed}`);
    assert.equal((await m.Attachment.findById(second.body.data.attachmentId)).status, 'SUPERSEDED');
    assert.ok(!(await exists(fileOf(secondRow))), 'tệp tạm đã xóa khỏi bộ lưu trữ');
    const attachedRow = await m.Attachment.findById(keep).orFail();
    assert.equal(attachedRow.status, 'ATTACHED');
    assert.ok(await exists(fileOf(attachedRow)), 'chứng cứ đã gắn được giữ');
  });
});
