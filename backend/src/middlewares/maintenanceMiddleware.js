import jwt from 'jsonwebtoken';
import config from '../config/index.js';
import prisma from '../utils/prisma.js';
import { RevocationRegistry } from './authMiddleware.js';
import MaintenanceService from '../modules/it/maintenance.service.js';
import { recordAuditEvent } from '../utils/auditHelper.js';
import { verifyAuthorizedMaintenanceSyncAccess } from '../modules/sync/syncMaintenanceGate.js';

const MAINTENANCE_EXEMPT_EXACT = new Set([
  '/api/v1/health',
  '/health',
  '/api/v1/system/maintenance-status',
  '/api/v1/auth/login',
  '/api/v1/auth/refresh',
  '/api/v1/auth/logout',
]);

const MAINTENANCE_EXEMPT_PREFIXES = ['/api/v1/it/maintenance', '/api/it/maintenance'];

function buildMaintenanceResponseBody(state) {
  const maintenance = {
    isEnabled: true,
    status: 'MAINTENANCE',
    message:
      state.message ||
      'La plateforme AOTUC est temporairement indisponible pour une intervention technique.',
    reason: state.reason || null,
    startedAt: state.startedAt || null,
    expiresAt: state.expiresAt || null,
  };

  return {
    success: false,
    code: 'MAINTENANCE_MODE',
    message: maintenance.message,
    maintenance,
    details: { maintenance },
  };
}

/**
 * Checks whether an incoming Bearer token resolves to an active, non-archived IT user in DB.
 */
async function resolveActiveITUser(req) {
  const authHeader = req.headers['authorization'];
  if (!authHeader) return { allowed: false, actorId: null, actorRole: null };

  const parts = authHeader.split(' ');
  if (parts.length !== 2 || parts[0] !== 'Bearer') {
    return { allowed: false, actorId: null, actorRole: null };
  }

  let decoded;
  try {
    decoded = jwt.verify(parts[1], config.JWT_ACCESS_SECRET);
  } catch {
    return { allowed: false, actorId: null, actorRole: null };
  }

  if (decoded.isActive === false || RevocationRegistry.isDeactivated(decoded.sub)) {
    return {
      allowed: false,
      actorId: decoded.sub || null,
      actorRole: Array.isArray(decoded.roles) ? decoded.roles.join(',') : null,
    };
  }

  try {
    const dbUser = await prisma.user.findUnique({
      where: { id: decoded.sub },
      select: {
        id: true,
        isActive: true,
        isArchived: true,
        accountStatus: true,
        roles: { include: { role: { select: { name: true } } } },
      },
    });

    if (!dbUser || !dbUser.isActive || dbUser.isArchived || dbUser.accountStatus === 'INACTIVE' || dbUser.accountStatus === 'SUSPENDED') {
      return {
        allowed: false,
        actorId: decoded.sub || null,
        actorRole: Array.isArray(decoded.roles) ? decoded.roles.join(',') : null,
      };
    }

    const dbRoles = (dbUser.roles || []).map((r) => r.role?.name).filter(Boolean);
    const effectiveRoles = dbRoles.length > 0 ? dbRoles : decoded.roles || [];

    return {
      allowed: effectiveRoles.includes('IT'),
      actorId: dbUser.id,
      actorRole: effectiveRoles.join(','),
    };
  } catch {
    return {
      allowed: false,
      actorId: decoded.sub || null,
      actorRole: Array.isArray(decoded.roles) ? decoded.roles.join(',') : null,
    };
  }
}

/**
 * Global backend maintenance gate.
 * Blocks ALL non-IT requests across protected & operational endpoints with HTTP 503 MAINTENANCE_MODE.
 */
export async function enforceGlobalMaintenance(req, res, next) {
  const normalizedPath = (req.originalUrl || req.path || '').split('?')[0].replace(/\/+$/, '') || '/';

  if (
    MAINTENANCE_EXEMPT_EXACT.has(normalizedPath) ||
    MAINTENANCE_EXEMPT_PREFIXES.some((prefix) => normalizedPath === prefix || normalizedPath.startsWith(`${prefix}/`))
  ) {
    return next();
  }

  const state = await MaintenanceService.getState();
  if (!state.isEnabled) {
    return next();
  }

  const check = await resolveActiveITUser(req);
  if (check.allowed) {
    return next();
  }

  // Strictly controlled Maintenance exception for verified IT-authorized remote sync only
  const syncException = await verifyAuthorizedMaintenanceSyncAccess({
    req,
    revocationRegistry: RevocationRegistry,
    recordAuditOnSuccess: true,
  });
  if (syncException.allowed) {
    return next();
  }

  // Non-blocking audit trail for blocked non-IT access attempts during maintenance
  if (check.actorId) {
    recordAuditEvent({
      actorId: check.actorId,
      actorRole: check.actorRole,
      action: 'MAINTENANCE_ACCESS_BLOCKED',
      targetModule: 'SECURITY',
      targetEntityType: 'SYSTEM',
      targetRecordId: 'GLOBAL',
      reason: `Accès bloqué pendant le mode Maintenance sur ${req.method} ${normalizedPath}${syncException.reason ? ` (${syncException.reason})` : ''}`,
      outcome: 'DENIED',
      ipAddress: req.ip || req.headers['x-forwarded-for'] || req.socket?.remoteAddress,
      userAgent: req.headers['user-agent'],
    }).catch(() => {});
  }

  return res.status(503).json(buildMaintenanceResponseBody(state));
}

export { buildMaintenanceResponseBody };
export default {
  enforceGlobalMaintenance,
  buildMaintenanceResponseBody,
};
