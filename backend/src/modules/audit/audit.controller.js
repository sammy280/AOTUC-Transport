import AuditService from './audit.service.js';

export class AuditController {
  static async listLogs(req, res, next) {
    try {
      const result = await AuditService.listLogs({
        page: req.query.page,
        limit: req.query.limit,
        search: req.query.search,
        targetModule: req.query.targetModule || null,
        action: req.query.action || null,
        actorId: req.query.actorId || null,
        actorRole: req.query.actorRole || null,
        targetEntityType: req.query.targetEntityType || null,
        targetRecordId: req.query.targetRecordId || null,
        communeId: req.query.communeId || null,
        outcome: req.query.outcome || null,
        dateFrom: req.query.dateFrom || null,
        dateTo: req.query.dateTo || null,
      });
      return res.status(200).json({ success: true, ...result });
    } catch (err) {
      next(err);
    }
  }

  static async getLogById(req, res, next) {
    try {
      const item = await AuditService.getLogById(req.params.id);
      return res.status(200).json({ success: true, data: item });
    } catch (err) {
      next(err);
    }
  }

  static async exportLogs(req, res, next) {
    try {
      const format = req.query.format || 'csv';
      const { buffer, contentType, fileName } = await AuditService.exportLogs(
        {
          search: req.query.search,
          targetModule: req.query.targetModule || null,
          action: req.query.action || null,
          actorId: req.query.actorId || null,
          actorRole: req.query.actorRole || null,
          targetEntityType: req.query.targetEntityType || null,
          targetRecordId: req.query.targetRecordId || null,
          communeId: req.query.communeId || null,
          outcome: req.query.outcome || null,
          dateFrom: req.query.dateFrom || null,
          dateTo: req.query.dateTo || null,
        },
        format
      );

      res.setHeader('Content-Type', contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      return res.status(200).send(buffer);
    } catch (err) {
      next(err);
    }
  }

  static async verifyIntegrity(req, res, next) {
    try {
      const result = await AuditService.verifyIntegrity();
      return res.status(200).json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }
}

export default AuditController;
