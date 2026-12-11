import ITSyncService from './itSync.service.js';
import { SocketService } from '../../services/socketService.js';

function getReqMeta(req) {
  return {
    ipAddress: req.ip || req.headers['x-forwarded-for'] || req.socket?.remoteAddress || null,
    userAgent: req.headers['user-agent'] || null,
  };
}

export class ITSyncController {
  static async getOverview(req, res, next) {
    try {
      const data = await ITSyncService.getOverview();
      return res.status(200).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async listDevices(req, res, next) {
    try {
      const data = await ITSyncService.listDevices(req.query);
      return res.status(200).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async listQueueItems(req, res, next) {
    try {
      const data = await ITSyncService.listQueueItems({
        ...req.query,
        includeStale: req.query?.includeStale === 'true',
      });
      return res.status(200).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async listAttempts(req, res, next) {
    try {
      const data = await ITSyncService.listAttempts(req.query);
      return res.status(200).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async listCommands(req, res, next) {
    try {
      const data = await ITSyncService.listCommands(req.query);
      return res.status(200).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async getCommandById(req, res, next) {
    try {
      const command = await ITSyncService.getCommandById(req.params.id);
      return res.status(200).json({ success: true, data: { command } });
    } catch (err) {
      next(err);
    }
  }

  static async createCommand(req, res, next) {
    try {
      const idempotencyKey = req.headers['idempotency-key'] || req.body?.idempotencyKey || null;
      const result = await ITSyncService.createRemoteCommand(
        { ...req.body, idempotencyKey },
        req.user,
        getReqMeta(req)
      );
      return res.status(result.reused ? 200 : 201).json({
        success: true,
        message: result.isDeviceOffline
          ? 'APPAREIL HORS LIGNE — Commande conservée en file pour exécution à la reconnexion.'
          : 'Commande de synchronisation envoyée à l appareil.',
        data: result,
      });
    } catch (err) {
      next(err);
    }
  }

  static async createBatchCommands(req, res, next) {
    try {
      const result = await ITSyncService.createBatchCommands(req.body || {}, req.user, getReqMeta(req));
      return res.status(201).json({
        success: true,
        message: `${result.succeededCount} commande(s) de synchronisation planifiée(s).`,
        data: result,
      });
    } catch (err) {
      next(err);
    }
  }

  static async cancelCommand(req, res, next) {
    try {
      const command = await ITSyncService.cancelCommand(
        req.params.id,
        req.body || {},
        req.user,
        getReqMeta(req)
      );
      return res.status(200).json({
        success: true,
        message: 'Commande annulée sans altérer les données locales.',
        data: { command },
      });
    } catch (err) {
      next(err);
    }
  }

  static async revokeDevice(req, res, next) {
    try {
      const device = await ITSyncService.revokeDevice(
        req.params.deviceId,
        req.body || {},
        req.user,
        getReqMeta(req)
      );
      return res.status(200).json({
        success: true,
        message: `Appareil "${req.params.deviceId}" révoqué.`,
        data: { device },
      });
    } catch (err) {
      next(err);
    }
  }

  static async deactivateDevice(req, res, next) {
    try {
      const device = await ITSyncService.deactivateDevice(
        req.params.deviceId,
        req.body || {},
        req.user,
        getReqMeta(req)
      );
      return res.status(200).json({
        success: true,
        message: `Appareil "${req.params.deviceId}" désactivé logiquement (historique conservé).`,
        data: { device },
      });
    } catch (err) {
      next(err);
    }
  }

  static async restoreDevice(req, res, next) {
    try {
      const device = await ITSyncService.restoreDevice(
        req.params.deviceId,
        req.body || {},
        req.user,
        getReqMeta(req)
      );
      return res.status(200).json({
        success: true,
        message: `Appareil "${req.params.deviceId}" réactivé.`,
        data: { device },
      });
    } catch (err) {
      next(err);
    }
  }

  static streamEvents(req, res) {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendEvent = (eventName, payload) => {
      res.write(`event: ${eventName}\n`);
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    sendEvent('connected', { userId: req.user.id, timestamp: new Date().toISOString() });

    const unsubscribe = SocketService.subscribeItSyncEvents(({ event, payload }) => {
      sendEvent(event, payload);
    });

    const keepAlive = setInterval(() => {
      res.write(': keepalive\n\n');
    }, 25000);

    req.on('close', () => {
      clearInterval(keepAlive);
      unsubscribe();
      res.end();
    });
  }
}

export default ITSyncController;
