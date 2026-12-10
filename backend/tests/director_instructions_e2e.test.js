import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { jest } from '@jest/globals';
import app from '../src/app.js';
import config from '../src/config/index.js';
import prisma from '../src/utils/prisma.js';

describe('Director Directives End-to-End Suite (Documents, Field Media, Validation L1->L2->L3)', () => {
  jest.setTimeout(60000);

  let kaloumCommune;
  let matotoCommune;
  let agentKaloum;
  let agentKaloum2;
  let chefKaloum;
  let chefMatoto;
  let directorUser;

  let agentKaloumToken;
  let chefKaloumToken;
  let chefMatotoToken;
  let directorToken;

  const createdDriverIds = [];
  const createdVehicleIds = [];
  const createdOwnerIds = [];
  const createdMissionIds = [];

  const TINY_PNG_B64 = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
    0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41,
    0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
    0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d,
    0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
    0x44, 0xae, 0x42, 0x60, 0x82,
  ]).toString('base64');

  function createToken(user, rolesOverride) {
    return jwt.sign(
      {
        sub: user.id,
        email: user.email,
        roles: rolesOverride || user.roles?.map((r) => r.role?.name || r) || [],
        communeId: user.communeId || null,
        isActive: true,
      },
      config.JWT_ACCESS_SECRET,
      { expiresIn: '1h' }
    );
  }

  beforeAll(async () => {
    kaloumCommune = await prisma.commune.findFirst({ where: { code: 'KLM' } });
    matotoCommune = await prisma.commune.findFirst({ where: { code: 'MTT' } });

    chefKaloum = await prisma.user.findFirst({ where: { email: 'chef.kaloum@aotuc.test' } });
    chefMatoto = await prisma.user.findFirst({ where: { email: 'chef.matoto@aotuc.test' } });
    directorUser = await prisma.user.findFirst({ where: { email: 'directeur@aotuc.test' } });

    const kaloumAgents = await prisma.user.findMany({
      where: {
        communeId: kaloumCommune.id,
        roles: { some: { role: { name: 'AGENT_TERRAIN' } } },
      },
      take: 2,
    });
    agentKaloum = kaloumAgents[0];
    agentKaloum2 = kaloumAgents[1] || kaloumAgents[0];

    agentKaloumToken = createToken(agentKaloum, ['AGENT_TERRAIN']);
    chefKaloumToken = createToken(chefKaloum, ['CHEF_SERVICE']);
    chefMatotoToken = createToken(chefMatoto, ['CHEF_SERVICE']);
    directorToken = createToken(directorUser, ['DIRECTOR']);
  });

  afterAll(async () => {
    for (const mid of createdMissionIds) {
      const report = await prisma.missionReport.findFirst({ where: { assignmentId: mid } });
      if (report) {
        await prisma.inspectionDocument.deleteMany({ where: { missionReportId: report.id } });
        await prisma.missionReportVersion.deleteMany({ where: { reportId: report.id } });
        await prisma.missionReport.deleteMany({ where: { id: report.id } });
      }
      const insps = await prisma.fieldInspection.findMany({ where: { assignmentId: mid } });
      for (const insp of insps) {
        await prisma.inspectionDocument.deleteMany({ where: { inspectionId: insp.id } });
      }
      await prisma.fieldInspection.deleteMany({ where: { assignmentId: mid } });
      await prisma.fieldAssignmentAgent.deleteMany({ where: { assignmentId: mid } });
      await prisma.fieldAssignment.deleteMany({ where: { id: mid } });
    }
    for (const vid of createdVehicleIds) {
      await prisma.validationRequest.deleteMany({ where: { targetEntityId: vid } });
      await prisma.document.deleteMany({ where: { vehicleId: vid } });
      await prisma.vehicle.deleteMany({ where: { id: vid } });
    }
    for (const did of createdDriverIds) {
      const drv = await prisma.driver.findUnique({ where: { id: did } });
      await prisma.validationRequest.deleteMany({ where: { targetEntityId: did } });
      if (drv?.personId) {
        await prisma.document.deleteMany({ where: { personId: drv.personId } });
      }
      await prisma.driver.deleteMany({ where: { id: did } });
      if (drv?.personId) {
        await prisma.person.deleteMany({ where: { id: drv.personId } });
      }
    }
    for (const oid of createdOwnerIds) {
      const own = await prisma.owner.findUnique({ where: { id: oid } });
      await prisma.owner.deleteMany({ where: { id: oid } });
      if (own?.personId) {
        await prisma.person.deleteMany({ where: { id: own.personId } });
      }
    }
  });

  it('1. Rejects VALIDE document without photo (400), allows NON_VALIDE & PAS_DISPONIBLE without photo, and decouples status from photo', async () => {
    const suffix = Date.now().toString().slice(-6);

    // VALIDE without photo -> 400
    const badRes = await request(app)
      .post('/api/v1/registration/drivers')
      .set('Authorization', `Bearer ${agentKaloumToken}`)
      .send({
        firstName: 'Moussa',
        lastName: 'ValideSansPhoto',
        nin: `NIN-VAL-${suffix}`,
        phoneNumber: `+224621${suffix}`,
        emergencyContactPhone: `+224622${suffix}`,
        drivingLicenseNumber: `PC-VAL-${suffix}`,
        licenseExpirationDate: '2029-12-31',
        commune: 'Kaloum',
        documents: [
          {
            category: 'PERMIS_CONDUIRE_RECTO',
            status: 'VALIDE',
          },
        ],
      });
    expect(badRes.statusCode).toBe(400);

    // NON_VALIDE without photo -> 201 + non-blocking
    const nonValidRes = await request(app)
      .post('/api/v1/registration/drivers')
      .set('Authorization', `Bearer ${agentKaloumToken}`)
      .send({
        firstName: 'Aboubacar',
        lastName: 'NonValide',
        nin: `NIN-NV-${suffix}`,
        phoneNumber: `+224623${suffix}`,
        emergencyContactPhone: `+224624${suffix}`,
        commune: 'Kaloum',
        documents: [
          {
            category: 'PHOTO_PORTRAIT',
            status: 'VALIDE',
            originalName: 'portrait.png',
            mimeType: 'image/png',
            base64Data: TINY_PNG_B64,
          },
          {
            category: 'CNI_RECTO',
            status: 'VALIDE',
            originalName: 'cni.png',
            mimeType: 'image/png',
            base64Data: TINY_PNG_B64,
          },
          {
            category: 'PERMIS_CONDUIRE_RECTO',
            status: 'NON_VALIDE',
            statusNote: 'Permis expiré en renouvellement',
          },
          {
            category: 'PERMIS_CONDUIRE_VERSO',
            status: 'NON_VALIDE',
            statusNote: 'Permis expiré en renouvellement',
          },
        ],
      });
    expect(nonValidRes.statusCode).toBe(201);
    const driverId = nonValidRes.body.data.id;
    createdDriverIds.push(driverId);

    const permitDoc = nonValidRes.body.data.person.documents.find(
      (d) => d.category === 'PERMIS_CONDUIRE_RECTO'
    );
    expect(permitDoc).toBeDefined();
    expect(permitDoc.status).toBe('NON_VALIDE');
    expect(permitDoc.statusNote).toBe('Permis expiré en renouvellement');
    expect(permitDoc.fileSizeBytes ?? null).toBeNull();

    // Updating status separately via PATCH /documents/drivers/:driverId/status -> VALIDE requires photo, PAS_DISPONIBLE succeeds
    const rejectStatusUpgrade = await request(app)
      .patch(`/api/v1/documents/drivers/${driverId}/status`)
      .set('Authorization', `Bearer ${agentKaloumToken}`)
      .send({
        category: 'PERMIS_CONDUIRE_RECTO',
        status: 'VALIDE',
      });
    expect(rejectStatusUpgrade.statusCode).toBe(400);

    const okStatusChange = await request(app)
      .patch(`/api/v1/documents/drivers/${driverId}/status`)
      .set('Authorization', `Bearer ${agentKaloumToken}`)
      .send({
        category: 'PERMIS_CONDUIRE_RECTO',
        status: 'PAS_DISPONIBLE',
        statusNote: 'Déclaration de perte jointe',
      });
    expect(okStatusChange.statusCode).toBe(200);
    expect(okStatusChange.body.data.document.status).toBe('PAS_DISPONIBLE');

    // Create owner + vehicle with Carte Grise PAS_DISPONIBLE without photo
    const ownerRes = await request(app)
      .post('/api/v1/registration/owners')
      .set('Authorization', `Bearer ${agentKaloumToken}`)
      .send({
        firstName: 'Proprio',
        lastName: `Test${suffix}`,
        nin: `NIN-OWN-${suffix}`,
        phoneNumber: `+224625${suffix}`,
        commune: 'Kaloum',
      });
    expect(ownerRes.statusCode).toBe(201);
    const ownerId = ownerRes.body.data.id;
    createdOwnerIds.push(ownerId);

    const vehRes = await request(app)
      .post('/api/v1/registration/vehicles')
      .set('Authorization', `Bearer ${agentKaloumToken}`)
      .send({
        ownerId,
        plateNumber: `RC-${suffix}-K`,
        chassisVin: `1HGCM82633A${suffix}`,
        atrNumber: `ATR-${suffix}`,
        vehicleType: 'TAXI_COLLECTIF',
        make: 'Toyota',
        model: 'Corolla',
        commune: 'Kaloum',
        documents: [
          {
            category: 'CARTE_GRISE',
            status: 'PAS_DISPONIBLE',
            statusNote: 'En attente de délivrance préfecture',
          },
          {
            category: 'PHOTO_VEHICULE_AVANT',
            status: 'VALIDE',
            originalName: 'veh.png',
            mimeType: 'image/png',
            base64Data: TINY_PNG_B64,
          },
        ],
      });
    expect(vehRes.statusCode).toBe(201);
    const vehicleId = vehRes.body.data.id;
    createdVehicleIds.push(vehicleId);

    const cgDoc = vehRes.body.data.documents.find((d) => d.category === 'CARTE_GRISE');
    expect(cgDoc).toBeDefined();
    expect(cgDoc.status).toBe('PAS_DISPONIBLE');
    expect(cgDoc.fileSizeBytes ?? null).toBeNull();
  });

  it('2. Full L1 -> L2 (CHEF_SERVICE FORWARD_TO_L3) -> L3 (DIRECTOR APPROVE_FINAL) validation workflow + return/resubmit', async () => {
    const driverId = createdDriverIds[0];
    const reqRecord = await prisma.validationRequest.findFirst({
      where: { targetEntityId: driverId },
    });
    expect(reqRecord).toBeDefined();
    expect(reqRecord.currentStatus).toBe('SOUMIS_NIVEAU2');

    // Director cannot skip L2 directly from SOUMIS_NIVEAU2
    const dirEarly = await request(app)
      .post(`/api/v1/validation/requests/${reqRecord.id}/transition`)
      .set('Authorization', `Bearer ${directorToken}`)
      .send({ action: 'APPROVE_FINAL' });
    expect(dirEarly.statusCode).toBe(403);

    // AGENT_TERRAIN cannot perform L2 validation (hierarchy strictly preserved)
    const agentAttempt = await request(app)
      .post(`/api/v1/validation/requests/${reqRecord.id}/transition`)
      .set('Authorization', `Bearer ${agentKaloumToken}`)
      .send({ action: 'FORWARD_TO_L3' });
    expect(agentAttempt.statusCode).toBe(403);

    // Intercommunal CHEF_SERVICE (Matoto) can inspect the Kaloum dossier
    const crossChefRead = await request(app)
      .get(`/api/v1/validation/requests/${reqRecord.id}`)
      .set('Authorization', `Bearer ${chefMatotoToken}`);
    expect(crossChefRead.statusCode).toBe(200);

    // Kaloum CHEF_SERVICE returns for correction with remark
    const retRes = await request(app)
      .post(`/api/v1/validation/requests/${reqRecord.id}/transition`)
      .set('Authorization', `Bearer ${chefKaloumToken}`)
      .send({
        action: 'RETURN_FOR_CORRECTION',
        comment: 'Merci de compléter l adresse exacte du chauffeur.',
      });
    expect(retRes.statusCode).toBe(200);
    expect(retRes.body.data.status).toBe('RETOURNE_POUR_CORRECTION');

    // Agent corrects & resubmits via PATCH /drivers/:id { resubmit: true }
    const resubmitRes = await request(app)
      .patch(`/api/v1/registration/drivers/${driverId}`)
      .set('Authorization', `Bearer ${agentKaloumToken}`)
      .send({
        address: 'Almamya, Kaloum, Conakry',
        correctionReason: 'Adresse complétée suite au retour Niveau 2',
        resubmit: true,
      });
    expect(resubmitRes.statusCode).toBe(200);

    // CHEF_SERVICE Kaloum validates L2 and transmits to DIRECTOR
    const fwdRes = await request(app)
      .post(`/api/v1/validation/requests/${reqRecord.id}/transition`)
      .set('Authorization', `Bearer ${chefKaloumToken}`)
      .send({
        action: 'FORWARD_TO_L3',
        comment: 'Dossier conforme (permis PAS DISPONIBLE documenté). Transmis au Directeur.',
      });
    expect(fwdRes.statusCode).toBe(200);
    expect(fwdRes.body.data.status).toBe('EN_ATTENTE_NIVEAU3');
    expect(fwdRes.body.data.currentLevel).toBe(3);

    // DIRECTOR gives final approval -> VALIDE and activates Driver
    const finalRes = await request(app)
      .post(`/api/v1/validation/requests/${reqRecord.id}/transition`)
      .set('Authorization', `Bearer ${directorToken}`)
      .send({
        action: 'APPROVE_FINAL',
        comment: 'Approbation finale Direction Générale.',
      });
    expect(finalRes.statusCode).toBe(200);
    expect(finalRes.body.data.status).toBe('VALIDE');

    const activatedDriver = await prisma.driver.findUnique({ where: { id: driverId } });
    expect(activatedDriver.status).toBe('ACTIF');
  });

  it('3. Field missions support binary photos (inspections & mission reports), offline sync, and NEVER mutate Driver/Vehicle statuses', async () => {
    const suffix = Date.now().toString().slice(-6);
    const createMissionRes = await request(app)
      .post('/api/v1/field/assignments')
      .set('Authorization', `Bearer ${chefKaloumToken}`)
      .send({
        title: `Mission Contrôle Photos ${suffix}`,
        communeId: kaloumCommune.id,
        locationName: 'Carrefour Port',
        startDate: new Date().toISOString().slice(0, 10),
        assignedUserId: agentKaloum.id,
        assignedAgents: [
          { userId: agentKaloum.id, roleInMission: 'LEAD' },
          { userId: agentKaloum2.id, roleInMission: 'CONTRIBUTOR' },
        ],
        targetPeople: 10,
        targetVehicles: 5,
      });
    expect(createMissionRes.statusCode).toBe(201);
    const missionId = (createMissionRes.body.data || createMissionRes.body.assignment).id;
    createdMissionIds.push(missionId);

    // Offline sync push of FIELD_INSPECTION with binary photo + MISSION_REPORT SUBMIT with evidencePhotos
    const inspClientId = crypto.randomUUID();
    const repClientId = crypto.randomUUID();
    const sha = crypto.createHash('sha256').update(Buffer.from(TINY_PNG_B64, 'base64')).digest('hex');

    const syncRes = await request(app)
      .post('/api/v1/sync/push')
      .set('Authorization', `Bearer ${agentKaloumToken}`)
      .send({
        deviceId: 'test-device-field-01',
        items: [
          {
            clientGeneratedId: inspClientId,
            entityType: 'FIELD_INSPECTION',
            createdOfflineAt: new Date().toISOString(),
            payload: {
              missionId,
              targetType: 'VEHICLE',
              vehiclePlate: `RC-${suffix}-K`,
              outcome: 'INFRACTION',
              infractions: ['Défaut vignette'],
              notes: 'Photo prise par caméra hors-ligne',
              documents: [
                {
                  category: 'VIOLATION_EVIDENCE',
                  originalName: 'camera_capture.png',
                  mimeType: 'image/png',
                  base64Data: TINY_PNG_B64,
                  fileHashSha256: sha,
                },
              ],
            },
          },
          {
            clientGeneratedId: repClientId,
            entityType: 'MISSION_REPORT',
            createdOfflineAt: new Date().toISOString(),
            payload: {
              assignmentId: missionId,
              action: 'SUBMIT',
              summary: 'Rapport complet avec preuves photo synchronisées.',
              conclusions: '1 infraction constatée.',
              evidencePhotos: [
                {
                  category: 'REPORT_EVIDENCE',
                  originalName: 'gallery_evidence.png',
                  mimeType: 'image/png',
                  base64Data: TINY_PNG_B64,
                },
              ],
            },
          },
        ],
      });

    expect(syncRes.statusCode).toBe(200);
    expect(syncRes.body.data.accepted).toBe(2);

    // Verify stored InspectionDocument binary & streaming
    const inspDoc = await prisma.inspectionDocument.findFirst({
      where: { inspection: { assignmentId: missionId } },
    });
    expect(inspDoc).toBeDefined();
    expect(inspDoc.mimeType).toBe('image/png');

    const streamRes = await request(app)
      .get(`/api/v1/field/media/${inspDoc.id}`)
      .set('Authorization', `Bearer ${chefKaloumToken}`);
    expect(streamRes.statusCode).toBe(200);
    expect(streamRes.headers['content-type']).toMatch(/image\/png/);

    // Verify mission report counts violations accurately & has evidence photos
    const report = await prisma.missionReport.findFirst({
      where: { assignmentId: missionId },
      include: { documents: true },
    });
    expect(report).toBeDefined();
    expect(report.status).toBe('SUBMITTED');
    expect(report.inspectionsCount).toBe(1);
    expect(report.violationsCount).toBe(1);
    expect(report.documents.length).toBe(1);

    // Verify Driver/Vehicle administrative statuses were NEVER touched by INFRACTION inspection
    const drv = await prisma.driver.findUnique({ where: { id: createdDriverIds[0] } });
    const veh = await prisma.vehicle.findUnique({ where: { id: createdVehicleIds[0] } });
    expect(drv.status).toBe('ACTIF');
    expect(veh.status).toBe('EN_ATTENTE_VALIDATION');

    // Re-pushing identical clientGeneratedId batch must be strictly idempotent (ALREADY_SYNCED, no duplicate photo rows)
    const replayRes = await request(app)
      .post('/api/v1/sync/push')
      .set('Authorization', `Bearer ${agentKaloumToken}`)
      .send({
        deviceId: 'test-device-field-01',
        items: [
          {
            clientGeneratedId: inspClientId,
            entityType: 'FIELD_INSPECTION',
            createdOfflineAt: new Date().toISOString(),
            payload: {
              missionId,
              targetType: 'VEHICLE',
              vehiclePlate: `RC-${suffix}-K`,
              outcome: 'INFRACTION',
              infractions: ['Défaut vignette'],
              notes: 'Replay réseau',
              documents: [
                {
                  category: 'VIOLATION_EVIDENCE',
                  originalName: 'camera_capture.png',
                  mimeType: 'image/png',
                  base64Data: TINY_PNG_B64,
                  fileHashSha256: sha,
                },
              ],
            },
          },
          {
            clientGeneratedId: repClientId,
            entityType: 'MISSION_REPORT',
            createdOfflineAt: new Date().toISOString(),
            payload: {
              assignmentId: missionId,
              action: 'SUBMIT',
              summary: 'Rapport replay réseau',
            },
          },
        ],
      });
    expect(replayRes.statusCode).toBe(200);
    expect(replayRes.body.data.accepted).toBe(0);
    expect(replayRes.body.data.duplicates).toBe(2);

    const inspDocsAfterReplay = await prisma.inspectionDocument.findMany({
      where: { inspection: { assignmentId: missionId } },
    });
    expect(inspDocsAfterReplay.length).toBe(1);
  });

  it('4. Intercommunal: CHEF_SERVICE without communeId (null) can access intercommunal lists & commune filters safely', async () => {
    const nullChefToken = jwt.sign(
      { sub: chefKaloum.id, email: 'null-chef@aotuc.test', roles: ['CHEF_SERVICE'], communeId: null },
      config.JWT_ACCESS_SECRET,
      { expiresIn: '15m' }
    );

    const [valList, drvList, vehList, fldList, fldSummary, recNullList, recChefList, recAliasList] = await Promise.all([
      request(app).get('/api/v1/validation/requests').set('Authorization', `Bearer ${nullChefToken}`),
      request(app).get('/api/v1/registration/drivers').set('Authorization', `Bearer ${nullChefToken}`),
      request(app).get('/api/v1/registration/vehicles').set('Authorization', `Bearer ${nullChefToken}`),
      request(app).get('/api/v1/field/assignments').set('Authorization', `Bearer ${nullChefToken}`),
      request(app).get('/api/v1/field/dashboard-summary').set('Authorization', `Bearer ${nullChefToken}`),
      request(app).get('/api/v1/field-operations/receipts?limit=50&page=1').set('Authorization', `Bearer ${nullChefToken}`),
      request(app).get('/api/v1/field-operations/receipts?limit=50&page=1').set('Authorization', `Bearer ${chefMatotoToken}`),
      request(app).get('/api/v1/field/receipts?limit=50&page=1').set('Authorization', `Bearer ${chefKaloumToken}`),
    ]);

    expect(valList.statusCode).toBe(200);
    expect(Array.isArray(valList.body.data.items)).toBe(true);
    expect(drvList.statusCode).toBe(200);
    expect(Array.isArray(drvList.body.data.items)).toBe(true);
    expect(vehList.statusCode).toBe(200);
    expect(Array.isArray(vehList.body.data.items)).toBe(true);
    expect(fldList.statusCode).toBe(200);
    expect(Array.isArray(fldList.body.assignments)).toBe(true);
    expect(fldSummary.statusCode).toBe(200);
    expect(typeof fldSummary.body.data.totalAssignments).toBe('number');

    expect(recNullList.statusCode).toBe(200);
    expect(Array.isArray(recNullList.body.receipts)).toBe(true);
    expect(recChefList.statusCode).toBe(200);
    expect(Array.isArray(recChefList.body.receipts)).toBe(true);
    expect(recAliasList.statusCode).toBe(200);
    expect(Array.isArray(recAliasList.body.receipts)).toBe(true);

    if (createdDriverIds[0]) {
      const drvDetail = await request(app)
        .get(`/api/v1/registration/drivers/${createdDriverIds[0]}`)
        .set('Authorization', `Bearer ${nullChefToken}`);
      expect(drvDetail.statusCode).toBe(200);
    }
  });

  it('5. Web Admin KPI & Field commune filter regressions are resolved cleanly', () => {
    const dashboardSrc = fs.readFileSync(
      path.resolve(process.cwd(), '../web-admin/src/features/dashboard/DashboardOverview.tsx'),
      'utf8'
    );
    expect(dashboardSrc).toContain('valRes?.data?.summary');
    expect(dashboardSrc).toContain('drvRes?.data?.pagination?.total');
    expect(dashboardSrc).toContain('vehRes?.data?.pagination?.total');

    const fieldViewSrc = fs.readFileSync(
      path.resolve(process.cwd(), '../web-admin/src/features/field/FieldOperationsView.tsx'),
      'utf8'
    );
    expect(fieldViewSrc).toContain("useState<string>('ALL')");
    expect(fieldViewSrc).toContain('CONAKRY_COMMUNES');
  });

  it('6. Optional document numbers (NIN, permis, carte grise, ATR) succeed online & offline while 17-char chassisVin stays strictly mandatory', async () => {
    const suffix = Date.now().toString().slice(-6);
    const validVin1 = `1HGCM82633A${suffix}`;
    const validVin2 = `2HGCM82633B${suffix}`;

    // 6A. Two drivers with mandatory document categories (no NIM / no permis N° / no expiration) -> both 201 (multiple NULLs allowed)
    const baseValidPhotos = [
      {
        category: 'PHOTO_PORTRAIT',
        status: 'VALIDE',
        originalName: 'portrait.png',
        mimeType: 'image/png',
        base64Data: TINY_PNG_B64,
      },
      {
        category: 'CNI_RECTO',
        status: 'VALIDE',
        originalName: 'cni.png',
        mimeType: 'image/png',
        base64Data: TINY_PNG_B64,
      },
    ];

    const drv1Res = await request(app)
      .post('/api/v1/registration/drivers')
      .set('Authorization', `Bearer ${agentKaloumToken}`)
      .send({
        firstName: 'Alseny',
        lastName: 'SansNums',
        phoneNumber: `+224625${suffix}`,
        emergencyContactPhone: `+224664${suffix}`,
        commune: 'Kaloum',
        documents: [
          ...baseValidPhotos,
          {
            category: 'PERMIS_CONDUIRE_RECTO',
            status: 'VALIDE',
            originalName: 'permis_alseny_r.png',
            mimeType: 'image/png',
            base64Data: TINY_PNG_B64,
          },
          {
            category: 'PERMIS_CONDUIRE_VERSO',
            status: 'VALIDE',
            originalName: 'permis_alseny_v.png',
            mimeType: 'image/png',
            base64Data: TINY_PNG_B64,
          },
        ],
      });
    expect(drv1Res.statusCode).toBe(201);
    expect(drv1Res.body.data.drivingLicenseNumber).toBeNull();
    expect(drv1Res.body.data.person.nin).toBeNull();
    createdDriverIds.push(drv1Res.body.data.id);

    const drv2Res = await request(app)
      .post('/api/v1/registration/drivers')
      .set('Authorization', `Bearer ${agentKaloumToken}`)
      .send({
        firstName: 'Mamadou',
        lastName: 'SansNumsDeux',
        phoneNumber: `+224626${suffix}`,
        emergencyContactPhone: `+224665${suffix}`,
        commune: 'Kaloum',
        nin: '',
        drivingLicenseNumber: '',
        licenseExpirationDate: '',
        documents: [
          ...baseValidPhotos,
          {
            category: 'PERMIS_CONDUIRE_RECTO',
            status: 'PAS_DISPONIBLE',
          },
          {
            category: 'PERMIS_CONDUIRE_VERSO',
            status: 'PAS_DISPONIBLE',
          },
        ],
      });
    expect(drv2Res.statusCode).toBe(201);
    expect(drv2Res.body.data.drivingLicenseNumber).toBeNull();
    expect(drv2Res.body.data.person.nin).toBeNull();
    createdDriverIds.push(drv2Res.body.data.id);

    // 6B. Owner without NIN -> 201
    const ownRes = await request(app)
      .post('/api/v1/registration/owners')
      .set('Authorization', `Bearer ${agentKaloumToken}`)
      .send({
        firstName: 'Mariama',
        lastName: 'ProprioSansNin',
        phoneNumber: `+224627${suffix}`,
        commune: 'Kaloum',
      });
    expect(ownRes.statusCode).toBe(201);
    expect(ownRes.body.data.person.nin).toBeNull();
    createdOwnerIds.push(ownRes.body.data.id);

    // 6C. Vehicle with optional carte grise & ATR omitted + invalid/missing VIN -> 400; with valid 17-char VIN -> 201
    const missingVinRes = await request(app)
      .post('/api/v1/registration/vehicles')
      .set('Authorization', `Bearer ${agentKaloumToken}`)
      .send({
        ownerId: ownRes.body.data.id,
        plateNumber: `KL-${suffix}-NOVIN`,
        vehicleType: 'TAXI_COLLECTIF',
        make: 'Toyota',
        model: 'Corolla',
        documents: [
          { category: 'CARTE_GRISE', status: 'PAS_DISPONIBLE' },
          { category: 'PHOTO_VEHICULE_AVANT', status: 'VALIDE', originalName: 'av.png', mimeType: 'image/png', base64Data: TINY_PNG_B64 },
        ],
      });
    expect(missingVinRes.statusCode).toBe(400);

    const invalidVinRes = await request(app)
      .post('/api/v1/registration/vehicles')
      .set('Authorization', `Bearer ${agentKaloumToken}`)
      .send({
        ownerId: ownRes.body.data.id,
        plateNumber: `KL-${suffix}-BADVIN`,
        chassisVin: `1HGCM82633I${suffix}`, // contains forbidden 'I'
        vehicleType: 'TAXI_COLLECTIF',
        make: 'Toyota',
        model: 'Corolla',
        documents: [
          { category: 'CARTE_GRISE', status: 'NON_VALIDE' },
          { category: 'PHOTO_VEHICULE_AVANT', status: 'VALIDE', originalName: 'av.png', mimeType: 'image/png', base64Data: TINY_PNG_B64 },
        ],
      });
    expect(invalidVinRes.statusCode).toBe(400);

    const validVehRes = await request(app)
      .post('/api/v1/registration/vehicles')
      .set('Authorization', `Bearer ${agentKaloumToken}`)
      .send({
        ownerId: ownRes.body.data.id,
        plateNumber: `KL-${suffix}-OK`,
        chassisVin: validVin1,
        vehicleType: 'TAXI_COLLECTIF',
        make: 'Toyota',
        model: 'Corolla',
        documents: [
          { category: 'CARTE_GRISE', status: 'VALIDE', originalName: 'cg.png', mimeType: 'image/png', base64Data: TINY_PNG_B64 },
          { category: 'PHOTO_VEHICULE_AVANT', status: 'VALIDE', originalName: 'av.png', mimeType: 'image/png', base64Data: TINY_PNG_B64 },
        ],
      });
    expect(validVehRes.statusCode).toBe(201);
    expect(validVehRes.body.data.registrationCardNumber).toBeNull();
    expect(validVehRes.body.data.atrNumber).toBeNull();
    expect(validVehRes.body.data.chassisVin).toBe(validVin1);
    createdVehicleIds.push(validVehRes.body.data.id);

    // 6D. Offline sync/push supports empty optional numbers while still enforcing 17-char chassisVin
    const drvSyncCid = crypto.randomUUID();
    const ownSyncCid = crypto.randomUUID();
    const vehSyncCid = crypto.randomUUID();
    const vehBadVinCid = crypto.randomUUID();

    const syncOkRes = await request(app)
      .post('/api/v1/sync/push')
      .set('Authorization', `Bearer ${agentKaloumToken}`)
      .send({
        deviceId: `DEV-OPT-${suffix}`,
        items: [
          {
            clientGeneratedId: drvSyncCid,
            entityType: 'DRIVER',
            createdOfflineAt: new Date().toISOString(),
            payload: {
              firstName: 'Offline',
              lastName: 'DriverOpt',
              phoneNumber: `+224628${suffix}`,
              emergencyContactPhone: `+224666${suffix}`,
              commune: 'Kaloum',
              documents: [
                ...baseValidPhotos,
                { category: 'PERMIS_CONDUIRE_RECTO', status: 'NON_VALIDE' },
                { category: 'PERMIS_CONDUIRE_VERSO', status: 'NON_VALIDE' },
              ],
            },
          },
          {
            clientGeneratedId: ownSyncCid,
            entityType: 'OWNER',
            createdOfflineAt: new Date().toISOString(),
            payload: {
              firstName: 'Offline',
              lastName: 'OwnerOpt',
              phoneNumber: `+224629${suffix}`,
              commune: 'Kaloum',
            },
          },
          {
            clientGeneratedId: vehSyncCid,
            entityType: 'VEHICLE',
            createdOfflineAt: new Date().toISOString(),
            payload: {
              ownerId: ownRes.body.data.id,
              plateNumber: `KL-${suffix}-SY`,
              chassisVin: validVin2,
              vehicleType: 'TAXI_COLLECTIF',
              make: 'Renault',
              model: 'Logan',
              documents: [
                { category: 'CARTE_GRISE', status: 'PAS_DISPONIBLE' },
                { category: 'PHOTO_VEHICULE_AVANT', status: 'VALIDE', originalName: 'av2.png', mimeType: 'image/png', base64Data: TINY_PNG_B64 },
              ],
            },
          },
        ],
      });
    expect(syncOkRes.statusCode).toBe(200);
    expect(syncOkRes.body.data.accepted).toBe(3);
    expect(syncOkRes.body.data.failed).toBe(0);

    for (const r of syncOkRes.body.data.results) {
      if (r.clientGeneratedId === drvSyncCid && r.serverRecordId) createdDriverIds.push(r.serverRecordId);
      if (r.clientGeneratedId === ownSyncCid && r.serverRecordId) createdOwnerIds.push(r.serverRecordId);
      if (r.clientGeneratedId === vehSyncCid && r.serverRecordId) createdVehicleIds.push(r.serverRecordId);
    }

    const syncBadVinRes = await request(app)
      .post('/api/v1/sync/push')
      .set('Authorization', `Bearer ${agentKaloumToken}`)
      .send({
        deviceId: `DEV-OPT-${suffix}`,
        items: [
          {
            clientGeneratedId: vehBadVinCid,
            entityType: 'VEHICLE',
            createdOfflineAt: new Date().toISOString(),
            payload: {
              ownerId: ownRes.body.data.id,
              plateNumber: `KL-${suffix}-BD`,
              chassisVin: 'SHORT-VIN',
              vehicleType: 'TAXI_COLLECTIF',
              make: 'Renault',
              model: 'Logan',
              documents: [
                { category: 'CARTE_GRISE', status: 'PAS_DISPONIBLE' },
                { category: 'PHOTO_VEHICULE_AVANT', status: 'VALIDE', originalName: 'av3.png', mimeType: 'image/png', base64Data: TINY_PNG_B64 },
              ],
            },
          },
        ],
      });
    expect(syncBadVinRes.statusCode).toBe(200);
    expect(syncBadVinRes.body.data.failed).toBe(1);
    expect(syncBadVinRes.body.data.results[0].errorCode).toBe('INVALID_VIN_FORMAT');

    // 6E. Web Admin RegistrationDesk regression assertions
    const regDeskSrc = fs.readFileSync(
      path.resolve(process.cwd(), '../web-admin/src/features/enrolment/RegistrationDesk.tsx'),
      'utf8'
    );
    expect(regDeskSrc).toContain('N° Permis de Conduire (Optionnel)');
    expect(regDeskSrc).toContain('N° Carte Grise (Optionnel)');
    expect(regDeskSrc).toContain('N° Châssis (VIN — 17 caractères) *');
    expect(regDeskSrc).toContain('const VIN_REGEX = /^[A-HJ-NPR-Z0-9]{17}$/;');
  });
});
