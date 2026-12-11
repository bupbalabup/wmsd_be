import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { AppSetting, Category, Product } from "../../models/runtime.js";
import { objectIdString } from "../../shared/utils/domain.js";
import { isOwner } from "../../shared/utils/access.js";
import { forbiddenError, notFoundError, validationError } from "../../shared/utils/ApiError.js";

const defaults = {
  material: ["Ceramic", "Granite", "Porcelain", "Bán sứ", "Đá tự nhiên"],
  surface: ["Men bóng Nano", "Men mờ (Matt)", "Nhám chống trơn", "Bán bóng (Lappato)"],
  brand: [],
  origin: [],
};
export const key = name => name.toLocaleLowerCase("vi");
const hash = name => createHash("sha256").update(key(name)).digest("hex").slice(0, 32);

export function catalogName(kind, value) {
  const name = value.normalize("NFC").trim().replace(/\s+/gu, " ");
  return kind === "brand" || kind === "origin"
    ? key(name).replace(/(^|[^\p{L}\p{N}])(\p{L})/gu, (_, prefix, letter) => prefix + letter.toLocaleUpperCase("vi"))
    : name;
}

export async function getCatalog() {
  const countsBy = field => Product.aggregate([{ $group: { _id: "$" + field, count: { $sum: 1 } } }]);
  const [categories, categoryTotals, overrides, attributes] = await Promise.all([
    Category.find().sort({ name: 1 }).lean(),
    countsBy("categoryId"),
    AppSetting.find({ key: /^PRODUCT_ATTRIBUTE_/ }).lean(),
    Promise.all(Object.entries(defaults).map(async ([kind, initial]) => {
      const totals = await countsBy(kind === "brand" ? "manufacturerCode" : kind);
      const rows = new Map(initial.map(name => [key(name), { name, isActive: true, productCount: 0 }]));
      for (const { _id: value, count } of totals) {
        if (!value?.trim()) continue;
        const name = catalogName(kind, value);
        const normalized = key(name);
        const row = rows.get(normalized) ?? { name, isActive: true, productCount: 0 };
        row.productCount += count;
        rows.set(normalized, row);
      }
      return [kind, rows];
    })),
  ]);
  const categoryCounts = new Map(categoryTotals.map(row => [String(row._id), row.count]));
  const result = { category: categories.map(row => ({ id: String(row._id), name: row.name, isActive: row.isActive, productCount: categoryCounts.get(String(row._id)) ?? 0 })) };
  for (const [kind, rows] of attributes) {
    for (const { value } of overrides.filter(row => row.value.kind === kind)) {
      const normalized = key(value.name);
      rows.set(normalized, { name: value.name, isActive: value.isActive, productCount: rows.get(normalized)?.productCount ?? 0 });
    }
    result[kind] = [...rows.values()].sort((a, b) => a.name.localeCompare(b.name, "vi"));
  }
  return result;
}

/**
 * Read-only catalogue for the Excel import (10/12/2026). Attributes: per kind a Map(key(name) -> { name, isActive, stored }),
 * where stored is false for a default value without an AppSetting row (still active, but must be upserted when used).
 * Categories: every Category, inactive included, as Map(key(catalogName(name)) -> Category[]); key() after catalogName
 * matches the vi/strength-2 collation of resolveDraftCategory (strength 2 only ignores case).
 */
export async function loadAttributeCatalog(session) {
  const [categories, overrides] = [await Category.find().session(session ?? null), await AppSetting.find({ key: /^PRODUCT_ATTRIBUTE_/ }).session(session ?? null).lean()];
  const attributes = {};
  for (const [kind, initial] of Object.entries(defaults)) {
    attributes[kind] = new Map(initial.map(name => [key(name), { name, isActive: true, stored: false }]));
  }
  for (const { value } of overrides) {
    if (attributes[value?.kind]) attributes[value.kind].set(key(value.name), { name: value.name, isActive: value.isActive, stored: true });
  }
  const categoriesByName = new Map();
  for (const category of categories) {
    const normalized = key(catalogName("category", category.name));
    categoriesByName.set(normalized, [...(categoriesByName.get(normalized) ?? []), category]);
  }
  return { attributes, categories: categoriesByName };
}

/** AppSetting key and upsert of one attribute value, the same document persistProductAttributes writes. */
export function attributeUpsert(kind, value, user) {
  const name = catalogName(kind, value);
  return { updateOne: { filter: { key: "PRODUCT_ATTRIBUTE_" + kind + "_" + hash(name) },
    update: { $setOnInsert: { value: { kind, name, isActive: true }, updatedBy: user._id, version: 1 } }, upsert: true } };
}

export async function resolveDraftCategory(user, value, session) {
  if (!isOwner(user)) throw forbiddenError();
  const name = catalogName("category", value);
  const existing = await Category.findOne({ name }).collation({ locale: "vi", strength: 2 }).session(session);
  if (existing) {
    if (!existing.isActive) throw validationError("Công dụng đã ngừng dùng");
    return existing;
  }
  // A shared code prevents two simultaneous product saves from creating the same name.
  // A renamed category keeps its immutable code, so reserve a fresh suffix in that case.
  const prefix = "CAT-" + hash(name);
  let code = prefix;
  for (let suffix = 1; await Category.exists({ code }).session(session); suffix++) {
    code = prefix + "-" + suffix;
  }
  return new Category({ code, name, isActive: true }).save({ session });
}

// Keep catalogue entries independently after the product that introduced them changes.
export async function persistProductAttributes(product, before, user, session) {
  for (const kind of Object.keys(defaults)) {
    const field = kind === "brand" ? "manufacturerCode" : kind;
    if (!product[field] || product[field] === before?.[field]) continue;
    const name = catalogName(kind, product[field]);
    const row = await AppSetting.findOneAndUpdate(
      { key: "PRODUCT_ATTRIBUTE_" + kind + "_" + hash(name) },
      { $setOnInsert: { value: { kind, name, isActive: true }, updatedBy: user._id, version: 1 } },
      { session, upsert: true, new: true, runValidators: true },
    );
    if (!row.value.isActive) throw validationError("Giá trị đã ngừng dùng: " + name);
  }
}

const body = z.object({
  kind: z.enum(["category", "material", "surface", "brand", "origin"]),
  name: z.string().trim().min(1).max(160),
  id: objectIdString.optional(),
  isActive: z.boolean(),
}).strict();

export async function saveCatalog(user, input) {
  const parsed = body.safeParse(input);
  if (!parsed.success) throw validationError("Dữ liệu danh mục không hợp lệ");
  const { kind, id, isActive } = parsed.data;
  const name = catalogName(kind, parsed.data.name);
  if (!["category", "material"].includes(kind) && name.length > 100) throw validationError("Tên tối đa 100 ký tự");
  if (kind === "category") {
    const existing = await Category.findOne({ name }).collation({ locale: "vi", strength: 2 });
    if (existing && String(existing._id) !== id) throw validationError("Tên công dụng đã tồn tại");
    if (id) {
      if (!await Category.findByIdAndUpdate(id, { name, isActive }, { runValidators: true })) throw notFoundError();
    } else {
      await Category.create({ code: "CAT-" + randomUUID(), name, isActive });
    }
  } else {
    await AppSetting.updateOne({ key: "PRODUCT_ATTRIBUTE_" + kind + "_" + hash(name) }, {
      $set: { value: { kind, name, isActive }, updatedBy: user._id }, $inc: { version: 1 },
    }, { upsert: true, runValidators: true });
  }
  return { name, isActive };
}
