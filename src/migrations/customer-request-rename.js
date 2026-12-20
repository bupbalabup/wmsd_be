// 19/12/2026: "Sales Order" is renamed "Customer Request" (Yêu cầu khách hàng).
// Pure logic only; the CLI is scripts/migrate-customer-request-rename.mjs.
// Identifiers change, quantities, document numbers (_id) and free text do not.

export const OLD_COLLECTION = 'sales_orders';
export const NEW_COLLECTION = 'customer_requests';

// Field names keep their prefix and suffix: salesOrderItemId -> customerRequestItemId,
// sourceSalesOrderLineId -> sourceCustomerRequestLineId, soLineId -> customerRequestLineId.
export function renameKey(key) {
  if (key === 'soLineId') return 'customerRequestLineId';
  return key.replace(/^salesOrder/, 'customerRequest').replace(/SalesOrder/g, 'CustomerRequest');
}

// Whole string values only: collection names, model names, document kinds, operation codes,
// permission codes and API/page paths. Text that merely contains these words is left alone.
export function renameValue(value, key) {
  if (key === 'canonicalSourceKey' && value.startsWith('SO:')) return 'CRQ:' + value.slice(3);
  if (/^sales_order(s|_cancellations)?$/.test(value)) return value.replace('sales_order', 'customer_request');
  if (/^sales_order:[a-z_]+$/.test(value)) return value.replace('sales_order', 'customer_request');
  if (/^SalesOrder[A-Za-z]*$/.test(value)) return value.replace('SalesOrder', 'CustomerRequest');
  if (/^[A-Z_]*SALES_ORDER[A-Z_]*$/.test(value)) return value.replace('SALES_ORDER', 'CUSTOMER_REQUEST');
  if (/^(\/api)?\/sales-orders(\/|$)/.test(value)) return value.replace('/sales-orders', '/customer-requests');
  if (/^\/orders(\/|$)/.test(value)) return value.replace('/orders', '/customer-requests');
  return value;
}

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value) && !value._bsontype &&
  !(value instanceof Date) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

/**
 * Returns { value, changes, conflicts }. `changes` lists every renamed path ("header.salesOrderId -> ...",
 * "items[].sources[].subjectCollection = sales_orders -> customer_requests"); array indexes are folded into [].
 * A key whose new name already exists on the same object is a conflict and is left unchanged.
 */
export function renameDocument(doc) {
  const changes = [];
  const conflicts = [];
  const walk = (value, path, key) => {
    if (typeof value === 'string') {
      const next = renameValue(value, key);
      // Enumerated values are shown as they are; ids inside keys and paths are folded.
      if (next !== value) changes.push(/^[A-Za-z_]+(:[a-z_]+)?$/.test(value) ? `${path} = ${value} -> ${next}` : `${path} = ${value.replace(/^(\/?[A-Za-z_-]+[:/]?).*$/, '$1…')}`);
      return next;
    }
    if (Array.isArray(value)) return value.map((item) => walk(item, path + '[]', key));
    if (!isPlainObject(value)) return value;
    const out = {};
    for (const [name, child] of Object.entries(value)) {
      let target = renameKey(name);
      const childPath = path ? `${path}.${name}` : name;
      if (target !== name) {
        if (Object.prototype.hasOwnProperty.call(value, target)) {
          conflicts.push(`${childPath} -> ${target} (exists)`);
          target = name;
        } else changes.push(`${childPath} -> ${path ? path + '.' : ''}${target}`);
      }
      out[target] = walk(child, childPath, target);
    }
    return out;
  };
  const value = walk(doc, '', undefined);
  return { value, changes, conflicts };
}

// Index definitions that name an old field or carry an old name must be rebuilt from the models.
export const isStaleIndex = (index) =>
  index.name !== '_id_' &&
  (/sales_?order|soLineId/i.test(index.name) ||
    Object.keys(index.key).some((field) => field.split('.').some((part) => renameKey(part) !== part)) ||
    /salesOrder|SalesOrder|soLineId/.test(JSON.stringify(index.partialFilterExpression ?? {})));

/** Counts identical change descriptions. */
export function summarize(changes) {
  const counts = {};
  for (const change of changes) counts[change] = (counts[change] ?? 0) + 1;
  return counts;
}
