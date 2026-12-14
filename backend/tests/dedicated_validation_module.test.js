import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll, jest } from '@jest/globals';
import app from '../src/app.js';
import config from '../src/config/index.js';
import prisma from '../src/utils/prisma.js';
import ValidationStateMachine from '../src/modules/validation/validation.machine.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const webAdminRoot = path.resolve(__dirname, '../../web-admin/src');

const MINIMAL_JPEG_BASE64 =
  'data:image/jpeg;base64,' +
  Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0xff, 0xd9,
  ]).toString('base64');

jest.setTimeout(60000);

describe('AOTUC Dedicated Validation Module ("Dossiers de validation") — Complete 12-Point Suite', () => {
  const uniqueTag = String(Date.now()).slice(-6);

  let matotoCommune;
  let kaloumCommune;

  let agentMatoto;
  let agentKaloumTemp;
  let chefMatoto;
  let chefKaloum;
  let director;
  let superAdmin;
  let itUser;
  let authorityUser;
  let distributeur;
  let syndicat;

  let agentMatotoToken;
  let agentKaloumToken;
  let chefMatotoToken;
  let chefKaloumToken;
  let directorToken;
  let superAdminToken;
  let itToken;
  let authorityToken;
  let distributeurToken;
  let syndicatToken;
  let syndicatCommuneToken;

  const createdTempUserIds = [];
  const createdIds = {
    driverIds: [],
    vehicleIds: [],
    ownerIds: [],
    personIds: [],
    documentIds: [],
    validationRequestIds: [],
  };

  let driverPendingL2Id;
  let driverPendingL2VrId;
  let driverPendingL2ReqNum;

  let driverSecondAgentId;
  let driverSecondAgentVrId;

  let vehicleLinkedId;
  let vehicleLinkedVrId;
  let sharedOwnerId;
  let sharedOwnerVrId;

  let driverForRejectId;
  let driverForRejectVrId;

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
    const communes = await prisma.commune.findMany({
      where: { name: { in: ['Matoto', 'Kaloum'] } },
    });
    matotoCommune = communes.find((c) => c.name === 'Matoto');
    kaloumCommune = communes.find((c) => c.name === 'Kaloum');
    expect(matotoCommune).toBeTruthy();
    expect(kaloumCommune).toBeTruthy();

    const users = await prisma.user.findMany({
      where: {
        email: {
          in: [
            'agent.matoto@aotuc.test',
            'chef.matoto@aotuc.test',
            'chef.kaloum@aotuc.test',
            'directeur@aotuc.test',
            'superadmin@aotuc.test',
            'distributeur.kaloum@aotuc.test',
            'syndicat.fntg@aotuc.test',
          ],
        },
      },
    });

    agentMatoto = users.find((u) => u.email === 'agent.matoto@aotuc.test');
    chefMatoto = users.find((u) => u.email === 'chef.matoto@aotuc.test');
    chefKaloum = users.find((u) => u.email === 'chef.kaloum@aotuc.test');
    director = users.find((u) => u.email === 'directeur@aotuc.test');
    superAdmin = users.find((u) => u.email === 'superadmin@aotuc.test');
    distributeur = users.find((u) => u.email === 'distributeur.kaloum@aotuc.test');
    syndicat = users.find((u) => u.email === 'syndicat.fntg@aotuc.test');

    expect(agentMatoto).toBeTruthy();
    expect(chefMatoto).toBeTruthy();
    expect(chefKaloum).toBeTruthy();
    expect(director).toBeTruthy();
    expect(superAdmin).toBeTruthy();
    expect(distributeur).toBeTruthy();
    expect(syndicat).toBeTruthy();

    // Ensure AUTHORITY & IT roles exist and create isolated temporary users for multi-agent / AUTHORITY / IT testing
    const createIsolatedUser = async ({ emailPrefix, phoneSuffix, roleName, communeId = null }) => {
      const role = await prisma.role.upsert({
        where: { name: roleName },
        update: {},
        create: { name: roleName, labelFr: roleName, description: roleName },
      });
      const user = await prisma.user.create({
        data: {
          email: `${emailPrefix}.${uniqueTag}@aotuc.test`,
          phoneNumber: `+22469${phoneSuffix}${uniqueTag}`,
          passwordHash: 'isolated-test-hash-not-used-for-login',
          firstName: emailPrefix,
          lastName: `Test_${uniqueTag}`,
          jobTitle: roleName,
          communeId,
          isActive: true,
        },
      });
      await prisma.userRole.create({
        data: { userId: user.id, roleId: role.id },
      });
      createdTempUserIds.push(user.id);
      return user;
    };

    agentKaloumTemp = await createIsolatedUser({
      emailPrefix: 'AgentKaloumVal',
      phoneSuffix: '1',
      roleName: 'AGENT_TERRAIN',
      communeId: kaloumCommune.id,
    });
    itUser = await createIsolatedUser({
      emailPrefix: 'ITVal',
      phoneSuffix: '2',
      roleName: 'IT',
      communeId: null,
    });
    authorityUser = await createIsolatedUser({
      emailPrefix: 'AuthorityVal',
      phoneSuffix: '3',
      roleName: 'AUTHORITY',
      communeId: null,
    });

    agentMatotoToken = signToken(agentMatoto, ['AGENT_TERRAIN']);
    agentKaloumToken = signToken(agentKaloumTemp, ['AGENT_TERRAIN']);
    chefMatotoToken = signToken(chefMatoto, ['CHEF_SERVICE']);
    chefKaloumToken = signToken(chefKaloum, ['CHEF_SERVICE']);
    directorToken = signToken(director, ['DIRECTOR']);
    superAdminToken = signToken(superAdmin, ['SUPER_ADMIN']);
    itToken = signToken(itUser, ['IT']);
    authorityToken = signToken(authorityUser, ['AUTHORITY']);
    distributeurToken = signToken(distributeur, ['DISTRIBUTEUR']);
    syndicatToken = signToken(syndicat, ['SYNDICAT']);
    syndicatCommuneToken = jwt.sign(
      {
        sub: syndicat.id,
        email: syndicat.email,
        roles: ['SYNDICAT'],
        communeId: kaloumCommune.id,
      },
      config.JWT_ACCESS_SECRET,
      { expiresIn: '30m' }
    );

    // Create 1st isolated Driver in Matoto (Agent 1)
    const drv1Res = await request(app)
      .post('/api/v1/registration/drivers')
      .set('Authorization', `Bearer ${agentMatotoToken}`)
      .send({
        firstName: 'KabaVal',
        lastName: `DriverOne_${uniqueTag}`,
        nin: `NIN-D1-${uniqueTag}`,
        phoneNumber: `+224651${uniqueTag}`,
        emergencyContactPhone: `+224652${uniqueTag}`,
        drivingLicenseNumber: `LIC-D1-${uniqueTag}`,
        licenseCategory: 'B',
        commune: 'Matoto',
        documents: [
          { category: 'PHOTO_PORTRAIT', status: 'VALIDE', originalName: 'p1.jpg', mimeType: 'image/jpeg', base64Data: MINIMAL_JPEG_BASE64 },
          { category: 'PERMIS_CONDUIRE_RECTO', status: 'VALIDE', originalName: 'pr1.jpg', mimeType: 'image/jpeg', base64Data: MINIMAL_JPEG_BASE64 },
          { category: 'PERMIS_CONDUIRE_VERSO', status: 'VALIDE', originalName: 'pv1.jpg', mimeType: 'image/jpeg', base64Data: MINIMAL_JPEG_BASE64 },
          { category: 'CNI_RECTO', status: 'VALIDE', originalName: 'c1.jpg', mimeType: 'image/jpeg', base64Data: MINIMAL_JPEG_BASE64 },
        ],
      });
    expect(drv1Res.statusCode).toBe(201);
    driverPendingL2Id = drv1Res.body.data.id;
    createdIds.driverIds.push(driverPendingL2Id);
    createdIds.personIds.push(drv1Res.body.data.personId);
    for (const d of drv1Res.body.data.documents || []) createdIds.documentIds.push(d.id);

    const vr1 = await prisma.validationRequest.findFirst({
      where: { targetEntityId: driverPendingL2Id, entityType: 'DRIVER_ENROLMENT' },
    });
    expect(vr1).toBeTruthy();
    driverPendingL2VrId = vr1.id;
    driverPendingL2ReqNum = vr1.requestNumber;
    createdIds.validationRequestIds.push(vr1.id);

    // Create Owner + Vehicle linked to Driver 1 (so Driver dossier also carries linked vehicle context)
    const ownRes = await request(app)
      .post('/api/v1/registration/owners')
      .set('Authorization', `Bearer ${agentMatotoToken}`)
      .send({
        firstName: 'ProprioVal',
        lastName: `Owner_${uniqueTag}`,
        nin: `NIN-OWN-${uniqueTag}`,
        phoneNumber: `+224653${uniqueTag}`,
        ownerType: 'INDIVIDU',
        commune: 'Matoto',
      });
    expect(ownRes.statusCode).toBe(201);
    sharedOwnerId = ownRes.body.data.id;
    createdIds.ownerIds.push(sharedOwnerId);
    createdIds.personIds.push(ownRes.body.data.personId);
    const ownVr = await prisma.validationRequest.findFirst({
      where: { targetEntityId: sharedOwnerId, entityType: 'OWNER_ENROLMENT' },
    });
    expect(ownVr).toBeTruthy();
    sharedOwnerVrId = ownVr.id;
    createdIds.validationRequestIds.push(ownVr.id);

    const vehRes = await request(app)
      .post('/api/v1/registration/vehicles')
      .set('Authorization', `Bearer ${agentMatotoToken}`)
      .send({
        ownerId: sharedOwnerId,
        driverId: driverPendingL2Id,
        plateNumber: `VAL-${uniqueTag}-A`,
        chassisVin: `1HGCM82633A${uniqueTag}`.slice(0, 17).toUpperCase().replace(/[IOQ]/g, 'X'),
        vehicleType: 'TAXI_COLLECTIF',
        make: 'Toyota',
        model: 'Corolla',
        commune: 'Matoto',
        documents: [
          { category: 'CARTE_GRISE', status: 'VALIDE', originalName: 'cg.jpg', mimeType: 'image/jpeg', base64Data: MINIMAL_JPEG_BASE64 },
          { category: 'PHOTO_VEHICULE_AVANT', status: 'VALIDE', originalName: 'vh.jpg', mimeType: 'image/jpeg', base64Data: MINIMAL_JPEG_BASE64 },
        ],
      });
    expect(vehRes.statusCode).toBe(201);
    vehicleLinkedId = vehRes.body.data.id;
    createdIds.vehicleIds.push(vehicleLinkedId);
    for (const d of vehRes.body.data.documents || []) createdIds.documentIds.push(d.id);
    const vrVeh = await prisma.validationRequest.findFirst({
      where: { targetEntityId: vehicleLinkedId, entityType: 'VEHICLE_ENROLMENT' },
    });
    expect(vrVeh).toBeTruthy();
    vehicleLinkedVrId = vrVeh.id;
    createdIds.validationRequestIds.push(vrVeh.id);

    // Create 2nd Driver in Kaloum by Agent 2 (for commune filter & submitter filter verification)
    const drv2Res = await request(app)
      .post('/api/v1/registration/drivers')
      .set('Authorization', `Bearer ${agentKaloumToken}`)
      .send({
        firstName: 'SoumahVal',
        lastName: `DriverTwo_${uniqueTag}`,
        nin: `NIN-D2-${uniqueTag}`,
        phoneNumber: `+224654${uniqueTag}`,
        emergencyContactPhone: `+224655${uniqueTag}`,
        drivingLicenseNumber: `LIC-D2-${uniqueTag}`,
        licenseCategory: 'C',
        commune: 'Kaloum',
        documents: [
          { category: 'PHOTO_PORTRAIT', status: 'VALIDE', originalName: 'p2.jpg', mimeType: 'image/jpeg', base64Data: MINIMAL_JPEG_BASE64 },
          { category: 'PERMIS_CONDUIRE_RECTO', status: 'PAS_DISPONIBLE' },
          { category: 'PERMIS_CONDUIRE_VERSO', status: 'PAS_DISPONIBLE' },
          { category: 'CNI_RECTO', status: 'PAS_DISPONIBLE' },
        ],
      });
    expect(drv2Res.statusCode).toBe(201);
    driverSecondAgentId = drv2Res.body.data.id;
    createdIds.driverIds.push(driverSecondAgentId);
    createdIds.personIds.push(drv2Res.body.data.personId);
    for (const d of drv2Res.body.data.documents || []) createdIds.documentIds.push(d.id);
    const vr2 = await prisma.validationRequest.findFirst({
      where: { targetEntityId: driverSecondAgentId, entityType: 'DRIVER_ENROLMENT' },
    });
    expect(vr2).toBeTruthy();
    driverSecondAgentVrId = vr2.id;
    createdIds.validationRequestIds.push(vr2.id);

    // Create 3rd Driver in Matoto specifically for Reject / Return Section D testing
    const drv3Res = await request(app)
      .post('/api/v1/registration/drivers')
      .set('Authorization', `Bearer ${agentMatotoToken}`)
      .send({
        firstName: 'DialloRej',
        lastName: `DriverThree_${uniqueTag}`,
        nin: `NIN-D3-${uniqueTag}`,
        phoneNumber: `+224656${uniqueTag}`,
        emergencyContactPhone: `+224657${uniqueTag}`,
        drivingLicenseNumber: `LIC-D3-${uniqueTag}`,
        licenseCategory: 'B',
        commune: 'Matoto',
        documents: [
          { category: 'PHOTO_PORTRAIT', status: 'VALIDE', originalName: 'p3.jpg', mimeType: 'image/jpeg', base64Data: MINIMAL_JPEG_BASE64 },
          { category: 'PERMIS_CONDUIRE_RECTO', status: 'PAS_DISPONIBLE' },
          { category: 'PERMIS_CONDUIRE_VERSO', status: 'PAS_DISPONIBLE' },
          { category: 'CNI_RECTO', status: 'PAS_DISPONIBLE' },
        ],
      });
    expect(drv3Res.statusCode).toBe(201);
    driverForRejectId = drv3Res.body.data.id;
    createdIds.driverIds.push(driverForRejectId);
    createdIds.personIds.push(drv3Res.body.data.personId);
    for (const d of drv3Res.body.data.documents || []) createdIds.documentIds.push(d.id);
    const vr3 = await prisma.validationRequest.findFirst({
      where: { targetEntityId: driverForRejectId, entityType: 'DRIVER_ENROLMENT' },
    });
    expect(vr3).toBeTruthy();
    driverForRejectVrId = vr3.id;
    createdIds.validationRequestIds.push(vr3.id);
  });

  afterAll(async () => {
    try {
      await prisma.auditLog.deleteMany({
        where: {
          OR: [
            {
              targetRecordId: {
                in: [
                  ...createdIds.driverIds,
                  ...createdIds.vehicleIds,
                  ...createdIds.ownerIds,
                  ...createdIds.validationRequestIds,
                ],
              },
            },
            { actorId: { in: createdTempUserIds } },
          ],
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
      await prisma.userRole.deleteMany({
        where: { userId: { in: createdTempUserIds } },
      });
      await prisma.user.deleteMany({
        where: { id: { in: createdTempUserIds } },
      });
    } finally {
      await prisma.$disconnect();
    }
  });

  it('1. Enforces dedicated validation menu visibility and API RBAC strictly across all roles', async () => {
    const sidebarTsx = fs.readFileSync(path.join(webAdminRoot, 'components/Sidebar.tsx'), 'utf8');
    const permTs = fs.readFileSync(path.join(webAdminRoot, 'utils/permissions.ts'), 'utf8');

    expect(sidebarTsx).toContain("id: 'validation'");
    expect(sidebarTsx).toContain("label: 'Dossiers de validation'");

    for (const r of ['DIRECTOR', 'SUPER_ADMIN', 'IT', 'CHEF_SERVICE', 'AGENT_TERRAIN']) {
      const m = permTs.match(new RegExp(`ROLE_ALLOWED_TABS[\\s\\S]*?${r}:\\s*\\[([\\s\\S]*?)\\]`));
      expect(m?.[1]).toContain("'validation'");
    }
    for (const r of ['AUTHORITY', 'DISTRIBUTEUR', 'SYNDICAT']) {
      const m = permTs.match(new RegExp(`ROLE_ALLOWED_TABS[\\s\\S]*?${r}:\\s*\\[([\\s\\S]*?)\\]`));
      expect(m?.[1]).not.toContain("'validation'");
    }

    const [
      chefList,
      dirList,
      agList,
      saList,
      itList,
      authList,
      distList,
      synList,
      synCommuneList,
      synDetail,
      synCommuneDetail,
      synTransition,
      chefDetail,
      dirDetail,
      agDetail,
      saDetail,
      itDetail,
    ] = await Promise.all([
      request(app).get('/api/v1/validation/requests?limit=5').set('Authorization', `Bearer ${chefMatotoToken}`),
      request(app).get('/api/v1/validation/requests?limit=5').set('Authorization', `Bearer ${directorToken}`),
      request(app).get('/api/v1/validation/requests?limit=5').set('Authorization', `Bearer ${agentMatotoToken}`),
      request(app).get('/api/v1/validation/requests?limit=5').set('Authorization', `Bearer ${superAdminToken}`),
      request(app).get('/api/v1/validation/requests?limit=5').set('Authorization', `Bearer ${itToken}`),
      request(app).get('/api/v1/validation/requests?limit=5').set('Authorization', `Bearer ${authorityToken}`),
      request(app).get('/api/v1/validation/requests?limit=5').set('Authorization', `Bearer ${distributeurToken}`),
      request(app).get('/api/v1/validation/requests?limit=5').set('Authorization', `Bearer ${syndicatToken}`),
      request(app).get('/api/v1/validation/requests?limit=5').set('Authorization', `Bearer ${syndicatCommuneToken}`),
      request(app).get(`/api/v1/validation/requests/${driverPendingL2VrId}`).set('Authorization', `Bearer ${syndicatToken}`),
      request(app).get(`/api/v1/validation/requests/${driverPendingL2VrId}`).set('Authorization', `Bearer ${syndicatCommuneToken}`),
      request(app)
        .post(`/api/v1/validation/requests/${driverPendingL2VrId}/transition`)
        .set('Authorization', `Bearer ${syndicatToken}`)
        .send({ action: 'FORWARD_TO_L3' }),
      request(app).get(`/api/v1/validation/requests/${driverPendingL2VrId}`).set('Authorization', `Bearer ${chefMatotoToken}`),
      request(app).get(`/api/v1/validation/requests/${driverPendingL2VrId}`).set('Authorization', `Bearer ${directorToken}`),
      request(app).get(`/api/v1/validation/requests/${driverPendingL2VrId}`).set('Authorization', `Bearer ${agentMatotoToken}`),
      request(app).get(`/api/v1/validation/requests/${driverPendingL2VrId}`).set('Authorization', `Bearer ${superAdminToken}`),
      request(app).get(`/api/v1/validation/requests/${driverPendingL2VrId}`).set('Authorization', `Bearer ${itToken}`),
    ]);

    expect(chefList.statusCode).toBe(200);
    expect(dirList.statusCode).toBe(200);
    expect(agList.statusCode).toBe(200);
    expect(saList.statusCode).toBe(200);
    expect(itList.statusCode).toBe(200);
    expect(chefDetail.statusCode).toBe(200);
    expect(dirDetail.statusCode).toBe(200);
    expect(agDetail.statusCode).toBe(200);
    expect(saDetail.statusCode).toBe(200);
    expect(itDetail.statusCode).toBe(200);
    expect(authList.statusCode).toBe(403);
    expect(distList.statusCode).toBe(403);
    expect(synList.statusCode).toBe(403);
    expect(synCommuneList.statusCode).toBe(403);
    expect(synDetail.statusCode).toBe(403);
    expect(synCommuneDetail.statusCode).toBe(403);
    expect(synTransition.statusCode).toBe(403);
  });

  it('2. CHEF_SERVICE sees dossiers awaiting L2, linked vehicle & driver info, and all filters work (commune, type, date, agent, search)', async () => {
    const todayIso = new Date().toISOString().slice(0, 10);
    const res = await request(app)
      .get(
        `/api/v1/validation/requests?status=SOUMIS_NIVEAU2&entityType=DRIVER_ENROLMENT&communeId=Matoto&submitterId=${agentMatoto.id}&dateFrom=${todayIso}&dateTo=${todayIso}&search=${uniqueTag}`
      )
      .set('Authorization', `Bearer ${chefMatotoToken}`);

    expect(res.statusCode).toBe(200);
    expect(Array.isArray(res.body.data.submitters)).toBe(true);
    expect(res.body.data.submitters.some((s) => s.id === agentMatoto.id)).toBe(true);

    const foundD1 = res.body.data.items.find((i) => i.id === driverPendingL2VrId);
    expect(foundD1).toBeTruthy();
    expect(foundD1.requestNumber).toBe(driverPendingL2ReqNum);
    expect(foundD1.targetEntity?.assignments?.[0]?.vehicle?.plateNumber).toBe(`VAL-${uniqueTag}-A`);
    // Kaloum dossier by agent 2 must be excluded by submitterId / communeId filter
    expect(res.body.data.items.some((i) => i.id === driverSecondAgentVrId)).toBe(false);

    // Search by vehicle plate also finds linked driver dossier
    const plateSearchRes = await request(app)
      .get(`/api/v1/validation/requests?search=VAL-${uniqueTag}-A`)
      .set('Authorization', `Bearer ${chefMatotoToken}`);
    expect(plateSearchRes.statusCode).toBe(200);
    expect(plateSearchRes.body.data.items.some((i) => i.id === driverPendingL2VrId)).toBe(true);
    expect(plateSearchRes.body.data.items.some((i) => i.id === vehicleLinkedVrId)).toBe(true);
  });

  it('4 & 5 & 6. Prevents Director skipping L2, Chef L3 final approval, Super Admin transitions, and Agent self-approval', async () => {
    const [dirSkipRes, chefL3Res, saTransitionRes, agL2Res, agSelfRes] = await Promise.all([
      request(app)
        .post(`/api/v1/validation/requests/${driverPendingL2VrId}/transition`)
        .set('Authorization', `Bearer ${directorToken}`)
        .send({ action: 'APPROVE_FINAL' }),
      request(app)
        .post(`/api/v1/validation/requests/${driverPendingL2VrId}/transition`)
        .set('Authorization', `Bearer ${chefMatotoToken}`)
        .send({ action: 'APPROVE_FINAL' }),
      request(app)
        .post(`/api/v1/validation/requests/${driverPendingL2VrId}/transition`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({ action: 'APPROVE_FINAL' }),
      request(app)
        .post(`/api/v1/validation/requests/${driverSecondAgentVrId}/transition`)
        .set('Authorization', `Bearer ${agentMatotoToken}`)
        .send({ action: 'FORWARD_TO_L3' }),
      request(app)
        .post(`/api/v1/validation/requests/${driverPendingL2VrId}/transition`)
        .set('Authorization', `Bearer ${agentMatotoToken}`)
        .send({ action: 'FORWARD_TO_L3' }),
    ]);

    expect(dirSkipRes.statusCode).toBe(403);
    expect(dirSkipRes.body.code).toBe('LEVEL_SKIPPING_FORBIDDEN');

    expect(chefL3Res.statusCode).toBe(403);
    expect(chefL3Res.body.code).toBe('FORBIDDEN_L3_FINAL_APPROVAL');

    expect(saTransitionRes.statusCode).toBe(403);
    expect(agL2Res.statusCode).toBe(403);
    expect(agSelfRes.statusCode).toBe(403);

    // Also verify state machine directly blocks a CHEF_SERVICE self-approving their own submission
    expect(() => {
      ValidationStateMachine.evaluate({
        currentStatus: 'SOUMIS_NIVEAU2',
        action: 'FORWARD_TO_L3',
        reviewerUser: { id: chefMatoto.id, roles: ['CHEF_SERVICE'], communeId: matotoCommune.id },
        submitterId: chefMatoto.id,
        comment: null,
        requestCommuneId: matotoCommune.id,
      });
    }).toThrow('Conflit d intérêt');
  });

  it('7. Enforces commune filter and strict commune boundaries for restricted non-intercommunal actors', () => {
    expect(() => {
      ValidationStateMachine.evaluate({
        currentStatus: 'SOUMIS_NIVEAU2',
        action: 'FORWARD_TO_L3',
        reviewerUser: { id: 'custom-territorial', roles: ['SYNDICAT'], communeId: kaloumCommune.id },
        submitterId: agentMatoto.id,
        comment: null,
        requestCommuneId: matotoCommune.id,
      });
    }).toThrow(/Permissions insuffisantes/);

    // Verify intercommunal Kaloum Chef CAN review Matoto dossier while non-global commune mismatch fails
    const crossResult = ValidationStateMachine.evaluate({
      currentStatus: 'SOUMIS_NIVEAU2',
      action: 'FORWARD_TO_L3',
      reviewerUser: { id: chefKaloum.id, roles: ['CHEF_SERVICE'], communeId: kaloumCommune.id },
      submitterId: agentMatoto.id,
      comment: null,
      requestCommuneId: matotoCommune.id,
    });
    expect(crossResult.newStatus).toBe('EN_ATTENTE_NIVEAU3');
  });

  it('3 & 9 & 10 & 11. CHEF_SERVICE forwards to L3, DIRECTOR sees EN_ATTENTE_NIVEAU3 & approves, history & dashboard summary stay consistent', async () => {
    const forwardRes = await request(app)
      .post(`/api/v1/validation/requests/${driverPendingL2VrId}/transition`)
      .set('Authorization', `Bearer ${chefMatotoToken}`)
      .send({ action: 'FORWARD_TO_L3', comment: 'Vérifié au Niveau 2.' });
    expect(forwardRes.statusCode).toBe(200);
    expect(forwardRes.body.data.currentStatus).toBe('EN_ATTENTE_NIVEAU3');

    // CHEF_SERVICE cannot approve finalized L3 even at EN_ATTENTE_NIVEAU3
    const chefL3Denied = await request(app)
      .post(`/api/v1/validation/requests/${driverPendingL2VrId}/transition`)
      .set('Authorization', `Bearer ${chefMatotoToken}`)
      .send({ action: 'APPROVE_FINAL' });
    expect(chefL3Denied.statusCode).toBe(403);

    // DIRECTOR sees it in Section B (EN_ATTENTE_NIVEAU3)
    const dirBRes = await request(app)
      .get(`/api/v1/validation/requests?status=EN_ATTENTE_NIVEAU3&search=${uniqueTag}`)
      .set('Authorization', `Bearer ${directorToken}`);
    expect(dirBRes.statusCode).toBe(200);
    expect(dirBRes.body.data.items.some((i) => i.id === driverPendingL2VrId)).toBe(true);
    expect(dirBRes.body.data.summary.EN_ATTENTE_NIVEAU3).toBeGreaterThanOrEqual(1);

    // DIRECTOR grants final approval (Section C VALIDE)
    const approveRes = await request(app)
      .post(`/api/v1/validation/requests/${driverPendingL2VrId}/transition`)
      .set('Authorization', `Bearer ${directorToken}`)
      .send({ action: 'APPROVE_FINAL', comment: 'Approuvé au Niveau 3.' });
    expect(approveRes.statusCode).toBe(200);
    expect(approveRes.body.data.currentStatus).toBe('VALIDE');

    // Check accessible full ValidationStep history & AuditLog
    const detailRes = await request(app)
      .get(`/api/v1/validation/requests/${driverPendingL2VrId}`)
      .set('Authorization', `Bearer ${directorToken}`);
    expect(detailRes.statusCode).toBe(200);
    expect(detailRes.body.data.history.length).toBeGreaterThanOrEqual(2);
    expect(detailRes.body.data.history.map((h) => h.action)).toEqual(
      expect.arrayContaining(['APPROVE_FINAL', 'FORWARD_TO_L3'])
    );
  });

  it('8. Rejected and correction-requested dossiers appear in Section D (REJECTED_OR_RETURNED) with remarks & history', async () => {
    const returnRes = await request(app)
      .post(`/api/v1/validation/requests/${driverSecondAgentVrId}/transition`)
      .set('Authorization', `Bearer ${chefMatotoToken}`)
      .send({ action: 'RETURN_FOR_CORRECTION', comment: 'Photo du permis demandée pour mise à jour.' });
    expect(returnRes.statusCode).toBe(200);
    expect(returnRes.body.data.currentStatus).toBe('RETOURNE_POUR_CORRECTION');

    const rejectRes = await request(app)
      .post(`/api/v1/validation/requests/${driverForRejectVrId}/transition`)
      .set('Authorization', `Bearer ${chefKaloumToken}`)
      .send({ action: 'REJECT', comment: 'Dossier non conforme aux critères administratifs.' });
    expect(rejectRes.statusCode).toBe(200);
    expect(rejectRes.body.data.currentStatus).toBe('REJETE');

    const sectionDRes = await request(app)
      .get(`/api/v1/validation/requests?status=REJECTED_OR_RETURNED&search=${uniqueTag}`)
      .set('Authorization', `Bearer ${chefMatotoToken}`);
    expect(sectionDRes.statusCode).toBe(200);
    const ids = sectionDRes.body.data.items.map((i) => i.id);
    expect(ids).toContain(driverSecondAgentVrId);
    expect(ids).toContain(driverForRejectVrId);
    expect(ids).not.toContain(driverPendingL2VrId);
    expect(sectionDRes.body.data.summary.REJECTED_OR_RETURNED).toBeGreaterThanOrEqual(2);
    expect(sectionDRes.body.data.summary.RETOURNE_POUR_CORRECTION).toBeGreaterThanOrEqual(1);
    expect(sectionDRes.body.data.summary.REJETE).toBeGreaterThanOrEqual(1);

    const retItem = sectionDRes.body.data.items.find((i) => i.id === driverSecondAgentVrId);
    expect(retItem.latestComment).toContain('Photo du permis');
  });

  it('12. Prevents creating duplicate ValidationRequests for an already open entity', async () => {
    const dupRes = await request(app)
      .post('/api/v1/validation/requests')
      .set('Authorization', `Bearer ${agentMatotoToken}`)
      .send({
        entityType: 'VEHICLE_ENROLMENT',
        targetEntityId: vehicleLinkedId,
        communeId: matotoCommune.id,
      });

    expect(dupRes.statusCode).toBe(409);
    expect(dupRes.body.code).toBe('PENDING_REQUEST_EXISTS');

    const countVRs = await prisma.validationRequest.count({
      where: { entityType: 'VEHICLE_ENROLMENT', targetEntityId: vehicleLinkedId },
    });
    expect(countVRs).toBe(1);

    // Also verify complete VEHICLE_ENROLMENT transition (CHEF_SERVICE L2 -> DIRECTOR L3) updates Vehicle.status to ACTIF cleanly
    const vehL2 = await request(app)
      .post(`/api/v1/validation/requests/${vehicleLinkedVrId}/transition`)
      .set('Authorization', `Bearer ${chefMatotoToken}`)
      .send({ action: 'FORWARD_TO_L3', comment: 'Véhicule conforme au Niveau 2.' });
    expect(vehL2.statusCode).toBe(200);
    expect(vehL2.body.data.currentStatus).toBe('EN_ATTENTE_NIVEAU3');

    const vehL3 = await request(app)
      .post(`/api/v1/validation/requests/${vehicleLinkedVrId}/transition`)
      .set('Authorization', `Bearer ${directorToken}`)
      .send({ action: 'APPROVE_FINAL', comment: 'Véhicule approuvé au Niveau 3.' });
    expect(vehL3.statusCode).toBe(200);
    expect(vehL3.body.data.currentStatus).toBe('VALIDE');
    expect(vehL3.body.data.targetEntity?.status).toBe('ACTIF');
    expect(vehL3.body.data.targetEntity?.aotucLicenseNumber).toMatch(/^AOTUC-LIC-\d{4}-\d{6}$/);
  });

  it('13. Validates OWNER_ENROLMENT filtering and full L2 -> L3 transition workflow', async () => {
    const ownerListRes = await request(app)
      .get(`/api/v1/validation/requests?entityType=OWNER_ENROLMENT&search=${uniqueTag}`)
      .set('Authorization', `Bearer ${chefMatotoToken}`);
    expect(ownerListRes.statusCode).toBe(200);
    expect(ownerListRes.body.data.items.some((i) => i.id === sharedOwnerVrId)).toBe(true);

    const ownL2 = await request(app)
      .post(`/api/v1/validation/requests/${sharedOwnerVrId}/transition`)
      .set('Authorization', `Bearer ${chefMatotoToken}`)
      .send({ action: 'FORWARD_TO_L3', comment: 'Propriétaire vérifié au Niveau 2.' });
    expect(ownL2.statusCode).toBe(200);
    expect(ownL2.body.data.currentStatus).toBe('EN_ATTENTE_NIVEAU3');

    const ownL3 = await request(app)
      .post(`/api/v1/validation/requests/${sharedOwnerVrId}/transition`)
      .set('Authorization', `Bearer ${directorToken}`)
      .send({ action: 'APPROVE_FINAL', comment: 'Propriétaire approuvé définitivement.' });
    expect(ownL3.statusCode).toBe(200);
    expect(ownL3.body.data.currentStatus).toBe('VALIDE');
    expect(ownL3.body.data.history.map((h) => h.action)).toEqual(
      expect.arrayContaining(['APPROVE_FINAL', 'FORWARD_TO_L3'])
    );
  });

  it('14. Enforces >= 5-char comments on REJECT / RETURN and completes resubmission -> L2 -> L3 flow', async () => {
    // Resubmit returned dossier from Test 8 as the field agent
    const resubmitRes = await request(app)
      .post(`/api/v1/validation/requests/${driverSecondAgentVrId}/transition`)
      .set('Authorization', `Bearer ${agentKaloumToken}`)
      .send({ action: 'SUBMIT', comment: 'Pièces rectifiées.' });
    expect(resubmitRes.statusCode).toBe(200);
    expect(resubmitRes.body.data.currentStatus).toBe('SOUMIS_NIVEAU2');

    // Short / blank comments (< 5 trimmed chars) MUST be rejected with 400 MANDATORY_COMMENT_REQUIRED
    const [shortRet, shortRej, blankRej] = await Promise.all([
      request(app)
        .post(`/api/v1/validation/requests/${driverSecondAgentVrId}/transition`)
        .set('Authorization', `Bearer ${chefKaloumToken}`)
        .send({ action: 'RETURN_FOR_CORRECTION', comment: 'abcd' }),
      request(app)
        .post(`/api/v1/validation/requests/${driverSecondAgentVrId}/transition`)
        .set('Authorization', `Bearer ${chefKaloumToken}`)
        .send({ action: 'REJECT', comment: 'abc' }),
      request(app)
        .post(`/api/v1/validation/requests/${driverSecondAgentVrId}/transition`)
        .set('Authorization', `Bearer ${chefKaloumToken}`)
        .send({ action: 'REJECT', comment: '    ' }),
    ]);

    expect(shortRet.statusCode).toBe(400);
    expect(shortRet.body.code).toBe('MANDATORY_COMMENT_REQUIRED');
    expect(shortRej.statusCode).toBe(400);
    expect(shortRej.body.code).toBe('MANDATORY_COMMENT_REQUIRED');
    expect(blankRej.statusCode).toBe(400);
    expect(blankRej.body.code).toBe('MANDATORY_COMMENT_REQUIRED');

    // Proceed through normal L2 and L3 validation after resubmission
    const l2Res = await request(app)
      .post(`/api/v1/validation/requests/${driverSecondAgentVrId}/transition`)
      .set('Authorization', `Bearer ${chefKaloumToken}`)
      .send({ action: 'FORWARD_TO_L3', comment: 'Corrections validées au Niveau 2.' });
    expect(l2Res.statusCode).toBe(200);
    expect(l2Res.body.data.currentStatus).toBe('EN_ATTENTE_NIVEAU3');

    // Also verify L3 REJECT/RETURN enforce >= 5-char comment
    const l3ShortRej = await request(app)
      .post(`/api/v1/validation/requests/${driverSecondAgentVrId}/transition`)
      .set('Authorization', `Bearer ${directorToken}`)
      .send({ action: 'REJECT', comment: 'non!' });
    expect(l3ShortRej.statusCode).toBe(400);
    expect(l3ShortRej.body.code).toBe('MANDATORY_COMMENT_REQUIRED');

    const l3Res = await request(app)
      .post(`/api/v1/validation/requests/${driverSecondAgentVrId}/transition`)
      .set('Authorization', `Bearer ${directorToken}`)
      .send({ action: 'APPROVE_FINAL', comment: 'Dossier resoumis validé au Niveau 3.' });
    expect(l3Res.statusCode).toBe(200);
    expect(l3Res.body.data.currentStatus).toBe('VALIDE');
    expect(l3Res.body.data.targetEntity?.status).toBe('ACTIF');
    expect(l3Res.body.data.history.map((h) => h.action)).toEqual(
      expect.arrayContaining(['APPROVE_FINAL', 'FORWARD_TO_L3', 'SUBMIT', 'RETURN_FOR_CORRECTION'])
    );
  });

  it('15. Enforces HTTP self-approval prevention for both CHEF_SERVICE and DIRECTOR', async () => {
    // 1. CHEF_SERVICE creates a driver dossier (submitterId === chefMatoto.id)
    const chefDrvRes = await request(app)
      .post('/api/v1/registration/drivers')
      .set('Authorization', `Bearer ${chefMatotoToken}`)
      .send({
        firstName: 'ChefSelf',
        lastName: `Test_${uniqueTag}`,
        nin: `NIN-CS-${uniqueTag}`,
        phoneNumber: `+224661${uniqueTag}`,
        drivingLicenseNumber: `LIC-CS-${uniqueTag}`,
        licenseCategory: 'B',
        commune: 'Matoto',
        documents: [
          { category: 'PHOTO_PORTRAIT', status: 'VALIDE', originalName: 'cs.jpg', mimeType: 'image/jpeg', base64Data: MINIMAL_JPEG_BASE64 },
          { category: 'PERMIS_CONDUIRE_RECTO', status: 'PAS_DISPONIBLE' },
          { category: 'PERMIS_CONDUIRE_VERSO', status: 'PAS_DISPONIBLE' },
          { category: 'CNI_RECTO', status: 'PAS_DISPONIBLE' },
        ],
      });
    expect(chefDrvRes.statusCode).toBe(201);
    createdIds.driverIds.push(chefDrvRes.body.data.id);
    createdIds.personIds.push(chefDrvRes.body.data.personId);
    for (const d of chefDrvRes.body.data.documents || []) createdIds.documentIds.push(d.id);

    const chefVr = await prisma.validationRequest.findFirst({
      where: { targetEntityId: chefDrvRes.body.data.id, entityType: 'DRIVER_ENROLMENT' },
    });
    expect(chefVr).toBeTruthy();
    createdIds.validationRequestIds.push(chefVr.id);

    const [chefSelfFwd, chefSelfRet, chefSelfRej] = await Promise.all([
      request(app)
        .post(`/api/v1/validation/requests/${chefVr.id}/transition`)
        .set('Authorization', `Bearer ${chefMatotoToken}`)
        .send({ action: 'FORWARD_TO_L3' }),
      request(app)
        .post(`/api/v1/validation/requests/${chefVr.id}/transition`)
        .set('Authorization', `Bearer ${chefMatotoToken}`)
        .send({ action: 'RETURN_FOR_CORRECTION', comment: 'Auto-renvoi interdit.' }),
      request(app)
        .post(`/api/v1/validation/requests/${chefVr.id}/transition`)
        .set('Authorization', `Bearer ${chefMatotoToken}`)
        .send({ action: 'REJECT', comment: 'Auto-rejet interdit.' }),
    ]);
    expect(chefSelfFwd.statusCode).toBe(403);
    expect(chefSelfFwd.body.code).toBe('SELF_APPROVAL_FORBIDDEN');
    expect(chefSelfRet.statusCode).toBe(403);
    expect(chefSelfRet.body.code).toBe('SELF_APPROVAL_FORBIDDEN');
    expect(chefSelfRej.statusCode).toBe(403);
    expect(chefSelfRej.body.code).toBe('SELF_APPROVAL_FORBIDDEN');

    // Another CHEF_SERVICE (Kaloum) can legitimately forward it to L3
    const otherChefFwd = await request(app)
      .post(`/api/v1/validation/requests/${chefVr.id}/transition`)
      .set('Authorization', `Bearer ${chefKaloumToken}`)
      .send({ action: 'FORWARD_TO_L3', comment: 'Examen indépendant L2.' });
    expect(otherChefFwd.statusCode).toBe(200);

    // 2. DIRECTOR creates a driver dossier (submitterId === director.id)
    const dirDrvRes = await request(app)
      .post('/api/v1/registration/drivers')
      .set('Authorization', `Bearer ${directorToken}`)
      .send({
        firstName: 'DirSelf',
        lastName: `Test_${uniqueTag}`,
        nin: `NIN-DS-${uniqueTag}`,
        phoneNumber: `+224662${uniqueTag}`,
        drivingLicenseNumber: `LIC-DS-${uniqueTag}`,
        licenseCategory: 'B',
        commune: 'Matoto',
        documents: [
          { category: 'PHOTO_PORTRAIT', status: 'VALIDE', originalName: 'ds.jpg', mimeType: 'image/jpeg', base64Data: MINIMAL_JPEG_BASE64 },
          { category: 'PERMIS_CONDUIRE_RECTO', status: 'PAS_DISPONIBLE' },
          { category: 'PERMIS_CONDUIRE_VERSO', status: 'PAS_DISPONIBLE' },
          { category: 'CNI_RECTO', status: 'PAS_DISPONIBLE' },
        ],
      });
    expect(dirDrvRes.statusCode).toBe(201);
    createdIds.driverIds.push(dirDrvRes.body.data.id);
    createdIds.personIds.push(dirDrvRes.body.data.personId);
    for (const d of dirDrvRes.body.data.documents || []) createdIds.documentIds.push(d.id);

    const dirVr = await prisma.validationRequest.findFirst({
      where: { targetEntityId: dirDrvRes.body.data.id, entityType: 'DRIVER_ENROLMENT' },
    });
    expect(dirVr).toBeTruthy();
    createdIds.validationRequestIds.push(dirVr.id);

    const l2Forward = await request(app)
      .post(`/api/v1/validation/requests/${dirVr.id}/transition`)
      .set('Authorization', `Bearer ${chefMatotoToken}`)
      .send({ action: 'FORWARD_TO_L3', comment: 'Transmission L3 standard.' });
    expect(l2Forward.statusCode).toBe(200);
    expect(l2Forward.body.data.currentStatus).toBe('EN_ATTENTE_NIVEAU3');

    const [dirSelfApprove, dirSelfRet, dirSelfRej] = await Promise.all([
      request(app)
        .post(`/api/v1/validation/requests/${dirVr.id}/transition`)
        .set('Authorization', `Bearer ${directorToken}`)
        .send({ action: 'APPROVE_FINAL' }),
      request(app)
        .post(`/api/v1/validation/requests/${dirVr.id}/transition`)
        .set('Authorization', `Bearer ${directorToken}`)
        .send({ action: 'RETURN_FOR_CORRECTION', comment: 'Auto-renvoi directeur interdit.' }),
      request(app)
        .post(`/api/v1/validation/requests/${dirVr.id}/transition`)
        .set('Authorization', `Bearer ${directorToken}`)
        .send({ action: 'REJECT', comment: 'Auto-rejet directeur interdit.' }),
    ]);
    expect(dirSelfApprove.statusCode).toBe(403);
    expect(dirSelfApprove.body.code).toBe('SELF_APPROVAL_FORBIDDEN');
    expect(dirSelfRet.statusCode).toBe(403);
    expect(dirSelfRet.body.code).toBe('SELF_APPROVAL_FORBIDDEN');
    expect(dirSelfRej.statusCode).toBe(403);
    expect(dirSelfRej.body.code).toBe('SELF_APPROVAL_FORBIDDEN');

    // IT can perform L3 decision cleanly under its own identity
    const itApproveRes = await request(app)
      .post(`/api/v1/validation/requests/${dirVr.id}/transition`)
      .set('Authorization', `Bearer ${itToken}`)
      .send({ action: 'APPROVE_FINAL', comment: 'Validation finale IT indépendante.' });
    expect(itApproveRes.statusCode).toBe(200);
    expect(itApproveRes.body.data.currentStatus).toBe('VALIDE');
  });

  it('16. Excludes archived owners from active VEHICLE_ENROLMENT results and linked driver assignments', async () => {
    const drvRes = await request(app)
      .post('/api/v1/registration/drivers')
      .set('Authorization', `Bearer ${agentMatotoToken}`)
      .send({
        firstName: 'ArchLink',
        lastName: `Drv_${uniqueTag}`,
        nin: `NIN-AL-${uniqueTag}`,
        phoneNumber: `+224663${uniqueTag}`,
        licenseCategory: 'B',
        commune: 'Matoto',
        documents: [
          { category: 'PHOTO_PORTRAIT', status: 'VALIDE', originalName: 'al.jpg', mimeType: 'image/jpeg', base64Data: MINIMAL_JPEG_BASE64 },
          { category: 'PERMIS_CONDUIRE_RECTO', status: 'PAS_DISPONIBLE' },
          { category: 'PERMIS_CONDUIRE_VERSO', status: 'PAS_DISPONIBLE' },
          { category: 'CNI_RECTO', status: 'PAS_DISPONIBLE' },
        ],
      });
    expect(drvRes.statusCode).toBe(201);
    const archDriverId = drvRes.body.data.id;
    createdIds.driverIds.push(archDriverId);
    createdIds.personIds.push(drvRes.body.data.personId);
    for (const d of drvRes.body.data.documents || []) createdIds.documentIds.push(d.id);
    const archDrvVr = await prisma.validationRequest.findFirst({
      where: { targetEntityId: archDriverId, entityType: 'DRIVER_ENROLMENT' },
    });
    if (archDrvVr) createdIds.validationRequestIds.push(archDrvVr.id);

    const ownRes = await request(app)
      .post('/api/v1/registration/owners')
      .set('Authorization', `Bearer ${agentMatotoToken}`)
      .send({
        firstName: 'ArchOwner',
        lastName: `Own_${uniqueTag}`,
        nin: `NIN-AO-${uniqueTag}`,
        phoneNumber: `+224664${uniqueTag}`,
        ownerType: 'INDIVIDU',
        commune: 'Matoto',
      });
    expect(ownRes.statusCode).toBe(201);
    const archOwnerId = ownRes.body.data.id;
    createdIds.ownerIds.push(archOwnerId);
    createdIds.personIds.push(ownRes.body.data.personId);
    const archOwnVr = await prisma.validationRequest.findFirst({
      where: { targetEntityId: archOwnerId, entityType: 'OWNER_ENROLMENT' },
    });
    if (archOwnVr) createdIds.validationRequestIds.push(archOwnVr.id);

    const vehRes = await request(app)
      .post('/api/v1/registration/vehicles')
      .set('Authorization', `Bearer ${agentMatotoToken}`)
      .send({
        ownerId: archOwnerId,
        driverId: archDriverId,
        plateNumber: `ARCH-${uniqueTag}`,
        chassisVin: `1HGCM82633B${uniqueTag}`.slice(0, 17).toUpperCase().replace(/[IOQ]/g, 'X'),
        vehicleType: 'TAXI_COLLECTIF',
        make: 'Peugeot',
        model: '206',
        commune: 'Matoto',
        documents: [
          { category: 'CARTE_GRISE', status: 'PAS_DISPONIBLE' },
          { category: 'PHOTO_VEHICULE_AVANT', status: 'PAS_DISPONIBLE' },
        ],
      });
    expect(vehRes.statusCode).toBe(201);
    const archVehId = vehRes.body.data.id;
    createdIds.vehicleIds.push(archVehId);
    for (const d of vehRes.body.data.documents || []) createdIds.documentIds.push(d.id);
    const archVehVr = await prisma.validationRequest.findFirst({
      where: { targetEntityId: archVehId, entityType: 'VEHICLE_ENROLMENT' },
    });
    expect(archVehVr).toBeTruthy();
    createdIds.validationRequestIds.push(archVehVr.id);

    // Archive ONLY the owner record inside isolated test DB
    await prisma.owner.update({
      where: { id: archOwnerId },
      data: { isArchived: true, archivedAt: new Date() },
    });

    const listAfterArchive = await request(app)
      .get(`/api/v1/validation/requests?search=${uniqueTag}&limit=50`)
      .set('Authorization', `Bearer ${chefMatotoToken}`);
    expect(listAfterArchive.statusCode).toBe(200);
    expect(listAfterArchive.body.data.items.some((i) => i.id === archVehVr.id)).toBe(false);
    const activeDrvItem = listAfterArchive.body.data.items.find((i) => i.id === archDrvVr.id);
    expect(activeDrvItem).toBeTruthy();
    expect(activeDrvItem.targetEntity?.assignments || []).toHaveLength(0);
  });
});
