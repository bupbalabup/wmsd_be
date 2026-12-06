import { User, WarehouseTransferRequest, TransferOrder, TransferDispatch, OpeningStock } from '../../models/runtime.js';
import { ApiError } from './ApiError.js';

// Serialize new responsibilities with an administrator removing account access.
export async function registerWarehouseWork(userIds, session) {
  await User.updateMany({ _id: { $in: userIds } }, [{ $set: { version: { $add: [{ $ifNull: ['$version', 1] }, 1] } } }], { session, updatePipeline: true });
}

export async function guardWarehouseAccessChange(user, removedWarehouses) {
  const checks = [
    [WarehouseTransferRequest, ['PENDING_APPROVAL','REVISION_REQUIRED','APPROVED'], ['createdBy','header.requestedBy','header.reviewedBy'], ['sourceWarehouseId','destinationWarehouseId']],
    [TransferOrder, ['OPEN','PARTIAL'], ['createdBy','header.assignedTo'], ['warehouseId']],
    [TransferDispatch, ['DRAFT'], ['createdBy','header.dispatchedBy'], ['sourceWarehouseId']],
    [OpeningStock, ['DRAFT'], ['createdBy'], ['warehouseId']],
  ];
  for (const [model, statuses, actors, warehouses] of checks) {
    const scope = [{ $or: actors.map(path => ({ [path]: user._id })) }];
    if (removedWarehouses) scope.push({ $or: warehouses.map(key => ({ ['header.' + key]: { $in: removedWarehouses } })) });
    const open = await model.findOne({ workflowStatus: { $in: statuses }, $and: scope }).select('documentNo').lean();
    if (open) throw new ApiError(409, `Tài khoản còn xử lý chứng từ ${open.documentNo}. Hãy hoàn tất hoặc hủy chứng từ theo nghiệp vụ trước khi thay đổi quyền truy cập.`);
  }
  // Mongoose hydrates legacy documents without a stored version with the schema default.
  user.$where = { version: user.version === 1 ? { $in: [1, null] } : user.version };
}

export async function saveAccessChange(user) {
  try {
    await user.save();
  } catch (error) {
    if (user.$where && error.name === 'DocumentNotFoundError')
      throw new ApiError(409, 'Công việc của tài khoản vừa thay đổi. Hãy tải lại và kiểm tra.');
    throw error;
  }
}
