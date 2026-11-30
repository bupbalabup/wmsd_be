import test from 'node:test';
import assert from "node:assert/strict";
import mongoose from "mongoose";
import * as m from "../src/models/runtime.js";
import * as stock from "../src/modules/warehouse-stock/service.js";
import * as transfers from "../src/modules/transfers/transfer.service.js";
import * as differences from "../src/modules/transfers/transfer-differences.js";
import { getTransfer } from "../src/modules/transfers/transfer.service.js";
import { listIssues } from "../src/modules/goods-issues/goods-issue.service.js";
import { freeQuantity } from "../src/shared/utils/stock.js";
import { openTestDatabase, createActors } from './helpers/integration-db.js';

test("WarehouseTransfer workflow", { skip: process.env.RUN_HIEUDT_SCOPE_TESTS !== '1' }, async t => {
  await openTestDatabase(t, 27018, 'hieudt-test');

  const size = { lengthMm: '10000', widthMm: '10000', clearHeightMm: '3000' };
  const [wa, wb] = await m.Warehouse.create([{ code: 'A', name: 'Kho A', ...size }, { code: 'B', name: 'Kho B', ...size }]);
  const [owner, a, b, sales] = await createActors([
    { username: 'owner', role: 'OWNER', warehouse: wa },
    { username: 'source', role: 'WAREHOUSE', warehouse: wa },
    { username: 'destination', role: 'WAREHOUSE', warehouse: wb },
    { username: 'sales', role: 'SALES', warehouse: wa },
  ]);
  const location = (warehouse, code, locationType) => m.WarehouseLocation.create({
    warehouseId: warehouse._id, code, name: code, locationType, isPickable: locationType === 'STORAGE',
    usableLengthMm: '5000', usableWidthMm: '5000',
  });
  const source = await location(wa, 'SRC', 'STORAGE');
  const stage = await location(wa, 'STAGE', 'STAGING');
  const receiving = await location(wb, 'IN', 'RECEIVING');
  const storage = await location(wb, 'STORE', 'STORAGE');
  const quarantine = await location(wb, 'Q', 'QUARANTINE');
  await m.Uom.create({ code: 'PIECE', name: 'Viên' });
  const category = await m.Category.create({ code: 'TEST', name: 'Test' });
  const product = await m.Product.create({
    sku: 'TILE', name: 'Gạch thử', manufacturerCode: 'TEST', categoryId: category._id, color: 'White',
    baseUnit: 'PIECE', wholeBaseUnits: true, lengthMm: '600', widthMm: '600', heightMm: '10',
  });
  const batch = await m.ProductBatch.create({
    productId: product._id, manufacturerLot: 'LOT', identificationStatus: 'VERIFIED', piecesPerCarton: 4,
    cartonLengthMm: '620', cartonWidthMm: '620', cartonHeightMm: '50',
  });
  const point = await m.StockHoldingPoint.create({ type: 'LOCATION', locationId: source._id });
  const balance = await m.InventoryBalance.create({
    holdingPointId: point._id, batchId: batch._id, qualityStatus: 'GOOD', ownerType: 'STORE', quantityBase: '40', version: 0,
    packagingPortions: [{ packagingState: 'SEALED', sealedPackCount: 10, quantityBase: '40', createdBy: a._id,
      packagingSnapshot: { packageUnit: 'BOX', baseUnitsPerPackage: '4', outerLengthMm: '620', outerWidthMm: '620', outerHeightMm: '50' } }],
  });

  const key = () => new mongoose.Types.ObjectId().toString();

  const page = { page: 1, limit: 20 };

  await t.test(
    "transfer source locations persist and cap both the request and each dispatch",
    async () => {
      const second = await m.WarehouseLocation.create({
        warehouseId: wa._id,
        code: "SRC-2",
        name: "Ô thứ hai",
        locationType: "STORAGE",
        isPickable: true,
      });
      const point = await m.StockHoldingPoint.create({
        type: "LOCATION",
        locationId: second._id,
      });
      const secondBalance = await m.InventoryBalance.create({
        holdingPointId: point._id,
        batchId: batch._id,
        qualityStatus: "GOOD",
        ownerType: "STORE",
        quantityBase: "10",
        version: 0,
      });
      const allocations = [
        { sourceBalanceId: String(balance._id), qtyBase: "3" },
        { sourceBalanceId: String(secondBalance._id), qtyBase: "5" },
      ];
      const body = (enteredQty, sourceLocations) => ({
        idempotencyKey: key(),
        sourceWarehouseId: String(wa._id),
        destinationWarehouseId: String(wb._id),
        reason: "Cần hàng",
        lines: [
          {
            productId: String(product._id),
            lotId: String(batch._id),
            enteredUnit: "PIECE",
            enteredQty,
            sourceLocations,
          },
        ],
      });

      await assert.rejects(
        transfers.createRequest(a, body("7", allocations)),
        /Tổng số lượng các ô/,
      );
      await assert.rejects(
        transfers.createRequest(
          a,
          body("45", [
            { ...allocations[0], qtyBase: "40.5" },
            { ...allocations[1], qtyBase: "4.5" },
          ]),
        ),
        /yêu cầu số lượng nguyên/,
      );
      await assert.rejects(
        transfers.createRequest(
          a,
          body("46", [{ ...allocations[0], qtyBase: "41" }, allocations[1]]),
        ),
        /Vị trí SRC chỉ còn 40/,
      );
      const lock = await m.StocktakeLocationLock.create({
        stocktakeId: new mongoose.Types.ObjectId(),
        locationId: second._id,
        scopeVersion: 1,
        lockedAt: new Date(),
        lockedBy: a._id,
        status: "LOCKED",
      });
      await assert.rejects(
        transfers.createRequest(a, body("8", allocations)),
        /Vị trí SRC-2 đang khóa kiểm kê/,
      );
      await m.StocktakeLocationLock.deleteOne({ _id: lock._id });

      const request = await transfers.createRequest(a, body("8", allocations));
      const detail = await getTransfer(a, request.id);
      assert.deepEqual(
        detail.items[0].sourceLocations.map(({ locationCode, qtyBase }) => ({
          locationCode,
          qtyBase,
        })),
        [
          { locationCode: "SRC", qtyBase: "3" },
          { locationCode: "SRC-2", qtyBase: "5" },
        ],
      );
      const revised = [
        { ...allocations[0], qtyBase: "2" },
        { ...allocations[1], qtyBase: "6" },
      ];
      await transfers.updateRequest(a, request.id, {
        ...body("8", revised),
        expectedVersion: detail.version,
      });
      const updated = await getTransfer(a, request.id);
      assert.equal(updated.items[0]._id, detail.items[0]._id);
      assert.deepEqual(
        updated.items[0].sourceLocations.map((location) => location.qtyBase),
        ["2", "6"],
      );
      assert.equal(
        (
          await freeQuantity(await m.InventoryBalance.findById(balance._id))
        ).toFixed(),
        "40",
      );

      await transfers.reviewRequest(owner, request.id, {
        idempotencyKey: key(),
        expectedVersion: updated.version,
        decision: "APPROVE",
        reason: "Đủ căn cứ",
      });
      const dispatch = (version, qtyBase) => ({
        idempotencyKey: key(),
        expectedVersion: version,
        lines: [
          {
            requestLineId: detail.items[0]._id,
            sourceBalanceId: String(balance._id),
            stagingLocationId: String(stage._id),
            qtyBase,
          },
        ],
      });
      let approved = await getTransfer(a, request.id);
      await assert.rejects(
        transfers.createDispatch(a, request.id, dispatch(approved.version, "9")),
        /Tổng các đợt vượt lượng duyệt/,
      );
      // 30/11/2026: a bin may give more than planned (SRC planned 2, takes 3) while the total stays within approval.
      const first = await transfers.createDispatch(
        a,
        request.id,
        dispatch(approved.version, "3"),
      );
      // 30/11/2026: the draft dispatch is listed under "Phiếu xuất kho" so it can be opened and cancelled from there.
      const issues = await listIssues(a, { page: 1, limit: 20, issueKind: "TRANSFER" });
      const listed = issues.items.find((row) => row.id === first.id);
      assert.equal(listed?.header.issueKind, "TRANSFER");
      assert.equal(listed?.workflowStatus, "DRAFT");
      assert.equal(listed?.transferRequest.id, request.id);
      assert.equal((await listIssues(sales, { page: 1, limit: 20 })).items.some((row) => row.id === first.id), false);
      // The dispatch detail carries lot code, carton size, source bin and the parent request number (30/11/2026).
      const dispatchDetail = await transfers.getDispatch(a, first.id);
      assert.deepEqual(
        { lot: dispatchDetail.items[0].lotLabel, carton: dispatchDetail.items[0].piecesPerCarton, bin: dispatchDetail.items[0].sourceLocationCode },
        { lot: "LOT", carton: "4", bin: "SRC" },
      );
      assert.equal(dispatchDetail.transferRequest.id, request.id);
      approved = await getTransfer(a, request.id);
      await assert.rejects(
        transfers.createDispatch(a, request.id, dispatch(approved.version, "6")),
        /Tổng các đợt vượt lượng duyệt/,
      );
      // 30/11/2026: a draft dispatch's quantities can be edited; the approval cap, creator rule and reservations still apply.
      const lineId = String(dispatchDetail.items[0]._id);
      const edit = (expectedVersion, qtyBase, actor = a) => transfers.updateDraftDispatch(actor, first.id, {
        idempotencyKey: key(), expectedVersion, lines: [{ lineId, qtyBase }],
      });
      await assert.rejects(edit(1, "9"), /vượt lượng được duyệt/);
      await assert.rejects(edit(1, "0"), /ít nhất một dòng lớn hơn 0/);
      await assert.rejects(edit(1, "2", owner), /không có quyền|Chỉ người lập/);
      const freeBefore = await freeQuantity(await m.InventoryBalance.findById(balance._id));
      const edited = await edit(1, "2");
      assert.equal(edited.version, 2);
      const afterEdit = await m.TransferDispatch.findById(first.id).lean();
      assert.equal(String(afterEdit.items[0].qtyBase), "2");
      assert.equal((await freeQuantity(await m.InventoryBalance.findById(balance._id))).toFixed(), freeBefore.plus(1).toFixed());
      await transfers.cancelDraftDispatch(a, first.id, {
        idempotencyKey: key(),
        expectedVersion: 2,
        reason: "Gom lại một đợt",
      });
      approved = await getTransfer(a, request.id);
      const replacement = dispatch(approved.version, "2");
      replacement.lines.push({
        ...replacement.lines[0],
        sourceBalanceId: String(secondBalance._id),
        qtyBase: "6",
      });
      const saved = await transfers.createDispatch(a, request.id, replacement);
      // Editing a draft whose pick task is open moves the task lines and reservations with it; a 0 line leaves all three.
      const pickTask = await transfers.createRequirement(a, saved.id, { idempotencyKey: key(), expectedVersion: 1 });
      const savedDoc = await m.TransferDispatch.findById(saved.id).lean();
      const [firstLine, secondLine] = savedDoc.items.map((item) => String(item._id));
      // A draft only holds stock: re-saving the same amounts must not count its own pick task against free stock.
      const kept = await transfers.updateDraftDispatch(a, saved.id, {
        idempotencyKey: key(), expectedVersion: savedDoc.version,
        lines: savedDoc.items.map((item) => ({ lineId: String(item._id), qtyBase: String(item.qtyBase) })),
      });
      const resized = await transfers.updateDraftDispatch(a, saved.id, {
        idempotencyKey: key(), expectedVersion: kept.version,
        lines: [{ lineId: firstLine, qtyBase: "0" }, { lineId: secondLine, qtyBase: "4" }],
      });
      const taskAfter = await m.TransferOrder.findById(pickTask.id).lean();
      assert.deepEqual(taskAfter.items.map((item) => String(item.qtyBase)), ["4"]);
      assert.deepEqual((await m.TransferDispatch.findById(saved.id).lean()).items.map((item) => String(item.qtyBase)), ["4"]);
      const held = await m.StockReservation.find({ "executionRef.documentId": pickTask.id }).lean();
      assert.equal(held.reduce((sum, row) => sum + Number(String(row.reservedQty)) - Number(String(row.releasedQty ?? "0")), 0), 4);
      await transfers.cancelDraftDispatch(a, saved.id, {
        idempotencyKey: key(),
        expectedVersion: resized.version,
        reason: "Kết thúc kiểm tra",
      });

      const forty = await transfers.createRequest(
        a,
        body("160", [{ ...allocations[0], qtyBase: "40" }]),
      );
      const fortyDetail = await getTransfer(a, forty.id);
      assert.equal(fortyDetail.items[0].qtyBase, "160");
      assert.equal(fortyDetail.items[0].sourceLocations[0].qtyBase, "40");

      const partial = await transfers.createRequest(a, body("12", revised));
      const partialDetail = await getTransfer(a, partial.id);
      assert.equal(partialDetail.items[0].qtyBase, "12");
      assert.deepEqual(
        partialDetail.items[0].sourceLocations.map(
          (location) => location.qtyBase,
        ),
        ["2", "6"],
      );
      await transfers.reviewRequest(owner, partial.id, {
        idempotencyKey: key(),
        expectedVersion: partialDetail.version,
        decision: "APPROVE",
        reason: "Chấp nhận phần chưa phân bổ",
      });
      const partialApproved = await getTransfer(a, partial.id);
      const extra = dispatch(partialApproved.version, "13");
      extra.lines[0].requestLineId = partialApproved.items[0]._id;
      await assert.rejects(
        transfers.createDispatch(a, partial.id, extra),
        /Tổng các đợt vượt lượng duyệt/,
      );
      extra.idempotencyKey = key();
      extra.lines[0].qtyBase = "6";
      extra.lines.push({
        ...extra.lines[0],
        sourceBalanceId: String(secondBalance._id),
      });
      const partialDispatch = await transfers.createDispatch(
        a,
        partial.id,
        extra,
      );
      await transfers.cancelDraftDispatch(a, partialDispatch.id, {
        idempotencyKey: key(),
        expectedVersion: 1,
        reason: "Kết thúc kiểm tra",
      });
    },
  );

  await t.test(
    "UC53–56/120 dispatch reserves once, partial mixed receipt and linked difference resolution preserve stock",
    async () => {
      const request = await transfers.createRequest(a, {
        idempotencyKey: key(),
        sourceWarehouseId: String(wa._id),
        destinationWarehouseId: String(wb._id),
        reason: "Cần hàng",
        lines: [
          {
            productId: String(product._id),
            enteredUnit: "PIECE",
            enteredQty: "8",
          },
        ],
      });
      await assert.rejects(
        transfers.reviewRequest(a, request.id, {
          idempotencyKey: key(),
          expectedVersion: 1,
          decision: "APPROVE",
          reason: "self",
        }),
      );
      await transfers.reviewRequest(owner, request.id, {
        idempotencyKey: key(),
        expectedVersion: 1,
        decision: "REVISE",
        reason: "Bổ sung lý do",
      });
      let req = await m.WarehouseTransferRequest.findById(request.id);
      await transfers.updateRequest(a, request.id, {
        idempotencyKey: key(),
        expectedVersion: req.version,
        sourceWarehouseId: String(wa._id),
        destinationWarehouseId: String(wb._id),
        reason: "Đã bổ sung",
        lines: [
          {
            productId: String(product._id),
            enteredUnit: "PIECE",
            enteredQty: "8",
          },
        ],
      });
      req = await m.WarehouseTransferRequest.findById(request.id);
      await transfers.reviewRequest(owner, request.id, {
        idempotencyKey: key(),
        expectedVersion: req.version,
        decision: "APPROVE",
        reason: "Đủ căn cứ",
      });
      req = await m.WarehouseTransferRequest.findById(request.id);
      const dispatchBody = {
        idempotencyKey: key(),
        expectedVersion: req.version,
        lines: [
          {
            requestLineId: String(req.items[0]._id),
            sourceBalanceId: String(balance._id),
            stagingLocationId: String(stage._id),
            qtyBase: "8",
          },
        ],
      };
      const dispatch = await transfers.createDispatch(
        a,
        request.id,
        dispatchBody,
      );
      assert.equal(
        (await transfers.createDispatch(a, request.id, dispatchBody)).replayed,
        true,
      );
      assert.equal(
        (
          await freeQuantity(await m.InventoryBalance.findById(balance._id))
        ).toFixed(),
        "32",
      );
      await transfers.cancelDraftDispatch(a, dispatch.id, {
        idempotencyKey: key(),
        expectedVersion: 1,
        reason: "Đổi phiếu nháp",
      });
      assert.equal(
        (
          await freeQuantity(await m.InventoryBalance.findById(balance._id))
        ).toFixed(),
        "40",
      );
      req = await m.WarehouseTransferRequest.findById(request.id);
      const replacement = await transfers.createDispatch(a, request.id, {
        ...dispatchBody,
        idempotencyKey: key(),
        expectedVersion: req.version,
      });
      dispatch.id = replacement.id;
      const task = await transfers.createRequirement(a, dispatch.id, {
        idempotencyKey: key(),
        expectedVersion: 1,
      });
      await transfers.confirmTask(a, task.id, {
        idempotencyKey: key(),
        expectedVersion: 1,
        recipientName: "Người nhận thực tế",
      });
      // 30/11/2026: after the handover the list marks the approved request as in transit ("Đang vận chuyển").
      const listedTransit = async () => (await transfers.listTransfers(a, { page: 1, limit: 50 })).items.find((row) => row.id === String(request.id))?.inTransit;
      assert.equal(await listedTransit(), true);
      let sent = await m.TransferDispatch.findById(dispatch.id);
      const report = await differences.proposeDifference(b, dispatch.id, {
        idempotencyKey: key(),
        expectedVersion: sent.version,
        reason: "Chưa nhận được hàng",
        lines: [{ dispatchLineId: String(sent.items[0]._id), qtyBase: "8" }],
      });
      sent = await m.TransferDispatch.findById(dispatch.id);
      await assert.rejects(
        transfers.receiveTransfer(a, dispatch.id, {
          idempotencyKey: key(),
          expectedVersion: sent.version,
          lines: [
            {
              dispatchLineId: String(sent.items[0]._id),
              locationId: String(receiving._id),
              qtyBase: "8",
              qualityCode: "GOOD",
            },
          ],
        }),
      );
      const received = await transfers.receiveTransfer(b, dispatch.id, {
        idempotencyKey: key(),
        expectedVersion: sent.version,
        lines: [
          {
            dispatchLineId: String(sent.items[0]._id),
            locationId: String(receiving._id),
            qtyBase: "4",
            qualityCode: "GOOD",
          },
          {
            dispatchLineId: String(sent.items[0]._id),
            locationId: String(quarantine._id),
            qtyBase: "4",
            qualityCode: "DAMAGED",
            damageReason: "Vỡ khi vận chuyển",
          },
        ],
      });
      await differences.reviewDifference(owner, report.id, {
        idempotencyKey: key(),
        expectedVersion: 1,
        decision: "APPROVE",
        reason: "Đã nhận đủ theo phiếu liên kết",
        receiptId: received.id,
      });
      const receipt = await m.TransferReceipt.findById(received.id);
      assert.equal(await listedTransit(), false);
      // 30/11/2026: once received the list marks the approved request as "Đã nhập kho".
      assert.equal((await transfers.listTransfers(a, { page: 1, limit: 50 })).items.find((row) => row.id === String(request.id))?.received, true);
      const good = receipt.items.find((i) => i.details.qualityCode === "GOOD");
      const putaway = await transfers.createRequirement(b, received.id, {
        idempotencyKey: key(),
        expectedVersion: receipt.version,
      });
      // 30/11/2026: the good line is split across two storage bins; the parts must add up to the received line.
      const storageTwo = await m.WarehouseLocation.create({ warehouseId: wb._id, code: 'STORE-2', name: 'STORE-2', locationType: 'STORAGE', isPickable: true, usableLengthMm: '5000', usableWidthMm: '5000' });
      await assert.rejects(transfers.confirmTask(b, putaway.id, {
        idempotencyKey: key(), expectedVersion: putaway.version,
        destinations: [
          { receiptLineId: String(good._id), locationId: String(storage._id), qtyBase: "3" },
          { receiptLineId: String(good._id), locationId: String(storageTwo._id), qtyBase: "2" },
        ],
      }), /tổng số lượng cất/);
      // The 4 good pieces are one sealed carton (4 per carton): a 3 + 1 split would open it, which putaway never does.
      await assert.rejects(transfers.confirmTask(b, putaway.id, {
        idempotencyKey: key(), expectedVersion: putaway.version,
        destinations: [
          { receiptLineId: String(good._id), locationId: String(storage._id), qtyBase: "3" },
          { receiptLineId: String(good._id), locationId: String(storageTwo._id), qtyBase: "1" },
        ],
      }), /mở thùng/);
      await transfers.confirmTask(b, putaway.id, {
        idempotencyKey: key(),
        expectedVersion: putaway.version,
        destinations: [
          { receiptLineId: String(good._id), locationId: String(storage._id), qtyBase: "4" },
        ],
      });
      const placed = (await transfers.getPutawayTask(b, putaway.id)).lines[0].placements;
      assert.deepEqual(placed.map((row) => [row.locationLabel, row.qtyBase]), [["STORE", "4"]]);
      await assert.rejects(
        differences.reviewDifference(b, report.id, {
          idempotencyKey: key(),
          expectedVersion: 1,
          decision: "APPROVE",
          reason: "self",
          receiptId: received.id,
        }),
      );
      const detail = await getTransfer(b, request.id);
      assert.equal(detail.workflowStatus, "COMPLETED");
      assert.equal(detail.lineProgress[0].receivedGoodQtyBase, "4");
      assert.equal(detail.lineProgress[0].receivedDamagedQtyBase, "4");
      assert.equal(detail.lineProgress[0].transitQtyBase, "0");
      assert.equal(detail.progress[0].lines[0].remainingQtyBase, "0");
      assert.equal(detail.differences[0].workflowStatus, "RESOLVED");
      const logs = await stock.movements(b, page);
      assert.ok(logs.total > 0);
      const event = await stock.movements(b, page, logs.items[0].id);
      assert.ok(event.to || event.from);
      const hidden = (await stock.movements(a, page)).items.find(
        (e) => !e.from && e.to,
      );
      if (hidden) assert.equal(hidden.from, null);
      const inventory = await stock.inventory(b, page);
      assert.equal(
        inventory.items.find((r) => r.quality === "DAMAGED").availableQtyBase,
        "0",
      );
    },
  );
  // 30/11/2026 (user decision): one lot picked from two bins meets at the staging area as one line. After the handover the dispatch,
  // the handover, the in-transit stock and the draft receipt each carry one line; the pick TO keeps both bins.
  await t.test("UC54 dispatch lines of one lot from two bins are merged at the handover", async () => {
    const sealed = { packagingState: 'SEALED', sealedPackCount: 1, quantityBase: '4', createdBy: a._id,
      packagingSnapshot: { packageUnit: 'BOX', baseUnitsPerPackage: '4', outerLengthMm: '620', outerWidthMm: '620', outerHeightMm: '50' } };
    const bin = async (code) => {
      const location = await m.WarehouseLocation.create({ warehouseId: wa._id, code, name: code, locationType: 'STORAGE', isPickable: true, usableLengthMm: '5000', usableWidthMm: '5000' });
      const holding = await m.StockHoldingPoint.create({ type: 'LOCATION', locationId: location._id });
      return m.InventoryBalance.create({ holdingPointId: holding._id, batchId: batch._id, qualityStatus: 'GOOD', ownerType: 'STORE', quantityBase: '4', version: 0, packagingPortions: [sealed] });
    };
    const [left, right] = [await bin('MERGE-1'), await bin('MERGE-2')];
    const request = await transfers.createRequest(a, { idempotencyKey: key(), sourceWarehouseId: String(wa._id), destinationWarehouseId: String(wb._id),
      reason: "Gộp dòng", lines: [{ productId: String(product._id), enteredUnit: "PIECE", enteredQty: "8" }] });
    await transfers.reviewRequest(owner, request.id, { idempotencyKey: key(), expectedVersion: 1, decision: "APPROVE", reason: "Đủ căn cứ" });
    const req = await m.WarehouseTransferRequest.findById(request.id);
    const line = (balanceId) => ({ requestLineId: String(req.items[0]._id), sourceBalanceId: String(balanceId), stagingLocationId: String(stage._id), qtyBase: "4" });
    const created = await transfers.createDispatch(a, request.id, { idempotencyKey: key(), expectedVersion: req.version, lines: [line(left._id), line(right._id)] });
    assert.equal((await m.TransferDispatch.findById(created.id).lean()).items.length, 2);
    const task = await transfers.createRequirement(a, created.id, { idempotencyKey: key(), expectedVersion: 1 });
    await transfers.confirmTask(a, task.id, { idempotencyKey: key(), expectedVersion: 1, recipientName: "Người nhận" });
    const posted = await m.TransferDispatch.findById(created.id).lean();
    assert.equal(posted.workflowStatus, "POSTED");
    assert.deepEqual(posted.items.map((item) => String(item.qtyBase)), ["8"]);
    assert.deepEqual(posted.handovers.at(-1).items.map((item) => String(item.qtyBase)), ["8"]);
    const mergedLineId = String(posted.items[0]._id);
    const transit = await m.StockHoldingPoint.find({ type: "IN_TRANSIT", dispatchLineId: posted.items[0]._id }).lean();
    assert.equal(transit.length, 1);
    assert.equal(String((await m.InventoryBalance.findOne({ holdingPointId: transit[0]._id })).quantityBase), "8");
    const draftReceipt = await m.TransferReceipt.findOne({ "header.dispatchId": posted._id, workflowStatus: "DRAFT" }).lean();
    assert.deepEqual(draftReceipt.items.map((item) => [String(item.details.dispatchLineId), String(item.qtyBase)]), [[mergedLineId, "8"]]);
    const pickLines = (await m.TransferOrder.findById(task.id).lean()).items;
    assert.equal(pickLines.length, 2);
    assert.ok(pickLines.every((row) => row.sources.some((link) => String(link.itemId) === mergedLineId)));
    assert.equal((await transfers.getDispatch(a, created.id)).items[0].sourceLocationCode, "MERGE-1, MERGE-2");
    // The merged line is received as one line.
    const received = await transfers.receiveTransfer(b, created.id, { idempotencyKey: key(), expectedVersion: posted.version,
      lines: [{ dispatchLineId: mergedLineId, locationId: String(receiving._id), qtyBase: "8", qualityCode: "GOOD" }] });
    assert.deepEqual((await m.TransferReceipt.findById(received.id).lean()).items.map((item) => String(item.qtyBase)), ["8"]);
  });
});
