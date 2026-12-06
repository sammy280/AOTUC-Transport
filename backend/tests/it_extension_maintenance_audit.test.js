import { jest } from '@jest/globals';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import argon2 from 'argon2';
import app from '../src/app.js';
import config from '../src/config/index.js';
import prisma from '../src/utils/prisma.js';
import { PERMISSIONS, ROLE_PERMISSIONS, hasPermission } from '../src/config/permissions.js';
import ValidationStateMachine from '../src/modules/validation/validation.machine.js';

describe('AOTUC — IT Extension, Web Admin Lifecycle, Global Maintenance Mode & Immutable Audit Log', () => {
  const uniqueSuffix = Date.now().toString().slice(-6);
  const createdIds = {
    users: [],
    persons: [],
    drivers: [],
    owners: [],
    vehicles: [],
    validationRequests: [],
    communeId: null,
    roleIds: {},
  };

  let itUser;
  let itToken;
  let roleTokens = {};
  let nonItUsers = {};
  let testPassword = 'AotucTest!2026';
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
    jest.setTimeout(60000);
    testPasswordHash = await argon2.hash(testPassword);

    // Ensure clean operational state before tests
    await prisma.systemMaintenanceState.updateMany({
      data: { isEnabled: false, expiresAt: null },
    });

    const roles = await prisma.role.findMany();
    for (const r of roles) {
      createdIds.roleIds[r.name] = r.id;
    }

    const commune = await prisma.commune.findFirst();
    createdIds.communeId = commune?.id || null;

    // Ensure an active IT test user exists in isolated test DB
    itUser = await prisma.user.create({
      data: {
        email: `it.ext.${uniqueSuffix}@aotuc.test`,
        phoneNumber: `+224629${uniqueSuffix}1`,
        passwordHash: testPasswordHash,
        firstName: 'Test',
        lastName: 'ControleurIT',
        isActive: true,
        isArchived: false,
        roles: {
          create: [{ roleId: createdIds.roleIds.IT }],
        },
      },
    });
    createdIds.users.push(itUser.id);
    itToken = signToken(itUser, ['IT'], null);

    // Create one real user per non-IT role for end-to-end maintenance & permission tests
    for (let idx = 0; idx < NON_IT_ROLES.length; idx += 1) {
      const roleName = NON_IT_ROLES[idx];
      const needsCommune = ['CHEF_SERVICE', 'AGENT_TERRAIN'].includes(roleName);
      const u = await prisma.user.create({
        data: {
          email: `${roleName.toLowerCase()}.ext.${uniqueSuffix}@aotuc.test`,
          phoneNumber: `+224628${uniqueSuffix}${idx}`,
          passwordHash: testPasswordHash,
          firstName: 'Role',
          lastName: roleName,
          communeId: needsCommune ? createdIds.communeId : null,
          isActive: true,
          isArchived: false,
          roles: {
            create: [{ roleId: createdIds.roleIds[roleName] }],
          },
        },
      });
      createdIds.users.push(u.id);
      nonItUsers[roleName] = u;
      roleTokens[roleName] = signToken(u, [roleName], u.communeId || null);
    }
  });

  afterEach(async () => {
    await prisma.systemMaintenanceState.updateMany({
      data: { isEnabled: false, expiresAt: null },
    });
  });

  afterAll(async () => {
    try {
      await prisma.systemMaintenanceState.updateMany({
        data: { isEnabled: false, expiresAt: null },
      });
      if (createdIds.validationRequests.length > 0) {
        await prisma.validationStep.deleteMany({
          where: { validationRequestId: { in: createdIds.validationRequests } },
        });
        await prisma.validationRequest.deleteMany({
          where: { id: { in: createdIds.validationRequests } },
        });
      }
      if (createdIds.vehicles.length > 0) {
        await prisma.vehicle.deleteMany({
          where: { id: { in: createdIds.vehicles } },
        });
      }
      if (createdIds.drivers.length > 0) {
        await prisma.driver.deleteMany({
          where: { id: { in: createdIds.drivers } },
        });
      }
      if (createdIds.owners.length > 0) {
        await prisma.owner.deleteMany({
          where: { id: { in: createdIds.owners } },
        });
      }
      if (createdIds.persons.length > 0) {
        await prisma.person.deleteMany({
          where: { id: { in: createdIds.persons } },
        });
      }
      if (createdIds.users.length > 0) {
        await prisma.refreshToken.deleteMany({
          where: { userId: { in: createdIds.users } },
        });
        await prisma.userRole.deleteMany({
          where: { userId: { in: createdIds.users } },
        });
        await prisma.user.deleteMany({
          where: { id: { in: createdIds.users } },
        });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  // =========================================================================
  // 1. PERMISSIONS MATRIX & NON-REGRESSION ON OTHER ROLES
  // =========================================================================
  test('1. IT role grants extended permissions while other 7 roles keep exact boundaries', async () => {
    const expectedItPerms = [
      PERMISSIONS.USERS_CREATE,
      PERMISSIONS.USERS_UPDATE,
      PERMISSIONS.USERS_ARCHIVE,
      PERMISSIONS.USERS_RESTORE,
      PERMISSIONS.USERS_DELETE,
      PERMISSIONS.RECORDS_ARCHIVE,
      PERMISSIONS.RECORDS_RESTORE,
      PERMISSIONS.RECORDS_DELETE,
      PERMISSIONS.MAINTENANCE_MANAGE,
      PERMISSIONS.APPLICATIONS_REVIEW_L2,
      PERMISSIONS.APPLICATIONS_APPROVE_L2,
      PERMISSIONS.APPLICATIONS_APPROVE_L3,
      PERMISSIONS.CREDENTIALS_ISSUE,
      PERMISSIONS.TICKETS_SELL,
      PERMISSIONS.TRANSACTIONS_REVERSE,
      PERMISSIONS.MISSION_REPORTS_REVIEW,
      PERMISSIONS.FIELD_RECEIPTS_READ,
    ];

    for (const perm of expectedItPerms) {
      expect(perm).toBeTruthy();
      expect(hasPermission(['IT'], perm)).toBe(true);
    }

    for (const roleName of NON_IT_ROLES) {
      expect(hasPermission([roleName], PERMISSIONS.MAINTENANCE_MANAGE)).toBe(false);
      expect(hasPermission([roleName], PERMISSIONS.RECORDS_ARCHIVE)).toBe(false);
      expect(hasPermission([roleName], PERMISSIONS.RECORDS_DELETE)).toBe(false);
      expect(hasPermission([roleName], PERMISSIONS.USERS_ARCHIVE)).toBe(false);
    }

    // Non-IT roles attempting IT maintenance endpoint must get 403 ACCESS_DENIED
    const deniedRes = await request(app)
      .post('/api/v1/it/maintenance/enable')
      .set('Authorization', `Bearer ${roleTokens.DIRECTOR}`)
      .send({ message: 'Tentative non IT', reason: 'Test' });
    expect(deniedRes.status).toBe(403);
  });

  // =========================================================================
  // 2. IT VALIDATION L2 & L3 PRESERVING REAL IT IDENTITY
  // =========================================================================
  test('2. IT performs L2 FORWARD_TO_L3 and L3 APPROVE_FINAL using its own real IT identity', async () => {
    expect(
      ValidationStateMachine.evaluate({
        currentStatus: 'SOUMIS_NIVEAU2',
        action: 'FORWARD_TO_L3',
        reviewerUser: { id: itUser.id, roles: ['IT'], communeId: null },
        submitterId: nonItUsers.AGENT_TERRAIN.id,
        comment: 'Avis technique IT niveau 2',
        requestCommuneId: createdIds.communeId,
      })
    ).toEqual({ newStatus: 'EN_ATTENTE_NIVEAU3', newLevel: 3 });

    expect(
      ValidationStateMachine.evaluate({
        currentStatus: 'EN_ATTENTE_NIVEAU3',
        action: 'APPROVE_FINAL',
        reviewerUser: { id: itUser.id, roles: ['IT'], communeId: null },
        submitterId: nonItUsers.AGENT_TERRAIN.id,
        comment: 'Approbation finale IT',
        requestCommuneId: createdIds.communeId,
      })
    ).toEqual({ newStatus: 'VALIDE', newLevel: 3 });

    expect(() =>
      ValidationStateMachine.evaluate({
        currentStatus: 'SOUMIS_NIVEAU2',
        action: 'FORWARD_TO_L3',
        reviewerUser: { id: nonItUsers.AGENT_TERRAIN.id, roles: ['AGENT_TERRAIN'], communeId: createdIds.communeId },
        submitterId: 'other-submitter',
        comment: 'Non autorisé',
        requestCommuneId: createdIds.communeId,
      })
    ).toThrow();

    const person = await prisma.person.create({
      data: {
        firstName: 'Mamadou',
        lastName: `TestITVal${uniqueSuffix}`,
        nin: `NINVAL${uniqueSuffix}`,
        phoneNumber: `+224621${uniqueSuffix}1`,
        communeId: createdIds.communeId,
      },
    });
    createdIds.persons.push(person.id);

    const driver = await prisma.driver.create({
      data: {
        personId: person.id,
        drivingLicenseNumber: `PRM-IT-${uniqueSuffix}`,
        licenseCategory: 'B',
        status: 'EN_ATTENTE_VALIDATION',
      },
    });
    createdIds.drivers.push(driver.id);

    const vr = await prisma.validationRequest.create({
      data: {
        requestNumber: `VR-IT-${uniqueSuffix}`,
        entityType: 'DRIVER_ENROLMENT',
        targetEntityId: driver.id,
        submitterId: nonItUsers.AGENT_TERRAIN.id,
        communeId: createdIds.communeId,
        currentStatus: 'SOUMIS_NIVEAU2',
        currentLevel: 2,
      },
    });
    createdIds.validationRequests.push(vr.id);

    // IT Level 2 FORWARD_TO_L3
    const recRes = await request(app)
      .post(`/api/v1/validation/requests/${vr.id}/transition`)
      .set('Authorization', `Bearer ${itToken}`)
      .send({
        action: 'FORWARD_TO_L3',
        comment: 'Avis favorable technique IT niveau 2',
      });
    expect(recRes.status).toBe(200);
    expect(recRes.body.data.currentStatus).toBe('EN_ATTENTE_NIVEAU3');
    expect(recRes.body.data.steps[0].reviewerId).toBe(itUser.id);
    expect(recRes.body.data.steps[0].reviewer.roles.some((r) => r.role.name === 'IT')).toBe(true);

    // IT Level 3 APPROVE_FINAL
    const appRes = await request(app)
      .post(`/api/v1/validation/requests/${vr.id}/transition`)
      .set('Authorization', `Bearer ${itToken}`)
      .send({
        action: 'APPROVE_FINAL',
        comment: 'Approbation finale directe par rôle IT',
      });
    expect(appRes.status).toBe(200);
    expect(appRes.body.data.currentStatus).toBe('VALIDE');
    expect(appRes.body.data.steps[0].reviewerId).toBe(itUser.id);

    const auditEntry = await prisma.auditLog.findFirst({
      where: {
        actorId: itUser.id,
        targetRecordId: vr.id,
        action: 'IT_VALIDATION_APPROVE_FINAL',
      },
      orderBy: { timestamp: 'desc' },
    });
    expect(auditEntry).not.toBeNull();
    expect(auditEntry.actorRole).toBe('IT');
    expect(auditEntry.outcome).toBe('SUCCESS');
  });

  // =========================================================================
  // 3. USER & RECORD ARCHIVE / RESTORE / SAFE PERMANENT DELETE
  // =========================================================================
  test('3. User lifecycle: archive preserves data & blocks login, restore re-enables, self-delete blocked', async () => {
    // 3a. Create disposable user via API
    const createRes = await request(app)
      .post('/api/v1/users')
      .set('Authorization', `Bearer ${itToken}`)
      .send({
        firstName: 'Disposable',
        lastName: `Lifecycle${uniqueSuffix}`,
        email: `disp.${uniqueSuffix}@aotuc.test`,
        phoneNumber: `+224627${uniqueSuffix}9`,
        password: testPassword,
        role: 'AGENT_TERRAIN',
        communeId: createdIds.communeId,
      });
    expect(createRes.status).toBe(201);
    const disposableId = createRes.body.data.id;
    createdIds.users.push(disposableId);

    // 3b. Update user info + roles via PATCH /api/v1/users/:id
    const updateRes = await request(app)
      .patch(`/api/v1/users/${disposableId}`)
      .set('Authorization', `Bearer ${itToken}`)
      .send({
        firstName: 'Updated',
        lastName: `Lifecycle${uniqueSuffix}`,
        phoneNumber: `+224627${uniqueSuffix}9`,
        email: `disp.${uniqueSuffix}@aotuc.test`,
        role: 'CHEF_SERVICE',
        communeId: createdIds.communeId,
      });
    expect(updateRes.status).toBe(200);
    expect(updateRes.body.data.roles).toContain('CHEF_SERVICE');

    // 3c. Dependencies pre-check
    const depRes = await request(app)
      .get(`/api/v1/it/users/${disposableId}/dependencies`)
      .set('Authorization', `Bearer ${itToken}`);
    expect(depRes.status).toBe(200);
    expect(depRes.body.data.user.id).toBe(disposableId);
    expect(depRes.body.data.canHardDelete).toBe(true);

    // 3d. Archive user cleanly
    const archRes = await request(app)
      .post(`/api/v1/it/users/${disposableId}/archive`)
      .set('Authorization', `Bearer ${itToken}`)
      .send({ reason: 'Suspension administrative temporaire de test' });
    expect(archRes.status).toBe(200);
    expect(archRes.body.data.isArchived).toBe(true);

    // Default /users list excludes archived user; archivedOnly=true (IT) includes it
    const listActive = await request(app)
      .get('/api/v1/users?limit=200')
      .set('Authorization', `Bearer ${itToken}`);
    expect(listActive.status).toBe(200);
    expect(listActive.body.items.some((u) => u.id === disposableId)).toBe(false);

    const listArchived = await request(app)
      .get('/api/v1/users?archivedOnly=true&limit=200')
      .set('Authorization', `Bearer ${itToken}`);
    expect(listArchived.status).toBe(200);
    expect(listArchived.body.items.some((u) => u.id === disposableId)).toBe(true);

    // Archived user login must be rejected with ACCOUNT_ARCHIVED
    const archivedLoginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({
        identifier: `disp.${uniqueSuffix}@aotuc.test`,
        password: testPassword,
      });
    expect(archivedLoginRes.status).toBe(403);
    expect(archivedLoginRes.body.code).toBe('ACCOUNT_ARCHIVED');

    // Existing token of archived user is rejected in authMiddleware
    const staleToken = signToken({ id: disposableId }, ['CHEF_SERVICE'], createdIds.communeId);
    const staleMeRes = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${staleToken}`);
    expect(staleMeRes.status).toBe(401);
    expect(['ACCOUNT_ARCHIVED', 'ACCOUNT_DEACTIVATED']).toContain(staleMeRes.body.code);

    // 3e. Restore user cleanly & verify login works again
    const restoreRes = await request(app)
      .post(`/api/v1/it/users/${disposableId}/restore`)
      .set('Authorization', `Bearer ${itToken}`)
      .send({ reason: 'Réactivation après vérification' });
    expect(restoreRes.status).toBe(200);
    expect(restoreRes.body.data.isArchived).toBe(false);

    const restoredLoginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({
        identifier: `disp.${uniqueSuffix}@aotuc.test`,
        password: testPassword,
      });
    expect(restoredLoginRes.status).toBe(200);

    // 3f. Wrong confirmation text rejected; SUPPRIMER on user who now has login AuditLog is refused with 409!
    const wrongConfirmRes = await request(app)
      .delete(`/api/v1/it/users/${disposableId}`)
      .set('Authorization', `Bearer ${itToken}`)
      .send({ reason: 'Suppression de test', confirmText: 'DELETE' });
    expect(wrongConfirmRes.status).toBe(400);
    expect(wrongConfirmRes.body.code).toBe('CONFIRM_TEXT_REQUIRED');

    const conflictAfterLoginRes = await request(app)
      .delete(`/api/v1/it/users/${disposableId}`)
      .set('Authorization', `Bearer ${itToken}`)
      .send({ reason: 'Tentative suppression compte ayant un journal de connexion', confirmText: 'SUPPRIMER' });
    expect(conflictAfterLoginRes.status).toBe(409);
    expect(conflictAfterLoginRes.body.code).toBe('HISTORICAL_INTEGRITY_CONFLICT');
    expect(conflictAfterLoginRes.body.details.recommendArchive).toBe(true);

    // 3g. A genuinely unused user with 0 audit/operational dependencies CAN be permanently deleted cleanly
    const cleanCreateRes = await request(app)
      .post('/api/v1/users')
      .set('Authorization', `Bearer ${itToken}`)
      .send({
        firstName: 'Unused',
        lastName: `CleanDelete${uniqueSuffix}`,
        email: `unused.${uniqueSuffix}@aotuc.test`,
        phoneNumber: `+224627${uniqueSuffix}8`,
        password: testPassword,
        role: 'AGENT_TERRAIN',
        communeId: createdIds.communeId,
      });
    expect(cleanCreateRes.status).toBe(201);
    const unusedId = cleanCreateRes.body.data.id;

    const delRes = await request(app)
      .delete(`/api/v1/it/users/${unusedId}`)
      .set('Authorization', `Bearer ${itToken}`)
      .send({ reason: 'Suppression définitive compte test sans historique', confirmText: 'SUPPRIMER' });
    expect(delRes.status).toBe(200);

    // 3g. Self-delete & self-archive blocked for connected IT account
    const selfArchiveRes = await request(app)
      .post(`/api/v1/it/users/${itUser.id}/archive`)
      .set('Authorization', `Bearer ${itToken}`)
      .send({ reason: 'Auto archivage interdit' });
    expect(selfArchiveRes.status).toBe(400);

    const selfDeleteRes = await request(app)
      .delete(`/api/v1/it/users/${itUser.id}`)
      .set('Authorization', `Bearer ${itToken}`)
      .send({ reason: 'Auto suppression interdite', confirmText: 'SUPPRIMER' });
    expect([400, 403, 409]).toContain(selfDeleteRes.status);
  }, 45000);

  test('4. Historical integrity guard refuses permanent delete when validation history exists, but allows archive/restore and clean delete', async () => {
    // Driver created in test #2 has ValidationRequest history -> permanent delete must refuse with 409
    const driverIdWithHistory = createdIds.drivers[0];
    expect(driverIdWithHistory).toBeTruthy();

    const depsHistoryRes = await request(app)
      .get(`/api/v1/it/records/driver/${driverIdWithHistory}/dependencies`)
      .set('Authorization', `Bearer ${itToken}`);
    expect(depsHistoryRes.status).toBe(200);
    expect(depsHistoryRes.body.data.canHardDelete).toBe(false);
    expect(depsHistoryRes.body.data.blockingReasons.length).toBeGreaterThan(0);

    const blockedDeleteRes = await request(app)
      .delete(`/api/v1/it/records/driver/${driverIdWithHistory}`)
      .set('Authorization', `Bearer ${itToken}`)
      .send({ reason: 'Tentative suppression dossier historique', confirmText: 'SUPPRIMER' });
    expect(blockedDeleteRes.status).toBe(409);
    expect(blockedDeleteRes.body.code).toBe('HISTORICAL_INTEGRITY_CONFLICT');
    expect(blockedDeleteRes.body.details.recommendArchive).toBe(true);

    // Archiving & restoring that historical driver works losslessly
    const archiveDriverRes = await request(app)
      .post(`/api/v1/it/records/driver/${driverIdWithHistory}/archive`)
      .set('Authorization', `Bearer ${itToken}`)
      .send({ reason: 'Archivage dossier historique' });
    expect(archiveDriverRes.status).toBe(200);
    expect(archiveDriverRes.body.data.isArchived).toBe(true);

    const restoreDriverRes = await request(app)
      .post(`/api/v1/it/records/driver/${driverIdWithHistory}/restore`)
      .set('Authorization', `Bearer ${itToken}`)
      .send({ reason: 'Restauration dossier historique' });
    expect(restoreDriverRes.status).toBe(200);
    expect(restoreDriverRes.body.data.isArchived).toBe(false);

    // Clean disposable owner without dependencies can be permanently deleted
    const cleanPerson = await prisma.person.create({
      data: {
        firstName: 'CleanOwner',
        lastName: `Disposable${uniqueSuffix}`,
        nin: `NINOWN${uniqueSuffix}`,
        phoneNumber: `+224626${uniqueSuffix}3`,
        communeId: createdIds.communeId,
      },
    });
    createdIds.persons.push(cleanPerson.id);

    const cleanOwner = await prisma.owner.create({
      data: {
        personId: cleanPerson.id,
        ownerType: 'INDIVIDU',
      },
    });
    createdIds.owners.push(cleanOwner.id);

    const cleanDelRes = await request(app)
      .delete(`/api/v1/it/records/owner/${cleanOwner.id}`)
      .set('Authorization', `Bearer ${itToken}`)
      .send({ reason: 'Doublon propriétaire sans historique', confirmText: 'SUPPRIMER' });
    expect(cleanDelRes.status).toBe(200);
    createdIds.owners = createdIds.owners.filter((id) => id !== cleanOwner.id);
  });

  // =========================================================================
  // 5. GLOBAL MAINTENANCE MODE (ALL 7 NON-IT ROLES BLOCKED, IT ALLOWED, AUTO-EXPIRY)
  // =========================================================================
  test('5. Global Maintenance Mode blocks ALL 7 non-IT roles everywhere, keeps IT operational, and auto-expires', async () => {
    // 5a. Enable maintenance
    const futureExpiry = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const enableRes = await request(app)
      .post('/api/v1/it/maintenance/enable')
      .set('Authorization', `Bearer ${itToken}`)
      .send({
        message: 'Maintenance technique planifiée AOTUC (migration PostgreSQL).',
        reason: 'Mise à niveau sécurité et indexation',
        expiresAt: futureExpiry,
      });
    expect(enableRes.status).toBe(200);
    expect(enableRes.body.data.state.isEnabled).toBe(true);

    // Public status reflects MAINTENANCE
    const statusRes = await request(app).get('/api/v1/system/maintenance-status');
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.data.isEnabled).toBe(true);

    // 5b. ALL 7 non-IT roles receive 503 MAINTENANCE_MODE on protected API routes AND login
    for (const roleName of NON_IT_ROLES) {
      const meBlocked = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${roleTokens[roleName]}`);
      expect(meBlocked.status).toBe(503);
      expect(meBlocked.body.code).toBe('MAINTENANCE_MODE');

      const regBlocked = await request(app)
        .get('/api/v1/registration/drivers')
        .set('Authorization', `Bearer ${roleTokens[roleName]}`);
      expect(regBlocked.status).toBe(503);
      expect(regBlocked.body.code).toBe('MAINTENANCE_MODE');

      const loginBlocked = await request(app)
        .post('/api/v1/auth/login')
        .send({
          identifier: nonItUsers[roleName].email,
          password: testPassword,
        });
      expect(loginBlocked.status).toBe(503);
      expect(loginBlocked.body.code).toBe('MAINTENANCE_MODE');
    }

    // 5c. IT remains completely operational (login, protected API, extend, history)
    const itLogin = await request(app)
      .post('/api/v1/auth/login')
      .send({
        identifier: itUser.email,
        password: testPassword,
      });
    expect(itLogin.status).toBe(200);

    const itRefreshToken = itLogin.body.data.refreshToken;
    expect(itRefreshToken).toBeTruthy();

    // Non-IT refresh must return 503 MAINTENANCE_MODE; wait — test invalid refresh token for non-IT or valid IT refresh
    const itMe = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${itToken}`);
    expect(itMe.status).toBe(200);

    const extendedExpiry = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    const extendRes = await request(app)
      .post('/api/v1/it/maintenance/extend')
      .set('Authorization', `Bearer ${itToken}`)
      .send({
        expiresAt: extendedExpiry,
        reason: 'Prolongation vérification index',
      });
    expect(extendRes.status).toBe(200);
    expect(extendRes.body.data.state.isEnabled).toBe(true);

    // 5d. Simulate automatic expiration when expiresAt is reached in DB
    await prisma.systemMaintenanceState.updateMany({
      data: { expiresAt: new Date(Date.now() - 5000) },
    });

    const expiredCheck = await request(app).get('/api/v1/system/maintenance-status');
    expect(expiredCheck.status).toBe(200);
    expect(expiredCheck.body.data.isEnabled).toBe(false);
    expect(expiredCheck.body.data.status).toBe('OPERATIONAL');

    // Non-IT role works immediately again after automatic expiration!
    const dirMeAfter = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${roleTokens.DIRECTOR}`);
    expect(dirMeAfter.status).toBe(200);

    const expiredAudit = await prisma.auditLog.findFirst({
      where: { action: 'MAINTENANCE_EXPIRED' },
      orderBy: { timestamp: 'desc' },
    });
    expect(expiredAudit).not.toBeNull();

    // 5e. Re-enable & explicit disable logs MAINTENANCE_DISABLED
    const reEnableRes = await request(app)
      .post('/api/v1/it/maintenance/enable')
      .set('Authorization', `Bearer ${itToken}`)
      .send({ message: 'Re-test manuel maintenance', reason: 'Vérification désactivation manuelle' });
    expect(reEnableRes.status).toBe(200);

    const disableRes = await request(app)
      .post('/api/v1/it/maintenance/disable')
      .set('Authorization', `Bearer ${itToken}`)
      .send({ reason: 'Fin intervention technique' });
    expect(disableRes.status).toBe(200);
    expect(disableRes.body.data.state.isEnabled).toBe(false);
  }, 60000);

  // =========================================================================
  // 6. GLOBAL AUDIT LOG IMMUTABILITY, FILTERS & PDF / XLSX / CSV EXPORTS
  // =========================================================================
  test('6. Global Audit Log captures multi-role activity, exports CSV/XLSX/PDF, and blocks ALL mutations (HTTP & SQL console)', async () => {
    // Query logs as IT and verify filters
    const listRes = await request(app)
      .get('/api/v1/audit/logs?limit=25')
      .set('Authorization', `Bearer ${itToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.items.length).toBeGreaterThan(0);

    const sampleLog = listRes.body.items[0];
    const detailRes = await request(app)
      .get(`/api/v1/audit/logs/${sampleLog.id}`)
      .set('Authorization', `Bearer ${itToken}`);
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.data.id).toBe(sampleLog.id);

    // Filter by actorRole=IT
    const itFiltered = await request(app)
      .get('/api/v1/audit/logs?actorRole=IT&limit=10')
      .set('Authorization', `Bearer ${itToken}`);
    expect(itFiltered.status).toBe(200);
    expect(itFiltered.body.items.length).toBeGreaterThan(0);
    expect(
      itFiltered.body.items.every((item) =>
        String(item.actorRole || '')
          .split(',')
          .map((s) => s.trim())
          .includes('IT')
      )
    ).toBe(true);

    // Exports: CSV, XLSX (PK zip header), PDF (%PDF- header)
    const csvRes = await request(app)
      .get('/api/v1/audit/export?format=csv')
      .set('Authorization', `Bearer ${itToken}`);
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers['content-type']).toContain('text/csv');

    const binaryParser = (res, callback) => {
      res.setEncoding('binary');
      let data = '';
      res.on('data', (chunk) => {
        data += chunk;
      });
      res.on('end', () => {
        callback(null, Buffer.from(data, 'binary'));
      });
    };

    const xlsxRes = await request(app)
      .get('/api/v1/audit/export?format=xlsx')
      .set('Authorization', `Bearer ${itToken}`)
      .buffer(true)
      .parse(binaryParser);
    expect(xlsxRes.status).toBe(200);
    expect(xlsxRes.headers['content-type']).toContain('spreadsheetml.sheet');
    expect(Buffer.from(xlsxRes.body).subarray(0, 2).toString('utf8')).toBe('PK');

    const pdfRes = await request(app)
      .get('/api/v1/audit/export?format=pdf')
      .set('Authorization', `Bearer ${itToken}`)
      .buffer(true)
      .parse(binaryParser);
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers['content-type']).toContain('application/pdf');
    expect(Buffer.from(pdfRes.body).subarray(0, 5).toString('utf8')).toBe('%PDF-');

    // Immutability at HTTP layer: even IT gets 405 AUDIT_LOG_IMMUTABLE
    const delAudit = await request(app)
      .delete(`/api/v1/audit/logs/${sampleLog.id}`)
      .set('Authorization', `Bearer ${itToken}`);
    expect(delAudit.status).toBe(405);
    expect(delAudit.body.code).toBe('AUDIT_LOG_IMMUTABLE');

    const patchAudit = await request(app)
      .patch(`/api/v1/audit/logs/${sampleLog.id}`)
      .set('Authorization', `Bearer ${itToken}`)
      .send({ outcome: 'FAILURE' });
    expect(patchAudit.status).toBe(405);

    // Immutability inside IT SQL Console: cannot DELETE/UPDATE audit_logs or financial_ledger_entries
    const sqlAuditDel = await request(app)
      .post('/api/v1/it/query')
      .set('Authorization', `Bearer ${itToken}`)
      .send({
        query: 'DELETE FROM audit_logs WHERE 1=0;',
        reason: 'Test protection immuabilité audit SQL',
        requireConfirmation: true,
      });
    expect(sqlAuditDel.status).toBe(403);
    expect(sqlAuditDel.body.code).toBe('IMMUTABLE_AUDIT_OR_LEDGER_PROTECTED');

    const sqlLedgerUpd = await request(app)
      .post('/api/v1/it/query')
      .set('Authorization', `Bearer ${itToken}`)
      .send({
        query: 'UPDATE financial_ledger_entries SET amount_gnf = 0 WHERE 1=0;',
        reason: 'Test protection immuabilité registre financier',
        requireConfirmation: true,
      });
    expect(sqlLedgerUpd.status).toBe(403);
    expect(sqlLedgerUpd.body.code).toBe('IMMUTABLE_AUDIT_OR_LEDGER_PROTECTED');
  }, 45000);
});
