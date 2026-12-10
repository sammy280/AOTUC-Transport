import { jest } from '@jest/globals';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import argon2 from 'argon2';
import fs from 'fs/promises';
import path from 'path';
import app from '../src/app.js';
import config from '../src/config/index.js';
import prisma from '../src/utils/prisma.js';
import { PERMISSIONS, ROLE_PERMISSIONS, hasPermission } from '../src/config/permissions.js';

jest.setTimeout(60000);

describe('AOTUC — Global IT Delete & Edit Authority Across ALL Modules + Independent Security Traces', () => {
  const uniqueSuffix = `${Date.now().toString().slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
  const roleIds = {};
  const roleTokens = {};
  const nonItUsers = {};
  const createdTraceCleanupIds = []; // Used only for test records outside it_security_traces

  let itUser;
  let itToken;
  let testCommune;
  let testPasswordHash;

  const NON_IT_ROLES = [
    'SUPER_ADMIN',
    'DIRECTOR',
    'CHEF_SERVICE',
    'AGENT_TERRAIN',
    'SYNDICAT',
    'DISTRIBUTEUR',
    'AUTHORITY',
  ];

  const signToken = (user, roles, communeId = null) =>
    jwt.sign(
      {
        sub: user.id,
        email: user.email,
        phoneNumber: user.phoneNumber,
        roles,
        communeId,
      },
      config.JWT_ACCESS_SECRET,
      { expiresIn: '1h' }
    );

  beforeAll(async () => {
    jest.setTimeout(90000);
    testPasswordHash = await argon2.hash('AotucTest!2026');

    await prisma.systemMaintenanceState.updateMany({
      data: { isEnabled: false, expiresAt: null },
    });

    const roles = await prisma.role.findMany();
    for (const r of roles) roleIds[r.name] = r.id;

    testCommune = await prisma.commune.findFirst({ orderBy: { name: 'asc' } });
    if (!testCommune) {
      testCommune = await prisma.commune.create({
        data: { code: `T${uniqueSuffix.slice(0, 3)}`, name: `TestCommune-${uniqueSuffix}` },
      });
    }

    itUser = await prisma.user.create({
      data: {
        email: `it-global-${uniqueSuffix}@aotuc.test`,
        phoneNumber: `+224629${uniqueSuffix.slice(0, 6)}`,
        passwordHash: testPasswordHash,
        firstName: 'TestIT',
        lastName: 'GlobalAdmin',
        jobTitle: 'Contrôleur Informatique Global',
        isActive: true,
        accountStatus: 'ACTIVE',
        communeId: testCommune.id,
        roles: { create: { roleId: roleIds.IT } },
      },
    });
    itToken = signToken(itUser, ['IT'], testCommune.id);

    for (let i = 0; i < NON_IT_ROLES.length; i++) {
      const rName = NON_IT_ROLES[i];
      const u = await prisma.user.create({
        data: {
          email: `nonit-${rName.toLowerCase()}-${uniqueSuffix}@aotuc.test`,
          phoneNumber: `+22465${i}${uniqueSuffix.slice(0, 6)}`,
          passwordHash: testPasswordHash,
          firstName: 'NonIT',
          lastName: rName,
          isActive: true,
          accountStatus: 'ACTIVE',
          communeId: testCommune.id,
          roles: { create: { roleId: roleIds[rName] } },
        },
      });
      nonItUsers[rName] = u;
      roleTokens[rName] = signToken(u, [rName], testCommune.id);
    }
  });

  afterAll(async () => {
    try {
      // Clean up test user accounts created in beforeAll cleanly via direct Prisma helper
      const userIdsToRemove = [itUser?.id, ...Object.values(nonItUsers).map((u) => u.id)].filter(Boolean);
      for (const uid of userIdsToRemove) {
        await prisma.auditLog.updateMany({ where: { actorId: uid }, data: { actorId: null } });
        await prisma.userRole.deleteMany({ where: { userId: uid } });
        await prisma.refreshToken.deleteMany({ where: { userId: uid } });
        await prisma.user.deleteMany({ where: { id: uid } });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  // =========================================================================
  // 1. STRICT PERMISSIONS & NON-IT ACCESS DENIAL
  // =========================================================================
  it('grants global delete/edit permissions strictly to IT and denies all 7 non-IT roles (403)', async () => {
    expect(hasPermission(['IT'], PERMISSIONS.GLOBAL_DATA_MANAGE)).toBe(true);
    expect(hasPermission(['IT'], PERMISSIONS.RECORDS_EDIT_ANY)).toBe(true);
    expect(hasPermission(['IT'], PERMISSIONS.AUDIT_LOGS_DELETE)).toBe(true);

    for (const r of NON_IT_ROLES) {
      expect(ROLE_PERMISSIONS[r]).not.toContain(PERMISSIONS.GLOBAL_DATA_MANAGE);
      expect(ROLE_PERMISSIONS[r]).not.toContain(PERMISSIONS.RECORDS_EDIT_ANY);
      expect(ROLE_PERMISSIONS[r]).not.toContain(PERMISSIONS.AUDIT_LOGS_DELETE);

      const tok = roleTokens[r];
      const r1 = await request(app).get('/api/v1/it/global-data/modules').set('Authorization', `Bearer ${tok}`);
      expect(r1.statusCode).toBe(403);

      const r2 = await request(app).get('/api/v1/it/global-data/driver/records').set('Authorization', `Bearer ${tok}`);
      expect(r2.statusCode).toBe(403);

      const r3 = await request(app)
        .post('/api/v1/it/global-data/driver/delete')
        .set('Authorization', `Bearer ${tok}`)
        .send({ ids: ['fake'], strategy: 'FAIL_ON_DEPENDENCIES', reason: 'test denial', confirmText: 'SUPPRIMER' });
      expect(r3.statusCode).toBe(403);

      const r4 = await request(app)
        .patch('/api/v1/it/global-data/driver/records/fake')
        .set('Authorization', `Bearer ${tok}`)
        .send({ updates: { licenseCategory: 'C' }, reason: 'test denial' });
      expect(r4.statusCode).toBe(403);

      const r5 = await request(app)
        .get('/api/v1/it/global-data/security-traces')
        .set('Authorization', `Bearer ${tok}`);
      expect(r5.statusCode).toBe(403);
    }
  }, 30000);

  // =========================================================================
  // 2. COMPLETE COVERAGE OF ALL 39 MODULES
  // =========================================================================
  it('exposes and successfully queries EVERY governed application module (all 39 models)', async () => {
    const modRes = await request(app)
      .get('/api/v1/it/global-data/modules')
      .set('Authorization', `Bearer ${itToken}`);

    expect(modRes.statusCode).toBe(200);
    const { modules, protectedTargets } = modRes.body.data;
    expect(modules.length).toBe(43);
    expect(protectedTargets).toContain('it_security_traces');
    expect(protectedTargets).toContain('_prisma_migrations');

    const expectedModules = [
      'user', 'userRole', 'role', 'refreshToken',
      'person', 'driver', 'owner', 'vehicle', 'vehicleInspection', 'vehicleAssignment',
      'driverBadge', 'badgeLegacyMapping', 'badgeSequence', 'transportLicence', 'credentialRevocation', 'document',
      'validationRequest', 'validationStep',
      'transportUnion', 'authority', 'commune', 'transportLine', 'transportStop', 'lineStop',
      'fieldTeam', 'fieldAssignment', 'fieldAssignmentAgent', 'fieldReceipt', 'fieldInspection', 'inspectionDocument', 'missionReport', 'missionReportVersion',
      'ticketTariff', 'ticketBatch', 'ticketSale', 'financialAccount', 'financialLedgerEntry',
      'auditLog', 'systemMaintenanceState', 'offlineSyncMutation',
      'conversation', 'chatMessage', 'chatAttachment',
    ];

    const keys = modules.map((m) => m.moduleKey);
    for (const k of expectedModules) {
      expect(keys).toContain(k);
    }

    // Verify search endpoint works cleanly for every single one of the 39 modules
    for (const k of expectedModules) {
      const searchRes = await request(app)
        .get(`/api/v1/it/global-data/${k}/records?limit=5&search=TEST_QUERY_NONE`)
        .set('Authorization', `Bearer ${itToken}`);
      expect(searchRes.statusCode).toBe(200);
      expect(Array.isArray(searchRes.body.data.records)).toBe(true);
    }
  }, 30000);

  // =========================================================================
  // 3. TECHNICAL INFRASTRUCTURE & SECURITY TRACE IMMUTABILITY PROTECTIONS
  // =========================================================================
  it('blocks deletion/editing of it_security_traces, _prisma_migrations, schema/infra, and self-lockout', async () => {
    for (const blockedTarget of ['itSecurityTrace', 'it_security_traces', '_prisma_migrations', 'pg_catalog', 'env']) {
      const resInspect = await request(app)
        .post(`/api/v1/it/global-data/${blockedTarget}/inspect`)
        .set('Authorization', `Bearer ${itToken}`)
        .send({ ids: ['any-id'] });
      expect(resInspect.statusCode).toBe(403);
      expect(resInspect.body.code).toBe('PROTECTED_SECURITY_OR_INFRA_TARGET');

      const resDel = await request(app)
        .post(`/api/v1/it/global-data/${blockedTarget}/delete`)
        .set('Authorization', `Bearer ${itToken}`)
        .send({ ids: ['any-id'], strategy: 'DELETE_DEPENDENCIES', reason: 'Attempt bypass', confirmText: 'SUPPRIMER' });
      expect(resDel.statusCode).toBe(403);
      expect(resDel.body.code).toBe('PROTECTED_SECURITY_OR_INFRA_TARGET');

      const resEdit = await request(app)
        .patch(`/api/v1/it/global-data/${blockedTarget}/records/any-id`)
        .set('Authorization', `Bearer ${itToken}`)
        .send({ updates: { reason: 'tampered' }, reason: 'Attempt tamper' });
      expect(resEdit.statusCode).toBe(403);
    }

    // HTTP DELETE/PATCH on security-traces endpoint must return 405 SECURITY_TRACE_IMMUTABLE
    const resTraceDel = await request(app)
      .delete('/api/v1/it/global-data/security-traces/fake-id')
      .set('Authorization', `Bearer ${itToken}`);
    expect(resTraceDel.statusCode).toBe(405);
    expect(resTraceDel.body.code).toBe('SECURITY_TRACE_IMMUTABLE');

    // SQL Console mutations targeting it_security_traces or _prisma_migrations are blocked (403)
    const resSqlSec = await request(app)
      .post('/api/v1/it/query')
      .set('Authorization', `Bearer ${itToken}`)
      .send({ query: 'DELETE FROM it_security_traces WHERE 1=0;', reason: 'test immutability', requireConfirmation: true });
    expect(resSqlSec.statusCode).toBe(403);
    expect(resSqlSec.body.code).toBe('IMMUTABLE_AUDIT_OR_LEDGER_PROTECTED');

    const resSqlMig = await request(app)
      .post('/api/v1/it/query')
      .set('Authorization', `Bearer ${itToken}`)
      .send({ query: 'DELETE FROM _prisma_migrations WHERE 1=0;', reason: 'test immutability', requireConfirmation: true });
    expect(resSqlMig.statusCode).toBe(403);

    // Self-delete and self-lockout forbidden for active IT user
    const resSelfDel = await request(app)
      .post('/api/v1/it/global-data/user/delete')
      .set('Authorization', `Bearer ${itToken}`)
      .send({ ids: [itUser.id], strategy: 'DELETE_DEPENDENCIES', reason: 'Self delete test', confirmText: 'SUPPRIMER' });
    expect(resSelfDel.statusCode).toBe(200);
    expect(resSelfDel.body.data.deletedCount).toBe(0);
    expect(resSelfDel.body.data.results[0].code).toBe('SELF_DELETE_FORBIDDEN');

    const resSelfDeact = await request(app)
      .patch(`/api/v1/it/global-data/user/records/${itUser.id}`)
      .set('Authorization', `Bearer ${itToken}`)
      .send({ updates: { isActive: false }, reason: 'Try self lockout' });
    expect(resSelfDeact.statusCode).toBe(403);
    expect(resSelfDeact.body.code).toBe('SELF_LOCKOUT_FORBIDDEN');
  }, 30000);

  // =========================================================================
  // 4. EDIT ("EDIT TOO") + VIN VALIDATION + MANDATORY REASON & CONFIRMATION
  // =========================================================================
  it('allows IT to edit records with field validation (VIN 17-char) and emits immutable ItSecurityTrace', async () => {
    const person = await prisma.person.create({
      data: {
        firstName: 'EditTest',
        lastName: `Owner${uniqueSuffix}`,
        phoneNumber: `+224628${uniqueSuffix.slice(0, 6)}`,
        communeId: testCommune.id,
      },
    });
    const owner = await prisma.owner.create({
      data: { personId: person.id, ownerType: 'INDIVIDU' },
    });
    const vehicle = await prisma.vehicle.create({
      data: {
        ownerId: owner.id,
        plateNumber: `RC-${uniqueSuffix.slice(0, 5)}-GN`,
        chassisVin: `1HGCM82633A${uniqueSuffix.slice(0, 6).padEnd(6, '0')}`,
        registrationCardNumber: 'CG-OLD-01',
        vehicleType: 'TAXI_COLLECTIF',
        make: 'Toyota',
        model: 'Corolla',
        status: 'BROUILLON',
      },
    });

    // Reject invalid VIN (too short or invalid characters)
    const badVin = await request(app)
      .patch(`/api/v1/it/global-data/vehicle/records/${vehicle.id}`)
      .set('Authorization', `Bearer ${itToken}`)
      .send({ updates: { chassisVin: 'SHORTVIN' }, reason: 'Invalid VIN test' });
    expect(badVin.statusCode).toBe(400);
    expect(badVin.body.code).toBe('INVALID_VIN');

    // Valid edit: change make, update VIN to another 17-char valid VIN, clear optional registrationCardNumber
    const newVin = `JTDBR32E820${uniqueSuffix.slice(0, 6).padEnd(6, '7')}`;
    const goodEdit = await request(app)
      .patch(`/api/v1/it/global-data/vehicle/records/${vehicle.id}`)
      .set('Authorization', `Bearer ${itToken}`)
      .send({
        updates: { make: 'Hyundai', chassisVin: newVin, registrationCardNumber: null },
        reason: 'Correction technique carte grise et châssis',
      });
    expect(goodEdit.statusCode).toBe(200);
    expect(goodEdit.body.data.record.make).toBe('Hyundai');
    expect(goodEdit.body.data.record.chassisVin).toBe(newVin);
    expect(goodEdit.body.data.record.registrationCardNumber).toBeNull();
    expect(goodEdit.body.data.traceNumber).toMatch(/^IT-SEC-/);

    const traceRow = await prisma.itSecurityTrace.findUnique({ where: { traceNumber: goodEdit.body.data.traceNumber } });
    expect(traceRow).not.toBeNull();
    expect(traceRow.action).toBe('IT_GLOBAL_EDIT');
    expect(traceRow.targetModule).toBe('vehicle');

    // Clean up via IT global delete (DELETE_DEPENDENCIES on owner cleans vehicle + owner + orphan person)
    const cleanRes = await request(app)
      .post('/api/v1/it/global-data/owner/delete')
      .set('Authorization', `Bearer ${itToken}`)
      .send({
        ids: [owner.id],
        strategy: 'DELETE_DEPENDENCIES',
        reason: 'Nettoyage fixture après test édition',
        confirmText: 'SUPPRIMER',
      });
    expect(cleanRes.statusCode).toBe(200);
    expect(cleanRes.body.data.deletedCount).toBe(1);
    expect(await prisma.person.findUnique({ where: { id: person.id } })).toBeNull();
  });

  // =========================================================================
  // 5. DEPENDENCY STRATEGIES: FAIL_ON_DEPENDENCIES vs DETACH_REFERENCES vs DELETE_DEPENDENCIES
  // =========================================================================
  it('enforces FAIL_ON_DEPENDENCIES, DETACH_REFERENCES, and clean DAG DELETE_DEPENDENCIES with zero orphans', async () => {
    // Validation errors when reason/confirmText missing
    const badReason = await request(app)
      .post('/api/v1/it/global-data/driver/delete')
      .set('Authorization', `Bearer ${itToken}`)
      .send({ ids: ['x'], strategy: 'FAIL_ON_DEPENDENCIES', reason: 'ok', confirmText: 'SUPPRIMER' });
    expect(badReason.statusCode).toBe(400);
    expect(badReason.body.code).toBe('REASON_REQUIRED');

    const badConfirm = await request(app)
      .post('/api/v1/it/global-data/driver/delete')
      .set('Authorization', `Bearer ${itToken}`)
      .send({ ids: ['x'], strategy: 'FAIL_ON_DEPENDENCIES', reason: 'Valid reason 123', confirmText: 'NOPE' });
    expect(badConfirm.statusCode).toBe(400);
    expect(badConfirm.body.code).toBe('CONFIRMATION_REQUIRED');

    // Create Union + Person + Driver + Badge + ValidationRequest + ValidationStep + Document (with temp file)
    const union = await prisma.transportUnion.create({
      data: { code: `UN${uniqueSuffix}`, name: `Syndicat Test ${uniqueSuffix}`, communeId: testCommune.id },
    });

    const person = await prisma.person.create({
      data: {
        firstName: 'DepTest',
        lastName: `Driver${uniqueSuffix}`,
        phoneNumber: `+224627${uniqueSuffix.slice(0, 6)}`,
        communeId: testCommune.id,
      },
    });

    const driver = await prisma.driver.create({
      data: {
        personId: person.id,
        unionId: union.id,
        licenseCategory: 'B',
        status: 'ACTIF',
      },
    });

    const tmpUploadPath = path.resolve(process.cwd(), `tmp_test_doc_${uniqueSuffix}.txt`);
    await fs.writeFile(tmpUploadPath, 'test-file-content');

    const doc = await prisma.document.create({
      data: {
        category: 'PHOTO_PORTRAIT',
        status: 'VALIDE',
        uploadedByUserId: itUser.id,
        personId: person.id,
        originalName: `doc-${uniqueSuffix}.txt`,
        storagePath: tmpUploadPath,
      },
    });

    const badge = await prisma.driverBadge.create({
      data: {
        driverId: driver.id,
        badgeNumber: `KL-2026-12-${uniqueSuffix.slice(0, 5)}`,
        qrPayload: `qr-${uniqueSuffix}`,
        signature: `sig-${uniqueSuffix}`,
        keyId: 'k1',
        expiresAt: new Date(Date.now() + 86400000),
      },
    });

    const rev = await prisma.credentialRevocation.create({
      data: {
        credentialType: 'DRIVER_BADGE',
        credentialId: badge.id,
        serialNumber: badge.badgeNumber,
        revokedByUserId: itUser.id,
        reason: 'Test revocation cleanup',
      },
    });

    const valReq = await prisma.validationRequest.create({
      data: {
        requestNumber: `VAL-${uniqueSuffix}`,
        entityType: 'DRIVER_ENROLMENT',
        targetEntityId: driver.id,
        submitterId: itUser.id,
        currentLevel: 3,
        currentStatus: 'VALIDE',
        communeId: testCommune.id,
      },
    });

    await prisma.validationStep.create({
      data: {
        validationRequestId: valReq.id,
        level: 2,
        reviewerId: itUser.id,
        action: 'APPROVE_FINAL',
        previousStatus: 'SOUMIS_NIVEAU2',
        newStatus: 'VALIDE',
      },
    });

    // 5a. Inspect dependencies
    const inspectRes = await request(app)
      .post('/api/v1/it/global-data/driver/inspect')
      .set('Authorization', `Bearer ${itToken}`)
      .send({ ids: [driver.id] });
    expect(inspectRes.statusCode).toBe(200);
    expect(inspectRes.body.data.items[0].totalDependencies).toBeGreaterThanOrEqual(4);
    expect(inspectRes.body.data.items[0].compatibleStrategies.FAIL_ON_DEPENDENCIES).toBe(false);
    expect(inspectRes.body.data.items[0].compatibleStrategies.DELETE_DEPENDENCIES).toBe(true);

    // 5b. FAIL_ON_DEPENDENCIES must refuse driver deletion cleanly
    const failDel = await request(app)
      .post('/api/v1/it/global-data/driver/delete')
      .set('Authorization', `Bearer ${itToken}`)
      .send({
        ids: [driver.id],
        strategy: 'FAIL_ON_DEPENDENCIES',
        reason: 'Should fail on dependencies',
        confirmText: 'SUPPRIMER',
      });
    expect(failDel.statusCode).toBe(200);
    expect(failDel.body.data.failedCount).toBe(1);
    expect(failDel.body.data.results[0].code).toBe('DEPENDENCIES_EXIST');
    expect(await prisma.driver.findUnique({ where: { id: driver.id } })).not.toBeNull();

    // 5c. DETACH_REFERENCES must refuse driver (required badge), BUT succeed on transportUnion (nullable unionId on driver)
    const failDetachDriver = await request(app)
      .post('/api/v1/it/global-data/driver/delete')
      .set('Authorization', `Bearer ${itToken}`)
      .send({
        ids: [driver.id],
        strategy: 'DETACH_REFERENCES',
        reason: 'Detach insufficient when required children exist',
        confirmText: 'SUPPRIMER',
      });
    expect(failDetachDriver.body.data.results[0].code).toBe('REQUIRED_DEPENDENCIES_EXIST');

    const okDetachUnion = await request(app)
      .post('/api/v1/it/global-data/transportUnion/delete')
      .set('Authorization', `Bearer ${itToken}`)
      .send({
        ids: [union.id],
        strategy: 'DETACH_REFERENCES',
        reason: 'Détacher membres avant suppression syndicat',
        confirmText: 'SUPPRIMER',
      });
    expect(okDetachUnion.body.data.deletedCount).toBe(1);
    expect(okDetachUnion.body.data.results[0].detachedDependencies.drivers).toBe(1);
    const updatedDriverAfterDetach = await prisma.driver.findUnique({ where: { id: driver.id } });
    expect(updatedDriverAfterDetach.unionId).toBeNull();

    // 5d. DELETE_DEPENDENCIES deletes Driver + Badge + Revocation + ValidationRequest + ValidationStep + Document + disk file + orphan Person!
    const okCascadeDriver = await request(app)
      .post('/api/v1/it/global-data/driver/delete')
      .set('Authorization', `Bearer ${itToken}`)
      .send({
        ids: [driver.id],
        strategy: 'DELETE_DEPENDENCIES',
        reason: 'Purge complète conducteur de test sans orphelins',
        confirmText: 'SUPPRIMER',
      });
    expect(okCascadeDriver.statusCode).toBe(200);
    expect(okCascadeDriver.body.data.deletedCount).toBe(1);
    const itemResult = okCascadeDriver.body.data.results[0];
    expect(itemResult.deletedDependencies.driverBadges).toBe(1);
    expect(itemResult.deletedDependencies.credentialRevocations).toBe(1);
    expect(itemResult.deletedDependencies.validationRequests).toBe(1);
    expect(itemResult.deletedDependencies.validationSteps).toBe(1);
    expect(itemResult.deletedDependencies.orphanPersons).toBe(1);
    expect(itemResult.filesRemoved).toBe(1);

    // Zero orphans verified in DB and disk
    expect(await prisma.driver.findUnique({ where: { id: driver.id } })).toBeNull();
    expect(await prisma.driverBadge.findUnique({ where: { id: badge.id } })).toBeNull();
    expect(await prisma.credentialRevocation.findUnique({ where: { id: rev.id } })).toBeNull();
    expect(await prisma.validationRequest.findUnique({ where: { id: valReq.id } })).toBeNull();
    expect(await prisma.document.findUnique({ where: { id: doc.id } })).toBeNull();
    expect(await prisma.person.findUnique({ where: { id: person.id } })).toBeNull();
    await expect(fs.access(tmpUploadPath)).rejects.toThrow();
  });

  // =========================================================================
  // 6. BULK DELETE APPLICATION AUDIT LOGS + IMMUTABLE TRACE + PG TRIGGER CHECK
  // =========================================================================
  it('allows IT bulk deletion of application audit_logs while keeping immutable ItSecurityTrace enforced by PostgreSQL trigger', async () => {
    const a1 = await prisma.auditLog.create({
      data: {
        actorId: itUser.id,
        actorRole: 'IT',
        action: 'TEST_PURGE_LOG_1',
        targetModule: 'SYSTEM',
        reason: 'Old app log 1',
      },
    });
    const a2 = await prisma.auditLog.create({
      data: {
        actorId: itUser.id,
        actorRole: 'IT',
        action: 'TEST_PURGE_LOG_2',
        targetModule: 'SYSTEM',
        reason: 'Old app log 2',
      },
    });

    const bulkRes = await request(app)
      .post('/api/v1/it/global-data/auditLog/delete')
      .set('Authorization', `Bearer ${itToken}`)
      .send({
        ids: [a1.id, a2.id],
        strategy: 'FAIL_ON_DEPENDENCIES',
        reason: 'Purge groupée des logs de test applicatifs',
        confirmText: 'SUPPRIMER',
      });

    expect(bulkRes.statusCode).toBe(200);
    expect(bulkRes.body.data.requestedCount).toBe(2);
    expect(bulkRes.body.data.deletedCount).toBe(2);
    expect(bulkRes.body.data.failedCount).toBe(0);
    expect(bulkRes.body.data.batchTraceNumber).toMatch(/^IT-SEC-/);

    // Application audit logs are gone
    expect(await prisma.auditLog.findUnique({ where: { id: a1.id } })).toBeNull();
    expect(await prisma.auditLog.findUnique({ where: { id: a2.id } })).toBeNull();

    // Independent security traces exist (2 item traces + 1 summary trace) and preserve snapshots!
    const trace1 = await prisma.itSecurityTrace.findFirst({ where: { targetRecordId: a1.id } });
    const trace2 = await prisma.itSecurityTrace.findFirst({ where: { targetRecordId: a2.id } });
    const summaryTrace = await prisma.itSecurityTrace.findUnique({
      where: { traceNumber: bulkRes.body.data.batchTraceNumber },
    });

    expect(trace1).not.toBeNull();
    expect(trace1.action).toBe('IT_BULK_DELETE_ITEM');
    expect(trace1.snapshotBefore.action).toBe('TEST_PURGE_LOG_1');
    expect(trace2).not.toBeNull();
    expect(summaryTrace).not.toBeNull();
    expect(summaryTrace.action).toBe('IT_BULK_DELETE_SUMMARY');

    // Read-only API lists those traces cleanly
    const tracesListRes = await request(app)
      .get(`/api/v1/it/global-data/security-traces?search=${bulkRes.body.data.batchTraceNumber}`)
      .set('Authorization', `Bearer ${itToken}`);
    expect(tracesListRes.statusCode).toBe(200);
    expect(tracesListRes.body.data.items.length).toBeGreaterThanOrEqual(1);

    // Database-level PostgreSQL trigger prevents raw SQL UPDATE / DELETE on it_security_traces!
    await expect(
      prisma.$executeRawUnsafe(`DELETE FROM "it_security_traces" WHERE id = '${trace1.id}'`)
    ).rejects.toThrow();

    await expect(
      prisma.$executeRawUnsafe(`UPDATE "it_security_traces" SET reason = 'FORGED' WHERE id = '${trace1.id}'`)
    ).rejects.toThrow();
  });
});
