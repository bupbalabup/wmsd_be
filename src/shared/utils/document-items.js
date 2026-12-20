import {
  InventoryBalance,
  Product,
  ProductBatch,
  StockHoldingPoint,
  WarehouseLocation,
} from "../../models/runtime.js";
import {
  cartonUnitCode,
  preloadCartonConversions,
  findUom,
  lotPackaging,
  normalizedEnteredQty,
  resolveConversion,
  resolvePurchaseConversion,
  toBaseQuantity,
} from "./conversions.js";
import { exact } from "../../models/model-utils.js";
import { validationError } from "./ApiError.js";
import { newId } from "./document-command.js";
import { lockLotIdentity } from "./lotIdentity.js";

export function keepsItemConversion(input, previous) {
  return Boolean(
    previous &&
    String(previous.productId) === String(input.productId) &&
    previous.enteredUnit === input.enteredUnit &&
    String(previous.lotId ?? "") === String(input.lotId ?? ""),
  );
}

export async function makeItem(
  input,
  lineNo,
  session,
  {
    lineKind = "STANDARD",
    previous,
    includeLotLabel = false,
    enteredUom: resolvedUom,
    allowInactiveProduct = false,
    purchasing = false,
    product: resolvedProduct,
  } = {},
) {
  const product =
    resolvedProduct ??
    (await Product.findOne({
      _id: input.productId,
      ...(!allowInactiveProduct && { isActive: true }),
    }).session(session));
  if (!product)
    throw validationError("Sản phẩm không tồn tại hoặc đã ngừng sử dụng");
  const enteredUnit = input.enteredUnit;
  const reuseSnapshot = keepsItemConversion(
    { ...input, productId: product._id },
    previous,
  );
  let factor;
  let packagingSnapshot;
  let batch;
  if (input.lotId) {
    batch = await ProductBatch.findOne({
      _id: input.lotId,
      productId: product._id,
      identificationStatus: "VERIFIED",
    }).session(session);
    if (!batch)
      throw validationError("Lô chưa xác minh hoặc không thuộc sản phẩm");
    await lockLotIdentity(batch._id, session);
  }
  // A reused snapshot keeps its factor even when the unit code left the catalogue.
  const enteredUom =
    resolvedUom !== undefined
      ? resolvedUom
      : await findUom(enteredUnit, session, {
          required: !reuseSnapshot,
        });
  if (reuseSnapshot) {
    factor = exact(previous.baseUnitsPerUnit);
    packagingSnapshot = previous.packagingSnapshot;
  } else if (purchasing) {
    ({ factor, packagingSnapshot } = await resolvePurchaseConversion(
      product,
      batch,
      enteredUnit,
      session,
      {
        enteredUom: resolvedUom,
      },
    ));
  } else {
    factor = await resolveConversion(product, batch, enteredUnit, session, {
      enteredUom: resolvedUom,
    });
    if (batch)
      packagingSnapshot = lotPackaging(
        batch,
        await cartonUnitCode(product, batch, enteredUom, session),
      );
  }
  const quantity = toBaseQuantity(
    input.enteredQty,
    factor,
    product,
    enteredUom,
  );
  if (
    !quantity.gt(0) ||
    quantity.decimalPlaces() > 6 ||
    quantity.gte("100000000000000") ||
    (product.wholeBaseUnits && !quantity.isInteger())
  )
    throw validationError("Số lượng phải quy đổi chính xác sang đơn vị gốc");
  return {
    _id: previous?._id ?? newId(),
    lineNo,
    lineKind,
    productId: product._id,
    lotId: batch?._id,
    enteredUnit,
    baseUnitSnapshot: reuseSnapshot
      ? previous.baseUnitSnapshot
      : product.baseUnit,
    baseUnitsPerUnit: factor.toFixed(),
    enteredQty: normalizedEnteredQty(
      quantity,
      factor,
      product,
      enteredUom,
      input.enteredQty,
    ),
    qtyBase: quantity.toFixed(),
    productNameSnapshot: reuseSnapshot
      ? previous.productNameSnapshot
      : product.name,
    ...(includeLotLabel && { lotLabelSnapshot: batch?.manufacturerLot }),
    packagingSnapshot,
  };
}

/**
 * Enrich document line DTOs with product specifications, batch metadata, and receiving location codes/names.
 * Does not persist extra fields on embedded schemas; used only when shaping read responses.
 */
export async function enrichLineItems(items = []) {
  if (!Array.isArray(items) || !items.length) return items;
  const productIds = [
    ...new Set(
      items
        .map((item) => item?.productId)
        .filter(Boolean)
        .map(String),
    ),
  ];
  const lotIds = [
    ...new Set(
      items
        .map((item) => item?.lotId)
        .filter(Boolean)
        .map(String),
    ),
  ];
  const locationIds = [
    ...new Set(
      items
        .map(
          (item) =>
            item?.destinationLocationId ?? item?.details?.receivingLocationId,
        )
        .filter(Boolean)
        .map(String),
    ),
  ];

  const [products, lots, locations] = await Promise.all([
    productIds.length
      ? Product.find({ _id: { $in: productIds } })
          .select(
            "sku name manufacturerCode material surface color lengthMm widthMm heightMm description baseUnit imageUrls wholeBaseUnits",
          )
          .lean()
      : [],
    lotIds.length
      ? ProductBatch.find({ _id: { $in: lotIds } })
          .select("manufacturerLot tone piecesPerCarton")
          .lean()
      : [],
    locationIds.length
      ? WarehouseLocation.find({ _id: { $in: locationIds } })
          .select("code name")
          .lean()
      : [],
  ]);

  const prodMap = new Map(products.map((p) => [String(p._id), p]));
  const lotMap = new Map(lots.map((l) => [String(l._id), l]));
  const locMap = new Map(locations.map((loc) => [String(loc._id), loc]));

  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    if (item.productId) {
      const prod = prodMap.get(String(item.productId));
      if (prod) {
        item.productSkuSnapshot ??= prod.sku;
        item.productNameSnapshot ??= prod.name;
        item.productSpec ??= {
          sku: prod.sku,
          name: prod.name,
          manufacturerCode: prod.manufacturerCode ?? null,
          material: prod.material ?? null,
          surface: prod.surface ?? null,
          color: prod.color ?? null,
          lengthMm:
            prod.lengthMm != null ? exact(prod.lengthMm).toFixed() : null,
          widthMm: prod.widthMm != null ? exact(prod.widthMm).toFixed() : null,
          heightMm:
            prod.heightMm != null ? exact(prod.heightMm).toFixed() : null,
          description: prod.description ?? null,
          baseUnit: prod.baseUnit ?? null,
          imageUrl: prod.imageUrls?.[0] ?? null,
        };
        item.productSpec.wholeBaseUnits = prod.wholeBaseUnits ?? true;
      }
    }
    if (item.lotId) {
      const lot = lotMap.get(String(item.lotId));
      if (lot) {
        item.lotLabelSnapshot ??= lot.manufacturerLot;
        item.lotSpec ??= {
          manufacturerLot: lot.manufacturerLot,
          tone: lot.tone ?? null,
          piecesPerCarton: lot.piecesPerCarton ?? null,
        };
      }
    }
    const locationId =
      item.destinationLocationId ?? item.details?.receivingLocationId;
    if (locationId) {
      const loc = locMap.get(String(locationId));
      if (loc) {
        item.destinationLocationCode ??= loc.code;
        item.destinationLocationName ??= loc.name ?? null;
      }
    }
  }
  return items;
}

/**
 * QĐ-02: lot whose carton size is shown when a line has no packaging snapshot.
 * Newest lot (by createdAt) with positive stock in the warehouse, else the product's newest lot.
 */
export async function latestLotPiecesPerCarton(
  productIds,
  warehouseId,
  session = null,
) {
  const ids = [...new Set(productIds.filter(Boolean).map(String))];
  const result = new Map();
  if (!ids.length) return result;
  const lots = await ProductBatch.find({
    productId: { $in: ids },
    piecesPerCarton: { $gt: 0 },
  })
    .select("_id productId piecesPerCarton createdAt")
    .sort({ createdAt: -1, _id: -1 })
    .session(session)
    .lean();
  if (!lots.length) return result;
  let stocked = new Set();
  if (warehouseId) {
    const locationIds = await WarehouseLocation.distinct("_id", {
      warehouseId,
    }).session(session);
    const pointIds = await StockHoldingPoint.distinct("_id", {
      type: "LOCATION",
      locationId: { $in: locationIds },
    }).session(session);
    const batchIds = await InventoryBalance.distinct("batchId", {
      holdingPointId: { $in: pointIds },
      batchId: { $in: lots.map((lot) => lot._id) },
      quantityBase: { $gt: 0 },
    }).session(session);
    stocked = new Set(batchIds.map(String));
  }
  for (const id of ids) {
    const own = lots.filter((lot) => String(lot.productId) === id);
    const lot = own.find((row) => stocked.has(String(row._id))) ?? own[0];
    if (lot) result.set(id, lot);
  }
  return result;
}

/** Sets fallbackPiecesPerCarton and fallbackPackageUnit (both from the same lot, prioritizing item.lotId) on read DTO lines missing a complete packagingSnapshot. */
export async function addFallbackPiecesPerCarton(
  items = [],
  warehouseId,
  session = null,
) {
  const missing = items.filter(
    (item) =>
      item?.productId &&
      (item.packagingSnapshot?.baseUnitsPerPackage == null ||
        !item.packagingSnapshot?.packageUnit),
  );
  if (!missing.length) return items;
  const lotIds = [
    ...new Set(
      missing
        .map((item) => item.lotId)
        .filter(Boolean)
        .map(String),
    ),
  ];
  const ownLots = lotIds.length
    ? await ProductBatch.find({
        _id: { $in: lotIds },
        piecesPerCarton: { $gt: 0 },
      })
        .select("_id productId piecesPerCarton")
        .session(session)
        .lean()
    : [];
  const lotById = new Map(ownLots.map((lot) => [String(lot._id), lot]));
  const unresolvedProductIds = [];
  for (const item of missing) {
    const ownLot = item.lotId ? lotById.get(String(item.lotId)) : null;
    if (!ownLot || String(ownLot.productId) !== String(item.productId)) {
      unresolvedProductIds.push(item.productId);
    }
  }
  const productLots = unresolvedProductIds.length
    ? await latestLotPiecesPerCarton(unresolvedProductIds, warehouseId, session)
    : new Map();
  const distinctLots = new Map();
  for (const lot of [...lotById.values(), ...productLots.values()]) {
    distinctLots.set(String(lot._id), lot);
  }
  const cartonConversions = await preloadCartonConversions(
    [...new Set([...distinctLots.values()].map(lot => String(lot.productId)))],
    [...distinctLots.keys()], session,
  );
  const units = new Map();
  for (const lot of distinctLots.values()) {
    units.set(
      String(lot._id),
      await cartonUnitCode({ _id: lot.productId }, lot, null, session, {
        required: false, cartonConversions,
      }),
    );
  }
  for (const item of missing) {
    const ownLot = item.lotId ? lotById.get(String(item.lotId)) : null;
    const lot =
      ownLot && String(ownLot.productId) === String(item.productId)
        ? ownLot
        : productLots.get(String(item.productId));
    if (!lot) continue;
    item.fallbackPiecesPerCarton = String(lot.piecesPerCarton);
    const unit = units.get(String(lot._id));
    if (unit) item.fallbackPackageUnit = unit;
  }
  return items;
}
