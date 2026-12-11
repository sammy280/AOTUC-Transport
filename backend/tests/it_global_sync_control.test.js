import crypto from 'crypto';
import request from 'supertest';
import { jest } from '@jest/globals';
import jwt from 'jsonwebtoken';
import argon2 from 'argon2';
import app from '../src/app.js';
import config from '../src/config/index.js';
import prisma from '../src/utils/prisma.js';
import { RevocationRegistry } from '../src/middlewares/authMiddleware.js';
import { PERMISSIONS, ROLE_PERMISSIONS } from '../src/config/permissions.js';

const VALID_JPEG_BYTES = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46,
  0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48,
  0x00, 0x48, 0x00, 0x00, 0xff, 0xd9,
]);
const VALID_JPEG_BASE64 = VALID_JPEG_BYTES.toString('base64');
const VALID_JPEG_SHA256 = crypto.createHash('sha256').update(VALID_JPEG_BYTES).digest('hex');

const makeDoc = (category, filename) => ({
  category,
  status: 'VALIDE',
  originalName: filename,
  mimeType: 'image/jpeg',
  base64Data: VALID_JPEG_BASE64,
  sizeBytes: VALID_JPEG_BYTES.length,
  fileHashSha256: VALID_JPEG_SHA256,
});

describe('IT Global Offline Sync Supervision, Security & Remote Control Suite', () => {
  jest.setTimeout(60000);

  const runSuffix = `${Date.now().toString().slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
  const devicePrimary = `SM-IT-CTL-${runSuffix}`;
  const deviceOffline = `SM-IT-OFFLINE-${runSuffix}`;
  const deviceSpoof = `SM-SPOOF-${runSuffix}`;
  const testPassword = 'AotucSync!2026';

  let roleIds = {};
  let testCommune;
  let itUser;
  let agentA;
  let agentB;
  let otherRoleUsers = [];

  let itToken;
  let agentABoundToken;
  let agentBBoundToken;
  let nonItTokens = {};

  const createdUserIds = [];
  const createdDeviceIds = [devicePrimary, deviceOffline];
  const createdClientIds = [];
  const createdUnionCodes = [];
  const createdNins = [];
  const createdPlates = [];
  const createdAttemptClientIds = [];

  beforeAll(async () => {
    await prisma.systemMaintenanceState.updateMany({
      data: { isEnabled: false, expiresAt: null },
    });

    const roles = await prisma.role.findMany();
    for (const r of roles) roleIds[r.name] = r.id;

    testCommune = await prisma.commune.findFirst({ where: { code: 'MTT' } });
    if (!testCommune) testCommune = await prisma.commune.findFirst();

    const hash = await argon2.hash(testPassword);

    itUser = await prisma.user.create({
      data: {
        email: `it.sync.ctrl.${runSuffix}@aotuc.test`,
        phoneNumber: `+224628${runSuffix.slice(0, 6)}`,
        passwordHash: hash,
        firstName: 'IT',
        lastName: 'Superviseur',
        isActive: true,
        isArchived: false,
        roles: { create: [{ roleId: roleIds.IT }] },
      },
    });
    createdUserIds.push(itUser.id);

    agentA = await prisma.user.create({
      data: {
        email: `agent.sync.a.${runSuffix}@aotuc.test`,
        phoneNumber: `+224621${runSuffix.slice(0, 6)}`,
        passwordHash: hash,
        firstName: 'Moussa',
        lastName: 'Keita',
        communeId: testCommune?.id || null,
        isActive: true,
        isArchived: false,
        roles: { create: [{ roleId: roleIds.AGENT_TERRAIN }] },
      },
    });
    createdUserIds.push(agentA.id);

    agentB = await prisma.user.create({
      data: {
        email: `agent.sync.b.${runSuffix}@aotuc.test`,
        phoneNumber: `+224622${runSuffix.slice(0, 6)}`,
        passwordHash: hash,
        firstName: 'Mariama',
        lastName: 'Bah',
        communeId: testCommune?.id || null,
        isActive: true,
        isArchived: false,
        roles: { create: [{ roleId: roleIds.AGENT_TERRAIN }] },
      },
    });
    createdUserIds.push(agentB.id);

    // Real device-bound login for Agent A on devicePrimary
    const loginResA = await request(app).post('/api/v1/auth/login').send({
      identifier: agentA.email,
      password: testPassword,
      deviceId: devicePrimary,
      deviceName: 'Samsung Galaxy A15 Terrain',
    });
    expect(loginResA.status).toBe(200);
    agentABoundToken = loginResA.body.data.accessToken;

    // Login Agent B on same shared phone devicePrimary
    const loginResB = await request(app).post('/api/v1/auth/login').send({
      identifier: agentB.email,
      password: testPassword,
      deviceId: devicePrimary,
      deviceName: 'Samsung Galaxy A15 Terrain',
    });
    expect(loginResB.status).toBe(200);
    agentBBoundToken = loginResB.body.data.accessToken;

    // Login IT user
    const loginIT = await request(app).post('/api/v1/auth/login').send({
      identifier: itUser.email,
      password: testPassword,
      deviceId: `WEB-IT-${runSuffix}`,
    });
    expect(loginIT.status).toBe(200);
    itToken = loginIT.body.data.accessToken;
    createdDeviceIds.push(`WEB-IT-${runSuffix}`);

    // Create one token for each of the 7 non-IT roles
    const nonItList = [
      'SUPER_ADMIN',
      'DIRECTOR',
      'CHEF_SERVICE',
      'AGENT_TERRAIN',
      'SYNDICAT',
      'DISTRIBUTEUR',
      'AUTHORITY',
    ];
    for (let i = 0; i < nonItList.length; i += 1) {
      const roleName = nonItList[i];
      const u = await prisma.user.create({
        data: {
          email: `nonit.${roleName.toLowerCase()}.${runSuffix}.${i}@aotuc.test`,
          phoneNumber: `+22466${i}${runSuffix.slice(0, 6)}`,
          passwordHash: hash,
          firstName: 'Role',
          lastName: roleName,
          communeId: testCommune?.id || null,
          isActive: true,
          isArchived: false,
          roles: { create: [{ roleId: roleIds[roleName] }] },
        },
      });
      createdUserIds.push(u.id);
      otherRoleUsers.push(u);
      nonItTokens[roleName] = jwt.sign(
        { sub: u.id, email: u.email, phoneNumber: u.phoneNumber, roles: [roleName], communeId: testCommune?.id || null },
        config.JWT_ACCESS_SECRET,
        { expiresIn: '30m' }
      );
    }
  });

  afterAll(async () => {
    try {
      await prisma.systemMaintenanceState.updateMany({
        data: { isEnabled: false, expiresAt: null },
      });

      if (createdClientIds.length > 0) {
        await prisma.offlineSyncMutation.deleteMany({
          where: { clientMutationId: { in: createdClientIds } },
        });
        await prisma.deviceSyncQueueSnapshot.deleteMany({
          where: { clientMutationId: { in: createdClientIds } },
        });
      }
      if (createdPlates.length > 0) {
        const vehs = await prisma.vehicle.findMany({
          where: { plateNumber: { in: createdPlates } },
          select: { id: true },
        });
        const vehIds = vehs.map((v) => v.id);
        if (vehIds.length > 0) {
          await prisma.document.deleteMany({ where: { vehicleId: { in: vehIds } } });
          await prisma.validationRequest.deleteMany({ where: { targetEntityId: { in: vehIds } } });
          await prisma.vehicle.deleteMany({ where: { id: { in: vehIds } } });
        }
      }
      if (createdNins.length > 0) {
        const people = await prisma.person.findMany({
          where: { nin: { in: createdNins } },
          select: { id: true },
        });
        const personIds = people.map((p) => p.id);
        if (personIds.length > 0) {
          const owners = await prisma.owner.findMany({ where: { personId: { in: personIds } }, select: { id: true } });
          const drivers = await prisma.driver.findMany({ where: { personId: { in: personIds } }, select: { id: true } });
          const targetIds = [...owners.map((o) => o.id), ...drivers.map((d) => d.id)];
          if (targetIds.length > 0) {
            await prisma.validationRequest.deleteMany({ where: { targetEntityId: { in: targetIds } } });
          }
          await prisma.document.deleteMany({ where: { personId: { in: personIds } } });
          await prisma.driver.deleteMany({ where: { personId: { in: personIds } } });
          await prisma.owner.deleteMany({ where: { personId: { in: personIds } } });
          await prisma.person.deleteMany({ where: { id: { in: personIds } } });
        }
      }
      if (createdUnionCodes.length > 0) {
        await prisma.transportUnion.deleteMany({ where: { code: { in: createdUnionCodes } } });
      }
      if (createdUserIds.length > 0) {
        await prisma.syncDeviceSession.deleteMany({ where: { userId: { in: createdUserIds } } });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  test('1. RBAC strict : uniquement IT détient sync.supervise et sync.trigger_remote ; tous les autres rôles reçoivent HTTP 403', async () => {
    expect(ROLE_PERMISSIONS.IT).toContain(PERMISSIONS.SYNC_SUPERVISE);
    expect(ROLE_PERMISSIONS.IT).toContain(PERMISSIONS.SYNC_TRIGGER_REMOTE);

    for (const [roleName, perms] of Object.entries(ROLE_PERMISSIONS)) {
      if (roleName === 'IT') continue;
      expect(perms).not.toContain(PERMISSIONS.SYNC_SUPERVISE);
      expect(perms).not.toContain(PERMISSIONS.SYNC_TRIGGER_REMOTE);
    }

    for (const [roleName, token] of Object.entries(nonItTokens)) {
      const ovRes = await request(app)
        .get('/api/v1/it/sync/overview')
        .set('Authorization', `Bearer ${token}`);
      expect(ovRes.status).toBe(403);

      const cmdRes = await request(app)
        .post('/api/v1/it/sync/commands')
        .set('Authorization', `Bearer ${token}`)
        .send({ deviceId: devicePrimary, commandType: 'SYNC_ALL', reason: 'Tentative non IT' });
      expect(cmdRes.status).toBe(403);

      const revRes = await request(app)
        .post(`/api/v1/it/sync/devices/${devicePrimary}/revoke`)
        .set('Authorization', `Bearer ${token}`)
        .send({ reason: 'Tentative révocation' });
      expect(revRes.status).toBe(403);
    }

    const okItRes = await request(app)
      .get('/api/v1/it/sync/overview')
      .set('Authorization', `Bearer ${itToken}`);
    expect(okItRes.status).toBe(200);
    expect(okItRes.body.data).toHaveProperty('deviceDeclaredCounts');
    expect(okItRes.body.data).toHaveProperty('serverConfirmedCounts');
  });

  test('2. Identité d appareil non falsifiable (anti-spoof) + révocation persistante en base même après redémarrage', async () => {
    // Spoofed X-Device-Id header mismatch with JWT deviceId must fail with 403 DEVICE_IDENTITY_MISMATCH
    const spoofRes = await request(app)
      .post('/api/v1/sync/device-heartbeat')
      .set('Authorization', `Bearer ${agentABoundToken}`)
      .set('X-Device-Id', deviceSpoof)
      .send({
        deviceId: deviceSpoof,
        platform: 'MOBILE_FLUTTER',
        items: [],
      });
    expect(spoofRes.status).toBe(403);
    expect(spoofRes.body.code).toBe('DEVICE_IDENTITY_MISMATCH');

    // Also create a disposable device to test persistent DB revocation after Registry reset
    const disposableDeviceId = `SM-DISPOSABLE-${runSuffix}`;
    createdDeviceIds.push(disposableDeviceId);
    const loginDisp = await request(app).post('/api/v1/auth/login').send({
      identifier: agentA.email,
      password: testPassword,
      deviceId: disposableDeviceId,
      deviceName: 'Device Lost Test',
    });
    expect(loginDisp.status).toBe(200);
    const dispToken = loginDisp.body.data.accessToken;

    // Revoke by IT with mandatory reason
    const badReasonRevoke = await request(app)
      .post(`/api/v1/it/sync/devices/${disposableDeviceId}/revoke`)
      .set('Authorization', `Bearer ${itToken}`)
      .send({ reason: 'no' });
    expect(badReasonRevoke.status).toBe(400);

    const revokeRes = await request(app)
      .post(`/api/v1/it/sync/devices/${disposableDeviceId}/revoke`)
      .set('Authorization', `Bearer ${itToken}`)
      .send({ reason: 'Téléphone signalé perdu sur le terrain' });
    expect(revokeRes.status).toBe(200);

    // Token is immediately blocked
    const blocked1 = await request(app)
      .post('/api/v1/sync/device-heartbeat')
      .set('Authorization', `Bearer ${dispToken}`)
      .set('X-Device-Id', disposableDeviceId)
      .send({ deviceId: disposableDeviceId, items: [] });
    expect(blocked1.status).toBe(401);
    expect(blocked1.body.code).toBe('DEVICE_REVOKED');

    // Clear in-memory registry to simulate Render restart -> PostgreSQL SyncDevice & SyncDeviceSession MUST STILL BLOCK!
    RevocationRegistry.clear();
    const blockedAfterRestart = await request(app)
      .post('/api/v1/sync/device-heartbeat')
      .set('Authorization', `Bearer ${dispToken}`)
      .set('X-Device-Id', disposableDeviceId)
      .send({ deviceId: disposableDeviceId, items: [] });
    expect(blockedAfterRestart.status).toBe(401);
    expect(blockedAfterRestart.body.code).toBe('DEVICE_REVOKED');

    // Deactivate & restore logical lifecycle check
    const restoreRes = await request(app)
      .post(`/api/v1/it/sync/devices/${disposableDeviceId}/restore`)
      .set('Authorization', `Bearer ${itToken}`)
      .send({ reason: 'Téléphone retrouvé et vérifié par IT' });
    expect(restoreRes.status).toBe(200);
    expect(restoreRes.body.data.device.isRevoked).toBe(false);
    expect(restoreRes.body.data.device.isActive).toBe(true);
  });

  test('3. Exactitude de file : masquage PII dans la télémétrie, réconciliation serveur automatique et détection STALE', async () => {
    const confirmedCid = crypto.randomUUID();
    const pendingOwnerCid = crypto.randomUUID();
    const pendingDriverCid = crypto.randomUUID();
    const pendingVehicleCid = crypto.randomUUID();
    const oldDroppedCid = crypto.randomUUID();
    createdClientIds.push(confirmedCid, pendingOwnerCid, pendingDriverCid, pendingVehicleCid, oldDroppedCid);

    // Seed an already-confirmed OfflineSyncMutation for confirmedCid while agent still declares it PENDING
    await prisma.offlineSyncMutation.create({
      data: {
        clientMutationId: confirmedCid,
        deviceId: devicePrimary,
        agentUserId: agentA.id,
        entityType: 'OWNER',
        serverRecordId: 'srv-owner-reconciled',
        status: 'SUCCEEDED',
        documentsSynced: true,
      },
    });

    const hbRes = await request(app)
      .post('/api/v1/sync/device-heartbeat')
      .set('Authorization', `Bearer ${agentABoundToken}`)
      .set('X-Device-Id', devicePrimary)
      .send({
        deviceId: devicePrimary,
        platform: 'MOBILE_FLUTTER',
        appVersion: '2.0.0',
        communeId: testCommune?.id || null,
        syncInProgress: false,
        items: [
          {
            clientGeneratedId: confirmedCid,
            entityType: 'OWNER',
            localStatus: 'PENDING',
            displayLabel: 'Mamadou 622998877 NIN 123456789012',
            documentsCount: 0,
            hasPhotos: false,
            createdOfflineAt: new Date().toISOString(),
          },
          {
            clientGeneratedId: oldDroppedCid,
            entityType: 'DRIVER',
            localStatus: 'PENDING',
            displayLabel: 'Ancien dossier',
            documentsCount: 0,
            hasPhotos: false,
            createdOfflineAt: new Date().toISOString(),
          },
        ],
      });

    expect(hbRes.status).toBe(200);
    // Reconciled back to device automatically!
    expect(hbRes.body.data.reconciledClientIds).toContain(confirmedCid);

    // Check masked displayLabel in DB snapshot & never kept as PENDING
    const snapConfirmed = await prisma.deviceSyncQueueSnapshot.findUnique({
      where: {
        deviceId_agentUserId_clientMutationId: {
          deviceId: devicePrimary,
          agentUserId: agentA.id,
          clientMutationId: confirmedCid,
        },
      },
    });
    expect(snapConfirmed.localStatus).toBe('SYNCED');
    expect(snapConfirmed.queueSourceKind).toBe('SERVER_CONFIRMED');
    expect(snapConfirmed.displayLabel).not.toContain('622998877');
    expect(snapConfirmed.displayLabel).not.toContain('123456789012');

    // Second heartbeat drops oldDroppedCid -> snapshot row transitions to STALE automatically
    await request(app)
      .post('/api/v1/sync/device-heartbeat')
      .set('Authorization', `Bearer ${agentABoundToken}`)
      .set('X-Device-Id', devicePrimary)
      .send({
        deviceId: devicePrimary,
        platform: 'MOBILE_FLUTTER',
        items: [
          {
            clientGeneratedId: pendingOwnerCid,
            entityType: 'OWNER',
            localStatus: 'PENDING',
            displayLabel: 'Propriétaire Batch Parent',
            documentsCount: 0,
            hasPhotos: false,
            createdOfflineAt: new Date().toISOString(),
          },
          {
            clientGeneratedId: pendingVehicleCid,
            entityType: 'VEHICLE',
            localStatus: 'FAILED',
            parentClientMutationId: pendingOwnerCid,
            displayLabel: 'AA-1234-GN Moto',
            documentsCount: 0,
            hasPhotos: false,
            retryCount: 1,
            errorCode: 'NETWORK_INTERRUPTED',
            errorMessage: 'Connexion perdue pendant transfert base64 data:image/jpeg;base64,AAAA',
            createdOfflineAt: new Date().toISOString(),
          },
        ],
      });

    const staleSnap = await prisma.deviceSyncQueueSnapshot.findUnique({
      where: {
        deviceId_agentUserId_clientMutationId: {
          deviceId: devicePrimary,
          agentUserId: agentA.id,
          clientMutationId: oldDroppedCid,
        },
      },
    });
    expect(staleSnap.localStatus).toBe('STALE');

    const failSnap = await prisma.deviceSyncQueueSnapshot.findUnique({
      where: {
        deviceId_agentUserId_clientMutationId: {
          deviceId: devicePrimary,
          agentUserId: agentA.id,
          clientMutationId: pendingVehicleCid,
        },
      },
    });
    expect(failSnap.errorMessage).toContain('[DOCUMENT_BINAIRE]');
  });

  test('4. Commandes distantes : expansion dépendances, verrouillage concurrence 409, idempotence, hors-ligne QUEUED_OFFLINE -> reconnexion & reprise ACK perdu', async () => {
    // 4a. Offline device queuing
    await prisma.syncDevice.create({
      data: {
        deviceId: deviceOffline,
        platform: 'MOBILE_FLUTTER',
        lastAgentUserId: agentA.id,
        lastAgentName: 'Moussa Keita',
        isActive: true,
        isRevoked: false,
        isOnline: false,
        socketConnected: false,
        lastSeenAt: new Date(Date.now() - 5 * 60 * 1000),
      },
    });

    const offlineCmdRes = await request(app)
      .post('/api/v1/it/sync/commands')
      .set('Authorization', `Bearer ${itToken}`)
      .set('Idempotency-Key', `idem-off-${runSuffix}`)
      .send({
        deviceId: deviceOffline,
        commandType: 'SYNC_ALL',
        reason: 'Relance planifiée appareil terrain hors ligne',
      });
    expect(offlineCmdRes.status).toBe(201);
    expect(offlineCmdRes.body.data.command.status).toBe('QUEUED_OFFLINE');
    expect(offlineCmdRes.body.data.isDeviceOffline).toBe(true);
    expect(offlineCmdRes.body.message).toContain('APPAREIL HORS LIGNE');

    // Concurrent command on same offline device MUST fail with 409 SYNC_COMMAND_ALREADY_ACTIVE
    const conflictCmdRes = await request(app)
      .post('/api/v1/it/sync/commands')
      .set('Authorization', `Bearer ${itToken}`)
      .send({
        deviceId: deviceOffline,
        commandType: 'RETRY_FAILED',
        reason: 'Double commande concurrente',
      });
    expect(conflictCmdRes.status).toBe(409);
    expect(conflictCmdRes.body.code).toBe('SYNC_COMMAND_ALREADY_ACTIVE');

    // Duplicate Idempotency-Key returns same command cleanly
    const idemReuseRes = await request(app)
      .post('/api/v1/it/sync/commands')
      .set('Authorization', `Bearer ${itToken}`)
      .set('Idempotency-Key', `idem-off-${runSuffix}`)
      .send({
        deviceId: deviceOffline,
        commandType: 'SYNC_ALL',
        reason: 'Relance planifiée appareil terrain hors ligne',
      });
    expect(idemReuseRes.status).toBe(200);
    expect(idemReuseRes.body.data.reused).toBe(true);
    expect(idemReuseRes.body.data.command.id).toBe(offlineCmdRes.body.data.command.id);

    // Cancel offline queued command preserves local queue & logs audit/trace
    const cancelRes = await request(app)
      .post(`/api/v1/it/sync/commands/${offlineCmdRes.body.data.command.id}/cancel`)
      .set('Authorization', `Bearer ${itToken}`)
      .send({ reason: 'Annulation test validée par IT' });
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.data.command.status).toBe('CANCELLED');

    // 4b. Target devicePrimary with SYNC_SINGLE on child VEHICLE -> must expand parent OWNER automatically!
    const vehicleSnap = await prisma.deviceSyncQueueSnapshot.findFirst({
      where: { deviceId: devicePrimary, entityType: 'VEHICLE', localStatus: 'FAILED' },
    });
    const ownerSnap = await prisma.deviceSyncQueueSnapshot.findFirst({
      where: { deviceId: devicePrimary, entityType: 'OWNER', localStatus: 'PENDING' },
    });
    expect(vehicleSnap).toBeTruthy();
    expect(ownerSnap).toBeTruthy();

    const batchOwnerCid = ownerSnap.clientMutationId;
    const batchVehicleCid = vehicleSnap.clientMutationId;

    const singleCmdRes = await request(app)
      .post('/api/v1/it/sync/commands')
      .set('Authorization', `Bearer ${itToken}`)
      .send({
        deviceId: devicePrimary,
        commandType: 'SYNC_SINGLE',
        clientGeneratedIds: [batchVehicleCid],
        reason: 'Relancer véhicule avec dépendance propriétaire',
      });
    expect(singleCmdRes.status).toBe(201);
    const expandedIds = singleCmdRes.body.data.command.clientGeneratedIds;
    expect(expandedIds).toContain(batchVehicleCid);
    expect(expandedIds).toContain(batchOwnerCid);

    const cmdId = singleCmdRes.body.data.command.id;

    // Multi-agent isolation: Agent B cannot ACK Agent A's targeted command
    const wrongAgentAck = await request(app)
      .post(`/api/v1/sync/commands/${cmdId}/ack`)
      .set('Authorization', `Bearer ${agentBBoundToken}`)
      .set('X-Device-Id', devicePrimary)
      .send({ deviceId: devicePrimary, totalItems: 2 });
    expect(wrongAgentAck.status).toBe(403);
    expect(wrongAgentAck.body.code).toBe('COMMAND_AGENT_MISMATCH');

    // Agent A ACKs + retries ACK (lost ACK recovery idempotency)
    const ack1 = await request(app)
      .post(`/api/v1/sync/commands/${cmdId}/ack`)
      .set('Authorization', `Bearer ${agentABoundToken}`)
      .set('X-Device-Id', devicePrimary)
      .send({ deviceId: devicePrimary, totalItems: 2 });
    expect(ack1.status).toBe(200);
    expect(ack1.body.data.command.status).toBe('EXECUTING');

    const ack2 = await request(app)
      .post(`/api/v1/sync/commands/${cmdId}/ack`)
      .set('Authorization', `Bearer ${agentABoundToken}`)
      .set('X-Device-Id', devicePrimary)
      .send({ deviceId: devicePrimary, totalItems: 2 });
    expect(ack2.status).toBe(200);
    expect(ack2.body.data.command.status).toBe('EXECUTING');

    // Push Owner -> Vehicle under remote command and Agent A identity
    const ownerNin = `N${runSuffix}9901`;
    const vehPlate = `RC-${runSuffix.slice(-4)}-GN`;
    const vehVin = `1HGCM82633A${runSuffix.slice(-6)}`.padEnd(17, '0').slice(0, 17);
    createdNins.push(ownerNin);
    createdPlates.push(vehPlate);

    const pushRes = await request(app)
      .post('/api/v1/sync/push')
      .set('Authorization', `Bearer ${agentABoundToken}`)
      .set('X-Device-Id', devicePrimary)
      .set('X-IT-Sync-Command-Id', cmdId)
      .send({
        deviceId: devicePrimary,
        remoteCommandId: cmdId,
        triggerType: 'REMOTE_SYNC_SINGLE',
        items: [
          {
            clientGeneratedId: batchOwnerCid,
            entityType: 'OWNER',
            createdOfflineAt: new Date().toISOString(),
            payload: {
              ownerType: 'INDIVIDU',
              firstName: 'Alhassane',
              lastName: 'Diallo',
              phoneNumber: `+224624${runSuffix.slice(-6)}`,
              nin: ownerNin,
              cniStatus: 'PAS_DISPONIBLE',
              communeId: testCommune?.id,
              agentUserId: agentA.id,
            },
          },
          {
            clientGeneratedId: batchVehicleCid,
            entityType: 'VEHICLE',
            createdOfflineAt: new Date().toISOString(),
            payload: {
              plateNumber: vehPlate,
              chassisVin: vehVin,
              vehicleType: 'TAXI_COLLECTIF',
              make: 'Toyota',
              model: 'Corolla',
              year: 2020,
              seatingCapacity: 5,
              color: 'Jaune',
              ownerClientGeneratedId: batchOwnerCid,
              communeId: testCommune?.id,
              agentUserId: agentA.id,
              documents: [makeDoc('CARTE_GRISE', 'cg.jpg')],
            },
          },
        ],
      });

    expect(pushRes.status).toBe(200);
    expect(pushRes.body.data.accepted).toBe(2);

    const progRes = await request(app)
      .post(`/api/v1/sync/commands/${cmdId}/progress`)
      .set('Authorization', `Bearer ${agentABoundToken}`)
      .set('X-Device-Id', devicePrimary)
      .send({
        deviceId: devicePrimary,
        status: 'COMPLETED',
        totalItems: 2,
        processedItems: 2,
        acceptedCount: 2,
        duplicateCount: 0,
        conflictCount: 0,
        failedCount: 0,
      });
    expect(progRes.status).toBe(200);
    expect(progRes.body.data.command.status).toBe('COMPLETED');
    createdAttemptClientIds.push(batchOwnerCid, batchVehicleCid);

    // Check SyncAttemptLog captured real executor (AGENT_TERRAIN) + commandId!
    const attemptLogs = await prisma.syncAttemptLog.findMany({
      where: { commandId: cmdId },
    });
    expect(attemptLogs.length).toBe(2);
    for (const log of attemptLogs) {
      expect(log.triggeredByUserId).toBe(agentA.id);
      expect(log.triggeredByRole).toContain('AGENT_TERRAIN');
      expect(log.outcome).toBe('SUCCESS');
    }
  });

  test('5. Immutabilité PostgreSQL stricte : triggers SQL bloquent UPDATE/DELETE sur sync_attempt_logs & DELETE sur devices/commands', async () => {
    const anyLog = await prisma.syncAttemptLog.findFirst();
    expect(anyLog).toBeTruthy();

    let updateFailed = false;
    try {
      await prisma.$executeRawUnsafe(
        `UPDATE "sync_attempt_logs" SET outcome = 'ERROR' WHERE id = '${anyLog.id}'`
      );
    } catch (err) {
      updateFailed = true;
      expect(String(err.message)).toMatch(/immutable append-only|forbidden/i);
    }
    expect(updateFailed).toBe(true);

    let deleteLogFailed = false;
    try {
      await prisma.$executeRawUnsafe(
        `DELETE FROM "sync_attempt_logs" WHERE id = '${anyLog.id}'`
      );
    } catch (err) {
      deleteLogFailed = true;
      expect(String(err.message)).toMatch(/immutable append-only|forbidden/i);
    }
    expect(deleteLogFailed).toBe(true);

    const cmdCount = await prisma.remoteSyncCommand.count({
      where: { deviceId: devicePrimary },
    });
    expect(cmdCount).toBeGreaterThan(0);

    let deleteCmdFailed = false;
    try {
      await prisma.$executeRawUnsafe(
        `DELETE FROM "remote_sync_commands" WHERE device_id = '${devicePrimary}'`
      );
    } catch (err) {
      deleteCmdFailed = true;
      expect(String(err.message)).toMatch(/cannot be deleted|forbidden/i);
    }
    expect(deleteCmdFailed).toBe(true);

    let deleteDevFailed = false;
    try {
      await prisma.$executeRawUnsafe(
        `DELETE FROM "sync_devices" WHERE device_id = '${devicePrimary}'`
      );
    } catch (err) {
      deleteDevFailed = true;
      expect(String(err.message)).toMatch(/cannot be physically deleted|forbidden/i);
    }
    expect(deleteDevFailed).toBe(true);

    // Global IT Delete endpoint must also reject deletion of technical sync audit targets
    const protectedRes = await request(app)
      .post('/api/v1/it/global-data/sync_attempt_logs/delete')
      .set('Authorization', `Bearer ${itToken}`)
      .send({ ids: [anyLog.id], reason: 'Attempt purge' });
    expect([400, 403, 404]).toContain(protectedRes.status);
  });

  test('6. Exception Maintenance strictement contrôlée : faux en-tête bloqué 503, commande autorisée exécutée, routes métier restent 503 + audit IT_MAINTENANCE_SYNC_EXECUTION', async () => {
    const allowedUnionCid = crypto.randomUUID();
    const unauthorizedCid = crypto.randomUUID();
    const unionCode = `MNT${runSuffix.slice(-4)}`;
    createdClientIds.push(allowedUnionCid, unauthorizedCid);
    createdUnionCodes.push(unionCode);

    // Declare snapshot for allowedUnionCid
    await request(app)
      .post('/api/v1/sync/device-heartbeat')
      .set('Authorization', `Bearer ${agentABoundToken}`)
      .set('X-Device-Id', devicePrimary)
      .send({
        deviceId: devicePrimary,
        platform: 'MOBILE_FLUTTER',
        items: [
          {
            clientGeneratedId: allowedUnionCid,
            entityType: 'UNION',
            localStatus: 'PENDING',
            displayLabel: 'Syndicat Exception Maintenance',
            documentsCount: 0,
            hasPhotos: false,
            createdOfflineAt: new Date().toISOString(),
          },
        ],
      });

    // Enable Global Maintenance Mode by IT
    const enableMaintRes = await request(app)
      .post('/api/v1/it/maintenance/enable')
      .set('Authorization', `Bearer ${itToken}`)
      .send({
        reason: 'Test exception synchronisation contrôlée',
        message: 'Intervention technique AOTUC en cours.',
      });
    expect(enableMaintRes.status).toBe(200);

    // 6a. Normal business endpoints remain 503 for Agent A — even WITH fake X-IT-Sync-Command-Id header!
    const fakeHeaderBiz = await request(app)
      .get('/api/v1/sync/pull')
      .set('Authorization', `Bearer ${agentABoundToken}`)
      .set('X-Device-Id', devicePrimary)
      .set('X-IT-Sync-Command-Id', '00000000-0000-4000-8000-000000000099');
    expect(fakeHeaderBiz.status).toBe(503);
    expect(fakeHeaderBiz.body.code).toBe('MAINTENANCE_MODE');

    const fakeHeaderPush = await request(app)
      .post('/api/v1/sync/push')
      .set('Authorization', `Bearer ${agentABoundToken}`)
      .set('X-Device-Id', devicePrimary)
      .set('X-IT-Sync-Command-Id', '00000000-0000-4000-8000-000000000099')
      .send({
        deviceId: devicePrimary,
        items: [
          {
            clientGeneratedId: allowedUnionCid,
            entityType: 'UNION',
            createdOfflineAt: new Date().toISOString(),
            payload: { name: 'Should fail 503' },
          },
        ],
      });
    expect(fakeHeaderPush.status).toBe(503);

    // 6b. Command created WITHOUT allowDuringMaintenance=true still MUST NOT unlock push during Maintenance!
    const disallowedCmdRes = await request(app)
      .post('/api/v1/it/sync/commands')
      .set('Authorization', `Bearer ${itToken}`)
      .send({
        deviceId: devicePrimary,
        targetAgentUserId: agentA.id,
        commandType: 'SYNC_SINGLE',
        clientGeneratedIds: [allowedUnionCid],
        reason: 'Commande sans autorisation Maintenance',
        allowDuringMaintenance: false,
      });
    expect(disallowedCmdRes.status).toBe(201);
    const disallowedCmdId = disallowedCmdRes.body.data.command.id;

    const pushDisallowed = await request(app)
      .post('/api/v1/sync/push')
      .set('Authorization', `Bearer ${agentABoundToken}`)
      .set('X-Device-Id', devicePrimary)
      .set('X-IT-Sync-Command-Id', disallowedCmdId)
      .send({
        deviceId: devicePrimary,
        remoteCommandId: disallowedCmdId,
        items: [
          {
            clientGeneratedId: allowedUnionCid,
            entityType: 'UNION',
            createdOfflineAt: new Date().toISOString(),
            payload: { name: 'Should fail 503' },
          },
        ],
      });
    expect(pushDisallowed.status).toBe(503);

    // Cancel disallowed command cleanly first
    await request(app)
      .post(`/api/v1/it/sync/commands/${disallowedCmdId}/cancel`)
      .set('Authorization', `Bearer ${itToken}`)
      .send({ reason: 'Remplacée par commande autorisée en Maintenance' });

    // 6c. IT authorizes explicit allowDuringMaintenance=true command for [allowedUnionCid]
    const authCmdRes = await request(app)
      .post('/api/v1/it/sync/commands')
      .set('Authorization', `Bearer ${itToken}`)
      .send({
        deviceId: devicePrimary,
        targetAgentUserId: agentA.id,
        commandType: 'SYNC_SINGLE',
        clientGeneratedIds: [allowedUnionCid],
        reason: 'Déblocage urgent dossier bloqué pendant Maintenance',
        allowDuringMaintenance: true,
        ttlMinutes: 15,
      });
    expect(authCmdRes.status).toBe(201);
    const authCmdId = authCmdRes.body.data.command.id;

    // Heartbeat in Maintenance returns ONLY this allowDuringMaintenance command
    const hbMaint = await request(app)
      .post('/api/v1/sync/device-heartbeat')
      .set('Authorization', `Bearer ${agentABoundToken}`)
      .set('X-Device-Id', devicePrimary)
      .send({ deviceId: devicePrimary, platform: 'MOBILE_FLUTTER', items: [] });
    expect(hbMaint.status).toBe(200);
    expect(hbMaint.body.data.maintenanceRestricted).toBe(true);
    expect(hbMaint.body.data.pendingCommands.map((c) => c.id)).toContain(authCmdId);

    // ACK allowed
    const ackMaint = await request(app)
      .post(`/api/v1/sync/commands/${authCmdId}/ack`)
      .set('Authorization', `Bearer ${agentABoundToken}`)
      .set('X-Device-Id', devicePrimary)
      .set('X-IT-Sync-Command-Id', authCmdId)
      .send({ deviceId: devicePrimary, totalItems: 1 });
    expect(ackMaint.status).toBe(200);

    // Unauthorized clientGeneratedId using the valid authCmdId MUST BE REJECTED 503!
    const pushWrongCid = await request(app)
      .post('/api/v1/sync/push')
      .set('Authorization', `Bearer ${agentABoundToken}`)
      .set('X-Device-Id', devicePrimary)
      .set('X-IT-Sync-Command-Id', authCmdId)
      .send({
        deviceId: devicePrimary,
        remoteCommandId: authCmdId,
        items: [
          {
            clientGeneratedId: unauthorizedCid,
            entityType: 'UNION',
            createdOfflineAt: new Date().toISOString(),
            payload: { name: 'Non autorisé', code: `BAD${runSuffix.slice(-3)}`, communeId: testCommune?.id },
          },
        ],
      });
    expect(pushWrongCid.status).toBe(503);

    // Authorized clientGeneratedId succeeds cleanly
    const pushAllowed = await request(app)
      .post('/api/v1/sync/push')
      .set('Authorization', `Bearer ${agentABoundToken}`)
      .set('X-Device-Id', devicePrimary)
      .set('X-IT-Sync-Command-Id', authCmdId)
      .send({
        deviceId: devicePrimary,
        remoteCommandId: authCmdId,
        triggerType: 'REMOTE_SYNC_SINGLE',
        items: [
          {
            clientGeneratedId: allowedUnionCid,
            entityType: 'UNION',
            createdOfflineAt: new Date().toISOString(),
            payload: {
              name: 'Syndicat Exception Maintenance',
              code: unionCode,
              contactPhone: '+224622110099',
              communeId: testCommune?.id,
              agentUserId: agentA.id,
            },
          },
        ],
      });
    expect(pushAllowed.status).toBe(200);
    expect(pushAllowed.body.data.accepted).toBe(1);

    // Every Maintenance bypass must be logged in AuditLog AND ItSecurityTrace!
    const trace = await prisma.itSecurityTrace.findFirst({
      where: {
        action: 'IT_MAINTENANCE_SYNC_EXECUTION',
        targetRecordId: authCmdId,
      },
    });
    expect(trace).toBeTruthy();

    // Even while holding authCmdId, normal business routes remain 503!
    const driversBlocked = await request(app)
      .get('/api/v1/registration/drivers')
      .set('Authorization', `Bearer ${agentABoundToken}`)
      .set('X-Device-Id', devicePrimary)
      .set('X-IT-Sync-Command-Id', authCmdId);
    expect(driversBlocked.status).toBe(503);

    // Disable Maintenance
    const disableRes = await request(app)
      .post('/api/v1/it/maintenance/disable')
      .set('Authorization', `Bearer ${itToken}`)
      .send({ reason: 'Fin test maintenance' });
    expect(disableRes.status).toBe(200);
  });

  test('7. Revue préproduction sécurité étendue : sessions expirées/révoquées, commandes expirées, TRUNCATE triggers, non-usurpation IT et routes bloquées sous Maintenance', async () => {
    const secDeviceId = `SM-SEC-AUDIT-${runSuffix}`;
    createdDeviceIds.push(secDeviceId);

    const loginSec = await request(app).post('/api/v1/auth/login').send({
      identifier: agentA.email,
      password: testPassword,
      deviceId: secDeviceId,
      deviceName: 'Audit Device Sec',
    });
    expect(loginSec.status).toBe(200);
    const secToken = loginSec.body.data.accessToken;
    const secDecoded = jwt.decode(secToken);

    // 7a. Expired JWT token rejected with 401 TOKEN_EXPIRED
    const expiredJwt = jwt.sign(
      { sub: agentA.id, email: agentA.email, roles: ['AGENT_TERRAIN'], deviceId: secDeviceId },
      config.JWT_ACCESS_SECRET,
      { expiresIn: -10 }
    );
    const expJwtRes = await request(app)
      .post('/api/v1/sync/device-heartbeat')
      .set('Authorization', `Bearer ${expiredJwt}`)
      .set('X-Device-Id', secDeviceId)
      .send({ deviceId: secDeviceId, items: [] });
    expect(expJwtRes.status).toBe(401);
    expect(expJwtRes.body.code).toBe('TOKEN_EXPIRED');

    // 7b. Revoked SyncDeviceSession (even on active device) rejected with 401 DEVICE_REVOKED
    await prisma.syncDeviceSession.updateMany({
      where: { deviceId: secDeviceId, userId: agentA.id, tokenFamily: secDecoded.tokenFamily },
      data: { isActive: false, revokedReason: 'Session audit fermée' },
    });
    const revSessRes = await request(app)
      .post('/api/v1/sync/device-heartbeat')
      .set('Authorization', `Bearer ${secToken}`)
      .set('X-Device-Id', secDeviceId)
      .send({ deviceId: secDeviceId, items: [] });
    expect(revSessRes.status).toBe(401);
    expect(revSessRes.body.code).toBe('DEVICE_REVOKED');

    // Restore session and test deactivateDevice -> preserves history while blocking existing JWT
    await prisma.syncDeviceSession.updateMany({
      where: { deviceId: secDeviceId, userId: agentA.id, tokenFamily: secDecoded.tokenFamily },
      data: { isActive: true, revokedReason: null },
    });
    const deactRes = await request(app)
      .post(`/api/v1/it/sync/devices/${secDeviceId}/deactivate`)
      .set('Authorization', `Bearer ${itToken}`)
      .send({ reason: 'Fin de service tablette audit' });
    expect(deactRes.status).toBe(200);

    const blockedAfterDeact = await request(app)
      .post('/api/v1/sync/device-heartbeat')
      .set('Authorization', `Bearer ${secToken}`)
      .set('X-Device-Id', secDeviceId)
      .send({ deviceId: secDeviceId, items: [] });
    expect(blockedAfterDeact.status).toBe(401);
    expect(blockedAfterDeact.body.code).toBe('DEVICE_REVOKED');

    await request(app)
      .post(`/api/v1/it/sync/devices/${secDeviceId}/restore`)
      .set('Authorization', `Bearer ${itToken}`)
      .send({ reason: 'Réactivation pour fin de tests' });

    // 7c. Expired command rejected (409 COMMAND_NOT_EXECUTABLE) & IT cannot ACK another device's command
    const freshLogin = await request(app).post('/api/v1/auth/login').send({
      identifier: agentA.email,
      password: testPassword,
      deviceId: secDeviceId,
    });
    const freshToken = freshLogin.body.data.accessToken;

    const expiredCmd = await prisma.remoteSyncCommand.create({
      data: {
        deviceId: secDeviceId,
        targetAgentUserId: agentA.id,
        requestedByItUserId: itUser.id,
        requestedByItEmail: itUser.email,
        commandType: 'SYNC_ALL',
        reason: 'Commande déjà expirée audit',
        status: 'DISPATCHED',
        allowDuringMaintenance: true,
        expiresAt: new Date(Date.now() - 60 * 1000),
      },
    });
    const expAckRes = await request(app)
      .post(`/api/v1/sync/commands/${expiredCmd.id}/ack`)
      .set('Authorization', `Bearer ${freshToken}`)
      .set('X-Device-Id', secDeviceId)
      .send({ deviceId: secDeviceId, totalItems: 1 });
    expect(expAckRes.status).toBe(409);
    expect(expAckRes.body.code).toBe('COMMAND_NOT_EXECUTABLE');

    // IT user attempting to ACK/execute on secDeviceId MUST fail (COMMAND_DEVICE_MISMATCH / DEVICE_IDENTITY_MISMATCH)
    const activeSecCmd = await request(app)
      .post('/api/v1/it/sync/commands')
      .set('Authorization', `Bearer ${itToken}`)
      .send({
        deviceId: secDeviceId,
        targetAgentUserId: agentA.id,
        commandType: 'SYNC_ALL',
        reason: 'Commande active test isolation IT',
        allowDuringMaintenance: true,
      });
    expect(activeSecCmd.status).toBe(201);
    const activeSecCmdId = activeSecCmd.body.data.command.id;

    const itHijackAck = await request(app)
      .post(`/api/v1/sync/commands/${activeSecCmdId}/ack`)
      .set('Authorization', `Bearer ${itToken}`)
      .set('X-Device-Id', secDeviceId)
      .send({ deviceId: secDeviceId, totalItems: 1 });
    expect(itHijackAck.status).toBe(403);

    const itWrongDevAck = await request(app)
      .post(`/api/v1/sync/commands/${activeSecCmdId}/ack`)
      .set('Authorization', `Bearer ${itToken}`)
      .set('X-Device-Id', `WEB-IT-${runSuffix}`)
      .send({ deviceId: `WEB-IT-${runSuffix}`, totalItems: 1 });
    expect(itWrongDevAck.status).toBe(403);
    expect(itWrongDevAck.body.code).toBe('COMMAND_DEVICE_MISMATCH');

    // 7d. Verify ALL business routes remain strictly blocked 503 during Maintenance even with valid X-IT-Sync-Command-Id
    await request(app)
      .post('/api/v1/it/maintenance/enable')
      .set('Authorization', `Bearer ${itToken}`)
      .send({ reason: 'Audit routes bloquées Maintenance', message: 'Maintenance audit' });

    const protectedPathsDuringMaint = [
      ['get', '/api/v1/registration/owners'],
      ['get', '/api/v1/registration/vehicles'],
      ['get', '/api/v1/validation/requests'],
      ['get', '/api/v1/badges'],
      ['get', '/api/v1/unions'],
      ['get', '/api/v1/chat/conversations'],
      ['get', `/api/v1/sync/commands/pending?deviceId=${secDeviceId}`],
    ];
    for (const [method, urlPath] of protectedPathsDuringMaint) {
      const blocked = await request(app)[method](urlPath)
        .set('Authorization', `Bearer ${freshToken}`)
        .set('X-Device-Id', secDeviceId)
        .set('X-IT-Sync-Command-Id', activeSecCmdId);
      expect(blocked.status).toBe(503);
      expect(blocked.body.code).toBe('MAINTENANCE_MODE');
    }

    // Expired command ID in Maintenance header ALSO blocked 503
    const expiredMaintPush = await request(app)
      .post('/api/v1/sync/push')
      .set('Authorization', `Bearer ${freshToken}`)
      .set('X-Device-Id', secDeviceId)
      .set('X-IT-Sync-Command-Id', expiredCmd.id)
      .send({ deviceId: secDeviceId, remoteCommandId: expiredCmd.id, items: [] });
    expect(expiredMaintPush.status).toBe(503);

    await request(app)
      .post('/api/v1/it/maintenance/disable')
      .set('Authorization', `Bearer ${itToken}`)
      .send({ reason: 'Fin audit Maintenance' });

    // Cancel activeSecCmd cleanly
    await request(app)
      .post(`/api/v1/it/sync/commands/${activeSecCmdId}/cancel`)
      .set('Authorization', `Bearer ${itToken}`)
      .send({ reason: 'Clôture audit test 7' });

    // 7e. PostgreSQL TRUNCATE ... CASCADE triggers forbid truncation even with CASCADE across all 3 sync audit/history tables + it_security_traces
    for (const tableName of ['sync_attempt_logs', 'remote_sync_commands', 'sync_devices', 'it_security_traces']) {
      let truncFailed = false;
      try {
        await prisma.$executeRawUnsafe(`TRUNCATE TABLE "${tableName}" CASCADE`);
      } catch (err) {
        truncFailed = true;
        expect(String(err.message)).toMatch(/forbidden|cannot be/i);
      }
      expect(truncFailed).toBe(true);
    }
  });
});
