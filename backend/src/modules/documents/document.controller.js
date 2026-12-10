import prisma from '../../utils/prisma.js';
import DocumentStorageService from '../../services/documentStorageService.js';
import { AppError } from '../../middlewares/errorHandler.js';
import {
  normalizeDocumentStatus,
  summarizeDocumentsByCategory,
} from '../../config/documentStatusRules.js';

function assertDocumentScope(actorUser, targetCommuneId, entityLabel = 'dossier') {
  const roles = actorUser?.roles || [];
  const isGlobal =
    roles.includes('SUPER_ADMIN') ||
    roles.includes('DIRECTOR') ||
    roles.includes('IT') ||
    roles.includes('CHEF_SERVICE') ||
    roles.includes('AGENT_TERRAIN');
  if (isGlobal) return;
  if (!actorUser?.communeId || !targetCommuneId || actorUser.communeId !== targetCommuneId) {
    throw new AppError(
      `Accès refusé. Ce ${entityLabel} relève d une autre commune ou votre périmètre territorial est manquant.`,
      403,
      'FORBIDDEN_DOCUMENT_SCOPE'
    );
  }
}

function extractUploadedBuffer(req) {
  if (req.file && req.file.buffer) {
    return {
      fileBuffer: req.file.buffer,
      originalName: req.file.originalname,
      declaredMime: req.file.mimetype,
      expectedSha256: req.body?.fileHashSha256 || null,
    };
  }
  const base64Data = req.body?.base64Data;
  if (base64Data && String(base64Data).trim()) {
    const parsed = DocumentStorageService.parseInlineBase64Payload(base64Data, {
      declaredMime: req.body?.mimeType || null,
      originalName: req.body?.originalName || null,
      fallbackName: 'document.jpg',
    });
    return {
      fileBuffer: parsed.fileBuffer,
      originalName: parsed.originalName,
      declaredMime: parsed.declaredMime,
      expectedSha256: req.body?.fileHashSha256 || null,
    };
  }
  return {
    fileBuffer: null,
    originalName: null,
    declaredMime: null,
    expectedSha256: null,
  };
}

export class DocumentController {
  /**
   * Upload and register a document / photograph (or status-only NON_VALIDE / PAS_DISPONIBLE).
   */
  static async upload(req, res, next) {
    try {
      const { category, personId, vehicleId, unionId, status, statusNote } = req.body || {};
      if (!category) {
        throw new AppError('La catégorie de document est obligatoire.', 400, 'CATEGORY_REQUIRED');
      }

      const normalizedStatus = normalizeDocumentStatus(status, 'VALIDE');
      if (!req.file && normalizedStatus === 'VALIDE') {
        throw new AppError('Aucun fichier n a été transmis.', 400, 'NO_FILE_PROVIDED');
      }

      const document = await DocumentStorageService.storeFile({
        fileBuffer: req.file ? req.file.buffer : null,
        originalName: req.file ? req.file.originalname : null,
        declaredMime: req.file ? req.file.mimetype : null,
        category,
        status: normalizedStatus,
        statusNote: statusNote || null,
        uploadedByUserId: req.user.id,
        personId: personId || null,
        vehicleId: vehicleId || null,
        unionId: unionId || null,
      });

      return res.status(201).json({
        success: true,
        message: req.file
          ? 'Document téléversé et sécurisé avec succès.'
          : 'Statut documentaire enregistré avec succès.',
        data: {
          id: document.id,
          fileName: document.fileName,
          originalName: document.originalName,
          category: document.category,
          status: document.status,
          statusNote: document.statusNote,
          hasPhoto: Boolean(document.storagePath),
          mimeType: document.mimeType,
          fileSizeBytes: document.fileSizeBytes,
          fileHashSha256: document.fileHashSha256,
          createdAt: document.createdAt,
        },
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * List summarized documents (with independent status + photo availability) for a Driver.
   */
  static async listDriverDocuments(req, res, next) {
    try {
      const driver = await prisma.driver.findUnique({
        where: { id: req.params.driverId },
        include: {
          person: {
            include: {
              documents: { orderBy: { createdAt: 'desc' } },
            },
          },
        },
      });
      if (!driver) {
        throw new AppError('Chauffeur introuvable.', 404, 'DRIVER_NOT_FOUND');
      }
      assertDocumentScope(req.user, driver.person?.communeId || null, 'chauffeur');
      return res.status(200).json({
        success: true,
        data: summarizeDocumentsByCategory(driver.person?.documents || []),
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * List summarized documents (with independent status + photo availability) for a Vehicle.
   */
  static async listVehicleDocuments(req, res, next) {
    try {
      const vehicle = await prisma.vehicle.findUnique({
        where: { id: req.params.vehicleId },
        include: {
          owner: { include: { person: true } },
          documents: { orderBy: { createdAt: 'desc' } },
        },
      });
      if (!vehicle) {
        throw new AppError('Véhicule introuvable.', 404, 'VEHICLE_NOT_FOUND');
      }
      assertDocumentScope(req.user, vehicle.owner?.person?.communeId || null, 'véhicule');
      return res.status(200).json({
        success: true,
        data: summarizeDocumentsByCategory(vehicle.documents || []),
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * Update status (VALIDE / NON_VALIDE / PAS_DISPONIBLE) and optional photo for a Driver document.
   */
  static async upsertDriverDocumentStatus(req, res, next) {
    try {
      const { category, status, statusNote, clearPhoto } = req.body || {};
      if (!category) {
        throw new AppError('La catégorie de document est obligatoire.', 400, 'CATEGORY_REQUIRED');
      }
      const driver = await prisma.driver.findUnique({
        where: { id: req.params.driverId },
        include: { person: true },
      });
      if (!driver || !driver.personId) {
        throw new AppError('Chauffeur introuvable.', 404, 'DRIVER_NOT_FOUND');
      }
      assertDocumentScope(req.user, driver.person?.communeId || null, 'chauffeur');

      const upload = extractUploadedBuffer(req);
      const updated = await DocumentStorageService.upsertEntityDocumentStatus({
        category,
        status: normalizeDocumentStatus(status, 'VALIDE'),
        statusNote: statusNote !== undefined ? statusNote : null,
        fileBuffer: upload.fileBuffer,
        originalName: upload.originalName,
        declaredMime: upload.declaredMime,
        expectedSha256: upload.expectedSha256,
        clearPhoto: clearPhoto === true || clearPhoto === 'true',
        uploadedByUserId: req.user.id,
        personId: driver.personId,
      });

      const refreshedDocs = await prisma.document.findMany({
        where: { personId: driver.personId },
        orderBy: { createdAt: 'desc' },
      });

      return res.status(200).json({
        success: true,
        message: 'Statut du document chauffeur mis à jour avec succès.',
        data: {
          document: summarizeDocumentsByCategory([updated])[0],
          documents: summarizeDocumentsByCategory(refreshedDocs),
        },
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * Update status (VALIDE / NON_VALIDE / PAS_DISPONIBLE) and optional photo for a Vehicle document.
   */
  static async upsertVehicleDocumentStatus(req, res, next) {
    try {
      const { category, status, statusNote, clearPhoto } = req.body || {};
      if (!category) {
        throw new AppError('La catégorie de document est obligatoire.', 400, 'CATEGORY_REQUIRED');
      }
      const vehicle = await prisma.vehicle.findUnique({
        where: { id: req.params.vehicleId },
        include: { owner: { include: { person: true } } },
      });
      if (!vehicle) {
        throw new AppError('Véhicule introuvable.', 404, 'VEHICLE_NOT_FOUND');
      }
      assertDocumentScope(req.user, vehicle.owner?.person?.communeId || null, 'véhicule');

      const upload = extractUploadedBuffer(req);
      const updated = await DocumentStorageService.upsertEntityDocumentStatus({
        category,
        status: normalizeDocumentStatus(status, 'VALIDE'),
        statusNote: statusNote !== undefined ? statusNote : null,
        fileBuffer: upload.fileBuffer,
        originalName: upload.originalName,
        declaredMime: upload.declaredMime,
        expectedSha256: upload.expectedSha256,
        clearPhoto: clearPhoto === true || clearPhoto === 'true',
        uploadedByUserId: req.user.id,
        vehicleId: vehicle.id,
      });

      const refreshedDocs = await prisma.document.findMany({
        where: { vehicleId: vehicle.id },
        orderBy: { createdAt: 'desc' },
      });

      return res.status(200).json({
        success: true,
        message: 'Statut du document véhicule mis à jour avec succès.',
        data: {
          document: summarizeDocumentsByCategory([updated])[0],
          documents: summarizeDocumentsByCategory(refreshedDocs),
        },
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * Secure streaming of a document (authorized and scoped).
   */
  static async stream(req, res, next) {
    try {
      const { id } = req.params;
      const document = await DocumentStorageService.getDocumentForStreaming(id, req.user);

      const buffer = document.fileBuffer;
      res.setHeader('Content-Type', document.mimeType || 'image/jpeg');
      res.setHeader('Content-Length', buffer.length);
      res.setHeader(
        'Content-Disposition',
        `inline; filename="${encodeURIComponent(document.originalName || document.fileName || 'document.jpg')}"`
      );
      res.setHeader('Cache-Control', 'private, no-cache, no-store, must-revalidate');

      return res.send(buffer);
    } catch (err) {
      next(err);
    }
  }
}

export default DocumentController;
