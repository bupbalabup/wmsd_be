// Dry run by default. Use the application connection only for the explicitly named target.
import 'dotenv/config';
import mongoose from 'mongoose';
import { isDeepStrictEqual as equal } from 'node:util';
import { registerModels } from '../src/models/registry.js';
import { UNIT, UNIT_CODES, findUnit } from '../src/shared/utils/units.js';
import { AREA_REFERENCE, areaFactorFor } from '../src/shared/utils/conversions.js';

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const target = args.find(v => v.startsWith('--database='))?.slice(11);
const uri = process.env.MONGODB_URI;
if (!uri || !target || !/^(wmsd_database|wmsd_migration_test_\w+)$/.test(target))
  throw Error('Specify --database=wmsd_database or a wmsd_migration_test_ database');
if (apply && target === 'wmsd_database' && !args.includes('--allow-remote'))
  throw Error('Remote rollout requires --allow-remote');
const connection = await mongoose.createConnection(uri, { autoIndex: false, autoCreate: false }).asPromise();
try {
  const { db } = connection;
  if (db.databaseName !== target) throw Error('Database name mismatch');
  const models = registerModels(connection);
  const collections = new Map((await db.listCollections().toArray()).map(row => [row.name, row]));
  const plan = [], blockers = [];
  const report = { database: target, apply, blockers, indexes: [], validators: [], area: [] };
  for (const [name, model] of models) {
    if (!collections.has(name)) { blockers.push('Missing collection ' + name); continue; }
    const collection = db.collection(name);
    const actual = await collection.indexes();
    const expected = model.schema.indexes();
    // A deployment invariant, including concurrent activations by different users.
    if (name === 'warehouses') {
      if (await collection.countDocuments({ isActive: true }) > 1) blockers.push('Multiple active warehouses');
      expected.push([{ isActive: 1 }, { unique: true, partialFilterExpression: { isActive: true } }]);
    }
    for (const [key, options] of expected) {
      const match = actual.find(i => equal(Object.entries(i.key), Object.entries(key)));
      const label = name + '.' + Object.keys(key).join('+');
      if (match) {
        if (!!match.unique !== !!options.unique || !!match.sparse !== !!options.sparse ||
            !equal(match.partialFilterExpression, options.partialFilterExpression) ||
            (options.collation && Object.entries(options.collation).some(([k,v]) => match.collation?.[k] !== v)))
          blockers.push('Index conflict ' + label);
        continue;
      }
      if (options.unique) {
        const group = Object.fromEntries(Object.keys(key).map((path, i) => ['k'+i, { $ifNull: ['$'+path, null] }]));
        const duplicate = await collection.aggregate([
          { $match: options.partialFilterExpression ?? {} },
          { $group: { _id: group, count: { $sum: 1 } } },
          { $match: { count: { $gt: 1 } } }, { $limit: 1 },
        ], { collation: options.collation }).hasNext();
        if (duplicate) blockers.push('Duplicate keys ' + label);
      }
      report.indexes.push(label);
      plan.push(() => collection.createIndex(key, options));
    }
    if (name === 'opening_stocks') {
      const old = actual.find(i => i.name === 'opening_stock_file_import_once');
      if (old && (!old.unique || !equal(old.key, { 'header.warehouseId': 1 }) ||
          !equal(old.partialFilterExpression, { workflowStatus: 'POSTED', 'header.openingImportSource': 'FILE' })))
        blockers.push('Unexpected opening stock index');
      report.removeObsoleteFileIndex = Boolean(old);
    }
  }

  const unit = { bsonType: 'string', enum: [...UNIT_CODES] };
  const positive = { bsonType: 'decimal', minimum: 0, exclusiveMinimum: true };
  const policies = {
    products: { baseUnit: unit, unitWeightKg: positive },
    conversions: { productId: { bsonType: 'objectId' }, uomId: unit, basePerUnit: positive },
  };
  for (const [name, properties] of Object.entries(policies)) {
    const current = collections.get(name)?.options ?? {};
    const validator = { $jsonSchema: { bsonType: 'object', required: Object.keys(properties), properties } };
    if (current.validator && Object.keys(current.validator).length) {
      if (!equal(current.validator, validator)) { blockers.push('Existing validator ' + name); continue; }
      if ((current.validationLevel ?? 'strict') === 'strict' && (current.validationAction ?? 'error') === 'error') continue;
    }
    const invalid = await db.collection(name).countDocuments({ $nor: [validator] });
    // Permit existing missing weights to be repaired. Never accept a new invalid write.
    if (invalid && (name !== 'products' || await db.collection(name).countDocuments({
      $nor: [validator], $or: [{ unitWeightKg: { $ne: null } }, { baseUnit: { $nin: UNIT_CODES } }],
    }))) blockers.push('Invalid existing ' + name);
    report.validators.push({ name, invalid });
    plan.push(() => db.command({ collMod: name, validator, validationLevel: 'strict', validationAction: 'error' }));
  }

  const products = models.get('products');
  const conversions = models.get('conversions');
  for (const product of await products.find({ baseUnit: UNIT.PIECE }).lean()) {
    const scope = { productId: product._id, productBatchId: null, uomId: UNIT.AREA };
    if (await conversions.exists(scope)) continue;
    const factor = areaFactorFor(findUnit(UNIT.AREA), product, findUnit(product.baseUnit));
    if (!factor?.gt(0)) { blockers.push('Invalid dimensions ' + product.sku); continue; }
    report.area.push({ sku: product.sku, factor: factor.toFixed() });
    plan.push(() => connection.transaction(async session => {
      const current = await products.findById(product._id).session(session).lean();
      if (!current || current.baseUnit !== UNIT.PIECE ||
          !areaFactorFor(findUnit(UNIT.AREA), current, findUnit(current.baseUnit))?.eq(factor))
        throw Error('Product changed during migration');
      if (await conversions.exists(scope).session(session)) return;
      await new conversions({ ...scope, version: 1, validFrom: new Date(), basePerUnit: factor.toFixed(),
        verificationReference: AREA_REFERENCE, createdBy: null }).save({ session });
    }));
  }
  console.log(JSON.stringify(report));
  if (blockers.length) throw Error('Resolve blockers before rollout');
  if (apply) {
    for (const step of plan) await step();
    if (report.removeObsoleteFileIndex) await db.collection('opening_stocks').dropIndex('opening_stock_file_import_once');
    console.log('Applied. Run preview again to verify.');
  }
} finally {
  await connection.close();
}
