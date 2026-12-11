import SyncService from './sync.service.js';
import {
  syncPullSchema,
  syncPushSchema,
  deviceHeartbeatSchema,
  commandAckSchema,
  commandProgressSchema,
} from './sync.schemas.js';

export class SyncController {
  static async pullUpdates(req, res, next) {
    try {
      const validated = syncPullSchema.parse(req.query);
      const updates = await SyncService.pullUpdates(validated, req.user);
      return res.status(200).json({ success: true, data: updates });
    } catch (err) {
      next(err);
    }
  }

  static async pushBatchedDrafts(req, res, next) {
    try {
      const validated = syncPushSchema.parse(req.body);
      const commandId =
        validated.remoteCommandId ||
        req.headers['x-it-sync-command-id'] ||
        req.authorizedMaintenanceCommand?.id ||
        null;
      const triggerType =
        validated.triggerType ||
        (req.authorizedMaintenanceCommand ? 'IT_REMOTE_COMMAND' : 'MANUAL');

      const report = await SyncService.pushBatchedDrafts(
        {
          ...validated,
          remoteCommandId: commandId ? String(commandId).trim() : null,
          triggerType,
        },
        req.user
      );
      return res.status(200).json({ success: true, data: report });
    } catch (err) {
      next(err);
    }
  }

  static async recordDeviceHeartbeat(req, res, next) {
    try {
      const headerDeviceId = req.headers['x-device-id'] ? String(req.headers['x-device-id']).trim() : undefined;
      const validated = deviceHeartbeatSchema.parse({
        ...req.body,
        deviceId: req.body?.deviceId || headerDeviceId,
      });
      const result = await SyncService.recordDeviceHeartbeat(validated, req.user, {
        restrictedMaintenance: Boolean(req.maintenanceSyncRestricted),
        ipAddress: req.ip || req.headers['x-forwarded-for'] || req.socket?.remoteAddress,
        userAgent: req.headers['user-agent'],
      });
      return res.status(200).json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }

  static async getPendingCommands(req, res, next) {
    try {
      const deviceId =
        req.query?.deviceId ||
        req.headers['x-device-id'] ||
        req.user?.deviceId ||
        null;
      const commands = await SyncService.getPendingCommandsForDevice(
        deviceId ? String(deviceId).trim() : null,
        req.user,
        { restrictedMaintenance: Boolean(req.maintenanceSyncRestricted) }
      );
      return res.status(200).json({ success: true, data: { commands } });
    } catch (err) {
      next(err);
    }
  }

  static async acknowledgeCommand(req, res, next) {
    try {
      const headerDeviceId = req.headers['x-device-id'] ? String(req.headers['x-device-id']).trim() : undefined;
      const validated = commandAckSchema.parse({
        ...req.body,
        deviceId: req.body?.deviceId || headerDeviceId || req.user?.deviceId,
      });
      const updated = await SyncService.acknowledgeRemoteCommand(
        req.params.commandId,
        validated,
        req.user
      );
      return res.status(200).json({ success: true, data: { command: updated } });
    } catch (err) {
      next(err);
    }
  }

  static async reportCommandProgress(req, res, next) {
    try {
      const headerDeviceId = req.headers['x-device-id'] ? String(req.headers['x-device-id']).trim() : undefined;
      const validated = commandProgressSchema.parse({
        ...req.body,
        deviceId: req.body?.deviceId || headerDeviceId || req.user?.deviceId,
      });
      const updated = await SyncService.reportRemoteCommandProgress(
        req.params.commandId,
        validated,
        req.user
      );
      return res.status(200).json({ success: true, data: { command: updated } });
    } catch (err) {
      next(err);
    }
  }
}

export default SyncController;