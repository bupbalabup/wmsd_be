import { catchAsync } from '../../shared/utils/catchAsync.js';
import { formatApiResponse } from '../../shared/utils/ApiResponse.js';
import * as service from './location-movement.service.js';
import { locationMovementActivity } from './location-movement-activity.js';
import { locationMovementSuggestions } from './location-movement-suggestions.js';

export const create = catchAsync(async (req, res) => {
  const result = await service.createLocationMovement(req.user, req.body);
  formatApiResponse(res, {
    statusCode: result.replayed ? 200 : 201,
    message: result.replayed ? 'Yêu cầu đã được lưu trước đó' : 'Tạo lệnh chuyển vị trí thành công',
    data: result,
  });
});

export const detail = catchAsync(async (req, res) => {
  formatApiResponse(res, { data: await service.getLocationMovement(req.user, req.params.id) });
});

export const list = catchAsync(async (req, res) => {
  formatApiResponse(res, { data: await service.listLocationMovements(req.user, req.query) });
});

export const options = catchAsync(async (req, res) => {
  formatApiResponse(res, { data: await service.locationMovementOptions(req.user, req.query.warehouseId) });
});

/** 11/12/2026: read-only destination recommendation for the relocation form (same picker as BF04 putaway). */
export const suggestions = catchAsync(async (req, res) => {
  formatApiResponse(res, { data: await locationMovementSuggestions(req.user, req.validated.query) });
});

export const edit = catchAsync(async (req, res) => {
  formatApiResponse(res, { data: await service.editLocationMovement(req.user, req.params.id, req.body) });
});

export const cancel = catchAsync(async (req, res) => {
  formatApiResponse(res, { data: await service.cancelLocationMovement(req.user, req.params.id, req.body) });
});

export const confirm = catchAsync(async (req, res) => {
  formatApiResponse(res, { data: await service.confirmLocationMovement(req.user, req.params.id, req.body) });
});

/** 11/12/2026: activity history of one relocation order, newest first. */
export const activity = catchAsync(async (req, res) => {
  formatApiResponse(res, { data: await locationMovementActivity(req.user, req.params.id) });
});
