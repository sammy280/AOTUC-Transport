import { Router } from 'express';
import SyncController from './sync.controller.js';
import { requireAuth, requireRoles } from '../../middlewares/authMiddleware.js';

const router = Router();

// Sync endpoints require authentication
router.use(requireAuth);

// PULL incremental updates for offline database
router.get(
  '/pull',
  requireRoles('AGENT_TERRAIN', 'CHEF_SERVICE', 'DIRECTOR', 'SUPER_ADMIN', 'IT'),
  SyncController.pullUpdates
);

// PUSH batched offline captures from mobile devices
router.post(
  '/push',
  requireRoles('AGENT_TERRAIN', 'CHEF_SERVICE', 'DIRECTOR', 'SUPER_ADMIN', 'IT'),
  SyncController.pushBatchedDrafts
);

// Authenticated Device Telemetry, Queue Snapshot & Remote Sync Command Execution
router.post(
  '/device-heartbeat',
  requireRoles('AGENT_TERRAIN', 'CHEF_SERVICE', 'DIRECTOR', 'SUPER_ADMIN', 'IT'),
  SyncController.recordDeviceHeartbeat
);

router.get(
  '/commands/pending',
  requireRoles('AGENT_TERRAIN', 'CHEF_SERVICE', 'DIRECTOR', 'SUPER_ADMIN', 'IT'),
  SyncController.getPendingCommands
);

router.post(
  '/commands/:commandId/ack',
  requireRoles('AGENT_TERRAIN', 'CHEF_SERVICE', 'DIRECTOR', 'SUPER_ADMIN', 'IT'),
  SyncController.acknowledgeCommand
);

router.post(
  '/commands/:commandId/progress',
  requireRoles('AGENT_TERRAIN', 'CHEF_SERVICE', 'DIRECTOR', 'SUPER_ADMIN', 'IT'),
  SyncController.reportCommandProgress
);

export default router;