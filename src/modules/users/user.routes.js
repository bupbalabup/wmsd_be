import { ROLE } from '../../config/permissions.js';
import { Role,Warehouse } from '../../models/runtime.js';
import { displayRoleName } from '../../shared/utils/roleNames.js';
import { catchAsync } from '../../shared/utils/catchAsync.js';
import { formatApiResponse } from '../../shared/utils/ApiResponse.js';
import { dto } from '../../shared/utils/persistence.js';
import { Router } from 'express';
import { authenticate, authorize } from '../../middlewares/auth.js';
import { validate } from '../../middlewares/validate.js';
import checkPermission from '../../middlewares/permission.js';
import * as userController from './user.controller.js';
import * as userValidation from './user.validation.js';

const router = Router();

router.use(authenticate);

// UC-141–145: chỉ vai trò có quyền user:* (mặc định là ADMIN) mới thao tác được.
router.get('/', checkPermission('user:read'), validate(userValidation.listUsersSchema), userController.listUsers);
router.post('/', checkPermission('user:create'), validate(userValidation.createUserSchema), userController.createUser);
router.get('/options',checkPermission('user:read'),catchAsync(async(req,res)=>{const [roles,warehouses]=await Promise.all([Role.find({code:{$in:Object.values(ROLE)},isActive:{$ne:false}}).select('code name').lean(),Warehouse.find({isActive:{$ne:false}}).select('code name').lean()]);formatApiResponse(res,{data:{roles:roles.map(r => ({ ...dto(r), name: displayRoleName(r.code, r.name) })),warehouses:warehouses.map(dto)}});}));
// 11/12/2026: owner-only read-only profile of an actor in an activity history (checked in the service).
router.get('/:id/profile', validate(userValidation.actorProfileSchema), userController.getActorProfile);
router.get('/:id/open-work', checkPermission('user:update'), validate(userValidation.actorProfileSchema), userController.getOpenWork);
router.get('/:id', checkPermission('user:read'), userController.getUserById);
router.put('/:id', checkPermission('user:update'), validate(userValidation.updateUserSchema), userController.updateUser);
router.post('/:id/email/otp', checkPermission('user:update'), validate(userValidation.requestUserEmailOtpSchema), userController.requestUserEmailOtp);
router.post('/:id/email', checkPermission('user:update'), validate(userValidation.confirmUserEmailSchema), userController.confirmUserEmail);
router.patch('/:id/status', checkPermission('user:update'), validate(userValidation.toggleStatusSchema), userController.toggleUserStatus);

export default router;

