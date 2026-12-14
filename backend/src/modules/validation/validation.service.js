import crypto from 'crypto';
import prisma from '../../utils/prisma.js';
import logger from '../../utils/logger.js';
import { AppError } from '../../middlewares/errorHandler.js';
import ValidationStateMachine from './validation.machine.js';
import { ensureVehicleAotucLicenseNumber } from '../../services/aotucLicenceGenerator.js';
import { summarizeDocumentsByCategory } from '../../config/documentStatusRules.js';

const DOCUMENT_METADATA_SELECT = {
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
};

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALIDATION_READ_ROLES = ['SUPER_ADMIN', 'DIRECTOR', 'IT', 'CHEF_SERVICE', 'AGENT_TERRAIN'];

function assertValidationReadRole(actorUser) {
  const roles = Array.isArray(actorUser?.roles) ? actorUser.roles : [];
  if (!roles.some((r) => VALIDATION_READ_ROLES.includes(r))) {
    throw new AppError(
      'Accès refusé. Votre rôle ne vous autorise pas à consulter les dossiers de validation.',
      403,
      'FORBIDDEN_ROLE'
    );
  }
}

function formatValidationDocuments(rawDocs = []) {
  return summarizeDocumentsByCategory(rawDocs).map((doc) => ({
    ...doc,
    originalName: doc.originalName || doc.label,
    fileSizeBytes: doc.fileSizeBytes || 0,
    mimeType: doc.mimeType || 'image/jpeg',
  }));
}

async function resolveValidationCommuneId(rawCommune) {
  if (!rawCommune || rawCommune === 'ALL') return null;
  const trimmed = String(rawCommune).trim();
  if (!trimmed || trimmed === 'ALL') return null;
  if (UUID_REGEX.test(trimmed)) return trimmed;
  try {
    const found = await prisma.commune.findFirst({
      where: {
        OR: [
          { code: { equals: trimmed, mode: 'insensitive' } },
          { name: { equals: trimmed, mode: 'insensitive' } },
        ],
      },
      select: { id: true },
    });
    return found?.id || trimmed;
  } catch (_) {
    return trimmed;
  }
}

export class ValidationService {
  /**
   * Builds the enriched representation of a ValidationRequest given a preloaded targetEntity (or null).
   */
  static formatEnrichedRequest(request, targetEntity = null) {
    if (!request) return null;

    let applicantName = 'Dossier d Enrôlement';
    let applicantPhone = 'N/A';
    let targetDetails = '';
    let resolvedCommuneId = request.communeId || null;
    let communeName = request.commune?.name || 'Conakry';
    let documents = [];

    if (request.entityType === 'DRIVER_ENROLMENT' && targetEntity) {
      applicantName =
        `${targetEntity.person?.firstName || ''} ${targetEntity.person?.lastName || ''}`.trim() ||
        'Chauffeur';
      applicantPhone = targetEntity.person?.phoneNumber || 'N/A';
      const activeVehicle = targetEntity.assignments?.[0]?.vehicle;
      const vehicleHint = activeVehicle?.plateNumber ? ` • Véhicule ${activeVehicle.plateNumber}` : '';
      targetDetails = `Permis ${targetEntity.licenseCategory || 'B'} • N° ${targetEntity.drivingLicenseNumber || 'Non renseigné'} • ${targetEntity.union ? targetEntity.union.name : 'Indépendant'}${vehicleHint}`;
      resolvedCommuneId = request.communeId || targetEntity.person?.communeId || null;
      communeName = request.commune?.name || targetEntity.person?.commune?.name || 'Conakry';
      documents = formatValidationDocuments(targetEntity.person?.documents);
    } else if (request.entityType === 'VEHICLE_ENROLMENT' && targetEntity) {
      applicantName =
        targetEntity.owner?.businessName ||
        `${targetEntity.owner?.person?.firstName || ''} ${targetEntity.owner?.person?.lastName || ''}`.trim() ||
        'Propriétaire Véhicule';
      applicantPhone = targetEntity.owner?.person?.phoneNumber || 'N/A';
      targetDetails = `${targetEntity.make} ${targetEntity.model} • Plaque ${targetEntity.plateNumber} • VIN ${targetEntity.chassisVin}`;
      resolvedCommuneId = request.communeId || targetEntity.owner?.person?.communeId || null;
      communeName = request.commune?.name || targetEntity.owner?.person?.commune?.name || 'Conakry';
      documents = formatValidationDocuments(targetEntity.documents);
    } else if (request.entityType === 'OWNER_ENROLMENT' && targetEntity) {
      applicantName =
        targetEntity.businessName ||
        `${targetEntity.person?.firstName || ''} ${targetEntity.person?.lastName || ''}`.trim() ||
        'Propriétaire';
      applicantPhone = targetEntity.person?.phoneNumber || 'N/A';
      targetDetails = `NIN: ${targetEntity.person?.nin || 'N/A'} • Type: ${targetEntity.ownerType || 'INDIVIDUAL'}`;
      resolvedCommuneId = request.communeId || targetEntity.person?.communeId || null;
      communeName = request.commune?.name || targetEntity.person?.commune?.name || 'Conakry';
      documents = formatValidationDocuments(targetEntity.person?.documents);
    }

    const history = (request.steps || []).map((step) => ({
      id: step.id,
      reviewerName: step.reviewer
        ? `${step.reviewer.firstName} ${step.reviewer.lastName}`
        : 'Chef des Agents',
      role: step.reviewer?.roles?.[0]?.role?.name || step.reviewer?.jobTitle || 'CHEF_SERVICE',
      action: step.action,
      comment: step.comment,
      timestamp: step.decidedAt
        ? new Date(step.decidedAt).toLocaleString('fr-FR')
        : '',
      decidedAt: step.decidedAt,
    }));

    const submitterName = request.submitter
      ? `${request.submitter.firstName} ${request.submitter.lastName}`
      : 'Agent Enrôleur';

    const latestStep = request.steps?.[0] || null;

    return {
      ...request,
      communeId: resolvedCommuneId,
      status: request.currentStatus || 'SOUMIS_NIVEAU2',
      currentStatus: request.currentStatus || 'SOUMIS_NIVEAU2',
      applicantName,
      applicantPhone,
      targetDetails,
      communeName,
      submitterName,
      documents,
      history,
      latestComment: latestStep?.comment || null,
      latestReviewerName: latestStep?.reviewer
        ? `${latestStep.reviewer.firstName} ${latestStep.reviewer.lastName}`
        : null,
      latestAction: latestStep?.action || null,
      targetEntity,
    };
  }

  /**
   * Helper to enrich a single validation request with target entity details,
   * applicant details, documents, and formatted history steps.
   */
  static async enrichRequest(request) {
    if (!request) return null;

    let targetEntity = null;
    if (request.entityType === 'DRIVER_ENROLMENT') {
      targetEntity = await prisma.driver.findUnique({
        where: { id: request.targetEntityId },
        include: {
          person: {
            include: {
              commune: true,
              documents: { select: DOCUMENT_METADATA_SELECT },
            },
          },
          union: true,
          assignments: {
            where: {
              isActive: true,
              vehicle: { isArchived: false, owner: { isArchived: false } },
            },
            include: {
              vehicle: {
                include: {
                  owner: { include: { person: true } },
                },
              },
              transportLine: true,
            },
          },
        },
      });
    } else if (request.entityType === 'VEHICLE_ENROLMENT') {
      targetEntity = await prisma.vehicle.findUnique({
        where: { id: request.targetEntityId },
        include: {
          owner: {
            include: {
              person: {
                include: {
                  commune: true,
                },
              },
            },
          },
          documents: { select: DOCUMENT_METADATA_SELECT },
          assignments: {
            include: {
              driver: {
                include: {
                  person: true,
                },
              },
            },
          },
        },
      });
    } else if (request.entityType === 'OWNER_ENROLMENT') {
      targetEntity = await prisma.owner.findUnique({
        where: { id: request.targetEntityId },
        include: {
          person: {
            include: {
              commune: true,
              documents: { select: DOCUMENT_METADATA_SELECT },
            },
          },
        },
      });
    }

    return this.formatEnrichedRequest(request, targetEntity);
  }

  /**
   * Creates a new validation request dossier for an enrolled driver, vehicle, or owner.
   */
  static async createRequest({ entityType, targetEntityId, communeId }, actorUser) {
    // 1. Verify target entity exists and is not archived
    if (entityType === 'DRIVER_ENROLMENT') {
      const driver = await prisma.driver.findUnique({
        where: { id: targetEntityId },
        include: { person: true },
      });
      if (!driver) throw new AppError('Chauffeur introuvable.', 404, 'ENTITY_NOT_FOUND');
      if (driver.isArchived) {
        throw new AppError(
          'Opération impossible : ce conducteur est archivé et doit être restauré par IT avant toute validation.',
          400,
          'RECORD_ARCHIVED'
        );
      }
      communeId = communeId || driver.person.communeId || actorUser.communeId;
    } else if (entityType === 'VEHICLE_ENROLMENT') {
      const vehicle = await prisma.vehicle.findUnique({
        where: { id: targetEntityId },
        include: { owner: { include: { person: true } } },
      });
      if (!vehicle) throw new AppError('Véhicule introuvable.', 404, 'ENTITY_NOT_FOUND');
      if (vehicle.isArchived || vehicle.owner?.isArchived) {
        throw new AppError(
          'Opération impossible : ce véhicule (ou son propriétaire) est archivé et doit être restauré par IT avant toute validation.',
          400,
          'RECORD_ARCHIVED'
        );
      }
      communeId = communeId || vehicle.owner?.person?.communeId || actorUser.communeId;
    } else if (entityType === 'OWNER_ENROLMENT') {
      const owner = await prisma.owner.findUnique({
        where: { id: targetEntityId },
        include: { person: true },
      });
      if (!owner) throw new AppError('Propriétaire introuvable.', 404, 'ENTITY_NOT_FOUND');
      if (owner.isArchived) {
        throw new AppError(
          'Opération impossible : ce propriétaire est archivé et doit être restauré par IT avant toute validation.',
          400,
          'RECORD_ARCHIVED'
        );
      }
      communeId = communeId || owner.person?.communeId || actorUser.communeId;
    }

    // 2. Prevent duplicate pending requests for the same entity
    const existingPending = await prisma.validationRequest.findFirst({
      where: {
        targetEntityId,
        currentStatus: { in: ['BROUILLON', 'SOUMIS_NIVEAU2', 'EN_ATTENTE_NIVEAU3', 'RETOURNE_POUR_CORRECTION'] },
      },
    });

    if (existingPending) {
      throw new AppError(
        'Un dossier d examen est déjà en cours de traitement pour cette entité.',
        409,
        'PENDING_REQUEST_EXISTS'
      );
    }

    // 3. Generate unique sequential reference
    const requestNumber = `VAL-${new Date().getFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

    const request = await prisma.validationRequest.create({
      data: {
        requestNumber,
        entityType,
        targetEntityId,
        submitterId: actorUser.id,
        currentLevel: 2, // Submitted directly to Chef des Agents (Level 2)
        currentStatus: 'SOUMIS_NIVEAU2',
        communeId: communeId || null,
        submittedAt: new Date(),
      },
      include: {
        submitter: { select: { id: true, firstName: true, lastName: true, email: true } },
        commune: true,
      },
    });

    await prisma.auditLog.create({
      data: {
        actorId: actorUser.id,
        action: 'VALIDATION_REQUEST_CREATED',
        targetModule: 'VALIDATION',
        targetRecordId: request.id,
        newValues: { requestNumber, entityType, targetEntityId },
      },
    });

    return await this.enrichRequest(request);
  }

  /**
   * Executes a state transition atomically inside a database transaction.
   * Enforces mandatory rejection remark, role permission, and operational status synchronization.
   */
  static async executeTransition(requestId, { action, comment }, actorUser) {
    const trimmedComment = comment ? comment.trim() : null;

    // Strict validation: Rejection and Return require explanation
    if ((action === 'REJECT' || action === 'RETURN_FOR_CORRECTION')) {
      if (!trimmedComment || trimmedComment.length < 5) {
        throw new AppError(
          'Un motif circonstancié (au moins 5 caractères) est obligatoire pour motiver le rejet ou le renvoi d un dossier.',
          400,
          'MANDATORY_COMMENT_REQUIRED'
        );
      }
    }

    const updatedRequest = await prisma.$transaction(async (tx) => {
      // 1. Fetch current request state
      const request = await tx.validationRequest.findUnique({
        where: { id: requestId },
        include: { commune: true },
      });

      if (!request) {
        throw new AppError('Dossier de validation introuvable.', 404, 'REQUEST_NOT_FOUND');
      }

      // 1b. Verify underlying target is not archived and resolve effective communeId
      let effectiveRequestCommuneId = request.communeId || null;
      if (request.entityType === 'DRIVER_ENROLMENT' && typeof tx.driver?.findUnique === 'function') {
        const drv = await tx.driver.findUnique({
          where: { id: request.targetEntityId },
          select: { isArchived: true, person: { select: { communeId: true } } },
        });
        if (drv?.isArchived) {
          throw new AppError(
            'Transition impossible : ce conducteur est archivé et doit être restauré par IT au préalable.',
            400,
            'RECORD_ARCHIVED'
          );
        }
        effectiveRequestCommuneId = effectiveRequestCommuneId || drv?.person?.communeId || null;
      } else if (request.entityType === 'VEHICLE_ENROLMENT' && typeof tx.vehicle?.findUnique === 'function') {
        const veh = await tx.vehicle.findUnique({
          where: { id: request.targetEntityId },
          select: { isArchived: true, owner: { select: { isArchived: true, person: { select: { communeId: true } } } } },
        });
        if (veh?.isArchived || veh?.owner?.isArchived) {
          throw new AppError(
            'Transition impossible : ce véhicule est archivé et doit être restauré par IT au préalable.',
            400,
            'RECORD_ARCHIVED'
          );
        }
        effectiveRequestCommuneId = effectiveRequestCommuneId || veh?.owner?.person?.communeId || null;
      } else if (request.entityType === 'OWNER_ENROLMENT' && typeof tx.owner?.findUnique === 'function') {
        const own = await tx.owner.findUnique({
          where: { id: request.targetEntityId },
          select: { isArchived: true, person: { select: { communeId: true } } },
        });
        if (own?.isArchived) {
          throw new AppError(
            'Transition impossible : ce propriétaire est archivé et doit être restauré par IT au préalable.',
            400,
            'RECORD_ARCHIVED'
          );
        }
        effectiveRequestCommuneId = effectiveRequestCommuneId || own?.person?.communeId || null;
      }

      // 2. Evaluate State Machine rules (Role, Scope, Self-Approval, Comment, Entity Type)
      const { newStatus, newLevel } = ValidationStateMachine.evaluate({
        currentStatus: request.currentStatus,
        action,
        reviewerUser: actorUser,
        submitterId: request.submitterId,
        comment: trimmedComment,
        requestCommuneId: effectiveRequestCommuneId,
        entityType: request.entityType,
      });

      const isSubmitting = action === 'SUBMIT';
      const isFinalApproval = newStatus === 'VALIDE';
      const isFinalRejection = newStatus === 'REJETE';
      const isReturned = newStatus === 'RETOURNE_POUR_CORRECTION';

      // 3. Create the audit step record with the persisted comment and reviewer attribution
      await tx.validationStep.create({
        data: {
          validationRequestId: request.id,
          level: request.currentLevel,
          reviewerId: actorUser.id,
          action,
          previousStatus: request.currentStatus,
          newStatus,
          comment: trimmedComment,
        },
      });

      // 4. Update the ValidationRequest
      const updatedRequest = await tx.validationRequest.update({
        where: { id: request.id },
        data: {
          currentStatus: newStatus,
          currentLevel: newLevel,
          submittedAt: isSubmitting ? new Date() : request.submittedAt,
          finalDecisionAt: (isFinalApproval || isFinalRejection) ? new Date() : null,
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
          submitter: { select: { id: true, firstName: true, lastName: true, email: true, phoneNumber: true } },
          commune: true,
        },
      });

      // 5. Side-effect: Synchronize underlying entity operational status
      if (isFinalApproval) {
        if (request.entityType === 'DRIVER_ENROLMENT') {
          await tx.driver.update({
            where: { id: request.targetEntityId },
            data: { status: 'ACTIF' },
          });
        } else if (request.entityType === 'VEHICLE_ENROLMENT') {
          await tx.vehicle.update({
            where: { id: request.targetEntityId },
            data: { status: 'ACTIF' },
          });
          await ensureVehicleAotucLicenseNumber(tx, request.targetEntityId);
        }
      } else if (isFinalRejection) {
        if (request.entityType === 'DRIVER_ENROLMENT') {
          await tx.driver.update({
            where: { id: request.targetEntityId },
            data: { status: 'INACTIF' },
          });
        } else if (request.entityType === 'VEHICLE_ENROLMENT') {
          await tx.vehicle.update({
            where: { id: request.targetEntityId },
            data: { status: 'SUSPENDU' },
          });
        }
      } else if (isReturned) {
        if (request.entityType === 'DRIVER_ENROLMENT') {
          await tx.driver.update({
            where: { id: request.targetEntityId },
            data: { status: 'BROUILLON' },
          });
        } else if (request.entityType === 'VEHICLE_ENROLMENT') {
          await tx.vehicle.update({
            where: { id: request.targetEntityId },
            data: { status: 'BROUILLON' },
          });
        }
      }

      // 6. Record Audit Log with complete attribution (preserving IT's real identity & administrative action)
      const actorRoles = Array.isArray(actorUser.roles) ? actorUser.roles : [];
      const isPureITAdminAction =
        actorRoles.includes('IT') &&
        !(request.currentLevel === 2 && actorRoles.includes('CHEF_SERVICE')) &&
        !(request.currentLevel === 3 && actorRoles.includes('DIRECTOR'));
      const auditAction = isPureITAdminAction ? `IT_VALIDATION_${action}` : `VALIDATION_${action}`;
      const auditReason =
        trimmedComment ||
        (isPureITAdminAction
          ? `[IT Admin — Niveau ${request.currentLevel}] Action administrative "${action}" sur le dossier`
          : null);

      await tx.auditLog.create({
        data: {
          actorId: actorUser.id,
          actorRole: actorRoles.join(',') || null,
          action: auditAction,
          targetModule: 'VALIDATION',
          targetEntityType: 'VALIDATION_REQUEST',
          targetRecordId: request.id,
          communeId: effectiveRequestCommuneId || request.communeId || null,
          previousValues: { status: request.currentStatus, level: request.currentLevel },
          newValues: {
            status: newStatus,
            level: newLevel,
            entityType: request.entityType,
            targetEntityId: request.targetEntityId,
            performedByIT: actorRoles.includes('IT'),
          },
          reason: auditReason,
          outcome: 'SUCCESS',
        },
      });

      logger.info('Validation transition executed successfully', {
        requestId: request.id,
        action,
        previousStatus: request.currentStatus,
        newStatus,
        actorId: actorUser.id,
        comment: trimmedComment,
      });

      return updatedRequest;
    }, { maxWait: 10000, timeout: 25000 });

    return await this.enrichRequest(updatedRequest);
  }

  /**
   * Retrieves a validation request with complete history steps and hydrated target entity.
   */
  static async getRequestById(requestId, actorUser) {
    assertValidationReadRole(actorUser);
    const request = await prisma.validationRequest.findUnique({
      where: { id: requestId },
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
        submitter: { select: { id: true, firstName: true, lastName: true, phoneNumber: true, email: true } },
        commune: true,
      },
    });

    if (!request) {
      throw new AppError('Dossier de validation introuvable.', 404, 'REQUEST_NOT_FOUND');
    }

    const enriched = await this.enrichRequest(request);
    const effectiveCommuneId = enriched?.communeId || request.communeId;

    // Intercommunal operational roles (Director, SuperAdmin, IT, Chef Service, Agent Terrain) can access all communes
    const userRoles = actorUser.roles || [];
    const isIntercommunal =
      userRoles.includes('SUPER_ADMIN') ||
      userRoles.includes('DIRECTOR') ||
      userRoles.includes('IT') ||
      userRoles.includes('CHEF_SERVICE') ||
      userRoles.includes('AGENT_TERRAIN');
    if (!isIntercommunal) {
      if (!actorUser.communeId || !effectiveCommuneId || actorUser.communeId !== effectiveCommuneId) {
        throw new AppError(
          'Accès refusé. Ce dossier relève d une autre commune ou votre périmètre territorial est manquant.',
          403,
          'FORBIDDEN_COMMUNE_SCOPE'
        );
      }
    }

    return enriched;
  }

  /**
   * List validation requests with scope, status, entityType, commune, submitter, submission date, search and pagination filters.
   */
  static async listRequests(
    {
      page = 1,
      limit = 50,
      status = null,
      entityType = null,
      search = '',
      level = null,
      communeId = null,
      submitterId = null,
      dateFrom = null,
      dateTo = null,
    },
    actorUser
  ) {
    assertValidationReadRole(actorUser);
    const safePage = Math.max(1, Number(page) || 1);
    const safeLimit = Math.min(200, Math.max(1, Number(limit) || 50));

    const userRoles = actorUser?.roles || [];
    const isGlobal =
      userRoles.includes('SUPER_ADMIN') ||
      userRoles.includes('DIRECTOR') ||
      userRoles.includes('IT') ||
      userRoles.includes('CHEF_SERVICE') ||
      userRoles.includes('AGENT_TERRAIN');

    // Other restricted roles (if any) without communeId return empty list cleanly
    if (!isGlobal && !actorUser?.communeId) {
      return {
        items: [],
        submitters: [],
        summary: {
          ALL: 0,
          SOUMIS_NIVEAU2: 0,
          EN_ATTENTE_NIVEAU3: 0,
          VALIDE: 0,
          RETOURNE_POUR_CORRECTION: 0,
          REJETE: 0,
          REJECTED_OR_RETURNED: 0,
        },
        pagination: { page: safePage, limit: safeLimit, total: 0, totalPages: 1 },
      };
    }

    let filterCommuneId = null;
    if (!isGlobal && actorUser?.communeId) {
      filterCommuneId = actorUser.communeId;
    } else if (communeId && communeId !== 'ALL') {
      filterCommuneId = await resolveValidationCommuneId(communeId);
    }

    // Coarse DB scope (exclude status filter initially only if we want accurate summary counts per status)
    const baseWhere = {
      ...(level ? { currentLevel: level } : {}),
      ...(entityType && entityType !== 'ALL' ? { entityType } : {}),
    };

    const rawItems = await prisma.validationRequest.findMany({
      where: baseWhere,
      include: {
        submitter: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            phoneNumber: true,
            commune: { select: { name: true } },
          },
        },
        commune: true,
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
    });

    // Batch-load existing target entities (prevents N+1 queries and detects orphan VRs whose targets were deleted)
    const driverIds = [...new Set(rawItems.filter((r) => r.entityType === 'DRIVER_ENROLMENT').map((r) => r.targetEntityId))];
    const vehicleIds = [...new Set(rawItems.filter((r) => r.entityType === 'VEHICLE_ENROLMENT').map((r) => r.targetEntityId))];
    const ownerIds = [...new Set(rawItems.filter((r) => r.entityType === 'OWNER_ENROLMENT').map((r) => r.targetEntityId))];

    const [drivers, vehicles, owners] = await Promise.all([
      driverIds.length > 0 && typeof prisma.driver?.findMany === 'function'
        ? prisma.driver.findMany({
            where: { id: { in: driverIds }, isArchived: false },
            include: {
              person: { include: { commune: true, documents: { select: DOCUMENT_METADATA_SELECT } } },
              union: true,
              assignments: {
                where: {
                  isActive: true,
                  vehicle: { isArchived: false, owner: { isArchived: false } },
                },
                include: {
                  vehicle: { include: { owner: { include: { person: true } } } },
                  transportLine: true,
                },
              },
            },
          })
        : Promise.resolve([]),
      vehicleIds.length > 0 && typeof prisma.vehicle?.findMany === 'function'
        ? prisma.vehicle.findMany({
            where: {
              id: { in: vehicleIds },
              isArchived: false,
              owner: { isArchived: false },
            },
            include: {
              owner: { include: { person: { include: { commune: true } } } },
              documents: { select: DOCUMENT_METADATA_SELECT },
              assignments: { include: { driver: { include: { person: true } } } },
            },
          })
        : Promise.resolve([]),
      ownerIds.length > 0 && typeof prisma.owner?.findMany === 'function'
        ? prisma.owner.findMany({
            where: { id: { in: ownerIds }, isArchived: false },
            include: {
              person: { include: { commune: true, documents: { select: DOCUMENT_METADATA_SELECT } } },
            },
          })
        : Promise.resolve([]),
    ]);

    const driverMap = new Map(drivers.map((d) => [d.id, d]));
    const vehicleMap = new Map(vehicles.map((v) => [v.id, v]));
    const ownerMap = new Map(owners.map((o) => [o.id, o]));

    const hydratedValid = [];
    for (const reqItem of rawItems) {
      let targetEntity = null;
      if (reqItem.entityType === 'DRIVER_ENROLMENT') {
        targetEntity = driverMap.get(reqItem.targetEntityId) || null;
      } else if (reqItem.entityType === 'VEHICLE_ENROLMENT') {
        targetEntity = vehicleMap.get(reqItem.targetEntityId) || null;
      } else if (reqItem.entityType === 'OWNER_ENROLMENT') {
        targetEntity = ownerMap.get(reqItem.targetEntityId) || null;
      }
      // Skip deleted-target orphan requests without altering PostgreSQL data
      if (!targetEntity) continue;

      const enriched = this.formatEnrichedRequest(reqItem, targetEntity);

      // Apply territorial commune filter (either from VR or underlying entity's commune)
      if (filterCommuneId && enriched.communeId !== filterCommuneId) {
        continue;
      }

      hydratedValid.push(enriched);
    }

    // Distinct scoped submitting agents (extracted before submitter/date/status narrowing for filter dropdown)
    const submitterMap = new Map();
    for (const item of hydratedValid) {
      if (!item.submitterId || submitterMap.has(item.submitterId)) continue;
      submitterMap.set(item.submitterId, {
        id: item.submitterId,
        name: item.submitterName || 'Agent Enrôleur',
        communeName: item.submitter?.commune?.name || item.communeName || null,
      });
    }
    const submitters = Array.from(submitterMap.values()).sort((a, b) =>
      a.name.localeCompare(b.name, 'fr')
    );

    // Filter by submitting agent if requested
    const normalizedSubmitterId =
      submitterId && String(submitterId).trim() && String(submitterId).trim() !== 'ALL'
        ? String(submitterId).trim()
        : null;
    const submitterFiltered = normalizedSubmitterId
      ? hydratedValid.filter((item) => item.submitterId === normalizedSubmitterId)
      : hydratedValid;

    // Filter by submission date range (submittedAt / createdAt fallback)
    let parsedDateFrom = null;
    if (dateFrom && String(dateFrom).trim()) {
      const candidateFrom = new Date(String(dateFrom).trim());
      if (!Number.isNaN(candidateFrom.getTime())) {
        parsedDateFrom = candidateFrom;
      }
    }
    let parsedDateTo = null;
    if (dateTo && String(dateTo).trim()) {
      const trimmedTo = String(dateTo).trim();
      const candidateTo = new Date(trimmedTo);
      if (!Number.isNaN(candidateTo.getTime())) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(trimmedTo)) {
          candidateTo.setUTCHours(23, 59, 59, 999);
        }
        parsedDateTo = candidateTo;
      }
    }

    const dateFiltered =
      parsedDateFrom || parsedDateTo
        ? submitterFiltered.filter((item) => {
            const rawDt = item.submittedAt || item.createdAt;
            if (!rawDt) return false;
            const dt = new Date(rawDt);
            if (Number.isNaN(dt.getTime())) return false;
            if (parsedDateFrom && dt < parsedDateFrom) return false;
            if (parsedDateTo && dt > parsedDateTo) return false;
            return true;
          })
        : submitterFiltered;

    const normalizedSearch = String(search || '').trim().toLowerCase();
    const searchFiltered = normalizedSearch
      ? dateFiltered.filter((item) => {
          const linkedVehicleStrings = Array.isArray(item.targetEntity?.assignments)
            ? item.targetEntity.assignments.flatMap((a) => [
                a.vehicle?.plateNumber,
                a.vehicle?.chassisVin,
                a.vehicle?.make,
                a.vehicle?.model,
                a.driver?.person?.firstName,
                a.driver?.person?.lastName,
                a.driver?.drivingLicenseNumber,
              ])
            : [];
          const haystack = [
            item.requestNumber,
            item.applicantName,
            item.applicantPhone,
            item.targetDetails,
            item.communeName,
            item.submitterName,
            item.targetEntity?.person?.nin,
            item.targetEntity?.drivingLicenseNumber,
            item.targetEntity?.plateNumber,
            item.targetEntity?.chassisVin,
            item.targetEntity?.atrNumber,
            item.targetEntity?.owner?.person?.firstName,
            item.targetEntity?.owner?.person?.lastName,
            item.targetEntity?.owner?.businessName,
            ...linkedVehicleStrings,
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          return haystack.includes(normalizedSearch);
        })
      : dateFiltered;

    // Status summary counts computed before status filter so UI tabs show accurate counts
    const rejCount = searchFiltered.filter((i) => i.currentStatus === 'REJETE').length;
    const corrCount = searchFiltered.filter((i) => i.currentStatus === 'RETOURNE_POUR_CORRECTION').length;
    const summary = {
      ALL: searchFiltered.length,
      SOUMIS_NIVEAU2: searchFiltered.filter((i) => i.currentStatus === 'SOUMIS_NIVEAU2').length,
      EN_ATTENTE_NIVEAU3: searchFiltered.filter((i) => i.currentStatus === 'EN_ATTENTE_NIVEAU3').length,
      VALIDE: searchFiltered.filter((i) => i.currentStatus === 'VALIDE').length,
      RETOURNE_POUR_CORRECTION: corrCount,
      REJETE: rejCount,
      REJECTED_OR_RETURNED: rejCount + corrCount,
    };

    let statusFiltered = searchFiltered;
    if (status && status !== 'ALL') {
      const normalizedStatus = String(status).trim().toUpperCase();
      if (normalizedStatus === 'REJECTED_OR_RETURNED' || normalizedStatus === 'REJETE_ET_A_CORRIGER') {
        statusFiltered = searchFiltered.filter((item) =>
          item.currentStatus === 'REJETE' || item.currentStatus === 'RETOURNE_POUR_CORRECTION'
        );
      } else if (normalizedStatus.includes(',')) {
        const statusSet = new Set(normalizedStatus.split(',').map((s) => s.trim()).filter(Boolean));
        statusFiltered = searchFiltered.filter((item) => statusSet.has(item.currentStatus));
      } else {
        statusFiltered = searchFiltered.filter((item) => item.currentStatus === normalizedStatus);
      }
    }

    const total = statusFiltered.length;
    const totalPages = Math.max(1, Math.ceil(total / safeLimit));
    const offset = (safePage - 1) * safeLimit;
    const items = statusFiltered.slice(offset, offset + safeLimit);

    return {
      items,
      submitters,
      summary,
      pagination: {
        page: safePage,
        limit: safeLimit,
        total,
        totalPages,
      },
    };
  }
}

export default ValidationService;
