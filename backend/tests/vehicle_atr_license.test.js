import crypto from 'crypto';
import request from 'supertest';
import { jest } from '@jest/globals';
import app from '../src/app.js';
import jwt from 'jsonwebtoken';
import config from '../src/config/index.js';
import prisma from '../src/utils/prisma.js';
import fs from 'fs';

// Valid JPEG binary buffer (starts with FF D8 FF)
const VALID_JPEG_BUFFER = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46,
  0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48,
  0x00, 0x48, 0x00, 0x00, 0xff, 0xd9,
]);
const VALID_JPEG_BASE64 = VALID_JPEG_BUFFER.toString('base64');

// Valid PNG binary buffer (starts with 89 50 4E 47 0D 0A 1A 0A)
const VALID_PNG_BUFFER = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);
const VALID_PNG_BASE64 = VALID_PNG_BUFFER.toString('base64');

const MANDATORY_VEHICLE_DOCS = [
  {
    category: 'CARTE_GRISE',
    originalName: 'carte_grise.jpg',
    mimeType: 'image/jpeg',
    base64Data: VALID_JPEG_BASE64,
  },
  {
    category: 'PHOTO_VEHICULE_AVANT',
    originalName: 'photo_vehicule.png',
    mimeType: 'image/png',
    base64Data: VALID_PNG_BASE64,
  },
];

describe('AOTUC — Vehicle ATR, Auto-Generated AOTUC Licence, VIN & Mandatory Docs Suite', () => {
  jest.setTimeout(45000);

  let agentUser;
  let chefUser;
  let directorUser;
  let superAdminUser;
  let testOwner;
  let agentToken;
  let chefToken;
  let directorToken;
  let superAdminToken;

  const testSuffix = Date.now().toString().slice(-6);
  const createdVehicleIds = [];
  let generatedLicenceOnApproval = null;

  beforeAll(async () => {
    agentUser =
      (await prisma.user.findFirst({
        where: { email: { contains: 'agent' } },
      })) || (await prisma.user.findFirst());

    chefUser =
      (await prisma.user.findFirst({
        where: { roles: { some: { role: { name: 'CHEF_SERVICE' } } } },
      })) || agentUser;

    directorUser =
      (await prisma.user.findFirst({
        where: { roles: { some: { role: { name: 'DIRECTOR' } } } },
      })) || chefUser;

    superAdminUser =
      (await prisma.user.findFirst({
        where: { email: { contains: 'admin' } },
      })) || agentUser;

    agentToken = jwt.sign(
      {
        sub: agentUser.id,
        email: agentUser.email,
        phoneNumber: agentUser.phoneNumber,
        roles: ['AGENT_TERRAIN'],
        permissions: [
          'drivers.create',
          'drivers.read',
          'drivers.update',
          'documents.upload',
          'documents.verify',
          'sync.push',
          'sync.pull',
        ],
        communeId: null,
      },
      config.JWT_ACCESS_SECRET,
      { expiresIn: '1h' }
    );

    testOwner = await prisma.owner.findFirst({
      where: { person: { communeId: { not: null } } },
      include: { person: true },
    });

    if (!testOwner) {
      const defaultCommune = await prisma.commune.findFirst({ where: { code: 'MTT' } }) || (await prisma.commune.findFirst());
      const p = await prisma.person.create({
        data: {
          firstName: 'Proprio',
          lastName: 'Test',
          nin: `NIN-OWN-${testSuffix}`,
          phoneNumber: `+224628${testSuffix}`,
          communeId: defaultCommune?.id || null,
        },
      });
      testOwner = await prisma.owner.create({
        data: {
          personId: p.id,
          ownerType: 'INDIVIDU',
        },
        include: { person: true },
      });
    }

    chefToken = jwt.sign(
      {
        sub: chefUser.id,
        email: chefUser.email,
        phoneNumber: chefUser.phoneNumber,
        roles: ['CHEF_SERVICE'],
        communeId: testOwner.person?.communeId || chefUser.communeId || null,
      },
      config.JWT_ACCESS_SECRET,
      { expiresIn: '1h' }
    );

    directorToken = jwt.sign(
      {
        sub: directorUser.id,
        email: directorUser.email,
        phoneNumber: directorUser.phoneNumber,
        roles: ['DIRECTOR'],
        communeId: null,
      },
      config.JWT_ACCESS_SECRET,
      { expiresIn: '1h' }
    );

    superAdminToken = jwt.sign(
      {
        sub: superAdminUser.id,
        email: superAdminUser.email,
        phoneNumber: superAdminUser.phoneNumber,
        roles: ['SUPER_ADMIN'],
        permissions: [
          'drivers.create',
          'drivers.read',
          'drivers.update',
          'documents.upload',
          'documents.verify',
          'unions.manage',
          'sync.push',
          'sync.pull',
        ],
        communeId: null,
      },
      config.JWT_ACCESS_SECRET,
      { expiresIn: '1h' }
    );
  });

  afterAll(async () => {
    if (createdVehicleIds.length > 0) {
      for (const vId of createdVehicleIds) {
        try {
          const docs = await prisma.document.findMany({ where: { vehicleId: vId } });
          for (const d of docs) {
            if (d.storagePath && fs.existsSync(d.storagePath)) {
              fs.unlinkSync(d.storagePath);
            }
          }
          await prisma.document.deleteMany({ where: { vehicleId: vId } });
          await prisma.validationRequest.deleteMany({ where: { targetEntityId: vId } });
          await prisma.vehicleAssignment.deleteMany({ where: { vehicleId: vId } });
          await prisma.vehicleInspection.deleteMany({ where: { vehicleId: vId } });
          await prisma.vehicle.delete({ where: { id: vId } });
        } catch (_) {}
      }
    }
    await prisma.$disconnect();
  });

  test('1. Registers vehicle with 17-char VIN, mandatory Numéro ATR, mandatory docs, and null pre-approval AOTUC licence', async () => {
    const payload = {
      ownerId: testOwner.id,
      plateNumber: `RC-${testSuffix}-A`,
      registrationCardNumber: `CG-2026-${testSuffix}`,
      chassisVin: `1HGCM82633A${testSuffix}`,
      atrNumber: `ATR-GN-2026-${testSuffix}`,
      vehicleType: 'CAMION',
      make: 'Mercedes',
      model: 'Actros',
      year: 2022,
      seatingCapacity: 3,
      documents: MANDATORY_VEHICLE_DOCS,
    };

    const res = await request(app)
      .post('/api/v1/registration/vehicles')
      .set('Authorization', `Bearer ${agentToken}`)
      .send(payload);

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.id).toBeDefined();

    const created = res.body.data;
    createdVehicleIds.push(created.id);

    expect(created.plateNumber).toBe(`RC-${testSuffix}-A`);
    expect(created.vehicleType).toBe('CAMION');
    expect(created.atrNumber).toBe(`ATR-GN-2026-${testSuffix}`);
    expect(created.aotucLicenseNumber).toBeNull();
    expect(created.documents.length).toBe(2);
  });

  test('2. Auto-generates unique AOTUC licence number upon VEHICLE_ENROLMENT approval without overwriting existing', async () => {
    const vehicleId = createdVehicleIds[0];
    const valReq = await prisma.validationRequest.findFirst({
      where: { entityType: 'VEHICLE_ENROLMENT', targetEntityId: vehicleId },
    });
    expect(valReq).not.toBeNull();

    // Step L2: Forward as Chef des Agents -> then Step L3: Approve as Director -> auto-generates aotucLicenseNumber
    const fwdRes = await request(app)
      .post(`/api/v1/validation/requests/${valReq.id}/transition`)
      .set('Authorization', `Bearer ${chefToken}`)
      .send({
        action: 'FORWARD_TO_L3',
        comment: 'Véhicule poids lourd conforme, transmis au Directeur.',
      });
    expect(fwdRes.status).toBe(200);

    const approveRes = await request(app)
      .post(`/api/v1/validation/requests/${valReq.id}/transition`)
      .set('Authorization', `Bearer ${directorToken}`)
      .send({
        action: 'APPROVE_FINAL',
        comment: 'Véhicule poids lourd conforme pour attribution de licence AOTUC.',
      });

    expect(approveRes.status).toBe(200);

    const dbVehicle = await prisma.vehicle.findUnique({ where: { id: vehicleId } });
    expect(dbVehicle).not.toBeNull();
    expect(dbVehicle.status).toBe('ACTIF');
    expect(dbVehicle.atrNumber).toBe(`ATR-GN-2026-${testSuffix}`);
    expect(dbVehicle.aotucLicenseNumber).toMatch(/^AOTUC-LIC-\d{4}-\d{6}$/);
    generatedLicenceOnApproval = dbVehicle.aotucLicenseNumber;
  });

  test('3. Allows optional atrNumber, while rejecting manual aotucLicenseNumber, invalid VIN (I/O/Q, length!=17), and missing mandatory vehicle docs', async () => {
    const manualRes = await request(app)
      .post('/api/v1/registration/vehicles')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        ownerId: testOwner.id,
        plateNumber: `RC-${testSuffix}-M1`,
        registrationCardNumber: `CG-${testSuffix}-M1`,
        chassisVin: `2HGCM82633B${testSuffix}`,
        atrNumber: `ATR-GN-M1-${testSuffix}`,
        aotucLicenseNumber: `MANUAL-${testSuffix}`,
        vehicleType: 'TAXI_COLLECTIF',
        make: 'Peugeot',
        model: '406',
        documents: MANDATORY_VEHICLE_DOCS,
      });
    expect(manualRes.status).toBe(400);

    const noAtrRes = await request(app)
      .post('/api/v1/registration/vehicles')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        ownerId: testOwner.id,
        plateNumber: `RC-${testSuffix}-M2`,
        registrationCardNumber: `CG-${testSuffix}-M2`,
        chassisVin: `2HGCM82633D${testSuffix}`,
        vehicleType: 'TAXI_COLLECTIF',
        make: 'Peugeot',
        model: '406',
        documents: MANDATORY_VEHICLE_DOCS,
      });
    expect(noAtrRes.status).toBe(201);
    expect(noAtrRes.body.data.atrNumber).toBeNull();
    createdVehicleIds.push(noAtrRes.body.data.id);

    const badVinRes = await request(app)
      .post('/api/v1/registration/vehicles')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        ownerId: testOwner.id,
        plateNumber: `RC-${testSuffix}-M3`,
        registrationCardNumber: `CG-${testSuffix}-M3`,
        chassisVin: `1HGCM82633I${testSuffix}`, // contains forbidden 'I'
        atrNumber: `ATR-GN-M3-${testSuffix}`,
        vehicleType: 'TAXI_COLLECTIF',
        make: 'Peugeot',
        model: '406',
        documents: MANDATORY_VEHICLE_DOCS,
      });
    expect(badVinRes.status).toBe(400);

    const missingDocRes = await request(app)
      .post('/api/v1/registration/vehicles')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        ownerId: testOwner.id,
        plateNumber: `RC-${testSuffix}-M4`,
        registrationCardNumber: `CG-${testSuffix}-M4`,
        chassisVin: `2HGCM82633C${testSuffix}`,
        atrNumber: `ATR-GN-M4-${testSuffix}`,
        vehicleType: 'TAXI_COLLECTIF',
        make: 'Peugeot',
        model: '406',
        documents: [MANDATORY_VEHICLE_DOCS[0]], // missing PHOTO_VEHICULE_AVANT
      });
    expect(missingDocRes.status).toBe(400);
    expect(missingDocRes.body.code).toBe('MISSING_REQUIRED_DOCUMENTS');
  });

  test('4. Rejects duplicate Numéro ATR with VEHICLE_ATR_ALREADY_EXISTS', async () => {
    const resDupAtr = await request(app)
      .post('/api/v1/registration/vehicles')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        ownerId: testOwner.id,
        plateNumber: `RC-${testSuffix}-X1`,
        registrationCardNumber: `CG-${testSuffix}-X1`,
        chassisVin: `3HGCM82633D${testSuffix}`,
        atrNumber: `ATR-GN-2026-${testSuffix}`,
        vehicleType: 'MAGBANA_MINIBUS',
        make: 'Nissan',
        model: 'Urvan',
        documents: MANDATORY_VEHICLE_DOCS,
      });

    expect(resDupAtr.status).toBe(409);
    expect(resDupAtr.body.code).toBe('VEHICLE_ATR_ALREADY_EXISTS');
  });

  test('5. Searches vehicles by Numéro ATR and auto-generated AOTUC licence independently', async () => {
    const resAtrSearch = await request(app)
      .get(`/api/v1/registration/vehicles?search=ATR-GN-2026-${testSuffix}`)
      .set('Authorization', `Bearer ${agentToken}`);

    expect(resAtrSearch.status).toBe(200);
    expect(resAtrSearch.body.data.items.length).toBeGreaterThanOrEqual(1);
    expect(resAtrSearch.body.data.items[0].atrNumber).toBe(`ATR-GN-2026-${testSuffix}`);

    const resLicSearch = await request(app)
      .get(`/api/v1/registration/vehicles?search=${generatedLicenceOnApproval}`)
      .set('Authorization', `Bearer ${agentToken}`);

    expect(resLicSearch.status).toBe(200);
    expect(resLicSearch.body.data.items.length).toBeGreaterThanOrEqual(1);
    expect(resLicSearch.body.data.items[0].aotucLicenseNumber).toBe(generatedLicenceOnApproval);

    const resDupCheck = await request(app)
      .get(`/api/v1/registration/check-duplicate?atrNumber=ATR-GN-2026-${testSuffix}`)
      .set('Authorization', `Bearer ${agentToken}`);

    expect(resDupCheck.status).toBe(200);
    expect(resDupCheck.body.data.hasDuplicate).toBe(true);
  });

  test('6. Retrieves vehicle profile with ATR, auto-generated AOTUC licence, and documents via GET /vehicles/:id', async () => {
    const vehicleId = createdVehicleIds[0];
    const res = await request(app)
      .get(`/api/v1/registration/vehicles/${vehicleId}`)
      .set('Authorization', `Bearer ${agentToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(vehicleId);
    expect(res.body.data.atrNumber).toBe(`ATR-GN-2026-${testSuffix}`);
    expect(res.body.data.aotucLicenseNumber).toBe(generatedLicenceOnApproval);
    expect(res.body.data.documents.length).toBe(2);
  });

  test('7. Processes offline synchronized vehicle draft preserving ATR and ignoring manual AOTUC licence until approval', async () => {
    const offlineSuffix = `4${testSuffix.slice(0, 5)}`;
    const clientGeneratedId = crypto.randomUUID();

    const draftItem = {
      clientGeneratedId,
      entityType: 'VEHICLE',
      createdOfflineAt: new Date().toISOString(),
      payload: {
        ownerId: testOwner.id,
        plateNumber: `RC-OF${offlineSuffix}`,
        registrationCardNumber: `CG-OF${offlineSuffix}`,
        chassisVin: `4HGCM82633E${testSuffix}`,
        atrNumber: `ATR-GN-OFF-${offlineSuffix}`,
        aotucLicenseNumber: `AOTUC-LIC-OFF-${offlineSuffix}`,
        vehicleType: 'TAXI_COLLECTIF',
        make: 'Toyota',
        model: 'Corolla',
        year: 2021,
        seatingCapacity: 5,
        documents: MANDATORY_VEHICLE_DOCS,
      },
    };

    const res = await request(app)
      .post('/api/v1/sync/push')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        deviceId: 'MOBILE-TABLET-CONAKRY-01',
        items: [draftItem],
      });

    expect(res.status).toBe(200);
    expect(res.body.data.accepted).toBe(1);

    const syncItemResult = res.body.data.results.find((r) => r.clientGeneratedId === clientGeneratedId);
    expect(syncItemResult.status).toBe('SUCCESS');

    const createdServerId = syncItemResult.serverRecordId;
    createdVehicleIds.push(createdServerId);

    const dbOfflineVehicle = await prisma.vehicle.findUnique({
      where: { id: createdServerId },
      include: { documents: true },
    });

    expect(dbOfflineVehicle).not.toBeNull();
    expect(dbOfflineVehicle.atrNumber).toBe(`ATR-GN-OFF-${offlineSuffix}`);
    expect(dbOfflineVehicle.aotucLicenseNumber).toBeNull();
    expect(dbOfflineVehicle.documents.length).toBe(2);
  });
});
