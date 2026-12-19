import { catchAsync } from '../../shared/utils/catchAsync.js';
import { formatApiResponse } from '../../shared/utils/ApiResponse.js';
import { confirmPicking } from './sales-picking.service.js';
import * as service from './goods-issue.service.js';

const respond = (action, statusCode = 200) => catchAsync(async (req, res) => {
  formatApiResponse(res, { statusCode, data: await action(req.user, req.validated) });
});
const command = action => respond((user, { params, body }) => action(user, params.id, body));

export const list = respond((user, { query }) => service.listIssues(user, query));
export const detail = respond((user, { params }) => service.getIssue(user, params.id));
export const update = command(service.updateIssue);
export const approve = command(service.approveIssue);
export const confirmIssuePicking = command(confirmPicking);
export const cancel = command(service.cancelIssue);
export const post = command(service.postIssue);
export const release = command(service.releaseIssue);
