import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll, jest } from '@jest/globals';
import jwt from 'jsonwebtoken';
import app from '../src/app.js';
import config from '../src/config/index.js';
import prisma from '../src/utils/prisma.js';

jest.setTimeout(30000);

const MINIMAL_JPEG_BASE64 =
  'data:image/jpeg;base64,' +
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0xff, 0xd9]).toString('base64');

describe('Dossier Visibility, Document Streaming, Corrections & Hierarchy RBAC', () => {
  const uniqueTag = String(Date.now()).slice(-6);

  let matotoCommune;
  let kaloumCommune;
  let agentMatoto;
  let chefMatoto;
  let chefKaloum;
  let superAdmin;
  let director;
  let distributeur;

  let agentToken;
  let chefMatotoToken;
  let chefKaloumToken;
  let superAdminToken;
  let directorToken;
  let distributeurToken;

  // Created during test & cleaned up strictly by ID in afterAll
  const createdIds = {
    driverIds: [],
    vehicleIds: [],
    ownerIds: [],
    personIds: [],
    documentIds: [],
    validationRequestIds: [],
  };

  let matotoDriverId;
  let matotoDriverVrId;
  let matotoDocId;
  let matotoOwnerId;
  let matotoVehicleId;
  let matotoVehicleVrId;

  const signToken = (user, roles) =>
    jwt.sign(
      {
        sub: user.id,
        email: user.email,
        roles,
        communeId: user.communeId || null,
      },
      config.JWT_ACCESS_SECRET,
      { expiresIn: '30m' }
    );

  beforeAll(async () => {
    const [allCommunes, matchedUsers] = await Promise.all([
      prisma.commune.findMany({ where: { name: { in: ['Matoto', 'Kaloum'] } } }),
      prisma.user.findMany({
        where: {
          email: {
            in: [
              'agent.matoto@aotuc.test',
              'chef.matoto@aotuc.test',
              'chef.kaloum@aotuc.test',
              'superadmin@aotuc.test',
              'directeur@aotuc.test',
              'distributeur.kaloum@aotuc.test',
            ],
          },
        },
      }),
    ]);

    matotoCommune = allCommunes.find((c) => c.name === 'Matoto');
    kaloumCommune = allCommunes.find((c) => c.name === 'Kaloum');
    agentMatoto = matchedUsers.find((u) => u.email === 'agent.matoto@aotuc.test');
    chefMatoto = matchedUsers.find((u) => u.email === 'chef.matoto@aotuc.test');
    chefKaloum = matchedUsers.find((u) => u.email === 'chef.kaloum@aotuc.test');
    superAdmin = matchedUsers.find((u) => u.email === 'superadmin@aotuc.test');
    director = matchedUsers.find((u) => u.email === 'directeur@aotuc.test');
    distributeur = matchedUsers.find((u) => u.email === 'distributeur.kaloum@aotuc.test');

    expect(matotoCommune).toBeTruthy();
    expect(kaloumCommune).toBeTruthy();
    expect(agentMatoto).toBeTruthy();
    expect(chefMatoto).toBeTruthy();
    expect(chefKaloum).toBeTruthy();
    expect(superAdmin).toBeTruthy();
    expect(director).toBeTruthy();
    expect(distributeur).toBeTruthy();

    agentToken = signToken(agentMatoto, ['AGENT_TERRAIN']);
    chefMatotoToken = signToken(chefMatoto, ['CHEF_SERVICE']);
    chefKaloumToken = signToken(chefKaloum, ['CHEF_SERVICE']);
    superAdminToken = signToken(superAdmin, ['SUPER_ADMIN']);
    directorToken = signToken(director, ['DIRECTOR']);
    distributeurToken = signToken(distributeur, ['DISTRIBUTEUR']);

    // 1. Create a realistic Matoto Driver with 4 required documents (submitted to Chef des Agents L2)
    const drvRes = await request(app)
      .post('/api/v1/registration/drivers')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        firstName: 'TestVisibilite',
        lastName: `Bah_${uniqueTag}`,
        nin: `NIN-VIS-${uniqueTag}`,
        phoneNumber: `+224628${uniqueTag}`,
        emergencyContactPhone: `+224629${uniqueTag}`,
        emergencyContactName: 'Contact Urgence Test',
        emergencyContactRelation: 'Frère',
        drivingLicenseNumber: `PRM-VIS-${uniqueTag}`,
        licenseCategory: 'B',
        transportSector: 'TAXI',
        licenseExpirationDate: '2029-12-31',
        commune: 'Matoto',
        documents: [
          { category: 'PHOTO_PORTRAIT', originalName: 'portrait.jpg', mimeType: 'image/jpeg', base64Data: MINIMAL_JPEG_BASE64 },
          { category: 'PERMIS_CONDUIRE_RECTO', originalName: 'permis_r.jpg', mimeType: 'image/jpeg', base64Data: MINIMAL_JPEG_BASE64 },
          { category: 'PERMIS_CONDUIRE_VERSO', originalName: 'permis_v.jpg', mimeType: 'image/jpeg', base64Data: MINIMAL_JPEG_BASE64 },
          { category: 'CNI_RECTO', originalName: 'cni.jpg', mimeType: 'image/jpeg', base64Data: MINIMAL_JPEG_BASE64 },
        ],
      });

    expect(drvRes.statusCode).toBe(201);
    matotoDriverId = drvRes.body.data.id;
    createdIds.driverIds.push(matotoDriverId);
    createdIds.personIds.push(drvRes.body.data.personId);
    for (const d of drvRes.body.data.documents || []) {
      createdIds.documentIds.push(d.id);
    }
    matotoDocId = drvRes.body.data.documents?.[0]?.id;

    const drvVr = await prisma.validationRequest.findFirst({
      where: { targetEntityId: matotoDriverId, entityType: 'DRIVER_ENROLMENT' },
    });
    expect(drvVr).toBeTruthy();
    matotoDriverVrId = drvVr.id;
    createdIds.validationRequestIds.push(matotoDriverVrId);

    // 2. Create Owner + Vehicle in Matoto with 2 required documents
    const ownRes = await request(app)
      .post('/api/v1/registration/owners')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        firstName: 'ProprioVis',
        lastName: `Sylla_${uniqueTag}`,
        nin: `NIN-OWN-${uniqueTag}`,
        phoneNumber: `+224627${uniqueTag}`,
        ownerType: 'INDIVIDU',
        commune: 'Matoto',
      });
    expect(ownRes.statusCode).toBe(201);
    matotoOwnerId = ownRes.body.data.id;
    createdIds.ownerIds.push(matotoOwnerId);
    createdIds.personIds.push(ownRes.body.data.personId);

    const ownVr = await prisma.validationRequest.findFirst({
      where: { targetEntityId: matotoOwnerId, entityType: 'OWNER_ENROLMENT' },
    });
    if (ownVr) createdIds.validationRequestIds.push(ownVr.id);

    const vehRes = await request(app)
      .post('/api/v1/registration/vehicles')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        ownerId: matotoOwnerId,
        driverId: matotoDriverId,
        plateNumber: `RC-V${uniqueTag}-W`,
        registrationCardNumber: `CG-V${uniqueTag}`,
        chassisVin: `VF1LB0BC5${uniqueTag}12`.slice(0, 17).toUpperCase().replace(/[IOQ]/g, 'X'),
        atrNumber: `ATR-V-${uniqueTag}`,
        vehicleType: 'TAXI_COLLECTIF',
        make: 'Toyota',
        model: 'Corolla',
        year: 2019,
        seatingCapacity: 5,
        commune: 'Matoto',
        documents: [
          { category: 'CARTE_GRISE', originalName: 'cg.jpg', mimeType: 'image/jpeg', base64Data: MINIMAL_JPEG_BASE64 },
          { category: 'PHOTO_VEHICULE_AVANT', originalName: 'veh.jpg', mimeType: 'image/jpeg', base64Data: MINIMAL_JPEG_BASE64 },
        ],
      });
    expect(vehRes.statusCode).toBe(201);
    matotoVehicleId = vehRes.body.data.id;
    createdIds.vehicleIds.push(matotoVehicleId);
    for (const d of vehRes.body.data.documents || []) {
      createdIds.documentIds.push(d.id);
    }

    const vehVr = await prisma.validationRequest.findFirst({
      where: { targetEntityId: matotoVehicleId, entityType: 'VEHICLE_ENROLMENT' },
    });
    expect(vehVr).toBeTruthy();
    matotoVehicleVrId = vehVr.id;
    createdIds.validationRequestIds.push(matotoVehicleVrId);
  }, 60000);

  afterAll(async () => {
    try {
      await prisma.auditLog.deleteMany({
        where: {
          targetRecordId: {
            in: [
              ...createdIds.driverIds,
              ...createdIds.vehicleIds,
              ...createdIds.ownerIds,
              ...createdIds.validationRequestIds,
            ],
          },
        },
      });
      await prisma.validationStep.deleteMany({
        where: { validationRequestId: { in: createdIds.validationRequestIds } },
      });
      await prisma.validationRequest.deleteMany({
        where: { id: { in: createdIds.validationRequestIds } },
      });
      await prisma.vehicleAssignment.deleteMany({
        where: { OR: [{ vehicleId: { in: createdIds.vehicleIds } }, { driverId: { in: createdIds.driverIds } }] },
      });
      await prisma.document.deleteMany({
        where: { id: { in: createdIds.documentIds } },
      });
      await prisma.vehicle.deleteMany({
        where: { id: { in: createdIds.vehicleIds } },
      });
      await prisma.driver.deleteMany({
        where: { id: { in: createdIds.driverIds } },
      });
      await prisma.owner.deleteMany({
        where: { id: { in: createdIds.ownerIds } },
      });
      await prisma.person.deleteMany({
        where: { id: { in: createdIds.personIds } },
      });
    } catch (err) {
      console.error('Cleanup error:', err);
    }
    await prisma.$disconnect();
  }, 30000);

  it('1 & 2. Displays existing driver & vehicle dossiers in registry and validation queue without orphan pollution', async () => {
    const [drvList, vehList, valList] = await Promise.all([
      request(app)
        .get(`/api/v1/registration/drivers?search=PRM-VIS-${uniqueTag}`)
        .set('Authorization', `Bearer ${superAdminToken}`),
      request(app)
        .get(`/api/v1/registration/vehicles?search=RC-V${uniqueTag}-W`)
        .set('Authorization', `Bearer ${superAdminToken}`),
      request(app)
        .get(`/api/v1/validation/requests?search=${uniqueTag}&limit=50`)
        .set('Authorization', `Bearer ${superAdminToken}`),
    ]);

    expect(drvList.statusCode).toBe(200);
    expect(drvList.body.data.items.some((d) => d.id === matotoDriverId)).toBe(true);

    expect(vehList.statusCode).toBe(200);
    expect(vehList.body.data.items.some((v) => v.id === matotoVehicleId)).toBe(true);

    expect(valList.statusCode).toBe(200);
    const vrItems = valList.body.data.items;
    expect(vrItems.some((i) => i.id === matotoDriverVrId)).toBe(true);
    expect(vrItems.some((i) => i.id === matotoVehicleVrId)).toBe(true);
    // Deleted-target orphan placeholders must not pollute results
    expect(vrItems.every((i) => i.targetEntity !== null)).toBe(true);
  });

  it('3. Allows CHEF_SERVICE to view dossiers & stream documents in their commune', async () => {
    const [vrList, vrDetail, drvDetail, vehDetail, docStream] = await Promise.all([
      request(app)
        .get(`/api/v1/validation/requests?search=${uniqueTag}`)
        .set('Authorization', `Bearer ${chefMatotoToken}`),
      request(app)
        .get(`/api/v1/validation/requests/${matotoDriverVrId}`)
        .set('Authorization', `Bearer ${chefMatotoToken}`),
      request(app)
        .get(`/api/v1/registration/drivers/${matotoDriverId}`)
        .set('Authorization', `Bearer ${chefMatotoToken}`),
      request(app)
        .get(`/api/v1/registration/vehicles/${matotoVehicleId}`)
        .set('Authorization', `Bearer ${chefMatotoToken}`),
      request(app)
        .get(`/api/v1/documents/${matotoDocId}/stream`)
        .set('Authorization', `Bearer ${chefMatotoToken}`),
    ]);

    expect(vrList.statusCode).toBe(200);
    expect(vrList.body.data.items.some((i) => i.id === matotoDriverVrId)).toBe(true);
    expect(vrDetail.statusCode).toBe(200);
    expect(vrDetail.body.data.documents.length).toBeGreaterThanOrEqual(4);
    expect(drvDetail.statusCode).toBe(200);
    expect(vehDetail.statusCode).toBe(200);
    expect(docStream.statusCode).toBe(200);
  });

  it('4 & 9. Grants intercommunal CHEF_SERVICE access (200) while blocking unauthorized role (DISTRIBUTEUR 403)', async () => {
    const [crossVr, crossDrv, crossVeh, crossDoc, distDrv, distVal] = await Promise.all([
      request(app)
        .get(`/api/v1/validation/requests/${matotoDriverVrId}`)
        .set('Authorization', `Bearer ${chefKaloumToken}`),
      request(app)
        .get(`/api/v1/registration/drivers/${matotoDriverId}`)
        .set('Authorization', `Bearer ${chefKaloumToken}`),
      request(app)
        .get(`/api/v1/registration/vehicles/${matotoVehicleId}`)
        .set('Authorization', `Bearer ${chefKaloumToken}`),
      request(app)
        .get(`/api/v1/documents/${matotoDocId}/stream`)
        .set('Authorization', `Bearer ${chefKaloumToken}`),
      request(app)
        .get('/api/v1/registration/drivers')
        .set('Authorization', `Bearer ${distributeurToken}`),
      request(app)
        .get('/api/v1/validation/requests')
        .set('Authorization', `Bearer ${distributeurToken}`),
    ]);

    expect(crossVr.statusCode).toBe(200);
    expect(crossDrv.statusCode).toBe(200);
    expect(crossVeh.statusCode).toBe(200);
    expect(crossDoc.statusCode).toBe(200);
    expect(distDrv.statusCode).toBe(403);
    expect(distVal.statusCode).toBe(403);
  });

  it('5 & 6. Allows SUPER_ADMIN national read, document open & audited corrections while blocking validation bypass', async () => {
    const [vrList, docStream, patchDrv, patchVeh, bypassStatus, attemptValidate] = await Promise.all([
      request(app)
        .get(`/api/v1/validation/requests?communeId=Matoto&search=${uniqueTag}`)
        .set('Authorization', `Bearer ${superAdminToken}`),
      request(app)
        .get(`/api/v1/documents/${matotoDocId}/stream`)
        .set('Authorization', `Bearer ${superAdminToken}`),
      request(app)
        .patch(`/api/v1/registration/drivers/${matotoDriverId}`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({
          firstName: 'TestVisibiliteCorrigé',
          correctionReason: 'Correction orthographe prénom par Super Admin',
        }),
      request(app)
        .patch(`/api/v1/registration/vehicles/${matotoVehicleId}`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({
          make: 'Toyota Corrigée',
          correctionReason: 'Correction marque véhicule par Super Admin',
        }),
      request(app)
        .patch(`/api/v1/registration/drivers/${matotoDriverId}`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({ status: 'ACTIF' }),
      request(app)
        .post(`/api/v1/validation/requests/${matotoDriverVrId}/transition`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({ action: 'APPROVE_FINAL' }),
    ]);

    expect(vrList.statusCode).toBe(200);
    expect(vrList.body.data.items.length).toBeGreaterThanOrEqual(2);
    expect(docStream.statusCode).toBe(200);

    expect(patchDrv.statusCode).toBe(200);
    expect(patchDrv.body.data.person.firstName).toBe('TestVisibiliteCorrigé');
    expect(patchDrv.body.data.status).toBe('EN_ATTENTE_VALIDATION');

    expect(patchVeh.statusCode).toBe(200);
    expect(patchVeh.body.data.make).toBe('Toyota Corrigée');
    expect(patchVeh.body.data.status).toBe('EN_ATTENTE_VALIDATION');

    expect(bypassStatus.statusCode).toBe(403);
    expect(attemptValidate.statusCode).toBe(403);

    const auditRecord = await prisma.auditLog.findFirst({
      where: { targetRecordId: matotoVehicleId, action: 'VEHICLE_CORRECTED' },
      orderBy: { timestamp: 'desc' },
    });
    expect(auditRecord).toBeTruthy();
    expect(auditRecord.reason).toBe('Correction marque véhicule par Super Admin');
  });

  it('7 & 8. Allows DIRECTOR national read, docs & authorized corrections while strictly denying validation power', async () => {
    const [drvList, docStream, patchDrv, patchVeh, attemptApprove, attemptReject] = await Promise.all([
      request(app)
        .get(`/api/v1/registration/drivers?communeId=Matoto&search=${uniqueTag}`)
        .set('Authorization', `Bearer ${directorToken}`),
      request(app)
        .get(`/api/v1/documents/${matotoDocId}/stream`)
        .set('Authorization', `Bearer ${directorToken}`),
      request(app)
        .patch(`/api/v1/registration/drivers/${matotoDriverId}`)
        .set('Authorization', `Bearer ${directorToken}`)
        .send({
          licenseCategory: 'C',
          correctionReason: 'Rectification catégorie permis par Directeur',
        }),
      request(app)
        .patch(`/api/v1/registration/vehicles/${matotoVehicleId}`)
        .set('Authorization', `Bearer ${directorToken}`)
        .send({
          model: 'Corolla Touring',
          correctionReason: 'Précision modèle par Directeur',
        }),
      request(app)
        .post(`/api/v1/validation/requests/${matotoDriverVrId}/transition`)
        .set('Authorization', `Bearer ${directorToken}`)
        .send({ action: 'APPROVE_FINAL' }),
      request(app)
        .post(`/api/v1/validation/requests/${matotoVehicleVrId}/transition`)
        .set('Authorization', `Bearer ${directorToken}`)
        .send({ action: 'REJECT', comment: 'Test rejet interdit au Directeur' }),
    ]);

    expect(drvList.statusCode).toBe(200);
    expect(drvList.body.data.items.some((d) => d.id === matotoDriverId)).toBe(true);
    expect(docStream.statusCode).toBe(200);

    expect(patchDrv.statusCode).toBe(200);
    expect(patchDrv.body.data.licenseCategory).toBe('C');
    expect(patchVeh.statusCode).toBe(200);
    expect(patchVeh.body.data.model).toBe('Corolla Touring');

    expect(attemptApprove.statusCode).toBe(403);
    expect(attemptApprove.body.code).toBe('LEVEL_SKIPPING_FORBIDDEN');
    expect(attemptReject.statusCode).toBe(403);
    expect(attemptReject.body.code).toBe('LEVEL_SKIPPING_FORBIDDEN');
  });

  it('10. Allows authorized CHEF_SERVICE to return with remark then FORWARD_TO_L3, followed by DIRECTOR final APPROVE_FINAL', async () => {
    const returnRes = await request(app)
      .post(`/api/v1/validation/requests/${matotoDriverVrId}/transition`)
      .set('Authorization', `Bearer ${chefMatotoToken}`)
      .send({
        action: 'RETURN_FOR_CORRECTION',
        comment: 'Merci de vérifier la date d expiration du permis.',
      });

    expect(returnRes.statusCode).toBe(200);
    expect(returnRes.body.data.currentStatus).toBe('RETOURNE_POUR_CORRECTION');
    expect(returnRes.body.data.latestComment).toBe('Merci de vérifier la date d expiration du permis.');

    // Resubmit by agent -> Chef Matoto validates L2 (FORWARD_TO_L3) -> Director final APPROVE_FINAL
    const resubmitRes = await request(app)
      .post(`/api/v1/validation/requests/${matotoDriverVrId}/transition`)
      .set('Authorization', `Bearer ${agentToken}`)
      .send({ action: 'SUBMIT' });
    expect(resubmitRes.statusCode).toBe(200);

    const forwardRes = await request(app)
      .post(`/api/v1/validation/requests/${matotoDriverVrId}/transition`)
      .set('Authorization', `Bearer ${chefMatotoToken}`)
      .send({ action: 'FORWARD_TO_L3', comment: 'Dossier conforme au Niveau 2.' });
    expect(forwardRes.statusCode).toBe(200);
    expect(forwardRes.body.data.currentStatus).toBe('EN_ATTENTE_NIVEAU3');

    const approveRes = await request(app)
      .post(`/api/v1/validation/requests/${matotoDriverVrId}/transition`)
      .set('Authorization', `Bearer ${directorToken}`)
      .send({ action: 'APPROVE_FINAL', comment: 'Dossier conforme au Niveau 3.' });

    expect(approveRes.statusCode).toBe(200);
    expect(approveRes.body.data.currentStatus).toBe('VALIDE');

    const refreshedDriver = await request(app)
      .get(`/api/v1/registration/drivers/${matotoDriverId}`)
      .set('Authorization', `Bearer ${chefMatotoToken}`);
    expect(refreshedDriver.statusCode).toBe(200);
    expect(refreshedDriver.body.data.status).toBe('ACTIF');
  });
});
