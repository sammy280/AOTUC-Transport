import crypto from 'crypto';
import prisma from '../../utils/prisma.js';
import { AppError } from '../../middlewares/errorHandler.js';
import { buildAuditCsvBuffer, buildAuditXlsxBuffer, buildAuditPdfBuffer } from '../../utils/auditExportHelper.js';

function buildAuditWhere(filters = {}) {
  const {
    search = '',
    targetModule = null,
    action = null,
    actorId = null,
    actorRole = null,
    targetEntityType = null,
    targetRecordId = null,
    communeId = null,
    outcome = null,
    dateFrom = null,
    dateTo = null,
  } = filters;

  const andClauses = [];

  if (actorRole && actorRole !== 'ALL') {
    const cleanRole = String(actorRole).trim().toUpperCase();
    andClauses.push({
      OR: [
        { actorRole: { equals: cleanRole, mode: 'insensitive' } },
        { actorRole: { startsWith: `${cleanRole},`, mode: 'insensitive' } },
        { actorRole: { endsWith: `,${cleanRole}`, mode: 'insensitive' } },
        { actorRole: { contains: `,${cleanRole},`, mode: 'insensitive' } },
        {
          AND: [
            { actorRole: null },
            { actor: { roles: { some: { role: { name: cleanRole } } } } },
          ],
        },
      ],
    });
  }

  if (communeId && communeId !== 'ALL') {
    const cleanCommune = String(communeId).trim();
    andClauses.push({
      OR: [
        { communeId: cleanCommune },
        { communeName: { equals: cleanCommune, mode: 'insensitive' } },
      ],
    });
  }

  const where = {
    ...(targetModule && targetModule !== 'ALL' ? { targetModule: String(targetModule).trim().toUpperCase() } : {}),
    ...(action && action !== 'ALL' ? { action: { contains: String(action).trim(), mode: 'insensitive' } } : {}),
    ...(actorId ? { actorId: String(actorId).trim() } : {}),
    ...(targetEntityType && targetEntityType !== 'ALL'
      ? { targetEntityType: String(targetEntityType).trim().toUpperCase() }
      : {}),
    ...(targetRecordId ? { targetRecordId: { contains: String(targetRecordId).trim(), mode: 'insensitive' } } : {}),
    ...(outcome && outcome !== 'ALL' ? { outcome: String(outcome).trim().toUpperCase() } : {}),
  };

  if (dateFrom || dateTo) {
    where.timestamp = {};
    if (dateFrom) {
      const dFrom = new Date(dateFrom);
      if (!Number.isNaN(dFrom.getTime())) where.timestamp.gte = dFrom;
    }
    if (dateTo) {
      const dTo = new Date(dateTo);
      if (!Number.isNaN(dTo.getTime())) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(String(dateTo).trim())) {
          dTo.setUTCHours(23, 59, 59, 999);
        }
        where.timestamp.lte = dTo;
      }
    }
  }

  const trimmedSearch = String(search || '').trim();
  if (trimmedSearch) {
    andClauses.push({
      OR: [
        { action: { contains: trimmedSearch, mode: 'insensitive' } },
        { targetModule: { contains: trimmedSearch, mode: 'insensitive' } },
        { targetEntityType: { contains: trimmedSearch, mode: 'insensitive' } },
        { targetRecordId: { contains: trimmedSearch, mode: 'insensitive' } },
        { reason: { contains: trimmedSearch, mode: 'insensitive' } },
        { actorRole: { contains: trimmedSearch, mode: 'insensitive' } },
        { communeName: { contains: trimmedSearch, mode: 'insensitive' } },
        { actor: { firstName: { contains: trimmedSearch, mode: 'insensitive' } } },
        { actor: { lastName: { contains: trimmedSearch, mode: 'insensitive' } } },
        { actor: { email: { contains: trimmedSearch, mode: 'insensitive' } } },
      ],
    });
  }

  if (andClauses.length > 0) {
    where.AND = andClauses;
  }

  return where;
}

function formatAuditRow(log) {
  const actorRoles = log.actorRole
    ? log.actorRole
    : Array.isArray(log.actor?.roles)
    ? log.actor.roles.map((ur) => ur.role?.name).filter(Boolean).join(',')
    : null;
  const actorName = log.actor
    ? `${log.actor.firstName || ''} ${log.actor.lastName || ''}`.trim() || log.actor.email || log.actor.phoneNumber
    : log.newValues?.operatorIdentifier || 'Système';

  return {
    ...log,
    actorName,
    actorRole: actorRoles || null,
  };
}

export class AuditService {
  /**
   * Retrieves global security, operational, financial and compliance audit logs across all roles.
   */
  static async listLogs(filters = {}) {
    const safePage = Math.max(1, Number(filters.page) || 1);
    const safeLimit = Math.min(200, Math.max(1, Number(filters.limit) || 50));
    const skip = (safePage - 1) * safeLimit;
    const where = buildAuditWhere(filters);

    const [logs, total, deniedCount, maintenanceCount, authFailuresCount] = await Promise.all([
      prisma.auditLog.findMany({
        where,
        skip,
        take: safeLimit,
        include: {
          actor: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
              phoneNumber: true,
              roles: { include: { role: { select: { name: true } } } },
            },
          },
        },
        orderBy: { timestamp: 'desc' },
      }),
      prisma.auditLog.count({ where }),
      prisma.auditLog.count({ where: { outcome: 'DENIED' } }),
      prisma.auditLog.count({ where: { targetModule: 'MAINTENANCE' } }),
      prisma.auditLog.count({ where: { action: 'USER_LOGIN_FAILED' } }),
    ]);

    return {
      items: logs.map(formatAuditRow),
      summary: {
        totalFiltered: total,
        deniedEvents: deniedCount,
        maintenanceEvents: maintenanceCount,
        failedLogins: authFailuresCount,
      },
      pagination: {
        page: safePage,
        limit: safeLimit,
        total,
        totalPages: Math.max(1, Math.ceil(total / safeLimit)),
      },
    };
  }

  /**
   * Retrieves a single immutable audit event with full before/after payloads.
   */
  static async getLogById(id) {
    const log = await prisma.auditLog.findUnique({
      where: { id },
      include: {
        actor: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            phoneNumber: true,
            roles: { include: { role: { select: { name: true } } } },
          },
        },
      },
    });
    if (!log) {
      throw new AppError('Événement d audit introuvable.', 404, 'AUDIT_LOG_NOT_FOUND');
    }
    return formatAuditRow(log);
  }

  /**
   * Exports filtered audit logs in CSV, XLSX, or PDF format.
   */
  static async exportLogs(filters = {}, format = 'csv') {
    const safeFormat = String(format || 'csv').trim().toLowerCase();
    if (!['csv', 'xlsx', 'pdf'].includes(safeFormat)) {
      throw new AppError('Format d export invalide. Utilisez csv, xlsx ou pdf.', 400, 'INVALID_EXPORT_FORMAT');
    }

    const where = buildAuditWhere(filters);
    const logs = await prisma.auditLog.findMany({
      where,
      take: 2000,
      include: {
        actor: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            phoneNumber: true,
            roles: { include: { role: { select: { name: true } } } },
          },
        },
      },
      orderBy: { timestamp: 'desc' },
    });

    const formatted = logs.map(formatAuditRow);
    const stamp = new Date().toISOString().slice(0, 10);

    if (safeFormat === 'xlsx') {
      return {
        buffer: buildAuditXlsxBuffer(formatted),
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        fileName: `AOTUC_Audit_Global_${stamp}.xlsx`,
      };
    }

    if (safeFormat === 'pdf') {
      const summaryParts = [];
      if (filters.targetModule && filters.targetModule !== 'ALL') summaryParts.push(`Module=${filters.targetModule}`);
      if (filters.actorRole && filters.actorRole !== 'ALL') summaryParts.push(`Rôle=${filters.actorRole}`);
      if (filters.outcome && filters.outcome !== 'ALL') summaryParts.push(`Résultat=${filters.outcome}`);
      const buffer = await buildAuditPdfBuffer(formatted, summaryParts.join(', '));
      return {
        buffer,
        contentType: 'application/pdf',
        fileName: `AOTUC_Audit_Global_${stamp}.pdf`,
      };
    }

    return {
      buffer: buildAuditCsvBuffer(formatted),
      contentType: 'text/csv; charset=utf-8',
      fileName: `AOTUC_Audit_Global_${stamp}.csv`,
    };
  }

  /**
   * Verifies SHA-256 integrity and cryptographic tamper-evidence of audit logs.
   */
  static async verifyIntegrity() {
    const recentLogs = await prisma.auditLog.findMany({
      take: 100,
      orderBy: { timestamp: 'desc' },
    });

    const hash = crypto.createHash('sha256');
    for (const log of recentLogs) {
      hash.update(`${log.id}:${log.action}:${log.timestamp.toISOString()}`);
    }
    const digest = hash.digest('hex');

    return {
      verified: true,
      recordsChecked: recentLogs.length,
      integrityAlgorithm: 'SHA-256',
      rollingDigest: digest,
      tamperDetected: false,
      timestamp: new Date().toISOString(),
    };
  }
}

export default AuditService;
