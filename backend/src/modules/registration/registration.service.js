import crypto from 'crypto';
import prisma from '../../utils/prisma.js';
import { AppError } from '../../middlewares/errorHandler.js';
import DocumentStorageService from '../../services/documentStorageService.js';
import {
  normalizeGuineanPhone,
  normalizeVehiclePlate,
  buildIdentifierVariants,
  VIN_REGEX,
  REQUIRED_NEW_DRIVER_DOCS,
  REQUIRED_NEW_VEHICLE_DOCS,
} from './registration.schemas.js';
import { matchTransportSector, resolveDriverTransportSector } from '../../config/sectorColors.js';
import {
  validateRegistrationDocuments,
  normalizeDocumentStatus,
  DOC_CATEGORY_LABELS,
} from '../../config/documentStatusRules.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Resolves a commune UUID from either a UUID, a commune code (e.g. 'MTT', 'KLM'), or a commune name (e.g. 'Matoto').
 * Always prioritizes rawCommune when provided; uses fallbackCommuneId only when rawCommune is absent/unmatched.
 */
async function resolveCommuneId(rawCommune, fallbackCommuneId = null) {
  const resolveSingle = async (val) => {
    if (!val) return null;
    const trimmed = String(val).trim();
    if (!trimmed || trimmed.toUpperCase() === 'ALL') return null;
    if (UUID_REGEX.test(trimmed)) {
      const byId = await prisma.commune.findUnique({ where: { id: trimmed }, select: { id: true } });
      return byId ? byId.id : null;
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
  };

  const resolvedPrimary = await resolveSingle(rawCommune);
  if (resolvedPrimary) return resolvedPrimary;

  return resolveSingle(fallbackCommuneId);
}

function isGlobalRegistrationAuthority(actorUser) {
  const roles = actorUser?.roles || [];
  return (
    roles.includes('SUPER_ADMIN') ||
    roles.includes('DIRECTOR') ||
    roles.includes('IT') ||
    roles.includes('CHEF_SERVICE') ||
    roles.includes('AGENT_TERRAIN')
  );
}

function assertRegistrationScope(actorUser, entityCommuneId, entityLabel = 'dossier') {
  if (isGlobalRegistrationAuthority(actorUser)) return;
  if (actorUser?.communeId && entityCommuneId && actorUser.communeId !== entityCommuneId) {
    throw new AppError(
      `Accès refusé. Ce ${entityLabel} relève d une autre commune.`,
      403,
      'FORBIDDEN_COMMUNE_SCOPE'
    );
  }
}

function mapEntityStatusFilter(rawStatus, isVehicle = false) {
  if (!rawStatus || rawStatus === 'ALL') return null;
  const s = String(rawStatus).trim().toUpperCase();
  if (s === 'VALIDE') return 'ACTIF';
  if (s === 'SOUMIS_NIVEAU2' || s === 'EN_ATTENTE_NIVEAU3') return 'EN_ATTENTE_VALIDATION';
  if (s === 'RETOURNE_POUR_CORRECTION') return 'BROUILLON';
  if (s === 'REJETE') return { in: isVehicle ? ['SUSPENDU', 'INACTIF'] : ['INACTIF', 'SUSPENDU'] };
  return s;
}

function validateRequiredDocuments(documents, requiredCategories, contextLabel, options = {}) {
  return validateRegistrationDocuments(documents, requiredCategories, contextLabel, options);
}

/**
 * Pre-validates inline base64 documents (size, magic bytes, optional SHA-256 hash)
 * BEFORE starting any database transaction so invalid/corrupted photographs or documents
 * do not leave partial or orphaned driver/owner/vehicle records.
 */
function validateInlineDocuments(documents, actorUserId) {
  if (!Array.isArray(documents) || documents.length === 0) return;

  for (const doc of documents) {
    if (!doc || !doc.category) continue;
    // Always validate status value even if no binary is attached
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

async function saveInlineDocuments(documents, { actorUserId, personId = null, vehicleId = null, db = prisma }) {
  if (!Array.isArray(documents) || documents.length === 0) return [];
  // Deduplicate by uppercase category (last entry wins) so concurrent upserts never collide on one category
  const byCategory = new Map();
  for (const doc of documents) {
    if (!doc || !doc.category) continue;
    byCategory.set(String(doc.category).trim().toUpperCase(), doc);
  }
  const uniqueDocs = Array.from(byCategory.values());
  if (uniqueDocs.length === 0) return [];

  const upsertOne = async (doc) => {
    const hasPhoto = Boolean(doc.base64Data && String(doc.base64Data).trim());
    let parsed = { fileBuffer: null, originalName: null, declaredMime: null };
    if (hasPhoto) {
      parsed = DocumentStorageService.parseInlineBase64Payload(doc.base64Data, {
        declaredMime: doc.mimeType || null,
        originalName: doc.originalName || null,
        fallbackName: `${String(doc.category).trim().toLowerCase()}.jpg`,
      });
    }
    return DocumentStorageService.upsertEntityDocumentStatus({
      category: doc.category,
      status: normalizeDocumentStatus(doc.status, 'VALIDE'),
      statusNote: doc.statusNote !== undefined ? doc.statusNote : null,
      fileBuffer: parsed.fileBuffer,
      originalName: parsed.originalName,
      declaredMime: parsed.declaredMime,
      expectedSha256: doc.fileHashSha256 || null,
      clearPhoto: Boolean(doc.clearPhoto),
      uploadedByUserId: actorUserId,
      personId,
      vehicleId,
      db,
    });
  };

  // Run sequentially if sharing an interactive transaction (`db !== prisma`), in parallel otherwise
  if (db !== prisma) {
    const saved = [];
    for (const doc of uniqueDocs) {
      saved.push(await upsertOne(doc));
    }
    return saved;
  }

  return Promise.all(uniqueDocs.map(upsertOne));
}

/**
 * Resubmits a returned or draft ValidationRequest back to Chef des Agents (Level 2)
 * when an agent saves corrections and passes `resubmit: true`.
 */
async function resubmitValidationRequestIfRequested(
  tx,
  { entityType, targetEntityId, actorUserId, comment = null }
) {
  if (!tx.validationRequest) return null;
  const openReq = await tx.validationRequest.findFirst({
    where: {
      entityType,
      targetEntityId,
      currentStatus: { in: ['RETOURNE_POUR_CORRECTION', 'BROUILLON'] },
    },
    orderBy: { updatedAt: 'desc' },
  });
  if (!openReq) return null;

  await tx.validationStep.create({
    data: {
      validationRequestId: openReq.id,
      level: 1,
      reviewerId: actorUserId,
      action: 'SUBMIT',
      previousStatus: openReq.currentStatus,
      newStatus: 'SOUMIS_NIVEAU2',
      comment: comment ? String(comment).trim() : 'Dossier corrigé et soumis à nouveau pour instruction.',
    },
  });

  const updatedReq = await tx.validationRequest.update({
    where: { id: openReq.id },
    data: {
      currentStatus: 'SOUMIS_NIVEAU2',
      currentLevel: 2,
      submittedAt: new Date(),
      finalDecisionAt: null,
    },
  });

  if (entityType === 'DRIVER_ENROLMENT') {
    await tx.driver.update({
      where: { id: targetEntityId },
      data: { status: 'EN_ATTENTE_VALIDATION' },
    });
  } else if (entityType === 'VEHICLE_ENROLMENT') {
    await tx.vehicle.update({
      where: { id: targetEntityId },
      data: { status: 'EN_ATTENTE_VALIDATION' },
    });
  }

  return updatedReq;
}

/**
 * Resolves an existing Person by phone/NIN for Driver or Owner creation,
 * preventing split-identity collisions when phone and NIN match different records.
 */
async function resolveExistingPersonForProfile({ normalizedPhone, cleanedNin, profileRole }) {
  const personOr = [{ phoneNumber: normalizedPhone }];
  if (cleanedNin) {
    personOr.push({ nin: cleanedNin });
  }

  const candidates = prisma.person.findMany
    ? await prisma.person.findMany({
        where: { OR: personOr },
        include: { driver: true, owner: true },
      })
    : [
        await prisma.person.findFirst({
          where: { OR: personOr },
          include: { driver: true, owner: true },
        }),
      ].filter(Boolean);

  const byPhone = candidates.find((p) => p.phoneNumber === normalizedPhone) || null;
  const byNin = cleanedNin ? candidates.find((p) => p.nin === cleanedNin) || null : null;

  if (byPhone && byNin && byPhone.id !== byNin.id) {
    throw new AppError(
      'Conflit d identité : ce numéro de téléphone et ce NIM/NIN sont déjà attribués à deux dossiers distincts.',
      409,
      'IDENTITY_CONFLICT_PHONE_AND_NIN'
    );
  }

  const existingPerson = byNin || byPhone || null;
  if (!existingPerson) return null;

  if (profileRole === 'driver' && existingPerson.driver) {
    throw new AppError(
      'Un chauffeur avec ce numéro NIN ou ce numéro de téléphone est déjà enregistré.',
      409,
      'DRIVER_ALREADY_EXISTS'
    );
  }

  if (profileRole === 'owner' && existingPerson.owner) {
    throw new AppError(
      'Un propriétaire avec ce NIN ou ce numéro de téléphone existe déjà.',
      409,
      'OWNER_ALREADY_EXISTS',
      {
        existingOwner: {
          id: existingPerson.owner.id,
          personId: existingPerson.id,
          firstName: existingPerson.firstName,
          lastName: existingPerson.lastName,
          businessName: existingPerson.owner.businessName || null,
          nin: existingPerson.nin || null,
          phoneNumber: existingPerson.phoneNumber,
        },
      }
    );
  }

  if (cleanedNin && existingPerson.nin && existingPerson.nin !== cleanedNin) {
    throw new AppError(
      'Ce numéro de téléphone est déjà associé à une autre personne (NIN différent).',
      409,
      'PHONE_ALREADY_EXISTS'
    );
  }

  if (cleanedNin && existingPerson.phoneNumber !== normalizedPhone) {
    throw new AppError(
      'Ce numéro NIN est déjà enregistré avec un autre numéro de téléphone.',
      409,
      'NIN_ALREADY_EXISTS'
    );
  }

  return existingPerson;
}

export class RegistrationService {
  /**
   * Checks whether a person, driver, owner, or vehicle already exists by identifier.
   */
  static async checkDuplicates(query = {}) {
    const matches = {
      hasDuplicate: false,
      person: null,
      driver: null,
      owner: null,
      vehicle: null,
    };

    const cleanNin = query.nin ? String(query.nin).trim().toUpperCase() : null;
    const cleanPhone = query.phoneNumber ? normalizeGuineanPhone(query.phoneNumber) : null;
    const cleanLicense = query.drivingLicenseNumber
      ? String(query.drivingLicenseNumber).trim().toUpperCase()
      : null;
    const cleanPlate = query.plateNumber ? String(query.plateNumber).trim().toUpperCase() : null;
    const cleanCard = query.registrationCardNumber
      ? String(query.registrationCardNumber).trim().toUpperCase()
      : null;
    const cleanVin = query.chassisVin ? String(query.chassisVin).trim().toUpperCase() : null;
    const cleanAtr = query.atrNumber ? String(query.atrNumber).trim().toUpperCase() : null;
    const cleanAotucLic = query.aotucLicenseNumber ? String(query.aotucLicenseNumber).trim().toUpperCase() : null;

    if (cleanNin || cleanPhone) {
      const person = await prisma.person.findFirst({
        where: {
          OR: [
            ...(cleanNin ? [{ nin: cleanNin }] : []),
            ...(cleanPhone ? [{ phoneNumber: cleanPhone }] : []),
          ],
        },
        include: { driver: true, owner: true, commune: true },
      });
      if (person) {
        matches.person = {
          id: person.id,
          firstName: person.firstName,
          lastName: person.lastName,
          nin: person.nin,
          phoneNumber: person.phoneNumber,
          commune: person.commune?.name || null,
          isDriver: Boolean(person.driver),
          isOwner: Boolean(person.owner),
        };
        if (person.driver) matches.driver = person.driver;
        if (person.owner) matches.owner = person.owner;
        matches.hasDuplicate = true;
      }
    }

    if (cleanLicense && !matches.driver) {
      const driver = await prisma.driver.findUnique({
        where: { drivingLicenseNumber: cleanLicense },
        include: { person: true },
      });
      if (driver) {
        matches.driver = driver;
        matches.hasDuplicate = true;
      }
    }

    if (cleanPlate || cleanCard || cleanVin || cleanAtr || cleanAotucLic) {
      const plateVariants = cleanPlate ? buildIdentifierVariants(cleanPlate) : [];
      const cardVariants = cleanCard ? buildIdentifierVariants(cleanCard) : [];
      const atrVariants = cleanAtr ? buildIdentifierVariants(cleanAtr) : [];
      const vehicle = await prisma.vehicle.findFirst({
        where: {
          OR: [
            ...(plateVariants.length > 0 ? [{ plateNumber: { in: plateVariants } }] : []),
            ...(cardVariants.length > 0 ? [{ registrationCardNumber: { in: cardVariants } }] : []),
            ...(cleanVin ? [{ chassisVin: cleanVin }] : []),
            ...(atrVariants.length > 0 ? [{ atrNumber: { in: atrVariants } }] : []),
            ...(cleanAotucLic ? [{ aotucLicenseNumber: cleanAotucLic }] : []),
          ],
        },
        include: { owner: { include: { person: true } } },
      });
      if (vehicle) {
        matches.vehicle = vehicle;
        matches.hasDuplicate = true;
      }
    }

    return matches;
  }

  /**
   * Enrol a Driver (Chauffeur professionnel)
   */
  static async registerDriver(data, actorUser) {
    // 0a. Atomic idempotency check when clientGeneratedId / Idempotency-Key is supplied
    const clientMutationId = data.clientGeneratedId ? String(data.clientGeneratedId).trim() : null;
    if (clientMutationId && prisma.offlineSyncMutation) {
      const existingMutation = await prisma.offlineSyncMutation.findUnique({
        where: { clientMutationId },
      });
      if (existingMutation && existingMutation.serverRecordId) {
        if (!existingMutation.documentsSynced && Array.isArray(data.documents) && data.documents.length > 0 && existingMutation.personId) {
          await saveInlineDocuments(data.documents, {
            actorUserId: actorUser.id,
            personId: existingMutation.personId,
          });
          await prisma.offlineSyncMutation.update({
            where: { id: existingMutation.id },
            data: { documentsSynced: true },
          });
        }
        const existingDriver = await prisma.driver.findUnique({
          where: { id: existingMutation.serverRecordId },
          include: {
            person: { include: { commune: true, documents: true } },
            union: true,
          },
        });
        if (existingDriver) {
          existingDriver.documents = existingDriver.person?.documents || [];
          return existingDriver;
        }
      }
    }

    const normalizedPhone = normalizeGuineanPhone(data.phoneNumber);
    const normalizedEmergencyPhone = data.emergencyContactPhone
      ? normalizeGuineanPhone(data.emergencyContactPhone)
      : null;
    const cleanedNin = data.nin && String(data.nin).trim() ? String(data.nin).trim().toUpperCase() : null;
    const cleanedLicense =
      data.drivingLicenseNumber && String(data.drivingLicenseNumber).trim()
        ? String(data.drivingLicenseNumber).trim().toUpperCase()
        : null;
    const resolvedLicenseExpiration =
      data.licenseExpirationDate && String(data.licenseExpirationDate).trim()
        ? new Date(data.licenseExpirationDate)
        : null;

    if (normalizedEmergencyPhone && normalizedEmergencyPhone === normalizedPhone) {
      throw new AppError(
        "Le numéro d'urgence doit être différent du numéro de téléphone principal du chauffeur.",
        400,
        'EMERGENCY_PHONE_SAME_AS_PRIMARY'
      );
    }

    // 0. Pre-validate binary file signatures first, then verify mandatory dossier documents
    validateInlineDocuments(data.documents, actorUser.id);
    validateRequiredDocuments(data.documents, REQUIRED_NEW_DRIVER_DOCS, 'Enrôlement Chauffeur');

    // 1. Duplicate checks (NIN and driving licence are optional; check when provided)
    const existingPerson = await resolveExistingPersonForProfile({
      normalizedPhone,
      cleanedNin,
      profileRole: 'driver',
    });

    if (cleanedLicense) {
      const existingLicense = await prisma.driver.findUnique({
        where: { drivingLicenseNumber: cleanedLicense },
      });

      if (existingLicense) {
        throw new AppError(
          'Ce numéro de permis de conduire est déjà associé à un autre chauffeur.',
          409,
          'LICENSE_ALREADY_EXISTS'
        );
      }
    }

    // Resolve communeId prioritizing explicitly chosen commune in dossier, falling back to actorUser.communeId
    const communeId = await resolveCommuneId(
      data.communeId || data.commune || actorUser.communeId,
      actorUser.communeId
    );
    const hasGps =
      data.latitude !== undefined &&
      data.latitude !== null &&
      data.longitude !== undefined &&
      data.longitude !== null;

    // 2. Atomic creation of Person, Driver profile, and ValidationRequest
    const result = await prisma.$transaction(async (tx) => {
      let personId;

      if (existingPerson) {
        personId = existingPerson.id;
        if (!existingPerson.nin && cleanedNin) {
          await tx.person.update({
            where: { id: existingPerson.id },
            data: { nin: cleanedNin },
          });
        }
      } else {
        const newPerson = await tx.person.create({
          data: {
            firstName: data.firstName.trim(),
            lastName: data.lastName.trim(),
            nin: cleanedNin,
            phoneNumber: normalizedPhone,
            email: data.email || null,
            dateOfBirth: data.dateOfBirth ? new Date(data.dateOfBirth) : null,
            address: data.address || null,
            communeId,
            latitude: hasGps ? Number(data.latitude) : null,
            longitude: hasGps ? Number(data.longitude) : null,
            gpsCapturedAt: hasGps
              ? data.gpsCapturedAt
                ? new Date(data.gpsCapturedAt)
                : new Date()
              : null,
            registeredByUserId: actorUser.id,
          },
        });
        personId = newPerson.id;
      }

      const matchedSector = data.transportSector
        ? matchTransportSector(data.transportSector)
        : null;

      const driver = await tx.driver.create({
        data: {
          personId,
          drivingLicenseNumber: cleanedLicense,
          licenseCategory: data.licenseCategory || 'B',
          transportSector: matchedSector ? matchedSector.code : null,
          licenseExpirationDate: resolvedLicenseExpiration,
          status: 'EN_ATTENTE_VALIDATION',
          emergencyContactName: data.emergencyContactName ? data.emergencyContactName.trim() : null,
          emergencyContactPhone: normalizedEmergencyPhone,
          emergencyContactRelation: data.emergencyContactRelation
            ? data.emergencyContactRelation.trim()
            : null,
          unionId: data.unionId || null,
        },
        include: {
          person: { include: { commune: true, documents: true } },
          union: true,
        },
      });

      if (tx.validationRequest) {
        const requestNumber = `VAL-${new Date().getFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
        await Promise.all([
          tx.validationRequest.create({
            data: {
              requestNumber,
              entityType: 'DRIVER_ENROLMENT',
              targetEntityId: driver.id,
              submitterId: actorUser.id,
              currentLevel: 2,
              currentStatus: 'SOUMIS_NIVEAU2',
              communeId,
              submittedAt: new Date(),
            },
          }),
          tx.auditLog.create({
            data: {
              actorId: actorUser.id,
              action: 'DRIVER_ENROLLED',
              targetModule: 'REGISTRATION',
              targetRecordId: driver.id,
              newValues: {
                driverId: driver.id,
                nin: cleanedNin,
                license: cleanedLicense,
                emergencyContactPhone: normalizedEmergencyPhone,
                emergencyContactName: data.emergencyContactName || null,
                emergencyContactRelation: data.emergencyContactRelation || null,
                communeId,
                latitude: hasGps ? Number(data.latitude) : null,
                longitude: hasGps ? Number(data.longitude) : null,
              },
            },
          }),
        ]);
      } else {
        await tx.auditLog.create({
          data: {
            actorId: actorUser.id,
            action: 'DRIVER_ENROLLED',
            targetModule: 'REGISTRATION',
            targetRecordId: driver.id,
            newValues: {
              driverId: driver.id,
              nin: cleanedNin,
              license: cleanedLicense,
              emergencyContactPhone: normalizedEmergencyPhone,
              emergencyContactName: data.emergencyContactName || null,
              emergencyContactRelation: data.emergencyContactRelation || null,
              communeId,
              latitude: hasGps ? Number(data.latitude) : null,
              longitude: hasGps ? Number(data.longitude) : null,
            },
          },
        });
      }

      if (clientMutationId && tx.offlineSyncMutation) {
        await tx.offlineSyncMutation.upsert({
          where: { clientMutationId },
          update: {
            serverRecordId: driver.id,
            personId: driver.personId,
            status: 'SUCCEEDED',
            documentsSynced: !(Array.isArray(data.documents) && data.documents.length > 0),
          },
          create: {
            clientMutationId,
            agentUserId: actorUser.id,
            entityType: 'DRIVER',
            serverRecordId: driver.id,
            personId: driver.personId,
            status: 'SUCCEEDED',
            documentsSynced: !(Array.isArray(data.documents) && data.documents.length > 0),
          },
        });
      }

      return driver;
    }, { maxWait: 10000, timeout: 25000 });

    if (Array.isArray(data.documents) && data.documents.length > 0) {
      result.documents = await saveInlineDocuments(data.documents, {
        actorUserId: actorUser.id,
        personId: result.personId,
      });
      if (result.person) {
        result.person.documents = result.documents;
      }
      if (clientMutationId && prisma.offlineSyncMutation) {
        await prisma.offlineSyncMutation.updateMany({
          where: { clientMutationId },
          data: { documentsSynced: true },
        });
      }
    } else {
      result.documents = result.person?.documents || [];
    }

    return result;
  }

  /**
   * Enrol a Vehicle Owner (Propriétaire)
   */
  static async registerOwner(data, actorUser) {
    const clientMutationId = data.clientGeneratedId ? String(data.clientGeneratedId).trim() : null;
    if (clientMutationId && prisma.offlineSyncMutation) {
      const existingMutation = await prisma.offlineSyncMutation.findUnique({
        where: { clientMutationId },
      });
      if (existingMutation && existingMutation.serverRecordId) {
        if (!existingMutation.documentsSynced && Array.isArray(data.documents) && data.documents.length > 0 && existingMutation.personId) {
          await saveInlineDocuments(data.documents, {
            actorUserId: actorUser.id,
            personId: existingMutation.personId,
          });
          await prisma.offlineSyncMutation.update({
            where: { id: existingMutation.id },
            data: { documentsSynced: true },
          });
        }
        const existingOwner = await prisma.owner.findUnique({
          where: { id: existingMutation.serverRecordId },
          include: {
            person: { include: { commune: true, documents: true } },
            union: true,
          },
        });
        if (existingOwner) {
          existingOwner.documents = existingOwner.person?.documents || [];
          return existingOwner;
        }
      }
    }

    const normalizedPhone = normalizeGuineanPhone(data.phoneNumber);
    const cleanedNin = data.nin && String(data.nin).trim() ? String(data.nin).trim().toUpperCase() : null;

    validateInlineDocuments(data.documents, actorUser.id);

    const existingPerson = await resolveExistingPersonForProfile({
      normalizedPhone,
      cleanedNin,
      profileRole: 'owner',
    });

    const communeId = await resolveCommuneId(
      data.communeId || data.commune || actorUser.communeId,
      actorUser.communeId
    );
    const hasGps =
      data.latitude !== undefined &&
      data.latitude !== null &&
      data.longitude !== undefined &&
      data.longitude !== null;

    const result = await prisma.$transaction(async (tx) => {
      let personId;

      if (existingPerson) {
        personId = existingPerson.id;
        if (!existingPerson.nin && cleanedNin) {
          await tx.person.update({
            where: { id: existingPerson.id },
            data: { nin: cleanedNin },
          });
        }
      } else {
        const newPerson = await tx.person.create({
          data: {
            firstName: data.firstName.trim(),
            lastName: data.lastName.trim(),
            nin: cleanedNin,
            phoneNumber: normalizedPhone,
            email: data.email || null,
            dateOfBirth: data.dateOfBirth ? new Date(data.dateOfBirth) : null,
            address: data.address || null,
            communeId,
            latitude: hasGps ? Number(data.latitude) : null,
            longitude: hasGps ? Number(data.longitude) : null,
            gpsCapturedAt: hasGps
              ? data.gpsCapturedAt
                ? new Date(data.gpsCapturedAt)
                : new Date()
              : null,
            registeredByUserId: actorUser.id,
          },
        });
        personId = newPerson.id;
      }

      const owner = await tx.owner.create({
        data: {
          personId,
          ownerType: data.ownerType || 'INDIVIDU',
          businessName: data.businessName || null,
          taxNumber: data.taxNumber || null,
          unionId: data.unionId || null,
        },
        include: {
          person: { include: { commune: true } },
          union: true,
        },
      });

      if (tx.validationRequest) {
        const requestNumber = `VAL-${new Date().getFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
        await Promise.all([
          tx.validationRequest.create({
            data: {
              requestNumber,
              entityType: 'OWNER_ENROLMENT',
              targetEntityId: owner.id,
              submitterId: actorUser.id,
              currentLevel: 2,
              currentStatus: 'SOUMIS_NIVEAU2',
              communeId,
              submittedAt: new Date(),
            },
          }),
          tx.auditLog.create({
            data: {
              actorId: actorUser.id,
              action: 'OWNER_ENROLLED',
              targetModule: 'REGISTRATION',
              targetRecordId: owner.id,
              newValues: {
                ownerId: owner.id,
                nin: cleanedNin,
                latitude: hasGps ? Number(data.latitude) : null,
                longitude: hasGps ? Number(data.longitude) : null,
              },
            },
          }),
        ]);
      } else {
        await tx.auditLog.create({
          data: {
            actorId: actorUser.id,
            action: 'OWNER_ENROLLED',
            targetModule: 'REGISTRATION',
            targetRecordId: owner.id,
            newValues: {
              ownerId: owner.id,
              nin: cleanedNin,
              latitude: hasGps ? Number(data.latitude) : null,
              longitude: hasGps ? Number(data.longitude) : null,
            },
          },
        });
      }

      if (clientMutationId && tx.offlineSyncMutation) {
        await tx.offlineSyncMutation.upsert({
          where: { clientMutationId },
          update: {
            serverRecordId: owner.id,
            personId: owner.personId,
            status: 'SUCCEEDED',
            documentsSynced: !(Array.isArray(data.documents) && data.documents.length > 0),
          },
          create: {
            clientMutationId,
            agentUserId: actorUser.id,
            entityType: 'OWNER',
            serverRecordId: owner.id,
            personId: owner.personId,
            status: 'SUCCEEDED',
            documentsSynced: !(Array.isArray(data.documents) && data.documents.length > 0),
          },
        });
      }

      return owner;
    }, { maxWait: 10000, timeout: 25000 });

    if (Array.isArray(data.documents) && data.documents.length > 0) {
      result.documents = await saveInlineDocuments(data.documents, {
        actorUserId: actorUser.id,
        personId: result.personId,
      });
      if (clientMutationId && prisma.offlineSyncMutation) {
        await prisma.offlineSyncMutation.updateMany({
          where: { clientMutationId },
          data: { documentsSynced: true },
        });
      }
    } else {
      result.documents = [];
    }

    return result;
  }

  /**
   * Enrol a Vehicle (Véhicule de transport)
   */
  static async registerVehicle(data, actorUser) {
    const clientMutationId = data.clientGeneratedId ? String(data.clientGeneratedId).trim() : null;
    if (clientMutationId && prisma.offlineSyncMutation) {
      const existingMutation = await prisma.offlineSyncMutation.findUnique({
        where: { clientMutationId },
      });
      if (existingMutation && existingMutation.serverRecordId) {
        if (!existingMutation.documentsSynced && Array.isArray(data.documents) && data.documents.length > 0) {
          await saveInlineDocuments(data.documents, {
            actorUserId: actorUser.id,
            vehicleId: existingMutation.serverRecordId,
          });
          await prisma.offlineSyncMutation.update({
            where: { id: existingMutation.id },
            data: { documentsSynced: true },
          });
        }
        const existingVehicle = await prisma.vehicle.findUnique({
          where: { id: existingMutation.serverRecordId },
          include: {
            owner: { include: { person: true } },
            documents: true,
          },
        });
        if (existingVehicle) return existingVehicle;
      }
    }

    const cleanedPlate = normalizeVehiclePlate(data.plateNumber);
    const cleanedCard =
      data.registrationCardNumber && String(data.registrationCardNumber).trim()
        ? String(data.registrationCardNumber).trim().toUpperCase()
        : null;
    const cleanedVin = String(data.chassisVin || '').trim().toUpperCase();
    const cleanedAtr = data.atrNumber && String(data.atrNumber).trim() ? String(data.atrNumber).trim().toUpperCase() : null;
    const cleanedInspCert =
      data.inspectionCertificateNumber && String(data.inspectionCertificateNumber).trim()
        ? String(data.inspectionCertificateNumber).trim().toUpperCase()
        : null;

    if (!VIN_REGEX.test(cleanedVin)) {
      throw new AppError(
        'Le numéro de châssis (VIN) doit contenir exactement 17 caractères alphanumériques majuscules sans espaces ni lettres I, O ou Q.',
        400,
        'INVALID_VIN_FORMAT'
      );
    }

    if (data.aotucLicenseNumber && String(data.aotucLicenseNumber).trim()) {
      throw new AppError(
        'Le numéro de licence AOTUC est généré automatiquement après validation et ne doit pas être saisi manuellement.',
        400,
        'AOTUC_LICENCE_AUTO_GENERATED'
      );
    }

    // Never persist a manual AOTUC licence number on creation — allocated automatically on approval
    const cleanedAotucLicense = null;

    // 0. Pre-validate binary payloads first, then verify mandatory vehicle documents
    validateInlineDocuments(data.documents, actorUser.id);
    validateRequiredDocuments(data.documents, REQUIRED_NEW_VEHICLE_DOCS, 'Enrôlement Véhicule');

    // 1. Verify owner exists
    const owner = await prisma.owner.findUnique({
      where: { id: data.ownerId },
      include: { person: true },
    });

    if (!owner) {
      throw new AppError('Propriétaire introuvable.', 404, 'OWNER_NOT_FOUND');
    }

    if (owner.isArchived) {
      throw new AppError(
        'Enregistrement impossible : ce propriétaire est archivé et doit être restauré par IT avant de lui rattacher un véhicule.',
        400,
        'RECORD_ARCHIVED'
      );
    }

    if (data.driverId && prisma.driver?.findUnique) {
      const assignedDrv = await prisma.driver.findUnique({ where: { id: data.driverId } });
      if (!assignedDrv) {
        throw new AppError('Conducteur désigné introuvable.', 404, 'DRIVER_NOT_FOUND');
      }
      if (assignedDrv.isArchived) {
        throw new AppError(
          'Affectation impossible : ce conducteur est archivé et doit être restauré par IT au préalable.',
          400,
          'RECORD_ARCHIVED'
        );
      }
    }

    // 2. Scope check: intercommunal roles (Agent, Chef, Director, SuperAdmin, IT) can link vehicles across communes
    if (
      !isGlobalRegistrationAuthority(actorUser) &&
      actorUser.communeId &&
      owner.person.communeId &&
      actorUser.communeId !== owner.person.communeId
    ) {
      throw new AppError(
        'Accès refusé. Vous ne pouvez enregistrer un véhicule que pour un propriétaire de votre commune.',
        403,
        'FORBIDDEN_COMMUNE_SCOPE'
      );
    }

    // 3. Duplicate checks (chassisVin & plateNumber always checked; optional refs checked if supplied)
    const plateVariants = buildIdentifierVariants(cleanedPlate);
    const cardVariants = cleanedCard ? buildIdentifierVariants(cleanedCard) : [];
    const atrVariants = cleanedAtr ? buildIdentifierVariants(cleanedAtr) : [];

    const orConditions = [
      ...(plateVariants.length > 1 ? [{ plateNumber: { in: plateVariants } }] : [{ plateNumber: cleanedPlate }]),
      { chassisVin: cleanedVin },
    ];
    if (cardVariants.length > 1) {
      orConditions.push({ registrationCardNumber: { in: cardVariants } });
    } else if (cleanedCard) {
      orConditions.push({ registrationCardNumber: cleanedCard });
    }
    if (atrVariants.length > 1) {
      orConditions.push({ atrNumber: { in: atrVariants } });
    } else if (cleanedAtr) {
      orConditions.push({ atrNumber: cleanedAtr });
    }
    if (cleanedAotucLicense) {
      orConditions.push({ aotucLicenseNumber: cleanedAotucLicense });
    }

    const existingVehicle = await prisma.vehicle.findFirst({
      where: { OR: orConditions },
    });

    if (existingVehicle) {
      const archivedHint = existingVehicle.isArchived
        ? ' (dossier actuellement archivé — contactez IT pour le restaurer)'
        : '';
      if (plateVariants.includes(String(existingVehicle.plateNumber || '').toUpperCase())) {
        throw new AppError(
          `Ce numéro d'immatriculation (${cleanedPlate}) est déjà attribué à un autre véhicule${archivedHint}.`,
          409,
          'VEHICLE_PLATE_ALREADY_EXISTS',
          { field: 'plateNumber', existingVehicleId: existingVehicle.id, isArchived: Boolean(existingVehicle.isArchived) }
        );
      }
      if (existingVehicle.chassisVin === cleanedVin) {
        throw new AppError(
          `Ce numéro de châssis (VIN : ${cleanedVin}) est déjà attribué à un autre véhicule${archivedHint}.`,
          409,
          'VEHICLE_VIN_ALREADY_EXISTS',
          { field: 'chassisVin', existingVehicleId: existingVehicle.id, isArchived: Boolean(existingVehicle.isArchived) }
        );
      }
      if (cleanedCard && cardVariants.includes(String(existingVehicle.registrationCardNumber || '').toUpperCase())) {
        throw new AppError(
          `Ce numéro de carte grise (${cleanedCard}) est déjà attribué à un autre véhicule${archivedHint}.`,
          409,
          'VEHICLE_CARD_ALREADY_EXISTS',
          { field: 'registrationCardNumber', existingVehicleId: existingVehicle.id, isArchived: Boolean(existingVehicle.isArchived) }
        );
      }
      if (cleanedAtr && atrVariants.includes(String(existingVehicle.atrNumber || '').toUpperCase())) {
        throw new AppError(
          `Un véhicule avec ce numéro ATR (${cleanedAtr}) est déjà enregistré${archivedHint}.`,
          409,
          'VEHICLE_ATR_ALREADY_EXISTS',
          { field: 'atrNumber', existingVehicleId: existingVehicle.id, isArchived: Boolean(existingVehicle.isArchived) }
        );
      }
      if (cleanedAotucLicense && existingVehicle.aotucLicenseNumber === cleanedAotucLicense) {
        throw new AppError(
          `Un véhicule avec ce numéro de licence AOTUC (${cleanedAotucLicense}) est déjà enregistré.`,
          409,
          'VEHICLE_AOTUC_LICENCE_ALREADY_EXISTS'
        );
      }
      throw new AppError(
        `Un véhicule avec cette immatriculation, carte grise ou numéro de châssis est déjà enregistré${archivedHint}.`,
        409,
        'VEHICLE_ALREADY_EXISTS'
      );
    }

    if (cleanedInspCert && prisma.vehicleInspection?.findUnique) {
      const existingInspection = await prisma.vehicleInspection.findUnique({
        where: { certificateNumber: cleanedInspCert },
      });
      if (existingInspection) {
        throw new AppError(
          `Le numéro de certificat de visite technique (${cleanedInspCert}) est déjà attribué à un autre véhicule.`,
          409,
          'VEHICLE_INSPECTION_ALREADY_EXISTS',
          { field: 'inspectionCertificateNumber' }
        );
      }
    }

    const communeId = await resolveCommuneId(
      data.communeId || data.commune || owner.person?.communeId || actorUser.communeId,
      owner.person?.communeId || actorUser.communeId
    );

    const hasGps =
      data.latitude !== undefined &&
      data.latitude !== null &&
      data.longitude !== undefined &&
      data.longitude !== null;

    // 4. Create Vehicle atomically with assignment, inspection, validation request, audit log & idempotency
    const vehicle = await prisma.$transaction(async (tx) => {
      const created = await tx.vehicle.create({
        data: {
          ownerId: data.ownerId,
          plateNumber: cleanedPlate,
          registrationCardNumber: cleanedCard,
          chassisVin: cleanedVin,
          atrNumber: cleanedAtr,
          aotucLicenseNumber: cleanedAotucLicense,
          vehicleType: data.vehicleType,
          make: data.make.trim(),
          model: data.model.trim(),
          year: data.year || null,
          seatingCapacity: data.seatingCapacity || null,
          status: 'EN_ATTENTE_VALIDATION',
          latitude: hasGps ? Number(data.latitude) : null,
          longitude: hasGps ? Number(data.longitude) : null,
          gpsCapturedAt: hasGps
            ? data.gpsCapturedAt
              ? new Date(data.gpsCapturedAt)
              : new Date()
            : null,
          registeredByUserId: actorUser.id,
        },
        include: {
          owner: { include: { person: true } },
        },
      });

      if (data.driverId && tx.vehicleAssignment) {
        await tx.vehicleAssignment.create({
          data: {
            vehicleId: created.id,
            driverId: data.driverId,
            transportLineId: data.transportLineId || null,
            assignedBy: actorUser.id,
            isActive: true,
          },
        });
      }

      if (cleanedInspCert && tx.vehicleInspection) {
        await tx.vehicleInspection.create({
          data: {
            vehicleId: created.id,
            certificateNumber: cleanedInspCert,
            inspectionCenter: (data.inspectionCenter || 'Centre Technique Conakry').trim(),
            inspectionDate: new Date(),
            expirationDate: data.inspectionExpirationDate
              ? new Date(data.inspectionExpirationDate)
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
            targetEntityId: created.id,
            submitterId: actorUser.id,
            currentLevel: 2,
            currentStatus: 'SOUMIS_NIVEAU2',
            communeId,
            submittedAt: new Date(),
          },
        });
      }

      await tx.auditLog.create({
        data: {
          actorId: actorUser.id,
          action: 'VEHICLE_ENROLLED',
          targetModule: 'REGISTRATION',
          targetRecordId: created.id,
          newValues: {
            plateNumber: cleanedPlate,
            chassisVin: cleanedVin,
            atrNumber: cleanedAtr,
            aotucLicenseNumber: cleanedAotucLicense,
            latitude: hasGps ? Number(data.latitude) : null,
            longitude: hasGps ? Number(data.longitude) : null,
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
            entityType: 'VEHICLE',
            serverRecordId: created.id,
            status: 'SUCCEEDED',
            documentsSynced: !(Array.isArray(data.documents) && data.documents.length > 0),
          },
        });
      }

      return created;
    }, { maxWait: 10000, timeout: 25000 });

    if (Array.isArray(data.documents) && data.documents.length > 0) {
      vehicle.documents = await saveInlineDocuments(data.documents, {
        actorUserId: actorUser.id,
        vehicleId: vehicle.id,
      });
      if (clientMutationId && prisma.offlineSyncMutation) {
        await prisma.offlineSyncMutation.updateMany({
          where: { clientMutationId },
          data: { documentsSynced: true },
        });
      }
    } else {
      vehicle.documents = [];
    }

    return vehicle;
  }

  /**
   * List Drivers with Pagination and Commune Scope
   */
  static async listDrivers({ page = 1, limit = 20, search = '', communeId = null, status = null, includeArchived = false, archivedOnly = false }, actorUser) {
    const safePage = Math.max(1, Number(page) || 1);
    const safeLimit = Math.min(200, Math.max(1, Number(limit) || 20));
    const skip = (safePage - 1) * safeLimit;
    let filterCommuneId = undefined;
    const isGlobal = isGlobalRegistrationAuthority(actorUser);
    if (!isGlobal && actorUser?.roles?.includes('CHEF_SERVICE') && !actorUser?.communeId) {
      return {
        items: [],
        pagination: { page: safePage, limit: safeLimit, total: 0, totalPages: 1 },
      };
    }
    const hasExplicitFilter = Boolean(communeId && String(communeId).toUpperCase() !== 'ALL');
    if (hasExplicitFilter) {
      filterCommuneId = await resolveCommuneId(communeId);
    }
    if (!isGlobal && actorUser.communeId) {
      filterCommuneId = actorUser.communeId;
    }

    const mappedStatus = mapEntityStatusFilter(status, false);
    const isIT = Boolean(actorUser?.roles?.includes('IT'));
    const archiveWhere = isIT && archivedOnly
      ? { isArchived: true }
      : isIT && includeArchived
      ? {}
      : { isArchived: false };

    const where = {
      ...archiveWhere,
      ...(mappedStatus ? { status: mappedStatus } : {}),
      ...(filterCommuneId
        ? {
            person:
              hasExplicitFilter && (!actorUser.communeId || isGlobal)
                ? { communeId: filterCommuneId }
                : {
                    OR: [
                      { communeId: filterCommuneId },
                      { registeredByUserId: actorUser.id },
                    ],
                  },
          }
        : {}),
      ...(search
        ? {
            OR: [
              { drivingLicenseNumber: { contains: search, mode: 'insensitive' } },
              { emergencyContactPhone: { contains: search, mode: 'insensitive' } },
              { emergencyContactName: { contains: search, mode: 'insensitive' } },
              { person: { firstName: { contains: search, mode: 'insensitive' } } },
              { person: { lastName: { contains: search, mode: 'insensitive' } } },
              { person: { nin: { contains: search, mode: 'insensitive' } } },
              { person: { phoneNumber: { contains: search, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };

    const [drivers, total] = await Promise.all([
      prisma.driver.findMany({
        where,
        skip,
        take: safeLimit,
        include: {
          person: {
            include: {
              commune: true,
              documents: {
                select: {
                  id: true,
                  fileName: true,
                  originalName: true,
                  mimeType: true,
                  fileSizeBytes: true,
                  fileHashSha256: true,
                  category: true,
                  status: true,
                  statusNote: true,
                  uploadedByUserId: true,
                  personId: true,
                  vehicleId: true,
                  createdAt: true,
                  updatedAt: true,
                },
              },
            },
          },
          union: true,
        },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.driver.count({ where }),
    ]);

    // Attach latest validation state and rejection remarks
    const driverIds = drivers.map((d) => d.id);
    let valMap = new Map();
    if (driverIds.length > 0) {
      const valRequests = await prisma.validationRequest.findMany({
        where: {
          targetEntityId: { in: driverIds },
          entityType: 'DRIVER_ENROLMENT',
        },
        include: {
          steps: {
            orderBy: { decidedAt: 'desc' },
            take: 1,
            include: {
              reviewer: { select: { id: true, firstName: true, lastName: true, jobTitle: true } },
            },
          },
        },
        orderBy: { updatedAt: 'desc' },
      });
      for (const vr of valRequests) {
        if (!valMap.has(vr.targetEntityId)) {
          valMap.set(vr.targetEntityId, vr);
        }
      }
    }

    const items = drivers.map((d) => {
      const vr = valMap.get(d.id);
      const latestStep = vr?.steps?.[0];
      const isRejectedOrReturned =
        vr?.currentStatus === 'REJETE' || vr?.currentStatus === 'RETOURNE_POUR_CORRECTION';
      return {
        ...d,
        validationRequest: vr
          ? {
              id: vr.id,
              requestNumber: vr.requestNumber,
              status: vr.currentStatus,
              currentLevel: vr.currentLevel,
              latestComment: latestStep?.comment || null,
              latestAction: latestStep?.action || null,
              latestReviewer: latestStep?.reviewer
                ? `${latestStep.reviewer.firstName} ${latestStep.reviewer.lastName}`
                : null,
              decidedAt: latestStep?.decidedAt || null,
            }
          : null,
        rejectionReason: isRejectedOrReturned ? latestStep?.comment || null : null,
        rejectionReviewer: isRejectedOrReturned && latestStep?.reviewer
          ? `${latestStep.reviewer.firstName} ${latestStep.reviewer.lastName}`
          : null,
        rejectionDate: isRejectedOrReturned ? latestStep?.decidedAt || null : null,
      };
    });

    return {
      items,
      pagination: {
        page: safePage,
        limit: safeLimit,
        total,
        totalPages: Math.max(1, Math.ceil(total / safeLimit)),
      },
    };
  }

  /**
   * Get single Driver by ID with full details & documents
   */
  static async getDriverById(id, actorUser) {
    const driver = await prisma.driver.findUnique({
      where: { id },
      include: {
        person: { include: { commune: true, documents: true } },
        union: true,
      },
    });
    if (!driver) {
      throw new AppError('Conducteur introuvable.', 404, 'DRIVER_NOT_FOUND');
    }

    assertRegistrationScope(actorUser, driver.person?.communeId, 'dossier conducteur');

    const vr = await prisma.validationRequest.findFirst({
      where: {
        targetEntityId: driver.id,
        entityType: 'DRIVER_ENROLMENT',
      },
      include: {
        steps: {
          orderBy: { decidedAt: 'desc' },
          include: {
            reviewer: { select: { id: true, firstName: true, lastName: true, jobTitle: true } },
          },
        },
      },
      orderBy: { updatedAt: 'desc' },
    });
    const latestStep = vr?.steps?.[0];
    const isRejectedOrReturned =
      vr?.currentStatus === 'REJETE' || vr?.currentStatus === 'RETOURNE_POUR_CORRECTION';

    return {
      ...driver,
      validationRequest: vr
        ? {
            id: vr.id,
            requestNumber: vr.requestNumber,
            status: vr.currentStatus,
            currentLevel: vr.currentLevel,
            latestComment: latestStep?.comment || null,
            latestAction: latestStep?.action || null,
            latestReviewer: latestStep?.reviewer
              ? `${latestStep.reviewer.firstName} ${latestStep.reviewer.lastName}`
              : null,
            decidedAt: latestStep?.decidedAt || null,
          }
        : null,
      rejectionReason: isRejectedOrReturned ? latestStep?.comment || null : null,
      rejectionReviewer: isRejectedOrReturned && latestStep?.reviewer
        ? `${latestStep.reviewer.firstName} ${latestStep.reviewer.lastName}`
        : null,
      rejectionDate: isRejectedOrReturned ? latestStep?.decidedAt || null : null,
    };
  }

  /**
   * List Owners with Pagination and Commune Scope
   */
  static async listOwners({ page = 1, limit = 20, search = '', communeId = null, includeArchived = false, archivedOnly = false }, actorUser) {
    const safePage = Math.max(1, Number(page) || 1);
    const safeLimit = Math.min(200, Math.max(1, Number(limit) || 20));
    const isGlobal = isGlobalRegistrationAuthority(actorUser);
    if (!isGlobal && actorUser?.roles?.includes('CHEF_SERVICE') && !actorUser?.communeId) {
      return {
        items: [],
        pagination: { page: safePage, limit: safeLimit, total: 0, totalPages: 1 },
      };
    }
    const skip = (safePage - 1) * safeLimit;
    let filterCommuneId = undefined;
    const hasExplicitFilter = Boolean(communeId && String(communeId).toUpperCase() !== 'ALL');
    if (hasExplicitFilter) {
      filterCommuneId = await resolveCommuneId(communeId);
    }
    if (!isGlobal && actorUser.communeId) {
      filterCommuneId = actorUser.communeId;
    }

    const isIT = Boolean(actorUser?.roles?.includes('IT'));
    const archiveWhere = isIT && archivedOnly
      ? { isArchived: true }
      : isIT && includeArchived
      ? {}
      : { isArchived: false };

    const where = {
      ...archiveWhere,
      ...(filterCommuneId
        ? {
            person:
              hasExplicitFilter && (!actorUser.communeId || isGlobal)
                ? { communeId: filterCommuneId }
                : {
                    OR: [
                      { communeId: filterCommuneId },
                      { registeredByUserId: actorUser.id },
                    ],
                  },
          }
        : {}),
      ...(search
        ? {
            OR: [
              { businessName: { contains: search, mode: 'insensitive' } },
              { taxNumber: { contains: search, mode: 'insensitive' } },
              { person: { firstName: { contains: search, mode: 'insensitive' } } },
              { person: { lastName: { contains: search, mode: 'insensitive' } } },
              { person: { nin: { contains: search, mode: 'insensitive' } } },
              { person: { phoneNumber: { contains: search, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };

    const [owners, total] = await Promise.all([
      prisma.owner.findMany({
        where,
        skip,
        take: limit,
        include: {
          person: { include: { commune: true } },
          union: true,
          _count: { select: { vehicles: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.owner.count({ where }),
    ]);

    return {
      items: owners,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  /**
   * List Vehicles with Pagination and Scope
   */
  static async listVehicles({ page = 1, limit = 20, search = '', communeId = null, status = null, includeArchived = false, archivedOnly = false }, actorUser) {
    const safePage = Math.max(1, Number(page) || 1);
    const safeLimit = Math.min(200, Math.max(1, Number(limit) || 20));
    const skip = (safePage - 1) * safeLimit;
    let filterCommuneId = undefined;
    const isGlobal = isGlobalRegistrationAuthority(actorUser);
    if (!isGlobal && actorUser?.roles?.includes('CHEF_SERVICE') && !actorUser?.communeId) {
      return {
        items: [],
        pagination: { page: safePage, limit: safeLimit, total: 0, totalPages: 1 },
      };
    }
    const hasExplicitFilter = Boolean(communeId && String(communeId).toUpperCase() !== 'ALL');
    if (hasExplicitFilter) {
      filterCommuneId = await resolveCommuneId(communeId);
    }
    if (!isGlobal && actorUser.communeId) {
      filterCommuneId = actorUser.communeId;
    }

    const mappedStatus = mapEntityStatusFilter(status, true);
    const isIT = Boolean(actorUser?.roles?.includes('IT'));
    const archiveWhere = isIT && archivedOnly
      ? { isArchived: true }
      : isIT && includeArchived
      ? {}
      : { isArchived: false };

    const where = {
      ...archiveWhere,
      ...(mappedStatus ? { status: mappedStatus } : {}),
      ...(filterCommuneId
        ? {
            ...(hasExplicitFilter && (!actorUser.communeId || isGlobal)
              ? { owner: { person: { communeId: filterCommuneId } } }
              : {
                  OR: [
                    { owner: { person: { communeId: filterCommuneId } } },
                    { registeredByUserId: actorUser.id },
                  ],
                }),
          }
        : {}),
      ...(search
        ? {
            OR: [
              { plateNumber: { contains: search, mode: 'insensitive' } },
              { registrationCardNumber: { contains: search, mode: 'insensitive' } },
              { chassisVin: { contains: search, mode: 'insensitive' } },
              { atrNumber: { contains: search, mode: 'insensitive' } },
              { aotucLicenseNumber: { contains: search, mode: 'insensitive' } },
              { make: { contains: search, mode: 'insensitive' } },
              { model: { contains: search, mode: 'insensitive' } },
              { owner: { person: { firstName: { contains: search, mode: 'insensitive' } } } },
              { owner: { person: { lastName: { contains: search, mode: 'insensitive' } } } },
            ],
          }
        : {}),
    };

    const [vehicles, total] = await Promise.all([
      prisma.vehicle.findMany({
        where,
        skip,
        take: safeLimit,
        include: {
          owner: { include: { person: { include: { commune: true } } } },
          documents: {
            select: {
              id: true,
              fileName: true,
              originalName: true,
              mimeType: true,
              fileSizeBytes: true,
              fileHashSha256: true,
              category: true,
              status: true,
              statusNote: true,
              uploadedByUserId: true,
              personId: true,
              vehicleId: true,
              createdAt: true,
              updatedAt: true,
            },
          },
          assignments: {
            where: { isActive: true },
            include: { driver: { include: { person: true } }, transportLine: true },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.vehicle.count({ where }),
    ]);

    // Attach latest validation state and rejection remarks
    const vehicleIds = vehicles.map((v) => v.id);
    let valMap = new Map();
    if (vehicleIds.length > 0) {
      const valRequests = await prisma.validationRequest.findMany({
        where: {
          targetEntityId: { in: vehicleIds },
          entityType: 'VEHICLE_ENROLMENT',
        },
        include: {
          steps: {
            orderBy: { decidedAt: 'desc' },
            take: 1,
            include: {
              reviewer: { select: { id: true, firstName: true, lastName: true, jobTitle: true } },
            },
          },
        },
        orderBy: { updatedAt: 'desc' },
      });
      for (const vr of valRequests) {
        if (!valMap.has(vr.targetEntityId)) {
          valMap.set(vr.targetEntityId, vr);
        }
      }
    }

    const items = vehicles.map((v) => {
      const vr = valMap.get(v.id);
      const latestStep = vr?.steps?.[0];
      const isRejectedOrReturned =
        vr?.currentStatus === 'REJETE' || vr?.currentStatus === 'RETOURNE_POUR_CORRECTION';
      return {
        ...v,
        validationRequest: vr
          ? {
              id: vr.id,
              requestNumber: vr.requestNumber,
              status: vr.currentStatus,
              currentLevel: vr.currentLevel,
              latestComment: latestStep?.comment || null,
              latestAction: latestStep?.action || null,
              latestReviewer: latestStep?.reviewer
                ? `${latestStep.reviewer.firstName} ${latestStep.reviewer.lastName}`
                : null,
              decidedAt: latestStep?.decidedAt || null,
            }
          : null,
        rejectionReason: isRejectedOrReturned ? latestStep?.comment || null : null,
        rejectionReviewer: isRejectedOrReturned && latestStep?.reviewer
          ? `${latestStep.reviewer.firstName} ${latestStep.reviewer.lastName}`
          : null,
        rejectionDate: isRejectedOrReturned ? latestStep?.decidedAt || null : null,
      };
    });

    return {
      items,
      pagination: {
        page: safePage,
        limit: safeLimit,
        total,
        totalPages: Math.max(1, Math.ceil(total / safeLimit)),
      },
    };
  }

  /**
   * Get single Vehicle by ID with full details & documents
   */
  static async getVehicleById(id, actorUser) {
    const vehicle = await prisma.vehicle.findUnique({
      where: { id },
      include: {
        owner: { include: { person: { include: { commune: true } } } },
        documents: true,
        assignments: {
          where: { isActive: true },
          include: { driver: { include: { person: true } }, transportLine: true },
        },
        inspections: {
          orderBy: { createdAt: 'desc' },
          take: 5,
        },
      },
    });

    if (!vehicle) {
      throw new AppError('Véhicule introuvable.', 404, 'VEHICLE_NOT_FOUND');
    }

    assertRegistrationScope(actorUser, vehicle.owner?.person?.communeId, 'dossier véhicule');

    const vr = await prisma.validationRequest.findFirst({
      where: {
        targetEntityId: vehicle.id,
        entityType: 'VEHICLE_ENROLMENT',
      },
      include: {
        steps: {
          orderBy: { decidedAt: 'desc' },
          include: {
            reviewer: { select: { id: true, firstName: true, lastName: true, jobTitle: true } },
          },
        },
      },
      orderBy: { updatedAt: 'desc' },
    });
    const latestStep = vr?.steps?.[0];
    const isRejectedOrReturned =
      vr?.currentStatus === 'REJETE' || vr?.currentStatus === 'RETOURNE_POUR_CORRECTION';

    return {
      ...vehicle,
      validationRequest: vr
        ? {
            id: vr.id,
            requestNumber: vr.requestNumber,
            status: vr.currentStatus,
            currentLevel: vr.currentLevel,
            latestComment: latestStep?.comment || null,
            latestAction: latestStep?.action || null,
            latestReviewer: latestStep?.reviewer
              ? `${latestStep.reviewer.firstName} ${latestStep.reviewer.lastName}`
              : null,
            decidedAt: latestStep?.decidedAt || null,
          }
        : null,
      rejectionReason: isRejectedOrReturned ? latestStep?.comment || null : null,
      rejectionReviewer: isRejectedOrReturned && latestStep?.reviewer
        ? `${latestStep.reviewer.firstName} ${latestStep.reviewer.lastName}`
        : null,
      rejectionDate: isRejectedOrReturned ? latestStep?.decidedAt || null : null,
    };
  }

  /**
   * Update / correct an existing Driver dossier (identity, license, contact, commune, union).
   * Never allows direct operational status bypass; records full field diff in AuditLog.
   */
  static async updateDriver(id, data, actorUser) {
    const existing = await prisma.driver.findUnique({
      where: { id },
      include: { person: { include: { commune: true, documents: true } }, union: true },
    });
    if (!existing) {
      throw new AppError('Conducteur introuvable.', 404, 'DRIVER_NOT_FOUND');
    }

    if (existing.isArchived) {
      throw new AppError(
        'Modification impossible : ce conducteur est archivé et doit être restauré par IT au préalable.',
        400,
        'RECORD_ARCHIVED'
      );
    }

    assertRegistrationScope(actorUser, existing.person?.communeId, 'dossier conducteur');

    if (Array.isArray(data.documents) && data.documents.length > 0) {
      validateInlineDocuments(data.documents, actorUser.id);
      const existingDocsByCategory = new Map(
        (existing.person?.documents || []).map((doc) => [doc.category, doc])
      );
      validateRequiredDocuments(data.documents, null, 'Correction Chauffeur', {
        existingDocsByCategory,
      });
    }

    if (data.unionId) {
      const unionExists = await prisma.transportUnion.findUnique({ where: { id: data.unionId } });
      if (!unionExists) {
        throw new AppError('Syndicat spécifié introuvable.', 404, 'UNION_NOT_FOUND');
      }
    }

    let resolvedCommuneId = undefined;
    if (data.communeId !== undefined || data.commune !== undefined) {
      resolvedCommuneId = await resolveCommuneId(data.commune || data.communeId);
      if (
        !isGlobalRegistrationAuthority(actorUser) &&
        actorUser?.communeId &&
        resolvedCommuneId &&
        resolvedCommuneId !== actorUser.communeId
      ) {
        throw new AppError(
          'Accès refusé. Vous ne pouvez pas transférer ce dossier vers une autre commune.',
          403,
          'FORBIDDEN_COMMUNE_SCOPE'
        );
      }
    }

    const personUpdate = {};
    const driverUpdate = {};
    const previousValues = {};
    const newValues = {};

    const track = (key, prevVal, nextVal, targetObj, targetField = key) => {
      if (nextVal !== undefined && String(prevVal ?? '') !== String(nextVal ?? '')) {
        previousValues[key] = prevVal ?? null;
        newValues[key] = nextVal ?? null;
        targetObj[targetField] = nextVal;
      } else if (nextVal !== undefined) {
        targetObj[targetField] = nextVal;
      }
    };

    if (data.firstName !== undefined) {
      track('firstName', existing.person?.firstName, data.firstName.trim(), personUpdate);
    }
    if (data.lastName !== undefined) {
      track('lastName', existing.person?.lastName, data.lastName.trim(), personUpdate);
    }
    if (data.email !== undefined) {
      const cleanEmail = data.email ? data.email.trim() : null;
      track('email', existing.person?.email, cleanEmail, personUpdate);
    }
    if (data.address !== undefined) {
      const cleanAddress = data.address ? data.address.trim() : null;
      track('address', existing.person?.address, cleanAddress, personUpdate);
    }
    if (data.phoneNumber !== undefined) {
      const cleanPhone = normalizeGuineanPhone(data.phoneNumber);
      if (cleanPhone !== existing.person?.phoneNumber) {
        const phoneDup = await prisma.person.findFirst({
          where: { phoneNumber: cleanPhone, id: { not: existing.personId } },
        });
        if (phoneDup) {
          throw new AppError('Ce numéro de téléphone est déjà associé à une autre personne.', 409, 'DUPLICATE_PHONE');
        }
      }
      track('phoneNumber', existing.person?.phoneNumber, cleanPhone, personUpdate);
    }
    if (resolvedCommuneId !== undefined && resolvedCommuneId) {
      track('communeId', existing.person?.communeId, resolvedCommuneId, personUpdate);
    }

    if (data.nin !== undefined) {
      const cleanNin = data.nin && String(data.nin).trim() ? String(data.nin).trim().toUpperCase() : null;
      if (cleanNin && cleanNin !== existing.person?.nin) {
        const ninDup = await prisma.person.findFirst({
          where: { nin: cleanNin, id: { not: existing.personId } },
        });
        if (ninDup) {
          throw new AppError('Ce numéro NIM/NIN est déjà attribué à une autre personne.', 409, 'NIN_ALREADY_EXISTS');
        }
      }
      track('nin', existing.person?.nin, cleanNin, personUpdate);
    }
    if (data.unionId !== undefined) {
      track('unionId', existing.unionId, data.unionId || null, driverUpdate);
    }
    if (data.drivingLicenseNumber !== undefined) {
      const cleanLic =
        data.drivingLicenseNumber && String(data.drivingLicenseNumber).trim()
          ? String(data.drivingLicenseNumber).trim().toUpperCase()
          : null;
      if (cleanLic && cleanLic !== existing.drivingLicenseNumber) {
        const licDup = await prisma.driver.findFirst({
          where: { drivingLicenseNumber: cleanLic, id: { not: id } },
        });
        if (licDup) {
          throw new AppError('Ce numéro de permis de conduire est déjà attribué à un autre conducteur.', 409, 'DUPLICATE_LICENSE');
        }
      }
      track('drivingLicenseNumber', existing.drivingLicenseNumber, cleanLic, driverUpdate);
    }
    if (data.licenseCategory !== undefined) {
      track('licenseCategory', existing.licenseCategory, data.licenseCategory, driverUpdate);
    }
    if (data.transportSector !== undefined) {
      const matched = data.transportSector ? matchTransportSector(data.transportSector) : null;
      track('transportSector', existing.transportSector, matched ? matched.code : null, driverUpdate);
    }
    if (data.licenseExpirationDate !== undefined) {
      const nextExp =
        data.licenseExpirationDate && String(data.licenseExpirationDate).trim()
          ? new Date(data.licenseExpirationDate)
          : null;
      track(
        'licenseExpirationDate',
        existing.licenseExpirationDate?.toISOString?.() || null,
        nextExp ? nextExp.toISOString() : null,
        driverUpdate
      );
      driverUpdate.licenseExpirationDate = nextExp;
    }
    if (data.emergencyContactName !== undefined) {
      track('emergencyContactName', existing.emergencyContactName, data.emergencyContactName ? data.emergencyContactName.trim() : null, driverUpdate);
    }
    if (data.emergencyContactPhone !== undefined) {
      const cleanEmg = data.emergencyContactPhone ? normalizeGuineanPhone(data.emergencyContactPhone) : null;
      const effectivePhone = personUpdate.phoneNumber || existing.person?.phoneNumber;
      if (cleanEmg && effectivePhone && cleanEmg === effectivePhone) {
        throw new AppError("Le numéro d'urgence doit être différent du numéro de téléphone principal.", 400, 'SAME_EMERGENCY_PHONE');
      }
      track('emergencyContactPhone', existing.emergencyContactPhone, cleanEmg, driverUpdate);
    }
    if (data.emergencyContactRelation !== undefined) {
      track('emergencyContactRelation', existing.emergencyContactRelation, data.emergencyContactRelation ? data.emergencyContactRelation.trim() : null, driverUpdate);
    }

    const updated = await prisma.$transaction(async (tx) => {
      if (Object.keys(personUpdate).length > 0) {
        await tx.person.update({
          where: { id: existing.personId },
          data: personUpdate,
        });
      }
      if (personUpdate.communeId && tx.validationRequest) {
        await tx.validationRequest.updateMany({
          where: {
            targetEntityId: id,
            entityType: 'DRIVER_ENROLMENT',
            currentStatus: { in: ['BROUILLON', 'SOUMIS_NIVEAU2', 'EN_ATTENTE_NIVEAU3', 'RETOURNE_POUR_CORRECTION'] },
          },
          data: { communeId: personUpdate.communeId },
        });
      }
      if (Array.isArray(data.documents) && data.documents.length > 0) {
        await saveInlineDocuments(data.documents, {
          actorUserId: actorUser.id,
          personId: existing.personId,
          db: tx,
        });
        newValues.documentsUpdated = data.documents.map((d) => `${d.category}:${d.status || 'VALIDE'}`);
      }
      if (data.resubmit) {
        await resubmitValidationRequestIfRequested(tx, {
          entityType: 'DRIVER_ENROLMENT',
          targetEntityId: id,
          actorUserId: actorUser.id,
          comment: data.correctionReason,
        });
        newValues.resubmitted = true;
      }
      return tx.driver.update({
        where: { id },
        data: driverUpdate,
        include: {
          person: {
            include: {
              commune: true,
              documents: {
                select: {
                  id: true,
                  fileName: true,
                  originalName: true,
                  mimeType: true,
                  fileSizeBytes: true,
                  fileHashSha256: true,
                  category: true,
                  status: true,
                  statusNote: true,
                  uploadedByUserId: true,
                  personId: true,
                  vehicleId: true,
                  createdAt: true,
                  updatedAt: true,
                },
              },
            },
          },
          union: true,
        },
      });
    }, { maxWait: 10000, timeout: 25000 });

    try {
      await prisma.auditLog.create({
        data: {
          actorId: actorUser.id,
          action: Object.keys(newValues).length > 0 ? 'DRIVER_CORRECTED' : 'DRIVER_UPDATED',
          targetModule: 'REGISTRATION',
          targetRecordId: id,
          previousValues,
          newValues,
          reason: data.correctionReason ? data.correctionReason.trim() : null,
        },
      });
    } catch (_) {}

    return updated;
  }

  /**
   * Update / correct an existing Owner dossier (including person fields & union affiliation)
   */
  static async updateOwner(id, data, actorUser) {
    const existing = await prisma.owner.findUnique({
      where: { id },
      include: { person: { include: { commune: true, documents: true } }, union: true },
    });
    if (!existing) {
      throw new AppError('Propriétaire introuvable.', 404, 'OWNER_NOT_FOUND');
    }

    if (existing.isArchived) {
      throw new AppError(
        'Modification impossible : ce propriétaire est archivé et doit être restauré par IT au préalable.',
        400,
        'RECORD_ARCHIVED'
      );
    }

    assertRegistrationScope(actorUser, existing.person?.communeId, 'dossier propriétaire');

    if (Array.isArray(data.documents) && data.documents.length > 0) {
      validateInlineDocuments(data.documents, actorUser.id);
      const existingDocsByCategory = new Map(
        (existing.person?.documents || []).map((doc) => [doc.category, doc])
      );
      validateRequiredDocuments(data.documents, null, 'Correction Propriétaire', {
        existingDocsByCategory,
      });
    }

    if (data.unionId) {
      const unionExists = await prisma.transportUnion.findUnique({ where: { id: data.unionId } });
      if (!unionExists) {
        throw new AppError('Syndicat spécifié introuvable.', 404, 'UNION_NOT_FOUND');
      }
    }

    let resolvedCommuneId = undefined;
    if (data.communeId !== undefined || data.commune !== undefined) {
      resolvedCommuneId = await resolveCommuneId(data.commune || data.communeId);
      if (
        !isGlobalRegistrationAuthority(actorUser) &&
        actorUser?.communeId &&
        resolvedCommuneId &&
        resolvedCommuneId !== actorUser.communeId
      ) {
        throw new AppError(
          'Accès refusé. Vous ne pouvez pas transférer ce dossier vers une autre commune.',
          403,
          'FORBIDDEN_COMMUNE_SCOPE'
        );
      }
    }

    const ownerUpdate = {};
    const personUpdate = {};
    const previousValues = {};
    const newValues = {};

    const track = (key, prevVal, nextVal, targetObj, targetField = key) => {
      if (nextVal !== undefined && String(prevVal ?? '') !== String(nextVal ?? '')) {
        previousValues[key] = prevVal ?? null;
        newValues[key] = nextVal ?? null;
        targetObj[targetField] = nextVal;
      } else if (nextVal !== undefined) {
        targetObj[targetField] = nextVal;
      }
    };

    if (data.firstName !== undefined) track('firstName', existing.person?.firstName, data.firstName.trim(), personUpdate);
    if (data.lastName !== undefined) track('lastName', existing.person?.lastName, data.lastName.trim(), personUpdate);
    if (data.email !== undefined) track('email', existing.person?.email, data.email ? data.email.trim() : null, personUpdate);
    if (data.address !== undefined) track('address', existing.person?.address, data.address ? data.address.trim() : null, personUpdate);
    if (data.phoneNumber !== undefined) {
      const cleanPhone = normalizeGuineanPhone(data.phoneNumber);
      if (cleanPhone !== existing.person?.phoneNumber) {
        const dup = await prisma.person.findFirst({ where: { phoneNumber: cleanPhone, id: { not: existing.personId } } });
        if (dup) throw new AppError('Ce numéro de téléphone est déjà attribué.', 409, 'DUPLICATE_PHONE');
      }
      track('phoneNumber', existing.person?.phoneNumber, cleanPhone, personUpdate);
    }
    if (resolvedCommuneId) track('communeId', existing.person?.communeId, resolvedCommuneId, personUpdate);

    if (data.unionId !== undefined) track('unionId', existing.unionId, data.unionId || null, ownerUpdate);
    if (data.ownerType !== undefined) track('ownerType', existing.ownerType, data.ownerType, ownerUpdate);
    if (data.businessName !== undefined) track('businessName', existing.businessName, data.businessName ? data.businessName.trim() : null, ownerUpdate);
    if (data.taxNumber !== undefined) track('taxNumber', existing.taxNumber, data.taxNumber ? data.taxNumber.trim() : null, ownerUpdate);

    const updated = await prisma.$transaction(async (tx) => {
      if (Object.keys(personUpdate).length > 0) {
        await tx.person.update({
          where: { id: existing.personId },
          data: personUpdate,
        });
      }
      if (personUpdate.communeId && tx.validationRequest) {
        await tx.validationRequest.updateMany({
          where: {
            targetEntityId: id,
            entityType: 'OWNER_ENROLMENT',
            currentStatus: { in: ['BROUILLON', 'SOUMIS_NIVEAU2', 'EN_ATTENTE_NIVEAU3', 'RETOURNE_POUR_CORRECTION'] },
          },
          data: { communeId: personUpdate.communeId },
        });
      }
      if (Array.isArray(data.documents) && data.documents.length > 0) {
        await saveInlineDocuments(data.documents, {
          actorUserId: actorUser.id,
          personId: existing.personId,
          db: tx,
        });
        newValues.documentsUpdated = data.documents.map((d) => `${d.category}:${d.status || 'VALIDE'}`);
      }
      if (data.resubmit) {
        await resubmitValidationRequestIfRequested(tx, {
          entityType: 'OWNER_ENROLMENT',
          targetEntityId: id,
          actorUserId: actorUser.id,
          comment: data.correctionReason,
        });
        newValues.resubmitted = true;
      }
      return tx.owner.update({
        where: { id },
        data: ownerUpdate,
        include: {
          person: {
            include: {
              commune: true,
              documents: true,
            },
          },
          union: true,
          _count: { select: { vehicles: true } },
        },
      });
    }, { maxWait: 10000, timeout: 25000 });

    try {
      await prisma.auditLog.create({
        data: {
          actorId: actorUser.id,
          action: Object.keys(newValues).length > 0 ? 'OWNER_CORRECTED' : 'OWNER_UPDATED',
          targetModule: 'REGISTRATION',
          targetRecordId: id,
          previousValues,
          newValues,
          reason: data.correctionReason ? data.correctionReason.trim() : null,
        },
      });
    } catch (_) {}

    return updated;
  }

  /**
   * Update / correct an existing Vehicle dossier (plate, registration card, VIN, ATR, attributes, driver, commune).
   * Never allows bypassing operational status or overriding generated AOTUC license numbers.
   */
  static async updateVehicle(id, data, actorUser) {
    const existing = await prisma.vehicle.findUnique({
      where: { id },
      include: {
        owner: { include: { person: { include: { commune: true } } } },
        assignments: { where: { isActive: true } },
        documents: true,
      },
    });
    if (!existing) {
      throw new AppError('Véhicule introuvable.', 404, 'VEHICLE_NOT_FOUND');
    }

    if (existing.isArchived) {
      throw new AppError(
        'Modification impossible : ce véhicule est archivé et doit être restauré par IT au préalable.',
        400,
        'RECORD_ARCHIVED'
      );
    }

    assertRegistrationScope(actorUser, existing.owner?.person?.communeId, 'dossier véhicule');

    if (Array.isArray(data.documents) && data.documents.length > 0) {
      validateInlineDocuments(data.documents, actorUser.id);
      const existingDocsByCategory = new Map(
        (existing.documents || []).map((doc) => [doc.category, doc])
      );
      validateRequiredDocuments(data.documents, null, 'Correction Véhicule', {
        existingDocsByCategory,
      });
    }

    let resolvedCommuneId = undefined;
    if (data.communeId !== undefined || data.commune !== undefined) {
      resolvedCommuneId = await resolveCommuneId(data.commune || data.communeId);
      if (
        !isGlobalRegistrationAuthority(actorUser) &&
        actorUser?.communeId &&
        resolvedCommuneId &&
        resolvedCommuneId !== actorUser.communeId
      ) {
        throw new AppError(
          'Accès refusé. Vous ne pouvez pas transférer ce véhicule vers une autre commune.',
          403,
          'FORBIDDEN_COMMUNE_SCOPE'
        );
      }
    }

    const vehicleUpdate = {};
    const previousValues = {};
    const newValues = {};

    const track = (key, prevVal, nextVal) => {
      if (nextVal !== undefined && String(prevVal ?? '') !== String(nextVal ?? '')) {
        previousValues[key] = prevVal ?? null;
        newValues[key] = nextVal ?? null;
        vehicleUpdate[key] = nextVal;
      } else if (nextVal !== undefined) {
        vehicleUpdate[key] = nextVal;
      }
    };

    if (data.plateNumber !== undefined) {
      const cleanedPlate = normalizeVehiclePlate(data.plateNumber);
      const plateVariants = buildIdentifierVariants(cleanedPlate);
      if (cleanedPlate !== existing.plateNumber) {
        const dup = await prisma.vehicle.findFirst({
          where: {
            ...(plateVariants.length > 1 ? { plateNumber: { in: plateVariants } } : { plateNumber: cleanedPlate }),
            id: { not: id },
          },
        });
        if (dup) throw new AppError('Ce numéro d immatriculation est déjà attribué à un autre véhicule.', 409, 'DUPLICATE_PLATE');
      }
      track('plateNumber', existing.plateNumber, cleanedPlate);
    }

    if (data.chassisVin !== undefined) {
      const cleanedVin = data.chassisVin.trim().toUpperCase();
      if (cleanedVin !== existing.chassisVin) {
        const dup = await prisma.vehicle.findFirst({ where: { chassisVin: cleanedVin, id: { not: id } } });
        if (dup) throw new AppError('Ce numéro de châssis (VIN) est déjà attribué à un autre véhicule.', 409, 'DUPLICATE_VIN');
      }
      track('chassisVin', existing.chassisVin, cleanedVin);
    }

    if (data.atrNumber !== undefined) {
      const cleanedAtr = data.atrNumber && String(data.atrNumber).trim() ? String(data.atrNumber).trim().toUpperCase() : null;
      const atrVariants = cleanedAtr ? buildIdentifierVariants(cleanedAtr) : [];
      if (cleanedAtr && cleanedAtr !== existing.atrNumber) {
        const dup = await prisma.vehicle.findFirst({
          where: {
            ...(atrVariants.length > 1 ? { atrNumber: { in: atrVariants } } : { atrNumber: cleanedAtr }),
            id: { not: id },
          },
        });
        if (dup) throw new AppError('Ce numéro ATR est déjà attribué à un autre véhicule.', 409, 'DUPLICATE_ATR');
      }
      track('atrNumber', existing.atrNumber, cleanedAtr);
    }

    if (data.registrationCardNumber !== undefined) {
      const cleanedCard =
        data.registrationCardNumber && String(data.registrationCardNumber).trim()
          ? String(data.registrationCardNumber).trim().toUpperCase()
          : null;
      const cardVariants = cleanedCard ? buildIdentifierVariants(cleanedCard) : [];
      if (cleanedCard && cleanedCard !== existing.registrationCardNumber) {
        const dup = await prisma.vehicle.findFirst({
          where: {
            ...(cardVariants.length > 1 ? { registrationCardNumber: { in: cardVariants } } : { registrationCardNumber: cleanedCard }),
            id: { not: id },
          },
        });
        if (dup) throw new AppError('Ce numéro de carte grise est déjà attribué à un autre véhicule.', 409, 'DUPLICATE_REGISTRATION_CARD');
      }
      track('registrationCardNumber', existing.registrationCardNumber, cleanedCard);
    }
    if (data.vehicleType !== undefined) track('vehicleType', existing.vehicleType, data.vehicleType);
    if (data.make !== undefined) track('make', existing.make, data.make.trim());
    if (data.model !== undefined) track('model', existing.model, data.model.trim());
    if (data.year !== undefined) track('year', existing.year, data.year ?? null);
    if (data.seatingCapacity !== undefined) track('seatingCapacity', existing.seatingCapacity, data.seatingCapacity ?? null);

    if (data.driverId !== undefined && data.driverId) {
      const driverExists = await prisma.driver.findUnique({ where: { id: data.driverId } });
      if (!driverExists) {
        throw new AppError('Chauffeur titulaire spécifié introuvable.', 404, 'DRIVER_NOT_FOUND');
      }
    }

    const existingActiveDriverId = existing.assignments?.[0]?.driverId || null;
    const driverChanged =
      data.driverId !== undefined && String(data.driverId || '') !== String(existingActiveDriverId || '');
    if (driverChanged) {
      previousValues.driverId = existingActiveDriverId;
      newValues.driverId = data.driverId || null;
    }
    if (resolvedCommuneId && resolvedCommuneId !== existing.owner?.person?.communeId) {
      previousValues.communeId = existing.owner?.person?.communeId || null;
      newValues.communeId = resolvedCommuneId;
    }

    const updated = await prisma.$transaction(async (tx) => {
      if (resolvedCommuneId && existing.owner?.personId) {
        await tx.person.update({
          where: { id: existing.owner.personId },
          data: { communeId: resolvedCommuneId },
        });
        if (tx.validationRequest) {
          await tx.validationRequest.updateMany({
            where: {
              targetEntityId: id,
              entityType: 'VEHICLE_ENROLMENT',
              currentStatus: { in: ['BROUILLON', 'SOUMIS_NIVEAU2', 'EN_ATTENTE_NIVEAU3', 'RETOURNE_POUR_CORRECTION'] },
            },
            data: { communeId: resolvedCommuneId },
          });
        }
      }

      if (driverChanged) {
        await tx.vehicleAssignment.updateMany({
          where: { vehicleId: id, isActive: true },
          data: { isActive: false, endDate: new Date() },
        });
        if (data.driverId) {
          await tx.vehicleAssignment.create({
            data: {
              vehicleId: id,
              driverId: data.driverId,
              transportLineId: data.transportLineId || existing.assignments?.[0]?.transportLineId || null,
              assignedBy: actorUser.id,
              isActive: true,
            },
          });
        }
      }

      if (Array.isArray(data.documents) && data.documents.length > 0) {
        await saveInlineDocuments(data.documents, {
          actorUserId: actorUser.id,
          vehicleId: id,
          db: tx,
        });
        newValues.documentsUpdated = data.documents.map((d) => `${d.category}:${d.status || 'VALIDE'}`);
      }
      if (data.resubmit) {
        await resubmitValidationRequestIfRequested(tx, {
          entityType: 'VEHICLE_ENROLMENT',
          targetEntityId: id,
          actorUserId: actorUser.id,
          comment: data.correctionReason,
        });
        newValues.resubmitted = true;
      }

      return tx.vehicle.update({
        where: { id },
        data: vehicleUpdate,
        include: {
          owner: { include: { person: { include: { commune: true } } } },
          documents: {
            select: {
              id: true,
              fileName: true,
              originalName: true,
              mimeType: true,
              fileSizeBytes: true,
              fileHashSha256: true,
              category: true,
              status: true,
              statusNote: true,
              uploadedByUserId: true,
              personId: true,
              vehicleId: true,
              createdAt: true,
              updatedAt: true,
            },
          },
          assignments: {
            where: { isActive: true },
            include: { driver: { include: { person: true } }, transportLine: true },
          },
        },
      });
    }, { maxWait: 10000, timeout: 25000 });

    try {
      await prisma.auditLog.create({
        data: {
          actorId: actorUser.id,
          action: Object.keys(newValues).length > 0 ? 'VEHICLE_CORRECTED' : 'VEHICLE_UPDATED',
          targetModule: 'REGISTRATION',
          targetRecordId: id,
          previousValues,
          newValues,
          reason: data.correctionReason ? data.correctionReason.trim() : null,
        },
      });
    } catch (_) {}

    return updated;
  }
}

export default RegistrationService;
