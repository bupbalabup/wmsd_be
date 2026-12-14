# Kiểm tra tự động trên GitHub Actions

FE và BE là hai repo độc lập. Mỗi repo đọc workflow `.github/workflows/ci.yml` ở thư mục gốc của mình. Workflow chạy trên Ubuntu với Node.js 26 khi mở hoặc cập nhật pull request vào `main` và khi push vào `main`. Có thể chạy thủ công từ tab Actions sau khi workflow có mặt trên nhánh mặc định.

Job BE tạm dùng runner `ubuntu-22.04` vì MongoDB 8.0 từ chối khởi động trên kernel của runner `ubuntu-24.04` trong lần chạy đã ghi nhận. Khi bước khởi tạo lỗi, workflow in trạng thái container và log MongoDB. Xem [log lần chạy lỗi](https://github.com/minhoa2005/building-material-management/actions/runs/42635769959/job/129223389790) và [hướng dẫn tạm thời của GitHub Actions](https://github.com/actions/runner-images/issues/15005).

| Repo | Cài thư viện                                                           | Kiểm tra                                                                                                      |
| ---- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| BE   | `npm ci --no-audit` theo `package-lock.json`                           | `npm run docs:check`, `npm run test:coverage`, và `diff-cover` với ngưỡng 80% trên các dòng `src/**` thay đổi |
| FE   | pnpm 12.15.0 và `pnpm install --frozen-lockfile` theo `pnpm-lock.yaml` | `pnpm build` (gồm kiểm tra TypeScript), `pnpm test --maxWorkers=2 --testTimeout=60000`, `pnpm lint`           |

Chạy các lệnh trong thư mục gốc của repo tương ứng để tái hiện một lỗi CI. Job BE khởi tạo MongoDB 8.0 dạng replica set một node tên `rs0`. Job đặt `RUN_NATIVE_API_TESTS=1`, `RUN_GOODS_RECEIPT_TESTS=1` và `RUN_RETURNS_NATIVE_TESTS=1` khi chạy `npm run test:coverage`. Các suite tích hợp tạo database thử nghiệm riêng, gồm `returns_test_*` cho nghiệp vụ trả hàng, rồi tự xóa sau khi chạy. Để chạy local, dùng replica set `rs0` trên loopback và đặt cả ba biến môi trường. Các test cần cấu hình database cục bộ riêng hoặc dịch vụ lưu bằng chứng được bật theo hướng dẫn tương ứng. Workflow không cần secret hoặc kết nối database ứng dụng.

Lint FE hiện có lỗi tồn đọng. Bước lint vẫn ghi kết quả vào log Actions và chạy ở chế độ tham khảo. Build và test FE quyết định trạng thái CI.

## Chạy unit test BE theo module hoặc luồng

Đặt test của hàm BE trong `test/unit/<module>/*.test.js` khi suite thuộc một module. Ví dụ `replenishments` và `purchase-orders` khớp tên thư mục trong `src/modules`. Ca nhập mua dùng nhiều module tiếp tục nằm ở `test/unit/purchasing`. Chạy `npm run test:unit` để kiểm tất cả các nhóm mà không cần MongoDB, hoặc chạy riêng một module bằng `node --test "test/unit/purchase-orders/*.test.js"`.

`npm test` và `npm run test:coverage` tìm `test/**/*.test.js`, gồm unit nằm trong thư mục luồng và các bộ tích hợp. Các bộ tích hợp tiếp tục đọc biến môi trường theo hướng dẫn trong từng tệp.

### Đối chiếu 184 mã trong Report 5.1

Chạy `npm run test:unit:report5.1` từ thư mục backend để lấy kết quả cho 176 mã được nạp trong bảng dưới. Lệnh chọn thư mục theo nhóm báo cáo và các bài có tên bắt đầu bằng `UTC-`. Tám mã WarehouseTransfer thuộc luồng BF04 đã gỡ khỏi bản một kho được loại khỏi lượt chạy.

Phạm vi 184 mã lấy từ bảng Sub total gồm 13 nhóm tại [Test Statistics](https://docs.google.com/spreadsheets/d/1cn1yrr5ky36zpQ43LihxNYWZo5H4dR3WSqfkVcBTqs8/edit?gid=312948986#gid=312948986). Tìm theo mã `UTC-…` trong tên test để đối chiếu từng dòng. Các tab Login, AdminPermissions, System và StocktakeFlow nằm ngoài tổng này.

| Nhóm trong Report 5.1 | Thư mục trong `test/unit` | Chạy | Skip |
| --- | --- | ---: | ---: |
| Replenishment và PurchaseOrder | `replenishments`, `purchase-orders` | 64 | 0 |
| CustomerReturn, SupplierReturn, ReturnTrace, DefectIntake | `return-workflows` | 32 | 0 |
| WarehouseLocation và InventoryMovement | `warehouse-stock` | 30 | 0 |
| LocationMovement | `location-movements` | 9 | 0 |
| Stocktake Session & Plan | `stocktake-closure`, `stocktake-plans` | 20 | 0 |
| Account & Role | `users` | 10 | 5 |
| Audit Log | `system` | 6 | 0 |
| **Tổng trong lượt chạy** | | **171** | **5** |

Năm mã skip `UTC-BH-030`, `032`, `033`, `034` và `035` thuộc cơ chế vai trò tự tạo đã gỡ. Ca kiểm quyền còn hiệu lực dùng danh mục quyền cố định. Các ca kiểm phạm vi kho dùng một kho hiện hành, với tài khoản được gán kho hoặc chưa được gán kho.

`UTC-BH-025` kiểm hợp đồng quản trị hiện hành: hồ sơ có vai trò ngừng hoạt động vẫn đọc được để thay vai trò, với danh sách quyền trống. Hai mã `UTC-FD-001–002` gọi trực tiếp hàm xử lý chứng từ giao thất bại lịch sử. Các bài dùng dữ liệu giả và mock Mongoose, kể cả những bài kiểm bước tạo giao dịch hoặc cất hàng.

## Chạy Jest trên máy phát triển

Chạy `npm run test:jest` trong repo BE để chạy các tệp `test/jest/**/*.jest.js`. Chạy `pnpm test:jest` trong repo FE để chạy các tệp `.jest.ts` và `.jest.tsx` trong `test/jest/`. Cả hai lệnh dùng cờ `--experimental-vm-modules` của Node.js để nạp module ESM. [Hướng dẫn Jest về ESM](https://jestjs.io/docs/ecmascript-modules).

Các lệnh test trong CI tiếp tục dùng `node:test` cho BE và Vitest cho FE.
