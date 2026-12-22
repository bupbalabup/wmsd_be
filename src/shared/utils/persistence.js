import mongoose from "mongoose";
import { isDocumentId } from "../../models/document-identity.js";
import { notFoundError, validationError, versionConflict } from "./ApiError.js";
import { observePlanning } from "./replenishment-observability.js";
import { transactionContext } from "./transaction-context.js";

export const transactionOptions = {
  readConcern: { level: "snapshot" },
  writeConcern: { w: "majority" },
};
export async function transaction(work) {
  for (let attempt = 0; ; attempt++) {
    const session = await mongoose.startSession();
    let runs = 0;
    try {
      return await session.withTransaction(() => {
        if (runs++)
          observePlanning("transaction_retry", { reason: "snapshot_conflict" });
        session.documentNumbers = new Map();
        return transactionContext.run(session, () => work(session));
      }, transactionOptions);
    } catch (error) {
      // _id = documentNo: a concurrent transaction may take the same number.
      if (
        error.code === 11000 &&
        attempt < 20 &&
        isDocumentId(error.keyValue?._id ?? error.keyValue?.documentNo)
      ) {
        observePlanning("transaction_retry", {
          reason: "document_number_collision",
          attempt: attempt + 1,
        });
        continue;
      }
      throw error;
    } finally {
      await session.endSession();
    }
  }
}

export function serialize(value) {
  if (value == null) return value;
  if (value instanceof Date) return value.toISOString();
  if (value._bsontype === "ObjectId" || value._bsontype === "Decimal128")
    return value.toString();
  if (Array.isArray(value)) return value.map(serialize);
  if (typeof value === "object") {
    const plain = value.toObject ? value.toObject() : value;
    return Object.fromEntries(
      Object.entries(plain).map(([key, child]) => [key, serialize(child)]),
    );
  }
  return value;
}

// Chuyển document MongoDB sang object JSON phẳng (serialize ObjectId/Decimal128/Date) và gắn thêm trường id dạng chuỗi.
export const dto = (row) => (row ? { ...serialize(row), id: String(row._id) } : null);
// Truy vấn danh sách phân trang chuẩn cho Model kèm tổng số bản ghi và chuyển từng dòng qua dto.
export async function page(Model, filter, query, select) {
  const {
    page = 1,
    limit = 10,
    sortBy = "createdAt",
    sortOrder = "desc",
  } = query;
  const [rows, total] = await Promise.all([
    Model.find(filter)
      .select(select)
      .sort({ [sortBy]: sortOrder === "asc" ? 1 : -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Model.countDocuments(filter),
  ]);
  return { items: rows.map(dto), total, page, limit };
}

// Cập nhật danh mục bằng khóa lạc quan theo updatedAt (vì bảng danh mục không dùng trường version) và ép tiến timestamp tối thiểu 1ms.
export async function updateCatalogue(
  Model,
  id,
  expectedUpdatedAt,
  changes,
  session,
) {
  const timestamp = new Date(expectedUpdatedAt);
  if (!expectedUpdatedAt || !Number.isFinite(timestamp.getTime()))
    throw validationError("Thiếu thời điểm cập nhật đã đọc");
  const current = await Model.findById(id).session(session);
  if (!current) throw notFoundError();
  if (current.updatedAt?.getTime() !== timestamp.getTime())
    throw versionConflict("Dữ liệu đã thay đổi, hãy tải lại");
  current.set(changes);
  await current.validate();
  // Always advance the token, including two writes within one millisecond.
  const nextTime = new Date(Math.max(Date.now(), timestamp.getTime() + 1));
  const next = await Model.findOneAndUpdate(
    { _id: id, updatedAt: timestamp },
    { $set: { ...changes, updatedAt: nextTime } },
    {
      session,
      timestamps: false,
      returnDocument: "after",
      runValidators: true,
    },
  );
  if (!next) throw versionConflict("Dữ liệu đã thay đổi, hãy tải lại");
  return next;
}
