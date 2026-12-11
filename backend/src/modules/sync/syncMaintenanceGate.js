import jwt from 'jsonwebtoken';
import config from '../../config/index.js';
import prisma from '../../utils/prisma.js';
import logger from '../../utils/logger.js';
import { recordAuditEvent } from '../../utils/auditHelper.js';
import { emitSecurityTrace } from '../it/itGlobalData.service.js';

const SYNC_HEARTBEAT_PATH = '/api/v1/sync/device-heartbeat';
const SYNC_PUSH_PATH = '/api/v1/sync/push';
const SYNC_COMMAND_ACTION_REGEX = /^\/api\/v1\/sync\/commands\/([0-9a-fA-F-]{36})\/(ack|progress)$/;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizePath(req) {
  return (req.originalUrl || req.path || '').split('?')[0].replace(/\/+$/, '') || '/';
}

function extractBearerDecoded(req) {
  const authHeader = req.headers['authorization'];
  if (!authHeader) return null;
  const parts = String(authHeader).split(' ');
  if (parts.length !== 2 || parts[0] !== 'Bearer') return null;
  try {
    return jwt.verify(parts[1], config.JWT_ACCESS_SECRET);
  } catch {
    return null;
  }
}

/**
 * Resolves the verified deviceId bound to an authenticated request.
 * Never allows a caller carrying a device-bound JWT to spoof another deviceId.
 */
export function resolveRequestDeviceId(req, decodedOrUser = null) {
  const jwtDeviceId = decodedOrUser?.deviceId ? String(decodedOrUser.deviceId).trim() : null;
  const headerDeviceId = req.headers['x-device-id'] ? String(req.headers['x-device-id']).trim() : null;
  const path = normalizePath(req);
  // Only treat body/query deviceId as caller hardware claim on /sync and /auth routes;
  // on /it/* admin routes, body.deviceId is the target supervised device, not IT's terminal.
  const isCallerDeviceRoute = path.startsWith('/api/v1/sync') || path.startsWith('/api/v1/auth');
  const bodyDeviceId =
    isCallerDeviceRoute && req.body?.deviceId ? String(req.body.deviceId).trim() : null;
  const queryDeviceId =
    isCallerDeviceRoute && req.query?.deviceId ? String(req.query.deviceId).trim() : null;

  const claimed = headerDeviceId || bodyDeviceId || queryDeviceId || jwtDeviceId || null;
  if (jwtDeviceId && headerDeviceId && jwtDeviceId !== headerDeviceId) {
    return { valid: false, reason: 'DEVICE_IDENTITY_MISMATCH', deviceId: null };
  }
  if (jwtDeviceId && bodyDeviceId && jwtDeviceId !== bodyDeviceId) {
    return { valid: false, reason: 'DEVICE_IDENTITY_MISMATCH', deviceId: null };
  }
  return { valid: true, deviceId: jwtDeviceId || claimed, jwtDeviceId };
}

/**
 * Expands any selected clientMutationIds with their unsynchronized ancestor IDs
 * from DeviceSyncQueueSnapshot so parent-child integrity is preserved during SYNC_BATCH / SYNC_SINGLE.
 */
export async function resolveSnapshotAncestors(deviceId, agentUserId, seedClientIds = []) {
  const allowed = new Set(seedClientIds.map((id) => String(id).trim()).filter(Boolean));
  if (allowed.size === 0 || !prisma.deviceSyncQueueSnapshot) return allowed;

  const snapshots = await prisma.deviceSyncQueueSnapshot.findMany({
    where: {
      deviceId,
      ...(agentUserId ? { agentUserId } : {}),
    },
    select: {
      clientMutationId: true,
      parentClientMutationId: true,
    },
  });

  const parentByClient = new Map();
  for (const snap of snapshots) {
    if (snap.parentClientMutationId) {
      parentByClient.set(snap.clientMutationId, snap.parentClientMutationId);
    }
  }

  const queue = [...allowed];
  while (queue.length > 0) {
    const current = queue.shift();
    const parent = parentByClient.get(current);
    if (parent && !allowed.has(parent)) {
      allowed.add(parent);
      queue.push(parent);
    }
  }

  return allowed;
}

/**
 * Strictly controlled Maintenance Mode exception gate for IT-authorized sync execution.
 *
 * Security guarantees:
 * 1. NEVER unlocks business endpoints (registration, validation, badges, sync/pull, etc.).
 * 2. Bare presence of `X-IT-Sync-Command-Id` NEVER bypasses Maintenance Mode.
 * 3. Every command bypass checks live DB: command existence, `allowDuringMaintenance === true`,
 *    active status, non-expired TTL, active IT issuer, active non-revoked device, matching
 *    authenticated agent, and strict allowlist of pushed clientGeneratedIds.
 */
export async function verifyAuthorizedMaintenanceSyncAccess({
  req,
  decodedOrUser = null,
  revocationRegistry = null,
  recordAuditOnSuccess = true,
}) {
  if (req.method !== 'POST') {
    return { allowed: false, reason: 'NON_POST_SYNC_BLOCKED' };
  }

  const normalizedPath = normalizePath(req);
  const cmdMatch = normalizedPath.match(SYNC_COMMAND_ACTION_REGEX);
  const isHeartbeat = normalizedPath === SYNC_HEARTBEAT_PATH;
  const isPush = normalizedPath === SYNC_PUSH_PATH;
  const isCmdAction = Boolean(cmdMatch);

  if (!isHeartbeat && !isPush && !isCmdAction) {
    return { allowed: false, reason: 'ROUTE_NOT_ELIGIBLE_FOR_MAINTENANCE_SYNC' };
  }

  const tokenPayload = decodedOrUser || extractBearerDecoded(req);
  const userId = tokenPayload?.id || tokenPayload?.sub || null;
  if (!userId) {
    return { allowed: false, reason: 'MISSING_AUTHENTICATED_AGENT' };
  }

  if (tokenPayload.isActive === false || revocationRegistry?.isDeactivated?.(userId)) {
    return { allowed: false, reason: 'USER_DEACTIVATED' };
  }

  const { valid: deviceMatchOk, deviceId, reason: deviceMismatchReason } = resolveRequestDeviceId(
    req,
    tokenPayload
  );
  if (!deviceMatchOk || !deviceId) {
    return { allowed: false, reason: deviceMismatchReason || 'MISSING_DEVICE_ID' };
  }

  if (revocationRegistry?.isDeviceRevoked?.(deviceId)) {
    return { allowed: false, reason: 'DEVICE_REVOKED' };
  }

  try {
    const dbUser = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        isActive: true,
        isArchived: true,
        accountStatus: true,
        roles: { include: { role: { select: { name: true } } } },
      },
    });

    if (
      !dbUser ||
      !dbUser.isActive ||
      dbUser.isArchived ||
      dbUser.accountStatus === 'INACTIVE' ||
      dbUser.accountStatus === 'SUSPENDED'
    ) {
      return { allowed: false, reason: 'USER_INACTIVE_OR_ARCHIVED' };
    }

    const device = prisma.syncDevice
      ? await prisma.syncDevice.findUnique({
          where: { deviceId },
          select: {
            deviceId: true,
            isActive: true,
            isRevoked: true,
          },
        })
      : null;

    if (device && (!device.isActive || device.isRevoked)) {
      return { allowed: false, reason: 'DEVICE_REVOKED_OR_INACTIVE' };
    }

    if (tokenPayload.tokenFamily && prisma.syncDeviceSession) {
      const boundSession = await prisma.syncDeviceSession.findUnique({
        where: {
          deviceId_userId_tokenFamily: {
            deviceId,
            userId,
            tokenFamily: tokenPayload.tokenFamily,
          },
        },
        select: { isActive: true },
      });
      if (boundSession && boundSession.isActive === false) {
        return { allowed: false, reason: 'DEVICE_SESSION_REVOKED' };
      }
    }

    // Require device-bound JWT session or active SyncDeviceSession in DB
    const hasJwtBinding = Boolean(tokenPayload.deviceId && tokenPayload.deviceId === deviceId);
    let hasDbSessionBinding = false;
    if (!hasJwtBinding && prisma.syncDeviceSession) {
      const activeSession = await prisma.syncDeviceSession.findFirst({
        where: {
          deviceId,
          userId,
          isActive: true,
        },
        select: { id: true },
      });
      hasDbSessionBinding = Boolean(activeSession);
    }

    if (!hasJwtBinding && !hasDbSessionBinding) {
      return { allowed: false, reason: 'DEVICE_SESSION_REQUIRED' };
    }

    // During Maintenance, `/device-heartbeat` is strictly restricted to returning allowDuringMaintenance=true commands
    if (isHeartbeat) {
      req.maintenanceSyncRestricted = true;
      return { allowed: true, deviceId, userId, restrictedHeartbeat: true };
    }

    // Command ack/progress & sync/push REQUIRE a strictly verified active RemoteSyncCommand in DB
    const headerCommandId = req.headers['x-it-sync-command-id']
      ? String(req.headers['x-it-sync-command-id']).trim()
      : null;
    const bodyCommandId = req.body?.remoteCommandId
      ? String(req.body.remoteCommandId).trim()
      : null;
    const commandId = isCmdAction ? cmdMatch[1] : headerCommandId || bodyCommandId;

    if (!commandId || !UUID_REGEX.test(commandId)) {
      return { allowed: false, reason: 'MISSING_OR_INVALID_MAINTENANCE_COMMAND_ID' };
    }

    if (isCmdAction && headerCommandId && headerCommandId !== commandId) {
      return { allowed: false, reason: 'COMMAND_HEADER_MISMATCH' };
    }

    if (!prisma.remoteSyncCommand) {
      return { allowed: false, reason: 'COMMAND_STORAGE_UNAVAILABLE' };
    }

    const command = await prisma.remoteSyncCommand.findUnique({
      where: { id: commandId },
      include: {
        device: {
          select: {
            deviceId: true,
            isActive: true,
            isRevoked: true,
          },
        },
        requestedByIt: {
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
        },
      },
    });

    if (!command) {
      return { allowed: false, reason: 'COMMAND_NOT_FOUND' };
    }
    if (!command.allowDuringMaintenance) {
      return { allowed: false, reason: 'COMMAND_NOT_AUTHORIZED_FOR_MAINTENANCE' };
    }
    if (!['QUEUED_OFFLINE', 'DISPATCHED', 'EXECUTING'].includes(command.status)) {
      return { allowed: false, reason: `COMMAND_INVALID_STATUS_${command.status}` };
    }
    if (!command.expiresAt || new Date(command.expiresAt) <= new Date()) {
      return { allowed: false, reason: 'COMMAND_EXPIRED' };
    }
    if (command.deviceId !== deviceId) {
      return { allowed: false, reason: 'COMMAND_DEVICE_MISMATCH' };
    }
    if (!command.device || !command.device.isActive || command.device.isRevoked) {
      return { allowed: false, reason: 'TARGET_DEVICE_INACTIVE_OR_REVOKED' };
    }
    if (command.targetAgentUserId && command.targetAgentUserId !== userId) {
      return { allowed: false, reason: 'COMMAND_AGENT_MISMATCH' };
    }

    const issuer = command.requestedByIt;
    const issuerRoles = issuer?.roles?.map((r) => r.role?.name).filter(Boolean) || [];
    if (
      !issuer ||
      !issuer.isActive ||
      issuer.isArchived ||
      issuer.accountStatus === 'INACTIVE' ||
      issuer.accountStatus === 'SUSPENDED' ||
      !issuerRoles.includes('IT')
    ) {
      return { allowed: false, reason: 'COMMAND_ISSUER_NO_LONGER_VALID_IT' };
    }

    // For /sync/push during Maintenance, restrict accepted items to those authorized by this command
    if (isPush) {
      const pushedItems = Array.isArray(req.body?.items) ? req.body.items : [];
      if (pushedItems.length === 0) {
        return { allowed: false, reason: 'EMPTY_PUSH_ITEMS' };
      }

      if (Array.isArray(command.clientGeneratedIds) && command.clientGeneratedIds.length > 0) {
        const allowedIds = await resolveSnapshotAncestors(
          deviceId,
          command.targetAgentUserId || userId,
          command.clientGeneratedIds
        );
        const unauthorizedItem = pushedItems.find(
          (item) => !allowedIds.has(String(item?.clientGeneratedId || '').trim())
        );
        if (unauthorizedItem) {
          return { allowed: false, reason: 'ITEM_OUTSIDE_AUTHORIZED_MAINTENANCE_COMMAND' };
        }
      }
    }

    req.authorizedMaintenanceCommand = command;

    // Deduplicate audit/trace logging per request object across both middlewares
    if (recordAuditOnSuccess && !req._maintenanceSyncLogged) {
      req._maintenanceSyncLogged = true;
      const reasonText = `Exception Maintenance contrôlée sur ${normalizedPath} (commande IT ${command.id}, appareil ${deviceId})`;
      recordAuditEvent({
        actorId: userId,
        actorRole: dbUser.roles.map((r) => r.role?.name).filter(Boolean).join(',') || 'AGENT_TERRAIN',
        action: 'IT_MAINTENANCE_SYNC_EXECUTION',
        targetModule: 'SYNC',
        targetEntityType: 'REMOTE_SYNC_COMMAND',
        targetRecordId: command.id,
        reason: reasonText,
        newValues: {
          commandId: command.id,
          requestedByItUserId: command.requestedByItUserId,
          deviceId,
          path: normalizedPath,
          itemCount: Array.isArray(req.body?.items) ? req.body.items.length : undefined,
        },
        outcome: 'SUCCESS',
        ipAddress: req.ip || req.headers['x-forwarded-for'] || req.socket?.remoteAddress,
        userAgent: req.headers['user-agent'],
      }).catch(() => {});

      if (prisma.itSecurityTrace) {
        emitSecurityTrace(prisma, {
          actor: {
            id: command.requestedByItUserId,
            email: issuer.email,
            firstName: issuer.firstName,
            lastName: issuer.lastName,
          },
          action: 'IT_MAINTENANCE_SYNC_EXECUTION',
          targetModule: 'SYNC',
          targetEntityType: 'REMOTE_SYNC_COMMAND',
          targetRecordId: command.id,
          reason: reasonText,
          changesAfter: {
            executedByAgentId: userId,
            deviceId,
            path: normalizedPath,
          },
          ipAddress: req.ip || req.headers['x-forwarded-for'] || req.socket?.remoteAddress,
          userAgent: req.headers['user-agent'],
        }).catch(() => {});
      }
    }

    return { allowed: true, command, deviceId, userId };
  } catch (err) {
    logger.warn('Maintenance sync verification failed closed', { error: err.message });
    return { allowed: false, reason: 'MAINTENANCE_SYNC_VERIFICATION_ERROR' };
  }
}

export default {
  resolveRequestDeviceId,
  resolveSnapshotAncestors,
  verifyAuthorizedMaintenanceSyncAccess,
};
