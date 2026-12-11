import { Router } from 'express';
import ITController from './it.controller.js';
import ITSyncController from './itSync.controller.js';
import { authenticateToken, requireRoles, requirePermissions } from '../../middlewares/authMiddleware.js';
import { PERMISSIONS } from '../../config/permissions.js';

const router = Router();

// All IT endpoints strictly require authentication and the IT role
router.use(authenticateToken);
router.use(requireRoles('IT'));

// 1. Overview & Database Physical Status
router.get('/overview', ITController.getOverview);

// 2. Public Tables & Metadata
router.get('/tables', ITController.getTables);
router.get('/tables/:tableName/schema', ITController.getTableSchema);
router.get('/tables/:tableName/records', ITController.getTableRecords);

// 3. Guarded SQL Console
router.post('/query', ITController.executeSQL);

// 4. Backup & Targeted Recovery
router.get('/backups', ITController.listBackups);
router.post('/backups/create', ITController.createBackup);
router.post('/backups/restore-targeted', ITController.restoreTargeted);

// 5. Migrations & Schema Versioning
router.get('/migrations', ITController.getMigrations);

// 6. Diagnostics & System Health
router.get('/diagnostics', ITController.getDiagnostics);

// 7. Global Persistent Maintenance Mode Control
router.get('/maintenance', ITController.getMaintenanceState);
router.post('/maintenance/enable', ITController.enableMaintenance);
router.post('/maintenance/extend', ITController.extendMaintenance);
router.post('/maintenance/disable', ITController.disableMaintenance);

// 8. User Lifecycle Management (Dependencies, Archive, Restore, Permanent Delete)
router.get('/users/:id/dependencies', ITController.getUserDependencies);
router.post('/users/:id/archive', ITController.archiveUser);
router.post('/users/:id/restore', ITController.restoreUser);
router.delete('/users/:id', ITController.deleteUser);

// 9. Operational Record Lifecycle (Dependencies, Archive, Restore, Permanent Delete)
router.get('/records/:entityType/:id/dependencies', ITController.getRecordDependencies);
router.post('/records/:entityType/:id/archive', ITController.archiveRecord);
router.post('/records/:entityType/:id/restore', ITController.restoreRecord);
router.delete('/records/:entityType/:id', ITController.deleteRecord);

// 10. Global IT Governance Engine (ALL 39 Modules: Inspect, Edit, Single/Bulk Delete + Security Traces)
router.get('/global-data/modules', ITController.listGlobalModules);
router.get('/global-data/security-traces', ITController.listSecurityTraces);
router.all('/global-data/security-traces*', ITController.rejectSecurityTraceMutation);
router.get('/global-data/:moduleKey/records', ITController.searchGlobalRecords);
router.post('/global-data/:moduleKey/inspect', ITController.inspectGlobalDependencies);
router.patch('/global-data/:moduleKey/records/:id', ITController.editGlobalRecord);
router.post('/global-data/:moduleKey/delete', ITController.bulkDeleteGlobalRecords);
router.delete('/global-data/:moduleKey/records/:id', ITController.deleteSingleGlobalRecord);

// 11. Global Offline Sync Supervision, Device Lifecycle & Remote Command Control (IT ONLY)
router.get('/sync/overview', requirePermissions(PERMISSIONS.SYNC_SUPERVISE), ITSyncController.getOverview);
router.get('/sync/devices', requirePermissions(PERMISSIONS.SYNC_SUPERVISE), ITSyncController.listDevices);
router.get('/sync/items', requirePermissions(PERMISSIONS.SYNC_SUPERVISE), ITSyncController.listQueueItems);
router.get('/sync/attempts', requirePermissions(PERMISSIONS.SYNC_SUPERVISE), ITSyncController.listAttempts);
router.get('/sync/commands', requirePermissions(PERMISSIONS.SYNC_SUPERVISE), ITSyncController.listCommands);
router.get('/sync/commands/:id', requirePermissions(PERMISSIONS.SYNC_SUPERVISE), ITSyncController.getCommandById);
router.get('/sync/events', requirePermissions(PERMISSIONS.SYNC_SUPERVISE), ITSyncController.streamEvents);

router.post('/sync/commands', requirePermissions(PERMISSIONS.SYNC_TRIGGER_REMOTE), ITSyncController.createCommand);
router.post('/sync/commands/batch', requirePermissions(PERMISSIONS.SYNC_TRIGGER_REMOTE), ITSyncController.createBatchCommands);
router.post('/sync/commands/:id/cancel', requirePermissions(PERMISSIONS.SYNC_TRIGGER_REMOTE), ITSyncController.cancelCommand);

router.post('/sync/devices/:deviceId/revoke', requirePermissions(PERMISSIONS.SYNC_TRIGGER_REMOTE), ITSyncController.revokeDevice);
router.post('/sync/devices/:deviceId/deactivate', requirePermissions(PERMISSIONS.SYNC_TRIGGER_REMOTE), ITSyncController.deactivateDevice);
router.post('/sync/devices/:deviceId/restore', requirePermissions(PERMISSIONS.SYNC_TRIGGER_REMOTE), ITSyncController.restoreDevice);

export default router;
