# Hướng dẫn đọc code: trang Chuyển kho (BF04, `/transfers`)

> Viết ngày 01/12/2026, theo mã nguồn hiện tại của nhánh `HieuDT` ở cả hai repo. Số dòng có thể lệch vài dòng khi code thay đổi, nên hãy tìm theo tên hàm. Hợp đồng API đầy đủ nằm ở [BF04_API.md](../08_api/transfers/BF04_API.md).
>
> Đường dẫn FE viết dạng `FE/src/...`, tính từ gốc repo frontend (`NameUi`). Đường dẫn BE là liên kết trong repo này. Những phần dùng chung với BF03 (`apiClient`, `useRetryableCommand`, `authenticate`, `command()`) đã giải thích trong [hướng dẫn BF03](HUONG_DAN_CODE_BF03_CHUYEN_VI_TRI.md). Tài liệu này chỉ nhắc lại khi BF04 dùng khác đi.

## 1. Bức tranh chung

### 1.1 Các trang FE

Khai báo route nằm ở `FE/src/app/routes.config.ts`.

| Đường dẫn trình duyệt | Component (FE) | Quyền FE kiểm |
|---|---|---|
| `/transfers` | `TransferFlowPage` trong `FE/src/features/transfers/live/TransferFlowPage.tsx` (không có `:id` thì vẽ danh sách) | vai trò `owner` hoặc `warehouse` |
| `/transfers/create` | `TransferCreatePage` trong `TransferCreatePage.tsx` | `stock_transfer:create` |
| `/transfers/:id/edit` | cũng `TransferCreatePage`, có `id` thì nạp đơn cũ để sửa | `stock_transfer:update` |
| `/transfers/:id` | `TransferFlowPage`, có `:id` thì vẽ trang chi tiết và mọi nút thao tác | vai trò `owner` hoặc `warehouse` |
| `/transfer-tasks/:id` | `TransferPutawayPage` trong `TransferPutawayPage.tsx` (TO cất hàng ở kho đích) | `stock_transfer:read` và `stock_transfer:receive` |
| `/receipts/:id/putaway` | `TransferPutawayStartPage` (mở TO cất hàng từ phiếu nhận) | như trên |

Trang chi tiết còn mượn component của hai feature khác:

| Component | File | Dùng để |
|---|---|---|
| `TransferIssueForm` | `FE/src/features/goods-issues/NativeIssueForm.tsx` | Tạo phiếu xuất điều chuyển (mở trong Dialog "Tạo phiếu xuất kho") |
| `TransferDispatchDetail` | `FE/src/features/goods-issues/TransferDispatchDetail.tsx` | Trang `/goods-issues/:id?kind=TRANSFER`: xem, sửa hoặc hủy phiếu xuất nháp |
| `SourceReceiptForm` | `FE/src/features/receipts/create/SourceReceiptForm.tsx` | Nhận hàng điều chuyển tại kho đích |

Các file nhỏ trong `FE/src/features/transfers/live/`:
- `TransferReviewLines.tsx`: cột "SL duyệt" và kiểm lỗi khi duyệt.
- `TransferPickConfirm.tsx`: form xác nhận lấy hàng.
- `HandoverDialog.tsx`: form bàn giao.
- `PutawayDialog.tsx`: form cất hàng.
- `TransferDifferences.tsx`: báo và duyệt chênh lệch.
- `TransferHandoverInfo.tsx`: mục "Thông tin người giao".
- `CancelDispatchDialog.tsx`: hủy phiếu xuất nháp.
- `dispatchAllocation.ts`, `sourceLocations.ts`, `stockSummary.ts`, `quantityDisplay.tsx`, `unitChoices.ts`: hàm tính toán và hiển thị số lượng.

### 1.2 Chuỗi gọi

```
Trang/Component FE ──gọi hook──► live/api.ts (RTK Query, baseApi.injectEndpoints)
        ▲                                │  baseQueryWithReauth (shared/lib/apiClient.ts)
        │                                ▼
   presentation.ts ◄── transformResponse ◄── HTTP /api/warehouse-transfers/...
                                         │
BE: app.js ─► routes.js ─► transfer.routes.js (authenticate, chỉ route GET có checkPermission)
                               ─► transfer.controller.js (zod safeParse ngay trong controller)
                               ─► transfer.service.js (+ transfer-differences.js, transfer-completion.js,
                                   transfer-stock-check.js, transfer-pick-plan.js, transfer-pick-allocation.js)
                               ─► models/runtime.js ─► MongoDB collections
                               ◄─ formatApiResponse(res, { data }) = { success, message, data }
```

### 1.3 Ba điểm BF04 khác BF03

1. **Kiểm quyền của lệnh ghi nằm trong service, không nằm ở route.** Router chỉ gắn `checkPermission('stock_transfer:read')` cho các route GET. Mã quyền của lệnh ghi được truyền vào `command()`, và `command()` gọi `requirePermission` sau khi nạp lại user trong transaction. Với lệnh TO (`createRequirement`, `confirmTask`), `command()` chỉ đòi quyền `read`. Quyền thật được kiểm ngay sau đó: `dispatch` cho TO lấy hàng, `receive` cho TO cất hàng.
2. **Zod chạy trong controller, không chạy ở middleware `validate`.** Controller tự gọi `schema.safeParse`. Khi sai, controller ném `ApiError(400, 'Dữ liệu chuyển kho không hợp lệ')` và **không trả `fieldErrors`**.
3. **Một đơn sinh ra nhiều chứng từ.** BF04 không gói mọi thứ vào một `TransferOrder` như BF03. Một yêu cầu chuyển kho sinh ra các chứng từ sau:
   - phiếu xuất;
   - yêu cầu nội bộ (ITR) và lệnh TO lấy hàng;
   - biên bản bàn giao;
   - phiếu nhận;
   - ITR và lệnh TO cất hàng;
   - hồ sơ chênh lệch và biên bản hàng lỗi.

   Mục 3.4 liệt kê từng loại.

## 2. Phía FE

### 2.1 Lớp gọi API: `FE/src/features/transfers/live/api.ts`

Mọi endpoint bọc response trong `Envelope<T> = { success, message, data }`.

**Các endpoint đọc:**

| Hook | HTTP | transformResponse | Tag | Ai dùng |
|---|---|---|---|---|
| `useLiveTransfersQuery` | `GET /warehouse-transfers?view=summary&…` | `presentTransferSummary` cho từng dòng | `Transfers` | danh sách `/transfers` |
| `useLiveTransferQuery` | `GET /warehouse-transfers/:id` | `presentTransfer` | `{Transfers, id}` | trang chi tiết, trang sửa |
| `useTransferOptionsQuery` | `GET /warehouse-transfers/options[?warehouseId=…&mode=…]` | lấy `r.data` | `NativeStock` | trang tạo/sửa, trang chi tiết, cất hàng |
| `useReceivableDispatchesQuery` | `GET /warehouse-transfers/dispatches?receivable=true&limit=20&view=summary` | `r.data` | `Transfers` | `SourceReceiptForm` |
| `useDispatchReceiptSourceQuery` | `GET /warehouse-transfers/dispatches/:id` | `r.data` | `Transfers` | `SourceReceiptForm`, `TransferDispatchDetail` |
| `useTransferPutawayTaskQuery` | `GET /warehouse-transfers/tasks/:id` | `r.data` | `Transfers` | `TransferPutawayPage`, `PutawayDialog` |
| `usePickAssigneesQuery` | `GET /warehouse-transfers/pick-assignees?warehouseId=` | `r.data` | — | đã khai báo; hiện chưa trang nào gọi |

`useTransferOptionsQuery` được gọi theo ba cách:
- Không có tham số: chỉ lấy danh mục kho và `sourceWarehouseIds`, tức các kho người dùng phụ trách.
- Có `warehouseId`: lấy thêm ô, điểm giữ hàng, tồn, lô, sản phẩm, đơn vị và quy đổi của kho đó.
- Có `{ warehouseId, mode: 'locations' }`: chỉ lấy danh sách ô, dùng khi chọn ô cất hàng.

**Các endpoint ghi** (mutation). Mọi body đều có `idempotencyKey`. Trừ lệnh tạo, các lệnh còn lại có thêm `expectedVersion`.

| Hook | HTTP | Invalidate |
|---|---|---|
| `useCreateTransferMutation` | `POST /warehouse-transfers` | `Transfers`, `NativeStock` |
| `useUpdateTransferMutation` | `PUT /warehouse-transfers/:id` | `Transfers`, `NativeStock` |
| `useReviewTransferMutation` | `POST /:id/review` | `NativeStock`, `Transfers`, `{Transfers,id}` |
| `useCreateDispatchMutation` | `POST /:id/outbound-deliveries` | `Transfers`, `{Transfers,id}` |
| `useCreateRequirementMutation` | `POST /documents/:id/internal-requirements` | `Transfers` |
| `useConfirmTransferTaskMutation` | `POST /tasks/:id/confirm` | `Transfers`, `NativeStock` |
| `useUpdateDraftDispatchMutation` | `PUT /dispatches/:id` | `Transfers`, `NativeStock`, `Orders` |
| `useCancelDraftDispatchMutation` | `POST /dispatches/:id/cancel` | `Transfers` |
| `useReceiveTransferMutation` | `POST /dispatches/:id/receipts` | `Transfers`, `PurchaseOrders`, `NativeStock`, `WarehouseLocations`, `Lots`, `ReturnWorkflows` (không có transformResponse, trả nguyên envelope) |
| `useProposeTransferDifferenceMutation` | `POST /dispatches/:id/differences` | `Transfers` |
| `useReviewTransferDifferenceMutation` | `POST /differences/:id/review` | `Transfers` |
| `useClosePartialTransferMutation` | `POST /:id/close-partial` | `Transfers` |
| `useCancelTransferMutation` | `POST /:id/cancel` | `Transfers` |
| `useCloseTransferMutation` | `POST /:id/close` | `Transfers` (đã khai báo; hiện FE không gọi vì BE tự hoàn tất đơn) |

Tất cả path trong bảng ghi tắt từ `/warehouse-transfers`.

### 2.2 Đổi hình dữ liệu: `FE/src/features/transfers/live/presentation.ts`

- `presentTransferSummary(row)` đổi một dòng danh sách thành `{id, documentNo, status, createdAt, sourceWarehouseName, destinationWarehouseName}`. Trạng thái `APPROVED` được tách nhỏ dựa vào hai cờ BE trả về:
  - `inTransit` → `IN_TRANSIT` ("Đang vận chuyển");
  - `received` → `RECEIVED`.

  Tên kho lấy qua `displayReference` (dùng chung với BF03). Kho đã bị xóa khỏi danh mục thì hiện "Kho nguồn/đích không còn trong danh mục".
- `presentDoc(d)` dùng chung cho đơn, phiếu xuất, phiếu nhận và TO:
  - `_id` → `id`; `workflowStatus` → `status`;
  - `items[]` → `lines[]`: `productNameSnapshot` → `productName`, `lotLabelSnapshot` → `lotLabel`, `baseUnitSnapshot` → `baseUnit`, và trải `details` ra dòng (`requestLineId`, `sourceBalanceId`, `dispatchLineId`, …);
  - `handovers[]` của phiếu xuất được làm phẳng `header` thành `TransferHandover`.
- `presentTransfer(d)` = `presentDoc` + các khối BE tính sẵn:
  - `approvals`, `lineProgress`, `progress`, `differences`, `stockCheck`;
  - `dispatches`, `receipts`, `tasks` (mỗi TO kèm `taskKind`, `warehouseId`, `pickerName`, `pickPlan`);
  - `internalRequirements`.

### 2.3 Trang danh sách `/transfers`

Trong `TransferFlowPage`, khi không có `id`:
- `useMovementFilters()` giữ bộ lọc (trang, từ khóa, ngày, kho, trạng thái) và tạo `controls.query`.
- `useLiveTransfersQuery(controls.query)` lấy dữ liệu, rồi `MovementList mode="transfer"` vẽ bảng. `MovementList` là component dùng chung với BF03.
- `ExcelExportButton url="/warehouse-transfers"` xuất Excel cùng bộ lọc.
- Nút "Tạo đơn chuyển kho" chỉ hiện khi người dùng có `stock_transfer:create`.

### 2.4 Trang tạo/sửa `/transfers/create`, `/transfers/:id/edit`

`TransferCreatePage`:
- Có `id` thì gọi `useLiveTransferQuery(id)` rồi đưa đơn vào `TransferForm initial={…}`.
- `TransferForm` gọi `useTransferOptionsQuery` hai lần:
  - `catalogue` (không tham số) để dựng danh sách kho. Kho nguồn chỉ gồm `sourceWarehouseIds`; kho đích là mọi kho khác kho nguồn.
  - `options` (với `form.sourceWarehouseId`) để lấy sản phẩm, lô và tồn từng ô của kho nguồn, dùng cho phần "Vị trí lấy hàng".
- Khi gửi, form dựng body gồm:
  - `idempotencyKey`, `sourceWarehouseId`, `destinationWarehouseId`, `reason`;
  - `lines[]`: `productId`, `lotId?`, `enteredUnit`, `enteredQty`, `sourceLocations[]?` (`sourceBalanceId`, `qtyBase`).
- Form gửi qua `retry.run('create-transfer', body, …)`. Không có `initial` thì gọi `create`; có `initial` thì gọi `update` kèm `expectedVersion`.
- Thành công thì chuyển sang `/transfers/:id`.

### 2.5 Trang chi tiết `/transfers/:id`

`TransferFlowPage` có `id` thì làm các việc sau:
- Gọi `useLiveTransferQuery(id)` và `useTransferOptionsQuery(undefined)`. Kết quả thứ hai để biết người dùng có thuộc kho nguồn hoặc kho đích không:
  - `canDispatch` = quyền `dispatch` + thuộc kho nguồn;
  - `canReceive` = quyền `receive` + thuộc kho đích.
- Các lệnh ghi trên trang chạy qua hàm cục bộ `run(operation, action)`. Hàm này làm việc giống `useRetryableCommand`: giữ nguyên `idempotencyKey` khi lỗi mạng hoặc 5xx để người dùng thử lại; lỗi 4xx thì bỏ khóa. Thành công thì `detail.refetch()`.

Theo thứ tự nghiệp vụ, các khối trên trang là:

| Khối / nút | Điều kiện hiện | Hook / component |
|---|---|---|
| Cột "SL duyệt", nút Duyệt / Từ chối | `PENDING_APPROVAL` + `stock_transfer:approve` | `ApprovalQtyCell`, `reviewLinesError` → `review({decision:'APPROVE', lines?})` hoặc `'REJECT'` |
| Hủy yêu cầu | người lập, chưa có phiếu xuất, đang chờ duyệt / trả lại / đã duyệt | `cancelTransfer` |
| Tạo phiếu xuất kho | `APPROVED`, có `canDispatch`, còn dòng chưa xuất đủ | `TransferIssueForm`: gọi `createDispatch`, sau đó `createRequirement` với phiếu xuất nháp vừa tạo để mở TO lấy hàng |
| Danh sách chứng từ và TO | có phiếu xuất hoặc phiếu nhận | phiếu xuất → `/goods-issues/:id?kind=TRANSFER`, phiếu nhận → `/receipts/:id?kind=TRANSFER` |
| Giao người lấy (TO PICK chưa mở) | phiếu xuất nháp chưa có ITR | `requirement({ pickerName? })` |
| Xác nhận lấy hàng và bàn giao | TO PICK `OPEN` | `TransferPickConfirm` và `HandoverDialog` → `confirm({ recipientName, vehiclePlate, driverPhone, …, pickedLines? / allocations?, shortReason? })` |
| Thông tin người giao | phiếu xuất đã có `handovers` | `TransferHandoverInfo` |
| Nhận hàng | có phiếu xuất còn hàng trên đường + `canReceive` | `SourceReceiptForm kind="TRANSFER"` → `receiveTransfer` |
| Cất hàng | TO PUTAWAY | đi tới `/transfer-tasks/:id` (`TransferPutawayPage`) → `confirm({ destinations })` |
| Báo / duyệt chênh lệch | `stock_transfer:update` (báo), `stock_transfer:approve_variance` (duyệt) | `TransferDifferences` → `proposeTransferDifference`, `reviewTransferDifference` |
| Đóng thiếu | không còn hàng đang chuyển, chênh lệch hay TO treo | `closePartial({ reason })` |

## 3. Phía BE

### 3.1 Từ Express tới controller

- [src/routes.js](../../../src/routes.js) gắn router: `router.use('/warehouse-transfers', transferRouter)`.
- [transfer.routes.js](../../../src/modules/transfers/transfer.routes.js) gọi `router.use(authenticate)`. Sau đó:
  - các route GET có `checkPermission('stock_transfer:read')`;
  - các route ghi đi thẳng vào controller.
- Các route GET có đường dẫn cố định (`/options`, `/pick-assignees`, `/dispatches`, `/tasks/:id`) được khai báo trước `GET /:id`, nên những chữ đó không bị hiểu là `id`.

| Method + path | Quyền (kiểm ở đâu) | Schema zod ([transfer.validation.js](../../../src/modules/transfers/transfer.validation.js)) | Controller | Service |
|---|---|---|---|---|
| `GET /` | `read` (route + service) | `listQuery` | `listTransfers` | `listTransfers` |
| `GET /options` | `read` | `optionsQuery` | `transferOptions` | `transferOptions` |
| `GET /pick-assignees` | `read` + `dispatch` (service) | `optionsQuery.warehouseId` | `pickAssignees` | `pickAssignees` |
| `GET /dispatches` | `read` (+ `receive` khi `receivable=true`) | `dispatchListQuery` | `listDispatches` | `listDispatches` |
| `GET /dispatches/:id` | `read` | `detailParams` | `getDispatch` | `getDispatch` |
| `GET /tasks/:id` | `read` + `receive` | `detailParams` | `getPutawayTask` | `getPutawayTask` |
| `GET /:id` | `read` | `detailParams` | `getTransfer` | `getTransfer` |
| `POST /` | `create` (trong `command`) | `createRequestBody` | `createRequest` | `createRequest` |
| `PUT /:id` | `update` | `updateRequestBody` | `updateRequest` | `updateRequest` |
| `POST /:id/review` | `approve` | `reviewBody` | `reviewRequest` | `reviewRequest` |
| `POST /:id/outbound-deliveries` | `dispatch` | `dispatchBody` | `createDispatch` | `createDispatch` |
| `POST /documents/:id/internal-requirements` | `read`, rồi `dispatch` (PICK) hoặc `receive` (PUTAWAY) | `requirementBody` | `createRequirement` | `createRequirement` |
| `POST /tasks/:id/confirm` | `read`, rồi `dispatch` hoặc `receive` | `taskConfirmBody` | `confirmTask` | `confirmTask` |
| `PUT /dispatches/:id` | `dispatch` | `updateDispatchBody` | `updateDraftDispatch` | `updateDraftDispatch` |
| `POST /dispatches/:id/cancel` | `dispatch` | `cancelDispatchBody` | `cancelDraftDispatch` | `cancelDraftDispatch` |
| `POST /dispatches/:id/receipts` | `receive` | `receiptBody` | `receiveTransfer` | `receiveTransfer` |
| `POST /dispatches/:id/differences` | `update` + nhân viên được phân công kho đích | `differenceProposalBody` | `proposeDifference` | `proposeDifference` ([transfer-differences.js](../../../src/modules/transfers/transfer-differences.js)) |
| `POST /differences/:id/review` | `approve_variance`, không tự duyệt | `differenceReviewBody` | `reviewDifference` | `reviewDifference` |
| `POST /:id/close` | `receive` | `commandBody` | `closeRequest` | `closeRequest` |
| `POST /:id/close-partial` | `read` (rồi kiểm thêm trong service) | `partialCloseBody` | `closePartialRequest` | `closePartialRequest` |
| `POST /:id/cancel` | `update` | `cancelRequestBody` | `cancelRequest` | `cancelRequest` |

Tên quyền trong bảng đều có tiền tố `stock_transfer:`.

### 3.2 Controller: [transfer.controller.js](../../../src/modules/transfers/transfer.controller.js)

- **Hàm đọc** (`listTransfers`, `transferOptions`, `getTransfer`, …):
  1. `safeParse` query hoặc params;
  2. sai thì `throw new ApiError(400, '…')`;
  3. đúng thì `formatApiResponse(res, { data: await service.xxx(req.user, …) })`.
- **Hàm ghi** dùng helper `handle(schema, action, hasId = true)`:
  1. parse `req.body` (và `req.params.id` khi `hasId`);
  2. gọi `action(req.user, id, body)`, hoặc `action(req.user, body)` khi tạo đơn;
  3. trả `formatApiResponse(res, { data: result })`. `result` là biên nhận của `command()`: `{ id, version, workflowStatus, operationId, resultRefs, replayed, … }`.
- Mọi lỗi được `catchAsync` chuyển sang `errorHandler`, trả về `{ success: false, message, code? }`. FE đọc `error.data.message`.

### 3.3 Service: [transfer.service.js](../../../src/modules/transfers/transfer.service.js) và các file phụ

**Phạm vi đọc**: hàm `scope(user)` (dòng ~72) quyết định một người dùng thấy những đơn nào.
- Chủ cửa hàng và kế toán thấy mọi đơn.
- Sales chỉ thấy đơn được phân bổ cho đơn bán của mình (qua `SupplyAllocation`).
- Nhân viên kho thấy đơn có kho nguồn hoặc kho đích thuộc `user.warehouseIds`.

**Hàm đọc**

| Hàm | Dòng | Đọc từ | Trả về |
|---|---|---|---|
| `listTransfers` | ~83 | `movementList(WarehouseTransferRequest, scope, …)`, rồi `requestsInTransit` và `requestsReceived` | `{items, total, …}`. Mỗi dòng kèm `sourceWarehouse`/`destinationWarehouse` (từ `transferWarehouseDisplay`) và hai cờ `inTransit`, `received` |
| `listDispatches` | ~119 | `TransferDispatch` trong phạm vi đơn; `receivable=true` chỉ lấy phiếu `POSTED` mà người dùng không tự xuất, của kho đích người dùng phụ trách | danh sách phiếu xuất |
| `getDispatch` | ~148 | `TransferDispatch` + kho + `receivableLines` | dữ liệu cho form nhận hàng và trang phiếu xuất |
| `getTransfer` | ~205 | xem bên dưới | toàn bộ trang chi tiết |
| `getPutawayTask` | ~230 | `TransferOrder` (PUTAWAY) → `InternalTransferRequirement` → `TransferReceipt` → `TransferDispatch` → `WarehouseTransferRequest`, cùng `WarehouseLocation` và `ProductBatch` | dòng cất hàng kèm ô nhận, ô đích và số viên/thùng |
| `pickAssignees` | ~263 | `User` đang hoạt động của kho, có quyền `dispatch`, vai trò WAREHOUSE | `[{id, fullName}]` |
| `transferOptions` | ~269 | `Warehouse`; khi có `warehouseId` thì thêm `WarehouseLocation`, `StockHoldingPoint`, `InventoryBalance`, `ProductBatch` (VERIFIED), `Product`, `Uom`, `Conversion`. `freeQuantities` tính lượng khả dụng; `stocktakeLockedLocations` đánh dấu ô đang kiểm kê | `{warehouses, sourceWarehouseIds, locations, holdingPoints, balances, batches, products, units, conversions}` |

`getTransfer` nạp dữ liệu theo trình tự:
1. Đơn `WarehouseTransferRequest` trong `scope`, chỉ lấy các trường trong `movementDetailFields` (khai báo ở [movement-read-fields.js](../../../src/shared/utils/movement-read-fields.js)).
2. Các `TransferDispatch` của đơn (`header.requestId`), rồi các `TransferReceipt` của những phiếu xuất đó (`header.dispatchId`).
3. Chạy song song bốn truy vấn:
   - `InternalTransferRequirement` có nguồn là phiếu xuất hoặc phiếu nhận;
   - `ApprovalHistory` của đơn;
   - `StockDiscrepancy` của các phiếu xuất;
   - `StockHoldingPoint` loại IN_TRANSIT của từng dòng phiếu xuất.
4. `TransferOrder` của các ITR, và `InventoryBalance` đang nằm ở các điểm IN_TRANSIT.
5. Tính các khối dẫn xuất:
   - `progress` (từ `transitProgress`): mỗi dòng phiếu xuất đã xuất bao nhiêu, đã nhận bao nhiêu, còn trên đường bao nhiêu;
   - `lineProgress`: mỗi dòng đơn đã xuất, nhận tốt, nhận lỗi, đang chuyển, chênh lệch chưa giải quyết và đã ghi giảm;
   - `pickPlan` (từ [transfer-pick-plan.js](../../../src/modules/transfers/transfer-pick-plan.js)): các ô có thể lấy cho TO lấy hàng;
   - `stockCheck` (từ [transfer-stock-check.js](../../../src/modules/transfers/transfer-stock-check.js)), chỉ khi đơn đang chờ duyệt, bị trả lại hoặc đã duyệt: lượng khả dụng ở kho nguồn và tồn ở kho đích.
6. Sales chỉ nhận đơn và trạng thái của từng phiếu, không có chi tiết thực hiện.

**Hàm ghi.** Mọi hàm đều có dạng `command(user, CODE, permission, id, input, replayCheck, work)`. Hàm `document(Model, prefix, …)` (dòng ~325) cấp mã chứng từ qua `nextDocumentFields`, ví dụ `TR-…`, `TD-…`, `ITR-…`, `TO-…`, `HO-…`, `MWTR-…`, `DEF-…`, `DISC-…`.

| Hàm | Dòng | Kiểm tra chính | Ghi gì |
|---|---|---|---|
| `createRequest` | ~418 | Hai kho khác nhau và đang hoạt động; người dùng thuộc kho nguồn hoặc kho đích (`requireRequestWarehouse`); mỗi dòng qua `makeRequestItem`: lô bắt buộc nếu chọn ô, tổng các ô không vượt lượng yêu cầu, ô thuộc kho nguồn, loại STORAGE, hàng GOOD của cửa hàng, ô không bị khóa kiểm kê | `warehouse_transfer_requests` mới, trạng thái `PENDING_APPROVAL` |
| `updateRequest` | ~909 | Chỉ người lập; đơn đang `PENDING_APPROVAL` hoặc `REVISION_REQUIRED`; không đổi kho; chưa có phiếu xuất | thay `items`, `reason`; đưa đơn về `PENDING_APPROVAL` |
| `reviewRequest` | ~427 | Đơn `PENDING_APPROVAL`; người duyệt khác người lập; lượng duyệt không vượt lượng yêu cầu, có ít nhất một dòng lớn hơn 0, không vượt lượng khả dụng (`transferStockCheck`) | `approval_history` (lưu ảnh nội dung đã duyệt); đơn sang `APPROVED`, `REVISION_REQUIRED` hoặc `REJECTED`; ghi `approvedQtyBase` từng dòng |
| `cancelRequest` | ~897 | Đơn đang chờ duyệt, bị trả lại hoặc đã duyệt; chưa có phiếu xuất | đơn sang `CANCELLED` |
| `createDispatch` | ~469 | Thuộc kho nguồn; đơn `APPROVED`; tổng các đợt không vượt lượng duyệt; tồn đủ điều kiện (`isTransferSource`); `guardLocations`; còn đủ khả dụng (`freeQuantity`); xuất lẫn lô phải gửi `acceptMixedLots` | `transfer_dispatches` mới ở `DRAFT`; mỗi dòng một `stock_reservations` (giữ hàng); tăng `version` của `inventory_balances` (khóa lạc quan) |
| `updateDraftDispatch` | ~924 | Người lập; phiếu `DRAFT`; TO lấy hàng chưa thực hiện; đủ mọi dòng, có dòng lớn hơn 0, không vượt lượng duyệt hay lượng khả dụng | sửa `qtyBase` các dòng; giải phóng giữ hàng cũ và tạo giữ hàng mới |
| `cancelDraftDispatch` | ~975 | Người lập; phiếu `DRAFT`; TO còn `OPEN` | phiếu xuất, ITR, TO sang `CANCELLED`; giải phóng `stock_reservations` |
| `createRequirement` | ~521 | Nguồn là phiếu xuất `DRAFT` (PICK) hoặc phiếu nhận `POSTED` (PUTAWAY); đơn `APPROVED`; mỗi nguồn chỉ có một ITR; người thực hiện thuộc kho nguồn và có quyền `dispatch` | `internal_transfer_requirements` (ITR) + `transfer_orders` (TO). Với PICK, giữ hàng chuyển từ phiếu xuất sang TO. Nếu ITR PUTAWAY đã có thì trả về TO cũ |
| `confirmTask` (PICK) | ~659 | TO `OPEN`; phiếu xuất `DRAFT`; bắt buộc `recipientName`; lấy thiếu phải có `shortReason`; `allocations` dẫn tới `reallocatePick` (đổi ô); `pickedLines` rút số lượng | gộp dòng (`mergeDispatchLines`); tiêu thụ `stock_reservations`; `beginStock('TRANSFER_DISPATCH')`; mỗi dòng gọi `moveStock` hai lần: ô nguồn → ô STAGING, rồi STAGING → điểm IN_TRANSIT của dòng phiếu xuất; `verifyCapacity`; thêm `handovers[]` (mã `HO-…`); phiếu xuất sang `POSTED`; tạo sẵn phiếu nhận `MWTR-…` ở `DRAFT` cho kho đích; ITR sang `COMPLETED`, TO sang `CONFIRMED` |
| `receiveTransfer` | ~760 | Thuộc kho đích; phiếu xuất `POSTED`; đơn `APPROVED`; ô nhận đúng loại (RECEIVING cho hàng tốt, QUARANTINE cho hàng lỗi); còn hàng ở IN_TRANSIT | phiếu nhận (`goods_receipts`, `documentKind=TRANSFER`) sang `POSTED`; `moveStock` IN_TRANSIT → ô nhận; hàng lỗi sinh `defect_reports` (`DEF-…`) kèm giữ hàng; `automaticPutaway` tạo ITR và TO PUTAWAY; còn hàng trên đường thì tạo phiếu nhận `DRAFT` mới; `completeTransferIfReady` |
| `confirmTask` (PUTAWAY) | ~659 | TO `OPEN`; phiếu nhận `POSTED`; phải chọn đích cho mọi dòng hàng tốt (`planPutaway`, cho phép chia nhiều ô) | `beginStock('TRANSFER_PUTAWAY')`; `moveStock` ô nhận → ô STORAGE; TO sang `CONFIRMED`; `completeTransferIfReady` |
| `proposeDifference` | `transfer-differences.js` | Nhân viên được phân công kho đích; dòng thuộc phiếu xuất | `stock_discrepancies` mới (`DISC-…`, `OPEN`) |
| `reviewDifference` | `transfer-differences.js` | `approve_variance`; người duyệt khác người báo; đơn còn `APPROVED` | `APPROVE` + `RECEIVED`: đối chiếu với phiếu nhận đã có (`settleWithReceipt`). `APPROVE` + `WRITE_OFF`: `writeOffTransit` giảm tồn IN_TRANSIT và ghi `stock_transactions` loại `TRANSFER_LOSS`. Cả hai lưu `approval_history`; hồ sơ sang `RESOLVED`, `REJECTED` hoặc `RETURNED` |
| `closeRequest` | ~864 | `completionBlocker` không trả lỗi | đơn sang `COMPLETED` |
| `closePartialRequest` | ~874 | Mọi phiếu xuất đã `POSTED`; không còn hàng đang chuyển, chênh lệch mở hay TO cất hàng treo; có ít nhất một dòng xuất thiếu so với lượng duyệt | đơn sang `COMPLETED` với `closureMode='PARTIAL'` và `closureReason` |

**Tự hoàn tất đơn.** [transfer-completion.js](../../../src/modules/transfers/transfer-completion.js) `completeTransferIfReady` được gọi cuối các lệnh nhận hàng, cất hàng và giải quyết chênh lệch. Hàm này dùng `completionBlocker` để kiểm:
- mọi phiếu xuất đã `POSTED`;
- đã xuất đủ lượng duyệt;
- không còn chênh lệch mở;
- không còn hàng ở IN_TRANSIT;
- lượng đã nhận cộng lượng ghi giảm bằng lượng duyệt;
- không còn TO cất hàng treo (`putawayBlocker`).

Thỏa hết thì đơn tự sang `COMPLETED`, không cần người dùng bấm "Đóng".

**Hàm tồn kho dùng chung** ([stock.js](../../../src/shared/utils/stock.js)):
- `sourceContext`: nạp tồn kèm điểm giữ hàng, ô, lô và sản phẩm.
- `guardLocations`: chặn ô ngừng hoạt động hoặc đang kiểm kê.
- `freeQuantity`: lượng tồn trừ phần đang giữ và phần TO đang mở.
- `balanceAt`: tìm hoặc tạo tồn tại ô hoặc điểm IN_TRANSIT.
- `moveStock`: trừ nguồn, cộng đích, tách thùng nguyên/thùng lẻ và ghi một dòng `movements` vào phiếu `stock_transactions`.
- `beginStock`: mở phiếu `stock_transactions`.
- `verifyCapacity`: kiểm sức chứa ô.
- `remainingReservation`: phần giữ hàng còn lại.

### 3.4 Model và collection được dùng

Mọi model được export từ [models/runtime.js](../../../src/models/runtime.js).

| Model | File | Collection | Vai trò trong BF04 |
|---|---|---|---|
| `WarehouseTransferRequest` | [warehouse-transfer-request.model.js](../../../src/models/warehouse-transfer-request.model.js) | `warehouse_transfer_requests` | Đơn yêu cầu chuyển kho `TR-…`: kho, lý do, các dòng (`qtyBase`, `approvedQtyBase`, `sourceLocations`) |
| `TransferDispatch` | [transfer-dispatch.model.js](../../../src/models/transfer-dispatch.model.js) | `transfer_dispatches` | Phiếu xuất `TD-…`. Mảng nhúng `handovers[]` chứa biên bản bàn giao `HO-…` (người giao, biển số, số điện thoại) |
| `TransferReceipt` | [goods-receipt.model.js](../../../src/models/goods-receipt.model.js) (discriminator `TRANSFER`) | `goods_receipts` | Phiếu nhận `MWTR-…` tại kho đích |
| `InternalTransferRequirement` | [internal-transfer-requirement.model.js](../../../src/models/internal-transfer-requirement.model.js) | `internal_transfer_requirements` | ITR nối chứng từ nguồn (phiếu xuất hoặc phiếu nhận) với TO; `taskKind` là PICK hoặc PUTAWAY |
| `TransferOrder` | [transfer-order.model.js](../../../src/models/transfer-order.model.js) | `transfer_orders` | Lệnh lấy hàng hoặc cất hàng `TO-…`; dòng có `sourceBalanceId`, `fromLocationId`, `toLocationId`. BF03 cũng dùng collection này với `taskKind='RELOCATE'` |
| `ApprovalHistory` | [approval-history.model.js](../../../src/models/approval-history.model.js) | `approval_history` | Quyết định duyệt đơn và duyệt chênh lệch |
| `StockReservation` | [stock-reservation.model.js](../../../src/models/stock-reservation.model.js) | `stock_reservations` | Giữ hàng ở kho nguồn từ lúc tạo phiếu xuất tới khi lấy hàng |
| `StockDiscrepancy` | [stock-discrepancy.model.js](../../../src/models/stock-discrepancy.model.js) | `stock_discrepancies` | Hồ sơ chênh lệch `DISC-…` |
| `DefectReport` | [defect-report.model.js](../../../src/models/defect-report.model.js) | `defect_reports` | Biên bản hàng lỗi khi nhận |
| `InventoryBalance` | [inventory-balance.model.js](../../../src/models/inventory-balance.model.js) | `inventory_balances` | Tồn theo điểm giữ hàng, lô, chất lượng và chủ sở hữu |
| `StockHoldingPoint` | [stock-holding-point.model.js](../../../src/models/stock-holding-point.model.js) | `stock_holding_points` | Điểm giữ hàng: `LOCATION` (một ô) hoặc `IN_TRANSIT` (một dòng phiếu xuất đang trên đường) |
| `StockTransaction` | [stock-transaction.model.js](../../../src/models/stock-transaction.model.js) | `stock_transactions` | Lịch sử tồn: `TRANSFER_DISPATCH`, `TRANSFER_RECEIPT`, `TRANSFER_PUTAWAY`, `TRANSFER_LOSS` |
| `Warehouse`, `WarehouseLocation`, `Product`, `ProductBatch`, `Uom`, `Conversion`, `User` | thư mục `src/models/` | `warehouses`, `warehouse_locations`, `products`, `product_batches`, … | Danh mục để đọc và kiểm tra |
| `OperationRecord`, `AuditLog`, `SystemEvent` | do `command()` ghi | `operation_records`, `audit_logs`, `system_events` | Chống gửi trùng, nhật ký kiểm toán, sự kiện hệ thống. Từ 09/12/2026 `command()` ghi thêm `audit_logs` với `result` `REJECTED` (lỗi `ApiError` dưới 500, `reason` là thông báo người dùng thấy) hoặc `FAILED` (lỗi khác, `reason` cố định "Lỗi hệ thống khi xử lý lệnh") cho lần bị từ chối của `RESERVE_PUTAWAY_DESTINATIONS`, `RELEASE_PUTAWAY_RESERVATION`, `CONFIRM_TRANSFER_TASK` (danh sách `REJECTION_AUDITED` trong `document-command.js`); `changes` ghi điều đã định làm. Lệnh khác vẫn chỉ ghi lần thành công |

**Hàng đi qua các điểm giữ nào**

```
Ô STORAGE kho nguồn ──confirmTask PICK──► Ô STAGING ──(cùng lệnh)──► IN_TRANSIT (theo dòng TD)
     (có giữ hàng từ createDispatch)
IN_TRANSIT ──receiveTransfer──► Ô RECEIVING (hàng tốt) / Ô QUARANTINE (hàng lỗi + DEF)
Ô RECEIVING ──confirmTask PUTAWAY──► Ô STORAGE kho đích
IN_TRANSIT ──reviewDifference WRITE_OFF──► ghi giảm (TRANSFER_LOSS)
```

## 4. Đi từng thao tác từ đầu tới cuối

### 4.1 Mở danh sách `/transfers`
`TransferFlowPage` → `useLiveTransfersQuery` → `GET /api/warehouse-transfers?view=summary&page=…`. Ở BE, request đi qua `authenticate`, `checkPermission('stock_transfer:read')` rồi `listTransfers` của controller (parse `listQuery`). Service `listTransfers` đọc `movementList` trên `warehouse_transfer_requests` trong `scope`, gắn tên kho, rồi đặt cờ `inTransit` (dựa trên `transfer_dispatches` POSTED, `stock_holding_points` IN_TRANSIT và `inventory_balances` lớn hơn 0) và cờ `received` (dựa trên `goods_receipts` POSTED). FE nhận dữ liệu qua `presentTransferSummary` rồi `MovementList` vẽ bảng.

### 4.2 Tạo đơn `/transfers/create`
1. `TransferCreatePage` gọi `GET /options` (danh mục kho), rồi `GET /options?warehouseId=<kho nguồn>` (tồn kho nguồn).
2. Người dùng bấm lưu → `POST /api/warehouse-transfers` → `createRequest` của controller (parse `createRequestBody`) → `createRequest` của service → `command('CREATE_TRANSFER_REQUEST', 'stock_transfer:create')`.
3. Service ghi `warehouse_transfer_requests` (`PENDING_APPROVAL`), `operation_records` và `audit_logs`.
4. FE nhận biên nhận `{ id }` rồi chuyển sang `/transfers/:id`.

Sửa đơn (`/transfers/:id/edit`) đi cùng đường nhưng dùng `PUT /:id` và `updateRequest`.

### 4.3 Duyệt hoặc từ chối (chủ cửa hàng)
Trang chi tiết đã có `stockCheck` từ `getTransfer`. Cột "SL duyệt" hiện "Khả dụng kho nguồn" theo thùng. Khi bấm Duyệt, `reviewLinesError` kiểm trước ở FE, rồi `POST /:id/review` → `reviewRequest`. Service chạy lại `transferStockCheck` trong transaction, ghi `approval_history` và đổi `workflowStatus`. FE `refetch` lại chi tiết.

### 4.4 Tạo phiếu xuất và TO lấy hàng (thủ kho nguồn)
Nút "Tạo phiếu xuất kho" mở `TransferIssueForm`:
1. Form dùng `useTransferOptionsQuery(kho nguồn)` để chọn ô lấy hàng và ô STAGING (`dispatchAllocation.ts`).
2. Form gọi `POST /:id/outbound-deliveries` → `createDispatch`. BE tạo `transfer_dispatches` `DRAFT` và `stock_reservations`.
3. Ngay sau đó form gọi `POST /documents/<id phiếu xuất>/internal-requirements` → `createRequirement`. BE tạo ITR và TO PICK, rồi chuyển giữ hàng sang TO.

Phiếu nháp xem, sửa hoặc hủy ở `/goods-issues/:id?kind=TRANSFER`: `GET /dispatches/:id`, `PUT /dispatches/:id`, `POST /dispatches/:id/cancel`.

### 4.5 Lấy hàng và bàn giao
Trên trang chi tiết, người dùng điền `TransferPickConfirm` và `HandoverDialog`. Bấm xác nhận gửi `POST /tasks/:id/confirm` với tên người giao, biển số, số điện thoại (và `pickedLines`/`allocations` khi lấy thiếu hoặc đổi ô). Service `confirmTask` nhánh PICK:
- chuyển hàng từ ô nguồn sang STAGING rồi sang IN_TRANSIT;
- ghi `stock_transactions` loại `TRANSFER_DISPATCH`;
- thêm `handovers[]`, đưa phiếu xuất sang `POSTED`;
- tạo phiếu nhận nháp cho kho đích.

Sau đó danh sách hiện đơn là "Đang vận chuyển", và trang chi tiết hiện "Thông tin người giao".

### 4.6 Nhận hàng (thủ kho đích)
`SourceReceiptForm kind="TRANSFER"` gọi `GET /dispatches?receivable=true` và `GET /dispatches/:id`. Người dùng chọn ô nhận và chất lượng từng dòng, rồi gửi `POST /dispatches/:id/receipts` → `receiveTransfer`. Service:
- chuyển hàng từ IN_TRANSIT sang ô RECEIVING hoặc QUARANTINE;
- tạo `DEF` cho hàng lỗi;
- tạo ITR và TO PUTAWAY;
- nếu chưa nhận hết thì tạo phiếu nhận nháp mới;
- chạy `completeTransferIfReady`.

### 4.7 Cất hàng `/transfer-tasks/:id`
`TransferPutawayPage` gọi `GET /tasks/:id` (`getPutawayTask`) và `GET /options?warehouseId=…&mode=locations`. Người dùng chọn ô đích (có thể chia nhiều ô), rồi gửi `POST /tasks/:id/confirm` với `destinations[]`. Service `confirmTask` nhánh PUTAWAY gọi `planPutaway`, chuyển hàng từ ô nhận sang ô STORAGE, ghi `TRANSFER_PUTAWAY`, rồi `completeTransferIfReady`. Nếu không còn gì treo, đơn sang `COMPLETED`.

### 4.8 Chênh lệch, đóng thiếu, hủy
- **Báo chênh lệch**: `TransferDifferences` → `POST /dispatches/:id/differences` → `proposeDifference` → `stock_discrepancies` `OPEN`.
- **Duyệt chênh lệch**: `POST /differences/:id/review` → `reviewDifference`. Có hai cách giải quyết: đã nhận (đối chiếu phiếu nhận) hoặc ghi giảm hàng đang chuyển.
- **Đóng thiếu**: `POST /:id/close-partial` → `closePartialRequest`.
- **Hủy yêu cầu**: `POST /:id/cancel` → `cancelRequest`. Chỉ hủy được khi đơn chưa có phiếu xuất.

## 5. Trạng thái và quy tắc cần nhớ

| Chứng từ | Trạng thái |
|---|---|
| Đơn `TR` | `PENDING_APPROVAL` → `APPROVED`, `REVISION_REQUIRED` hoặc `REJECTED`; `APPROVED` → `COMPLETED` (tự động, hoặc đóng thiếu với `closureMode=PARTIAL`); `CANCELLED` khi chưa có phiếu xuất. FE hiện thêm `IN_TRANSIT` và `RECEIVED`, tính từ cờ BE, không lưu trong DB |
| Phiếu xuất `TD` | `DRAFT` → `POSTED` khi bàn giao; hoặc `DRAFT` → `CANCELLED` |
| Phiếu nhận `MWTR` | `DRAFT` (tạo sẵn khi bàn giao, hoặc phần còn lại sau lần nhận trước) → `POSTED` |
| ITR / TO | `OPEN` → `COMPLETED` / `CONFIRMED`; hoặc `CANCELLED` cùng phiếu xuất nháp |
| Chênh lệch `DISC` | `OPEN` → `RESOLVED` (`RECEIVED` hoặc `WRITE_OFF`), `REJECTED` hoặc `RETURNED` |

Quy tắc chính:
- Người lập không được tự duyệt đơn hay hồ sơ chênh lệch của mình.
- Lệnh ghi phải gửi `expectedVersion` (trừ lệnh tạo). Sai version thì BE báo xung đột.
- Tồn chỉ thực sự di chuyển ở ba lệnh: `confirmTask` (PICK và PUTAWAY), `receiveTransfer`, và `reviewDifference` với `WRITE_OFF`. `createDispatch` chỉ giữ hàng.
- Mọi kiểm tra trên FE chỉ để báo lỗi sớm. BE kiểm lại tất cả trong transaction.

## 6. Kiểm thử liên quan

BE (`test/`):
- `WarehouseTransfer.unit.test.js`
- `WarehouseTransfer.integration.test.js`
- `WarehouseTransfer.workflow.integration.test.js`
- `WarehouseTransfer.system.test.js`
- `transfer-read-performance.test.js`
- `check-bf04-local.mjs` (kiểm nhanh trên DB local)

FE (`test/features/transfers/live/`):
- `TransferCreatePage.test.tsx`
- `TransferFlowPage.test.tsx`
- `presentation.test.ts`

Các test của `goods-issues` và `receipts` cũng chạy qua những component BF04 mượn.
