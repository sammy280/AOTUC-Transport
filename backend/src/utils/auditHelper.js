import crypto from 'crypto';
import prisma from './prisma.js';
import logger from './logger.js';

const SENSITIVE_KEYS = new Set([
  'password',
  'passwordhash',
  'newpassword',
  'oldpassword',
  'currentpassword',
  'token',
  'accesstoken',
  'refreshtoken',
  'rawrefreshtoken',
  'secret',
  'privatekey',
  'jwtsecret',
  'base64data',
  'filebuffer',
  'buffer',
  'otp',
]);

/**
 * Recursively strips sensitive credentials, secrets, tokens, and raw base64 payloads
 * so no confidential data is ever persisted in AuditLog.
 */
export function sanitizeAuditData(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (depth > 6) return '[TRUNCATED]';
  if (typeof value === 'string') {
    if (value.length > 1500) {
      return `${value.slice(0, 200)}...[REDACTED_OR_LONG_${value.length}_CHARS]`;
    }
    return value;
  }
  if (typeof value !== 'object') return value;
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) return `[BUFFER_${value.length}_BYTES]`;
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => sanitizeAuditData(item, depth + 1));
  }

  const out = {};
  for (const [k, v] of Object.entries(value)) {
    const lowerKey = k.toLowerCase();
    if (SENSITIVE_KEYS.has(lowerKey) || lowerKey.includes('password') || lowerKey.includes('secret')) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = sanitizeAuditData(v, depth + 1);
    }
  }
  return out;
}

export function computeAuditIntegrityHash(entry) {
  const canonical = JSON.stringify({
    actorId: entry.actorId || null,
    actorRole: entry.actorRole || null,
    action: entry.action,
    targetModule: entry.targetModule,
    targetEntityType: entry.targetEntityType || null,
    targetRecordId: entry.targetRecordId || null,
    outcome: entry.outcome || 'SUCCESS',
    timestamp: entry.timestamp,
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

/**
 * Records an immutable append-only audit event across all AOTUC modules.
 * Safe against DB failures or synthetic fallback users without breaking business flows.
 */
export async function recordAuditEvent({
  db = prisma,
  actorId = null,
  actorRole = null,
  action,
  targetModule,
  targetEntityType = null,
  targetRecordId = null,
  communeId = null,
  communeName = null,
  previousValues = null,
  newValues = null,
  reason = null,
  outcome = 'SUCCESS',
  ipAddress = null,
  userAgent = null,
}) {
  try {
    const client = db && db.auditLog ? db : prisma;
    let resolvedActorId = null;
    let resolvedActorRole = actorRole ? String(actorRole) : null;

    if (actorId && prisma.user) {
      const user = await prisma.user.findUnique({
        where: { id: String(actorId) },
        select: {
          id: true,
          communeId: true,
          commune: { select: { name: true } },
          roles: { include: { role: { select: { name: true } } } },
        },
      });
      if (user) {
        resolvedActorId = user.id;
        if (!resolvedActorRole && Array.isArray(user.roles) && user.roles.length > 0) {
          resolvedActorRole = user.roles.map((r) => r.role?.name).filter(Boolean).join(',');
        }
        if (!communeId && user.communeId) {
          communeId = user.communeId;
          communeName = communeName || user.commune?.name || null;
        }
      }
    }

    if (communeId && !communeName && prisma.commune) {
      const commune = await prisma.commune.findUnique({
        where: { id: String(communeId) },
        select: { name: true },
      });
      if (commune) communeName = commune.name;
    }

    const sanitizedPrev = previousValues ? sanitizeAuditData(previousValues) : null;
    let sanitizedNew = newValues ? sanitizeAuditData(newValues) : null;
    if (actorId && !resolvedActorId) {
      sanitizedNew = {
        ...(sanitizedNew && typeof sanitizedNew === 'object' ? sanitizedNew : {}),
        operatorIdentifier: String(actorId),
      };
    }

    const timestamp = new Date();
    const integrityHash = computeAuditIntegrityHash({
      actorId: resolvedActorId,
      actorRole: resolvedActorRole,
      action,
      targetModule,
      targetEntityType,
      targetRecordId: targetRecordId ? String(targetRecordId) : null,
      outcome,
      timestamp: timestamp.toISOString(),
    });

    return await client.auditLog.create({
      data: {
        ...(resolvedActorId ? { actor: { connect: { id: resolvedActorId } } } : {}),
        actorRole: resolvedActorRole,
        action,
        targetModule,
        targetEntityType,
        targetRecordId: targetRecordId ? String(targetRecordId) : null,
        communeId: communeId ? String(communeId) : null,
        communeName: communeName || null,
        previousValues: sanitizedPrev,
        newValues: sanitizedNew,
        ipAddress: ipAddress ? String(ipAddress) : null,
        userAgent: userAgent ? String(userAgent).slice(0, 500) : null,
        reason: reason ? String(reason) : null,
        outcome: outcome || 'SUCCESS',
        integrityHash,
        timestamp,
      },
    });
  } catch (err) {
    logger.error('Failed to persist global audit log event:', {
      action,
      targetModule,
      error: err.message,
    });
    return null;
  }
}

export default {
  sanitizeAuditData,
  computeAuditIntegrityHash,
  recordAuditEvent,
};
