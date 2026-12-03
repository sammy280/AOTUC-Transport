import { Router } from 'express';
import multer from 'multer';
import DocumentController from './document.controller.js';
import { authenticateToken, requirePermissions } from '../../middlewares/authMiddleware.js';
import { PERMISSIONS } from '../../config/permissions.js';

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB limit
});

// All document operations require authentication
router.use(authenticateToken);

// Upload endpoint (Authorized to Field Agents and Chefs de Service with DOCUMENTS_UPLOAD)
router.post(
  '/upload',
  requirePermissions(PERMISSIONS.DOCUMENTS_UPLOAD),
  upload.single('file'),
  DocumentController.upload
);

// Independent Document Status & Optional Photo Management (Driver & Vehicle)
router.get(
  '/drivers/:driverId',
  requirePermissions(PERMISSIONS.DOCUMENTS_VERIFY, PERMISSIONS.DOCUMENTS_UPLOAD, PERMISSIONS.DRIVERS_READ),
  DocumentController.listDriverDocuments
);

router.patch(
  '/drivers/:driverId/status',
  requirePermissions(PERMISSIONS.DOCUMENTS_UPLOAD, PERMISSIONS.DOCUMENTS_VERIFY, PERMISSIONS.DRIVERS_UPDATE),
  upload.single('file'),
  DocumentController.upsertDriverDocumentStatus
);

router.post(
  '/drivers/:driverId/status',
  requirePermissions(PERMISSIONS.DOCUMENTS_UPLOAD, PERMISSIONS.DOCUMENTS_VERIFY, PERMISSIONS.DRIVERS_UPDATE),
  upload.single('file'),
  DocumentController.upsertDriverDocumentStatus
);

router.get(
  '/vehicles/:vehicleId',
  requirePermissions(PERMISSIONS.DOCUMENTS_VERIFY, PERMISSIONS.DOCUMENTS_UPLOAD, PERMISSIONS.DRIVERS_READ),
  DocumentController.listVehicleDocuments
);

router.patch(
  '/vehicles/:vehicleId/status',
  requirePermissions(PERMISSIONS.DOCUMENTS_UPLOAD, PERMISSIONS.DOCUMENTS_VERIFY, PERMISSIONS.DRIVERS_UPDATE),
  upload.single('file'),
  DocumentController.upsertVehicleDocumentStatus
);

router.post(
  '/vehicles/:vehicleId/status',
  requirePermissions(PERMISSIONS.DOCUMENTS_UPLOAD, PERMISSIONS.DOCUMENTS_VERIFY, PERMISSIONS.DRIVERS_UPDATE),
  upload.single('file'),
  DocumentController.upsertVehicleDocumentStatus
);

// Secure streaming & download endpoints (Authorized reviewers, agents, and supervisors)
router.get(
  '/:id/stream',
  requirePermissions(
    PERMISSIONS.DOCUMENTS_VERIFY,
    PERMISSIONS.DOCUMENTS_UPLOAD,
    PERMISSIONS.DRIVERS_READ,
    PERMISSIONS.UNIONS_READ,
    PERMISSIONS.UNIONS_MANAGE,
    PERMISSIONS.AUTHORITIES_READ
  ),
  DocumentController.stream
);

router.get(
  '/:id/download',
  requirePermissions(
    PERMISSIONS.DOCUMENTS_VERIFY,
    PERMISSIONS.DOCUMENTS_UPLOAD,
    PERMISSIONS.DRIVERS_READ,
    PERMISSIONS.UNIONS_READ,
    PERMISSIONS.UNIONS_MANAGE,
    PERMISSIONS.AUTHORITIES_READ
  ),
  DocumentController.stream
);

// Backward-compatible alias for legacy /documents/:id/view URLs
router.get(
  '/:id/view',
  requirePermissions(
    PERMISSIONS.DOCUMENTS_VERIFY,
    PERMISSIONS.DOCUMENTS_UPLOAD,
    PERMISSIONS.DRIVERS_READ,
    PERMISSIONS.UNIONS_READ,
    PERMISSIONS.UNIONS_MANAGE,
    PERMISSIONS.AUTHORITIES_READ
  ),
  DocumentController.stream
);

export default router;
