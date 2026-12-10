import {
  Conversion,
  OperationRecord,
  ProductBatch,
  Uom,
} from "../../models/runtime.js";
import { exact, ExactDecimal, sameId } from "../../models/model-utils.js";
import {
  duplicateError,
  validationError,
  versionConflict,
} from "./ApiError.js";
import { appendAudit } from "./audit.js";
import { hash } from "./document-command.js";
import { lockLotIdentity } from "./lotIdentity.js";

export const lotPackaging = (batch, packageUnit) => ({
  packageUnit,
  baseUnitsPerPackage: String(batch.piecesPerCarton),
  outerLengthMm: batch.cartonLengthMm,
  outerWidthMm: batch.cartonWidthMm,
  outerHeightMm: batch.cartonHeightMm,
});

// The one unit lookup by code (plan "Đơn vị tính lấy từ danh mục", 06/12/2026). required: false returns null for a saved line whose code left the catalogue.
export async function findUom(
  code,
  session,
  { allowInactive = false, required = true } = {},
) {
  const uom = code
    ? await Uom.findOne({
        code,
        ...(!allowInactive && { isActive: true }),
      }).session(session)
    : null;
  if (!uom && required)
    throw validationError(
      `Đơn vị ${code} không tồn tại hoặc đã ngừng hoạt động`,
    );
  return uom;
}

// Plan "Đơn vị tính lấy từ danh mục", decision 6: the entered carton unit, else the lot's carton conversion, else the product's, else the first active carton unit. Only the code; factors come from elsewhere.
// required: false returns undefined instead of refusing, for read DTOs that then show base units only.
export async function cartonUnitCode(
  product,
  batch,
  enteredUom,
  session = null,
  { required = true, activeOnly = false } = {},
) {
  if (enteredUom?.isCarton) return enteredUom.code;
  const cartons = await Uom.find({ isCarton: true, ...(activeOnly && { isActive: true }) })
    .select("_id code isActive")
    .session(session)
    .lean();
  const fromConversion = async (productBatchId) => {
    const conversion = await Conversion.findOne({
      productId: product._id,
      productBatchId,
      uomId: { $in: cartons.map((uom) => uom._id) },
      validFrom: { $lte: new Date() },
    })
      .sort({ validFrom: -1, _id: -1 })
      .session(session);
    return cartons.find((uom) => sameId(uom._id, conversion?.uomId))?.code;
  };
  const code =
    (batch && (await fromConversion(batch._id))) ??
    (await fromConversion(null)) ??
    cartons.find((uom) => uom.isActive)?.code;
  if (!code && required) throw validationError("Chưa cấu hình đơn vị đóng gói");
  return code;
}

export const loadCartonCodes = async (session = null) =>
  new Set(await Uom.distinct("code", { isCarton: true }).session(session));

export async function productCartonFactors(productIds, session = null) {
  const factors = new Map();
  if (!productIds.length) return factors;

  const cartons = await Uom.find({ isCarton: true })
    .select("_id code")
    .session(session)
    .lean();
  if (!cartons.length) return factors;
  const codeById = new Map(cartons.map(({ _id, code }) => [String(_id), code]));

  const conversions = await Conversion.find({
    productId: { $in: productIds },
    productBatchId: null,
    uomId: { $in: cartons.map(({ _id }) => _id) },
    validFrom: { $lte: new Date() },
  })
    .select("productId uomId basePerUnit")
    .sort({ validFrom: -1, _id: -1 })
    .session(session)
    .lean();

  for (const { productId, uomId, basePerUnit } of conversions) {
    const id = String(productId);
    if (factors.has(id)) continue;
    factors.set(id, {
      displayUnit: codeById.get(String(uomId)),
      displayFactor: exact(basePerUnit).toFixed(),
    });
  }
  return factors;
}

export function isCartonLine(item, cartonCodes) {
  const { enteredUnit, baseUnitSnapshot, packagingSnapshot, baseUnitsPerUnit } = item;
  if (!enteredUnit?.trim()) return false;
  if (cartonCodes?.has(enteredUnit)) return true;
  if (enteredUnit === baseUnitSnapshot || enteredUnit !== packagingSnapshot?.packageUnit)
    return false;
  const perPackage = packagingSnapshot.baseUnitsPerPackage;
  if (!String(perPackage ?? "").trim() || !String(baseUnitsPerUnit ?? "").trim())
    return false;
  const factor = exact(baseUnitsPerUnit);
  return factor.gt(0) && factor.eq(exact(perPackage));
}

export async function resolveConversion(
  product,
  batch,
  enteredUnit,
  session,
  options,
) {
  return (await findConversion(product, batch, enteredUnit, session, options))
    .factor;
}

// RR/PO rule (30/11/2026): factor plus the carton spec to store. Without a lot, a carton takes both from the newest lot conversion, else the product-level factor with no sizes.
export async function resolvePurchaseConversion(
  product,
  batch,
  enteredUnit,
  session,
  options,
) {
  const { factor, uom, source } = await findConversion(
    product,
    batch,
    enteredUnit,
    session,
    {
      ...options,
      lotFirstCarton: true,
    },
  );
  if (batch)
    return {
      factor,
      packagingSnapshot: lotPackaging(
        batch,
        await cartonUnitCode(product, batch, uom, session),
      ),
    };
  if (!uom.isCarton || !source) return { factor };
  const sourceBatch =
    source.productBatchId &&
    (await ProductBatch.findById(source.productBatchId).session(session));
  return {
    factor,
    packagingSnapshot: sourceBatch
      ? lotPackaging(sourceBatch, uom.code)
      : { packageUnit: uom.code, baseUnitsPerPackage: factor.toFixed() },
  };
}

async function findConversion(
  product,
  batch,
  enteredUnit,
  session,
  { allowInactiveUom = false, lotFirstCarton = false, enteredUom } = {},
) {
  const uom = enteredUom ?? await findUom(enteredUnit, session, {
    allowInactive: allowInactiveUom,
  });
  if (enteredUnit === product.baseUnit) return { factor: exact("1"), uom };

  const scope = {
    productId: product._id,
    uomId: uom._id,
    validFrom: { $lte: new Date() },
  };
  const latest = (productBatchId) =>
    Conversion.findOne({ ...scope, productBatchId })
      .sort({ validFrom: -1, _id: -1 })
      .session(session);
  // Fallback both ways: a chosen lot falls back to the product level. Without a lot, RR/PO cartons try the newest lot conversion first; everything else tries the product level first.
  const [first, second] = batch
    ? [batch._id, null]
    : lotFirstCarton && uom.isCarton
      ? [{ $ne: null }, null]
      : [null, { $ne: null }];
  const conversion = (await latest(first)) ?? (await latest(second));
  // A lot's cartons hold its verified piecesPerCarton; a different product-level factor would break the sealed-carton quantity.
  if (
    batch &&
    uom.isCarton &&
    conversion &&
    !sameId(conversion.productBatchId, batch._id) &&
    !exact(conversion.basePerUnit).eq(batch.piecesPerCarton)
  ) {
    throw validationError(
      `Quy đổi ${uom.name?.toLocaleLowerCase("vi-VN") || "đơn vị đóng gói"} cấp sản phẩm (${exact(conversion.basePerUnit).toFixed()}) khác quy cách lô ${batch.manufacturerLot} (${batch.piecesPerCarton})`,
    );
  }
  if (!conversion) {
    throw validationError(
      `Thiếu quy đổi cho sản phẩm ${product._id}, đơn vị ${enteredUnit}, lô ${batch?._id ?? "chưa chọn"}`,
    );
  }
  return { factor: exact(conversion.basePerUnit), uom, source: conversion };
}

export const AREA_REFERENCE = "Tự tính từ kích thước sản phẩm";

// Pieces per 1 area unit. Null when the product has no size or its base unit is a carton/area unit.
export async function areaFactor(uom, product, session) {
  if (
    uom.areaMm2 == null ||
    !product.lengthMm ||
    !product.widthMm ||
    uom.code === product.baseUnit
  )
    return null;
  return areaFactorFor(
    uom,
    product,
    await Uom.findOne({ code: product.baseUnit }).session(session),
  );
}

// Same factor with the product's base Uom already loaded (bulk catalogue import).
export function areaFactorFor(uom, product, base) {
  if (
    uom.areaMm2 == null ||
    !product.lengthMm ||
    !product.widthMm ||
    uom.code === product.baseUnit
  )
    return null;
  if (!base || base.isCarton || base.areaMm2 != null) return null;
  return exact(uom.areaMm2)
    .div(exact(product.lengthMm).mul(exact(product.widthMm)))
    .toDecimalPlaces(12, ExactDecimal.ROUND_HALF_UP);
}

export function purchasePriceFactorFor(product, uom, base, productConversion) {
  if (!uom || uom.isActive === false) return null;
  if (uom.code === product.baseUnit) return exact("1");
  if (
    uom.isCarton ||
    uom.areaMm2 == null ||
    exact(uom.areaMm2).lte(0) ||
    product.lengthMm == null ||
    exact(product.lengthMm).lte(0) ||
    product.widthMm == null ||
    exact(product.widthMm).lte(0)
  )
    return null;
  const auto = areaFactorFor(uom, product, base);
  if (!auto) return null;
  const factor = (
    productConversion == null || exact(productConversion).eq(auto)
      ? exact(product.lengthMm)
          .mul(exact(product.widthMm))
          .div(exact(uom.areaMm2))
      : exact("1").div(exact(productConversion))
  ).toDecimalPlaces(12);
  return factor.isFinite() && factor.gt(0) && factor.lt("1e12") ? factor : null;
}

export async function resolvePurchasePriceFactor(product, priceUnit, session) {
  const uom = await Uom.findOne({ code: priceUnit, isActive: true }).session(
    session,
  );
  let base, conversion;
  if (uom?.areaMm2 != null && uom.code !== product.baseUnit) {
    base = await Uom.findOne({
      code: product.baseUnit,
      isActive: true,
    }).session(session);
    conversion = await Conversion.findOne({
      productId: product._id,
      uomId: uom._id,
      productBatchId: null,
      validFrom: { $lte: new Date() },
    })
      .sort({ validFrom: -1, _id: -1 })
      .session(session);
  }
  const factor = purchasePriceFactorFor(
    product,
    uom,
    base,
    conversion?.basePerUnit,
  );
  if (!factor)
    throw validationError(
      "Đơn vị tính giá không hợp lệ hoặc thiếu quy đổi diện tích",
    );
  return factor;
}

const roundsArea = (product, uom) =>
  uom?.areaMm2 != null &&
  uom.code !== product.baseUnit &&
  product.wholeBaseUnits;

// Area units on whole-piece products round up to the next whole piece; everything else is exact.
export function toBaseQuantity(enteredQty, factor, product, uom) {
  const quantity = exact(enteredQty).mul(factor);
  return roundsArea(product, uom)
    ? quantity.toDecimalPlaces(6).ceil()
    : quantity;
}

export function normalizedEnteredQty(
  qtyBase,
  factor,
  product,
  uom,
  enteredQty,
) {
  if (!roundsArea(product, uom)) return enteredQty;
  const quantity = exact(qtyBase).div(factor).toDecimalPlaces(6);
  if (!toBaseQuantity(quantity, factor, product, uom).eq(qtyBase.toString())) {
    throw validationError(
      "Số lượng diện tích không thể biểu diễn chính xác lượng gốc với 6 chữ số thập phân",
    );
  }
  return quantity.toFixed();
}

// BR-08 across every live PO line of one RR line: the total may pass the approval only by less than one carton of a whole-carton line,
// and non-carton lines alone must stay strictly below the approved quantity when rounding is used.
export function groupWithinApproved(lines, approvedBase) {
  const total = lines.reduce(
    (sum, line) => sum.plus(line.qtyBase.toString()),
    exact("0"),
  );
  if (total.lte(approvedBase.toString())) return true;
  const nonCartonTotal = lines
    .filter((line) => !line.isCarton)
    .reduce((sum, line) => sum.plus(line.qtyBase.toString()), exact("0"));
  if (nonCartonTotal.gte(approvedBase.toString())) return false;
  return lines.some(
    (line) =>
      line.isCarton &&
      exact(line.enteredQty).isInteger() &&
      total
        .minus(String(line.baseUnitsPerUnit ?? "0"))
        .lt(approvedBase.toString()),
  );
}

// Appends a new auto-generated area conversion when none exists, or when the latest one is auto-generated and stale.
export async function syncAreaConversions(
  product,
  user,
  session,
  { declared = new Set() } = {},
) {
  const uoms = await Uom.find({
    areaMm2: { $ne: null },
    isActive: true,
  }).session(session);
  const created = [];
  for (const uom of uoms) {
    if (declared.has(String(uom._id))) continue;
    const factor = await areaFactor(uom, product, session);
    if (!factor) continue;
    const scope = {
      productId: product._id,
      productBatchId: null,
      uomId: uom._id,
    };
    const latest = await Conversion.findOne(scope)
      .sort({ version: -1 })
      .session(session);
    if (
      latest &&
      (latest.verificationReference !== AREA_REFERENCE ||
        exact(latest.basePerUnit).eq(factor))
    )
      continue;
    const row = await appendConversion(
      scope,
      {
        basePerUnit: factor.toFixed(),
        verificationReference: AREA_REFERENCE,
        validFrom: new Date(
          Math.max(Date.now(), (latest?.validFrom.getTime() ?? 0) + 1),
        ),
      },
      latest,
      user,
      session,
    );
    created.push(conversionDto(row, uom, user, true));
  }
  return created;
}

export function conversionDto(row, uom, creator, isCurrent) {
  return {
    id: String(row._id),
    productId: String(row.productId),
    productBatchId: row.productBatchId ? String(row.productBatchId) : null,
    version: row.version,
    productVersion: 1,
    uom: uom ? { id: String(uom._id), code: uom.code, name: uom.name } : null,
    basePerUnit: exact(row.basePerUnit).toFixed(),
    validFrom: row.validFrom.toISOString(),
    verificationReference: row.verificationReference,
    createdBy: creator
      ? {
          id: String(creator._id),
          fullName: creator.fullName || creator.username,
        }
      : null,
    isCurrent,
  };
}

async function appendConversion(scope, values, latest, user, session) {
  if (latest && values.validFrom <= latest.validFrom) {
    throw versionConflict(
      "Mốc hiệu lực phải sau phiên bản quy đổi mới nhất",
      latest.version,
    );
  }
  try {
    const row = await new Conversion({
      ...scope,
      ...values,
      version: (latest?.version ?? 0) + 1,
      createdBy: user._id,
    }).save({ session });
    const operationKey = hash({ conversionId: String(row._id) });
    const operation = await new OperationRecord({
      actorType: "USER",
      actorId: user._id,
      operationCode: "CREATE_PRODUCT_CONVERSION",
      requestKey: operationKey,
      requestHash: hash({ scope, values }),
      operationKey,
      subjectType: "conversions",
      subjectId: row._id,
      versionBefore: latest?.version ?? 0,
      versionAfter: row.version,
      resultCode: "CREATED",
      completedAt: new Date(),
    }).save({ session });
    await appendAudit({
      operationId: operation._id,
      actorId: user._id,
      action: "CREATE_PRODUCT_CONVERSION",
      entityType: "conversions",
      entityId: row._id,
      session,
      changes: [
        {
          field: "basePerUnit",
          before: latest ? exact(latest.basePerUnit).toFixed() : null,
          after: values.basePerUnit,
        },
      ],
    });
    return row;
  } catch (error) {
    if (error.code === 11000)
      throw duplicateError("Phiên bản quy đổi đã tồn tại");
    throw error;
  }
}

export async function configureConversion(product, input, user, session) {
  if (!product.isActive) throw validationError("Sản phẩm đã ngừng sử dụng");
  if (input.productId && !sameId(input.productId, product._id)) {
    throw validationError("Sản phẩm trên yêu cầu không khớp đường dẫn");
  }
  const uom = await Uom.findOne({ _id: input.uomId, isActive: true }).session(
    session,
  );
  if (!uom)
    throw validationError(
      "Đơn vị quy đổi không tồn tại hoặc đã ngừng hoạt động",
    );
  if (uom.code === product.baseUnit)
    throw validationError("Đơn vị quy đổi trùng đơn vị gốc");

  const validFrom = input.validFrom ? new Date(input.validFrom) : new Date();
  const factor = exact(input.basePerUnit);
  if (uom.isCarton && product.wholeBaseUnits && !factor.isInteger()) {
    throw validationError(
      `Quy đổi ${uom.name?.toLocaleLowerCase("vi-VN") || "đơn vị đóng gói"} phải ra số nguyên đơn vị gốc`,
    );
  }
  if (input.productBatchId) {
    const batch = await ProductBatch.findOne({
      _id: input.productBatchId,
      productId: product._id,
      identificationStatus: "VERIFIED",
    }).session(session);
    if (!batch)
      throw validationError("Lô chưa xác minh hoặc không thuộc sản phẩm");
    if (
      uom.isCarton &&
      (!factor.eq(batch.piecesPerCarton) || validFrom > new Date())
    ) {
      throw validationError(
        `Quy đổi ${uom.name?.toLocaleLowerCase("vi-VN") || "đơn vị đóng gói"} của lô phải khớp quy cách đã xác minh và không đặt lịch trước`,
      );
    }
    await lockLotIdentity(batch._id, session);
  }

  const scope = {
    productId: product._id,
    productBatchId: input.productBatchId ?? null,
    uomId: uom._id,
  };
  const latest = await Conversion.findOne(scope)
    .sort({ version: -1 })
    .session(session);
  const defaultReference = scope.productBatchId
    ? "Quy cách gắn theo lô"
    : latest
      ? "Cập nhật quy cách thủ công"
      : "Khai báo khi tạo sản phẩm";
  const row = await appendConversion(
    scope,
    {
      basePerUnit: factor.toFixed(),
      validFrom,
      verificationReference:
        input.verificationReference?.trim() || defaultReference,
    },
    latest,
    user,
    session,
  );
  return conversionDto(row, uom, user, row.validFrom <= new Date());
}

export async function syncLotConversions(batch, product, user, session) {
  if (batch.identificationStatus !== "VERIFIED") return;
  const cartons = await Uom.find({
    isCarton: true,
    code: { $ne: product.baseUnit },
  }).session(session);
  for (const uom of cartons) {
    const scope = {
      productId: product._id,
      productBatchId: batch._id,
      uomId: uom._id,
    };
    const latest = await Conversion.findOne(scope)
      .sort({ version: -1 })
      .session(session);
    if (latest && exact(latest.basePerUnit).eq(batch.piecesPerCarton)) continue;
    await appendConversion(
      scope,
      {
        basePerUnit: String(batch.piecesPerCarton),
        validFrom: new Date(
          Math.max(Date.now(), (latest?.validFrom.getTime() ?? 0) + 1),
        ),
        verificationReference: `Quy cách đã xác minh của lô ${batch.manufacturerLot}`,
      },
      latest,
      user,
      session,
    );
  }
}
