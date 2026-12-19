// 19/12/2026: Sales Order -> Customer Request. Renames the collection sales_orders -> customer_requests,
// field names (salesOrderId, soLineId, ...) and identifier values (SALES_ORDER, sales_order:read, ...)
// in every collection, then rebuilds the affected indexes from the models.
// Preview:  node scripts/migrate-customer-request-rename.mjs
// Apply:    node scripts/migrate-customer-request-rename.mjs --apply --backup <new-file.ejson>
// Uses MONGODB_URI from the environment or .env. Running it again after success changes nothing.
import 'dotenv/config';
import { writeFileSync } from 'node:fs';
import mongoose from 'mongoose';
import {
  OLD_COLLECTION, NEW_COLLECTION, renameDocument, isStaleIndex, summarize,
} from '../src/migrations/customer-request-rename.js';

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const backup = args.includes('--backup') ? args[args.indexOf('--backup') + 1] : null;
if (apply && !backup) throw new Error('--apply needs --backup <new-file.ejson>');
if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not set');

await mongoose.connect(process.env.MONGODB_URI, { autoIndex: false, autoCreate: false });
const db = mongoose.connection.db;
const { EJSON } = mongoose.mongo.BSON;

async function collectionNames() {
  return (await db.listCollections({}, { nameOnly: false }).toArray())
    .filter(({ name, type }) => type === 'collection' && !name.startsWith('system.'))
    .map(({ name }) => name).sort();
}

async function scan() {
  const names = await collectionNames();
  const plan = { rename: null, collections: {}, staleIndexes: {}, conflicts: [] };
  if (names.includes(OLD_COLLECTION)) {
    const target = names.includes(NEW_COLLECTION) ? await db.collection(NEW_COLLECTION).countDocuments() : null;
    plan.rename = { from: OLD_COLLECTION, to: NEW_COLLECTION, documents: await db.collection(OLD_COLLECTION).countDocuments(), targetDocuments: target };
  }
  for (const name of names) {
    const docs = [];
    const changes = [];
    for await (const doc of db.collection(name).find()) {
      const result = renameDocument(doc);
      for (const conflict of result.conflicts) plan.conflicts.push(`${name} ${doc._id}: ${conflict}`);
      if (result.changes.length) { docs.push(result.value); changes.push(...result.changes); }
    }
    const stale = (await db.collection(name).indexes()).filter(isStaleIndex);
    if (docs.length) plan.collections[name] = { documents: docs.length, changes: summarize(changes), rewritten: docs };
    if (stale.length) plan.staleIndexes[name] = stale.map(({ name: indexName, key }) => ({ name: indexName, key }));
  }
  return plan;
}

const report = (plan) => ({
  database: db.databaseName,
  mode: apply ? 'apply' : 'preview',
  rename: plan.rename,
  collections: Object.fromEntries(Object.entries(plan.collections).map(([name, { documents, changes }]) => [name, { documents, changes }])),
  staleIndexes: plan.staleIndexes,
  conflicts: plan.conflicts,
});

try {
  const plan = await scan();
  console.log(JSON.stringify(report(plan), null, 2));
  if (apply) {
    if (plan.conflicts.length) throw new Error('Blocked by conflicts; nothing was written.');
    if (plan.rename?.targetDocuments) throw new Error(`Blocked: ${NEW_COLLECTION} already has documents; nothing was written.`);
    const touched = new Set([...Object.keys(plan.collections), ...Object.keys(plan.staleIndexes)]);
    if (plan.rename) touched.add(OLD_COLLECTION);
    // Every touched collection is saved whole, with its index definitions, before any write.
    const saved = {};
    for (const name of touched) {
      saved[name] = { indexes: await db.collection(name).indexes(), docs: await db.collection(name).find().toArray() };
    }
    writeFileSync(backup, EJSON.stringify({ database: db.databaseName, savedAt: new Date().toISOString(), collections: saved }, { relaxed: false }), { flag: 'wx' });

    // 1. Drop indexes on old field names first: a unique index on a renamed field would see every
    //    rewritten document as a duplicate null.
    for (const [name, indexes] of Object.entries(plan.staleIndexes)) {
      for (const index of indexes) await db.collection(name).dropIndex(index.name);
    }
    // 2. Rename the collection, keeping its documents and remaining indexes.
    if (plan.rename) {
      if (plan.rename.targetDocuments === 0) await db.collection(NEW_COLLECTION).drop();
      try {
        await db.collection(OLD_COLLECTION).rename(NEW_COLLECTION);
      } catch (error) {
        // Some hosted tiers refuse renameCollection: copy, check the count, then drop the old collection.
        console.warn(`renameCollection refused (${error.codeName ?? error.message}); copying instead`);
        const docs = saved[OLD_COLLECTION].docs;
        await db.createCollection(NEW_COLLECTION);
        if (docs.length) await db.collection(NEW_COLLECTION).insertMany(docs, { ordered: true });
        const copied = await db.collection(NEW_COLLECTION).countDocuments();
        if (copied !== docs.length) throw new Error(`Copied ${copied} of ${docs.length}; ${OLD_COLLECTION} kept`);
        await db.collection(OLD_COLLECTION).drop();
      }
      if (plan.collections[OLD_COLLECTION]) {
        plan.collections[NEW_COLLECTION] = plan.collections[OLD_COLLECTION];
        delete plan.collections[OLD_COLLECTION];
      }
    }
    // 3. Rewrite documents in place, matched by _id.
    for (const [name, { rewritten }] of Object.entries(plan.collections)) {
      for (let i = 0; i < rewritten.length; i += 200) {
        const ops = rewritten.slice(i, i + 200).map((doc) => ({ replaceOne: { filter: { _id: doc._id }, replacement: doc } }));
        const result = await db.collection(name).bulkWrite(ops, { ordered: true });
        if (result.matchedCount !== ops.length) throw new Error(`${name}: matched ${result.matchedCount} of ${ops.length}`);
      }
    }
    // 4. Rebuild missing indexes from the registered models of every touched collection.
    const { models } = await import('../src/models/runtime.js');
    const rebuilt = [];
    for (const Model of models.values()) {
      const collection = Model.collection.name;
      if (!touched.has(collection) && !(plan.rename && collection === NEW_COLLECTION)) continue;
      await Model.createIndexes();
      rebuilt.push(collection);
    }
    // 5. Verify: a second scan must find nothing left to change.
    const after = await scan();
    const left = { rename: after.rename, collections: Object.keys(after.collections), staleIndexes: Object.keys(after.staleIndexes), conflicts: after.conflicts.length };
    console.log(JSON.stringify({ applied: true, backup, rebuiltIndexes: [...new Set(rebuilt)].sort(), remaining: left }, null, 2));
    if (after.rename || left.collections.length || left.staleIndexes.length) process.exitCode = 1;
  }
} finally {
  await mongoose.disconnect();
}
