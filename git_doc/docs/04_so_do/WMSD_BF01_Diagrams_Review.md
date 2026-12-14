# BF-01 · Hướng dẫn đọc sơ đồ lớp và sơ đồ tuần tự

16 trang đầu gồm 3 sơ đồ lớp và 13 sơ đồ tuần tự về yêu cầu bổ sung, đơn mua, nhập kho, cất hàng và đảo phiếu. Các UC-40 và UC-42 ở đây mô tả riêng nhập mua. Trang 17–26 trình bày đơn bán `SIMPLE` và phiếu xuất trực tiếp. [Sơ đồ Draw.io](WMSD_BF01_Diagrams.drawio) · [Danh mục UC trong Report 3](https://docs.google.com/document/d/1zXQlY6GgDUF1i519aKDfxMrgX1emym3GEW9T9Os1RhI/edit?tab=t.0#heading=h.ejkmr4q2z58t)

## Luồng nhập kho hiện hành

Thủ kho mở form từ PO còn nhận được hoặc chọn tạo phiếu nhập mua trong **Phiếu nhập kho**. Lưu lần đầu tạo ARR và INS ở `DRAFT`. **Nhập kho** ghi GR vào `STAGING` và mở việc cất hàng khi đủ điều kiện. Khi cần sửa sai sau ghi nhập, dùng UC-42 để đảo GR rồi lập nháp mới theo UC-37 nếu PO còn nhận được.

Danh sách gọi `GET /api/goods-receipts?includePurchaseDrafts=true`. Dòng có `draftSource = INSPECTION` mở nháp hoặc nháp đã hủy tại `/receipts/purchase/:id`. Dòng GR mở chi tiết tại `/receipts/:id`. Bộ lọc trạng thái hiển thị nháp còn hiệu lực trong `DRAFT` và nháp đã hủy trong `CANCELLED`. Sau khi nhập thành công, danh sách hiển thị GR `POSTED` thay cho nháp đã xác nhận. [Danh sách FE](../../../../fe/src/features/receipts/list/ReceiptsListPage.tsx) · [Lớp đọc gộp BE](../../../src/modules/goods-receipts/goods-receipt.service.js#L294)

Lệnh Nhập kho ghi tất cả thay đổi trong một transaction. [API và trạng thái hiển thị hiện hành](../08_api/GOODS_RECEIPTS.md#phiếu-nhập-kho-theo-po).

## Mục lục

| Trang | Nhóm |
| --- | --- |
| 1–5 | [Yêu cầu bổ sung](#yeu-cau-bo-sung) |
| 6–12 | [Đơn mua](#don-mua) |
| 13–16 | [Nhập mua và ghi tồn](#nhap-mua-va-ghi-ton) |
| 17–26 | [Đơn bán SIMPLE và xuất kho bán hàng](#so-simple-va-xuat-kho) |

## Quy ước đọc các đường nối

Đọc các điều kiện, ngoại lệ và quy tắc nghiệp vụ ở phần giải thích ngay dưới sơ đồ tương ứng.

| Ký hiệu trên hình | Cách đọc và lý do dùng |
| --- | --- |
| Sơ đồ lớp, nét đứt đầu mũi tên mở | **Phụ thuộc**. A gọi B, dùng dữ liệu B hoặc đọc/ghi model B. Mũi tên đi từ bên dùng sang bên được dùng. Dùng cho router → controller → service và cho service → model, vì quan hệ đó phát sinh khi thực thi. Hai kiểu khoảng cách gạch trên file đều cùng nghĩa. |
| Sơ đồ lớp, nét liền đầu mở | **Liên kết dữ liệu có hướng**. Hướng chỉ phía mà đối tượng đầu nguồn có thể lần tới từ trường ID hoặc danh sách nguồn đã lưu. Mỗi nhãn bội số nằm ở đầu đối tượng được đếm: `1` đúng một, `0..1` tùy chọn tối đa một, `0..*` có thể chưa có hoặc có nhiều, `1..*` ít nhất một. Bội số áp dụng trong phạm vi nghiệp vụ ghi rõ bên dưới. `ref` Mongoose và ID đa hình cần service kiểm nguồn, trạng thái và phạm vi khi xử lý. |
| Sơ đồ lớp, hình thoi đen | **Hợp thành**. Đầu có hình thoi chứa phần tử nhúng của đầu còn lại. Ở trang 13, hai mảng nhúng xuất hiện trong ngăn thuộc tính của lớp chứa. |
| Góc gấp, đường cong và cầu vượt nhỏ ở điểm giao | Các đoạn bẻ góc phục vụ bố cục. Cầu vượt cho biết hai đường đi qua nhau. Chỉ đầu mút được gắn vào một hộp mới tạo liên kết. |
| Sơ đồ tuần tự, nét liền ngang đầu đặc | **Lời gọi hoặc thao tác**. Người dùng thao tác trên UI, UI gửi HTTP, controller chuyển vào hàm nghiệp vụ, service gọi service khác hoặc thực hiện đọc/ghi qua model. Mũi tên gập trở lại cùng đường sống biểu thị bước tự xử lý trong cùng service. |
| Sơ đồ tuần tự, nét đứt ngang đầu mở | **Phản hồi**. DB trả dữ liệu/kết quả lưu, service trả kết quả hoặc chuyển lỗi về tầng HTTP, UI hiển thị kết quả cho người dùng. `Saved` là phản hồi ở bước ghi được mô tả. Thành công của cả lệnh còn phụ thuộc commit transaction. `Error response` đại diện cho phản hồi lỗi, mã cụ thể phụ thuộc điểm chặn. |
| Đường dọc nét đứt | Mỗi đường là **đường sống** của một vai trò hoặc thành phần. Đọc thứ tự các thông điệp từ trên xuống. |
| Khung `alt` | Các nhánh loại trừ nhau. Đọc điều kiện `[ ... ]` ở đầu từng nhánh. Vạch ngang nét đứt phân cách hai nhánh trong cùng khung. |
| Khung `opt` | Thực hiện các thông điệp trong khung khi điều kiện `[ ... ]` thỏa. Trang 7 lồng `alt` kiểm điều kiện phát hành trong `opt` mở PO nháp. Trang 14 đặt Hủy nháp trong một `opt` riêng và lồng các nhánh kiểm tra, ghi nhập và rollback trong `opt` Nhập kho. |
| Khung `loop` | Lặp nhóm thông điệp trong khung theo điều kiện `[ ... ]`. Trang 16 trừ số dư theo từng movement gốc theo thứ tự ngược. Các bước lưu giao dịch đảo và cập nhật chứng từ chạy sau vòng lặp. |

Đọc khung lồng theo điều kiện của nhánh chứa nó. Mỗi trang bắt đầu từ các đường sống. Tên sơ đồ nằm ở tên tab Draw.io và tiêu đề hình trong báo cáo. Trên trang 16, nhãn `[Eligible PO: create a new draft]` dẫn tới bước lập nháp sau khi đảo thành công.

`<<boundary>>`, `<<router>>`, `<<controller>>`, `<<service>>`, `<<utility>>`, `<<entity>>` và `<<embedded>>` chỉ vai trò của thành phần. Lifeline từ tên file dùng PascalCase, bỏ phần mở rộng và thêm dấu `:`, ví dụ `:PurchaseOrderService`. `<<entity>> :PurchaseOrderModel` cho biết thao tác chính đi qua model Mongoose. `<<database>> MongoDB` biểu diễn lưu trữ và có thể nhận mũi tên tóm tắt một thao tác trên nhiều model. Trên sơ đồ lớp, dấu `+` và `-` chỉ thao tác thành phần cung cấp và helper nội bộ. BE dùng module JavaScript, hàm và model Mongoose. Trường vẽ phẳng có thể nằm trong `header`, còn `id` trên hình tương ứng với `_id` lưu hoặc `id` ở DTO.

### Các bước dùng chung được lược trong hình

- UI đi qua Express router, xác thực và validation trước controller. Route có quyền tĩnh kiểm permission bằng middleware, còn RR cancel chọn permission trong command. Các vai trò ghi trên hình đại diện luồng điển hình theo quyền mặc định. Backend còn xét quyền hiệu lực, người tạo, kho và trạng thái theo từng lệnh. Các nhãn mã UC trong seed có phiên bản khác danh mục 4.2, nên khi rà quyền dùng mã permission và nơi kiểm. [Route gắn module][mount], [quyền mặc định][permissions], [scope nhận mua][purchase-core].
- Các lệnh ghi đi qua `command()` với transaction, nạp lại actor, kiểm quyền, khóa phiên bản theo nghiệp vụ và xử lý gửi lặp bằng `OperationRecord`. Lệnh hợp lệ ghi dữ liệu nghiệp vụ, audit và sự kiện trong cùng transaction. RR tạo truyền `creationKey`, còn đa số lệnh tiếp theo dùng `operationKey`. Các `GET` kiểm tra trước chỉ đọc, vì vậy các lệnh ghi phải rà lại điều kiện ngay khi thực thi. [Command dùng chung][command], [transaction][transaction], [validation RR][rr-val], [validation nhận mua][rec-val].
- Đường tham chiếu nguồn dùng `_id` chuẩn của chứng từ. Chứng từ lịch sử có thể dùng ObjectId và mã phiếu riêng. Trạng thái, quyền, đơn vị và lượng khả dụng là các điều kiện độc lập. Tham chiếu hợp lệ về mặt schema vẫn cần được đối chiếu khi thực thi. [Định danh chứng từ](../08_api/DOCUMENT_IDENTITIES.md), [phân giải chứng từ mua][purchase-core].
- RR là yêu cầu bổ sung, PO là đơn mua, ARR là hồ sơ hàng đến, INS là phiếu kiểm nhận, GR trong các hình này là phiếu nhập mua, NCC là nhà cung cấp. `STORE` chỉ tồn thuộc sở hữu cửa hàng. Đường dữ liệu hoặc thao tác với MongoDB trước khi post có thể chỉ ghi chứng từ, snapshot hoặc số lượng cam kết. Mốc ghi tồn được nêu ở từng hình.

<a id="yeu-cau-bo-sung"></a>

## Yêu cầu bổ sung

### 01 · 1.1.1 RR Class

```mermaid
---
config:
  theme: base
  themeVariables:
    background: "#FFFFFF"
    mainBkg: "#FFFFFF"
    primaryColor: "#FFFFFF"
    secondaryColor: "#FFFFFF"
    tertiaryColor: "#FFFFFF"
    primaryBorderColor: "#000000"
    secondaryBorderColor: "#000000"
    tertiaryBorderColor: "#000000"
    primaryTextColor: "#000000"
    secondaryTextColor: "#000000"
    tertiaryTextColor: "#000000"
    textColor: "#000000"
    lineColor: "#000000"
    edgeLabelBackground: "#FFFFFF"
    actorBkg: "#FFFFFF"
    actorBorder: "#000000"
    actorTextColor: "#000000"
    actorLineColor: "#000000"
    signalColor: "#000000"
    signalTextColor: "#000000"
    labelBoxBkgColor: "#FFFFFF"
    labelBoxBorderColor: "#000000"
    labelTextColor: "#000000"
    loopTextColor: "#000000"
    activationBorderColor: "#000000"
    activationBkgColor: "#FFFFFF"
    sequenceNumberColor: "#FFFFFF"
    classText: "#000000"
    classBkg: "#FFFFFF"
  class:
    hideEmptyMembersBox: true
---

classDiagram
    direction TB
    class ReplenishmentController["#60;#60;controller#62;#62;<br/>ReplenishmentController"]
    class ReplenishmentController {
        +options(req, res) : void
        +lotOptions(req, res) : void
        +evaluate(req, res) : void
        +listReplenishments(req, res) : void
        +getReplenishment(req, res) : void
        +create(req, res) : void
        +update(req, res) : void
        +submit(req, res) : void
        +review(req, res) : void
        +cancel(req, res) : void
        +submissions(req, res) : void
        +submission(req, res) : void
        +close(req, res) : void
    }
    class ReplenishmentCommands["#60;#60;service#62;#62;<br/>ReplenishmentCommands"]
    class ReplenishmentCommands {
        +getReplenishmentOptions(user, mode, requestId) : Object
        +getReplenishmentLotOptions(user, query) : Page
        +evaluateReplenishment(user, input) : List~Evaluation~
        +createReplenishment(user, input) : CommandReceipt
        +updateReplenishment(user, id, input) : CommandReceipt
        +submitReplenishment(user, id, input) : CommandReceipt
        +reviewReplenishment(user, id, input) : CommandReceipt
        +cancelReplenishment(user, id, input) : CommandReceipt
        +readRequest(id, user, session) : ReplenishmentRequest
        +requireEditableRequest(user, requestId) : void
        +closeReplenishment(user, id, input) : CommandReceipt
    }
    class ReplenishmentEvaluation["#60;#60;service#62;#62;<br/>ReplenishmentEvaluation"]
    class ReplenishmentEvaluation {
        +evaluateLines(user, input, session, options) : List~Evaluation~
        +resolveSource(line, warehouseId, user, session) : SourceRef
        +availableStock(productId, warehouseId, lotId, session) : Decimal
        +reviewRequired(evaluations, message, invalidLines) : ApiError
        -openRequests(user, productId, warehouseId, excludeId, session) : Object
        -incomingPurchaseOrders(productId, warehouseId, excludeId, session) : List
        -otherWarehouseOptions(user, productId, warehouseId, lotId, session) : Object
    }
    class ReplenishmentService["#60;#60;service#62;#62;<br/>ReplenishmentService"]
    class ReplenishmentService {
        +listReplenishments(user, query) : Page
        +getReplenishment(user, id) : Object
        +listReplenishmentSubmissions(user, id, query) : Page
        +getReplenishmentSubmission(user, id, version) : Object
    }
    class ReplenishmentSources["#60;#60;service#62;#62;<br/>ReplenishmentSources"]
    class ReplenishmentSources {
        +getReplenishmentSourceOptions(user, query) : Page
    }
    class ReplenishmentRequest["#60;#60;entity#62;#62;<br/>ReplenishmentRequest"]
    class ReplenishmentRequest {
        +id : DocumentIdentity
        +documentNo : String
        +workflowStatus : WorkflowStatus
        +version : Int
        +warehouseId : ObjectId
        +neededOn : Date
        +triggerReason : String
        +approvedRevision : Int
        +latestDecisionId : ObjectId
        +items : List~ReplenishmentItem~
        +salesOrderId : DocumentIdentity?
        +submissions : List~SubmissionSnapshot~
    }
    class ApprovalHistory["#60;#60;entity#62;#62;<br/>ApprovalHistory"]
    class ApprovalHistory {
        +id : ObjectId
        +subjectType : String
        +subjectId : DocumentIdentity
        +subjectRevision : Int
        +decision : String
        +reason : String
        +itemDecisions : List~ItemDecision~
    }
    class PurchaseOrder["#60;#60;entity#62;#62;<br/>PurchaseOrder"]
    class PurchaseOrder {
        +id : DocumentIdentity
        +workflowStatus : WorkflowStatus
        +replenishmentRequestId : DocumentIdentity?
    }
    class InventoryBalance["#60;#60;entity#62;#62;<br/>InventoryBalance"]
    class InventoryBalance {
        +id : ObjectId
        +quantityBase : Decimal
        +qualityStatus : String
    }
    class Product["#60;#60;entity#62;#62;<br/>Product"]
    class Product {
        +id : ObjectId
        +stockThresholds : List~WarehouseThreshold~
    }
    class SalesOrder["#60;#60;entity#62;#62;<br/>SalesOrder"]
    class Stocktake["#60;#60;entity#62;#62;<br/>Stocktake"]
    ReplenishmentController ..> ReplenishmentCommands
    ReplenishmentController ..> ReplenishmentService
    ReplenishmentController ..> ReplenishmentSources
    ReplenishmentCommands ..> ReplenishmentEvaluation
    ReplenishmentCommands ..> ReplenishmentRequest
    ReplenishmentCommands ..> ApprovalHistory
    ReplenishmentCommands ..> PurchaseOrder
    ReplenishmentCommands ..> SalesOrder
    ReplenishmentEvaluation ..> ReplenishmentRequest
    ReplenishmentEvaluation ..> PurchaseOrder
    ReplenishmentEvaluation ..> InventoryBalance
    ReplenishmentEvaluation ..> Product
    ReplenishmentEvaluation ..> Stocktake
    ApprovalHistory "0..*" --> "1" ReplenishmentRequest
    ReplenishmentRequest "0..1" --> "0..1" ApprovalHistory
    ReplenishmentRequest "0..*" --> "0..1" SalesOrder : header.salesOrderId
```

Controller, command, truy vấn và đánh giá khớp cách tổ chức BE. Command kiểm tra và liên kết RR với SO `SIMPLE` ở tầng chứng từ. Phần đánh giá dùng dữ liệu dòng và tồn kho, gồm nguồn kiểm kê khi có.

| Đường trên hình | Lý do nối và kết quả đối chiếu |
| --- | --- |
| `ReplenishmentController` ⇢ `ReplenishmentCommands`, `ReplenishmentService`, `ReplenishmentSources` | Ba phụ thuộc tương ứng với lệnh ghi/đánh giá và options, truy vấn danh sách/chi tiết/snapshot, và tra nguồn nhu cầu. Controller thật import cả ba. Express router đứng trước controller và được lược khỏi hình. [Controller RR][rr-controller], [router RR][rr-route]. |
| `ReplenishmentCommands` ⇢ `ReplenishmentEvaluation` | Lưu, sửa và gửi lại nháp cần tính lại lượng thiếu và đối chiếu cảnh báo với dữ liệu hiện hành. `commands` gọi `evaluateLines()` và dùng `reviewRequired()` khi cần trả lỗi kèm đánh giá. [Khâu dựng dòng và đánh giá][rr-items]. |
| `ReplenishmentCommands` ⇢ `ReplenishmentRequest`, `ApprovalHistory`, `PurchaseOrder` | RR là đối tượng lưu và đổi trạng thái, ApprovalHistory ghi quyết định duyệt, PO dùng chặn sửa/hủy RR đã liên kết. Mỗi phụ thuộc mô tả thao tác trong code. [Command RR][rr-create], [duyệt và hủy RR][rr-review]. |
| `ReplenishmentCommands` ⇢ `SalesOrder` | Khi có `salesOrderId`, lệnh đọc SO `SIMPLE` ở `DRAFT`, kiểm quyền thao tác và phối hợp việc lập RR hiện hành với các lệnh đồng thời trên SO. [Liên kết SO][rr-so]. |
| `ReplenishmentEvaluation` ⇢ `ReplenishmentRequest`, `PurchaseOrder`, `InventoryBalance`, `Product` | RR đang mở và PO đang về giải thích phần nhu cầu đã có nguồn; số dư cho biết tồn hiện hành; sản phẩm mang ngưỡng theo kho và đặc tính quy đổi. Truy vấn chi tiết còn đi qua phiếu nhập/giữ chỗ để tính số thực. [Đánh giá RR][rr-eval]. |
| `ReplenishmentEvaluation` ⇢ `Stocktake` | Với `STOCKTAKE_LOW_STOCK`, hàm đọc `Stocktake` và kiểm kho, trạng thái đã chốt và sản phẩm. [Schema nguồn][rr-val], [resolveSource][rr-source]. |
| `ApprovalHistory` → `ReplenishmentRequest` (`0..*` / `1`) | Mỗi quyết định cho một RR có `subjectType`, `subjectId` và `subjectRevision` chỉ đến phiên bản được xét. Từ phía RR có thể truy lịch sử theo các khóa này. Bội số `1` áp dụng cho phần ApprovalHistory của RR, vì collection còn dùng được cho nhiều loại đối tượng. [Model phê duyệt][approval-model], [ghi quyết định][rr-review]. |
| `ReplenishmentRequest` → `ApprovalHistory` (`0..1` / `0..1`) | `header.latestDecisionId` đưa từ RR sang quyết định gần nhất cho màn hình đọc. `0..1` ở đầu quyết định phù hợp vì RR chưa xét có thể thiếu trường. Chiều ngược cũng là `0..1`. Một quyết định được tạo cho một RR và có thể đã được thay bằng quyết định mới hơn trong trường này. [Header RR][rr-header], [gắn quyết định][rr-review]. |

**Lý do bố cục.** Controller ở trên, các nhóm hàm ở giữa, chứng từ và nguồn ở dưới giúp phân biệt phụ thuộc gọi hàm với truy vết dữ liệu. `items`, `submissions` và `itemDecisions` được ghi dạng thuộc tính danh sách. Riêng `submissions[]` là snapshot nhúng của lần gửi, có thể đọc lại theo version. [Model RR][rr-model], [model phê duyệt][approval-model].

**Nguồn của từng dòng RR.** Khi có chứng từ nguồn, code lưu dữ liệu chuẩn hóa ở `items[].details.source` và tham chiếu ở `items[].sources[]`. Kiểu chứng từ và ID xác định đích tham chiếu cho từng dòng. Dòng thủ công hoặc theo ngưỡng có thể thiếu chứng từ nguồn. [Ghi nguồn từng dòng][rr-items], [schema nguồn][rr-source-model].

RR từ SO lưu `header.salesOrderId` ở header, bên cạnh các nguồn theo từng dòng. Một SO có thể có nhiều RR lịch sử. Index giới hạn tối đa một RR hiện hành cho mỗi SO. Các trạng thái tham gia index là `DRAFT`, `SUBMITTED`, `APPROVED` và `CLOSED`. [Header RR][rr-header] · [Index RR][rr-index]

### 02 · 1.1.2.1 Create Replenishment Request

```mermaid
---
config:
  theme: base
  themeVariables:
    background: "#FFFFFF"
    mainBkg: "#FFFFFF"
    primaryColor: "#FFFFFF"
    secondaryColor: "#FFFFFF"
    tertiaryColor: "#FFFFFF"
    primaryBorderColor: "#000000"
    secondaryBorderColor: "#000000"
    tertiaryBorderColor: "#000000"
    primaryTextColor: "#000000"
    secondaryTextColor: "#000000"
    tertiaryTextColor: "#000000"
    textColor: "#000000"
    lineColor: "#000000"
    edgeLabelBackground: "#FFFFFF"
    actorBkg: "#FFFFFF"
    actorBorder: "#000000"
    actorTextColor: "#000000"
    actorLineColor: "#000000"
    signalColor: "#000000"
    signalTextColor: "#000000"
    labelBoxBkgColor: "#FFFFFF"
    labelBoxBorderColor: "#000000"
    labelTextColor: "#000000"
    loopTextColor: "#000000"
    activationBorderColor: "#000000"
    activationBkgColor: "#FFFFFF"
    sequenceNumberColor: "#FFFFFF"
    classText: "#000000"
    classBkg: "#FFFFFF"
  sequence:
    wrap: true
    mirrorActors: false
    actorMargin: 42
    width: 177
    actorFontSize: 13
    messageFontSize: 14
---

sequenceDiagram
    actor Sales as Sales Staff
    participant UI as #60;#60;boundary#62;#62;<br/>:ReplenishmentDraftEditor
    participant Ctl as #60;#60;controller#62;#62;<br/>:ReplenishmentController
    participant RR as #60;#60;service#62;#62;<br/>:ReplenishmentCommands
    participant Model as #60;#60;entity#62;#62;<br/>:ReplenishmentRequestModel
    participant DB as #60;#60;database#62;#62;<br/>MongoDB
    Sales->>UI: Save draft or send for review
    UI->>Ctl: Send request to create a replenishment request
    Ctl->>RR: createReplenishment()
    opt salesOrderId supplied
        RR->>DB: Check linked SO is SIMPLE and DRAFT
    end
    alt Request can be saved
        RR->>Model: Save RR DRAFT or SUBMITTED
        Model->>DB: Write document
        RR-->>Ctl: RR command receipt
        Ctl-->>UI: 201 Created / 200 on replay
    else Operation rejected
        RR-->>Ctl: Validation error or 409 conflict
        Ctl-->>UI: Error response
    end
```

Sales dùng form RR để đánh giá số lượng, xem cảnh báo và chọn lưu nháp hoặc gửi duyệt. Lệnh tạo tiếp tục kiểm tra kho, dữ liệu dòng và cảnh báo. Với dòng có cảnh báo bắt buộc, người lập phải xác nhận nhu cầu và nhập lý do. `SAVE_DRAFT` lưu `DRAFT`. `SUBMIT` lưu `SUBMITTED` và snapshot gửi duyệt trên cùng RR. Người lập có thể mở RR nháp và gửi duyệt sau qua lệnh riêng. [Form RR][rr-fe] · [Lệnh tạo][rr-create] · [Lệnh gửi nháp][rr-submit]

Khi có `salesOrderId`, lệnh kiểm `sales_order:update`, quyền thao tác trên SO, loại `SIMPLE`, trạng thái `DRAFT` và giới hạn một RR hiện hành. Nếu đã có RR hiện hành, API trả `409`. RR `CANCELLED` hoặc `REJECTED` vẫn giữ liên kết lịch sử và nhường chỗ cho RR thay thế. [Liên kết SO][rr-so] · [Index RR hiện hành][rr-index]

### 03 · 1.1.2.2 Update Replenishment Request

```mermaid
---
config:
  theme: base
  themeVariables:
    background: "#FFFFFF"
    mainBkg: "#FFFFFF"
    primaryColor: "#FFFFFF"
    secondaryColor: "#FFFFFF"
    tertiaryColor: "#FFFFFF"
    primaryBorderColor: "#000000"
    secondaryBorderColor: "#000000"
    tertiaryBorderColor: "#000000"
    primaryTextColor: "#000000"
    secondaryTextColor: "#000000"
    tertiaryTextColor: "#000000"
    textColor: "#000000"
    lineColor: "#000000"
    edgeLabelBackground: "#FFFFFF"
    actorBkg: "#FFFFFF"
    actorBorder: "#000000"
    actorTextColor: "#000000"
    actorLineColor: "#000000"
    signalColor: "#000000"
    signalTextColor: "#000000"
    labelBoxBkgColor: "#FFFFFF"
    labelBoxBorderColor: "#000000"
    labelTextColor: "#000000"
    loopTextColor: "#000000"
    activationBorderColor: "#000000"
    activationBkgColor: "#FFFFFF"
    sequenceNumberColor: "#FFFFFF"
    classText: "#000000"
    classBkg: "#FFFFFF"
  sequence:
    wrap: true
    mirrorActors: false
    actorMargin: 42
    width: 177
    actorFontSize: 13
    messageFontSize: 14
---

sequenceDiagram
    actor Sales as Sales Staff
    participant UI as #60;#60;boundary#62;#62;<br/>:ReplenishmentDraftEditor
    participant Ctl as #60;#60;controller#62;#62;<br/>:ReplenishmentController
    participant RR as #60;#60;service#62;#62;<br/>:ReplenishmentCommands
    participant Model as #60;#60;entity#62;#62;<br/>:ReplenishmentRequestModel
    participant DB as #60;#60;database#62;#62;<br/>MongoDB
    Sales->>UI: Save changes to request
    UI->>Ctl: Send request to update the replenishment request
    Ctl->>RR: updateReplenishment()
    RR->>DB: Load RR and check linked PO
    alt Creator, version and editable state valid, no PO
        RR->>Model: Save draft or resubmit RR
        Model->>DB: Write document
        RR-->>Ctl: Updated RR command receipt
        Ctl-->>UI: 200 OK · show resulting state
    else Operation rejected
        RR-->>Ctl: Update error
        Ctl-->>UI: Error response
    end
```

Chỉ người lập được sửa trong phạm vi kho, với version đúng và chưa có PO liên kết. Sửa RR `DRAFT` lưu nháp. Sửa RR `SUBMITTED` hoặc `APPROVED` đánh giá và gửi duyệt lại, kèm snapshot mới. Trường hợp `APPROVED` xóa hiệu lực duyệt cũ trên RR và giữ quyết định đã ghi trong lịch sử. [Sửa RR][rr-update]

### 04 · 1.1.2.3 Review Replenishment Request

```mermaid
---
config:
  theme: base
  themeVariables:
    background: "#FFFFFF"
    mainBkg: "#FFFFFF"
    primaryColor: "#FFFFFF"
    secondaryColor: "#FFFFFF"
    tertiaryColor: "#FFFFFF"
    primaryBorderColor: "#000000"
    secondaryBorderColor: "#000000"
    tertiaryBorderColor: "#000000"
    primaryTextColor: "#000000"
    secondaryTextColor: "#000000"
    tertiaryTextColor: "#000000"
    textColor: "#000000"
    lineColor: "#000000"
    edgeLabelBackground: "#FFFFFF"
    actorBkg: "#FFFFFF"
    actorBorder: "#000000"
    actorTextColor: "#000000"
    actorLineColor: "#000000"
    signalColor: "#000000"
    signalTextColor: "#000000"
    labelBoxBkgColor: "#FFFFFF"
    labelBoxBorderColor: "#000000"
    labelTextColor: "#000000"
    loopTextColor: "#000000"
    activationBorderColor: "#000000"
    activationBkgColor: "#FFFFFF"
    sequenceNumberColor: "#FFFFFF"
    classText: "#000000"
    classBkg: "#FFFFFF"
  sequence:
    wrap: true
    mirrorActors: false
    actorMargin: 42
    width: 177
    actorFontSize: 13
    messageFontSize: 14
---

sequenceDiagram
    actor Owner as Store Owner
    participant UI as #60;#60;boundary#62;#62;<br/>:ReplenishmentDetailPage
    participant Ctl as #60;#60;controller#62;#62;<br/>:ReplenishmentController
    participant RR as #60;#60;service#62;#62;<br/>:ReplenishmentCommands
    participant Model as #60;#60;entity#62;#62;<br/>:ReplenishmentRequestModel
    participant DB as #60;#60;database#62;#62;<br/>MongoDB
    Owner->>UI: Approve, reject or request revision
    UI->>Ctl: Send request to review the replenishment request
    Ctl->>RR: reviewReplenishment()
    RR->>DB: Read submitted RR and units
    alt Review valid
        RR->>DB: Record approval decision
        RR->>Model: Update RR status
        Model->>DB: Write document
    else Operation rejected
        RR->>RR: Reject invalid state, version or decision
    end
    RR-->>Ctl: Command receipt or error
    Ctl-->>UI: 200 OK or error response
```

Owner duyệt toàn bộ lượng đề nghị qua `APPROVE`, từ chối qua `REJECT` hoặc yêu cầu sửa qua `REVISE`. Kết quả lần lượt là `APPROVED`, `REJECTED` và `DRAFT`. Nhánh yêu cầu sửa giữ cùng mã RR để người lập cập nhật rồi gửi lại. Người duyệt phải khác người lập. Mỗi quyết định hợp lệ ghi `ApprovalHistory`. [Duyệt RR][rr-review] · [Trang chi tiết RR][rr-detail]

### 05 · 1.1.2.4 Cancel Replenishment Request

```mermaid
---
config:
  theme: base
  themeVariables:
    background: "#FFFFFF"
    mainBkg: "#FFFFFF"
    primaryColor: "#FFFFFF"
    secondaryColor: "#FFFFFF"
    tertiaryColor: "#FFFFFF"
    primaryBorderColor: "#000000"
    secondaryBorderColor: "#000000"
    tertiaryBorderColor: "#000000"
    primaryTextColor: "#000000"
    secondaryTextColor: "#000000"
    tertiaryTextColor: "#000000"
    textColor: "#000000"
    lineColor: "#000000"
    edgeLabelBackground: "#FFFFFF"
    actorBkg: "#FFFFFF"
    actorBorder: "#000000"
    actorTextColor: "#000000"
    actorLineColor: "#000000"
    signalColor: "#000000"
    signalTextColor: "#000000"
    labelBoxBkgColor: "#FFFFFF"
    labelBoxBorderColor: "#000000"
    labelTextColor: "#000000"
    loopTextColor: "#000000"
    activationBorderColor: "#000000"
    activationBkgColor: "#FFFFFF"
    sequenceNumberColor: "#FFFFFF"
    classText: "#000000"
    classBkg: "#FFFFFF"
  sequence:
    wrap: true
    mirrorActors: false
    actorMargin: 42
    width: 177
    actorFontSize: 13
    messageFontSize: 14
---

sequenceDiagram
    actor P1 as RR Creator / Store Owner
    participant P2 as #60;#60;boundary#62;#62;<br/>:ReplenishmentDetailPage
    participant P3 as #60;#60;controller#62;#62;<br/>:ReplenishmentController
    participant P4 as #60;#60;service#62;#62;<br/>:ReplenishmentCommands
    participant Model as #60;#60;entity#62;#62;<br/>:ReplenishmentRequestModel
    participant P5 as #60;#60;database#62;#62;<br/>MongoDB
    P1->>P2: Cancel request with reason
    P2->>P3: Send request to cancel the replenishment request
    P3->>P4: cancelReplenishment()
    P4->>P5: Load RR and check linked PO
    P5-->>P4: RR and PO link
    P4->>P4: Check version, reason and cancellation rights
    alt No linked PO, status is DRAFT/SUBMITTED for creator or APPROVED for Owner
        P4->>Model: Save RR CANCELLED
        Model->>P5: Write document
        P5-->>Model: Write result
        Model-->>P4: Saved
        P4-->>P3: cancelled request
        P3-->>P2: 200 OK
        P2-->>P1: Show cancelled request
    else Operation rejected
        P4-->>P3: cancellation error
        P3-->>P2: Error response
        P2-->>P1: Show cancellation error
    end
```

**Khớp ở mức thiết kế.** Detail dùng một endpoint `POST /:id/cancel` cho hai trường hợp được vẽ trong cùng điều kiện: người lập hủy `DRAFT`/`SUBMITTED`, Owner hủy `APPROVED`. Command đọc RR, kiểm PO qua trường liên kết, kiểm version và lý do, rồi ghi `CANCELLED` kèm người/thời điểm hủy. Các nhánh trả lỗi vì cùng nút hủy có thể gặp dữ liệu đổi kể từ lúc mở trang. Lệnh yêu cầu quyền `replenishment_request:update` và đúng người lập khi phiếu ở `DRAFT` hoặc `SUBMITTED`. Hủy phiếu `APPROVED` yêu cầu quyền `replenishment_request:approve`. [Hủy RR][rr-cancel], [router RR][rr-route], [trang chi tiết RR][rr-detail].

Đóng RR là thao tác riêng. Chủ cửa hàng có quyền `replenishment_request:approve` hoặc Kế toán có `purchase_order:create` và `replenishment_request:read` có thể đóng RR `APPROVED` với lý do khi không còn PO `DRAFT` liên kết. [Lệnh đóng RR][rr-close]

<a id="don-mua"></a>

## Đơn mua

Kế toán quản lý PO từ RR. Với PO độc lập, Chủ cửa hàng hoặc Kế toán cần quyền `purchase_order:direct` trong phạm vi kho được phép thao tác. [Quyền mua và nhập](../09_phat_trien/PURCHASE_FLOW_PERMISSIONS.md)

### 06 · 1.2.1 PO Class

```mermaid
---
config:
  theme: base
  themeVariables:
    background: "#FFFFFF"
    mainBkg: "#FFFFFF"
    primaryColor: "#FFFFFF"
    secondaryColor: "#FFFFFF"
    tertiaryColor: "#FFFFFF"
    primaryBorderColor: "#000000"
    secondaryBorderColor: "#000000"
    tertiaryBorderColor: "#000000"
    primaryTextColor: "#000000"
    secondaryTextColor: "#000000"
    tertiaryTextColor: "#000000"
    textColor: "#000000"
    lineColor: "#000000"
    edgeLabelBackground: "#FFFFFF"
    actorBkg: "#FFFFFF"
    actorBorder: "#000000"
    actorTextColor: "#000000"
    actorLineColor: "#000000"
    signalColor: "#000000"
    signalTextColor: "#000000"
    labelBoxBkgColor: "#FFFFFF"
    labelBoxBorderColor: "#000000"
    labelTextColor: "#000000"
    loopTextColor: "#000000"
    activationBorderColor: "#000000"
    activationBkgColor: "#FFFFFF"
    sequenceNumberColor: "#FFFFFF"
    classText: "#000000"
    classBkg: "#FFFFFF"
  class:
    hideEmptyMembersBox: true
---

classDiagram
    direction TB
    class PurchaseOrderCommands["#60;#60;service#62;#62;<br/>PurchaseOrderCommands"]
    class PurchaseOrderCommands {
        +createPurchaseOrder(user, input) : CommandReceipt
        +updatePurchaseOrder(user, id, input) : CommandReceipt
        +confirmPurchaseOrder(user, id, input) : CommandReceipt
        +rescheduleExpectedOn(user, id, input) : CommandReceipt
        +closeRemainder(user, id, input) : CommandReceipt
        +reopenPurchaseOrder(user, id, input) : CommandReceipt
        +cancelPurchaseOrder(user, id, input) : CommandReceipt
        -draftItems(actor, input, session, previous) : Object
        -validateClose(po, lines, session) : void
        +returnPurchaseOrderToDraft(user, id, input) : CommandReceipt
    }
    class PurchaseOrderService["#60;#60;service#62;#62;<br/>PurchaseOrderService"]
    class PurchaseOrderService {
        +purchaseOrderQuantities(po, session) : List~LineQuantity~
        +receivingStatus(quantities) : String
        +reopenable(po, quantities) : Boolean
        +cancelBlocker(po, session) : String
        +openReceivingWorkIds(orders) : Set
        +getPurchaseOrder(user, id) : Object
        +listPurchaseOrders(user, query) : Page
        +listPurchaseOrderSupplierOptions(user, query) : Page
    }
    class ReplenishmentRequest["#60;#60;entity#62;#62;<br/>ReplenishmentRequest"]
    class ReplenishmentRequest {
        +id : DocumentIdentity
        +workflowStatus : WorkflowStatus
        +approvedRevision : Int
        +latestDecisionId : ObjectId
    }
    class ApprovalHistory["#60;#60;entity#62;#62;<br/>ApprovalHistory"]
    class ApprovalHistory {
        +id : ObjectId
        +decision : String
        +itemDecisions : List~ItemDecision~
    }
    class PurchaseOrder["#60;#60;entity#62;#62;<br/>PurchaseOrder"]
    class PurchaseOrder {
        +id : DocumentIdentity
        +documentNo : String
        +workflowStatus : WorkflowStatus
        +version : Int
        +replenishmentRequestId : DocumentIdentity?
        +warehouseId : ObjectId
        +supplierId : ObjectId
        +supplierSnapshot : SupplierSnapshot
        +expectedOn : Date
        +issuedAt : Date
        +approvedRequestRevision : Int
        +closedAt : Date
        +closureReason : String
        +totalAmount : Decimal
        +currency : String
        +items : List~PurchaseOrderItem~
    }
    class Supplier["#60;#60;entity#62;#62;<br/>Supplier"]
    class Supplier {
        +id : ObjectId
        +status : String
    }
    class PurchaseReceipt["#60;#60;entity#62;#62;<br/>PurchaseReceipt"]
    class PurchaseReceipt {
        +id : DocumentIdentity
        +workflowStatus : WorkflowStatus
        +purchaseOrderId : DocumentIdentity
    }
    class GoodsArrival["#60;#60;entity#62;#62;<br/>GoodsArrival"]
    class GoodsArrival {
        +id : DocumentIdentity
        +purchaseOrderId : DocumentIdentity
    }
    class GoodsInspection["#60;#60;entity#62;#62;<br/>GoodsInspection"]
    class GoodsInspection {
        +id : DocumentIdentity
        +workflowStatus : WorkflowStatus
        +arrivalId : DocumentIdentity
    }
    class PurchaseOrderController["#60;#60;controller#62;#62;<br/>PurchaseOrderController"]
    class PurchaseOrderController {
        +list(req, res) : void
        +supplierOptions(req, res) : void
        +get(req, res) : void
        +create(req, res) : void
        +update(req, res) : void
        +confirm(req, res) : void
        +rescheduleExpectedOn(req, res) : void
        +closeRemainder(req, res) : void
        +reopen(req, res) : void
        +cancel(req, res) : void
        +returnToDraft(req, res) : void
    }
    PurchaseOrderCommands ..> PurchaseOrderService
    PurchaseOrderCommands ..> ReplenishmentRequest
    PurchaseOrderCommands ..> ApprovalHistory
    PurchaseOrderCommands ..> PurchaseOrder
    PurchaseOrderCommands ..> Supplier
    PurchaseOrderService ..> PurchaseOrder
    PurchaseOrderService ..> PurchaseReceipt
    PurchaseOrderService ..> GoodsArrival
    PurchaseOrderService ..> GoodsInspection
    PurchaseOrder "0..*" --> "0..1" ReplenishmentRequest
    PurchaseOrder "0..*" --> "1" Supplier
    PurchaseReceipt "0..*" --> "1" PurchaseOrder
    GoodsArrival "0..*" --> "1" PurchaseOrder
    GoodsInspection "1" --> "1" GoodsArrival : arrivalId
    PurchaseOrderController ..> PurchaseOrderService
    PurchaseOrderController ..> PurchaseOrderCommands
```

**Khớp ở mức thiết kế.** Sơ đồ tách nghiệp vụ ghi khỏi truy vấn và gom quanh PO các tham chiếu ảnh hưởng đến số lượng và khả năng hủy.

| Đường trên hình | Lý do nối và kết quả đối chiếu |
| --- | --- |
| `PurchaseOrderController` ⇢ `PurchaseOrderCommands`, `PurchaseOrderService` | Controller chuyển các thao tác ghi tới command và các yêu cầu danh sách, chi tiết, lựa chọn NCC tới service đọc. Router và validation tồn tại trước controller. [Controller PO][po-controller], [router PO][po-route]. |
| `PurchaseOrderCommands` ⇢ `PurchaseOrderService` | Các lệnh gọi lại cách tính lượng PO, điều kiện mở lại và cản trở hủy. Dùng chung phép tính giữa ghi và đọc giúp điều kiện hiển thị tương ứng với kiểm tra khi ghi. [Imports và lệnh PO][po-close]. |
| `PurchaseOrderCommands` ⇢ `ReplenishmentRequest`, `ApprovalHistory`, `PurchaseOrder`, `Supplier` | RR và lịch sử duyệt cấp nguồn/lượng cho dòng PO; NCC phải đang hoạt động; PO là đối tượng tạo hoặc cập nhật. Kho, sản phẩm và quy đổi cũng được đọc trong các helper, hình tập trung vào chứng từ chính. [Dựng PO từ nguồn duyệt][po-draft], [tạo PO][po-create]. |
| `PurchaseOrderService` ⇢ `PurchaseOrder`, `PurchaseReceipt`, `GoodsArrival`, `GoodsInspection` | Service đọc PO, tính lượng từ phiếu nhập `DRAFT`/`POSTED`, tìm dấu vết hàng đến và kiểm nhận đang mở. Nhờ đó PO có thể trả lượng nhận, lượng giữ chỗ nhận và hành động tương ứng. [Truy vấn nhận mua][po-qty]. |
| `PurchaseOrder` → `ReplenishmentRequest` (`0..*` / `0..1`) | Một PO có tối đa một RR nguồn. PO độc lập không có RR. Một RR đã duyệt có thể cấp nguồn cho nhiều PO trong hạn mức cộng dồn theo dòng. Khi hủy PO, hệ thống gỡ liên kết đang hoạt động và giữ `sources[]` để truy nguồn. [Schema PO][po-model], [hủy PO][po-cancel]. |
| `PurchaseOrder` → `Supplier` (`0..*` / `1`) | Đơn mua hiện hành có một NCC, nhiều đơn có thể dùng cùng NCC. `header.supplierId` mang liên kết, `supplierSnapshot` giữ thông tin tại thời điểm ghi. [Header PO][po-header], [kiểm NCC][po-draft]. |
| `PurchaseReceipt` → `PurchaseOrder`; `GoodsArrival` → `PurchaseOrder` (mỗi đường `0..*` / `1`) | Một PO có thể nhận nhiều đợt. Lệnh BF-01 tạo ARR và GR với `header.purchaseOrderId` của PO. `1` ở phía PO áp dụng cho nhánh nhập mua đang xét. Schema dùng thuộc tính tùy chọn trong ngữ cảnh dùng chung hoặc dữ liệu lịch sử. [Lập ARR][inspection-create], [lập GR][inspection-confirm], [header ARR][arrival-header], [header GR][gr-header]. |
| `GoodsInspection` → `GoodsArrival` (`1` / `1`) | Mỗi lần lưu nháp nhập mua mới từ PO tạo một cặp ARR và INS. INS trỏ đến ARR qua `header.arrivalId`. Bội số áp dụng cho cặp chứng từ do luồng nhập mua BF-01 tạo. [Tạo cặp chứng từ][inspection-create] · [Header INS][inspection-header] · [Sơ đồ nhập mua](#nhap-kho-tu-po). |

PO `DIRECT` không cần RR nguồn. Mỗi dòng PO lưu riêng đơn vị đặt hàng và đơn vị tính giá. [Dựng dòng PO][po-draft]

### 07 · 1.2.2.1 Create Purchase Order

```mermaid
---
config:
  theme: base
  themeVariables:
    background: "#FFFFFF"
    mainBkg: "#FFFFFF"
    primaryColor: "#FFFFFF"
    secondaryColor: "#FFFFFF"
    tertiaryColor: "#FFFFFF"
    primaryBorderColor: "#000000"
    secondaryBorderColor: "#000000"
    tertiaryBorderColor: "#000000"
    primaryTextColor: "#000000"
    secondaryTextColor: "#000000"
    tertiaryTextColor: "#000000"
    textColor: "#000000"
    lineColor: "#000000"
    edgeLabelBackground: "#FFFFFF"
    actorBkg: "#FFFFFF"
    actorBorder: "#000000"
    actorTextColor: "#000000"
    actorLineColor: "#000000"
    signalColor: "#000000"
    signalTextColor: "#000000"
    labelBoxBkgColor: "#FFFFFF"
    labelBoxBorderColor: "#000000"
    labelTextColor: "#000000"
    loopTextColor: "#000000"
    activationBorderColor: "#000000"
    activationBkgColor: "#FFFFFF"
    sequenceNumberColor: "#FFFFFF"
    classText: "#000000"
    classBkg: "#FFFFFF"
  sequence:
    wrap: true
    mirrorActors: false
    actorMargin: 42
    width: 177
    actorFontSize: 13
    messageFontSize: 14
---

sequenceDiagram
    actor P1 as Accountant / Owner
    participant P2 as #60;#60;boundary#62;#62;<br/>:CreatePurchaseOrderModal
    participant P3 as #60;#60;boundary#62;#62;<br/>:PurchaseOrderDraftActions
    participant P4 as #60;#60;controller#62;#62;<br/>:PurchaseOrderController
    participant P5 as #60;#60;service#62;#62;<br/>:PurchaseOrderCommands
    participant Model as #60;#60;entity#62;#62;<br/>:PurchaseOrderModel
    participant P6 as #60;#60;database#62;#62;<br/>MongoDB
    P1->>P2: Save an RR-based or DIRECT PO
    P2->>P4: Send request to create a purchase order draft
    P4->>P5: createPurchaseOrder()
    P5->>P6: Load supplier, warehouse, products and RR approval when required
    P6-->>P5: Validated source data
    P5->>P5: Check permission, cumulative RR cap and carton rounding when applicable
    alt Eligible DIRECT or RR source
        P5->>Model: Save PO DRAFT with order unit and price unit
        Model->>P6: Write document
        P6-->>Model: Write result
        Model-->>P5: Saved
        P5-->>P4: draft purchase order
        P4-->>P2: 200 OK
        P2-->>P1: Show draft purchase order
    else Operation rejected
        P5-->>P4: creation error
        P4-->>P2: Error response
        P2-->>P1: Show creation error
    end
    opt An authorized buyer opens the saved DRAFT
        P1->>P3: Issue saved purchase order
        P3->>P4: Send request to confirm the purchase order
        P4->>P5: confirmPurchaseOrder()
        P5->>P6: Load DRAFT PO and relevant master data
        P6-->>P5: PO and source data
        P5->>P5: Recheck source, approval cap if linked, and order lines
        alt Draft still issuable
            P5->>Model: Save PO OPEN with issue timestamp
            Model->>P6: Write document
            P6-->>Model: Write result
            Model-->>P5: Saved
            P5-->>P4: open purchase order
            P4-->>P3: 200 OK
            P3-->>P1: Show open purchase order
        else Operation rejected
            P5-->>P4: issue error
            P4-->>P3: Error response
            P3-->>P1: Show issue error
        end
    end
```

Lifeline `CreatePurchaseOrderModal.tsx` đại diện cho đường tạo PO từ RR. Đường tạo PO độc lập dùng `DirectPurchaseOrderEditor.tsx` và đi vào cùng lệnh tạo PO. Khi mở chi tiết một PO nháp để phát hành, cả hai đường dùng `PurchaseOrderDraftActions.tsx`. [Modal từ RR][po-fe-create-rr] · [Form PO độc lập][po-fe-create-direct] · [Thao tác phát hành][po-fe-actions]

Theo quyền mặc định, Kế toán lập PO từ RR đã duyệt qua `purchase_order:create` và quản lý PO này qua `purchase_order:update`. Kế toán và Chủ cửa hàng lập và quản lý PO độc lập qua `purchase_order:direct`. Với PO từ RR, lệnh kiểm hạn mức cộng dồn theo dòng, revision duyệt và điều kiện làm tròn khi áp dụng. Có thể lập nhiều PO từ một RR trong phạm vi hạn mức đó. [Lệnh tạo PO][po-create] · [Quyền mua và nhập](../09_phat_trien/PURCHASE_FLOW_PERMISSIONS.md)

Sau khi lưu `DRAFT`, người có quyền có thể phát hành qua `POST /api/purchase-orders/:id/confirm`. Hệ thống kiểm lại nguồn và các dòng trước khi ghi `OPEN` và `issuedAt`. [Lệnh phát hành][po-confirm] · [Thao tác phát hành][po-fe-actions]

### 08 · 1.2.2.2 Update Purchase Order

```mermaid
---
config:
  theme: base
  themeVariables:
    background: "#FFFFFF"
    mainBkg: "#FFFFFF"
    primaryColor: "#FFFFFF"
    secondaryColor: "#FFFFFF"
    tertiaryColor: "#FFFFFF"
    primaryBorderColor: "#000000"
    secondaryBorderColor: "#000000"
    tertiaryBorderColor: "#000000"
    primaryTextColor: "#000000"
    secondaryTextColor: "#000000"
    tertiaryTextColor: "#000000"
    textColor: "#000000"
    lineColor: "#000000"
    edgeLabelBackground: "#FFFFFF"
    actorBkg: "#FFFFFF"
    actorBorder: "#000000"
    actorTextColor: "#000000"
    actorLineColor: "#000000"
    signalColor: "#000000"
    signalTextColor: "#000000"
    labelBoxBkgColor: "#FFFFFF"
    labelBoxBorderColor: "#000000"
    labelTextColor: "#000000"
    loopTextColor: "#000000"
    activationBorderColor: "#000000"
    activationBkgColor: "#FFFFFF"
    sequenceNumberColor: "#FFFFFF"
    classText: "#000000"
    classBkg: "#FFFFFF"
  sequence:
    wrap: true
    mirrorActors: false
    actorMargin: 42
    width: 177
    actorFontSize: 13
    messageFontSize: 14
---

sequenceDiagram
    actor P1 as Accountant / Owner
    participant P2 as #60;#60;boundary#62;#62;<br/>:EditPurchaseOrderDraftModal
    participant P3 as #60;#60;controller#62;#62;<br/>:PurchaseOrderController
    participant P4 as #60;#60;service#62;#62;<br/>:PurchaseOrderCommands
    participant Model as #60;#60;entity#62;#62;<br/>:PurchaseOrderModel
    participant P5 as #60;#60;database#62;#62;<br/>MongoDB
    P1->>P2: Save changes to PO draft
    P2->>P3: Send request to update the draft purchase order
    P3->>P4: updatePurchaseOrder()
    P4->>P5: Load PO and source data
    P5-->>P4: PO and source data
    P4->>P4: Check DRAFT, version, source and quantity limits
    alt Editable DRAFT and source is unchanged
        P4->>Model: Save updated PO DRAFT
        Model->>P5: Write document
        P5-->>Model: Write result
        Model-->>P4: Saved
        P4-->>P3: updated draft
        P3-->>P2: 200 OK
        P2-->>P1: Show updated draft
    else Operation rejected
        P4-->>P3: update error
        P3-->>P2: Error response
        P2-->>P1: Show update error
    end
```

Lệnh sửa lưu PO `DRAFT` trong phạm vi kho, version và loại nguồn hiện tại. PO từ RR còn kiểm hạn mức duyệt, còn PO độc lập dùng quyền `purchase_order:direct`. PO `OPEN` đủ điều kiện cần được đưa về nháp trước khi sửa. Mở lại PO `CLOSED` là thao tác khác, xem UC-13. [Sửa PO][po-update] · [Điều kiện đưa về nháp][po-return]

### 09 · 1.2.2.3 Reschedule Purchase Order Expected Date

```mermaid
---
config:
  theme: base
  themeVariables:
    background: "#FFFFFF"
    mainBkg: "#FFFFFF"
    primaryColor: "#FFFFFF"
    secondaryColor: "#FFFFFF"
    tertiaryColor: "#FFFFFF"
    primaryBorderColor: "#000000"
    secondaryBorderColor: "#000000"
    tertiaryBorderColor: "#000000"
    primaryTextColor: "#000000"
    secondaryTextColor: "#000000"
    tertiaryTextColor: "#000000"
    textColor: "#000000"
    lineColor: "#000000"
    edgeLabelBackground: "#FFFFFF"
    actorBkg: "#FFFFFF"
    actorBorder: "#000000"
    actorTextColor: "#000000"
    actorLineColor: "#000000"
    signalColor: "#000000"
    signalTextColor: "#000000"
    labelBoxBkgColor: "#FFFFFF"
    labelBoxBorderColor: "#000000"
    labelTextColor: "#000000"
    loopTextColor: "#000000"
    activationBorderColor: "#000000"
    activationBkgColor: "#FFFFFF"
    sequenceNumberColor: "#FFFFFF"
    classText: "#000000"
    classBkg: "#FFFFFF"
  sequence:
    wrap: true
    mirrorActors: false
    actorMargin: 42
    width: 177
    actorFontSize: 13
    messageFontSize: 14
---

sequenceDiagram
    actor P1 as Accountant / Owner
    participant P2 as #60;#60;boundary#62;#62;<br/>:RescheduleExpectedOnModal
    participant P3 as #60;#60;controller#62;#62;<br/>:PurchaseOrderController
    participant P4 as #60;#60;service#62;#62;<br/>:PurchaseOrderCommands
    participant Model as #60;#60;entity#62;#62;<br/>:PurchaseOrderModel
    participant P5 as #60;#60;database#62;#62;<br/>MongoDB
    P1->>P2: Enter new date and reason
    P2->>P3: Send request to reschedule the expected delivery date
    P3->>P4: rescheduleExpectedOn()
    P4->>P5: Load PO
    P5-->>P4: PO and expected date
    P4->>P4: Check version and date is today or later
    alt PO OPEN or PARTIAL and date valid
        P4->>Model: Save expected date and audit change
        Model->>P5: Write document
        P5-->>Model: Write result
        Model-->>P4: Saved
        P4-->>P3: new expected date
        P3-->>P2: 200 OK
        P2-->>P1: Show new expected date
    else Operation rejected
        P4-->>P3: reschedule error
        P3-->>P2: Error response
        P2-->>P1: Show reschedule error
    end
```

**Khớp ở mức thiết kế.** Modal nhận ngày mới và lý do. Endpoint `POST /:id/expected-on` đọc PO, kiểm version, `OPEN`/`PARTIAL` và ngày theo lịch Asia/Saigon. Nhánh hợp lệ ghi `header.expectedOn` và audit giá trị trước/sau. Vì là thay đổi kế hoạch phần chưa nhận, hình chỉ nối tới PO và dòng audit, lịch sử từng đợt nhận vẫn nằm ở các chứng từ của đợt đó. [Đổi ngày PO][po-reschedule], [modal đổi ngày][po-fe-reschedule].

### 10 · 1.2.2.4 Close Purchase Order Remainder

```mermaid
---
config:
  theme: base
  themeVariables:
    background: "#FFFFFF"
    mainBkg: "#FFFFFF"
    primaryColor: "#FFFFFF"
    secondaryColor: "#FFFFFF"
    tertiaryColor: "#FFFFFF"
    primaryBorderColor: "#000000"
    secondaryBorderColor: "#000000"
    tertiaryBorderColor: "#000000"
    primaryTextColor: "#000000"
    secondaryTextColor: "#000000"
    tertiaryTextColor: "#000000"
    textColor: "#000000"
    lineColor: "#000000"
    edgeLabelBackground: "#FFFFFF"
    actorBkg: "#FFFFFF"
    actorBorder: "#000000"
    actorTextColor: "#000000"
    actorLineColor: "#000000"
    signalColor: "#000000"
    signalTextColor: "#000000"
    labelBoxBkgColor: "#FFFFFF"
    labelBoxBorderColor: "#000000"
    labelTextColor: "#000000"
    loopTextColor: "#000000"
    activationBorderColor: "#000000"
    activationBkgColor: "#FFFFFF"
    sequenceNumberColor: "#FFFFFF"
    classText: "#000000"
    classBkg: "#FFFFFF"
  sequence:
    wrap: true
    mirrorActors: false
    actorMargin: 42
    width: 177
    actorFontSize: 13
    messageFontSize: 14
---

sequenceDiagram
    actor P1 as Accountant / Owner
    participant P2 as #60;#60;boundary#62;#62;<br/>:ClosePurchaseOrderRemainderModal
    participant P3 as #60;#60;controller#62;#62;<br/>:PurchaseOrderController
    participant P4 as #60;#60;service#62;#62;<br/>:PurchaseOrderCommands
    participant P5 as #60;#60;service#62;#62;<br/>:PurchaseOrderService
    participant Model as #60;#60;entity#62;#62;<br/>:PurchaseOrderModel
    participant P6 as #60;#60;database#62;#62;<br/>MongoDB
    P1->>P2: Close quantity in PO line unit with reason
    P2->>P3: Send request to close the remaining purchase order quantity
    P3->>P4: closeRemainder()
    P4->>P6: Read outstanding quantities and receiving drafts
    P6-->>P4: Outstanding and committed quantities
    P4->>P4: Check state, version, unit and uncommitted quantity
    alt Valid quantity and no DRAFT inspection
        P4->>P4: Accumulate short-close quantity on each line
        P4->>P5: Recalculate remainder with purchaseOrderQuantities()
        opt Outstanding is zero on every line
            P4->>P4: Set PO CLOSED
        end
        P4->>Model: Save PO quantities and closure reason
        Model->>P6: Write document
        P6-->>Model: Write result
        Model-->>P4: Saved
        P4-->>P3: remaining quantity and PO status
        P3-->>P2: 200 OK
        P2-->>P1: Show remaining quantity and PO status
    else Operation rejected
        P4-->>P3: closure error
        P3-->>P2: Error response
        P2-->>P1: Show closure error
    end
```

Chốt thiếu kiểm PO `OPEN` hoặc `PARTIAL`, version, đơn vị và lượng chưa cam kết. Lệnh chặn khi PO còn phiếu kiểm nháp. Payload gửi `{poLineId, qty, unit}`. Đơn vị tính theo dòng PO, dùng số thùng cho dòng đặt thùng và đơn vị gốc cho dòng đặt theo đơn vị gốc. Lệnh cộng lượng chốt thiếu vào `cancelledRemainderQtyBase` của từng dòng rồi tính lại phần còn nhận. PO giữ `OPEN` hoặc `PARTIAL` nếu còn lượng nhận. Khi mọi dòng hết lượng nhận, lệnh chuyển PO sang `CLOSED`. [Chốt thiếu PO][po-close] · [Tính lượng PO][po-qty] · [Modal chốt thiếu][po-fe-close]

Với dòng đặt theo thùng, hệ thống dùng quy cách thực nhận để tính số thùng đã nhận. Khi ghi lượng chốt thiếu, hệ thống quy đổi theo hệ số đã lưu trên dòng PO. [Đếm theo dòng PO][po-line-count] · [Ghi lượng chốt thiếu][po-close]

<a id="mo-lai-po"></a>

### 11 · 1.2.2.5 Reopen Purchase Order

```mermaid
---
config:
  theme: base
  themeVariables:
    background: "#FFFFFF"
    mainBkg: "#FFFFFF"
    primaryColor: "#FFFFFF"
    secondaryColor: "#FFFFFF"
    tertiaryColor: "#FFFFFF"
    primaryBorderColor: "#000000"
    secondaryBorderColor: "#000000"
    tertiaryBorderColor: "#000000"
    primaryTextColor: "#000000"
    secondaryTextColor: "#000000"
    tertiaryTextColor: "#000000"
    textColor: "#000000"
    lineColor: "#000000"
    edgeLabelBackground: "#FFFFFF"
    actorBkg: "#FFFFFF"
    actorBorder: "#000000"
    actorTextColor: "#000000"
    actorLineColor: "#000000"
    signalColor: "#000000"
    signalTextColor: "#000000"
    labelBoxBkgColor: "#FFFFFF"
    labelBoxBorderColor: "#000000"
    labelTextColor: "#000000"
    loopTextColor: "#000000"
    activationBorderColor: "#000000"
    activationBkgColor: "#FFFFFF"
    sequenceNumberColor: "#FFFFFF"
    classText: "#000000"
    classBkg: "#FFFFFF"
  sequence:
    wrap: true
    mirrorActors: false
    actorMargin: 42
    width: 177
    actorFontSize: 13
    messageFontSize: 14
---

sequenceDiagram
    actor P1 as Accountant / Owner
    participant P2 as #60;#60;boundary#62;#62;<br/>:ReopenPurchaseOrderModal
    participant P3 as #60;#60;controller#62;#62;<br/>:PurchaseOrderController
    participant P4 as #60;#60;service#62;#62;<br/>:PurchaseOrderCommands
    participant P5 as #60;#60;service#62;#62;<br/>:PurchaseOrderService
    participant Model as #60;#60;entity#62;#62;<br/>:PurchaseOrderModel
    participant P6 as #60;#60;database#62;#62;<br/>MongoDB
    P1->>P2: Reopen closed PO with reason
    P2->>P3: Send request to reopen the purchase order
    P3->>P4: reopenPurchaseOrder()
    P4->>P6: Load PO and receipt quantities
    P6-->>P4: Received and outstanding quantities
    P4->>P5: Check eligibility with purchaseOrderQuantities() and reopenable()
    alt PO CLOSED with outstanding quantity
        alt Any quantity remains received
            P4->>P4: Set PO PARTIAL
        else No quantity remains received
            P4->>P4: Set PO OPEN
        end
        P4->>Model: Save PO and clear closure timestamp
        Model->>P6: Write document
        P6-->>Model: Write result
        Model-->>P4: Saved
        P4-->>P3: reopened purchase order
        P3-->>P2: 200 OK
        P2-->>P1: Show reopened purchase order
    else Operation rejected
        P4-->>P3: reopen error
        P3-->>P2: Error response
        P2-->>P1: Show reopen error
    end
```

**Khớp ở mức thiết kế.** `POST /:id/reopen` đi từ modal đến command rồi dùng service tính lượng thực nhận và lượng còn mở. `alt` ngoài yêu cầu PO `CLOSED` còn lượng chưa nhận, tình huống điển hình là đảo một GR. `alt` trong chọn `PARTIAL` nếu còn lượng nhận, hoặc `OPEN` nếu lượng nhận còn bằng 0. Lệnh xóa `closedAt`, giữ phần đã chốt thiếu. Vì vậy luồng mở lại PO và luồng đảo GR được vẽ ở hai hình riêng. [Tính điều kiện mở lại][po-qty], [mở lại PO][po-reopen], [modal mở lại][po-fe-reopen].

### 12 · 1.2.2.6 Cancel Purchase Order

```mermaid
---
config:
  theme: base
  themeVariables:
    background: "#FFFFFF"
    mainBkg: "#FFFFFF"
    primaryColor: "#FFFFFF"
    secondaryColor: "#FFFFFF"
    tertiaryColor: "#FFFFFF"
    primaryBorderColor: "#000000"
    secondaryBorderColor: "#000000"
    tertiaryBorderColor: "#000000"
    primaryTextColor: "#000000"
    secondaryTextColor: "#000000"
    tertiaryTextColor: "#000000"
    textColor: "#000000"
    lineColor: "#000000"
    edgeLabelBackground: "#FFFFFF"
    actorBkg: "#FFFFFF"
    actorBorder: "#000000"
    actorTextColor: "#000000"
    actorLineColor: "#000000"
    signalColor: "#000000"
    signalTextColor: "#000000"
    labelBoxBkgColor: "#FFFFFF"
    labelBoxBorderColor: "#000000"
    labelTextColor: "#000000"
    loopTextColor: "#000000"
    activationBorderColor: "#000000"
    activationBkgColor: "#FFFFFF"
    sequenceNumberColor: "#FFFFFF"
    classText: "#000000"
    classBkg: "#FFFFFF"
  sequence:
    wrap: true
    mirrorActors: false
    actorMargin: 42
    width: 177
    actorFontSize: 13
    messageFontSize: 14
---

sequenceDiagram
    actor P1 as Accountant / Owner
    participant P2 as #60;#60;boundary#62;#62;<br/>:CancelPurchaseOrderModal
    participant P3 as #60;#60;controller#62;#62;<br/>:PurchaseOrderController
    participant P4 as #60;#60;service#62;#62;<br/>:PurchaseOrderCommands
    participant P5 as #60;#60;service#62;#62;<br/>:PurchaseOrderService
    participant Model as #60;#60;entity#62;#62;<br/>:PurchaseOrderModel
    participant P6 as #60;#60;database#62;#62;<br/>MongoDB
    P1->>P2: Cancel PO with reason
    P2->>P3: Send request to cancel the purchase order
    P3->>P4: cancelPurchaseOrder()
    P4->>P6: Load PO and receiving history
    P6-->>P4: PO and cancellation blockers
    P4->>P5: Check receiving blockers with cancelBlocker()
    alt DRAFT or OPEN and no blocker
        P4->>Model: Cancel PO and clear active RR link
        Model->>P6: Write document
        P6-->>Model: Write result
        Model-->>P4: Saved
        P4-->>P3: cancelled purchase order
        P3-->>P2: 200 OK
        P2-->>P1: Show cancelled purchase order
    else Operation rejected
        P4-->>P3: cancellation error
        P3-->>P2: Error response
        P2-->>P1: Show cancellation error
    end
```

**Khớp ở mức thiết kế.** Modal gọi `POST /:id/cancel`; command tải và kiểm version PO, gọi `cancelBlocker()` vì điều kiện phụ thuộc dữ liệu nhận hàng bên ngoài PO. `DRAFT` hoặc `OPEN` có thể hủy khi chưa chốt thiếu và chưa có ARR hay GR liên kết. Hủy lưu `CANCELLED` và gỡ `replenishmentRequestId`. Code chạm bản ghi RR để phối hợp các lệnh đồng thời và giữ `sources[]` làm lịch sử. Đường `Saved` chỉ biểu thị sau khi chuỗi ghi hợp lệ, nên tránh đọc hình thành việc xóa PO hoặc xóa mọi quan hệ với RR. [Cản trở hủy][po-qty], [hủy PO][po-cancel], [modal hủy][po-fe-cancel].

<a id="nhap-mua-va-ghi-ton"></a>

## Nhập mua và ghi tồn

### 13 · 1.3.1 Purchase Receipt Class

```mermaid
---
config:
  theme: base
  themeVariables:
    background: "#FFFFFF"
    mainBkg: "#FFFFFF"
    primaryColor: "#FFFFFF"
    secondaryColor: "#FFFFFF"
    tertiaryColor: "#FFFFFF"
    primaryBorderColor: "#000000"
    secondaryBorderColor: "#000000"
    tertiaryBorderColor: "#000000"
    primaryTextColor: "#000000"
    secondaryTextColor: "#000000"
    tertiaryTextColor: "#000000"
    textColor: "#000000"
    lineColor: "#000000"
    edgeLabelBackground: "#FFFFFF"
    actorBkg: "#FFFFFF"
    actorBorder: "#000000"
    actorTextColor: "#000000"
    actorLineColor: "#000000"
    signalColor: "#000000"
    signalTextColor: "#000000"
    labelBoxBkgColor: "#FFFFFF"
    labelBoxBorderColor: "#000000"
    labelTextColor: "#000000"
    loopTextColor: "#000000"
    activationBorderColor: "#000000"
    activationBkgColor: "#FFFFFF"
    sequenceNumberColor: "#FFFFFF"
    classText: "#000000"
    classBkg: "#FFFFFF"
  class:
    hideEmptyMembersBox: true
---

classDiagram
    direction LR
    class GoodsInspectionController["#60;#60;controller#62;#62;<br/>GoodsInspectionController"]
    class GoodsInspectionController {
        +createInspection()
        +updateInspection()
        +receiveInspection()
        +cancelInspection()
    }
    class GoodsInspectionService["#60;#60;service#62;#62;<br/>GoodsInspectionService"]
    class GoodsInspectionService {
        +createInspection()
        +updateInspection()
        +receiveInspection()
    }
    class PurchaseReceiptController["#60;#60;controller#62;#62;<br/>PurchaseReceiptController"]
    class PurchaseReceiptController {
        +listPurchaseReceipts()
        +getPurchaseReceipt()
        +postPurchaseReceipt()
        +cancelPurchaseReceipt()
        +getPurchaseReversalPreflight()
        +reversePurchaseReceipt()
    }
    class PurchaseReceiptService["#60;#60;service#62;#62;<br/>PurchaseReceiptService"]
    class PurchaseReceiptService {
        +postReceipt()
        +postReceiptInSession()
    }
    class PurchaseReadService["#60;#60;service#62;#62;<br/>PurchaseReadService"]
    class PurchaseReadService {
        +listDocuments()
        +getDocument()
    }
    class PurchaseCore["#60;#60;utility#62;#62;<br/>PurchaseCore"]
    class PurchaseCore {
        +cancelDraft()
    }
    class StockReversalService["#60;#60;service#62;#62;<br/>StockReversalService"]
    class StockReversalService {
        +reversalPreflight()
        +reverseReceipt()
    }
    class PurchaseOrder["#60;#60;entity#62;#62;<br/>PurchaseOrder"]
    class PurchaseOrder {
        +workflowStatus
    }
    class PurchaseReceipt["#60;#60;entity#62;#62;<br/>PurchaseReceipt"]
    class PurchaseReceipt {
        +purchaseOrderId
        +workflowStatus
        +arrivalId
        +stockTransactionId
        +items
    }
    class GoodsArrival["#60;#60;entity#62;#62;<br/>GoodsArrival"]
    class GoodsArrival {
        +purchaseOrderId
        +workflowStatus
    }
    class GoodsInspection["#60;#60;entity#62;#62;<br/>GoodsInspection"]
    class GoodsInspection {
        +arrivalId
        +workflowStatus
    }
    class StockReversal["#60;#60;entity#62;#62;<br/>StockReversal"]
    class StockReversal {
        +originalTransactionId
        +stockTransactionId
    }
    class StockTransaction["#60;#60;entity#62;#62;<br/>StockTransaction"]
    class StockTransaction {
        +operation
        +reversedTransactionId
        +movements
    }
    class InventoryBalance["#60;#60;entity#62;#62;<br/>InventoryBalance"]
    class InventoryBalance {
        +quantityBase
        +holdingPointId
    }
    class InternalTransferRequirement["#60;#60;entity#62;#62;<br/>InternalTransferRequirement"]
    class InternalTransferRequirement {
        +sourceDocumentId
        +workflowStatus
    }
    class TransferOrder["#60;#60;entity#62;#62;<br/>TransferOrder"]
    class TransferOrder {
        +requirementId
        +workflowStatus
    }
    GoodsInspectionController ..> GoodsInspectionService
    GoodsInspectionService ..> PurchaseReceiptService
    PurchaseReceiptController ..> PurchaseReadService
    PurchaseReceiptController ..> PurchaseReceiptService
    PurchaseReceiptController ..> PurchaseCore
    PurchaseReceiptController ..> StockReversalService
    PurchaseReceiptService ..> PurchaseReceipt
    StockReversalService ..> StockReversal
    StockReversalService ..> InventoryBalance
    PurchaseReceipt "0..*" --> "1" PurchaseOrder
    PurchaseReceipt "0..1" --> "1" GoodsArrival : arrival
    GoodsInspection "0..1" --> "1" GoodsArrival : arrival
    PurchaseReceipt "0..1" --> "0..1" StockTransaction
    StockReversal "0..1" --> "1" PurchaseReceipt : sourceDocument
    StockReversal "0..1" --> "1" StockTransaction : originalTransaction
    StockReversal "0..1" --> "1" StockTransaction : reversalTransaction
    InternalTransferRequirement "0..1" --> "1" PurchaseReceipt
    TransferOrder "0..1" --> "1" InternalTransferRequirement : requirement
`~FENCE`~

Nét đứt với đầu mở đi từ lớp sử dụng đến lớp được sử dụng. Nét liền với đầu mở đi theo hướng tra cứu của tham chiếu đã lưu. Bội số đặt sát đầu lớp được đếm. Ví dụ, `PurchaseReceipt 0..* → 1 PurchaseOrder` nghĩa là mỗi phiếu nhập mua chuẩn thuộc một PO và mỗi PO có thể có nhiều phiếu nhập hoặc chưa có phiếu nào. [OMG UML 2.5.1, mục 7.7.4 và 11.5.4](https://www.omg.org/spec/UML/2.5.1/) · [Ký hiệu đầu nối Draw.io](https://www.drawio.com/docs/diagram-types/uml/class-diagrams/#connectors-styles-for-relationships)

- **Draft and Post Purchase Receipt.** `GoodsInspectionController` chuyển thao tác lưu, sửa và ghi nhập đến `GoodsInspectionService`. Nhánh **Cancel Draft** gọi `PurchaseCore.cancelDraft()` với loại `INSPECTION`. Khi chọn **Post Purchase Receipt** từ form, `GoodsInspectionService.receiveInspection()` gọi `PurchaseReceiptService.postReceiptInSession()` trong cùng transaction. **Goods Receipt List** hoặc PO là đường vào `InspectionFormPage.tsx`. [Controller của form][inspection-controller] · [Lệnh ghi nhập][inspection-receive] · [Hàm ghi trong session][gr-in-session]
- **PurchaseReceiptController.** Controller đọc GR thông qua `PurchaseReadService`, ghi GR đã có bằng `postReceipt()`, hủy GR nháp qua `PurchaseCore.cancelDraft()` với loại `GR_PURCHASE` và gọi `StockReversalService` để kiểm tra và ghi đảo. [Controller phiếu nhập][purchase-controller] · [Service đọc][gr-read] · [Lệnh ghi GR][gr-post]
- **Tham chiếu nhập mua chuẩn.** `GoodsInspection.header.arrivalId` và `PurchaseReceipt.header.arrivalId` trỏ về ARR. Mỗi ARR trong luồng chuẩn có tối đa một INS và sinh tối đa một GR. Mảng `PurchaseReceipt.items` lưu `items[].inspectionId` và `items[].inspectionResultId` để truy về phiếu và dòng kiểm nhận. Mỗi GR có tối đa một giao dịch ghi nhập qua `stockTransactionId`, trống khi còn nháp. [Header INS][inspection-header] · [Lập GR][inspection-confirm] · [Schema GR][gr-model]
- **Confirm Purchase Put-away.** Trong luồng chuẩn, GR có thể chưa sinh việc cất. Khi đủ điều kiện, hệ thống tạo một ITR `PUTAWAY` và một TO. ITR tra GR qua `header.sourceDocumentId`. TO tra ITR qua `header.requirementId`. Mỗi đầu `0..1` mô tả phạm vi cất hàng từ GR mua, trong khi model ITR/TO còn dùng cho các luồng khác. [Tạo việc cất hàng][automatic-putaway] · [Xác nhận cất hàng][putaway-confirm]
- **Reverse Purchase Receipt.** `StockReversal.header.sourceDocument` trỏ tới GR, `header.originalTransactionId` trỏ tới giao dịch ghi nhập và `stockTransactionId` trỏ tới giao dịch đảo khi phiếu đảo đã `POSTED`. Các bội số của hai giao dịch áp dụng cho phiếu đảo nhập mua đã ghi. `StockTransaction.movements` lưu `movements[].fromBalanceId` và `movements[].toBalanceId` để truy về số dư nguồn và đích, tùy chiều tăng hoặc giảm. Service ghi nhập và service đảo đọc hoặc cập nhật `InventoryBalance` qua tiện ích tồn. [Nguồn và giao dịch gốc][reverse-source] · [Giao dịch đảo][reverse-save] · [Movement][movement-model] · [Tiện ích tồn][stock-utils]

<a id="nhap-kho-tu-po"></a>

### 14 · 1.3.2.1 Purchase Receipt Draft and Posting

```mermaid
---
config:
  theme: base
  themeVariables:
    background: "#FFFFFF"
    mainBkg: "#FFFFFF"
    primaryColor: "#FFFFFF"
    secondaryColor: "#FFFFFF"
    tertiaryColor: "#FFFFFF"
    primaryBorderColor: "#000000"
    secondaryBorderColor: "#000000"
    tertiaryBorderColor: "#000000"
    primaryTextColor: "#000000"
    secondaryTextColor: "#000000"
    tertiaryTextColor: "#000000"
    textColor: "#000000"
    lineColor: "#000000"
    edgeLabelBackground: "#FFFFFF"
    actorBkg: "#FFFFFF"
    actorBorder: "#000000"
    actorTextColor: "#000000"
    actorLineColor: "#000000"
    signalColor: "#000000"
    signalTextColor: "#000000"
    labelBoxBkgColor: "#FFFFFF"
    labelBoxBorderColor: "#000000"
    labelTextColor: "#000000"
    loopTextColor: "#000000"
    activationBorderColor: "#000000"
    activationBkgColor: "#FFFFFF"
    sequenceNumberColor: "#FFFFFF"
    classText: "#000000"
    classBkg: "#FFFFFF"
  sequence:
    wrap: true
    mirrorActors: false
    actorMargin: 60
    width: 196
    actorFontSize: 13
    messageFontSize: 14
---

sequenceDiagram
    actor Staff as Warehouse Staff
    participant UI as #60;#60;boundary#62;#62;<br/>:InspectionFormPage
    participant Ctl as #60;#60;controller#62;#62;<br/>:GoodsInspectionController
    participant INS as #60;#60;service#62;#62;<br/>:GoodsInspectionService
    participant GR as #60;#60;service#62;#62;<br/>:PurchaseReceiptService
    participant Model as #60;#60;entity#62;#62;<br/>:GoodsReceiptModel
    participant DB as #60;#60;database#62;#62;<br/>MongoDB
    Staff->>UI: Open from PO or Goods Receipt List and enter lot and received quantity
    alt New draft from a receivable PO
        UI->>Ctl: Send request to save a new purchase receipt draft
        Ctl->>INS: createInspection()
        INS->>INS: Validate PO and quantities
        INS->>DB: Save ARR and INS as DRAFT
        INS-->>Ctl: New INS reference and version
    else Existing draft · draftSource = INSPECTION
        UI->>Ctl: Send request to save changes to the purchase receipt draft
        Ctl->>INS: updateInspection()
        INS->>INS: Validate draft changes
        INS->>DB: Save updated ARR and INS
        INS-->>Ctl: Updated INS reference and version
    end
    Ctl-->>UI: Saved draft reference and version
    opt Post Purchase Receipt selected and draft saved
        UI->>Ctl: Send request to refresh the draft and PO context
        Ctl-->>UI: Draft details and current PO version
        alt Draft and quantity checks pass in UI
            UI->>Ctl: Send request to post the purchase receipt
            Ctl->>INS: receiveInspection()
            INS->>DB: Read INS, ARR, PO and active STAGING
            alt Receiving succeeds
                INS->>DB: Create GR draft, confirm INS and record ARR
                INS->>GR: postReceiptInSession()
                GR->>DB: Receive GOOD/STORE stock at STAGING and check capacity
                GR->>DB: Save stock transaction
                GR->>Model: Set GR POSTED
                Model->>DB: Write document
                GR->>DB: Create eligible put-away tasks and update PO
                GR-->>INS: Posted GR and result references
                INS-->>Ctl: Return INS receipt with GR reference after commit
                Ctl-->>UI: Command receipt with GR reference
                UI->>UI: Open posted GR
            else Operation rejected or writing fails
                opt Transaction fails during posting
                    INS->>DB: Roll back receipt and stock writes
                end
                INS-->>Ctl: Receiving error
                Ctl-->>UI: Error response
                UI->>UI: Show error and keep the saved draft
            end
        else Draft or quantity check fails in UI
            UI->>UI: Keep the saved draft and show validation message
        end
    end
    opt Cancel Draft selected for an existing DRAFT
        Staff->>UI: Enter reason and confirm Cancel Draft
        UI->>Ctl: Send request to cancel the purchase receipt draft
        Ctl->>DB: Via PurchaseCore, set ARR and INS CANCELLED and leave stock unchanged
        DB-->>Ctl: Cancellation result
        Ctl-->>UI: Cancelled draft and reason
        UI-->>Staff: Show cancelled draft in CANCELLED filter
    end
```

**Lưu nháp.** Thủ kho mở form từ PO hoặc từ **Goods Receipt List** (Phiếu nhập kho) và nhập lô, đơn vị, số lượng thực nhận. `createInspection()` kiểm PO còn `OPEN` hoặc `PARTIAL`, kiểm phiên bản, lô, đơn vị, số lượng và số chứng từ giao nếu có. Lệnh tạo một ARR và một INS cùng ở `DRAFT`, lưu lượng đếm theo `GOOD/ACCEPT` và trả tham chiếu INS. Lưu lại một nháp hiện có đi qua `updateInspection()` và cập nhật cả cặp. Lưu nháp giữ nguyên tồn. [Tạo nháp][inspection-create] · [Kiểm dữ liệu dòng][inspection-prepare] · [Sửa nháp][inspection-update].

**Cancel Draft** (Hủy nháp). Kho nhập lý do. Với cặp nháp chuẩn, INS và ARR cùng sang `CANCELLED`, vẫn tra được trên danh sách và tồn giữ nguyên. [Controller hủy nháp][rec-cancel-controller] · [Xử lý hủy][receiving-cancel].

**Post Purchase Receipt** (Nhập kho). Form lưu chứng từ trước, rồi đọc lại bản nháp đã lưu và ngữ cảnh PO để kiểm phiên bản và lượng còn nhận. Nếu thất bại ở bước này, form giữ nháp và báo lỗi. Nếu hợp lệ, form gửi lệnh `receiveInspection()` với phiên bản mới nhất. [Luồng lưu và nhập trên FE][inspection-fe]. `POST /api/goods-inspections/:id/receive` cần quyền `goods_receipt_inspection:post` và `goods_receipt_inspection:update`. `receiveInspection()` kiểm phiên bản, cặp INS/ARR nháp, PO còn nhận được và số chứng từ giao. Lệnh dùng ô `STAGING` đang hoạt động có mã nhỏ nhất trong kho PO. Backend tạo GR `DRAFT` với từng dòng trỏ về dòng PO, ARR và INS, chuyển INS sang `CONFIRMED` và ARR sang `RECORDED`, rồi ghi GR trong cùng session. [Route kiểm nhận][rec-route] · [Lệnh Nhập kho][inspection-receive] · [Chốt kiểm trong session][inspection-confirm]

`PurchaseReceiptService.postReceiptInSession()` ghi tồn `GOOD/STORE`, kiểm sức chứa, lưu giao dịch và GR `POSTED`, tạo ITR/TO khi đủ điều kiện, rồi tính lại PO. PO thành `PARTIAL` nếu còn lượng nhận, `COMPLETED` nếu đã nhận đủ, hoặc `CLOSED` nếu hết lượng chờ và có lượng đã chốt thiếu. Vượt sức chứa làm rollback, giữ INS/ARR ở `DRAFT`. [Ghi tồn và PO][gr-in-session] · [Khung transaction của lệnh][command]

Sau commit, API trả biên nhận thao tác trên INS. FE lấy tham chiếu `goods_receipts` trong `resultRefs` để mở GR. Gửi lại yêu cầu trùng nội dung và khóa thao tác có thể nhận biên nhận đã lưu sau khi qua kiểm tra quyền phát lại. [Biên nhận thao tác][command-receipt] · [FE mở phiếu nhập][inspection-fe-receive]

<a id="cat-hang"></a>

### 15 · 1.3.2.2 Put-away After Purchase Receipt

```mermaid
---
config:
  theme: base
  themeVariables:
    background: "#FFFFFF"
    mainBkg: "#FFFFFF"
    primaryColor: "#FFFFFF"
    secondaryColor: "#FFFFFF"
    tertiaryColor: "#FFFFFF"
    primaryBorderColor: "#000000"
    secondaryBorderColor: "#000000"
    tertiaryBorderColor: "#000000"
    primaryTextColor: "#000000"
    secondaryTextColor: "#000000"
    tertiaryTextColor: "#000000"
    textColor: "#000000"
    lineColor: "#000000"
    edgeLabelBackground: "#FFFFFF"
    actorBkg: "#FFFFFF"
    actorBorder: "#000000"
    actorTextColor: "#000000"
    actorLineColor: "#000000"
    signalColor: "#000000"
    signalTextColor: "#000000"
    labelBoxBkgColor: "#FFFFFF"
    labelBoxBorderColor: "#000000"
    labelTextColor: "#000000"
    loopTextColor: "#000000"
    activationBorderColor: "#000000"
    activationBkgColor: "#FFFFFF"
    sequenceNumberColor: "#FFFFFF"
    classText: "#000000"
    classBkg: "#FFFFFF"
  sequence:
    wrap: true
    mirrorActors: false
    actorMargin: 42
    width: 177
    actorFontSize: 13
    messageFontSize: 14
---

sequenceDiagram
    actor Staff as Warehouse Staff
    participant UI as #60;#60;boundary#62;#62;<br/>:PutawayDialog
    participant Ctl as #60;#60;controller#62;#62;<br/>:PutawayController
    participant Task as #60;#60;service#62;#62;<br/>:PutawayService
    participant Model as #60;#60;entity#62;#62;<br/>:TransferOrderModel
    participant DB as #60;#60;database#62;#62;<br/>MongoDB
    Staff->>UI: Choose STORAGE destinations and quantities
    UI->>Ctl: Send request to confirm the put-away task
    Ctl->>Task: confirmTask()
    Task->>DB: Load TO, ITR, receipt and posted quantities
    alt STAGING stock and STORAGE destinations eligible
        Task->>DB: Move stock to STORAGE and record PURCHASE_PUTAWAY
        Task->>DB: Save ITR OPEN or COMPLETED
        Task->>Model: Save TO PARTIAL or CONFIRMED
        Model->>DB: Write document
        Task-->>Ctl: Put-away progress
        Ctl-->>UI: 200 OK · show progress
    else Operation rejected
        Task-->>Ctl: Validation error
        Ctl-->>UI: Error response
    end
```

Từ việc cất hàng của GR đã ghi, kho gửi lệnh xác nhận PUTAWAY với vị trí `STORAGE` và lượng chuyển. Hệ thống đọc TO, ITR, GR và tồn còn ở `STAGING`, kiểm khóa và sức chứa, rồi ghi `PURCHASE_PUTAWAY`. Có thể cất một phần lượng còn lại. Khi còn hàng chờ cất, TO ở `PARTIAL` và ITR ở `OPEN`. Khi cất đủ, TO chuyển `CONFIRMED` và ITR chuyển `COMPLETED`. [Route xác nhận][putaway-route] · [Lập và xác nhận việc cất][putaway-confirm]

Lúc ghi GR, hệ thống mở ITR và TO cho hàng đủ điều kiện. [Tạo việc cất hàng][automatic-putaway]

<a id="dao-phieu-nhap-mua"></a>

### 16 · 1.3.2.3 Reverse Standard Purchase Receipt

```mermaid
---
config:
  theme: base
  themeVariables:
    background: "#FFFFFF"
    mainBkg: "#FFFFFF"
    primaryColor: "#FFFFFF"
    secondaryColor: "#FFFFFF"
    tertiaryColor: "#FFFFFF"
    primaryBorderColor: "#000000"
    secondaryBorderColor: "#000000"
    tertiaryBorderColor: "#000000"
    primaryTextColor: "#000000"
    secondaryTextColor: "#000000"
    tertiaryTextColor: "#000000"
    textColor: "#000000"
    lineColor: "#000000"
    edgeLabelBackground: "#FFFFFF"
    actorBkg: "#FFFFFF"
    actorBorder: "#000000"
    actorTextColor: "#000000"
    actorLineColor: "#000000"
    signalColor: "#000000"
    signalTextColor: "#000000"
    labelBoxBkgColor: "#FFFFFF"
    labelBoxBorderColor: "#000000"
    labelTextColor: "#000000"
    loopTextColor: "#000000"
    activationBorderColor: "#000000"
    activationBkgColor: "#FFFFFF"
    sequenceNumberColor: "#FFFFFF"
    classText: "#000000"
    classBkg: "#FFFFFF"
  sequence:
    wrap: true
    mirrorActors: false
    actorMargin: 42
    width: 177
    actorFontSize: 13
    messageFontSize: 14
---

sequenceDiagram
    actor Staff as Warehouse Staff
    participant UI as #60;#60;boundary#62;#62;<br/>:PurchaseReceiptReverseModal
    participant Ctl as #60;#60;controller#62;#62;<br/>:PurchaseReceiptController
    participant REV as #60;#60;service#62;#62;<br/>:StockReversalService
    participant Model as #60;#60;entity#62;#62;<br/>:GoodsReceiptModel
    participant DB as #60;#60;database#62;#62;<br/>MongoDB
    Staff->>UI: Check whether the receipt can be reversed
    UI->>Ctl: Send request to check reversal eligibility
    Ctl->>REV: reversalPreflight(GR_PURCHASE)
    REV->>DB: Read receipt, stock and blockers
    REV-->>Ctl: Return eligibility and blockers
    Ctl-->>UI: Show reversal eligibility
    opt Eligible and staff confirms
        Staff->>UI: Confirm reversal with reason
        UI->>Ctl: Send request to reverse the receipt
        Ctl->>REV: reverseReceipt(GR_PURCHASE)
        REV->>DB: Recheck versions, permissions and available stock
        alt Reversal succeeds
            loop Each original movement in reverse order
                REV->>DB: Deduct received quantity from STORE balance
            end
            REV->>DB: Verify capacity and save reversal transaction
            REV->>DB: Cancel eligible empty ITR and TO
            REV->>Model: Set GR REVERSED
            Model->>DB: Write document
            REV->>DB: Update PO and save posted reversal
            REV-->>Ctl: Return reversal receipt after commit
            Ctl-->>UI: Show reversal result
        else Operation rejected
            REV-->>Ctl: Reversal error
            Ctl-->>UI: Show error
        end
    end
```

Kho xem kết quả kiểm tra trước trên màn hình và chỉ gửi yêu cầu đảo khi phiếu đủ điều kiện và đã xác nhận. Khi ghi thật, hệ thống kiểm lại quyền đảo/ghi, phiên bản GR và PO, tồn và chứng từ phụ thuộc. [Kiểm tra trước][reverse-preflight] · [Lệnh đảo][gr-reverse] · [Modal đảo GR][gr-reverse-fe]

Với phiếu nhập mua thường, hệ thống duyệt các movement gốc theo thứ tự ngược và trừ đúng lượng đã nhận trên số dư `STORE`. Sau vòng lặp, lệnh kiểm sức chứa, lưu giao dịch đảo, chuyển GR sang `REVERSED`, cập nhật PO và lưu phiếu đảo `POSTED`. [Movement đảo][reverse-movements] · [Lưu kết quả đảo][reverse-save]

Lệnh hủy ITR và TO khi cả hai còn `OPEN` và chưa có dòng công việc. Chứng từ phụ thuộc có thể chặn đảo. PO đã `CLOSED` giữ trạng thái đó. [Điều kiện đảo][reverse-eligible] · [Lưu kết quả đảo][reverse-save]

Khi cần sửa sai phiếu đã ghi, hoàn tất đảo trước rồi [lập nháp mới từ PO](#nhap-kho-tu-po). Nếu PO còn lượng nhận nhưng đang `CLOSED`, dùng [UC-13](#mo-lai-po) để mở lại trước khi tạo nháp. [Điều kiện mở lại PO][po-qty] · [Hướng dẫn nhập kho theo PO](../08_api/GOODS_RECEIPTS.md#phiếu-nhập-kho-theo-po)

<a id="so-simple-va-xuat-kho"></a>

## Đơn bán SIMPLE và xuất kho bán hàng

Trang 17–21 gồm sơ đồ lớp SO và các thao tác lưu nháp, xác nhận, mở lại, hủy và chốt thiếu. Trang 22–26 gồm sơ đồ lớp phiếu xuất và các thao tác lập từ SO, sửa hoặc hủy nháp, ghi xuất. Xác nhận SO cam kết số lượng. Lập phiếu nháp giữ số lượng theo dòng và ô nguồn. Ghi xuất tiêu thụ phần giữ, trừ tồn và cập nhật SO thành `PARTIAL` hoặc `COMPLETED`. [Hợp đồng SO](../08_api/sales-orders/README.md) · [Hợp đồng phiếu xuất](../08_api/GOODS_ISSUES.md#issue-drafts-from-simple-orders)

## Nguồn đối chiếu

Các điều kiện chuyển trạng thái và ghi tồn được giải thích theo từng trang. [Quy tắc nghiệp vụ mua và nhập hàng](../02_nghiep_vu/WMSD_Quy_tac_nghiep_vu_mua_va_nhap_hang.md) ghi chi tiết chính sách nghiệp vụ.

| Trang | HTTP theo thứ tự thao tác trên hình |
| --- | --- |
| 2–5 | `POST /api/replenishments`, `PUT /api/replenishments/:id`, `POST /api/replenishments/:id/review`, `POST /api/replenishments/:id/cancel`. Gửi duyệt dùng `POST /api/replenishments/:id/submit`. |
| 7–12 | `POST /api/purchase-orders` rồi `POST /api/purchase-orders/:id/confirm`. Các trang sau dùng `PUT /api/purchase-orders/:id` hoặc `POST` vào các hậu tố `/:id/expected-on`, `/:id/close-remainder`, `/:id/reopen`, `/:id/cancel`. |
| 14 | `POST /api/purchase-orders/:id/inspections`, `PUT /api/goods-inspections/:id`, `GET /api/goods-inspections/:id` và `GET /api/purchase-orders/:id/inspection-context` khi đọc lại, `POST /api/goods-inspections/:id/receive` hoặc `POST /api/goods-inspections/:id/cancel`. |
| 15 | `POST /api/putaway/tasks/:id/confirm`. |
| 16 | `GET /api/goods-receipts/purchase/:id/reversal-preflight`, `POST /api/goods-receipts/purchase/:id/reverse`. |

[mount]: ../../../src/routes.js#L64
[permissions]: ../../../src/seeds/data/permissions.data.js#L43
[command]: ../../../src/shared/utils/document-command.js#L125
[transaction]: ../../../src/shared/utils/persistence.js#L10
[rr-controller]: ../../../src/modules/replenishments/replenishment.controller.js#L7
[rr-route]: ../../../src/modules/replenishments/replenishment.routes.js#L10
[rr-val]: ../../../src/modules/replenishments/replenishment.validation.js#L136
[rr-items]: ../../../src/modules/replenishments/replenishment.commands.js#L57
[rr-source]: ../../../src/modules/replenishments/replenishment.evaluation.js#L49
[rr-eval]: ../../../src/modules/replenishments/replenishment.evaluation.js#L147
[rr-create]: ../../../src/modules/replenishments/replenishment.commands.js#L433
[rr-update]: ../../../src/modules/replenishments/replenishment.commands.js#L478
[rr-submit]: ../../../src/modules/replenishments/replenishment.commands.js#L531
[rr-review]: ../../../src/modules/replenishments/replenishment.commands.js#L556
[rr-cancel]: ../../../src/modules/replenishments/replenishment.commands.js#L679
[rr-model]: ../../../src/models/replenishment-request.model.js#L23
[rr-header]: ../../../src/models/replenishment-request-header.schema.js#L26
[rr-source-model]: ../../../src/models/replenishment-source.schema.js#L5
[approval-model]: ../../../src/models/approval-history.model.js#L10
[rr-fe]: ../../../../fe/src/features/replenishments/components/ReplenishmentDraftEditor.tsx#L301
[rr-detail]: ../../../../fe/src/features/replenishments/detail/ReplenishmentDetailPage.tsx#L185
[po-controller]: ../../../src/modules/purchase-orders/purchase-order.controller.js#L1
[po-route]: ../../../src/modules/purchase-orders/purchase-order.routes.js#L27
[po-draft]: ../../../src/modules/purchase-orders/purchase-order.commands.js#L37
[po-create]: ../../../src/modules/purchase-orders/purchase-order.commands.js#L352
[po-update]: ../../../src/modules/purchase-orders/purchase-order.commands.js#L394
[po-confirm]: ../../../src/modules/purchase-orders/purchase-order.commands.js#L441
[po-reschedule]: ../../../src/modules/purchase-orders/purchase-order.commands.js#L312
[po-close]: ../../../src/modules/purchase-orders/purchase-order.commands.js#L610
[po-reopen]: ../../../src/modules/purchase-orders/purchase-order.commands.js#L666
[po-cancel]: ../../../src/modules/purchase-orders/purchase-order.commands.js#L732
[po-qty]: ../../../src/modules/purchase-orders/purchase-order.service.js#L66
[po-model]: ../../../src/models/purchase-order.model.js#L57
[po-header]: ../../../src/models/purchase-order-header.schema.js#L8
[po-fe-create-rr]: ../../../../fe/src/features/purchase-orders/components/CreatePurchaseOrderModal.tsx
[po-fe-create-direct]: ../../../../fe/src/features/purchase-orders/create/DirectPurchaseOrderEditor.tsx
[po-fe-actions]: ../../../../fe/src/features/purchase-orders/detail/components/PurchaseOrderDraftActions.tsx
[po-fe-reschedule]: ../../../../fe/src/features/purchase-orders/detail/components/RescheduleExpectedOnModal.tsx
[po-fe-close]: ../../../../fe/src/features/purchase-orders/detail/components/ClosePurchaseOrderRemainderModal.tsx
[po-fe-reopen]: ../../../../fe/src/features/purchase-orders/detail/components/ReopenPurchaseOrderModal.tsx
[po-fe-cancel]: ../../../../fe/src/features/purchase-orders/detail/components/CancelPurchaseOrderModal.tsx
[rec-route]: ../../../src/modules/goods-inspections/goods-inspection.routes.js#L8
[rec-cancel-controller]: ../../../src/modules/goods-inspections/goods-inspection.controller.js#L35
[rec-val]: ../../../src/shared/utils/purchase-validation.js
[purchase-core]: ../../../src/shared/utils/purchase-core.js#L18
[arrival-header]: ../../../src/models/goods-arrival-header.schema.js#L9
[inspection-controller]: ../../../src/modules/goods-inspections/goods-inspection.controller.js
[inspection-header]: ../../../src/models/goods-inspection-header.schema.js#L5
[inspection-create]: ../../../src/modules/goods-inspections/goods-inspection.service.js#L201
[inspection-update]: ../../../src/modules/goods-inspections/goods-inspection.service.js#L244
[inspection-confirm]: ../../../src/modules/goods-inspections/goods-inspection.service.js#L285
[inspection-fe]: ../../../../fe/src/features/inspections/detail/InspectionFormPage.tsx#L504
[gr-model]: ../../../src/models/goods-receipt.model.js#L78
[gr-header]: ../../../src/models/purchase-receipt-header.schema.js#L5
[receiving-cancel]: ../../../src/shared/utils/purchase-core.js#L119
[gr-reverse]: ../../../src/modules/stock-reversals/stock-reversal.service.js#L136
[reverse-preflight]: ../../../src/modules/stock-reversals/stock-reversal.service.js#L111
[gr-reverse-fe]: ../../../../fe/src/features/receipts/detail/PurchaseReceiptReverseModal.tsx#L20
[reversal-header]: ../../../src/models/stock-reversal-header.schema.js#L7
[transaction-model]: ../../../src/models/stock-transaction.model.js#L8
[stock-utils]: ../../../src/shared/utils/stock.js
[movement-model]: ../../../src/models/stock-movement.schema.js#L16
[purchase-controller]: ../../../src/modules/goods-receipts/purchase-receipt.controller.js#L7
[gr-read]: ../../../src/modules/po-receiving/purchase-read.service.js#L396
[gr-post]: ../../../src/modules/goods-receipts/purchase-receipt.service.js#L33
[rr-so]: ../../../src/modules/replenishments/replenishment.commands.js#L412
[rr-index]: ../../../src/models/replenishment-request.model.js#L76
[po-return]: ../../../src/modules/purchase-orders/purchase-order.service.js#L175
[inspection-receive]: ../../../src/modules/goods-inspections/goods-inspection.service.js#L339
[gr-in-session]: ../../../src/modules/goods-receipts/purchase-receipt.service.js#L60
[reversal-model]: ../../../src/models/stock-reversal.model.js#L25
[reverse-movements]: ../../../src/modules/stock-reversals/stock-reversal.service.js#L174
[reverse-source]: ../../../src/modules/stock-reversals/stock-reversal.service.js#L152
[reverse-eligible]: ../../../src/modules/stock-reversals/stock-reversal.service.js#L101
[reverse-save]: ../../../src/modules/stock-reversals/stock-reversal.service.js#L192
[putaway-route]: ../../../src/modules/putaway/putaway.routes.js#L11
[putaway-confirm]: ../../../src/modules/putaway/putaway.service.js#L242
[command-receipt]: ../../../src/shared/utils/document-command.js#L51
[inspection-fe-receive]: ../../../../fe/src/features/inspections/detail/InspectionFormPage.tsx#L614
[rr-close]: ../../../src/modules/replenishments/replenishment.commands.js#L722
[po-line-count]: ../../../src/shared/utils/po-line-count.js
[inspection-prepare]: ../../../src/modules/goods-inspections/goods-inspection.service.js#L83
[automatic-putaway]: ../../../src/modules/putaway/putaway.service.js#L135
