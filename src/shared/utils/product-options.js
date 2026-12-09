import { Conversion, Product, Uom } from "../../models/runtime.js";
import { exact } from "../../models/model-utils.js";
import { notFoundError } from "./ApiError.js";
import { requirePermission } from "./access.js";
import { purchasePriceFactorFor } from "./conversions.js";
import { escapeRegex } from "./domain.js";
import { dto } from "./persistence.js";

const productSummaryFields = "_id sku name baseUnit lengthMm widthMm imageUrls";
export const productOptionFields = `${productSummaryFields} wholeBaseUnits`;
export const activeOptionUnits = () => Uom.find({ isActive: true })
  .select("_id code name isCarton areaMm2")
  .lean();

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

export async function getProductOptionsByIds(
  productIds,
  { includePriceUnits = false, includeInactiveProducts = false } = {},
) {
  const products = await Product.find({
    _id: { $in: productIds },
    ...(!includeInactiveProducts && { isActive: true }),
  }).select(productOptionFields).lean();
  return buildProductOptions(products, await activeOptionUnits(), includePriceUnits);
}

export async function buildProductOptions(products, units, includePriceUnits = false) {
  const conversions = await Conversion.aggregate([
    {
      $match: {
        productId: { $in: products.map((product) => product._id) },
        uomId: { $in: units.map((unit) => unit._id) },
        validFrom: { $lte: new Date() },
      },
    },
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
                units.filter((unit) => unit.isCarton).map((unit) => unit._id),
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
  const unitById = new Map(units.map((unit) => [String(unit._id), dto(unit)]));
  const unitByCode = new Map(
    [...unitById.values()].map((unit) => [unit.code, unit]),
  );
  const unitsByProduct = new Map(
    products.map((product) => {
      const base = unitByCode.get(product.baseUnit);
      return [String(product._id), base ? [{ ...base, basePerUnit: "1" }] : []];
    }),
  );
  for (const { _id, basePerUnit } of conversions) {
    const productUnits = unitsByProduct.get(String(_id.productId));
    const unit = unitById.get(String(_id.uomId));
    if (unit.code !== productUnits[0]?.code) {
      productUnits.push({ ...unit, basePerUnit: exact(basePerUnit).toFixed() });
    }
  }
  const priceFactors = new Map();
  const areaUnits = includePriceUnits
    ? units.filter((unit) => unit.areaMm2 != null && !unit.isCarton)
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
          priceFactors.get(`${product._id}:${unit._id ?? unit.id}`),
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
