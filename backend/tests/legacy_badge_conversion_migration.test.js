import crypto from 'node:crypto';
import request from 'supertest';
import { jest } from '@jest/globals';
import jwt from 'jsonwebtoken';
import app from '../src/app.js';
import config from '../src/config/index.js';
import prisma from '../src/utils/prisma.js';
import BadgeService from '../src/modules/badges/badge.service.js';
import CryptoSignatureService from '../src/services/cryptoSignatureService.js';
import { runLegacyBadgeConversionMigration } from '../scripts/migrate_existing_badges_to_official.js';

describe('AOTUC — Non-Destructive Legacy CH-* to Official Numbering Conversion & QR Continuity', () => {
  jest.setTimeout(90000);

  let directorUser;
  let directorToken;
  let matotoCommune;
  const suffix = Date.now().toString().slice(-6);
  const createdDriverIds = [];
  const createdPersonIds = [];
  const createdBadgeIds = [];

  async function createSyntheticLegacyDriver({ communeId, tag, issuedAt, ninePart = true }) {
    const uniq = `${suffix}-${tag}-${crypto.randomBytes(2).toString('hex')}`;
    const person = await prisma.person.create({
      data: {
        firstName: 'Legacy',
        lastName: `Test_${uniq}`,
        nin: `NIN-LEG-${uniq}`,
        phoneNumber: `+224688${Math.floor(100000 + Math.random() * 899999)}`,
        communeId,
      },
    });
    createdPersonIds.push(person.id);

    const driver = await prisma.driver.create({
      data: {
        personId: person.id,
        drivingLicenseNumber: `DL-LEG-${uniq}`,
        licenseCategory: 'B',
        transportSector: 'TAXI',
        licenseExpirationDate: new Date('2030-01-01'),
        status: 'ACTIF',
        isPaymentConfirmed: true,
      },
    });
    createdDriverIds.push(driver.id);

    const legacySerial = `CH-2026-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const expiresAt = new Date(issuedAt.getTime());
    expiresAt.setFullYear(expiresAt.getFullYear() + 1);

    const dataHash = ninePart
      ? CryptoSignatureService.computeBadgeDataHash({
          driverId: driver.id,
          badgeNumber: legacySerial,
          licenseNumber: driver.drivingLicenseNumber,
          sectorCode: 'TAXI',
        })
      : null;

    const signed = CryptoSignatureService.signCredential({
      credentialId: legacySerial,
      type: 'DRIVER_BADGE',
      targetId: driver.id,
      issuedAt,
      expiresAt,
      dataHash,
    });

    const badge = await prisma.driverBadge.create({
      data: {
        driverId: driver.id,
        badgeNumber: legacySerial,
        qrPayload: signed.qrPayload,
        signature: signed.signature,
        keyId: signed.keyId,
        issuedAt,
        expiresAt,
        status: 'ACTIF',
        isPaymentConfirmed: true,
      },
    });
    await prisma.driver.update({
      where: { id: driver.id },
      data: { officialBadgeNumber: legacySerial },
    });
    createdBadgeIds.push(badge.id);

    return { person, driver, badge, legacySerial, legacySigned: signed };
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
    matotoCommune = await prisma.commune.findFirst({ where: { code: 'MTT' } });
  });

  afterAll(async () => {
    try {
      if (createdBadgeIds.length > 0) {
        await prisma.credentialRevocation.deleteMany({
          where: { credentialId: { in: createdBadgeIds } },
        });
        await prisma.badgeLegacyMapping.deleteMany({
          where: { badgeId: { in: createdBadgeIds } },
        });
        await prisma.driverBadge.deleteMany({
          where: { id: { in: createdBadgeIds } },
        });
      }
      if (createdDriverIds.length > 0) {
        await prisma.auditLog.deleteMany({
          where: { targetRecordId: { in: createdDriverIds } },
        });
        await prisma.badgeLegacyMapping.deleteMany({
          where: { driverId: { in: createdDriverIds } },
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
      await prisma.badgeSequence.deleteMany({
        where: { year: 2027, month: 10 },
      });
    } finally {
      await prisma.$disconnect();
    }
  });

  it('1. Preserves atomic rollback on error & zero writes in --dry-run', async () => {
    const legDate = new Date('2027-10-05T10:00:00.000Z');
    const unassigned = await createSyntheticLegacyDriver({
      communeId: null,
      tag: 'rollback',
      issuedAt: legDate,
      ninePart: false,
    });

    // Strict-communes mode fails on unassigned commune after pre-flight and rolls back cleanly
    await expect(
      runLegacyBadgeConversionMigration({
        execute: true,
        strictCommunes: true,
      })
    ).rejects.toThrow(/commune_id/i);

    const untouchedBadge = await prisma.driverBadge.findUnique({ where: { id: unassigned.badge.id } });
    const mapping = await prisma.badgeLegacyMapping.findUnique({ where: { badgeId: unassigned.badge.id } });
    expect(untouchedBadge.badgeNumber).toBe(unassigned.legacySerial);
    expect(mapping).toBeNull();

    // Clean up temporary unassigned fixture before dry-run/execute tests
    await prisma.driverBadge.delete({ where: { id: unassigned.badge.id } });
    await prisma.driver.delete({ where: { id: unassigned.driver.id } });
    await prisma.person.delete({ where: { id: unassigned.person.id } });
  });

  it('2. Converts 8-part & 9-part legacy badges idempotently, preserves exact archived QRs, generates valid new QRs & PDFs, and enforces revocation/replacement on BOTH QRs', async () => {
    const octDate1 = new Date('2027-10-12T08:00:00.000Z');
    const octDate2 = new Date('2027-10-14T08:00:00.000Z');

    const cardA = await createSyntheticLegacyDriver({
      communeId: matotoCommune.id,
      tag: 'conv-a',
      issuedAt: octDate1,
      ninePart: false, // 8-part legacy QR
    });
    const cardB = await createSyntheticLegacyDriver({
      communeId: matotoCommune.id,
      tag: 'conv-b',
      issuedAt: octDate2,
      ninePart: true, // 9-part legacy QR
    });

    // Dry-run does not modify DB
    const dryReport = await runLegacyBadgeConversionMigration({ execute: false });
    const dryA = dryReport.conversions.find((c) => c.badgeId === cardA.badge.id);
    const dryB = dryReport.conversions.find((c) => c.badgeId === cardB.badge.id);
    expect(dryA.officialBadgeNumber).toBe('MA-2027-10-00001');
    expect(dryB.officialBadgeNumber).toBe('MA-2027-10-00002');
    expect(await prisma.badgeLegacyMapping.findUnique({ where: { badgeId: cardA.badge.id } })).toBeNull();

    // Execute atomically
    const execReport = await runLegacyBadgeConversionMigration({ execute: true });
    const convA = execReport.conversions.find((c) => c.badgeId === cardA.badge.id);
    const convB = execReport.conversions.find((c) => c.badgeId === cardB.badge.id);
    expect(convA.officialBadgeNumber).toBe('MA-2027-10-00001');
    expect(convB.officialBadgeNumber).toBe('MA-2027-10-00002');

    // Idempotent second execution -> skips already converted badges cleanly
    const secondRun = await runLegacyBadgeConversionMigration({ execute: true });
    expect(secondRun.eligibleCount).toBe(0);

    // Check DB consistency between drivers & driver_badges + verbatim legacy archiving
    const [freshBadgeA, freshDriverA, mapA, freshBadgeB, mapB] = await Promise.all([
      prisma.driverBadge.findUnique({ where: { id: cardA.badge.id } }),
      prisma.driver.findUnique({ where: { id: cardA.driver.id } }),
      prisma.badgeLegacyMapping.findUnique({ where: { badgeId: cardA.badge.id } }),
      prisma.driverBadge.findUnique({ where: { id: cardB.badge.id } }),
      prisma.badgeLegacyMapping.findUnique({ where: { badgeId: cardB.badge.id } }),
    ]);

    expect(freshDriverA.officialBadgeNumber).toBe('MA-2027-10-00001');
    expect(freshBadgeA.badgeNumber).toBe('MA-2027-10-00001');
    expect(freshBadgeA.issuedAt.toISOString()).toBe(octDate1.toISOString());
    expect(freshBadgeA.qrPayload).not.toBe(cardA.badge.qrPayload);
    expect(mapA.legacyBadgeNumber).toBe(cardA.legacySerial);
    expect(mapA.legacyQrPayload).toBe(cardA.badge.qrPayload);
    expect(mapA.legacySignature).toBe(cardA.badge.signature);
    expect(mapA.legacyDataHash).toBeNull();

    expect(freshBadgeB.badgeNumber).toBe('MA-2027-10-00002');
    expect(mapB.legacyDataHash).toHaveLength(16);

    // Verify BOTH old CH-* QR (8-part & 9-part) AND new MA-2027-10-* QR validate as BADGE VALIDE showing new number
    for (const [card, officialSerial, convertedBadge] of [
      [cardA, 'MA-2027-10-00001', freshBadgeA],
      [cardB, 'MA-2027-10-00002', freshBadgeB],
    ]) {
      const [oldPublic, newPublic, serialLegacy, serialOfficial, oldBadgeApi, newBadgeApi] =
        await Promise.all([
          request(app).post('/api/v1/verification/verify').send({ qrPayload: card.badge.qrPayload }),
          request(app).post('/api/v1/verification/verify').send({ qrPayload: convertedBadge.qrPayload }),
          request(app).get(`/api/v1/verification/status/${card.legacySerial}`),
          request(app).get(`/api/v1/verification/status/${officialSerial}`),
          request(app).post('/api/v1/badges/verify').send({ qrPayload: card.badge.qrPayload }),
          request(app).post('/api/v1/badges/verify').send({ qrPayload: convertedBadge.qrPayload }),
        ]);

      expect(oldPublic.status).toBe(200);
      expect(oldPublic.body.status).toBe('VALID');
      expect(oldPublic.body.badgeStatus).toBe('BADGE VALIDE');
      expect(oldPublic.body.badgeNumber).toBe(officialSerial);
      expect(oldPublic.body.legacyBadgeNumber).toBe(card.legacySerial);

      expect(newPublic.status).toBe(200);
      expect(newPublic.body.status).toBe('VALID');
      expect(newPublic.body.badgeNumber).toBe(officialSerial);

      expect(serialLegacy.body.status).toBe('VALID');
      expect(serialLegacy.body.badgeNumber).toBe(officialSerial);
      expect(serialOfficial.body.status).toBe('VALID');
      expect(serialOfficial.body.badgeNumber).toBe(officialSerial);

      expect(oldBadgeApi.body.data.statusText).toBe('VALIDE_ET_ACTIF');
      expect(newBadgeApi.body.data.statusText).toBe('VALIDE_ET_ACTIF');
    }

    // Verify PDF CR80 generation serves new number
    const pdfRes = await request(app)
      .get(`/api/v1/badges/${cardA.badge.id}/pdf`)
      .set('Authorization', `Bearer ${directorToken}`);
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.body.slice(0, 5).toString('utf8')).toBe('%PDF-');

    // Tampered legacy QR MUST fail
    const fakeLegacyQr = cardB.badge.qrPayload.replace(cardB.driver.id.slice(0, 6), 'ffffff');
    const tamperedRes = await request(app)
      .post('/api/v1/verification/verify')
      .send({ qrPayload: fakeLegacyQr });
    expect(tamperedRes.body.isAuthentic).toBe(false);
    expect(tamperedRes.body.status).toBe('INVALID_SIGNATURE');

    // Case A: REVOKE converted Card A -> BOTH old CH-* QR AND new MA-* QR MUST be REVOKED (never valid!)
    await BadgeService.rejectDriverBadge(cardA.driver.id, 'Retrait définitif test audit conversion.', directorUser);
    const [revOldPublic, revNewPublic, revOldApi, revNewApi, revFeedRes] = await Promise.all([
      request(app).post('/api/v1/verification/verify').send({ qrPayload: cardA.badge.qrPayload }),
      request(app).post('/api/v1/verification/verify').send({ qrPayload: freshBadgeA.qrPayload }),
      request(app).post('/api/v1/badges/verify').send({ qrPayload: cardA.badge.qrPayload }),
      request(app).post('/api/v1/badges/verify').send({ qrPayload: freshBadgeA.qrPayload }),
      request(app).get('/api/v1/badges/revocations'),
    ]);

    expect(revOldPublic.body.status).toBe('REVOKED');
    expect(revOldPublic.body.badgeStatus).toBe('BADGE RÉVOQUÉ');
    expect(revNewPublic.body.status).toBe('REVOKED');
    expect(revNewPublic.body.badgeStatus).toBe('BADGE RÉVOQUÉ');
    expect(revOldApi.body.data.isRevoked).toBe(true);
    expect(revNewApi.body.data.isRevoked).toBe(true);
    expect(
      revFeedRes.body.data.revocations.some(
        (r) => r.legacySignature === cardA.badge.signature && r.legacyBadgeNumber === cardA.legacySerial
      )
    ).toBe(true);

    // Case B: REPLACE converted Card B (forceReissue) -> keeps permanent MA-2027-10-00002,
    // old CH-* QR & old converted QR are REVOKED while ONLY the replacement ACTIF QR validates!
    const replacedB = await BadgeService.issueDriverBadge(cardB.driver.id, directorUser, {
      forceReissue: true,
    });
    createdBadgeIds.push(replacedB.id);
    expect(replacedB.id).not.toBe(cardB.badge.id);
    expect(replacedB.badgeNumber).toBe('MA-2027-10-00002');

    const [repLegacyQr, repConvertedQr, repNewActiveQr, repFeedRes] = await Promise.all([
      request(app).post('/api/v1/verification/verify').send({ qrPayload: cardB.badge.qrPayload }),
      request(app).post('/api/v1/verification/verify').send({ qrPayload: freshBadgeB.qrPayload }),
      request(app).post('/api/v1/verification/verify').send({ qrPayload: replacedB.qrPayload }),
      request(app).get('/api/v1/badges/revocations'),
    ]);

    expect(repLegacyQr.body.status).toBe('REVOKED');
    expect(repLegacyQr.body.badgeStatus).toBe('BADGE RÉVOQUÉ');
    expect(repConvertedQr.body.status).toBe('REVOKED');
    expect(repConvertedQr.body.badgeStatus).toBe('BADGE RÉVOQUÉ');
    expect(repNewActiveQr.body.status).toBe('VALID');
    expect(repNewActiveQr.body.badgeStatus).toBe('BADGE VALIDE');
    expect(repNewActiveQr.body.badgeNumber).toBe('MA-2027-10-00002');
    expect(repFeedRes.body.data.activeSerialNumbers).toContain('MA-2027-10-00002');
    expect(
      repFeedRes.body.data.revocations.some(
        (r) =>
          r.revokedSignature === freshBadgeB.signature &&
          r.legacySignature === cardB.badge.signature &&
          r.serialNumber === null
      )
    ).toBe(true);
  });
});
