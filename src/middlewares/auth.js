import jwt from "jsonwebtoken";
import { ApiError, ERROR_CODES } from "../shared/utils/ApiError.js";
import { User } from "../models/runtime.js";
import { currentRole } from "../shared/utils/userRole.js";
import { withAuditActor } from "../shared/utils/audit-actor-context.js";

const unauthenticated = (message) =>
  new ApiError(401, message, { code: ERROR_CODES.UNAUTHENTICATED });

const JWT_SECRET =
  process.env.JWT_SECRET || "wmsd_default_super_secret_jwt_key_2026";

const AUTHENTICATED = Symbol("authenticated");

// Collect only overlapping startup reads. Drop the batch before querying so
// later requests always read the current account and role from MongoDB.
const startupRead = /^\/api\/(?:customer-returns(?:\/[^/]+)?|return-workflows\/options|lots\/[^/]+\/trace\/records|notifications\/unread-count)$/;
let pending = [];

async function flushAccounts() {
  const batch = pending;
  pending = [];
  try {
    const ids = [...new Set(batch.map(item => item.id))];
    const users = await User.find({ _id: { $in: ids } }).populate({ path: 'roleId', clone: true });
    const byId = new Map(users.map(user => [String(user._id), user]));
    for (const { id, resolve } of batch) resolve(byId.get(id)?.$clone());
  } catch (error) {
    for (const { reject } of batch) reject(error);
  }
}

function loadAccount(req, id) {
  if (req.method !== 'GET' || !startupRead.test(req.originalUrl?.split('?')[0])) {
    return User.findById(id).populate('roleId');
  }
  if (typeof id !== 'string' || !/^[a-f0-9]{24}$/i.test(id)) return null;
  return new Promise((resolve, reject) => {
    pending.push({ id: id.toLowerCase(), resolve, reject });
    if (pending.length === 1) setTimeout(flushAccounts, 8);
  });
}

export const authenticate = async (req, _res, next) => {
  if (req[AUTHENTICATED] && req.user) {
    return next();
  }
  try {
    let token = null;
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith("Bearer ")) {
      token = authHeader.split(" ")[1];
    } else if (req.cookies && req.cookies.claim_access_token) {
      token = req.cookies.claim_access_token;
    }

    if (!token) {
      return next(
        unauthenticated("Yêu cầu đăng nhập để truy cập tài nguyên này"),
      );
    }

    const decoded = jwt.verify(token, JWT_SECRET);
    const user = await loadAccount(req, decoded.userId);
    if (!user || !user.isActive || !currentRole(user)) {
      return next(
        unauthenticated("Tài khoản không hợp lệ hoặc đã bị vô hiệu hóa"),
      );
    }

    req.user = user;
    req[AUTHENTICATED] = true;
    return withAuditActor(user, () => next());
  } catch (_err) {
    next(unauthenticated("Phiên đăng nhập không hợp lệ hoặc đã hết hạn"));
  }
};

export const authorize =
  (allowedRoles = []) =>
  (req, _res, next) => {
    if (!req.user) {
      return next(unauthenticated("Chưa xác thực"));
    }

    const assigned = currentRole(req.user);
    const hasRole = assigned && allowedRoles.some((role) => assigned.code === role.toUpperCase());

    if (!hasRole) {
      return next(
        new ApiError(403, "Bạn không có quyền thực hiện hành động này", {
          code: ERROR_CODES.FORBIDDEN,
        }),
      );
    }

    next();
  };
