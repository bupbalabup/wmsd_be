import assert from 'node:assert/strict';
import test from 'node:test';
import { PNG } from 'pngjs';
import jpeg from 'jpeg-js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CustomerReturn, SupplierReturn, CustomerReturnReceipt, SupplierReturnIssue, StockReversal, AuditLog, OperationRecord, ApprovalHistory, User } from '../src/models/runtime.js';
import { read } from './helpers/unit-persistence.js';
import activityRouter from '../src/modules/document-activity/activity.routes.js';
import { returnActivity, voucherResult } from '../src/modules/return-workflows/return-activity.js';
import { scoped } from '../src/modules/return-workflows/native.shared.js';

test('local return thumbnails are reduced JPEGs and leave the original intact', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'return-photo-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const previous = { ...process.env };
  let storage;
  try {
    process.env.EVIDENCE_STORAGE_PROVIDER = 'local';
    process.env.EVIDENCE_LOCAL_DIR = dir;
    storage = (await import('../src/shared/utils/evidence-storage.js?thumbnail-test')).evidenceStorage;
  } finally {
    for (const key of ['EVIDENCE_STORAGE_PROVIDER', 'EVIDENCE_LOCAL_DIR']) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
  const image = new PNG({ width: 512, height: 256 });
  image.data.fill(180);
  for (const format of ['png', 'jpg']) {
    const key = 'sep490/returns/test-' + format;
    const source = format === 'png' ? PNG.sync.write(image) : jpeg.encode(image).data;
    await storage.upload(source, { type: 'authenticated', public_id: key });
    const small = await storage.thumbnail(key, format);
    const decoded = jpeg.decode(Buffer.from(small.split(',')[1], 'base64'));
    assert.deepEqual([decoded.width, decoded.height], [128, 64]);
    assert.equal((await storage.download(key, format, 'image')).split(',')[1], source.toString('base64'));
  }
});

for (const Model of [CustomerReturn, SupplierReturn]) {
  test(`${Model.modelName} drafts stay private until submitted`, async t => {
    const owner = { _id: 'owner', isActive: true, roleId: { code: 'OWNER' } };
    const doc = { workflowStatus: 'DRAFT', createdBy: 'creator', header: { warehouseId: 'w1' } };
    t.mock.method(Model, 'findById', () => ({ session: async () => doc }));
    await assert.rejects(scoped(Model, 'draft', owner), { statusCode: 404 });
    doc.header.wasSubmitted = true;
    assert.equal(await scoped(Model, 'draft', owner), doc);
  });
}

test('return activity shows the recorded review and role, never current permissions or raw audit changes', async t => {
  const owner = { _id: 'owner', isActive: true, roleId: { code: 'OWNER' } };
  const doc = { _id: 'CR1', header: { warehouseId: 'w1' }, createdBy: 'sales', createdAt: new Date(1) };
  read(t, CustomerReturn, 'findById', doc);
  read(t, AuditLog, 'find', [{ _id: 'a', action: 'REVIEW_CR_REQUEST', operationId: 'op',
    actorId: 'owner', actorSnapshot: { roleCode: 'OWNER' }, occurredAt: new Date(2), changes: [{ field: 'secret' }] }]);
  read(t, OperationRecord, 'find', [{ _id: 'op', decisionId: 'd', resultCode: 'DRAFT' }]);
  read(t, ApprovalHistory, 'find', [{ _id: 'd', decision: 'REVISE', reason: 'Sai số lượng' }]);
  read(t, User, 'find', [{ _id: 'owner', fullName: 'Lan', roleId: { code: 'SALES' } }]);
  const { events } = await returnActivity(owner, 'customer-returns', doc._id);
  assert.deepEqual(events.map(event => event.action), ['REVIEW_CR_REQUEST', 'CREATE_CR']);
  assert.equal(events[0].actor.name, 'Lan');
  assert.equal(events[0].actor.roleCode, 'OWNER');
  assert.equal(events[0].decision, 'REVISE');
  assert.equal(events[0].reason, 'Sai số lượng');
  assert.equal(events[0].changes, undefined);
  await assert.rejects(returnActivity({ ...owner, roleId: { code: 'WAREHOUSE' }, warehouseIds: ['w2'] }, 'customer-returns', doc._id), { statusCode: 403 });
});

for (const supplier of [true, false]) {
  const resource = supplier ? 'supplier-returns' : 'customer-returns';
  const Model = supplier ? SupplierReturn : CustomerReturn;
  const Voucher = supplier ? SupplierReturnIssue : CustomerReturnReceipt;
  test(`${resource} history only shows events of the selected voucher`, async t => {
    const user = { _id: 'keeper', isActive: true, roleId: { code: 'WAREHOUSE' }, warehouseIds: ['w1'] };
    const doc = { _id: 'parent', header: { warehouseId: 'w1' } };
    read(t, Model, 'findById', doc);
    const voucher = new Voucher({ _id: 'TEST-001', header: {}, workflowStatus: 'DRAFT', version: 1 });
    const lookup = read(t, Voucher, 'findOne', voucher);
    const replaced = new Voucher({ _id: 'TEST-002', header: {}, workflowStatus: 'CANCELLED', version: 2 });
    const first = voucherResult([voucher], [replaced]);
    assert.deepEqual(first.resultRefs.map(link => link.documentId), [voucher._id]);
    assert.deepEqual(first.auditChanges.map(change => change.after.id), [String(voucher._id), String(replaced._id)]);
    voucher.version = 2;
    voucher.workflowStatus = 'POSTED';
    read(t, AuditLog, 'find', [
      { _id: 'other', operationId: 'op2', changes: [{ field: 'returnVoucher', after: { id: 'TEST-002' } }] },
      { _id: 'first', changes: first.auditChanges },
      { _id: 'second', changes: voucherResult([voucher]).auditChanges },
    ]);
    read(t, OperationRecord, 'find', [{ _id: 'op2', resultRefs: [{ documentType: Voucher.collection.name, documentId: 'TEST-002' }] }]);
    read(t, ApprovalHistory, 'find', []);
    read(t, StockReversal, 'find', []);
    read(t, User, 'find', []);
    const { events } = await returnActivity(user, resource, doc._id, voucher._id);
    assert.equal(lookup.mock.calls[0].arguments[0][supplier ? 'header.supplierReturnId' : 'header.returnId'], doc._id);
    assert.deepEqual(events.map(event => event.id), ['second', 'first']);
    assert.equal(events[0].before.status, 'DRAFT');
    assert.equal(events[0].after.status, 'POSTED');
  });
}

test('simultaneous customer return reads share a lookup within the same warehouse scope only', async t => {
  const user = { isActive: true, roleId: { code: 'WAREHOUSE' }, warehouseIds: ['w1'] };
  const doc = { header: { warehouseId: 'w1' } };
  const lookup = t.mock.method(CustomerReturn, 'findById', () => ({ session: async () => doc }));
  const read = (actor, session) => scoped(CustomerReturn, 'CR1', actor, session, 'customer_return:read');
  const results = await Promise.allSettled([
    read(user), read({ ...user }), read({ ...user, warehouseIds: ['w2'] }),
  ]);
  assert.deepEqual(results.map(r => r.status), ['fulfilled', 'fulfilled', 'rejected']);
  assert.equal(lookup.mock.callCount(), 2);
  await Promise.all([read(user), read(user, {})]);
  assert.equal(lookup.mock.callCount(), 4);
});

// The general history router is mounted first; a route there would hide the before/after data of return requests.
test('general history router leaves customer and supplier returns to their own endpoint', () => {
  const paths = activityRouter.stack.map(layer => layer.route?.path);
  assert.ok(paths.includes('/replenishments/:id/activity'));
  for (const resource of ['customer-returns', 'supplier-returns']) assert.ok(!paths.includes('/' + resource + '/:id/activity'));
});
