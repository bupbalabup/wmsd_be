# AI Assistance Log

**Status:** Approved project baseline — 2026-11-09. Entries in this file are for BE work only; FE maintains its own log in `fe/docs/ai-log.md`.

## When to log

Add an entry when AI makes a material contribution to code, tests, requirements/design analysis, business rules, security analysis, or project documentation. Routine lookup, brainstorming that is not used, and minor wording/formatting assistance do not require an entry.

## What to record

Use a concise, sanitized summary. Do not store a full conversation transcript. Never include Sensitive or Secret information; only Public or Internal information may be submitted to an AI tool.

Each entry records the date, work item, tool/model when known, prompt summary, result used, intervention label, human changes, affected files, and validation performed. The author records validation accurately, including checks not run and their reason.

Use one intervention label:

- **Adopted** — used the AI output with no material change.
- **Edited** — used it after limited changes.
- **Rewritten** — used it as a starting point but substantially changed it.
- **Rejected** — did not use the output.

## Entry template

```text
Date:
Work item / change:
Tool and model (if known):
Prompt summary (sanitized):
Result used:
Intervention: Adopted | Edited | Rewritten | Rejected
Human changes / reason for rejection:
Files affected:
Validation performed / not performed:
```

## Log entries

### 2026-12-07 - Purchase flow rework plan and permission script

- **Tool and model:** Claude Code (Claude Opus 5.5); plan cross-review by Codex CLI (GPT 6.2 Sol, xhigh) and Antigravity (Gemini 4 Neon high).
- **Prompt summary (sanitized):** Plan the rework of RR → PO → goods receipt after the lecturer's review, check two outside reviews and a cross-review against the code, then add a script for the permissions the new flow needs in the DB.
- **Result used:**
  - Plan `PLAN_doi_luong_mua_nhap_hang_2026-12-07.md` (workspace root, version 12, decisions D1–D25). No feature code yet.
  - `src/seeds/purchase-flow-permissions.js` with `npm run seed:purchase-flow-permissions [-- --dry-run]`: creates `purchase_order:direct` and grants it to OWNER and ACCOUNTANT; revokes `replenishment_request:read/create/update/evaluate` from WAREHOUSE. Only those grants on system roles change; custom roles and other permissions are kept; rerunning changes nothing.
- **Intervention:** Edited.
- **Human changes:** The user made every business decision (D1–D25), told the assistant to drop review findings about seed/fixture data and to script missing permissions, settled Q2 as "Thủ kho no longer sees RRs" (D25), kept the PO return-to-draft logic but named the button "Thu hồi đơn" (D4), replaced the RR un-approve button with "Sales edits an approved RR without a PO and the save resubmits it" (D3), and asked for the default unit to be defined by `Uom.isCarton` (D11). Review findings were checked against the code; some were downgraded or dropped (plan section 11).
- **Files affected:** `src/seeds/purchase-flow-permissions.js`, `src/seeds/run.js`, `package.json`, [PURCHASE_FLOW_PERMISSIONS.md](../git_doc/docs/09_phat_trien/PURCHASE_FLOW_PERMISSIONS.md), [change_logs.md](../git_doc/change_logs.md), [rtm.md](rtm.md).
- **Validation performed / not performed:** A throwaway script on the local MongoDB database `wmsd_purchase_perm_check_261207` (dropped afterwards): `--dry-run` writes nothing; a real run grants 2 and revokes 4, leaves WAREHOUSE with no RR permission, leaves SALES and a custom role unchanged; a second run changes nothing. `npm run docs:check` passed. Not run on the demo or remote DB (needs an explicit rollout instruction). No test file added (none requested). The data-cleanup script of plan section 1.1b is not written yet.

### 2026-12-06 - Carton unit code from the catalogue in snapshots (plan "Đơn vị tính lấy từ danh mục", part 2)

- **Tool and model:** Claude Code (Claude Opus 5.5).
- **Prompt summary (sanitized):** Implement part 2 of the carton-unit plan on the server side, then write the frontend tests for part 3.
- **Result used:**
  - `cartonUnitCode(product, batch, enteredUom, session, { required })` in `src/shared/utils/conversions.js` picks the carton unit code by user decision 6: entered carton unit, lot carton conversion, product carton conversion, first active carton unit, else "Chưa cấu hình đơn vị thùng". `required: false` returns `undefined` for read DTOs.
  - `lotPackaging(batch, packageUnit)` takes the code; `resolvePurchaseConversion`, `makeItem`, `receiveStock`, opening stock and direct customer return no longer store the typed word "Thùng".
  - `latestLotPiecesPerCarton` returns the chosen lot, so `addFallbackPiecesPerCarton` sets `fallbackPackageUnit` from the same lot as `fallbackPiecesPerCarton`.
  - Plan step 6: the return-workflow detail had no carton unit name for `SourceReceiptLinesGrid`; it now returns read-only `items[].packageUnit`.
- **Intervention:** Adopted (pending user review).
- **Human changes:** The user fixed the lookup order and the one-carton-unit-per-lot model on 06/12/2026 (decision 6). The `required` option, the `UTC-CV-006` lot case and the return-detail field were added by the assistant during implementation.
- **Files affected:** `src/shared/utils/conversions.js`, `src/shared/utils/document-items.js`, `src/shared/utils/stock.js`, `src/modules/opening-stock/service.js`, `src/modules/return-workflows/direct-customer-return.js`, `src/modules/return-workflows/native.read.js`, `test/jest/Conversions/carton-unit-code.jest.js`, `test/helpers/unit-mocks.js`, `test/quantity-sync-read-contracts.test.js`, [CONVERSIONS.md](../git_doc/docs/08_api/CONVERSIONS.md), [NATIVE_MODEL_RUNTIME.md](../git_doc/docs/08_api/NATIVE_MODEL_RUNTIME.md), [change_logs.md](../git_doc/change_logs.md), [rtm.md](rtm.md).
- **Validation performed / not performed:** Local MongoDB `rs0` with `RUN_NATIVE_API_TESTS=1`: `test/jest/Conversions`, `PurchaseOrder`, `Replenishment` 101/101; `test/carton-unit-lookup.test.js` 6/6; full `node --test test/*.test.js` 411 pass, 0 fail, 174 skipped. The first full run had 4 failures from mocks that did not cover the new `Uom.find`/`Conversion.findOne` queries (`LocationMovement.unit.test.js`, `quantity-sync-read-contracts.test.js`); the mocks were updated and the run repeated. `npm run docs:check` passed. Not tested: opening stock and direct customer return with a renamed carton code; no UI check.

### 2026-12-05 - Fallback carton size for display (QĐ-02, BR-CM-08)

- **Tool and model:** Claude Code (Claude Opus 5.5).
- **Prompt summary (sanitized):** Implement phase 5 of the 02/12/2026 purchasing decision plan on the server side.
- **Result used:** `latestLotPiecesPerCarton` and `addFallbackPiecesPerCarton` in `src/shared/utils/document-items.js`. RR list/detail and PO list/detail add `items[].fallbackPiecesPerCarton` to lines without a carton snapshot; RR detail also adds `lotSpec`. Read-only, no schema change.
- **Intervention:** Adopted (pending user review).
- **Human changes:** The user chose the fallback rule on 03/12/2026 (newest lot in use, else newest lot).
- **Files affected:** `src/shared/utils/document-items.js`, `src/modules/replenishments/replenishment.service.js`, `src/modules/purchase-orders/purchase-order.service.js`, `test/jest/PurchaseOrder/purchase-order.jest.js`, `test/jest/Replenishment/replenishment.jest.js`, [NATIVE_MODEL_RUNTIME.md](../git_doc/docs/08_api/NATIVE_MODEL_RUNTIME.md), [rules](../git_doc/docs/03_thiet_ke/WMSD_Quy_tac_nghiep_vu_mua_va_nhap_hang.md), [decisions](../git_doc/docs/03_thiet_ke/WMSD_Quyet_dinh_mua_nhap_hang_2026-12-02.md), [change_logs.md](../git_doc/change_logs.md).
- **Validation:** With `RUN_NATIVE_API_TESTS=1` on local MongoDB: PO and RR Jest suites 85/85, `test/native-api.integration.test.js` 51/51. The prepared UTC-PO-039 had a setup error (a 4-piece RR line against the default 10-piece PO line) and was corrected. `npm run docs:check` passed.

### 2026-12-04 - Duplicate receiving analysis and decision QĐ-09 (UC-37)

- **Tool and model:** Claude Code (Claude Sonnet 5.5, then Claude Opus 5.5).
- **Prompt summary (sanitized):** Explain the remaining red tests with code, fix the two stale expectations, then discuss how to stop one delivery being recorded twice after a posted receipt is reversed.
- **Result used:**
  - Two stale test expectations updated: the inactive-product PO case now expects `ngừng hoạt động`, and the RR source-options case uses an `APPROVED` RR as the non-editable state (editing a `SUBMITTED` RR is allowed since 03/12/2026).
  - Running the repro test with future dates showed both holes still open: a new inspection plus correction of the old one recorded 4 delivered pieces as 8, and re-inspecting from the PO after reversing only the receipt held damaged goods in custody twice.
  - Decision QĐ-09, written as rules BR-KH-22 (handling label derived on read from the receipts an inspection created) and BR-KH-23 (no new inspection from a PO while it has an inspection that needs re-inspection). Not implemented yet.
- **Intervention:** Edited.
- **Human changes:** The user chose one repair path per receipt state, accepted the proposed labels and the block, dropped the custody buy-back flow from scope, left list filtering by label undecided and asked to delete the repro test.
- **Files affected:** `test/native-api.integration.test.js`, `test/backend-permissions.integration.test.js`, `test/zz-repro-duplicate-receiving.integration.test.js` (deleted), [rules](../git_doc/docs/03_thiet_ke/WMSD_Quy_tac_nghiep_vu_mua_va_nhap_hang.md), [decisions](../git_doc/docs/03_thiet_ke/WMSD_Quyet_dinh_mua_nhap_hang_2026-12-02.md), [change_logs.md](../git_doc/change_logs.md), [rtm.md](rtm.md).
- **Validation performed / not performed:** Local MongoDB `rs0`: `native-api` and `backend-permissions` passed 58/58 after the update. The repro test passed with future dates on a temporary copy, which confirms the holes. `npm run docs:check` passed. BR-KH-22 and BR-KH-23 have no code or tests yet.

### 2026-12-04 - Lot picker at inspection and reopening a confirmed inspection (UC-26, UC-37)

- **Tool and model:** Claude Code (Claude Sonnet 5.5).
- **Prompt summary (sanitized):** Implement phases 3 and 4 of the 02/12/2026 purchasing decision plan (QĐ-01, QĐ-08 and the 03/12/2026 limit on BR-KH-17), after checking that the prepared tests are ready.
- **Result used:**
  - `POST /api/lots` collapses extra spaces in the lot number, rejects a case-insensitive duplicate for the same product (409) and requires tone and calibre for a `VERIFIED` lot.
  - `POST /api/goods-inspections/:id/reopen` returns a confirmed inspection to draft in one transaction and cancels its draft receipts. Result correction now requires a posted and reversed receipt. The PO receiving read model returns `capabilities.reopen` and `capabilities.correct`.
  - FE: lot picker modal on the inspection line with no preselected lot, shared lot form fields, and a "Mở lại phiếu kiểm" action.
- **Intervention:** Adopted (pending user review).
- **Human changes:** The user supplied the plan and decisions. Two prepared tests were adjusted to the planned flow: the loose-goods correction case posts and reverses its receipt instead of cancelling a draft, and the custody case reads the source inspection from `sources`.
- **Files affected:** `src/modules/lots/lot.{validation,service}.js`, `src/modules/goods-inspections/goods-inspection.{correction,controller,routes,validation}.js`, `src/modules/po-receiving/purchase-read.service.js`, `src/shared/utils/purchase-core.js`, `test/native-api.integration.test.js`, `git_doc` rules, decisions, API contracts and `change_logs.md`, [rtm.md](rtm.md); FE inspection and lot components, API slice, types and tests (the FE `docs/ai-log.md` was not updated).
- **Validation performed / not performed:** Local MongoDB `rs0`: lot rules, lot integration and native API tests 54/55, the remaining case being a stale expectation fixed in the entry above. FE inspection, custody and lot Vitest suites 57/58; the remaining case is the phase 5 m² display test. FE typecheck and ESLint passed. A local browser run created a lot, confirmed, reopened and reconfirmed an inspection. Not run in the browser: picking an existing lot and the duplicate-lot error. Known limit: two concurrent creates differing only in letter case can both succeed.

### 2026-11-30 - Lot-first carton conversion and packaging snapshot for RR/PO (UC-03, UC-04, UC-09)

- **Tool and model:** Claude Code (plan: Claude Opus 5.5; implementation: Claude Sonnet 5.5).
- **Prompt summary (sanitized):** Plan, then implement the user's four-step change to carton factor lookup, stored packaging, RR-to-PO factor retention, tests and docs.
- **Result used:** Backend lookup, snapshot and options changes; RR edit form keeps saved factors; new Jest and Vitest cases; documentation updates.
- **Intervention:** Adopted (pending user review).
- **Human changes:** The user supplied the business rules and chose to implement without merging `main` into the backend branch.
- **Files affected:** `src/shared/utils/conversions.js`, `src/shared/utils/document-items.js`, RR and PO command/evaluation services, `test/fixtures/purchasing.js`, RR/PO Jest suites, `test/native-api.integration.test.js`, `git_doc` and `docs/rtm.md`.
- **Validation performed / not performed:** See the 30/11/2026 entry in `git_doc/change_logs.md`. No full suite. Browser check of the RR edit form on an isolated local database is recorded there.

### 2026-11-29 - Review and harden two-way conversion fallback and optional RR carton lot (UC-03, UC-04, UC-09, UC-22)

- **Tool and model:** Antigravity, Gemini 4.
- **Prompt summary:** Review the recent uncommitted changes across BE and FE, then apply the recommended fixes.
- **Result used:**
  - Added deterministic `_id: -1` tie-breaking to both `resolveConversion` and `getReplenishmentOptions` so lots sharing the same `validFrom` (such as bulk catalogue imports) resolve identically between form options and document commands.
  - Preserved the carton-mismatch validation error in `opening-stock/service.js` instead of masking it as a generic missing-conversion error.
  - Expanded BE tests (`UTC-RR-035` in `replenishment.jest.js` and `opening-stock.test.js`) to assert same-`validFrom` tie-breaking, draft RR update clearing `lotId`/`packagingSnapshot`, PO unit switch (`PIECE → BOX`) via lot fallback, and opening-stock carton-mismatch reporting.
  - Synchronized stale sections in `HUONG_DAN_CODE_RR_NHAP_CAT_HANG.md`, updated `CONVERSIONS.md`, `REPLENISHMENT_COVERAGE.md`, `change_logs.md`, BE RTM, and FE AI log / RTM.
- **Intervention:** Adopted.
- **Human changes:** User approved applying the review findings.
- **Files affected:** [conversions.js](../src/shared/utils/conversions.js), [replenishment.commands.js](../src/modules/replenishments/replenishment.commands.js), [opening-stock service](../src/modules/opening-stock/service.js), [replenishment.jest.js](../test/jest/Replenishment/replenishment.jest.js), [opening-stock.test.js](../test/opening-stock.test.js), [CONVERSIONS.md](../git_doc/docs/08_api/CONVERSIONS.md), [REPLENISHMENT_COVERAGE.md](../git_doc/docs/08_api/REPLENISHMENT_COVERAGE.md), [HUONG_DAN_CODE_RR_NHAP_CAT_HANG.md](../git_doc/docs/09_phat_trien/HUONG_DAN_CODE_RR_NHAP_CAT_HANG.md), [change_logs.md](../git_doc/change_logs.md), [rtm.md](rtm.md), plus FE `docs/ai-log.md` and `docs/rtm.md`.
- **Validation:**
  - Local MongoDB `rs0`: `test/jest/Replenishment/replenishment.jest.js` passed 35/35 (`RUN_NATIVE_API_TESTS=1`), `test/opening-stock.test.js` passed 2/2 (`RUN_OPENING_TESTS=1`), `test/native-api.integration.test.js` passed 38/38 (`RUN_NATIVE_API_TESTS=1`).
  - FE: `pnpm typecheck`, ESLint on changed files, and `ReplenishmentProductTable.test.tsx` (7/7) passed.
  - `npm run docs:check` passed.
  - Not run: full BE/FE test suites and live browser visual run.

### 2026-11-29 - Optional lot on carton RR lines: BE test and contract update (UC-03, UC-04)

- **Tool and model:** Claude Code, Claude Opus 5.5.
- **Prompt summary:** Assess and plan removing the mandatory lot on carton lines of the RR form, defaulting to the product-level or newest lot-level conversion; then implement the FE change, tests and the detail-page check.
- **Result used:**
  - Analysis found no BE change was needed: `resolveConversion` and `getReplenishmentOptions` already fall back product level → newest lot conversion, and `lotId` is optional in the RR schema. The mandatory rule existed only in the FE form.
  - Added `UTC-RR-035` to `replenishment.jest.js`: a carton line without a lot saves `baseUnitsPerUnit = 4`, `qtyBase = 12` from the product level; a lot-only product uses the lot with the newest `validFrom` (`8` → `24`). The later review extended this test.
  - Updated the RR options contract: lot selection is optional for carton units, and `units[].basePerUnit` comes from the product level, else the newest lot conversion.
- **Intervention:** Edited.
- **Human changes:** The user dropped the proposed hint showing the default pieces per carton in the lot select. The detail-page fallback was dropped after the AI found the line breakdown already uses `conversionSnapshot`.
- **Files affected:** [replenishment.jest.js](../test/jest/Replenishment/replenishment.jest.js), [REPLENISHMENT_COVERAGE.md](../git_doc/docs/08_api/REPLENISHMENT_COVERAGE.md), [change_logs.md](../git_doc/change_logs.md). FE work is in `fe/docs/ai-log.md`.
- **Validation:**
  - Local MongoDB `rs0`: `test/jest/Replenishment` passed 35/35 (`RUN_NATIVE_API_TESTS=1`).
  - `npm run docs:check` passed.
  - Not run: the full BE suite.

### 2026-11-29 - Two-way fallback between product-level and lot-level conversions (UC-03, UC-09, UC-22)

- **Tool and model:** Claude Code, Claude Opus 5.5.
- **Prompt summary:** Plan auto-saving a conversion when a lot is created, with the affected areas. After the user's direction, implement a fallback instead: use the lot factor when there is no product-level factor, and the reverse.
- **Result used:**
  - Analysis found that creating a VERIFIED lot already saves its lot-level carton conversion (`syncLotConversions`). RR and PO resolve units without a lot, so they still needed a product-level carton conversion entered by hand.
  - `resolveConversion` now falls back both ways. A chosen lot without its own factor uses the product level, carton units included. Without a lot, a missing product-level factor uses the newest lot conversion.
  - A product-level carton factor that differs from the lot's `piecesPerCarton` is rejected with a clear 400. Without this check the line would save and then fail the sealed-carton quantity check at posting.
  - `getReplenishmentOptions` picks factors in the same order, so **Thùng** appears as soon as the product has a lot.
- **Intervention:** Edited.
- **Human changes:**
  - The user rejected the first plan (auto-creating a product-level conversion) in favour of the two-way fallback.
  - The user limited follow-up to their purchasing flow: RR, PO, goods inspection and receiving.
  - The carton-mismatch guard was added by the AI and is recorded in the contract.
- **Files affected:** [conversions.js](../src/shared/utils/conversions.js), [replenishment.commands.js](../src/modules/replenishments/replenishment.commands.js), [native API integration tests](../test/native-api.integration.test.js), [CONVERSIONS contract](../git_doc/docs/08_api/CONVERSIONS.md), [change log](../git_doc/change_logs.md).
- **Validation:**
  - Ran on the local MongoDB `rs0` replica set. 84 tests passed: the full native API integration file, the RR warnings and evaluation suites, product conversion validation, opening stock and product import. Opening stock and product import ran with `MONGODB_TEST_PORT=27017` and `MONGODB_TEST_REPLICA_SET=rs0`.
  - New assertions cover four cases: RR options show `BOX: 4` from the lot, `makeItem` without a lot uses the lot factor, a lot without a factor uses the product level, and a mismatched carton factor is rejected.
  - One existing assertion changed on purpose: RR options now include `BOX`.
  - `npm run docs:check` passed.
  - Not run: the full BE suite, an inspection-specific test of the fallback, and FE or browser checks.

### 2026-11-29 - Review and harden base-unit enforcement for loose goods inspections (UC-37)

- **Tool and model:** Antigravity, Gemini 4.
- **Prompt summary:** Review the FE/BE change blocking confirmation when carton unit and `LOOSE` packaging are combined on an inspection line, then apply the recommended improvements.
- **Result used:** Prioritized the loose-unit validation error before the integer-carton check in `prepare` (avoiding misleading messages on fractional carton + `LOOSE`), added defensive optional chaining in `assertLooseBaseUnits`, added integration assertions for fractional carton + `LOOSE` and `POST /goods-inspections/:id/corrections`, and updated shifted line anchors in documentation.
- **Intervention:** Adopted.
- **Human changes:** User reviewed the findings and approved applying all proposed refinements.
- **Files affected:** [Goods inspection service](../src/modules/goods-inspections/goods-inspection.service.js), [native API integration tests](../test/native-api.integration.test.js), [RR-to-receiving guide](../git_doc/docs/09_phat_trien/HUONG_DAN_CODE_RR_NHAP_CAT_HANG.md), [BF01 diagrams](../git_doc/docs/04_so_do/WMSD_BF01_Diagrams_Review.md), [change log](../git_doc/change_logs.md), and [BE RTM](rtm.md).
- **Validation:** 4/4 focused inspection integration tests passed on an isolated database on the local MongoDB `rs0` replica set (mixed confirmation, loose-unit guard across create/update/confirm/correction, packaging/volume validation, and inspection correction). `npm run docs:check` passed. Full backend suite was not run.

### 2026-11-29 - Verify the simplified Goods Inspection form (UC-37)

- **Tool and model:** Codex, GPT-6 family.
- **Prompt summary:** Implement the approved inspection choices and verify that the existing receiving API still handles the form payloads.
- **Result used:** Added integration coverage for confirming one accepted line and one `PENDING` custody line in the same inspection. Confirmation creates separate purchase and supplier custody drafts. Added an assertion that a `SEALED` line rejects a count that is not a whole multiple of the carton size. Updated the receiving contract and the RR-to-receiving guide.
- **Intervention:** Adopted.
- **Human changes:** The user approved the reduced choices and the wording **Thùng mở/rách**. Backend work uses the existing inspection API and stored codes.
- **Files affected:** [Native API integration tests](../test/native-api.integration.test.js), [receiving contract](../git_doc/docs/08_api/GOODS_RECEIPTS.md#lựa-chọn-trên-form-kiểm-hàng), [RR-to-receiving guide](../git_doc/docs/09_phat_trien/HUONG_DAN_CODE_RR_NHAP_CAT_HANG.md), [change log](../git_doc/change_logs.md), and [BE RTM](rtm.md).
- **Validation:** Six custody policy tests and five selected native API integration tests passed. The integration run used an isolated database on the local MongoDB replica set and covered mixed confirmation, carton and loose-unit volumes, packaging validation, inspection correction, and the PO lifecycle. `npm run docs:check` passed. The full backend suite was outside the focused run.

### 2026-11-25 — Plan and review: split `po-receiving` by document type (UC-08, UC-15, UC-16, UC-37)

- **Work item:** Pure refactor of `src/modules/po-receiving`. PO create, edit and cancel were already in `purchase-orders`. AI wrote the plan and reviewed the implementation; the user implemented it.
  - **Plan:**
    - Split by document type: `goods-inspections`, `goods-receipts/purchase-receipt.*`, `custody`, `stock-reversals`.
    - Shared helpers move to `shared/utils/{purchase-core,intake-packaging,evidence-storage,purchase-validation}.js`.
    - `po-receiving` keeps evidence, the read services and reconciliation.
    - Dependencies must form a one-way graph with no import cycle.
    - No change to URLs, permissions, payloads, audit command names or transactions.
  - **Review findings:**
    - Moved functions match HEAD by AST token comparison.
    - All 61 route, method and permission tuples are unchanged.
    - There are no import cycles.
    - Stale file names remain in `git_doc/docs/01_bao_cao/WMSD_Report4_Draft.md`, `git_doc/docs/04_so_do/WMSD_BF01_Diagrams.drawio` and `HUONG_DAN_CODE_RR_NHAP_CAT_HANG.md`; these were not fixed.
  - **Corrected review claim:** the review said the two inspection routes under `/purchase-orders`, which pass through three routers, query the user three times. That is wrong: `authenticate` returns early once `req[AUTHENTICATED]` is set, and a stubbed count measured one `User.findById` per request. No code change.
- **Tool and model:** Claude Code (Claude Opus 5.5).
- **Prompt summary:** Plan how to split `po-receiving`, update the plan after another agent's review, review the implementation, and explain the duplicate authentication concern.
- **Result used:** Plan file `PLAN_tach_module_po_receiving.md` in the workspace root, outside the `be/` and `fe/` repositories, and the review findings.
- **Intervention:** Edited.
- **Human changes:**
  - The user accepted corrections from another agent's review: helper placement, no shared `commitments`, and no `goods-inspections → stock-reversals` edge.
  - The user revised the plan and implemented the code.
- **Files affected:** `docs/ai-log.md`, `docs/rtm.md` (UC-07 link, UC-37 note). Implementation by the user: `src/modules/{po-receiving,goods-inspections,goods-receipts,custody,stock-reversals}/**`, `src/shared/utils/{purchase-core,intake-packaging,evidence-storage,purchase-validation}.js`, `src/routes.js`.
- **Validation:**
  - AST comparison of moved functions and route tuple comparison against HEAD.
  - `tsc --checkJs` for undefined names.
  - `npm test`: 455 tests, 400 passed, 7 failed. All 7 failures need MongoDB on port 27018, which was not running.
  - `npm run docs:check` passed.
  - The authentication count stopped at 403 with a stubbed user, so no controller ran.
  - Native API integration tests were not run.

### 2026-11-20 — Link a replaced inspection to its replacement (UC-37)

- Date: 2026-11-20
- Work item / change: inspection detail returns `replacedBy`, and `capabilities.correct` is false once a non-cancelled replacement exists.
- Tool and model: Claude Code (Claude Opus 5.5)
- Prompt summary: the user asked to mark an old inspection as replaced and to link it to the replacement.
- Result used: `purchase-read.service.js`, a focused integration assertion, the API contract and the change log.
- Intervention: Adopted
- Human changes: the user chose to add the link after reviewing how corrections keep the old inspection.
- Files affected: `src/modules/po-receiving/purchase-read.service.js`, `test/native-api.integration.test.js`, `git_doc/docs/08_api/GOODS_RECEIPTS.md`, `git_doc/change_logs.md`, `docs/rtm.md`.
- Validation: the `inspection correction` case passed with `RUN_NATIVE_API_TESTS=1` on a temporary local database; `npm run docs:check`. Other native API cases were not run.

### 2026-11-20 — Analysis and plan: receipt reversal, custody receipt cancel/reverse, inspection correction blockers (UC-15, UC-37)

- **Work item:** Analysis and implementation plan only. No code changed.
  - **Review comments checked:** (1) a purchase receipt is hard to reverse because receipts of the same lot share one balance at the receiving bay; (2) cancelling a draft receipt does not let the goods be received again, because the inspection stays CONFIRMED and changing it needs the correction command. Both were confirmed in the code.
  - **Findings:**
    - `eligible()` in `purchase-correction.service.js` blocks on any later transaction touching the balance (line 23), any reservation on it (25), and a balance different from `toAfter` (28-29). The CONFIRMED branch of line 26 also blocks after any confirmed relocation from the balance. `eligible()` is shared with the OTHER receipt reversal.
    - `transferCustodyStock` already removes only this receipt's packaging portions (`packagingPortionIds`) and checks `freeQuantity`, but `eligible()` blocks before it runs.
    - Custody receipts have no cancel or reverse route; a custody receipt that is not CANCELLED blocks `replaceInspection` forever. Capabilities already return `cancel` for a draft custody receipt.
    - A cancelled draft GR frees PO headroom, because PO quantities count only DRAFT/POSTED receipts.
    - The FE has no inspection correction UI and no cancel/reverse action on the custody page.
  - **Decision (user):**
    - reversal: drop lines 23, 25, 28-29 and the CONFIRMED branch of 26; block only when this receipt's own portions were moved, issued or opened;
    - cancelling a draft GR keeps the current behaviour;
    - custody receipts behave like receipts (cancel a DRAFT, reverse a POSTED one);
    - `replaceInspection` returns the full list of blocking documents and gets a preflight API;
    - evidence becomes optional for purchase receipt reversal, OTHER receipt reversal, custody reversal and inspection correction; the reason stays required;
    - return workflows (supplier returns, custody releases) are out of scope.
  - **Rejected options:** reopening a confirmed inspection to DRAFT (bypasses the evidence rule), cancelling the inspection together with the draft GR, recreating a GR from a confirmed inspection, relying on custody reinspection (no FE).
- **Tool and model:** Claude Code (Claude Opus 5.5).
- **Prompt summary:** Check the two review comments; compare with MISA, Odoo and SAP Business One; evaluate options for cancelling a draft GR and for correcting an inspection that has custody lines; check how packaging portions are stored and reversed; write a detailed plan for another agent.
- **Result used:** Plan file `PLAN_dao_phieu_nhap_va_giu_ho.md` in the workspace root, outside the `be/` and `fe/` repositories.
- **Intervention:** Edited.
- **Human changes:** The user chose every rule listed under Decision, removed the evidence requirement, and limited the scope to receipts, custody receipts and the purchase/receiving flow.
- **Files affected:** `be/docs/ai-log.md`, `be/docs/rtm.md`. Planned BE scope: `src/modules/po-receiving/{purchase-correction.service,po-receiving.service,po-receiving.routes,purchase-read.service}.js`, `src/modules/goods-receipts/{goods-receipt.routes,other-receipt.service}.js`, `src/shared/utils/ApiError.js`, `test/native-api.integration.test.js`, `test/goods-receipt.integration.test.js`, `git_doc/docs/08_api/GOODS_RECEIPTS.md`, `git_doc/change_logs.md`. No model change.
- **Validation:** Code reading only. No tests run, because no code changed.

### 2026-11-18 - PO line in the RR unit may not exceed the approved amount (UC-09)

- **Work item:** Stop a PO from ordering more than the approved amount when it uses the same unit as the replenishment request (RR).
- **Tool and model:** Claude Code (Sonnet 5.5).
- **Prompt summary:** The PO rule only compares pieces and allows one unit of overage, so an RR approved at 4 m² accepts 5 m² on the PO; add a stop for the same unit.
- **Result used:** `withinApproved` takes an optional `approvedEntered` and rejects a larger `enteredQty` first. Draft create/edit, PO issuing and the `RR_ALLOWANCE` reconciliation pass the RR line's `approvedEnteredQty` only when the PO unit equals the RR unit. Other units and older approvals without `approvedEnteredQty` keep the previous rule.
- **Intervention:** Edited.
- **Human changes / reason for rejection:** The user decided the rule (same unit as the RR: no more than `approvedEnteredQty`).
- **Files affected:** `src/shared/utils/conversions.js`, `src/modules/purchase-orders/purchase-order.commands.js`, `src/modules/po-receiving/purchase-reconciliation.js`, `test/area-conversion.test.js`, `git_doc/change_logs.md`, `git_doc/docs/09_phat_trien/HUONG_DAN_CODE_RR_NHAP_CAT_HANG.md`, `docs/rtm.md`.
- **Validation performed / not performed:** `node --test test/area-conversion.test.js` passed 6/6 including the new same-unit case; `npm run docs:check` passed. Not performed: HTTP integration test for the 5 m² rejection, the other PO integration suites, the full suite. Existing POs already above the approved amount in the same unit will now appear in `RR_ALLOWANCE`; no data was migrated.

### 2026-11-18 - Approve replenishment requests in the line's entered unit (UC-06, UC-09)

- **Work item:** Keep one unit from creating to approving a replenishment request (RR) so an approval of 4 m² is no longer shown on the PO as 4.32 m².
- **Tool and model:** Claude Code (Sonnet 5.5, then Opus 5.5 for the analysis).
- **Prompt summary:** Explain how an approved amount converts to pieces and back on the PO; compare unit handling in Odoo, SAP, Business Central and tile ERPs; implement the chosen option and the PO display.
- **Result used:** `reviewReplenishment` accepts `approvedEnteredQty` in the line's own unit and derives `approvedQtyBase` from the line's saved `baseUnitsPerUnit` with `toBaseQuantity`; a full approval keeps `qtyBase`, more than `enteredQty` is rejected. The optional `approvedEnteredQty` is stored on the RR item and on `approval_history.itemDecisions` and returned by the read API. Clients that send only `approvedQtyBase` still work. PO creation still checks pieces against `approvedQtyBase`.
- **Intervention:** Edited.
- **Human changes / reason for rejection:** The user chose to separate requested and approved amounts, chose option B and asked for the PO part. A default purchase unit on the product was left undecided because it needs a model change.
- **Files affected:** `src/models/replenishment-request.model.js`, `src/models/approval-history-item-decisions.schema.js`, `src/modules/replenishments/{replenishment.validation.js,replenishment.commands.js,replenishment.service.js}`, `test/replenishment-warnings.integration.test.js`, `git_doc/MODEL_MAP.md`, `git_doc/docs/03_thiet_ke/DB_Rebuild_Review/13_Duyet_yeu_cau_bo_sung_va_don_mua.md`, `git_doc/docs/08_api/NATIVE_MODEL_RUNTIME.md`, `git_doc/change_logs.md`, `src/models/CHANGELOG.md`.
- **Validation performed / not performed:** With `RUN_NATIVE_API_TESTS=1` on the local MongoDB, the RR warnings suite passed 11/11 including the new entered-unit case, and the native API plus area-conversion suites passed 33/33; `npm run docs:check` passed. A temporary test (removed) captured real payloads: 4 m² at 2.777777777778 stored `qtyBase` 12 and both approved fields. Not performed: the new case uses the piece unit, so the m² rounding rests on the existing area-conversion test; older approvals were not migrated and keep no entered amount; the archived foundation test fails on an existing import path; the full suite was not run.

### 2026-11-16 - Estimate occupied volume when receiving open cartons and loose pieces

- **Work item:** Implement the approved receiving-volume plan for UC-37 and the shared stock intake used by OTHER receipts, returns and positive stocktake adjustments.
- **Tool and model:** Codex.
- **Prompt summary:** Implement `PLAN_uoc_tinh_the_tich_hang_le.md`.
- **Result used:** The stock intake helper estimates OPEN from batch carton dimensions and LOOSE from product dimensions. A submitted volume takes precedence. Purchase and custody use the source inspection condition, including LOOSE for loose pieces.
- **Intervention:** Adopted.
- **Human changes / reason for rejection:** None observed.
- **Files affected:** `src/shared/utils/stock.js`, `src/modules/po-receiving`, `src/modules/return-workflows/native.validation.js`, `src/models/constants.js`, receiving tests and current contracts in `git_doc`.
- **Validation performed / not performed:** The suite with native, goods receipt and return integration enabled passed 219 tests, skipped 33 and reproduced the existing customer claims contract failure. The volume tests covered the formulas, a missing dimension, explicit overrides and an OTHER receipt with whole cartons plus one loose piece.

### 2026-11-16 — Analysis and plan: BE estimates open/loose packaging volume; new LOOSE packaging condition (UC-37, UC-45)

- **Work item:** Analysis and implementation plan only. No code changed.
  - **Finding:** posting requires a hand-measured `measuredVolumeMm3` for opened or loose goods. The rule was added on 2026-11-06 (`5f4a296`, `49d0aac`). On 2026-11-12 `137930c` made `receiveStock` estimate the loose remainder. On 2026-11-16 `ca53b33` added `intakePortions` in `po-receiving.service.js`, which requires hand entry again for purchase and custody intake.
  - **Defect:** `copyItem` does not copy `details`, so purchase receipt lines have no `packagingCondition`. Because of this, the FE never shows `PackagingEditor`. A purchase receipt with an OPENED/TORN/UNKNOWN inspection line is blocked by the BE, and the UI has no field to enter the volume. This was inferred from the code and not reproduced in the browser.
  - **Decision (user):** the BE estimates the volume from the chosen batch and product. Hand entry is needed only when the data for the estimate is missing, and a submitted value still overrides. Add the inspection packaging condition `LOOSE` ("Hàng lẻ (viên rời)").
  - **Planned rule:** OPENED/TORN/UNKNOWN → one OPEN portion, volume = ceil(qty / `piecesPerCarton`) × batch carton volume. LOOSE → qty × product piece volume (`lengthMm × widthMm × heightMm`). The remainder of a SEALED line becomes LOOSE by piece volume. `checkBinCapacity` is unchanged. `conversions` hold only factors and are not used for volume.
- **Tool and model:** Claude Code (Claude Opus 5.5).
- **Prompt summary:** Is hand-entered volume for loose goods realistic? Who added it? Can the BE estimate it from the batch or product? Map how inspection packaging conditions become OPEN/LOOSE portions. Explain why the receipt draft shows no loose-goods choice. Write a plan for another agent. Update this log and the RTM.
- **Result used:** Plan file `PLAN_uoc_tinh_the_tich_hang_le.md` in the workspace root, outside the `be/` and `fe/` repositories.
- **Intervention:** Edited.
- **Human changes:** The user decided that the BE estimates from the chosen batch with hand entry only as a fallback, and chose to add the `LOOSE` packaging condition.
- **Files affected:** `be/docs/ai-log.md`, `be/docs/rtm.md`. Planned BE scope: `src/models/constants.js`, `src/modules/po-receiving/{po-receiving.service,po-receiving.routes}.js`, `src/modules/return-workflows/native.validation.js`, `src/shared/utils/stock.js`, `test/native-api.integration.test.js`, Data Dictionary.
- **Validation:** Code reading and `git log -S` only. No tests or browser run, because no code changed.

### 2026-11-16 — RR → put-away review fixes, one-step PO short closure, PO cancellation and RR list aggregation (UC-01, UC-02, UC-08, UC-09, UC-12, UC-13, UC-37, UC-46)

- **Work item:** Review the flow from replenishment request to purchase put-away, then fix and change it:
  - **Review fixes:** a second PO for the same RR returns 400 `Yêu cầu bổ sung đã có đơn mua` instead of a duplicate-key 500; `/putaway-tasks/:id/confirm` and `/cancel-remainder` accept purchase tasks only, so a transfer (ITR) put-away task can no longer be cancelled outside its module or crash confirm; cancelling a draft inspection also cancels its GoodsArrival.
  - **PO unit price:** `draftEdit.lines[].unitPurchasePrice` returns the saved price for the edit form (removed for Warehouse Staff). Products carry no price; the Accountant enters it on the PO.
  - **Short closure (user decision, option A):** `POST /api/purchase-orders/:id/close-remainder` by the Accountant in one step, reason required, evidence optional, no Owner approval. The `close-requests`/`close-approvals`/`close-executions` routes are removed (404). `purchase_order:approve_exception` stays in the catalogue, unused by PO commands.
  - **PO cancellation:** `POST /api/purchase-orders/:id/cancel` for DRAFT, or OPEN with no arrival, receipt or short closure. It unsets `replenishmentRequestId` (now optional in the model; the partial unique index still allows one live PO per RR) and keeps the RR link in `sources[]`. The RR timestamp write serializes a concurrent cancel and create. PO detail returns `cancellable`; RR detail lists cancelled POs through `sources`; reconciliation skips cancelled POs.
  - **RR list:** one aggregation (`$lookup` + `$facet`) replaces the `distinct` of every PO ID; rows return live `purchaseOrders` and omit `submissions`. New index `{documentKind, header.warehouseId, createdAt, _id}`.
- **Tool and model:** Claude Code (Claude Fable 5.2 for the review and first fixes; Claude Opus 5.5 afterwards).
- **Prompt summary:** Review the RR → put-away code; fix the defects found; let the Accountant enter the PO price; explain current RR/PO cancellation and short closure; implement the chosen short-closure option and PO cancellation; optimise the RR list; verify in the browser; update this log and the RTM.
- **Result used:** BE code, tests and documentation listed below.
- **Intervention:** Edited.
- **Human changes:** The user chose option A for short closure, made evidence optional, allowed cancelling an issued PO with no linked transaction or document, required that the RR returns to "no PO" while keeping one RR to one PO, and asked for the UI check and this traceability update.
- **Files affected:** `be/src/modules/purchase-orders/{purchase-order.commands,purchase-order.commands.routes,purchase-order.service}.js`, `be/src/modules/po-receiving/{po-receiving.service,purchase-putaway.service,purchase-reconciliation}.js`, `be/src/modules/replenishments/replenishment.service.js`, `be/src/models/{purchase-order,replenishment-request}.model.js`, `be/test/{native-api,replenishment-warnings}.integration.test.js`, `be/git_doc/{MODEL_MAP,change_logs}.md`, `be/git_doc/docs/08_api/{NATIVE_MODEL_RUNTIME,REPLENISHMENT_COVERAGE}.md`, `be/git_doc/docs/03_thiet_ke/DB_Current_2026-11-12_58/{WMSD_Data_Dictionary.md,schema.json}`, `be/git_doc/docs/02_nghiep_vu/de_xuat_quy_trinh_2_{VI,EN}.md`, `be/git_doc/docs/01_bao_cao/WMSD_Report4_Draft.md`, `be/src/models/CHANGELOG.md`, `be/docs/ai-log.md`, `be/docs/rtm.md`.
- **Validation:** With `RUN_NATIVE_API_TESTS=1` on the local replica set 127.0.0.1:27017, the native-api, replenishment-warnings, backend-permissions and hieudt-scope files ran 40 tests: 38 passed, 2 skipped, 0 failed, including new cases for the duplicate PO, transfer put-away writes, arrival cancellation, draft price visibility, PO cancel/re-create/RR list and the one-step HTTP closure. `npm test` ran 142 passed, 99 skipped and 1 failure in `customer-returns.contract.test.js`, which comes from main commit 31529bb and is unrelated. `npm run docs:check` passed. The browser check used a local scratch copy of the demo database (`wmsd_ui_check_261116`); the configured Atlas database was not used. The data dictionary generator was not run because it overwrites other contributors' field notes; the two changes were edited by hand. Not performed: a dedicated test that fires a cancel and a create at the same moment.

### 2026-11-14 — Area-unit (M2) conversion, rounding to whole pieces, and one PO line per RR line (UC-02–UC-05, UC-09, UC-19, UC-20, UC-22)

- **Work item:** Make an area unit (M2) convert itself and round up to whole pieces. Before this change a 600×600 tile (factor 2.777777777778) rejected every M2 quantity, even 0.36 m² (one piece), and the backfill skipped that size (`AREA_FACTOR_NOT_EXACT`):
  - **`uoms.areaMm2`**: new optional, immutable decimal (M2 = `1000000`; null = not an area unit). `POST /api/uoms` accepts it, `PUT` rejects it. The seed M2 carries it.
  - **Shared functions (`shared/utils/conversions.js`)**: `areaFactor` (`areaMm2 / (length × width)`, 12 places, `ROUND_HALF_UP`), `toBaseQuantity` (`ceil(round(enteredQty × factor, 6))` only for an area entered unit on a `wholeBaseUnits` product; carton and other units keep the exact rule) and `syncAreaConversions`.
  - **Auto-generated conversions**: `createProduct` creates the M2 conversion (`Tự tính từ kích thước sản phẩm`) and returns it; `updateProduct` appends a new version when length or width changes, but never overwrites a conversion entered by hand. `currentConversions` is sorted by `uomId`.
  - **Quantities**: `makeItem` and the RR `previewQuantity` use `toBaseQuantity`; the RR options and detail DTOs return `areaMm2`, `wholeBaseUnits`, `enteredUomAreaMm2` and `productWholeBaseUnits`.
  - **Document invariants found while testing**: `document-item.schema.js` rejected any `qtyBase ≠ enteredQty × factor`, so no M2 document could be saved; it now also accepts the whole-piece rounding result. `copyItem` (about 15 downstream copies) divided `qtyBase` by the factor and failed beyond 6 decimals; it now keeps `qtyBase` canonical when the source line is already rounded and stays strict otherwise.
  - **PO**: `draftItems` uses `toBaseQuantity` and keeps the user's `enteredQty`. Each RR line has at most one PO line; a repeated `rrLineId` returns "Gộp lượng của cùng dòng RR". The 13/11 split-line PO rule was removed on the user's decision (lots are split at inspection and receipt). The optional line `note` stays.
  - **Backfill (`migrations/conversions.js`)**: recognises area units by `areaMm2` instead of the hard-coded code list, uses the rounded 12-place factor and the same base-unit rule as `areaFactor`; `--apply` sets `areaMm2 = 1000000` on M2/M² rows.
- **Tool and model:** Claude Code (Claude Sonnet 5.5 and Opus 5.5).
- **Prompt summary:** Implement the approved plan for M2 auto-conversion and rounding up to whole pieces; then, in follow-up requests, handle the PO split of one RR line, compare PO lines in the RR entered unit with a not-exceed (≤) rule, and finally remove PO line splitting altogether.
- **Result used:** BE code, tests and documentation as listed under Files affected. The first PO-split design (checking the group in pieces) was reverted at the user's request.
- **Intervention:** Edited.
- **Human changes:** The user fixed the six design decisions in the plan; chose "not above the approved quantity, measured in the RR entered unit"; then decided that PO lines are not split because lots are split at inspection and receipt, and asked for the PO split code to be reverted. The user also asked that this log and the RTM be updated.
- **Files affected:** `be/src/models/uom.model.js`, `be/src/models/document-item.schema.js`, `be/src/shared/utils/conversions.js`, `be/src/shared/utils/document-items.js`, `be/src/shared/utils/document-copy.js`, `be/src/modules/uoms/uom.routes.js`, `be/src/modules/products/product.service.js`, `be/src/modules/purchase-orders/purchase-order.commands.js`, `be/src/modules/replenishments/{replenishment.commands,replenishment.evaluation,replenishment.service}.js`, `be/src/migrations/conversions.js`, `be/src/seeds/rebuild/data.js`, `be/test/{area-conversion,conversion-backfill,native-api.integration}.test.js`, `be/git_doc/**` (MODEL_MAP, Data Dictionary and `schema.json` of DB_Current_2026-11-12_58, CONVERSIONS, CONVERSION_BACKFILL, NATIVE_MODEL_RUNTIME, review sheet 13, change logs), `be/docs/ai-log.md`, `be/docs/rtm.md`.
- **Validation:** `RUN_NATIVE_API_TESTS=1 npm test` passed 183 tests (0 failed, 50 skipped by environment conditions) on a local MongoDB replica set; `npm run docs:check` passed. Evidence: 100 m² of a 600×600 tile saves `qtyBase` 278, 0.36 m² saves 1, 10.1 m² of a 500×500 tile saves 41, a carton still rejects a fractional result, and an RR line of 100 m² accepts a PO line of 100.08 m² but rejects 100.09 m². `backfill-conversions.mjs --dry-run` was run only on the local databases `wmsd_demo_tile_shop_v9` (13 pending) and `sep491` (14 pending), both with no review reports. Not performed: `--apply` on any database, any run against the Atlas database in `.env`, and browser or end-to-end checks.

### 2026-11-13 — Putaway Task Lookup by Code & Support for Transfer Requirement Sources (UC-45, UC-46)

- **Work item:** Fix putaway task detail query failures and 404 "Không tìm thấy dữ liệu" errors when querying putaway tasks (`GET /api/goods-receipts/purchase/putaway-tasks/:id`) by document number (e.g., `TO-202610-001`) or when tasks originate from internal transfer requirements (`internal_transfer_requirements`):
  - **Document Lookup by _id or documentNo (`purchase-core.js`)**: Updated `findPurchase` helper to detect 24-character hexadecimal strings; query `{ $or: [{ _id: id }, { documentNo: id }] }` for hex candidates or `{ documentNo: id }` otherwise, eliminating Mongoose `CastError: Cast to DocumentIdentity failed` when clients pass document numbers instead of ObjectIds.
  - **Internal Transfer Requirement Support (`purchase-putaway.service.js`)**: In `task(id)`, expanded source document filtering to permit tasks referencing `internal_transfer_requirements` alongside `goods_receipts`. In `getPutaway(id)`, resolved `receiptId` through the linked transfer requirement when the task source references an internal transfer, ensuring both purchase and transfer putaway tasks return complete task and receipt details without 404 errors.
- **Tool and model:** Antigravity AI (Gemini 3.8 Flash High).
- **Prompt summary:** Fix putaway task lookup returning 404 "Không tìm thấy dữ liệu" when opening putaway tasks by ID / document number or transfer-linked tasks; update ai-log and rtm.
- **Result used:** Updated `be/src/modules/po-receiving/purchase-core.js` and `be/src/modules/po-receiving/purchase-putaway.service.js`.
- **Intervention:** Adopted.
- **Human changes:** Directed dual `_id`/`documentNo` resolution and support for transfer requirement putaway tasks.
- **Files affected:** `be/src/modules/po-receiving/purchase-core.js`, `be/src/modules/po-receiving/purchase-putaway.service.js`, `be/docs/ai-log.md`, `be/docs/rtm.md`.
- **Validation:** Full backend test runner: `npm test` passed 126/126 tests (0 failed). Direct Node test script verified successful lookup by ObjectId, document number (`TO-202610-001`), and ITR source reference (`TO-202610-010`).

### 2026-11-12 - Vietnamese units in demo data

- **Work item and prompt:** Remove duplicate English UOMs from seed data and align dependent flows.
- **Tool and intervention:** Codex, adopted. No human edits during verification.
- **Result:** The tile-shop and BF03 seeds use Viên and Thùng. The seed keeps code `M2` with the name Mét vuông. Replenishment options expose `isCarton`, and new default packaging snapshots use Thùng.
- **Validation:** Seed and native API checks passed 44/44. A fresh local replica-set seed contained 702 records and no conversions with a missing UOM. The application DB was inspected read-only.

### 2026-11-12 - Product conversion history with missing units

- **Work item and prompt:** Fix the `_id` error on Product Detail.
- **Tool and intervention:** Codex, adopted. No human edits during verification.
- **Result:** `src/shared/utils/conversions.js` serializes a missing UOM as `null` in history. The API contract and regression assertions in `test/native-api.integration.test.js` record this behavior.
- **Validation:** Native API integration passed 18/18. Read-only HTTP checks on the running backend returned 200 for detail and history across all 18 products.

### 2026-11-12 — Inbound receipts and linked purchase documents

- **Work item:** Implement the approved inbound plan for purchase inspection, custody placement, put-away and five receipt kinds.
- **Tool/model:** Codex AI, GPT-6 family.
- **Prompt summary:** Connect the separated FE pages to native models, add scoped queries and allow edits of OTHER drafts.
- **Result used:** Added unified list and detail APIs for five receipt kinds, paginated custody and put-away lists, eligible source lookup, versioned edits to `OTHER` drafts, and an optional receiving location on purchase inspection lines. The PO receiving summary links inspections, receipts, custody receipts and put-away tasks. See the [GoodsReceipt API contract](../git_doc/docs/08_api/GOODS_RECEIPTS.md).
- **Intervention:** Adopted.
- **Human changes:** User supplied the plan and confirmed implementation on the existing FE checkout.
- **Files affected:** `src/modules/goods-receipts`, `src/modules/po-receiving`, `src/modules/return-workflows`, `src/modules/transfers`, integration tests and `git_doc`.
- **Validation:** The local MongoDB suite passed 180 tests with 32 skips. Focused purchase and receipt integration passed 19/19. The final `OTHER` draft-edit regression passed 1/1. The local browser run posted all five receipt kinds, verified stock movements, and confirmed that purchase custody stock retained supplier ownership. The browser run used simulated evidence storage. See the [BE RTM](rtm.md).

### 2026-11-12 — Auto-partition loose packaging on goods receipt posting & Putaway route schema alignment (UC-37, UC-45)

- **Work item:** Fix goods receipt posting rejection "Nhập quy cách và thể tích thực đo cho phần hàng mở/lẻ" when received quantity is not an exact multiple of carton pieces (`batch.piecesPerCarton`). Update `receiveStock` in `src/shared/utils/stock.js` to automatically partition quantity into whole cartons (`SEALED`) and loose items (`LOOSE`) with proportional `measuredVolumeMm3` calculated from batch carton dimensions. Fix putaway task creation failure "body.lines.0: Unrecognized key: expectedPlacementVersion" on `POST /api/goods-receipts/purchase/:id/putaway-tasks` by adding `expectedPlacementVersion: z.number().int().min(0).optional()` to line schema in `src/modules/po-receiving/po-receiving.routes.js`.
- **Tool and model:** Antigravity AI (Gemini 3.8 Flash High).
- **Prompt summary:** Fix error "Nhập quy cách và thể tích thực đo cho phần hàng mở/lẻ" when confirming purchase goods receipt, and fix "body.lines.0: Unrecognized key: expectedPlacementVersion" when creating putaway task; update ai-log and rtm.
- **Result used:** Updated `src/shared/utils/stock.js` and `src/modules/po-receiving/po-receiving.routes.js`.
- **Intervention:** Adopted.
- **Human changes:** Directed automatic loose carton partitioning calculation and inclusion of `expectedPlacementVersion` in the putaway route Zod schema.
- **Files affected:** `be/src/shared/utils/stock.js`, `be/src/modules/po-receiving/po-receiving.routes.js`, `be/docs/ai-log.md`, `be/docs/rtm.md`.
- **Validation:** Tested via Node.js native test runner: `node --test test/location-movements.test.js` (2/2 passed) and `test/goods-receipt.integration.test.js`.

### 2026-11-11 — Remove PO delivery schedules and track receiving documents (UC-08, UC-10, UC-12, UC-13, UC-117)

- **Work item** — Replace line-level delivery schedules with one expected date for the unreceived PO quantity.
- **Tool and model** — Codex (GPT-6 family).
- **Prompt summary** — Implement the backend plan to remove `deliverySchedule`, let Accountant change `expectedOn` on an open or partially received PO, and show inspection and receipt history.
- **Result used** — Removed the embedded schedule schema and seed field. RR evaluates the unreceived quantity using `header.expectedOn` after deducting posted receipts and cancelled quantity. `POST /api/purchase-orders/:id/expected-on` checks permission, warehouse, status and version, then records the reason and before/after dates in `AuditLog`. `receiving-summary.documents` lists inspections and purchase receipts by date and preserves quantity reporting and price access rules.
- **Intervention** — Adopted.
- **Human changes** — The user supplied the business decision and BE-only plan and requested the AI log and RTM updates.
- **Files affected** — `src/models/purchase-order.model.js`, the removed `purchase-order-delivery-schedule.schema.js`, `src/modules/purchase-orders/purchase-order.commands*.js`, `src/modules/po-receiving/purchase-read.service.js`, `src/modules/replenishments/replenishment.evaluation.js`, `src/seeds/rebuild/data.js`, the [PO API contract](../git_doc/docs/08_api/NATIVE_MODEL_RUNTIME.md#mua-và-nhập), model documentation, tests and [RTM](rtm.md).
- **Validation** — The [native API](../test/native-api.integration.test.js), [RR evaluation](../test/replenishment-evaluation.integration.test.js) and `test/replenishment-guards.integration.test.js` (historical) suites passed 34/34 on local MongoDB `rs0`. With native API and goods receipt integration enabled, `npm test` passed 149 tests with 44 skipped and 0 failures. `npm run docs:check` and `git diff --check` passed. The seed fixture was checked in memory. FE wiring and browser verification are pending. No migration or demo database reseed was needed.

### 2026-11-11 — Draft-only PO editing and removal of supplier confirmation

- **Work item** — Implement the user's backend PO plan. The Accountant agrees terms with the supplier before drafting the PO.
- **Tool and model** — Codex.
- **Result** — Removed both obsolete commands, updated PO schemas and seed, and added regression tests and documentation. The PO schema filters retired paths when serializing older records.
- **Intervention** — Pending human review. The user supplied the business decision and implementation plan.
- **Affected files** — `src/modules/purchase-orders/`, PO models, `src/seeds/rebuild/data.js`, native PO and replenishment evaluation tests, and current purchase documentation in `git_doc/`.
- **Validation** — `npm test` with native and goods receipt integration enabled passed 141 tests with 32 skipped. Seeded and verified the local demo database. FE is scheduled for a separate pass.

### 2026-11-11 — Purchase Order Warehouse Population, Draft Edit Line Sourcing, and Replenishment Approval Line Mapping (UC-06, UC-07, UC-08)

- **Work item:** Enrich purchase order queries in `src/modules/purchase-orders/purchase-order.service.js`: populate `Warehouse` (`_id`, `code`, `name`) by `header.warehouseId` for `getPurchaseOrder` and batch-populate warehouses for `listPurchaseOrders` so receiving warehouse information is not blank; construct `draftEdit` for draft purchase orders (`po.workflowStatus === 'DRAFT'`) by resolving `ReplenishmentRequest` and `ApprovalHistory` to supply `rrLineId`, `approvalId`, and entered quantities for draft PO editing. In `src/modules/replenishments/replenishment.service.js`, add `lines` mapping (`lineId`, `approvedQtyBase`, `outcome`, `reason`) to `mappedApprovals` in `getReplenishment` to match client expectations and provide seamless approval line traceability.
- **Tool/model:** Antigravity AI (Gemini 3.8 Flash High).
- **Prompt summary:** Fix "Cannot read properties of undefined (reading 'slice')" after approving replenishment request; fix missing edit / open order buttons and blank receiving warehouse on purchase order detail page; update ai-log and rtm.
- **Result used:** Updated `be/src/modules/purchase-orders/purchase-order.service.js` with `Warehouse` and `ReplenishmentRequest` population and `draftEdit` synthesis; updated `be/src/modules/replenishments/replenishment.service.js` with structured approval `lines`.
- **Intervention:** Edited.
- **Human changes:** Directed population of receiving warehouse and `draftEdit` structure for PO endpoints and structured approval lines for replenishment endpoints.
- **Files affected:** `be/src/modules/purchase-orders/purchase-order.service.js`, `be/src/modules/replenishments/replenishment.service.js`, `be/docs/rtm.md`, `be/docs/ai-log.md`.
- **Validation:** Ran backend test suites (`node --test be/test/consolidation.test.js`, `node --test be/test/native-api.integration.test.js`), 0 failures.

### 2026-11-11 — Population of Warehouse, User, Product SKU, and Linked Source Documents in Replenishment APIs (UC-01, UC-02)

- **Work item:** Enrich replenishment query APIs (`getReplenishment` and `listReplenishments` in `src/modules/replenishments/replenishment.service.js`) with complete relational context: populate `Warehouse` (`_id`, `code`, `name`) by `header.warehouseId`; populate `User` (`_id`, `fullName`) for `createdBy`, `header.submittedBy`, `approvals.requestedBy`, and `approvals.decidedBy`; populate `Product` (`_id`, `sku`, `name`, `isActive`, `imageUrls`) for all lines so `productSkuSnapshot` and product thumbnail are returned; and populate source documents (`SalesOrder`, `Stocktake`) for `details.source.documentId` so `documentNo`, `workflowStatus`, and `version` are attached to source references instead of returning raw ObjectIds.
- **Tool/model:** Antigravity AI (Gemini 3.8 Flash High).
- **Prompt summary:** Fix warehouse showing mongodb ID; fix creator showing system; fix product SKU showing N/A and source document snapshot displaying raw ID in replenishment detail; update ai-log and rtm.
- **Result used:** Updated `src/modules/replenishments/replenishment.service.js` with batch `$in` population for warehouses, users, products, sales orders, and stocktakes.
- **Intervention:** Edited.
- **Human changes:** Directed population of warehouse and user full names, product SKU and image URLs, and source document numbers across detail and list endpoints.
- **Files affected:** `be/src/modules/replenishments/replenishment.service.js`, `be/docs/rtm.md`, `be/docs/ai-log.md`.
- **Validation:** Ran full backend test suite (`node --test test/*.test.js`), 103/103 tests passed.

### 2026-11-10 — Product imageUrls projection for replenishment request options (UC-03)

- **Work item:** Add `imageUrls` to the Product query projection in `getReplenishmentOptions` (`src/modules/replenishments/replenishment.commands.js`) to support product thumbnail display in the frontend replenishment creation UI.
- **Tool/model:** Antigravity AI (Gemini 3.8 Flash High).
- **Prompt summary:** Redesign replenishment creation UI to display product images in search auto-suggest and product table.
- **Result used:** Included `imageUrls` in `Product.find({ isActive: true }).select('_id sku name baseUnit lengthMm widthMm imageUrls').lean()`.
- **Intervention:** Adopted.
- **Human changes:** Directed by user requirement for product image display in the replenishment create screen.
- **Files affected:** `be/src/modules/replenishments/replenishment.commands.js`, `be/docs/ai-log.md`.
- **Validation:** Ran backend test suite (`node --test test/*.test.js`), 103/103 tests passed.

### 2026-11-10 — Optional line notes in replenishment request APIs (UC-03–UC-05)

- **Work item:** Remove the mandatory per-line reason from the BE replenishment request workflow.
- **Tool/model:** Codex (GPT-6 family).
- **Prompt summary:** Remove required reason for each product line when creating a replenishment request.
- **Result used:** The API accepts omitted notes and validates supplied notes after trimming. Updating the same line without the field preserves its saved note. Submission snapshots accept missing notes and retain supplied ones. No migration is needed.
- **Intervention:** Adopted.
- **Human changes:** The user chose the BE-only scope, supplied the implementation plan, and requested the AI log and RTM update.
- **Files affected:** Replenishment validation and commands in `src/modules/replenishments/`, line and snapshot schemas in `src/models/`, `test/replenishment-guards.integration.test.js` (historical), [API contract](../git_doc/docs/08_api/REPLENISHMENT_COVERAGE.md), the VI/EN process and model documentation.
- **Validation:** The RR guards and evaluation integration suites passed 14/14 on a local MongoDB replica set with `RUN_NATIVE_API_TESTS=1`. `npm run docs:check` passed. The FE form still requires a note on each line.

### 2026-11-10 — Packaging Conversion Version Backend Handling & Optional Verification Reference (UC-22)

- **Work item:** Make `verificationReference` optional with intelligent auto-default fallback in `configureConversion`, update Zod validation schema, and analyze dual conversion storage architecture (`product_batches` vs `conversions`).
- **Tool/model:** Antigravity AI (Gemini 3.8 Flash High).
- **Prompt summary:** Analyze how backend handles conversions across product-batch and conversion tables (/plan); make verification reference optional conforming to ERP industry standards; add dedicated unit and integration tests.
- **Result used:** Updated `createConversionSchema` in `be/src/modules/products/product.validation.js` to accept nullish/empty strings, updated `configureConversion` in `be/src/shared/utils/conversions.js` to fallback to smart defaults (`"Cập nhật quy cách thủ công"` / `"Khai báo khi tạo sản phẩm"`), updated `native-api.integration.test.js`, and added `be/test/product-conversion-validation.test.js`.
- **Intervention:** Edited.
- **Human changes:** User selected Option A (optional reference with auto-default per ERP standards), requested backend-first implementation, and reviewed test code assertions.
- **Files affected:** `be/src/modules/products/product.validation.js`, `be/src/shared/utils/conversions.js`, `be/test/product-conversion-validation.test.js`, `be/test/native-api.integration.test.js`, `be/docs/rtm.md`, `be/docs/ai-log.md`.
- **Validation:** `node --test be/test/product-conversion-validation.test.js` passed 7/7 tests; `npm test --prefix be` passed 103/103 tests (0 failed).

### 2026-11-09 — Optional verification reference in conversion APIs (UC-19, UC-22)

- **Work item:** Review and implement the requested backend plan for optional `verificationReference`.
- **Tool/model:** Codex (GPT-6 family).
- **Prompt summary:** Evaluate the proposed API change, apply the defaults for initial, updated, and lot-scoped conversions, and verify persistence.
- **Result used:** The create-product API and the create-conversion API accept omitted, null, and blank references. The service stores the trimmed custom value or chooses the default for the lot, existing product/UOM scope, or first product/UOM version. The Mongoose field remains required. Updated the API contract and added HTTP and database assertions.
- **Intervention:** Adopted.
- **Human changes:** The user chose the optional field and specified the three default values. The user requested this traceability update on 2026-11-10.
- **Files affected:** `src/modules/products/product.validation.js`, `src/shared/utils/conversions.js`, `test/native-api.integration.test.js`, `git_doc/docs/08_api/CONVERSIONS.md`, `git_doc/change_logs.md`, `docs/ai-log.md`, and `docs/rtm.md`.
- **Validation on 2026-11-09:** Native API integration suite passed 13/13 with `RUN_NATIVE_API_TESTS=1` on the local MongoDB replica set. The full BE suite passed 131 tests with 32 skipped and 0 failures with `RUN_NATIVE_API_TESTS=1` and `RUN_GOODS_RECEIPT_TESTS=1`. `npm run docs:check --prefix be` and `git diff --check` passed. Evidence covers the backend.
- **Recheck on 2026-11-10:** With both integration flags enabled, the full BE suite passed 138 tests, including the 7 conversion validation tests, with 32 skipped and 0 failures.

### 2026-11-09 — Governance documents and BE coverage gate

- **Work item:** Finalize the approved WMSD governance-document rules and add changed-line coverage CI.
- **Tool/model:** Codex AI (GPT-6 family; exact variant not surfaced).
- **Prompt summary:** Create paired governance documents, then apply the decisions made with the user; require 80% coverage on changed application-source lines using LCOV and diff-cover.
- **Result used:** Updated the BE governance documents and BE CI/package setup for `c8` LCOV and the PR coverage gate.
- **Intervention:** Edited.
- **Human changes:** The user chose the disclosure, data-handling, DoD, repository, RTM, quality-gate, test, and threat-model rules, including the 80% changed-line target.
- **Files affected:** `be/docs/*.md` (excluding the deferred release checklist), `be/package.json`, `be/package-lock.json`, `be/.github/workflows/ci.yml`, `be/.gitignore`.
- **Validation:** `npm run test:coverage` passed 96 tests; 62 database/service integration tests were skipped by their environment conditions. LCOV was generated. The local diff-cover command was not run because Python is not installed on this workstation.
