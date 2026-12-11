import 'dotenv/config';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import mongoose from 'mongoose';
import { isLoopbackMongoUri } from '../src/config/local-mongo.js';

const { MongoClient, BSON: { EJSON } } = mongoose.mongo;
const collectionName = 'product_batches';
const hasCalibre = { calibre: { $exists: true } };
const backupFormat = 'product-batches-calibre-v1';
const canonical = (value) => EJSON.stringify(value, { relaxed: false });
const digest = (encodedRows) => createHash('sha256').update(JSON.stringify(encodedRows)).digest('hex');

function options() {
  const { values } = parseArgs({
    options: {
      apply: { type: 'boolean' },
      rollback: { type: 'boolean' },
      database: { type: 'string' },
      backup: { type: 'string' },
      'allow-remote': { type: 'boolean' },
    },
  });
  if (values.apply && values.rollback) throw new Error('Choose either --apply or --rollback');
  if ((values.apply || values.rollback) && (!values.database || !values.backup)) {
    throw new Error('Apply and rollback require --database NAME and --backup FILE');
  }
  return {
    mode: values.apply ? 'APPLY' : values.rollback ? 'ROLLBACK' : 'DRY_RUN',
    database: values.database,
    backup: values.backup && resolve(values.backup),
    allowRemote: values['allow-remote'],
  };
}

function legacyRows(collection, session) {
  return collection.find(hasCalibre, { projection: { _id: 1, calibre: 1 }, promoteValues: false, session })
    .sort({ _id: 1 }).toArray();
}

async function saveBackup(file, target, rows) {
  const encoded = EJSON.serialize(rows, { relaxed: false });
  const backup = {
    format: backupFormat, target, count: rows.length, checksum: digest(encoded),
    createdAt: new Date().toISOString(), rows: encoded,
  };
  await writeFile(file, JSON.stringify(backup, null, 2) + '\n', { flag: 'wx', flush: true });
  return (await loadBackup(file, target)).size;
}

async function loadBackup(file, target) {
  const backup = JSON.parse(await readFile(file, 'utf8'));
  if (backup?.format !== backupFormat || Object.keys(target).some((key) => backup.target?.[key] !== target[key])) {
    throw new Error('Backup does not match the target database and collection');
  }
  if (!Array.isArray(backup.rows) || backup.count !== backup.rows.length || digest(backup.rows) !== backup.checksum) {
    throw new Error('Backup row count or checksum does not match');
  }
  const rows = new Map();
  for (const row of EJSON.deserialize(backup.rows, { relaxed: false })) {
    if (row?._id?._bsontype !== 'ObjectId' || !Object.hasOwn(row, 'calibre') || Object.keys(row).length !== 2) {
      throw new Error('Backup rows must contain exactly an ObjectId and the original calibre value');
    }
    const id = String(row._id);
    if (rows.has(id)) throw new Error('Backup contains duplicate lot IDs');
    rows.set(id, row);
  }
  return rows;
}

async function apply(collection, backup, session) {
  const rows = await legacyRows(collection, session);
  for (const row of rows) {
    const saved = backup.get(String(row._id));
    if (!saved || canonical(saved.calibre) !== canonical(row.calibre)) {
      throw new Error(`Lot ${row._id} has a calibre value outside the backup. Check the target and back up the current data before applying.`);
    }
  }
  const { modifiedCount } = await collection.updateMany(hasCalibre, { $unset: { calibre: '' } }, { session });
  const remaining = await collection.countDocuments(hasCalibre, { session });
  if (remaining !== 0 || modifiedCount !== rows.length) throw new Error('Apply verification failed');
  return { matched: rows.length, modified: modifiedCount };
}

async function rollback(collection, backup, session) {
  const ids = Array.from(backup.values(), (row) => row._id);
  const missingIds = new Set(backup.keys());
  const matchingValueIds = [];
  const changedValueIds = [];
  const operations = [];
  const current = collection.find({ _id: { $in: ids } }, { projection: { _id: 1, calibre: 1 }, promoteValues: false, session });
  for await (const row of current) {
    const id = String(row._id);
    missingIds.delete(id);
    const saved = backup.get(id);
    if (Object.hasOwn(row, 'calibre')) {
      const skipped = canonical(row.calibre) === canonical(saved.calibre) ? matchingValueIds : changedValueIds;
      skipped.push(id);
    } else {
      operations.push({
        updateOne: {
          filter: { _id: row._id, calibre: { $exists: false } },
          update: { $set: { calibre: saved.calibre } },
        },
      });
    }
  }
  const restored = operations.length ? (await collection.bulkWrite(operations, { session })).modifiedCount : 0;
  if (restored !== operations.length) throw new Error('Rollback verification failed');
  return { restored, missingIds: [...missingIds], matchingValueIds, changedValueIds };
}

async function main() {
  const { mode, database, backup, allowRemote } = options();
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is required');
  const loopback = isLoopbackMongoUri(uri);
  if (mode !== 'DRY_RUN' && !loopback && !allowRemote) throw new Error('Remote write requires --allow-remote');
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000, ...(loopback && { directConnection: true }) });
  try {
    const db = client.db();
    if (database && database !== db.databaseName) throw new Error('MONGODB_URI must point to the confirmed --database');
    const [metadata] = await db.listCollections({ name: collectionName }).toArray();
    if (metadata?.type !== 'collection' || !metadata.info?.uuid) {
      throw new Error(`Expected a native ${collectionName} collection in ${db.databaseName}`);
    }
    const target = {
      database: db.databaseName,
      cluster: client.options.srvHost ?? client.options.hosts.map(String).sort().join(','),
      collection: collectionName,
      collectionUuid: metadata.info.uuid.toUUID().toString(),
    };
    const collection = db.collection(collectionName);
    const total = await collection.countDocuments();
    const report = { mode, target, total, validator: metadata.options?.validator ?? null };
    if (mode === 'DRY_RUN') {
      report.withCalibre = backup
        ? await saveBackup(backup, target, await legacyRows(collection))
        : await collection.countDocuments(hasCalibre);
    } else {
      const rows = await loadBackup(backup, target);
      const operation = mode === 'APPLY' ? apply : rollback;
      Object.assign(report, await client.withSession((session) => session.withTransaction(
        () => operation(collection, rows, session),
        { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } },
      )));
      report.withCalibre = await collection.countDocuments(hasCalibre);
    }
    if (backup) report.backup = backup;
    console.log(JSON.stringify(report, null, 2));
    if (mode === 'APPLY' && report.withCalibre !== 0) throw new Error('New calibre values appeared after apply');
  } finally {
    await client.close();
  }
}

main().catch((error) => {
  console.error('Lot calibre migration failed:', error.message);
  process.exitCode = 1;
});
