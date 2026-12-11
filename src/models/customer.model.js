import { Schema, options, text } from "./model-utils.js";
import { uniqueCode, opt } from "./schema-helpers.js";

// Collection: customers
export function createCustomerSchema() {
  const customers = new Schema(
    { code: uniqueCode(), name: text(200), phone: text(30), address: opt(500) },
    options("customers"),
  );
  return customers;
}
