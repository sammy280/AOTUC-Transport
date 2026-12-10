import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import prisma from '../utils/prisma.js';
import logger from '../utils/logger.js';
import { AppError } from '../middlewares/errorHandler.js';
import {
  normalizeDocumentStatus,
  isPhotoRequiredForStatus,
  DOC_CATEGORY_LABELS,
} from '../config/documentStatusRules.js';

// Base storage directory outside public web root
const STORAGE_BASE_DIR = path.resolve(process.env.STORAGE_DIR || './storage/documents');

// Ensure storage directory exists
if (!fs.existsSync(STORAGE_BASE_DIR)) {
  fs.mkdirSync(STORAGE_BASE_DIR, { recursive: true, mode: 0o700 });
}

const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5 MB

/**
 * Validates actual binary content (magic numbers) against claimed MIME type.
 * Prevents malicious executable masquerading as an image or PDF.
 */
function verifyMagicBytes(buffer, declaredMime) {
  if (!buffer || buffer.length < 8) return false;

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return declaredMime === 'image/jpeg' || declaredMime === 'image/jpg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return declaredMime === 'image/png';
  }

  // PDF: 25 50 44 46 (%PDF)
  if (
    buffer[0] === 0x25 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x44 &&
    buffer[3] === 0x46
  ) {
    return declaredMime === 'application/pdf';
  }

  return false;
}

export class DocumentStorageService {
  /**
   * Validates file size, magic bytes, and optional expected SHA-256 hash before DB writes.
   */
  static validateFileBuffer({
    fileBuffer,
    declaredMime,
    originalName = 'document',
    expectedSha256 = null,
    uploadedByUserId = null,
  }) {
    if (!fileBuffer || fileBuffer.length === 0) {
      throw new AppError(
        'Le fichier transmis est vide.',
        400,
        'EMPTY_FILE_BUFFER'
      );
    }

    if (fileBuffer.length > MAX_FILE_SIZE) {
      throw new AppError(
        'Le fichier dépasse la taille maximale autorisée de 5 Mo.',
        400,
        'FILE_TOO_LARGE'
      );
    }

    const isAuthentic = verifyMagicBytes(fileBuffer, declaredMime);
    if (!isAuthentic) {
      logger.warn('File upload rejected: magic bytes mismatch', {
        originalName,
        declaredMime,
        uploadedByUserId,
      });
      throw new AppError(
        'Le contenu du fichier ne correspond pas au type déclaré ou est corrompu.',
        400,
        'INVALID_FILE_SIGNATURE'
      );
    }

    const hash = crypto.createHash('sha256').update(fileBuffer).digest('hex');

    if (
      expectedSha256 &&
      String(expectedSha256).trim().toLowerCase() !== hash
    ) {
      logger.warn('File upload rejected: SHA-256 integrity mismatch', {
        originalName,
        expectedSha256,
        actualHash: hash,
      });
      throw new AppError(
        'Intégrité du document compromise : l empreinte SHA-256 ne correspond pas au fichier transmis.',
        400,
        'DOCUMENT_INTEGRITY_MISMATCH'
      );
    }

    return hash;
  }

  /**
   * Builds binary storage metadata for a validated buffer (writes best-effort local disk cache
   * and returns the PostgreSQL Data URI + file metadata).
   */
  static async prepareBinaryPayload({
    fileBuffer,
    originalName = 'document.jpg',
    declaredMime = 'image/jpeg',
    expectedSha256 = null,
    uploadedByUserId,
  }) {
    const hash = DocumentStorageService.validateFileBuffer({
      fileBuffer,
      declaredMime,
      originalName,
      expectedSha256,
      uploadedByUserId,
    });

    const extension = path.extname(originalName).toLowerCase().replace(/[^a-z0-9]/g, '');
    const safeExtension = extension ? `.${extension}` : (declaredMime === 'application/pdf' ? '.pdf' : '.jpg');
    const safeServerFileName = `${crypto.randomUUID()}${safeExtension}`;
    const destinationPath = path.join(STORAGE_BASE_DIR, safeServerFileName);

    try {
      await fs.promises.writeFile(destinationPath, fileBuffer, { mode: 0o600 });
    } catch (diskErr) {
      logger.warn('Could not write local cache copy of document; relying on PostgreSQL persistence', {
        destinationPath,
        error: diskErr?.message,
      });
    }

    const persistentDataUri = `data:${declaredMime};base64,${fileBuffer.toString('base64')}`;
    return {
      fileName: safeServerFileName,
      originalName: path.basename(originalName).substring(0, 255),
      mimeType: declaredMime,
      fileSizeBytes: fileBuffer.length,
      storagePath: persistentDataUri,
      fileHashSha256: hash,
    };
  }

  /**
   * Securely saves an uploaded file buffer (or status-only NON_VALIDE / PAS_DISPONIBLE document)
   * and registers it in the database.
   */
  static async storeFile({
    fileBuffer = null,
    originalName = null,
    declaredMime = null,
    category,
    status = 'VALIDE',
    statusNote = null,
    uploadedByUserId,
    personId = null,
    vehicleId = null,
    unionId = null,
    authorityId = null,
    expectedSha256 = null,
    db = prisma,
  }) {
    const normalizedStatus = normalizeDocumentStatus(status, 'VALIDE');
    const hasBuffer = Boolean(fileBuffer && fileBuffer.length > 0);

    if (isPhotoRequiredForStatus(normalizedStatus) && !hasBuffer) {
      throw new AppError(
        `Photo obligatoire manquante pour « ${DOC_CATEGORY_LABELS[category] || category} » (statut VALIDE).`,
        400,
        'DOCUMENT_PHOTO_REQUIRED_WHEN_VALID',
        { category, status: normalizedStatus }
      );
    }

    let binaryFields = {
      fileName: null,
      originalName: null,
      mimeType: null,
      fileSizeBytes: null,
      storagePath: null,
      fileHashSha256: null,
    };

    if (hasBuffer) {
      binaryFields = await DocumentStorageService.prepareBinaryPayload({
        fileBuffer,
        originalName: originalName || `${String(category).toLowerCase()}.jpg`,
        declaredMime: declaredMime || 'image/jpeg',
        expectedSha256,
        uploadedByUserId,
      });
    }

    // Record in Database
    const document = await db.document.create({
      data: {
        ...binaryFields,
        category,
        status: normalizedStatus,
        statusNote: statusNote ? String(statusNote).trim() : null,
        uploadedByUserId,
        personId,
        vehicleId,
        unionId,
        authorityId,
      },
    });

    // Audit Log
    await db.auditLog.create({
      data: {
        actorId: uploadedByUserId,
        action: hasBuffer ? 'DOCUMENT_UPLOADED' : 'DOCUMENT_STATUS_RECORDED',
        targetModule: 'DOCUMENTS',
        targetRecordId: document.id,
        newValues: {
          category,
          status: normalizedStatus,
          statusNote: statusNote || null,
          hasPhoto: hasBuffer,
          fileSizeBytes: binaryFields.fileSizeBytes,
          originalName: binaryFields.originalName,
          unionId,
          authorityId,
        },
      },
    });

    return document;
  }

  /**
   * Separately manages document status (VALIDE / NON_VALIDE / PAS_DISPONIBLE) and optional photo
   * for an existing person (driver/owner) or vehicle document category.
   * Preserves existing stored photo when only updating status unless replacePhoto/clearPhoto is supplied.
   */
  static async upsertEntityDocumentStatus({
    category,
    status = 'VALIDE',
    statusNote = null,
    fileBuffer = null,
    originalName = null,
    declaredMime = null,
    expectedSha256 = null,
    clearPhoto = false,
    uploadedByUserId,
    personId = null,
    vehicleId = null,
    db = prisma,
  }) {
    const cleanCategory = String(category || '').trim().toUpperCase();
    const normalizedStatus = normalizeDocumentStatus(status, 'VALIDE');
    const hasNewBuffer = Boolean(fileBuffer && fileBuffer.length > 0);

    const whereScope = personId
      ? { personId, category: cleanCategory }
      : { vehicleId, category: cleanCategory };

    const existing = await db.document.findFirst({
      where: whereScope,
      orderBy: { createdAt: 'desc' },
    });

    const willHavePhoto = hasNewBuffer || (!clearPhoto && Boolean(existing?.storagePath));
    if (isPhotoRequiredForStatus(normalizedStatus) && !willHavePhoto) {
      throw new AppError(
        `Photo obligatoire manquante pour « ${DOC_CATEGORY_LABELS[cleanCategory] || cleanCategory} » (statut VALIDE).`,
        400,
        'DOCUMENT_PHOTO_REQUIRED_WHEN_VALID',
        { category: cleanCategory, status: normalizedStatus }
      );
    }

    if (!existing) {
      return DocumentStorageService.storeFile({
        fileBuffer: hasNewBuffer ? fileBuffer : null,
        originalName,
        declaredMime,
        category: cleanCategory,
        status: normalizedStatus,
        statusNote,
        uploadedByUserId,
        personId,
        vehicleId,
        expectedSha256,
        db,
      });
    }

    const updateData = {
      status: normalizedStatus,
      statusNote: statusNote !== undefined ? (statusNote ? String(statusNote).trim() : null) : existing.statusNote,
      uploadedByUserId,
    };

    if (hasNewBuffer) {
      const binaryFields = await DocumentStorageService.prepareBinaryPayload({
        fileBuffer,
        originalName: originalName || `${cleanCategory.toLowerCase()}.jpg`,
        declaredMime: declaredMime || 'image/jpeg',
        expectedSha256,
        uploadedByUserId,
      });
      Object.assign(updateData, binaryFields);
    } else if (clearPhoto && normalizedStatus !== 'VALIDE') {
      updateData.fileName = null;
      updateData.originalName = null;
      updateData.mimeType = null;
      updateData.fileSizeBytes = null;
      updateData.storagePath = null;
      updateData.fileHashSha256 = null;
    }

    const updated = await db.document.update({
      where: { id: existing.id },
      data: updateData,
    });

    await db.auditLog.create({
      data: {
        actorId: uploadedByUserId,
        action: 'DOCUMENT_STATUS_UPDATED',
        targetModule: 'DOCUMENTS',
        targetRecordId: updated.id,
        previousValues: {
          category: existing.category,
          status: existing.status,
          statusNote: existing.statusNote,
          hasPhoto: Boolean(existing.storagePath),
        },
        newValues: {
          category: updated.category,
          status: updated.status,
          statusNote: updated.statusNote,
          hasPhoto: Boolean(updated.storagePath),
        },
      },
    });

    return updated;
  }

  /**
   * Resolves a document's binary Buffer from either its persistent PostgreSQL Data URI (storagePath)
   * or its local disk path / STORAGE_BASE_DIR fallback.
   */
  static resolveDocumentBuffer(document) {
    if (!document) return null;

    // 1. Persistent PostgreSQL Data URI stored in storagePath
    if (typeof document.storagePath === 'string' && document.storagePath.startsWith('data:')) {
      const commaIdx = document.storagePath.indexOf(';base64,');
      if (commaIdx !== -1) {
        const b64 = document.storagePath.slice(commaIdx + 8);
        try {
          const buf = Buffer.from(b64, 'base64');
          if (buf.length > 0) return buf;
        } catch (_) {}
      }
    }

    // 2. Local filesystem fallback (exact storagePath)
    if (typeof document.storagePath === 'string' && !document.storagePath.startsWith('data:')) {
      try {
        if (fs.existsSync(document.storagePath)) {
          const buf = fs.readFileSync(document.storagePath);
          if (buf.length > 0) return buf;
        }
      } catch (_) {}
    }

    // 3. Local STORAGE_BASE_DIR fallback by fileName
    if (typeof document.fileName === 'string' && document.fileName.trim()) {
      const candidatePath = path.join(STORAGE_BASE_DIR, path.basename(document.fileName));
      try {
        if (fs.existsSync(candidatePath)) {
          const buf = fs.readFileSync(candidatePath);
          if (buf.length > 0) return buf;
        }
      } catch (_) {}
    }

    return null;
  }

  /**
   * Checks synchronously whether a non-data document file exists on local disk cache.
   */
  static hasLocalFile(document) {
    if (!document) return false;
    if (typeof document.storagePath === 'string' && !document.storagePath.startsWith('data:')) {
      try {
        if (fs.existsSync(document.storagePath)) return true;
      } catch (_) {}
    }
    if (typeof document.fileName === 'string' && document.fileName.trim()) {
      const candidatePath = path.join(STORAGE_BASE_DIR, path.basename(document.fileName));
      try {
        if (fs.existsSync(candidatePath)) return true;
      } catch (_) {}
    }
    return false;
  }

  /**
   * Resolves a document as a ready-to-render base64 Data URL (`data:<mime>;base64,...`),
   * or null if the binary content is unavailable.
   */
  static resolveDocumentDataUrl(document) {
    if (!document) return null;
    const buffer = DocumentStorageService.resolveDocumentBuffer(document);
    if (!buffer || buffer.length === 0) return null;
    const mime = document.mimeType || 'image/jpeg';
    return `data:${mime};base64,${buffer.toString('base64')}`;
  }

  /**
   * Retrieves a document by ID with authorization and scope checks.
   */
  static async getDocumentForStreaming(documentId, userContext) {
    const document = await prisma.document.findUnique({
      where: { id: documentId },
      include: {
        person: true,
        vehicle: {
          include: {
            owner: { include: { person: true } },
          },
        },
        union: true,
        authority: true,
      },
    });

    if (!document) {
      throw new AppError('Document introuvable.', 404, 'DOCUMENT_NOT_FOUND');
    }

    // Authorization & Scope enforcement (intercommunal access for Agent Terrain & Chef Service)
    const userRoles = userContext?.roles || [];
    const isGlobalAuthority =
      userRoles.includes('SUPER_ADMIN') ||
      userRoles.includes('DIRECTOR') ||
      userRoles.includes('IT') ||
      userRoles.includes('CHEF_SERVICE') ||
      userRoles.includes('AGENT_TERRAIN');

    if (!isGlobalAuthority) {
      // Fail-closed territorial check: non-global users must belong to a commune matching the document
      const docCommuneId =
        document.person?.communeId ||
        document.vehicle?.owner?.person?.communeId ||
        document.union?.communeId ||
        document.authority?.communeId ||
        null;
      if (!userContext?.communeId || (docCommuneId && docCommuneId !== userContext.communeId)) {
        logger.warn('Forbidden document access attempt across communes', {
          userId: userContext?.id,
          userCommune: userContext?.communeId || null,
          docCommune: docCommuneId,
          documentId,
        });
        throw new AppError(
          'Accès refusé. Ce document relève d une autre commune ou votre périmètre territorial est manquant.',
          403,
          'FORBIDDEN_DOCUMENT_SCOPE'
        );
      }
    }

    if (!document.storagePath && !document.fileName) {
      throw new AppError(
        'Aucune photo ou pièce numérisée n est jointe à ce document.',
        404,
        'DOCUMENT_NO_PHOTO_ATTACHED'
      );
    }

    const fileBuffer = DocumentStorageService.resolveDocumentBuffer(document);
    if (!fileBuffer) {
      logger.error('Document record exists but file is missing on disk and in DB', {
        documentId,
        path: document.storagePath,
      });
      throw new AppError(
        'Fichier introuvable sur le serveur de stockage.',
        404,
        'FILE_MISSING_ON_DISK'
      );
    }

    return {
      ...document,
      fileBuffer,
    };
  }
}

export default DocumentStorageService;
