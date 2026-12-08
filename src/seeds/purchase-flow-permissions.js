import { Permission, Role } from '../models/runtime.js';
import { transaction } from '../shared/utils/persistence.js';

// Purchase flow (07/12/2026): Sales raises RRs; Owner and Accountant manage standalone POs.
// Sales flow (08/12/2026, S13): Warehouse Staff loses the default sales order read grant.
// Applies only the listed changes to system roles.
export const PURCHASE_FLOW_GRANTS = [
  ['purchase_order:direct', 'Lập và quản lý đơn mua không tham chiếu RR', ['OWNER', 'ACCOUNTANT']],
];
export const PURCHASE_FLOW_REVOKES = [
  ['replenishment_request:read', ['WAREHOUSE']],
  ['replenishment_request:create', ['WAREHOUSE']],
  ['replenishment_request:update', ['WAREHOUSE']],
  ['replenishment_request:evaluate', ['WAREHOUSE']],
  ['sales_order:read', ['WAREHOUSE']],
];

export function syncPurchaseFlowPermissions({ dryRun = false } = {}) {
  return transaction(async session => {
    const report = { dryRun, created: [], granted: [], revoked: [] };
    for (const [code, name, roles] of PURCHASE_FLOW_GRANTS) {
      let permission = await Permission.findOne({ code }).session(session);
      if (!permission) {
        report.created.push(code);
        if (dryRun) {
          const missing = await Role.find({ code: { $in: roles } }).select('code').session(session).lean();
          report.granted.push(...missing.map(role => `${role.code} += ${code}`));
          continue;
        }
        [permission] = await Permission.create([{ code, name, description: name, isActive: true }], { session });
      }
      const filter = { code: { $in: roles }, permissionIds: { $ne: permission._id } };
      const missing = await Role.find(filter).select('code').session(session).lean();
      report.granted.push(...missing.map(role => `${role.code} += ${code}`));
      if (!dryRun && missing.length) await Role.updateMany(filter, { $addToSet: { permissionIds: permission._id } }, { session });
    }
    for (const [code, roles] of PURCHASE_FLOW_REVOKES) {
      const permission = await Permission.findOne({ code }).session(session).lean();
      if (!permission) continue;
      const filter = { code: { $in: roles }, permissionIds: permission._id };
      const holding = await Role.find(filter).select('code').session(session).lean();
      report.revoked.push(...holding.map(role => `${role.code} -= ${code}`));
      if (!dryRun && holding.length) await Role.updateMany(filter, { $pull: { permissionIds: permission._id } }, { session });
    }
    return report;
  });
}
