# BF-01 · Hướng dẫn đọc sơ đồ lớp và sơ đồ tuần tự

17 trang đầu gồm 3 sơ đồ lớp và 14 sơ đồ tuần tự về yêu cầu bổ sung, đơn mua, nhập kho, cất hàng và đảo phiếu. Các UC-40 và UC-42 ở đây mô tả riêng nhập mua. Trang 18–28 trình bày đơn bán và phiếu xuất trực tiếp, với hai trang riêng cho tạo và sửa nháp đơn bán. [Sơ đồ Draw.io](WMSD_BF01_Diagrams.drawio) · [Danh mục UC trong Report 3](https://docs.google.com/document/d/1zXQlY6GgDUF1i519aKDfxMrgX1emym3GEW9T9Os1RhI/edit?tab=t.0#heading=h.ejkmr4q2z58t)

## Luồng nhập kho hiện hành

Thủ kho mở form từ PO còn nhận được hoặc chọn tạo phiếu nhập mua trong **Phiếu nhập kho**. [Lưu nháp](#tao-nhap-phieu-nhap-mua) lần đầu tạo ARR và INS ở `DRAFT`. [Nhập kho](#nhap-kho-tu-po) ghi GR vào `STAGING` và mở việc cất hàng khi đủ điều kiện. Khi cần sửa sai sau ghi nhập, dùng UC-42 để đảo GR rồi lập nháp mới theo UC-37 nếu PO còn nhận được.

Danh sách gọi `GET /api/goods-receipts?includePurchaseDrafts=true`. Dòng có `draftSource = INSPECTION` mở nháp hoặc nháp đã hủy tại `/receipts/purchase/:id`. Dòng GR mở chi tiết tại `/receipts/:id`. Bộ lọc trạng thái hiển thị nháp còn hiệu lực trong `DRAFT` và nháp đã hủy trong `CANCELLED`. Sau khi nhập thành công, danh sách hiển thị GR `POSTED` thay cho nháp đã xác nhận. [Danh sách FE](../../../../fe/src/features/receipts/list/ReceiptsListPage.tsx) · [Lớp đọc gộp BE](../../../src/modules/goods-receipts/goods-receipt.service.js#L294)

Lệnh Nhập kho ghi tất cả thay đổi trong một transaction. [API và trạng thái hiển thị hiện hành](../08_api/GOODS_RECEIPTS.md#phiếu-nhập-kho-theo-po).

## Mục lục

| Trang | Nhóm |
| --- | --- |
| 1–5 | [Yêu cầu bổ sung](#yeu-cau-bo-sung) |
| 6–12 | [Đơn mua](#don-mua) |
| 13–17 | [Nhập mua và ghi tồn](#nhap-mua-va-ghi-ton) |
| 18–28 | [Đơn bán và xuất kho bán hàng](#so-simple-va-xuat-kho) |

## Quy ước đọc các đường nối

Đọc các điều kiện, ngoại lệ và quy tắc nghiệp vụ ở phần giải thích ngay dưới sơ đồ tương ứng. Tên lớp, tên thành phần, vai trò và nhãn góc khung UML dùng chữ đậm. Stereotype, thuộc tính, phương thức, bội số, điều kiện và thông điệp dùng nét chữ thường.

| Ký hiệu trên hình | Cách đọc và lý do dùng |
| --- | --- |
| Sơ đồ lớp, nét đứt đầu mũi tên mở | **Phụ thuộc**. A gọi B, dùng dữ liệu B hoặc đọc/ghi model B. Mũi tên đi từ bên dùng sang bên được dùng. Dùng cho router → controller → service và cho service → model, vì quan hệ đó phát sinh khi thực thi.  |
| Sơ đồ lớp, nét liền đầu mở | **Liên kết dữ liệu có hướng**. Hướng chỉ phía mà đối tượng đầu nguồn có thể lần tới từ trường ID hoặc danh sách nguồn đã lưu. Mỗi nhãn bội số nằm ở đầu đối tượng được đếm: `1` đúng một, `0..1` tùy chọn tối đa một, `0..*` có thể chưa có hoặc có nhiều, `1..*` ít nhất một. Bội số áp dụng trong phạm vi nghiệp vụ ghi rõ bên dưới. `ref` Mongoose và ID đa hình cần service kiểm nguồn, trạng thái và phạm vi khi xử lý. |
| Sơ đồ lớp, hình thoi đen | **Hợp thành**. Đầu có hình thoi chứa phần tử nhúng của đầu còn lại. Ở trang 13, hai mảng nhúng xuất hiện trong ngăn thuộc tính của lớp chứa. |
| Góc vuông và cầu vượt nhỏ ở điểm giao | Các đoạn bẻ góc phục vụ bố cục. Cầu vượt cho biết hai đường đi qua nhau. Chỉ đầu mút được gắn vào một hộp mới tạo liên kết. |
| Sơ đồ tuần tự, nét liền ngang đầu đặc | **Lời gọi hoặc thao tác**. Nhãn từ người dùng tới UI và từ UI tới router diễn đạt hành động, ví dụ `Update purchase order draft`. Lời gọi nội bộ có thể dùng tên hàm với cặp ngoặc rỗng hoặc mô tả thao tác đọc/ghi cụ thể. Mũi tên gập về cùng đường sống biểu thị bước tự xử lý. |
| Sơ đồ tuần tự, nét đứt ngang đầu mở | **Phản hồi**. Đọc nhãn theo kết quả bên nhận cần sử dụng. Có thể ghi giá trị như `receiptId`, phép gán như `workflowStatus = POSTED`, kết quả như `Purchase receipt posted` hoặc để trống khi bước trước đã làm rõ kết quả. UI trả kết quả hoặc lý do lỗi về đúng vai trò đã thao tác. Lệnh ghi hoàn tất sau khi giao dịch được ghi thành công. |
| Đường dọc nét đứt | Mỗi vai trò hoặc thành phần có một **đường sống**. Đường sống của actor nằm dưới giữa ký hiệu và tên vai trò. Đọc thông điệp từ trên xuống và theo nhánh có điều kiện phù hợp. Khi có nhiều actor, nhánh đầu chọn vai trò thao tác và nhánh trả về áp dụng cho vai trò đã chọn. |
| Thanh hẹp dọc trên đường sống | Thanh kích hoạt thể hiện khoảng thực hiện một lượt tương tác. Thanh của actor bắt đầu tại thao tác gửi và kết thúc tại phản hồi của nhánh. Thanh chung của actor và các thành phần hệ thống nối liền qua mép khung vào nhánh đầu khi lời gọi tiếp diễn. Nhánh thay thế có đoạn riêng khi lượt kích hoạt thuộc riêng nhánh đó. Thanh của lượt xử lý chung vẫn liền qua khung lồng nếu lượt đó tiếp tục qua các nhánh, như các thanh của trang, router, controller và service ở trang 25. Lifeline nét đứt hiện giữa các lượt độc lập. |
| Khung `alt` | Các nhánh loại trừ nhau. Đọc điều kiện `[ ... ]` ở đầu từng nhánh. Vạch ngang nét đứt phân cách hai nhánh trong cùng khung. |
| Khung `opt` | Thực hiện các thông điệp trong khung khi điều kiện `[ ... ]` thỏa. Trang 7 lồng `alt` kiểm điều kiện phát hành trong `opt` mở PO nháp. Trang 21 dùng một khung `opt` cho việc mở form yêu cầu mua khi Sales đủ điều kiện. |
| Khung `loop` | Lặp nhóm thông điệp trong khung theo điều kiện `[ ... ]`. Trang 17 trừ số dư theo từng movement gốc theo thứ tự ngược. Các bước lưu giao dịch đảo và cập nhật chứng từ chạy sau vòng lặp. |

Đọc khung lồng theo điều kiện của nhánh chứa nó. Mỗi trang bắt đầu từ các đường sống. Tên sơ đồ nằm ở tên tab Draw.io và tiêu đề hình trong báo cáo. Nếu cần lập lại phiếu sau khi đảo ở trang 17, xem trang 14 để đối chiếu điều kiện tạo nháp từ PO.

`<<boundary>>`, `<<router>>`, `<<controller>>`, `<<service>>`, `<<utility>>`, `<<entity>>` và `<<embedded>>` chỉ vai trò của thành phần. Lifeline từ tên file dùng PascalCase, bỏ phần mở rộng và thêm dấu `:`, ví dụ `:PurchaseOrderService`. `<<entity>> :PurchaseOrderModel` cho biết thao tác chính đi qua model Mongoose. Hình trụ `:MongoDB` biểu diễn tầng lưu trữ và có thể nhận mũi tên tóm tắt một thao tác trên nhiều model. Trên sơ đồ lớp, dấu `+` và `-` chỉ thao tác thành phần cung cấp và helper nội bộ. Ngăn phương thức dùng tên hàm với ngoặc rỗng và giữ kiểu trả về, ví dụ `+createInspection() : Object`. BE dùng module JavaScript, hàm và model Mongoose. Trường vẽ phẳng có thể nằm trong `header`, còn `id` trên hình tương ứng với `_id` lưu hoặc `id` ở DTO.

### Các bước dùng chung và cách ghi thông điệp

- Nhãn phản hồi ở mức thiết kế tổng quan, ví dụ `orderId`, `validation error` hoặc `Display error`. Controller, Router và màn hình chuyển tiếp dữ liệu hoặc kết quả nghiệp vụ. Actor nhận thông báo họ thấy trong đúng nhánh.
- Chuỗi phản hồi nằm trong nhánh xử lý tương ứng. Đọc lần lượt từ service qua controller, router nếu có, đến màn hình và đúng vai trò thao tác. Đọc trạng thái ghi thành công sau khi lệnh hoàn tất. Với yêu cầu gửi lặp, nhánh phát lại chuyển kết quả đã ghi về màn hình.
- Ở trang 03, Sales Staff có các thanh riêng cho lượt lưu và gửi duyệt. Trang 21 kết thúc lượt xem nháp trước lượt xác nhận nếu màn hình cho phép xác nhận. Ở trang 27, đọc các đoạn thanh tại nhánh gửi và nhánh nhận kết quả của vai trò đã chọn. Trong phần xử lý chung, các lifeline actor vẫn chạy qua khung.
- Khi sơ đồ có Model và MongoDB, mũi tên xuống MongoDB tóm tắt bước đọc hoặc ghi đã nêu trên Model. Trang 14 và 15 dùng trực tiếp lifeline MongoDB để tóm tắt lưu trữ. Self-call có kết quả dùng đường trả về nét đứt từ thanh lồng. Bước xử lý nội bộ nằm trên thanh chính. Khung `opt` và `loop` bao vùng tương tác của phần tử bên trong.
- Router xử lý xác thực, quyền và validation trước khi chuyển sang handler. Các tên route và thông tin tích hợp nằm trong phần diễn giải và bảng tra API. Với thao tác rút hoặc hủy RR, command kiểm quyền theo trạng thái. Khi một use case có nhiều vai trò, điều kiện trên hình dùng quyền hiệu lực và phạm vi từ route và service, bao gồm các quyền Chủ cửa hàng được kế thừa. [Route gắn module][mount] · [Ma trận quyền runtime][permissions] · [Phạm vi nhận mua][purchase-core].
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
        +options() : void
        +lotOptions() : void
        +evaluate() : void
        +listReplenishments() : void
        +getReplenishment() : void
        +create() : void
        +update() : void
        +submit() : void
        +review() : void
        +cancel() : void
        +submissions() : void
        +submission() : void
        +close() : void
    }
    class ReplenishmentCommands["#60;#60;service#62;#62;<br/>ReplenishmentCommands"]
    class ReplenishmentCommands {
        +getReplenishmentOptions() : Object
        +getReplenishmentLotOptions() : Page
        +evaluateReplenishment() : List~Evaluation~
        +createReplenishment() : CommandReceipt
        +updateReplenishment() : CommandReceipt
        +submitReplenishment() : CommandReceipt
        +reviewReplenishment() : CommandReceipt
        +cancelReplenishment() : CommandReceipt
        +readRequest() : ReplenishmentRequest
        +requireEditableRequest() : void
        +closeReplenishment() : CommandReceipt
    }
    class ReplenishmentEvaluation["#60;#60;service#62;#62;<br/>ReplenishmentEvaluation"]
    class ReplenishmentEvaluation {
        +evaluateLines() : List~Evaluation~
        +resolveSource() : SourceRef
        +availableStock() : Decimal
        +reviewRequired() : ApiError
        -openRequests() : Object
        -incomingPurchaseOrders() : List
        -otherWarehouseOptions() : Object
    }
    class ReplenishmentService["#60;#60;service#62;#62;<br/>ReplenishmentService"]
    class ReplenishmentService {
        +listReplenishments() : Page
        +getReplenishment() : Object
        +listReplenishmentSubmissions() : Page
        +getReplenishmentSubmission() : Object
    }
    class ReplenishmentSources["#60;#60;service#62;#62;<br/>ReplenishmentSources"]
    class ReplenishmentSources {
        +getReplenishmentSourceOptions() : Page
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
        +header.salesOrderId : DocumentIdentity [0..1]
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
    ApprovalHistory "0..*" --> "1" ReplenishmentRequest : subjectId
    ReplenishmentRequest "0..1" --> "0..1" ApprovalHistory : latestDecisionId
    ReplenishmentRequest "0..*" --> "0..1" SalesOrder : header.salesOrderId
```

Controller, command, truy vấn và đánh giá khớp cách tổ chức BE. Command kiểm tra và liên kết RR với đơn bán ở tầng chứng từ. Phần đánh giá dùng dữ liệu dòng và tồn kho, gồm nguồn kiểm kê khi có.

| Đường trên hình | Lý do nối và kết quả đối chiếu |
| --- | --- |
| `ReplenishmentController` ⇢ `ReplenishmentCommands`, `ReplenishmentService`, `ReplenishmentSources` | Ba phụ thuộc tương ứng với lệnh ghi/đánh giá và options, truy vấn danh sách/chi tiết/snapshot, và tra nguồn nhu cầu. Controller thật import cả ba. Express router đứng trước controller và được lược khỏi hình. [Controller RR][rr-controller], [router RR][rr-route]. |
| `ReplenishmentCommands` ⇢ `ReplenishmentEvaluation` | Lưu, sửa và gửi lại nháp cần tính lại lượng thiếu và đối chiếu cảnh báo với dữ liệu hiện hành. `commands` gọi `evaluateLines()` và dùng `reviewRequired()` khi cần trả lỗi kèm đánh giá. [Khâu dựng dòng và đánh giá][rr-items]. |
| `ReplenishmentCommands` ⇢ `ReplenishmentRequest`, `ApprovalHistory`, `PurchaseOrder` | RR là đối tượng lưu và đổi trạng thái, ApprovalHistory ghi quyết định duyệt, PO dùng chặn sửa/hủy RR đã liên kết. Mỗi phụ thuộc mô tả thao tác trong code. [Command RR][rr-create], [duyệt và hủy RR][rr-review]. |
| `ReplenishmentCommands` ⇢ `SalesOrder` | Khi có `salesOrderId`, lệnh đọc đơn bán ở `DRAFT`, kiểm quyền thao tác và phối hợp việc lập RR hiện hành với các lệnh đồng thời trên SO. [Liên kết SO][rr-so]. |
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
    actor A as Sales Staff
    participant U as #60;#60;boundary#62;#62;<br/>:ReplenishmentDraftEditor
    participant R as #60;#60;router#62;#62;<br/>:ReplenishmentRouter
    participant C as #60;#60;controller#62;#62;<br/>:ReplenishmentController
    participant S as #60;#60;service#62;#62;<br/>:ReplenishmentCommands
    participant O as #60;#60;entity#62;#62;<br/>:SalesOrderModel
    participant M as #60;#60;entity#62;#62;<br/>:ReplenishmentRequestModel
    participant D as :MongoDB
    A->>U: Save Draft or Send for Review
    U->>R: Create replenishment request
    R->>C: create()
    C->>S: createReplenishment()
    S->>S: command()
    opt Linked to a sales order
    S->>O: Load the linked sales order draft
    O->>D: Read the linked order
    D-->>O: salesOrderDraft
    O-->>S: salesOrderDraft
    S->>M: Find an active replenishment request
    M->>D: Find the active request
    D-->>M: activeRequest reference
    M-->>S: activeRequest
    end
    alt Valid request and Save Draft
    S->>M: save()
    M->>D: insertOne()
    D-->>M: insertedId
    M-->>S: workflowStatus = DRAFT
    S-->>C: requestId
    C-->>R: draftRequest
    R-->>U: draftRequest
    U-->>A: Request draft saved
    else Valid request and Submit
    S->>M: save()
    M->>D: insertOne()
    D-->>M: submittedRequest and snapshot
    M-->>S: workflowStatus = SUBMITTED
    S-->>C: requestId
    C-->>R: submittedRequest
    R-->>U: submittedRequest
    U-->>A: Request awaiting review
    else Request rejected
    S-->>C: Rejection reason
    C-->>R: rejection reason
    R-->>U: rejection reason
    U-->>A: Why the request was rejected
    end
```

Sales dùng form RR để đánh giá số lượng, xem cảnh báo và chọn lưu nháp hoặc gửi duyệt. Lệnh tạo tiếp tục kiểm tra kho, dữ liệu dòng và cảnh báo. Với dòng có cảnh báo bắt buộc, người lập phải xác nhận nhu cầu và nhập lý do. `SAVE_DRAFT` lưu `DRAFT`. `SUBMIT` lưu `SUBMITTED` và snapshot gửi duyệt trên cùng RR. Người lập có thể mở RR nháp và gửi duyệt sau qua lệnh riêng. [Form RR][rr-fe] · [Lệnh tạo][rr-create] · [Lệnh gửi nháp][rr-submit]

Khi có `salesOrderId`, lệnh kiểm `sales_order:update`, quyền thao tác trên SO, trạng thái `DRAFT` và giới hạn một RR hiện hành. Nếu đã có RR hiện hành, API trả `409`. RR `CANCELLED` hoặc `REJECTED` vẫn giữ liên kết lịch sử và nhường chỗ cho RR thay thế. [Liên kết SO][rr-so] · [Index RR hiện hành][rr-index]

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
    actor A as Sales Staff
    participant U as #60;#60;boundary#62;#62;<br/>:ReplenishmentDraftEditor
    participant R as #60;#60;router#62;#62;<br/>:ReplenishmentRouter
    participant C as #60;#60;controller#62;#62;<br/>:ReplenishmentController
    participant S as #60;#60;service#62;#62;<br/>:ReplenishmentCommands
    participant M as #60;#60;entity#62;#62;<br/>:ReplenishmentRequestModel
    participant D as :MongoDB
    A->>U: Save request edits
    U->>R: Update replenishment request
    R->>C: update()
    C->>S: updateReplenishment()
    S->>S: readRequest()
    S->>M: Load the current request
    M->>D: Read request
    D-->>M: replenishmentRequest
    M-->>S: replenishmentRequest
    S->>S: checkVersion()
    alt Editable by request creator
    opt Current status = APPROVED
    S->>S: Clear approval revision, latest decision reference and approved quantities
    end
    opt Current status is SUBMITTED or APPROVED
    S->>S: Reassess the edited request
    S->>S: Advance the request version
    S->>S: Create a new submission snapshot
    S->>S: Set status to SUBMITTED
    end
    S->>M: Save the edited request
    M->>D: findAndModify()
    D-->>M: writeResult
    M-->>S: Saved request status and version
    S-->>C: Saved request status and version
    C-->>R: Saved request status and version
    R-->>U: Saved request status and version
    U-->>A: Draft saved or request awaiting review
    else Request rejected
    S-->>C: Update rejected
    C-->>R: Update rejected
    R-->>U: Update rejected
    U-->>A: Why the request could not be edited
    end
    opt Update succeeded, saved request is DRAFT, and creator chooses to submit
    A->>U: Send own request for review
    U->>R: Submit replenishment request for review
    R->>C: submit()
    C->>S: submitReplenishment()
    alt Submission accepted
    S->>M: Save the submission state
    M->>D: Persist submission
    D-->>M: writeResult
    M-->>S: workflowStatus = SUBMITTED
    S-->>C: workflowStatus = SUBMITTED
    C-->>R: Request submitted
    R-->>U: Request submitted
    U-->>A: Request awaiting review
    else Request rejected
    S-->>C: Submission rejected
    C-->>R: Submission rejected
    R-->>U: Submission rejected
    U-->>A: Why submission failed
    end
    end
```

Chỉ người lập được sửa trong phạm vi kho, với version đúng và chưa có PO liên kết. Sửa RR `DRAFT` lưu nháp. Sửa RR `SUBMITTED` hoặc `APPROVED` sẽ đánh giá lại, tăng phiên bản, lưu snapshot gửi duyệt mới và đặt trạng thái `SUBMITTED`. Riêng `APPROVED` xóa phiên bản duyệt, tham chiếu quyết định hiện hành và lượng đã duyệt trên từng dòng. Lịch sử quyết định vẫn được giữ. Người lập chỉ có thể gửi duyệt riêng sau khi lưu thành công ở `DRAFT`, dùng phiên bản vừa nhận. [Sửa RR][rr-update]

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
    actor A as Store Owner
    participant U as #60;#60;boundary#62;#62;<br/>:ReplenishmentDetailPage
    participant R as #60;#60;router#62;#62;<br/>:ReplenishmentRouter
    participant C as #60;#60;controller#62;#62;<br/>:ReplenishmentController
    participant S as #60;#60;service#62;#62;<br/>:ReplenishmentCommands
    participant M as #60;#60;entity#62;#62;<br/>:ReplenishmentRequestModel
    participant H as #60;#60;entity#62;#62;<br/>:ApprovalHistoryModel
    participant D as :MongoDB
    A->>U: Review replenishment request
    U->>R: Review replenishment request
    R->>C: review()
    C->>S: reviewReplenishment()
    S->>S: readRequest()
    S->>M: Load the submitted request
    M->>D: Read submitted request
    D-->>M: submittedRequest
    M-->>S: submittedRequest
    S->>S: checkVersion()
    alt Submitted, other reviewer, valid decision
    S->>H: Save the review decision
    H->>D: Save the review decision
    D-->>H: insertedId
    H-->>S: decisionId
    S->>M: Apply the review decision
    M->>D: findAndModify()
    D-->>M: writeResult
    M-->>S: Updated review status
    alt Approved
    S-->>C: decisionId · APPROVED
    C-->>R: decisionId · APPROVED
    R-->>U: decisionId · APPROVED
    U-->>A: Request approved
    else Rejected by reviewer
    S-->>C: decisionId · REJECTED
    C-->>R: decisionId · REJECTED
    R-->>U: decisionId · REJECTED
    U-->>A: Request rejected
    else Revision requested
    S-->>C: decisionId · Revision requested
    C-->>R: decisionId · Revision requested
    R-->>U: decisionId · Revision requested
    U-->>A: Request returned for revision
    end
    else Command rejected
    S-->>C: Review command error
    C-->>R: Review command error
    R-->>U: Review command error
    U-->>A: Why the decision could not be recorded
    end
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
    actor A as Store Owner
    participant U as #60;#60;boundary#62;#62;<br/>:ReplenishmentDetailPage
    participant R as #60;#60;router#62;#62;<br/>:ReplenishmentRouter
    participant C as #60;#60;controller#62;#62;<br/>:ReplenishmentController
    participant S as #60;#60;service#62;#62;<br/>:ReplenishmentCommands
    participant M as #60;#60;entity#62;#62;<br/>:ReplenishmentRequestModel
    participant P as #60;#60;entity#62;#62;<br/>:PurchaseOrderModel
    participant D as :MongoDB
    A->>U: Cancel approved request with a reason
    U->>R: Cancel approved replenishment request
    R->>C: cancel()
    C->>S: cancelReplenishment()
    S->>S: readRequest()
    S->>M: Load the current request
    M->>D: Read request
    D-->>M: replenishmentRequest
    M-->>S: replenishmentRequest
    S->>S: authorizeCancellation()
    S->>S: checkVersion()
    S->>P: Check for a linked purchase order
    P->>D: Find linked PO
    D-->>P: hasLinkedPurchaseOrder
    P-->>S: hasLinkedPurchaseOrder
    alt Approved request with no linked PO
    S->>M: Save the cancelled request
    M->>D: findAndModify()
    D-->>M: writeResult
    M-->>S: workflowStatus = CANCELLED
    S-->>C: workflowStatus = CANCELLED
    C-->>R: Cancellation result
    R-->>U: Cancellation result
    U-->>A: Request cancelled
    else Request rejected
    S-->>C: Cancellation rejected
    C-->>R: Cancellation rejected
    R-->>U: Cancellation rejected
    U-->>A: Why the request could not be cancelled
    end
```

Sơ đồ mô tả Chủ cửa hàng hủy RR `APPROVED` với quyền `replenishment_request:approve`. Cùng lệnh hỗ trợ Sales rút RR `DRAFT` hoặc `SUBMITTED` do chính mình lập với quyền `replenishment_request:update`. Hệ thống kiểm phiên bản, yêu cầu nhập lý do và chặn nếu RR đã có PO liên kết. Khi thành công, RR sang `CANCELLED` và lưu người cùng thời điểm thao tác. [Hủy RR][rr-cancel] · [Router RR][rr-route] · [Trang chi tiết RR][rr-detail].

Đóng RR là thao tác riêng. Chủ cửa hàng có quyền `replenishment_request:approve` hoặc Kế toán có `purchase_order:create` và `replenishment_request:read` có thể đóng RR `APPROVED` với lý do khi không còn PO `DRAFT` liên kết. [Lệnh đóng RR][rr-close]

<a id="don-mua"></a>

## Đơn mua

Các sơ đồ tuần tự trang 7–12 mô tả Kế toán tạo PO từ RR đã duyệt và quản lý PO đó. Quyền `purchase_order:direct` áp dụng cho luồng PO độc lập của Chủ cửa hàng hoặc Kế toán. [Quyền mua và nhập](../09_phat_trien/PURCHASE_FLOW_PERMISSIONS.md)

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
        +createPurchaseOrder() : CommandReceipt
        +updatePurchaseOrder() : CommandReceipt
        +confirmPurchaseOrder() : CommandReceipt
        +rescheduleExpectedOn() : CommandReceipt
        +closeRemainder() : CommandReceipt
        +reopenPurchaseOrder() : CommandReceipt
        +cancelPurchaseOrder() : CommandReceipt
        -draftItems() : Object
        -validateClose() : void
        +returnPurchaseOrderToDraft() : CommandReceipt
    }
    class PurchaseOrderService["#60;#60;service#62;#62;<br/>PurchaseOrderService"]
    class PurchaseOrderService {
        +purchaseOrderQuantities() : List~LineQuantity~
        +receivingStatus() : String
        +reopenable() : Boolean
        +cancelBlocker() : String
        +openReceivingWorkIds() : Set
        +getPurchaseOrder() : Object
        +listPurchaseOrders() : Page
        +listPurchaseOrderSupplierOptions() : Page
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
        +list() : void
        +supplierOptions() : void
        +get() : void
        +create() : void
        +update() : void
        +confirm() : void
        +rescheduleExpectedOn() : void
        +closeRemainder() : void
        +reopen() : void
        +cancel() : void
        +returnToDraft() : void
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
| `GoodsInspection` → `GoodsArrival` (`1` / `1`) | Mỗi lần lưu nháp nhập mua mới từ PO tạo một cặp ARR và INS. INS trỏ đến ARR qua `header.arrivalId`. Bội số áp dụng cho cặp chứng từ do luồng nhập mua BF-01 tạo. [Tạo cặp chứng từ][inspection-create] · [Header INS][inspection-header] · [Sơ đồ tạo nháp nhập mua](#tao-nhap-phieu-nhap-mua). |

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
    actor A as Accountant
    participant U as #60;#60;boundary#62;#62;<br/>:Purchase order creation UI
    participant V as #60;#60;boundary#62;#62;<br/>:PurchaseOrderDraftActions
    participant R as #60;#60;router#62;#62;<br/>:PurchaseOrderRouter
    participant C as #60;#60;controller#62;#62;<br/>:PurchaseOrderController
    participant S as #60;#60;service#62;#62;<br/>:PurchaseOrderCommands
    participant Q as #60;#60;entity#62;#62;<br/>:ReplenishmentRequestModel
    participant M as #60;#60;entity#62;#62;<br/>:PurchaseOrderModel
    participant D as :MongoDB
    A->>U: Save purchase order draft from the approved request
    U->>R: Create purchase order from the approved request
    R->>C: create()
    C->>S: createPurchaseOrder()
    S->>Q: Load the approved replenishment request
    Q->>D: Read approved request
    D-->>Q: approvedRequest and lines
    Q-->>S: approvedRequest and lines
    S->>M: Load quantities already ordered
    M->>D: Read ordered quantities
    D-->>M: Existing purchase quantities
    M-->>S: Existing purchase quantities
    alt Supplier and quantities valid
    S->>M: save()
    M->>D: insertOne()
    D-->>M: insertedId
    M-->>S: workflowStatus = DRAFT
    S-->>C: purchaseOrderId
    C-->>R: purchaseOrderId
    R-->>U: purchaseOrderId
    U-->>A: Purchase order draft created
    else Request rejected
    S-->>C: Draft creation rejected
    C-->>R: Draft creation rejected
    R-->>U: Draft creation rejected
    U-->>A: Why the draft could not be created
    end
    opt Accountant confirms the saved draft
    A->>V: Confirm purchase order from the request
    V->>R: Confirm purchase order
    R->>C: confirm()
    C->>S: confirmPurchaseOrder()
    S->>S: checkVersion()
    alt Eligible draft
    S->>M: Mark the order open
    M->>D: Persist open status
    D-->>M: writeResult
    M-->>S: workflowStatus = OPEN
    S-->>C: workflowStatus = OPEN
    C-->>R: Open purchase order
    R-->>V: Open purchase order
    V-->>A: Purchase order opened
    else Request rejected
    S-->>C: Confirmation rejected
    C-->>R: Confirmation rejected
    R-->>V: Confirmation rejected
    V-->>A: Why the draft could not be opened
    end
    end
```

Lifeline `CreatePurchaseOrderModal.tsx` đại diện cho đường tạo PO từ RR. Đường tạo PO độc lập dùng `DirectPurchaseOrderEditor.tsx` và đi vào cùng lệnh tạo PO. Khi mở chi tiết một PO nháp để phát hành, cả hai đường dùng `PurchaseOrderDraftActions.tsx`. [Modal từ RR][po-fe-create-rr] · [Form PO độc lập][po-fe-create-direct] · [Thao tác phát hành][po-fe-actions]

Kế toán lập PO từ RR đã duyệt qua `purchase_order:create` và quản lý PO này qua `purchase_order:update`. Lệnh kiểm hạn mức cộng dồn theo dòng, revision duyệt và điều kiện làm tròn khi áp dụng. Có thể lập nhiều PO từ một RR trong phạm vi hạn mức đó. [Lệnh tạo PO][po-create] · [Quyền mua và nhập](../09_phat_trien/PURCHASE_FLOW_PERMISSIONS.md)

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
    actor A as Accountant
    participant U as #60;#60;boundary#62;#62;<br/>:EditPurchaseOrderDraftModal
    participant R as #60;#60;router#62;#62;<br/>:PurchaseOrderRouter
    participant C as #60;#60;controller#62;#62;<br/>:PurchaseOrderController
    participant S as #60;#60;service#62;#62;<br/>:PurchaseOrderCommands
    participant M as #60;#60;entity#62;#62;<br/>:PurchaseOrderModel
    participant Q as #60;#60;entity#62;#62;<br/>:ReplenishmentRequestModel
    participant D as :MongoDB
    A->>U: Save draft changes
    U->>R: Update purchase order draft
    R->>C: update()
    C->>S: updatePurchaseOrder()
    S->>M: Load the purchase order linked to the request
    M->>D: Read linked PO
    D-->>M: purchaseOrderDraft
    M-->>S: purchaseOrderDraft
    S->>S: checkVersion()
    S->>Q: Load approved replenishment lines
    Q->>D: Read approved lines
    D-->>Q: Approved lines and source references
    Q-->>S: Approved lines and source references
    alt Eligible draft and valid lines
    S->>M: Save the edited order
    M->>D: findAndModify()
    D-->>M: writeResult
    M-->>S: updatedDraft and version
    S-->>C: Updated draft and version
    C-->>R: Updated draft and version
    R-->>U: Updated draft and version
    U-->>A: Purchase order draft updated
    else Request rejected
    S-->>C: Update rejected
    C-->>R: Update rejected
    R-->>U: Update rejected
    U-->>A: Why the draft could not be edited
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
    actor A as Accountant
    participant U as #60;#60;boundary#62;#62;<br/>:RescheduleExpectedOnModal
    participant R as #60;#60;router#62;#62;<br/>:PurchaseOrderRouter
    participant C as #60;#60;controller#62;#62;<br/>:PurchaseOrderController
    participant S as #60;#60;service#62;#62;<br/>:PurchaseOrderCommands
    participant M as #60;#60;entity#62;#62;<br/>:PurchaseOrderModel
    participant D as :MongoDB
    A->>U: Submit a new expected date
    U->>R: Change expected receipt date
    R->>C: rescheduleExpectedOn()
    C->>S: rescheduleExpectedOn()
    S->>M: Load the purchase order linked to the request
    M->>D: Read linked PO
    D-->>M: purchaseOrder
    M-->>S: purchaseOrder
    S->>S: checkVersion()
    alt OPEN or PARTIAL and valid date
    S->>M: Save the revised expected date
    M->>D: findAndModify()
    D-->>M: writeResult
    M-->>S: expectedOn and version
    S-->>C: expectedOn and version
    C-->>R: expectedOn and version
    R-->>U: expectedOn and version
    U-->>A: Revised expected date
    else Request rejected
    S-->>C: Date change rejected
    C-->>R: Date change rejected
    R-->>U: Date change rejected
    U-->>A: Why the date could not be changed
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
    actor A as Accountant
    participant U as #60;#60;boundary#62;#62;<br/>:ClosePurchaseOrderRemainderModal
    participant R as #60;#60;router#62;#62;<br/>:PurchaseOrderRouter
    participant C as #60;#60;controller#62;#62;<br/>:PurchaseOrderController
    participant S as #60;#60;service#62;#62;<br/>:PurchaseOrderCommands
    participant M as #60;#60;entity#62;#62;<br/>:PurchaseOrderModel
    participant V as #60;#60;service#62;#62;<br/>:PurchaseOrderService
    participant N as #60;#60;utility#62;#62;<br/>:SalesCommitmentNotifications
    participant D as :MongoDB
    A->>U: Close the remainder with a reason
    U->>R: Close outstanding purchase quantities
    R->>C: closeRemainder()
    C->>S: closeRemainder()
    S->>M: Load the purchase order linked to the request
    M->>D: Read linked PO
    D-->>M: purchaseOrder
    M-->>S: purchaseOrder
    S->>S: checkVersion()
    S->>S: hasDraftInspection()
    S-->>S: hasDraftInspection
    S->>S: validateClose()
    S->>V: purchaseOrderQuantities()
    V-->>S: Outstanding quantities by line
    alt Open for receipt and no active draft
    S->>M: Save adjusted outstanding quantities
    M->>D: findAndModify()
    D-->>M: writeResult
    M-->>S: Updated receiving status
    S->>N: notifyCommitmentShortage()
    N-->>S: Notification processed
    S-->>C: Updated receiving status
    C-->>R: Updated receiving status
    R-->>U: Updated receiving status
    U-->>A: Outstanding quantities updated
    else Request rejected
    S-->>C: Remainder closure rejected
    C-->>R: Remainder closure rejected
    R-->>U: Remainder closure rejected
    U-->>A: Why the remainder could not be closed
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
    actor A as Accountant
    participant U as #60;#60;boundary#62;#62;<br/>:ReopenPurchaseOrderModal
    participant R as #60;#60;router#62;#62;<br/>:PurchaseOrderRouter
    participant C as #60;#60;controller#62;#62;<br/>:PurchaseOrderController
    participant S as #60;#60;service#62;#62;<br/>:PurchaseOrderCommands
    participant M as #60;#60;entity#62;#62;<br/>:PurchaseOrderModel
    participant V as #60;#60;service#62;#62;<br/>:PurchaseOrderService
    participant D as :MongoDB
    A->>U: Reopen the remainder
    U->>R: Reopen purchase order
    R->>C: reopen()
    C->>S: reopenPurchaseOrder()
    S->>M: Load the purchase order linked to the request
    M->>D: Read linked PO
    D-->>M: purchaseOrder
    M-->>S: purchaseOrder
    S->>S: checkVersion()
    S->>V: purchaseOrderQuantities()
    V-->>S: Received and outstanding quantities
    S->>V: receivingStatus()
    V-->>S: receivingStatus
    alt CLOSED with unreceived quantity
    S->>M: Save the recalculated receiving status
    M->>D: findAndModify()
    D-->>M: writeResult
    M-->>S: OPEN or PARTIAL
    S-->>C: OPEN or PARTIAL
    C-->>R: OPEN or PARTIAL
    R-->>U: OPEN or PARTIAL
    U-->>A: Purchase order reopened
    else Request rejected
    S-->>C: Reopen rejected
    C-->>R: Reopen rejected
    R-->>U: Reopen rejected
    U-->>A: Why the order could not be reopened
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
    actor A as Accountant
    participant U as #60;#60;boundary#62;#62;<br/>:CancelPurchaseOrderModal
    participant R as #60;#60;router#62;#62;<br/>:PurchaseOrderRouter
    participant C as #60;#60;controller#62;#62;<br/>:PurchaseOrderController
    participant S as #60;#60;service#62;#62;<br/>:PurchaseOrderCommands
    participant M as #60;#60;entity#62;#62;<br/>:PurchaseOrderModel
    participant V as #60;#60;service#62;#62;<br/>:PurchaseOrderService
    participant Q as #60;#60;entity#62;#62;<br/>:ReplenishmentRequestModel
    participant D as :MongoDB
    A->>U: Cancel the order with a reason
    U->>R: Cancel purchase order
    R->>C: cancel()
    C->>S: cancelPurchaseOrder()
    S->>M: Load the purchase order linked to the request
    M->>D: Read linked PO
    D-->>M: purchaseOrder
    M-->>S: purchaseOrder
    S->>S: checkVersion()
    S->>V: cancelBlocker()
    V-->>S: blockingReceipt
    alt Eligible PO and no linked receiving documents
    S->>Q: Load the linked replenishment request
    Q->>D: Read linked request
    D-->>Q: linkedRequest
    Q-->>S: linkedRequest
    S->>S: touchReplenishment()
    S->>M: Save the cancelled order
    M->>D: findAndModify()
    D-->>M: writeResult
    M-->>S: workflowStatus = CANCELLED
    S->>M: Remove the active request link
    M->>D: Persist link removal
    D-->>M: writeResult
    M-->>S: Active RR link removed
    S-->>C: workflowStatus = CANCELLED
    C-->>R: Cancellation result
    R-->>U: Cancellation result
    U-->>A: Purchase order cancelled
    else Request rejected
    S-->>C: Cancellation rejected
    C-->>R: Cancellation rejected
    R-->>U: Cancellation rejected
    U-->>A: Why the order could not be cancelled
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
```

Nét đứt với đầu mở đi từ lớp sử dụng đến lớp được sử dụng. Nét liền với đầu mở đi theo hướng tra cứu của tham chiếu đã lưu. Bội số đặt sát đầu lớp được đếm. Ví dụ, `PurchaseReceipt 0..* → 1 PurchaseOrder` nghĩa là mỗi phiếu nhập mua chuẩn thuộc một PO và mỗi PO có thể có nhiều phiếu nhập hoặc chưa có phiếu nào. [OMG UML 2.5.1, mục 7.7.4 và 11.5.4](https://www.omg.org/spec/UML/2.5.1/) · [Ký hiệu đầu nối Draw.io](https://www.drawio.com/docs/diagram-types/uml/class-diagrams/#connectors-styles-for-relationships)

- **Draft and Post Purchase Receipt.** `GoodsInspectionController` chuyển thao tác lưu, sửa và ghi nhập đến `GoodsInspectionService`. Nhánh **Cancel Draft** gọi `PurchaseCore.cancelDraft()` với loại `INSPECTION`. Khi chọn **Post Purchase Receipt** từ form, `GoodsInspectionService.receiveInspection()` gọi `PurchaseReceiptService.postReceiptInSession()` trong cùng transaction. **Goods Receipt List** hoặc PO là đường vào `InspectionFormPage.tsx`. [Controller của form][inspection-controller] · [Lệnh ghi nhập][inspection-receive] · [Hàm ghi trong session][gr-in-session]
- **PurchaseReceiptController.** Controller đọc GR thông qua `PurchaseReadService`, ghi GR đã có bằng `postReceipt()`, hủy GR nháp qua `PurchaseCore.cancelDraft()` với loại `GR_PURCHASE` và gọi `StockReversalService` để kiểm tra và ghi đảo. [Controller phiếu nhập][purchase-controller] · [Service đọc][gr-read] · [Lệnh ghi GR][gr-post]
- **Tham chiếu nhập mua chuẩn.** `GoodsInspection.header.arrivalId` và `PurchaseReceipt.header.arrivalId` trỏ về ARR. Mỗi ARR trong luồng chuẩn có tối đa một INS và sinh tối đa một GR. Mảng `PurchaseReceipt.items` lưu `items[].inspectionId` và `items[].inspectionResultId` để truy về phiếu và dòng kiểm nhận. Mỗi GR có tối đa một giao dịch ghi nhập qua `stockTransactionId`, trống khi còn nháp. [Header INS][inspection-header] · [Lập GR][inspection-confirm] · [Schema GR][gr-model]
- **Confirm Purchase Put-away.** Trong luồng chuẩn, GR có thể chưa sinh việc cất. Khi đủ điều kiện, hệ thống tạo một ITR `PUTAWAY` và một TO. ITR tra GR qua `header.sourceDocumentId`. TO tra ITR qua `header.requirementId`. Mỗi đầu `0..1` mô tả phạm vi cất hàng từ GR mua, trong khi model ITR/TO còn dùng cho các luồng khác. [Tạo việc cất hàng][automatic-putaway] · [Xác nhận cất hàng][putaway-confirm]
- **Reverse Purchase Receipt.** `StockReversal.header.sourceDocument` trỏ tới GR, `header.originalTransactionId` trỏ tới giao dịch ghi nhập và `stockTransactionId` trỏ tới giao dịch đảo khi phiếu đảo đã `POSTED`. Các bội số của hai giao dịch áp dụng cho phiếu đảo nhập mua đã ghi. `StockTransaction.movements` lưu `movements[].fromBalanceId` và `movements[].toBalanceId` để truy về số dư nguồn và đích, tùy chiều tăng hoặc giảm. Service ghi nhập và service đảo đọc hoặc cập nhật `InventoryBalance` qua tiện ích tồn. [Nguồn và giao dịch gốc][reverse-source] · [Giao dịch đảo][reverse-save] · [Movement][movement-model] · [Tiện ích tồn][stock-utils]

<a id="tao-nhap-phieu-nhap-mua"></a>

### 14 · Create Purchase Receipt Draft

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
    actor A as Warehouse Staff
    participant U as #60;#60;boundary#62;#62;<br/>:InspectionFormPage
    participant C as #60;#60;controller#62;#62;<br/>:GoodsInspectionController
    participant S as #60;#60;service#62;#62;<br/>:GoodsInspectionService
    participant D as :MongoDB
    A->>U: Select purchase order
    U->>C: Load receiving context
    C->>S: inspectionContext()
    S->>D: Read remaining PO quantities
    D-->>S: Receiving context
    S-->>C: receivingContext
    C-->>U: receivingContext
    U-->>A: Purchase receipt draft form
    A->>U: Enter received quantities and save draft
    U->>C: Create purchase receipt draft
    C->>S: createInspection()
    S->>D: Load the current PO
    D-->>S: purchaseOrder
    S->>S: Validate the PO and received quantities
    alt Valid draft
    S->>D: Save ARR and INS as DRAFT in one transaction
    D-->>S: Draft saved
    S-->>C: inspectionId
    C-->>U: inspectionId
    U-->>A: Saved draft opened
    else Draft rejected
    S-->>C: Validation or save error
    C-->>U: Save error
    U-->>A: Reason the draft could not be saved
    end
```

Nhân viên kho chọn PO còn nhận được từ form phiếu nhập mua hoặc đi thẳng từ PO. Khi bấm **Lưu nháp**, hệ thống kiểm quyền tạo phiếu, phiên bản và phần PO còn nhận được, rồi kiểm thông tin giao và dòng hàng thực nhận. Một transaction lưu hồ sơ hàng đến ARR và phiếu kiểm nhận INS ở `DRAFT`. INS trỏ đến ARR, ARR trỏ đến PO. Màn hình dùng `inspectionId` để mở nháp đã lưu. Khi lưu thất bại, form hiển thị lý do. [Route kiểm nhận][rec-route] · [Tạo cặp chứng từ][inspection-create] · [Kiểm dữ liệu nhận][inspection-prepare] · [Màn hình phiếu nhập][inspection-fe]

Bản nháp là đầu vào của [trang 15 · Post Goods Receipt](#nhap-kho-tu-po). Các thao tác sửa và hủy nháp được mô tả trong [hợp đồng phiếu nhập mua](../08_api/GOODS_RECEIPTS.md#phiếu-nhập-kho-theo-po).

<a id="nhap-kho-tu-po"></a>

### 15 · 1.3.2.1 Post Goods Receipt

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
    actor A as Warehouse Staff
    participant U as #60;#60;boundary#62;#62;<br/>:InspectionFormPage
    participant C as #60;#60;controller#62;#62;<br/>:GoodsInspectionController
    participant S as #60;#60;service#62;#62;<br/>:GoodsInspectionService
    participant P as #60;#60;service#62;#62;<br/>:PurchaseReceiptService
    participant D as :MongoDB
    A->>U: Post the saved draft
    U->>C: Post purchase receipt
    C->>S: receiveInspection()
    S->>D: Look up prior command
    D-->>S: Prior result if available
    alt Same key and payload
    S-->>C: Previously posted receiptId
    C-->>U: priorReceiptId
    U-->>A: Previously posted receipt opened
    else New request
    S->>D: Load draft and PO
    D-->>S: Draft and PO context
    S->>S: Validate the draft and select STAGING
    alt Post succeeds
    S->>D: Create GR draft, confirm INS and record ARR
    D-->>S: Receipt and inspection recorded
    S->>P: postReceiptInSession()
    P->>D: Post GR and stock at STAGING
    P->>D: Open eligible put-away and update PO
    D-->>P: Stock and PO updates saved
    P-->>S: Receipt and stock transaction IDs
    S->>D: Commit transaction
    S-->>C: receiptId
    C-->>U: receiptId
    U-->>A: Purchase receipt posted
    else Validation or posting fails
    S->>D: Roll back transaction
    S-->>C: Posting error
    C-->>U: Posting error
    U-->>A: Reason posting failed
    end
    end
```

Nhân viên kho bấm **Nhập kho** trên bản nháp đã lưu. Route kiểm quyền `goods_receipt_inspection:post` và service kiểm thêm `goods_receipt_inspection:update`. Với lệnh mới, hệ thống kiểm phiên bản, cặp INS/ARR nháp, PO còn nhận được và số chứng từ giao. BE chọn ô `STAGING` đang hoạt động có mã nhỏ nhất trong kho PO. Cùng một transaction tạo GR nháp, chuyển INS sang `CONFIRMED`, ARR sang `RECORDED` và ghi nhập. [Route kiểm nhận][rec-route] · [Lệnh Nhập kho][inspection-receive] · [Xác nhận trong transaction][inspection-confirm]

`postReceiptInSession()` ghi tồn `GOOD/STORE` tại `STAGING`, kiểm sức chứa, lưu giao dịch tồn và đưa GR sang `POSTED`. Sau đó hệ thống tạo ITR/TO khi đủ điều kiện và tính lại trạng thái PO. PO sang `PARTIAL` nếu còn lượng nhận, `COMPLETED` nếu nhận đủ hoặc `CLOSED` nếu đã hết lượng chờ và có phần chốt thiếu. Nếu ghi nhập lỗi, transaction rollback và INS/ARR vẫn ở `DRAFT`. [Ghi tồn và PO][gr-in-session] · [Transaction][command]

Khi gửi lại cùng khóa và nội dung, hệ thống kiểm lại quyền và trả kết quả đã ghi. Khóa trùng với nội dung khác bị từ chối. Sau commit, FE lấy tham chiếu `goods_receipts` trong `resultRefs` để mở phiếu nhập đã ghi. [Biên nhận thao tác][command-receipt] · [Lệnh và phát lại][command] · [FE mở phiếu nhập][inspection-fe-receive]

<a id="cat-hang"></a>

### 16 · 1.3.2.2 Put-away After Purchase Receipt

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
    actor A as Warehouse Staff
    participant U as #60;#60;boundary#62;#62;<br/>:PutawayDialog
    participant R as #60;#60;router#62;#62;<br/>:PutawayRouter
    participant C as #60;#60;controller#62;#62;<br/>:PutawayController
    participant S as #60;#60;service#62;#62;<br/>:PutawayService
    participant M as #60;#60;entity#62;#62;<br/>:TransferOrderModel
    participant Q as #60;#60;entity#62;#62;<br/>:InternalTransferRequirementModel
    participant G as #60;#60;entity#62;#62;<br/>:GoodsReceiptModel
    participant V as #60;#60;utility#62;#62;<br/>:Stock
    participant X as #60;#60;entity#62;#62;<br/>:StockTransactionModel
    participant D as :MongoDB
    A->>U: Confirm destinations and quantities
    U->>R: Confirm put-away destinations
    R->>C: confirmTask()
    C->>S: confirmTask()
    S->>S: confirmTaskCommand()
    S->>M: Load the put-away task
    M->>D: Read put-away task
    D-->>M: putawayTask
    M-->>S: putawayTask
    S->>Q: Load the put-away requirement
    Q->>D: Read requirement
    D-->>Q: putawayRequirement
    Q-->>S: putawayRequirement
    S->>G: Load the posted receipt
    G->>D: Read posted receipt
    D-->>G: postedReceipt
    G-->>S: postedReceipt
    alt Active task and eligible destinations
    S->>S: planPutaway()
    S-->>S: putawayPlan
    loop Each quantity assigned to a shelf
    S->>V: moveStock()
    V-->>S: Stock movement recorded
    end
    S->>V: verifyCapacity()
    V-->>S: #160;
    S->>X: Save the put-away transaction
    X->>D: insertOne()
    D-->>X: insertedId
    X-->>S: stockTransactionId
    S->>S: consumeDestinationReservations()
    S->>Q: Update requirement progress
    Q->>D: Persist requirement
    D-->>Q: writeResult
    Q-->>S: OPEN or COMPLETED
    S->>M: Update task progress
    M->>D: Persist task progress
    D-->>M: writeResult
    M-->>S: PARTIAL or CONFIRMED
    S-->>C: Put-away progress
    C-->>R: Put-away progress
    R-->>U: Put-away progress
    U-->>A: Placed and remaining quantities
    else Request rejected
    S-->>C: Put-away rejected
    C-->>R: Put-away rejected
    R-->>U: Put-away rejected
    U-->>A: Why put-away failed
    end
```

Trang 16 mô tả Nhân viên kho xác nhận việc cất hàng của GR đã ghi, chọn vị trí `STORAGE` và lượng cần chuyển. Chủ cửa hàng cũng có quyền hiệu lực `stock_transfer:receive`. [Ma trận quyền runtime][permissions]

Hệ thống đọc TO, ITR, GR và tồn còn ở `STAGING`, kiểm khóa và sức chứa, rồi ghi `PURCHASE_PUTAWAY`. Có thể cất một phần lượng còn lại. Khi còn hàng chờ cất, TO ở `PARTIAL` và ITR ở `OPEN`. Khi cất đủ, TO chuyển `CONFIRMED` và ITR chuyển `COMPLETED`. [Route xác nhận][putaway-route] · [Lập và xác nhận việc cất][putaway-confirm]

Lúc ghi GR, hệ thống mở ITR và TO cho hàng đủ điều kiện. [Tạo việc cất hàng][automatic-putaway]

<a id="dao-phieu-nhap-mua"></a>

### 17 · 1.3.2.3 Reverse Standard Purchase Receipt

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
    actor A as Warehouse Staff
    participant U as #60;#60;boundary#62;#62;<br/>:PurchaseReceiptReverseModal
    participant R as #60;#60;router#62;#62;<br/>:PurchaseReceiptRouter
    participant C as #60;#60;controller#62;#62;<br/>:PurchaseReceiptController
    participant S as #60;#60;service#62;#62;<br/>:StockReversalService
    participant G as #60;#60;entity#62;#62;<br/>:GoodsReceiptModel
    participant X as #60;#60;entity#62;#62;<br/>:StockTransactionModel
    participant B as #60;#60;entity#62;#62;<br/>:StockBalanceModel
    participant M as #60;#60;entity#62;#62;<br/>:StockReversalModel
    participant P as #60;#60;entity#62;#62;<br/>:PurchaseOrderModel
    participant T as #60;#60;entity#62;#62;<br/>:TransferOrderModel
    participant Q as #60;#60;entity#62;#62;<br/>:InternalTransferRequirementModel
    participant D as :MongoDB
    A->>U: Open reversal form
    U->>R: Check whether the receipt can be reversed
    R->>C: getPurchaseReversalPreflight()
    C->>S: reversalPreflight()
    S->>G: Load the posted receipt
    G->>D: Read posted receipt
    D-->>G: postedReceipt
    G-->>S: postedReceipt
    S->>S: eligible()
    S-->>S: reversalContext
    alt eligible = true
    S-->>C: Eligibility and receipt version
    C-->>R: Eligibility and receipt version
    R-->>U: Eligibility and receipt version
    U-->>A: Reversal reason and evidence fields
    else eligible = false
    S-->>C: Reversal blocking reason
    C-->>R: Reversal blocking reason
    R-->>U: Reversal blocking reason
    U-->>A: Reason the receipt cannot be reversed
    end
    opt Warehouse Staff confirms eligible reversal
    A->>U: Confirm reversal
    U->>R: Reverse purchase receipt
    R->>C: reversePurchaseReceipt()
    C->>S: reverseReceipt()
    S->>S: eligible()
    S-->>S: reversalContext
    alt Original stock is still reversible
    S->>X: Load original receipt movements
    X->>D: Read receipt movements
    D-->>X: originalMovements
    X-->>S: originalMovements
    loop Original movements in reverse order
    S->>B: Load the source balance
    B->>D: Read source balance
    D-->>B: sourceBalance
    B-->>S: sourceBalance
    S->>B: Deduct the original receipt quantity
    B->>D: findAndModify()
    D-->>B: writeResult
    B-->>S: Reversed quantity recorded
    end
    S->>X: Save the reversal transaction
    X->>D: Save the reversal transaction
    D-->>X: insertedId
    X-->>S: stockTransactionId
    opt Linked put-away requirement and task are OPEN with no items
    S->>T: Cancel put-away task
    T->>D: Persist task cancellation
    D-->>T: writeResult
    T-->>S: taskStatus = CANCELLED
    S->>Q: Cancel put-away requirement
    Q->>D: Persist requirement cancellation
    D-->>Q: writeResult
    Q-->>S: requirementStatus = CANCELLED
    end
    S->>G: Mark the receipt reversed
    G->>D: Persist reversed receipt
    D-->>G: writeResult
    G-->>S: workflowStatus = REVERSED
    S->>P: Recalculate purchase receiving status
    P->>D: Persist receiving status
    D-->>P: writeResult
    P-->>S: Updated PO when applicable
    S->>M: Save the reversal document
    M->>D: Save the reversal document
    D-->>M: insertedId
    M-->>S: Posted reversal document
    S-->>C: reversalId
    C-->>R: reversalId
    R-->>U: reversalId
    U-->>A: Purchase receipt reversed
    else Request rejected
    S-->>C: Reversal rejected
    C-->>R: Reversal rejected
    R-->>U: Reversal rejected
    U-->>A: Why reversal failed
    end
    end
```

Kho xem kết quả kiểm tra trước trên màn hình và chỉ gửi yêu cầu đảo khi phiếu đủ điều kiện và đã xác nhận. Khi ghi thật, hệ thống kiểm lại quyền đảo/ghi, phiên bản GR và PO, tồn và chứng từ phụ thuộc. [Kiểm tra trước][reverse-preflight] · [Lệnh đảo][gr-reverse] · [Modal đảo GR][gr-reverse-fe]

Với phiếu nhập mua thường, hệ thống duyệt các movement gốc theo thứ tự ngược và trừ đúng lượng đã nhận trên số dư `STORE`. Sau vòng lặp, lệnh kiểm sức chứa và lưu giao dịch đảo. Lệnh xử lý cặp hồ sơ cất hàng đủ điều kiện trước khi chuyển GR sang `REVERSED`, cập nhật PO và lưu phiếu đảo `POSTED`. [Movement đảo][reverse-movements] · [Lưu kết quả đảo][reverse-save]

Lệnh hủy TO cất hàng trước, rồi hủy ITR liên kết với GR đang đảo, khi cả hai còn `OPEN` và chưa có dòng công việc. Cả hai được lưu ở `CANCELLED` trong cùng giao dịch đảo. Chứng từ phụ thuộc có thể chặn đảo. PO đã `CLOSED` giữ trạng thái đó. [Điều kiện đảo][reverse-eligible] · [Lưu kết quả đảo][reverse-save]

Khi cần sửa sai phiếu đã ghi, hoàn tất đảo trước rồi [lập nháp mới từ PO](#tao-nhap-phieu-nhap-mua). Nếu PO còn lượng nhận nhưng đang `CLOSED`, dùng [UC-13](#mo-lai-po) để mở lại trước khi tạo nháp. [Điều kiện mở lại PO][po-qty] · [Hướng dẫn nhập kho theo PO](../08_api/GOODS_RECEIPTS.md#phiếu-nhập-kho-theo-po)

<a id="so-simple-va-xuat-kho"></a>

## Đơn bán và xuất kho bán hàng

Trang 18–23 gồm sơ đồ lớp đơn bán, tạo nháp, sửa nháp, xác nhận, mở lại hoặc hủy và chốt thiếu. Trang 24–28 gồm sơ đồ lớp phiếu xuất và các thao tác lập từ đơn bán, sửa hoặc hủy nháp, ghi xuất. Đơn bán đi qua `SalesOrderRoutes`, `SalesOrderController` và các service đọc, ghi tương ứng. Xác nhận SO cam kết số lượng. Lập phiếu nháp giữ số lượng theo dòng và ô nguồn. Ghi xuất tiêu thụ phần giữ, trừ tồn và cập nhật SO thành `PARTIAL` hoặc `COMPLETED`. [Hợp đồng SO](../08_api/sales-orders/README.md) · [Hợp đồng phiếu xuất](../08_api/GOODS_ISSUES.md)

Trang 26 và 28 mô tả Nhân viên kho sửa nháp và ghi xuất phiếu từ đơn bán. Chủ cửa hàng cũng có quyền hiệu lực đối với hai thao tác này. Trang 27 mô tả Nhân viên kho, Chủ cửa hàng và Sales hủy phiếu xuất nháp. Với Sales, đơn bán nguồn phải do chính Sales lập. Bước tạo phiếu từ đơn bán thuộc Sales và đi qua quyền `sales_order:update`. [Ma trận quyền runtime][permissions] · [Lệnh phiếu xuất][issue-service] · [Phạm vi phiếu trực tiếp][direct-issue-access].

### 18 · Sales Order — Class Diagram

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
    class SalesOrderRoutes["#60;#60;router#62;#62;<br/>SalesOrderRoutes"]
    class SalesOrderController["#60;#60;controller#62;#62;<br/>SalesOrderController"]
    class SalesOrderController {
        + create() : void
        + update() : void
        + confirm() : void
        + reopen() : void
        + cancel() : void
        + closeShort() : void
        + createGoodsIssue() : void
    }
    class SalesOrderService["#60;#60;service#62;#62;<br/>SalesOrderService"]
    class SalesOrderService {
        + createSalesOrder() : Object
        + updateDraftSalesOrder() : Object
        + confirmSalesOrder() : Object
        + reopenSalesOrder() : Object
        + cancelSalesOrder() : Object
        + closeShortSalesOrder() : Object
    }
    class SalesOrderReadService["#60;#60;service#62;#62;<br/>SalesOrderReadService"]
    class SalesOrderReadService {
        + listSalesOrders() : Object
        + getSalesOrder() : Object
    }
    class SalesOrder["#60;#60;entity#62;#62;<br/>SalesOrder"]
    class SalesOrder {
        + workflowStatus : WorkflowStatus
        + version : Integer
        + header.neededOn : Date
        + header.customerName : String
        + header.customerPhone : String
        + header.deliveryAddressSnapshot : String [0..1]
        + header.externalReferenceId : ObjectId
        + items : SalesOrderItem [1..*]
    }
    class ExternalReference["#60;#60;entity#62;#62;<br/>ExternalReference"]
    class ExternalReference {
        + sourceSystem : String
        + referenceNo : String
        + referenceKind : String
    }
    class ReplenishmentRequest["#60;#60;entity#62;#62;<br/>ReplenishmentRequest"]
    class ReplenishmentRequest {
        + header.salesOrderId : DocumentIdentity [0..1]
        + workflowStatus : WorkflowStatus
    }
    class SalesGoodsIssue["#60;#60;entity#62;#62;<br/>SalesGoodsIssue"]
    class SalesGoodsIssue {
        + header.salesOrderId : DocumentIdentity
        + workflowStatus : WorkflowStatus
        + items : SalesGoodsIssueItem [1..*]
    }
    SalesOrderRoutes ..> SalesOrderController
    SalesOrderController ..> SalesOrderService
    SalesOrderController ..> SalesOrderReadService
    SalesOrderReadService ..> SalesOrder
    SalesOrderService ..> SalesOrder
    SalesOrderService ..> ExternalReference
    SalesOrder "1" --> "1" ExternalReference
    ReplenishmentRequest "0..*" --> "0..1" SalesOrder
    SalesGoodsIssue "0..*" --> "1" SalesOrder
```

### 19 · Create a Sales Order Draft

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
    actor A as Sales Staff
    participant U as #60;#60;boundary#62;#62;<br/>:SalesOrderEditor
    participant R as #60;#60;router#62;#62;<br/>:SalesOrderRouter
    participant C as #60;#60;controller#62;#62;<br/>:SalesOrderController
    participant S as #60;#60;service#62;#62;<br/>:SalesOrderService
    participant M as #60;#60;entity#62;#62;<br/>:SalesOrderModel
    participant D as :MongoDB
    A->>U: Save sales order draft
    U->>R: Create sales order draft
    R->>C: create()
    C->>S: createSalesOrder()
    S->>S: command()
    alt Matching operation already stored
    S->>S: Replay prior sales order result
    S-->>S: priorSalesOrder
    S-->>C: Prior salesOrderId
    C-->>R: Prior salesOrderId
    R-->>U: Prior salesOrderId
    U-->>A: Sales order draft saved
    else New request with valid details
    S->>M: save()
    M->>D: insertOne()
    D-->>M: insertedId
    M-->>S: workflowStatus = DRAFT
    S-->>C: salesOrderId
    C-->>R: salesOrderId
    R-->>U: salesOrderId
    U-->>A: Sales order draft saved
    else Request rejected
    S-->>C: Draft creation rejected
    C-->>R: Draft creation rejected
    R-->>U: Draft creation rejected
    U-->>A: Why the draft could not be saved
    end
```

### 20 · Update a Sales Order Draft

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
    actor A as Sales Staff
    participant U as #60;#60;boundary#62;#62;<br/>:SalesOrderEditor
    participant R as #60;#60;router#62;#62;<br/>:SalesOrderRouter
    participant C as #60;#60;controller#62;#62;<br/>:SalesOrderController
    participant S as #60;#60;service#62;#62;<br/>:SalesOrderService
    participant M as #60;#60;entity#62;#62;<br/>:SalesOrderModel
    participant D as :MongoDB
    A->>U: Save sales order edits
    U->>R: Update sales order draft
    R->>C: update()
    C->>S: updateDraftSalesOrder()
    S->>M: Load the sales order draft
    M->>D: Read sales draft
    D-->>M: salesOrder
    M-->>S: salesOrder
    S->>S: checkVersion()
    alt Owned draft with valid lines
    S->>M: Save the edited draft
    M->>D: findAndModify()
    D-->>M: writeResult
    M-->>S: Updated draft and version
    S-->>C: Updated sales order and version
    C-->>R: Updated sales order and version
    R-->>U: Updated sales order and version
    U-->>A: Sales order draft updated
    else Request rejected
    S-->>C: Update rejected
    C-->>R: Update rejected
    R-->>U: Update rejected
    U-->>A: Why the draft could not be edited
    end
```

### 21 · Confirm a Sales Order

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
    actor A as Sales Staff
    participant U as #60;#60;boundary#62;#62;<br/>:SalesOrderEditor
    participant R as #60;#60;router#62;#62;<br/>:SalesOrderRouter
    participant C as #60;#60;controller#62;#62;<br/>:SalesOrderController
    participant S as #60;#60;service#62;#62;<br/>:SalesOrderService
    participant N as #60;#60;utility#62;#62;<br/>:ProductAvailability
    participant B as #60;#60;entity#62;#62;<br/>:InventoryBalanceModel
    participant M as #60;#60;entity#62;#62;<br/>:SalesOrderModel
    participant D as :MongoDB
    A->>U: Review the saved draft
    alt Screen already shows a stock shortage
    U-->>A: Stock shortage, confirmation disabled
    opt Eligible purchase request
    A->>U: Create purchase request
    U-->>A: Linked replenishment form
    end
    else Confirmation available
    A->>U: Confirm sales order
    U->>R: Confirm sales order
    R->>C: confirm()
    C->>S: confirmSalesOrder()
    alt Same request already processed
    S->>S: Replay prior confirmation
    S-->>S: priorConfirmation
    S-->>C: Prior confirmation result
    C-->>R: priorConfirmation
    R-->>U: priorConfirmation
    U-->>A: Sales order confirmed
    else New confirmation request
    S->>M: Load the sales order draft
    M->>D: Read sales draft
    D-->>M: salesOrder
    M-->>S: salesOrder
    S->>N: assertNetDecrease()
    N->>B: Read eligible shelf balances
    B->>D: Read shelf balances
    D-->>B: eligibleShelfBalances
    B-->>N: eligibleShelfBalances
    N-->>S: Availability or stock shortage
    alt Enough stock for all lines
    S->>M: Mark the order confirmed
    M->>D: findAndModify()
    D-->>M: writeResult
    M-->>S: workflowStatus = CONFIRMED
    S-->>C: workflowStatus = CONFIRMED
    C-->>R: Confirmed sales order
    R-->>U: Confirmed sales order
    U-->>A: Sales order confirmed
    else Confirmation rejected
    S-->>C: Stock shortage or rejection reason
    C-->>R: Stock shortage or rejection
    R-->>U: Stock shortage or rejection
    U-->>A: Stock shortage or rejection reason
    end
    end
    end
```

Màn hình vô hiệu hóa xác nhận khi đã thấy thiếu hàng. Nếu đủ điều kiện mua bổ sung, Sales có thể mở form yêu cầu mua ngay từ đơn nháp. Khi nhận lệnh, BE kiểm lại quyền, phiên bản, trạng thái và khả dụng dưới khóa sản phẩm. Tuyến gửi lệnh trả `409 ERR-SO-409-001` nếu kệ thiếu, và đơn giữ ở `DRAFT`. [Xử lý trên FE](../../../../fe/src/features/sales-execution/SalesOrderEditor.tsx#L751) · [Xác nhận trên BE](../../../src/modules/sales-orders/sales-order.service.js#L195)

### 22 · Reopen or Cancel a Sales Order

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
    actor A as Sales Staff
    participant U as #60;#60;boundary#62;#62;<br/>:SalesOrderEditor
    participant R as #60;#60;router#62;#62;<br/>:SalesOrderRouter
    participant C as #60;#60;controller#62;#62;<br/>:SalesOrderController
    participant S as #60;#60;service#62;#62;<br/>:SalesOrderService
    participant M as #60;#60;entity#62;#62;<br/>:SalesOrderModel
    participant I as #60;#60;entity#62;#62;<br/>:SalesGoodsIssueModel
    participant D as :MongoDB
    alt Reopen a confirmed order
    A->>U: Reopen sales order
    U->>R: Reopen sales order
    R->>C: reopen()
    C->>S: reopenSalesOrder()
    S->>I: Check for active linked issues
    I->>D: Find active issues
    D-->>I: hasLinkedIssue
    I-->>S: hasLinkedIssue
    alt Confirmed and no active issue
    S->>M: Move the order back to draft
    M->>D: findAndModify()
    D-->>M: writeResult
    M-->>S: workflowStatus = DRAFT
    S-->>C: workflowStatus = DRAFT
    C-->>R: Editable draft
    R-->>U: Editable draft
    U-->>A: Editable sales order draft
    else Request rejected
    S-->>C: Reopen rejected
    C-->>R: Reopen rejected
    R-->>U: Reopen rejected
    U-->>A: Why the order could not be reopened
    end
    else Cancel with a reason
    A->>U: Cancel sales order
    U->>R: Cancel sales order
    R->>C: cancel()
    C->>S: cancelSalesOrder()
    opt Order is CONFIRMED
    S->>I: Check for active linked issues
    I->>D: Find active issues
    D-->>I: hasLinkedIssue
    I-->>S: hasLinkedIssue
    end
    alt Draft or confirmed with no active issue
    S->>M: Mark the order cancelled
    M->>D: Persist cancellation
    D-->>M: writeResult
    M-->>S: workflowStatus = CANCELLED
    S-->>C: workflowStatus = CANCELLED
    C-->>R: Cancellation result
    R-->>U: Cancellation result
    U-->>A: Sales order cancelled
    else Request rejected
    S-->>C: Cancellation rejected
    C-->>R: Cancellation rejected
    R-->>U: Cancellation rejected
    U-->>A: Why the order could not be cancelled
    end
    end
```

### 23 · Close the Unissued Sales Order Quantity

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
    actor A as Sales Staff
    participant U as #60;#60;boundary#62;#62;<br/>:SalesOrderCloseShortDialog
    participant R as #60;#60;router#62;#62;<br/>:SalesOrderRouter
    participant C as #60;#60;controller#62;#62;<br/>:SalesOrderController
    participant S as #60;#60;service#62;#62;<br/>:SalesOrderService
    participant M as #60;#60;entity#62;#62;<br/>:SalesOrderModel
    participant I as #60;#60;entity#62;#62;<br/>:SalesGoodsIssueModel
    participant D as :MongoDB
    A->>U: Close unissued quantities with a reason
    U->>R: Close unissued sales order quantities
    R->>C: closeShort()
    C->>S: closeShortSalesOrder()
    S->>M: Load the current sales order
    M->>D: Read sales order
    D-->>M: salesOrder
    M-->>S: salesOrder
    S->>I: Check for draft goods issues
    I->>D: Find draft issues
    D-->>I: hasDraftIssue
    I-->>S: hasDraftIssue
    alt PARTIAL and no draft issues
    loop Each unfulfilled sales line
    S->>S: Calculate the unissued base quantity
    S-->>S: Unissued quantity
    end
    S->>M: Save the unissued quantities
    M->>D: findAndModify()
    D-->>M: writeResult
    M-->>S: workflowStatus = COMPLETED
    S-->>C: workflowStatus = COMPLETED
    C-->>R: Completed sales order
    R-->>U: Completed sales order
    U-->>A: Completed order and unissued quantities
    else Request rejected
    S-->>C: Short closure rejected
    C-->>R: Short closure rejected
    R-->>U: Short closure rejected
    U-->>A: Why the order could not be closed
    end
```

### 24 · Sales Goods Issue — Class Diagram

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
    class GoodsIssueController["#60;#60;controller#62;#62;<br/>GoodsIssueController"]
    class GoodsIssueController {
        + detail() : void
        + update() : void
        + cancel() : void
        + post() : void
    }
    class GoodsIssueService["#60;#60;service#62;#62;<br/>GoodsIssueService"]
    class GoodsIssueService {
        + getIssue() : Object
        + updateIssue() : Object
        + cancelIssue() : Object
        + postIssue() : Object
    }
    class DirectSalesService["#60;#60;service#62;#62;<br/>DirectSalesService"]
    class DirectSalesService {
        + createFromSalesOrder() : Object
        + updateDraft() : Object
        + post() : Object
    }
    class SalesGoodsIssue["#60;#60;entity#62;#62;<br/>SalesGoodsIssue"]
    class SalesGoodsIssue {
        + workflowStatus : WorkflowStatus
        + version : Integer
        + header.salesOrderId : DocumentIdentity
        + header.warehouseId : ObjectId
        + header.fulfillmentMode : DIRECT
        + items : SalesGoodsIssueItem [1..*]
        + stockTransactionId : ObjectId [0..1]
        + customerReceipts : CustomerReceipt [*]
    }
    class SalesOrder["#60;#60;entity#62;#62;<br/>SalesOrder"]
    class SalesOrder {
        + workflowStatus : WorkflowStatus
        + version : Integer
        + items : SalesOrderItem [1..*]
    }
    class StockReservation["#60;#60;entity#62;#62;<br/>StockReservation"]
    class StockReservation {
        + demandRef : DocumentLineReference
        + executionRef : DocumentLineReference [0..1]
        + balanceId : ObjectId
        + reservedQty : Decimal128
        + consumedQty : Decimal128
        + releasedQty : Decimal128
    }
    class InventoryBalance["#60;#60;entity#62;#62;<br/>InventoryBalance"]
    class InventoryBalance {
        + batchId : ObjectId
        + holdingPointId : ObjectId
        + ownerType : String
        + qualityStatus : String
        + quantityBase : Decimal128
        + packagingPortions : PackagingPortion [*]
    }
    class StockTransaction["#60;#60;entity#62;#62;<br/>StockTransaction"]
    class StockTransaction {
        + sourceType : String
        + sourceId : DocumentIdentity
        + operation : String
        + occurredAt : Date
        + movements : StockMovement [*]
    }
    GoodsIssueController ..> GoodsIssueService
    GoodsIssueService ..> DirectSalesService
    GoodsIssueService ..> SalesGoodsIssue
    DirectSalesService ..> SalesGoodsIssue
    DirectSalesService ..> StockReservation
    SalesGoodsIssue "0..*" --> "1" SalesOrder
    StockReservation "0..*" --> "1" SalesGoodsIssue
    SalesGoodsIssue "0..*" --> "1..*" InventoryBalance
    StockReservation "0..*" --> "1" InventoryBalance
    SalesGoodsIssue "0..1" --> "0..1" StockTransaction
```

### 25 · Create a Sales Goods Issue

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
    actor A as Sales Staff
    participant U as #60;#60;boundary#62;#62;<br/>:SalesOrderCreateIssueDialog
    participant R as #60;#60;router#62;#62;<br/>:SalesOrderRouter
    participant C as #60;#60;controller#62;#62;<br/>:SalesOrderController
    participant S as #60;#60;service#62;#62;<br/>:DirectSalesService
    participant O as #60;#60;entity#62;#62;<br/>:SalesOrderModel
    participant B as #60;#60;entity#62;#62;<br/>:InventoryBalanceModel
    participant M as #60;#60;entity#62;#62;<br/>:SalesGoodsIssueModel
    participant H as #60;#60;utility#62;#62;<br/>:DirectSalesHolds
    participant D as :MongoDB
    A->>U: Create a direct goods issue
    U->>R: Create a goods issue from the sales order
    R->>C: createGoodsIssue()
    C->>S: createFromSalesOrder()
    S->>O: Load the owned sales order
    O->>D: Read sales order
    D-->>O: salesOrder
    O-->>S: salesOrder
    S->>S: salesIssueAvailability()
    alt Available quantities cover the issue
    loop Each requested sales line
    S->>B: Read eligible shelf balances
    B->>D: Read shelf balances
    D-->>B: Eligible lots and shelf balances
    B-->>S: Eligible lots and shelf balances
    alt One lot can cover the full line
    S->>S: Select the oldest lot that covers the full quantity
    S-->>S: allocations
    else No lot can cover the full line
    S->>S: Allocate across eligible lots, oldest first
    S-->>S: allocations
    end
    end
    S->>M: Save the draft goods issue
    M->>D: insertOne()
    D-->>M: insertedId
    M-->>S: workflowStatus = DRAFT
    loop Each issue line
    S->>H: createIssueLineHold()
    H-->>S: Hold recorded on source balance
    end
    S-->>C: goodsIssueId
    C-->>R: goodsIssueId
    R-->>U: goodsIssueId
    U-->>A: Draft goods issue created
    else Request rejected
    S-->>C: Stock shortage or rejection reason
    C-->>R: Stock shortage or rejection
    R-->>U: Stock shortage or rejection
    U-->>A: Stock shortage or rejection reason
    end
```

Với mỗi dòng, hệ thống cộng lượng có thể lấy trên các ô hợp lệ của từng lô và chọn lô cũ nhất đủ cả dòng. Nếu từng lô đều thiếu nhưng tổng lượng đủ, hệ thống phân bổ qua nhiều lô theo thứ tự cũ trước. Ví dụ cần 8 viên, lô cũ có 4 và lô mới có 8 thì lấy cả 8 từ lô mới. Một lô có thể lấy từ nhiều ô. Với dòng theo thùng, tính lượng có thể lấy theo số thùng nguyên tại từng ô. [Chọn lô và chia theo ô](../../../src/modules/goods-issues/direct-sales.service.js#L379)

### 26 · Update a Draft Sales Goods Issue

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
    actor A as Warehouse Staff
    participant U as #60;#60;boundary#62;#62;<br/>:DirectSales
    participant R as #60;#60;router#62;#62;<br/>:GoodsIssueRouter
    participant C as #60;#60;controller#62;#62;<br/>:GoodsIssueController
    participant S as #60;#60;service#62;#62;<br/>:GoodsIssueService
    participant V as #60;#60;service#62;#62;<br/>:DirectSalesService
    participant B as #60;#60;entity#62;#62;<br/>:InventoryBalanceModel
    participant H as #60;#60;entity#62;#62;<br/>:StockReservationModel
    participant M as #60;#60;entity#62;#62;<br/>:SalesGoodsIssueModel
    participant D as :MongoDB
    A->>U: Save draft issue changes
    U->>R: Update draft goods issue
    R->>C: update()
    C->>S: updateIssue()
    S->>S: issueSource()
    S-->>S: issueContext
    alt Valid changes saved
    S->>V: updateDraft()
    loop Each changed issue line
    V->>B: Load the eligible source balance
    B->>D: Read source balance
    D-->>B: sourceBalance
    B-->>V: sourceBalance
    V->>H: Load existing issue holds
    H->>D: Read issue holds
    D-->>H: issueHolds
    H-->>V: issueHolds
    V->>H: Adjust or release the hold
    H->>D: findAndModify()
    D-->>H: writeResult
    H-->>V: Adjusted or released hold
    end
    V-->>S: Updated lines
    S->>M: Save the revised issue lines
    M->>D: Persist revised lines
    D-->>M: writeResult
    M-->>S: goodsIssueDraft
    S-->>C: Updated goods issue draft
    C-->>R: Updated goods issue draft
    R-->>U: Updated goods issue draft
    U-->>A: Updated quantities and source locations
    else Request rejected
    S-->>C: Update rejected
    C-->>R: Update rejected
    R-->>U: Update rejected
    U-->>A: Why the draft could not be edited
    end
```

### 27 · Cancel a Draft Sales Goods Issue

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
    actor A as Sales Staff
    actor Warehouse as Warehouse Staff
    actor Owner as Store Owner
    participant U as #60;#60;boundary#62;#62;<br/>:Goods issue cancellation UI
    participant R as #60;#60;router#62;#62;<br/>:GoodsIssueRouter
    participant C as #60;#60;controller#62;#62;<br/>:GoodsIssueController
    participant S as #60;#60;service#62;#62;<br/>:GoodsIssueService
    participant H as #60;#60;entity#62;#62;<br/>:StockReservationModel
    participant M as #60;#60;entity#62;#62;<br/>:SalesGoodsIssueModel
    participant D as :MongoDB
    alt Sales Staff and draft issue from own sales order
    A->>U: Cancel draft issue with a reason
    else Warehouse Staff and draft issue in assigned warehouse
    Warehouse->>U: Cancel draft issue with a reason
    else Store Owner and draft issue
    Owner->>U: Cancel draft issue with a reason
    end
    U->>R: Cancel draft goods issue
    R->>C: cancel()
    C->>S: cancelIssue()
    S->>S: issueSource()
    S-->>S: issueContext
    S->>S: checkVersion()
    alt Eligible draft cancellation
    S->>H: Load the holds for this issue
    H->>D: Read issue holds
    D-->>H: issueHolds
    H-->>S: issueHolds
    loop Each active issue hold
    S->>H: Release the active hold
    H->>D: findAndModify()
    D-->>H: writeResult
    H-->>S: Hold released
    end
    S->>M: Mark the draft issue cancelled
    M->>D: Persist cancellation
    D-->>M: writeResult
    M-->>S: workflowStatus = CANCELLED
    S-->>C: workflowStatus = CANCELLED
    C-->>R: Cancellation result
    R-->>U: Cancellation result
    alt Sales Staff initiated cancellation
    U-->>A: Draft goods issue cancelled
    else Warehouse Staff initiated cancellation
    U-->>Warehouse: Draft goods issue cancelled
    else Store Owner initiated cancellation
    U-->>Owner: Draft goods issue cancelled
    end
    else Cancellation rejected
    S-->>C: Cancellation rejected
    C-->>R: Cancellation rejected
    R-->>U: Cancellation rejected
    alt Sales Staff initiated cancellation
    U-->>A: Why the issue could not be cancelled
    else Warehouse Staff initiated cancellation
    U-->>Warehouse: Why the issue could not be cancelled
    else Store Owner initiated cancellation
    U-->>Owner: Why the issue could not be cancelled
    end
    end
```

### 28 · Post a Sales Goods Issue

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
    actor A as Warehouse Staff
    participant U as #60;#60;boundary#62;#62;<br/>:DirectSales
    participant R as #60;#60;router#62;#62;<br/>:GoodsIssueRouter
    participant C as #60;#60;controller#62;#62;<br/>:GoodsIssueController
    participant S as #60;#60;service#62;#62;<br/>:GoodsIssueService
    participant V as #60;#60;service#62;#62;<br/>:DirectSalesService
    participant K as #60;#60;utility#62;#62;<br/>:Stock
    participant H as #60;#60;entity#62;#62;<br/>:StockReservationModel
    participant B as #60;#60;entity#62;#62;<br/>:InventoryBalanceModel
    participant X as #60;#60;entity#62;#62;<br/>:StockTransactionModel
    participant O as #60;#60;entity#62;#62;<br/>:SalesOrderModel
    participant M as #60;#60;entity#62;#62;<br/>:SalesGoodsIssueModel
    participant D as :MongoDB
    A->>U: Post direct goods issue
    U->>R: Post sales goods issue
    R->>C: post()
    C->>S: postIssue()
    alt Same posting request
    S-->>C: Prior posting result
    C-->>R: Prior posting result
    R-->>U: Prior posting result
    U-->>A: Goods issue posted and quantities updated
    else New posting request
    S->>S: issueSource()
    S-->>S: issueContext
    S->>S: checkVersion()
    alt Authorized draft with an eligible order
    S->>V: post()
    loop Each issue line
    V->>B: Load the source shelf balance
    B->>D: Read shelf balance
    D-->>B: sourceBalance
    B-->>V: sourceBalance
    V->>H: Load reservations for the source
    H->>D: Read reservations
    D-->>H: sourceReservations
    H-->>V: sourceReservations
    V->>H: Consume the reserved quantity
    H->>D: findAndModify()
    D-->>H: writeResult
    H-->>V: Reservations consumed
    V->>K: takeStock()
    K-->>V: Stock deduction and movement
    end
    V->>X: Save the PGI transaction
    X->>D: Save the PGI transaction
    D-->>X: insertedId
    X-->>V: stockTransactionId
    V->>O: Update sales fulfillment status
    O->>D: Persist fulfillment
    D-->>O: writeResult
    O-->>V: PARTIAL or COMPLETED
    V-->>S: Posting reference and issue updates
    S->>M: Mark the goods issue posted
    M->>D: Persist posted issue
    D-->>M: writeResult
    M-->>S: workflowStatus = POSTED
    S-->>C: Posting reference and fulfillment status
    C-->>R: Posting result
    R-->>U: Posting result
    U-->>A: Goods issue posted and quantities updated
    else Posting rejected
    S-->>C: Posting error
    C-->>R: Posting error
    R-->>U: Posting error
    U-->>A: Why posting failed
    end
    end
```

Phiếu xuất từ đơn bán dùng chế độ `DIRECT`. Nhân viên kho ghi xuất từ `DRAFT` sang `POSTED` tại ô nguồn. BE chặn cả tạo lệnh soạn và xác nhận soạn cho phiếu này. [Tạo lệnh soạn](../../../src/modules/goods-issues/goods-issue.service.js#L181) · [Xác nhận soạn](../../../src/modules/goods-issues/sales-picking.service.js#L29)

## Nguồn đối chiếu

Các điều kiện chuyển trạng thái và ghi tồn được giải thích theo từng trang. [Quy tắc nghiệp vụ mua và nhập hàng](../02_nghiep_vu/WMSD_Quy_tac_nghiep_vu_mua_va_nhap_hang.md) ghi chi tiết chính sách nghiệp vụ.

| Trang | HTTP theo thứ tự thao tác trên hình |
| --- | --- |
| 2–5 | `POST /api/replenishments`, `PUT /api/replenishments/:id`, `POST /api/replenishments/:id/review`, `POST /api/replenishments/:id/cancel`. Gửi duyệt dùng `POST /api/replenishments/:id/submit`. |
| 7–12 | `POST /api/purchase-orders` rồi `POST /api/purchase-orders/:id/confirm`. Các trang sau dùng `PUT /api/purchase-orders/:id` hoặc `POST` vào các hậu tố `/:id/expected-on`, `/:id/close-remainder`, `/:id/reopen`, `/:id/cancel`. |
| 14 | `GET /api/purchase-orders/:id/inspection-context` để tải ngữ cảnh PO, sau đó `POST /api/purchase-orders/:id/inspections` để lưu nháp. |
| 15 | `POST /api/goods-inspections/:id/receive` để ghi nhập. |
| 16 | `POST /api/putaway/tasks/:id/confirm`. |
| 17 | `GET /api/goods-receipts/purchase/:id/reversal-preflight`, `POST /api/goods-receipts/purchase/:id/reverse`. |
| 19–23 | `POST /api/sales-orders`, `PUT /api/sales-orders/:id` hoặc `POST /api/sales-orders/:id/update`, rồi `POST` vào các hậu tố `/:id/confirm`, `/:id/reopen`, `/:id/cancel` hoặc `/:id/close-short`. |
| 25–28 | `POST /api/sales-orders/:id/goods-issues`, `GET` và `PUT /api/goods-issues/:id`, `POST /api/goods-issues/:id/cancel`, `POST /api/goods-issues/:id/post`. |

[mount]: ../../../src/routes.js#L64
[permissions]: ../../../src/config/permissions.js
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
[issue-service]: ../../../src/modules/goods-issues/goods-issue.service.js
[direct-issue-access]: ../../../src/modules/goods-issues/direct-sales.service.js
