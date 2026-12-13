import assert from 'node:assert/strict';
import test from 'node:test';
import { CustomerReturn } from '../src/models/runtime.js';
import { scoped } from '../src/modules/return-workflows/native.shared.js';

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
