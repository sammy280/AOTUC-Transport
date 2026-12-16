import prisma from '../../utils/prisma.js';
import { AppError } from '../../middlewares/errorHandler.js';
import logger from '../../utils/logger.js';
import DocumentStorageService from '../../services/documentStorageService.js';
import { PERMISSIONS, hasPermission } from '../../config/permissions.js';
import { normalizeUnionPhone } from './union.schemas.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function resolveUnionCommuneId(rawCommune) {
  if (!rawCommune) return null;
  const trimmed = String(rawCommune).trim();
  if (!trimmed || trimmed.toUpperCase() === 'ALL') return null;
  if (UUID_REGEX.test(trimmed)) {
    const foundById = await prisma.commune.findUnique({
      where: { id: trimmed },
      select: { id: true },
    });
    return foundById ? foundById.id : null;
  }

  const upper = trimmed.toUpperCase();
  const slugStripped = upper.replace(/^(COMM-|CM-)/, '');
  const found = await prisma.commune.findFirst({
    where: {
      OR: [
        { code: { equals: trimmed, mode: 'insensitive' } },
        { code: { equals: slugStripped, mode: 'insensitive' } },
        { name: { equals: trimmed, mode: 'insensitive' } },
        { name: { equals: slugStripped, mode: 'insensitive' } },
      ],
    },
    select: { id: true },
  });
  return found ? found.id : null;
}

function validateInlineDocuments(documents, actorUserId) {
  if (!Array.isArray(documents) || documents.length === 0) return;

  for (const doc of documents) {
    if (!doc.base64Data || !doc.category) continue;
    const cleanBase64 = doc.base64Data.replace(/^data:[^;]+;base64,/, '');
    const fileBuffer = Buffer.from(cleanBase64, 'base64');
    DocumentStorageService.validateFileBuffer({
      fileBuffer,
      originalName: doc.originalName || `${doc.category.toLowerCase()}.jpg`,
      declaredMime: doc.mimeType || 'image/jpeg',
      expectedSha256: doc.fileHashSha256 || null,
      uploadedByUserId: actorUserId,
    });
  }
}

async function saveInlineDocuments(documents, { actorUserId, unionId }) {
  if (!Array.isArray(documents) || documents.length === 0) return [];
  const saved = [];
  for (const doc of documents) {
    if (!doc.base64Data || !doc.category) continue;
    const cleanBase64 = doc.base64Data.replace(/^data:[^;]+;base64,/, '');
    const fileBuffer = Buffer.from(cleanBase64, 'base64');
    const record = await DocumentStorageService.storeFile({
      fileBuffer,
      originalName: doc.originalName || `${doc.category.toLowerCase()}.jpg`,
      declaredMime: doc.mimeType || 'image/jpeg',
      category: doc.category,
      uploadedByUserId: actorUserId,
      unionId,
      expectedSha256: doc.fileHashSha256 || null,
    });
    saved.push(record);
  }
  return saved;
}

const OFFICIAL_DRIVER_EXCLUDE_STATUS = 'BROUILLON';

function createEmptyMemberStats() {
  return {
    uniqueAdherents: 0,
    validatedAdherents: 0,
    activeDrivers: 0,
    pendingDrivers: 0,
    inactiveDrivers: 0,
    draftDrivers: 0,
    driversCount: 0,
    ownersCount: 0,
    dualRoleCount: 0,
  };
}

function createAdherentBucket() {
  return {
    officialDriverPersons: new Set(),
    activeDriverPersons: new Set(),
    ownerPersons: new Set(),
    activeDrivers: 0,
    pendingDrivers: 0,
    inactiveDrivers: 0,
    draftDrivers: 0,
  };
}

function tallyDriverInBucket(bucket, driver) {
  if (!bucket || !driver) return;
  if (driver.status === OFFICIAL_DRIVER_EXCLUDE_STATUS) {
    bucket.draftDrivers++;
    return;
  }
  bucket.officialDriverPersons.add(driver.personId);
  if (driver.status === 'ACTIF') {
    bucket.activeDrivers++;
    bucket.activeDriverPersons.add(driver.personId);
  } else if (driver.status === 'EN_ATTENTE_VALIDATION') {
    bucket.pendingDrivers++;
  } else {
    bucket.inactiveDrivers++;
  }
}

function finalizeAdherentBucket(bucket) {
  const uniqueSet = new Set([...bucket.officialDriverPersons, ...bucket.ownerPersons]);
  const validatedSet = new Set([...bucket.activeDriverPersons, ...bucket.ownerPersons]);
  let dualRoleCount = 0;
  for (const pid of bucket.officialDriverPersons) {
    if (bucket.ownerPersons.has(pid)) dualRoleCount++;
  }
  const driversCount = bucket.activeDrivers + bucket.pendingDrivers + bucket.inactiveDrivers;

  return {
    uniqueAdherents: uniqueSet.size,
    validatedAdherents: validatedSet.size,
    activeDrivers: bucket.activeDrivers,
    pendingDrivers: bucket.pendingDrivers,
    inactiveDrivers: bucket.inactiveDrivers,
    draftDrivers: bucket.draftDrivers,
    driversCount,
    ownersCount: bucket.ownerPersons.size,
    dualRoleCount,
  };
}

/**
 * Computes deduplicated adherent metrics per union from non-archived Driver & Owner rows.
 * Excludes BROUILLON from official adherent totals while preserving draftDrivers separately.
 */
async function computePerUnionMemberStats(unionIds = []) {
  const buckets = new Map();
  if (!Array.isArray(unionIds) || unionIds.length === 0) {
    return buckets;
  }

  for (const id of unionIds) {
    buckets.set(id, createAdherentBucket());
  }

  const [drivers, owners] = await Promise.all([
    prisma.driver.findMany({
      where: { unionId: { in: unionIds }, isArchived: false },
      select: { unionId: true, personId: true, status: true },
    }),
    prisma.owner.findMany({
      where: { unionId: { in: unionIds }, isArchived: false },
      select: { unionId: true, personId: true },
    }),
  ]);

  for (const d of drivers) {
    tallyDriverInBucket(buckets.get(d.unionId), d);
  }
  for (const o of owners) {
    const bucket = buckets.get(o.unionId);
    if (bucket) bucket.ownerPersons.add(o.personId);
  }

  const result = new Map();
  for (const [id, bucket] of buckets.entries()) {
    result.set(id, finalizeAdherentBucket(bucket));
  }
  return result;
}

/**
 * Computes global pagination-independent union and adherent summary across the whole platform.
 * Deduplicates by personId so dual-role individuals (Driver + Owner) count once nationally.
 */
async function computeGlobalUnionSummary() {
  const [unionStatusCounts, drivers, owners] = await Promise.all([
    prisma.transportUnion.groupBy({
      by: ['status'],
      _count: { _all: true },
    }),
    prisma.driver.findMany({
      where: { unionId: { not: null }, isArchived: false },
      select: { personId: true, status: true },
    }),
    prisma.owner.findMany({
      where: { unionId: { not: null }, isArchived: false },
      select: { personId: true },
    }),
  ]);

  let totalUnions = 0;
  let activeUnions = 0;
  let pendingUnions = 0;
  for (const row of unionStatusCounts) {
    const count = row._count?._all ?? 0;
    totalUnions += count;
    if (row.status === 'ACTIF') activeUnions += count;
    if (row.status === 'EN_ATTENTE_VALIDATION') pendingUnions += count;
  }

  const globalBucket = createAdherentBucket();
  for (const d of drivers) {
    tallyDriverInBucket(globalBucket, d);
  }
  for (const o of owners) {
    globalBucket.ownerPersons.add(o.personId);
  }

  const finalized = finalizeAdherentBucket(globalBucket);
  return {
    totalUnions,
    activeUnions,
    pendingUnions,
    totalUniqueAdherents: finalized.uniqueAdherents,
    validatedUniqueAdherents: finalized.validatedAdherents,
    activeDriversTotal: finalized.activeDrivers,
    pendingDriversTotal: finalized.pendingDrivers,
    inactiveDriversTotal: finalized.inactiveDrivers,
    draftDriversTotal: finalized.draftDrivers,
    driversTotal: finalized.driversCount,
    ownersTotal: finalized.ownersCount,
    dualRoleCrossUnionCount: finalized.dualRoleCount,
  };
}

export class UnionService {
  /**
   * Register a new transport union (Syndicat).
   * Enforces server-side duplicate prevention for name, acronym (code), and official registration number.
   */
  static async createUnion(actorUser, data) {
    const trimmedName = data.name.trim();
    const trimmedCode = data.code.trim().toUpperCase();
    const trimmedRegNum = data.registrationNumber ? data.registrationNumber.trim() : null;
    const clientMutationId = data.clientGeneratedId ? String(data.clientGeneratedId).trim() : null;

    // 0. Idempotency check if clientGeneratedId / Idempotency-Key provided
    if (clientMutationId && prisma.offlineSyncMutation) {
      const existingMutation = await prisma.offlineSyncMutation.findUnique({
        where: { clientMutationId },
      });
      if (existingMutation && (existingMutation.entityType === 'UNION' || existingMutation.entityType === 'TRANSPORT_UNION')) {
        const existingRecord = await prisma.transportUnion.findUnique({
          where: { id: existingMutation.serverRecordId },
          include: {
            commune: { select: { id: true, code: true, name: true } },
            _count: { select: { members: true, owners: true, users: true } },
            documents: true,
          },
        });
        if (existingRecord) {
          return existingRecord;
        }
      }
    }

    // Validate documents if provided inline
    if (data.documents && Array.isArray(data.documents)) {
      validateInlineDocuments(data.documents, actorUser.id);
    }

    // 1. Check duplicate official name (case-insensitive)
    const existingByName = await prisma.transportUnion.findFirst({
      where: {
        name: { equals: trimmedName, mode: 'insensitive' },
      },
    });
    if (existingByName) {
      throw new AppError(
        `Un syndicat ou organisation portant le nom « ${trimmedName} » existe déjà.`,
        409,
        'DUPLICATE_UNION_NAME'
      );
    }

    // 2. Check duplicate acronym / code (case-insensitive)
    const existingByCode = await prisma.transportUnion.findFirst({
      where: {
        code: { equals: trimmedCode, mode: 'insensitive' },
      },
    });
    if (existingByCode) {
      throw new AppError(
        `Le sigle « ${trimmedCode} » est déjà attribué à un autre syndicat.`,
        409,
        'DUPLICATE_UNION_CODE'
      );
    }

    // 3. Check duplicate registration/agrément number if provided
    if (trimmedRegNum) {
      const existingByReg = await prisma.transportUnion.findFirst({
        where: {
          registrationNumber: { equals: trimmedRegNum, mode: 'insensitive' },
        },
      });
      if (existingByReg) {
        throw new AppError(
          `Le numéro d'agrément / récépissé « ${trimmedRegNum} » est déjà enregistré.`,
          409,
          'DUPLICATE_UNION_REGISTRATION_NUMBER'
        );
      }
    }

    // 4. Resolve and validate commune if specified (supports UUID or commune name/code)
    const rawCommuneInput = data.communeId || data.commune || null;
    let resolvedCommuneId = null;
    if (rawCommuneInput && String(rawCommuneInput).trim() && String(rawCommuneInput).trim().toUpperCase() !== 'ALL') {
      resolvedCommuneId = await resolveUnionCommuneId(rawCommuneInput);
      if (!resolvedCommuneId) {
        throw new AppError('La commune de rattachement spécifiée est introuvable.', 404, 'COMMUNE_NOT_FOUND');
      }
    }

    // 5. Approval guard: AGENT_TERRAIN submitting without UNIONS_MANAGE cannot self-activate to ACTIF
    const canManageUnions = hasPermission(actorUser?.roles || [], PERMISSIONS.UNIONS_MANAGE);
    const effectiveStatus = canManageUnions ? (data.status || 'ACTIF') : 'EN_ATTENTE_VALIDATION';

    // 6. Create Union record atomically with idempotency tracking
    const hasGps = data.latitude !== undefined && data.latitude !== null && data.longitude !== undefined && data.longitude !== null;
    let initialPhotoUrl = data.photoUrl ? data.photoUrl.trim() : null;
    const normalizedPhone = data.contactPhone ? normalizeUnionPhone(data.contactPhone) || data.contactPhone.trim() : null;

    const union = await prisma.$transaction(async (tx) => {
      const created = await tx.transportUnion.create({
        data: {
          name: trimmedName,
          code: trimmedCode,
          registrationNumber: trimmedRegNum,
          presidentName: data.presidentName ? data.presidentName.trim() : null,
          fonction: data.fonction ? data.fonction.trim() : null,
          contactPhone: normalizedPhone,
          contactEmail: data.contactEmail ? data.contactEmail.trim().toLowerCase() : null,
          headquartersAddress: data.headquartersAddress ? data.headquartersAddress.trim() : null,
          communeId: resolvedCommuneId,
          logoUrl: data.logoUrl ? data.logoUrl.trim() : null,
          photoUrl: initialPhotoUrl,
          cniNumber: data.cniNumber ? data.cniNumber.trim() : null,
          latitude: hasGps ? Number(data.latitude) : null,
          longitude: hasGps ? Number(data.longitude) : null,
          gpsCapturedAt: hasGps ? new Date() : null,
          registeredByUserId: actorUser.id,
          status: effectiveStatus,
        },
        include: {
          commune: { select: { id: true, code: true, name: true } },
          _count: {
            select: { members: true, owners: true, users: true },
          },
        },
      });

      if (clientMutationId && tx.offlineSyncMutation) {
        await tx.offlineSyncMutation.upsert({
          where: { clientMutationId },
          update: {
            serverRecordId: created.id,
            status: 'SUCCEEDED',
            documentsSynced: !(Array.isArray(data.documents) && data.documents.length > 0),
          },
          create: {
            clientMutationId,
            agentUserId: actorUser.id,
            entityType: 'UNION',
            serverRecordId: created.id,
            status: 'SUCCEEDED',
            documentsSynced: !(Array.isArray(data.documents) && data.documents.length > 0),
          },
        });
      }

      return created;
    });

    // 7. Save attached documents (Photo Portrait, CNI Recto/Verso)
    let savedDocuments = [];
    if (data.documents && Array.isArray(data.documents) && data.documents.length > 0) {
      savedDocuments = await saveInlineDocuments(data.documents, {
        actorUserId: actorUser.id,
        unionId: union.id,
      });

      if (clientMutationId && prisma.offlineSyncMutation) {
        await prisma.offlineSyncMutation.updateMany({
          where: { clientMutationId },
          data: { documentsSynced: true },
        });
      }

      const portraitDoc = savedDocuments.find((d) => d.category === 'PHOTO_PORTRAIT');
      if (portraitDoc && !initialPhotoUrl) {
        const streamUrl = `/api/v1/documents/${portraitDoc.id}/stream`;
        await prisma.transportUnion.update({
          where: { id: union.id },
          data: { photoUrl: streamUrl },
        });
        union.photoUrl = streamUrl;
      }
    }
    union.documents = savedDocuments;

    // 7. Security Audit Log
    try {
      await prisma.auditLog.create({
        data: {
          actorId: actorUser.id,
          action: 'UNION_CREATED',
          targetModule: 'UNIONS',
          targetRecordId: union.id,
          newValues: {
            code: union.code,
            name: union.name,
            registrationNumber: union.registrationNumber,
            presidentName: union.presidentName,
            fonction: union.fonction,
            photoUrl: union.photoUrl,
            cniNumber: union.cniNumber,
            status: union.status,
            communeId: union.communeId,
            documentsCount: savedDocuments.length,
          },
        },
      });
    } catch (auditErr) {
      logger.warn('Failed to record UNION_CREATED audit log', { error: auditErr.message });
    }

    logger.info(`Syndicat « ${union.code} — ${union.name} » registered by user ${actorUser.email || actorUser.id}`);
    return union;
  }

  /**
   * List unions with search, status filtering, and pagination.
   */
  static async listUnions(actorUser, query = {}) {
    const { search = '', status, communeId, page = 1, limit = 50 } = query;
    const skip = (page - 1) * limit;

    const where = {
      ...(status ? { status } : {}),
      ...(communeId ? { communeId } : {}),
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { code: { contains: search, mode: 'insensitive' } },
              { registrationNumber: { contains: search, mode: 'insensitive' } },
              { presidentName: { contains: search, mode: 'insensitive' } },
              { fonction: { contains: search, mode: 'insensitive' } },
              { cniNumber: { contains: search, mode: 'insensitive' } },
              { contactPhone: { contains: search, mode: 'insensitive' } },
              { headquartersAddress: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [rawItems, total, summary] = await Promise.all([
      prisma.transportUnion.findMany({
        where,
        skip,
        take: limit,
        orderBy: [{ status: 'asc' }, { name: 'asc' }],
        include: {
          commune: { select: { id: true, code: true, name: true } },
          _count: {
            select: {
              members: { where: { isArchived: false, status: { not: OFFICIAL_DRIVER_EXCLUDE_STATUS } } },
              owners: { where: { isArchived: false } },
              users: { where: { isArchived: false } },
              documents: true,
            },
          },
          documents: {
            where: { category: { in: ['PHOTO_PORTRAIT', 'CNI_RECTO', 'CNI_VERSO'] } },
            select: {
              id: true,
              category: true,
              fileName: true,
              originalName: true,
              mimeType: true,
              fileSizeBytes: true,
              createdAt: true,
            },
          },
        },
      }),
      prisma.transportUnion.count({ where }),
      computeGlobalUnionSummary(),
    ]);

    const perUnionStats = await computePerUnionMemberStats(rawItems.map((u) => u.id));
    const items = rawItems.map((u) => ({
      ...u,
      memberStats: perUnionStats.get(u.id) || createEmptyMemberStats(),
    }));

    return {
      items,
      summary,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  /**
   * Get single union by ID with its affiliated drivers, owners, and official documents.
   */
  static async getUnionById(actorUser, id) {
    const [union, perUnionStats] = await Promise.all([
      prisma.transportUnion.findUnique({
        where: { id },
        include: {
          commune: { select: { id: true, code: true, name: true } },
          _count: {
            select: {
              members: { where: { isArchived: false, status: { not: OFFICIAL_DRIVER_EXCLUDE_STATUS } } },
              owners: { where: { isArchived: false } },
              users: { where: { isArchived: false } },
              documents: true,
            },
          },
          members: {
            where: { isArchived: false, status: { not: OFFICIAL_DRIVER_EXCLUDE_STATUS } },
            take: 50,
            orderBy: { createdAt: 'desc' },
            include: {
              person: {
                select: {
                  id: true,
                  firstName: true,
                  lastName: true,
                  nin: true,
                  phoneNumber: true,
                  documents: { where: { category: 'PHOTO_PORTRAIT' }, take: 1 },
                  commune: { select: { id: true, name: true } },
                },
              },
            },
          },
          owners: {
            where: { isArchived: false },
            take: 50,
            orderBy: { createdAt: 'desc' },
            include: {
              person: {
                select: {
                  id: true,
                  firstName: true,
                  lastName: true,
                  nin: true,
                  phoneNumber: true,
                  commune: { select: { id: true, name: true } },
                },
              },
            },
          },
          documents: {
            take: 50,
            orderBy: { createdAt: 'desc' },
            select: {
              id: true,
              fileName: true,
              originalName: true,
              mimeType: true,
              category: true,
              fileSizeBytes: true,
              createdAt: true,
            },
          },
        },
      }),
      computePerUnionMemberStats([id]),
    ]);

    if (!union) {
      throw new AppError('Syndicat ou organisation professionnelle introuvable.', 404, 'UNION_NOT_FOUND');
    }

    return {
      ...union,
      memberStats: perUnionStats.get(union.id) || createEmptyMemberStats(),
    };
  }

  /**
   * Update union details.
   */
  static async updateUnion(actorUser, id, data) {
    const existing = await prisma.transportUnion.findUnique({
      where: { id },
    });
    if (!existing) {
      throw new AppError('Syndicat ou organisation professionnelle introuvable.', 404, 'UNION_NOT_FOUND');
    }

    // Check duplicate name
    if (data.name && data.name.trim().toLowerCase() !== existing.name.toLowerCase()) {
      const duplicateName = await prisma.transportUnion.findFirst({
        where: {
          id: { not: id },
          name: { equals: data.name.trim(), mode: 'insensitive' },
        },
      });
      if (duplicateName) {
        throw new AppError(`Un syndicat portant le nom « ${data.name.trim()} » existe déjà.`, 409, 'DUPLICATE_UNION_NAME');
      }
    }

    // Check duplicate code
    if (data.code && data.code.trim().toUpperCase() !== existing.code.toUpperCase()) {
      const duplicateCode = await prisma.transportUnion.findFirst({
        where: {
          id: { not: id },
          code: { equals: data.code.trim().toUpperCase(), mode: 'insensitive' },
        },
      });
      if (duplicateCode) {
        throw new AppError(`Le sigle « ${data.code.trim().toUpperCase()} » est déjà utilisé par un autre syndicat.`, 409, 'DUPLICATE_UNION_CODE');
      }
    }

    // Check duplicate registrationNumber
    if (data.registrationNumber && data.registrationNumber.trim()) {
      const duplicateReg = await prisma.transportUnion.findFirst({
        where: {
          id: { not: id },
          registrationNumber: { equals: data.registrationNumber.trim(), mode: 'insensitive' },
        },
      });
      if (duplicateReg) {
        throw new AppError(`Le numéro d'agrément « ${data.registrationNumber.trim()} » est déjà enregistré.`, 409, 'DUPLICATE_UNION_REGISTRATION_NUMBER');
      }
    }

    let resolvedUpdateCommuneId = undefined;
    if (data.communeId !== undefined || data.commune !== undefined) {
      const rawUpdCommune = data.communeId !== undefined ? data.communeId : data.commune;
      if (rawUpdCommune === null || String(rawUpdCommune).trim() === '') {
        resolvedUpdateCommuneId = null;
      } else {
        resolvedUpdateCommuneId = await resolveUnionCommuneId(rawUpdCommune);
        if (!resolvedUpdateCommuneId) {
          throw new AppError('La commune spécifiée est introuvable.', 404, 'COMMUNE_NOT_FOUND');
        }
      }
    }

    // 1. Handle document removals if requested
    if (data.removePhoto) {
      await prisma.document.deleteMany({
        where: { unionId: id, category: 'PHOTO_PORTRAIT' },
      });
    }

    if (data.removeDocuments && Array.isArray(data.removeDocuments) && data.removeDocuments.length > 0) {
      await prisma.document.deleteMany({
        where: {
          unionId: id,
          OR: [
            { id: { in: data.removeDocuments } },
            { category: { in: data.removeDocuments } },
          ],
        },
      });
    }

    // 2. Save any new inline documents
    let newlySavedDocs = [];
    if (data.documents && Array.isArray(data.documents) && data.documents.length > 0) {
      validateInlineDocuments(data.documents, actorUser.id);
      newlySavedDocs = await saveInlineDocuments(data.documents, {
        actorUserId: actorUser.id,
        unionId: id,
      });
    }

    const updatePayload = {};
    if (data.name !== undefined) updatePayload.name = data.name.trim();
    if (data.code !== undefined) updatePayload.code = data.code.trim().toUpperCase();
    if (data.registrationNumber !== undefined) updatePayload.registrationNumber = data.registrationNumber ? data.registrationNumber.trim() : null;
    if (data.presidentName !== undefined) updatePayload.presidentName = data.presidentName ? data.presidentName.trim() : null;
    if (data.fonction !== undefined) updatePayload.fonction = data.fonction ? data.fonction.trim() : null;
    if (data.cniNumber !== undefined) updatePayload.cniNumber = data.cniNumber ? data.cniNumber.trim() : null;
    if (data.contactPhone !== undefined) updatePayload.contactPhone = data.contactPhone ? data.contactPhone.trim() : null;
    if (data.contactEmail !== undefined) updatePayload.contactEmail = data.contactEmail ? data.contactEmail.trim().toLowerCase() : null;
    if (data.headquartersAddress !== undefined) updatePayload.headquartersAddress = data.headquartersAddress ? data.headquartersAddress.trim() : null;
    if (resolvedUpdateCommuneId !== undefined) updatePayload.communeId = resolvedUpdateCommuneId;
    if (data.logoUrl !== undefined) updatePayload.logoUrl = data.logoUrl ? data.logoUrl.trim() : null;
    if (data.latitude !== undefined) updatePayload.latitude = data.latitude !== null ? Number(data.latitude) : null;
    if (data.longitude !== undefined) updatePayload.longitude = data.longitude !== null ? Number(data.longitude) : null;
    if (data.status !== undefined) updatePayload.status = data.status;

    if (data.removePhoto) {
      updatePayload.photoUrl = null;
    } else if (data.photoUrl !== undefined) {
      updatePayload.photoUrl = data.photoUrl ? data.photoUrl.trim() : null;
    } else if (newlySavedDocs.length > 0) {
      const portraitDoc = newlySavedDocs.find((d) => d.category === 'PHOTO_PORTRAIT');
      if (portraitDoc) {
        updatePayload.photoUrl = `/api/v1/documents/${portraitDoc.id}/stream`;
      }
    }

    const updated = await prisma.transportUnion.update({
      where: { id },
      data: updatePayload,
      include: {
        commune: { select: { id: true, code: true, name: true } },
        _count: {
          select: { members: true, owners: true, users: true, documents: true },
        },
        documents: {
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            fileName: true,
            originalName: true,
            mimeType: true,
            category: true,
            fileSizeBytes: true,
            createdAt: true,
          },
        },
      },
    });

    // Audit log
    try {
      await prisma.auditLog.create({
        data: {
          actorId: actorUser.id,
          action: 'UNION_UPDATED',
          targetModule: 'UNIONS',
          targetRecordId: id,
          previousValues: {
            code: existing.code,
            name: existing.name,
            status: existing.status,
            registrationNumber: existing.registrationNumber,
          },
          newValues: updatePayload,
        },
      });
    } catch (auditErr) {
      logger.warn('Failed to record UNION_UPDATED audit log', { error: auditErr.message });
    }

    return updated;
  }

  /**
   * Update union lifecycle status (ACTIF, SUSPENDU, REJETE, EN_ATTENTE_VALIDATION).
   */
  static async updateUnionStatus(actorUser, id, { status, reason }) {
    const existing = await prisma.transportUnion.findUnique({
      where: { id },
    });
    if (!existing) {
      throw new AppError('Syndicat ou organisation professionnelle introuvable.', 404, 'UNION_NOT_FOUND');
    }

    const previousStatus = existing.status;
    const updated = await prisma.transportUnion.update({
      where: { id },
      data: { status },
      include: {
        commune: { select: { id: true, code: true, name: true } },
        _count: {
          select: { members: true, owners: true, users: true },
        },
      },
    });

    // Audit Log
    try {
      await prisma.auditLog.create({
        data: {
          actorId: actorUser.id,
          action: 'UNION_STATUS_CHANGED',
          targetModule: 'UNIONS',
          targetRecordId: id,
          previousValues: { status: previousStatus },
          newValues: { status, reason: reason || null },
          reason: reason || `Statut modifié de ${previousStatus} à ${status}`,
        },
      });
    } catch (auditErr) {
      logger.warn('Failed to record UNION_STATUS_CHANGED audit log', { error: auditErr.message });
    }

    logger.info(`Union ${existing.code} status changed from ${previousStatus} to ${status} by ${actorUser.email || actorUser.id}`);
    return updated;
  }
}

export default UnionService;
