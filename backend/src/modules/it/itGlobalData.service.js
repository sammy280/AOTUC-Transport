import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import prisma from '../../utils/prisma.js';
import { AppError } from '../../middlewares/errorHandler.js';
import logger from '../../utils/logger.js';
import {
  IT_GLOBAL_MODULES,
  DOMAIN_LABELS,
  DELETION_STRATEGIES,
  PROTECTED_TECHNICAL_TARGETS,
  assertMutableModule,
} from './itGlobalData.registry.js';

const VIN_REGEX = /^[A-HJ-NPR-Z0-9]{17}$/;
const ALLOWED_STRATEGIES = new Set(Object.values(DELETION_STRATEGIES));
const ACCEPTED_CONFIRMATIONS = new Set(['SUPPRIMER', 'SUPPRIMER DEFINITIVEMENT', 'DELETE']);

function toSafeJson(value) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(toSafeJson);
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === 'passwordHash') continue; // Never expose credential hashes
      out[k] = toSafeJson(v);
    }
    return out;
  }
  return value;
}

function buildSearchWhere(searchFields, rawQuery) {
  const q = String(rawQuery || '').trim();
  if (!q) return {};

  const clauses = [];
  for (const fieldPath of searchFields) {
    if (fieldPath === 'id') {
      clauses.push({ id: { equals: q } });
      clauses.push({ id: { contains: q, mode: 'insensitive' } });
      continue;
    }
    const parts = fieldPath.split('.');
    if (parts.length === 1) {
      clauses.push({ [parts[0]]: { contains: q, mode: 'insensitive' } });
    } else if (parts.length === 2) {
      clauses.push({ [parts[0]]: { is: { [parts[1]]: { contains: q, mode: 'insensitive' } } } });
    }
  }
  return clauses.length > 0 ? { OR: clauses } : {};
}

function resolveUploadPath(storagePath) {
  if (!storagePath || typeof storagePath !== 'string') return null;
  if (path.isAbsolute(storagePath)) return storagePath;
  return path.resolve(process.cwd(), storagePath);
}

async function safeUnlinkFiles(paths = []) {
  const unique = [...new Set(paths.map(resolveUploadPath).filter(Boolean))];
  const unlinked = [];
  for (const filePath of unique) {
    try {
      await fs.unlink(filePath);
      unlinked.push(filePath);
    } catch {
      // Ignore ENOENT on ephemeral storage or seed metadata without disk files
    }
  }
  return unlinked;
}

function computeSecurityTraceHash(payload) {
  const canonical = JSON.stringify(toSafeJson(payload));
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function makeTraceNumber() {
  return `IT-SEC-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

export async function emitSecurityTrace(db, {
  actor,
  action,
  targetModule,
  targetEntityType,
  targetRecordId,
  strategy = null,
  reason,
  snapshotBefore = null,
  changesAfter = null,
  dependencyReport = null,
  outcome = 'SUCCESS',
  ipAddress = null,
  userAgent = null,
}) {
  const traceNumber = makeTraceNumber();
  const createdAt = new Date();
  const safeBefore = toSafeJson(snapshotBefore);
  const safeAfter = toSafeJson(changesAfter);
  const safeDep = toSafeJson(dependencyReport);
  const actorName = actor ? `${actor.firstName || ''} ${actor.lastName || ''}`.trim() || actor.email || actor.id : null;

  const integrityHash = computeSecurityTraceHash({
    traceNumber,
    actorId: actor?.id || null,
    actorRole: 'IT',
    action,
    targetModule,
    targetEntityType,
    targetRecordId,
    strategy,
    reason,
    snapshotBefore: safeBefore,
    changesAfter: safeAfter,
    dependencyReport: safeDep,
    outcome,
    createdAt: createdAt.toISOString(),
  });

  return db.itSecurityTrace.create({
    data: {
      traceNumber,
      actorId: actor?.id || null,
      actorEmail: actor?.email || null,
      actorName: actorName || null,
      actorRole: 'IT',
      action,
      targetModule,
      targetEntityType: targetEntityType || targetModule,
      targetRecordId: targetRecordId ? String(targetRecordId) : null,
      strategy,
      reason,
      snapshotBefore: safeBefore ?? undefined,
      changesAfter: safeAfter ?? undefined,
      dependencyReport: safeDep ?? undefined,
      outcome,
      ipAddress: ipAddress || null,
      userAgent: userAgent || null,
      integrityHash,
      createdAt,
    },
  });
}

function validateAndCoerceUpdates(spec, rawUpdates) {
  if (!rawUpdates || typeof rawUpdates !== 'object' || Array.isArray(rawUpdates)) {
    throw new AppError('Objet de mise à jour invalide.', 400, 'INVALID_UPDATES_PAYLOAD');
  }

  const fieldMap = new Map(spec.editableFields.map((f) => [f.name, f]));
  const data = {};
  const extraRoleIds = [];
  let hasRoleIdsUpdate = false;

  for (const [key, rawVal] of Object.entries(rawUpdates)) {
    const def = fieldMap.get(key);
    if (!def) {
      throw new AppError(`Le champ "${key}" n'est pas modifiable pour le module ${spec.moduleKey}.`, 400, 'FIELD_NOT_EDITABLE');
    }

    if (def.type === 'roleIds') {
      if (!Array.isArray(rawVal) || rawVal.length === 0) {
        throw new AppError('roleIds doit contenir au moins un rôle valide.', 400, 'VALIDATION_ERROR');
      }
      hasRoleIdsUpdate = true;
      extraRoleIds.push(...rawVal.map((v) => String(v).trim()).filter(Boolean));
      continue;
    }

    if (rawVal === null || rawVal === '') {
      if (!def.nullable && def.type !== 'boolean') {
        throw new AppError(`Le champ "${def.label}" (${key}) est obligatoire et ne peut pas être vide.`, 400, 'VALIDATION_ERROR');
      }
      data[key] = null;
      continue;
    }

    switch (def.type) {
      case 'boolean': {
        if (typeof rawVal === 'boolean') {
          data[key] = rawVal;
        } else if (rawVal === 'true' || rawVal === '1') {
          data[key] = true;
        } else if (rawVal === 'false' || rawVal === '0') {
          data[key] = false;
        } else {
          throw new AppError(`Valeur booléenne invalide pour "${def.label}".`, 400, 'VALIDATION_ERROR');
        }
        break;
      }
      case 'int': {
        const parsed = Number.parseInt(String(rawVal), 10);
        if (!Number.isFinite(parsed)) {
          throw new AppError(`Nombre entier invalide pour "${def.label}".`, 400, 'VALIDATION_ERROR');
        }
        data[key] = parsed;
        break;
      }
      case 'float': {
        const parsed = Number.parseFloat(String(rawVal));
        if (!Number.isFinite(parsed)) {
          throw new AppError(`Nombre décimal invalide pour "${def.label}".`, 400, 'VALIDATION_ERROR');
        }
        data[key] = parsed;
        break;
      }
      case 'bigint': {
        try {
          data[key] = BigInt(String(rawVal).trim());
        } catch {
          throw new AppError(`Montant entier (BigInt) invalide pour "${def.label}".`, 400, 'VALIDATION_ERROR');
        }
        break;
      }
      case 'date': {
        const d = new Date(rawVal);
        if (Number.isNaN(d.getTime())) {
          throw new AppError(`Date ISO invalide pour "${def.label}".`, 400, 'VALIDATION_ERROR');
        }
        data[key] = d;
        break;
      }
      case 'enum': {
        const strVal = String(rawVal).trim();
        if (!def.enumValues || !def.enumValues.includes(strVal)) {
          throw new AppError(
            `Valeur "${strVal}" invalide pour "${def.label}". Valeurs autorisées : ${def.enumValues?.join(', ')}.`,
            400,
            'VALIDATION_ERROR'
          );
        }
        data[key] = strVal;
        break;
      }
      case 'vin': {
        const cleanedVin = String(rawVal).trim().toUpperCase();
        if (/\s/.test(cleanedVin) || cleanedVin.length !== 17 || !VIN_REGEX.test(cleanedVin)) {
          throw new AppError(
            'Le numéro de châssis (VIN) doit contenir exactement 17 caractères alphanumériques majuscules (hors I, O, Q).',
            400,
            'INVALID_VIN'
          );
        }
        data[key] = cleanedVin;
        break;
      }
      default: {
        let strVal = String(rawVal).trim();
        if (def.uppercase) strVal = strVal.toUpperCase();
        if (def.minLength && strVal.length < def.minLength) {
          throw new AppError(`Le champ "${def.label}" doit contenir au moins ${def.minLength} caractères.`, 400, 'VALIDATION_ERROR');
        }
        data[key] = strVal;
      }
    }
  }

  if (Object.keys(data).length === 0 && !hasRoleIdsUpdate) {
    throw new AppError('Aucune modification valide fournie.', 400, 'NO_CHANGES_PROVIDED');
  }

  return { data, hasRoleIdsUpdate, extraRoleIds };
}

// ============================================================================
// DEPENDENCY INSPECTORS & TRANSACTIONAL CLEANUP DAG HELPERS
// ============================================================================

async function collectDocumentsFiles(tx, whereClause) {
  const docs = await tx.document.findMany({ where: whereClause, select: { id: true, storagePath: true } });
  if (docs.length === 0) return { count: 0, files: [] };
  const res = await tx.document.deleteMany({ where: { id: { in: docs.map((d) => d.id) } } });
  return { count: res.count, files: docs.map((d) => d.storagePath).filter(Boolean) };
}

async function deleteBadgesTree(tx, badgeIds, deletedDeps) {
  if (badgeIds.length === 0) return;
  const revRes = await tx.credentialRevocation.deleteMany({
    where: { credentialType: 'DRIVER_BADGE', credentialId: { in: badgeIds } },
  });
  deletedDeps.credentialRevocations = (deletedDeps.credentialRevocations || 0) + revRes.count;

  const legRes = await tx.badgeLegacyMapping.deleteMany({ where: { badgeId: { in: badgeIds } } });
  deletedDeps.badgeLegacyMappings = (deletedDeps.badgeLegacyMappings || 0) + legRes.count;

  const bRes = await tx.driverBadge.deleteMany({ where: { id: { in: badgeIds } } });
  deletedDeps.driverBadges = (deletedDeps.driverBadges || 0) + bRes.count;
}

async function deleteLicencesTree(tx, licenceIds, deletedDeps) {
  if (licenceIds.length === 0) return;
  const revRes = await tx.credentialRevocation.deleteMany({
    where: { credentialType: 'TRANSPORT_LICENCE', credentialId: { in: licenceIds } },
  });
  deletedDeps.credentialRevocations = (deletedDeps.credentialRevocations || 0) + revRes.count;

  const lRes = await tx.transportLicence.deleteMany({ where: { id: { in: licenceIds } } });
  deletedDeps.transportLicences = (deletedDeps.transportLicences || 0) + lRes.count;
}

async function deleteValidationRequestsTree(tx, whereClause, deletedDeps) {
  const reqs = await tx.validationRequest.findMany({ where: whereClause, select: { id: true } });
  if (reqs.length === 0) return;
  const ids = reqs.map((r) => r.id);
  const stepRes = await tx.validationStep.deleteMany({ where: { validationRequestId: { in: ids } } });
  deletedDeps.validationSteps = (deletedDeps.validationSteps || 0) + stepRes.count;
  const reqRes = await tx.validationRequest.deleteMany({ where: { id: { in: ids } } });
  deletedDeps.validationRequests = (deletedDeps.validationRequests || 0) + reqRes.count;
}

async function deleteMissionReportTree(tx, reportIds, deletedDeps, filesToUnlink) {
  if (reportIds.length === 0) return;
  const inspDocs = await tx.inspectionDocument.findMany({
    where: { missionReportId: { in: reportIds } },
    select: { id: true, storagePath: true },
  });
  if (inspDocs.length > 0) {
    filesToUnlink.push(...inspDocs.map((d) => d.storagePath).filter(Boolean));
    const docRes = await tx.inspectionDocument.deleteMany({ where: { id: { in: inspDocs.map((d) => d.id) } } });
    deletedDeps.inspectionDocuments = (deletedDeps.inspectionDocuments || 0) + docRes.count;
  }
  const verRes = await tx.missionReportVersion.deleteMany({ where: { reportId: { in: reportIds } } });
  deletedDeps.missionReportVersions = (deletedDeps.missionReportVersions || 0) + verRes.count;
  const repRes = await tx.missionReport.deleteMany({ where: { id: { in: reportIds } } });
  deletedDeps.missionReports = (deletedDeps.missionReports || 0) + repRes.count;
}

async function deleteFieldInspectionsTree(tx, inspectionIds, deletedDeps, filesToUnlink) {
  if (inspectionIds.length === 0) return;
  const inspDocs = await tx.inspectionDocument.findMany({
    where: { inspectionId: { in: inspectionIds } },
    select: { id: true, storagePath: true },
  });
  if (inspDocs.length > 0) {
    filesToUnlink.push(...inspDocs.map((d) => d.storagePath).filter(Boolean));
    const docRes = await tx.inspectionDocument.deleteMany({ where: { id: { in: inspDocs.map((d) => d.id) } } });
    deletedDeps.inspectionDocuments = (deletedDeps.inspectionDocuments || 0) + docRes.count;
  }
  const insRes = await tx.fieldInspection.deleteMany({ where: { id: { in: inspectionIds } } });
  deletedDeps.fieldInspections = (deletedDeps.fieldInspections || 0) + insRes.count;
}

async function deleteFieldAssignmentsTree(tx, assignmentIds, deletedDeps, detachedDeps, filesToUnlink) {
  if (assignmentIds.length === 0) return;
  const reports = await tx.missionReport.findMany({ where: { assignmentId: { in: assignmentIds } }, select: { id: true } });
  await deleteMissionReportTree(tx, reports.map((r) => r.id), deletedDeps, filesToUnlink);

  const inspections = await tx.fieldInspection.findMany({ where: { assignmentId: { in: assignmentIds } }, select: { id: true } });
  await deleteFieldInspectionsTree(tx, inspections.map((i) => i.id), deletedDeps, filesToUnlink);

  const agentsRes = await tx.fieldAssignmentAgent.deleteMany({ where: { assignmentId: { in: assignmentIds } } });
  deletedDeps.fieldAssignmentAgents = (deletedDeps.fieldAssignmentAgents || 0) + agentsRes.count;

  const recRes = await tx.fieldReceipt.updateMany({
    where: { assignmentId: { in: assignmentIds } },
    data: { assignmentId: null },
  });
  if (recRes.count > 0) detachedDeps.fieldReceipts = (detachedDeps.fieldReceipts || 0) + recRes.count;

  const assignRes = await tx.fieldAssignment.deleteMany({ where: { id: { in: assignmentIds } } });
  deletedDeps.fieldAssignments = (deletedDeps.fieldAssignments || 0) + assignRes.count;
}

async function deleteVehicleTree(tx, vehicleId, deletedDeps, detachedDeps, filesToUnlink) {
  const licences = await tx.transportLicence.findMany({ where: { vehicleId }, select: { id: true } });
  await deleteLicencesTree(tx, licences.map((l) => l.id), deletedDeps);

  const viRes = await tx.vehicleInspection.deleteMany({ where: { vehicleId } });
  if (viRes.count > 0) deletedDeps.vehicleInspections = (deletedDeps.vehicleInspections || 0) + viRes.count;

  const vaRes = await tx.vehicleAssignment.deleteMany({ where: { vehicleId } });
  if (vaRes.count > 0) deletedDeps.vehicleAssignments = (deletedDeps.vehicleAssignments || 0) + vaRes.count;

  await deleteValidationRequestsTree(tx, { entityType: 'VEHICLE_ENROLMENT', targetEntityId: vehicleId }, deletedDeps);

  const docClean = await collectDocumentsFiles(tx, { vehicleId });
  if (docClean.count > 0) {
    deletedDeps.documents = (deletedDeps.documents || 0) + docClean.count;
    filesToUnlink.push(...docClean.files);
  }

  const frRes = await tx.fieldReceipt.updateMany({ where: { vehicleId }, data: { vehicleId: null } });
  if (frRes.count > 0) detachedDeps.fieldReceipts = (detachedDeps.fieldReceipts || 0) + frRes.count;

  const fiRes = await tx.fieldInspection.updateMany({ where: { vehicleId }, data: { vehicleId: null } });
  if (fiRes.count > 0) detachedDeps.fieldInspections = (detachedDeps.fieldInspections || 0) + fiRes.count;

  await tx.vehicle.delete({ where: { id: vehicleId } });
}

async function cleanupOrphanPersonIfUnshared(tx, personId, deletedDeps, detachedDeps, filesToUnlink) {
  if (!personId) return { deletedPerson: false };
  const [remDriver, remOwner] = await Promise.all([
    tx.driver.findUnique({ where: { personId }, select: { id: true } }),
    tx.owner.findUnique({ where: { personId }, select: { id: true } }),
  ]);
  if (remDriver || remOwner) {
    return { deletedPerson: false, preservedSharedPerson: true };
  }
  const docClean = await collectDocumentsFiles(tx, { personId });
  if (docClean.count > 0) {
    deletedDeps.personDocuments = (deletedDeps.personDocuments || 0) + docClean.count;
    filesToUnlink.push(...docClean.files);
  }
  const frRes = await tx.fieldReceipt.updateMany({ where: { personId }, data: { personId: null } });
  if (frRes.count > 0) detachedDeps.fieldReceipts = (detachedDeps.fieldReceipts || 0) + frRes.count;
  const fiRes = await tx.fieldInspection.updateMany({ where: { personId }, data: { personId: null } });
  if (fiRes.count > 0) detachedDeps.fieldInspections = (detachedDeps.fieldInspections || 0) + fiRes.count;

  await tx.person.delete({ where: { id: personId } });
  deletedDeps.orphanPersons = (deletedDeps.orphanPersons || 0) + 1;
  return { deletedPerson: true };
}

async function deleteDriverTree(tx, driverId, deletedDeps, detachedDeps, filesToUnlink) {
  const driver = await tx.driver.findUnique({ where: { id: driverId }, select: { id: true, personId: true } });
  if (!driver) return;

  const badges = await tx.driverBadge.findMany({ where: { driverId }, select: { id: true } });
  await deleteBadgesTree(tx, badges.map((b) => b.id), deletedDeps);

  const legRes = await tx.badgeLegacyMapping.deleteMany({ where: { driverId } });
  if (legRes.count > 0) deletedDeps.badgeLegacyMappings = (deletedDeps.badgeLegacyMappings || 0) + legRes.count;

  const vaRes = await tx.vehicleAssignment.deleteMany({ where: { driverId } });
  if (vaRes.count > 0) deletedDeps.vehicleAssignments = (deletedDeps.vehicleAssignments || 0) + vaRes.count;

  await deleteValidationRequestsTree(tx, { entityType: 'DRIVER_ENROLMENT', targetEntityId: driverId }, deletedDeps);

  const fiRes = await tx.fieldInspection.updateMany({ where: { driverId }, data: { driverId: null } });
  if (fiRes.count > 0) detachedDeps.fieldInspections = (detachedDeps.fieldInspections || 0) + fiRes.count;

  await tx.driver.delete({ where: { id: driverId } });
  await cleanupOrphanPersonIfUnshared(tx, driver.personId, deletedDeps, detachedDeps, filesToUnlink);
}

async function deleteOwnerTree(tx, ownerId, deletedDeps, detachedDeps, filesToUnlink) {
  const owner = await tx.owner.findUnique({
    where: { id: ownerId },
    include: { vehicles: { select: { id: true } } },
  });
  if (!owner) return;

  for (const v of owner.vehicles) {
    await deleteVehicleTree(tx, v.id, deletedDeps, detachedDeps, filesToUnlink);
    deletedDeps.vehicles = (deletedDeps.vehicles || 0) + 1;
  }

  await deleteValidationRequestsTree(tx, { entityType: 'OWNER_ENROLMENT', targetEntityId: ownerId }, deletedDeps);
  await tx.owner.delete({ where: { id: ownerId } });
  await cleanupOrphanPersonIfUnshared(tx, owner.personId, deletedDeps, detachedDeps, filesToUnlink);
}

async function inspectRecordDependencies(db, moduleKey, id, actorId) {
  const spec = IT_GLOBAL_MODULES[moduleKey];
  const record = await db[spec.delegate].findUnique({
    where: { id },
    include: spec.include || undefined,
  });

  if (!record) return null;

  const deps = [];
  const addDep = (relation, count, mode, label) => {
    if (count > 0) deps.push({ relation, count, mode, label });
  };

  let selfDeleteBlocked = false;
  let orphanNote = null;

  switch (moduleKey) {
    case 'user': {
      selfDeleteBlocked = actorId === id;
      const [
        roles,
        tokens,
        audits,
        docs,
        vehAssign,
        valReqs,
        valSteps,
        batches,
        sales,
        ledger,
        supAssign,
        asgAssign,
        cancelAssign,
        missionAgents,
        receipts,
        inspections,
        leadReports,
        revReports,
        subVersions,
        revVersions,
        teams,
        auths,
        opConvs,
        respConvs,
        chatMsgs,
        chatAtts,
      ] = await Promise.all([
        db.userRole.count({ where: { userId: id } }),
        db.refreshToken.count({ where: { userId: id } }),
        db.auditLog.count({ where: { actorId: id } }),
        db.document.count({ where: { uploadedByUserId: id } }),
        db.vehicleAssignment.count({ where: { assignedBy: id } }),
        db.validationRequest.count({ where: { submitterId: id } }),
        db.validationStep.count({ where: { reviewerId: id } }),
        db.ticketBatch.count({ where: { allocatedToUserId: id } }),
        db.ticketSale.count({ where: { sellerUserId: id } }),
        db.financialLedgerEntry.count({ where: { actorUserId: id } }),
        db.fieldAssignment.count({ where: { supervisorId: id } }),
        db.fieldAssignment.count({ where: { assignedUserId: id } }),
        db.fieldAssignment.count({ where: { cancelledByUserId: id } }),
        db.fieldAssignmentAgent.count({ where: { agentUserId: id } }),
        db.fieldReceipt.count({ where: { agentUserId: id } }),
        db.fieldInspection.count({ where: { agentUserId: id } }),
        db.missionReport.count({ where: { leadAuthorId: id } }),
        db.missionReport.count({ where: { reviewedByUserId: id } }),
        db.missionReportVersion.count({ where: { submittedByUserId: id } }),
        db.missionReportVersion.count({ where: { reviewedByUserId: id } }),
        db.fieldTeam.count({ where: { leaderId: id } }),
        db.authority.count({ where: { registeredByUserId: id } }),
        db.conversation.count({ where: { operatorUserId: id } }),
        db.conversation.count({ where: { responsibleUserId: id } }),
        db.chatMessage.count({ where: { senderId: id } }),
        db.chatAttachment.count({ where: { uploadedByUserId: id } }),
      ]);
      addDep('userRoles', roles, 'REQUIRED', 'Rôles assignés (UserRole)');
      addDep('refreshTokens', tokens, 'REQUIRED', 'Jetons de session (RefreshToken)');
      addDep('auditLogs', audits, 'DETACHABLE', 'Journaux d audit (actorId → NULL)');
      addDep('authorities', auths, 'DETACHABLE', 'Autorités enregistrées (registeredByUserId → NULL)');
      addDep('fieldTeams', teams, 'DETACHABLE', 'Équipes dirigées (leaderId → NULL)');
      addDep('assignedFieldAssignments', asgAssign, 'DETACHABLE', 'Missions assignées (assignedUserId → NULL)');
      addDep('cancelledFieldAssignments', cancelAssign, 'DETACHABLE', 'Missions annulées (cancelledByUserId → NULL)');
      addDep('ticketBatches', batches, 'DETACHABLE', 'Lots de tickets alloués (allocatedToUserId → NULL)');
      addDep('reviewedMissionReports', revReports, 'DETACHABLE', 'Rapports révisés (reviewedByUserId → NULL)');
      addDep('reviewedReportVersions', revVersions, 'DETACHABLE', 'Versions révisées (reviewedByUserId → NULL)');
      addDep('documents', docs, 'REQUIRED', 'Documents téléversés');
      addDep('vehicleAssignments', vehAssign, 'REQUIRED', 'Affectations conducteur↔véhicule créées');
      addDep('validationRequests', valReqs, 'REQUIRED', 'Demandes de validation soumises');
      addDep('validationSteps', valSteps, 'REQUIRED', 'Étapes de validation décidées');
      addDep('ticketSales', sales, 'REQUIRED', 'Ventes de tickets');
      addDep('financialLedgerEntries', ledger, 'REQUIRED', 'Écritures grand livre');
      addDep('supervisedFieldAssignments', supAssign, 'REQUIRED', 'Missions supervisées');
      addDep('fieldAssignmentAgents', missionAgents, 'REQUIRED', 'Participations missions terrain');
      addDep('fieldReceipts', receipts, 'REQUIRED', 'Récépissés terrain émis');
      addDep('fieldInspections', inspections, 'REQUIRED', 'Inspections terrain effectuées');
      addDep('leadAuthorMissionReports', leadReports, 'REQUIRED', 'Rapports de mission rédigés');
      addDep('submittedReportVersions', subVersions, 'REQUIRED', 'Versions de rapports soumises');
      addDep('conversations', opConvs + respConvs, 'REQUIRED', 'Conversations messagerie');
      addDep('chatMessages', chatMsgs, 'REQUIRED', 'Messages chat envoyés');
      addDep('chatAttachments', chatAtts, 'REQUIRED', 'Pièces jointes messagerie');
      break;
    }

    case 'role': {
      const c = await db.userRole.count({ where: { roleId: id } });
      addDep('userRoles', c, 'REQUIRED', 'Utilisateurs possédant ce rôle');
      break;
    }

    case 'person': {
      const [drv, own, docs, rec, ins] = await Promise.all([
        db.driver.count({ where: { personId: id } }),
        db.owner.count({ where: { personId: id } }),
        db.document.count({ where: { personId: id } }),
        db.fieldReceipt.count({ where: { personId: id } }),
        db.fieldInspection.count({ where: { personId: id } }),
      ]);
      addDep('driver', drv, 'REQUIRED', 'Profil Conducteur lié');
      addDep('owner', own, 'REQUIRED', 'Profil Propriétaire lié (et ses véhicules)');
      addDep('documents', docs, 'DETACHABLE', 'Documents liés (personId → NULL ou supprimés)');
      addDep('fieldReceipts', rec, 'DETACHABLE', 'Récépissés terrain');
      addDep('fieldInspections', ins, 'DETACHABLE', 'Inspections terrain');
      break;
    }

    case 'driver': {
      const [badges, legacy, assigns, vals, ins, docs, otherOwner] = await Promise.all([
        db.driverBadge.findMany({ where: { driverId: id }, select: { id: true } }),
        db.badgeLegacyMapping.count({ where: { driverId: id } }),
        db.vehicleAssignment.count({ where: { driverId: id } }),
        db.validationRequest.count({ where: { entityType: 'DRIVER_ENROLMENT', targetEntityId: id } }),
        db.fieldInspection.count({ where: { driverId: id } }),
        db.document.count({ where: { personId: record.personId } }),
        db.owner.findUnique({ where: { personId: record.personId }, select: { id: true } }),
      ]);
      const revCount = badges.length
        ? await db.credentialRevocation.count({
            where: { credentialType: 'DRIVER_BADGE', credentialId: { in: badges.map((b) => b.id) } },
          })
        : 0;
      addDep('driverBadges', badges.length, 'REQUIRED', 'Badges conducteurs émis');
      addDep('credentialRevocations', revCount, 'REQUIRED', 'Révocations de badges');
      addDep('badgeLegacyMappings', legacy, 'REQUIRED', 'Correspondances anciens badges');
      addDep('vehicleAssignments', assigns, 'REQUIRED', 'Affectations conducteur↔véhicule');
      addDep('validationRequests', vals, 'REQUIRED', 'Demandes de validation DRIVER');
      addDep('fieldInspections', ins, 'DETACHABLE', 'Contrôles terrain (driverId → NULL)');
      if (!otherOwner) {
        addDep('personDocuments', docs, 'REQUIRED', 'Documents de la personne orpheline');
        orphanNote = 'Le dossier Personne lié n est partagé avec aucun Propriétaire : il sera également nettoyé lors d une suppression complète.';
      } else {
        orphanNote = 'Le dossier Personne lié est partagé avec un profil Propriétaire : il sera conservé.';
      }
      break;
    }

    case 'owner': {
      const [vehicles, vals, otherDriver, docs] = await Promise.all([
        db.vehicle.count({ where: { ownerId: id } }),
        db.validationRequest.count({ where: { entityType: 'OWNER_ENROLMENT', targetEntityId: id } }),
        db.driver.findUnique({ where: { personId: record.personId }, select: { id: true } }),
        db.document.count({ where: { personId: record.personId } }),
      ]);
      addDep('vehicles', vehicles, 'REQUIRED', 'Véhicules rattachés (et leurs licences/inspections/validations)');
      addDep('validationRequests', vals, 'REQUIRED', 'Demandes de validation OWNER_ENROLMENT');
      if (!otherDriver) {
        addDep('personDocuments', docs, 'REQUIRED', 'Documents de la personne orpheline');
        orphanNote = 'Le dossier Personne lié n est partagé avec aucun Conducteur : il sera également nettoyé.';
      } else {
        orphanNote = 'Le dossier Personne lié est partagé avec un Conducteur : il sera conservé.';
      }
      break;
    }

    case 'vehicle': {
      const [lics, vis, assigns, docs, vals, recs, ins] = await Promise.all([
        db.transportLicence.findMany({ where: { vehicleId: id }, select: { id: true } }),
        db.vehicleInspection.count({ where: { vehicleId: id } }),
        db.vehicleAssignment.count({ where: { vehicleId: id } }),
        db.document.count({ where: { vehicleId: id } }),
        db.validationRequest.count({ where: { entityType: 'VEHICLE_ENROLMENT', targetEntityId: id } }),
        db.fieldReceipt.count({ where: { vehicleId: id } }),
        db.fieldInspection.count({ where: { vehicleId: id } }),
      ]);
      const revCount = lics.length
        ? await db.credentialRevocation.count({
            where: { credentialType: 'TRANSPORT_LICENCE', credentialId: { in: lics.map((l) => l.id) } },
          })
        : 0;
      addDep('transportLicences', lics.length, 'REQUIRED', 'Licences de transport');
      addDep('credentialRevocations', revCount, 'REQUIRED', 'Révocations de licences');
      addDep('vehicleInspections', vis, 'REQUIRED', 'Visites techniques');
      addDep('vehicleAssignments', assigns, 'REQUIRED', 'Affectations conducteur↔véhicule');
      addDep('validationRequests', vals, 'REQUIRED', 'Demandes de validation VEHICLE');
      addDep('documents', docs, 'DETACHABLE', 'Documents du véhicule');
      addDep('fieldReceipts', recs, 'DETACHABLE', 'Récépissés terrain (vehicleId → NULL)');
      addDep('fieldInspections', ins, 'DETACHABLE', 'Contrôles terrain (vehicleId → NULL)');
      break;
    }

    case 'driverBadge': {
      const [leg, rev, drvCount] = await Promise.all([
        db.badgeLegacyMapping.count({ where: { badgeId: id } }),
        db.credentialRevocation.count({ where: { credentialType: 'DRIVER_BADGE', credentialId: id } }),
        db.driver.count({ where: { officialBadgeNumber: record.badgeNumber } }),
      ]);
      addDep('badgeLegacyMapping', leg, 'REQUIRED', 'Mapping legacy associé');
      addDep('credentialRevocations', rev, 'REQUIRED', 'Révocations associées');
      addDep('driverOfficialBadgeNumber', drvCount, 'DETACHABLE', 'Référence officialBadgeNumber sur Conducteur (→ NULL)');
      break;
    }

    case 'transportLicence': {
      const rev = await db.credentialRevocation.count({
        where: { credentialType: 'TRANSPORT_LICENCE', credentialId: id },
      });
      addDep('credentialRevocations', rev, 'REQUIRED', 'Révocations associées');
      break;
    }

    case 'validationRequest': {
      const steps = await db.validationStep.count({ where: { validationRequestId: id } });
      addDep('validationSteps', steps, 'REQUIRED', 'Étapes de validation liées');
      break;
    }

    case 'transportUnion': {
      const [drv, own, usr, docs] = await Promise.all([
        db.driver.count({ where: { unionId: id } }),
        db.owner.count({ where: { unionId: id } }),
        db.user.count({ where: { unionId: id } }),
        db.document.count({ where: { unionId: id } }),
      ]);
      addDep('drivers', drv, 'DETACHABLE', 'Conducteurs affiliés (unionId → NULL)');
      addDep('owners', own, 'DETACHABLE', 'Propriétaires affiliés (unionId → NULL)');
      addDep('users', usr, 'DETACHABLE', 'Utilisateurs syndicat (unionId → NULL)');
      addDep('documents', docs, 'DETACHABLE', 'Documents syndicat');
      break;
    }

    case 'authority': {
      const docs = await db.document.count({ where: { authorityId: id } });
      addDep('documents', docs, 'DETACHABLE', 'Documents autorité');
      break;
    }

    case 'commune': {
      const [usr, per, uni, aut, val, stp, tm, rec, asg, ins] = await Promise.all([
        db.user.count({ where: { communeId: id } }),
        db.person.count({ where: { communeId: id } }),
        db.transportUnion.count({ where: { communeId: id } }),
        db.authority.count({ where: { communeId: id } }),
        db.validationRequest.count({ where: { communeId: id } }),
        db.transportStop.count({ where: { communeId: id } }),
        db.fieldTeam.count({ where: { communeId: id } }),
        db.fieldReceipt.count({ where: { communeId: id } }),
        db.fieldAssignment.count({ where: { communeId: id } }),
        db.fieldInspection.count({ where: { communeId: id } }),
      ]);
      addDep('users', usr, 'DETACHABLE', 'Utilisateurs rattachés (communeId → NULL)');
      addDep('persons', per, 'DETACHABLE', 'Personnes rattachées (communeId → NULL)');
      addDep('transportUnions', uni, 'DETACHABLE', 'Syndicats (communeId → NULL)');
      addDep('authorities', aut, 'DETACHABLE', 'Autorités (communeId → NULL)');
      addDep('validationRequests', val, 'DETACHABLE', 'Validations (communeId → NULL)');
      addDep('transportStops', stp, 'DETACHABLE', 'Arrêts (communeId → NULL)');
      addDep('fieldTeams', tm, 'DETACHABLE', 'Équipes terrain (communeId → NULL)');
      addDep('fieldReceipts', rec, 'DETACHABLE', 'Récépissés (communeId → NULL)');
      addDep('fieldAssignments', asg, 'REQUIRED', 'Missions terrain (Restrict)');
      addDep('fieldInspections', ins, 'REQUIRED', 'Inspections terrain (Restrict)');
      break;
    }

    case 'transportLine': {
      const [stops, assigns] = await Promise.all([
        db.lineStop.count({ where: { lineId: id } }),
        db.vehicleAssignment.count({ where: { transportLineId: id } }),
      ]);
      addDep('lineStops', stops, 'REQUIRED', 'Liaisons arrêts sur la ligne');
      addDep('vehicleAssignments', assigns, 'DETACHABLE', 'Affectations véhicule (transportLineId → NULL)');
      break;
    }

    case 'transportStop': {
      const lines = await db.lineStop.count({ where: { stopId: id } });
      addDep('lineStops', lines, 'REQUIRED', 'Liaisons lignes de transport');
      break;
    }

    case 'fieldTeam': {
      const [members, assigns] = await Promise.all([
        db.user.count({ where: { assignedTeamId: id } }),
        db.fieldAssignment.count({ where: { teamId: id } }),
      ]);
      addDep('members', members, 'DETACHABLE', 'Membres d équipe (assignedTeamId → NULL)');
      addDep('fieldAssignments', assigns, 'DETACHABLE', 'Missions terrain (teamId → NULL)');
      break;
    }

    case 'fieldAssignment': {
      const [agents, recs, ins, reps] = await Promise.all([
        db.fieldAssignmentAgent.count({ where: { assignmentId: id } }),
        db.fieldReceipt.count({ where: { assignmentId: id } }),
        db.fieldInspection.count({ where: { assignmentId: id } }),
        db.missionReport.count({ where: { assignmentId: id } }),
      ]);
      addDep('fieldAssignmentAgents', agents, 'REQUIRED', 'Agents affectés');
      addDep('fieldReceipts', recs, 'DETACHABLE', 'Récépissés terrain (assignmentId → NULL)');
      addDep('fieldInspections', ins, 'REQUIRED', 'Inspections terrain');
      addDep('missionReport', reps, 'REQUIRED', 'Rapport de mission (et versions/pièces)');
      break;
    }

    case 'fieldInspection': {
      const docs = await db.inspectionDocument.count({ where: { inspectionId: id } });
      addDep('inspectionDocuments', docs, 'REQUIRED', 'Pièces jointes d inspection');
      break;
    }

    case 'missionReport': {
      const [vers, docs] = await Promise.all([
        db.missionReportVersion.count({ where: { reportId: id } }),
        db.inspectionDocument.count({ where: { missionReportId: id } }),
      ]);
      addDep('versions', vers, 'REQUIRED', 'Versions soumises du rapport');
      addDep('inspectionDocuments', docs, 'REQUIRED', 'Pièces jointes du rapport');
      break;
    }

    case 'ticketTariff': {
      const [batches, sales] = await Promise.all([
        db.ticketBatch.count({ where: { tariffId: id } }),
        db.ticketSale.count({ where: { tariffId: id } }),
      ]);
      addDep('ticketBatches', batches, 'REQUIRED', 'Lots de tickets associés');
      addDep('ticketSales', sales, 'REQUIRED', 'Ventes de tickets associées');
      break;
    }

    case 'ticketBatch': {
      const sales = await db.ticketSale.count({ where: { batchId: id } });
      addDep('ticketSales', sales, 'REQUIRED', 'Ventes enregistrées sur ce lot');
      break;
    }

    case 'financialAccount': {
      const [debits, credits] = await Promise.all([
        db.financialLedgerEntry.count({ where: { debitAccountId: id } }),
        db.financialLedgerEntry.count({ where: { creditAccountId: id } }),
      ]);
      addDep('debitEntries', debits, 'REQUIRED', 'Écritures au débit');
      addDep('creditEntries', credits, 'REQUIRED', 'Écritures au crédit');
      break;
    }

    case 'conversation': {
      const [msgs, atts] = await Promise.all([
        db.chatMessage.count({ where: { conversationId: id } }),
        db.chatAttachment.count({ where: { conversationId: id } }),
      ]);
      addDep('chatMessages', msgs, 'REQUIRED', 'Messages de la conversation');
      addDep('chatAttachments', atts, 'REQUIRED', 'Pièces jointes de la conversation');
      break;
    }

    case 'chatMessage': {
      const atts = await db.chatAttachment.count({ where: { messageId: id } });
      addDep('chatAttachments', atts, 'REQUIRED', 'Pièces jointes du message');
      break;
    }

    default:
      break;
  }

  const requiredCount = deps.filter((d) => d.mode === 'REQUIRED').reduce((sum, d) => sum + d.count, 0);
  const detachableCount = deps.filter((d) => d.mode === 'DETACHABLE').reduce((sum, d) => sum + d.count, 0);
  const totalCount = requiredCount + detachableCount;
  const summary = spec.formatSummary(record);

  return {
    moduleKey,
    labelFr: spec.labelFr,
    id,
    title: summary.title,
    subtitle: summary.subtitle,
    code: summary.code,
    status: summary.status,
    selfDeleteBlocked,
    orphanNote,
    totalDependencies: totalCount,
    requiredDependencies: requiredCount,
    detachableDependencies: detachableCount,
    dependencies: deps,
    compatibleStrategies: {
      [DELETION_STRATEGIES.FAIL_ON_DEPENDENCIES]: !selfDeleteBlocked && totalCount === 0,
      [DELETION_STRATEGIES.DETACH_REFERENCES]: !selfDeleteBlocked && requiredCount === 0,
      [DELETION_STRATEGIES.DELETE_DEPENDENCIES]: !selfDeleteBlocked,
    },
    record: toSafeJson(record),
  };
}

async function detachReferencesForModule(tx, moduleKey, id, record, detachedDeps) {
  switch (moduleKey) {
    case 'user': {
      const r1 = await tx.auditLog.updateMany({ where: { actorId: id }, data: { actorId: null } });
      if (r1.count) detachedDeps.auditLogs = r1.count;
      const r2 = await tx.authority.updateMany({ where: { registeredByUserId: id }, data: { registeredByUserId: null } });
      if (r2.count) detachedDeps.authorities = r2.count;
      const r3 = await tx.fieldTeam.updateMany({ where: { leaderId: id }, data: { leaderId: null } });
      if (r3.count) detachedDeps.fieldTeams = r3.count;
      const r4 = await tx.fieldAssignment.updateMany({ where: { assignedUserId: id }, data: { assignedUserId: null } });
      if (r4.count) detachedDeps.assignedFieldAssignments = r4.count;
      const r5 = await tx.fieldAssignment.updateMany({ where: { cancelledByUserId: id }, data: { cancelledByUserId: null } });
      if (r5.count) detachedDeps.cancelledFieldAssignments = r5.count;
      const r6 = await tx.ticketBatch.updateMany({ where: { allocatedToUserId: id }, data: { allocatedToUserId: null } });
      if (r6.count) detachedDeps.ticketBatches = r6.count;
      const r7 = await tx.missionReport.updateMany({ where: { reviewedByUserId: id }, data: { reviewedByUserId: null } });
      if (r7.count) detachedDeps.reviewedMissionReports = r7.count;
      const r8 = await tx.missionReportVersion.updateMany({ where: { reviewedByUserId: id }, data: { reviewedByUserId: null } });
      if (r8.count) detachedDeps.reviewedReportVersions = r8.count;
      break;
    }
    case 'person': {
      const r1 = await tx.document.updateMany({ where: { personId: id }, data: { personId: null } });
      if (r1.count) detachedDeps.documents = r1.count;
      const r2 = await tx.fieldReceipt.updateMany({ where: { personId: id }, data: { personId: null } });
      if (r2.count) detachedDeps.fieldReceipts = r2.count;
      const r3 = await tx.fieldInspection.updateMany({ where: { personId: id }, data: { personId: null } });
      if (r3.count) detachedDeps.fieldInspections = r3.count;
      break;
    }
    case 'driver': {
      const r = await tx.fieldInspection.updateMany({ where: { driverId: id }, data: { driverId: null } });
      if (r.count) detachedDeps.fieldInspections = r.count;
      break;
    }
    case 'vehicle': {
      const r1 = await tx.document.updateMany({ where: { vehicleId: id }, data: { vehicleId: null } });
      if (r1.count) detachedDeps.documents = r1.count;
      const r2 = await tx.fieldReceipt.updateMany({ where: { vehicleId: id }, data: { vehicleId: null } });
      if (r2.count) detachedDeps.fieldReceipts = r2.count;
      const r3 = await tx.fieldInspection.updateMany({ where: { vehicleId: id }, data: { vehicleId: null } });
      if (r3.count) detachedDeps.fieldInspections = r3.count;
      break;
    }
    case 'driverBadge': {
      if (record?.badgeNumber) {
        const r = await tx.driver.updateMany({
          where: { officialBadgeNumber: record.badgeNumber },
          data: { officialBadgeNumber: null },
        });
        if (r.count) detachedDeps.driverOfficialBadgeNumber = r.count;
      }
      break;
    }
    case 'transportUnion': {
      const r1 = await tx.driver.updateMany({ where: { unionId: id }, data: { unionId: null } });
      if (r1.count) detachedDeps.drivers = r1.count;
      const r2 = await tx.owner.updateMany({ where: { unionId: id }, data: { unionId: null } });
      if (r2.count) detachedDeps.owners = r2.count;
      const r3 = await tx.user.updateMany({ where: { unionId: id }, data: { unionId: null } });
      if (r3.count) detachedDeps.users = r3.count;
      const r4 = await tx.document.updateMany({ where: { unionId: id }, data: { unionId: null } });
      if (r4.count) detachedDeps.documents = r4.count;
      break;
    }
    case 'authority': {
      const r = await tx.document.updateMany({ where: { authorityId: id }, data: { authorityId: null } });
      if (r.count) detachedDeps.documents = r.count;
      break;
    }
    case 'commune': {
      const ops = [
        ['users', tx.user.updateMany({ where: { communeId: id }, data: { communeId: null } })],
        ['persons', tx.person.updateMany({ where: { communeId: id }, data: { communeId: null } })],
        ['transportUnions', tx.transportUnion.updateMany({ where: { communeId: id }, data: { communeId: null } })],
        ['authorities', tx.authority.updateMany({ where: { communeId: id }, data: { communeId: null } })],
        ['validationRequests', tx.validationRequest.updateMany({ where: { communeId: id }, data: { communeId: null } })],
        ['transportStops', tx.transportStop.updateMany({ where: { communeId: id }, data: { communeId: null } })],
        ['fieldTeams', tx.fieldTeam.updateMany({ where: { communeId: id }, data: { communeId: null } })],
        ['fieldReceipts', tx.fieldReceipt.updateMany({ where: { communeId: id }, data: { communeId: null } })],
      ];
      for (const [k, promise] of ops) {
        const res = await promise;
        if (res.count) detachedDeps[k] = res.count;
      }
      break;
    }
    case 'transportLine': {
      const r = await tx.vehicleAssignment.updateMany({ where: { transportLineId: id }, data: { transportLineId: null } });
      if (r.count) detachedDeps.vehicleAssignments = r.count;
      break;
    }
    case 'fieldTeam': {
      const r1 = await tx.user.updateMany({ where: { assignedTeamId: id }, data: { assignedTeamId: null } });
      if (r1.count) detachedDeps.members = r1.count;
      const r2 = await tx.fieldAssignment.updateMany({ where: { teamId: id }, data: { teamId: null } });
      if (r2.count) detachedDeps.fieldAssignments = r2.count;
      break;
    }
    case 'fieldAssignment': {
      const r = await tx.fieldReceipt.updateMany({ where: { assignmentId: id }, data: { assignmentId: null } });
      if (r.count) detachedDeps.fieldReceipts = r.count;
      break;
    }
    default:
      break;
  }
}

async function deleteCascadeForModule(tx, moduleKey, id, record, deletedDeps, detachedDeps, filesToUnlink) {
  switch (moduleKey) {
    case 'user': {
      await detachReferencesForModule(tx, 'user', id, record, detachedDeps);

      const ur = await tx.userRole.deleteMany({ where: { userId: id } });
      if (ur.count) deletedDeps.userRoles = ur.count;
      const rt = await tx.refreshToken.deleteMany({ where: { userId: id } });
      if (rt.count) deletedDeps.refreshTokens = rt.count;

      const authoredReports = await tx.missionReport.findMany({ where: { leadAuthorId: id }, select: { id: true } });
      await deleteMissionReportTree(tx, authoredReports.map((r) => r.id), deletedDeps, filesToUnlink);

      const subVersions = await tx.missionReportVersion.deleteMany({ where: { submittedByUserId: id } });
      if (subVersions.count) deletedDeps.missionReportVersions = (deletedDeps.missionReportVersions || 0) + subVersions.count;

      const supAssignments = await tx.fieldAssignment.findMany({ where: { supervisorId: id }, select: { id: true } });
      await deleteFieldAssignmentsTree(tx, supAssignments.map((a) => a.id), deletedDeps, detachedDeps, filesToUnlink);

      const agentInsp = await tx.fieldInspection.findMany({ where: { agentUserId: id }, select: { id: true } });
      await deleteFieldInspectionsTree(tx, agentInsp.map((i) => i.id), deletedDeps, filesToUnlink);

      const faa = await tx.fieldAssignmentAgent.deleteMany({ where: { agentUserId: id } });
      if (faa.count) deletedDeps.fieldAssignmentAgents = (deletedDeps.fieldAssignmentAgents || 0) + faa.count;

      const fr = await tx.fieldReceipt.deleteMany({ where: { agentUserId: id } });
      if (fr.count) deletedDeps.fieldReceipts = (deletedDeps.fieldReceipts || 0) + fr.count;

      const vs = await tx.validationStep.deleteMany({ where: { reviewerId: id } });
      if (vs.count) deletedDeps.validationSteps = (deletedDeps.validationSteps || 0) + vs.count;

      await deleteValidationRequestsTree(tx, { submitterId: id }, deletedDeps);

      const va = await tx.vehicleAssignment.deleteMany({ where: { assignedBy: id } });
      if (va.count) deletedDeps.vehicleAssignments = (deletedDeps.vehicleAssignments || 0) + va.count;

      const docs = await collectDocumentsFiles(tx, { uploadedByUserId: id });
      if (docs.count) {
        deletedDeps.documents = (deletedDeps.documents || 0) + docs.count;
        filesToUnlink.push(...docs.files);
      }

      const ts = await tx.ticketSale.deleteMany({ where: { sellerUserId: id } });
      if (ts.count) deletedDeps.ticketSales = ts.count;

      const fl = await tx.financialLedgerEntry.deleteMany({ where: { actorUserId: id } });
      if (fl.count) deletedDeps.financialLedgerEntries = fl.count;

      const userChatAtt = await tx.chatAttachment.deleteMany({ where: { uploadedByUserId: id } });
      if (userChatAtt.count) deletedDeps.chatAttachments = (deletedDeps.chatAttachments || 0) + userChatAtt.count;
      const userChatMsg = await tx.chatMessage.deleteMany({ where: { senderId: id } });
      if (userChatMsg.count) deletedDeps.chatMessages = (deletedDeps.chatMessages || 0) + userChatMsg.count;
      const userConvs = await tx.conversation.deleteMany({
        where: { OR: [{ operatorUserId: id }, { responsibleUserId: id }] },
      });
      if (userConvs.count) deletedDeps.conversations = (deletedDeps.conversations || 0) + userConvs.count;

      await tx.user.delete({ where: { id } });
      break;
    }

    case 'role': {
      const ur = await tx.userRole.deleteMany({ where: { roleId: id } });
      if (ur.count) deletedDeps.userRoles = ur.count;
      await tx.role.delete({ where: { id } });
      break;
    }

    case 'person': {
      const [drv, own] = await Promise.all([
        tx.driver.findUnique({ where: { personId: id }, select: { id: true } }),
        tx.owner.findUnique({ where: { personId: id }, select: { id: true } }),
      ]);
      if (drv) {
        // Delete driver subtree first (person will remain until owner check finishes)
        const badges = await tx.driverBadge.findMany({ where: { driverId: drv.id }, select: { id: true } });
        await deleteBadgesTree(tx, badges.map((b) => b.id), deletedDeps);
        const leg = await tx.badgeLegacyMapping.deleteMany({ where: { driverId: drv.id } });
        if (leg.count) deletedDeps.badgeLegacyMappings = (deletedDeps.badgeLegacyMappings || 0) + leg.count;
        const va = await tx.vehicleAssignment.deleteMany({ where: { driverId: drv.id } });
        if (va.count) deletedDeps.vehicleAssignments = (deletedDeps.vehicleAssignments || 0) + va.count;
        await deleteValidationRequestsTree(tx, { entityType: 'DRIVER_ENROLMENT', targetEntityId: drv.id }, deletedDeps);
        await tx.fieldInspection.updateMany({ where: { driverId: drv.id }, data: { driverId: null } });
        await tx.driver.delete({ where: { id: drv.id } });
        deletedDeps.drivers = 1;
      }
      if (own) {
        const vehicles = await tx.vehicle.findMany({ where: { ownerId: own.id }, select: { id: true } });
        for (const v of vehicles) {
          await deleteVehicleTree(tx, v.id, deletedDeps, detachedDeps, filesToUnlink);
          deletedDeps.vehicles = (deletedDeps.vehicles || 0) + 1;
        }
        await tx.owner.delete({ where: { id: own.id } });
        deletedDeps.owners = 1;
      }
      const docs = await collectDocumentsFiles(tx, { personId: id });
      if (docs.count) {
        deletedDeps.documents = (deletedDeps.documents || 0) + docs.count;
        filesToUnlink.push(...docs.files);
      }
      await tx.fieldReceipt.updateMany({ where: { personId: id }, data: { personId: null } });
      await tx.fieldInspection.updateMany({ where: { personId: id }, data: { personId: null } });
      await tx.person.delete({ where: { id } });
      break;
    }

    case 'driver':
      await deleteDriverTree(tx, id, deletedDeps, detachedDeps, filesToUnlink);
      break;

    case 'owner':
      await deleteOwnerTree(tx, id, deletedDeps, detachedDeps, filesToUnlink);
      break;

    case 'vehicle':
      await deleteVehicleTree(tx, id, deletedDeps, detachedDeps, filesToUnlink);
      break;

    case 'driverBadge': {
      await detachReferencesForModule(tx, 'driverBadge', id, record, detachedDeps);
      await deleteBadgesTree(tx, [id], deletedDeps);
      delete deletedDeps.driverBadges; // target itself
      break;
    }

    case 'transportLicence': {
      await deleteLicencesTree(tx, [id], deletedDeps);
      delete deletedDeps.transportLicences;
      break;
    }

    case 'document': {
      if (record?.storagePath) filesToUnlink.push(record.storagePath);
      await tx.document.delete({ where: { id } });
      break;
    }

    case 'inspectionDocument': {
      if (record?.storagePath) filesToUnlink.push(record.storagePath);
      await tx.inspectionDocument.delete({ where: { id } });
      break;
    }

    case 'validationRequest':
      await deleteValidationRequestsTree(tx, { id }, deletedDeps);
      delete deletedDeps.validationRequests;
      break;

    case 'transportUnion': {
      const r1 = await tx.driver.updateMany({ where: { unionId: id }, data: { unionId: null } });
      if (r1.count) detachedDeps.drivers = r1.count;
      const r2 = await tx.owner.updateMany({ where: { unionId: id }, data: { unionId: null } });
      if (r2.count) detachedDeps.owners = r2.count;
      const r3 = await tx.user.updateMany({ where: { unionId: id }, data: { unionId: null } });
      if (r3.count) detachedDeps.users = r3.count;
      const docs = await collectDocumentsFiles(tx, { unionId: id });
      if (docs.count) {
        deletedDeps.documents = docs.count;
        filesToUnlink.push(...docs.files);
      }
      await tx.transportUnion.delete({ where: { id } });
      break;
    }

    case 'authority': {
      const docs = await collectDocumentsFiles(tx, { authorityId: id });
      if (docs.count) {
        deletedDeps.documents = docs.count;
        filesToUnlink.push(...docs.files);
      }
      await tx.authority.delete({ where: { id } });
      break;
    }

    case 'commune': {
      await detachReferencesForModule(tx, 'commune', id, record, detachedDeps);
      const assignments = await tx.fieldAssignment.findMany({ where: { communeId: id }, select: { id: true } });
      await deleteFieldAssignmentsTree(tx, assignments.map((a) => a.id), deletedDeps, detachedDeps, filesToUnlink);
      const orphanInsp = await tx.fieldInspection.findMany({ where: { communeId: id }, select: { id: true } });
      await deleteFieldInspectionsTree(tx, orphanInsp.map((i) => i.id), deletedDeps, filesToUnlink);
      await tx.commune.delete({ where: { id } });
      break;
    }

    case 'transportLine': {
      await detachReferencesForModule(tx, 'transportLine', id, record, detachedDeps);
      const ls = await tx.lineStop.deleteMany({ where: { lineId: id } });
      if (ls.count) deletedDeps.lineStops = ls.count;
      await tx.transportLine.delete({ where: { id } });
      break;
    }

    case 'transportStop': {
      const ls = await tx.lineStop.deleteMany({ where: { stopId: id } });
      if (ls.count) deletedDeps.lineStops = ls.count;
      await tx.transportStop.delete({ where: { id } });
      break;
    }

    case 'fieldTeam': {
      await detachReferencesForModule(tx, 'fieldTeam', id, record, detachedDeps);
      await tx.fieldTeam.delete({ where: { id } });
      break;
    }

    case 'fieldAssignment': {
      await deleteFieldAssignmentsTree(tx, [id], deletedDeps, detachedDeps, filesToUnlink);
      delete deletedDeps.fieldAssignments;
      break;
    }

    case 'fieldInspection': {
      await deleteFieldInspectionsTree(tx, [id], deletedDeps, filesToUnlink);
      delete deletedDeps.fieldInspections;
      break;
    }

    case 'missionReport': {
      await deleteMissionReportTree(tx, [id], deletedDeps, filesToUnlink);
      delete deletedDeps.missionReports;
      break;
    }

    case 'ticketTariff': {
      const batches = await tx.ticketBatch.findMany({ where: { tariffId: id }, select: { id: true } });
      const sales = await tx.ticketSale.deleteMany({
        where: { OR: [{ tariffId: id }, ...(batches.length ? [{ batchId: { in: batches.map((b) => b.id) } }] : [])] },
      });
      if (sales.count) deletedDeps.ticketSales = sales.count;
      const bRes = await tx.ticketBatch.deleteMany({ where: { tariffId: id } });
      if (bRes.count) deletedDeps.ticketBatches = bRes.count;
      await tx.ticketTariff.delete({ where: { id } });
      break;
    }

    case 'ticketBatch': {
      const sales = await tx.ticketSale.deleteMany({ where: { batchId: id } });
      if (sales.count) deletedDeps.ticketSales = sales.count;
      await tx.ticketBatch.delete({ where: { id } });
      break;
    }

    case 'ticketSale': {
      if (record?.batchId && record?.quantitySold > 0) {
        const batch = await tx.ticketBatch.findUnique({ where: { id: record.batchId }, select: { id: true, totalCount: true, remainingCount: true } });
        if (batch) {
          const restored = Math.min(batch.totalCount, batch.remainingCount + record.quantitySold);
          await tx.ticketBatch.update({
            where: { id: batch.id },
            data: { remainingCount: restored, status: restored > 0 ? 'ALLOUE_DISTRIBUTEUR' : 'EPUISE' },
          });
          detachedDeps.restoredBatchTickets = record.quantitySold;
        }
      }
      await tx.ticketSale.delete({ where: { id } });
      break;
    }

    case 'financialAccount': {
      const entries = await tx.financialLedgerEntry.deleteMany({
        where: { OR: [{ debitAccountId: id }, { creditAccountId: id }] },
      });
      if (entries.count) deletedDeps.financialLedgerEntries = entries.count;
      await tx.financialAccount.delete({ where: { id } });
      break;
    }

    default: {
      const spec = IT_GLOBAL_MODULES[moduleKey];
      await tx[spec.delegate].delete({ where: { id } });
      break;
    }
  }
}

export class ITGlobalDataService {
  /**
   * 1. List all governed application modules + protected non-deletable targets
   */
  static async listModules() {
    const modules = Object.values(IT_GLOBAL_MODULES).map((m) => ({
      moduleKey: m.moduleKey,
      domain: m.domain,
      domainLabel: DOMAIN_LABELS[m.domain] || m.domain,
      labelFr: m.labelFr,
      tableName: m.tableName,
      supportsDetach: m.supportsDetach,
      dependencyNotes: m.dependencyNotes,
      searchFields: m.searchFields,
      editableFields: m.editableFields,
    }));

    // Live lightweight row counts per table from pg_stat or Prisma counts
    const countsEntries = await Promise.all(
      modules.map(async (m) => {
        try {
          const c = await prisma[IT_GLOBAL_MODULES[m.moduleKey].delegate].count();
          return [m.moduleKey, c];
        } catch {
          return [m.moduleKey, null];
        }
      })
    );
    const counts = Object.fromEntries(countsEntries);

    return {
      modules: modules.map((m) => ({ ...m, rowCount: counts[m.moduleKey] ?? 0 })),
      domains: DOMAIN_LABELS,
      strategies: Object.values(DELETION_STRATEGIES),
      protectedTargets: [...PROTECTED_TECHNICAL_TARGETS],
    };
  }

  /**
   * 2. Search & paginate records in a given module
   */
  static async searchRecords({ moduleKey, search = '', page = 1, limit = 25 }) {
    const guard = assertMutableModule(moduleKey);
    if (!guard.allowed) {
      throw new AppError(
        guard.code === 'PROTECTED_SECURITY_OR_INFRA_TARGET'
          ? 'Cette ressource technique ou de trace de sécurité est protégée et ne peut pas être modifiée ou supprimée.'
          : `Module "${moduleKey}" inconnu.`,
        guard.code === 'PROTECTED_SECURITY_OR_INFRA_TARGET' ? 403 : 400,
        guard.code
      );
    }

    const { spec } = guard;
    const take = Math.min(Math.max(Number(limit) || 25, 1), 100);
    const currentPage = Math.max(Number(page) || 1, 1);
    const skip = (currentPage - 1) * take;
    const where = buildSearchWhere(spec.searchFields, search);

    const [total, rows] = await Promise.all([
      prisma[spec.delegate].count({ where }),
      prisma[spec.delegate].findMany({
        where,
        include: spec.include || undefined,
        orderBy: spec.orderBy || undefined,
        skip,
        take,
      }),
    ]);

    return {
      moduleKey: spec.moduleKey,
      labelFr: spec.labelFr,
      tableName: spec.tableName,
      supportsDetach: spec.supportsDetach,
      editableFields: spec.editableFields,
      records: rows.map((row) => {
        const summary = spec.formatSummary(row);
        return {
          id: row.id,
          ...summary,
          raw: toSafeJson(row),
        };
      }),
      pagination: {
        page: currentPage,
        limit: take,
        total,
        totalPages: Math.ceil(total / take) || 1,
      },
    };
  }

  /**
   * 3. Inspect dependencies for single or multiple records
   */
  static async inspectDependencies({ moduleKey, ids, actorId }) {
    const guard = assertMutableModule(moduleKey);
    if (!guard.allowed) {
      throw new AppError(
        guard.code === 'PROTECTED_SECURITY_OR_INFRA_TARGET'
          ? 'Ressource protégée : inspection de suppression non autorisée sur les tables techniques ou traces de sécurité.'
          : `Module "${moduleKey}" inconnu.`,
        guard.code === 'PROTECTED_SECURITY_OR_INFRA_TARGET' ? 403 : 400,
        guard.code
      );
    }

    const cleanIds = [...new Set((Array.isArray(ids) ? ids : [ids]).map((v) => String(v || '').trim()).filter(Boolean))];
    if (cleanIds.length === 0 || cleanIds.length > 200) {
      throw new AppError('Fournissez entre 1 et 200 identifiants à inspecter.', 400, 'INVALID_IDS');
    }

    const items = [];
    for (const id of cleanIds) {
      const inspection = await inspectRecordDependencies(prisma, moduleKey, id, actorId);
      if (!inspection) {
        items.push({ moduleKey, id, found: false, title: id, dependencies: [], totalDependencies: 0 });
      } else {
        items.push({ found: true, ...inspection });
      }
    }

    return {
      moduleKey,
      labelFr: guard.spec.labelFr,
      supportsDetach: guard.spec.supportsDetach,
      count: items.length,
      items,
    };
  }

  /**
   * 4. Edit any record in any governed module ("edit too") + emit independent security trace
   */
  static async editRecord({ moduleKey, id, updates, reason, actor, ipAddress, userAgent }) {
    const guard = assertMutableModule(moduleKey);
    if (!guard.allowed) {
      throw new AppError(
        guard.code === 'PROTECTED_SECURITY_OR_INFRA_TARGET'
          ? 'Action interdite : les traces de sécurité IT, tables Prisma et infrastructures sont immuables.'
          : `Module "${moduleKey}" inconnu.`,
        guard.code === 'PROTECTED_SECURITY_OR_INFRA_TARGET' ? 403 : 400,
        guard.code
      );
    }

    if (!reason || typeof reason !== 'string' || reason.trim().length < 5) {
      throw new AppError('Un motif obligatoire (minimum 5 caractères) est requis pour toute modification IT.', 400, 'REASON_REQUIRED');
    }

    const { spec } = guard;
    const { data, hasRoleIdsUpdate, extraRoleIds } = validateAndCoerceUpdates(spec, updates);

    const { updatedRecord, trace, beforeSnapshot } = await prisma.$transaction(async (tx) => {
      const existing = await tx[spec.delegate].findUnique({
        where: { id },
        include: spec.include || undefined,
      });

      if (!existing) {
        throw new AppError(`Enregistrement ${id} introuvable dans le module ${spec.labelFr}.`, 404, 'RECORD_NOT_FOUND');
      }

      if (moduleKey === 'user' && actor?.id === id && (data.isActive === false || data.isArchived === true || data.accountStatus === 'DEACTIVATED' || data.accountStatus === 'ARCHIVED')) {
        throw new AppError('Auto-blocage interdit : un opérateur IT ne peut pas désactiver ou archiver son propre compte actif.', 403, 'SELF_LOCKOUT_FORBIDDEN');
      }

      if (hasRoleIdsUpdate && moduleKey === 'user') {
        const validRoles = await tx.role.findMany({ where: { id: { in: extraRoleIds } } });
        if (validRoles.length !== extraRoleIds.length) {
          throw new AppError('Un ou plusieurs roleIds fournis sont invalides.', 400, 'INVALID_ROLE_IDS');
        }
        if (actor?.id === id && !validRoles.some((r) => r.name === 'IT')) {
          throw new AppError('Auto-blocage interdit : un opérateur IT ne peut pas retirer son propre rôle IT.', 403, 'SELF_LOCKOUT_FORBIDDEN');
        }
        await tx.userRole.deleteMany({ where: { userId: id } });
        await tx.userRole.createMany({
          data: extraRoleIds.map((roleId) => ({ userId: id, roleId })),
        });
      }

      const updated = Object.keys(data).length > 0
        ? await tx[spec.delegate].update({
            where: { id },
            data,
            include: spec.include || undefined,
          })
        : await tx[spec.delegate].findUnique({
            where: { id },
            include: spec.include || undefined,
          });

      const securityTrace = await emitSecurityTrace(tx, {
        actor,
        action: 'IT_GLOBAL_EDIT',
        targetModule: spec.moduleKey,
        targetEntityType: spec.tableName,
        targetRecordId: id,
        reason: reason.trim(),
        snapshotBefore: existing,
        changesAfter: updated,
        ipAddress,
        userAgent,
      });

      return { updatedRecord: updated, trace: securityTrace, beforeSnapshot: existing };
    });

    if (moduleKey !== 'auditLog' && actor?.id) {
      try {
        await prisma.auditLog.create({
          data: {
            actor: { connect: { id: actor.id } },
            actorRole: 'IT',
            action: 'IT_GLOBAL_EDIT',
            targetModule: spec.moduleKey.toUpperCase(),
            targetEntityType: spec.tableName,
            targetRecordId: String(id),
            previousValues: toSafeJson(beforeSnapshot),
            newValues: toSafeJson(updatedRecord),
            reason: `[TRACE=${trace.traceNumber}] ${reason.trim()}`,
            outcome: 'SUCCESS',
            ipAddress: ipAddress || null,
            userAgent: userAgent || null,
          },
        });
      } catch (err) {
        logger.warn('Non-blocking auditLog create failed after IT_GLOBAL_EDIT', { error: err.message });
      }
    }

    return {
      moduleKey: spec.moduleKey,
      id,
      record: toSafeJson(updatedRecord),
      summary: spec.formatSummary(updatedRecord),
      traceNumber: trace.traceNumber,
      traceId: trace.id,
    };
  }

  /**
   * 5. Single & Bulk Permanent Deletion with explicit dependency strategy + independent immutable trace
   */
  static async deleteRecords({
    moduleKey,
    ids,
    strategy = DELETION_STRATEGIES.FAIL_ON_DEPENDENCIES,
    reason,
    confirmText,
    actor,
    ipAddress,
    userAgent,
  }) {
    const guard = assertMutableModule(moduleKey);
    if (!guard.allowed) {
      throw new AppError(
        guard.code === 'PROTECTED_SECURITY_OR_INFRA_TARGET'
          ? 'Action strictement bloquée : les traces de sécurité IT, tables techniques Prisma et infrastructures ne peuvent pas être supprimées.'
          : `Module "${moduleKey}" inconnu.`,
        guard.code === 'PROTECTED_SECURITY_OR_INFRA_TARGET' ? 403 : 400,
        guard.code
      );
    }

    if (!ALLOWED_STRATEGIES.has(strategy)) {
      throw new AppError(
        `Stratégie de suppression invalide "${strategy}". Valeurs autorisées : ${[...ALLOWED_STRATEGIES].join(', ')}.`,
        400,
        'INVALID_DELETION_STRATEGY'
      );
    }

    if (!reason || typeof reason !== 'string' || reason.trim().length < 5) {
      throw new AppError('Un motif obligatoire (minimum 5 caractères) est requis pour toute suppression définitive.', 400, 'REASON_REQUIRED');
    }

    const cleanConfirm = String(confirmText || '').trim().toUpperCase();
    if (!ACCEPTED_CONFIRMATIONS.has(cleanConfirm)) {
      throw new AppError(
        'Confirmation explicite requise : saisissez exactement "SUPPRIMER" pour exécuter la suppression définitive.',
        400,
        'CONFIRMATION_REQUIRED'
      );
    }

    const cleanIds = [...new Set((Array.isArray(ids) ? ids : [ids]).map((v) => String(v || '').trim()).filter(Boolean))];
    if (cleanIds.length === 0 || cleanIds.length > 500) {
      throw new AppError('Fournissez entre 1 et 500 identifiants pour la suppression.', 400, 'INVALID_IDS');
    }

    const { spec } = guard;
    const isBulk = cleanIds.length > 1;
    const results = [];

    for (const id of cleanIds) {
      if (moduleKey === 'user' && actor?.id === id) {
        results.push({
          id,
          label: actor.email || id,
          status: 'FAILED',
          code: 'SELF_DELETE_FORBIDDEN',
          message: 'Auto-suppression interdite : un opérateur IT ne peut pas supprimer son propre compte connecté.',
          deletedDependencies: {},
          detachedDependencies: {},
          filesRemoved: 0,
        });
        continue;
      }

      const filesToUnlink = [];
      const deletedDeps = {};
      const detachedDeps = {};

      try {
        const txResult = await prisma.$transaction(
          async (tx) => {
            const inspection = await inspectRecordDependencies(tx, moduleKey, id, actor?.id);
            if (!inspection) {
              return { status: 'FAILED', code: 'RECORD_NOT_FOUND', message: 'Enregistrement introuvable.' };
            }

            if (strategy === DELETION_STRATEGIES.FAIL_ON_DEPENDENCIES && inspection.totalDependencies > 0) {
              return {
                status: 'FAILED',
                code: 'DEPENDENCIES_EXIST',
                message: `Suppression bloquée par ${inspection.totalDependencies} dépendance(s) existante(s) sous la stratégie FAIL_ON_DEPENDENCIES.`,
                label: inspection.title,
                dependencies: inspection.dependencies,
              };
            }

            if (strategy === DELETION_STRATEGIES.DETACH_REFERENCES) {
              if (inspection.requiredDependencies > 0) {
                return {
                  status: 'FAILED',
                  code: 'REQUIRED_DEPENDENCIES_EXIST',
                  message: `Détachement insuffisant : ${inspection.requiredDependencies} dépendance(s) requise(s) empêchent la suppression sans stratégie DELETE_DEPENDENCIES.`,
                  label: inspection.title,
                  dependencies: inspection.dependencies,
                };
              }
              await detachReferencesForModule(tx, moduleKey, id, inspection.record, detachedDeps);
              await tx[spec.delegate].delete({ where: { id } });
            } else {
              // Either FAIL_ON_DEPENDENCIES with 0 dependencies OR DELETE_DEPENDENCIES
              if (strategy === DELETION_STRATEGIES.DELETE_DEPENDENCIES) {
                await deleteCascadeForModule(tx, moduleKey, id, inspection.record, deletedDeps, detachedDeps, filesToUnlink);
              } else {
                await tx[spec.delegate].delete({ where: { id } });
              }
            }

            const trace = await emitSecurityTrace(tx, {
              actor,
              action: isBulk ? 'IT_BULK_DELETE_ITEM' : 'IT_GLOBAL_DELETE',
              targetModule: spec.moduleKey,
              targetEntityType: spec.tableName,
              targetRecordId: id,
              strategy,
              reason: reason.trim(),
              snapshotBefore: inspection.record,
              dependencyReport: {
                inspectedDependencies: inspection.dependencies,
                deletedDependencies: deletedDeps,
                detachedDependencies: detachedDeps,
                orphanNote: inspection.orphanNote,
              },
              outcome: 'SUCCESS',
              ipAddress,
              userAgent,
            });

            return {
              status: 'DELETED',
              label: inspection.title,
              traceNumber: trace.traceNumber,
              traceId: trace.id,
              snapshotBefore: inspection.record,
            };
          },
          { timeout: 30000 }
        );

        if (txResult.status !== 'DELETED') {
          results.push({
            id,
            label: txResult.label || id,
            status: 'FAILED',
            code: txResult.code,
            message: txResult.message,
            dependencies: txResult.dependencies || [],
            deletedDependencies: {},
            detachedDependencies: {},
            filesRemoved: 0,
          });
          continue;
        }

        const unlinked = await safeUnlinkFiles(filesToUnlink);

        if (moduleKey !== 'auditLog' && actor?.id) {
          try {
            await prisma.auditLog.create({
              data: {
                actor: { connect: { id: actor.id } },
                actorRole: 'IT',
                action: isBulk ? 'IT_BULK_DELETE' : 'IT_GLOBAL_DELETE',
                targetModule: spec.moduleKey.toUpperCase(),
                targetEntityType: spec.tableName,
                targetRecordId: String(id),
                previousValues: txResult.snapshotBefore,
                reason: `[${strategy}][TRACE=${txResult.traceNumber}] ${reason.trim()}`,
                outcome: 'SUCCESS',
                ipAddress: ipAddress || null,
                userAgent: userAgent || null,
              },
            });
          } catch (err) {
            logger.warn('Non-blocking auditLog create failed after IT deletion', { error: err.message });
          }
        }

        results.push({
          id,
          label: txResult.label,
          status: 'DELETED',
          strategy,
          deletedDependencies: deletedDeps,
          detachedDependencies: detachedDeps,
          filesRemoved: unlinked.length,
          traceNumber: txResult.traceNumber,
          traceId: txResult.traceId,
        });
      } catch (err) {
        logger.error('IT Global Delete item error', { moduleKey, id, strategy, error: err.message });
        results.push({
          id,
          label: id,
          status: 'FAILED',
          code: err.code || 'DELETE_ERROR',
          message: err.message || 'Erreur transactionnelle lors de la suppression.',
          deletedDependencies: {},
          detachedDependencies: {},
          filesRemoved: 0,
        });
      }
    }

    const deletedCount = results.filter((r) => r.status === 'DELETED').length;
    const failedCount = results.filter((r) => r.status === 'FAILED').length;

    let batchTraceNumber = null;
    if (isBulk) {
      const batchTrace = await emitSecurityTrace(prisma, {
        actor,
        action: 'IT_BULK_DELETE_SUMMARY',
        targetModule: spec.moduleKey,
        targetEntityType: spec.tableName,
        targetRecordId: `${cleanIds.length}_ITEMS`,
        strategy,
        reason: reason.trim(),
        dependencyReport: {
          requestedIds: cleanIds,
          deletedCount,
          failedCount,
          itemTraces: results.filter((r) => r.traceNumber).map((r) => ({ id: r.id, traceNumber: r.traceNumber })),
        },
        outcome: failedCount === 0 ? 'SUCCESS' : deletedCount > 0 ? 'PARTIAL' : 'FAILED',
        ipAddress,
        userAgent,
      });
      batchTraceNumber = batchTrace.traceNumber;
    }

    return {
      moduleKey: spec.moduleKey,
      labelFr: spec.labelFr,
      strategy,
      requestedCount: cleanIds.length,
      deletedCount,
      failedCount,
      batchTraceNumber,
      results,
    };
  }

  /**
   * 6. Read-only listing of Independent Immutable IT Security Traces
   */
  static async listSecurityTraces({ page = 1, limit = 30, moduleKey = '', action = '', search = '' }) {
    const take = Math.min(Math.max(Number(limit) || 30, 1), 100);
    const currentPage = Math.max(Number(page) || 1, 1);
    const skip = (currentPage - 1) * take;

    const where = {};
    if (moduleKey && String(moduleKey).trim()) where.targetModule = String(moduleKey).trim();
    if (action && String(action).trim()) where.action = String(action).trim();
    if (search && String(search).trim()) {
      const q = String(search).trim();
      where.OR = [
        { traceNumber: { contains: q, mode: 'insensitive' } },
        { targetRecordId: { contains: q, mode: 'insensitive' } },
        { reason: { contains: q, mode: 'insensitive' } },
        { actorEmail: { contains: q, mode: 'insensitive' } },
        { actorName: { contains: q, mode: 'insensitive' } },
      ];
    }

    const [total, items] = await Promise.all([
      prisma.itSecurityTrace.count({ where }),
      prisma.itSecurityTrace.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
      }),
    ]);

    return {
      items: items.map(toSafeJson),
      pagination: {
        page: currentPage,
        limit: take,
        total,
        totalPages: Math.ceil(total / take) || 1,
      },
    };
  }
}

export default ITGlobalDataService;
