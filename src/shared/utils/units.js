// Đơn vị tính cố định của hệ thống (Hộp, Viên, Mét vuông). Mã đơn vị là khóa duy nhất: chứng từ,
// products.baseUnit và conversions.uomId đều lưu mã này. `id` trong kết quả API chính là mã.
export const UNIT = Object.freeze({
  CARTON: "Hộp",
  PIECE: "Viên",
  AREA: "Mét vuông",
});

const unit = (code, { isCarton = false, areaMm2 = null } = {}) =>
  Object.freeze({
    id: code,
    code,
    name: code,
    isCarton,
    areaMm2,
    isActive: true,
  });

export const UNITS = Object.freeze([
  unit(UNIT.CARTON, { isCarton: true }),
  unit(UNIT.PIECE),
  unit(UNIT.AREA, { areaMm2: "1000000" }),
]);

export const UNIT_CODES = Object.freeze(UNITS.map((row) => row.code));
export const CARTON_CODES = Object.freeze(
  UNITS.filter((row) => row.isCarton).map((row) => row.code),
);
export const AREA_UNITS = Object.freeze(
  UNITS.filter((row) => row.areaMm2 != null),
);

export const findUnit = (code) =>
  UNITS.find((row) => row.code === code) ?? null;

// piecesPerCarton is used as base units per package throughout stock and capacity.
export const cartonFactorError = (baseUnit, piecesPerCarton) =>
  baseUnit === UNIT.CARTON && Number(piecesPerCarton) !== 1
    ? "Khi đơn vị gốc là Hộp, mỗi hộp phải tương ứng đúng 1 đơn vị gốc"
    : null;
