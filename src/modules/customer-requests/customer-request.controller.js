import { ApiError } from "../../shared/utils/ApiError.js";
import { formatApiResponse } from "../../shared/utils/ApiResponse.js";
import { catchAsync } from "../../shared/utils/catchAsync.js";
import {
  getProductOption,
  getProductOptions,
  searchProductOptions,
} from "../../shared/utils/product-options.js";
import { createFromCustomerRequest } from "../goods-issues/direct-sales.service.js";
import { authorizeCustomerRequestWrite } from "./customer-request.access.js";
import { getCustomerRequestActivity } from "./customer-request.activity.js";
import * as readService from "./customer-request.read.service.js";
import * as service from "./customer-request.service.js";
import {
  detailParams,
  customerRequestListQuery,
} from "./customer-request.validation.js";

export const PRODUCT_OPTION_ACCESS = { permission: "customer_request:create" };

const parse = (schema, value) => {
  const result = schema.safeParse(value);
  if (!result.success) throw new ApiError(400, "ID hoặc bộ lọc không hợp lệ");
  return result.data;
};

export const requireCustomerRequestWrite = catchAsync(
  async (req, _res, next) => {
    const { id } = parse(detailParams, req.params);
    await authorizeCustomerRequestWrite(id, req.user);
    next();
  },
);

export const searchProducts = catchAsync(async (req, res) => {
  const data = await searchProductOptions(
    req.user,
    req.validated.query.q,
    PRODUCT_OPTION_ACCESS,
  );
  formatApiResponse(res, { data });
});

export const productBatch = catchAsync(async (req, res) => {
  const data = await getProductOptions(req.user, req.validated.body.productIds, PRODUCT_OPTION_ACCESS);
  formatApiResponse(res, { data });
});

export const getProduct = catchAsync(async (req, res) => {
  const data = await getProductOption(
    req.user,
    req.validated.params.productId,
    PRODUCT_OPTION_ACCESS,
  );
  formatApiResponse(res, { data });
});

export const list = catchAsync(async (req, res) => {
  const data = await readService.listCustomerRequests(
    req.user,
    parse(customerRequestListQuery, req.query),
  );
  formatApiResponse(res, { data });
});

export const detail = catchAsync(async (req, res) => {
  const data = await readService.getCustomerRequest(
    req.user,
    parse(detailParams, req.params).id,
  );
  formatApiResponse(res, { data });
});

export const activity = catchAsync(async (req, res) => {
  const data = await getCustomerRequestActivity(
    req.user,
    parse(detailParams, req.params).id,
  );
  formatApiResponse(res, { data });
});

export const create = catchAsync(async (req, res) => {
  const data = await service.createCustomerRequest(
    req.user,
    req.validated.body,
  );
  formatApiResponse(res, { statusCode: data.replayed ? 200 : 201, data });
});

export const availability = catchAsync(async (req, res) => {
  const data = await service.checkSalesAvailability(
    req.user,
    req.validated.body,
  );
  formatApiResponse(res, { data });
});

const runStatus = (handler) =>
  catchAsync(async (req, res) => {
    const { params, body } = req.validated;
    formatApiResponse(res, { data: await handler(req.user, params.id, body) });
  });

export const confirm = runStatus(service.confirmCustomerRequest);
export const approve = runStatus(service.approveCustomerRequest);
export const requestRevision = runStatus(service.requestCustomerRequestRevision);
export const reopen = runStatus(service.reopenCustomerRequest);
export const closeShort = runStatus(service.closeShortCustomerRequest);
export const update = runStatus(service.updateDraftCustomerRequest);
export const cancel = runStatus(service.cancelCustomerRequest);

export const createGoodsIssue = catchAsync(async (req, res) => {
  const { params, body } = req.validated;
  const data = await createFromCustomerRequest(req.user, params.id, body);
  formatApiResponse(res, { statusCode: data.replayed ? 200 : 201, data });
});
