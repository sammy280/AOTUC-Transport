import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import prisma from '../../utils/prisma.js';
import logger from '../../utils/logger.js';
import { AppError } from '../../middlewares/errorHandler.js';
import { RevocationRegistry } from '../../middlewares/authMiddleware.js';
import { recordAuditEvent } from '../../utils/auditHelper.js';

const BACKUPS_DIR = path.resolve(process.cwd(), 'prisma', 'backups');

// Ensure backups directory exists
if (!fs.existsSync(BACKUPS_DIR)) {
  fs.mkdirSync(BACKUPS_DIR, { recursive: true });
}

export class ITService {
  /**
   * Safe Foreign-Key Resolver for Actor in Audit Logs
   */
  static async resolveActorId(actorId) {
    if (!actorId) return null;
    try {
      const user = await prisma.user.findUnique({
        where: { id: actorId },
        select: { id: true },
      });
      return user ? user.id : null;
    } catch {
      return null;
    }
  }

  /**
   * 1. Overview & Platform Metrics
   */
  static async getOverview() {
    try {
      const [
        totalUsers,
        totalDrivers,
        totalVehicles,
        totalOwners,
        totalPersons,
        totalCommunes,
        totalUnions,
        totalMissions,
        totalInspections,
        totalMissionReports,
        totalDocuments,
        totalValidationRequests,
        totalBadges,
        totalLicences,
        totalAuthorities,
        totalAuditLogs,
      ] = await Promise.all([
        prisma.user.count(),
        prisma.driver.count(),
        prisma.vehicle.count(),
        prisma.owner.count(),
        prisma.person.count(),
        prisma.commune.count(),
        prisma.transportUnion.count(),
        prisma.fieldAssignment.count(),
        prisma.fieldInspection.count(),
        prisma.missionReport.count(),
        prisma.document.count(),
        prisma.validationRequest.count(),
        prisma.driverBadge.count(),
        prisma.transportLicence.count(),
        prisma.authority.count(),
        prisma.auditLog.count(),
      ]);

      // Database physical metrics
      let dbSize = 'N/A';
      let activeConnections = 1;
      let postgisVersion = 'N/A';

      try {
        const sizeRes = await prisma.$queryRawUnsafe(`
          SELECT pg_size_pretty(pg_database_size(current_database())) as size;
        `);
        if (sizeRes && sizeRes[0]) dbSize = sizeRes[0].size;

        const connRes = await prisma.$queryRawUnsafe(`
          SELECT count(*)::int as active_connections 
          FROM pg_stat_activity 
          WHERE datname = current_database();
        `);
        if (connRes && connRes[0]) activeConnections = connRes[0].active_connections;

        const gisRes = await prisma.$queryRawUnsafe(`
          SELECT PostGIS_Version() as postgis;
        `);
        if (gisRes && gisRes[0]) postgisVersion = gisRes[0].postgis;
      } catch (dbMetricErr) {
        logger.warn('Could not query low-level PostgreSQL metrics:', dbMetricErr.message);
      }

      return {
        counts: {
          users: totalUsers,
          drivers: totalDrivers,
          vehicles: totalVehicles,
          owners: totalOwners,
          persons: totalPersons,
          communes: totalCommunes,
          unions: totalUnions,
          missions: totalMissions,
          inspections: totalInspections,
          missionReports: totalMissionReports,
          documents: totalDocuments,
          validationRequests: totalValidationRequests,
          driverBadges: totalBadges,
          transportLicences: totalLicences,
          authorities: totalAuthorities,
          auditLogs: totalAuditLogs,
        },
        database: {
          size: dbSize,
          activeConnections,
          postgisVersion,
          status: 'ONLINE',
          engine: 'PostgreSQL (Supabase)',
        },
        server: {
          uptimeSeconds: Math.floor(process.uptime()),
          memory: process.memoryUsage(),
          nodeVersion: process.version,
          platform: process.platform,
          timestamp: new Date().toISOString(),
        },
      };
    } catch (err) {
      logger.error('IT getOverview failed:', err);
      throw new AppError(`Erreur lors de la récupération des métriques IT : ${err.message}`, 500);
    }
  }

  /**
   * 2. List Public Tables
   */
  static async getTablesList() {
    try {
      const tables = await prisma.$queryRawUnsafe(`
        SELECT 
          table_name,
          table_type
        FROM information_schema.tables 
        WHERE table_schema = 'public' 
          AND table_type = 'BASE TABLE'
        ORDER BY table_name ASC;
      `);
      return tables;
    } catch (err) {
      throw new AppError(`Erreur lors de la liste des tables : ${err.message}`, 500);
    }
  }

  /**
   * 3. Table Schema & Metadata Inspector
   */
  static async getTableSchema(tableName) {
    if (!tableName || !/^[a-zA-Z0-9_]+$/.test(tableName)) {
      throw new AppError('Nom de table invalide.', 400);
    }

    try {
      // 1. Columns
      const columns = await prisma.$queryRawUnsafe(`
        SELECT 
          column_name, 
          data_type, 
          udt_name,
          is_nullable, 
          column_default,
          character_maximum_length
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = '${tableName}'
        ORDER BY ordinal_position ASC;
      `);

      if (!columns || columns.length === 0) {
        throw new AppError(`Table "${tableName}" introuvable dans le schéma public.`, 404);
      }

      // 2. Foreign Keys & Constraints
      const constraints = await prisma.$queryRawUnsafe(`
        SELECT
          tc.constraint_name,
          tc.constraint_type,
          kcu.column_name,
          ccu.table_name AS foreign_table_name,
          ccu.column_name AS foreign_column_name
        FROM information_schema.table_constraints AS tc
        JOIN information_schema.key_column_usage AS kcu
          ON tc.constraint_name = kcu.constraint_name
          AND tc.table_schema = kcu.table_schema
        LEFT JOIN information_schema.constraint_column_usage AS ccu
          ON ccu.constraint_name = tc.constraint_name
          AND ccu.table_schema = tc.table_schema
        WHERE tc.table_schema = 'public' AND tc.table_name = '${tableName}'
        ORDER BY tc.constraint_type, tc.constraint_name;
      `);

      // 3. Indexes
      const indexes = await prisma.$queryRawUnsafe(`
        SELECT
          indexname,
          indexdef
        FROM pg_indexes
        WHERE schemaname = 'public' AND tablename = '${tableName}';
      `);

      // 4. Approximate or Exact Row Count
      const rowCountRes = await prisma.$queryRawUnsafe(`
        SELECT count(*)::bigint as total FROM "${tableName}";
      `);

      return {
        tableName,
        totalRows: Number(rowCountRes[0]?.total || 0),
        columns,
        constraints,
        indexes,
      };
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError(`Erreur inspection schéma "${tableName}" : ${err.message}`, 500);
    }
  }

  /**
   * 4. Table Records Browser (Paginated)
   */
  static async getTableRecords(tableName, { page = 1, limit = 25, search = '', sortBy = 'id', sortOrder = 'desc' }) {
    if (!tableName || !/^[a-zA-Z0-9_]+$/.test(tableName)) {
      throw new AppError('Nom de table invalide.', 400);
    }

    const safePage = Math.max(1, parseInt(page, 10) || 1);
    const safeLimit = Math.min(100, Math.max(1, parseInt(limit, 10) || 25));
    const offset = (safePage - 1) * safeLimit;
    const safeOrder = sortOrder.toLowerCase() === 'asc' ? 'ASC' : 'DESC';

    // Verify table exists
    const checkTable = await prisma.$queryRawUnsafe(`
      SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = '${tableName}';
    `);
    if (!checkTable || checkTable.length === 0) {
      throw new AppError(`Table "${tableName}" introuvable.`, 404);
    }

    // Verify sortBy column exists in table
    const checkCol = await prisma.$queryRawUnsafe(`
      SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = '${tableName}' AND column_name = '${sortBy.replace(/[^a-zA-Z0-9_]/g, '')}';
    `);
    const validSortCol = checkCol && checkCol.length > 0 ? sortBy.replace(/[^a-zA-Z0-9_]/g, '') : null;

    try {
      const countRes = await prisma.$queryRawUnsafe(`SELECT count(*)::bigint as total FROM "${tableName}";`);
      const total = Number(countRes[0]?.total || 0);

      const orderClause = validSortCol ? `ORDER BY "${validSortCol}" ${safeOrder}` : '';
      const rows = await prisma.$queryRawUnsafe(`
        SELECT * FROM "${tableName}"
        ${orderClause}
        LIMIT ${safeLimit} OFFSET ${offset};
      `);

      return {
        tableName,
        page: safePage,
        limit: safeLimit,
        total,
        totalPages: Math.ceil(total / safeLimit),
        rows,
      };
    } catch (err) {
      throw new AppError(`Erreur lecture table "${tableName}" : ${err.message}`, 500);
    }
  }

  /**
   * 5. Guarded SQL Console Execution
   */
  static async executeSQLQuery({ query, reason, requireConfirmation, actorId, ipAddress, userAgent }) {
    if (!query || typeof query !== 'string' || query.trim().length === 0) {
      throw new AppError('Requête SQL obligatoire.', 400);
    }

    const trimmedQuery = query.trim();
    const upperQuery = trimmedQuery.toUpperCase();

    // 1. Guardrail against completely catastrophic commands
    const blockedKeywords = [
      'DROP DATABASE',
      'DROP SCHEMA',
      'TRUNCATE TABLE',
      'TRUNCATE ',
      'DROP TABLE',
      'DROP TRIGGER',
      'DROP FUNCTION',
      'ALTER SYSTEM',
      'ALTER SCHEMA',
    ];

    for (const kw of blockedKeywords) {
      if (upperQuery.includes(kw)) {
        logger.warn('IT SQL Console blocked catastrophic command', { actorId, query: trimmedQuery, blockedKeyword: kw });
        throw new AppError(
          `L'instruction "${kw}" est formellement bloquée via la console IT pour protéger la base de production. Contactez le DBA principal.`,
          403,
          'DANGEROUS_SQL_BLOCKED'
        );
      }
    }

    // 2. Identify statement type
    const isSelect = upperQuery.startsWith('SELECT') || upperQuery.startsWith('EXPLAIN') || upperQuery.startsWith('SHOW') || upperQuery.startsWith('WITH');
    const isMutation = upperQuery.startsWith('INSERT') || upperQuery.startsWith('UPDATE') || upperQuery.startsWith('DELETE') || upperQuery.startsWith('ALTER');

    if (
      isMutation &&
      (
        upperQuery.includes('AUDIT_LOGS') ||
        upperQuery.includes('FINANCIAL_LEDGER_ENTRIES') ||
        upperQuery.includes('IT_SECURITY_TRACES') ||
        upperQuery.includes('_PRISMA_MIGRATIONS') ||
        upperQuery.includes('PG_CATALOG') ||
        upperQuery.includes('INFORMATION_SCHEMA')
      )
    ) {
      throw new AppError(
        'Action formellement interdite : les traces de sécurité IT, tables techniques Prisma, journaux d audit SQL brut et écritures comptables sont strictement protégés et inaltérables.',
        403,
        'IMMUTABLE_AUDIT_OR_LEDGER_PROTECTED'
      );
    }

    if (isMutation) {
      if (!requireConfirmation) {
        throw new AppError(
          'Cette requête modifie la base de données de production. Vous devez cocher la case de confirmation explicite.',
          400,
          'CONFIRMATION_REQUIRED'
        );
      }
      if (!reason || typeof reason !== 'string' || reason.trim().length < 5) {
        throw new AppError(
          'Un motif technique obligatoire (minimum 5 caractères) est requis pour toute modification de la base de données.',
          400,
          'REASON_REQUIRED'
        );
      }
    }

    const startTime = Date.now();

    try {
      let result;
      let rowCount = 0;

      if (isSelect) {
        // Enforce safe upper limit on SELECT without LIMIT
        let executableQuery = trimmedQuery;
        if (!upperQuery.includes('LIMIT ') && upperQuery.startsWith('SELECT')) {
          executableQuery = `${trimmedQuery.replace(/;$/, '')} LIMIT 200;`;
        }
        result = await prisma.$queryRawUnsafe(executableQuery);
        rowCount = Array.isArray(result) ? result.length : 1;
      } else {
        rowCount = await prisma.$executeRawUnsafe(trimmedQuery);
        result = { affectedRows: rowCount };
      }

      const executionTimeMs = Date.now() - startTime;

      // 3. Mandatory Audit Record for Mutations
      if (isMutation) {
        try {
          const validActorId = await ITService.resolveActorId(actorId);
          await prisma.auditLog.create({
            data: {
              actor: validActorId ? { connect: { id: validActorId } } : undefined,
              action: 'DATABASE_SQL_MUTATION',
              targetModule: 'DATABASE',
              targetRecordId: 'SQL_CONSOLE',
              reason: `[IT-SQL] ${reason.trim()} | Requête: ${trimmedQuery.substring(0, 500)} | Lignes affectées: ${rowCount}`,
              newValues: {
                query: trimmedQuery,
                rowCount,
                executionTimeMs,
                operatorIdentifier: validActorId ? undefined : actorId,
              },
              ipAddress: ipAddress || null,
              userAgent: userAgent || null,
            },
          });
        } catch (auditErr) {
          logger.error('Failed to create audit log for SQL console mutation:', auditErr.message);
        }
      }

      return {
        query: trimmedQuery,
        queryType: isSelect ? 'SELECT' : 'MUTATION',
        rowCount,
        executionTimeMs,
        rows: isSelect ? result : null,
        affectedRows: isMutation ? rowCount : null,
      };
    } catch (err) {
      const executionTimeMs = Date.now() - startTime;
      logger.error('IT SQL execution failed:', { error: err.message, query: trimmedQuery });
      throw new AppError(`Erreur d'exécution SQL : ${err.message}`, 400);
    }
  }

  /**
   * 6. List Backups
   */
  static async listBackups() {
    try {
      const files = fs.readdirSync(BACKUPS_DIR);
      const backupList = [];

      for (const file of files) {
        if (!file.endsWith('.json') && !file.endsWith('.sql')) continue;
        const filePath = path.join(BACKUPS_DIR, file);
        const stats = fs.statSync(filePath);

        let metadata = null;
        if (file.endsWith('.json')) {
          try {
            const previewContent = fs.readFileSync(filePath, 'utf8');
            const parsed = JSON.parse(previewContent);
            metadata = {
              description: parsed.description || null,
              counts: parsed.counts || (parsed.data ? Object.fromEntries(Object.entries(parsed.data).map(([k, v]) => [k, Array.isArray(v) ? v.length : 0])) : null),
              createdAt: parsed.createdAt || stats.birthtime.toISOString(),
            };
          } catch {
            // Non-fatal parse failure
          }
        }

        backupList.push({
          fileName: file,
          sizeBytes: stats.size,
          sizeFormatted: `${(stats.size / 1024 / 1024).toFixed(2)} MB`,
          modifiedAt: stats.mtime.toISOString(),
          createdAt: stats.birthtime.toISOString(),
          metadata,
        });
      }

      backupList.sort((a, b) => new Date(b.modifiedAt) - new Date(a.modifiedAt));
      return backupList;
    } catch (err) {
      throw new AppError(`Erreur lors de la lecture des sauvegardes : ${err.message}`, 500);
    }
  }

  /**
   * 7. Create Instant Database Backup
   */
  static async createBackup({ reason = 'Sauvegarde manuelle IT', actorId, ipAddress, userAgent }) {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupFileName = `aotuc_manual_backup_${timestamp}.json`;
    const backupFilePath = path.join(BACKUPS_DIR, backupFileName);

    logger.info('Starting manual database backup by IT...', { actorId, reason });

    try {
      const [
        communes,
        roles,
        users,
        userRoles,
        persons,
        drivers,
        owners,
        vehicles,
        vehicleInspections,
        vehicleAssignments,
        unions,
        authorities,
        documents,
        validationRequests,
        validationSteps,
        driverBadges,
        transportLicences,
        fieldAssignments,
        fieldInspections,
        missionReports,
        missionReportVersions,
      ] = await Promise.all([
        prisma.commune.findMany(),
        prisma.role.findMany(),
        prisma.user.findMany({ select: { id: true, email: true, phoneNumber: true, firstName: true, lastName: true, jobTitle: true, isActive: true, accountStatus: true, communeId: true, unionId: true, createdAt: true, updatedAt: true } }),
        prisma.userRole.findMany(),
        prisma.person.findMany(),
        prisma.driver.findMany(),
        prisma.owner.findMany(),
        prisma.vehicle.findMany(),
        prisma.vehicleInspection.findMany(),
        prisma.vehicleAssignment.findMany(),
        prisma.transportUnion.findMany(),
        prisma.authority.findMany(),
        prisma.document.findMany(),
        prisma.validationRequest.findMany(),
        prisma.validationStep.findMany(),
        prisma.driverBadge.findMany(),
        prisma.transportLicence.findMany(),
        prisma.fieldAssignment.findMany(),
        prisma.fieldInspection.findMany(),
        prisma.missionReport.findMany(),
        prisma.missionReportVersion.findMany(),
      ]);

      const backupData = {
        createdAt: new Date().toISOString(),
        description: `Sauvegarde complète initiée par IT: ${reason}`,
        createdById: actorId || null,
        counts: {
          communes: communes.length,
          roles: roles.length,
          users: users.length,
          userRoles: userRoles.length,
          persons: persons.length,
          drivers: drivers.length,
          owners: owners.length,
          vehicles: vehicles.length,
          vehicleInspections: vehicleInspections.length,
          vehicleAssignments: vehicleAssignments.length,
          unions: unions.length,
          authorities: authorities.length,
          documents: documents.length,
          validationRequests: validationRequests.length,
          validationSteps: validationSteps.length,
          driverBadges: driverBadges.length,
          transportLicences: transportLicences.length,
          fieldAssignments: fieldAssignments.length,
          fieldInspections: fieldInspections.length,
          missionReports: missionReports.length,
          missionReportVersions: missionReportVersions.length,
        },
        data: {
          communes,
          roles,
          users,
          userRoles,
          persons,
          drivers,
          owners,
          vehicles,
          vehicleInspections,
          vehicleAssignments,
          unions,
          authorities,
          documents,
          validationRequests,
          validationSteps,
          driverBadges,
          transportLicences,
          fieldAssignments,
          fieldInspections,
          missionReports,
          missionReportVersions,
        },
      };

      fs.writeFileSync(backupFilePath, JSON.stringify(backupData, null, 2), 'utf8');
      const stats = fs.statSync(backupFilePath);

      // Audit Log
      try {
        const validActorId = await ITService.resolveActorId(actorId);
        await prisma.auditLog.create({
          data: {
            actor: validActorId ? { connect: { id: validActorId } } : undefined,
            action: 'BACKUP_CREATED',
            targetModule: 'DATABASE',
            targetRecordId: backupFileName,
            reason: `[IT] Création de sauvegarde: ${reason}`,
            newValues: {
              fileName: backupFileName,
              sizeBytes: stats.size,
              counts: backupData.counts,
              operatorIdentifier: validActorId ? undefined : actorId,
            },
            ipAddress: ipAddress || null,
            userAgent: userAgent || null,
          },
        });
      } catch (auditErr) {
        logger.error('Failed to log audit for backup creation:', auditErr.message);
      }

      return {
        fileName: backupFileName,
        filePath: backupFilePath,
        sizeBytes: stats.size,
        sizeFormatted: `${(stats.size / 1024 / 1024).toFixed(2)} MB`,
        counts: backupData.counts,
        createdAt: backupData.createdAt,
      };
    } catch (err) {
      logger.error('Backup creation failed:', err);
      throw new AppError(`Échec de la création de la sauvegarde : ${err.message}`, 500);
    }
  }

  /**
   * 8. Targeted Data Recovery from Backup
   */
  static async restoreTargeted({ backupFileName, entityType, reason, actorId, ipAddress, userAgent }) {
    if (!backupFileName || !/^[a-zA-Z0-9_\-\.]+\.json$/.test(backupFileName)) {
      throw new AppError('Nom de fichier de sauvegarde invalide.', 400);
    }
    if (!reason || reason.trim().length < 5) {
      throw new AppError('Motif obligatoire (au moins 5 caractères) pour la restauration ciblée.', 400);
    }

    const backupFilePath = path.join(BACKUPS_DIR, backupFileName);
    if (!fs.existsSync(backupFilePath)) {
      throw new AppError(`Fichier de sauvegarde introuvable : ${backupFileName}`, 404);
    }

    const allowedEntities = ['driver', 'vehicle', 'owner', 'person'];
    if (!allowedEntities.includes(entityType)) {
      throw new AppError(`Type d'entité non pris en charge pour la restauration ciblée. Types valides : ${allowedEntities.join(', ')}`, 400);
    }

    try {
      const backupContent = JSON.parse(fs.readFileSync(backupFilePath, 'utf8'));
      const recordsToInspect = backupContent.data?.[entityType] || backupContent.data?.[`${entityType}s`] || [];

      if (!Array.isArray(recordsToInspect) || recordsToInspect.length === 0) {
        return { restoredCount: 0, message: `Aucun enregistrement de type "${entityType}" trouvé dans cette sauvegarde.` };
      }

      let restoredCount = 0;
      const restoredIds = [];

      // Check existing IDs in DB to restore only missing records without overwriting
      for (const rec of recordsToInspect) {
        if (!rec.id) continue;

        if (entityType === 'person') {
          const exists = await prisma.person.findUnique({ where: { id: rec.id } });
          if (!exists) {
            await prisma.person.create({ data: rec });
            restoredCount++;
            restoredIds.push(rec.id);
          }
        } else if (entityType === 'owner') {
          const exists = await prisma.owner.findUnique({ where: { id: rec.id } });
          if (!exists) {
            await prisma.owner.create({ data: rec });
            restoredCount++;
            restoredIds.push(rec.id);
          }
        } else if (entityType === 'driver') {
          const exists = await prisma.driver.findUnique({ where: { id: rec.id } });
          if (!exists) {
            // Ensure referenced person exists
            if (rec.personId) {
              const personExists = await prisma.person.findUnique({ where: { id: rec.personId } });
              if (!personExists) {
                const personInBackup = (backupContent.data?.person || []).find((p) => p.id === rec.personId);
                if (personInBackup) {
                  await prisma.person.create({ data: personInBackup });
                }
              }
            }
            await prisma.driver.create({ data: rec });
            restoredCount++;
            restoredIds.push(rec.id);
          }
        } else if (entityType === 'vehicle') {
          const exists = await prisma.vehicle.findUnique({ where: { id: rec.id } });
          if (!exists) {
            await prisma.vehicle.create({ data: rec });
            restoredCount++;
            restoredIds.push(rec.id);
          }
        }
      }

      // Audit Log
      try {
        const validActorId = await ITService.resolveActorId(actorId);
        await prisma.auditLog.create({
          data: {
            actor: validActorId ? { connect: { id: validActorId } } : undefined,
            action: 'BACKUP_TARGETED_RESTORE',
            targetModule: 'DATABASE',
            targetRecordId: backupFileName,
            reason: `[IT] Restauration ciblée (${entityType}): ${reason} | Restaurés: ${restoredCount}`,
            newValues: {
              backupFileName,
              entityType,
              restoredCount,
              restoredIds,
              operatorIdentifier: validActorId ? undefined : actorId,
            },
            ipAddress: ipAddress || null,
            userAgent: userAgent || null,
          },
        });
      } catch (auditErr) {
        logger.error('Failed to log audit for targeted restore:', auditErr.message);
      }

      return {
        backupFileName,
        entityType,
        restoredCount,
        restoredIds,
        message: `Restauration ciblée terminée : ${restoredCount} enregistrement(s) restauré(s).`,
      };
    } catch (err) {
      logger.error('Targeted restore error:', err);
      throw new AppError(`Échec de la restauration ciblée : ${err.message}`, 500);
    }
  }

  /**
   * 9. Migration History
   */
  static async getMigrationHistory() {
    try {
      const migrations = await prisma.$queryRawUnsafe(`
        SELECT 
          id,
          checksum,
          finished_at,
          migration_name,
          logs,
          rolled_back_at,
          started_at,
          applied_steps_count
        FROM _prisma_migrations
        ORDER BY started_at DESC;
      `);
      return migrations;
    } catch (err) {
      logger.warn('Could not read _prisma_migrations table:', err.message);
      return [];
    }
  }

  /**
   * 10. System Diagnostics & Error Monitoring
   */
  static async getDiagnostics() {
    try {
      // 1. Database latency test
      const t0 = Date.now();
      await prisma.$queryRawUnsafe(`SELECT 1;`);
      const dbLatencyMs = Date.now() - t0;

      // 2. Recent Audit Trail of Sensitive Operations
      const recentAudits = await prisma.auditLog.findMany({
        take: 30,
        orderBy: { timestamp: 'desc' },
        include: {
          actor: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
              phoneNumber: true,
            },
          },
        },
      });

      return {
        system: {
          status: 'OPERATIONAL',
          nodeVersion: process.version,
          platform: process.platform,
          architecture: process.arch,
          uptimeSeconds: Math.floor(process.uptime()),
          memory: process.memoryUsage(),
          cpuUsage: process.cpuUsage(),
          pid: process.pid,
        },
        database: {
          latencyMs: dbLatencyMs,
          status: 'CONNECTED',
        },
        recentAudits,
      };
    } catch (err) {
      throw new AppError(`Erreur diagnostics système : ${err.message}`, 500);
    }
  }

  /**
   * 11. Inspect User Dependencies prior to Archive or Permanent Deletion
   */
  static async inspectUserDependencies(userId, actorId = null) {
    if (!userId) throw new AppError('Identifiant utilisateur manquant.', 400);

    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: {
        roles: { include: { role: true } },
        commune: { select: { id: true, name: true, code: true } },
      },
    });
    if (!user) throw new AppError('Utilisateur introuvable.', 404, 'USER_NOT_FOUND');

    const [
      ticketSales,
      financialLedgerEntries,
      allocatedTicketBatches,
      validationRequests,
      validationSteps,
      uploadedDocuments,
      vehicleAssignments,
      supervisedFieldAssignments,
      assignedFieldAssignments,
      agentFieldReceipts,
      agentFieldInspections,
      leadAuthorMissionReports,
      submittedReportVersions,
      auditLogsAsActor,
    ] = await Promise.all([
      prisma.ticketSale.count({ where: { sellerUserId: userId } }),
      prisma.financialLedgerEntry.count({ where: { actorUserId: userId } }),
      prisma.ticketBatch.count({ where: { allocatedToUserId: userId } }),
      prisma.validationRequest.count({ where: { submitterId: userId } }),
      prisma.validationStep.count({ where: { reviewerId: userId } }),
      prisma.document.count({ where: { uploadedByUserId: userId } }),
      prisma.vehicleAssignment.count({ where: { assignedBy: userId } }),
      prisma.fieldAssignment.count({ where: { supervisorId: userId } }),
      prisma.fieldAssignment.count({ where: { assignedUserId: userId } }),
      prisma.fieldReceipt.count({ where: { agentUserId: userId } }),
      prisma.fieldInspection.count({ where: { agentUserId: userId } }),
      prisma.missionReport.count({ where: { leadAuthorId: userId } }),
      prisma.missionReportVersion.count({ where: { submittedByUserId: userId } }),
      prisma.auditLog.count({ where: { actorId: userId } }),
    ]);

    const blockingReasons = [];
    if (actorId && user.id === actorId) {
      blockingReasons.push('Auto-suppression du compte IT connecté strictement interdite.');
    }
    if (ticketSales + financialLedgerEntries + allocatedTicketBatches > 0) {
      blockingReasons.push(
        `Historique financier rattaché (${ticketSales} vente(s), ${financialLedgerEntries} écriture(s) comptable(s), ${allocatedTicketBatches} carnet(s)).`
      );
    }
    if (validationRequests + validationSteps > 0) {
      blockingReasons.push(
        `Traçabilité de validation (${validationRequests} dossier(s) soumis, ${validationSteps} décision(s) de validation).`
      );
    }
    if (uploadedDocuments > 0) {
      blockingReasons.push(`${uploadedDocuments} document(s) téléversé(s) portant son attribution.`);
    }
    if (
      vehicleAssignments +
        supervisedFieldAssignments +
        agentFieldReceipts +
        agentFieldInspections +
        leadAuthorMissionReports +
        submittedReportVersions >
      0
    ) {
      blockingReasons.push(
        `Opérations terrain & missions associées (${supervisedFieldAssignments} mission(s) supervisée(s), ${agentFieldInspections} inspection(s), ${agentFieldReceipts} reçu(s), ${leadAuthorMissionReports} rapport(s)).`
      );
    }
    if (auditLogsAsActor > 0) {
      blockingReasons.push(`${auditLogsAsActor} événement(s) dans le journal d audit immuable.`);
    }

    return {
      user: {
        id: user.id,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        phoneNumber: user.phoneNumber,
        roles: (user.roles || []).map((r) => r.role?.name).filter(Boolean),
        commune: user.commune || null,
        isActive: user.isActive,
        isArchived: user.isArchived,
      },
      dependencies: {
        ticketSales,
        financialLedgerEntries,
        allocatedTicketBatches,
        validationRequests,
        validationSteps,
        uploadedDocuments,
        vehicleAssignments,
        supervisedFieldAssignments,
        assignedFieldAssignments,
        agentFieldReceipts,
        agentFieldInspections,
        leadAuthorMissionReports,
        submittedReportVersions,
        auditLogsAsActor,
      },
      canArchive: !(actorId && user.id === actorId) && !user.isArchived,
      canRestore: Boolean(user.isArchived),
      canHardDelete: blockingReasons.length === 0,
      blockingReasons,
      recommendArchive: blockingReasons.length > 0,
    };
  }

  /**
   * 11b. Lossless User Archiving (preserves roles & credentials for Restore)
   */
  static async archiveUser({ userId, reason, actorId, ipAddress, userAgent }) {
    if (!userId) throw new AppError('Identifiant utilisateur manquant.', 400);
    if (!reason || reason.trim().length < 5) {
      throw new AppError('Un motif d archivage obligatoire (au moins 5 caractères) est requis.', 400, 'REASON_REQUIRED');
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: { roles: { include: { role: true } } },
    });
    if (!user) throw new AppError('Utilisateur introuvable.', 404, 'USER_NOT_FOUND');
    if (actorId && user.id === actorId) {
      throw new AppError('Impossible d archiver votre propre compte utilisateur IT actif.', 400, 'SELF_ACTION_FORBIDDEN');
    }
    if (user.isArchived) {
      throw new AppError('Ce compte utilisateur est déjà archivé.', 400, 'ALREADY_ARCHIVED');
    }

    const now = new Date();
    RevocationRegistry.deactivateUser(userId);

    const updated = await prisma.$transaction(async (tx) => {
      await tx.refreshToken.deleteMany({ where: { userId } });
      return tx.user.update({
        where: { id: userId },
        data: {
          isArchived: true,
          archivedAt: now,
          archivedByUserId: actorId || null,
          archiveReason: reason.trim(),
          isActive: false,
          accountStatus: 'INACTIVE',
        },
      });
    });

    await recordAuditEvent({
      actorId,
      actorRole: 'IT',
      action: 'USER_ARCHIVED',
      targetModule: 'USERS',
      targetEntityType: 'USER',
      targetRecordId: userId,
      communeId: user.communeId || null,
      reason: reason.trim(),
      previousValues: {
        isActive: user.isActive,
        accountStatus: user.accountStatus,
        isArchived: false,
        roles: (user.roles || []).map((r) => r.role?.name).filter(Boolean),
      },
      newValues: {
        isActive: false,
        accountStatus: 'INACTIVE',
        isArchived: true,
        archivedAt: now.toISOString(),
      },
      ipAddress,
      userAgent,
      outcome: 'SUCCESS',
    });

    return {
      success: true,
      userId: updated.id,
      isArchived: true,
      message: `Compte de ${user.firstName} ${user.lastName} archivé avec succès. La restauration reste possible.`,
    };
  }

  /**
   * 11c. Restore an Archived User Account
   */
  static async restoreUser({ userId, reason = 'Restauration administrative du compte', actorId, ipAddress, userAgent }) {
    if (!userId) throw new AppError('Identifiant utilisateur manquant.', 400);

    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: { roles: { include: { role: true } } },
    });
    if (!user) throw new AppError('Utilisateur introuvable.', 404, 'USER_NOT_FOUND');
    if (!user.isArchived) {
      throw new AppError('Ce compte utilisateur n est pas archivé.', 400, 'NOT_ARCHIVED');
    }

    const updated = await prisma.user.update({
      where: { id: userId },
      data: {
        isArchived: false,
        archivedAt: null,
        archivedByUserId: null,
        archiveReason: null,
        isActive: true,
        accountStatus: 'ACTIVE',
      },
    });

    RevocationRegistry.reactivateUser(userId);

    await recordAuditEvent({
      actorId,
      actorRole: 'IT',
      action: 'USER_RESTORED',
      targetModule: 'USERS',
      targetEntityType: 'USER',
      targetRecordId: userId,
      communeId: user.communeId || null,
      reason: reason && reason.trim().length >= 3 ? reason.trim() : 'Restauration administrative IT',
      previousValues: { isArchived: true, archivedAt: user.archivedAt, archiveReason: user.archiveReason },
      newValues: { isArchived: false, isActive: true, accountStatus: 'ACTIVE' },
      ipAddress,
      userAgent,
      outcome: 'SUCCESS',
    });

    return {
      success: true,
      userId: updated.id,
      isArchived: false,
      message: `Compte de ${user.firstName} ${user.lastName} restauré et réactivé avec succès.`,
    };
  }

  /**
   * 11d. Permanent User Deletion with Integrity Guard (refuses if historical/financial dependencies exist)
   */
  static async permanentlyDeleteUser({ userId, reason, confirmText, actorId, ipAddress, userAgent }) {
    if (!userId) throw new AppError('Identifiant utilisateur manquant.', 400);
    if (!reason || reason.trim().length < 5) {
      throw new AppError('Un motif obligatoire (au moins 5 caractères) est requis pour une suppression définitive.', 400, 'REASON_REQUIRED');
    }
    if (String(confirmText || '').trim().toUpperCase() !== 'SUPPRIMER') {
      throw new AppError('Confirmation renforcée requise : saisissez exactement le mot SUPPRIMER.', 400, 'CONFIRM_TEXT_REQUIRED');
    }

    const report = await this.inspectUserDependencies(userId, actorId);
    if (!report.canHardDelete) {
      throw new AppError(
        `Suppression définitive refusée : ce compte possède des dépendances historiques ou financières (${report.blockingReasons.join(' ')}). Utilisez l archivage pour préserver la traçabilité.`,
        409,
        'HISTORICAL_INTEGRITY_CONFLICT',
        {
          dependencies: report.dependencies,
          blockingReasons: report.blockingReasons,
          recommendArchive: true,
        }
      );
    }

    RevocationRegistry.deactivateUser(userId);

    await prisma.$transaction(async (tx) => {
      await tx.refreshToken.deleteMany({ where: { userId } });
      await tx.userRole.deleteMany({ where: { userId } });
      await tx.user.delete({ where: { id: userId } });
    });

    await recordAuditEvent({
      actorId,
      actorRole: 'IT',
      action: 'USER_PERMANENTLY_DELETED',
      targetModule: 'USERS',
      targetEntityType: 'USER',
      targetRecordId: userId,
      communeId: report.user.commune?.id || null,
      communeName: report.user.commune?.name || null,
      reason: reason.trim(),
      previousValues: report.user,
      newValues: { deletedPermanently: true },
      ipAddress,
      userAgent,
      outcome: 'SUCCESS',
    });

    return {
      success: true,
      userId,
      deletedPermanently: true,
      message: `Compte de ${report.user.firstName} ${report.user.lastName} supprimé définitivement.`,
    };
  }

  /**
   * 12a. Inspect Operational Record Dependencies (driver, owner, vehicle)
   */
  static async inspectRecordDependencies(entityType, recordId) {
    const validTypes = ['driver', 'owner', 'vehicle'];
    if (!validTypes.includes(entityType)) {
      throw new AppError(`Type d entité non pris en charge pour l inspection : ${entityType}`, 400);
    }

    if (entityType === 'driver') {
      const driver = await prisma.driver.findUnique({
        where: { id: recordId },
        include: { person: { include: { commune: true } } },
      });
      if (!driver) throw new AppError('Chauffeur introuvable.', 404, 'DRIVER_NOT_FOUND');

      const [badges, legacyMappings, assignments, fieldInspections, documents, valRequests] = await Promise.all([
        prisma.driverBadge.count({ where: { driverId: recordId } }),
        prisma.badgeLegacyMapping.count({ where: { driverId: recordId } }),
        prisma.vehicleAssignment.count({ where: { driverId: recordId } }),
        prisma.fieldInspection.count({ where: { driverId: recordId } }),
        prisma.document.count({ where: { personId: driver.personId } }),
        prisma.validationRequest.findMany({
          where: { entityType: 'DRIVER_ENROLMENT', targetEntityId: recordId },
          include: { _count: { select: { steps: true } } },
        }),
      ]);

      const nonDraftVal = valRequests.filter((v) => v.currentStatus !== 'BROUILLON' || v._count.steps > 0).length;
      const blockingReasons = [];
      if (driver.officialBadgeNumber) blockingReasons.push(`Numéro officiel AOTUC attribué (${driver.officialBadgeNumber}).`);
      if (badges > 0) blockingReasons.push(`${badges} badge(s) émis / historique badge.`);
      if (legacyMappings > 0) blockingReasons.push(`${legacyMappings} archive(s) de conversion badge.`);
      if (assignments > 0) blockingReasons.push(`${assignments} affectation(s) véhicule.`);
      if (fieldInspections > 0) blockingReasons.push(`${fieldInspections} contrôle(s) terrain.`);
      if (nonDraftVal > 0) blockingReasons.push(`${nonDraftVal} dossier(s) de validation soumis/traité(s).`);

      return {
        entityType,
        recordId,
        label: `${driver.person.firstName} ${driver.person.lastName}`.trim(),
        officialIdentifier: driver.officialBadgeNumber || driver.drivingLicenseNumber || driver.person.phoneNumber,
        isArchived: driver.isArchived,
        dependencies: {
          badges,
          legacyMappings,
          assignments,
          fieldInspections,
          documents,
          validationRequests: valRequests.length,
        },
        cascadeEffects: [
          badges > 0 ? `${badges} badge(s) seraient supprimés en cascade` : null,
          assignments > 0 ? `${assignments} affectation(s) seraient supprimées en cascade` : null,
          documents > 0 ? `${documents} document(s) resteraient rattachés à la personne` : null,
        ].filter(Boolean),
        canArchive: !driver.isArchived,
        canRestore: Boolean(driver.isArchived),
        canHardDelete: blockingReasons.length === 0,
        blockingReasons,
        recommendArchive: blockingReasons.length > 0,
      };
    }

    if (entityType === 'vehicle') {
      const vehicle = await prisma.vehicle.findUnique({
        where: { id: recordId },
        include: { owner: { include: { person: { include: { commune: true } } } } },
      });
      if (!vehicle) throw new AppError('Véhicule introuvable.', 404, 'VEHICLE_NOT_FOUND');

      const [licences, assignments, inspections, fieldInspections, fieldReceipts, documents, valRequests] = await Promise.all([
        prisma.transportLicence.count({ where: { vehicleId: recordId } }),
        prisma.vehicleAssignment.count({ where: { vehicleId: recordId } }),
        prisma.vehicleInspection.count({ where: { vehicleId: recordId } }),
        prisma.fieldInspection.count({ where: { vehicleId: recordId } }),
        prisma.fieldReceipt.count({ where: { vehicleId: recordId } }),
        prisma.document.count({ where: { vehicleId: recordId } }),
        prisma.validationRequest.findMany({
          where: { entityType: 'VEHICLE_ENROLMENT', targetEntityId: recordId },
          include: { _count: { select: { steps: true } } },
        }),
      ]);

      const nonDraftVal = valRequests.filter((v) => v.currentStatus !== 'BROUILLON' || v._count.steps > 0).length;
      const blockingReasons = [];
      if (vehicle.aotucLicenseNumber) blockingReasons.push(`Licence AOTUC attribuée (${vehicle.aotucLicenseNumber}).`);
      if (licences > 0) blockingReasons.push(`${licences} licence(s) de transport.`);
      if (assignments > 0) blockingReasons.push(`${assignments} affectation(s) chauffeur.`);
      if (fieldReceipts > 0) blockingReasons.push(`${fieldReceipts} reçu(s) d opérations terrain.`);
      if (fieldInspections > 0) blockingReasons.push(`${fieldInspections} contrôle(s) terrain.`);
      if (nonDraftVal > 0) blockingReasons.push(`${nonDraftVal} dossier(s) de validation soumis/traité(s).`);

      return {
        entityType,
        recordId,
        label: `${vehicle.plateNumber} — ${vehicle.make} ${vehicle.model}`,
        officialIdentifier: vehicle.aotucLicenseNumber || vehicle.chassisVin,
        isArchived: vehicle.isArchived,
        dependencies: {
          licences,
          assignments,
          inspections,
          fieldInspections,
          fieldReceipts,
          documents,
          validationRequests: valRequests.length,
        },
        cascadeEffects: [
          licences > 0 ? `${licences} licence(s) seraient supprimées en cascade` : null,
          assignments > 0 ? `${assignments} affectation(s) seraient supprimées en cascade` : null,
          inspections > 0 ? `${inspections} visite(s) technique(s) seraient supprimées en cascade` : null,
          documents > 0 ? `${documents} document(s) seraient détachés (vehicleId = NULL)` : null,
        ].filter(Boolean),
        canArchive: !vehicle.isArchived,
        canRestore: Boolean(vehicle.isArchived),
        canHardDelete: blockingReasons.length === 0,
        blockingReasons,
        recommendArchive: blockingReasons.length > 0,
      };
    }

    // Owner
    const owner = await prisma.owner.findUnique({
      where: { id: recordId },
      include: { person: { include: { commune: true } } },
    });
    if (!owner) throw new AppError('Propriétaire introuvable.', 404, 'OWNER_NOT_FOUND');

    const [vehicles, documents] = await Promise.all([
      prisma.vehicle.count({ where: { ownerId: recordId } }),
      prisma.document.count({ where: { personId: owner.personId } }),
    ]);

    const blockingReasons = [];
    if (vehicles > 0) {
      blockingReasons.push(`${vehicles} véhicule(s) rattaché(s) à ce propriétaire (contrainte FK Restrict).`);
    }

    return {
      entityType,
      recordId,
      label: owner.businessName || `${owner.person.firstName} ${owner.person.lastName}`.trim(),
      officialIdentifier: owner.taxNumber || owner.person.phoneNumber,
      isArchived: owner.isArchived,
      dependencies: { vehicles, documents },
      cascadeEffects: vehicles > 0 ? [`${vehicles} véhicule(s) dépendent de ce propriétaire`] : [],
      canArchive: !owner.isArchived,
      canRestore: Boolean(owner.isArchived),
      canHardDelete: blockingReasons.length === 0,
      blockingReasons,
      recommendArchive: blockingReasons.length > 0,
    };
  }

  /**
   * 12b. Archive Driver, Owner, or Vehicle (preserves AOTUC numbers, documents, badges, history)
   */
  static async archiveOperationalRecord({ entityType, recordId, reason, actorId, ipAddress, userAgent }) {
    if (!['driver', 'owner', 'vehicle'].includes(entityType)) {
      throw new AppError(`Archivage non supporté pour "${entityType}".`, 400);
    }
    if (!reason || reason.trim().length < 5) {
      throw new AppError('Un motif obligatoire (au moins 5 caractères) est requis.', 400, 'REASON_REQUIRED');
    }

    const now = new Date();
    const model = prisma[entityType];
    const existing = await model.findUnique({ where: { id: recordId } });
    if (!existing) throw new AppError(`Enregistrement ${entityType} introuvable.`, 404);
    if (existing.isArchived) throw new AppError('Cet enregistrement est déjà archivé.', 400, 'ALREADY_ARCHIVED');

    const updated = await model.update({
      where: { id: recordId },
      data: {
        isArchived: true,
        archivedAt: now,
        archivedByUserId: actorId || null,
        archiveReason: reason.trim(),
      },
    });

    await recordAuditEvent({
      actorId,
      actorRole: 'IT',
      action: `RECORD_ARCHIVED_${entityType.toUpperCase()}`,
      targetModule: 'RECORDS',
      targetEntityType: entityType.toUpperCase(),
      targetRecordId: recordId,
      reason: reason.trim(),
      previousValues: { isArchived: false },
      newValues: { isArchived: true, archivedAt: now.toISOString() },
      ipAddress,
      userAgent,
      outcome: 'SUCCESS',
    });

    return {
      success: true,
      entityType,
      recordId: updated.id,
      isArchived: true,
      message: `Enregistrement ${entityType} archivé avec succès (numéros AOTUC, documents et historiques préservés).`,
    };
  }

  /**
   * 12c. Restore Archived Driver, Owner, or Vehicle
   */
  static async restoreOperationalRecord({ entityType, recordId, reason = 'Restauration administrative IT', actorId, ipAddress, userAgent }) {
    if (!['driver', 'owner', 'vehicle'].includes(entityType)) {
      throw new AppError(`Restauration non supportée pour "${entityType}".`, 400);
    }

    const model = prisma[entityType];
    const existing = await model.findUnique({ where: { id: recordId } });
    if (!existing) throw new AppError(`Enregistrement ${entityType} introuvable.`, 404);
    if (!existing.isArchived) throw new AppError('Cet enregistrement n est pas archivé.', 400, 'NOT_ARCHIVED');

    const updated = await model.update({
      where: { id: recordId },
      data: {
        isArchived: false,
        archivedAt: null,
        archivedByUserId: null,
        archiveReason: null,
      },
    });

    await recordAuditEvent({
      actorId,
      actorRole: 'IT',
      action: `RECORD_RESTORED_${entityType.toUpperCase()}`,
      targetModule: 'RECORDS',
      targetEntityType: entityType.toUpperCase(),
      targetRecordId: recordId,
      reason: reason && reason.trim().length >= 3 ? reason.trim() : 'Restauration administrative IT',
      previousValues: { isArchived: true, archivedAt: existing.archivedAt, archiveReason: existing.archiveReason },
      newValues: { isArchived: false },
      ipAddress,
      userAgent,
      outcome: 'SUCCESS',
    });

    return {
      success: true,
      entityType,
      recordId: updated.id,
      isArchived: false,
      message: `Enregistrement ${entityType} restauré avec succès.`,
    };
  }

  /**
   * 12d. Safe Operational Record Permanent Deletion with Integrity Pre-Check & Transaction
   */
  static async deleteOperationalRecord({ entityType, recordId, reason, confirmText, actorId, ipAddress, userAgent }) {
    if (!recordId) throw new AppError('Identifiant d enregistrement manquant.', 400);
    if (!reason || reason.trim().length < 5) {
      throw new AppError('Motif obligatoire (au moins 5 caractères) pour supprimer un enregistrement opérationnel.', 400, 'REASON_REQUIRED');
    }

    const validEntities = ['driver', 'vehicle', 'owner', 'transportUnion', 'fieldAssignment', 'authority'];
    if (!validEntities.includes(entityType)) {
      throw new AppError(`Type d entité "${entityType}" non autorisé pour suppression directe.`, 400);
    }

    if (String(confirmText || '').trim().toUpperCase() !== 'SUPPRIMER') {
      throw new AppError('Confirmation renforcée requise : saisissez exactement le mot SUPPRIMER.', 400, 'CONFIRM_TEXT_REQUIRED');
    }

    if (['driver', 'owner', 'vehicle'].includes(entityType)) {
      const report = await this.inspectRecordDependencies(entityType, recordId);
      if (!report.canHardDelete) {
        throw new AppError(
          `Suppression définitive refusée : intégrité historique protégée (${report.blockingReasons.join(' ')}). Utilisez l archivage à la place.`,
          409,
          'HISTORICAL_INTEGRITY_CONFLICT',
          {
            dependencies: report.dependencies,
            blockingReasons: report.blockingReasons,
            recommendArchive: true,
          }
        );
      }
    }

    let deletedRecord = null;

    try {
      deletedRecord = await prisma.$transaction(async (tx) => {
        if (entityType === 'driver') {
          const existing = await tx.driver.findUnique({ where: { id: recordId } });
          if (!existing) throw new AppError('Chauffeur introuvable.', 404);
          await tx.validationRequest.deleteMany({
            where: { entityType: 'DRIVER_ENROLMENT', targetEntityId: recordId },
          });
          return tx.driver.delete({ where: { id: recordId } });
        }
        if (entityType === 'vehicle') {
          const existing = await tx.vehicle.findUnique({ where: { id: recordId } });
          if (!existing) throw new AppError('Véhicule introuvable.', 404);
          await tx.validationRequest.deleteMany({
            where: { entityType: 'VEHICLE_ENROLMENT', targetEntityId: recordId },
          });
          return tx.vehicle.delete({ where: { id: recordId } });
        }
        if (entityType === 'owner') {
          const existing = await tx.owner.findUnique({ where: { id: recordId } });
          if (!existing) throw new AppError('Propriétaire introuvable.', 404);
          await tx.validationRequest.deleteMany({
            where: { entityType: 'OWNER_ENROLMENT', targetEntityId: recordId },
          });
          return tx.owner.delete({ where: { id: recordId } });
        }
        if (entityType === 'transportUnion') {
          const existing = await tx.transportUnion.findUnique({ where: { id: recordId } });
          if (!existing) throw new AppError('Syndicat introuvable.', 404);
          return tx.transportUnion.delete({ where: { id: recordId } });
        }
        if (entityType === 'fieldAssignment') {
          const existing = await tx.fieldAssignment.findUnique({ where: { id: recordId } });
          if (!existing) throw new AppError('Mission de terrain introuvable.', 404);
          return tx.fieldAssignment.delete({ where: { id: recordId } });
        }
        if (entityType === 'authority') {
          const existing = await tx.authority.findUnique({ where: { id: recordId } });
          if (!existing) throw new AppError('Autorité introuvable.', 404);
          return tx.authority.delete({ where: { id: recordId } });
        }
        return null;
      });

      await recordAuditEvent({
        actorId,
        actorRole: 'IT',
        action: `RECORD_PERMANENTLY_DELETED_${entityType.toUpperCase()}`,
        targetModule: 'RECORDS',
        targetEntityType: entityType.toUpperCase(),
        targetRecordId: recordId,
        reason: reason.trim(),
        previousValues: deletedRecord,
        newValues: { deletedPermanently: true },
        ipAddress,
        userAgent,
        outcome: 'SUCCESS',
      });

      return {
        success: true,
        deletedPermanently: true,
        message: `Enregistrement ${entityType} (${recordId}) supprimé définitivement avec succès.`,
        deletedRecord,
      };
    } catch (err) {
      if (err instanceof AppError) throw err;
      logger.error('Operational record deletion failed:', err);
      throw new AppError(`Échec de la suppression de l'enregistrement : ${err.message}`, 500);
    }
  }
}

export default ITService;
