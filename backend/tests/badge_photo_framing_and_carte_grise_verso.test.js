import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import request from 'supertest';
import { fileURLToPath } from 'url';
import { jest } from '@jest/globals';
import jwt from 'jsonwebtoken';
import app from '../src/app.js';
import config from '../src/config/index.js';
import prisma from '../src/utils/prisma.js';
import {
  detectJpegExifOrientation,
  getUprightDimensions,
  computeSquareCoverPlacement,
  normalizeBadgePhotoFraming,
} from '../src/utils/badgePhotoFraming.js';
import { IT_GLOBAL_MODULES } from '../src/modules/it/itGlobalData.registry.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SAMPLE_PORTRAIT_PNG_BUFFER = fs.readFileSync(
  path.resolve(__dirname, '../assets/aotuc-logo.png')
);
const SAMPLE_PORTRAIT_DATA_URI = `data:image/png;base64,${SAMPLE_PORTRAIT_PNG_BUFFER.toString('base64')}`;

const TINY_JPEG_BYTES = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46,
  0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48,
  0x00, 0x48, 0x00, 0x00, 0xff, 0xd9,
]);
const TINY_JPEG_DATA_URI = `data:image/jpeg;base64,${TINY_JPEG_BYTES.toString('base64')}`;

/**
 * Builds a JPEG header buffer containing an APP1 Exif IFD0 tag 0x0112 (Orientation = 1..8)
 * to verify pure-JS orientation detection across both little-endian and big-endian headers.
 */
function buildSyntheticExifJpeg(orientation, { littleEndian = false } = {}) {
  const app1Body = Buffer.alloc(28);
  app1Body.write('Exif\0\0', 0, 'ascii');
  if (littleEndian) {
    app1Body.write('II', 6, 'ascii');
    app1Body.writeUInt16LE(0x002a, 8);
    app1Body.writeUInt32LE(8, 10);
    app1Body.writeUInt16LE(1, 14);
    app1Body.writeUInt16LE(0x0112, 16);
    app1Body.writeUInt16LE(3, 18); // SHORT
    app1Body.writeUInt32LE(1, 20);
    app1Body.writeUInt16LE(orientation, 24);
  } else {
    app1Body.write('MM', 6, 'ascii');
    app1Body.writeUInt16BE(0x002a, 8);
    app1Body.writeUInt32BE(8, 10);
    app1Body.writeUInt16BE(1, 14);
    app1Body.writeUInt16BE(0x0112, 16);
    app1Body.writeUInt16BE(3, 18);
    app1Body.writeUInt32BE(1, 20);
    app1Body.writeUInt16BE(orientation, 24);
  }

  const app1Header = Buffer.alloc(4);
  app1Header[0] = 0xff;
  app1Header[1] = 0xe1;
  app1Header.writeUInt16BE(app1Body.length + 2, 2);

  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    app1Header,
    app1Body,
    TINY_JPEG_BYTES.subarray(2),
  ]);
}

const makeDoc = (category, filename = `${category.toLowerCase()}.jpg`, status = 'VALIDE') => ({
  category,
  status,
  originalName: filename,
  mimeType: 'image/jpeg',
  base64Data: TINY_JPEG_DATA_URI,
});

describe('Priorities 1, 2 & 3 Backend Integration Suite — Owner Conflict Guard, Non-Destructive Badge Framing & Carte Grise Verso', () => {
  jest.setTimeout(60000);

  const phoneSuffix = `${Date.now().toString().slice(-4)}${Math.floor(Math.random() * 90 + 10)}`;
  const suffix = `${phoneSuffix}${Math.floor(Math.random() * 90 + 10)}`;
  let matotoCommune;
  let otherCommune;

  let agentDbUser;
  let chefDbUser;
  let directorDbUser;
  let itDbUser;
  let superAdminDbUser;

  let agentToken;
  let chefToken;
  let chefOtherCommuneToken;
  let directorToken;
  let itToken;
  let superAdminToken;
  let authorityToken;
  let distributorToken;
  let syndicatToken;

  const createdMutationIds = [];
  const createdDriverIds = [];
  const createdPersonIds = [];
  const createdVehicleIds = [];
  const createdOwnerIds = [];

  beforeAll(async () => {
    const communes = await prisma.commune.findMany({ take: 5 });
    matotoCommune = communes.find((c) => c.code === 'MTT') || communes[0];
    otherCommune = communes.find((c) => c.id !== matotoCommune?.id) || matotoCommune;

    const users = await prisma.user.findMany({
      where: { isActive: true },
      include: { roles: { include: { role: true } } },
      take: 15,
    });
    const pickUser = (roleName, usedIds) => {
      const byRole = users.find(
        (u) => !usedIds.has(u.id) && u.roles?.some((ur) => ur.role?.name === roleName)
      );
      const fallback = byRole || users.find((u) => !usedIds.has(u.id)) || users[0];
      if (fallback) usedIds.add(fallback.id);
      return fallback;
    };
    const usedIds = new Set();
    agentDbUser = pickUser('AGENT_TERRAIN', usedIds);
    chefDbUser = pickUser('CHEF_SERVICE', usedIds);
    directorDbUser = pickUser('DIRECTOR', usedIds);
    itDbUser = pickUser('IT', usedIds);
    superAdminDbUser = pickUser('SUPER_ADMIN', usedIds);

    const sign = (user, roles, communeId = null) =>
      jwt.sign(
        { sub: user.id, email: user.email, roles, communeId },
        config.JWT_ACCESS_SECRET,
        { expiresIn: '30m' }
      );

    agentToken = sign(agentDbUser, ['AGENT_TERRAIN'], matotoCommune.id);
    chefToken = sign(chefDbUser, ['CHEF_SERVICE'], matotoCommune.id);
    chefOtherCommuneToken = sign(chefDbUser, ['CHEF_SERVICE'], otherCommune.id);
    directorToken = sign(directorDbUser, ['DIRECTOR'], null);
    itToken = sign(itDbUser, ['IT'], null);
    superAdminToken = sign(superAdminDbUser, ['SUPER_ADMIN'], null);
    authorityToken = sign(agentDbUser, ['AUTHORITY'], matotoCommune.id);
    distributorToken = sign(agentDbUser, ['DISTRIBUTEUR'], matotoCommune.id);
    syndicatToken = sign(agentDbUser, ['SYNDICAT'], matotoCommune.id);
  });

  afterAll(async () => {
    try {
      if (createdMutationIds.length > 0) {
        await prisma.offlineSyncMutation.deleteMany({
          where: { clientMutationId: { in: createdMutationIds } },
        });
      }
      if (createdVehicleIds.length > 0) {
        await prisma.document.deleteMany({ where: { vehicleId: { in: createdVehicleIds } } });
        await prisma.validationRequest.deleteMany({ where: { targetEntityId: { in: createdVehicleIds } } });
        await prisma.vehicle.deleteMany({ where: { id: { in: createdVehicleIds } } });
      }
      if (createdDriverIds.length > 0) {
        const driverBadgeIds = (
          await prisma.driverBadge.findMany({
            where: { driverId: { in: createdDriverIds } },
            select: { id: true },
          })
        ).map((b) => b.id);
        await prisma.auditLog.deleteMany({
          where: { targetRecordId: { in: [...createdDriverIds, ...driverBadgeIds] } },
        }).catch(() => {});
        await prisma.driverBadge.deleteMany({ where: { driverId: { in: createdDriverIds } } });
        await prisma.validationRequest.deleteMany({ where: { targetEntityId: { in: createdDriverIds } } });
        await prisma.driver.deleteMany({ where: { id: { in: createdDriverIds } } });
      }
      if (createdOwnerIds.length > 0) {
        await prisma.validationRequest.deleteMany({ where: { targetEntityId: { in: createdOwnerIds } } });
        await prisma.owner.deleteMany({ where: { id: { in: createdOwnerIds } } });
      }
      if (createdPersonIds.length > 0) {
        await prisma.document.deleteMany({ where: { personId: { in: createdPersonIds } } });
        await prisma.person.deleteMany({ where: { id: { in: createdPersonIds } } });
      }
    } catch (_) {}
  });

  describe('Priority 1 — OWNER Identity Duplicate Guard in /sync/push', () => {
    it('Reuses existing OWNER when phone matches AND name matches without NIN, and rejects mismatch with CONFLICT without overwriting', async () => {
      const ownerPhone = `+224627${phoneSuffix}`;
      const onlineRes = await request(app)
        .post('/api/v1/registration/owners')
        .set('Authorization', `Bearer ${agentToken}`)
        .send({
          firstName: 'Mamadou',
          lastName: `Sylla${suffix}`,
          phoneNumber: ownerPhone,
          ownerType: 'INDIVIDU',
          communeId: matotoCommune.id,
        });
      expect(onlineRes.status).toBe(201);
      const existingOwnerId = onlineRes.body.data.id;
      const existingPersonId = onlineRes.body.data.personId;
      createdOwnerIds.push(existingOwnerId);
      createdPersonIds.push(existingPersonId);

      // Case A: Offline push with same phone + same person (flipped name order) -> safe reuse without overwriting
      const reuseCid = crypto.randomUUID();
      createdMutationIds.push(reuseCid);
      const reusePush = await request(app)
        .post('/api/v1/sync/push')
        .set('Authorization', `Bearer ${agentToken}`)
        .send({
          deviceId: `IPHONE-${suffix}`,
          items: [
            {
              clientGeneratedId: reuseCid,
              entityType: 'OWNER',
              createdOfflineAt: new Date().toISOString(),
              payload: {
                firstName: `SYLLA${suffix}`,
                lastName: 'Mamadou',
                phoneNumber: ownerPhone,
                ownerType: 'ENTREPRISE',
                businessName: 'SHOULD NOT OVERWRITE',
                communeId: matotoCommune.id,
              },
            },
          ],
        });
      expect(reusePush.status).toBe(200);
      expect(reusePush.body.data.results[0].status).toBe('DUPLICATE');
      expect(reusePush.body.data.results[0].serverRecordId).toBe(existingOwnerId);

      const ownerUnchanged = await prisma.owner.findUnique({ where: { id: existingOwnerId } });
      expect(ownerUnchanged.ownerType).toBe('INDIVIDU');
      expect(ownerUnchanged.businessName).toBeNull();

      // Case B: Offline push with same phone + DIFFERENT person without NIN -> explicit CONFLICT (never merge/overwrite)
      const conflictCid = crypto.randomUUID();
      createdMutationIds.push(conflictCid);
      const conflictPush = await request(app)
        .post('/api/v1/sync/push')
        .set('Authorization', `Bearer ${agentToken}`)
        .send({
          deviceId: `IPHONE-${suffix}`,
          items: [
            {
              clientGeneratedId: conflictCid,
              entityType: 'OWNER',
              createdOfflineAt: new Date().toISOString(),
              payload: {
                firstName: 'Ibrahima',
                lastName: 'AutrePersonne',
                phoneNumber: ownerPhone,
                ownerType: 'INDIVIDU',
                communeId: matotoCommune.id,
              },
            },
          ],
        });
      expect(conflictPush.status).toBe(200);
      expect(conflictPush.body.data.results[0].status).toBe('CONFLICT');
      expect(conflictPush.body.data.results[0].conflictCode).toBe('OWNER_IDENTITY_MISMATCH_ON_PHONE');
    });
  });

  describe('Priority 2 — Non-Destructive Badge Photo Framing (RBAC, Integrity, PDF, EXIF & Audit)', () => {
    let driverId;
    let personId;
    let originalPhotoDocId;
    let originalStoragePath;
    let originalHash;
    let issuedBadgeId;
    let badgeNumber;
    let originalQrPayload;
    let originalSignature;

    it('EXIF orientation parser reads orientations 1..8 cleanly (BE and LE) and normalizes bounds', () => {
      for (const orientation of [1, 2, 3, 4, 5, 6, 7, 8]) {
        expect(detectJpegExifOrientation(buildSyntheticExifJpeg(orientation, { littleEndian: false }))).toBe(orientation);
        expect(detectJpegExifOrientation(buildSyntheticExifJpeg(orientation, { littleEndian: true }))).toBe(orientation);
      }
      expect(getUprightDimensions(4000, 3000, 6)).toEqual({ width: 3000, height: 4000, swapsAxes: true });
      expect(getUprightDimensions(4000, 3000, 1)).toEqual({ width: 4000, height: 3000, swapsAxes: false });

      expect(normalizeBadgePhotoFraming({ zoom: 99, offsetX: -5, offsetY: 9 })).toEqual({
        zoom: 4,
        offsetX: 0,
        offsetY: 1,
      });

      const placement = computeSquareCoverPlacement({
        srcWidth: 1200,
        srcHeight: 800,
        frameSize: 80,
        framing: { zoom: 2, offsetX: 0.5, offsetY: 0.5 },
      });
      expect(placement.drawWidth).toBeCloseTo(240, 2);
      expect(placement.drawHeight).toBeCloseTo(160, 2);
      expect(placement.dx).toBeCloseTo(-80, 2);
      expect(placement.dy).toBeCloseTo(-40, 2);
    });

    it('Enrols driver, validates L2/L3, issues badge, and enforces strict RBAC + non-destructive framing + audit', async () => {
      const enrolRes = await request(app)
        .post('/api/v1/registration/drivers')
        .set('Authorization', `Bearer ${agentToken}`)
        .send({
          firstName: 'Kadiatou',
          lastName: `Framing_${suffix}`,
          phoneNumber: `+224628${phoneSuffix}`,
          licenseCategory: 'B',
          licenseExpirationDate: '2029-12-31',
          communeId: matotoCommune.id,
          documents: [
            {
              category: 'PHOTO_PORTRAIT',
              status: 'VALIDE',
              originalName: 'portrait.png',
              mimeType: 'image/png',
              base64Data: SAMPLE_PORTRAIT_DATA_URI,
            },
            makeDoc('PERMIS_CONDUIRE_RECTO', 'p_r.jpg'),
            makeDoc('PERMIS_CONDUIRE_VERSO', 'p_v.jpg'),
            makeDoc('CNI_RECTO', 'cni.jpg', 'PAS_DISPONIBLE'),
          ],
        });
      expect(enrolRes.status).toBe(201);
      driverId = enrolRes.body.data.id;
      personId = enrolRes.body.data.personId;
      createdDriverIds.push(driverId);
      createdPersonIds.push(personId);

      const portraitDoc = await prisma.document.findFirst({
        where: { personId, category: 'PHOTO_PORTRAIT' },
      });
      expect(portraitDoc).toBeTruthy();
      originalPhotoDocId = portraitDoc.id;
      originalStoragePath = portraitDoc.storagePath;
      originalHash = portraitDoc.fileHashSha256;

      // Also test pre-issue framing directly by CHEF_SERVICE from a different commune (intercommunal)
      const preIssueCropRes = await request(app)
        .patch(`/api/v1/badges/drivers/${driverId}/photo-framing`)
        .set('Authorization', `Bearer ${chefOtherCommuneToken}`)
        .send({ zoom: 1.5, offsetX: 0.4, offsetY: 0.3, reason: 'Pré-cadrage portrait avant émission' });
      expect(preIssueCropRes.status).toBe(200);
      expect(preIssueCropRes.body.data.photoFraming.zoom).toBe(1.5);

      // Confirm payment + Approve L2 + Approve L3 + Issue Badge
      await request(app)
        .post(`/api/v1/badges/drivers/${driverId}/confirm-payment`)
        .set('Authorization', `Bearer ${chefToken}`)
        .send({ paymentReference: `PAY-FRM-${suffix}`, paymentMethod: 'CASH' });

      const valReq = await prisma.validationRequest.findFirst({ where: { targetEntityId: driverId } });
      const l2Res = await request(app)
        .post(`/api/v1/validation/requests/${valReq.id}/transition`)
        .set('Authorization', `Bearer ${chefToken}`)
        .send({ action: 'FORWARD_TO_L3', comment: 'OK L2' });
      expect(l2Res.status).toBe(200);

      // CHEF_SERVICE must NEVER be able to perform Level 3 APPROVE_FINAL
      const chefStillNoL3 = await request(app)
        .post(`/api/v1/validation/requests/${valReq.id}/transition`)
        .set('Authorization', `Bearer ${chefToken}`)
        .send({ action: 'APPROVE_FINAL', comment: 'L3 must remain blocked for CHEF_SERVICE' });
      expect(chefStillNoL3.status).toBe(403);

      const l3Res = await request(app)
        .post(`/api/v1/validation/requests/${valReq.id}/transition`)
        .set('Authorization', `Bearer ${directorToken}`)
        .send({ action: 'APPROVE_FINAL', comment: 'OK L3' });
      expect(l3Res.status).toBe(200);

      const issueRes = await request(app)
        .post(`/api/v1/badges/drivers/${driverId}/validate`)
        .set('Authorization', `Bearer ${directorToken}`)
        .send({ transportSector: 'TAXI', comment: 'Badge délivré' });
      expect(issueRes.status).toBe(200);
      issuedBadgeId = issueRes.body.data.badgeId;
      badgeNumber = issueRes.body.data.badgeNumber;

      const issuedBadgeRow = await prisma.driverBadge.findUnique({ where: { id: issuedBadgeId } });
      originalQrPayload = issuedBadgeRow.qrPayload;
      originalSignature = issuedBadgeRow.signature;

      // RBAC rejections: AGENT_TERRAIN, SUPER_ADMIN, AUTHORITY, DISTRIBUTEUR, SYNDICAT must ALL get 403
      for (const forbiddenToken of [
        agentToken,
        superAdminToken,
        authorityToken,
        distributorToken,
        syndicatToken,
      ]) {
        const deniedRes = await request(app)
          .patch(`/api/v1/badges/${issuedBadgeId}/photo-framing`)
          .set('Authorization', `Bearer ${forbiddenToken}`)
          .send({ zoom: 2.0, offsetX: 0.5, offsetY: 0.5 });
        expect(deniedRes.status).toBe(403);
      }

      // CHEF_SERVICE MUST STILL BE BLOCKED from global IT delete and SUPER_ADMIN user admin
      const chefStillNoItGlobal = await request(app)
        .get('/api/v1/it/global-data/modules')
        .set('Authorization', `Bearer ${chefToken}`);
      expect(chefStillNoItGlobal.status).toBe(403);

      const chefStillNoUsersAdmin = await request(app)
        .post('/api/v1/users')
        .set('Authorization', `Bearer ${chefToken}`)
        .send({});
      expect(chefStillNoUsersAdmin.status).toBe(403);

      // Validation bounds error (zoom > 4)
      const invalidZoomRes = await request(app)
        .patch(`/api/v1/badges/${issuedBadgeId}/photo-framing`)
        .set('Authorization', `Bearer ${chefToken}`)
        .send({ zoom: 5.2, offsetX: 0.5, offsetY: 0.5 });
      expect(invalidZoomRes.status).toBe(400);

      // Valid crop by CHEF_SERVICE on issued badge
      const chefCropRes = await request(app)
        .patch(`/api/v1/badges/${issuedBadgeId}/photo-framing`)
        .set('Authorization', `Bearer ${chefToken}`)
        .send({
          zoom: 1.85,
          offsetX: 0.28,
          offsetY: 0.72,
          reason: 'Centrage visage chauffeur pour impression CR80',
        });
      expect(chefCropRes.status).toBe(200);
      expect(chefCropRes.body.data.photoFraming.zoom).toBe(1.85);
      expect(chefCropRes.body.data.photoFraming.offsetX).toBe(0.28);
      expect(chefCropRes.body.data.photoFraming.offsetY).toBe(0.72);

      // IT and DIRECTOR can also update framing cleanly
      const itCropRes = await request(app)
        .patch(`/api/v1/badges/${issuedBadgeId}/photo-framing`)
        .set('Authorization', `Bearer ${itToken}`)
        .send({ zoom: 1.9, offsetX: 0.3, offsetY: 0.7 });
      expect(itCropRes.status).toBe(200);

      const dirCropRes = await request(app)
        .patch(`/api/v1/badges/${issuedBadgeId}/photo-framing`)
        .set('Authorization', `Bearer ${directorToken}`)
        .send({ zoom: 1.85, offsetX: 0.28, offsetY: 0.72 });
      expect(dirCropRes.status).toBe(200);

      // Verify ORIGINAL Document, storagePath, SHA-256 hash, badgeNumber & Ed25519 QR signature were NOT touched!
      const docAfter = await prisma.document.findUnique({ where: { id: originalPhotoDocId } });
      expect(docAfter.storagePath).toBe(originalStoragePath);
      expect(docAfter.fileHashSha256).toBe(originalHash);

      const badgeAfter = await prisma.driverBadge.findUnique({ where: { id: issuedBadgeId } });
      expect(badgeAfter.badgeNumber).toBe(badgeNumber);
      expect(badgeAfter.qrPayload).toBe(originalQrPayload);
      expect(badgeAfter.signature).toBe(originalSignature);

      // Public verification reflects framing metadata & keeps badge signature valid
      const verifyRes = await request(app)
        .post('/api/v1/verification/verify')
        .send({ qrPayload: badgeAfter.qrPayload });
      expect(verifyRes.status).toBe(200);
      expect(verifyRes.body.status).toBe('VALID');
      expect(verifyRes.body.photoFraming.zoom).toBe(1.85);

      // CR80 PDF renders cleanly with saved framing
      const pdfRes = await request(app)
        .get(`/api/v1/badges/${issuedBadgeId}/pdf`)
        .set('Authorization', `Bearer ${chefToken}`);
      expect(pdfRes.status).toBe(200);
      expect(pdfRes.headers['content-type']).toContain('application/pdf');
      expect(pdfRes.body.toString('utf8', 0, 4)).toBe('%PDF');

      // Audit log captured DRIVER_BADGE_PHOTO_FRAMING_UPDATED with old/new values + reason + integrityHash
      const auditLogs = await prisma.auditLog.findMany({
        where: { targetRecordId: issuedBadgeId, action: 'DRIVER_BADGE_PHOTO_FRAMING_UPDATED' },
        orderBy: { timestamp: 'desc' },
      });
      expect(auditLogs.length).toBeGreaterThanOrEqual(3);
      expect(auditLogs[0].integrityHash).toMatch(/^[a-f0-9]{64}$/);
      expect(auditLogs[0].newValues?.zoom).toBe(1.85);
      expect(auditLogs[0].newValues?.originalPhotoPreserved).toBe(true);

      // Reset Framing restores 1.0 / 0.5 / 0.5 and logs DRIVER_BADGE_PHOTO_FRAMING_RESET
      const resetRes = await request(app)
        .patch(`/api/v1/badges/${issuedBadgeId}/photo-framing`)
        .set('Authorization', `Bearer ${chefToken}`)
        .send({ reset: true, reason: 'Réinitialisation cadrage par défaut' });
      expect(resetRes.status).toBe(200);
      expect(resetRes.body.data.photoFraming.zoom).toBe(1);
      expect(resetRes.body.data.photoFraming.offsetX).toBe(0.5);
      expect(resetRes.body.data.photoFraming.offsetY).toBe(0.5);

      const resetLogs = await prisma.auditLog.findMany({
        where: { targetRecordId: issuedBadgeId, action: 'DRIVER_BADGE_PHOTO_FRAMING_RESET' },
        orderBy: { timestamp: 'desc' },
      });
      expect(resetLogs.length).toBeGreaterThanOrEqual(1);

      // Uploading a brand-new portrait resets framing automatically to 1.0 / 0.5 / 0.5
      await request(app)
        .patch(`/api/v1/badges/${issuedBadgeId}/photo-framing`)
        .set('Authorization', `Bearer ${chefToken}`)
        .send({ zoom: 2.2, offsetX: 0.25, offsetY: 0.25 });

      const newPortraitRes = await request(app)
        .post(`/api/v1/badges/drivers/${driverId}/photo`)
        .set('Authorization', `Bearer ${chefToken}`)
        .send({
          base64Data: SAMPLE_PORTRAIT_DATA_URI,
          mimeType: 'image/png',
          originalName: 'portrait_updated.png',
        });
      expect(newPortraitRes.status).toBe(200);
      expect(newPortraitRes.body.data.photoFraming.zoom).toBe(1);
      expect(newPortraitRes.body.data.photoFraming.offsetX).toBe(0.5);
      expect(newPortraitRes.body.data.photoFraming.offsetY).toBe(0.5);
    });
  });

  describe('Priority 3 — Vehicle CARTE_GRISE_VERSO (Legacy Compatibility, Validation & Offline Sync)', () => {
    let sharedOwnerId;

    beforeAll(async () => {
      const ownerRes = await request(app)
        .post('/api/v1/registration/owners')
        .set('Authorization', `Bearer ${agentToken}`)
        .send({
          firstName: 'Alhassane',
          lastName: `VehOwner_${suffix}`,
          phoneNumber: `+224629${phoneSuffix}`,
          ownerType: 'INDIVIDU',
          communeId: matotoCommune.id,
        });
      sharedOwnerId = ownerRes.body.data.id;
      createdOwnerIds.push(sharedOwnerId);
      createdPersonIds.push(ownerRes.body.data.personId);
    });

    it('1. Legacy Recto-only vehicle succeeds and can later add CARTE_GRISE_VERSO via PATCH update', async () => {
      const vehRes = await request(app)
        .post('/api/v1/registration/vehicles')
        .set('Authorization', `Bearer ${agentToken}`)
        .send({
          ownerId: sharedOwnerId,
          plateNumber: `RC-${suffix.slice(-4)}-L1`,
          chassisVin: `1HGCM82633A${suffix.slice(-6).padStart(6, '0')}`,
          vehicleType: 'TAXI_COLLECTIF',
          make: 'Toyota',
          model: 'Corolla',
          communeId: matotoCommune.id,
          documents: [
            makeDoc('CARTE_GRISE', 'cg_recto.jpg', 'VALIDE'),
            makeDoc('PHOTO_VEHICULE_AVANT', 'veh_front.jpg', 'VALIDE'),
          ],
        });
      expect(vehRes.status).toBe(201);
      const vehicleId = vehRes.body.data.id;
      createdVehicleIds.push(vehicleId);

      // Update legacy vehicle to add CARTE_GRISE_VERSO
      const patchRes = await request(app)
        .patch(`/api/v1/registration/vehicles/${vehicleId}`)
        .set('Authorization', `Bearer ${chefToken}`)
        .send({
          correctionReason: 'Ajout du verso de la carte grise',
          documents: [
            makeDoc('CARTE_GRISE_VERSO', 'cg_verso.jpg', 'VALIDE'),
          ],
        });
      expect(patchRes.status).toBe(200);

      const dbDocs = await prisma.document.findMany({ where: { vehicleId } });
      expect(dbDocs.some((d) => d.category === 'CARTE_GRISE')).toBe(true);
      expect(dbDocs.some((d) => d.category === 'CARTE_GRISE_VERSO')).toBe(true);

      // Appears in ValidationQueue with distinct Recto and Verso labels
      const valListRes = await request(app)
        .get('/api/v1/validation/requests?entityType=VEHICLE_ENROLMENT&limit=50')
        .set('Authorization', `Bearer ${chefToken}`);
      expect(valListRes.status).toBe(200);
      const valItem = valListRes.body.data.items.find((it) => it.targetEntityId === vehicleId);
      expect(valItem).toBeTruthy();
      expect(valItem.documents.find((d) => d.category === 'CARTE_GRISE')?.label).toContain('Recto');
      expect(valItem.documents.find((d) => d.category === 'CARTE_GRISE_VERSO')?.label).toContain('Verso');
    });

    it('2. Vehicle with Recto + Verso (VALIDE), NON_VALIDE, PAS_DISPONIBLE works, while Verso VALIDE without photo is rejected', async () => {
      // Valid Recto + Verso VALIDE with photos
      const bothRes = await request(app)
        .post('/api/v1/registration/vehicles')
        .set('Authorization', `Bearer ${agentToken}`)
        .send({
          ownerId: sharedOwnerId,
          plateNumber: `RC-${suffix.slice(-4)}-V2`,
          chassisVin: `2HGCM82633B${suffix.slice(-6).padStart(6, '0')}`,
          vehicleType: 'MAGBANA_MINIBUS',
          make: 'Mercedes',
          model: 'Sprinter',
          communeId: matotoCommune.id,
          documents: [
            makeDoc('CARTE_GRISE', 'recto.jpg', 'VALIDE'),
            makeDoc('CARTE_GRISE_VERSO', 'verso.jpg', 'VALIDE'),
            makeDoc('PHOTO_VEHICULE_AVANT', 'front.jpg', 'VALIDE'),
          ],
        });
      expect(bothRes.status).toBe(201);
      createdVehicleIds.push(bothRes.body.data.id);
      const rDoc = bothRes.body.data.documents.find((d) => d.category === 'CARTE_GRISE');
      const vDoc = bothRes.body.data.documents.find((d) => d.category === 'CARTE_GRISE_VERSO');
      expect(rDoc).toBeTruthy();
      expect(vDoc).toBeTruthy();
      expect(rDoc.id).not.toBe(vDoc.id);

      // Verso NON_VALIDE without photo succeeds
      const nonValideRes = await request(app)
        .post('/api/v1/registration/vehicles')
        .set('Authorization', `Bearer ${agentToken}`)
        .send({
          ownerId: sharedOwnerId,
          plateNumber: `RC-${suffix.slice(-4)}-NV`,
          chassisVin: `3HGCM82633C${suffix.slice(-6).padStart(6, '0')}`,
          vehicleType: 'TAXI_COLLECTIF',
          make: 'Toyota',
          model: 'Avensis',
          communeId: matotoCommune.id,
          documents: [
            makeDoc('CARTE_GRISE', 'recto_nv.jpg', 'VALIDE'),
            { category: 'CARTE_GRISE_VERSO', status: 'NON_VALIDE', statusNote: 'Verso illisible' },
            makeDoc('PHOTO_VEHICULE_AVANT', 'front_nv.jpg', 'VALIDE'),
          ],
        });
      expect(nonValideRes.status).toBe(201);
      createdVehicleIds.push(nonValideRes.body.data.id);

      // Verso VALIDE without photo MUST be rejected 400
      const missingVersoPhotoRes = await request(app)
        .post('/api/v1/registration/vehicles')
        .set('Authorization', `Bearer ${agentToken}`)
        .send({
          ownerId: sharedOwnerId,
          plateNumber: `RC-${suffix.slice(-4)}-RJ`,
          chassisVin: `4HGCM82633D${suffix.slice(-6).padStart(6, '0')}`,
          vehicleType: 'TAXI_COLLECTIF',
          make: 'Peugeot',
          model: '308',
          communeId: matotoCommune.id,
          documents: [
            makeDoc('CARTE_GRISE', 'recto_rj.jpg', 'VALIDE'),
            { category: 'CARTE_GRISE_VERSO', status: 'VALIDE' },
            makeDoc('PHOTO_VEHICULE_AVANT', 'front_rj.jpg', 'VALIDE'),
          ],
        });
      expect(missingVersoPhotoRes.status).toBe(400);
    });

    it('3. Offline /sync/push preserves CARTE_GRISE and CARTE_GRISE_VERSO separately & itGlobalData exposes CARTE_GRISE_VERSO', async () => {
      const vehCid = crypto.randomUUID();
      createdMutationIds.push(vehCid);

      const syncRes = await request(app)
        .post('/api/v1/sync/push')
        .set('Authorization', `Bearer ${agentToken}`)
        .send({
          deviceId: `SYNC-CG-${suffix}`,
          items: [
            {
              clientGeneratedId: vehCid,
              entityType: 'VEHICLE',
              createdOfflineAt: new Date().toISOString(),
              payload: {
                ownerId: sharedOwnerId,
                plateNumber: `SY-${suffix.slice(-4)}-CG`,
                chassisVin: `5HGCM82633E${suffix.slice(-6).padStart(6, '0')}`,
                vehicleType: 'TAXI_COLLECTIF',
                make: 'Hyundai',
                model: 'i10',
                communeId: matotoCommune.id,
                documents: [
                  makeDoc('CARTE_GRISE', 'sync_r.jpg', 'VALIDE'),
                  makeDoc('CARTE_GRISE_VERSO', 'sync_v.jpg', 'VALIDE'),
                  makeDoc('PHOTO_VEHICULE_AVANT', 'sync_f.jpg', 'VALIDE'),
                ],
              },
            },
          ],
        });
      expect(syncRes.status).toBe(200);
      expect(syncRes.body.data.results[0].status).toBe('SUCCESS');
      const syncVehicleId = syncRes.body.data.results[0].serverRecordId;
      createdVehicleIds.push(syncVehicleId);

      const syncDocs = await prisma.document.findMany({ where: { vehicleId: syncVehicleId } });
      expect(syncDocs.some((d) => d.category === 'CARTE_GRISE')).toBe(true);
      expect(syncDocs.some((d) => d.category === 'CARTE_GRISE_VERSO')).toBe(true);

      const docCategoryField = IT_GLOBAL_MODULES.document?.editableFields?.find(
        (f) => f.name === 'category'
      );
      expect(docCategoryField?.enumValues).toContain('CARTE_GRISE_VERSO');
    });
  });
});
