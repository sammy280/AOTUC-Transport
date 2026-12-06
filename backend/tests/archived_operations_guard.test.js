import { jest } from '@jest/globals';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import argon2 from 'argon2';
import crypto from 'crypto';
import app from '../src/app.js';
import config from '../src/config/index.js';
import prisma from '../src/utils/prisma.js';

const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const TINY_PNG_DATA_URI = `data:image/png;base64,${TINY_PNG_B64}`;

describe('AOTUC — Archived Records Operational Exclusion & HTTP 400 RECORD_ARCHIVED Guard', () => {
  const uniqueSuffix = Date.now().toString().slice(-6);
  const createdIds = {
    users: [],
    persons: [],
    drivers: [],
    owners: [],
    vehicles: [],
    validationRequests: [],
    communeId: null,
  };

  let itToken;
  let directorToken;
  let chefToken;
  let agentToken;
  let superAdminToken;
  let itUser;
  let directorUser;
  let chefUser;
  let agentUser;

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
    const pwdHash = await argon2.hash('AotucTest!2026');
    const roles = await prisma.role.findMany();
    const roleMap = Object.fromEntries(roles.map((r) => [r.name, r.id]));
    const commune = await prisma.commune.findFirst();
    createdIds.communeId = commune.id;

    let userSeq = 0;
    const mkUser = async (prefix, roleName, cId = null) => {
      userSeq += 1;
      const u = await prisma.user.create({
        data: {
          email: `${prefix}.${uniqueSuffix}.${userSeq}@aotuc.test`,
          phoneNumber: `+22469${uniqueSuffix}${userSeq}`,
          passwordHash: pwdHash,
          firstName: prefix,
          lastName: 'ArchGuard',
          communeId: cId,
          isActive: true,
          isArchived: false,
          roles: { create: [{ roleId: roleMap[roleName] }] },
        },
      });
      createdIds.users.push(u.id);
      return u;
    };

    itUser = await mkUser('itguard', 'IT', null);
    directorUser = await mkUser('dirguard', 'DIRECTOR', null);
    chefUser = await mkUser('chefguard', 'CHEF_SERVICE', commune.id);
    agentUser = await mkUser('agguard', 'AGENT_TERRAIN', commune.id);
    const saUser = await mkUser('saguard', 'SUPER_ADMIN', null);

    itToken = signToken(itUser, ['IT'], null);
    directorToken = signToken(directorUser, ['DIRECTOR'], null);
    chefToken = signToken(chefUser, ['CHEF_SERVICE'], commune.id);
    agentToken = signToken(agentUser, ['AGENT_TERRAIN'], commune.id);
    superAdminToken = signToken(saUser, ['SUPER_ADMIN'], null);
  });

  afterAll(async () => {
    try {
      if (createdIds.validationRequests.length > 0) {
        await prisma.validationStep.deleteMany({
          where: { validationRequestId: { in: createdIds.validationRequests } },
        });
        await prisma.validationRequest.deleteMany({
          where: { id: { in: createdIds.validationRequests } },
        });
      }
      if (createdIds.vehicles.length > 0) {
        await prisma.vehicleInspection.deleteMany({
          where: { vehicleId: { in: createdIds.vehicles } },
        });
        await prisma.vehicle.deleteMany({
          where: { id: { in: createdIds.vehicles } },
        });
      }
      if (createdIds.drivers.length > 0) {
        await prisma.driverBadge.deleteMany({
          where: { driverId: { in: createdIds.drivers } },
        });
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
        await prisma.document.deleteMany({
          where: { personId: { in: createdIds.persons } },
        });
        await prisma.person.deleteMany({
          where: { id: { in: createdIds.persons } },
        });
      }
      if (createdIds.users.length > 0) {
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

  test('1. Active driver works normally across registration, validation, and badges; archiving excludes it and rejects new operations with 400 RECORD_ARCHIVED while preserving history', async () => {
    const person = await prisma.person.create({
      data: {
        firstName: 'Actif',
        lastName: `Chauffeur${uniqueSuffix}`,
        nin: `NINGRD${uniqueSuffix}1`,
        phoneNumber: `+224621${uniqueSuffix}4`,
        communeId: createdIds.communeId,
      },
    });
    createdIds.persons.push(person.id);

    const driver = await prisma.driver.create({
      data: {
        personId: person.id,
        drivingLicenseNumber: `PC-GRD-${uniqueSuffix}`,
        licenseCategory: 'B',
        status: 'EN_ATTENTE_VALIDATION',
        isPaymentConfirmed: false,
      },
    });
    createdIds.drivers.push(driver.id);

    const vr = await prisma.validationRequest.create({
      data: {
        requestNumber: `VAL-GRD-D-${uniqueSuffix}`,
        entityType: 'DRIVER_ENROLMENT',
        targetEntityId: driver.id,
        submitterId: agentUser.id,
        communeId: createdIds.communeId,
        currentLevel: 2,
        currentStatus: 'SOUMIS_NIVEAU2',
      },
    });
    createdIds.validationRequests.push(vr.id);

    // Active driver visible in lists
    const valListActive = await request(app)
      .get('/api/v1/validation/requests?limit=200')
      .set('Authorization', `Bearer ${directorToken}`);
    expect(valListActive.status).toBe(200);
    expect(valListActive.body.data.items.some((r) => r.id === vr.id)).toBe(true);

    const badgeListActive = await request(app)
      .get(`/api/v1/badges/drivers?search=PC-GRD-${uniqueSuffix}`)
      .set('Authorization', `Bearer ${directorToken}`);
    expect(badgeListActive.status).toBe(200);
    expect(badgeListActive.body.items.some((d) => d.id === driver.id)).toBe(true);

    // Archive driver via IT endpoint
    const archRes = await request(app)
      .post(`/api/v1/it/records/driver/${driver.id}/archive`)
      .set('Authorization', `Bearer ${itToken}`)
      .send({ reason: 'Test exclusion opérationnelle conducteur archivé' });
    expect(archRes.status).toBe(200);

    // Excluded from validation list & badges list
    const valListAfter = await request(app)
      .get('/api/v1/validation/requests?limit=200')
      .set('Authorization', `Bearer ${directorToken}`);
    expect(valListAfter.status).toBe(200);
    expect(valListAfter.body.data.items.some((r) => r.id === vr.id)).toBe(false);

    const badgeListAfter = await request(app)
      .get(`/api/v1/badges/drivers?search=PC-GRD-${uniqueSuffix}`)
      .set('Authorization', `Bearer ${directorToken}`);
    expect(badgeListAfter.status).toBe(200);
    expect(badgeListAfter.body.items.some((d) => d.id === driver.id)).toBe(false);

    // Direct API operations rejected with HTTP 400 RECORD_ARCHIVED
    const transitionRes = await request(app)
      .post(`/api/v1/validation/requests/${vr.id}/transition`)
      .set('Authorization', `Bearer ${chefToken}`)
      .send({ action: 'FORWARD_TO_L3', comment: 'Tentative sur conducteur archivé' });
    expect(transitionRes.status).toBe(400);
    expect(transitionRes.body.code).toBe('RECORD_ARCHIVED');

    const createReqRes = await request(app)
      .post('/api/v1/validation/requests')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({ entityType: 'DRIVER_ENROLMENT', targetEntityId: driver.id });
    expect(createReqRes.status).toBe(400);
    expect(createReqRes.body.code).toBe('RECORD_ARCHIVED');

    const issueBadgeRes = await request(app)
      .post('/api/v1/badges/issue')
      .set('Authorization', `Bearer ${directorToken}`)
      .send({ driverId: driver.id });
    expect(issueBadgeRes.status).toBe(400);
    expect(issueBadgeRes.body.code).toBe('RECORD_ARCHIVED');

    const payBadgeRes = await request(app)
      .post(`/api/v1/badges/drivers/${driver.id}/confirm-payment`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ paymentReference: 'REF-ARCH-1' });
    expect(payBadgeRes.status).toBe(400);
    expect(payBadgeRes.body.code).toBe('RECORD_ARCHIVED');

    const patchDriverRes = await request(app)
      .patch(`/api/v1/registration/drivers/${driver.id}`)
      .set('Authorization', `Bearer ${agentToken}`)
      .send({ firstName: 'ModifInterdite' });
    expect(patchDriverRes.status).toBe(400);
    expect(patchDriverRes.body.code).toBe('RECORD_ARCHIVED');

    // Historical inspection by ID remains accessible to authorized users
    const histValRes = await request(app)
      .get(`/api/v1/validation/requests/${vr.id}`)
      .set('Authorization', `Bearer ${directorToken}`);
    expect(histValRes.status).toBe(200);
    expect(histValRes.body.data.id).toBe(vr.id);

    const histBadgeRes = await request(app)
      .get(`/api/v1/badges/drivers/${driver.id}`)
      .set('Authorization', `Bearer ${directorToken}`);
    expect(histBadgeRes.status).toBe(200);

    // IT restore re-enables normal visibility and operations
    const restoreRes = await request(app)
      .post(`/api/v1/it/records/driver/${driver.id}/restore`)
      .set('Authorization', `Bearer ${itToken}`)
      .send({ reason: 'Test restauration conducteur' });
    expect(restoreRes.status).toBe(200);

    const valListRestored = await request(app)
      .get('/api/v1/validation/requests?limit=200')
      .set('Authorization', `Bearer ${directorToken}`);
    expect(valListRestored.body.data.items.some((r) => r.id === vr.id)).toBe(true);
  }, 45000);

  test('2. Active vs archived vehicle & archived ownerId: operational exclusions and HTTP 400 RECORD_ARCHIVED enforcement', async () => {
    const ownPerson = await prisma.person.create({
      data: {
        firstName: 'Proprio',
        lastName: `Guard${uniqueSuffix}`,
        nin: `NINOWN${uniqueSuffix}2`,
        phoneNumber: `+224622${uniqueSuffix}5`,
        communeId: createdIds.communeId,
      },
    });
    createdIds.persons.push(ownPerson.id);

    const owner = await prisma.owner.create({
      data: {
        personId: ownPerson.id,
        ownerType: 'INDIVIDU',
      },
    });
    createdIds.owners.push(owner.id);

    const vin = `1HGCM82633A${uniqueSuffix}`.slice(0, 17).toUpperCase().padEnd(17, '1');
    const vehicle = await prisma.vehicle.create({
      data: {
        ownerId: owner.id,
        plateNumber: `RC-${uniqueSuffix}-G`,
        chassisVin: vin,
        vehicleType: 'TAXI_COLLECTIF',
        make: 'Toyota',
        model: 'Corolla',
        status: 'ACTIF',
        isPaymentConfirmed: false,
        superAdminConfirmed: false,
      },
    });
    createdIds.vehicles.push(vehicle.id);

    const vrVeh = await prisma.validationRequest.create({
      data: {
        requestNumber: `VAL-GRD-V-${uniqueSuffix}`,
        entityType: 'VEHICLE_ENROLMENT',
        targetEntityId: vehicle.id,
        submitterId: agentUser.id,
        communeId: createdIds.communeId,
        currentLevel: 2,
        currentStatus: 'SOUMIS_NIVEAU2',
      },
    });
    createdIds.validationRequests.push(vrVeh.id);

    // Active vehicle visible in validation queue
    const activeVal = await request(app)
      .get('/api/v1/validation/requests?limit=200')
      .set('Authorization', `Bearer ${directorToken}`);
    expect(activeVal.body.data.items.some((r) => r.id === vrVeh.id)).toBe(true);

    // Archive vehicle via IT
    const archVeh = await request(app)
      .post(`/api/v1/it/records/vehicle/${vehicle.id}/archive`)
      .set('Authorization', `Bearer ${itToken}`)
      .send({ reason: 'Test exclusion véhicule archivé' });
    expect(archVeh.status).toBe(200);

    // Excluded from validation queue
    const afterVal = await request(app)
      .get('/api/v1/validation/requests?limit=200')
      .set('Authorization', `Bearer ${directorToken}`);
    expect(afterVal.body.data.items.some((r) => r.id === vrVeh.id)).toBe(false);

    // Blocked licence payment confirmation & licence issuance -> 400 RECORD_ARCHIVED
    const payVehRes = await request(app)
      .post(`/api/v1/licences/vehicles/${vehicle.id}/confirm-payment`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ paymentReference: 'PAY-ARCH-V1' });
    expect(payVehRes.status).toBe(400);
    expect(payVehRes.body.code).toBe('RECORD_ARCHIVED');

    const issueLicRes = await request(app)
      .post('/api/v1/licences/issue')
      .set('Authorization', `Bearer ${directorToken}`)
      .send({ vehicleId: vehicle.id });
    expect(issueLicRes.status).toBe(400);
    expect(issueLicRes.body.code).toBe('RECORD_ARCHIVED');

    // Validation transition & creation rejected -> 400 RECORD_ARCHIVED
    const trVehRes = await request(app)
      .post(`/api/v1/validation/requests/${vrVeh.id}/transition`)
      .set('Authorization', `Bearer ${chefToken}`)
      .send({ action: 'FORWARD_TO_L3', comment: 'Transition véhicule archivé interdite' });
    expect(trVehRes.status).toBe(400);
    expect(trVehRes.body.code).toBe('RECORD_ARCHIVED');

    // Historical vehicle inspection by ID remains accessible
    const histVehRes = await request(app)
      .get(`/api/v1/registration/vehicles/${vehicle.id}`)
      .set('Authorization', `Bearer ${directorToken}`);
    expect(histVehRes.status).toBe(200);

    // Archive owner via IT -> registering a new vehicle with archived ownerId must return 400 RECORD_ARCHIVED
    const archOwn = await request(app)
      .post(`/api/v1/it/records/owner/${owner.id}/archive`)
      .set('Authorization', `Bearer ${itToken}`)
      .send({ reason: 'Test blocage immatriculation sur propriétaire archivé' });
    expect(archOwn.status).toBe(200);

    const newVin = `2T1BURHE0JC${uniqueSuffix}`.slice(0, 17).toUpperCase().padEnd(17, '2');
    const regNewVehRes = await request(app)
      .post('/api/v1/registration/vehicles')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        ownerId: owner.id,
        plateNumber: `RC-${uniqueSuffix}-N`,
        chassisVin: newVin,
        vehicleType: 'TAXI_COLLECTIF',
        make: 'Toyota',
        model: 'Yaris',
        documents: [
          {
            category: 'CARTE_GRISE',
            status: 'NON_VALIDE',
            statusNote: 'Carte grise en cours de renouvellement',
          },
          {
            category: 'PHOTO_VEHICULE_AVANT',
            status: 'VALIDE',
            originalName: 'front.png',
            mimeType: 'image/png',
            base64Data: TINY_PNG_DATA_URI,
            sha256: crypto.createHash('sha256').update(Buffer.from(TINY_PNG_B64, 'base64')).digest('hex'),
          },
        ],
      });
    expect(regNewVehRes.status).toBe(400);
    expect(regNewVehRes.body.code).toBe('RECORD_ARCHIVED');
  }, 45000);
});
