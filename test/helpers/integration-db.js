import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import * as m from '../../src/models/runtime.js';
import { PERMISSION_CATALOGUE, ROLE_PERMISSIONS } from '../../src/seeds/data/permissions.data.js';

export async function openTestDatabase(t, port, replicaSet) {
  const database = 'hieudt_test_' + new mongoose.Types.ObjectId();
  const online = process.env.RUN_WAREHOUSE_ONLINE_TESTS === '1';
  const uri = online ? process.env.MONGODB_URI : 'mongodb://127.0.0.1:' + port + '/?replicaSet=' + replicaSet;
  if (!uri) throw new Error('MONGODB_URI is required for online tests');
  await mongoose.connect(uri, { dbName: database, serverSelectionTimeoutMS: online ? 15000 : 5000 });
  assert.equal(mongoose.connection.name, database);
  t.after(async () => {
    try {
      assert.equal(mongoose.connection.name, database);
      await mongoose.connection.dropDatabase();
    } finally {
      await mongoose.disconnect();
    }
  });
  const models = [...m.models.values()];
  for (let i = 0; i < models.length; i += 6) {
    await Promise.all(models.slice(i, i + 6).map(async model => {
      await model.createCollection();
      await model.createIndexes();
    }));
  }
}

export async function createActors(accounts) {
  const permissions = await m.Permission.insertMany(PERMISSION_CATALOGUE.map(p => ({ code: p.code, name: p.code, description: p.description })));
  const roles = new Map();
  for (const code of new Set(accounts.map(account => account.role))) {
    const permissionIds = permissions.filter(p => ROLE_PERMISSIONS[code].includes(p.code)).map(p => p._id);
    roles.set(code, await m.Role.create({ code, name: code, permissionIds }));
  }
  const actors = [];
  for (const { username, role, warehouse, passwordHash = 'unused' } of accounts) {
    const user = await m.User.create({ username, fullName: username, passwordHash, roleId: roles.get(role)._id, warehouseIds: [warehouse._id] });
    actors.push(await m.User.findById(user._id).populate({ path: 'roleId', populate: { path: 'permissionIds' } }));
  }
  return actors;
}
