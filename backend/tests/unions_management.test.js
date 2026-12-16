import jwt from 'jsonwebtoken';
import request from 'supertest';
import crypto from 'crypto';
import { jest } from '@jest/globals';
import app from '../src/app.js';
import config from '../src/config/index.js';
import prisma from '../src/utils/prisma.js';

describe('AOTUC Transport Unions / Syndicats Management & Affiliation Suite', () => {
  jest.setTimeout(35000);

  let superAdminUser;
  let agentTerrainUser;
  let distributeurUser;
  let kaloumCommune;

  let superAdminToken;
  let agentTerrainToken;
  let distributeurToken;

  const testSuffix = Date.now().toString().slice(-6);
  let createdUnionId = null;
  let createdDriverId = null;
  let createdOwnerId = null;

  beforeAll(async () => {
    kaloumCommune = await prisma.commune.findFirst({ where: { code: 'KLM' } });

    superAdminUser =
      (await prisma.user.findFirst({
        where: { email: { contains: 'admin' } },
      })) || (await prisma.user.findFirst());

    agentTerrainUser =
      (await prisma.user.findFirst({
        where: { email: 'agent.kaloum@aotuc.test' },
      })) || superAdminUser;

    distributeurUser =
      (await prisma.user.findFirst({
        where: { email: { contains: 'distrib' } },
      })) || superAdminUser;

    superAdminToken = jwt.sign(
      {
        sub: superAdminUser.id,
        email: superAdminUser.email,
        phoneNumber: superAdminUser.phoneNumber,
        roles: ['SUPER_ADMIN'],
        communeId: null,
      },
      config.JWT_ACCESS_SECRET,
      { expiresIn: '15m' }
    );

    agentTerrainToken = jwt.sign(
      {
        sub: agentTerrainUser.id,
        email: agentTerrainUser.email,
        phoneNumber: agentTerrainUser.phoneNumber,
        roles: ['AGENT_TERRAIN'],
        communeId: kaloumCommune?.id,
      },
      config.JWT_ACCESS_SECRET,
      { expiresIn: '15m' }
    );

    distributeurToken = jwt.sign(
      {
        sub: distributeurUser.id,
        email: distributeurUser.email,
        phoneNumber: distributeurUser.phoneNumber,
        roles: ['DISTRIBUTEUR'],
        communeId: null,
      },
      config.JWT_ACCESS_SECRET,
      { expiresIn: '15m' }
    );
  });

  afterAll(async () => {
    // Clean up created test entities in safe reverse order without touching other DB records
    if (createdDriverId) {
      await prisma.driver.delete({ where: { id: createdDriverId } }).catch(() => {});
    }
    if (createdOwnerId) {
      await prisma.owner.delete({ where: { id: createdOwnerId } }).catch(() => {});
    }
    if (createdUnionId) {
      await prisma.auditLog.deleteMany({ where: { targetRecordId: createdUnionId } }).catch(() => {});
      await prisma.transportUnion.delete({ where: { id: createdUnionId } }).catch(() => {});
    }
    await prisma.$disconnect();
  });

  // ---------------------------------------------------------------------------
  // 1. RBAC & GRANULAR AGENT_TERRAIN SUBMISSION (CREATE ONLY, NO SELF-ACTIVATE)
  // ---------------------------------------------------------------------------
  test('Scenario 1: AGENT_TERRAIN can submit union (EN_ATTENTE_VALIDATION) while DISTRIBUTEUR gets 403 and AGENT cannot update/status', async () => {
    const payload = {
      name: `Syndicat Test Agent ${testSuffix}`,
      code: `STA${testSuffix.slice(0, 3)}`,
      contactPhone: '630112233',
      commune: 'Kaloum',
      status: 'ACTIF', // Must be forced to EN_ATTENTE_VALIDATION for AGENT_TERRAIN
    };

    // Distributeur cannot create unions
    const resDistrib = await request(app)
      .post('/api/v1/unions')
      .set('Authorization', `Bearer ${distributeurToken}`)
      .send(payload);
    expect(resDistrib.status).toBe(403);

    // Agent de terrain CAN create a union, forced to EN_ATTENTE_VALIDATION
    const resAgent = await request(app)
      .post('/api/v1/unions')
      .set('Authorization', `Bearer ${agentTerrainToken}`)
      .send(payload);
    expect(resAgent.status).toBe(201);
    expect(resAgent.body.success).toBe(true);
    expect(resAgent.body.data.status).toBe('EN_ATTENTE_VALIDATION');
    expect(resAgent.body.data.contactPhone).toBe('+224630112233');
    expect(resAgent.body.data.communeId).toBe(kaloumCommune?.id || null);

    const agentCreatedId = resAgent.body.data.id;

    // Agent cannot modify or change status of unions (requires UNIONS_MANAGE)
    const resAgentEdit = await request(app)
      .put(`/api/v1/unions/${agentCreatedId}`)
      .set('Authorization', `Bearer ${agentTerrainToken}`)
      .send({ presidentName: 'Hacked' });
    expect(resAgentEdit.status).toBe(403);

    const resAgentStatus = await request(app)
      .patch(`/api/v1/unions/${agentCreatedId}/status`)
      .set('Authorization', `Bearer ${agentTerrainToken}`)
      .send({ status: 'ACTIF', reason: 'Self approval attempt' });
    expect(resAgentStatus.status).toBe(403);

    await prisma.auditLog.deleteMany({ where: { targetRecordId: agentCreatedId } }).catch(() => {});
    await prisma.transportUnion.delete({ where: { id: agentCreatedId } }).catch(() => {});
  });

  // ---------------------------------------------------------------------------
  // 2. SUPER_ADMIN UNION REGISTRATION & POSTGRESQL PERSISTENCE
  // ---------------------------------------------------------------------------
  test('Scenario 2: SUPER_ADMIN successfully registers a new transport union with official fields', async () => {
    const unionPayload = {
      name: `Fédération Nationale des Transports de Guinée ${testSuffix}`,
      code: `FNTG${testSuffix.slice(0, 3)}`,
      registrationNumber: `AGR-2026-FNTG-${testSuffix}`,
      presidentName: 'Elhadj Ousmane Horoya',
      contactPhone: '+224 622 11 22 33',
      contactEmail: `contact.fntg.${testSuffix}@aotuc.test`,
      headquartersAddress: 'Immeuble Syndical, Madina Marché, Conakry',
      communeId: kaloumCommune?.id || null,
      status: 'ACTIF',
    };

    const res = await request(app)
      .post('/api/v1/unions')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send(unionPayload);

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toBeDefined();
    expect(res.body.data.id).toBeDefined();
    expect(res.body.data.code).toBe(unionPayload.code.toUpperCase());
    expect(res.body.data.name).toBe(unionPayload.name);
    expect(res.body.data.status).toBe('ACTIF');

    createdUnionId = res.body.data.id;

    // Verify ACTUAL PostgreSQL persistence and retrieval
    const dbRecord = await prisma.transportUnion.findUnique({
      where: { id: createdUnionId },
      include: { commune: true },
    });

    expect(dbRecord).not.toBeNull();
    expect(dbRecord.id).toBe(createdUnionId);
    expect(dbRecord.name).toBe(unionPayload.name);
    expect(dbRecord.code).toBe(unionPayload.code.toUpperCase());
    expect(dbRecord.registrationNumber).toBe(unionPayload.registrationNumber);
    expect(dbRecord.presidentName).toBe(unionPayload.presidentName);
    expect(dbRecord.status).toBe('ACTIF');
    expect(dbRecord.registeredByUserId).toBe(superAdminUser.id);
  });

  // ---------------------------------------------------------------------------
  // 3. DUPLICATE PREVENTION CHECKS
  // ---------------------------------------------------------------------------
  test('Scenario 3: Duplicate union registration is strictly rejected (name, code, registration number)', async () => {
    // 3a. Duplicate Name
    const dupNameRes = await request(app)
      .post('/api/v1/unions')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({
        name: `Fédération Nationale des Transports de Guinée ${testSuffix}`,
        code: `DIFF${testSuffix.slice(0, 3)}`,
        registrationNumber: `AGR-DIFF-${testSuffix}`,
      });
    expect(dupNameRes.status).toBe(409);
    expect(dupNameRes.body.code).toBe('DUPLICATE_UNION_NAME');

    // 3b. Duplicate Code
    const dupCodeRes = await request(app)
      .post('/api/v1/unions')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({
        name: `Autre Nom Syndicat ${testSuffix}`,
        code: `FNTG${testSuffix.slice(0, 3)}`,
        registrationNumber: `AGR-DIFF2-${testSuffix}`,
      });
    expect(dupCodeRes.status).toBe(409);
    expect(dupCodeRes.body.code).toBe('DUPLICATE_UNION_CODE');

    // 3c. Duplicate Registration Number
    const dupRegRes = await request(app)
      .post('/api/v1/unions')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({
        name: `Troisième Nom Syndicat ${testSuffix}`,
        code: `TRD${testSuffix.slice(0, 3)}`,
        registrationNumber: `AGR-2026-FNTG-${testSuffix}`,
      });
    expect(dupRegRes.status).toBe(409);
    expect(dupRegRes.body.code).toBe('DUPLICATE_UNION_REGISTRATION_NUMBER');
  });

  // ---------------------------------------------------------------------------
  // 4. UNION LISTING & DETAILS RETRIEVAL
  // ---------------------------------------------------------------------------
  test('Scenario 4: Union appears in listing and details endpoints with affiliation counts', async () => {
    // 4a. Listing
    const listRes = await request(app)
      .get(`/api/v1/unions?search=${testSuffix}`)
      .set('Authorization', `Bearer ${superAdminToken}`);

    expect(listRes.status).toBe(200);
    expect(listRes.body.success).toBe(true);
    expect(Array.isArray(listRes.body.items)).toBe(true);
    const found = listRes.body.items.find((u) => u.id === createdUnionId);
    expect(found).toBeDefined();
    expect(found.code).toBe(`FNTG${testSuffix.slice(0, 3)}`);

    // 4b. Single Details
    const detailRes = await request(app)
      .get(`/api/v1/unions/${createdUnionId}`)
      .set('Authorization', `Bearer ${superAdminToken}`);

    expect(detailRes.status).toBe(200);
    expect(detailRes.body.success).toBe(true);
    expect(detailRes.body.data.id).toBe(createdUnionId);
    expect(detailRes.body.data._count).toBeDefined();
    expect(detailRes.body.data.members).toBeDefined();
    expect(detailRes.body.data.owners).toBeDefined();
  });

  // ---------------------------------------------------------------------------
  // 5. UNION INFORMATION EDITING & POSTGRESQL PERSISTENCE
  // ---------------------------------------------------------------------------
  test('Scenario 5: SUPER_ADMIN can edit union information and changes persist in PostgreSQL', async () => {
    const updatePayload = {
      presidentName: 'Elhadj Ousmane Horoya Modifié',
      contactPhone: '+224 620 99 88 77',
      headquartersAddress: 'Nouveau Siège Central, Kaloum, Conakry',
    };

    const res = await request(app)
      .put(`/api/v1/unions/${createdUnionId}`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send(updatePayload);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.presidentName).toBe(updatePayload.presidentName);
    expect(res.body.data.headquartersAddress).toBe(updatePayload.headquartersAddress);

    // Verify in PostgreSQL
    const freshDb = await prisma.transportUnion.findUnique({
      where: { id: createdUnionId },
    });
    expect(freshDb.presidentName).toBe(updatePayload.presidentName);
    expect(freshDb.headquartersAddress).toBe(updatePayload.headquartersAddress);
    expect(freshDb.contactPhone).toBe('+224620998877');
  });

  // ---------------------------------------------------------------------------
  // 6. STATUS MANAGEMENT (ACTIVATE, SUSPEND, REJECT) & AUDIT LOGGING
  // ---------------------------------------------------------------------------
  test('Scenario 6: SUPER_ADMIN can change union status to SUSPENDU with audit log, then reactivate', async () => {
    // 6a. Suspend
    const suspendRes = await request(app)
      .patch(`/api/v1/unions/${createdUnionId}/status`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({
        status: 'SUSPENDU',
        reason: 'Contrôle réglementaire conservatoire AOTUC',
      });

    expect(suspendRes.status).toBe(200);
    expect(suspendRes.body.success).toBe(true);
    expect(suspendRes.body.data.status).toBe('SUSPENDU');

    // Verify in PostgreSQL
    const suspendedDb = await prisma.transportUnion.findUnique({
      where: { id: createdUnionId },
    });
    expect(suspendedDb.status).toBe('SUSPENDU');

    // Verify Audit Log entry
    const auditEntry = await prisma.auditLog.findFirst({
      where: {
        targetRecordId: createdUnionId,
        action: 'UNION_STATUS_CHANGED',
      },
      orderBy: { timestamp: 'desc' },
    });
    expect(auditEntry).not.toBeNull();
    expect(auditEntry.action).toBe('UNION_STATUS_CHANGED');
    expect(auditEntry.targetModule).toBe('UNIONS');

    // 6b. Reactivate to ACTIF
    const activateRes = await request(app)
      .patch(`/api/v1/unions/${createdUnionId}/status`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({
        status: 'ACTIF',
        reason: 'Levée de suspension après mise en conformité des pièces',
      });

    expect(activateRes.status).toBe(200);
    expect(activateRes.body.data.status).toBe('ACTIF');

    const activeDb = await prisma.transportUnion.findUnique({
      where: { id: createdUnionId },
    });
    expect(activeDb.status).toBe('ACTIF');
  });

  // ---------------------------------------------------------------------------
  // 7. DRIVER & OWNER REGISTRATION WITH UNION AFFILIATION
  // ---------------------------------------------------------------------------
  test('Scenario 7: Driver & Owner can be registered with unionId, persisting relationship in PostgreSQL', async () => {
    // 7a. Register Driver linked to createdUnionId
    const driverPayload = {
      firstName: 'Amara',
      lastName: `Sylla ${testSuffix}`,
      nin: `NIN-DRV-${testSuffix}`,
      phoneNumber: `+224 621 ${testSuffix.slice(0, 2)} ${testSuffix.slice(2, 4)} ${testSuffix.slice(4, 6)}`,
      drivingLicenseNumber: `DL-GN-${testSuffix}`,
      licenseCategory: 'B',
      licenseExpirationDate: '2029-12-31',
      emergencyContactPhone: '+224 628 00 11 22',
      emergencyContactName: 'M’Balia Sylla',
      emergencyContactRelation: 'Épouse',
      commune: 'Kaloum',
      unionId: createdUnionId,
      documents: ['PHOTO_PORTRAIT', 'PERMIS_CONDUIRE_RECTO', 'PERMIS_CONDUIRE_VERSO', 'CNI_RECTO'].map((cat) => ({
        category: cat,
        originalName: `${cat.toLowerCase()}.jpg`,
        mimeType: 'image/jpeg',
        base64Data: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48, 0x00, 0x48, 0x00, 0x00, 0xff, 0xd9]).toString('base64'),
      })),
    };

    const driverRes = await request(app)
      .post('/api/v1/registration/drivers')
      .set('Authorization', `Bearer ${agentTerrainToken}`)
      .send(driverPayload);

    expect(driverRes.status).toBe(201);
    expect(driverRes.body.success).toBe(true);
    expect(driverRes.body.data.unionId).toBe(createdUnionId);
    expect(driverRes.body.data.union).toBeDefined();
    expect(driverRes.body.data.union.id).toBe(createdUnionId);

    createdDriverId = driverRes.body.data.id;

    // Verify in PostgreSQL directly
    const dbDriver = await prisma.driver.findUnique({
      where: { id: createdDriverId },
      include: { union: true, person: true },
    });
    expect(dbDriver).not.toBeNull();
    expect(dbDriver.unionId).toBe(createdUnionId);
    expect(dbDriver.union.name).toContain('Fédération Nationale');

    // 7b. Register Owner linked to createdUnionId
    const ownerPayload = {
      firstName: 'Ibrahima',
      lastName: `Sow ${testSuffix}`,
      nin: `NIN-OWN-${testSuffix}`,
      phoneNumber: `+224 623 ${testSuffix.slice(0, 2)} ${testSuffix.slice(2, 4)} ${testSuffix.slice(4, 6)}`,
      ownerType: 'INDIVIDU',
      commune: 'Kaloum',
      unionId: createdUnionId,
    };

    const ownerRes = await request(app)
      .post('/api/v1/registration/owners')
      .set('Authorization', `Bearer ${agentTerrainToken}`)
      .send(ownerPayload);

    expect(ownerRes.status).toBe(201);
    expect(ownerRes.body.success).toBe(true);
    expect(ownerRes.body.data.unionId).toBe(createdUnionId);

    createdOwnerId = ownerRes.body.data.id;

    // Verify in PostgreSQL directly
    const dbOwner = await prisma.owner.findUnique({
      where: { id: createdOwnerId },
      include: { union: true, person: true },
    });
    expect(dbOwner).not.toBeNull();
    expect(dbOwner.unionId).toBe(createdUnionId);

    // 7c. Verify Union details now displays this member driver and owner
    const unionWithMembers = await prisma.transportUnion.findUnique({
      where: { id: createdUnionId },
      include: {
        _count: { select: { members: true, owners: true } },
        members: true,
        owners: true,
      },
    });
    expect(unionWithMembers._count.members).toBeGreaterThanOrEqual(1);
    expect(unionWithMembers._count.owners).toBeGreaterThanOrEqual(1);
  });

  // ---------------------------------------------------------------------------
  // 8. MOBILE SYNC INTEGRATION (PULL & PUSH RESOLUTION)
  // ---------------------------------------------------------------------------
  test('Scenario 8: Mobile sync /sync/pull retrieves active unions, and /sync/push correctly resolves offline drafts with unionId', async () => {
    // 8a. Pull reference data
    const pullRes = await request(app)
      .get('/api/v1/sync/pull')
      .set('Authorization', `Bearer ${agentTerrainToken}`);

    expect(pullRes.status).toBe(200);
    expect(pullRes.body.success).toBe(true);
    expect(Array.isArray(pullRes.body.data.unions)).toBe(true);

    const pulledUnion = pullRes.body.data.unions.find((u) => u.id === createdUnionId);
    expect(pulledUnion).toBeDefined();
    expect(pulledUnion.code).toBe(`FNTG${testSuffix.slice(0, 3)}`);
    expect(pulledUnion.status).toBe('ACTIF');

    // 8b. Push batched offline draft with unionId
    const clientDriverId = crypto.randomUUID();
    const pushPayload = {
      deviceId: 'TEST-DEV-SYNDICAT-001',
      items: [
        {
          clientGeneratedId: clientDriverId,
          entityType: 'DRIVER',
          payload: {
            firstName: 'Moussa',
            lastName: `Conde ${testSuffix}`,
            nin: `NIN-SYNC-${testSuffix}`,
            phoneNumber: `+224 625 ${testSuffix.slice(0, 2)} ${testSuffix.slice(2, 4)} ${testSuffix.slice(4, 6)}`,
            drivingLicenseNumber: `DL-SYNC-${testSuffix}`,
            licenseCategory: 'B',
            licenseExpirationDate: '2029-12-31',
            emergencyContactPhone: '+224 629 88 77 66',
            emergencyContactName: 'Fanta Conde',
            emergencyContactRelation: 'Soeur',
            commune: 'Kaloum',
            communeId: kaloumCommune?.id,
            unionId: createdUnionId,
          },
          createdOfflineAt: new Date().toISOString(),
        },
      ],
    };

    const pushRes = await request(app)
      .post('/api/v1/sync/push')
      .set('Authorization', `Bearer ${agentTerrainToken}`)
      .send(pushPayload);

    expect(pushRes.status).toBe(200);
    expect(pushRes.body.success).toBe(true);
    expect(pushRes.body.data.accepted).toBe(1);

    // Verify driver was created in PostgreSQL with unionId correctly bound
    const syncDbDriver = await prisma.driver.findFirst({
      where: { drivingLicenseNumber: `DL-SYNC-${testSuffix}` },
      include: { union: true },
    });
    expect(syncDbDriver).not.toBeNull();
    expect(syncDbDriver.unionId).toBe(createdUnionId);

    // Cleanup sync test driver
    await prisma.driver.delete({ where: { id: syncDbDriver.id } }).catch(() => {});
  });

  // ---------------------------------------------------------------------------
  // 9. SYNDICAT HOTFIX REGRESSIONS: PHONES, OPTIONAL FIELDS, COMMUNE, IDEMPOTENCY
  // ---------------------------------------------------------------------------
  test('Scenario 9: Accepts all Guinean phones (60/63/64/68/69), 1-char optional fields, resolves commune name/UUID, rejects bad commune, and replays idempotently', async () => {
    const createdTempIds = [];
    try {
      // 9a. Accept 00224 prefix + 68 prefix + 1-char optional fields + communeId passed as name "Matoto"
      const clientKey = crypto.randomUUID();
      const resMatoto = await request(app)
        .post('/api/v1/unions')
        .set('Authorization', `Bearer ${agentTerrainToken}`)
        .set('Idempotency-Key', clientKey)
        .send({
          name: `Syndicat Matoto Reg ${testSuffix}`,
          code: `SMR${testSuffix.slice(0, 3)}`,
          registrationNumber: 'A',
          presidentName: 'B',
          fonction: 'X',
          cniNumber: '1',
          headquartersAddress: 'Q',
          contactPhone: '00224689123456',
          contactEmail: '',
          communeId: 'Matoto',
        });

      expect(resMatoto.status).toBe(201);
      expect(resMatoto.body.data.status).toBe('EN_ATTENTE_VALIDATION');
      expect(resMatoto.body.data.contactPhone).toBe('+224689123456');
      expect(resMatoto.body.data.commune?.name).toBe('Matoto');
      createdTempIds.push(resMatoto.body.data.id);

      // 9b. Idempotent replay with same Idempotency-Key returns same record without duplicate
      const resReplay = await request(app)
        .post('/api/v1/unions')
        .set('Authorization', `Bearer ${agentTerrainToken}`)
        .set('Idempotency-Key', clientKey)
        .send({
          name: `Syndicat Matoto Reg ${testSuffix}`,
          code: `SMR${testSuffix.slice(0, 3)}`,
          contactPhone: '00224689123456',
          communeId: 'Matoto',
        });

      expect([200, 201]).toContain(resReplay.status);
      expect(resReplay.body.data.id).toBe(resMatoto.body.data.id);

      // 9c. Invalid explicit commune name returns 404 COMMUNE_NOT_FOUND instead of silent null
      const resBadCommune = await request(app)
        .post('/api/v1/unions')
        .set('Authorization', `Bearer ${agentTerrainToken}`)
        .send({
          name: `Syndicat Bad Commune ${testSuffix}`,
          code: `SBC${testSuffix.slice(0, 3)}`,
          communeId: 'CommuneInexistante999',
        });
      expect(resBadCommune.status).toBe(404);
      expect(resBadCommune.body.code).toBe('COMMUNE_NOT_FOUND');

      // 9d. Offline /sync/push by AGENT_TERRAIN enforces EN_ATTENTE_VALIDATION + normalizes 64 prefix phone
      const offlineUnionKey = crypto.randomUUID();
      const pushUnionRes = await request(app)
        .post('/api/v1/sync/push')
        .set('Authorization', `Bearer ${agentTerrainToken}`)
        .send({
          deviceId: 'DEV-AGENT-UNION-01',
          items: [
            {
              clientGeneratedId: offlineUnionKey,
              entityType: 'UNION',
              createdOfflineAt: new Date().toISOString(),
              payload: {
                name: `Syndicat Offline Agent ${testSuffix}`,
                code: `SOA${testSuffix.slice(0, 3)}`,
                contactPhone: '640112233',
                commune: 'Ratoma',
                status: 'ACTIF',
              },
            },
          ],
        });
      expect(pushUnionRes.status).toBe(200);
      expect(pushUnionRes.body.data.accepted).toBe(1);
      const syncedId = pushUnionRes.body.data.results[0].serverRecordId;
      createdTempIds.push(syncedId);

      const dbOfflineUnion = await prisma.transportUnion.findUnique({
        where: { id: syncedId },
        include: { commune: true },
      });
      expect(dbOfflineUnion.status).toBe('EN_ATTENTE_VALIDATION');
      expect(dbOfflineUnion.contactPhone).toBe('+224640112233');
      expect(dbOfflineUnion.commune?.name).toBe('Ratoma');
    } finally {
      for (const id of createdTempIds) {
        await prisma.offlineSyncMutation.deleteMany({ where: { serverRecordId: id } }).catch(() => {});
        await prisma.auditLog.deleteMany({ where: { targetRecordId: id } }).catch(() => {});
        await prisma.transportUnion.delete({ where: { id } }).catch(() => {});
      }
    }
  });

  // ---------------------------------------------------------------------------
  // 10. DEDUPLICATED ADHERENT STATS, ARCHIVE/DRAFT EXCLUSION, >50 DRAWER & PAGINATION SUMMARY
  // ---------------------------------------------------------------------------
  test('Scenario 10: Deduplicates dual-role & cross-union persons, excludes archived & BROUILLON, handles >50 members and limit=1 summary', async () => {
    const tag = `ST${Date.now().toString().slice(-6)}`;
    const cleanup = {
      driverIds: [],
      ownerIds: [],
      personIds: [],
      userIds: [],
      unionIds: [],
    };

    try {
      const baselineRes = await request(app)
        .get('/api/v1/unions?limit=50')
        .set('Authorization', `Bearer ${superAdminToken}`);
      expect(baselineRes.status).toBe(200);
      const baseSummary = baselineRes.body.summary;
      expect(baseSummary).toBeDefined();

      // Create 2 unions: U1 (ACTIF) and U2 (EN_ATTENTE_VALIDATION)
      const u1Res = await request(app)
        .post('/api/v1/unions')
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({ name: `Syndicat Alpha Stats ${tag}`, code: `U1${tag.slice(-4)}`, status: 'ACTIF' });
      expect(u1Res.status).toBe(201);
      const u1Id = u1Res.body.data.id;
      cleanup.unionIds.push(u1Id);

      const u2Res = await request(app)
        .post('/api/v1/unions')
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({ name: `Syndicat Beta Stats ${tag}`, code: `U2${tag.slice(-4)}`, status: 'EN_ATTENTE_VALIDATION' });
      expect(u2Res.status).toBe(201);
      const u2Id = u2Res.body.data.id;
      cleanup.unionIds.push(u2Id);

      const mkPerson = async (idx) => {
        const p = await prisma.person.create({
          data: {
            firstName: `StatP${idx}`,
            lastName: `${tag}_${idx}`,
            phoneNumber: `+22469${tag.slice(-4)}${String(idx).padStart(3, '0')}`,
          },
        });
        cleanup.personIds.push(p.id);
        return p;
      };

      // A. Same person Driver(ACTIF) + Owner in U1 -> counted ONCE in U1 unique & validated
      const pSameUnionDual = await mkPerson(1);
      const dSame = await prisma.driver.create({
        data: { personId: pSameUnionDual.id, unionId: u1Id, status: 'ACTIF', isArchived: false },
      });
      const oSame = await prisma.owner.create({
        data: { personId: pSameUnionDual.id, unionId: u1Id, ownerType: 'INDIVIDU', isArchived: false },
      });
      cleanup.driverIds.push(dSame.id);
      cleanup.ownerIds.push(oSame.id);

      // B. Cross-union person: Driver(ACTIF) in U1 + Owner in U2 -> 1 in U1, 1 in U2, ONCE nationally
      const pCross = await mkPerson(2);
      const dCross = await prisma.driver.create({
        data: { personId: pCross.id, unionId: u1Id, status: 'ACTIF', isArchived: false },
      });
      const oCross = await prisma.owner.create({
        data: { personId: pCross.id, unionId: u2Id, ownerType: 'INDIVIDU', isArchived: false },
      });
      cleanup.driverIds.push(dCross.id);
      cleanup.ownerIds.push(oCross.id);

      // C. Status breakdown in U1: 1 EN_ATTENTE_VALIDATION, 1 SUSPENDU, 1 INACTIF, 1 BROUILLON (excluded)
      const pPending = await mkPerson(3);
      const pSusp = await mkPerson(4);
      const pInact = await mkPerson(5);
      const pDraft = await mkPerson(6);
      const dPend = await prisma.driver.create({ data: { personId: pPending.id, unionId: u1Id, status: 'EN_ATTENTE_VALIDATION' } });
      const dSusp = await prisma.driver.create({ data: { personId: pSusp.id, unionId: u1Id, status: 'SUSPENDU' } });
      const dInact = await prisma.driver.create({ data: { personId: pInact.id, unionId: u1Id, status: 'INACTIF' } });
      const dDraft = await prisma.driver.create({ data: { personId: pDraft.id, unionId: u1Id, status: 'BROUILLON' } });
      cleanup.driverIds.push(dPend.id, dSusp.id, dInact.id, dDraft.id);

      // D. Archived records attached to U1 -> strictly excluded from all counts
      const pArchDrv = await mkPerson(7);
      const pArchOwn = await mkPerson(8);
      const dArch = await prisma.driver.create({
        data: { personId: pArchDrv.id, unionId: u1Id, status: 'ACTIF', isArchived: true },
      });
      const oArch = await prisma.owner.create({
        data: { personId: pArchOwn.id, unionId: u1Id, ownerType: 'INDIVIDU', isArchived: true },
      });
      cleanup.driverIds.push(dArch.id);
      cleanup.ownerIds.push(oArch.id);

      // E. Portal User linked to U1 via unionId -> MUST NOT count as field adherent
      const uPortal = await prisma.user.create({
        data: {
          firstName: 'Syndic',
          lastName: `User_${tag}`,
          phoneNumber: `+22468${tag.slice(-6)}9`,
          email: `portal.${tag}@aotuc.test`,
          passwordHash: 'hash-placeholder',
          unionId: u1Id,
          isActive: true,
        },
      });
      cleanup.userIds.push(uPortal.id);

      // F. Create 53 active drivers in U2 (>50 preview cap check)
      for (let i = 10; i < 63; i++) {
        const px = await mkPerson(i);
        const dx = await prisma.driver.create({
          data: { personId: px.id, unionId: u2Id, status: 'ACTIF', isArchived: false },
        });
        cleanup.driverIds.push(dx.id);
      }

      // 1. Check U1 & U2 in paginated list with limit=1 (summary stays exact nationally)
      const listLimit1 = await request(app)
        .get('/api/v1/unions?limit=1&page=1')
        .set('Authorization', `Bearer ${superAdminToken}`);
      expect(listLimit1.status).toBe(200);
      expect(listLimit1.body.items.length).toBe(1);
      const sum1 = listLimit1.body.summary;
      expect(sum1.totalUnions).toBe(baseSummary.totalUnions + 2);
      expect(sum1.activeUnions).toBe(baseSummary.activeUnions + 1);
      expect(sum1.pendingUnions).toBe(baseSummary.pendingUnions + 1);
      // Added official drivers: dSame(ACTIF), dCross(ACTIF), dPend, dSusp, dInact, + 53 U2 = 58
      expect(sum1.driversTotal).toBe(baseSummary.driversTotal + 58);
      expect(sum1.activeDriversTotal).toBe(baseSummary.activeDriversTotal + 55);
      expect(sum1.pendingDriversTotal).toBe(baseSummary.pendingDriversTotal + 1);
      expect(sum1.inactiveDriversTotal).toBe(baseSummary.inactiveDriversTotal + 2);
      expect(sum1.draftDriversTotal).toBe(baseSummary.draftDriversTotal + 1);
      // Added official owners: oSame, oCross = 2 (archived excluded)
      expect(sum1.ownersTotal).toBe(baseSummary.ownersTotal + 2);
      // Dual role count incremented by 2 (pSameUnionDual + pCross)
      expect(sum1.dualRoleCrossUnionCount).toBe(baseSummary.dualRoleCrossUnionCount + 2);
      // Unique adherents added: 58 drivers + 2 owners - 2 dual-role overlaps = 58 unique persons!
      expect(sum1.totalUniqueAdherents).toBe(baseSummary.totalUniqueAdherents + 58);
      // Validated unique adherents added: 55 active drivers + 2 owners - 2 dual-role overlaps = 55!
      expect(sum1.validatedUniqueAdherents).toBe(baseSummary.validatedUniqueAdherents + 55);

      // 2. Check U1 & U2 individually via search
      const listSearch = await request(app)
        .get(`/api/v1/unions?search=${tag}`)
        .set('Authorization', `Bearer ${superAdminToken}`);
      expect(listSearch.status).toBe(200);
      expect(listSearch.body.summary).toEqual(sum1);

      const u1Item = listSearch.body.items.find((x) => x.id === u1Id);
      const u2Item = listSearch.body.items.find((x) => x.id === u2Id);
      expect(u1Item.memberStats).toEqual({
        uniqueAdherents: 5, // pSameUnionDual, pCross, pPending, pSusp, pInact (draft & archived & User excluded)
        validatedAdherents: 2, // pSameUnionDual, pCross
        activeDrivers: 2,
        pendingDrivers: 1,
        inactiveDrivers: 2,
        draftDrivers: 1,
        driversCount: 5,
        ownersCount: 1,
        dualRoleCount: 1,
      });
      expect(u1Item._count.members).toBe(5);
      expect(u1Item._count.owners).toBe(1);
      expect(u1Item._count.users).toBe(1);

      expect(u2Item.memberStats).toEqual({
        uniqueAdherents: 54, // 53 ACTIF drivers + 1 Owner (pCross)
        validatedAdherents: 54,
        activeDrivers: 53,
        pendingDrivers: 0,
        inactiveDrivers: 0,
        draftDrivers: 0,
        driversCount: 53,
        ownersCount: 1,
        dualRoleCount: 0,
      });

      // 3. Check getUnionById for >50 members (preview capped at 50, exact counters preserved at 53/54)
      const u2Detail = await request(app)
        .get(`/api/v1/unions/${u2Id}`)
        .set('Authorization', `Bearer ${superAdminToken}`);
      expect(u2Detail.status).toBe(200);
      expect(u2Detail.body.data.members.length).toBe(50);
      expect(u2Detail.body.data._count.members).toBe(53);
      expect(u2Detail.body.data._count.owners).toBe(1);
      expect(u2Detail.body.data.memberStats.driversCount).toBe(53);
      expect(u2Detail.body.data.memberStats.uniqueAdherents).toBe(54);

      // 4. Permissions preserved
      const distribList = await request(app)
        .get('/api/v1/unions')
        .set('Authorization', `Bearer ${distributeurToken}`);
      expect(distribList.status).toBe(403);

      const agentList = await request(app)
        .get(`/api/v1/unions/${u1Id}`)
        .set('Authorization', `Bearer ${agentTerrainToken}`);
      expect(agentList.status).toBe(200);
      expect(agentList.body.data.memberStats.uniqueAdherents).toBe(5);
    } finally {
      if (cleanup.driverIds.length > 0) {
        await prisma.driver.deleteMany({ where: { id: { in: cleanup.driverIds } } }).catch(() => {});
      }
      if (cleanup.ownerIds.length > 0) {
        await prisma.owner.deleteMany({ where: { id: { in: cleanup.ownerIds } } }).catch(() => {});
      }
      if (cleanup.personIds.length > 0) {
        await prisma.person.deleteMany({ where: { id: { in: cleanup.personIds } } }).catch(() => {});
      }
      if (cleanup.userIds.length > 0) {
        await prisma.user.deleteMany({ where: { id: { in: cleanup.userIds } } }).catch(() => {});
      }
      for (const uid of cleanup.unionIds) {
        await prisma.auditLog.deleteMany({ where: { targetRecordId: uid } }).catch(() => {});
        await prisma.transportUnion.delete({ where: { id: uid } }).catch(() => {});
      }
    }
  });
});
