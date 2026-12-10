import crypto from 'crypto';
import request from 'supertest';
import { jest } from '@jest/globals';
import jwt from 'jsonwebtoken';
import app from '../src/app.js';
import config from '../src/config/index.js';
import prisma from '../src/utils/prisma.js';

const VALID_JPEG_BUFFER = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46,
  0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48,
  0x00, 0x48, 0x00, 0x00, 0xff, 0xd9,
]);
const VALID_JPEG_BASE64 = VALID_JPEG_BUFFER.toString('base64');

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
const VALID_PNG_DATA_URI = `data:image/png;base64,${VALID_PNG_BUFFER.toString('base64')}`;

const makeDoc = (category, status = 'VALIDE', extra = {}) => ({
  category,
  status,
  ...(status === 'VALIDE'
    ? {
        originalName: `${category.toLowerCase()}.jpg`,
        mimeType: 'image/jpeg',
        base64Data: VALID_JPEG_BASE64,
      }
    : {}),
  ...extra,
});

describe('Phase 6 — Vehicle, Multi-Owner, CNI & Permis Regression Suite (14 Scenarios)', () => {
  jest.setTimeout(45000);

  const suffix = Date.now().toString().slice(-6);
  let agentUser;
  let matotoCommune;
  let kaloumCommune;
  let agentToken;
  let distributorToken;
  let scopedAuthorityToken;

  const createdOwnerIds = [];
  const createdDriverIds = [];
  const createdVehicleIds = [];
  const createdPersonIds = [];
  const createdClientMutations = [];

  beforeAll(async () => {
    matotoCommune = await prisma.commune.findFirst({ where: { code: 'MTT' } });
    kaloumCommune = await prisma.commune.findFirst({ where: { code: 'KLM' } });
    if (!matotoCommune) matotoCommune = await prisma.commune.findFirst();
    if (!kaloumCommune) kaloumCommune = matotoCommune;

    agentUser =
      (await prisma.user.findFirst({ where: { email: 'agent.matoto@aotuc.test' } })) ||
      (await prisma.user.findFirst());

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

    distributorToken = jwt.sign(
      {
        sub: agentUser.id,
        roles: ['DISTRIBUTEUR'],
        communeId: matotoCommune?.id || null,
      },
      config.JWT_ACCESS_SECRET,
      { expiresIn: '15m' }
    );

    scopedAuthorityToken = jwt.sign(
      {
        sub: agentUser.id,
        roles: ['AUTHORITY'],
        communeId: kaloumCommune?.id || null,
      },
      config.JWT_ACCESS_SECRET,
      { expiresIn: '15m' }
    );
  });

  afterAll(async () => {
    try {
      if (createdClientMutations.length > 0) {
        await prisma.offlineSyncMutation.deleteMany({
          where: { clientMutationId: { in: createdClientMutations } },
        });
      }
      if (createdVehicleIds.length > 0) {
        await prisma.validationRequest.deleteMany({
          where: { targetEntityId: { in: createdVehicleIds } },
        });
        await prisma.vehicleInspection.deleteMany({
          where: { vehicleId: { in: createdVehicleIds } },
        });
        await prisma.vehicleAssignment.deleteMany({
          where: { vehicleId: { in: createdVehicleIds } },
        });
        await prisma.document.deleteMany({
          where: { vehicleId: { in: createdVehicleIds } },
        });
        await prisma.vehicle.deleteMany({
          where: { id: { in: createdVehicleIds } },
        });
      }
      if (createdDriverIds.length > 0) {
        await prisma.validationRequest.deleteMany({
          where: { targetEntityId: { in: createdDriverIds } },
        });
        await prisma.driver.deleteMany({
          where: { id: { in: createdDriverIds } },
        });
      }
      if (createdOwnerIds.length > 0) {
        await prisma.validationRequest.deleteMany({
          where: { targetEntityId: { in: createdOwnerIds } },
        });
        await prisma.owner.deleteMany({
          where: { id: { in: createdOwnerIds } },
        });
      }
      if (createdPersonIds.length > 0) {
        await prisma.document.deleteMany({
          where: { personId: { in: createdPersonIds } },
        });
        await prisma.person.deleteMany({
          where: { id: { in: createdPersonIds } },
        });
      }
    } catch (_) {}
  });

  test('Scenarios 1, 2, 3, 4 & 5: Register 1st vehicle, 2nd vehicle for SAME owner, reuse existing owner details, reject true duplicate plate/VIN/inspection', async () => {
    const ownerPhone = `+224621${suffix}`;
    const ownerIdem = crypto.randomUUID();
    createdClientMutations.push(ownerIdem);

    // Create owner
    const ownerRes = await request(app)
      .post('/api/v1/registration/owners')
      .set('Authorization', `Bearer ${agentToken}`)
      .set('Idempotency-Key', ownerIdem)
      .send({
        firstName: 'Mamadou',
        lastName: 'Kouyaté',
        phoneNumber: ownerPhone,
        nin: null,
        communeId: matotoCommune?.id,
      });

    expect(ownerRes.statusCode).toBe(201);
    const owner = ownerRes.body.data;
    createdOwnerIds.push(owner.id);
    createdPersonIds.push(owner.personId);

    // Scenario 13: Re-sending identical Idempotency-Key returns same owner without 409!
    const ownerRetry = await request(app)
      .post('/api/v1/registration/owners')
      .set('Authorization', `Bearer ${agentToken}`)
      .set('Idempotency-Key', ownerIdem)
      .send({
        firstName: 'Mamadou',
        lastName: 'Kouyaté',
        phoneNumber: ownerPhone,
        nin: null,
        communeId: matotoCommune?.id,
      });
    expect(ownerRetry.statusCode).toBe(201);
    expect(ownerRetry.body.data.id).toBe(owner.id);

    // Scenario 5: Attempting new creation without Idempotency-Key returns 409 with details.existingOwner so UI can select & bind
    const ownerDupRes = await request(app)
      .post('/api/v1/registration/owners')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        firstName: 'Mamadou',
        lastName: 'Kouyaté',
        phoneNumber: ownerPhone,
        nin: null,
      });
    expect(ownerDupRes.statusCode).toBe(409);
    expect(ownerDupRes.body.code).toBe('OWNER_ALREADY_EXISTS');
    expect(ownerDupRes.body.details?.existingOwner?.id).toBe(owner.id);

    // Scenario 1: Register 1st vehicle for owner
    const vin1 = `1HGCM82633A${suffix.padStart(6, '0').slice(-6)}`;
    const plate1 = `RC-${suffix.slice(-4)}-M1`;
    const cert1 = `CERT-${suffix}-01`;
    const veh1Idem = crypto.randomUUID();
    createdClientMutations.push(veh1Idem);

    const veh1Res = await request(app)
      .post('/api/v1/registration/vehicles')
      .set('Authorization', `Bearer ${agentToken}`)
      .set('Idempotency-Key', veh1Idem)
      .send({
        ownerId: owner.id,
        plateNumber: plate1,
        chassisVin: vin1,
        vehicleType: 'TAXI_COLLECTIF',
        make: 'Toyota',
        model: 'Corolla',
        inspectionCertificateNumber: cert1,
        communeId: matotoCommune?.id,
        documents: [
          makeDoc('CARTE_GRISE', 'PAS_DISPONIBLE', { statusNote: 'Récépissé en cours' }),
          makeDoc('PHOTO_VEHICULE_AVANT', 'VALIDE'),
        ],
      });
    expect(veh1Res.statusCode).toBe(201);
    createdVehicleIds.push(veh1Res.body.data.id);

    // Scenario 2: Register 2nd vehicle for the EXACT SAME owner (1:N multi-vehicle)
    const vin2 = `2HGCM82633B${suffix.padStart(6, '0').slice(-6)}`;
    const plate2 = `RC-${suffix.slice(-4)}-M2`;
    const veh2Res = await request(app)
      .post('/api/v1/registration/vehicles')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        ownerId: owner.id,
        plateNumber: plate2,
        chassisVin: vin2,
        vehicleType: 'MAGBANA_MINIBUS',
        make: 'Mercedes',
        model: 'Sprinter',
        communeId: matotoCommune?.id,
        documents: [
          makeDoc('CARTE_GRISE', 'VALIDE'),
          makeDoc('PHOTO_VEHICULE_AVANT', 'VALIDE'),
        ],
      });
    expect(veh2Res.statusCode).toBe(201);
    createdVehicleIds.push(veh2Res.body.data.id);
    expect(veh2Res.body.data.ownerId).toBe(owner.id);

    // Verify listVehicles includes document status/statusNote
    const listRes = await request(app)
      .get(`/api/v1/registration/vehicles?search=${plate1}`)
      .set('Authorization', `Bearer ${agentToken}`);
    expect(listRes.statusCode).toBe(200);
    const cgListed = listRes.body.data.items[0].documents.find((d) => d.category === 'CARTE_GRISE');
    expect(cgListed.status).toBe('PAS_DISPONIBLE');

    // Scenario 3: True duplicate plate (even with spacing variant "RC XXXX M1") is rejected with VEHICLE_PLATE_ALREADY_EXISTS
    const dupPlateRes = await request(app)
      .post('/api/v1/registration/vehicles')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        ownerId: owner.id,
        plateNumber: plate1.replace(/-/g, ' '),
        chassisVin: `3HGCM82633C${suffix.padStart(6, '0').slice(-6)}`,
        vehicleType: 'TAXI_COLLECTIF',
        make: 'Toyota',
        model: 'Yaris',
        documents: [
          makeDoc('CARTE_GRISE', 'NON_VALIDE'),
          makeDoc('PHOTO_VEHICULE_AVANT', 'VALIDE'),
        ],
      });
    expect(dupPlateRes.statusCode).toBe(409);
    expect(dupPlateRes.body.code).toBe('VEHICLE_PLATE_ALREADY_EXISTS');

    // Scenario 4: True duplicate VIN is rejected with VEHICLE_VIN_ALREADY_EXISTS
    const dupVinRes = await request(app)
      .post('/api/v1/registration/vehicles')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        ownerId: owner.id,
        plateNumber: `RC-${suffix.slice(-4)}-U1`,
        chassisVin: vin1,
        vehicleType: 'TAXI_COLLECTIF',
        make: 'Toyota',
        model: 'Avensis',
        documents: [
          makeDoc('CARTE_GRISE', 'NON_VALIDE'),
          makeDoc('PHOTO_VEHICULE_AVANT', 'VALIDE'),
        ],
      });
    expect(dupVinRes.statusCode).toBe(409);
    expect(dupVinRes.body.code).toBe('VEHICLE_VIN_ALREADY_EXISTS');

    // Inspection certificate duplicate is cleanly pre-checked (409, NOT 500!)
    const dupCertRes = await request(app)
      .post('/api/v1/registration/vehicles')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        ownerId: owner.id,
        plateNumber: `RC-${suffix.slice(-4)}-U2`,
        chassisVin: `4HGCM82633D${suffix.padStart(6, '0').slice(-6)}`,
        vehicleType: 'TAXI_COLLECTIF',
        make: 'Toyota',
        model: 'Camry',
        inspectionCertificateNumber: cert1,
        documents: [
          makeDoc('CARTE_GRISE', 'NON_VALIDE'),
          makeDoc('PHOTO_VEHICULE_AVANT', 'VALIDE'),
        ],
      });
    expect(dupCertRes.statusCode).toBe(409);
    expect(dupCertRes.body.code).toBe('VEHICLE_INSPECTION_ALREADY_EXISTS');
  });

  test('Scenarios 6, 7, 8, 9 & 10: Driver CNI & Permis (VALIDE with PNG/JPEG photo, NON_VALIDE, PAS_DISPONIBLE) and stream verification', async () => {
    // 6a: CNI VALIDE without photo -> rejected 400
    const badCniRes = await request(app)
      .post('/api/v1/registration/drivers')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        firstName: 'Ibrahima',
        lastName: 'Bah',
        phoneNumber: `+224622${suffix}`,
        emergencyContactPhone: `+224629${suffix}`,
        communeId: matotoCommune?.id,
        documents: [
          makeDoc('PHOTO_PORTRAIT', 'VALIDE'),
          makeDoc('PERMIS_CONDUIRE_RECTO', 'PAS_DISPONIBLE'),
          makeDoc('PERMIS_CONDUIRE_VERSO', 'PAS_DISPONIBLE'),
          { category: 'CNI_RECTO', status: 'VALIDE' },
        ],
      });
    expect(badCniRes.statusCode).toBe(400);
    expect(badCniRes.body.code).toBe('DOCUMENT_PHOTO_REQUIRED_WHEN_VALID');

    // Invalid category returns 400 VALIDATION_ERROR cleanly (no partial DB write!)
    const badCatRes = await request(app)
      .post('/api/v1/registration/drivers')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        firstName: 'Test',
        lastName: 'InvalidCat',
        phoneNumber: `+224623${suffix}`,
        documents: [{ category: 'FAKE_CAT_XYZ', status: 'VALIDE', base64Data: VALID_JPEG_BASE64 }],
      });
    expect(badCatRes.statusCode).toBe(400);
    expect(badCatRes.body.code).toBe('VALIDATION_ERROR');

    // 7 + 9 + 10: Driver 1 -> CNI NON_VALIDE (no photo), Permis VALIDE with PNG Data URI (even when mimeType defaulted to image/jpeg!)
    const d1Res = await request(app)
      .post('/api/v1/registration/drivers')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        firstName: 'Thierno',
        lastName: 'Barry',
        nin: null,
        drivingLicenseNumber: null,
        phoneNumber: `+224624${suffix}`,
        emergencyContactPhone: `+224628${suffix}`,
        communeId: matotoCommune?.id,
        documents: [
          makeDoc('PHOTO_PORTRAIT', 'VALIDE'),
          {
            category: 'PERMIS_CONDUIRE_RECTO',
            status: 'VALIDE',
            originalName: 'permis_recto.png',
            mimeType: 'image/jpeg', // Deliberate legacy mismatch fixed by data:image/png;base64 prefix parser!
            base64Data: VALID_PNG_DATA_URI,
          },
          makeDoc('PERMIS_CONDUIRE_VERSO', 'VALIDE'),
          makeDoc('CNI_RECTO', 'NON_VALIDE', { statusNote: 'CNI expirée' }),
        ],
      });
    expect(d1Res.statusCode).toBe(201);
    createdDriverIds.push(d1Res.body.data.id);
    createdPersonIds.push(d1Res.body.data.personId);
    const permisDoc = d1Res.body.data.documents.find((d) => d.category === 'PERMIS_CONDUIRE_RECTO');
    expect(permisDoc).toBeDefined();
    expect(permisDoc.mimeType).toBe('image/png');
    expect(permisDoc.status).toBe('VALIDE');

    const streamRes = await request(app)
      .get(`/api/v1/documents/${permisDoc.id}/stream`)
      .set('Authorization', `Bearer ${agentToken}`);
    expect(streamRes.statusCode).toBe(200);
    expect(streamRes.headers['content-type']).toMatch(/image\/png/);
    expect(Buffer.compare(streamRes.body, VALID_PNG_BUFFER)).toBe(0);

    // 8 + 6b: Driver 2 -> CNI PAS_DISPONIBLE, Permis NON_VALIDE, optional numbers empty
    const d2Res = await request(app)
      .post('/api/v1/registration/drivers')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        firstName: 'Sékou',
        lastName: 'Camara',
        phoneNumber: `+224625${suffix}`,
        emergencyContactPhone: `+224627${suffix}`,
        communeId: matotoCommune?.id,
        documents: [
          makeDoc('PHOTO_PORTRAIT', 'VALIDE'),
          makeDoc('PERMIS_CONDUIRE_RECTO', 'NON_VALIDE'),
          makeDoc('PERMIS_CONDUIRE_VERSO', 'NON_VALIDE'),
          makeDoc('CNI_RECTO', 'PAS_DISPONIBLE'),
        ],
      });
    expect(d2Res.statusCode).toBe(201);
    createdDriverIds.push(d2Res.body.data.id);
    createdPersonIds.push(d2Res.body.data.personId);
  });

  test('Scenarios 11, 12 & 13: Offline sync creates Owner + Vehicle, updates Owner timestamp on server, then later sync resolves DUPLICATE (NO false OWNER_MODIFIED_ON_OTHER_DEVICE) & binds 2nd vehicle idempotently', async () => {
    const syncOwnerClientId = crypto.randomUUID();
    const syncOwnerReusedClientId = crypto.randomUUID();
    const syncVeh1ClientId = crypto.randomUUID();
    const syncVeh2ClientId = crypto.randomUUID();
    createdClientMutations.push(
      syncOwnerClientId,
      syncOwnerReusedClientId,
      syncVeh1ClientId,
      syncVeh2ClientId
    );

    const ownerPhone = `+224661${suffix}`;
    const vinA = `5HGCM82633E${suffix.padStart(6, '0').slice(-6)}`;
    const vinB = `6HGCM82633F${suffix.padStart(6, '0').slice(-6)}`;
    const plateA = `RC-${suffix.slice(-4)}-S1`;
    const plateB = `RC-${suffix.slice(-4)}-S2`;

    // Push Owner + Vehicle 1 offline
    const push1 = await request(app)
      .post('/api/v1/sync/push')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        deviceId: 'dev-qa-test-01',
        items: [
          {
            clientGeneratedId: syncOwnerClientId,
            entityType: 'OWNER',
            createdOfflineAt: new Date(Date.now() - 3600 * 1000).toISOString(),
            payload: {
              firstName: 'Oumar',
              lastName: 'Diallo',
              phoneNumber: ownerPhone,
              communeId: matotoCommune?.id,
            },
          },
          {
            clientGeneratedId: syncVeh1ClientId,
            entityType: 'VEHICLE',
            createdOfflineAt: new Date(Date.now() - 3500 * 1000).toISOString(),
            payload: {
              ownerClientGeneratedId: syncOwnerClientId,
              plateNumber: plateA,
              chassisVin: vinA,
              vehicleType: 'TAXI_COLLECTIF',
              make: 'Toyota',
              model: 'HiAce',
              documents: [
                makeDoc('CARTE_GRISE', 'PAS_DISPONIBLE'),
                makeDoc('PHOTO_VEHICULE_AVANT', 'VALIDE'),
              ],
            },
          },
        ],
      });

    expect(push1.statusCode).toBe(200);
    expect(push1.body.data.accepted).toBe(2);
    const srvOwnerId = push1.body.data.results[0].serverRecordId;
    const srvPersonId = push1.body.data.results[0].personId;
    const srvVeh1Id = push1.body.data.results[1].serverRecordId;
    createdOwnerIds.push(srvOwnerId);
    createdPersonIds.push(srvPersonId);
    createdVehicleIds.push(srvVeh1Id);

    // Bump server owner updatedAt into the future relative to a simulated older offline draft
    await prisma.owner.update({
      where: { id: srvOwnerId },
      data: { businessName: 'Diallo Transport' },
    });

    // Simulate another draft with an older timestamp referencing SAME owner & adding Vehicle 2
    const push2 = await request(app)
      .post('/api/v1/sync/push')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        deviceId: 'dev-qa-test-02',
        items: [
          {
            clientGeneratedId: syncOwnerReusedClientId,
            entityType: 'OWNER',
            createdOfflineAt: new Date(Date.now() - 7200 * 1000).toISOString(),
            payload: {
              firstName: 'Oumar',
              lastName: 'Diallo',
              phoneNumber: ownerPhone,
              communeId: matotoCommune?.id,
            },
          },
          {
            clientGeneratedId: syncVeh2ClientId,
            entityType: 'VEHICLE',
            createdOfflineAt: new Date(Date.now() - 7100 * 1000).toISOString(),
            payload: {
              ownerClientGeneratedId: syncOwnerReusedClientId,
              plateNumber: plateB,
              chassisVin: vinB,
              vehicleType: 'TAXI_COLLECTIF',
              make: 'Hyundai',
              model: 'H100',
              documents: [
                makeDoc('CARTE_GRISE', 'NON_VALIDE'),
                makeDoc('PHOTO_VEHICULE_AVANT', 'VALIDE'),
              ],
            },
          },
        ],
      });

    expect(push2.statusCode).toBe(200);
    expect(push2.body.data.conflicts).toBe(0);
    expect(push2.body.data.failed).toBe(0);
    expect(push2.body.data.results[0].status).toBe('DUPLICATE');
    expect(push2.body.data.results[0].serverRecordId).toBe(srvOwnerId);
    expect(push2.body.data.results[1].status).toBe('SUCCESS');
    createdVehicleIds.push(push2.body.data.results[1].serverRecordId);

    // Scenario 12/13: Retry exact batch after restart -> idempotent ALREADY_SYNCED, zero duplicates
    const pushRetry = await request(app)
      .post('/api/v1/sync/push')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        deviceId: 'dev-qa-test-02',
        items: [
          {
            clientGeneratedId: syncVeh2ClientId,
            entityType: 'VEHICLE',
            createdOfflineAt: new Date(Date.now() - 7100 * 1000).toISOString(),
            payload: {
              ownerId: srvOwnerId,
              plateNumber: plateB,
              chassisVin: vinB,
              vehicleType: 'TAXI_COLLECTIF',
              make: 'Hyundai',
              model: 'H100',
            },
          },
        ],
      });
    expect(pushRetry.statusCode).toBe(200);
    expect(pushRetry.body.data.results[0].status).toBe('ALREADY_SYNCED');

    // Pull returns owners & drivers catalog cleanly for mobile cache
    const pullRes = await request(app)
      .get('/api/v1/sync/pull')
      .set('Authorization', `Bearer ${agentToken}`);
    expect(pullRes.statusCode).toBe(200);
    expect(Array.isArray(pullRes.body.data.owners)).toBe(true);
    expect(Array.isArray(pullRes.body.data.drivers)).toBe(true);
    expect(pullRes.body.data.owners.some((o) => o.id === srvOwnerId)).toBe(true);
  });

  test('Scenario 14: RBAC permissions & commune scope isolation remain enforced', async () => {
    const distRes = await request(app)
      .post('/api/v1/registration/vehicles')
      .set('Authorization', `Bearer ${distributorToken}`)
      .send({});
    expect(distRes.statusCode).toBe(403);

    if (createdOwnerIds.length > 0 && kaloumCommune?.id !== matotoCommune?.id) {
      const crossCommuneRes = await request(app)
        .patch(`/api/v1/registration/owners/${createdOwnerIds[0]}`)
        .set('Authorization', `Bearer ${scopedAuthorityToken}`)
        .send({ firstName: 'UnauthorizedChange' });
      expect([403, 404]).toContain(crossCommuneRes.statusCode);
    }
  });
});
