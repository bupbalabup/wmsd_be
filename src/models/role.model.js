import { ROLE } from '../seeds/data/permissions.data.js';
import { Schema, options, text } from "./model-utils.js";
import { optionalText, version, active, uniqueCode } from "./schema-helpers.js";

// Collection: roles
export function createRoleSchema() {
  const roles = new Schema(
    {
      code: { ...uniqueCode(), enum: Object.values(ROLE) },
      name: text(160),
      description: optionalText(500),
      isSystemRole: { type: Boolean, default: false },
      isActive: active(),
      version: version(),
    },
    options("roles"),
  );
  return roles;
}
