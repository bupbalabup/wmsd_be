import mongoose from 'mongoose';

// 12/12/2026 (user decision): the project uses exactly three fixed units of measure and the `uoms` collection
// was removed. `Uom` keeps the small read API that services used on the old model (find, findOne, exists,
// distinct, with select/sort/limit/session/lean chaining) but reads this constant list. The ids are fixed so
// that `conversions.uomId` values stored earlier still point at the same unit.
const area = '1000000';
const UNITS = Object.freeze([
  { _id: new mongoose.Types.ObjectId('6845204b853f0030798315ae'), code: 'Hộp', name: 'Hộp', isActive: true, isCarton: true, areaMm2: null },
  { _id: new mongoose.Types.ObjectId('d1b7b87b4a27698ad4409c0a'), code: 'Viên', name: 'Viên', isActive: true, isCarton: false, areaMm2: null },
  { _id: new mongoose.Types.ObjectId('972889cd5bd5ca40ecd62c92'), code: 'Mét vuông', name: 'Mét vuông', isActive: true, isCarton: false, areaMm2: area },
].map(Object.freeze));

export const FIXED_UNITS = UNITS;
export const unitByCode = code => UNITS.find(unit => unit.code === code) ?? null;
export const unitById = id => UNITS.find(unit => String(unit._id) === String(id)) ?? null;

const same = (a, b) => a === b || (a != null && b != null && String(a) === String(b));
function matches(unit, filter = {}) {
  return Object.entries(filter).every(([key, cond]) => {
    const value = unit[key];
    if (cond !== null && typeof cond === 'object' && !(cond instanceof mongoose.Types.ObjectId)) {
      return Object.entries(cond).every(([op, arg]) => {
        if (op === '$in') return arg.some(item => same(item, value));
        if (op === '$nin') return !arg.some(item => same(item, value));
        if (op === '$ne') return arg === null ? value != null : !same(value, arg);
        throw new Error(`Unsupported unit filter operator ${op}`);
      });
    }
    return cond === null ? value == null : same(value, cond);
  });
}

function projection(rows, fields) {
  if (!fields) return rows.map(row => ({ ...row }));
  const names = fields.split(/\s+/).filter(Boolean);
  const exclude = names.filter(name => name.startsWith('-')).map(name => name.slice(1));
  const include = names.filter(name => !name.startsWith('-'));
  return rows.map(row => {
    const out = {};
    for (const key of include.length ? include : Object.keys(row)) if (key in row) out[key] = row[key];
    if (!include.length || include.includes('_id')) { if (!exclude.includes('_id')) out._id = row._id; }
    for (const key of exclude) delete out[key];
    return out;
  });
}

class UnitQuery {
  constructor(filter, one) { this.filter = filter ?? {}; this.one = one; this.fields = ''; this.sorting = null; this.max = Infinity; }
  select(fields) { this.fields = fields; return this; }
  sort(order) { this.sorting = order; return this; }
  limit(count) { this.max = count; return this; }
  session() { return this; }
  lean() { return this; }
  orFail() { this.mustExist = true; return this; }
  async exec() {
    let rows = UNITS.filter(unit => matches(unit, this.filter));
    if (this.sorting) {
      const [[key, dir]] = Object.entries(this.sorting);
      rows = [...rows].sort((a, b) => (a[key] > b[key] ? 1 : a[key] < b[key] ? -1 : 0) * (dir < 0 ? -1 : 1));
    }
    rows = projection(rows.slice(0, this.max), this.fields);
    if (!this.one) return rows;
    if (!rows.length && this.mustExist) throw new Error('Unit not found');
    return rows[0] ?? null;
  }
  then(resolve, reject) { return this.exec().then(resolve, reject); }
}

export const Uom = {
  find: filter => new UnitQuery(filter, false),
  findOne: filter => new UnitQuery(filter, true),
  findById: id => new UnitQuery({ _id: id }, true),
  exists: filter => ({ session() { return this; }, then(resolve, reject) { return UnitQuery.prototype.exec.call({ filter, one: true, fields: '_id' }).then(row => (row ? { _id: row._id } : null)).then(resolve, reject); } }),
  distinct: (field, filter) => ({ session() { return this; }, then(resolve, reject) { return Promise.resolve([...new Set(UNITS.filter(unit => matches(unit, filter)).map(unit => unit[field]))]).then(resolve, reject); } }),
};
