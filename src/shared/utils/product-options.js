import { Conversion, Product } from "../../models/runtime.js";
import { UNITS } from "./units.js";
import { exact } from "../../models/model-utils.js";
import { notFoundError } from "./ApiError.js";
import { requirePermission } from "./access.js";
import { eligibleConversionStages, purchasePriceFactorFor } from "./conversions.js";
import { escapeRegex } from "./domain.js";
import { dto } from "./persistence.js";

const productSummaryFields = "_id sku name baseUnit lengthMm widthMm imageUrls";
export const productOptionFields = `${productSummaryFields} wholeBaseUnits`;
export async function searchProductOptions(
  user,
  query,
  { permission },
) {
  requirePermission(user, permission);
  const pattern = escapeRegex(query);
  const textMatch = { $regex: pattern, $options: "i" };
  const products = await Product.find({
    isActive: true,
    $or: [
      { sku: textMatch },
      { name: textMatch },
      { $expr: { $regexMatch: {
        input: { $ifNull: [{ $concat: [{ $toString: "$lengthMm" }, "x", { $toString: "$widthMm" }] }, ""] },
        regex: pattern,
        options: "i",
      } } },
    ],
  })
    .select(productSummaryFields)
    .slice("imageUrls", 1)
    .sort({ _id: 1 })
    .limit(20)
    .lean();
  return { items: products.map(dto) };
}

export async function getProductOption(
  user,
  productId,
  { permission, includePriceUnits = false },
) {
  requirePermission(user, permission);
  const [option] = await getProductOptionsByIds([productId], { includePriceUnits });
  if (!option) throw notFoundError("Không tìm thấy sản phẩm đang hoạt động");
  return option;
}

export async function getProductOptions(user, productIds, { permission }) {
  requirePermission(user, permission);
  return getProductOptionsByIds([...new Set(productIds)]);
}

export async function getProductOptionsByIds(
  productIds,
  { includePriceUnits = false, includeInactiveProducts = false } = {},
) {
  const products = await Product.find({
    _id: { $in: productIds },
    ...(!includeInactiveProducts && { isActive: true }),
  }).select(productOptionFields).lean();
  return buildProductOptions(products, includePriceUnits);
}

export async function buildProductOptions(products, includePriceUnits = false) {
  const conversions = await Conversion.aggregate([
    {
      $match: {
        productId: { $in: products.map((product) => product._id) },
        uomId: { $in: UNITS.map((unit) => unit.code) },
        validFrom: { $lte: new Date() },
      },
    },
    ...eligibleConversionStages(),
    // The same pick as resolvePurchaseConversion without a lot: cartons take the newest lot conversion first, other units the product level.
    { $addFields: { fromLot: { $gt: ["$productBatchId", null] } } },
    {
      $addFields: {
        fallback: {
          $ne: [
            "$fromLot",
            {
              $in: [
                "$uomId",
                UNITS.filter((unit) => unit.isCarton).map((unit) => unit.code),
              ],
            },
          ],
        },
      },
    },
    {
      $sort: { productId: -1, uomId: -1, fallback: 1, validFrom: -1, _id: -1 },
    },
    {
      $group: {
        _id: { productId: "$productId", uomId: "$uomId" },
        basePerUnit: { $first: "$basePerUnit" },
        ...(includePriceUnits && { fromLot: { $first: "$fromLot" } }),
      },
    },
  ]);
  const unitByCode = new Map(UNITS.map(({ isActive, ...unit }) => [unit.code, unit]));
  const unitsByProduct = new Map(
    products.map((product) => {
      const base = unitByCode.get(product.baseUnit);
      return [String(product._id), base ? [{ ...base, basePerUnit: "1" }] : []];
    }),
  );
  for (const { _id, basePerUnit } of conversions) {
    const productUnits = unitsByProduct.get(String(_id.productId));
    const unit = unitByCode.get(_id.uomId);
    if (unit.code !== productUnits[0]?.code) {
      productUnits.push({ ...unit, basePerUnit: exact(basePerUnit).toFixed() });
    }
  }
  const priceFactors = new Map();
  const areaUnits = includePriceUnits
    ? [...unitByCode.values()].filter((unit) => unit.areaMm2 != null && !unit.isCarton)
    : [];
  if (includePriceUnits) {
    for (const { _id, basePerUnit, fromLot } of conversions) {
      if (!fromLot)
        priceFactors.set(`${_id.productId}:${_id.uomId}`, basePerUnit);
    }
  }
  return products.map((product) => {
    const value = {
      ...dto(product),
      units: unitsByProduct.get(String(product._id)),
    };
    if (includePriceUnits) {
      const base = unitByCode.get(product.baseUnit);
      value.priceUnits = (
        base
          ? [base, ...areaUnits.filter((unit) => unit.code !== base.code)]
          : []
      ).flatMap((unit) => {
        const factor = purchasePriceFactorFor(
          product,
          unit,
          base,
          priceFactors.get(`${product._id}:${unit.code}`),
        );
        return factor
          ? [
              {
                code: unit.code,
                name: unit.name,
                priceUnitsPerBase: factor.toFixed(),
              },
            ]
          : [];
      });
      // Every non-base entry above is an area unit: suppliers usually quote tiles per m², so prefer it.
      value.defaultPriceUnit =
        (
          value.priceUnits.find((unit) => unit.code !== product.baseUnit) ??
          value.priceUnits[0]
        )?.code ?? null;
    }
    return value;
  });
}
