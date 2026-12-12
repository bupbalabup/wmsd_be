// Đơn vị tính cố định của hệ thống (Hộp, Viên, Mét vuông). Mã đơn vị là khóa duy nhất: chứng từ,
// products.baseUnit và conversions.uomId đều lưu mã này. `id` trong kết quả API chính là mã.
const unit = (code, { isCarton = false, areaMm2 = null } = {}) =>
  ({ id: code, code, name: code, isCarton, areaMm2, isActive: true });

export const UNITS = [
  unit('Hộp', { isCarton: true }),
  unit('Viên'),
  unit('Mét vuông', { areaMm2: '1000000' }),
];

export const UNIT_CODES = UNITS.map(row => row.code);
export const CARTON_CODES = UNITS.filter(row => row.isCarton).map(row => row.code);
export const AREA_UNITS = UNITS.filter(row => row.areaMm2 != null);

export const findUnit = code => UNITS.find(row => row.code === code) ?? null;
