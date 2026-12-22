import {
  User,
  Role,
  Warehouse,
  TransferOrder,
  OpeningStock,
  Stocktake,
  OtherGoodsReceipt,
} from "../../models/runtime.js";
import { ApiError } from "./ApiError.js";

// Serialize new responsibilities with an administrator removing account access.
export async function registerWarehouseWork(userIds, session) {
  await User.updateMany(
    { _id: { $in: userIds } },
    [{ $set: { version: { $add: [{ $ifNull: ["$version", 1] }, 1] } } }],
    { session, updatePipeline: true },
  );
}

const sharedTasks = ["RELOCATE", "PUTAWAY"];
const activeTasks = ["OPEN", "PARTIAL"];

// Run before changing the account, in the same transaction as the save.
export async function guardWarehouseAccessChange(
  user,
  removedWarehouses,
  session,
) {
  const scope = removedWarehouses
    ? { "header.warehouseId": { $in: removedWarehouses } }
    : {};
  const personal =
    (await TransferOrder.findOne({
      ...scope,
      workflowStatus: { $in: activeTasks },
      "header.taskKind": { $nin: sharedTasks },
      $or: [{ createdBy: user._id }, { "header.assignedTo": user._id }],
    })
      .select("documentNo")
      .session(session)
      .lean()) ??
    (await OpeningStock.findOne({
      ...scope,
      workflowStatus: "DRAFT",
      createdBy: user._id,
    })
      .select("documentNo")
      .session(session)
      .lean());
  if (personal)
    throw new ApiError(
      409,
      `Tài khoản còn xử lý chứng từ ${personal.documentNo}. Hãy hoàn tất hoặc hủy chứng từ theo nghiệp vụ trước khi thay đổi quyền truy cập.`,
    );

  const worker =
    user.isActive &&
    (await Role.exists({
      _id: user.roleId,
      code: "WAREHOUSE",
      isActive: true,
    }).session(session));
  if (worker) {
    for (const warehouseId of [...(removedWarehouses ?? user.warehouseIds)]
      .map(String)
      .sort()) {
      // Serialize simultaneous removals so two admins cannot each rely on the other remaining worker.
      await Warehouse.updateOne(
        { _id: warehouseId },
        { $inc: { stockOperationVersion: 1 } },
        { session, timestamps: false },
      );
      const colleague = await User.exists({
        _id: { $ne: user._id },
        isActive: true,
        roleId: user.roleId,
        warehouseIds: warehouseId,
      }).session(session);
      if (colleague) continue;
      const shared =
        (await TransferOrder.findOne({
          "header.warehouseId": warehouseId,
          "header.taskKind": { $in: sharedTasks },
          workflowStatus: { $in: activeTasks },
        })
          .select("documentNo")
          .session(session)
          .lean()) ??
        (await Stocktake.findOne({
          "header.warehouseId": warehouseId,
          workflowStatus: { $in: ["PLANNED", "COUNTING", "RECONCILING"] },
        })
          .select("documentNo")
          .session(session)
          .lean()) ??
        (await OtherGoodsReceipt.findOne({
          "header.warehouseId": warehouseId,
          workflowStatus: { $in: ["DRAFT", "PENDING_APPROVAL", "APPROVED"] },
        })
          .select("documentNo")
          .session(session)
          .lean());
      if (shared)
        throw new ApiError(
          409,
          `Kho còn chứng từ ${shared.documentNo}. Hãy phân công thêm một nhân viên kho đang hoạt động hoặc hoàn tất công việc trước khi thu hồi quyền của nhân viên cuối cùng.`,
          {
            code: "LAST_WAREHOUSE_STAFF",
            details: { warehouseId, documentNo: shared.documentNo },
          },
        );
    }
  }
  // Mongoose hydrates legacy documents without a stored version with the schema default.
  user.$where = {
    version: user.version === 1 ? { $in: [1, null] } : user.version,
  };
}

export async function saveAccessChange(user, session) {
  try {
    await user.save({ session });
  } catch (error) {
    if (user.$where && error.name === "DocumentNotFoundError")
      throw new ApiError(
        409,
        "Công việc của tài khoản vừa thay đổi. Hãy tải lại và kiểm tra.",
      );
    throw error;
  }
}
