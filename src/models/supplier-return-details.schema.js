import {
  Schema,
  embeddedOptions,
  ref,
  integer,
  decimal,
  date,
  code,
  rules,
} from "./model-utils.js";

// Embedded schema; no standalone collection.
export function createSupplierReturnDetailsSchema() {
  const schema = new Schema(
    {
      phase: code(["PROPOSED", "VERIFIED", "STOCK_ORDER"], { default: "VERIFIED" }),
      originLineId: ref("DocumentLine", function () { return this.phase !== "STOCK_ORDER"; }),
      unitReturnPrice: decimal({ required: false }),
      sourceBalanceId: ref("InventoryBalance", false),
      defectHoldId: ref("DefectHold", false),
      ownerPartyId: ref("Party"),
      agreedQty: decimal({ required: false }),
      shortClosedQty: decimal({ required: false }),
      agreementVersion: integer(1, { required: false }),
      agreementVerifiedBy: ref("User", false),
      agreementVerifiedAt: date(false),
      agreementEvidenceId: ref("Evidence", false),
    },
    embeddedOptions,
  );
  rules(schema, function () {
    if (this.phase === "STOCK_ORDER" && (this.originLineId || this.unitReturnPrice == null))
      this.invalidate("unitReturnPrice", "Stock orders require a return price and have no purchase receipt line");
    if (this.phase === "VERIFIED") {
      for (const key of ["agreedQty", "agreementVersion", "agreementVerifiedBy", "agreementVerifiedAt"]) {
        if (this[key] == null) this.invalidate(key, "Verified agreement requires its actual facts");
      }
    }
  });
  return schema;
}
