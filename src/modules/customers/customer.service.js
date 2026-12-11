import { Customer } from '../../models/runtime.js';
import { requirePermission } from '../../shared/utils/access.js';
import { appendAudit, changedFields } from '../../shared/utils/audit.js';
import { newId } from '../../shared/utils/document-command.js';
import { escapeRegex } from '../../shared/utils/domain.js';
import { phoneMatch } from '../../shared/utils/customer-phone.js';
import { notFoundError } from '../../shared/utils/ApiError.js';
import { dto, page, transaction, updateCatalogue } from '../../shared/utils/persistence.js';

const fields = ['name', 'phone', 'address'];

export async function listCustomers(user, query) {
  requirePermission(user, 'customer:read');
  const filter = {};
  if (query.search) {
    const text = new RegExp(escapeRegex(query.search), 'i');
    const phone = phoneMatch(query.search);
    filter.$or = [{ code: text }, { name: text }, { phone: text }];
    if (phone) filter.$or.push({ phone });
  }
  return page(Customer, filter, { ...query, sortBy: 'name', sortOrder: 'asc' }, 'code name phone address updatedAt');
}

export async function createCustomer(user, input) {
  requirePermission(user, 'customer:create');
  const id = newId();
  return transaction(async session => {
    const row = await new Customer({ _id: id, code: 'KH-' + String(id).toUpperCase(), ...input }).save({ session });
    await appendAudit({ actorId: user._id, action: 'CREATE_CUSTOMER', entityType: 'customers', entityId: id, session });
    return dto(row);
  });
}

export async function updateCustomer(user, id, { expectedUpdatedAt, ...values }) {
  requirePermission(user, 'customer:update');
  return transaction(async session => {
    const before = await Customer.findById(id).session(session);
    if (!before) throw notFoundError('Không tìm thấy khách hàng');
    const row = await updateCatalogue(Customer, id, expectedUpdatedAt, values, session);
    await appendAudit({ actorId: user._id, action: 'UPDATE_CUSTOMER', entityType: 'customers', entityId: id,
      changes: changedFields(before, row, fields), session });
    return dto(row);
  });
}
