import crypto from 'crypto';
import path from 'path';
import prisma from '../../utils/prisma.js';
import DocumentStorageService from '../../services/documentStorageService.js';
import { AppError } from '../../middlewares/errorHandler.js';

/**
 * Shared service managing field mission/inspection photos (camera capture & gallery upload)
 * using binary magic-byte validation, SHA-256 verification, and PostgreSQL persistence
 * inside `inspection_documents`, completely isolated from administrative driver/vehicle tables.
 */
export class FieldMediaService {
  /**
   * Normalizes raw incoming photo objects (multipart req.file or JSON { base64Data, fileUrl, ... }).
   */
  static normalizePhotoInputs(reqFiles = [], jsonPhotos = []) {
    const normalized = [];

    if (Array.isArray(reqFiles)) {
      for (const file of reqFiles) {
        if (!file || !file.buffer) continue;
        normalized.push({
          category: 'VIOLATION_EVIDENCE',
          fileBuffer: file.buffer,
          originalName: file.originalname || 'mission_photo.jpg',
          mimeType: file.mimetype || 'image/jpeg',
        });
      }
    }

    if (Array.isArray(jsonPhotos)) {
      for (const item of jsonPhotos) {
        if (!item) continue;
        if (typeof item === 'string') {
          const trimmed = item.trim();
          if (!trimmed) continue;
          if (trimmed.startsWith('data:')) {
            const match = /^data:([^;]+);base64,(.+)$/i.exec(trimmed);
            if (match) {
              normalized.push({
                category: 'REPORT_EVIDENCE',
                fileBuffer: Buffer.from(match[2], 'base64'),
                originalName: 'mission_evidence.jpg',
                mimeType: match[1] || 'image/jpeg',
              });
            }
          } else {
            normalized.push({
              category: 'REPORT_EVIDENCE',
              fileUrl: trimmed,
              mimeType: 'image/jpeg',
            });
          }
          continue;
        }

        if (item.base64Data && String(item.base64Data).trim()) {
          const cleanB64 = String(item.base64Data).replace(/^data:[^;]+;base64,/, '');
          normalized.push({
            category: item.documentType || item.category || 'VIOLATION_EVIDENCE',
            fileBuffer: Buffer.from(cleanB64, 'base64'),
            originalName: item.originalName || item.fileName || 'mission_photo.jpg',
            mimeType: item.mimeType || 'image/jpeg',
            expectedSha256: item.fileHashSha256 || item.fileHash || null,
          });
        } else if (item.fileUrl || item.url) {
          normalized.push({
            category: item.documentType || item.category || 'REPORT_EVIDENCE',
            fileUrl: item.fileUrl || item.url,
            mimeType: item.mimeType || 'image/jpeg',
            originalName: item.originalName || item.fileName || null,
            fileHash: item.fileHashSha256 || item.fileHash || null,
          });
        }
      }
    }

    return normalized;
  }

  /**
   * Validates any binary buffers BEFORE starting DB transactions.
   */
  static prevalidatePhotoInputs(photoInputs, actorUserId) {
    for (const p of photoInputs) {
      if (!p.fileBuffer) continue;
      DocumentStorageService.validateFileBuffer({
        fileBuffer: p.fileBuffer,
        declaredMime: p.mimeType || 'image/jpeg',
        originalName: p.originalName || 'mission_photo.jpg',
        expectedSha256: p.expectedSha256 || null,
        uploadedByUserId: actorUserId,
      });
    }
  }

  /**
   * Persists a single photo or legacy reference into `inspection_documents`.
   */
  static async persistPhotoRecord(
    photo,
    { inspectionId = null, missionReportId = null, uploadedByUserId, db = prisma }
  ) {
    if (photo.fileBuffer) {
      const hash = DocumentStorageService.validateFileBuffer({
        fileBuffer: photo.fileBuffer,
        declaredMime: photo.mimeType || 'image/jpeg',
        originalName: photo.originalName || 'mission_photo.jpg',
        expectedSha256: photo.expectedSha256 || null,
        uploadedByUserId,
      });

      const id = crypto.randomUUID();
      const mime = photo.mimeType || 'image/jpeg';
      const storagePath = `data:${mime};base64,${photo.fileBuffer.toString('base64')}`;
      const fileUrl = `/api/v1/field/media/${id}`;

      const created = await db.inspectionDocument.create({
        data: {
          id,
          inspectionId,
          missionReportId,
          category: photo.category || (missionReportId ? 'REPORT_EVIDENCE' : 'VIOLATION_EVIDENCE'),
          fileUrl,
          storagePath,
          originalName: path.basename(photo.originalName || 'mission_photo.jpg').substring(0, 255),
          fileSizeBytes: photo.fileBuffer.length,
          uploadedByUserId,
          fileHash: hash,
          mimeType: mime,
        },
        select: {
          id: true,
          inspectionId: true,
          missionReportId: true,
          category: true,
          fileUrl: true,
          originalName: true,
          fileSizeBytes: true,
          uploadedByUserId: true,
          fileHash: true,
          mimeType: true,
          createdAt: true,
        },
      });

      return {
        ...created,
        url: created.fileUrl,
      };
    }

    const created = await db.inspectionDocument.create({
      data: {
        inspectionId,
        missionReportId,
        category: photo.category || (missionReportId ? 'REPORT_EVIDENCE' : 'VIOLATION_EVIDENCE'),
        fileUrl: photo.fileUrl,
        originalName: photo.originalName || null,
        uploadedByUserId,
        fileHash: photo.fileHash || null,
        mimeType: photo.mimeType || 'image/jpeg',
      },
      select: {
        id: true,
        inspectionId: true,
        missionReportId: true,
        category: true,
        fileUrl: true,
        originalName: true,
        fileSizeBytes: true,
        uploadedByUserId: true,
        fileHash: true,
        mimeType: true,
        createdAt: true,
      },
    });

    return {
      ...created,
      url: created.fileUrl,
    };
  }

  /**
   * Streams binary photo data for an `InspectionDocument` with strict role & mission scope checks.
   */
  static async getMediaForStreaming(docId, actorUser) {
    const doc = await prisma.inspectionDocument.findUnique({
      where: { id: docId },
      include: {
        inspection: {
          include: {
            assignment: { include: { assignedAgents: true } },
          },
        },
        missionReport: {
          include: {
            assignment: { include: { assignedAgents: true } },
          },
        },
      },
    });

    if (!doc) {
      throw new AppError('Photo de terrain introuvable.', 404, 'FIELD_MEDIA_NOT_FOUND');
    }

    const assignment = doc.inspection?.assignment || doc.missionReport?.assignment || null;
    const userRoles = actorUser?.roles || [];
    const isGlobal =
      userRoles.includes('SUPER_ADMIN') ||
      userRoles.includes('DIRECTOR') ||
      userRoles.includes('IT');

    if (!isGlobal && assignment) {
      const isChef = userRoles.includes('CHEF_SERVICE');
      if (isChef) {
        if (!actorUser.communeId || assignment.communeId !== actorUser.communeId) {
          throw new AppError(
            'Accès refusé : cette photo appartient à une mission d une autre commune.',
            403,
            'FORBIDDEN_COMMUNE_SCOPE'
          );
        }
      } else {
        const isAssigned =
          assignment.assignedUserId === actorUser.id ||
          doc.inspection?.agentUserId === actorUser.id ||
          doc.missionReport?.leadAuthorId === actorUser.id ||
          assignment.assignedAgents?.some((a) => a.agentUserId === actorUser.id);
        if (!isAssigned) {
          throw new AppError(
            'Accès refusé : vous n êtes pas assigné à cette mission.',
            403,
            'FORBIDDEN_ASSIGNMENT'
          );
        }
      }
    }

    const buffer = DocumentStorageService.resolveDocumentBuffer({
      storagePath: doc.storagePath,
      fileName: null,
    });
    if (!buffer) {
      throw new AppError(
        'Contenu binaire de la photo indisponible sur le serveur.',
        404,
        'FIELD_MEDIA_BINARY_MISSING'
      );
    }

    return {
      ...doc,
      fileBuffer: buffer,
    };
  }
}

export default FieldMediaService;
