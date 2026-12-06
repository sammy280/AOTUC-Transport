import { Router } from 'express';
import AuditController from './audit.controller.js';
import { authenticateToken, requirePermissions } from '../../middlewares/authMiddleware.js';
import { PERMISSIONS } from '../../config/permissions.js';
import { AppError } from '../../middlewares/errorHandler.js';

const router = Router();

router.use(authenticateToken);

// 1. Strict Audit Immutability: Block all modifications and deletions across all audit endpoints!
router.all('*', (req, res, next) => {
  if (['DELETE', 'PUT', 'PATCH', 'POST'].includes(req.method)) {
    return next(
      new AppError(
        'Action interdite : les journaux d audit de sécurité sont strictement append-only et inaltérables (aucune modification ou suppression autorisée, y compris pour IT).',
        405,
        'AUDIT_LOG_IMMUTABLE'
      )
    );
  }
  next();
});

// 2. View global audit logs (Authorized to IT, Super Admin, and Director General)
router.get(
  '/logs',
  requirePermissions(PERMISSIONS.AUDIT_READ),
  AuditController.listLogs
);

router.get(
  '/logs/:id',
  requirePermissions(PERMISSIONS.AUDIT_READ),
  AuditController.getLogById
);

// 3. Export global audit logs (PDF / Excel XLSX / CSV)
router.get(
  '/export',
  requirePermissions(PERMISSIONS.AUDIT_READ),
  AuditController.exportLogs
);

// 4. Cryptographic audit verification
router.get(
  '/verify-integrity',
  requirePermissions(PERMISSIONS.AUDIT_VERIFY),
  AuditController.verifyIntegrity
);

export default router;
