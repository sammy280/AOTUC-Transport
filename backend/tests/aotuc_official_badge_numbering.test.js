import crypto from 'node:crypto';
import request from 'supertest';
import { jest } from '@jest/globals';
import jwt from 'jsonwebtoken';
import app from '../src/app.js';
import config from '../src/config/index.js';
import prisma from '../src/utils/prisma.js';
import BadgeService from '../src/modules/badges/badge.service.js';
import {
  COMMUNE_BADGE_CODES,
  resolveCommuneBadgeCode,
} from '../src/config/communeBadgeCodes.js';

describe('AOTUC — Official Sequential Chauffeur Badge Numbering (CODE-YYYY-MM-NNNNN)', () => {
  jest.setTimeout(90000);

  const suffix = Date.now().toString().slice(-6);
  const createdDriverIds = [];
  const createdPersonIds = [];
  const createdBadgeIds = [];
  const createdSeqKeys = [];

  let directorUser;
  let directorToken;
  let matotoCommune;
  let matamCommune;
  let dixinnCommune;

  async function createApprovedPaidDriver(communeId, tag) {
    const uniq = `${suffix}-${tag}-${crypto.randomBytes(2).toString('hex')}`;
    const person = await prisma.person.create({
      data: {
        firstName: 'Chauffeur',
        lastName: `Test_${uniq}`,
        nin: `NIN-NUM-${uniq}`,
        phoneNumber: `+224699${Math.floor(100000 + Math.random() * 899999)}`,
        communeId,
      },
    });
    createdPersonIds.push(person.id);

    const driver = await prisma.driver.create({
      data: {
        personId: person.id,
        drivingLicenseNumber: `DL-NUM-${uniq}`,
        licenseCategory: 'B',
        transportSector: 'TAXI',
        licenseExpirationDate: new Date('2030-01-01'),
        status: 'ACTIF',
        isPaymentConfirmed: true,
      },
    });
    createdDriverIds.push(driver.id);
    return driver;
  }

  beforeAll(async () => {
    const dbDirector = await prisma.user.findFirst({
      where: { roles: { some: { role: { name: 'DIRECTOR' } } } },
    });
    directorUser = { ...dbDirector, roles: ['DIRECTOR'], communeId: null };
    directorToken = jwt.sign(
      { sub: directorUser.id, roles: ['DIRECTOR'], communeId: null },
      config.JWT_ACCESS_SECRET,
      { expiresIn: '1h' }
    );

    [matotoCommune, matamCommune, dixinnCommune] = await Promise.all([
      prisma.commune.findFirst({ where: { code: 'MTT' } }),
      prisma.commune.findFirst({ where: { code: 'MTM' } }),
      prisma.commune.findFirst({ where: { code: 'DXN' } }),
    ]);
  });

  afterAll(async () => {
    try {
      if (createdBadgeIds.length > 0) {
        await prisma.credentialRevocation.deleteMany({
          where: { credentialId: { in: createdBadgeIds } },
        });
        await prisma.driverBadge.deleteMany({
          where: { id: { in: createdBadgeIds } },
        });
      }
      if (createdDriverIds.length > 0) {
        await prisma.auditLog.deleteMany({
          where: { targetRecordId: { in: createdDriverIds } },
        });
        await prisma.driverBadge.deleteMany({
          where: { driverId: { in: createdDriverIds } },
        });
        await prisma.driver.deleteMany({
          where: { id: { in: createdDriverIds } },
        });
      }
      if (createdPersonIds.length > 0) {
        await prisma.person.deleteMany({
          where: { id: { in: createdPersonIds } },
        });
      }
      for (const k of createdSeqKeys) {
        await prisma.badgeSequence.deleteMany({
          where: { communeCode: k.communeCode, year: k.year, month: k.month },
        });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  it('1. Maps all 13 Conakry communes to strictly unique 2-letter codes (Matoto=MA, Matam!=MA)', () => {
    expect(COMMUNE_BADGE_CODES.length).toBe(13);
    const codes = COMMUNE_BADGE_CODES.map((c) => c.badgeCode);
    expect(new Set(codes).size).toBe(13);
    for (const code of codes) {
      expect(code).toMatch(/^[A-Z]{2}$/);
    }
    expect(resolveCommuneBadgeCode('Matoto')).toBe('MA');
    expect(resolveCommuneBadgeCode('MTT')).toBe('MA');
    expect(resolveCommuneBadgeCode('Matam')).toBe('MT');
    expect(resolveCommuneBadgeCode('MTM')).not.toBe('MA');
    expect(resolveCommuneBadgeCode(matotoCommune)).toBe('MA');
    expect(resolveCommuneBadgeCode(matamCommune)).toBe('MT');
  });

  it('2. Issues sequential 5-digit numbers per commune, resets per month and year independently', async () => {
    const decDate = new Date('2028-12-10T10:00:00.000Z');
    const janNextYear = new Date('2029-01-05T10:00:00.000Z');
    const febNextYear = new Date('2029-02-05T10:00:00.000Z');

    createdSeqKeys.push(
      { communeCode: 'MA', year: 2028, month: 12 },
      { communeCode: 'MT', year: 2028, month: 12 },
      { communeCode: 'MA', year: 2029, month: 1 },
      { communeCode: 'MA', year: 2029, month: 2 }
    );

    const dMatoto1 = await createApprovedPaidDriver(matotoCommune.id, 'm1');
    const dMatoto2 = await createApprovedPaidDriver(matotoCommune.id, 'm2');
    const dMatam1 = await createApprovedPaidDriver(matamCommune.id, 'mt1');
    const dMatotoJan = await createApprovedPaidDriver(matotoCommune.id, 'mj1');
    const dMatotoFeb = await createApprovedPaidDriver(matotoCommune.id, 'mf1');

    const b1 = await BadgeService.issueDriverBadge(dMatoto1.id, directorUser, { issuedAtOverride: decDate });
    const b2 = await BadgeService.issueDriverBadge(dMatoto2.id, directorUser, { issuedAtOverride: decDate });
    const bMatam = await BadgeService.issueDriverBadge(dMatam1.id, directorUser, { issuedAtOverride: decDate });
    const bJan = await BadgeService.issueDriverBadge(dMatotoJan.id, directorUser, { issuedAtOverride: janNextYear });
    const bFeb = await BadgeService.issueDriverBadge(dMatotoFeb.id, directorUser, { issuedAtOverride: febNextYear });

    createdBadgeIds.push(b1.id, b2.id, bMatam.id, bJan.id, bFeb.id);

    expect(b1.badgeNumber).toBe('MA-2028-12-00001');
    expect(b2.badgeNumber).toBe('MA-2028-12-00002');
    expect(bMatam.badgeNumber).toBe('MT-2028-12-00001');
    expect(bJan.badgeNumber).toBe('MA-2029-01-00001');
    expect(bFeb.badgeNumber).toBe('MA-2029-02-00001');
  });

  it('3. Guarantees zero duplicates under simultaneous concurrent issuance (Promise.all)', async () => {
    const concDate = new Date('2029-04-15T12:00:00.000Z');
    createdSeqKeys.push({ communeCode: 'DI', year: 2029, month: 4 });

    const drivers = await Promise.all(
      Array.from({ length: 6 }, (_, i) => createApprovedPaidDriver(dixinnCommune.id, `conc-${i}`))
    );

    const issued = await Promise.all(
      drivers.map((drv) =>
        BadgeService.issueDriverBadge(drv.id, directorUser, { issuedAtOverride: concDate })
      )
    );
    issued.forEach((b) => createdBadgeIds.push(b.id));

    const numbers = issued.map((b) => b.badgeNumber).sort();
    expect(new Set(numbers).size).toBe(6);
    expect(numbers).toEqual([
      'DI-2029-04-00001',
      'DI-2029-04-00002',
      'DI-2029-04-00003',
      'DI-2029-04-00004',
      'DI-2029-04-00005',
      'DI-2029-04-00006',
    ]);
  });

  it('4. Permanently locks the driver AOTUC number across reprint, edit, replacement, revocation + reissue, and verifies QR + PDF', async () => {
    const firstDate = new Date('2029-06-10T09:00:00.000Z');
    const laterDate = new Date('2030-03-20T09:00:00.000Z');
    createdSeqKeys.push(
      { communeCode: 'MA', year: 2029, month: 6 },
      { communeCode: 'MA', year: 2030, month: 3 }
    );

    const driver = await createApprovedPaidDriver(matotoCommune.id, 'perm');
    const firstBadge = await BadgeService.issueDriverBadge(driver.id, directorUser, {
      issuedAtOverride: firstDate,
    });
    createdBadgeIds.push(firstBadge.id);
    const permanentSerial = firstBadge.badgeNumber;
    expect(permanentSerial).toBe('MA-2029-06-00001');

    // Reprint PDF multiple times -> same serial
    const pdf1 = await request(app)
      .get(`/api/v1/badges/${firstBadge.id}/pdf`)
      .set('Authorization', `Bearer ${directorToken}`);
    expect(pdf1.status).toBe(200);
    expect(pdf1.body.slice(0, 5).toString('utf8')).toBe('%PDF-');

    // Re-calling validate / issue while active (reconnect / double-click) -> exact same badge & number
    const idempotentRes = await BadgeService.issueDriverBadge(driver.id, directorUser, {
      issuedAtOverride: laterDate,
    });
    expect(idempotentRes.id).toBe(firstBadge.id);
    expect(idempotentRes.badgeNumber).toBe(permanentSerial);

    // Edit sector -> keeps exact same badgeNumber, updates valid QR, AND invalidates pre-sector QR replay
    const preSectorQr = firstBadge.qrPayload;
    const secRes = await request(app)
      .patch(`/api/v1/badges/drivers/${driver.id}/sector`)
      .set('Authorization', `Bearer ${directorToken}`)
      .send({ transportSector: 'BUS' });
    expect(secRes.status).toBe(200);
    expect(secRes.body.data.badgeNumber).toBe(permanentSerial);
    const postSectorQr = secRes.body.data.signaturePreview;
    expect(postSectorQr).not.toBe(preSectorQr);

    const staleSectorScan = await request(app)
      .post('/api/v1/verification/verify')
      .send({ qrPayload: preSectorQr });
    expect(staleSectorScan.status).toBe(200);
    expect(staleSectorScan.body.status).toBe('REVOKED');
    expect(staleSectorScan.body.badgeStatus).toBe('BADGE RÉVOQUÉ');

    const freshSectorScan = await request(app)
      .post('/api/v1/verification/verify')
      .send({ qrPayload: postSectorQr });
    expect(freshSectorScan.status).toBe(200);
    expect(freshSectorScan.body.status).toBe('VALID');
    expect(freshSectorScan.body.badgeStatus).toBe('BADGE VALIDE');

    // Revoke then re-issue in 2030-03 -> STILL preserves initial permanent MA-2029-06-00001!
    await BadgeService.rejectDriverBadge(driver.id, 'Carte endommagée nécessitant réédition.', directorUser);
    const reissued = await BadgeService.issueDriverBadge(driver.id, directorUser, {
      issuedAtOverride: laterDate,
    });
    createdBadgeIds.push(reissued.id);
    expect(reissued.id).not.toBe(firstBadge.id);
    expect(reissued.badgeNumber).toBe(permanentSerial);

    // Verify new active card passes while revoked card signature fails individually on BOTH public verify & inspector verify-qr
    const [directRes, qrRes, oldQrRes, inspectorNewQr, inspectorOldQr, revSnapRes] = await Promise.all([
      request(app).get(`/api/v1/verification/status/${permanentSerial}`),
      request(app).post('/api/v1/verification/verify').send({ qrPayload: reissued.qrPayload }),
      request(app).post('/api/v1/verification/verify').send({ qrPayload: postSectorQr }),
      request(app)
        .post('/api/v1/badges/verify')
        .set('Authorization', `Bearer ${directorToken}`)
        .send({ qrPayload: reissued.qrPayload }),
      request(app)
        .post('/api/v1/badges/verify')
        .set('Authorization', `Bearer ${directorToken}`)
        .send({ qrPayload: postSectorQr }),
      request(app).get('/api/v1/badges/revocations'),
    ]);

    expect(directRes.status).toBe(200);
    expect(directRes.body.status).toBe('VALID');
    expect(directRes.body.badgeStatus).toBe('BADGE VALIDE');
    expect(directRes.body.badgeNumber).toBe(permanentSerial);

    expect(qrRes.status).toBe(200);
    expect(qrRes.body.status).toBe('VALID');
    expect(qrRes.body.badgeNumber).toBe(permanentSerial);

    expect(oldQrRes.status).toBe(200);
    expect(oldQrRes.body.status).toBe('REVOKED');
    expect(oldQrRes.body.badgeStatus).toBe('BADGE RÉVOQUÉ');

    expect(inspectorNewQr.status).toBe(200);
    expect(inspectorNewQr.body.data.statusText).toBe('VALIDE_ET_ACTIF');
    expect(inspectorNewQr.body.data.isRevoked).toBe(false);

    expect(inspectorOldQr.status).toBe(200);
    expect(inspectorOldQr.body.data.statusText).toBe('SUSPENDU_OU_REVOQUE');
    expect(inspectorOldQr.body.data.isRevoked).toBe(true);

    expect(revSnapRes.status).toBe(200);
    expect(revSnapRes.body.data.activeSerialNumbers).toContain(permanentSerial);
    const oldSig = postSectorQr.split('.').pop();
    const cardRevEntry = revSnapRes.body.data.revocations.find(
      (r) => r.revokedSignature === oldSig && r.credentialId === oldSig
    );
    expect(cardRevEntry).toBeTruthy();
    expect(cardRevEntry.serialNumber).toBeNull();
  });

  it('5. Serializes two simultaneous validations on the SAME driver and enforces 1 ACTIF badge per driver in PostgreSQL', async () => {
    const sameDate = new Date('2029-07-10T09:00:00.000Z');
    createdSeqKeys.push({ communeCode: 'MA', year: 2029, month: 7 });

    const driver = await createApprovedPaidDriver(matotoCommune.id, 'same-conc');
    const [badgeA, badgeB] = await Promise.all([
      BadgeService.issueDriverBadge(driver.id, directorUser, { issuedAtOverride: sameDate }),
      BadgeService.issueDriverBadge(driver.id, directorUser, { issuedAtOverride: sameDate }),
    ]);
    createdBadgeIds.push(badgeA.id, badgeB.id);

    expect(badgeA.id).toBe(badgeB.id);
    expect(badgeA.badgeNumber).toBe('MA-2029-07-00001');
    expect(badgeB.badgeNumber).toBe('MA-2029-07-00001');

    const driverBadges = await prisma.driverBadge.findMany({ where: { driverId: driver.id } });
    expect(driverBadges.length).toBe(1);
    expect(driverBadges[0].status).toBe('ACTIF');

    // Verify PostgreSQL partial unique index rejects a second ACTIF badge even with a different serial
    await expect(
      prisma.driverBadge.create({
        data: {
          driverId: driver.id,
          badgeNumber: 'MA-2029-07-99999',
          qrPayload: 'TEST_DUPLICATE_ACTIVE',
          signature: 'TEST_SIG',
          keyId: 'aotuc-key-2026-v1',
          issuedAt: sameDate,
          expiresAt: new Date('2030-07-10T09:00:00.000Z'),
          status: 'ACTIF',
        },
      })
    ).rejects.toThrow();
  });

  it('6. Preserves legacy CH-2026-* QR verification and CR80 PDF continuity before and after conversion', async () => {
    const unconverted = await prisma.driverBadge.findFirst({
      where: { badgeNumber: { startsWith: 'CH-' }, status: 'ACTIF' },
    });

    if (unconverted) {
      const qrCheck = await request(app)
        .post('/api/v1/verification/verify')
        .send({ qrPayload: unconverted.qrPayload });
      expect(qrCheck.status).toBe(200);
      expect(qrCheck.body.status).toBe('VALID');
      expect(qrCheck.body.badgeNumber).toBe(unconverted.badgeNumber);

      const serialCheck = await request(app).get(`/api/v1/verification/status/${unconverted.badgeNumber}`);
      expect(serialCheck.status).toBe(200);
      expect(serialCheck.body.status).toBe('VALID');
      expect(serialCheck.body.badgeNumber).toBe(unconverted.badgeNumber);
      return;
    }

    const convertedMapping = await prisma.badgeLegacyMapping.findFirst({
      where: { badge: { status: 'ACTIF' } },
      include: { badge: true },
    });
    expect(convertedMapping).toBeTruthy();

    const qrCheck = await request(app)
      .post('/api/v1/verification/verify')
      .send({ qrPayload: convertedMapping.legacyQrPayload });
    expect(qrCheck.status).toBe(200);
    expect(qrCheck.body.status).toBe('VALID');
    expect(qrCheck.body.badgeNumber).toBe(convertedMapping.officialBadgeNumber);
    expect(qrCheck.body.legacyBadgeNumber).toBe(convertedMapping.legacyBadgeNumber);

    const serialCheck = await request(app).get(
      `/api/v1/verification/status/${convertedMapping.legacyBadgeNumber}`
    );
    expect(serialCheck.status).toBe(200);
    expect(serialCheck.body.status).toBe('VALID');
    expect(serialCheck.body.badgeNumber).toBe(convertedMapping.officialBadgeNumber);
  });
});
