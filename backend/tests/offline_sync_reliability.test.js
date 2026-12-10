import crypto from 'crypto';
import request from 'supertest';
import { jest } from '@jest/globals';
import app from '../src/app.js';
import jwt from 'jsonwebtoken';
import config from '../src/config/index.js';
import prisma from '../src/utils/prisma.js';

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

describe('Offline Mode, Sync Engine Reliability & Idempotency Regression Suite', () => {
  jest.setTimeout(45000);

  const runSuffix = `${Date.now().toString().slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
  let agentUser;
  let matotoCommune;
  let agentToken;
  let distributorToken;
  let chefToken;
  let directorToken;

  const createdMutationIds = [];
  const createdClientIds = [];
  const createdUnionCodes = [];
  const createdNins = [];
  const createdPlates = [];

  beforeAll(async () => {
    matotoCommune = await prisma.commune.findFirst({ where: { code: 'MTT' } });
    if (!matotoCommune) {
      matotoCommune = await prisma.commune.findFirst();
    }
    agentUser = await prisma.user.findFirst({ where: { email: 'agent.matoto@aotuc.test' } });
    if (!agentUser) {
      agentUser = await prisma.user.findFirst({ where: { isActive: true } });
    }
    if (!agentUser) {
      throw new Error('No active user found in isolated test database');
    }

    agentToken = jwt.sign(
      {
        sub: agentUser.id,
        email: agentUser.email,
        phoneNumber: agentUser.phoneNumber,
        roles: ['AGENT_TERRAIN'],
        communeId: matotoCommune?.id || null,
      },
      config.JWT_ACCESS_SECRET,
      { expiresIn: '15m' }
    );

    chefToken = jwt.sign(
      {
        sub: agentUser.id,
        email: agentUser.email,
        phoneNumber: agentUser.phoneNumber,
        roles: ['CHEF_SERVICE'],
        communeId: matotoCommune?.id || null,
      },
      config.JWT_ACCESS_SECRET,
      { expiresIn: '15m' }
    );

    directorToken = jwt.sign(
      {
        sub: agentUser.id,
        email: agentUser.email,
        phoneNumber: agentUser.phoneNumber,
        roles: ['DIRECTOR'],
        communeId: matotoCommune?.id || null,
      },
      config.JWT_ACCESS_SECRET,
      { expiresIn: '15m' }
    );

    distributorToken = jwt.sign(
      {
        sub: agentUser.id,
        roles: ['DISTRIBUTEUR'],
        communeId: matotoCommune?.id || null,
      },
      config.JWT_ACCESS_SECRET,
      { expiresIn: '15m' }
    );
  });

  afterAll(async () => {
    try {
      if (createdMutationIds.length > 0) {
        await prisma.offlineSyncMutation.deleteMany({
          where: { clientMutationId: { in: createdMutationIds } },
        });
      }
      if (createdPlates.length > 0) {
        const vehIds = (
          await prisma.vehicle.findMany({
            where: { plateNumber: { in: createdPlates } },
            select: { id: true },
          })
        ).map((v) => v.id);
        if (vehIds.length > 0) {
          await prisma.document.deleteMany({ where: { vehicleId: { in: vehIds } } });
          await prisma.validationRequest.deleteMany({
            where: { targetEntityId: { in: vehIds } },
          });
          await prisma.vehicleAssignment.deleteMany({ where: { vehicleId: { in: vehIds } } });
          await prisma.vehicle.deleteMany({ where: { id: { in: vehIds } } });
        }
      }
      if (createdNins.length > 0) {
        const people = await prisma.person.findMany({
          where: { nin: { in: createdNins } },
          select: { id: true },
        });
        const personIds = people.map((p) => p.id);
        const drivers = await prisma.driver.findMany({
          where: { personId: { in: personIds } },
          select: { id: true },
        });
        const owners = await prisma.owner.findMany({
          where: { personId: { in: personIds } },
          select: { id: true },
        });
        await prisma.validationRequest.deleteMany({
          where: {
            targetEntityId: {
              in: [...drivers.map((d) => d.id), ...owners.map((o) => o.id)],
            },
          },
        });
        await prisma.document.deleteMany({ where: { personId: { in: personIds } } });
        await prisma.driver.deleteMany({ where: { personId: { in: personIds } } });
        await prisma.owner.deleteMany({ where: { personId: { in: personIds } } });
        await prisma.person.deleteMany({ where: { id: { in: personIds } } });
      }
      if (createdUnionCodes.length > 0) {
        await prisma.transportUnion.deleteMany({
          where: { code: { in: createdUnionCodes } },
        });
      }
    } catch (_) {
      // Ignore cleanup errors on isolated test DB
    }
  });

  it('1. Strict dependency sorting puts UNION (priority 0) before OWNER, DRIVER, VEHICLE, DOCUMENT even when submitted reversed', async () => {
    const unionCid = crypto.randomUUID();
    const ownerCid = crypto.randomUUID();
    const driverCid = crypto.randomUUID();
    const vehicleCid = crypto.randomUUID();
    const docCid = crypto.randomUUID();
    const nowIso = new Date().toISOString();

    createdMutationIds.push(unionCid, ownerCid, driverCid, vehicleCid, docCid);
    createdClientIds.push(unionCid, ownerCid, driverCid, vehicleCid, docCid);

    const unionCode = `SYN-${runSuffix}`;
    const ownerNin = `NIN-REL-O-${runSuffix}`;
    const driverNin = `NIN-REL-D-${runSuffix}`;
    const plateNumber = `REL-${runSuffix.slice(0, 4)}-GN`;
    const chassisVin = `1HGCM82633A${runSuffix.slice(-6).padStart(6, '0')}`;

    createdUnionCodes.push(unionCode);
    createdNins.push(ownerNin, driverNin);
    createdPlates.push(plateNumber);

    // Intentionally push completely REVERSED: DOCUMENT -> VEHICLE -> DRIVER -> OWNER -> UNION
    const pushRes = await request(app)
      .post('/api/v1/sync/push')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        deviceId: `DEV-${runSuffix}`,
        items: [
          {
            clientGeneratedId: docCid,
            entityType: 'DOCUMENT',
            createdOfflineAt: nowIso,
            payload: {
              driverClientGeneratedId: driverCid,
              category: 'PERMIS_CONDUIRE_VERSO',
              originalName: 'permis_verso.jpg',
              mimeType: 'image/jpeg',
              base64Data: VALID_JPEG_BASE64,
              sizeBytes: VALID_JPEG_BYTES.length,
              fileHashSha256: VALID_JPEG_SHA256,
            },
          },
          {
            clientGeneratedId: vehicleCid,
            entityType: 'VEHICLE',
            createdOfflineAt: nowIso,
            payload: {
              ownerClientGeneratedId: ownerCid,
              driverClientGeneratedId: driverCid,
              plateNumber,
              registrationCardNumber: `CG-${runSuffix}`,
              chassisVin,
              vehicleType: 'TAXI_COLLECTIF',
              make: 'Toyota',
              model: 'Corolla',
              year: 2020,
              seatingCapacity: 5,
              communeId: matotoCommune.id,
              documents: [makeDoc('CARTE_GRISE', 'cg.jpg')],
            },
          },
          {
            clientGeneratedId: driverCid,
            entityType: 'DRIVER',
            createdOfflineAt: nowIso,
            payload: {
              firstName: 'Mamadou',
              lastName: 'Camara',
              nin: driverNin,
              phoneNumber: `+224621${runSuffix.slice(-6)}`,
              communeId: matotoCommune.id,
              unionClientGeneratedId: unionCid,
              drivingLicenseNumber: `PC-REL-${runSuffix}`,
              licenseCategory: 'B',
              documents: [
                makeDoc('PHOTO_PORTRAIT', 'portrait.jpg'),
                makeDoc('CNI_RECTO', 'cni.jpg'),
                makeDoc('PERMIS_CONDUIRE_RECTO', 'permis.jpg'),
              ],
            },
          },
          {
            clientGeneratedId: ownerCid,
            entityType: 'OWNER',
            createdOfflineAt: nowIso,
            payload: {
              ownerType: 'INDIVIDU',
              firstName: 'Ibrahima',
              lastName: 'Bah',
              nin: ownerNin,
              phoneNumber: `+224622${runSuffix.slice(-6)}`,
              communeId: matotoCommune.id,
              unionClientGeneratedId: unionCid,
              documents: [makeDoc('CNI_RECTO', 'owner_cni.jpg')],
            },
          },
          {
            clientGeneratedId: unionCid,
            entityType: 'UNION',
            createdOfflineAt: nowIso,
            payload: {
              code: unionCode,
              name: `Syndicat Test ${runSuffix}`,
              communeId: matotoCommune.id,
              status: 'ACTIF',
            },
          },
        ],
      });

    expect(pushRes.statusCode).toBe(200);
    const results = pushRes.body.data.results;
    expect(results).toHaveLength(5);

    // Every item must succeed (UNION processed first -> resolved inside OWNER/DRIVER -> VEHICLE -> DOCUMENT)
    for (const r of results) {
      expect(r.status).toBe('SUCCESS');
      expect(r.serverRecordId).toBeTruthy();
    }

    const unionRes = results.find((r) => r.clientGeneratedId === unionCid);
    const ownerRes = results.find((r) => r.clientGeneratedId === ownerCid);
    const driverRes = results.find((r) => r.clientGeneratedId === driverCid);
    const vehicleRes = results.find((r) => r.clientGeneratedId === vehicleCid);

    const dbOwner = await prisma.owner.findUnique({ where: { id: ownerRes.serverRecordId } });
    const dbDriver = await prisma.driver.findUnique({ where: { id: driverRes.serverRecordId } });
    const dbVehicle = await prisma.vehicle.findUnique({ where: { id: vehicleRes.serverRecordId } });
    const dbAssignment = await prisma.vehicleAssignment.findFirst({
      where: {
        vehicleId: vehicleRes.serverRecordId,
        driverId: driverRes.serverRecordId,
      },
    });

    expect(dbOwner.unionId).toBe(unionRes.serverRecordId);
    expect(dbDriver.unionId).toBe(unionRes.serverRecordId);
    expect(dbVehicle.ownerId).toBe(ownerRes.serverRecordId);
    expect(dbAssignment).toBeTruthy();

    // Verify L1 -> L2 -> L3 hierarchy still blocks AGENT_TERRAIN and DIRECTOR from skipping L2
    const valReq = await prisma.validationRequest.findFirst({
      where: { targetEntityId: driverRes.serverRecordId },
    });
    expect(valReq).toBeTruthy();
    expect(valReq.currentStatus).toBe('SOUMIS_NIVEAU2');

    const agentApproveRes = await request(app)
      .post(`/api/v1/validation/requests/${valReq.id}/transition`)
      .set('Authorization', `Bearer ${agentToken}`)
      .send({ action: 'FORWARD_TO_L3', comment: 'Attempt bypass' });
    expect(agentApproveRes.statusCode).toBe(403);

    const directorEarlyRes = await request(app)
      .post(`/api/v1/validation/requests/${valReq.id}/transition`)
      .set('Authorization', `Bearer ${directorToken}`)
      .send({ action: 'APPROVE_FINAL', comment: 'Attempt skip L2' });
    expect([400, 403, 409]).toContain(directorEarlyRes.statusCode);
  });

  it('2. Concurrent duplicate sync push with identical clientGeneratedId creates exactly ONE record (atomic idempotency)', async () => {
    const driverCid = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const nin = `NIN-CONC-${runSuffix}`;
    const phone = `+224623${runSuffix.slice(-6)}`;
    createdMutationIds.push(driverCid);
    createdNins.push(nin);

    const itemPayload = {
      deviceId: `DEV-${runSuffix}`,
      items: [
        {
          clientGeneratedId: driverCid,
          entityType: 'DRIVER',
          createdOfflineAt: nowIso,
          payload: {
            firstName: 'Oumar',
            lastName: 'Diallo',
            nin,
            phoneNumber: phone,
            communeId: matotoCommune.id,
            drivingLicenseNumber: `PC-CONC-${runSuffix}`,
            documents: [makeDoc('PHOTO_PORTRAIT', 'portrait.jpg')],
          },
        },
      ],
    };

    const [res1, res2, res3] = await Promise.all([
      request(app).post('/api/v1/sync/push').set('Authorization', `Bearer ${agentToken}`).send(itemPayload),
      request(app).post('/api/v1/sync/push').set('Authorization', `Bearer ${agentToken}`).send(itemPayload),
      request(app).post('/api/v1/sync/push').set('Authorization', `Bearer ${agentToken}`).send(itemPayload),
    ]);

    expect(res1.statusCode).toBe(200);
    expect(res2.statusCode).toBe(200);
    expect(res3.statusCode).toBe(200);

    const statuses = [
      res1.body.data.results[0].status,
      res2.body.data.results[0].status,
      res3.body.data.results[0].status,
    ];
    expect(
      statuses.filter((s) => s === 'SUCCESS' || s === 'ALREADY_SYNCED' || s === 'DUPLICATE')
    ).toHaveLength(3);

    const ids = new Set([
      res1.body.data.results[0].serverRecordId,
      res2.body.data.results[0].serverRecordId,
      res3.body.data.results[0].serverRecordId,
    ]);
    expect(ids.size).toBe(1);

    const driverCount = await prisma.driver.count({
      where: { person: { nin } },
    });
    expect(driverCount).toBe(1);
  });

  it('3. Direct online registration idempotency handles dropped HTTP response recovery via /sync/push with zero duplicates', async () => {
    const clientGeneratedId = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const driverNin = `NIN-ONDROP-${runSuffix}`;
    const driverPhone = `+224624${runSuffix.slice(-6)}`;
    createdMutationIds.push(clientGeneratedId);
    createdNins.push(driverNin);

    const driverPayload = {
      clientGeneratedId,
      firstName: 'Sékou',
      lastName: 'Touré',
      nin: driverNin,
      phoneNumber: driverPhone,
      address: 'Matoto Centre',
      commune: 'Matoto',
      communeId: matotoCommune.id,
      drivingLicenseNumber: `PC-OND-${runSuffix}`,
      licenseCategory: 'B',
      licenseExpirationDate: '2029-12-31',
      documents: [
        makeDoc('PHOTO_PORTRAIT', 'p.jpg'),
        makeDoc('CNI_RECTO', 'c.jpg'),
        makeDoc('PERMIS_CONDUIRE_RECTO', 'l_r.jpg'),
        makeDoc('PERMIS_CONDUIRE_VERSO', 'l_v.jpg'),
      ],
    };

    // 1. Server commits direct POST /api/v1/registration/drivers (simulate client dropped response)
    const onlineRes = await request(app)
      .post('/api/v1/registration/drivers')
      .set('Authorization', `Bearer ${agentToken}`)
      .set('Idempotency-Key', clientGeneratedId)
      .send(driverPayload);

    expect(onlineRes.statusCode).toBe(201);
    const createdId = onlineRes.body.data.id;

    // 2. Client timed out waiting for HTTP 201 and queued locally, then retries via /sync/push
    const replaySyncRes = await request(app)
      .post('/api/v1/sync/push')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        deviceId: `DEV-${runSuffix}`,
        items: [
          {
            clientGeneratedId,
            entityType: 'DRIVER',
            createdOfflineAt: nowIso,
            payload: driverPayload,
          },
        ],
      });

    expect(replaySyncRes.statusCode).toBe(200);
    const replayItem = replaySyncRes.body.data.results[0];
    expect(['ALREADY_SYNCED', 'SUCCESS']).toContain(replayItem.status);
    expect(replayItem.serverRecordId).toBe(createdId);

    const countInDb = await prisma.driver.count({ where: { person: { nin: driverNin } } });
    expect(countInDb).toBe(1);
  });

  it('4. Incomplete document upload recovery completes missing documents on retry without creating duplicate entity', async () => {
    const clientGeneratedId = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const nin = `NIN-DREC-${runSuffix}`;
    const phone = `+224625${runSuffix.slice(-6)}`;
    createdMutationIds.push(clientGeneratedId);
    createdNins.push(nin);

    // Push first without photos (simulating interrupted metadata-first or partial save)
    const firstPush = await request(app)
      .post('/api/v1/sync/push')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        deviceId: `DEV-${runSuffix}`,
        items: [
          {
            clientGeneratedId,
            entityType: 'DRIVER',
            createdOfflineAt: nowIso,
            payload: {
              firstName: 'Fodé',
              lastName: 'Kouyaté',
              nin,
              phoneNumber: phone,
              communeId: matotoCommune.id,
              drivingLicenseNumber: `PC-REC-${runSuffix}`,
              documents: [],
            },
          },
        ],
      });

    expect(firstPush.statusCode).toBe(200);
    const drvId = firstPush.body.data.results[0].serverRecordId;
    const drv = await prisma.driver.findUnique({ where: { id: drvId } });

    // Force documentsSynced = false on mutation row to simulate post-commit photo crash before ack
    await prisma.offlineSyncMutation.update({
      where: { clientMutationId: clientGeneratedId },
      data: { documentsSynced: false },
    });

    const docsBefore = await prisma.document.count({ where: { personId: drv.personId } });
    expect(docsBefore).toBe(0);

    // Retry same clientGeneratedId WITH photos attached
    const secondPush = await request(app)
      .post('/api/v1/sync/push')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        deviceId: `DEV-${runSuffix}`,
        items: [
          {
            clientGeneratedId,
            entityType: 'DRIVER',
            createdOfflineAt: nowIso,
            payload: {
              firstName: 'Fodé',
              lastName: 'Kouyaté',
              nin,
              phoneNumber: phone,
              communeId: matotoCommune.id,
              drivingLicenseNumber: `PC-REC-${runSuffix}`,
              documents: [
                makeDoc('PHOTO_PORTRAIT', 'portrait_recovered.jpg'),
                makeDoc('CNI_RECTO', 'cni_recovered.jpg'),
              ],
            },
          },
        ],
      });

    expect(secondPush.statusCode).toBe(200);
    expect(secondPush.body.data.results[0].status).toBe('ALREADY_SYNCED');
    expect(secondPush.body.data.results[0].serverRecordId).toBe(drvId);

    const docsAfter = await prisma.document.count({ where: { personId: drv.personId } });
    expect(docsAfter).toBe(2);
  });

  it('5. Batch resilience isolates a CONFLICT item while committing valid items and preserves RBAC on /sync/push', async () => {
    const validCid = crypto.randomUUID();
    const conflictCid = crypto.randomUUID();
    const secondValidCid = crypto.randomUUID();
    const blockerCid = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    createdMutationIds.push(validCid, conflictCid, secondValidCid, blockerCid);

    const validNin = `NIN-BOK-${runSuffix}`;
    const validNin2 = `NIN-BOK2-${runSuffix}`;
    const blockerNin = `NIN-BLK-${runSuffix}`;
    const conflictPhone = `+224626${runSuffix.slice(-6)}`;
    createdNins.push(validNin, validNin2, blockerNin);

    // Forbidden role still rejected
    const forbiddenRes = await request(app)
      .post('/api/v1/sync/push')
      .set('Authorization', `Bearer ${distributorToken}`)
      .send({
        deviceId: `DEV-${runSuffix}`,
        items: [
          {
            clientGeneratedId: crypto.randomUUID(),
            entityType: 'OWNER',
            createdOfflineAt: nowIso,
            payload: { ownerType: 'INDIVIDU', firstName: 'X', lastName: 'Y', phoneNumber: '+224620000000', communeId: matotoCommune.id },
          },
        ],
      });
    expect(forbiddenRes.statusCode).toBe(403);

    // First create a driver occupying conflictPhone with a DIFFERENT NIN
    await request(app)
      .post('/api/v1/sync/push')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        deviceId: `DEV-${runSuffix}`,
        items: [
          {
            clientGeneratedId: blockerCid,
            entityType: 'DRIVER',
            createdOfflineAt: nowIso,
            payload: {
              firstName: 'Blocker',
              lastName: 'Existing',
              nin: blockerNin,
              phoneNumber: conflictPhone,
              communeId: matotoCommune.id,
            },
          },
        ],
      });

    const mixedRes = await request(app)
      .post('/api/v1/sync/push')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        deviceId: `DEV-${runSuffix}`,
        items: [
          {
            clientGeneratedId: validCid,
            entityType: 'OWNER',
            createdOfflineAt: nowIso,
            payload: {
              ownerType: 'INDIVIDU',
              firstName: 'Alpha',
              lastName: 'Barry',
              nin: validNin,
              phoneNumber: `+224627${runSuffix.slice(-6)}`,
              communeId: matotoCommune.id,
            },
          },
          {
            clientGeneratedId: conflictCid,
            entityType: 'DRIVER',
            createdOfflineAt: nowIso,
            payload: {
              firstName: 'Intruder',
              lastName: 'PhoneCollision',
              nin: `NIN-OTHER-${runSuffix}`,
              phoneNumber: conflictPhone,
              communeId: matotoCommune.id,
            },
          },
          {
            clientGeneratedId: secondValidCid,
            entityType: 'OWNER',
            createdOfflineAt: nowIso,
            payload: {
              ownerType: 'INDIVIDU',
              firstName: 'Mariama',
              lastName: 'Sylla',
              nin: validNin2,
              phoneNumber: `+224628${runSuffix.slice(-6)}`,
              communeId: matotoCommune.id,
            },
          },
        ],
      });

    expect(mixedRes.statusCode).toBe(200);
    const results = mixedRes.body.data.results;
    expect(results.find((r) => r.clientGeneratedId === validCid).status).toBe('SUCCESS');
    expect(results.find((r) => r.clientGeneratedId === conflictCid).status).toBe('CONFLICT');
    expect(results.find((r) => r.clientGeneratedId === secondValidCid).status).toBe('SUCCESS');
  });

  test('6. Accepts legacy Flutter local SQLite createdOfflineAt without trailing Z and rejects malformed dates', async () => {
    const legacyCid = crypto.randomUUID();
    const unionCode = `LEGZ${runSuffix.slice(-4)}`;
    createdUnionCodes.push(unionCode);
    createdClientIds.push(legacyCid);

    const legacyRes = await request(app)
      .post('/api/v1/sync/push')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        deviceId: `DEV-${runSuffix}`,
        items: [
          {
            clientGeneratedId: legacyCid,
            entityType: 'UNION',
            createdOfflineAt: '2026-12-10T18:59:45.123456',
            payload: {
              name: `Syndicat Legacy Timestamp ${runSuffix}`,
              code: unionCode,
              contactPhone: '630112233',
              commune: 'Matoto',
            },
          },
        ],
      });

    expect(legacyRes.statusCode).toBe(200);
    expect(legacyRes.body.data.accepted).toBe(1);
    expect(legacyRes.body.data.results[0].status).toBe('SUCCESS');

    const badDateRes = await request(app)
      .post('/api/v1/sync/push')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        deviceId: `DEV-${runSuffix}`,
        items: [
          {
            clientGeneratedId: crypto.randomUUID(),
            entityType: 'UNION',
            createdOfflineAt: 'invalid-date-value',
            payload: { name: 'Bad Date', code: 'BAD9' },
          },
        ],
      });

    expect(badDateRes.statusCode).toBe(400);
    expect(badDateRes.body.code).toBe('VALIDATION_ERROR');
  });
});
