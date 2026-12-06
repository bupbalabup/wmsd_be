// Plan "Đơn vị tính lấy từ danh mục", Phần 4: rename an old unit code on purchase-flow documents and stock
// balances to the current code of the same unit, read from `uoms` by _id.
//
//   node scripts/rename-unit-code-snapshots.mjs --local --from Thùng --uom-id <_id> [--apply]   (MONGODB_URI, localhost)
//   node scripts/rename-unit-code-snapshots.mjs --atlas --from Thùng --uom-id <_id> [--apply]   (MONGODB_TARGET_URI)
//
// Without --apply it only previews. Raw collections are used on purpose: no model hooks, BSON types kept.
import mongoose from 'mongoose';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { isLoopbackMongoUri } from '../src/config/local-mongo.js';
import {
  MIGRATION_COLLECTIONS, LINE_FIELD, renameItemUnits, renamePortionUnits, changedPaths,
} from '../src/migrations/unit-code-rename.js';

const { MongoClient, ObjectId, EJSON } = { ...mongoose.mongo, EJSON: mongoose.mongo.BSON.EJSON };
const OUTPUTS = resolve(fileURLToPath(new URL('../git_doc/outputs/', import.meta.url)));

function parseArgs(argv) {
  const flags = new Set(), values = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (['--local', '--atlas', '--apply'].includes(arg) && !flags.has(arg)) flags.add(arg);
    else if (['--from', '--uom-id'].includes(arg) && !(arg in values) && argv[i + 1] && !argv[i + 1].startsWith('--')) values[arg] = argv[++i];
    else throw new Error('INVALID_ARGUMENTS');
  }
  if (flags.has('--local') === flags.has('--atlas') || !values['--from'] || !values['--uom-id']) throw new Error('INVALID_ARGUMENTS');
  if (!/^[0-9a-f]{24}$/i.test(values['--uom-id'])) throw new Error('INVALID_UOM_ID');
  return { target: flags.has('--local') ? 'local' : 'atlas', apply: flags.has('--apply'), from: values['--from'], uomId: new ObjectId(values['--uom-id']) };
}

function targetUri(target) {
  if (target === 'local') {
    const uri = process.env.MONGODB_URI;
    if (!uri || !isLoopbackMongoUri(uri)) throw new Error('LOCAL_URI_MUST_BE_LOOPBACK');
    return uri;
  }
  if (!process.env.MONGODB_TARGET_URI) throw new Error('MONGODB_TARGET_URI_REQUIRED');
  return process.env.MONGODB_TARGET_URI;
}

// Every document in scope with the dotted paths to rename and the lines needing a manual check.
async function plan(db, from, to, known, session) {
  const collections = {}, changes = [], manualCheck = [];
  for (const name of MIGRATION_COLLECTIONS) {
    const field = LINE_FIELD[name];
    const rename = field === 'items' ? renameItemUnits : renamePortionUnits;
    collections[name] = { documents: 0, lines: 0 };
    const documents = await db.collection(name).find({}, { session, projection: { [field]: 1, version: 1 } }).toArray();
    for (const document of documents) {
      const before = document[field] ?? [];
      const result = rename(before, from, to, known);
      for (const entry of result.manualCheck) {
        manualCheck.push({ collection: name, documentId: String(document._id), itemId: String(entry.itemId), packageUnit: entry.packageUnit });
      }
      if (!result.changedLines) continue;
      collections[name].documents += 1;
      collections[name].lines += result.changedLines;
      changes.push({ collection: name, documentId: document._id, version: document.version, lines: result.changedLines, set: changedPaths(field, before, result.items) });
    }
  }
  return { collections, changes, manualCheck };
}

async function write(db, changes, session) {
  for (const change of changes) {
    const result = await db.collection(change.collection).updateOne(
      { _id: change.documentId, version: change.version ?? null },
      { $set: change.set, $inc: { version: 1 } },
      { session },
    );
    if (result.matchedCount !== 1) throw new Error('DOCUMENT_CHANGED_DURING_MIGRATION');
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const client = new MongoClient(targetUri(options.target), { serverSelectionTimeoutMS: 15000 });
  try {
    await client.connect();
    const db = client.db();
    if (db.databaseName === 'test') throw new Error('DATABASE_NAME_REQUIRED_IN_URI');
    const uoms = db.collection('uoms');
    const uom = await uoms.findOne({ _id: options.uomId });
    if (!uom) throw new Error('UOM_NOT_FOUND');
    const to = uom.code;
    if (to === options.from) throw new Error('SAME_CODE');
    // Two valid codes for one unit would make the rename meaningless.
    if (await uoms.findOne({ code: options.from })) throw new Error('FROM_CODE_STILL_IN_CATALOGUE');
    const known = new Set((await uoms.find({}, { projection: { code: 1 } }).toArray()).map(item => item.code));

    let result;
    if (options.apply) {
      const session = client.startSession();
      try {
        await session.withTransaction(async () => {
          result = await plan(db, options.from, to, known, session);
          await write(db, result.changes, session);
          const left = await plan(db, options.from, to, known, session);
          if (left.changes.length) throw new Error('RENAME_VERIFICATION_FAILED');
        }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
      } finally {
        await session.endSession();
      }
    } else {
      result = await plan(db, options.from, to, known);
    }

    const mode = options.apply ? 'APPLIED' : 'PREVIEW';
    const stamp = new Date().toISOString().replaceAll(':', '-');
    const report = resolve(OUTPUTS, `unit-code-rename_${options.target}_${db.databaseName}_${mode.toLowerCase()}_${stamp}.json`);
    const summary = { mode, target: options.target, database: db.databaseName, from: options.from, to, uomId: String(options.uomId),
      collections: result.collections, manualCheck: result.manualCheck, recordedAt: new Date().toISOString() };
    await mkdir(OUTPUTS, { recursive: true });
    // The report keeps every changed path and the version before the change, enough to reverse by hand.
    await writeFile(report, EJSON.stringify({ ...summary, changes: result.changes }, null, 2) + '\n', { flag: 'wx' });
    console.log(JSON.stringify({ ...summary, report }, null, 2));
  } finally {
    await client.close();
  }
}

main().catch((error) => {
  const code = typeof error.message === 'string' && /^[A-Z_]+$/.test(error.message) ? error.message : `${error.name}: ${error.codeName ?? 'CHECK_CONNECTION_OR_DATA'}`;
  console.error('Unit code rename failed:', code);
  process.exitCode = 1;
});
