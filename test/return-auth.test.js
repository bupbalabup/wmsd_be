import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { User } from '../src/models/runtime.js';
import { authenticate } from '../src/middlewares/auth.js';

process.env.JWT_SECRET ||= 'test-only-access-secret';

test('concurrent return reads batch accounts, isolate callers and recheck disabled users', async t => {
  const ids = [1, 2, 3].map(n => String(n).padStart(24, '0'));
  let reads = 0;
  const accounts = ids.slice(0, 2).map(_id => ({ _id, isActive: true, roleId: { code: 'WAREHOUSE' } }));
  const query = data => ({ populate: async () => { reads++; return data.map(a => ({ ...a, $clone: () => structuredClone(a) })); } });
  t.mock.method(User, 'find', filter => query(accounts.filter(a => filter._id.$in.includes(a._id))));
  const request = async userId => {
    const token = jwt.sign({ userId }, process.env.JWT_SECRET);
    const req = { method: 'GET', originalUrl: '/api/customer-returns?page=1', headers: { authorization: 'Bearer ' + token } };
    await authenticate(req, null, () => {});
    return req.user;
  };
  const [a, b, c, missing] = await Promise.all([ids[0], ids[1], ids[0], ids[2]].map(request));
  assert.equal(a._id, ids[0]);
  assert.equal(b._id, ids[1]);
  assert.equal(c._id, ids[0]);
  assert.notEqual(a, c);
  assert.equal(missing, undefined);
  assert.equal(reads, 1);
  accounts[0].isActive = false;
  assert.equal(await request(ids[0]), undefined);
  assert.equal(reads, 2);
});
