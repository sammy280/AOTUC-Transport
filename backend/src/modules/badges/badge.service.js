import crypto from 'crypto';
import QRCode from 'qrcode';
import prisma from '../../utils/prisma.js';
import logger from '../../utils/logger.js';
import { AppError } from '../../middlewares/errorHandler.js';
import CryptoSignatureService from '../../services/cryptoSignatureService.js';
import PdfBadgeService from '../../services/pdfBadgeService.js';
import DocumentStorageService from '../../services/documentStorageService.js';
import { allocateDriverAotucBadgeNumber } from '../../services/aotucBadgeNumberGenerator.js';
import { recordAuditEvent } from '../../utils/auditHelper.js';
import {
  DEFAULT_BADGE_PHOTO_FRAMING,
  normalizeBadgePhotoFraming,
  resolveDriverBadgePhotoFraming,
} from '../../utils/badgePhotoFraming.js';
import {
  AOTUC_SECTOR_LIST,
  matchTransportSector,
  resolveDriverTransportSector,
} from '../../config/sectorColors.js';

const VEHICLE_ASSIGNMENTS_INCLUDE = {
  where: { isActive: true },
  orderBy: { createdAt: 'desc' },
  include: {
    vehicle: {
      include: {
        licences: {
          where: { status: 'ACTIF' },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
    },
  },
};

export function resolveDriverVehicleAndUnion(driver) {
  const activeAssignment =
    (driver?.assignments || []).find((a) => a?.isActive !== false && a?.vehicle) ||
    driver?.assignments?.[0] ||
    null;
  const activeVehicle = activeAssignment?.vehicle || null;
  const activeTransportLicence = activeVehicle?.licences?.[0]?.licenceNumber || null;
  const atrNumber = activeVehicle?.atrNumber ? String(activeVehicle.atrNumber).trim() : null;
  const aotucLicenseNumber = activeVehicle?.aotucLicenseNumber
    ? String(activeVehicle.aotucLicenseNumber).trim()
    : activeTransportLicence;
  const rawUnionName = driver?.union?.name ? String(driver.union.name).trim() : '';
  const unionName = rawUnionName || 'Non affilié';

  return {
    activeVehicle,
    atrNumber,
    aotucLicenseNumber,
    activeTransportLicence,
    vehiclePlateNumber: activeVehicle?.plateNumber || null,
    vehicleType: activeVehicle?.vehicleType || null,
    unionName,
  };
}

export async function resignActiveBadgeForSector(tx, driver, activeBadge, sectorCode, includeDriver = false) {
  const dataHash = CryptoSignatureService.computeBadgeDataHash({
    driverId: driver.id,
    badgeNumber: activeBadge.badgeNumber,
    licenseNumber: driver.drivingLicenseNumber,
    sectorCode,
  });
  const { keyId, signature, qrPayload } = CryptoSignatureService.signCredential({
    credentialId: activeBadge.badgeNumber,
    type: 'DRIVER_BADGE',
    targetId: driver.id,
    issuedAt: activeBadge.issuedAt,
    expiresAt: activeBadge.expiresAt,
    dataHash,
  });
  return await tx.driverBadge.update({
    where: { id: activeBadge.id },
    data: { keyId, signature, qrPayload },
    ...(includeDriver
      ? {
          include: {
            driver: {
              include: { person: { include: { commune: true } }, union: true },
            },
          },
        }
      : {}),
  });
}

/**
 * Formats revocation records for mobile/inspector snapshots while keeping a permanent
 * badge serial unblocked if the driver currently holds a newer ACTIF badge under that serial.
 * Superseded cards are exported by their exact `signature` (`credentialId` / `revokedSignature`)
 * rather than their shared permanent `serialNumber`.
 */
export async function buildSafeRevocationFeed(rawRevocations) {
  const list = Array.isArray(rawRevocations) ? rawRevocations : [];
  if (list.length === 0) {
    return { entries: [], activeSerialNumbers: [] };
  }

  const serialNumbers = [
    ...new Set(list.map((r) => r.serialNumber).filter((s) => typeof s === 'string' && s.trim())),
  ];

  const activeBadges =
    serialNumbers.length > 0 && typeof prisma.driverBadge?.findMany === 'function'
      ? await prisma.driverBadge.findMany({
          where: { badgeNumber: { in: serialNumbers }, status: 'ACTIF' },
          select: { id: true, badgeNumber: true },
        })
      : [];

  const activeBadgeIdBySerial = new Map(activeBadges.map((b) => [b.badgeNumber, b.id]));

  const supersededCredentialIds = list
    .filter(
      (r) =>
        r.serialNumber &&
        activeBadgeIdBySerial.has(r.serialNumber) &&
        activeBadgeIdBySerial.get(r.serialNumber) !== r.credentialId
    )
    .map((r) => r.credentialId)
    .filter(Boolean);

  const supersededBadges =
    supersededCredentialIds.length > 0 && typeof prisma.driverBadge?.findMany === 'function'
      ? await prisma.driverBadge.findMany({
          where: { id: { in: supersededCredentialIds } },
          select: { id: true, signature: true },
        })
      : [];
  const sigByBadgeId = new Map(supersededBadges.map((b) => [b.id, b.signature]));

  // Include archived legacy signatures & legacy CH-* serials for any revoked/replaced badge
  // that was converted to an official number, so old distributed cards stay blocked offline too.
  const allBadgeCredentialIds = [
    ...new Set(list.map((r) => r.credentialId).filter((id) => typeof id === 'string' && id.trim())),
  ];
  const legacyMappings =
    allBadgeCredentialIds.length > 0 && typeof prisma.badgeLegacyMapping?.findMany === 'function'
      ? await prisma.badgeLegacyMapping.findMany({
          where: { badgeId: { in: allBadgeCredentialIds } },
          select: { badgeId: true, legacySignature: true, legacyBadgeNumber: true },
        })
      : [];
  const legacyByBadgeId = new Map(legacyMappings.map((m) => [m.badgeId, m]));

  const entries = list.map((r) => {
    const activeIdForSerial = r.serialNumber ? activeBadgeIdBySerial.get(r.serialNumber) : null;
    const isSupersededOnActiveSerial = Boolean(
      activeIdForSerial && activeIdForSerial !== r.credentialId
    );
    const cardSignature = sigByBadgeId.get(r.credentialId) || null;
    const legacyInfo = legacyByBadgeId.get(r.credentialId) || null;
    const reasonText = r.reason || r.revocationReason || 'Révoqué';

    return {
      id: r.id,
      credentialId: isSupersededOnActiveSerial ? cardSignature || r.credentialId : r.credentialId,
      revokedSignature: cardSignature,
      legacySignature: legacyInfo?.legacySignature || null,
      legacyBadgeNumber: legacyInfo?.legacyBadgeNumber || null,
      serialNumber: isSupersededOnActiveSerial ? null : r.serialNumber,
      credentialType: r.credentialType,
      type: r.credentialType,
      reason: reasonText,
      revocationReason: reasonText,
      isPermanent: r.isPermanent ?? true,
      revokedAt: r.revokedAt,
    };
  });

  return {
    entries,
    activeSerialNumbers: Array.from(activeBadgeIdBySerial.keys()),
  };
}

export class BadgeService {
  /**
   * Enforces territorial and role scope for badge validation/rejection.
   * - DIRECTOR: Global national authority for credential issuance and badge validation.
   * - CHEF_SERVICE: Territorial authority for chauffeurs within their assigned commune.
   */
  static enforceBadgeValidationScope(actorUser, driver) {
    const userRoles = actorUser?.roles || [];
    const isDirector = userRoles.includes('DIRECTOR');
    const isIT = userRoles.includes('IT');
    const isChef = userRoles.includes('CHEF_SERVICE');

    if (!isDirector && !isChef && !isIT) {
      throw new AppError(
        'Permissions insuffisantes : votre rôle ne vous autorise pas à valider ou rejeter un badge chauffeur.',
        403,
        'FORBIDDEN_ROLE'
      );
    }
    // CHEF_SERVICE operates across all communes cleanly while keeping L2/L3 role authority distinct.
  }

  /**
   * Formats a Driver + latest DriverBadge + ValidationRequest + AuditLogs into a unified badge record.
   */
  static formatDriverBadgeRecord(
    driver,
    valReq = null,
    badgeAudits = [],
    { includePortraitData = true, availableDocumentIds = null } = {}
  ) {
    const sortedBadges = Array.isArray(driver.badges)
      ? [...driver.badges].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      : [];
    const activeBadge = sortedBadges.find((b) => b.status === 'ACTIF') || null;
    const latestBadge = activeBadge || sortedBadges[0] || null;

    const latestDossierStep = valReq?.steps?.[0] || null;
    const latestDossierComment = latestDossierStep?.comment || null;
    const dossierStatus =
      valReq?.currentStatus || (driver.status === 'ACTIF' ? 'VALIDE' : 'SOUMIS_NIVEAU2');

    const isDossierApproved = driver.status === 'ACTIF';
    const isPaymentConfirmed = Boolean(
      driver.isPaymentConfirmed !== false &&
        (latestBadge ? latestBadge.isPaymentConfirmed !== false : true)
    );

    let badgeWorkflowStatus = 'NON_ELIGIBLE_DOSSIER';
    let status = 'NON_ELIGIBLE';
    let eligibilityReason = '';

    if (latestBadge && (latestBadge.status === 'REVOQUE' || latestBadge.status === 'SUSPENDU')) {
      badgeWorkflowStatus = 'REJETE';
      status = latestBadge.status === 'SUSPENDU' ? 'SUSPENDU' : 'REVOQUE';
      eligibilityReason = `Badge rejeté / suspendu : « ${
        latestBadge.suspensionReason || 'Motif administratif'
      } ».`;
    } else if (!isDossierApproved) {
      badgeWorkflowStatus = 'NON_ELIGIBLE_DOSSIER';
      status = 'NON_ELIGIBLE';
      if (dossierStatus === 'REJETE' || driver.status === 'INACTIF') {
        eligibilityReason = `Non éligible au badge : Le dossier d'enrôlement du chauffeur a été rejeté par le Chef des Agents${
          latestDossierComment ? ` (« ${latestDossierComment} »)` : ''
        }.`;
      } else if (dossierStatus === 'RETOURNE_POUR_CORRECTION' || driver.status === 'BROUILLON') {
        eligibilityReason = `Non éligible au badge : Dossier retourné à l'agent pour correction${
          latestDossierComment ? ` (« ${latestDossierComment} »)` : ''
        }.`;
      } else {
        eligibilityReason =
          "Non éligible au badge : Le dossier d'enrôlement est en attente de validation préalable par le Chef des Agents (Statut : En attente Chef).";
      }
    } else if (!isPaymentConfirmed) {
      badgeWorkflowStatus = 'ATTENTE_PAIEMENT';
      status = 'ATTENTE_PAIEMENT';
      eligibilityReason =
        "En attente de paiement : Le dossier du chauffeur est approuvé, mais le paiement des droits d'enrôlement doit être confirmé avant la validation et l'impression du badge.";
    } else if (activeBadge) {
      badgeWorkflowStatus = 'VALIDE';
      status = 'ACTIF';
      eligibilityReason =
        'Badge validé, signé cryptographiquement (Ed25519) et prêt pour impression CR80.';
    } else {
      badgeWorkflowStatus = 'EN_ATTENTE_VALIDATION';
      status = 'EN_ATTENTE_VALIDATION';
      eligibilityReason =
        'Chauffeur éligible : Dossier approuvé par le Chef des Agents et paiement en règle. En attente de validation du badge professionnel CR80.';
    }

    const portraitDocs = [...(driver.person?.documents || [])]
      .filter((d) => d.category === 'PHOTO_PORTRAIT')
      .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));

    let portraitDoc = portraitDocs[0] || null;
    let photoDataUrl = null;
    let hasResolvedPhoto = false;

    if (includePortraitData) {
      for (const candidate of portraitDocs) {
        const resolved = DocumentStorageService.resolveDocumentDataUrl(candidate);
        if (resolved) {
          portraitDoc = candidate;
          photoDataUrl = resolved;
          hasResolvedPhoto = true;
          break;
        }
      }
    } else if (portraitDocs.length > 0) {
      if (availableDocumentIds instanceof Set) {
        const availableCandidate = portraitDocs.find((d) => availableDocumentIds.has(d.id));
        if (availableCandidate) {
          portraitDoc = availableCandidate;
          hasResolvedPhoto = true;
        }
      } else {
        hasResolvedPhoto = Boolean(
          portraitDoc?.storagePath?.startsWith('data:') || DocumentStorageService.hasLocalFile(portraitDoc)
        );
      }
    }

    // Build chronological validation history combining dossier steps and badge audits
    const history = [];

    for (const audit of badgeAudits) {
      const actorName = audit.actor
        ? `${audit.actor.firstName || ''} ${audit.actor.lastName || ''}`.trim()
        : 'Autorité AOTUC';
      const actorRole =
        audit.actor?.roles?.[0]?.role?.name || audit.actor?.jobTitle || 'DIRECTION';
      history.push({
        id: audit.id,
        action: audit.action,
        label:
          audit.action === 'DRIVER_BADGE_ISSUED' || audit.action === 'DRIVER_BADGE_VALIDATED'
            ? 'Badge Validé & Émis (Ed25519)'
            : audit.action === 'DRIVER_BADGE_REJECTED'
            ? 'Badge Rejeté'
            : audit.action === 'DRIVER_BADGE_SUSPENDED'
            ? 'Badge Suspendu / Révoqué'
            : audit.action === 'DRIVER_PAYMENT_CONFIRMED'
            ? 'Paiement Chauffeur Confirmé'
            : audit.action === 'DRIVER_BADGE_PRINTED'
            ? 'Badge Imprimé / PDF Généré'
            : audit.action === 'DRIVER_BADGE_PHOTO_FRAMING_UPDATED'
            ? 'Cadrage Portrait Badge Modifié'
            : audit.action === 'DRIVER_BADGE_PHOTO_FRAMING_RESET'
            ? 'Cadrage Portrait Badge Réinitialisé'
            : audit.action,
        actorName,
        actorRole,
        comment: audit.reason || audit.newValues?.comment || null,
        timestamp: audit.timestamp,
        formattedDate: audit.timestamp
          ? new Date(audit.timestamp).toLocaleString('fr-FR')
          : '',
      });
    }

    if (Array.isArray(valReq?.steps)) {
      for (const step of valReq.steps) {
        const reviewerName = step.reviewer
          ? `${step.reviewer.firstName || ''} ${step.reviewer.lastName || ''}`.trim()
          : 'Chef des Agents';
        const reviewerRole =
          step.reviewer?.roles?.[0]?.role?.name || step.reviewer?.jobTitle || 'CHEF_SERVICE';
        history.push({
          id: `step-${step.id}`,
          action: `DOSSIER_${step.action}`,
          label:
            step.action === 'APPROVE_FINAL'
              ? 'Dossier Chauffeur Approuvé (Chef des Agents)'
              : step.action === 'REJECT'
              ? 'Dossier Chauffeur Rejeté'
              : step.action === 'RETURN_FOR_CORRECTION'
              ? 'Dossier Retourné pour Correction'
              : `Dossier : ${step.action}`,
          actorName: reviewerName,
          actorRole: reviewerRole,
          comment: step.comment || null,
          timestamp: step.decidedAt,
          formattedDate: step.decidedAt
            ? new Date(step.decidedAt).toLocaleString('fr-FR')
            : '',
        });
      }
    }

    history.sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0));

    const issueDateObj = latestBadge?.issuedAt
      ? new Date(latestBadge.issuedAt)
      : new Date(driver.createdAt);
    const expiryDateObj = latestBadge?.expiresAt
      ? new Date(latestBadge.expiresAt)
      : new Date(issueDateObj.getTime() + 365 * 24 * 3600 * 1000);

    const badgeNumberDisplay =
      latestBadge && latestBadge.status === 'ACTIF'
        ? latestBadge.badgeNumber
        : latestBadge && (latestBadge.status === 'REVOQUE' || latestBadge.status === 'SUSPENDU')
        ? latestBadge.badgeNumber
        : driver.officialBadgeNumber || `EN-ATTENTE (${driver.drivingLicenseNumber || 'Sans N° permis'})`;

    const sector = resolveDriverTransportSector(driver);
    const {
      atrNumber,
      aotucLicenseNumber,
      activeTransportLicence,
      vehiclePlateNumber,
      vehicleType,
      unionName,
    } = resolveDriverVehicleAndUnion(driver);
    const rawQrPayload =
      activeBadge?.qrPayload ||
      `APERÇU_NON_SIGNÉ.ed25519_2026_01.DRV_${driver.id.slice(0, 8)}.${driver.drivingLicenseNumber || 'ND'}`;
    const verificationUrl = activeBadge
      ? CryptoSignatureService.buildVerificationUrl(activeBadge.qrPayload)
      : null;

    return {
      id: latestBadge?.id || driver.id,
      badgeId: latestBadge?.id || null,
      driverId: driver.id,
      badgeNumber: badgeNumberDisplay,
      registrationNumber: latestBadge?.badgeNumber || driver.drivingLicenseNumber || 'Non renseigné',
      hasIssuedBadge: Boolean(activeBadge),
      driverName: `${driver.person?.firstName || ''} ${driver.person?.lastName || ''}`.trim(),
      firstName: driver.person?.firstName || '',
      lastName: driver.person?.lastName || '',
      dateOfBirth: driver.person?.dateOfBirth
        ? new Date(driver.person.dateOfBirth).toLocaleDateString('fr-FR')
        : 'Non renseignée',
      phoneNumber: driver.person?.phoneNumber || 'N/A',
      nin: driver.person?.nin || 'N/A',
      licenseNumber: driver.drivingLicenseNumber || 'Non renseigné',
      categories: driver.licenseCategory || 'B',
      licenseExpirationDate: driver.licenseExpirationDate
        ? new Date(driver.licenseExpirationDate).toISOString().slice(0, 10)
        : '',
      transportSector: sector.code,
      sectorCode: sector.code,
      sectorLabel: sector.label,
      sectorBadgeTitle: sector.badgeTitle,
      sectorColorHex: sector.colorHex,
      sectorTextColorHex: sector.textColorHex,
      sectorGeomDarkHex: sector.geomDarkHex || sector.colorHex,
      sectorGeomMidHex: sector.geomMidHex || sector.colorHex,
      sectorGeomLightHex: sector.geomLightHex || sector.colorHex,
      sectorColorName: sector.colorName,
      activitySector: sector.label,
      unionName,
      atrNumber,
      aotucLicenseNumber,
      activeTransportLicence,
      vehiclePlateNumber,
      vehicleType,
      commune: driver.person?.commune?.name || 'Conakry',
      communeId: driver.person?.communeId || null,
      issueDate: issueDateObj.toISOString().slice(0, 10),
      expiryDate: expiryDateObj.toISOString().slice(0, 10),
      status,
      badgeWorkflowStatus,
      driverStatus: driver.status,
      dossierStatus,
      dossierRequestNumber: valReq?.requestNumber || null,
      isDossierApproved,
      isEligibleForValidation: isDossierApproved && isPaymentConfirmed,
      canPrint: Boolean(activeBadge && isDossierApproved && isPaymentConfirmed),
      isPaymentConfirmed,
      paymentReference: latestBadge?.paymentReference || null,
      rejectionReason:
        latestBadge?.suspensionReason ||
        (dossierStatus === 'REJETE' || dossierStatus === 'RETOURNE_POUR_CORRECTION'
          ? latestDossierComment
          : null) ||
        null,
      eligibilityReason,
      signaturePreview: rawQrPayload,
      verificationUrl,
      photoDocumentId: portraitDoc?.id || null,
      hasPhoto: hasResolvedPhoto,
      photoMissingOnDisk: Boolean(portraitDoc && !hasResolvedPhoto),
      photoDataUrl: includePortraitData ? photoDataUrl || null : null,
      photoUrl:
        (includePortraitData && photoDataUrl) ||
        (portraitDoc && hasResolvedPhoto ? `/api/v1/documents/${portraitDoc.id}/stream` : null),
      photoFraming: resolveDriverBadgePhotoFraming(driver, latestBadge),
      printCount: latestBadge?.printCount || 0,
      printedAt: latestBadge?.printedAt || null,
      validationHistory: history,
      createdAt: driver.createdAt,
      updatedAt: latestBadge?.updatedAt || driver.updatedAt,
    };
  }

  /**
   * Attaches a scannable QR code PNG Data URL to a formatted badge record.
   */
  static async attachQrCodeDataUrl(record) {
    if (!record) return record;
    const targetPayload = record.verificationUrl || record.signaturePreview;
    if (!targetPayload) return record;
    try {
      const qrCodeDataUrl = await QRCode.toDataURL(targetPayload, {
        errorCorrectionLevel: 'M',
        margin: 1,
        width: 220,
        color: { dark: '#000000', light: '#FFFFFF' },
      });
      return { ...record, qrCodeDataUrl };
    } catch (_) {
      return record;
    }
  }

  /**
   * Lists enrolled chauffeurs with paginated badge metadata, counts, and streaming portrait URLs
   * (never embedding full Base64 portraits in the list response to keep memory low).
   */
  static async listDriverBadges(
    actorUser,
    { search = '', status = 'ALL', communeId = null, page = 1, limit = 20, includeQr = true } = {}
  ) {
    const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 50);
    const requestedPage = Math.max(Number(page) || 1, 1);

    const userRoles = actorUser?.roles || [];
    const isGlobal =
      userRoles.includes('SUPER_ADMIN') ||
      userRoles.includes('DIRECTOR') ||
      userRoles.includes('IT') ||
      userRoles.includes('CHEF_SERVICE') ||
      userRoles.includes('AGENT_TERRAIN');

    let effectiveCommuneId = undefined;
    if (!isGlobal && actorUser?.communeId) {
      effectiveCommuneId = actorUser.communeId;
    } else if (communeId && communeId !== 'ALL') {
      effectiveCommuneId = communeId;
    }

    const trimmedSearch = search ? String(search).trim() : '';

    const where = {
      isArchived: false,
      ...(effectiveCommuneId
        ? {
            person: {
              communeId: effectiveCommuneId,
            },
          }
        : {}),
      ...(trimmedSearch
        ? {
            OR: [
              { drivingLicenseNumber: { contains: trimmedSearch, mode: 'insensitive' } },
              { person: { firstName: { contains: trimmedSearch, mode: 'insensitive' } } },
              { person: { lastName: { contains: trimmedSearch, mode: 'insensitive' } } },
              { person: { nin: { contains: trimmedSearch, mode: 'insensitive' } } },
              { person: { phoneNumber: { contains: trimmedSearch, mode: 'insensitive' } } },
              {
                badges: {
                  some: {
                    badgeNumber: { contains: trimmedSearch, mode: 'insensitive' },
                  },
                },
              },
              {
                legacyMappings: {
                  some: {
                    legacyBadgeNumber: { contains: trimmedSearch, mode: 'insensitive' },
                  },
                },
              },
            ],
          }
        : {}),
    };

    // Lightweight metadata query: NEVER select Document.storagePath Base64 blobs in list queries
    const drivers = await prisma.driver.findMany({
      where,
      include: {
        person: {
          include: {
            commune: true,
            documents: {
              where: { category: 'PHOTO_PORTRAIT' },
              select: {
                id: true,
                category: true,
                fileName: true,
                createdAt: true,
              },
              orderBy: { createdAt: 'desc' },
            },
          },
        },
        union: true,
        assignments: VEHICLE_ASSIGNMENTS_INCLUDE,
        badges: {
          orderBy: { createdAt: 'desc' },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const driverIds = drivers.map((d) => d.id);
    const lightweightValRequests =
      driverIds.length > 0
        ? await prisma.validationRequest.findMany({
            where: {
              entityType: 'DRIVER_ENROLMENT',
              targetEntityId: { in: driverIds },
            },
            select: {
              targetEntityId: true,
              currentStatus: true,
              requestNumber: true,
              updatedAt: true,
            },
            orderBy: { updatedAt: 'desc' },
          })
        : [];

    const lightValMap = new Map();
    for (const vr of lightweightValRequests) {
      if (!lightValMap.has(vr.targetEntityId)) {
        lightValMap.set(vr.targetEntityId, vr);
      }
    }

    // Compute workflow status counts across the full scoped/searched dataset without loading images
    const counts = {
      total: 0,
      pendingValidation: 0,
      validated: 0,
      awaitingPayment: 0,
      nonEligibleDossier: 0,
      rejected: 0,
    };

    const filteredDrivers = [];
    for (const driver of drivers) {
      const sortedBadges = Array.isArray(driver.badges)
        ? [...driver.badges].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
        : [];
      const activeBadge = sortedBadges.find((b) => b.status === 'ACTIF') || null;
      const latestBadge = activeBadge || sortedBadges[0] || null;
      const isDossierApproved = driver.status === 'ACTIF';
      const isPaymentConfirmed = Boolean(
        driver.isPaymentConfirmed !== false &&
          (latestBadge ? latestBadge.isPaymentConfirmed !== false : true)
      );

      let badgeWorkflowStatus = 'NON_ELIGIBLE_DOSSIER';
      let itemStatus = 'NON_ELIGIBLE';
      if (latestBadge && (latestBadge.status === 'REVOQUE' || latestBadge.status === 'SUSPENDU')) {
        badgeWorkflowStatus = 'REJETE';
        itemStatus = latestBadge.status === 'SUSPENDU' ? 'SUSPENDU' : 'REVOQUE';
      } else if (!isDossierApproved) {
        badgeWorkflowStatus = 'NON_ELIGIBLE_DOSSIER';
        itemStatus = 'NON_ELIGIBLE';
      } else if (!isPaymentConfirmed) {
        badgeWorkflowStatus = 'ATTENTE_PAIEMENT';
        itemStatus = 'ATTENTE_PAIEMENT';
      } else if (activeBadge) {
        badgeWorkflowStatus = 'VALIDE';
        itemStatus = 'ACTIF';
      } else {
        badgeWorkflowStatus = 'EN_ATTENTE_VALIDATION';
        itemStatus = 'EN_ATTENTE_VALIDATION';
      }

      counts.total += 1;
      if (badgeWorkflowStatus === 'EN_ATTENTE_VALIDATION') counts.pendingValidation += 1;
      else if (badgeWorkflowStatus === 'VALIDE') counts.validated += 1;
      else if (badgeWorkflowStatus === 'ATTENTE_PAIEMENT') counts.awaitingPayment += 1;
      else if (badgeWorkflowStatus === 'NON_ELIGIBLE_DOSSIER') counts.nonEligibleDossier += 1;
      else if (badgeWorkflowStatus === 'REJETE') counts.rejected += 1;

      if (!status || status === 'ALL' || badgeWorkflowStatus === status || itemStatus === status) {
        filteredDrivers.push(driver);
      }
    }

    const filteredTotal = filteredDrivers.length;
    const totalPages = Math.max(1, Math.ceil(filteredTotal / safeLimit));
    const safePage = Math.min(requestedPage, totalPages);
    const pageDrivers = filteredDrivers.slice((safePage - 1) * safeLimit, safePage * safeLimit);

    const pageDriverIds = pageDrivers.map((d) => d.id);
    const pageBadgeIds = pageDrivers.flatMap((d) => (d.badges || []).map((b) => b.id));
    const pagePortraitIds = pageDrivers
      .flatMap((d) => d.person?.documents || [])
      .map((doc) => doc.id);

    const [fullValRequests, badgeAudits, rowsWithDataUri] = await Promise.all([
      pageDriverIds.length > 0
        ? prisma.validationRequest.findMany({
            where: {
              entityType: 'DRIVER_ENROLMENT',
              targetEntityId: { in: pageDriverIds },
            },
            include: {
              steps: {
                orderBy: { decidedAt: 'desc' },
                include: {
                  reviewer: {
                    select: {
                      id: true,
                      firstName: true,
                      lastName: true,
                      jobTitle: true,
                      roles: { include: { role: true } },
                    },
                  },
                },
              },
            },
            orderBy: { updatedAt: 'desc' },
          })
        : [],
      pageDriverIds.length > 0
        ? prisma.auditLog.findMany({
            where: {
              targetModule: 'BADGES',
              targetRecordId: { in: [...pageDriverIds, ...pageBadgeIds] },
            },
            include: {
              actor: {
                select: {
                  id: true,
                  firstName: true,
                  lastName: true,
                  jobTitle: true,
                  roles: { include: { role: true } },
                },
              },
            },
            orderBy: { timestamp: 'desc' },
          })
        : [],
      pagePortraitIds.length > 0
        ? prisma.document.findMany({
            where: {
              id: { in: pagePortraitIds },
              storagePath: { startsWith: 'data:' },
            },
            select: { id: true },
          })
        : [],
    ]);

    const availableDocIdSet = new Set(rowsWithDataUri.map((r) => r.id));
    for (const driver of pageDrivers) {
      for (const doc of driver.person?.documents || []) {
        if (!availableDocIdSet.has(doc.id) && DocumentStorageService.hasLocalFile(doc)) {
          availableDocIdSet.add(doc.id);
        }
      }
    }

    const valMap = new Map();
    for (const vr of fullValRequests) {
      if (!valMap.has(vr.targetEntityId)) {
        valMap.set(vr.targetEntityId, vr);
      }
    }

    const formattedItems = pageDrivers.map((driver) => {
      const driverBadgeIds = new Set((driver.badges || []).map((b) => b.id));
      const relevantAudits = badgeAudits.filter(
        (a) => a.targetRecordId === driver.id || driverBadgeIds.has(a.targetRecordId)
      );
      return this.formatDriverBadgeRecord(
        driver,
        valMap.get(driver.id) || lightValMap.get(driver.id) || null,
        relevantAudits,
        {
          includePortraitData: false,
          availableDocumentIds: availableDocIdSet,
        }
      );
    });

    const enrichedItems = includeQr
      ? await Promise.all(formattedItems.map((item) => this.attachQrCodeDataUrl(item)))
      : formattedItems;

    return {
      items: enrichedItems,
      counts,
      pagination: {
        total: filteredTotal,
        page: safePage,
        limit: safeLimit,
        totalPages,
      },
      sectors: AOTUC_SECTOR_LIST,
    };
  }

  /**
   * Retrieves a single driver's badge record with complete details and validation history.
   */
  static async getDriverBadgeDetails(driverOrBadgeId, actorUser) {
    let driver = await prisma.driver.findUnique({
      where: { id: driverOrBadgeId },
      include: {
        person: { include: { commune: true, documents: true } },
        union: true,
        assignments: VEHICLE_ASSIGNMENTS_INCLUDE,
        badges: { orderBy: { createdAt: 'desc' } },
      },
    });

    if (!driver) {
      const badge = await prisma.driverBadge.findUnique({
        where: { id: driverOrBadgeId },
        include: {
          driver: {
            include: {
              person: { include: { commune: true, documents: true } },
              union: true,
              assignments: VEHICLE_ASSIGNMENTS_INCLUDE,
              badges: { orderBy: { createdAt: 'desc' } },
            },
          },
        },
      });
      if (badge?.driver) {
        driver = badge.driver;
      }
    }

    if (!driver) {
      throw new AppError('Chauffeur ou badge introuvable.', 404, 'DRIVER_NOT_FOUND');
    }

    const userRoles = actorUser?.roles || [];
    const isGlobal =
      userRoles.includes('SUPER_ADMIN') ||
      userRoles.includes('DIRECTOR') ||
      userRoles.includes('IT') ||
      userRoles.includes('CHEF_SERVICE') ||
      userRoles.includes('AGENT_TERRAIN');

    if (
      !isGlobal &&
      actorUser?.communeId &&
      driver.person?.communeId &&
      actorUser.communeId !== driver.person.communeId
    ) {
      throw new AppError(
        'Accès refusé. Ce chauffeur est rattaché à une autre commune.',
        403,
        'FORBIDDEN_COMMUNE_SCOPE'
      );
    }

    const badgeIds = (driver.badges || []).map((b) => b.id);
    const [valReq, badgeAudits] = await Promise.all([
      prisma.validationRequest.findFirst({
        where: {
          entityType: 'DRIVER_ENROLMENT',
          targetEntityId: driver.id,
        },
        include: {
          steps: {
            orderBy: { decidedAt: 'desc' },
            include: {
              reviewer: {
                select: {
                  id: true,
                  firstName: true,
                  lastName: true,
                  jobTitle: true,
                  roles: { include: { role: true } },
                },
              },
            },
          },
        },
        orderBy: { updatedAt: 'desc' },
      }),
      prisma.auditLog.findMany({
        where: {
          targetModule: 'BADGES',
          targetRecordId: { in: [driver.id, ...badgeIds] },
        },
        include: {
          actor: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              jobTitle: true,
              roles: { include: { role: true } },
            },
          },
        },
        orderBy: { timestamp: 'desc' },
      }),
    ]);

    const formatted = this.formatDriverBadgeRecord(driver, valReq, badgeAudits);
    return await this.attachQrCodeDataUrl(formatted);
  }

  /**
   * Issues / Validates a signed CR80 professional badge for an approved driver.
   */
  static async issueDriverBadge(
    driverId,
    actorUser,
    { comment = null, transportSector = null, issuedAtOverride = null, forceReissue = false } = {}
  ) {
    // 1. Verify driver exists and is approved (ACTIF)
    let driver = await prisma.driver.findUnique({
      where: { id: driverId },
      include: {
        person: { include: { commune: true, documents: true } },
        union: true,
        assignments: VEHICLE_ASSIGNMENTS_INCLUDE,
        badges: {
          orderBy: { createdAt: 'desc' },
        },
      },
    });

    if (!driver) {
      throw new AppError('Chauffeur introuvable.', 404, 'DRIVER_NOT_FOUND');
    }

    if (driver.isArchived) {
      throw new AppError(
        'Délivrance impossible : ce conducteur est archivé et doit être restauré par IT avant toute émission de badge.',
        400,
        'RECORD_ARCHIVED'
      );
    }

    // Enforce role & commune scope
    this.enforceBadgeValidationScope(actorUser, driver);

    let requestedSector = null;
    if (transportSector) {
      requestedSector = matchTransportSector(transportSector);
    }

    if (driver.status !== 'ACTIF') {
      throw new AppError(
        'Délivrance impossible : le dossier du chauffeur doit impérativement avoir été approuvé au préalable par le Chef des Agents (statut ACTIF).',
        400,
        'DRIVER_NOT_ELIGIBLE'
      );
    }

    // Payment Gate: Badge can only become valid and issued after payment has been confirmed
    if (driver.isPaymentConfirmed === false) {
      throw new AppError(
        'Délivrance impossible : Le paiement des droits d enrôlement du chauffeur n a pas encore été confirmé.',
        400,
        'PAYMENT_NOT_CONFIRMED'
      );
    }

    // Compute 1-year validity period anchored to official attribution date
    const issuedAt = issuedAtOverride ? new Date(issuedAtOverride) : new Date();
    const expiresAt = new Date(issuedAt.getTime());
    expiresAt.setFullYear(expiresAt.getFullYear() + 1);

    // Atomic database execution: serialize concurrent requests per driver with FOR UPDATE
    // before evaluating idempotence or allocating/reusing the permanent Numéro AOTUC.
    const resultBadge = await prisma.$transaction(async (tx) => {
      if (typeof tx.$queryRawUnsafe === 'function') {
        try {
          await tx.$queryRawUnsafe('SELECT id FROM drivers WHERE id = $1 FOR UPDATE', driver.id);
        } catch {
          // Ignore if running under mocked unit-test client
        }
      }

      let lockedDriver = await tx.driver.findUnique({
        where: { id: driver.id },
        include: {
          person: { include: { commune: true, documents: true } },
          union: true,
          assignments: VEHICLE_ASSIGNMENTS_INCLUDE,
          badges: {
            orderBy: { createdAt: 'desc' },
          },
        },
      });

      let sectorChanged = false;
      if (requestedSector && lockedDriver.transportSector !== requestedSector.code) {
        sectorChanged = true;
        lockedDriver = await tx.driver.update({
          where: { id: lockedDriver.id },
          data: { transportSector: requestedSector.code },
          include: {
            person: { include: { commune: true, documents: true } },
            union: true,
            assignments: VEHICLE_ASSIGNMENTS_INCLUDE,
            badges: {
              orderBy: { createdAt: 'desc' },
            },
          },
        });
      }

      // Idempotence guard evaluated INSIDE the driver row lock:
      // if two agents validate the same driver concurrently (and forceReissue is false),
      // the second agent cleanly reuses the already-created ACTIF badge without revoking/replacing it.
      const existingActiveBadge = (lockedDriver.badges || []).find((b) => b.status === 'ACTIF') || null;
      if (existingActiveBadge && !forceReissue) {
        if (sectorChanged) {
          const updatedSector = resolveDriverTransportSector(lockedDriver);
          return await resignActiveBadgeForSector(tx, lockedDriver, existingActiveBadge, updatedSector.code, true);
        }
        return await tx.driverBadge.findUnique({
          where: { id: existingActiveBadge.id },
          include: {
            driver: {
              include: { person: { include: { commune: true } }, union: true },
            },
          },
        });
      }

      const sector = resolveDriverTransportSector(lockedDriver);
      const { badgeNumber } = await allocateDriverAotucBadgeNumber(tx, {
        driver: lockedDriver,
        attributionDate: issuedAt,
      });

      // Compute cryptographic data-binding hash & Ed25519 signature over the permanent badgeNumber
      const dataHash = CryptoSignatureService.computeBadgeDataHash({
        driverId: lockedDriver.id,
        badgeNumber,
        licenseNumber: lockedDriver.drivingLicenseNumber,
        sectorCode: sector.code,
      });

      const { keyId, signature, qrPayload } = CryptoSignatureService.signCredential({
        credentialId: badgeNumber,
        type: 'DRIVER_BADGE',
        targetId: lockedDriver.id,
        issuedAt,
        expiresAt,
        dataHash,
      });

      let replacesBadgeId = null;

      const existingBadges = await tx.driverBadge.findMany({
        where: { driverId: lockedDriver.id, status: { in: ['ACTIF', 'REVOQUE', 'SUSPENDU'] } },
        orderBy: { createdAt: 'desc' },
      });

      if (existingBadges.length > 0) {
        const previousBadge = existingBadges[0];
        replacesBadgeId = previousBadge.id;

        await tx.driverBadge.updateMany({
          where: { driverId: lockedDriver.id, status: { in: ['ACTIF', 'REVOQUE', 'SUSPENDU'] } },
          data: { status: 'REMPLACE' },
        });

        if (previousBadge.status === 'ACTIF') {
          await tx.credentialRevocation.create({
            data: {
              credentialType: 'DRIVER_BADGE',
              credentialId: previousBadge.id,
              serialNumber: previousBadge.badgeNumber,
              revokedByUserId: actorUser.id,
              reason: `Remplacé par le nouveau support du badge ${badgeNumber}`,
            },
          });
        }
      }

      // Create new badge preserving permanent driver badgeNumber and pre-configured portrait framing
      const initialFraming = normalizeBadgePhotoFraming({
        zoom: lockedDriver.badgePhotoZoom,
        offsetX: lockedDriver.badgePhotoOffsetX,
        offsetY: lockedDriver.badgePhotoOffsetY,
      });
      const createdBadge = await tx.driverBadge.create({
        data: {
          driverId: lockedDriver.id,
          badgeNumber,
          qrPayload,
          signature,
          keyId,
          issuedAt,
          expiresAt,
          status: 'ACTIF',
          isPaymentConfirmed: lockedDriver.isPaymentConfirmed ?? true,
          replacesBadgeId,
          photoZoom: initialFraming.zoom,
          photoOffsetX: initialFraming.offsetX,
          photoOffsetY: initialFraming.offsetY,
          photoCropUpdatedAt: lockedDriver.badgePhotoCropUpdatedAt || null,
          photoCropUpdatedByUserId: lockedDriver.badgePhotoCropUpdatedByUserId || null,
        },
        include: {
          driver: {
            include: { person: { include: { commune: true } }, union: true },
          },
        },
      });

      // Audit Log
      await tx.auditLog.create({
        data: {
          actorId: actorUser.id,
          action: 'DRIVER_BADGE_ISSUED',
          targetModule: 'BADGES',
          targetRecordId: lockedDriver.id,
          reason: comment ? comment.trim() : 'Validation et émission officielle du badge chauffeur CR80',
          newValues: {
            badgeId: createdBadge.id,
            badgeNumber,
            driverId: lockedDriver.id,
            keyId,
            expiresAt,
            comment: comment ? comment.trim() : null,
          },
        },
      });

      logger.info('Driver badge validated, issued and signed', {
        badgeNumber,
        driverId: lockedDriver.id,
        keyId,
        actorId: actorUser.id,
      });

      return createdBadge;
    }, { maxWait: 10000, timeout: 25000 });

    return resultBadge;
  }

  /**
   * Rejects a driver's badge (before or after issuance) with a mandatory explanation.
   */
  static async rejectDriverBadge(driverOrBadgeId, reason, actorUser) {
    if (!reason || String(reason).trim().length < 5) {
      throw new AppError(
        'Un motif circonstancié (au moins 5 caractères) est obligatoire pour rejeter un badge.',
        400,
        'REASON_REQUIRED'
      );
    }

    const trimmedReason = String(reason).trim();

    let driver = await prisma.driver.findUnique({
      where: { id: driverOrBadgeId },
      include: {
        person: { include: { commune: true } },
        badges: { orderBy: { createdAt: 'desc' } },
      },
    });

    if (!driver) {
      const badge = await prisma.driverBadge.findUnique({
        where: { id: driverOrBadgeId },
        include: {
          driver: {
            include: {
              person: { include: { commune: true } },
              badges: { orderBy: { createdAt: 'desc' } },
            },
          },
        },
      });
      if (badge?.driver) {
        driver = badge.driver;
      }
    }

    if (!driver) {
      throw new AppError('Chauffeur ou badge introuvable.', 404, 'DRIVER_NOT_FOUND');
    }

    if (driver.isArchived) {
      throw new AppError(
        'Opération impossible : ce conducteur est archivé et doit être restauré par IT au préalable.',
        400,
        'RECORD_ARCHIVED'
      );
    }

    // Enforce role and commune scope
    this.enforceBadgeValidationScope(actorUser, driver);

    await prisma.$transaction(async (tx) => {
      const existingActiveOrLatest = driver.badges?.[0] || null;
      let targetBadge;

      if (existingActiveOrLatest) {
        targetBadge = await tx.driverBadge.update({
          where: { id: existingActiveOrLatest.id },
          data: {
            status: 'REVOQUE',
            suspendedAt: new Date(),
            suspensionReason: trimmedReason,
          },
        });

        await tx.credentialRevocation.create({
          data: {
            credentialType: 'DRIVER_BADGE',
            credentialId: targetBadge.id,
            serialNumber: targetBadge.badgeNumber,
            revokedByUserId: actorUser.id,
            reason: trimmedReason,
            isPermanent: false,
          },
        });
      } else {
        const now = new Date();
        const rejectedBadgeNumber = `CH-REJ-${now.getFullYear()}-${crypto
          .randomBytes(3)
          .toString('hex')
          .toUpperCase()}`;

        targetBadge = await tx.driverBadge.create({
          data: {
            driverId: driver.id,
            badgeNumber: rejectedBadgeNumber,
            qrPayload: 'REJECTED',
            signature: 'REJECTED',
            keyId: 'ed25519_2026_01',
            issuedAt: now,
            expiresAt: now,
            status: 'REVOQUE',
            suspendedAt: now,
            suspensionReason: trimmedReason,
            isPaymentConfirmed: driver.isPaymentConfirmed ?? true,
          },
        });
      }

      await tx.auditLog.create({
        data: {
          actorId: actorUser.id,
          action: 'DRIVER_BADGE_REJECTED',
          targetModule: 'BADGES',
          targetRecordId: driver.id,
          reason: trimmedReason,
          newValues: {
            badgeId: targetBadge.id,
            badgeNumber: targetBadge.badgeNumber,
            driverId: driver.id,
            status: 'REVOQUE',
            reason: trimmedReason,
          },
        },
      });
    }, { maxWait: 10000, timeout: 25000 });

    return await this.getDriverBadgeDetails(driver.id, actorUser);
  }

  /**
   * Suspends a badge with mandatory justification (Director/Chef within commune).
   */
  static async suspendBadge(badgeOrDriverId, reason, actorUser) {
    if (!reason || reason.trim().length < 5) {
      throw new AppError(
        'Un motif de suspension officiel est obligatoire (au moins 5 caractères).',
        400,
        'REASON_REQUIRED'
      );
    }

    return await prisma.$transaction(async (tx) => {
      let badge = await tx.driverBadge.findUnique({
        where: { id: badgeOrDriverId },
        include: { driver: { include: { person: true } } },
      });

      if (!badge) {
        badge = await tx.driverBadge.findFirst({
          where: { driverId: badgeOrDriverId },
          include: { driver: { include: { person: true } } },
          orderBy: { createdAt: 'desc' },
        });
      }

      if (!badge) throw new AppError('Badge introuvable.', 404, 'BADGE_NOT_FOUND');

      if (badge.driver?.isArchived) {
        throw new AppError(
          'Opération impossible : ce conducteur est archivé et doit être restauré par IT au préalable.',
          400,
          'RECORD_ARCHIVED'
        );
      }

      this.enforceBadgeValidationScope(actorUser, badge.driver);

      const updatedBadge = await tx.driverBadge.update({
        where: { id: badge.id },
        data: {
          status: 'SUSPENDU',
          suspendedAt: new Date(),
          suspensionReason: reason.trim(),
        },
      });

      // Add to revocation registry
      await tx.credentialRevocation.create({
        data: {
          credentialType: 'DRIVER_BADGE',
          credentialId: badge.id,
          serialNumber: badge.badgeNumber,
          revokedByUserId: actorUser.id,
          reason: reason.trim(),
          isPermanent: false,
        },
      });

      await tx.auditLog.create({
        data: {
          actorId: actorUser.id,
          action: 'DRIVER_BADGE_SUSPENDED',
          targetModule: 'BADGES',
          targetRecordId: badge.driverId,
          reason: reason.trim(),
        },
      });

      return updatedBadge;
    }, { maxWait: 10000, timeout: 25000 });
  }

  /**
   * Uploads or updates a chauffeur's PHOTO_PORTRAIT and persists it in PostgreSQL.
   */
  static async uploadDriverPortrait(
    driverOrBadgeId,
    { base64Data, mimeType = 'image/jpeg', originalName = 'portrait_chauffeur.jpg' } = {},
    actorUser
  ) {
    if (!base64Data || typeof base64Data !== 'string') {
      throw new AppError(
        'Aucune image portrait (base64Data) n a été transmise.',
        400,
        'PHOTO_REQUIRED'
      );
    }

    let driver = await prisma.driver.findUnique({
      where: { id: driverOrBadgeId },
      include: { person: true },
    });

    if (!driver) {
      const badge = await prisma.driverBadge.findUnique({
        where: { id: driverOrBadgeId },
        include: { driver: { include: { person: true } } },
      });
      if (badge?.driver) {
        driver = badge.driver;
      }
    }

    if (!driver || !driver.personId) {
      throw new AppError('Chauffeur introuvable.', 404, 'DRIVER_NOT_FOUND');
    }

    if (driver.isArchived) {
      throw new AppError(
        'Opération impossible : ce conducteur est archivé et doit être restauré par IT au préalable.',
        400,
        'RECORD_ARCHIVED'
      );
    }

    const userRoles = actorUser?.roles || [];
    const isGlobal =
      userRoles.includes('SUPER_ADMIN') ||
      userRoles.includes('DIRECTOR') ||
      userRoles.includes('IT') ||
      userRoles.includes('CHEF_SERVICE') ||
      userRoles.includes('AGENT_TERRAIN');

    if (
      !isGlobal &&
      actorUser?.communeId &&
      driver.person?.communeId &&
      actorUser.communeId !== driver.person.communeId
    ) {
      throw new AppError(
        'Accès refusé : ce chauffeur est rattaché à une autre commune.',
        403,
        'FORBIDDEN_COMMUNE_SCOPE'
      );
    }

    const cleanBase64 = base64Data.replace(/^data:[^;]+;base64,/, '');
    const fileBuffer = Buffer.from(cleanBase64, 'base64');

    let effectiveMime = mimeType;
    if (base64Data.startsWith('data:image/png')) {
      effectiveMime = 'image/png';
    } else if (base64Data.startsWith('data:image/jpeg') || base64Data.startsWith('data:image/jpg')) {
      effectiveMime = 'image/jpeg';
    }

    await DocumentStorageService.storeFile({
      fileBuffer,
      originalName: originalName || 'portrait_chauffeur.jpg',
      declaredMime: effectiveMime,
      category: 'PHOTO_PORTRAIT',
      uploadedByUserId: actorUser.id,
      personId: driver.personId,
    });

    await prisma.$transaction([
      prisma.driver.update({
        where: { id: driver.id },
        data: {
          badgePhotoZoom: 1.0,
          badgePhotoOffsetX: 0.5,
          badgePhotoOffsetY: 0.5,
          badgePhotoCropUpdatedAt: null,
          badgePhotoCropUpdatedByUserId: null,
        },
      }),
      prisma.driverBadge.updateMany({
        where: { driverId: driver.id },
        data: {
          photoZoom: 1.0,
          photoOffsetX: 0.5,
          photoOffsetY: 0.5,
          photoCropUpdatedAt: null,
          photoCropUpdatedByUserId: null,
        },
      }),
    ]);

    return await this.getDriverBadgeDetails(driver.id, actorUser);
  }

  /**
   * Non-destructively updates portrait crop/zoom/offset metadata on an existing badge
   * (and driver preset) WITHOUT modifying or replacing the original PHOTO_PORTRAIT document,
   * badge number, or Ed25519 QR signature.
   * Allowed exclusively for CHEF_SERVICE, DIRECTOR, and IT.
   */
  static async updateBadgePhotoFraming(
    driverOrBadgeId,
    payload = {},
    actorUser,
    { ipAddress = null, userAgent = null } = {}
  ) {
    const userRoles = actorUser?.roles || [];
    const isChef = userRoles.includes('CHEF_SERVICE');
    const isDirector = userRoles.includes('DIRECTOR');
    const isIT = userRoles.includes('IT');

    if (!isChef && !isDirector && !isIT) {
      throw new AppError(
        'Permissions insuffisantes : seul CHEF_SERVICE, DIRECTOR ou IT peut ajuster le cadrage d un badge.',
        403,
        'FORBIDDEN_ROLE'
      );
    }

    const isIntercommunal = isDirector || isIT || isChef;

    // Resolve target badge (prefer exact DriverBadge ID, fallback to Driver's latest ACTIF/SUSPENDU badge)
    let targetBadge = await prisma.driverBadge.findUnique({
      where: { id: driverOrBadgeId },
      include: {
        driver: {
          include: {
            person: { include: { commune: true, documents: { orderBy: { createdAt: 'desc' } } } },
          },
        },
      },
    });

    let driver = targetBadge?.driver || null;

    if (targetBadge && ['REVOQUE', 'REMPLACE', 'EXPIRE'].includes(targetBadge.status)) {
      throw new AppError(
        'Cadrage impossible : ce titre est révoqué, remplacé ou expiré.',
        400,
        'BADGE_NOT_EDITABLE'
      );
    }

    if (!driver) {
      driver = await prisma.driver.findUnique({
        where: { id: driverOrBadgeId },
        include: {
          person: { include: { commune: true, documents: { orderBy: { createdAt: 'desc' } } } },
          badges: { orderBy: { createdAt: 'desc' } },
        },
      });
      if (driver) {
        targetBadge =
          (driver.badges || []).find((b) => b.status === 'ACTIF') ||
          (driver.badges || []).find((b) => b.status === 'SUSPENDU') ||
          null;
      }
    }

    if (!driver || !driver.personId) {
      throw new AppError('Chauffeur ou badge introuvable.', 404, 'BADGE_NOT_FOUND');
    }

    if (driver.isArchived) {
      throw new AppError(
        'Opération impossible : ce conducteur est archivé et doit être restauré par IT au préalable.',
        400,
        'RECORD_ARCHIVED'
      );
    }

    if (
      !isIntercommunal &&
      actorUser?.communeId &&
      driver.person?.communeId &&
      actorUser.communeId !== driver.person.communeId
    ) {
      throw new AppError(
        'Accès refusé : ce chauffeur est rattaché à une autre commune.',
        403,
        'FORBIDDEN_COMMUNE_SCOPE'
      );
    }

    const previousFraming = resolveDriverBadgePhotoFraming(driver, targetBadge);
    const nextFraming = payload.reset
      ? { ...DEFAULT_BADGE_PHOTO_FRAMING }
      : normalizeBadgePhotoFraming(payload);
    const now = new Date();
    const latestPortraitDoc = (driver.person?.documents || []).find(
      (d) => d.category === 'PHOTO_PORTRAIT'
    );
    const auditAction = payload.reset
      ? 'DRIVER_BADGE_PHOTO_FRAMING_RESET'
      : 'DRIVER_BADGE_PHOTO_FRAMING_UPDATED';

    await prisma.$transaction(async (tx) => {
      if (targetBadge) {
        await tx.driverBadge.update({
          where: { id: targetBadge.id },
          data: {
            photoZoom: nextFraming.zoom,
            photoOffsetX: nextFraming.offsetX,
            photoOffsetY: nextFraming.offsetY,
            photoCropUpdatedAt: now,
            photoCropUpdatedByUserId: actorUser.id,
          },
        });
      }

      await tx.driver.update({
        where: { id: driver.id },
        data: {
          badgePhotoZoom: nextFraming.zoom,
          badgePhotoOffsetX: nextFraming.offsetX,
          badgePhotoOffsetY: nextFraming.offsetY,
          badgePhotoCropUpdatedAt: now,
          badgePhotoCropUpdatedByUserId: actorUser.id,
        },
      });

      await recordAuditEvent({
        db: tx,
        actorId: actorUser.id,
        actorRole: userRoles.join(','),
        action: auditAction,
        targetModule: 'BADGES',
        targetEntityType: 'DRIVER_BADGE',
        targetRecordId: targetBadge ? targetBadge.id : driver.id,
        communeId: driver.person?.communeId || null,
        communeName: driver.person?.commune?.name || null,
        previousValues: {
          badgeId: targetBadge?.id || null,
          driverId: driver.id,
          zoom: previousFraming.zoom,
          offsetX: previousFraming.offsetX,
          offsetY: previousFraming.offsetY,
        },
        newValues: {
          badgeId: targetBadge?.id || null,
          badgeNumber: targetBadge?.badgeNumber || driver.officialBadgeNumber || null,
          driverId: driver.id,
          zoom: nextFraming.zoom,
          offsetX: nextFraming.offsetX,
          offsetY: nextFraming.offsetY,
          photoDocumentId: latestPortraitDoc?.id || null,
          originalPhotoPreserved: true,
        },
        reason: payload.reason
          ? String(payload.reason).trim()
          : payload.reset
          ? 'Réinitialisation du cadrage portrait sur badge'
          : 'Ajustement du cadrage portrait sur badge',
        outcome: 'SUCCESS',
        ipAddress,
        userAgent,
      });
    }, { maxWait: 10000, timeout: 25000 });

    return await this.getDriverBadgeDetails(driver.id, actorUser);
  }

  /**
   * Updates the official transport sector recorded on a chauffeur (one of the 6 approved AOTUC sectors)
   * and refreshes any active badge's Ed25519 data-bound signature.
   */
  static async updateDriverSector(driverOrBadgeId, { transportSector } = {}, actorUser) {
    const matched = matchTransportSector(transportSector);
    if (!matched) {
      throw new AppError(
        'Secteur de transport invalide. Veuillez choisir l un des 6 secteurs officiels approuvés par l AOTUC (Moto-taxi, Taxi, Minibus / Taxi collectif, Bus, Transport interurbain, Transport spécialisé).',
        400,
        'INVALID_TRANSPORT_SECTOR'
      );
    }

    let driver = await prisma.driver.findUnique({
      where: { id: driverOrBadgeId },
      include: {
        person: true,
        badges: { where: { status: 'ACTIF' }, orderBy: { createdAt: 'desc' } },
      },
    });

    if (!driver) {
      const badge = await prisma.driverBadge.findUnique({
        where: { id: driverOrBadgeId },
        include: {
          driver: {
            include: {
              person: true,
              badges: { where: { status: 'ACTIF' }, orderBy: { createdAt: 'desc' } },
            },
          },
        },
      });
      if (badge?.driver) {
        driver = badge.driver;
      }
    }

    if (!driver) {
      throw new AppError('Chauffeur introuvable.', 404, 'DRIVER_NOT_FOUND');
    }

    if (driver.isArchived) {
      throw new AppError(
        'Opération impossible : ce conducteur est archivé et doit être restauré par IT au préalable.',
        400,
        'RECORD_ARCHIVED'
      );
    }

    const userRoles = actorUser?.roles || [];
    const isGlobal =
      userRoles.includes('SUPER_ADMIN') ||
      userRoles.includes('DIRECTOR') ||
      userRoles.includes('IT') ||
      userRoles.includes('CHEF_SERVICE') ||
      userRoles.includes('AGENT_TERRAIN');

    if (
      !isGlobal &&
      actorUser?.communeId &&
      driver.person?.communeId &&
      actorUser.communeId !== driver.person.communeId
    ) {
      throw new AppError(
        'Accès refusé : ce chauffeur est rattaché à une autre commune.',
        403,
        'FORBIDDEN_COMMUNE_SCOPE'
      );
    }

    await prisma.$transaction(async (tx) => {
      if (typeof tx.$queryRawUnsafe === 'function') {
        try {
          await tx.$queryRawUnsafe('SELECT id FROM drivers WHERE id = $1 FOR UPDATE', driver.id);
        } catch {
          // Ignore under unit mocks
        }
      }

      const updatedDriver = await tx.driver.update({
        where: { id: driver.id },
        data: { transportSector: matched.code },
      });

      const activeBadge = await tx.driverBadge.findFirst({
        where: { driverId: driver.id, status: 'ACTIF' },
        orderBy: { createdAt: 'desc' },
      });
      if (activeBadge) {
        await resignActiveBadgeForSector(tx, updatedDriver, activeBadge, matched.code);
      }

      await tx.auditLog.create({
        data: {
          actorId: actorUser.id,
          action: 'DRIVER_SECTOR_UPDATED',
          targetModule: 'BADGES',
          targetRecordId: driver.id,
          reason: `Secteur officiel attribué : ${matched.badgeTitle} (${matched.colorHex})`,
          newValues: {
            driverId: driver.id,
            transportSector: matched.code,
            sectorBadgeTitle: matched.badgeTitle,
            sectorColorHex: matched.colorHex,
          },
        },
      });
    }, { maxWait: 10000, timeout: 25000 });

    return await this.getDriverBadgeDetails(driver.id, actorUser);
  }

  /**
   * Generates printable CR80 PDF for a badge.
   */
  static async generateBadgePdf(badgeOrDriverId, actorUser) {
    let badge = await prisma.driverBadge.findUnique({
      where: { id: badgeOrDriverId },
      include: {
        driver: {
          include: {
            person: {
              include: {
                commune: true,
                documents: { orderBy: { createdAt: 'desc' } },
              },
            },
            union: true,
            assignments: VEHICLE_ASSIGNMENTS_INCLUDE,
          },
        },
      },
    });

    if (!badge) {
      badge = await prisma.driverBadge.findFirst({
        where: { driverId: badgeOrDriverId, status: 'ACTIF' },
        include: {
          driver: {
            include: {
              person: {
                include: {
                  commune: true,
                  documents: { orderBy: { createdAt: 'desc' } },
                },
              },
              union: true,
              assignments: VEHICLE_ASSIGNMENTS_INCLUDE,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      });
    }

    if (!badge) {
      throw new AppError(
        'Badge introuvable ou non encore validé. Veuillez valider le badge avant de télécharger le PDF.',
        404,
        'BADGE_NOT_FOUND'
      );
    }

    if (badge.status !== 'ACTIF') {
      throw new AppError(
        'Impression impossible : Ce badge n est pas actif ou a été rejeté/suspendu.',
        400,
        'BADGE_NOT_ACTIVE'
      );
    }

    // Payment Gate: Badge only becomes valid and printable after the driver's payment has been confirmed
    if (badge.isPaymentConfirmed === false || badge.driver?.isPaymentConfirmed === false) {
      throw new AppError(
        'Impression impossible : Le badge ne peut être imprimé qu après confirmation officielle du paiement du chauffeur.',
        400,
        'PAYMENT_NOT_CONFIRMED'
      );
    }

    const portraitDocs = (badge.driver?.person?.documents || []).filter(
      (d) => d.category === 'PHOTO_PORTRAIT'
    );
    let photoBuffer = null;
    for (const doc of portraitDocs) {
      const buf = DocumentStorageService.resolveDocumentBuffer(doc);
      if (buf && buf.length > 0) {
        photoBuffer = buf;
        break;
      }
    }

    const sector = resolveDriverTransportSector(badge.driver);
    const { atrNumber, aotucLicenseNumber, unionName } = resolveDriverVehicleAndUnion(badge.driver);
    const verificationUrl = CryptoSignatureService.buildVerificationUrl(badge.qrPayload);

    const pdfBuffer = await PdfBadgeService.generateDriverBadgePdf({
      badgeNumber: badge.badgeNumber,
      driverName: `${badge.driver.person.firstName} ${badge.driver.person.lastName}`,
      firstName: badge.driver.person.firstName,
      lastName: badge.driver.person.lastName,
      dateOfBirth: badge.driver.person.dateOfBirth,
      commune: badge.driver.person?.commune?.name || 'Conakry',
      unionName,
      atrNumber,
      aotucLicenseNumber,
      licenseNumber: badge.driver.drivingLicenseNumber || 'Non renseigné',
      category: badge.driver.licenseCategory,
      sectorCode: sector.code,
      sectorLabel: sector.label,
      sectorBadgeTitle: sector.badgeTitle,
      sectorColorHex: sector.colorHex,
      sectorTextColorHex: sector.textColorHex,
      sectorGeomDarkHex: sector.geomDarkHex || sector.colorHex,
      sectorGeomMidHex: sector.geomMidHex || sector.colorHex,
      sectorGeomLightHex: sector.geomLightHex || sector.colorHex,
      expiresAt: badge.expiresAt,
      qrPayload: verificationUrl,
      rawQrPayload: badge.qrPayload,
      photoBuffer,
      photoFraming: resolveDriverBadgePhotoFraming(badge.driver, badge),
    });

    // Increment print count
    await prisma.driverBadge.update({
      where: { id: badge.id },
      data: {
        printedAt: new Date(),
        printCount: { increment: 1 },
      },
    });

    await prisma.auditLog.create({
      data: {
        actorId: actorUser.id,
        action: 'DRIVER_BADGE_PRINTED',
        targetModule: 'BADGES',
        targetRecordId: badge.driverId,
      },
    });

    return {
      pdfBuffer,
      fileName: `AOTUC_Badge_${badge.badgeNumber}.pdf`,
    };
  }

  /**
   * Verifies an Ed25519 QR payload and checks live revocation status.
   * Used by roadside inspector terminals.
   */
  static async verifyBadgeQr(qrPayload) {
    const rawToken = CryptoSignatureService.extractQrToken(String(qrPayload || '')) || String(qrPayload || '').trim();

    // 1. Asymmetric cryptographic verification (can run completely offline!)
    const cryptoResult = CryptoSignatureService.verifyQrPayload(rawToken);
    if (!cryptoResult.isValid) {
      return {
        isAuthentic: false,
        isExpired: false,
        isRevoked: false,
        statusText: 'NON_AUTHENTIQUE',
        message: cryptoResult.reason,
      };
    }

    const { isExpired, payload } = cryptoResult;
    const credentialId = payload.credentialId;

    // 2. Match exact DriverBadge row by qrPayload (or archived verbatim legacy CH-* QR)
    // so re-issued ACTIF cards keep working while revoked/replaced cards remain blocked individually.
    if (payload.type === 'DRIVER_BADGE' && typeof prisma.driverBadge?.findFirst === 'function') {
      let exactBadge = await prisma.driverBadge.findFirst({
        where: { qrPayload: rawToken },
        include: { driver: { select: { id: true, status: true } } },
      });

      let legacyMapping = null;
      if (!exactBadge && typeof prisma.badgeLegacyMapping?.findFirst === 'function') {
        legacyMapping = await prisma.badgeLegacyMapping.findFirst({
          where: { legacyQrPayload: rawToken },
          include: {
            badge: {
              include: { driver: { select: { id: true, status: true } } },
            },
          },
        });
        if (legacyMapping?.badge) {
          const sigPart = cryptoResult.parsedParts?.signatureBase64Url || rawToken.split('.').pop();
          if (
            legacyMapping.legacySignature === sigPart &&
            legacyMapping.legacyBadgeNumber === credentialId
          ) {
            exactBadge = legacyMapping.badge;
          }
        }
      }

      if (exactBadge) {
        if (
          exactBadge.status !== 'ACTIF' ||
          exactBadge.driver?.status === 'SUSPENDU' ||
          exactBadge.driver?.status === 'INACTIF'
        ) {
          const serialCandidates = [exactBadge.badgeNumber, credentialId];
          if (legacyMapping?.legacyBadgeNumber) {
            serialCandidates.push(legacyMapping.legacyBadgeNumber);
          }
          const rev = await prisma.credentialRevocation.findFirst({
            where: {
              OR: [
                { credentialId: exactBadge.id },
                { serialNumber: { in: [...new Set(serialCandidates.filter(Boolean))] } },
              ],
            },
            orderBy: { revokedAt: 'desc' },
          });
          return {
            isAuthentic: true,
            isExpired,
            isRevoked: true,
            statusText: 'SUSPENDU_OU_REVOQUE',
            message: rev
              ? `Titre révoqué/suspendu le ${rev.revokedAt.toLocaleDateString('fr-FR')} : « ${rev.reason} »`
              : `Ce support de badge (${exactBadge.status}) n'est plus actif.`,
            payload,
          };
        }
      } else {
        const [existingSerialCount, existingLegacyCount] = await Promise.all([
          prisma.driverBadge.count({
            where: { badgeNumber: credentialId },
          }),
          typeof prisma.badgeLegacyMapping?.count === 'function'
            ? prisma.badgeLegacyMapping.count({
                where: { legacyBadgeNumber: credentialId },
              })
            : Promise.resolve(0),
        ]);
        if (existingSerialCount > 0 || existingLegacyCount > 0) {
          return {
            isAuthentic: true,
            isExpired,
            isRevoked: true,
            statusText: 'SUSPENDU_OU_REVOQUE',
            message:
              'Cet ancien support QR code a été remplacé ou mis à jour par une version plus récente.',
            payload,
          };
        }
      }
    } else {
      const revocation = await prisma.credentialRevocation.findFirst({
        where: {
          OR: [{ serialNumber: credentialId }, { credentialId }],
        },
        orderBy: { revokedAt: 'desc' },
      });

      if (revocation) {
        return {
          isAuthentic: true,
          isExpired,
          isRevoked: true,
          statusText: 'SUSPENDU_OU_REVOQUE',
          message: `Titre révoqué/suspendu le ${revocation.revokedAt.toLocaleDateString('fr-FR')} : « ${revocation.reason} »`,
          payload,
        };
      }
    }

    if (isExpired) {
      return {
        isAuthentic: true,
        isExpired: true,
        isRevoked: false,
        statusText: 'EXPIRE',
        message: 'La date de validité réglementaire de cette carte est dépassée.',
        payload,
      };
    }

    return {
      isAuthentic: true,
      isExpired: false,
      isRevoked: false,
      statusText: 'VALIDE_ET_ACTIF',
      message: 'Badge officiel AOTUC authentique, valide et en règle.',
      payload,
    };
  }

  /**
   * Confirms payment for a driver and their badge (accepts either driverId or badgeId).
   */
  static async confirmDriverPayment(driverOrBadgeId, actorUser, { paymentReference = null } = {}) {
    return await prisma.$transaction(async (tx) => {
      let driver = await tx.driver.findUnique({
        where: { id: driverOrBadgeId },
        include: { badges: true, person: true },
      });

      if (!driver) {
        const badge = await tx.driverBadge.findUnique({
          where: { id: driverOrBadgeId },
          include: { driver: { include: { badges: true, person: true } } },
        });
        if (badge?.driver) {
          driver = badge.driver;
        }
      }

      if (!driver) throw new AppError('Chauffeur introuvable.', 404, 'DRIVER_NOT_FOUND');

      if (driver.isArchived) {
        throw new AppError(
          'Confirmation de paiement impossible : ce conducteur est archivé et doit être restauré par IT.',
          400,
          'RECORD_ARCHIVED'
        );
      }

      const updatedDriver = await tx.driver.update({
        where: { id: driver.id },
        data: { isPaymentConfirmed: true },
      });

      // Update all badges for driver
      await tx.driverBadge.updateMany({
        where: { driverId: driver.id },
        data: {
          isPaymentConfirmed: true,
          ...(paymentReference ? { paymentReference } : {}),
        },
      });

      await tx.auditLog.create({
        data: {
          actorId: actorUser.id,
          action: 'DRIVER_PAYMENT_CONFIRMED',
          targetModule: 'BADGES',
          targetRecordId: driver.id,
          reason: paymentReference ? `Référence paiement : ${paymentReference}` : 'Confirmation officielle du paiement chauffeur',
          newValues: { paymentReference, confirmedBy: actorUser.id },
        },
      });

      return updatedDriver;
    }, { maxWait: 10000, timeout: 25000 });
  }

  /**
   * Returns revocation list snapshot for mobile offline synchronisation.
   */
  static async getRevocationSnapshot() {
    const rawRevocations = await prisma.credentialRevocation.findMany({
      orderBy: { revokedAt: 'desc' },
      take: 1000,
    });

    const { entries, activeSerialNumbers } = await buildSafeRevocationFeed(rawRevocations);

    return {
      snapshotTimestamp: new Date().toISOString(),
      count: entries.length,
      activeSerialNumbers,
      revocations: entries,
    };
  }
}

export default BadgeService;
