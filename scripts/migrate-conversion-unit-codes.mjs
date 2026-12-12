// 13/12/2026: conversions.uomId changes from an ObjectId to the unit code (Hộp, Viên, Mét vuông).
// Preview:  node scripts/migrate-conversion-unit-codes.mjs
// Apply:    node scripts/migrate-conversion-unit-codes.mjs --apply --backup <file.json>
// Uses MONGODB_URI from the environment or .env. Only conversions.uomId is written.
import 'dotenv/config';
import { writeFileSync } from 'node:fs';
import mongoose from 'mongoose';
import { UNIT_CODES } from '../src/shared/utils/units.js';

// Ids the fixed units used before this change.
const FIXED_IDS = {
  '6845204b853f0030798315ae': 'Hộp',
  d1b7b87b4a27698ad4409c0a: 'Viên',
  '972889cd5bd5ca40ecd62c92': 'Mét vuông',
};
// Codes the former `uoms` collection may still hold for the same three units.
const ALIASES = { 'Thùng': 'Hộp', BOX: 'Hộp', PIECE: 'Viên', M2: 'Mét vuông', 'M²': 'Mét vuông' };

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const backup = args.includes('--backup') ? args[args.indexOf('--backup') + 1] : null;
if (apply && !backup) throw new Error('--apply needs --backup <file.json>');
if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not set');

await mongoose.connect(process.env.MONGODB_URI);
try {
  const db = mongoose.connection.db;
  const byId = new Map(Object.entries(FIXED_IDS));
  for (const row of await db.collection('uoms').find().toArray()) {
    const code = ALIASES[row.code] ?? row.code;
    if (UNIT_CODES.includes(code)) byId.set(String(row._id), code);
  }

  const conversions = db.collection('conversions');
  const rows = await conversions.find().toArray();
  const changes = [];
  const unmapped = [];
  const keys = new Map();
  for (const row of rows) {
    const current = String(row.uomId);
    const code = UNIT_CODES.includes(current) ? current : byId.get(current);
    if (!code) { unmapped.push({ id: String(row._id), uomId: current }); continue; }
    if (current !== code) changes.push({ row, code });
    // The two unique indexes are (product, batch, unit, validFrom) and (product, batch, unit, version).
    for (const key of [`${row.productId}|${row.productBatchId}|${code}|v${row.version}`,
      `${row.productId}|${row.productBatchId}|${code}|d${row.validFrom?.toISOString()}`]) {
      keys.set(key, [...(keys.get(key) ?? []), String(row._id)]);
    }
  }
  const duplicates = [...keys.values()].filter(ids => ids.length > 1);
  const count = list => list.reduce((acc, code) => ({ ...acc, [code]: (acc[code] ?? 0) + 1 }), {});
  const report = {
    database: db.databaseName, mode: apply ? 'apply' : 'preview', conversions: rows.length,
    toChange: changes.length, byCode: count(changes.map(change => change.code)), unmapped, duplicates,
  };

  if (apply) {
    if (unmapped.length || duplicates.length) throw new Error(`Blocked: ${JSON.stringify(report)}`);
    writeFileSync(backup, JSON.stringify(changes.map(({ row, code }) => ({ _id: String(row._id), uomId: String(row.uomId), newUomId: code }))), { flag: 'wx' });
    if (changes.length) {
      await mongoose.connection.transaction(async session => {
        const result = await conversions.bulkWrite(changes.map(({ row, code }) => ({
          updateOne: { filter: { _id: row._id, uomId: row.uomId }, update: { $set: { uomId: code } } },
        })), { session });
        if (result.modifiedCount !== changes.length) throw new Error(`Changed ${result.modifiedCount} of ${changes.length}; rolled back`);
      });
    }
    report.remainingObjectIds = await conversions.countDocuments({ uomId: { $type: 'objectId' } });
    report.backup = backup;
  }
  console.log(JSON.stringify(report, null, 2));
} finally {
  await mongoose.disconnect();
}
