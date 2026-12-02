import crypto from 'node:crypto';
import prisma from '../src/utils/prisma.js';
import CryptoSignatureService from '../src/services/cryptoSignatureService.js';
import {
  AOTUC_BADGE_NUMBER_REGEX,
  resolveCommuneBadgeCode,
} from '../src/config/communeBadgeCodes.js';
import { resolveDriverTransportSector } from '../src/config/sectorColors.js';
import {
  formatDriverAotucBadgeNumber,
  isPermanentOfficialBadgeNumber,
} from '../src/services/aotucBadgeNumberGenerator.js';

function extractLegacyDataHash(qrPayload) {
  const parts = String(qrPayload || '').trim().split('.');
  if (parts.length === 9 && /^[a-f0-9]{8,64}$/i.test(parts[7] || '')) {
    return parts[7].toLowerCase();
  }
  return null;
}

/**
 * Computes the deterministic conversion plan for all non-official (legacy CH-*) badges
 * and executes it inside a single atomic PostgreSQL transaction when `execute = true`.
 *
 * @param {object} options
 * @param {boolean} [options.execute=false]
 * @param {string} [options.fallbackCommune='KL']
 * @param {boolean} [options.strictCommunes=false]
 * @param {import('@prisma/client').PrismaClient} [options.prismaClient]
 */
export async function runLegacyBadgeConversionMigration({
  execute = false,
  fallbackCommune = 'KL',
  strictCommunes = false,
  prismaClient = prisma,
} = {}) {
  const normalizedFallback = resolveCommuneBadgeCode(fallbackCommune || 'KL');

  const runner = async (tx) => {
    // 1. Pre-flight structural consistency & duplicate checks
    if (typeof tx.$queryRawUnsafe === 'function') {
      const [dupActive, dupDrivers, dupLegacyNumbers, dupLegacyQrs] = await Promise.all([
        tx.$queryRawUnsafe(
          `SELECT driver_id, COUNT(*)::int AS cnt FROM driver_badges WHERE status = 'ACTIF' GROUP BY driver_id HAVING COUNT(*) > 1`
        ),
        tx.$queryRawUnsafe(
          `SELECT official_badge_number, COUNT(*)::int AS cnt FROM drivers WHERE official_badge_number IS NOT NULL GROUP BY official_badge_number HAVING COUNT(*) > 1`
        ),
        tx.$queryRawUnsafe(
          `SELECT legacy_badge_number, COUNT(*)::int AS cnt FROM badge_legacy_mappings GROUP BY legacy_badge_number HAVING COUNT(*) > 1`
        ),
        tx.$queryRawUnsafe(
          `SELECT legacy_qr_payload, COUNT(*)::int AS cnt FROM badge_legacy_mappings GROUP BY legacy_qr_payload HAVING COUNT(*) > 1`
        ),
      ]);

      if (dupActive.length > 0) {
        throw new Error(`Doublon ACTIF détecté dans driver_badges: ${JSON.stringify(dupActive)}`);
      }
      if (dupDrivers.length > 0) {
        throw new Error(`Doublon official_badge_number détecté: ${JSON.stringify(dupDrivers)}`);
      }
      if (dupLegacyNumbers.length > 0 || dupLegacyQrs.length > 0) {
        throw new Error('Doublons détectés dans badge_legacy_mappings.');
      }

      // Acquire table/row serialization lock during live execution
      if (execute) {
        await tx.$queryRawUnsafe('LOCK TABLE driver_badges, badge_legacy_mappings, badge_sequences IN SHARE ROW EXCLUSIVE MODE');
      }
    }

    // 2. Load all driver_badges ordered deterministically by earliest issuance date
    const allBadges = await tx.driverBadge.findMany({
      include: {
        legacyMapping: true,
        driver: {
          include: {
            person: {
              include: { commune: true },
            },
          },
        },
      },
      orderBy: [{ issuedAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    });

    // Track already-existing official sequence ceilings in drivers, driver_badges, and badge_sequences
    const existingSeqRows = await tx.badgeSequence.findMany();
    const maxSeqByBucket = new Map();

    const bumpBucketMax = (communeCode, year, month, val) => {
      const key = `${communeCode}|${year}|${month}`;
      const cur = maxSeqByBucket.get(key) || 0;
      if (val > cur) maxSeqByBucket.set(key, val);
    };

    for (const seqRow of existingSeqRows) {
      bumpBucketMax(seqRow.communeCode, seqRow.year, seqRow.month, Number(seqRow.lastSequence) || 0);
    }

    const usedOfficialNumbers = new Set();
    const registerExistingOfficial = (serial) => {
      if (!serial || !AOTUC_BADGE_NUMBER_REGEX.test(serial.trim())) return;
      const upper = serial.trim().toUpperCase();
      usedOfficialNumbers.add(upper);
      const parts = upper.split('-');
      const seqNum = Number.parseInt(parts[3], 10);
      if (Number.isFinite(seqNum)) {
        bumpBucketMax(parts[0], Number.parseInt(parts[1], 10), Number.parseInt(parts[2], 10), seqNum);
      }
    };

    const allDrivers = await tx.driver.findMany({
      select: { id: true, officialBadgeNumber: true },
    });
    for (const d of allDrivers) registerExistingOfficial(d.officialBadgeNumber);
    for (const b of allBadges) registerExistingOfficial(b.badgeNumber);

    // 3. Identify legacy badges needing conversion (idempotent: skip official formats, CH-REJ-*, and already mapped rows)
    const eligibleLegacyBadges = allBadges.filter((b) => {
      if (b.legacyMapping) return false;
      if (!isPermanentOfficialBadgeNumber(b.badgeNumber)) return false;
      if (AOTUC_BADGE_NUMBER_REGEX.test(b.badgeNumber.trim())) return false;
      return true;
    });

    // Preserve one permanent official number per driver across multiple historical cards if any
    const assignedOfficialByDriver = new Map();
    for (const d of allDrivers) {
      if (d.officialBadgeNumber && AOTUC_BADGE_NUMBER_REGEX.test(d.officialBadgeNumber.trim())) {
        assignedOfficialByDriver.set(d.id, d.officialBadgeNumber.trim().toUpperCase());
      }
    }

    const conversionPlan = [];
    const sequenceUpdates = new Map();
    const actorUser = execute
      ? await tx.user.findFirst({
          where: { isActive: true },
          orderBy: { createdAt: 'asc' },
          select: { id: true },
        })
      : null;

    for (const badge of eligibleLegacyBadges) {
      const driver = badge.driver;
      const person = driver?.person;
      const hasRealCommune = Boolean(person?.commune);
      if (!hasRealCommune && strictCommunes) {
        throw new Error(
          `Chauffeur sans commune_id en mode strict (${badge.badgeNumber} / ${person?.firstName} ${person?.lastName})`
        );
      }

      const communeBadgeCode = hasRealCommune
        ? resolveCommuneBadgeCode(person.commune)
        : normalizedFallback;
      const isProvisionalCommune = !hasRealCommune;

      const issuedDate = badge.issuedAt instanceof Date ? badge.issuedAt : new Date(badge.issuedAt);
      const year = issuedDate.getUTCFullYear();
      const month = issuedDate.getUTCMonth() + 1;
      const bucketKey = `${communeBadgeCode}|${year}|${month}`;

      let officialBadgeNumber = assignedOfficialByDriver.get(driver.id) || null;
      if (!officialBadgeNumber) {
        let nextSeq = (maxSeqByBucket.get(bucketKey) || 0) + 1;
        let candidate = formatDriverAotucBadgeNumber(communeBadgeCode, year, month, nextSeq);
        while (usedOfficialNumbers.has(candidate)) {
          nextSeq += 1;
          candidate = formatDriverAotucBadgeNumber(communeBadgeCode, year, month, nextSeq);
        }
        officialBadgeNumber = candidate;
        usedOfficialNumbers.add(officialBadgeNumber);
        bumpBucketMax(communeBadgeCode, year, month, nextSeq);
        assignedOfficialByDriver.set(driver.id, officialBadgeNumber);
        sequenceUpdates.set(bucketKey, {
          communeCode: communeBadgeCode,
          year,
          month,
          lastSequence: maxSeqByBucket.get(bucketKey),
        });
      }

      const sector = resolveDriverTransportSector(driver);
      const dataHash = CryptoSignatureService.computeBadgeDataHash({
        driverId: driver.id,
        badgeNumber: officialBadgeNumber,
        licenseNumber: driver.drivingLicenseNumber,
        sectorCode: sector.code,
      });

      const signed = CryptoSignatureService.signCredential({
        credentialId: officialBadgeNumber,
        type: 'DRIVER_BADGE',
        targetId: driver.id,
        issuedAt: badge.issuedAt,
        expiresAt: badge.expiresAt,
        dataHash,
      });

      conversionPlan.push({
        badgeId: badge.id,
        driverId: driver.id,
        driverName: `${person?.firstName || ''} ${person?.lastName || ''}`.trim(),
        communeName: person?.commune?.name || null,
        communeBadgeCode,
        isProvisionalCommune,
        legacyBadgeNumber: badge.badgeNumber,
        officialBadgeNumber,
        status: badge.status,
        issuedAt: issuedDate.toISOString(),
        expiresAt: new Date(badge.expiresAt).toISOString(),
        legacyKeyId: badge.keyId,
        legacyDataHash: extractLegacyDataHash(badge.qrPayload),
        legacySignature: badge.signature,
        legacyQrPayload: badge.qrPayload,
        newQrPayload: signed.qrPayload,
        newSignature: signed.signature,
        newKeyId: signed.keyId,
      });

      if (execute) {
        // Archive immutable original legacy badge & QR verbatim before updating badge/driver
        await tx.badgeLegacyMapping.create({
          data: {
            driverId: driver.id,
            badgeId: badge.id,
            legacyBadgeNumber: badge.badgeNumber,
            officialBadgeNumber,
            legacyQrPayload: badge.qrPayload,
            legacySignature: badge.signature,
            legacyKeyId: badge.keyId,
            legacyDataHash: extractLegacyDataHash(badge.qrPayload),
            legacyIssuedAt: badge.issuedAt,
            legacyExpiresAt: badge.expiresAt,
            legacyCreatedAt: badge.createdAt,
            communeBadgeCode,
            isProvisionalCommune,
          },
        });

        await tx.driver.update({
          where: { id: driver.id },
          data: { officialBadgeNumber },
        });

        await tx.driverBadge.update({
          where: { id: badge.id },
          data: {
            badgeNumber: officialBadgeNumber,
            qrPayload: signed.qrPayload,
            signature: signed.signature,
            keyId: signed.keyId,
          },
        });

        if (actorUser?.id) {
          await tx.auditLog.create({
            data: {
              actorId: actorUser.id,
              action: 'DRIVER_BADGE_LEGACY_CONVERTED',
              targetModule: 'BADGES',
              targetRecordId: driver.id,
              reason: `Conversion officielle non destructive ${badge.badgeNumber} -> ${officialBadgeNumber}`,
              previousValues: {
                badgeId: badge.id,
                badgeNumber: badge.badgeNumber,
                qrPayload: badge.qrPayload,
                signature: badge.signature,
              },
              newValues: {
                badgeId: badge.id,
                officialBadgeNumber,
                qrPayload: signed.qrPayload,
                communeBadgeCode,
                isProvisionalCommune,
              },
            },
          });
        }
      }
    }

    if (execute) {
      for (const seqInfo of sequenceUpdates.values()) {
        await tx.$queryRawUnsafe(
          `INSERT INTO badge_sequences (id, commune_code, year, month, last_sequence, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, NOW(), NOW())
           ON CONFLICT (commune_code, year, month)
           DO UPDATE SET
             last_sequence = GREATEST(badge_sequences.last_sequence, $5),
             updated_at = NOW()`,
          crypto.randomUUID(),
          seqInfo.communeCode,
          seqInfo.year,
          seqInfo.month,
          seqInfo.lastSequence
        );
      }

      // Post-conversion consistency check inside the exact same transaction
      const remainingLegacy = await tx.driverBadge.count({
        where: { badgeNumber: { startsWith: 'CH-' }, NOT: { badgeNumber: { startsWith: 'CH-REJ-' } } },
      });
      if (remainingLegacy > 0) {
        throw new Error(`Post-check failed: ${remainingLegacy} CH-* badges still unconverted.`);
      }

      const mismatchedDrivers = await tx.$queryRawUnsafe(`
        SELECT db.id, db.badge_number, d.official_badge_number
        FROM driver_badges db
        JOIN drivers d ON d.id = db.driver_id
        WHERE db.status = 'ACTIF'
          AND (d.official_badge_number IS NULL OR d.official_badge_number <> db.badge_number)
      `);
      if (mismatchedDrivers.length > 0) {
        throw new Error(`Cohérence drivers/driver_badges rompue: ${JSON.stringify(mismatchedDrivers)}`);
      }
    }

    return {
      mode: execute ? 'EXECUTE' : 'DRY_RUN',
      totalBadgesInDb: allBadges.length,
      eligibleCount: conversionPlan.length,
      skippedAlreadyOfficialOrMapped: allBadges.length - eligibleLegacyBadges.length,
      provisionalCommuneCount: conversionPlan.filter((c) => c.isProvisionalCommune).length,
      sequenceBuckets: Array.from(sequenceUpdates.values()),
      conversions: conversionPlan,
    };
  };

  return await prismaClient.$transaction(runner, { maxWait: 15000, timeout: 60000 });
}

// CLI execution entrypoint
const isMain =
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());

if (isMain) {
  const args = process.argv.slice(2);
  const execute = args.includes('--execute');
  const dryRun = !execute;
  const strictCommunes = args.includes('--strict-communes');
  const fallbackArg = args.find((a) => a.startsWith('--fallback-commune='));
  const fallbackCommune = fallbackArg ? fallbackArg.split('=')[1] : 'KL';

  runLegacyBadgeConversionMigration({
    execute: !dryRun,
    fallbackCommune,
    strictCommunes,
  })
    .then(async (report) => {
      console.log(JSON.stringify(report, null, 2));
      await prisma.$disconnect();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error('Migration failed (rolled back):', err);
      await prisma.$disconnect();
      process.exit(1);
    });
}
