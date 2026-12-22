import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.js';
import checkPermission from '../../middlewares/permission.js';
import * as controller from './putaway.controller.js';

const router = Router();
const readPermission = checkPermission('stock_transfer:read');
router.use(authenticate, checkPermission('stock_transfer:receive'));

router.post('/documents/:id/internal-requirements', controller.createRequirement);
router.post('/tasks/:id/confirm', controller.confirmTask);
router.post('/tasks/:id/destination-reservations', controller.reserveDestinations);
router.post('/tasks/:id/destination-reservations/:reservationId/release', controller.releaseDestinationReservation);

router.get('/locations', readPermission, controller.putawayLocations);
router.get('/tasks', readPermission, controller.listPutaways);
router.get('/tasks/:id/putaway-suggestions', readPermission, controller.putawaySuggestions);
router.get('/tasks/:id/activity', readPermission, controller.getPutawayActivity);
router.get('/tasks/:id', readPermission, controller.getPutawayTask);

export default router;
