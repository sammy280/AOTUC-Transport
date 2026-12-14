import crypto from 'crypto';
import prisma from '../../utils/prisma.js';
import logger from '../../utils/logger.js';
import CryptoSignatureService from '../../services/cryptoSignatureService.js';
import DocumentStorageService from '../../services/documentStorageService.js';
import {
  normalizeGuineanPhone,
  normalizeVehiclePlate,
  buildIdentifierVariants,
  phoneRegex,
  VIN_REGEX,
} from '../registration/registration.schemas.js';
import { matchTransportSector } from '../../config/sectorColors.js';
import InspectionsService from '../field-operations/inspections.service.js';
import MissionReportsService from '../field-operations/mission-reports.service.js';
import {
  createInspectionSchema,
  submitReportSchema,
  contributeReportSchema,
} from '../field-operations/field-operations.schemas.js';
import {
  validateRegistrationDocuments,
  normalizeDocumentStatus,
} from '../../config/documentStatusRules.js';
import { buildSafeRevocationFeed } from '../badges/badge.service.js';
import { PERMISSIONS, hasPermission } from '../../config/permissions.js';
import { normalizeUnionPhone } from '../unions/union.schemas.js';
import { AppError } from '../../middlewares/errorHandler.js';
import { SocketService } from '../../services/socketService.js';
import { recordAuditEvent } from '../../utils/auditHelper.js';

const DEVICE_HEARTBEAT_STALE_MS = 45 * 1000;

async function recomputeDeviceQueueCounters(deviceId) {
  if (!deviceId || !prisma.syncDevice || !prisma.deviceSyncQueueSnapshot) return;
  try {
    const grouped = await prisma.deviceSyncQueueSnapshot.groupBy({
      by: ['localStatus'],
      where: {
        deviceId,
        localStatus: { not: 'STALE' },
      },
      _count: { _all: true },
    });
    const counts = { PENDING: 0, SYNCING: 0, FAILED: 0, CONFLICT: 0, SYNCED: 0 };
    for (const g of grouped) {
      counts[g.localStatus] = g._count._all;
    }
    await prisma.syncDevice.updateMany({
      where: { deviceId },
      data: {
        pendingCount: counts.PENDING + counts.SYNCING,
        failedCount: counts.FAILED,
        conflictCount: counts.CONFLICT,
        syncedCount: counts.SYNCED,
      },
    });
  } catch (err) {
    logger.debug('recomputeDeviceQueueCounters skipped', { deviceId, error: err.message });
  }
}

async function assertAuthenticatedDeviceSession(actorUser, rawDeviceId, { requireBoundSession = true } = {}) {
  const deviceId = rawDeviceId ? String(rawDeviceId).trim() : '';
  if (!deviceId) {
    throw new AppError('Identifiant d appareil requis.', 400, 'MISSING_DEVICE_ID');
  }

  if (actorUser?.deviceId && String(actorUser.deviceId).trim() !== deviceId) {
    throw new AppError(
      'Incohérence d identité d appareil : votre jeton est lié à un autre terminal.',
      403,
      'DEVICE_IDENTITY_MISMATCH'
    );
  }

  if (prisma.syncDevice) {
    const existingDevice = await prisma.syncDevice.findUnique({
      where: { deviceId },
      select: { deviceId: true, isActive: true, isRevoked: true, revocationReason: true },
    });
    if (existingDevice && (existingDevice.isRevoked || existingDevice.isActive === false)) {
      throw new AppError(
        'Cet appareil a été révoqué ou désactivé par l administration IT.',
        401,
        'DEVICE_REVOKED'
      );
    }
  }

  if (requireBoundSession) {
    const jwtBound = Boolean(actorUser?.deviceId && String(actorUser.deviceId).trim() === deviceId);
    let dbSessionBound = false;
    if (!jwtBound && prisma.syncDeviceSession && actorUser?.id) {
      const session = await prisma.syncDeviceSession.findFirst({
        where: { deviceId, userId: actorUser.id, isActive: true },
        select: { id: true },
      });
      dbSessionBound = Boolean(session);
    }
    if (!jwtBound && !dbSessionBound) {
      throw new AppError(
        'Session authentifiée liée à cet appareil requise (connectez-vous avec cet appareil).',
        403,
        'DEVICE_SESSION_REQUIRED'
      );
    }
  }

  return deviceId;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Normalizes person name tokens strictly to confirm identity when an existing owner
 * matched by phone without NIN (never used as a lookup key by name resemblance alone).
 */
function arePersonNamesCompatible(firstA, lastA, firstB, lastB) {
  const tokenize = (str) =>
    String(str || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toUpperCase()
      .split(/\s+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 2);

  const tokensA = new Set([...tokenize(firstA), ...tokenize(lastA)]);
  const tokensB = [...tokenize(firstB), ...tokenize(lastB)];
  if (tokensA.size === 0 || tokensB.length === 0) return false;
  return tokensB.some((t) => tokensA.has(t));
}

/**
 * Helper to resolve communeId from either a UUID, a commune code (e.g. 'MTT'), or commune name (e.g. 'Matoto').
 */
async function resolveCommuneId(rawCommune, fallbackCommuneId = null) {
  if (!rawCommune) return fallbackCommuneId || null;
  const trimmed = String(rawCommune).trim();
  if (!trimmed) return fallbackCommuneId || null;
  if (UUID_REGEX.test(trimmed)) {
    const byId = await prisma.commune.findUnique({ where: { id: trimmed }, select: { id: true } });
    return byId ? byId.id : fallbackCommuneId || null;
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

  return found ? found.id : fallbackCommuneId || null;
}

const ENTITY_SYNC_PRIORITY = {
  UNION: 0,
  TRANSPORT_UNION: 0,
  OWNER: 1,
  DRIVER: 2,
  VEHICLE: 3,
  DOCUMENT: 4,
  FIELD_INSPECTION: 5,
  MISSION_REPORT: 6,
};

/**
 * Pre-validates inline base64 documents (size, magic bytes, optional SHA-256 hash)
 * BEFORE starting any database transaction so invalid/corrupted documents do not leave partial records.
 */
function validateInlineDocuments(documents, actorUserId) {
  if (!Array.isArray(documents) || documents.length === 0) return;

  validateRegistrationDocuments(documents, null, 'Synchronisation Terrain');

  for (const doc of documents) {
    if (!doc || !doc.category) continue;
    normalizeDocumentStatus(doc.status, 'VALIDE');
    if (!doc.base64Data || !String(doc.base64Data).trim()) continue;
    const parsed = DocumentStorageService.parseInlineBase64Payload(doc.base64Data, {
      declaredMime: doc.mimeType || null,
      originalName: doc.originalName || null,
      fallbackName: `${String(doc.category).trim().toLowerCase()}.jpg`,
    });
    DocumentStorageService.validateFileBuffer({
      fileBuffer: parsed.fileBuffer,
      originalName: parsed.originalName,
      declaredMime: parsed.declaredMime,
      expectedSha256: doc.fileHashSha256 || null,
      uploadedByUserId: actorUserId,
    });
  }
}

/**
 * Helper to process inline base64 documents (and status-only NON_VALIDE / PAS_DISPONIBLE entries)
 * attached to an offline registration draft.
 */
async function storeInlineDocuments(documents, { actorUserId, personId = null, vehicleId = null }) {
  if (!Array.isArray(documents) || documents.length === 0) return [];
  const byCategory = new Map();
  for (const doc of documents) {
    if (!doc || !doc.category) continue;
    byCategory.set(String(doc.category).trim().toUpperCase(), doc);
  }
  const uniqueDocs = Array.from(byCategory.values());
  if (uniqueDocs.length === 0) return [];

  const saved = await Promise.all(
    uniqueDocs.map(async (doc) => {
      const hasPhoto = Boolean(doc.base64Data && String(doc.base64Data).trim());
      let parsed = { fileBuffer: null, originalName: null, declaredMime: null };
      if (hasPhoto) {
        parsed = DocumentStorageService.parseInlineBase64Payload(doc.base64Data, {
          declaredMime: doc.mimeType || null,
          originalName: doc.originalName || null,
          fallbackName: `${String(doc.category).trim().toLowerCase()}.jpg`,
        });
      }
      const rec = await DocumentStorageService.upsertEntityDocumentStatus({
        category: doc.category,
        status: normalizeDocumentStatus(doc.status, 'VALIDE'),
        statusNote: doc.statusNote !== undefined ? doc.statusNote : null,
        fileBuffer: parsed.fileBuffer,
        originalName: parsed.originalName,
        declaredMime: parsed.declaredMime,
        expectedSha256: doc.fileHashSha256 || null,
        uploadedByUserId: actorUserId,
        personId,
        vehicleId,
      });
      return rec.id;
    })
  );

  return saved;
}

export class SyncService {
  /**
   * Pulls incremental server updates for offline mobile storage.
   */
  static async pullUpdates({ lastSyncTimestamp, communeId }, actorUser = null) {
    const sinceDate = lastSyncTimestamp ? new Date(lastSyncTimestamp) : new Date(0);

    // 1. Active Public Keys for offline Ed25519 verification
    const publicKeys = CryptoSignatureService.getActivePublicKeys();

    const roles = actorUser?.roles || [];
    const isGlobal =
      roles.includes('SUPER_ADMIN') ||
      roles.includes('DIRECTOR') ||
      roles.includes('IT') ||
      roles.includes('CHEF_SERVICE') ||
      roles.includes('AGENT_TERRAIN');
    const isAgent =
      roles.includes('AGENT_TERRAIN') &&
      !roles.includes('CHEF_SERVICE') &&
      !roles.includes('SUPER_ADMIN') &&
      !roles.includes('DIRECTOR') &&
      !roles.includes('IT');
    const effectiveCommuneId =
      !isGlobal && actorUser?.communeId
        ? actorUser.communeId
        : communeId && String(communeId).toUpperCase() !== 'ALL'
          ? communeId
          : null;

    // Run independent catalog queries concurrently to cut cloud latency by ~4x
    const [rawRevocations, lines, communes, unions, fieldAssignments, rawOwners, rawDrivers] = await Promise.all([
      prisma.credentialRevocation.findMany({
        where: { revokedAt: { gte: sinceDate } },
        select: {
          id: true,
          credentialId: true,
          serialNumber: true,
          credentialType: true,
          reason: true,
          isPermanent: true,
          revokedAt: true,
        },
        orderBy: { revokedAt: 'asc' },
      }),
      prisma.transportLine.findMany({
        where: { isActive: true },
        select: {
          id: true,
          code: true,
          name: true,
          colorHex: true,
          originName: true,
          destinationName: true,
          distanceKm: true,
          estimatedMinutes: true,
        },
        orderBy: { code: 'asc' },
      }),
      prisma.commune.findMany({
        select: { id: true, code: true, name: true, description: true, administrativeOrigin: true },
        orderBy: { name: 'asc' },
      }),
      prisma.transportUnion
        .findMany({
          where: { status: { in: ['ACTIF', 'EN_ATTENTE_VALIDATION'] } },
          select: {
            id: true,
            code: true,
            name: true,
            registrationNumber: true,
            presidentName: true,
            fonction: true,
            photoUrl: true,
            cniNumber: true,
            status: true,
            communeId: true,
          },
          orderBy: { code: 'asc' },
        })
        .catch(() => []),
      prisma.fieldAssignment
        .findMany({
          where: {
            status: { in: ['ASSIGNED', 'IN_PROGRESS', 'AWAITING_REPORT', 'CHANGES_REQUESTED', 'SUBMITTED'] },
            ...(effectiveCommuneId ? { communeId: effectiveCommuneId } : {}),
            ...(isAgent && actorUser?.id
              ? {
                  OR: [
                    { assignedUserId: actorUser.id },
                    { assignedAgents: { some: { agentUserId: actorUser.id } } },
                  ],
                }
              : {}),
          },
          select: {
            id: true,
            reference: true,
            title: true,
            communeId: true,
            locationName: true,
            latitude: true,
            longitude: true,
            assignedUserId: true,
            startDate: true,
            endDate: true,
            targetPeople: true,
            targetVehicles: true,
            instructions: true,
            status: true,
            commune: { select: { id: true, code: true, name: true } },
            assignedAgents: {
              select: {
                agentUserId: true,
                roleInMission: true,
                agentUser: { select: { id: true, firstName: true, lastName: true, employeeNumber: true } },
              },
            },
            missionReport: {
              select: {
                id: true,
                reference: true,
                status: true,
                summary: true,
                observations: true,
                recommendations: true,
                conclusions: true,
                currentVersion: true,
                inspectionsCount: true,
                violationsCount: true,
                evidencePhotos: true,
              },
            },
          },
          orderBy: { startDate: 'desc' },
        })
        .catch(() => []),
      prisma.owner?.findMany
        ? prisma.owner
            .findMany({
              where: {
                isArchived: false,
                ...(effectiveCommuneId ? { person: { communeId: effectiveCommuneId } } : {}),
              },
              take: 300,
              orderBy: { createdAt: 'desc' },
              select: {
                id: true,
                ownerType: true,
                businessName: true,
                person: {
                  select: {
                    firstName: true,
                    lastName: true,
                    nin: true,
                    phoneNumber: true,
                    communeId: true,
                  },
                },
              },
            })
            .catch(() => [])
        : Promise.resolve([]),
      prisma.driver?.findMany
        ? prisma.driver
            .findMany({
              where: {
                isArchived: false,
                ...(effectiveCommuneId ? { person: { communeId: effectiveCommuneId } } : {}),
              },
              take: 300,
              orderBy: { createdAt: 'desc' },
              select: {
                id: true,
                drivingLicenseNumber: true,
                licenseCategory: true,
                person: {
                  select: {
                    firstName: true,
                    lastName: true,
                    nin: true,
                    phoneNumber: true,
                    communeId: true,
                  },
                },
              },
            })
            .catch(() => [])
        : Promise.resolve([]),
    ]);

    const owners = (rawOwners || []).map((o) => {
      const display =
        o.ownerType === 'ENTREPRISE' && o.businessName
          ? `${o.businessName} (${o.person?.firstName || ''} ${o.person?.lastName || ''})`.trim()
          : `${o.person?.firstName || ''} ${o.person?.lastName || ''}`.trim();
      const ninLabel = o.person?.nin || 'Sans NIM';
      return {
        id: o.id,
        label: `${display} • NIM: ${ninLabel} • Tél: ${o.person?.phoneNumber || ''}`,
        nin: o.person?.nin || null,
        phoneNumber: o.person?.phoneNumber || null,
        communeId: o.person?.communeId || null,
      };
    });

    const drivers = (rawDrivers || []).map((d) => {
      const display = `${d.person?.firstName || ''} ${d.person?.lastName || ''}`.trim();
      const licLabel = d.drivingLicenseNumber || 'Sans N°';
      return {
        id: d.id,
        label: `${display} • Permis: ${licLabel}`,
        nin: d.person?.nin || null,
        drivingLicenseNumber: d.drivingLicenseNumber || null,
        communeId: d.person?.communeId || null,
      };
    });

    const { entries: revocations, activeSerialNumbers } = await buildSafeRevocationFeed(rawRevocations);

    return {
      serverTimestamp: new Date().toISOString(),
      publicKeys,
      revocationsCount: revocations.length,
      revocations,
      activeSerialNumbers,
      lines,
      communes,
      unions,
      fieldAssignments,
      owners,
      drivers,
    };
  }

  /**
   * Pushes offline captured drafts (DRIVER, OWNER, VEHICLE, DOCUMENT) to PostgreSQL
   * with idempotency, duplicate/conflict detection, GPS persistence, and detailed per-item results.
   */
  static async pushBatchedDrafts(
    { deviceId, items, remoteCommandId = null, triggerType = 'MANUAL' },
    actorUser
  ) {
    await assertAuthenticatedDeviceSession(actorUser, deviceId, { requireBoundSession: false });
    let accepted = 0;
    let duplicates = 0;
    let conflicts = 0;
    let failed = 0;

    // Map of clientGeneratedId -> serverRecordId resolved during this batch
    const clientToServerIdMap = new Map();
    // Map of clientGeneratedId -> personId resolved during this batch (for DRIVER / OWNER)
    const clientToPersonIdMap = new Map();

    // Sort items by dependency order: OWNER (1) -> DRIVER (2) -> VEHICLE (3) -> DOCUMENT (4)
    // while tracking original index so the returned `results` array matches input order.
    const indexedItems = items.map((item, originalIndex) => ({ item, originalIndex }));
    indexedItems.sort((a, b) => {
      const pA = ENTITY_SYNC_PRIORITY[a.item.entityType] ?? 99;
      const pB = ENTITY_SYNC_PRIORITY[b.item.entityType] ?? 99;
      if (pA !== pB) return pA - pB;
      return a.originalIndex - b.originalIndex;
    });

    const resultsByIndex = new Array(items.length);

    const resolveUnionIdFromPayload = async (p) => {
      if (p?.unionId && UUID_REGEX.test(String(p.unionId))) return String(p.unionId);
      const ref = p?.unionClientGeneratedId || (p?.unionId && !UUID_REGEX.test(String(p.unionId)) ? p.unionId : null);
      if (!ref) return null;
      if (clientToServerIdMap.has(ref)) return clientToServerIdMap.get(ref);
      const mut = prisma.offlineSyncMutation
        ? await prisma.offlineSyncMutation.findUnique({ where: { clientMutationId: ref } })
        : null;
      if (mut?.serverRecordId) return mut.serverRecordId;
      const aud = await prisma.auditLog.findFirst({
        where: { action: 'OFFLINE_SYNC_ACCEPTED', targetRecordId: ref },
      });
      return aud?.newValues?.serverRecordId || null;
    };

    const recordMutationTx = async (tx, { clientMutationId, entityType, serverRecordId, personId = null, documentsSynced = true }) => {
      if (!tx.offlineSyncMutation) return;
      await tx.offlineSyncMutation.upsert({
        where: { clientMutationId },
        update: {
          deviceId,
          agentUserId: actorUser.id,
          entityType,
          serverRecordId,
          personId,
          status: 'SUCCEEDED',
          documentsSynced,
        },
        create: {
          clientMutationId,
          deviceId,
          agentUserId: actorUser.id,
          entityType,
          serverRecordId,
          personId,
          status: 'SUCCEEDED',
          documentsSynced,
        },
      });
    };

    for (const { item, originalIndex } of indexedItems) {
      const { clientGeneratedId, entityType, payload = {}, createdOfflineAt } = item;
      const offlineDate = createdOfflineAt ? new Date(createdOfflineAt) : new Date();
      const pushResult = (resObj) => {
        resultsByIndex[originalIndex] = resObj;
      };

      try {
        // 1. Atomic Idempotency check: check OfflineSyncMutation first, then AuditLog fallback
        const existingMutation = prisma.offlineSyncMutation
          ? await prisma.offlineSyncMutation.findUnique({
              where: { clientMutationId: clientGeneratedId },
            })
          : null;

        const existingAudit = !existingMutation
          ? await prisma.auditLog.findFirst({
              where: {
                action: 'OFFLINE_SYNC_ACCEPTED',
                targetRecordId: clientGeneratedId,
              },
            })
          : null;

        if (existingMutation || existingAudit) {
          const prevServerId = existingMutation?.serverRecordId || existingAudit?.newValues?.serverRecordId || null;
          const prevPersonId = existingMutation?.personId || existingAudit?.newValues?.personId || null;
          let recoveredDocIds = [];

          // If DB entity committed on a prior attempt before inline photos finished, complete doc sync idempotently
          if (
            existingMutation &&
            !existingMutation.documentsSynced &&
            Array.isArray(payload.documents) &&
            payload.documents.length > 0 &&
            (prevPersonId || (entityType === 'VEHICLE' && prevServerId))
          ) {
            validateInlineDocuments(payload.documents, actorUser.id);
            recoveredDocIds = await storeInlineDocuments(payload.documents, {
              actorUserId: actorUser.id,
              personId: prevPersonId,
              vehicleId: entityType === 'VEHICLE' ? prevServerId : null,
            });
            await prisma.offlineSyncMutation.update({
              where: { id: existingMutation.id },
              data: { documentsSynced: true },
            });
          }

          if (prevServerId) {
            clientToServerIdMap.set(clientGeneratedId, prevServerId);
          }
          if (prevPersonId) {
            clientToPersonIdMap.set(clientGeneratedId, prevPersonId);
          }
          pushResult({
            clientGeneratedId,
            entityType,
            status: 'ALREADY_SYNCED',
            serverRecordId: prevServerId,
            personId: prevPersonId,
            ...(recoveredDocIds.length > 0 ? { documentIds: recoveredDocIds } : {}),
            message: 'Élément déjà synchronisé précédemment (idempotence garantie).',
          });
          duplicates++;
          continue;
        }

        // 2. Creator Attribution Verification:
        // Ensure that a draft captured offline by Agent A cannot be claimed or modified by Agent B.
        // SUPER_ADMIN can sync on behalf of field agents, but for all other users, original creator must match actorUser.
        const originalCreatorId = payload.agentUserId || item.agentUserId || null;
        const isSuperAdmin = actorUser.roles && actorUser.roles.includes('SUPER_ADMIN');

        if (originalCreatorId && originalCreatorId !== actorUser.id && !isSuperAdmin) {
          pushResult({
            clientGeneratedId,
            entityType,
            status: 'ERROR',
            errorCode: 'ATTRIBUTION_MISMATCH',
            error: `Conflit d attribution : ce dossier a été créé par l agent "${originalCreatorId}", mais la synchronisation est soumise par "${actorUser.id}".`,
          });
          failed++;
          continue;
        }

        const effectiveSubmitterId = originalCreatorId || actorUser.id;

        // Resolve communeId from payload.communeId, payload.commune, or actorUser.communeId
        const resolvedCommuneId = await resolveCommuneId(
          payload.communeId || payload.commune,
          actorUser.communeId
        );

        // Extract optional GPS coordinates from payload
        const latitude =
          payload.latitude !== undefined && payload.latitude !== null
            ? Number(payload.latitude)
            : null;
        const longitude =
          payload.longitude !== undefined && payload.longitude !== null
            ? Number(payload.longitude)
            : null;
        const gpsCapturedAt =
          latitude !== null && longitude !== null
            ? payload.gpsCapturedAt
              ? new Date(payload.gpsCapturedAt)
              : offlineDate
            : null;

        // ====================================================================
        // 0. PROCESS TRANSPORT UNION (SYNDICAT)
        // ====================================================================
        if (entityType === 'UNION' || entityType === 'TRANSPORT_UNION') {
          const rawCode = (payload.code || '').trim().toUpperCase();
          const rawName = (payload.name || '').trim();

          if (!rawCode || !rawName) {
            pushResult({
              clientGeneratedId,
              entityType,
              status: 'ERROR',
              errorCode: 'MISSING_UNION_FIELDS',
              error: 'Le sigle (code) et le nom officiel sont obligatoires pour un syndicat.',
            });
            failed++;
            continue;
          }

          // Align Guinean phone validation & normalization with createUnionSchema (6[0-9]{8})
          let normalizedUnionPhone = null;
          const rawUnionPhone = payload.contactPhone ? String(payload.contactPhone).trim() : '';
          if (rawUnionPhone && rawUnionPhone !== '+224' && rawUnionPhone !== '00224') {
            const strippedPhone = rawUnionPhone.replace(/[\s\-\.\(\)]/g, '');
            if (!/^(\+224|00224)?[6][0-9]{8}$/.test(strippedPhone)) {
              pushResult({
                clientGeneratedId,
                entityType,
                status: 'ERROR',
                errorCode: 'INVALID_PHONE_NUMBER',
                error: 'Numéro de téléphone guinéen invalide (ex: 622123456, +224 622 12 34 56).',
              });
              failed++;
              continue;
            }
            normalizedUnionPhone = normalizeUnionPhone(strippedPhone);
          }

          // Never silently create a union without its commune if one was explicitly chosen
          const explicitUnionCommune = payload.communeId || payload.commune || null;
          let resolvedUnionCommuneId = resolvedCommuneId;
          if (
            explicitUnionCommune &&
            String(explicitUnionCommune).trim() &&
            String(explicitUnionCommune).trim().toUpperCase() !== 'ALL'
          ) {
            resolvedUnionCommuneId = await resolveCommuneId(explicitUnionCommune, null);
            if (!resolvedUnionCommuneId) {
              pushResult({
                clientGeneratedId,
                entityType,
                status: 'ERROR',
                errorCode: 'COMMUNE_NOT_FOUND',
                error: 'La commune de rattachement spécifiée est introuvable.',
              });
              failed++;
              continue;
            }
          }

          const canManageUnions = hasPermission(actorUser?.roles || [], PERMISSIONS.UNIONS_MANAGE);
          const effectiveUnionStatus = canManageUnions
            ? (payload.status || 'ACTIF')
            : 'EN_ATTENTE_VALIDATION';

          let existingUnion = await prisma.transportUnion.findFirst({
            where: {
              OR: [
                { code: { equals: rawCode, mode: 'insensitive' } },
                { name: { equals: rawName, mode: 'insensitive' } },
              ],
            },
          });

          let savedUnion;
          if (existingUnion) {
            savedUnion = existingUnion;
          } else {
            if (Array.isArray(payload.documents) && payload.documents.length > 0) {
              validateInlineDocuments(payload.documents, actorUser.id);
            }
            const hasGps = payload.latitude !== undefined && payload.latitude !== null && payload.longitude !== undefined && payload.longitude !== null;

            savedUnion = await prisma.transportUnion.create({
              data: {
                code: rawCode,
                name: rawName,
                registrationNumber: payload.registrationNumber ? String(payload.registrationNumber).trim() || null : null,
                presidentName: payload.presidentName ? String(payload.presidentName).trim() || null : null,
                fonction: payload.fonction ? String(payload.fonction).trim() || null : null,
                photoUrl: payload.photoUrl ? String(payload.photoUrl).trim() || null : null,
                cniNumber: payload.cniNumber ? String(payload.cniNumber).trim() || null : null,
                contactPhone: normalizedUnionPhone,
                contactEmail: payload.contactEmail ? String(payload.contactEmail).trim().toLowerCase() || null : null,
                headquartersAddress: payload.headquartersAddress ? String(payload.headquartersAddress).trim() || null : null,
                communeId: resolvedUnionCommuneId,
                status: effectiveUnionStatus,
                latitude: hasGps ? Number(payload.latitude) : null,
                longitude: hasGps ? Number(payload.longitude) : null,
                gpsCapturedAt: hasGps ? offlineDate : null,
                registeredByUserId: actorUser.id,
              },
            });

            // Save inline documents if provided
            if (Array.isArray(payload.documents) && payload.documents.length > 0) {
              const savedDocs = [];
              for (const doc of payload.documents) {
                if (!doc.base64Data || !doc.category) continue;
                const cleanBase64 = doc.base64Data.replace(/^data:[^;]+;base64,/, '');
                const fileBuffer = Buffer.from(cleanBase64, 'base64');
                const d = await DocumentStorageService.storeFile({
                  fileBuffer,
                  originalName: doc.originalName || `${doc.category.toLowerCase()}.jpg`,
                  declaredMime: doc.mimeType || 'image/jpeg',
                  category: doc.category,
                  uploadedByUserId: actorUser.id,
                  unionId: savedUnion.id,
                  expectedSha256: doc.fileHashSha256 || null,
                });
                savedDocs.push(d);
              }
              const portraitDoc = savedDocs.find((d) => d.category === 'PHOTO_PORTRAIT');
              if (portraitDoc && !savedUnion.photoUrl) {
                const streamUrl = `/api/v1/documents/${portraitDoc.id}/stream`;
                await prisma.transportUnion.update({
                  where: { id: savedUnion.id },
                  data: { photoUrl: streamUrl },
                });
                savedUnion.photoUrl = streamUrl;
              }
            }
          }

          clientToServerIdMap.set(clientGeneratedId, savedUnion.id);

          await recordMutationTx(prisma, {
            clientMutationId: clientGeneratedId,
            entityType: 'UNION',
            serverRecordId: savedUnion.id,
            documentsSynced: true,
          });

          await prisma.auditLog.create({
            data: {
              actorId: actorUser.id,
              action: 'OFFLINE_SYNC_ACCEPTED',
              targetModule: 'UNIONS',
              targetRecordId: clientGeneratedId,
              newValues: {
                serverRecordId: savedUnion.id,
                code: savedUnion.code,
                name: savedUnion.name,
                fonction: savedUnion.fonction,
              },
            },
          });

          pushResult({
            clientGeneratedId,
            entityType,
            status: 'SUCCESS',
            serverRecordId: savedUnion.id,
          });
          accepted++;
          continue;
        }

        // ====================================================================
        // A. PROCESS DRIVER
        // ====================================================================
        if (entityType === 'DRIVER') {
          const rawNin = (payload.nin || payload.nationalIdNumber || '').trim().toUpperCase() || null;
          const rawLicense =
            (payload.drivingLicenseNumber || payload.licenseNumber || '').trim().toUpperCase() || null;
          const rawPhone = (payload.phoneNumber || '').trim();

          if (!payload.firstName || !payload.lastName || !rawPhone) {
            pushResult({
              clientGeneratedId,
              entityType,
              status: 'ERROR',
              errorCode: 'MISSING_DRIVER_FIELDS',
              error: 'Prénom, nom et numéro de téléphone sont obligatoires pour un chauffeur.',
            });
            failed++;
            continue;
          }

          if (!phoneRegex.test(rawPhone.replace(/[\s\-\.\(\)]/g, ''))) {
            pushResult({
              clientGeneratedId,
              entityType,
              status: 'ERROR',
              errorCode: 'INVALID_PHONE_FORMAT',
              error: 'Numéro de téléphone guinéen invalide pour le chauffeur.',
            });
            failed++;
            continue;
          }

          // Pre-validate inline documents (size, magic bytes, SHA-256 integrity) before DB writes
          validateInlineDocuments(payload.documents, actorUser.id);

          const normalizedPhone = normalizeGuineanPhone(rawPhone);
          const rawEmergencyPhone = (payload.emergencyContactPhone || '').trim();
          const normalizedEmergencyPhone = rawEmergencyPhone
            ? normalizeGuineanPhone(rawEmergencyPhone)
            : null;
          if (normalizedEmergencyPhone && normalizedEmergencyPhone === normalizedPhone) {
            pushResult({
              clientGeneratedId,
              entityType,
              status: 'ERROR',
              errorCode: 'EMERGENCY_PHONE_SAME_AS_PRIMARY',
              error:
                "Le numéro d'urgence doit être différent du numéro de téléphone principal du chauffeur.",
            });
            failed++;
            continue;
          }
          const emergencyContactName = payload.emergencyContactName
            ? String(payload.emergencyContactName).trim()
            : null;
          const emergencyContactRelation = payload.emergencyContactRelation
            ? String(payload.emergencyContactRelation).trim()
            : null;
          const licenseCategory = Array.isArray(payload.licenseCategories)
            ? payload.licenseCategories[0] || 'B'
            : payload.licenseCategory || 'B';
          const rawExpDate = payload.licenseExpirationDate || payload.licenseExpiryDate;
          const licenseExpirationDate =
            rawExpDate && String(rawExpDate).trim() ? new Date(rawExpDate) : null;

          // Check if driving license number already exists (only if provided)
          const existingLicenseDriver = rawLicense
            ? await prisma.driver.findUnique({
                where: { drivingLicenseNumber: rawLicense },
                include: { person: true },
              })
            : null;

          // Check if person already exists by phone or NIN (when NIN provided)
          const driverPersonOr = [{ phoneNumber: normalizedPhone }];
          if (rawNin) driverPersonOr.push({ nin: rawNin });
          const driverPersonCandidates = prisma.person.findMany
            ? await prisma.person.findMany({
                where: { OR: driverPersonOr },
                include: { driver: true },
              })
            : [
                await prisma.person.findFirst({
                  where: { OR: driverPersonOr },
                  include: { driver: true },
                }),
              ].filter(Boolean);

          const byPhone = driverPersonCandidates.find((p) => p.phoneNumber === normalizedPhone) || null;
          const byNin = rawNin ? driverPersonCandidates.find((p) => p.nin === rawNin) || null : null;

          if (byPhone && byNin && byPhone.id !== byNin.id) {
            pushResult({
              clientGeneratedId,
              entityType,
              status: 'CONFLICT',
              conflictCode: 'IDENTITY_CONFLICT_PHONE_AND_NIN',
              serverRecordId: byPhone.driver?.id || byNin.driver?.id || byPhone.id,
              message: 'Conflit : ce numéro de téléphone et ce NIM appartiennent à deux dossiers distincts.',
            });
            conflicts++;
            continue;
          }

          const existingPerson = byNin || byPhone || null;

          // Conflict check 1: Driving license belongs to a different person
          if (
            existingLicenseDriver &&
            existingLicenseDriver.person &&
            ((rawNin && existingLicenseDriver.person.nin && existingLicenseDriver.person.nin !== rawNin) ||
              existingLicenseDriver.person.phoneNumber !== normalizedPhone)
          ) {
            pushResult({
              clientGeneratedId,
              entityType,
              status: 'CONFLICT',
              conflictCode: 'LICENSE_BELONGS_TO_OTHER_PERSON',
              serverRecordId: existingLicenseDriver.id,
              message: `Conflit : le permis "${rawLicense}" est déjà attribué à un autre individu.`,
            });
            conflicts++;
            continue;
          }

          // Conflict check 2: Phone number belongs to a different NIN, or NIN has a different phone
          if (
            existingPerson &&
            rawNin &&
            ((existingPerson.nin && existingPerson.nin !== rawNin) ||
              (existingPerson.nin === rawNin && existingPerson.phoneNumber !== normalizedPhone))
          ) {
            pushResult({
              clientGeneratedId,
              entityType,
              status: 'CONFLICT',
              conflictCode: 'PHONE_BELONGS_TO_OTHER_NIN',
              serverRecordId: existingPerson.driver?.id || existingPerson.id,
              message: `Conflit : le numéro de téléphone "${normalizedPhone}" ou le NIM "${rawNin}" appartient déjà à une autre personne.`,
            });
            conflicts++;
            continue;
          }

          // Conflict / Duplicate check 3: Person already has a Driver profile
          if (existingPerson && existingPerson.driver) {
            const serverDriver = existingPerson.driver;
            const hasDifferentLicense = Boolean(
              rawLicense && serverDriver.drivingLicenseNumber && serverDriver.drivingLicenseNumber !== rawLicense
            );
            const hasDifferentPhone = existingPerson.phoneNumber !== normalizedPhone;

            if (hasDifferentLicense || hasDifferentPhone) {
              pushResult({
                clientGeneratedId,
                entityType,
                status: 'CONFLICT',
                conflictCode: 'DRIVER_MODIFIED_ON_OTHER_DEVICE',
                serverRecordId: serverDriver.id,
                message: `Conflit de synchronisation : ce chauffeur (${rawNin ? `NIN ${rawNin}` : normalizedPhone}) existe déjà avec un autre téléphone ou permis.`,
              });
              conflicts++;
              continue;
            }

            if (rawNin && !existingPerson.nin) {
              await prisma.person.update({
                where: { id: existingPerson.id },
                data: { nin: rawNin },
              });
            }

            if (Array.isArray(payload.documents) && payload.documents.length > 0) {
              await storeInlineDocuments(payload.documents, {
                actorUserId: actorUser.id,
                personId: existingPerson.id,
              });
            }
            await recordMutationTx(prisma, {
              clientMutationId: clientGeneratedId,
              entityType: 'DRIVER',
              serverRecordId: serverDriver.id,
              personId: existingPerson.id,
              documentsSynced: true,
            });

            clientToServerIdMap.set(clientGeneratedId, serverDriver.id);
            clientToPersonIdMap.set(clientGeneratedId, existingPerson.id);
            pushResult({
              clientGeneratedId,
              entityType,
              status: 'DUPLICATE',
              serverRecordId: serverDriver.id,
              personId: existingPerson.id,
              message: 'Ce chauffeur existe déjà dans la base centrale.',
            });
            duplicates++;
            continue;
          }

          const resolvedDriverUnionId = await resolveUnionIdFromPayload(payload);

          // Atomic persistence of Person + Driver + ValidationRequest
          const createdDriver = await prisma.$transaction(async (tx) => {
            let person = existingPerson;
            if (person && rawNin && !person.nin) {
              person = await tx.person.update({
                where: { id: person.id },
                data: { nin: rawNin },
              });
            }
            if (!person) {
              person = await tx.person.create({
                data: {
                  firstName: payload.firstName.trim(),
                  lastName: payload.lastName.trim(),
                  nin: rawNin,
                  phoneNumber: normalizedPhone,
                  email: payload.email ? payload.email.trim() : null,
                  dateOfBirth: payload.dateOfBirth ? new Date(payload.dateOfBirth) : null,
                  address: payload.address ? payload.address.trim() : null,
                  communeId: resolvedCommuneId,
                  latitude,
                  longitude,
                  gpsCapturedAt,
                  registeredByUserId: actorUser.id,
                },
              });
            }

            const matchedSector = payload.transportSector
              ? matchTransportSector(payload.transportSector)
              : null;

            const driver = await tx.driver.create({
              data: {
                personId: person.id,
                drivingLicenseNumber: rawLicense,
                licenseCategory,
                transportSector: matchedSector ? matchedSector.code : null,
                licenseExpirationDate,
                status: 'EN_ATTENTE_VALIDATION',
                emergencyContactName,
                emergencyContactPhone: normalizedEmergencyPhone,
                emergencyContactRelation,
                unionId: resolvedDriverUnionId,
              },
            });

            if (tx.validationRequest) {
              const requestNumber = `VAL-${new Date().getFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
              await tx.validationRequest.create({
                data: {
                  requestNumber,
                  entityType: 'DRIVER_ENROLMENT',
                  targetEntityId: driver.id,
                  submitterId: effectiveSubmitterId,
                  currentLevel: 2,
                  currentStatus: 'SOUMIS_NIVEAU2',
                  communeId: resolvedCommuneId,
                  submittedAt: new Date(),
                },
              });
            }

            await recordMutationTx(tx, {
              clientMutationId: clientGeneratedId,
              entityType: 'DRIVER',
              serverRecordId: driver.id,
              personId: person.id,
              documentsSynced: !(Array.isArray(payload.documents) && payload.documents.length > 0),
            });

            return { driver, person };
          }, { maxWait: 10000, timeout: 25000 });

          // Store any inline documents attached to the driver draft
          const documentIds = await storeInlineDocuments(payload.documents, {
            actorUserId: actorUser.id,
            personId: createdDriver.person.id,
          });

          if (Array.isArray(payload.documents) && payload.documents.length > 0 && prisma.offlineSyncMutation) {
            await prisma.offlineSyncMutation.updateMany({
              where: { clientMutationId: clientGeneratedId },
              data: { documentsSynced: true },
            });
          }

          await prisma.auditLog.create({
            data: {
              actorId: actorUser.id,
              action: 'OFFLINE_SYNC_ACCEPTED',
              targetModule: 'SYNC',
              targetRecordId: clientGeneratedId,
              newValues: {
                deviceId,
                entityType: 'DRIVER',
                serverRecordId: createdDriver.driver.id,
                personId: createdDriver.person.id,
                nin: rawNin,
                latitude,
                longitude,
                createdOfflineAt,
              },
            },
          });

          clientToServerIdMap.set(clientGeneratedId, createdDriver.driver.id);
          clientToPersonIdMap.set(clientGeneratedId, createdDriver.person.id);
          pushResult({
            clientGeneratedId,
            entityType: 'DRIVER',
            status: 'SUCCESS',
            serverRecordId: createdDriver.driver.id,
            personId: createdDriver.person.id,
            documentIds,
          });
          accepted++;
          continue;
        }

        // ====================================================================
        // B. PROCESS OWNER
        // ====================================================================
        if (entityType === 'OWNER') {
          const rawNin = (payload.nin || payload.nationalIdNumber || '').trim().toUpperCase() || null;
          const rawPhone = (payload.phoneNumber || '').trim();

          if (!payload.firstName || !payload.lastName || !rawPhone) {
            pushResult({
              clientGeneratedId,
              entityType,
              status: 'ERROR',
              errorCode: 'MISSING_OWNER_FIELDS',
              error: 'Prénom, nom et numéro de téléphone sont obligatoires pour un propriétaire.',
            });
            failed++;
            continue;
          }

          if (!phoneRegex.test(rawPhone.replace(/[\s\-\.\(\)]/g, ''))) {
            pushResult({
              clientGeneratedId,
              entityType,
              status: 'ERROR',
              errorCode: 'INVALID_PHONE_FORMAT',
              error: 'Numéro de téléphone guinéen invalide pour le propriétaire.',
            });
            failed++;
            continue;
          }

          validateInlineDocuments(payload.documents, actorUser.id);

          const normalizedPhone = normalizeGuineanPhone(rawPhone);

          const ownerPersonOr = [{ phoneNumber: normalizedPhone }];
          if (rawNin) ownerPersonOr.push({ nin: rawNin });
          const ownerPersonCandidates = prisma.person.findMany
            ? await prisma.person.findMany({
                where: { OR: ownerPersonOr },
                include: { owner: true },
              })
            : [
                await prisma.person.findFirst({
                  where: { OR: ownerPersonOr },
                  include: { owner: true },
                }),
              ].filter(Boolean);

          const byPhone = ownerPersonCandidates.find((p) => p.phoneNumber === normalizedPhone) || null;
          const byNin = rawNin ? ownerPersonCandidates.find((p) => p.nin === rawNin) || null : null;

          if (byPhone && byNin && byPhone.id !== byNin.id) {
            pushResult({
              clientGeneratedId,
              entityType,
              status: 'CONFLICT',
              conflictCode: 'IDENTITY_CONFLICT_PHONE_AND_NIN',
              serverRecordId: byPhone.owner?.id || byNin.owner?.id || byPhone.id,
              message: 'Conflit : ce numéro de téléphone et ce NIM appartiennent déjà à deux personnes différentes.',
            });
            conflicts++;
            continue;
          }

          const existingPerson = byNin || byPhone || null;

          if (
            existingPerson &&
            rawNin &&
            ((existingPerson.nin && existingPerson.nin !== rawNin) ||
              (existingPerson.nin === rawNin && existingPerson.phoneNumber !== normalizedPhone))
          ) {
            pushResult({
              clientGeneratedId,
              entityType,
              status: 'CONFLICT',
              conflictCode: 'PHONE_BELONGS_TO_OTHER_NIN',
              serverRecordId: existingPerson.owner?.id || existingPerson.id,
              message: `Conflit : le numéro de téléphone "${normalizedPhone}" ou le NIM "${rawNin}" est déjà attribué à une autre personne.`,
            });
            conflicts++;
            continue;
          }

          if (existingPerson && existingPerson.owner) {
            const serverOwner = existingPerson.owner;
            const hasDifferentPhone = existingPerson.phoneNumber !== normalizedPhone;

            if (hasDifferentPhone) {
              pushResult({
                clientGeneratedId,
                entityType,
                status: 'CONFLICT',
                conflictCode: 'OWNER_MODIFIED_ON_OTHER_DEVICE',
                serverRecordId: serverOwner.id,
                message: `Conflit de synchronisation : ce propriétaire (${rawNin ? `NIN ${rawNin}` : normalizedPhone}) existe déjà avec un autre numéro de téléphone.`,
              });
              conflicts++;
              continue;
            }

            // When NIN is absent on both records and only phone matched, verify the owner name is compatible
            // before reusing the existing profile, preventing accidental cross-person linking.
            if (
              !rawNin &&
              !existingPerson.nin &&
              !arePersonNamesCompatible(
                existingPerson.firstName,
                existingPerson.lastName,
                payload.firstName,
                payload.lastName
              )
            ) {
              pushResult({
                clientGeneratedId,
                entityType,
                status: 'CONFLICT',
                conflictCode: 'OWNER_IDENTITY_MISMATCH_ON_PHONE',
                serverRecordId: serverOwner.id,
                message:
                  'Conflit : ce numéro de téléphone appartient déjà à un propriétaire enregistré sous un autre nom. Vérification manuelle requise.',
              });
              conflicts++;
              continue;
            }

            if (rawNin && !existingPerson.nin) {
              await prisma.person.update({
                where: { id: existingPerson.id },
                data: { nin: rawNin },
              });
            }

            if (Array.isArray(payload.documents) && payload.documents.length > 0) {
              await storeInlineDocuments(payload.documents, {
                actorUserId: actorUser.id,
                personId: existingPerson.id,
              });
            }
            await recordMutationTx(prisma, {
              clientMutationId: clientGeneratedId,
              entityType: 'OWNER',
              serverRecordId: serverOwner.id,
              personId: existingPerson.id,
              documentsSynced: true,
            });

            clientToServerIdMap.set(clientGeneratedId, serverOwner.id);
            clientToPersonIdMap.set(clientGeneratedId, existingPerson.id);
            pushResult({
              clientGeneratedId,
              entityType,
              status: 'DUPLICATE',
              serverRecordId: serverOwner.id,
              personId: existingPerson.id,
              message: 'Ce propriétaire existe déjà dans la base centrale et a été réutilisé (données existantes préservées).',
            });
            duplicates++;
            continue;
          }

          const resolvedOwnerUnionId = await resolveUnionIdFromPayload(payload);

          const createdOwner = await prisma.$transaction(async (tx) => {
            let person = existingPerson;
            if (person && rawNin && !person.nin) {
              person = await tx.person.update({
                where: { id: person.id },
                data: { nin: rawNin },
              });
            }
            if (!person) {
              person = await tx.person.create({
                data: {
                  firstName: payload.firstName.trim(),
                  lastName: payload.lastName.trim(),
                  nin: rawNin,
                  phoneNumber: normalizedPhone,
                  email: payload.email ? payload.email.trim() : null,
                  address: payload.address ? payload.address.trim() : null,
                  communeId: resolvedCommuneId,
                  latitude,
                  longitude,
                  gpsCapturedAt,
                  registeredByUserId: actorUser.id,
                },
              });
            }

            const owner = await tx.owner.create({
              data: {
                personId: person.id,
                ownerType: payload.ownerType === 'ENTREPRISE' ? 'ENTREPRISE' : 'INDIVIDU',
                businessName: payload.businessName ? payload.businessName.trim() : null,
                taxNumber: payload.taxNumber ? payload.taxNumber.trim() : null,
                unionId: resolvedOwnerUnionId,
              },
            });

            if (tx.validationRequest) {
              const requestNumber = `VAL-${new Date().getFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
              await tx.validationRequest.create({
                data: {
                  requestNumber,
                  entityType: 'OWNER_ENROLMENT',
                  targetEntityId: owner.id,
                  submitterId: effectiveSubmitterId,
                  currentLevel: 2,
                  currentStatus: 'SOUMIS_NIVEAU2',
                  communeId: resolvedCommuneId,
                  submittedAt: new Date(),
                },
              });
            }

            await recordMutationTx(tx, {
              clientMutationId: clientGeneratedId,
              entityType: 'OWNER',
              serverRecordId: owner.id,
              personId: person.id,
              documentsSynced: !(Array.isArray(payload.documents) && payload.documents.length > 0),
            });

            return { owner, person };
          }, { maxWait: 10000, timeout: 25000 });

          const documentIds = await storeInlineDocuments(payload.documents, {
            actorUserId: actorUser.id,
            personId: createdOwner.person.id,
          });

          if (Array.isArray(payload.documents) && payload.documents.length > 0 && prisma.offlineSyncMutation) {
            await prisma.offlineSyncMutation.updateMany({
              where: { clientMutationId: clientGeneratedId },
              data: { documentsSynced: true },
            });
          }

          await prisma.auditLog.create({
            data: {
              actorId: actorUser.id,
              action: 'OFFLINE_SYNC_ACCEPTED',
              targetModule: 'SYNC',
              targetRecordId: clientGeneratedId,
              newValues: {
                deviceId,
                entityType: 'OWNER',
                serverRecordId: createdOwner.owner.id,
                personId: createdOwner.person.id,
                nin: rawNin,
                latitude,
                longitude,
                createdOfflineAt,
              },
            },
          });

          clientToServerIdMap.set(clientGeneratedId, createdOwner.owner.id);
          clientToPersonIdMap.set(clientGeneratedId, createdOwner.person.id);
          pushResult({
            clientGeneratedId,
            entityType: 'OWNER',
            status: 'SUCCESS',
            serverRecordId: createdOwner.owner.id,
            personId: createdOwner.person.id,
            documentIds,
          });
          accepted++;
          continue;
        }

        // ====================================================================
        // C. PROCESS VEHICLE
        // ====================================================================
        if (entityType === 'VEHICLE') {
          const cleanedPlate = normalizeVehiclePlate(payload.plateNumber);
          const cleanedCard =
            (payload.registrationCardNumber || payload.carteGriseNumber || '').trim().toUpperCase() || null;
          const cleanedVin = (payload.chassisVin || payload.chassisNumber || '').trim().toUpperCase();
          const cleanedAtr = payload.atrNumber && payload.atrNumber.trim() ? payload.atrNumber.trim().toUpperCase() : null;
          const cleanedInspCert =
            payload.inspectionCertificateNumber && String(payload.inspectionCertificateNumber).trim()
              ? String(payload.inspectionCertificateNumber).trim().toUpperCase()
              : null;

          if (!cleanedPlate || !cleanedVin || !payload.vehicleType || !payload.make || !payload.model) {
            pushResult({
              clientGeneratedId,
              entityType,
              status: 'ERROR',
              errorCode: 'MISSING_VEHICLE_FIELDS',
              error: 'Plaque, châssis (VIN), type, marque et modèle sont obligatoires.',
            });
            failed++;
            continue;
          }

          if (!VIN_REGEX.test(cleanedVin)) {
            pushResult({
              clientGeneratedId,
              entityType,
              status: 'ERROR',
              errorCode: 'INVALID_VIN_FORMAT',
              error:
                'Le numéro de châssis (VIN) doit contenir exactement 17 caractères alphanumériques majuscules sans espaces ni lettres I, O ou Q.',
            });
            failed++;
            continue;
          }

          validateInlineDocuments(payload.documents, actorUser.id);

          // Resolve ownerId (direct UUID, batch clientGeneratedId, OfflineSyncMutation, prior AuditLog, or ownerNin / ownerPhone)
          let resolvedOwnerId = payload.ownerId || null;
          if (!resolvedOwnerId && payload.ownerClientGeneratedId) {
            resolvedOwnerId = clientToServerIdMap.get(payload.ownerClientGeneratedId) || null;
            if (!resolvedOwnerId && prisma.offlineSyncMutation) {
              const ownerMut = await prisma.offlineSyncMutation.findUnique({
                where: { clientMutationId: payload.ownerClientGeneratedId },
              });
              resolvedOwnerId = ownerMut?.serverRecordId || null;
            }
            if (!resolvedOwnerId) {
              const ownerAudit = await prisma.auditLog.findFirst({
                where: {
                  action: 'OFFLINE_SYNC_ACCEPTED',
                  targetRecordId: payload.ownerClientGeneratedId,
                },
              });
              resolvedOwnerId = ownerAudit?.newValues?.serverRecordId || null;
            }
          }
          if (!resolvedOwnerId && (payload.ownerNin || payload.ownerPhone)) {
            const ownerPerson = await prisma.person.findFirst({
              where: {
                OR: [
                  ...(payload.ownerNin ? [{ nin: payload.ownerNin.trim().toUpperCase() }] : []),
                  ...(payload.ownerPhone ? [{ phoneNumber: normalizeGuineanPhone(payload.ownerPhone) }] : []),
                ],
              },
              include: { owner: true },
            });
            resolvedOwnerId = ownerPerson?.owner?.id || null;
          }

          if (!resolvedOwnerId) {
            pushResult({
              clientGeneratedId,
              entityType,
              status: 'ERROR',
              errorCode: 'OWNER_NOT_FOUND',
              error: 'Propriétaire introuvable pour ce véhicule (ownerId ou ownerNin requis).',
            });
            failed++;
            continue;
          }

          // Verify resolvedOwnerId actually exists & is not archived before opening transaction
          if (prisma.owner?.findUnique) {
            const targetOwner = await prisma.owner.findUnique({
              where: { id: resolvedOwnerId },
              select: { id: true, isArchived: true },
            });
            if (!targetOwner) {
              pushResult({
                clientGeneratedId,
                entityType,
                status: 'ERROR',
                errorCode: 'OWNER_NOT_FOUND',
                error: 'Le propriétaire sélectionné n existe plus sur le serveur.',
              });
              failed++;
              continue;
            }
            if (targetOwner.isArchived) {
              pushResult({
                clientGeneratedId,
                entityType,
                status: 'ERROR',
                errorCode: 'RECORD_ARCHIVED',
                error: 'Impossible d enregistrer ce véhicule : le propriétaire associé est archivé.',
              });
              failed++;
              continue;
            }
          }

          // Check existing vehicle by plate, VIN, carte grise, or ATR (with variant normalization)
          const plateVariants = buildIdentifierVariants(cleanedPlate);
          const cardVariants = cleanedCard ? buildIdentifierVariants(cleanedCard) : [];
          const atrVariants = cleanedAtr ? buildIdentifierVariants(cleanedAtr) : [];
          const vehicleOr = [
            ...(plateVariants.length > 1 ? [{ plateNumber: { in: plateVariants } }] : [{ plateNumber: cleanedPlate }]),
            { chassisVin: cleanedVin },
          ];
          if (cardVariants.length > 1) {
            vehicleOr.push({ registrationCardNumber: { in: cardVariants } });
          } else if (cleanedCard) {
            vehicleOr.push({ registrationCardNumber: cleanedCard });
          }
          if (atrVariants.length > 1) {
            vehicleOr.push({ atrNumber: { in: atrVariants } });
          } else if (cleanedAtr) {
            vehicleOr.push({ atrNumber: cleanedAtr });
          }
          const existingVehicle = await prisma.vehicle.findFirst({
            where: {
              OR: vehicleOr,
            },
          });

          if (existingVehicle) {
            const isDifferentOwner = existingVehicle.ownerId !== resolvedOwnerId;
            const plateMatches = plateVariants.includes(String(existingVehicle.plateNumber || '').toUpperCase());
            const vinMatches = existingVehicle.chassisVin === cleanedVin;
            const cardMatches = Boolean(
              cleanedCard && cardVariants.includes(String(existingVehicle.registrationCardNumber || '').toUpperCase())
            );
            const atrMatches = Boolean(
              cleanedAtr && atrVariants.includes(String(existingVehicle.atrNumber || '').toUpperCase())
            );
            const isDifferentIdentifiers =
              !plateMatches || !vinMatches || (cleanedCard && !cardMatches) || (cleanedAtr && !atrMatches);

            if (isDifferentOwner || isDifferentIdentifiers || existingVehicle.isArchived) {
              let conflictCode = 'VEHICLE_IDENTIFIER_CONFLICT';
              let conflictMessage = `Conflit : un véhicule avec la plaque "${cleanedPlate}"${cleanedCard ? `, la carte grise "${cleanedCard}"` : ''} ou le châssis "${cleanedVin}" existe déjà${isDifferentOwner ? ' pour un autre propriétaire' : ' avec des informations différentes'}.`;
              if (plateMatches) {
                conflictCode = 'PLATE_ALREADY_REGISTERED';
                conflictMessage = `Ce numéro d'immatriculation (${cleanedPlate}) est déjà attribué à un autre véhicule.`;
              } else if (vinMatches) {
                conflictCode = 'VIN_ALREADY_REGISTERED';
                conflictMessage = `Ce numéro de châssis (VIN : ${cleanedVin}) est déjà attribué à un autre véhicule.`;
              } else if (cardMatches) {
                conflictCode = 'REGISTRATION_CARD_ALREADY_REGISTERED';
                conflictMessage = `Ce numéro de carte grise (${cleanedCard}) est déjà attribué à un autre véhicule.`;
              } else if (atrMatches) {
                conflictCode = 'VEHICLE_ATR_ALREADY_EXISTS';
                conflictMessage = `Ce numéro ATR (${cleanedAtr}) est déjà attribué à un autre véhicule.`;
              }

              pushResult({
                clientGeneratedId,
                entityType,
                status: 'CONFLICT',
                conflictCode,
                serverRecordId: existingVehicle.id,
                message: conflictMessage,
              });
              conflicts++;
              continue;
            }

            if (Array.isArray(payload.documents) && payload.documents.length > 0) {
              await storeInlineDocuments(payload.documents, {
                actorUserId: actorUser.id,
                vehicleId: existingVehicle.id,
              });
            }
            await recordMutationTx(prisma, {
              clientMutationId: clientGeneratedId,
              entityType: 'VEHICLE',
              serverRecordId: existingVehicle.id,
              documentsSynced: true,
            });

            clientToServerIdMap.set(clientGeneratedId, existingVehicle.id);
            pushResult({
              clientGeneratedId,
              entityType,
              status: 'DUPLICATE',
              serverRecordId: existingVehicle.id,
              message: 'Ce véhicule est déjà enregistré dans la base centrale.',
            });
            duplicates++;
            continue;
          }

          if (cleanedInspCert && prisma.vehicleInspection?.findUnique) {
            const existingInspection = await prisma.vehicleInspection.findUnique({
              where: { certificateNumber: cleanedInspCert },
            });
            if (existingInspection) {
              pushResult({
                clientGeneratedId,
                entityType,
                status: 'CONFLICT',
                conflictCode: 'VEHICLE_INSPECTION_ALREADY_EXISTS',
                serverRecordId: existingInspection.vehicleId || existingInspection.id,
                message: `Le certificat de visite technique (${cleanedInspCert}) est déjà enregistré pour un autre véhicule.`,
              });
              conflicts++;
              continue;
            }
          }

          // Resolve optional assigned driverId (from payload, current batch, OfflineSyncMutation, or prior AuditLog)
          let resolvedDriverId = payload.driverId || null;
          if (!resolvedDriverId && payload.driverClientGeneratedId) {
            resolvedDriverId = clientToServerIdMap.get(payload.driverClientGeneratedId) || null;
            if (!resolvedDriverId && prisma.offlineSyncMutation) {
              const drvMut = await prisma.offlineSyncMutation.findUnique({
                where: { clientMutationId: payload.driverClientGeneratedId },
              });
              resolvedDriverId = drvMut?.serverRecordId || null;
            }
            if (!resolvedDriverId) {
              const driverAudit = await prisma.auditLog.findFirst({
                where: {
                  action: 'OFFLINE_SYNC_ACCEPTED',
                  targetRecordId: payload.driverClientGeneratedId,
                },
              });
              resolvedDriverId = driverAudit?.newValues?.serverRecordId || null;
            }
          }

          // Licence AOTUC is strictly system-generated upon validation approval (never manually entered)
          const cleanedAotucLicense = null;

          const createdVehicle = await prisma.$transaction(async (tx) => {
            const vehicle = await tx.vehicle.create({
              data: {
                ownerId: resolvedOwnerId,
                plateNumber: cleanedPlate,
                registrationCardNumber: cleanedCard,
                chassisVin: cleanedVin,
                atrNumber: cleanedAtr,
                aotucLicenseNumber: cleanedAotucLicense,
                vehicleType: payload.vehicleType,
                make: payload.make.trim(),
                model: payload.model.trim(),
                year: payload.year ? Number(payload.year) : null,
                seatingCapacity: payload.seatingCapacity ? Number(payload.seatingCapacity) : null,
                status: 'EN_ATTENTE_VALIDATION',
                latitude,
                longitude,
                gpsCapturedAt,
                registeredByUserId: actorUser.id,
              },
            });

            if (resolvedDriverId && tx.vehicleAssignment) {
              await tx.vehicleAssignment.create({
                data: {
                  vehicleId: vehicle.id,
                  driverId: resolvedDriverId,
                  transportLineId: payload.transportLineId || null,
                  assignedBy: actorUser.id,
                  isActive: true,
                },
              });
            }

            if (cleanedInspCert && tx.vehicleInspection) {
              await tx.vehicleInspection.create({
                data: {
                  vehicleId: vehicle.id,
                  certificateNumber: cleanedInspCert,
                  inspectionCenter: (payload.inspectionCenter || 'Centre Technique Conakry').trim(),
                  inspectionDate: new Date(),
                  expirationDate: payload.inspectionExpirationDate
                    ? new Date(payload.inspectionExpirationDate)
                    : new Date(Date.now() + 365 * 24 * 3600 * 1000),
                  isConform: true,
                },
              });
            }

            if (tx.validationRequest) {
              const requestNumber = `VAL-${new Date().getFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
              await tx.validationRequest.create({
                data: {
                  requestNumber,
                  entityType: 'VEHICLE_ENROLMENT',
                  targetEntityId: vehicle.id,
                  submitterId: effectiveSubmitterId,
                  currentLevel: 2,
                  currentStatus: 'SOUMIS_NIVEAU2',
                  communeId: resolvedCommuneId,
                  submittedAt: new Date(),
                },
              });
            }

            await recordMutationTx(tx, {
              clientMutationId: clientGeneratedId,
              entityType: 'VEHICLE',
              serverRecordId: vehicle.id,
              documentsSynced: !(Array.isArray(payload.documents) && payload.documents.length > 0),
            });

            return vehicle;
          }, { maxWait: 10000, timeout: 25000 });

          const documentIds = await storeInlineDocuments(payload.documents, {
            actorUserId: actorUser.id,
            vehicleId: createdVehicle.id,
          });

          if (Array.isArray(payload.documents) && payload.documents.length > 0 && prisma.offlineSyncMutation) {
            await prisma.offlineSyncMutation.updateMany({
              where: { clientMutationId: clientGeneratedId },
              data: { documentsSynced: true },
            });
          }

          await prisma.auditLog.create({
            data: {
              actorId: actorUser.id,
              action: 'OFFLINE_SYNC_ACCEPTED',
              targetModule: 'SYNC',
              targetRecordId: clientGeneratedId,
              newValues: {
                deviceId,
                entityType: 'VEHICLE',
                serverRecordId: createdVehicle.id,
                plateNumber: cleanedPlate,
                chassisVin: cleanedVin,
                latitude,
                longitude,
                createdOfflineAt,
              },
            },
          });

          clientToServerIdMap.set(clientGeneratedId, createdVehicle.id);
          pushResult({
            clientGeneratedId,
            entityType: 'VEHICLE',
            status: 'SUCCESS',
            serverRecordId: createdVehicle.id,
            documentIds,
          });
          accepted++;
          continue;
        }

        // ====================================================================
        // D. PROCESS STANDALONE DOCUMENT
        // ====================================================================
        if (entityType === 'DOCUMENT') {
          if (!payload.base64Data || !payload.category) {
            pushResult({
              clientGeneratedId,
              entityType,
              status: 'ERROR',
              errorCode: 'MISSING_DOCUMENT_FIELDS',
              error: 'Le contenu binaire (base64Data) et la catégorie (category) sont obligatoires.',
            });
            failed++;
            continue;
          }

          // Resolve personId or vehicleId from clientGeneratedIds if linked to offline entities
          let resolvedPersonId = payload.personId || null;
          const personClientRef =
            payload.personClientGeneratedId ||
            payload.driverClientGeneratedId ||
            payload.ownerClientGeneratedId ||
            null;

          if (!resolvedPersonId && personClientRef) {
            resolvedPersonId = clientToPersonIdMap.get(personClientRef) || null;
            if (!resolvedPersonId) {
              const personAudit = await prisma.auditLog.findFirst({
                where: {
                  action: 'OFFLINE_SYNC_ACCEPTED',
                  targetRecordId: personClientRef,
                },
              });
              resolvedPersonId = personAudit?.newValues?.personId || null;
            }
          }

          let resolvedVehicleId = payload.vehicleId || null;
          if (!resolvedVehicleId && payload.vehicleClientGeneratedId) {
            resolvedVehicleId = clientToServerIdMap.get(payload.vehicleClientGeneratedId) || null;
            if (!resolvedVehicleId) {
              const vehicleAudit = await prisma.auditLog.findFirst({
                where: {
                  action: 'OFFLINE_SYNC_ACCEPTED',
                  targetRecordId: payload.vehicleClientGeneratedId,
                },
              });
              resolvedVehicleId = vehicleAudit?.newValues?.serverRecordId || null;
            }
          }

          let resolvedUnionId = payload.unionId || null;
          if (!resolvedUnionId && payload.unionClientGeneratedId) {
            resolvedUnionId = clientToServerIdMap.get(payload.unionClientGeneratedId) || null;
            if (!resolvedUnionId) {
              const unionAudit = await prisma.auditLog.findFirst({
                where: {
                  action: 'OFFLINE_SYNC_ACCEPTED',
                  targetRecordId: payload.unionClientGeneratedId,
                },
              });
              resolvedUnionId = unionAudit?.newValues?.serverRecordId || null;
            }
          }

          const parsedDoc = DocumentStorageService.parseInlineBase64Payload(payload.base64Data, {
            declaredMime: payload.mimeType || null,
            originalName: payload.originalName || null,
            fallbackName: `${String(payload.category).trim().toLowerCase()}.jpg`,
          });

          const savedDoc = await DocumentStorageService.storeFile({
            fileBuffer: parsedDoc.fileBuffer,
            originalName: parsedDoc.originalName,
            declaredMime: parsedDoc.declaredMime,
            category: payload.category,
            status: normalizeDocumentStatus(payload.status, 'VALIDE'),
            statusNote: payload.statusNote !== undefined ? payload.statusNote : null,
            uploadedByUserId: actorUser.id,
            personId: resolvedPersonId,
            vehicleId: resolvedVehicleId,
            unionId: resolvedUnionId,
            expectedSha256: payload.fileHashSha256 || null,
          });

          await recordMutationTx(prisma, {
            clientMutationId: clientGeneratedId,
            entityType: 'DOCUMENT',
            serverRecordId: savedDoc.id,
            personId: resolvedPersonId,
            documentsSynced: true,
          });

          await prisma.auditLog.create({
            data: {
              actorId: actorUser.id,
              action: 'OFFLINE_SYNC_ACCEPTED',
              targetModule: 'SYNC',
              targetRecordId: clientGeneratedId,
              newValues: {
                deviceId,
                entityType: 'DOCUMENT',
                serverRecordId: savedDoc.id,
                personId: resolvedPersonId,
                vehicleId: resolvedVehicleId,
                unionId: resolvedUnionId,
                category: payload.category,
                createdOfflineAt,
              },
            },
          });

          clientToServerIdMap.set(clientGeneratedId, savedDoc.id);
          pushResult({
            clientGeneratedId,
            entityType: 'DOCUMENT',
            status: 'SUCCESS',
            serverRecordId: savedDoc.id,
            personId: resolvedPersonId,
            vehicleId: resolvedVehicleId,
            unionId: resolvedUnionId,
          });
          accepted++;
          continue;
        }

        // =====================================================================
        // ENTITY: FIELD_INSPECTION (Stage 5 / Stage 8)
        // =====================================================================
        if (entityType === 'FIELD_INSPECTION') {
          // Resolve assignmentId if mapped from client generated id
          let targetAssignmentId = payload.assignmentId || payload.missionId;
          if (targetAssignmentId && clientToServerIdMap.has(targetAssignmentId)) {
            targetAssignmentId = clientToServerIdMap.get(targetAssignmentId);
          }

          const inspectionData = createInspectionSchema.parse({
            ...payload,
            assignmentId: targetAssignmentId,
          });

          const inspection = await InspectionsService.createInspection(actorUser, inspectionData);

          await recordMutationTx(prisma, {
            clientMutationId: clientGeneratedId,
            entityType: 'FIELD_INSPECTION',
            serverRecordId: inspection.id,
            documentsSynced: true,
          });

          await prisma.auditLog.create({
            data: {
              actor: { connect: { id: actorUser.id } },
              action: 'OFFLINE_SYNC_ACCEPTED',
              targetModule: 'FIELD_INSPECTION',
              targetRecordId: clientGeneratedId,
              newValues: {
                deviceId,
                entityType: 'FIELD_INSPECTION',
                serverRecordId: inspection.id,
                reference: inspection.reference,
                outcome: inspection.outcome,
                photosCount: Array.isArray(inspection.documents) ? inspection.documents.length : 0,
                createdOfflineAt,
              },
            },
          });

          clientToServerIdMap.set(clientGeneratedId, inspection.id);
          pushResult({
            clientGeneratedId,
            entityType: 'FIELD_INSPECTION',
            status: 'SUCCESS',
            serverRecordId: inspection.id,
            reference: inspection.reference,
            outcome: inspection.outcome,
            message: 'Inspection terrain synchronisée avec succès.',
          });
          accepted++;
          continue;
        }

        // =====================================================================
        // ENTITY: MISSION_REPORT (Stage 6 / Stage 8)
        // =====================================================================
        if (entityType === 'MISSION_REPORT') {
          let targetAssignmentId = payload.assignmentId || payload.missionId;
          if (targetAssignmentId && clientToServerIdMap.has(targetAssignmentId)) {
            targetAssignmentId = clientToServerIdMap.get(targetAssignmentId);
          }

          const actionType = String(payload.actionType || 'SUBMIT').toUpperCase();
          let report = null;

          if (actionType === 'CONTRIBUTE') {
            const contribData = contributeReportSchema.parse(payload);
            let targetReportId = payload.reportId || null;
            if (!targetReportId && targetAssignmentId) {
              const existingRep = await prisma.missionReport.findUnique({
                where: { assignmentId: targetAssignmentId },
              });
              if (existingRep) {
                targetReportId = existingRep.id;
              } else {
                const draft = await MissionReportsService.saveOrSubmitReport(
                  actorUser,
                  { assignmentId: targetAssignmentId, summary: 'Rapport collaboratif de mission terrain' },
                  false
                );
                targetReportId = draft.id;
              }
            }
            const contribRes = await MissionReportsService.contributeObservation(
              actorUser,
              targetReportId,
              contribData
            );
            report = contribRes.report;
          } else {
            const isSubmit = actionType !== 'DRAFT';
            const reportData = submitReportSchema.parse({
              ...payload,
              assignmentId: targetAssignmentId,
            });
            report = await MissionReportsService.saveOrSubmitReport(actorUser, reportData, isSubmit);
          }

          await recordMutationTx(prisma, {
            clientMutationId: clientGeneratedId,
            entityType: 'MISSION_REPORT',
            serverRecordId: report.id,
            documentsSynced: true,
          });

          await prisma.auditLog.create({
            data: {
              actor: { connect: { id: actorUser.id } },
              action: 'OFFLINE_SYNC_ACCEPTED',
              targetModule: 'MISSION_REPORT',
              targetRecordId: clientGeneratedId,
              newValues: {
                deviceId,
                entityType: 'MISSION_REPORT',
                actionType,
                serverRecordId: report.id,
                reference: report.reference,
                version: report.currentVersion,
                createdOfflineAt,
              },
            },
          });

          clientToServerIdMap.set(clientGeneratedId, report.id);
          pushResult({
            clientGeneratedId,
            entityType: 'MISSION_REPORT',
            status: 'SUCCESS',
            serverRecordId: report.id,
            reference: report.reference,
            version: report.currentVersion,
            message: 'Rapport de mission synchronisé avec succès.',
          });
          accepted++;
          continue;
        }

        // Unknown entityType: NEVER return fake ACCEPTED
        pushResult({
          clientGeneratedId,
          entityType,
          status: 'ERROR',
          errorCode: 'UNSUPPORTED_ENTITY_TYPE',
          error: `Type d'entité non pris en charge: ${entityType}`,
        });
        failed++;
      } catch (err) {
        if (err?.code === 'P2002') {
          try {
            const racedMutation = await prisma.offlineSyncMutation.findUnique({
              where: { clientMutationId: clientGeneratedId },
            });
            if (racedMutation && racedMutation.entityType === entityType) {
              clientToServerIdMap.set(clientGeneratedId, racedMutation.serverRecordId);
              pushResult({
                clientGeneratedId,
                entityType,
                status: 'ALREADY_SYNCED',
                serverRecordId: racedMutation.serverRecordId,
                message: 'Enregistrement déjà synchronisé (concurrence idempotente).',
              });
              duplicates++;
              continue;
            }
          } catch (_) {
            // Fall through to standard item failure
          }
        }

        logger.warn('Failed to process offline sync item', {
          clientGeneratedId,
          entityType,
          error: err.message,
        });

        pushResult({
          clientGeneratedId,
          entityType,
          status: 'ERROR',
          errorCode: err.code || 'SYNC_ITEM_FAILED',
          error: err.message,
        });
        failed++;
      }
    }

      try {
        if (prisma.syncAttemptLog) {
          const triggeredRole = Array.isArray(actorUser?.roles)
            ? actorUser.roles.join(',')
            : actorUser?.role || 'AGENT_TERRAIN';
          let validCommandId = null;
          if (remoteCommandId && prisma.remoteSyncCommand) {
            const cmdRow = await prisma.remoteSyncCommand.findUnique({
              where: { id: remoteCommandId },
              select: { id: true },
            }).catch(() => null);
            validCommandId = cmdRow?.id || null;
          }

          for (const { item, originalIndex } of indexedItems) {
            const resObj = resultsByIndex[originalIndex];
            if (!resObj) continue;
            const statusUpper = String(resObj.status || '').toUpperCase();
            const outcome =
              statusUpper === 'SUCCESS'
                ? 'SUCCESS'
                : statusUpper === 'ALREADY_SYNCED'
                ? 'ALREADY_SYNCED'
                : statusUpper === 'DUPLICATE'
                ? 'DUPLICATE'
                : statusUpper === 'CONFLICT'
                ? 'CONFLICT'
                : 'ERROR';
            const rawOriginalAgent = item?.payload?.agentUserId || item?.agentUserId || actorUser.id;
            await prisma.syncAttemptLog
              .create({
                data: {
                  commandId: validCommandId,
                  deviceId,
                  agentUserId: String(rawOriginalAgent),
                  triggeredByUserId: String(actorUser.id),
                  triggeredByRole: triggeredRole,
                  triggerType: String(triggerType || 'MANUAL'),
                  clientMutationId: item.clientGeneratedId,
                  entityType: item.entityType,
                  outcome,
                  errorCode: resObj.errorCode || null,
                  errorMessage: resObj.error || (outcome === 'CONFLICT' || outcome === 'ERROR' ? resObj.message || null : null),
                  conflictCode: resObj.conflictCode || null,
                  serverRecordId: resObj.serverRecordId || resObj.personId || null,
                  sourceKind: 'SERVER_RECEIVED',
                },
              })
              .catch((logErr) => logger.debug('syncAttemptLog create skipped', { error: logErr.message }));

            // Immediately reconcile declared snapshots so confirmed items never remain PENDING
            if (prisma.deviceSyncQueueSnapshot) {
              const now = new Date();
              if (
                (outcome === 'SUCCESS' || outcome === 'ALREADY_SYNCED' || outcome === 'DUPLICATE') &&
                !resObj.documentsPending
              ) {
                await prisma.deviceSyncQueueSnapshot
                  .updateMany({
                    where: {
                      deviceId,
                      clientMutationId: item.clientGeneratedId,
                      agentUserId: String(rawOriginalAgent),
                    },
                    data: {
                      localStatus: 'SYNCED',
                      queueSourceKind: 'SERVER_CONFIRMED',
                      serverRecordId: resObj.serverRecordId || resObj.personId || null,
                      errorCode: null,
                      errorMessage: null,
                      conflictCode: null,
                      lastAttemptAt: now,
                      reconciledAt: now,
                    },
                  })
                  .catch(() => {});
              } else if (outcome === 'CONFLICT') {
                await prisma.deviceSyncQueueSnapshot
                  .updateMany({
                    where: {
                      deviceId,
                      clientMutationId: item.clientGeneratedId,
                      agentUserId: String(rawOriginalAgent),
                    },
                    data: {
                      localStatus: 'CONFLICT',
                      conflictCode: resObj.conflictCode || 'SYNC_CONFLICT',
                      errorMessage: resObj.message || null,
                      serverRecordId: resObj.serverRecordId || null,
                      lastAttemptAt: now,
                    },
                  })
                  .catch(() => {});
              } else {
                await prisma.deviceSyncQueueSnapshot
                  .updateMany({
                    where: {
                      deviceId,
                      clientMutationId: item.clientGeneratedId,
                      agentUserId: String(rawOriginalAgent),
                    },
                    data: {
                      localStatus: 'FAILED',
                      errorCode: resObj.errorCode || 'SYNC_ERROR',
                      errorMessage: resObj.error || resObj.message || null,
                      lastAttemptAt: now,
                      retryCount: { increment: 1 },
                    },
                  })
                  .catch(() => {});
              }
            }
          }

          await recomputeDeviceQueueCounters(deviceId);
          SocketService.emitItSyncEvent('sync:attempt_recorded', {
            deviceId,
            agentUserId: actorUser.id,
            remoteCommandId: validCommandId,
            accepted,
            duplicates,
            conflicts,
            failed,
            timestamp: new Date().toISOString(),
          });
        }
      } catch (telemetryErr) {
        logger.debug('Push telemetry reconciliation skipped', { error: telemetryErr.message });
      }

    return {
      deviceId,
      totalItems: items.length,
      accepted,
      duplicates,
      conflicts,
      failed,
      results: resultsByIndex,
      syncedAt: new Date().toISOString(),
    };
  }

  /**
   * Registers an authenticated device heartbeat, reconciles its safe queue snapshot against
   * server-confirmed OfflineSyncMutation rows, expires overdue commands, and returns pending
   * RemoteSyncCommand items authorized for this device & agent.
   */
  static async recordDeviceHeartbeat(data, actorUser, opts = {}) {
    const deviceId = await assertAuthenticatedDeviceSession(actorUser, data.deviceId, {
      requireBoundSession: true,
    });
    const now = new Date();
    const restrictedMaintenance = Boolean(opts.restrictedMaintenance);

    // Expire overdue commands automatically
    if (prisma.remoteSyncCommand) {
      await prisma.remoteSyncCommand.updateMany({
        where: {
          deviceId,
          status: { in: ['QUEUED_OFFLINE', 'DISPATCHED'] },
          expiresAt: { lte: now },
        },
        data: { status: 'EXPIRED' },
      });
    }

    const fullName =
      actorUser.firstName || actorUser.lastName
        ? `${actorUser.firstName || ''} ${actorUser.lastName || ''}`.trim()
        : actorUser.email || actorUser.phoneNumber || actorUser.id;

    const socketConnected = SocketService.isDeviceSocketConnected(deviceId);

    const deviceRecord = await prisma.syncDevice.upsert({
      where: { deviceId },
      update: {
        platform: data.platform || 'MOBILE_FLUTTER',
        ...(data.appVersion ? { appVersion: data.appVersion } : {}),
        ...(data.deviceModel ? { deviceModel: data.deviceModel } : {}),
        lastAgentUserId: actorUser.id,
        lastAgentName: fullName,
        ...(data.communeId ? { communeId: data.communeId } : {}),
        isOnline: true,
        socketConnected,
        lastSeenAt: now,
        syncInProgress: Boolean(data.syncInProgress),
        ...(data.lastSyncAt && !Number.isNaN(Date.parse(data.lastSyncAt))
          ? { lastSyncAt: new Date(data.lastSyncAt) }
          : {}),
      },
      create: {
        deviceId,
        platform: data.platform || 'MOBILE_FLUTTER',
        appVersion: data.appVersion || null,
        deviceModel: data.deviceModel || null,
        lastAgentUserId: actorUser.id,
        lastAgentName: fullName,
        communeId: data.communeId || actorUser.communeId || null,
        isActive: true,
        isRevoked: false,
        isOnline: true,
        socketConnected,
        lastSeenAt: now,
        syncInProgress: Boolean(data.syncInProgress),
        ...(data.lastSyncAt && !Number.isNaN(Date.parse(data.lastSyncAt))
          ? { lastSyncAt: new Date(data.lastSyncAt) }
          : {}),
      },
    });

    const reportedIds = data.items.map((it) => it.clientGeneratedId);
    const reconciledClientIds = [];

    // Reconcile reported items against server-confirmed OfflineSyncMutation records
    const confirmedMap = new Map();
    if (prisma.offlineSyncMutation) {
      const existingSnapshots = await prisma.deviceSyncQueueSnapshot.findMany({
        where: {
          deviceId,
          agentUserId: actorUser.id,
          localStatus: { in: ['PENDING', 'SYNCING', 'FAILED', 'CONFLICT'] },
        },
        select: { clientMutationId: true },
      });
      const candidateIds = Array.from(
        new Set([...reportedIds, ...existingSnapshots.map((s) => s.clientMutationId)])
      );
      if (candidateIds.length > 0) {
        const muts = await prisma.offlineSyncMutation.findMany({
          where: {
            clientMutationId: { in: candidateIds },
            status: 'SUCCEEDED',
          },
        });
        for (const m of muts) {
          confirmedMap.set(m.clientMutationId, m);
        }
      }
    }

    // Mark previously declared (but no longer reported) non-confirmed items for this agent as STALE/SYNCED
    await prisma.deviceSyncQueueSnapshot.updateMany({
      where: {
        deviceId,
        agentUserId: actorUser.id,
        clientMutationId: { notIn: reportedIds.length > 0 ? reportedIds : ['__none__'] },
        localStatus: { in: ['PENDING', 'SYNCING', 'FAILED', 'CONFLICT'] },
      },
      data: {
        localStatus: 'STALE',
        reconciledAt: now,
      },
    });

    for (const item of data.items) {
      const confirmed = confirmedMap.get(item.clientGeneratedId);
      const isAlreadyConfirmedOnServer = Boolean(confirmed && confirmed.documentsSynced !== false);
      if (isAlreadyConfirmedOnServer && item.localStatus !== 'SYNCED') {
        reconciledClientIds.push(item.clientGeneratedId);
      }

      const effectiveStatus = isAlreadyConfirmedOnServer ? 'SYNCED' : item.localStatus;
      const effectiveSource = isAlreadyConfirmedOnServer ? 'SERVER_CONFIRMED' : 'DEVICE_DECLARED';
      const effectiveServerId =
        confirmed?.serverRecordId || confirmed?.personId || item.serverRecordId || null;

      await prisma.deviceSyncQueueSnapshot.upsert({
        where: {
          deviceId_agentUserId_clientMutationId: {
            deviceId,
            agentUserId: actorUser.id,
            clientMutationId: item.clientGeneratedId,
          },
        },
        update: {
          entityType: item.entityType,
          localStatus: effectiveStatus,
          queueSourceKind: effectiveSource,
          displayLabel: item.displayLabel,
          communeName: item.communeName || null,
          parentClientMutationId: item.parentClientMutationId || null,
          documentsCount: item.documentsCount || 0,
          hasPhotos: Boolean(item.hasPhotos),
          retryCount: item.retryCount || 0,
          errorCode: isAlreadyConfirmedOnServer ? null : item.errorCode || null,
          errorMessage: isAlreadyConfirmedOnServer ? null : item.errorMessage || null,
          conflictCode: isAlreadyConfirmedOnServer ? null : item.conflictCode || null,
          serverRecordId: effectiveServerId,
          createdOfflineAt: new Date(item.createdOfflineAt),
          lastAttemptAt:
            item.lastAttemptAt && !Number.isNaN(Date.parse(item.lastAttemptAt))
              ? new Date(item.lastAttemptAt)
              : null,
          nextRetryAt:
            item.nextRetryAt && !Number.isNaN(Date.parse(item.nextRetryAt))
              ? new Date(item.nextRetryAt)
              : null,
          reportedAt: now,
          ...(isAlreadyConfirmedOnServer ? { reconciledAt: now } : {}),
        },
        create: {
          deviceId,
          agentUserId: actorUser.id,
          clientMutationId: item.clientGeneratedId,
          entityType: item.entityType,
          localStatus: effectiveStatus,
          queueSourceKind: effectiveSource,
          displayLabel: item.displayLabel,
          communeName: item.communeName || null,
          parentClientMutationId: item.parentClientMutationId || null,
          documentsCount: item.documentsCount || 0,
          hasPhotos: Boolean(item.hasPhotos),
          retryCount: item.retryCount || 0,
          errorCode: isAlreadyConfirmedOnServer ? null : item.errorCode || null,
          errorMessage: isAlreadyConfirmedOnServer ? null : item.errorMessage || null,
          conflictCode: isAlreadyConfirmedOnServer ? null : item.conflictCode || null,
          serverRecordId: effectiveServerId,
          createdOfflineAt: new Date(item.createdOfflineAt),
          lastAttemptAt:
            item.lastAttemptAt && !Number.isNaN(Date.parse(item.lastAttemptAt))
              ? new Date(item.lastAttemptAt)
              : null,
          nextRetryAt:
            item.nextRetryAt && !Number.isNaN(Date.parse(item.nextRetryAt))
              ? new Date(item.nextRetryAt)
              : null,
          reportedAt: now,
          ...(isAlreadyConfirmedOnServer ? { reconciledAt: now } : {}),
        },
      });
    }

    // Also reconcile any stale snapshot row whose clientMutationId matches OfflineSyncMutation
    if (confirmedMap.size > 0) {
      for (const [cid, mut] of confirmedMap.entries()) {
        await prisma.deviceSyncQueueSnapshot.updateMany({
          where: {
            deviceId,
            agentUserId: actorUser.id,
            clientMutationId: cid,
            localStatus: { not: 'SYNCED' },
          },
          data: {
            localStatus: 'SYNCED',
            queueSourceKind: 'SERVER_CONFIRMED',
            serverRecordId: mut.serverRecordId || mut.personId || null,
            reconciledAt: now,
          },
        });
      }
    }

    await recomputeDeviceQueueCounters(deviceId);

    const pendingCommands = await SyncService.getPendingCommandsForDevice(deviceId, actorUser, {
      restrictedMaintenance,
    });

    const refreshedDevice = await prisma.syncDevice.findUnique({ where: { deviceId } });
    SocketService.emitItSyncEvent('sync:device_heartbeat', {
      device: refreshedDevice || deviceRecord,
      reconciledCount: reconciledClientIds.length,
      timestamp: now.toISOString(),
    });

    return {
      deviceId,
      serverTimestamp: now.toISOString(),
      maintenanceRestricted: restrictedMaintenance,
      reconciledClientIds,
      pendingCommands,
    };
  }

  /**
   * Lists eligible pending RemoteSyncCommands for an authenticated device/agent and promotes
   * QUEUED_OFFLINE commands to DISPATCHED once delivered cleanly.
   */
  static async getPendingCommandsForDevice(rawDeviceId, actorUser, opts = {}) {
    const deviceId = await assertAuthenticatedDeviceSession(actorUser, rawDeviceId, {
      requireBoundSession: true,
    });
    const now = new Date();
    const restrictedMaintenance = Boolean(opts.restrictedMaintenance);

    await prisma.remoteSyncCommand.updateMany({
      where: {
        deviceId,
        status: { in: ['QUEUED_OFFLINE', 'DISPATCHED'] },
        expiresAt: { lte: now },
      },
      data: { status: 'EXPIRED' },
    });

    const candidates = await prisma.remoteSyncCommand.findMany({
      where: {
        deviceId,
        status: { in: ['QUEUED_OFFLINE', 'DISPATCHED', 'EXECUTING'] },
        expiresAt: { gt: now },
        OR: [{ targetAgentUserId: null }, { targetAgentUserId: actorUser.id }],
        ...(restrictedMaintenance ? { allowDuringMaintenance: true } : {}),
      },
      orderBy: { createdAt: 'asc' },
    });

    const dispatchedList = [];
    for (const cmd of candidates) {
      if (cmd.status === 'QUEUED_OFFLINE') {
        const updated = await prisma.remoteSyncCommand.update({
          where: { id: cmd.id },
          data: {
            status: 'DISPATCHED',
            dispatchedAt: now,
          },
        });
        dispatchedList.push(updated);
        SocketService.emitItSyncEvent('sync:command_updated', updated);
      } else {
        dispatchedList.push(cmd);
      }
    }

    return dispatchedList;
  }

  /**
   * Acknowledges receipt & start of execution of a RemoteSyncCommand on the target device.
   * Idempotent when re-sent after a lost ACK while already EXECUTING.
   */
  static async acknowledgeRemoteCommand(commandId, data, actorUser) {
    const deviceId = await assertAuthenticatedDeviceSession(actorUser, data.deviceId, {
      requireBoundSession: true,
    });
    const cmd = await prisma.remoteSyncCommand.findUnique({ where: { id: commandId } });
    if (!cmd) {
      throw new AppError('Commande de synchronisation introuvable.', 404, 'SYNC_COMMAND_NOT_FOUND');
    }
    if (cmd.deviceId !== deviceId) {
      throw new AppError('Cette commande appartient à un autre appareil.', 403, 'COMMAND_DEVICE_MISMATCH');
    }
    if (cmd.targetAgentUserId && cmd.targetAgentUserId !== actorUser.id) {
      throw new AppError(
        'Cette commande cible un autre agent. Isolément strict des sessions maintenu.',
        403,
        'COMMAND_AGENT_MISMATCH'
      );
    }
    if (cmd.status === 'CANCELLED' || cmd.status === 'EXPIRED' || (cmd.expiresAt && new Date(cmd.expiresAt) <= new Date())) {
      if (cmd.status !== 'CANCELLED' && cmd.status !== 'EXPIRED') {
        await prisma.remoteSyncCommand.update({ where: { id: cmd.id }, data: { status: 'EXPIRED' } });
      }
      throw new AppError('Cette commande a expiré ou a été annulée.', 409, 'COMMAND_NOT_EXECUTABLE');
    }
    if (['COMPLETED', 'PARTIAL', 'FAILED'].includes(cmd.status)) {
      return cmd; // Idempotent guard for already-finished command
    }
    if (cmd.status === 'EXECUTING') {
      return cmd; // Idempotent recovery on lost ACK
    }

    const updated = await prisma.remoteSyncCommand.update({
      where: { id: cmd.id },
      data: {
        status: 'EXECUTING',
        startedAt: cmd.startedAt || new Date(),
        ...(data.totalItems > 0 ? { totalItems: data.totalItems } : {}),
      },
    });
    await prisma.syncDevice.updateMany({
      where: { deviceId },
      data: { syncInProgress: true, lastSeenAt: new Date(), isOnline: true },
    });
    SocketService.emitItSyncEvent('sync:command_progress', updated);
    return updated;
  }

  /**
   * Updates chunk-by-chunk progress and final completion state of a RemoteSyncCommand.
   */
  static async reportRemoteCommandProgress(commandId, data, actorUser) {
    const deviceId = await assertAuthenticatedDeviceSession(actorUser, data.deviceId, {
      requireBoundSession: true,
    });
    const cmd = await prisma.remoteSyncCommand.findUnique({ where: { id: commandId } });
    if (!cmd) {
      throw new AppError('Commande de synchronisation introuvable.', 404, 'SYNC_COMMAND_NOT_FOUND');
    }
    if (cmd.deviceId !== deviceId) {
      throw new AppError('Cette commande appartient à un autre appareil.', 403, 'COMMAND_DEVICE_MISMATCH');
    }
    if (cmd.targetAgentUserId && cmd.targetAgentUserId !== actorUser.id) {
      throw new AppError('Cette commande cible un autre agent.', 403, 'COMMAND_AGENT_MISMATCH');
    }
    if (['CANCELLED', 'EXPIRED'].includes(cmd.status)) {
      throw new AppError('Commande annulée ou expirée.', 409, 'COMMAND_NOT_EXECUTABLE');
    }
    if (['COMPLETED', 'PARTIAL', 'FAILED'].includes(cmd.status)) {
      return cmd; // Idempotent if final progress report is retried after network glitch
    }

    const nextStatus = data.status || 'EXECUTING';
    const isTerminal = ['COMPLETED', 'PARTIAL', 'FAILED'].includes(nextStatus);
    const now = new Date();

    const updated = await prisma.remoteSyncCommand.update({
      where: { id: cmd.id },
      data: {
        status: nextStatus,
        totalItems: Math.max(cmd.totalItems, data.totalItems || 0),
        processedItems: data.processedItems || 0,
        acceptedCount: data.acceptedCount || 0,
        duplicateCount: data.duplicateCount || 0,
        conflictCount: data.conflictCount || 0,
        failedCount: data.failedCount || 0,
        ...(data.resultSummary ? { resultSummary: data.resultSummary } : {}),
        ...(isTerminal ? { completedAt: now } : {}),
      },
    });

    if (isTerminal) {
      await prisma.syncDevice.updateMany({
        where: { deviceId },
        data: {
          syncInProgress: false,
          lastSeenAt: now,
          ...(data.acceptedCount > 0 || data.duplicateCount > 0 ? { lastSyncAt: now } : {}),
        },
      });
      await recomputeDeviceQueueCounters(deviceId);
      await recordAuditEvent({
        actorId: actorUser.id,
        actorRole: (actorUser.roles || []).join(',') || 'AGENT_TERRAIN',
        action: `IT_REMOTE_SYNC_${nextStatus}`,
        targetModule: 'SYNC',
        targetEntityType: 'REMOTE_SYNC_COMMAND',
        targetRecordId: cmd.id,
        reason: `Exécution commande IT ${cmd.commandType} sur appareil ${deviceId}`,
        newValues: {
          commandId: cmd.id,
          requestedByItUserId: cmd.requestedByItUserId,
          totalItems: updated.totalItems,
          acceptedCount: updated.acceptedCount,
          duplicateCount: updated.duplicateCount,
          conflictCount: updated.conflictCount,
          failedCount: updated.failedCount,
        },
        outcome: nextStatus === 'FAILED' ? 'FAILED' : 'SUCCESS',
      });
    }

    SocketService.emitItSyncEvent('sync:command_progress', updated);
    return updated;
  }
}

export default SyncService;
