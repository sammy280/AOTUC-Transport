import prisma from '../../utils/prisma.js';
import { AppError } from '../../middlewares/errorHandler.js';
import { RevocationRegistry } from '../../middlewares/authMiddleware.js';
import { SocketService } from '../../services/socketService.js';
import { recordAuditEvent } from '../../utils/auditHelper.js';
import { emitSecurityTrace } from './itGlobalData.service.js';
import { resolveSnapshotAncestors } from '../sync/syncMaintenanceGate.js';
import MaintenanceService from './maintenance.service.js';

const DEVICE_ONLINE_WINDOW_MS = 45 * 1000;
const STALE_TELEMETRY_WINDOW_MS = 24 * 3600 * 1000;

function computeDeviceState(device, nowMs = Date.now()) {
  if (!device) return { effectiveIsOnline: false, connectionState: 'APPAREIL HORS LIGNE', isStaleTelemetry: true };
  if (device.isRevoked) {
    return { effectiveIsOnline: false, connectionState: 'RÉVOQUÉ', isStaleTelemetry: false };
  }
  if (!device.isActive) {
    return { effectiveIsOnline: false, connectionState: 'DÉSACTIVÉ', isStaleTelemetry: false };
  }
  const lastSeenMs = device.lastSeenAt ? new Date(device.lastSeenAt).getTime() : 0;
  const socketUp = Boolean(device.socketConnected || SocketService.isDeviceSocketConnected(device.deviceId));
  const recentHeartbeat = nowMs - lastSeenMs <= DEVICE_ONLINE_WINDOW_MS;
  const effectiveIsOnline = socketUp || recentHeartbeat;
  const isStaleTelemetry = lastSeenMs > 0 && nowMs - lastSeenMs > STALE_TELEMETRY_WINDOW_MS;
  return {
    effectiveIsOnline,
    socketConnected: socketUp,
    connectionState: effectiveIsOnline ? 'CONNECTÉ' : 'APPAREIL HORS LIGNE',
    isStaleTelemetry,
  };
}

async function expireOverdueCommands(deviceId = null) {
  if (!prisma.remoteSyncCommand) return;
  const now = new Date();
  await prisma.remoteSyncCommand.updateMany({
    where: {
      ...(deviceId ? { deviceId } : {}),
      status: { in: ['QUEUED_OFFLINE', 'DISPATCHED'] },
      expiresAt: { lte: now },
    },
    data: { status: 'EXPIRED' },
  });
}

async function verifyActiveITActor(actorUser) {
  if (!actorUser?.id) {
    throw new AppError('Authentification IT requise.', 401, 'UNAUTHORIZED');
  }
  const dbUser = await prisma.user.findUnique({
    where: { id: actorUser.id },
    select: {
      id: true,
      email: true,
      firstName: true,
      lastName: true,
      isActive: true,
      isArchived: true,
      accountStatus: true,
      roles: { include: { role: { select: { name: true } } } },
    },
  });
  if (!dbUser) {
    throw new AppError('Compte IT introuvable.', 403, 'FORBIDDEN_ROLE');
  }
  const roles = dbUser.roles.map((r) => r.role?.name).filter(Boolean);
  if (
    !dbUser.isActive ||
    dbUser.isArchived ||
    dbUser.accountStatus === 'INACTIVE' ||
    dbUser.accountStatus === 'SUSPENDED' ||
    !roles.includes('IT')
  ) {
    throw new AppError('Le compte IT est inactif, archivé ou non habilité.', 403, 'FORBIDDEN_ROLE');
  }
  return dbUser;
}

export class ITSyncService {
  static async getOverview() {
    await expireOverdueCommands();
    const nowMs = Date.now();

    const [
      snapshotsByStatusEntity,
      devices,
      confirmedMutationsTotal,
      confirmedByEntity,
      attemptsByOutcome,
      activeCommands,
      recentAttemptsCount,
      maintenanceState,
    ] = await Promise.all([
      prisma.deviceSyncQueueSnapshot.groupBy({
        by: ['localStatus', 'entityType'],
        where: { localStatus: { not: 'STALE' } },
        _count: { _all: true },
      }),
      prisma.syncDevice.findMany({
        orderBy: { lastSeenAt: 'desc' },
      }),
      prisma.offlineSyncMutation.count({ where: { status: 'SUCCEEDED' } }),
      prisma.offlineSyncMutation.groupBy({
        by: ['entityType'],
        where: { status: 'SUCCEEDED' },
        _count: { _all: true },
      }),
      prisma.syncAttemptLog.groupBy({
        by: ['outcome'],
        _count: { _all: true },
      }),
      prisma.remoteSyncCommand.findMany({
        where: { status: { in: ['QUEUED_OFFLINE', 'DISPATCHED', 'EXECUTING'] } },
        orderBy: { createdAt: 'desc' },
        include: {
          device: {
            select: { deviceId: true, platform: true, deviceModel: true, lastAgentName: true, isOnline: true },
          },
          targetAgent: {
            select: { id: true, firstName: true, lastName: true, email: true },
          },
        },
      }),
      prisma.syncAttemptLog.count(),
      MaintenanceService.getState(),
    ]);

    const statusTotals = { PENDING: 0, SYNCING: 0, FAILED: 0, CONFLICT: 0, SYNCED: 0 };
    const entityBreakdown = {};
    for (const row of snapshotsByStatusEntity) {
      statusTotals[row.localStatus] = (statusTotals[row.localStatus] || 0) + row._count._all;
      if (!entityBreakdown[row.entityType]) {
        entityBreakdown[row.entityType] = { PENDING: 0, SYNCING: 0, FAILED: 0, CONFLICT: 0, SYNCED: 0 };
      }
      entityBreakdown[row.entityType][row.localStatus] =
        (entityBreakdown[row.entityType][row.localStatus] || 0) + row._count._all;
    }

    const serverConfirmedByEntity = {};
    for (const row of confirmedByEntity) {
      serverConfirmedByEntity[row.entityType] = row._count._all;
    }

    const attemptSummary = {};
    for (const row of attemptsByOutcome) {
      attemptSummary[row.outcome] = row._count._all;
    }

    let onlineCount = 0;
    let offlineCount = 0;
    let revokedCount = 0;
    let deactivatedCount = 0;
    let staleCount = 0;
    let syncingDevicesCount = 0;

    for (const d of devices) {
      const state = computeDeviceState(d, nowMs);
      if (d.isRevoked) revokedCount++;
      else if (!d.isActive) deactivatedCount++;
      else if (state.effectiveIsOnline) onlineCount++;
      else offlineCount++;

      if (state.isStaleTelemetry) staleCount++;
      if (d.syncInProgress) syncingDevicesCount++;
    }

    return {
      maintenanceEnabled: Boolean(maintenanceState?.isEnabled),
      deviceDeclaredCounts: statusTotals,
      entityBreakdown,
      serverConfirmedCounts: {
        succeededMutations: confirmedMutationsTotal,
        byEntityType: serverConfirmedByEntity,
        totalAttemptLogs: recentAttemptsCount,
        attemptsByOutcome: attemptSummary,
      },
      devicesSummary: {
        total: devices.length,
        online: onlineCount,
        offline: offlineCount,
        revoked: revokedCount,
        deactivated: deactivatedCount,
        staleTelemetry: staleCount,
        syncingNow: syncingDevicesCount,
      },
      activeCommandsCount: activeCommands.length,
      activeCommands,
    };
  }

  static async listDevices({ status = null, search = '', communeId = null, page = 1, limit = 50 } = {}) {
    await expireOverdueCommands();
    const nowMs = Date.now();
    const cleanSearch = String(search || '').trim();

    const where = {
      ...(communeId ? { communeId } : {}),
      ...(cleanSearch
        ? {
            OR: [
              { deviceId: { contains: cleanSearch, mode: 'insensitive' } },
              { lastAgentName: { contains: cleanSearch, mode: 'insensitive' } },
              { deviceModel: { contains: cleanSearch, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const allMatching = await prisma.syncDevice.findMany({
      where,
      orderBy: { lastSeenAt: 'desc' },
      include: {
        lastAgent: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            communeId: true,
            commune: { select: { id: true, name: true, code: true } },
          },
        },
        commands: {
          where: { status: { in: ['QUEUED_OFFLINE', 'DISPATCHED', 'EXECUTING'] } },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
        _count: {
          select: {
            commands: true,
            sessions: true,
          },
        },
      },
    });

    const enriched = allMatching
      .map((d) => {
        const state = computeDeviceState(d, nowMs);
        return {
          ...d,
          effectiveIsOnline: state.effectiveIsOnline,
          connectionState: state.connectionState,
          isStaleTelemetry: state.isStaleTelemetry,
          activeCommand: d.commands?.[0] || null,
        };
      })
      .filter((d) => {
        if (!status || status === 'ALL') return true;
        if (status === 'ONLINE') return d.connectionState === 'CONNECTÉ';
        if (status === 'OFFLINE') return d.connectionState === 'APPAREIL HORS LIGNE';
        if (status === 'REVOKED') return d.isRevoked;
        if (status === 'DEACTIVATED') return !d.isActive;
        return true;
      });

    const skip = (Math.max(1, Number(page)) - 1) * Math.max(1, Number(limit));
    const paged = enriched.slice(skip, skip + Math.max(1, Number(limit)));

    return {
      items: paged,
      total: enriched.length,
      page: Number(page),
      limit: Number(limit),
    };
  }

  static async listQueueItems({
    localStatus = null,
    entityType = null,
    deviceId = null,
    agentUserId = null,
    search = '',
    includeStale = false,
    page = 1,
    limit = 50,
  } = {}) {
    const cleanSearch = String(search || '').trim();
    const where = {
      ...(localStatus && localStatus !== 'ALL'
        ? { localStatus }
        : !includeStale
        ? { localStatus: { not: 'STALE' } }
        : {}),
      ...(entityType && entityType !== 'ALL' ? { entityType } : {}),
      ...(deviceId ? { deviceId } : {}),
      ...(agentUserId ? { agentUserId } : {}),
      ...(cleanSearch
        ? {
            OR: [
              { clientMutationId: { contains: cleanSearch, mode: 'insensitive' } },
              { displayLabel: { contains: cleanSearch, mode: 'insensitive' } },
              { deviceId: { contains: cleanSearch, mode: 'insensitive' } },
              { errorMessage: { contains: cleanSearch, mode: 'insensitive' } },
              { errorCode: { contains: cleanSearch, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [total, items] = await Promise.all([
      prisma.deviceSyncQueueSnapshot.count({ where }),
      prisma.deviceSyncQueueSnapshot.findMany({
        where,
        orderBy: [{ reportedAt: 'desc' }],
        skip: (Math.max(1, Number(page)) - 1) * Math.max(1, Number(limit)),
        take: Math.max(1, Number(limit)),
        include: {
          device: {
            select: { deviceId: true, platform: true, isActive: true, isRevoked: true, socketConnected: true, lastSeenAt: true },
          },
          agent: {
            select: { id: true, firstName: true, lastName: true, email: true },
          },
        },
      }),
    ]);

    const nowMs = Date.now();
    return {
      items: items.map((item) => {
        const dState = computeDeviceState(item.device, nowMs);
        return {
          ...item,
          deviceConnectionState: dState.connectionState,
          deviceOnline: dState.effectiveIsOnline,
        };
      }),
      total,
      page: Number(page),
      limit: Number(limit),
    };
  }

  static async listAttempts({
    clientMutationId = null,
    deviceId = null,
    agentUserId = null,
    outcome = null,
    triggerType = null,
    page = 1,
    limit = 50,
  } = {}) {
    const where = {
      ...(clientMutationId ? { clientMutationId } : {}),
      ...(deviceId ? { deviceId } : {}),
      ...(agentUserId ? { agentUserId } : {}),
      ...(outcome && outcome !== 'ALL' ? { outcome } : {}),
      ...(triggerType && triggerType !== 'ALL' ? { triggerType } : {}),
    };
    const [total, items] = await Promise.all([
      prisma.syncAttemptLog.count({ where }),
      prisma.syncAttemptLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (Math.max(1, Number(page)) - 1) * Math.max(1, Number(limit)),
        take: Math.max(1, Number(limit)),
      }),
    ]);
    return { items, total, page: Number(page), limit: Number(limit) };
  }

  static async listCommands({ deviceId = null, status = null, page = 1, limit = 30 } = {}) {
    await expireOverdueCommands(deviceId || null);
    const where = {
      ...(deviceId ? { deviceId } : {}),
      ...(status && status !== 'ALL' ? { status } : {}),
    };
    const [total, items] = await Promise.all([
      prisma.remoteSyncCommand.count({ where }),
      prisma.remoteSyncCommand.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (Math.max(1, Number(page)) - 1) * Math.max(1, Number(limit)),
        take: Math.max(1, Number(limit)),
        include: {
          device: {
            select: { deviceId: true, platform: true, deviceModel: true, isActive: true, isRevoked: true, socketConnected: true, lastSeenAt: true },
          },
          targetAgent: {
            select: { id: true, firstName: true, lastName: true, email: true },
          },
        },
      }),
    ]);
    return { items, total, page: Number(page), limit: Number(limit) };
  }

  static async getCommandById(commandId) {
    await expireOverdueCommands();
    const cmd = await prisma.remoteSyncCommand.findUnique({
      where: { id: commandId },
      include: {
        device: {
          select: { deviceId: true, platform: true, deviceModel: true, isActive: true, isRevoked: true, socketConnected: true, lastSeenAt: true },
        },
        attemptLogs: {
          orderBy: { createdAt: 'desc' },
          take: 100,
        },
      },
    });
    if (!cmd) {
      throw new AppError('Commande de synchronisation introuvable.', 404, 'SYNC_COMMAND_NOT_FOUND');
    }
    return cmd;
  }

  static async createRemoteCommand(
    {
      deviceId,
      targetAgentUserId = null,
      commandType = 'SYNC_ALL',
      clientGeneratedIds = null,
      reason,
      allowDuringMaintenance = false,
      ttlMinutes = null,
      idempotencyKey = null,
    },
    actorUser,
    meta = {}
  ) {
    const itActor = await verifyActiveITActor(actorUser);
    const cleanReason = String(reason || '').trim();
    if (cleanReason.length < 3) {
      throw new AppError(
        'Un motif explicite (au moins 3 caractères) est obligatoire pour toute commande IT.',
        400,
        'REASON_REQUIRED'
      );
    }

    const cleanDeviceId = String(deviceId || '').trim();
    if (!cleanDeviceId) {
      throw new AppError('Identifiant d appareil cible obligatoire.', 400, 'MISSING_DEVICE_ID');
    }

    if (idempotencyKey) {
      const existingByIdem = await prisma.remoteSyncCommand.findUnique({
        where: { idempotencyKey: String(idempotencyKey).trim() },
      });
      if (existingByIdem) {
        return { command: existingByIdem, reused: true, deviceState: computeDeviceState(null) };
      }
    }

    await expireOverdueCommands(cleanDeviceId);

    const device = await prisma.syncDevice.findUnique({
      where: { deviceId: cleanDeviceId },
    });
    if (!device) {
      throw new AppError(
        `Appareil "${cleanDeviceId}" non enregistré. Il doit d'abord se connecter au moins une fois.`,
        404,
        'SYNC_DEVICE_NOT_FOUND'
      );
    }
    if (device.isRevoked || !device.isActive) {
      throw new AppError(
        `Impossible de déclencher une commande sur "${cleanDeviceId}" : appareil révoqué ou désactivé.`,
        409,
        'DEVICE_REVOKED_OR_INACTIVE'
      );
    }

    // Prevent concurrent conflicting commands on the same device
    const existingActive = await prisma.remoteSyncCommand.findFirst({
      where: {
        deviceId: cleanDeviceId,
        status: { in: ['QUEUED_OFFLINE', 'DISPATCHED', 'EXECUTING'] },
      },
    });
    if (existingActive) {
      throw new AppError(
        `Une commande de synchronisation active (${existingActive.status}) est déjà en cours ou en file sur l'appareil "${cleanDeviceId}".`,
        409,
        'SYNC_COMMAND_ALREADY_ACTIVE',
        { activeCommandId: existingActive.id, status: existingActive.status }
      );
    }

    // Resolve ancestor dependencies cleanly for SYNC_BATCH / SYNC_SINGLE
    let expandedClientIds = Array.isArray(clientGeneratedIds)
      ? clientGeneratedIds.map((id) => String(id).trim()).filter(Boolean)
      : [];

    if ((commandType === 'SYNC_BATCH' || commandType === 'SYNC_SINGLE') && expandedClientIds.length === 0) {
      throw new AppError(
        'Sélectionnez au moins un dossier à synchroniser pour ce mode.',
        400,
        'MISSING_TARGET_ITEMS'
      );
    }

    let resolvedTargetAgent = targetAgentUserId || null;
    if (expandedClientIds.length > 0) {
      const targetSnapshots = await prisma.deviceSyncQueueSnapshot.findMany({
        where: {
          deviceId: cleanDeviceId,
          clientMutationId: { in: expandedClientIds },
        },
        select: { clientMutationId: true, agentUserId: true },
      });
      const distinctAgents = [...new Set(targetSnapshots.map((s) => s.agentUserId).filter(Boolean))];
      if (distinctAgents.length > 1) {
        throw new AppError(
          'Les dossiers sélectionnés appartiennent à plusieurs agents différents sur cet appareil. Exécutez par agent séparément.',
          400,
          'MULTI_AGENT_ISOLATION_CONFLICT'
        );
      }
      if (!resolvedTargetAgent && distinctAgents.length === 1) {
        resolvedTargetAgent = distinctAgents[0];
      }
      const allowedSet = await resolveSnapshotAncestors(
        cleanDeviceId,
        resolvedTargetAgent,
        expandedClientIds
      );
      expandedClientIds = Array.from(allowedSet);
    }

    const deviceState = computeDeviceState(device);
    const initialStatus = deviceState.effectiveIsOnline ? 'DISPATCHED' : 'QUEUED_OFFLINE';
    const maxMaintenanceMinutes = allowDuringMaintenance ? 30 : 72 * 60;
    const effectiveMinutes = Math.min(
      Math.max(1, Number(ttlMinutes || (allowDuringMaintenance ? 30 : 24 * 60))),
      maxMaintenanceMinutes
    );
    const expiresAt = new Date(Date.now() + effectiveMinutes * 60 * 1000);
    const now = new Date();

    let created;
    try {
      created = await prisma.remoteSyncCommand.create({
        data: {
          idempotencyKey: idempotencyKey ? String(idempotencyKey).trim() : null,
          deviceId: cleanDeviceId,
          targetAgentUserId: resolvedTargetAgent,
          requestedByItUserId: itActor.id,
          requestedByItEmail: itActor.email || itActor.id,
          commandType,
          clientGeneratedIds: expandedClientIds.length > 0 ? expandedClientIds : null,
          reason: cleanReason,
          status: initialStatus,
          allowDuringMaintenance: Boolean(allowDuringMaintenance),
          expiresAt,
          totalItems: expandedClientIds.length,
          ...(initialStatus === 'DISPATCHED' ? { dispatchedAt: now } : {}),
        },
        include: {
          device: {
            select: { deviceId: true, platform: true, deviceModel: true, lastAgentName: true, isOnline: true },
          },
          targetAgent: {
            select: { id: true, firstName: true, lastName: true, email: true },
          },
        },
      });
    } catch (err) {
      if (err?.code === 'P2002') {
        throw new AppError(
          `Conflit : une commande active existe déjà pour "${cleanDeviceId}".`,
          409,
          'SYNC_COMMAND_ALREADY_ACTIVE'
        );
      }
      throw err;
    }

    await recordAuditEvent({
      actorId: itActor.id,
      actorRole: 'IT',
      action: 'IT_SYNC_COMMAND_CREATED',
      targetModule: 'SYNC',
      targetEntityType: 'REMOTE_SYNC_COMMAND',
      targetRecordId: created.id,
      reason: cleanReason,
      newValues: {
        deviceId: cleanDeviceId,
        targetAgentUserId: resolvedTargetAgent,
        commandType,
        status: initialStatus,
        allowDuringMaintenance: Boolean(allowDuringMaintenance),
        itemCount: expandedClientIds.length,
      },
      outcome: 'SUCCESS',
      ipAddress: meta.ipAddress || null,
      userAgent: meta.userAgent || null,
    });

    await emitSecurityTrace(prisma, {
      actor: itActor,
      action: 'IT_SYNC_COMMAND_CREATED',
      targetModule: 'SYNC',
      targetEntityType: 'REMOTE_SYNC_COMMAND',
      targetRecordId: created.id,
      reason: cleanReason,
      changesAfter: {
        deviceId: cleanDeviceId,
        commandType,
        status: initialStatus,
        allowDuringMaintenance: Boolean(allowDuringMaintenance),
        clientGeneratedIds: expandedClientIds,
      },
      ipAddress: meta.ipAddress || null,
      userAgent: meta.userAgent || null,
    }).catch(() => {});

    SocketService.emitSyncCommand(created);

    return {
      command: created,
      reused: false,
      isDeviceOffline: !deviceState.effectiveIsOnline,
      statusLabel: deviceState.connectionState,
    };
  }

  static async createBatchCommands(
    {
      targets = [],
      commandType = 'SYNC_BATCH',
      reason,
      allowDuringMaintenance = false,
      ttlMinutes = null,
    },
    actorUser,
    meta = {}
  ) {
    if (!Array.isArray(targets) || targets.length === 0) {
      throw new AppError('Au moins un appareil ou lot cible est requis.', 400, 'EMPTY_BATCH_TARGETS');
    }

    const results = [];
    for (const target of targets) {
      try {
        const res = await ITSyncService.createRemoteCommand(
          {
            deviceId: target.deviceId,
            targetAgentUserId: target.targetAgentUserId || null,
            commandType: target.commandType || commandType,
            clientGeneratedIds: target.clientGeneratedIds || null,
            reason,
            allowDuringMaintenance,
            ttlMinutes,
            idempotencyKey: target.idempotencyKey || null,
          },
          actorUser,
          meta
        );
        results.push({
          deviceId: target.deviceId,
          success: true,
          ...res,
        });
      } catch (err) {
        results.push({
          deviceId: target.deviceId,
          success: false,
          code: err.code || 'BATCH_TARGET_FAILED',
          message: err.message,
        });
      }
    }

    return {
      totalTargets: targets.length,
      succeededCount: results.filter((r) => r.success).length,
      failedCount: results.filter((r) => !r.success).length,
      results,
    };
  }

  static async cancelCommand(commandId, { reason }, actorUser, meta = {}) {
    const itActor = await verifyActiveITActor(actorUser);
    const cleanReason = String(reason || '').trim();
    if (cleanReason.length < 3) {
      throw new AppError('Motif obligatoire pour annuler une commande.', 400, 'REASON_REQUIRED');
    }

    const cmd = await prisma.remoteSyncCommand.findUnique({ where: { id: commandId } });
    if (!cmd) {
      throw new AppError('Commande introuvable.', 404, 'SYNC_COMMAND_NOT_FOUND');
    }
    if (!['QUEUED_OFFLINE', 'DISPATCHED'].includes(cmd.status)) {
      throw new AppError(
        `Impossible d'annuler une commande en statut "${cmd.status}".`,
        409,
        'COMMAND_CANNOT_BE_CANCELLED'
      );
    }

    const updated = await prisma.remoteSyncCommand.update({
      where: { id: cmd.id },
      data: {
        status: 'CANCELLED',
        cancelledAt: new Date(),
        cancelledByUserId: itActor.id,
        cancelReason: cleanReason,
      },
    });

    await recordAuditEvent({
      actorId: itActor.id,
      actorRole: 'IT',
      action: 'IT_SYNC_COMMAND_CANCELLED',
      targetModule: 'SYNC',
      targetEntityType: 'REMOTE_SYNC_COMMAND',
      targetRecordId: cmd.id,
      reason: cleanReason,
      previousValues: { status: cmd.status },
      newValues: { status: 'CANCELLED' },
      outcome: 'SUCCESS',
      ipAddress: meta.ipAddress || null,
      userAgent: meta.userAgent || null,
    });

    await emitSecurityTrace(prisma, {
      actor: itActor,
      action: 'IT_SYNC_COMMAND_CANCELLED',
      targetModule: 'SYNC',
      targetEntityType: 'REMOTE_SYNC_COMMAND',
      targetRecordId: cmd.id,
      reason: cleanReason,
      snapshotBefore: { status: cmd.status },
      changesAfter: { status: 'CANCELLED' },
      ipAddress: meta.ipAddress || null,
      userAgent: meta.userAgent || null,
    }).catch(() => {});

    SocketService.emitItSyncEvent('sync:command_updated', updated);
    return updated;
  }

  static async revokeDevice(deviceId, { reason }, actorUser, meta = {}) {
    const itActor = await verifyActiveITActor(actorUser);
    const cleanReason = String(reason || '').trim();
    if (cleanReason.length < 3) {
      throw new AppError('Motif obligatoire pour révoquer un appareil.', 400, 'REASON_REQUIRED');
    }

    const existing = await prisma.syncDevice.findUnique({ where: { deviceId } });
    if (!existing) {
      throw new AppError('Appareil introuvable.', 404, 'SYNC_DEVICE_NOT_FOUND');
    }

    const now = new Date();
    const updated = await prisma.$transaction(async (tx) => {
      const dev = await tx.syncDevice.update({
        where: { deviceId },
        data: {
          isRevoked: true,
          revokedAt: now,
          revokedByUserId: itActor.id,
          revocationReason: cleanReason,
          isOnline: false,
          socketConnected: false,
        },
      });
      await tx.syncDeviceSession.updateMany({
        where: { deviceId, isActive: true },
        data: { isActive: false, revokedAt: now, revokedReason: cleanReason },
      });
      // Cancel pending unstarted commands for this revoked device without deleting history
      await tx.remoteSyncCommand.updateMany({
        where: { deviceId, status: { in: ['QUEUED_OFFLINE', 'DISPATCHED'] } },
        data: {
          status: 'CANCELLED',
          cancelledAt: now,
          cancelledByUserId: itActor.id,
          cancelReason: `Appareil révoqué : ${cleanReason}`,
        },
      });
      return dev;
    });

    RevocationRegistry.revokeDevice(deviceId, cleanReason);

    await recordAuditEvent({
      actorId: itActor.id,
      actorRole: 'IT',
      action: 'IT_SYNC_DEVICE_REVOKED',
      targetModule: 'SYNC',
      targetEntityType: 'SYNC_DEVICE',
      targetRecordId: deviceId,
      reason: cleanReason,
      previousValues: { isRevoked: existing.isRevoked, isActive: existing.isActive },
      newValues: { isRevoked: true },
      outcome: 'SUCCESS',
      ipAddress: meta.ipAddress || null,
      userAgent: meta.userAgent || null,
    });

    await emitSecurityTrace(prisma, {
      actor: itActor,
      action: 'IT_SYNC_DEVICE_REVOKED',
      targetModule: 'SYNC',
      targetEntityType: 'SYNC_DEVICE',
      targetRecordId: deviceId,
      reason: cleanReason,
      snapshotBefore: { isRevoked: existing.isRevoked, isActive: existing.isActive },
      changesAfter: { isRevoked: true, sessionsRevoked: true },
      ipAddress: meta.ipAddress || null,
      userAgent: meta.userAgent || null,
    }).catch(() => {});

    SocketService.emitItSyncEvent('sync:device_presence', {
      deviceId,
      isOnline: false,
      isRevoked: true,
      timestamp: now.toISOString(),
    });

    return updated;
  }

  static async deactivateDevice(deviceId, { reason }, actorUser, meta = {}) {
    const itActor = await verifyActiveITActor(actorUser);
    const cleanReason = String(reason || '').trim();
    if (cleanReason.length < 3) {
      throw new AppError('Motif obligatoire pour désactiver un appareil.', 400, 'REASON_REQUIRED');
    }

    const existing = await prisma.syncDevice.findUnique({ where: { deviceId } });
    if (!existing) {
      throw new AppError('Appareil introuvable.', 404, 'SYNC_DEVICE_NOT_FOUND');
    }

    const now = new Date();
    const updated = await prisma.$transaction(async (tx) => {
      const dev = await tx.syncDevice.update({
        where: { deviceId },
        data: {
          isActive: false,
          deactivatedAt: now,
          deactivatedByUserId: itActor.id,
          deactivationReason: cleanReason,
          isOnline: false,
          socketConnected: false,
        },
      });
      await tx.syncDeviceSession.updateMany({
        where: { deviceId, isActive: true },
        data: { isActive: false, revokedAt: now, revokedReason: cleanReason },
      });
      return dev;
    });

    RevocationRegistry.revokeDevice(deviceId, cleanReason);

    await recordAuditEvent({
      actorId: itActor.id,
      actorRole: 'IT',
      action: 'IT_SYNC_DEVICE_DEACTIVATED',
      targetModule: 'SYNC',
      targetEntityType: 'SYNC_DEVICE',
      targetRecordId: deviceId,
      reason: cleanReason,
      previousValues: { isActive: existing.isActive },
      newValues: { isActive: false },
      outcome: 'SUCCESS',
      ipAddress: meta.ipAddress || null,
      userAgent: meta.userAgent || null,
    });

    await emitSecurityTrace(prisma, {
      actor: itActor,
      action: 'IT_SYNC_DEVICE_DEACTIVATED',
      targetModule: 'SYNC',
      targetEntityType: 'SYNC_DEVICE',
      targetRecordId: deviceId,
      reason: cleanReason,
      snapshotBefore: { isActive: existing.isActive },
      changesAfter: { isActive: false },
      ipAddress: meta.ipAddress || null,
      userAgent: meta.userAgent || null,
    }).catch(() => {});

    SocketService.emitItSyncEvent('sync:device_presence', {
      deviceId,
      isOnline: false,
      isActive: false,
      timestamp: now.toISOString(),
    });

    return updated;
  }

  static async restoreDevice(deviceId, { reason }, actorUser, meta = {}) {
    const itActor = await verifyActiveITActor(actorUser);
    const cleanReason = String(reason || '').trim() || 'Réactivation logique par IT';

    const existing = await prisma.syncDevice.findUnique({ where: { deviceId } });
    if (!existing) {
      throw new AppError('Appareil introuvable.', 404, 'SYNC_DEVICE_NOT_FOUND');
    }

    const updated = await prisma.syncDevice.update({
      where: { deviceId },
      data: {
        isActive: true,
        isRevoked: false,
        revokedAt: null,
        revokedByUserId: null,
        revocationReason: null,
        deactivatedAt: null,
        deactivatedByUserId: null,
        deactivationReason: null,
      },
    });

    RevocationRegistry.restoreDevice(deviceId);

    await recordAuditEvent({
      actorId: itActor.id,
      actorRole: 'IT',
      action: 'IT_SYNC_DEVICE_RESTORED',
      targetModule: 'SYNC',
      targetEntityType: 'SYNC_DEVICE',
      targetRecordId: deviceId,
      reason: cleanReason,
      previousValues: { isActive: existing.isActive, isRevoked: existing.isRevoked },
      newValues: { isActive: true, isRevoked: false },
      outcome: 'SUCCESS',
      ipAddress: meta.ipAddress || null,
      userAgent: meta.userAgent || null,
    });

    await emitSecurityTrace(prisma, {
      actor: itActor,
      action: 'IT_SYNC_DEVICE_RESTORED',
      targetModule: 'SYNC',
      targetEntityType: 'SYNC_DEVICE',
      targetRecordId: deviceId,
      reason: cleanReason,
      snapshotBefore: { isActive: existing.isActive, isRevoked: existing.isRevoked },
      changesAfter: { isActive: true, isRevoked: false },
      ipAddress: meta.ipAddress || null,
      userAgent: meta.userAgent || null,
    }).catch(() => {});

    return updated;
  }
}

export default ITSyncService;
