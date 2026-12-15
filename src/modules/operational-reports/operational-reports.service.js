import { periodStockBalance } from './period-stock-balance.js';
import * as m from '../../models/runtime.js';
import { requirePermission, requireWarehouseAccess, isOwner } from '../../shared/utils/access.js';
import { transaction, dto } from '../../shared/utils/persistence.js';
import { forbiddenError, scopeError } from '../../shared/utils/ApiError.js';
import { currentRole } from '../../shared/utils/userRole.js';

export const ALL_GROUPS = ['stockBalance', 'stockLedger'];
const ROLE_GROUPS = new Map([
  ['OWNER', ALL_GROUPS],
  ['WAREHOUSE', ALL_GROUPS],
  ['ACCOUNTANT', ALL_GROUPS],
]);
export const reportGroups = user => ROLE_GROUPS.get(currentRole(user)?.code) ?? [];

export async function reportWarehouses(user, warehouseIds, session = null) {
  const selectedIds = [...new Set(warehouseIds?.map(id => String(id).toLowerCase()))];
  for (const id of selectedIds) requireWarehouseAccess(user, id);

  const filter = { isActive: true };
  if (selectedIds.length) filter._id = { $in: selectedIds };
  else if (!isOwner(user)) filter._id = { $in: user.warehouseIds ?? [] };

  const warehouses = await m.Warehouse.find(filter).select('_id code name').sort({ code: 1 }).session(session).lean();
  if (selectedIds.length && warehouses.length !== selectedIds.length) {
    throw scopeError('Kho được chọn không nằm trong phạm vi báo cáo');
  }
  return warehouses;
}

export async function reportOptions(user) {
  requirePermission(user, 'report:read');
  const warehouses = await reportWarehouses(user);
  return { groups: reportGroups(user), warehouses: warehouses.map(dto) };
}

export async function operationalReport(user, query) {
  requirePermission(user, 'report:read');
  if (!reportGroups(user).includes(query.group)) throw forbiddenError();
  return transaction(async (session) => {
    const warehouses = await reportWarehouses(user, query.warehouseIds, session);
    return periodStockBalance(warehouses, query, session);
  });
}
