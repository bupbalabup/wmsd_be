import { catchAsync } from '../../shared/utils/catchAsync.js';
import { formatApiResponse } from '../../shared/utils/ApiResponse.js';
import * as userService from './user.service.js';
import { userOpenWork } from './user-open-work.js';

export const listUsers = catchAsync(async (req, res) => {
  const result = await userService.listUsers(req.query);
  formatApiResponse(res, { data: result });
});

/** 11/12/2026: read-only profile of an activity-history actor, for the store owner. */
export const getActorProfile = catchAsync(async (req, res) => {
  formatApiResponse(res, { data: await userService.getActorProfile(req.user, req.params.id) });
});

export const getUserById = catchAsync(async (req, res) => {
  const result = await userService.getUserById(req.params.id);
  formatApiResponse(res, { data: result });
});

/** Unfinished documents to warn about before locking the account. */
export const getOpenWork = catchAsync(async (req, res) => {
  formatApiResponse(res, { data: await userOpenWork(req.params.id) });
});

export const createUser = catchAsync(async (req, res) => {
  const result = await userService.createUser(req.body);
  formatApiResponse(res, { statusCode: 201, message: 'Tạo tài khoản thành công', data: result });
});

export const updateUser = catchAsync(async (req, res) => {
  const result = await userService.updateUser(req.params.id, req.body);
  formatApiResponse(res, { message: 'Cập nhật tài khoản thành công', data: result });
});

export const toggleUserStatus = catchAsync(async (req, res) => {
  const result = await userService.toggleUserStatus(req.params.id, req.body.isActive, req.user._id, req.body.reason);
  formatApiResponse(res, { message: 'Cập nhật trạng thái thành công', data: result });
});

export const requestUserEmailOtp = catchAsync(async (req, res) => {
  const result = await userService.requestUserEmailOtp(req.user._id, req.params.id, req.body);
  formatApiResponse(res, { message: `Đã gửi mã xác thực tới ${result.maskedEmail}`, data: result });
});

export const confirmUserEmail = catchAsync(async (req, res) => {
  const result = await userService.confirmUserEmail(req.user._id, req.params.id, req.body);
  formatApiResponse(res, { message: 'Đã đổi email tài khoản', data: result });
});
