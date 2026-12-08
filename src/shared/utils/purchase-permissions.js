import { hasPermission } from "./access.js";

export const PO_DIRECT_PERMISSION = "purchase_order:direct";
export const PO_CREATE_PERMISSIONS = ["purchase_order:create", PO_DIRECT_PERMISSION];
export const PO_MANAGE_PERMISSIONS = ["purchase_order:update", PO_DIRECT_PERMISSION];

export const canSeePrices = (user) => hasPermission(user, PO_MANAGE_PERMISSIONS);
