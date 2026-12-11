# Hướng dẫn đọc code: trang Chuyển vị trí trong kho (BF03, `/location-moves`)

> Viết ngày 01/12/2026, bám mã nguồn hiện tại của nhánh `HieuDT` ở cả hai repo (sau khi kéo `main` ngày 01/12/2026). Số dòng có thể lệch vài dòng khi code thay đổi; tên hàm là mốc tin cậy hơn. Hợp đồng API đầy đủ nằm ở [tài liệu API chuyển vị trí](../08_api/location-movements/README.md).
>
> Đường dẫn FE ghi dạng `FE/src/...` là tính từ gốc repo frontend (`NameUi`). Đường dẫn BE là liên kết trong repo này.

## 1. Bức tranh chung

Ba trang FE đều nằm trong một file, `FE/src/features/location-moves/live/pages.tsx`:

| Đường dẫn trình duyệt | Component (FE) | Dòng | Quyền FE kiểm |
|---|---|---|---|
| `/location-moves` | `LiveLocationMovesListPage` | 53 | vai trò `owner`, `warehouse` (route); nút Tạo cần `stock_relocation:create` |
| `/location-moves/:id` | `LiveLocationMoveDetailPage` | 95 | `stock_relocation:create` hoặc `:confirm` để hiện nút thao tác |
| `/location-moves/create` | `LiveLocationMoveEditorPage` | 345 | `stock_relocation:create` |
| `/location-moves/:id/edit` | `LiveLocationMoveEditorPage` (có `id`) | 345 | `stock_relocation:create`, chỉ người lập, đơn còn `OPEN` |

Các route khai báo trong `FE/src/app/routes.config.ts` (khoảng dòng 690–726), tải lười bằng `lazy(() => import('@features/location-moves/live/pages'))`. Menu "Di chuyển hàng → Chuyển vị trí" lấy từ `FE/src/app/roleNavigation.tsx`. Trang Tạo còn được mở từ chi tiết phiếu nhập (`FE/src/features/receipts/detail/ReceiptDetailPage.tsx`) với query `?warehouseId=&fromLocationId=&balanceIds=&reason=` để điền sẵn hàng ở bãi tiếp nhận.

Luồng một yêu cầu đi qua các lớp sau:

```
Trang (pages.tsx / MoveForm.tsx / MoveActions.tsx)
  → hook RTK Query (FE/src/features/location-moves/live/api.ts)
  → baseApi + baseQueryWithReauth (FE/src/shared/lib/apiClient.ts): gắn Bearer token, CSRF, tự refresh khi 401
  → HTTP {env.apiUrl}/location-movements...
BE:
  src/app.js            app.use('/api', apiRoutes)
  src/routes.js         router.use('/location-movements', locationMovementRouter)
  location-movement.routes.js   authenticate → checkPermission → validate(zod)
  location-movement.controller.js   gọi service, trả formatApiResponse(...)
  location-movement.service.js      nghiệp vụ, truy vấn Mongoose, transaction qua command()
  models/runtime.js → các model Mongoose → collection MongoDB
Trả về:
  { success: true, message, data }   (lỗi: errorHandler trả { success: false, message, code?, fieldErrors? })
FE:
  transformResponse trong api.ts lấy response.data, đổi hình qua presentation.ts → component render
```

## 2. Phía FE

### 2.1 Lớp gọi API: `FE/src/features/location-moves/live/api.ts`

`locationMoveApi = baseApi.injectEndpoints(...)` khai báo 7 endpoint. Mỗi endpoint sinh ra một hook mà trang dùng:

| Hook | HTTP | `transformResponse` | Tag cache |
|---|---|---|---|
| `useGetLiveLocationMovesQuery(query)` | `GET /location-movements?view=summary&...` | `presentMoveSummary` cho từng `items[]` | cung cấp `NativeStock` |
| `useGetLiveLocationMoveQuery(id)` | `GET /location-movements/:id` | `presentMove` | cung cấp `NativeStock` |
| `useGetLocationMoveOptionsQuery(warehouseId?)` | `GET /location-movements/options?warehouseId=` | `presentMoveOptions` | cung cấp `NativeStock` |
| `useCreateLiveLocationMoveMutation()` | `POST /location-movements` | `response.data` | xóa cache `NativeStock` |
| `useEditLiveLocationMoveMutation()` | `PATCH /location-movements/:id` | `response.data` | không xóa tag |
| `useConfirmLiveLocationMoveMutation()` | `POST /location-movements/:id/confirm` | `response.data` | không xóa tag |
| `useCancelLiveLocationMoveMutation()` | `POST /location-movements/:id/cancel` | `response.data` | không xóa tag |

Ba mutation sau không xóa tag. Vì vậy trang chi tiết tự gọi `refetch()` trong `onDone` của `MoveActions`, còn trang sửa điều hướng về trang chi tiết (trang này luôn tải lại nhờ `refetchOnMountOrArgChange: true`).

### 2.2 Gửi request: `FE/src/shared/lib/apiClient.ts`

- `rawBaseQuery = fetchBaseQuery({ baseUrl: env.apiUrl, credentials: 'include', prepareHeaders })`. Hàm `prepareHeaders` gắn `Authorization: Bearer <accessToken>` và `X-CSRF-Token` lấy từ cookie.
- `baseQueryWithReauth`: khi gặp 401 thì khóa `mutex`, gọi `POST /auth/refresh`, lưu token mới và gửi lại request một lần. Nếu refresh lỗi 401 thì xóa phiên đăng nhập.
- `baseApi = createApi({ reducerPath: 'api', baseQuery: baseQueryWithReauth, tagTypes: [...] })`. Mọi feature đều inject vào slice dùng chung này.

### 2.3 Đổi hình dữ liệu: `FE/src/features/location-moves/live/presentation.ts`

BE trả dữ liệu theo dạng lưu trữ (`header`, `items[].details`, `transactions[]`). FE đổi sang dạng hiển thị:

- `presentMoveSummary(d)`: lấy `id`, `documentNo`, `workflowStatus`, `createdAt`, `warehouseId` và `warehouseName` (từ `d.warehouse`, BE đã gắn sẵn).
- `presentMove(d)`: cộng `transactions[].movements[].quantityBase` theo `sourceLineId` để ra **Đã chuyển** (`actualQtyBase`). **Còn lại** = `qtyBase − đã chuyển`. Cộng trừ bằng `BigInt`, không dùng số thực. Hàm cũng lấy nhãn vị trí từ `fromLocation`/`toLocation`, lô từ `lotLabelSnapshot` hoặc `lot.manufacturerLot`, và `postings` cho hộp thoại "Lịch sử chuyển hàng".
- `presentMoveOptions(d)`: ghép `balances` → `holdingPoints` → `locations` và `batches` → `products`. Hàm bỏ tồn của sản phẩm đã tắt hoặc lô chưa `VERIFIED`, rồi dựng danh sách đơn vị (`units`) từ `Uom` và `Conversion` (chỉ đơn vị gốc và đơn vị thùng có hệ số nguyên). `packagingSummary` tính số thùng nguyên, phần mở và phần rời. `sealedOnly` đúng khi toàn bộ phần tồn là thùng nguyên.

### 2.4 Các trang và component

**Danh sách (`LiveLocationMovesListPage`)**
- `useMovementFilters()` (`FE/src/shared/hooks/useMovementFilters.ts`) giữ bộ lọc trên URL: kho, trạng thái, khoảng ngày, từ khóa, trang. Kết quả là `controls.query`.
- `useGetLiveLocationMovesQuery(controls.query, { skip: controls.invalidDates })`.
- Dữ liệu được đưa vào `MovementList` (`FE/src/shared/components/MovementList.tsx`), component bảng dùng chung với trang chuyển kho. `ExcelExportButton` gọi cùng URL với `view=full`.

**Chi tiết (`LiveLocationMoveDetailPage`)**
- `useGetLiveLocationMoveQuery(id, { refetchOnMountOrArgChange: true })`.
- Nút "Cập nhật đơn" chỉ hiện khi người xem là người lập và đơn còn `OPEN`. Nút "Xác nhận chuyển" (người có `stock_relocation:confirm`) và "Hủy đơn" (trước 11/12/2026 tên là "Hủy phần chưa chuyển") hiện khi người xem là người lập và đơn ở `OPEN` hoặc `PARTIAL`.
- `MoveActions` (`FE/src/features/location-moves/live/MoveActions.tsx`) nằm trên thanh nút của trang chi tiết. Từ 11/12/2026 (yêu cầu người dùng) không còn hộp thoại nhập lượng: "Xác nhận chuyển" gửi ngay mọi dòng còn lại với `actualQtyBase = remainingQtyBase` qua `confirmAll`. Hộp thoại chỉ mở khi cần xử lý: máy chủ báo vượt sức chứa (nút "Bỏ qua cảnh báo và chuyển hàng" gửi lại kèm `acceptedRackFit`), lỗi, hoặc chưa rõ kết quả ("Kiểm tra / thử lại"). "Hủy đơn" vẫn mở hộp thoại nhập lý do (`cancelRest`) và chỉ hủy phần chưa chuyển; các lần đã chuyển giữ nguyên. Từ 11/12/2026, mỗi lệnh tạo, sửa, xác nhận, hủy ghi vào nhật ký (`audit_logs.changes`, `field: snapshot`) toàn bộ đơn trước và sau (`relocationSnapshot` trong `location-movement-snapshot.js`); hộp thoại Lịch sử (`MoveActivity.tsx`) liệt kê thay đổi (thêm, bỏ, đổi vị trí đích, đổi số lượng, đổi trạng thái hay lý do, lượng đã chuyển) và nút "Xem dữ liệu trước / sau": hai bảng (shared `Table`) "Trước khi thay đổi" và "Sau khi thay đổi" với mọi trường đã lưu (phiên bản, kho, trạng thái, lý do; từng dòng: mã, tên, lô, chất lượng, chủ hàng, ô nguồn, ô đích, số lượng, quy ra đơn vị gốc, số đã nhập, dạng hàng, quy cách, đã chuyển, còn phải chuyển); giá trị khác bản kia nền vàng, dòng chỉ có ở một bên ghi "Dòng mới" hoặc "Bị bỏ". Danh sách thay đổi (`changesOf`) so mọi giá trị: trạng thái, kho, lý do chuyển, lý do hủy và từng trường của dòng; một dòng đổi id vì đổi ô đích được ghép với dòng cũ theo `sourceBalanceId` (dữ liệu cũ: mã hàng, lô, ô nguồn, dạng hàng) và hiện là "ô đích A → B". Sửa, xác nhận, hủy đơn làm mới bộ nhớ đệm (`invalidatesTags: NativeStock`) và hộp thoại Lịch sử luôn tải lại khi mở. Giao diện không còn chuyển một phần; API vẫn nhận lượng từng dòng.
- "Lịch sử chuyển hàng" vẽ `data.postings` dạng `Timeline`.

**Tạo / sửa (`LiveLocationMoveEditorPage` → `MoveForm`)**
- Khi có `id`, trang tải đơn bằng `useGetLiveLocationMoveQuery`. Đơn chỉ sửa được khi còn `OPEN` và người xem là người lập.
- `MoveForm` (`FE/src/features/location-moves/live/MoveForm.tsx`) gọi options **hai lần**: `useGetLocationMoveOptionsQuery(undefined)` để lấy danh sách kho được phép, và `useGetLocationMoveOptionsQuery(warehouse)` để lấy vị trí và tồn của kho đã chọn.
- Người dùng chọn kho và vị trí nguồn, tích các dòng tồn, rồi chọn vị trí đích, đơn vị và số thùng hoặc viên cho từng dòng. Từ 11/12/2026 (yêu cầu người dùng), bảng hàng có dạng như bảng cất hàng: nút "+" chia một dòng tồn sang nhiều vị trí đích, mỗi phần là một dòng payload với `toLocationId` riêng; không còn ô "Vị trí đích" chung ở bước 1. Hai phần của cùng dòng tồn không được trùng vị trí đích, tổng các phần không vượt tồn tại ô. Cột Tồn tại ô hiện theo Hộp + Viên; đơn vị Viên và "Hộp + rời" chỉ có khi dòng tồn có viên lẻ. Hàng `sealedOnly` phải chuyển đủ bội số của số viên một thùng. Mỗi lệnh có tối đa 100 dòng. Từ 11/12/2026 (yêu cầu người dùng) ô Vị trí đích là `PutawayLocationField` của màn cất hàng với gợi ý từ `GET /location-movements/destination-suggestions` (nhóm Gợi ý/Khác/Không phù hợp, sức chứa còn lại, dòng đỏ "Vượt sức chứa tối đa"); khu tiếp nhận, tập kết, cách ly, giữ hộ nằm ở nhóm "Khu vực khác" (`areaTypes`). Chọn một vị trí đích (lần đầu hoặc đổi sang ô khác, kể cả trên bản đồ 3D) tự điền SL chuyển như màn cất hàng (`pickDestination`): sức chứa còn lại của ô (số của máy chủ cho ô được gợi ý, nếu không thì thể tích còn lại và tải trọng khi kho chặn theo tải trọng, qua `locationRoom`), tối đa phần dòng tồn chưa chia cho vị trí đích khác, làm tròn xuống hộp nguyên khi đơn vị là hộp; "Hộp + rời" chia theo số hộp nguyên và hàng rời còn lại; khu ngoài kệ không giới hạn. Người dùng vẫn sửa được. Từ 11/12/2026 (yêu cầu người dùng) ô không chọn được luôn ghi rõ lý do. Bản đồ chọn vị trí nguồn (`sourceReason`): ô ngưng dùng, đang tạm khóa để kiểm kê, không có hàng, chỉ có hàng của mã ngưng kinh doanh hoặc lô chưa xác minh (`hiddenStock` của `presentMoveOptions`), hoặc toàn bộ hàng đang được giữ chỗ cho lệnh khác (`committedQtyBase`, khi sửa đơn không tính dòng của chính đơn); cột Tồn tại ô ghi "đang giữ chỗ … cho lệnh khác". Ô chọn vị trí đích (`PutawayLocationField`): vị trí nguồn (`blocked`), khóa kiểm kê, đã chọn ở dòng khác, chưa cấu hình kệ, lý do của máy chủ (hết chỗ theo thể tích đã trừ phần giữ chỗ, hết tải trọng, chưa rõ kích thước…), rồi không đủ chỗ hoặc kích thước.
- `submit` (khoảng dòng 129) dựng payload `{ idempotencyKey: crypto.randomUUID(), reason, lines[{ sourceBalanceId, sourceBalanceVersion, toLocationId, enteredUnit, enteredQty, packagingState? }], warehouseId | expectedVersion }`. Sau đó gọi `create(...)` hoặc `edit(...)` qua `retry.run('relocation', ...)`. Thành công thì chuyển sang `/location-moves/:id`.

### 2.5 Gửi lại an toàn: `FE/src/shared/hooks/useRetryableCommand.ts`

`retry.run(kind, payload, execute)` nhớ payload đã gửi. Khi kết quả không rõ (mất mạng, timeout), nó giữ nguyên payload kèm **cùng `idempotencyKey`**, form khóa lại và nút đổi thành "Kiểm tra / thử lại". Gửi lại cùng khóa thì BE trả kết quả đã ghi trước đó (`replayed: true`), không tạo đơn thứ hai.

## 3. Phía BE

### 3.1 Từ Express tới controller

- [src/app.js](../../../src/app.js): `app.use('/api', apiRoutes)`.
- [src/routes.js](../../../src/routes.js): `router.use('/location-movements', locationMovementRouter)`.
- [location-movement.routes.js](../../../src/modules/location-movements/location-movement.routes.js): `router.use(authenticate)`, sau đó mỗi route chạy `checkPermission(...)`, `validate(schema)` rồi tới hàm controller:

| Method + path | Quyền | Schema zod | Controller | Service |
|---|---|---|---|---|
| `POST /` | `stock_relocation:create` | `createSchema` | `create` | `createLocationMovement` |
| `GET /` | `stock_relocation:read` | `listSchema` | `list` | `listLocationMovements` |
| `GET /options` | `stock_relocation:create` | `optionsSchema` | `options` | `locationMovementOptions` |
| `PATCH /:id` | `stock_relocation:create` | `editSchema` | `edit` | `editLocationMovement` |
| `POST /:id/cancel` | `stock_relocation:create` | `cancelSchema` | `cancel` | `cancelLocationMovement` |
| `POST /:id/confirm` | `stock_relocation:confirm` | `confirmSchema` | `confirm` | `confirmLocationMovement` |
| `GET /:id` | `stock_relocation:read` | `detailSchema` | `detail` | `getLocationMovement` |

`GET /options` khai báo trước `GET /:id`, nên chữ `options` không bị hiểu là một `id`.

Middleware:
- [auth.js](../../../src/middlewares/auth.js) `authenticate`: đọc JWT từ header `Bearer` hoặc cookie `claim_access_token`, nạp `User` kèm `roleId.permissionIds`, gán `req.user`. Tài khoản không hợp lệ thì trả 401.
- [permission.js](../../../src/middlewares/permission.js) `checkPermission(code)`: dùng `hasPermission(req.user, code)`, thiếu quyền thì trả 403.
- [validate.js](../../../src/middlewares/validate.js) `validate(schema)`: `schema.parse({ body, query, params })` rồi ghi giá trị đã chuẩn hóa ngược vào `req.body`/`req.query`/`req.params`. Lỗi thì trả 400 kèm `fieldErrors[]`.
- [location-movement.validation.js](../../../src/modules/location-movements/location-movement.validation.js): ObjectId 24 ký tự hex, số lượng là chuỗi số nguyên dương tối đa 14 chữ số, 1–100 dòng, chặn trùng cặp nguồn/đích/`packagingState`, `expectedVersion` từ 1 trở lên khi sửa, xác nhận hoặc hủy.

### 3.2 Controller: [location-movement.controller.js](../../../src/modules/location-movements/location-movement.controller.js)

Mỗi hàm được bọc `catchAsync` để chuyển lỗi sang `errorHandler`. Hàm gọi service với `req.user` và tham số, rồi trả qua `formatApiResponse(res, { statusCode, message, data })` ([ApiResponse.js](../../../src/shared/utils/ApiResponse.js)), có dạng `{ success: true, message, data }`. Riêng `create` trả **201** khi tạo mới và **200** khi là lần gửi lại (`replayed`).

Lỗi nghiệp vụ được ném bằng `validationError` (400), `forbiddenError` (403), `notFoundError` (404) hoặc `versionConflict` (409) trong [ApiError.js](../../../src/shared/utils/ApiError.js). [errorHandler.js](../../../src/middlewares/errorHandler.js) trả về `{ success: false, message, code?, fieldErrors? }`. Ở FE, `errorMessage(error)` trong `pages.tsx` và phần `catch` của `MoveForm`/`MoveActions` đọc `error.data.message` để hiện lên `Alert`.

### 3.3 Service: [location-movement.service.js](../../../src/modules/location-movements/location-movement.service.js)

Lệnh chuyển vị trí được lưu là một **`TransferOrder` có `header.taskKind = 'RELOCATE'`** (collection `transfer_orders`). Mã chứng từ có tiền tố `LCV` (`TO: ['LCV','Lệnh chuyển vị trí']` trong [document-number.js](../../../src/shared/utils/document-number.js)).

**Các hàm đọc (không có transaction)**

- `listLocationMovements(user, query)` (khoảng dòng 296):
  - `requirePermission`, lọc `header.taskKind: 'RELOCATE'`. Người không phải owner chỉ thấy kho của mình (`header.warehouseId ∈ user.warehouseIds`).
  - Từ khóa `q` tìm theo `documentNo`, tên hoặc SKU sản phẩm (`products`) và số lô (`product_batches`).
  - `movementList(TransferOrder, filter, query, ['header.warehouseId'], 'CONFIRMED')` ([movement-list.js](../../../src/shared/utils/movement-list.js)) chạy aggregate có phân trang và trả `{ items, total, page, limit, summary{total, incomplete, completed, cancelled}, warehouses, capturedAt }`.
  - Cuối cùng `movementDisplay(items)` gắn `warehouse{ id, code, name }`.
- `getLocationMovement(user, id)` (khoảng dòng 266):
  - `TransferOrder.findById(id).select(movementDetailFields)` ([movement-read-fields.js](../../../src/shared/utils/movement-read-fields.js)), kiểm quyền kho và `taskKind`.
  - Đọc song song `StockTransaction.find({ sourceType: 'transfer_orders', sourceId: id })` (lịch sử chuyển) và `movementDisplay([doc], true)`. Hàm sau gắn `warehouse` và, với từng dòng, `fromLocation`, `toLocation` (`warehouse_locations`) và `lot` (`product_batches`).
  - Thêm `performedByName` lấy từ `users.fullName`.
- `locationMovementOptions(user, warehouseId)` (khoảng dòng 332):
  - Không có `warehouseId`: chỉ trả danh sách `warehouses` mà người dùng được phép.
  - Có `warehouseId`: đọc theo chuỗi `warehouse_locations` (đang hoạt động) → `stock_holding_points` của các vị trí đó → `inventory_balances` có `quantityBase > 0`. Tồn ở vị trí đang khóa kiểm kê bị bỏ (`stocktakeLockedLocations`), nhưng vị trí vẫn hiện với `lockedByStocktake`. Sau đó đọc `product_batches`, `products`, `uoms` và `conversions`. Các trường lấy ra theo `optionFields`.

**Các hàm ghi (đều qua `command()`)**

[document-command.js](../../../src/shared/utils/document-command.js) `command(user, code, permission, targetId, input, authorizeReplay, work)` là khung chung cho mọi lệnh ghi:
1. Băm `operationKey = hash(actor, code, idempotencyKey)` và `requestHash = hash(code, targetId, input)`.
2. Mở MongoDB transaction và nạp lại người dùng kèm quyền, rồi `requirePermission`.
3. Nếu `operation_records` đã có `operationKey` này thì trả biên nhận cũ (`replayed: true`). Nếu payload khác đi thì báo xung đột.
4. Gọi `work(session, actor)`, chính là phần nghiệp vụ trong service.
5. Ghi `operation_records`, `audit_logs` (qua `appendAudit`) và `system_events` (thông báo), rồi trả `receipt = { id, version, workflowStatus, operationId, resultRefs, replayed }`. FE nhận đúng object này ở `data` (kiểu `LocationMoveResult`).

| Service | Mã thao tác | Việc làm trong `work` |
|---|---|---|
| `createLocationMovement` (khoảng dòng 234) | `CREATE_RELOCATION` | `requireWarehouseAccess`, lấy mã chứng từ `nextDocumentFields(TransferOrder,'TO',warehouseId)`, tạo `TransferOrder{ workflowStatus:'OPEN', version:1, header{ warehouseId, taskKind:'RELOCATE', assignedTo, reason }, items: relocationItems(...) }` |
| `editLocationMovement` (khoảng dòng 408) | `EDIT_RELOCATION` | `checkVersion(expectedVersion)`, chỉ người lập, chỉ khi `OPEN`, dựng lại `items` bằng `relocationItems` (giữ ID dòng cũ khi trùng nguồn/đích/đóng gói), `saveVersion` |
| `cancelLocationMovement` (khoảng dòng 439) | `CANCEL_RELOCATION` | chỉ người lập, chỉ khi `OPEN`/`PARTIAL`, `guardLocations`, đặt `CANCELLED` kèm `cancelReason`, `cancelledBy`, `cancelledAt`. Phần đã chuyển giữ nguyên |
| `confirmLocationMovement` (khoảng dòng 469) | `CONFIRM_RELOCATION` | xem bên dưới |

`relocationItems(user, warehouseId, input, session, excludeTaskId, previous)` (khoảng dòng 131) kiểm từng dòng:
- `sourceContext(sourceBalanceId)` nạp `inventory_balances` → `stock_holding_points` → `product_batches` → `products` → `warehouse_locations`. Tồn phải thuộc kho, sản phẩm còn hoạt động, lô đã `VERIFIED`, và `version` của tồn phải khớp `sourceBalanceVersion` FE gửi (không khớp thì báo 409 "Tồn nguồn đã thay đổi").
- `locationAt(toLocationId, warehouseId, [RECEIVING, STORAGE, STAGING, QUARANTINE, CUSTODY])`: vị trí đích phải thuộc kho, đúng loại và khác vị trí nguồn.
- `makeItem(...)` ([document-items.js](../../../src/shared/utils/document-items.js)) quy đổi `enteredUnit`/`enteredQty` sang `qtyBase` và chụp snapshot tên, đơn vị, quy cách đóng gói.
- `splitPortions(...)` kiểm có tách được đúng lượng từ các phần tồn (thùng nguyên hoặc hàng rời) mà không mở thùng.
- `pendingTaskQuantity(...)`: tổng các lệnh khác đang mở cộng lượng mới không được vượt tồn ("Tồn nguồn đã được lập lệnh khác").
- Lưu `details{ sourceBalanceId, sourceBalanceVersion, fromLocationId, toLocationId, qualityCode, ownerType, ownerId, packagingState? }`.
- Cuối hàm, `guardLocations(...)` tăng `operationVersion` của các vị trí và chặn vị trí đã ngừng hoạt động hoặc đang khóa kiểm kê.

`confirmLocationMovement` là bước duy nhất **làm thay đổi tồn kho**:
1. Kiểm phiên bản, người lập và trạng thái. Mỗi dòng có `0 < actualQtyBase ≤ qtyBase − đã chuyển`. Lượng đã chuyển tính từ các `stock_transactions` cũ có `operation: 'RELOCATE'`.
2. Với mỗi dòng: `sourceContext` lại để kiểm `version` tồn vẫn khớp, cùng lô, chất lượng và chủ hàng; kiểm vị trí đích bằng `locationAt`.
3. `guardLocations` cho cả nguồn và đích.
4. `beginStock(document, actor, 'RELOCATE', input)` tạo một `StockTransaction` mới.
5. Với mỗi dòng: `balanceAt({ type:'LOCATION', locationId: toLocationId }, ...)` tìm hoặc tạo điểm giữ hàng và tồn đích. Sau đó `moveStock(...)` ([stock.js](../../../src/shared/utils/stock.js)) trừ tồn nguồn, cộng tồn đích, chuyển các phần đóng gói, dời phần giữ hàng (`preserveReservations: true`) và thêm một dòng vào `movements[]` (`sourceLineId`, `fromBalanceId`, `toBalanceId`, `quantityBase`, số trước/sau).
6. `verifyCapacity(...)` kiểm sức chứa ô sau khi chuyển. Lưu `posting`.
7. Cập nhật `sourceBalanceVersion` của các dòng theo version tồn mới. Nếu mọi dòng đã đủ thì đặt `CONFIRMED` (ghi `confirmedBy`, `confirmedAt`), nếu chưa thì `PARTIAL`. Gắn `stockTransactionId` rồi `saveVersion`.

### 3.4 Model và collection được dùng

Model lấy từ [src/models/runtime.js](../../../src/models/runtime.js). Mỗi file trong `src/models/` khai báo một collection.

| Model (file) | Collection | Đọc ở | Ghi ở |
|---|---|---|---|
| `TransferOrder` ([transfer-order.model.js](../../../src/models/transfer-order.model.js)), dòng hàng [document-item.schema.js](../../../src/models/document-item.schema.js) | `transfer_orders` | danh sách, chi tiết, mọi lệnh ghi | tạo, sửa, hủy, xác nhận |
| `InventoryBalance` ([inventory-balance.model.js](../../../src/models/inventory-balance.model.js)) | `inventory_balances` | options, tạo/sửa (kiểm tồn), xác nhận | xác nhận (`moveStock`, `balanceAt`) |
| `StockHoldingPoint` ([stock-holding-point.model.js](../../../src/models/stock-holding-point.model.js)) | `stock_holding_points` | options, `sourceContext` | xác nhận (tạo điểm đích nếu chưa có) |
| `StockTransaction` ([stock-transaction.model.js](../../../src/models/stock-transaction.model.js)), dòng [stock-movement.schema.js](../../../src/models/stock-movement.schema.js) | `stock_transactions` | chi tiết (lịch sử), xác nhận (lượng đã chuyển) | xác nhận |
| `WarehouseLocation` ([warehouse-location.model.js](../../../src/models/warehouse-location.model.js)) | `warehouse_locations` | options, hiển thị, `locationAt` | `guardLocations` tăng `operationVersion` |
| `Warehouse` ([warehouse.model.js](../../../src/models/warehouse.model.js)) | `warehouses` | options, hiển thị tên kho | không |
| `ProductBatch` ([product-batch.model.js](../../../src/models/product-batch.model.js)) | `product_batches` | options, hiển thị lô, tìm kiếm | không |
| `Product` ([product.model.js](../../../src/models/product.model.js)) | `products` | options, tìm kiếm | không |
| `Uom`, `Conversion` ([uom.model.js](../../../src/models/uom.model.js), [conversion.model.js](../../../src/models/conversion.model.js)) | `uoms`, `conversions` | options, `makeItem` | không |
| `User` ([user.model.js](../../../src/models/user.model.js)) | `users` | `authenticate`, `command`, tên người chuyển | không |
| `StockReservation` | `stock_reservations` | `moveStock` | `moveStock` (dời phần giữ hàng sang tồn đích) |
| `StocktakeLocationLock` | `stocktake_location_locks` | options, `guardLocations` | không |
| `OperationRecord`, `AuditLog`, `SystemEvent` ([operation-record.model.js](../../../src/models/operation-record.model.js), [audit-log.model.js](../../../src/models/audit-log.model.js), [system-event.model.js](../../../src/models/system-event.model.js)) | `operation_records`, `audit_logs`, `system_events` | `command` (kiểm gửi lại) | mọi lệnh ghi |

## 4. Đi từng thao tác từ đầu tới cuối

### 4.1 Mở danh sách `/location-moves`
1. `LiveLocationMovesListPage` → `useGetLiveLocationMovesQuery(controls.query)`.
2. `GET /api/location-movements?view=summary&page=1&limit=20[&warehouseId&status&from&to&q]`.
3. `authenticate` → `checkPermission('stock_relocation:read')` → `validate(listSchema)` → `controller.list` → `listLocationMovements`.
4. Aggregate trên `transfer_orders` (lọc `RELOCATE` và kho được phép) rồi gắn tên kho từ `warehouses`.
5. `{ success, data: { items, total, summary, ... } }` → `presentMoveSummary` → `MovementList` vẽ bảng.

### 4.2 Mở chi tiết `/location-moves/:id`
1. `useGetLiveLocationMoveQuery(id)` → `GET /api/location-movements/:id`.
2. `checkPermission('stock_relocation:read')` → `validate(detailSchema)` → `controller.detail` → `getLocationMovement`.
3. Đọc `transfer_orders`, `stock_transactions`, `warehouse_locations`, `product_batches`, `warehouses` và `users`.
4. `presentMove` tính Đã chuyển và Còn lại, rồi bảng và lịch sử được vẽ.

### 4.3 Tạo đơn `/location-moves/create`
1. `MoveForm` → `GET /api/location-movements/options` (danh sách kho), rồi `GET /api/location-movements/options?warehouseId=...` (vị trí và tồn). Cả hai đi qua `checkPermission('stock_relocation:create')` → `locationMovementOptions` → `presentMoveOptions`.
2. Bấm lưu → `POST /api/location-movements` với `{ idempotencyKey, warehouseId, reason, lines[] }`.
3. `validate(createSchema)` → `controller.create` → `createLocationMovement` → `command('CREATE_RELOCATION')` → `relocationItems` → lưu `TransferOrder` trạng thái `OPEN`. **Tồn chưa đổi.**
4. Kết quả 201 `{ data: { id, version: 1, workflowStatus: 'OPEN', replayed: false } }` → `navigate('/location-moves/' + id)`. Tag `NativeStock` bị xóa nên danh sách và options được tải lại.

### 4.4 Sửa đơn `/location-moves/:id/edit`
1. Tải chi tiết (4.2) và options (4.3), form điền lại các dòng.
2. `PATCH /api/location-movements/:id` với `{ idempotencyKey, reason, lines, expectedVersion }`.
3. `editLocationMovement`: phải là người lập, đơn còn `OPEN` và `version` khớp (lệch thì 409). Hàm dựng lại `items` rồi `version + 1`.

### 4.5 Xác nhận số lượng chuyển (trên trang chi tiết)
1. `MoveActions` (nút "Xác nhận chuyển") → `POST /api/location-movements/:id/confirm` với `{ expectedVersion, idempotencyKey, lines[{ lineId, actualQtyBase }] }`; giao diện gửi đủ lượng còn lại của mọi dòng.
2. `checkPermission('stock_relocation:confirm')` → `confirmLocationMovement`. Hàm **chuyển tồn** từ ô nguồn sang ô đích trong một transaction và ghi `stock_transactions`.
3. Trạng thái `PARTIAL` (còn thiếu) hoặc `CONFIRMED` (đủ) → `onDone` → `refetch()` chi tiết.

### 4.6 Hủy phần còn lại
1. `MoveActions` → `POST /api/location-movements/:id/cancel` với `{ expectedVersion, idempotencyKey, reason }`.
2. `cancelLocationMovement` → `CANCELLED`. Hàng đã chuyển ở các lần trước vẫn nằm ở ô đích. Phần chưa chuyển không còn bị lệnh giữ.

## 5. Trạng thái và quy tắc cần nhớ

- `OPEN` → (xác nhận một phần) `PARTIAL` → (xác nhận đủ) `CONFIRMED`. `OPEN`/`PARTIAL` → `CANCELLED`. Chỉ `OPEN` mới sửa được.
- Chỉ **người lập** được sửa, xác nhận hoặc hủy. Quyền kho kiểm ở BE bằng `requireWarehouseAccess`. FE chỉ ẩn hoặc hiện nút.
- Mọi lệnh ghi cần `idempotencyKey`. Sửa, xác nhận và hủy cần thêm `expectedVersion` (khóa lạc quan).
- Không tự mở thùng. Hàng thùng nguyên chỉ chuyển theo bội số của số viên một thùng.
- Vị trí đang khóa kiểm kê không làm nguồn hoặc đích được.

## 6. Kiểm thử liên quan

- BE (`test/`): `LocationMovement.unit.test.js`, `LocationMovement.integration.test.js`, `LocationMovement.system.test.js`, `location-movement-partial.integration.test.js`, `location-movements.test.js`; kịch bản local `check-bf03-local.mjs`. Cách chạy cơ sở dữ liệu thử ở [HIEUDT_LOCAL_TESTS.md](HIEUDT_LOCAL_TESTS.md) và dữ liệu mẫu ở [BF03_SEED.md](BF03_SEED.md).
- FE: `test/features/location-moves/live/MoveForm.test.tsx`, `test/features/location-moves/live/MoveActions.test.tsx` (thư mục `test/` ở gốc repo frontend).

Tài liệu này chỉ mô tả code hiện có. Khi viết, chưa có test nào được chạy riêng cho nó.
