import { ROLE } from '../../config/permissions.js';
import { guardWarehouseAccessChange, saveAccessChange } from '../../shared/utils/warehouse-work.js';
import { transaction } from '../../shared/utils/persistence.js';
import bcrypt from 'bcryptjs';
import { User, Role, Warehouse } from '../../models/runtime.js';
import { ApiError } from '../../shared/utils/ApiError.js';
import { escapeRegex } from '../../shared/utils/domain.js';
import { rolePermissions } from '../../shared/utils/userRole.js';
import { isOwner } from '../../shared/utils/access.js';
import { displayRoleName } from '../../shared/utils/roleNames.js';
import { appendAudit } from '../../shared/utils/audit.js';
import { generatePassword, sendMail, passwordMail } from '../../shared/utils/mailer.js';
import { issueEmailChange, confirmEmailChange } from '../../shared/utils/emailChange.js';

const normalizeEmail = (value) => value.trim().toLowerCase();
const emailTaken = async (email, exceptId) => Boolean(await User.exists({ email: new RegExp(`^${escapeRegex(email)}$`, 'i'), ...(exceptId && { _id: { $ne: exceptId } }) }));

// Keep legacy assignments visible to administrators so they can replace them.
function accountRole(user) {
  const role = user.roleId?.code?.toLowerCase() ?? '';
  return { role, roles: role ? [role] : [], primaryRole: role };
}

async function assignableRole(code, session = null) {
  const normalized = code.trim().toUpperCase();
  const role = Object.hasOwn(ROLE, normalized)
    && await Role.findOne({ code: normalized, isActive: true }).session(session);
  if (!role) throw new ApiError(400, 'Vai trò không hợp lệ');
  return role;
}

export const listUsers = async ({ page = 1, limit = 10, search = '', role = '', status = 'all' }) => {
  const query = {};

  if (search) {
    const searchRegex = new RegExp(escapeRegex(search.trim()), 'i');
    query.$or = [{ username: searchRegex }, { fullName: searchRegex }, { phone: searchRegex }];
  }

  if (status === 'active') {
    query.isActive = true;
  } else if (status === 'inactive') {
    query.isActive = false;
  }

  let roleFilterId = null;
  if (role) {
    const roleDoc = await Role.findOne({ code: role.toUpperCase() });
    if (roleDoc) {
      roleFilterId = roleDoc._id;
      query.roleId = roleFilterId;
    } else {
      return { items: [], total: 0, page: Number(page), limit: Number(limit) };
    }
  }

  const pageNum = Math.max(1, Number(page));
  const limitNum = Math.max(1, Number(limit));
  const skip = (pageNum - 1) * limitNum;

  const [items, total] = await Promise.all([
    User.find(query)
      .populate('roleId')
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limitNum)
      .lean(),
    User.countDocuments(query),
  ]);

  const mapped = items.map((u) => {
    return {
      id: u._id.toString(),
      username: u.username,
      fullName: u.fullName,
      phone: u.phone, email:u.email, warehouseIds:(u.warehouseIds||[]).map(String),
      ...accountRole(u),
      status: u.isActive ? 'active' : 'inactive', lockReason: u.lockReason,
      createdAt: u.createdAt,
      lastLogin: u.lastLoginAt ?? null,
    };
  });

  return { items: mapped, total, page: pageNum, limit: limitNum };
};

/**
 * 11/12/2026 (user request): the store owner opens the profile of whoever appears in an activity history, to trace a
 * problem. Read only, OWNER role only (an admin uses the account page); no password, permission list or lock data.
 */
export const getActorProfile = async (viewer, id) => {
  if (!isOwner(viewer)) throw new ApiError(403, 'Chỉ chủ cửa hàng xem được hồ sơ người thao tác');
  const user = await User.findById(id).select('_id username fullName phone email roleId warehouseIds isActive createdAt lastLoginAt').populate('roleId', 'code name').lean();
  if (!user) throw new ApiError(404, 'Không tìm thấy người dùng');
  const warehouses = await Warehouse.find({ _id: { $in: user.warehouseIds || [] } }).select('_id code name').lean();
  return {
    id: String(user._id), username: user.username, fullName: user.fullName ?? null, phone: user.phone ?? null, email: user.email ?? null,
    roleCode: user.roleId?.code ?? null, roleName: user.roleId ? displayRoleName(user.roleId.code, user.roleId.name) : null,
    warehouses: warehouses.map(row => ({ id: String(row._id), code: row.code, name: row.name ?? null })),
    status: user.isActive ? 'active' : 'inactive', createdAt: user.createdAt ?? null, lastLogin: user.lastLoginAt ?? null,
  };
};

export const getUserById = async (id) => {
  const user = await User.findById(id).populate('roleId').lean();
  if (!user) {
    throw new ApiError(404, 'Không tìm thấy người dùng');
  }

  return {
    id: user._id.toString(),
    username: user.username,
    fullName: user.fullName,
    phone: user.phone, email:user.email, warehouseIds:(user.warehouseIds||[]).map(String),
    ...accountRole(user),
    permissions: rolePermissions(user),
    status: user.isActive ? 'active' : 'inactive', lockReason: user.lockReason,
    createdAt: user.createdAt,
    lastLogin: user.lastLoginAt ?? null,
  };
};

export const createUser = async ({ username, fullName, roleCode, phone, email: rawEmail, warehouseIds = [], isActive = true }) => {
  const email = normalizeEmail(rawEmail);
  const normalizedUsername = username.trim().toLowerCase();
  const existing = await User.findOne({ username: normalizedUsername });
  if (existing) {
    throw new ApiError(400, 'Tên đăng nhập đã được sử dụng');
  }

  const roleDoc = await assignableRole(roleCode);

  if(await Warehouse.countDocuments({_id:{$in:warehouseIds},isActive:true})!==warehouseIds.length)throw new ApiError(400,'Kho phân công không hợp lệ');
  if (await emailTaken(email)) throw new ApiError(400, 'Email đã được sử dụng cho tài khoản khác');
  // Nobody (not even an admin) chooses the password: a random one is generated and emailed to the account.
  const password = generatePassword();
  const passwordHash = await bcrypt.hash(password, 10);
  const created = await User.create({
    username: normalizedUsername,
    fullName: fullName.trim(),
    passwordHash,
    roleId: roleDoc._id,
    phone, email, warehouseIds,
    isActive,
  });

  try {
    await sendMail({ to: email, ...passwordMail({ fullName: created.fullName, username: created.username, password, reason: 'created' }) });
  } catch (error) {
    // Without the email nobody could ever log in, so do not leave a half-created account behind.
    await User.deleteOne({ _id: created._id });
    throw error;
  }
  return getUserById(created._id);
};

export const updateUser = async (id, updates) => {
  await transaction(async session => {
    const user = await User.findById(id).session(session);
    if (!user) throw new ApiError(404, 'Không tìm thấy người dùng');
    const assigned = updates.warehouseIds && new Set(updates.warehouseIds.map(String));
    const removed = assigned ? user.warehouseIds.filter(w => !assigned.has(String(w))) : [];
    if (assigned && await Warehouse.countDocuments({
      _id: { $in: updates.warehouseIds }, isActive: true,
    }).session(session) !== updates.warehouseIds.length) throw new ApiError(400, 'Kho phân công không hợp lệ');

    const role = updates.roleCode && await assignableRole(updates.roleCode, session);
    const roleChanged = role && String(user.roleId) !== String(role._id);
    if (roleChanged || removed.length) {
      await guardWarehouseAccessChange(user, roleChanged ? undefined : removed, session);
    }
    if (assigned) user.warehouseIds = updates.warehouseIds;
    if (role) user.roleId = role._id;
    if (updates.fullName) user.fullName = updates.fullName.trim();
    if (updates.phone !== undefined) user.phone = updates.phone;
    user.version = (user.version ?? 1) + 1;
    await saveAccessChange(user, session);
  });
  return getUserById(id);
};

// Admin email change: the OTP goes to the new address, so the account holder must read it out to the admin.
export const requestUserEmailOtp = (actorId, id, { newEmail }) => issueEmailChange({ actorId, targetId: id, newEmail });

export const confirmUserEmail = async (actorId, id, { challengeToken, otp }) => {
  await confirmEmailChange({ actorId, targetId: id, challengeToken, otp });
  return getUserById(id);
};

export const toggleUserStatus = async (id, isActive, currentUserId, reason) => {
  if (String(id) === String(currentUserId) && !isActive) {
    throw new ApiError(400, 'Không thể tự vô hiệu hóa tài khoản của chính mình');
  }

  const trimmedReason = reason?.trim();
  if (!isActive && !trimmedReason) throw new ApiError(400, 'Cần nhập lý do khóa tài khoản');
  await transaction(async session => {
    const user = await User.findById(id).session(session);
    if (!user) throw new ApiError(404, 'Không tìm thấy người dùng');
    const needsAudit = user.isActive !== isActive || (!isActive && user.lockReason !== trimmedReason);
    if (user.isActive && !isActive) await guardWarehouseAccessChange(user, undefined, session);
    if (needsAudit) user.version = (user.version ?? 1) + 1;
    user.isActive = isActive;
    user.lockReason = isActive ? undefined : trimmedReason;
    await saveAccessChange(user, session);
    if (needsAudit) await appendAudit({ session, actorId: currentUserId, action: isActive ? 'UNLOCK_USER' : 'LOCK_USER',
      entityType: 'users', entityId: user._id, details: { reason: trimmedReason || 'Kích hoạt tài khoản' } });
  });
  return getUserById(id);
};

