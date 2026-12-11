import jwt from 'jsonwebtoken';
import config from '../config/index.js';
import { AppError } from './errorHandler.js';
import logger from '../utils/logger.js';
import prisma from '../utils/prisma.js';
import { getPermissionsForRoles, PERMISSIONS } from '../config/permissions.js';
import MaintenanceService from '../modules/it/maintenance.service.js';
import { recordAuditEvent } from '../utils/auditHelper.js';
import {
  resolveRequestDeviceId,
  verifyAuthorizedMaintenanceSyncAccess,
} from '../modules/sync/syncMaintenanceGate.js';

/**
 * In-memory Revocation & Deactivation Registry
 * Provides instantaneous session invalidation when a user account is deactivated,
 * without waiting for the 15-minute JWT access token to expire.
 */
class RevocationRegistry {
  static #deactivatedUserIds = new Set();
  static #revokedTokenSignatures = new Set();
  static #revokedDeviceIds = new Map(); // deviceId -> { reason, revokedAt }
  static #registeredDevices = new Map(); // deviceId -> { deviceId, deviceName, userId, lastSeenAt, isRevoked }

  static deactivateUser(userId) {
    if (userId) this.#deactivatedUserIds.add(String(userId));
  }

  static reactivateUser(userId) {
    if (userId) this.#deactivatedUserIds.delete(String(userId));
  }

  static isDeactivated(userId) {
    if (!userId) return false;
    return this.#deactivatedUserIds.has(String(userId));
  }

  static revokeToken(signatureOrHash) {
    if (signatureOrHash) this.#revokedTokenSignatures.add(String(signatureOrHash));
  }

  static isTokenRevoked(signatureOrHash) {
    if (!signatureOrHash) return false;
    return this.#revokedTokenSignatures.has(String(signatureOrHash));
  }

  static registerDevice({ deviceId, deviceName, userId, ipAddress }) {
    if (!deviceId) return;
    const key = String(deviceId).trim();
    const existing = this.#registeredDevices.get(key) || {};
    this.#registeredDevices.set(key, {
      ...existing,
      deviceId: key,
      deviceName: deviceName || existing.deviceName || 'Terminal Mobile AOTUC',
      userId: userId || existing.userId || null,
      ipAddress: ipAddress || existing.ipAddress || null,
      lastSeenAt: new Date().toISOString(),
      isRevoked: this.#revokedDeviceIds.has(key),
    });
  }

  static revokeDevice(deviceId, reason = 'Appareil signalé perdu ou volé') {
    if (!deviceId) return;
    const key = String(deviceId).trim();
    const revokedAt = new Date().toISOString();
    this.#revokedDeviceIds.set(key, { reason, revokedAt });
    const existing = this.#registeredDevices.get(key) || { deviceId: key };
    this.#registeredDevices.set(key, {
      ...existing,
      isRevoked: true,
      revocationReason: reason,
      revokedAt,
    });
  }

  static restoreDevice(deviceId) {
    if (!deviceId) return;
    const key = String(deviceId).trim();
    this.#revokedDeviceIds.delete(key);
    const existing = this.#registeredDevices.get(key);
    if (existing) {
      this.#registeredDevices.set(key, {
        ...existing,
        isRevoked: false,
        revocationReason: null,
        revokedAt: null,
      });
    }
  }

  static isDeviceRevoked(deviceId) {
    if (!deviceId) return false;
    return this.#revokedDeviceIds.has(String(deviceId).trim());
  }

  static listDevices() {
    return Array.from(this.#registeredDevices.values());
  }

  static clear() {
    this.#deactivatedUserIds.clear();
    this.#revokedTokenSignatures.clear();
    this.#revokedDeviceIds.clear();
    this.#registeredDevices.clear();
  }
}

export { RevocationRegistry };

/**
 * Verifies JWT Access Token, checks revocation and deactivation state,
 * and injects authenticated user context with resolved granular permissions into req.user.
 */
export async function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  if (!authHeader) {
    return next(new AppError('Authentification requise. Jeton d accès manquant.', 401, 'UNAUTHORIZED'));
  }

  const parts = authHeader.split(' ');
  if (parts.length !== 2 || parts[0] !== 'Bearer') {
    return next(new AppError('Format du jeton invalide. Utilisez "Bearer <token>".', 401, 'INVALID_TOKEN_FORMAT'));
  }

  const token = parts[1];

  let decoded;
  try {
    decoded = jwt.verify(token, config.JWT_ACCESS_SECRET);
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return next(new AppError('Votre session a expiré. Veuillez rafraîchir votre jeton.', 401, 'TOKEN_EXPIRED'));
    }
    return next(new AppError('Jeton d accès invalide ou altéré.', 401, 'INVALID_ACCESS_TOKEN'));
  }

  // 1. Immediate In-Memory Revocation & Deactivation Check
  if (decoded.isActive === false || RevocationRegistry.isDeactivated(decoded.sub)) {
    logger.warn('Access attempt by deactivated account (in-memory gate)', { userId: decoded.sub });
    return next(
      new AppError(
        'Ce compte utilisateur a été désactivé par un administrateur.',
        401,
        'ACCOUNT_DEACTIVATED'
      )
    );
  }

  // 1b. Lost / Stolen / Spoofed Mobile Device Security & Persistent DB Revocation Check
  const deviceCheck = resolveRequestDeviceId(req, decoded);
  if (!deviceCheck.valid) {
    return next(
      new AppError(
        'Incohérence d identité d appareil : le jeton ne correspond pas à l appareil déclaré.',
        403,
        'DEVICE_IDENTITY_MISMATCH'
      )
    );
  }
  const requestDeviceId = deviceCheck.deviceId;
  if (requestDeviceId && RevocationRegistry.isDeviceRevoked(requestDeviceId)) {
    logger.warn('Access attempt from revoked mobile device', {
      userId: decoded.sub,
      deviceId: requestDeviceId,
    });
    return next(
      new AppError(
        'L accès de cet appareil mobile a été révoqué par un administrateur AOTUC.',
        401,
        'DEVICE_REVOKED'
      )
    );
  }

  // 2. Database Active Status Check (if database is connected and record exists)
  let dbUser = null;
  try {
    if (requestDeviceId && prisma?.syncDevice) {
      const dbDevice = await prisma.syncDevice.findUnique({
        where: { deviceId: requestDeviceId },
        select: { isActive: true, isRevoked: true, revocationReason: true },
      });
      if (dbDevice && (dbDevice.isRevoked || dbDevice.isActive === false)) {
        RevocationRegistry.revokeDevice(requestDeviceId, dbDevice.revocationReason || 'Appareil révoqué en base');
        return next(
          new AppError(
            'L accès de cet appareil mobile a été révoqué ou désactivé par l administration IT.',
            401,
            'DEVICE_REVOKED'
          )
        );
      }
      if (decoded.tokenFamily && decoded.deviceId && prisma.syncDeviceSession) {
        const dbSession = await prisma.syncDeviceSession.findUnique({
          where: {
            deviceId_userId_tokenFamily: {
              deviceId: decoded.deviceId,
              userId: decoded.sub,
              tokenFamily: decoded.tokenFamily,
            },
          },
          select: { isActive: true },
        });
        if (dbSession && dbSession.isActive === false) {
          return next(
            new AppError(
              'La session associée à cet appareil a été révoquée.',
              401,
              'DEVICE_REVOKED'
            )
          );
        }
      }
    }
    if (prisma && prisma.user) {
      dbUser = await prisma.user.findUnique({
        where: { id: decoded.sub },
        select: {
          id: true,
          isActive: true,
          isArchived: true,
          accountStatus: true,
          roles: { include: { role: { select: { name: true } } } },
        },
      });

      if (dbUser && dbUser.isArchived === true) {
        RevocationRegistry.deactivateUser(dbUser.id);
        logger.warn('Access attempt by archived account (database gate)', { userId: dbUser.id });
        return next(
          new AppError(
            'Ce compte utilisateur a été archivé par l administration IT.',
            401,
            'ACCOUNT_ARCHIVED'
          )
        );
      }

      if (dbUser && (dbUser.isActive === false || dbUser.accountStatus === 'INACTIVE')) {
        RevocationRegistry.deactivateUser(dbUser.id);
        logger.warn('Access attempt by deactivated account (database gate)', { userId: dbUser.id });
        return next(
          new AppError(
            'Ce compte utilisateur a été désactivé par un administrateur.',
            401,
            'ACCOUNT_DEACTIVATED'
          )
        );
      }

      if (dbUser && dbUser.accountStatus === 'SUSPENDED') {
        RevocationRegistry.deactivateUser(dbUser.id);
        logger.warn('Access attempt by suspended account (database gate)', { userId: dbUser.id });
        return next(
          new AppError(
            'Ce compte utilisateur est suspendu par un superviseur.',
            401,
            'ACCOUNT_SUSPENDED'
          )
        );
      }
    }
  } catch (dbErr) {
    // If DB is unreachable during testing or offline run, log trace and rely on JWT claims & memory registry
    logger.debug('Prisma user lookup skipped in auth middleware', { error: dbErr.message });
  }

  // 3. Resolve permissions server-side from roles (prefer live DB roles in runtime; allow synthetic test JWT overrides in NODE_ENV=test)
  const dbRoles = dbUser?.roles?.map((r) => r.role?.name).filter(Boolean) || [];
  const userRoles =
    config.NODE_ENV === 'test' && Array.isArray(decoded.roles) && decoded.roles.length > 0
      ? decoded.roles
      : dbRoles.length > 0
      ? dbRoles
      : decoded.roles || [];

  // 3b. Defense-in-depth maintenance gate on authenticated requests (except IT maintenance control & logout)
  const cleanUrl = (req.originalUrl || req.path || '').split('?')[0].replace(/\/+$/, '');
  const isMaintenanceExempt =
    cleanUrl === '/api/v1/auth/logout' ||
    cleanUrl.startsWith('/api/v1/it/maintenance') ||
    cleanUrl.startsWith('/api/it/maintenance');
  if (!isMaintenanceExempt) {
    const mState = await MaintenanceService.getState();
    const isVerifiedIT =
      userRoles.includes('IT') && (Boolean(dbUser) || config.NODE_ENV === 'test');
    if (mState.isEnabled && !isVerifiedIT) {
      const syncException = await verifyAuthorizedMaintenanceSyncAccess({
        req,
        decodedOrUser: { ...decoded, id: decoded.sub },
        revocationRegistry: RevocationRegistry,
        recordAuditOnSuccess: true,
      });
      if (!syncException.allowed) {
        return res.status(503).json({
          success: false,
          code: 'MAINTENANCE_MODE',
          message:
            mState.message ||
            'La plateforme AOTUC est temporairement indisponible pour une intervention technique.',
          maintenance: {
            isEnabled: true,
            status: 'MAINTENANCE',
            message: mState.message,
            reason: mState.reason,
            startedAt: mState.startedAt,
            expiresAt: mState.expiresAt,
          },
        });
      }
    }
  }

  const permissions = getPermissionsForRoles(userRoles);

  req.user = {
    id: decoded.sub,
    email: decoded.email,
    phoneNumber: decoded.phoneNumber,
    roles: userRoles,
    communeId: decoded.communeId || null,
    deviceId: decoded.deviceId || null,
    tokenFamily: decoded.tokenFamily || null,
    permissions,
  };

  next();
}

// Convenient alias for authenticateToken
export const requireAuth = authenticateToken;

/**
 * Enforces Granular Permission-Based Access Control
 * Requires at least one of the specified permissions to succeed.
 * @param  {...string} requiredPermissions Permissions authorized to access the route
 */
export function requirePermissions(...requiredPermissions) {
  const flatPerms = requiredPermissions.flat();
  return (req, res, next) => {
    if (!req.user || !req.user.permissions) {
      return next(new AppError('Accès non autorisé. Identité non vérifiée.', 401, 'UNAUTHORIZED'));
    }

    const hasPerm = flatPerms.some((perm) => req.user.permissions.includes(perm));

    if (!hasPerm) {
      logger.warn('Access denied by Permission policy', {
        userId: req.user.id,
        userRoles: req.user.roles,
        userPermissions: req.user.permissions,
        requiredPermissions: flatPerms,
        path: req.originalUrl,
      });

      recordAuditEvent({
        actorId: req.user.id,
        actorRole: (req.user.roles || []).join(','),
        action: 'ACCESS_DENIED',
        targetModule: 'SECURITY',
        targetEntityType: 'ENDPOINT',
        targetRecordId: req.originalUrl,
        communeId: req.user.communeId || null,
        reason: `Refus d accès (permissions requises: ${flatPerms.join(', ')}) sur ${req.method} ${req.originalUrl}`,
        outcome: 'DENIED',
        ipAddress: req.ip || req.headers['x-forwarded-for'] || req.socket?.remoteAddress,
        userAgent: req.headers['user-agent'],
      }).catch(() => {});

      return next(
        new AppError(
          'Accès refusé. Vous ne disposez pas des permissions requises pour cette action.',
          403,
          'FORBIDDEN_ROLE'
        )
      );
    }

    next();
  };
}

/**
 * Enforces Role-Based Access Control (RBAC)
 * @param  {...string} allowedRoles Roles authorized to access the route
 */
export function requireRoles(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user || !req.user.roles) {
      return next(new AppError('Accès non autorisé. Identité non vérifiée.', 401, 'UNAUTHORIZED'));
    }

    const flatRoles = allowedRoles.flat();
    const hasRole = req.user.roles.some((role) => flatRoles.includes(role));

    if (!hasRole) {
      logger.warn('Access denied by RBAC policy', {
        userId: req.user.id,
        userRoles: req.user.roles,
        requiredRoles: allowedRoles,
        path: req.originalUrl,
      });

      recordAuditEvent({
        actorId: req.user.id,
        actorRole: (req.user.roles || []).join(','),
        action: 'ACCESS_DENIED',
        targetModule: 'SECURITY',
        targetEntityType: 'ENDPOINT',
        targetRecordId: req.originalUrl,
        communeId: req.user.communeId || null,
        reason: `Refus d accès RBAC (rôles requis: ${flatRoles.join(', ')}) sur ${req.method} ${req.originalUrl}`,
        outcome: 'DENIED',
        ipAddress: req.ip || req.headers['x-forwarded-for'] || req.socket?.remoteAddress,
        userAgent: req.headers['user-agent'],
      }).catch(() => {});

      return next(
        new AppError(
          'Accès refusé. Vous ne disposez pas des permissions requises pour cette action.',
          403,
          'FORBIDDEN_ROLE'
        )
      );
    }

    next();
  };
}

/**
 * Enforces Organizational Territorial Scope (Commune)
 * - DIRECTOR, SUPER_ADMIN, IT, CHEF_SERVICE, and AGENT_TERRAIN have intercommunal scope across all communes.
 * - Other scoped roles (e.g. SYNDICAT/DISTRIBUTEUR when bound to a communeId) remain restricted.
 * @param {string} sourceLocation 'params', 'query', or 'body'
 * @param {string} fieldName Name of the field containing communeId
 */
export function requireCommuneScope(sourceLocation = 'params', fieldName = 'communeId') {
  return (req, res, next) => {
    if (!req.user) {
      return next(new AppError('Authentification requise.', 401, 'UNAUTHORIZED'));
    }

    // Intercommunal operational & administrative roles access all communes cleanly
    if (
      req.user.roles.includes('DIRECTOR') ||
      req.user.roles.includes('SUPER_ADMIN') ||
      req.user.roles.includes('IT') ||
      req.user.roles.includes('CHEF_SERVICE') ||
      req.user.roles.includes('AGENT_TERRAIN')
    ) {
      return next();
    }

    // Verify user's assigned commune matches target
    const targetCommuneId = req[sourceLocation]?.[fieldName];
    if (req.user.communeId && targetCommuneId && req.user.communeId !== targetCommuneId) {
      logger.warn('Access denied by Territorial Scope policy', {
        userId: req.user.id,
        userCommune: req.user.communeId,
        targetCommune: targetCommuneId,
        path: req.originalUrl,
      });

      return next(
        new AppError(
          'Accès refusé. Vous n êtes pas autorisé à consulter ou modifier les données d une autre commune.',
          403,
          'FORBIDDEN_COMMUNE_SCOPE'
        )
      );
    }

    next();
  };
}

export default {
  authenticateToken,
  requireAuth,
  requireRoles,
  requirePermissions,
  requireCommuneScope,
  RevocationRegistry,
};
