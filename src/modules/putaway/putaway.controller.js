import { catchAsync } from '../../shared/utils/catchAsync.js';
import { formatApiResponse } from '../../shared/utils/ApiResponse.js';
import { ApiError } from '../../shared/utils/ApiError.js';
import * as validation from './putaway.validation.js';
import * as service from './putaway.service.js';
import * as suggestions from './putaway-suggestions.js';
import * as reservations from './destination-reservations.js';
import { putawayActivity } from './putaway-activity.js';

export const listPutaways = catchAsync(async (req, res) => {
  const parsed = validation.putawayListQuery.safeParse(req.query);
  if (!parsed.success) throw new ApiError(400, 'Bộ lọc cất hàng không hợp lệ');
  formatApiResponse(res, { data: await service.listPutaways(req.user, parsed.data) });
});

export const putawayLocations = catchAsync(async (req, res) => {
  const parsed = validation.locationsQuery.safeParse(req.query);
  if (!parsed.success) throw new ApiError(400, 'Chọn kho để lấy danh sách vị trí cất');
  formatApiResponse(res, { data: await service.putawayLocations(req.user, parsed.data.warehouseId) });
});

export const getPutawayTask = catchAsync(async (req, res) => {
  const parsed = validation.detailParams.safeParse(req.params);
  if (!parsed.success) throw new ApiError(400, 'Mã lệnh cất hàng không hợp lệ');
  formatApiResponse(res, { data: await service.getPutawayTask(req.user, parsed.data.id) });
});

// 09/12/2026: activity history of one PUTAWAY task (who created it, who held, released or confirmed what, and when).
export const getPutawayActivity = catchAsync(async (req, res) => {
  const parsed = validation.detailParams.safeParse(req.params);
  if (!parsed.success) throw new ApiError(400, 'Mã lệnh cất hàng không hợp lệ');
  formatApiResponse(res, { data: await putawayActivity(req.user, parsed.data.id) });
});

export const putawaySuggestions = catchAsync(async (req, res) => {
  const parsed = validation.detailParams.safeParse(req.params), query = validation.putawaySuggestionsQuery.safeParse(req.query);
  if (!parsed.success || !query.success) throw new ApiError(400, 'Yêu cầu gợi ý vị trí cất không hợp lệ');
  formatApiResponse(res, { data: await suggestions.putawaySuggestions(req.user, parsed.data.id, query.data) });
});

const handle = (schema, action) => catchAsync(async (req, res) => {
  const parsed = schema.safeParse(req.body), parameter = validation.detailParams.safeParse(req.params);
  if (!parsed.success || !parameter.success) throw new ApiError(400, 'Dữ liệu cất hàng không hợp lệ');
  formatApiResponse(res, { data: await action(req.user, parameter.data.id, parsed.data) });
});

export const createRequirement = handle(validation.requirementBody, service.createRequirement);
export const confirmTask = handle(validation.taskConfirmBody, service.confirmTask);
export const reserveDestinations = handle(validation.reserveDestinationsBody, reservations.reserveDestinations);
export const releaseDestinationReservation = catchAsync(async (req, res) => {
  const params = validation.releaseReservationParams.safeParse(req.params), body = validation.releaseReservationBody.safeParse(req.body);
  if (!params.success) throw new ApiError(400, 'Dữ liệu cất hàng không hợp lệ');
  if (!body.success) throw new ApiError(400, body.error.issues.find(issue => issue.path[0] === 'note')?.message ?? 'Dữ liệu bỏ giữ chỗ không hợp lệ');
  formatApiResponse(res, { data: await reservations.releaseDestinationReservation(req.user, params.data.id, params.data.reservationId, body.data) });
});
