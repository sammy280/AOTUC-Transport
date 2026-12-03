import crypto from 'crypto';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { jest } from '@jest/globals';
import app from '../src/app.js';
import jwt from 'jsonwebtoken';
import config from '../src/config/index.js';
import prisma from '../src/utils/prisma.js';
import {
  AOTUC_CHAUFFEUR_CATEGORIES,
  AOTUC_TRANSPORT_SECTORS,
  resolveDriverTransportSector,
} from '../src/config/sectorColors.js';
import {
  allocateVehicleAotucLicenseNumber,
  ensureVehicleAotucLicenseNumber,
} from '../src/services/aotucLicenceGenerator.js';
import PdfBadgeService from '../src/services/pdfBadgeService.js';
import { CONAKRY_TRANSPORT_LINES, CONAKRY_PENINSULA_COASTLINE } from '../src/config/conakryMapData.js';

const __dirname_test = path.dirname(fileURLToPath(import.meta.url));

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SAMPLE_PORTRAIT_PNG_BUFFER = fs.readFileSync(
  path.resolve(__dirname, '../assets/aotuc-logo.png')
);
const SAMPLE_JPEG_B64 = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46,
  0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48,
  0x00, 0x48, 0x00, 0x00, 0xff, 0xd9,
]).toString('base64');

describe('AOTUC Management Requirements — 5 Chauffeur Categories, VIN, Auto-Licence, Union/ATR on Badge & PDFs', () => {
  jest.setTimeout(120000);

  const suffix = Date.now().toString().slice(-6);
  let agentUser;
  let chefUser;
  let directorUser;
  let matotoCommune;
  let testUnion;
  let agentToken;
  let chefToken;
  let directorToken;

  const cleanup = {
    driverIds: [],
    ownerIds: [],
    vehicleIds: [],
    personIds: [],
    badgeIds: [],
    unionId: null,
  };

  beforeAll(async () => {
    matotoCommune = await prisma.commune.findFirst({ where: { code: 'MTT' } });
    agentUser =
      (await prisma.user.findFirst({
        where: { roles: { some: { role: { name: 'AGENT_TERRAIN' } } } },
      })) || (await prisma.user.findFirst());
    chefUser =
      (await prisma.user.findFirst({
        where: { roles: { some: { role: { name: 'CHEF_SERVICE' } } } },
      })) || agentUser;
    directorUser =
      (await prisma.user.findFirst({
        where: { roles: { some: { role: { name: 'DIRECTOR' } } } },
      })) || agentUser;

    agentToken = jwt.sign(
      { sub: agentUser.id, roles: ['AGENT_TERRAIN'], communeId: matotoCommune?.id || null },
      config.JWT_ACCESS_SECRET,
      { expiresIn: '1h' }
    );
    chefToken = jwt.sign(
      { sub: chefUser.id, roles: ['CHEF_SERVICE'], communeId: matotoCommune?.id || null },
      config.JWT_ACCESS_SECRET,
      { expiresIn: '1h' }
    );
    directorToken = jwt.sign(
      { sub: directorUser.id, roles: ['DIRECTOR'], communeId: null },
      config.JWT_ACCESS_SECRET,
      { expiresIn: '1h' }
    );

    testUnion = await prisma.transportUnion.create({
      data: {
        code: `SYN-TST-${suffix}`,
        name: `Syndicat National Unifié ${suffix}`,
        registrationNumber: `REG-SYN-${suffix}`,
      },
    });
    cleanup.unionId = testUnion.id;
  });

  afterAll(async () => {
    try {
      for (const id of cleanup.vehicleIds) {
        await prisma.vehicleAssignment.deleteMany({ where: { vehicleId: id } });
        await prisma.validationRequest.deleteMany({ where: { targetEntityId: id } });
        await prisma.document.deleteMany({ where: { vehicleId: id } });
        await prisma.vehicle.deleteMany({ where: { id } });
      }
      for (const id of cleanup.driverIds) {
        await prisma.driverBadge.deleteMany({ where: { driverId: id } });
        await prisma.validationRequest.deleteMany({ where: { targetEntityId: id } });
        await prisma.driver.deleteMany({ where: { id } });
      }
      for (const id of cleanup.ownerIds) {
        await prisma.owner.deleteMany({ where: { id } });
      }
      for (const id of cleanup.personIds) {
        await prisma.document.deleteMany({ where: { personId: id } });
        await prisma.person.deleteMany({ where: { id } });
      }
      if (cleanup.unionId) {
        await prisma.transportUnion.deleteMany({ where: { id: cleanup.unionId } });
      }
    } catch (_) {}
    await prisma.$disconnect();
  });

  it('1. Defines the 5 official chauffeur categories cleanly and preserves legacy sectors', () => {
    const titles = AOTUC_CHAUFFEUR_CATEGORIES.map((c) => c.badgeTitle);
    expect(titles).toEqual([
      'MOTO TAXI',
      'CHAUFFEUR TAXI',
      'CHAUFFEUR BUS',
      'CHAUFFEUR MINI BUS',
      'CHAUFFEUR CAMION',
    ]);

    expect(AOTUC_TRANSPORT_SECTORS.TRANSPORT_INTERURBAIN.colorHex).toBe('#7046A0');
    expect(AOTUC_TRANSPORT_SECTORS.TRANSPORT_SPECIALISE.colorHex).toBe('#B73535');

    expect(resolveDriverTransportSector({ transportSector: 'CHAUFFEUR CAMION' }).code).toBe(
      'CHAUFFEUR_CAMION'
    );
    expect(resolveDriverTransportSector({ transportSector: 'TRANSPORT_SPECIALISE' }).code).toBe(
      'TRANSPORT_SPECIALISE'
    );
  });

  it('2. Blocks new driver enrolment if any of the 4 mandatory documents are missing', async () => {
    const res = await request(app)
      .post('/api/v1/registration/drivers')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        firstName: 'Mamadou',
        lastName: `Incomplete_${suffix}`,
        nin: `NIN-INC-${suffix}`,
        phoneNumber: `+224627${suffix}`,
        emergencyContactPhone: `+224628${suffix}`,
        drivingLicenseNumber: `PC-INC-${suffix}`,
        licenseCategory: 'C',
        transportSector: 'CHAUFFEUR_CAMION',
        licenseExpirationDate: '2030-12-31',
        communeId: matotoCommune.id,
        documents: [
          {
            category: 'PHOTO_PORTRAIT',
            originalName: 'p.jpg',
            mimeType: 'image/jpeg',
            base64Data: SAMPLE_JPEG_B64,
          },
          // Missing PERMIS_CONDUIRE_RECTO, PERMIS_CONDUIRE_VERSO, CNI_RECTO
        ],
      });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('MISSING_REQUIRED_DOCUMENTS');
  });

  it('3. Allocates unique monotonic AOTUC licence numbers concurrently and never overwrites existing ones', async () => {
    const generated = await Promise.all([
      allocateVehicleAotucLicenseNumber(prisma),
      allocateVehicleAotucLicenseNumber(prisma),
      allocateVehicleAotucLicenseNumber(prisma),
      allocateVehicleAotucLicenseNumber(prisma),
      allocateVehicleAotucLicenseNumber(prisma),
    ]);

    const unique = new Set(generated);
    expect(unique.size).toBe(5);
    for (const val of generated) {
      expect(val).toMatch(/^AOTUC-LIC-\d{4}-\d{6}$/);
    }

    // Create owner & vehicle with existing manual/legacy aotucLicenseNumber directly in DB
    const p = await prisma.person.create({
      data: {
        firstName: 'Proprio',
        lastName: `Preserved_${suffix}`,
        nin: `NIN-PRS-${suffix}`,
        phoneNumber: `+224621${suffix}`,
        communeId: matotoCommune.id,
      },
    });
    cleanup.personIds.push(p.id);
    const owner = await prisma.owner.create({ data: { personId: p.id } });
    cleanup.ownerIds.push(owner.id);

    const legacyVeh = await prisma.vehicle.create({
      data: {
        ownerId: owner.id,
        plateNumber: `RC-LG${suffix.slice(-4)}`,
        registrationCardNumber: `CG-LG${suffix}`,
        chassisVin: `LEGACYVIN-${suffix}`,
        atrNumber: `ATR-LG-${suffix}`,
        aotucLicenseNumber: `AOTUC-LIC-LEGACY-${suffix}`,
        vehicleType: 'CAMION',
        make: 'Renault',
        model: 'Kerax',
        status: 'ACTIF',
      },
    });
    cleanup.vehicleIds.push(legacyVeh.id);

    const check = await ensureVehicleAotucLicenseNumber(prisma, legacyVeh.id);
    expect(check.generated).toBe(false);
    expect(check.aotucLicenseNumber).toBe(`AOTUC-LIC-LEGACY-${suffix}`);
  });

  it('4. Surfaces Union, Commune, ATR & Auto-Generated AOTUC Licence on Badge API and Public QR Verification', async () => {
    const drvRes = await request(app)
      .post('/api/v1/registration/drivers')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        firstName: 'Alpha',
        lastName: `Camion_${suffix}`,
        nin: `NIN-CAM-${suffix}`,
        phoneNumber: `+224623${suffix}`,
        emergencyContactPhone: `+224624${suffix}`,
        drivingLicenseNumber: `PC-CAM-${suffix}`,
        licenseCategory: 'E',
        transportSector: 'CHAUFFEUR_CAMION',
        licenseExpirationDate: '2030-12-31',
        communeId: matotoCommune.id,
        unionId: testUnion.id,
        documents: [
          {
            category: 'PHOTO_PORTRAIT',
            originalName: 'portrait.jpg',
            mimeType: 'image/jpeg',
            base64Data: SAMPLE_JPEG_B64,
          },
          {
            category: 'PERMIS_CONDUIRE_RECTO',
            originalName: 'recto.jpg',
            mimeType: 'image/jpeg',
            base64Data: SAMPLE_JPEG_B64,
          },
          {
            category: 'PERMIS_CONDUIRE_VERSO',
            originalName: 'verso.jpg',
            mimeType: 'image/jpeg',
            base64Data: SAMPLE_JPEG_B64,
          },
          {
            category: 'CNI_RECTO',
            originalName: 'cni.jpg',
            mimeType: 'image/jpeg',
            base64Data: SAMPLE_JPEG_B64,
          },
        ],
      });

    expect(drvRes.status).toBe(201);
    const driverId = drvRes.body.data.id;
    cleanup.driverIds.push(driverId);
    cleanup.personIds.push(drvRes.body.data.personId);

    // Owner + Vehicle linked to driver
    const vehOwnerId = cleanup.ownerIds[0];
    const vehRes = await request(app)
      .post('/api/v1/registration/vehicles')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        ownerId: vehOwnerId,
        driverId,
        plateNumber: `RC-CM${suffix.slice(-4)}`,
        registrationCardNumber: `CG-CM${suffix}`,
        chassisVin: `5HGCM82633F${suffix}`,
        atrNumber: `ATR-CAM-${suffix}`,
        vehicleType: 'CAMION',
        make: 'MAN',
        model: 'TGS',
        documents: [
          {
            category: 'CARTE_GRISE',
            originalName: 'cg.jpg',
            mimeType: 'image/jpeg',
            base64Data: SAMPLE_JPEG_B64,
          },
          {
            category: 'PHOTO_VEHICULE_AVANT',
            originalName: 'veh.jpg',
            mimeType: 'image/jpeg',
            base64Data: SAMPLE_JPEG_B64,
          },
        ],
      });
    expect(vehRes.status).toBe(201);
    const vehicleId = vehRes.body.data.id;
    cleanup.vehicleIds.push(vehicleId);

    // Forward L2 as Chef des Agents then Approve L3 as Director
    const [drvVal, vehVal] = await Promise.all([
      prisma.validationRequest.findFirst({ where: { entityType: 'DRIVER_ENROLMENT', targetEntityId: driverId } }),
      prisma.validationRequest.findFirst({ where: { entityType: 'VEHICLE_ENROLMENT', targetEntityId: vehicleId } }),
    ]);

    const drvFwdRes = await request(app)
      .post(`/api/v1/validation/requests/${drvVal.id}/transition`)
      .set('Authorization', `Bearer ${chefToken}`)
      .send({ action: 'FORWARD_TO_L3', comment: 'Dossier transmis L3.' });
    expect(drvFwdRes.status).toBe(200);

    const drvAppRes = await request(app)
      .post(`/api/v1/validation/requests/${drvVal.id}/transition`)
      .set('Authorization', `Bearer ${directorToken}`)
      .send({ action: 'APPROVE_FINAL', comment: 'Dossier approuvé.' });
    expect(drvAppRes.status).toBe(200);

    const vehFwdRes = await request(app)
      .post(`/api/v1/validation/requests/${vehVal.id}/transition`)
      .set('Authorization', `Bearer ${chefToken}`)
      .send({ action: 'FORWARD_TO_L3', comment: 'Véhicule transmis L3.' });
    expect(vehFwdRes.status).toBe(200);

    const vehAppRes = await request(app)
      .post(`/api/v1/validation/requests/${vehVal.id}/transition`)
      .set('Authorization', `Bearer ${directorToken}`)
      .send({ action: 'APPROVE_FINAL', comment: 'Véhicule approuvé.' });
    expect(vehAppRes.status).toBe(200);

    const approvedVeh = await prisma.vehicle.findUnique({ where: { id: vehicleId } });
    expect(approvedVeh.aotucLicenseNumber).toMatch(/^AOTUC-LIC-\d{4}-\d{6}$/);

    // Confirm driver payment & issue badge
    await request(app)
      .post(`/api/v1/badges/drivers/${driverId}/confirm-payment`)
      .set('Authorization', `Bearer ${directorToken}`)
      .send({ paymentReference: `OM-CAM-${suffix}` });

    const issueRes = await request(app)
      .post('/api/v1/badges/issue')
      .set('Authorization', `Bearer ${directorToken}`)
      .send({ driverId, transportSector: 'CHAUFFEUR_CAMION' });

    expect(issueRes.status).toBe(201);

    const detailRes = await request(app)
      .get(`/api/v1/badges/drivers/${driverId}`)
      .set('Authorization', `Bearer ${directorToken}`);

    expect(detailRes.status).toBe(200);
    const badgeData = detailRes.body.data;
    expect(badgeData.sectorBadgeTitle).toBe('CHAUFFEUR CAMION');
    expect(badgeData.commune).toBe('Matoto');
    expect(badgeData.unionName).toBe(testUnion.name);
    expect(badgeData.atrNumber).toBe(`ATR-CAM-${suffix}`);
    expect(badgeData.aotucLicenseNumber).toBe(approvedVeh.aotucLicenseNumber);

    // Verify public QR inspection endpoint
    const verifyRes = await request(app).get(
      `/api/v1/verification/check?code=${encodeURIComponent(badgeData.signaturePreview)}`
    );
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.status).toBe('VALID');
    expect(verifyRes.body.sectorBadgeTitle).toBe('CHAUFFEUR CAMION');
    expect(verifyRes.body.unionName).toBe(testUnion.name);
    expect(verifyRes.body.atrNumber).toBe(`ATR-CAM-${suffix}`);
    expect(verifyRes.body.aotucLicenseNumber).toBe(approvedVeh.aotucLicenseNumber);
    // Ensure sensitive data never leaks
    expect(verifyRes.body.nin).toBeUndefined();
    expect(verifyRes.body.phoneNumber).toBeUndefined();

    // Verify CR80 PDF download for this driver
    const pdfRes = await request(app)
      .get(`/api/v1/badges/${badgeData.badgeId}/pdf`)
      .set('Authorization', `Bearer ${directorToken}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.body.slice(0, 5).toString('utf8')).toBe('%PDF-');
  });

  it('5. Renders valid CR80 Front + Back PDFs for all 5 categories with and without portrait photo', async () => {
    for (const cat of AOTUC_CHAUFFEUR_CATEGORIES) {
      const pdfWithPhoto = await PdfBadgeService.generateDriverBadgePdf({
        badgeNumber: `CH-2026-${cat.code.slice(0, 4)}`,
        driverName: 'Mamadou Diallo',
        commune: 'Ratoma',
        unionName: 'FENATRA-GN',
        atrNumber: 'ATR-GN-2026-0099',
        aotucLicenseNumber: 'AOTUC-LIC-2026-000042',
        licenseNumber: 'PC-2026-8841',
        category: 'C',
        sectorCode: cat.code,
        sectorLabel: cat.label,
        sectorBadgeTitle: cat.badgeTitle,
        sectorColorHex: cat.colorHex,
        sectorTextColorHex: cat.textColorHex,
        sectorGeomDarkHex: cat.geomDarkHex,
        sectorGeomMidHex: cat.geomMidHex,
        sectorGeomLightHex: cat.geomLightHex,
        photoBuffer: SAMPLE_PORTRAIT_PNG_BUFFER,
      });

      expect(Buffer.isBuffer(pdfWithPhoto)).toBe(true);
      expect(pdfWithPhoto.slice(0, 5).toString('utf8')).toBe('%PDF-');
      expect(pdfWithPhoto.length).toBeGreaterThan(2500);

      const pdfNoPhoto = await PdfBadgeService.generateDriverBadgePdf({
        badgeNumber: `CH-2026-NP-${cat.code.slice(0, 2)}`,
        driverName: 'Sékou Barry',
        commune: 'Kaloum',
        unionName: null,
        atrNumber: null,
        aotucLicenseNumber: null,
        licenseNumber: 'PC-2026-1111',
        category: 'B',
        sectorCode: cat.code,
        photoBuffer: null,
      });
      expect(pdfNoPhoto.slice(0, 5).toString('utf8')).toBe('%PDF-');
    }
  });

  it('6. Includes Conakry map & real transport lines (without stop dots/markers), enlarged logos, NOM prefix & banner title consistently', () => {
    expect(CONAKRY_PENINSULA_COASTLINE.length).toBeGreaterThanOrEqual(10);
    expect(CONAKRY_TRANSPORT_LINES.map((l) => l.code)).toEqual(['L-01', 'L-02', 'L-03', 'L-04']);
    for (const line of CONAKRY_TRANSPORT_LINES) {
      expect(line.colorHex).toMatch(/^#[0-9A-F]{6}$/i);
      expect(line.coordinates.length).toBeGreaterThanOrEqual(3);
    }

    const badgeCardSrc = fs.readFileSync(
      path.resolve(__dirname_test, '../../web-admin/src/features/badges/ChauffeurBadgeCard.tsx'),
      'utf8'
    );
    expect(badgeCardSrc).toContain('CARTE PROFESSIONNEL TRANSPORT URBAIN');
    expect(badgeCardSrc).toContain('NOM :');
    expect(badgeCardSrc).toContain('renderConakryMapBackdrop');
    expect(badgeCardSrc).toContain("printColorAdjust: 'exact'");

    // Ensure the Conakry map SVG block does NOT draw stop circles/markers/icons
    const mapStart = badgeCardSrc.indexOf('const renderConakryMapBackdrop');
    const mapEnd = badgeCardSrc.indexOf('const renderGeometricBannerBackdrop');
    const mapSection = badgeCardSrc.slice(mapStart, mapEnd);
    expect(mapSection).not.toContain('<circle');
    expect(mapSection).toContain('CONAKRY_BADGE_TRANSPORT_LINES.map');
  });
});
