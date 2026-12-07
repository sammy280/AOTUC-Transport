import ITService from './it.service.js';
import MaintenanceService from './maintenance.service.js';
import ITGlobalDataService from './itGlobalData.service.js';

export class ITController {
  static async getOverview(req, res, next) {
    try {
      const data = await ITService.getOverview();
      return res.status(200).json({ status: 'success', data });
    } catch (err) {
      next(err);
    }
  }

  static async getTables(req, res, next) {
    try {
      const data = await ITService.getTablesList();
      return res.status(200).json({ status: 'success', data });
    } catch (err) {
      next(err);
    }
  }

  static async getTableSchema(req, res, next) {
    try {
      const { tableName } = req.params;
      const data = await ITService.getTableSchema(tableName);
      return res.status(200).json({ status: 'success', data });
    } catch (err) {
      next(err);
    }
  }

  static async getTableRecords(req, res, next) {
    try {
      const { tableName } = req.params;
      const { page, limit, search, sortBy, sortOrder } = req.query;
      const data = await ITService.getTableRecords(tableName, {
        page,
        limit,
        search,
        sortBy,
        sortOrder,
      });
      return res.status(200).json({ status: 'success', data });
    } catch (err) {
      next(err);
    }
  }

  static async executeSQL(req, res, next) {
    try {
      const { query, reason, requireConfirmation } = req.body;
      const actorId = req.user?.id;
      const ipAddress = req.ip || req.connection?.remoteAddress;
      const userAgent = req.headers['user-agent'];

      const data = await ITService.executeSQLQuery({
        query,
        reason,
        requireConfirmation,
        actorId,
        ipAddress,
        userAgent,
      });

      return res.status(200).json({ status: 'success', data });
    } catch (err) {
      next(err);
    }
  }

  static async listBackups(req, res, next) {
    try {
      const data = await ITService.listBackups();
      return res.status(200).json({ status: 'success', data });
    } catch (err) {
      next(err);
    }
  }

  static async createBackup(req, res, next) {
    try {
      const { reason } = req.body;
      const actorId = req.user?.id;
      const ipAddress = req.ip || req.connection?.remoteAddress;
      const userAgent = req.headers['user-agent'];

      const data = await ITService.createBackup({
        reason,
        actorId,
        ipAddress,
        userAgent,
      });

      return res.status(201).json({ status: 'success', data });
    } catch (err) {
      next(err);
    }
  }

  static async restoreTargeted(req, res, next) {
    try {
      const { backupFileName, entityType, reason } = req.body;
      const actorId = req.user?.id;
      const ipAddress = req.ip || req.connection?.remoteAddress;
      const userAgent = req.headers['user-agent'];

      const data = await ITService.restoreTargeted({
        backupFileName,
        entityType,
        reason,
        actorId,
        ipAddress,
        userAgent,
      });

      return res.status(200).json({ status: 'success', data });
    } catch (err) {
      next(err);
    }
  }

  static async getMigrations(req, res, next) {
    try {
      const data = await ITService.getMigrationHistory();
      return res.status(200).json({ status: 'success', data });
    } catch (err) {
      next(err);
    }
  }

  static async getDiagnostics(req, res, next) {
    try {
      const data = await ITService.getDiagnostics();
      return res.status(200).json({ status: 'success', data });
    } catch (err) {
      next(err);
    }
  }

  static async getMaintenanceState(req, res, next) {
    try {
      const [state, history] = await Promise.all([
        MaintenanceService.getState(),
        MaintenanceService.getHistory({ limit: 30 }),
      ]);
      return res.status(200).json({ status: 'success', success: true, data: { state, history } });
    } catch (err) {
      next(err);
    }
  }

  static async enableMaintenance(req, res, next) {
    try {
      const { message, reason, expiresAt } = req.body || {};
      const state = await MaintenanceService.enableMaintenance({
        message,
        reason,
        expiresAt,
        actorId: req.user?.id,
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent'],
      });
      return res.status(200).json({
        status: 'success',
        success: true,
        message: 'Mode Maintenance global activé. Seul le rôle IT conserve l accès.',
        data: { state },
      });
    } catch (err) {
      next(err);
    }
  }

  static async extendMaintenance(req, res, next) {
    try {
      const { expiresAt, reason, message } = req.body || {};
      const state = await MaintenanceService.extendMaintenance({
        expiresAt,
        reason,
        message,
        actorId: req.user?.id,
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent'],
      });
      return res.status(200).json({
        status: 'success',
        success: true,
        message: 'Durée du mode Maintenance prolongée avec succès.',
        data: { state },
      });
    } catch (err) {
      next(err);
    }
  }

  static async disableMaintenance(req, res, next) {
    try {
      const { reason } = req.body || {};
      const state = await MaintenanceService.disableMaintenance({
        reason,
        actorId: req.user?.id,
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent'],
      });
      return res.status(200).json({
        status: 'success',
        success: true,
        message: 'Mode Maintenance désactivé. L accès normal à la plateforme est rétabli.',
        data: { state },
      });
    } catch (err) {
      next(err);
    }
  }

  static async getUserDependencies(req, res, next) {
    try {
      const data = await ITService.inspectUserDependencies(req.params.id, req.user?.id);
      return res.status(200).json({ status: 'success', success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async archiveUser(req, res, next) {
    try {
      const { id } = req.params;
      const { reason } = req.body || {};
      const data = await ITService.archiveUser({
        userId: id,
        reason,
        actorId: req.user?.id,
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent'],
      });
      return res.status(200).json({ status: 'success', success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async restoreUser(req, res, next) {
    try {
      const { id } = req.params;
      const { reason } = req.body || {};
      const data = await ITService.restoreUser({
        userId: id,
        reason,
        actorId: req.user?.id,
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent'],
      });
      return res.status(200).json({ status: 'success', success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async deleteUser(req, res, next) {
    try {
      const { id } = req.params;
      const { reason, confirmText } = req.body || {};
      const actorId = req.user?.id;
      const ipAddress = req.ip || req.connection?.remoteAddress;
      const userAgent = req.headers['user-agent'];

      const data = await ITService.permanentlyDeleteUser({
        userId: id,
        reason,
        confirmText,
        actorId,
        ipAddress,
        userAgent,
      });

      return res.status(200).json({ status: 'success', success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async getRecordDependencies(req, res, next) {
    try {
      const { entityType, id } = req.params;
      const data = await ITService.inspectRecordDependencies(entityType, id);
      return res.status(200).json({ status: 'success', success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async archiveRecord(req, res, next) {
    try {
      const { entityType, id } = req.params;
      const { reason } = req.body || {};
      const data = await ITService.archiveOperationalRecord({
        entityType,
        recordId: id,
        reason,
        actorId: req.user?.id,
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent'],
      });
      return res.status(200).json({ status: 'success', success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async restoreRecord(req, res, next) {
    try {
      const { entityType, id } = req.params;
      const { reason } = req.body || {};
      const data = await ITService.restoreOperationalRecord({
        entityType,
        recordId: id,
        reason,
        actorId: req.user?.id,
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent'],
      });
      return res.status(200).json({ status: 'success', success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async deleteRecord(req, res, next) {
    try {
      const { entityType, id } = req.params;
      const { reason, confirmText } = req.body || {};
      const actorId = req.user?.id;
      const ipAddress = req.ip || req.connection?.remoteAddress;
      const userAgent = req.headers['user-agent'];

      const data = await ITService.deleteOperationalRecord({
        entityType,
        recordId: id,
        reason,
        confirmText,
        actorId,
        ipAddress,
        userAgent,
      });

      return res.status(200).json({ status: 'success', success: true, data });
    } catch (err) {
      next(err);
    }
  }

  // =========================================================================
  // 10. Global IT Governance Engine (ALL 39 Modules: Search, Inspect, Edit, Delete)
  // =========================================================================

  static async listGlobalModules(req, res, next) {
    try {
      const data = await ITGlobalDataService.listModules();
      return res.status(200).json({ status: 'success', success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async searchGlobalRecords(req, res, next) {
    try {
      const { moduleKey } = req.params;
      const { search, page, limit } = req.query;
      const data = await ITGlobalDataService.searchRecords({ moduleKey, search, page, limit });
      return res.status(200).json({ status: 'success', success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async inspectGlobalDependencies(req, res, next) {
    try {
      const { moduleKey } = req.params;
      const { id, ids } = req.body || {};
      const targetIds = Array.isArray(ids) ? ids : id ? [id] : [];
      const data = await ITGlobalDataService.inspectDependencies({
        moduleKey,
        ids: targetIds,
        actorId: req.user?.id,
      });
      return res.status(200).json({ status: 'success', success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async editGlobalRecord(req, res, next) {
    try {
      const { moduleKey, id } = req.params;
      const { updates, reason } = req.body || {};
      const data = await ITGlobalDataService.editRecord({
        moduleKey,
        id,
        updates,
        reason,
        actor: req.user,
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent'],
      });
      return res.status(200).json({ status: 'success', success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async bulkDeleteGlobalRecords(req, res, next) {
    try {
      const { moduleKey } = req.params;
      const { ids, strategy, reason, confirmText } = req.body || {};
      const data = await ITGlobalDataService.deleteRecords({
        moduleKey,
        ids,
        strategy,
        reason,
        confirmText,
        actor: req.user,
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent'],
      });
      return res.status(200).json({ status: 'success', success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async deleteSingleGlobalRecord(req, res, next) {
    try {
      const { moduleKey, id } = req.params;
      const { strategy, reason, confirmText } = req.body || {};
      const data = await ITGlobalDataService.deleteRecords({
        moduleKey,
        ids: [id],
        strategy,
        reason,
        confirmText,
        actor: req.user,
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers['user-agent'],
      });
      return res.status(200).json({ status: 'success', success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async listSecurityTraces(req, res, next) {
    try {
      const { page, limit, moduleKey, action, search } = req.query;
      const data = await ITGlobalDataService.listSecurityTraces({ page, limit, moduleKey, action, search });
      return res.status(200).json({ status: 'success', success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static rejectSecurityTraceMutation(req, res) {
    return res.status(405).json({
      status: 'error',
      code: 'SECURITY_TRACE_IMMUTABLE',
      message: 'Les traces de sécurité IT sont strictement immuables et ne peuvent être ni modifiées ni supprimées.',
    });
  }
}

export default ITController;
