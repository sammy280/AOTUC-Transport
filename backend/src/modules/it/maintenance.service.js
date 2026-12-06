import prisma from '../../utils/prisma.js';
import { AppError } from '../../middlewares/errorHandler.js';
import { recordAuditEvent } from '../../utils/auditHelper.js';

const GLOBAL_MAINTENANCE_ID = 'GLOBAL';
const DEFAULT_MAINTENANCE_MESSAGE =
  'La plateforme AOTUC est temporairement indisponible pour une intervention technique.\n\nNos équipes travaillent actuellement à l amélioration du système.\n\nMerci de votre compréhension. Veuillez réessayer ultérieurement.';

export class MaintenanceService {
  /**
   * Returns current persistent maintenance state.
   * Automatically disables maintenance when `expiresAt` has elapsed and logs the expiration event.
   */
  static async getState() {
    let record = null;
    try {
      record = await prisma.systemMaintenanceState.findUnique({
        where: { id: GLOBAL_MAINTENANCE_ID },
      });
    } catch {
      return {
        id: GLOBAL_MAINTENANCE_ID,
        isEnabled: false,
        message: DEFAULT_MAINTENANCE_MESSAGE,
        reason: null,
        startedAt: null,
        expiresAt: null,
        endedAt: null,
        activatedByUserId: null,
        activatedByName: null,
        deactivatedByUserId: null,
        deactivatedByName: null,
        updatedAt: null,
      };
    }

    if (!record) {
      return {
        id: GLOBAL_MAINTENANCE_ID,
        isEnabled: false,
        message: DEFAULT_MAINTENANCE_MESSAGE,
        reason: null,
        startedAt: null,
        expiresAt: null,
        endedAt: null,
        activatedByUserId: null,
        activatedByName: null,
        deactivatedByUserId: null,
        deactivatedByName: null,
        updatedAt: null,
      };
    }

    // Automatic expiration safeguard
    if (record.isEnabled && record.expiresAt && new Date() >= new Date(record.expiresAt)) {
      const expiredAt = record.expiresAt;
      const previousSnapshot = {
        isEnabled: record.isEnabled,
        startedAt: record.startedAt,
        expiresAt: record.expiresAt,
        reason: record.reason,
        message: record.message,
      };

      record = await prisma.systemMaintenanceState.update({
        where: { id: GLOBAL_MAINTENANCE_ID },
        data: {
          isEnabled: false,
          endedAt: new Date(),
          deactivatedByUserId: null,
          deactivatedByName: 'SYSTÈME (Expiration automatique)',
        },
      });

      await recordAuditEvent({
        actorId: record.activatedByUserId || null,
        actorRole: 'SYSTEM',
        action: 'MAINTENANCE_EXPIRED',
        targetModule: 'MAINTENANCE',
        targetEntityType: 'SYSTEM',
        targetRecordId: GLOBAL_MAINTENANCE_ID,
        reason: `Expiration automatique du mode Maintenance programmée à ${new Date(expiredAt).toISOString()}`,
        previousValues: previousSnapshot,
        newValues: {
          isEnabled: false,
          endedAt: record.endedAt,
          expiredAt,
        },
        outcome: 'SUCCESS',
      });
    }

    return record;
  }

  /**
   * Public/non-privileged maintenance status payload (never exposes sensitive technical internals).
   */
  static async getPublicStatus() {
    const state = await this.getState();
    return {
      isEnabled: Boolean(state.isEnabled),
      status: state.isEnabled ? 'MAINTENANCE' : 'OPERATIONAL',
      message: state.isEnabled
        ? state.message || DEFAULT_MAINTENANCE_MESSAGE
        : 'Système AOTUC opérationnel.',
      reason: state.isEnabled ? state.reason || null : null,
      startedAt: state.isEnabled ? state.startedAt || null : null,
      expiresAt: state.isEnabled ? state.expiresAt || null : null,
    };
  }

  /**
   * Activates global maintenance mode (IT only).
   */
  static async enableMaintenance({
    message = null,
    reason,
    expiresAt = null,
    actorId,
    actorName = null,
    ipAddress = null,
    userAgent = null,
  }) {
    if (!reason || typeof reason !== 'string' || reason.trim().length < 5) {
      throw new AppError(
        'Un motif d intervention obligatoire (au moins 5 caractères) est requis pour activer le mode Maintenance.',
        400,
        'MAINTENANCE_REASON_REQUIRED'
      );
    }

    let parsedExpiresAt = null;
    if (expiresAt !== undefined && expiresAt !== null && String(expiresAt).trim() !== '') {
      parsedExpiresAt = new Date(expiresAt);
      if (Number.isNaN(parsedExpiresAt.getTime())) {
        throw new AppError('Date et heure d expiration invalides.', 400, 'INVALID_EXPIRATION_DATE');
      }
      if (parsedExpiresAt <= new Date()) {
        throw new AppError(
          'La date et l heure d expiration de la maintenance doivent être dans le futur.',
          400,
          'EXPIRATION_MUST_BE_FUTURE'
        );
      }
    }

    const previous = await this.getState();
    const now = new Date();
    const cleanMessage =
      message && String(message).trim().length > 0
        ? String(message).trim()
        : DEFAULT_MAINTENANCE_MESSAGE;
    const cleanReason = reason.trim();

    const resolvedActorName = actorName || (await this.#resolveActorDisplayName(actorId));

    const updated = await prisma.systemMaintenanceState.upsert({
      where: { id: GLOBAL_MAINTENANCE_ID },
      update: {
        isEnabled: true,
        message: cleanMessage,
        reason: cleanReason,
        startedAt: now,
        expiresAt: parsedExpiresAt,
        endedAt: null,
        activatedByUserId: actorId || null,
        activatedByName: resolvedActorName,
        deactivatedByUserId: null,
        deactivatedByName: null,
      },
      create: {
        id: GLOBAL_MAINTENANCE_ID,
        isEnabled: true,
        message: cleanMessage,
        reason: cleanReason,
        startedAt: now,
        expiresAt: parsedExpiresAt,
        endedAt: null,
        activatedByUserId: actorId || null,
        activatedByName: resolvedActorName,
      },
    });

    await recordAuditEvent({
      actorId,
      actorRole: 'IT',
      action: 'MAINTENANCE_ENABLED',
      targetModule: 'MAINTENANCE',
      targetEntityType: 'SYSTEM',
      targetRecordId: GLOBAL_MAINTENANCE_ID,
      reason: cleanReason,
      previousValues: { isEnabled: Boolean(previous.isEnabled) },
      newValues: {
        isEnabled: true,
        message: cleanMessage,
        startedAt: now.toISOString(),
        expiresAt: parsedExpiresAt ? parsedExpiresAt.toISOString() : null,
      },
      ipAddress,
      userAgent,
      outcome: 'SUCCESS',
    });

    return updated;
  }

  /**
   * Extends / updates active maintenance schedule or message (IT only).
   */
  static async extendMaintenance({
    expiresAt,
    reason,
    message = null,
    actorId,
    actorName = null,
    ipAddress = null,
    userAgent = null,
  }) {
    const current = await this.getState();
    if (!current.isEnabled) {
      throw new AppError(
        'Le mode Maintenance n est pas actuellement activé.',
        400,
        'MAINTENANCE_NOT_ACTIVE'
      );
    }

    if (!reason || typeof reason !== 'string' || reason.trim().length < 5) {
      throw new AppError(
        'Un motif obligatoire (au moins 5 caractères) est requis pour prolonger la maintenance.',
        400,
        'MAINTENANCE_REASON_REQUIRED'
      );
    }

    const parsedExpiresAt = new Date(expiresAt);
    if (!expiresAt || Number.isNaN(parsedExpiresAt.getTime()) || parsedExpiresAt <= new Date()) {
      throw new AppError(
        'La nouvelle date d expiration doit être valide et située dans le futur.',
        400,
        'INVALID_EXPIRATION_DATE'
      );
    }

    const nextMessage =
      message && String(message).trim().length > 0 ? String(message).trim() : current.message;
    const cleanReason = reason.trim();
    const resolvedActorName = actorName || (await this.#resolveActorDisplayName(actorId));

    const updated = await prisma.systemMaintenanceState.update({
      where: { id: GLOBAL_MAINTENANCE_ID },
      data: {
        expiresAt: parsedExpiresAt,
        message: nextMessage,
        reason: cleanReason,
        activatedByUserId: actorId || current.activatedByUserId,
        activatedByName: resolvedActorName || current.activatedByName,
      },
    });

    await recordAuditEvent({
      actorId,
      actorRole: 'IT',
      action: 'MAINTENANCE_EXTENDED',
      targetModule: 'MAINTENANCE',
      targetEntityType: 'SYSTEM',
      targetRecordId: GLOBAL_MAINTENANCE_ID,
      reason: cleanReason,
      previousValues: {
        expiresAt: current.expiresAt,
        message: current.message,
        reason: current.reason,
      },
      newValues: {
        expiresAt: parsedExpiresAt.toISOString(),
        message: nextMessage,
        reason: cleanReason,
      },
      ipAddress,
      userAgent,
      outcome: 'SUCCESS',
    });

    return updated;
  }

  /**
   * Immediately disables global maintenance mode (IT only).
   */
  static async disableMaintenance({
    reason = 'Fin de l intervention technique IT — retour à la normale',
    actorId,
    actorName = null,
    ipAddress = null,
    userAgent = null,
  }) {
    const current = await this.getState();
    const now = new Date();
    const cleanReason =
      reason && String(reason).trim().length >= 3
        ? String(reason).trim()
        : 'Fin de l intervention technique IT';
    const resolvedActorName = actorName || (await this.#resolveActorDisplayName(actorId));

    const updated = await prisma.systemMaintenanceState.upsert({
      where: { id: GLOBAL_MAINTENANCE_ID },
      update: {
        isEnabled: false,
        endedAt: now,
        deactivatedByUserId: actorId || null,
        deactivatedByName: resolvedActorName,
      },
      create: {
        id: GLOBAL_MAINTENANCE_ID,
        isEnabled: false,
        endedAt: now,
        deactivatedByUserId: actorId || null,
        deactivatedByName: resolvedActorName,
      },
    });

    await recordAuditEvent({
      actorId,
      actorRole: 'IT',
      action: 'MAINTENANCE_DISABLED',
      targetModule: 'MAINTENANCE',
      targetEntityType: 'SYSTEM',
      targetRecordId: GLOBAL_MAINTENANCE_ID,
      reason: cleanReason,
      previousValues: {
        isEnabled: Boolean(current.isEnabled),
        startedAt: current.startedAt,
        expiresAt: current.expiresAt,
        reason: current.reason,
      },
      newValues: {
        isEnabled: false,
        endedAt: now.toISOString(),
      },
      ipAddress,
      userAgent,
      outcome: 'SUCCESS',
    });

    return updated;
  }

  static async getHistory({ limit = 25 } = {}) {
    const logs = await prisma.auditLog.findMany({
      where: { targetModule: 'MAINTENANCE' },
      orderBy: { timestamp: 'desc' },
      take: Math.min(Math.max(Number(limit) || 25, 1), 100),
      include: {
        actor: {
          select: { id: true, firstName: true, lastName: true, email: true },
        },
      },
    });
    return logs;
  }

  static async #resolveActorDisplayName(actorId) {
    if (!actorId) return 'Contrôleur IT';
    try {
      const user = await prisma.user.findUnique({
        where: { id: String(actorId) },
        select: { firstName: true, lastName: true },
      });
      return user ? `${user.firstName} ${user.lastName}`.trim() : 'Contrôleur IT';
    } catch {
      return 'Contrôleur IT';
    }
  }
}

export default MaintenanceService;
