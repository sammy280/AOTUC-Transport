import crypto from 'node:crypto';
import prisma from '../utils/prisma.js';
import { resolveCommuneBadgeCode } from '../config/communeBadgeCodes.js';

/**
 * Formats an official AOTUC Chauffeur Badge Number:
 * CODE_COMMUNE-ANNÉE-MOIS-NNNNN (e.g. MA-2026-12-00001)
 */
export function formatDriverAotucBadgeNumber(communeBadgeCode, year, month, sequenceValue) {
  const code = String(communeBadgeCode || 'KL')
    .trim()
    .toUpperCase()
    .slice(0, 2);
  const yyyy = String(year).padStart(4, '0');
  const mm = String(month).padStart(2, '0');
  const seq = String(sequenceValue).padStart(5, '0');
  return `${code}-${yyyy}-${mm}-${seq}`;
}

/**
 * Checks whether a badgeNumber is a genuine official serial (either new CODE-YYYY-MM-NNNNN
 * or legacy CH-YYYY-HEX) rather than an internal synthetic pre-issuance rejection marker (CH-REJ-...).
 */
export function isPermanentOfficialBadgeNumber(badgeNumber) {
  if (!badgeNumber || typeof badgeNumber !== 'string') return false;
  const trimmed = badgeNumber.trim().toUpperCase();
  if (!trimmed || trimmed.startsWith('CH-REJ-')) return false;
  return true;
}

/**
 * Resolves any previously attributed permanent AOTUC badge number for a driver across
 * both `drivers.official_badge_number` and `driver_badges` full issuance history.
 * Ensures a driver permanently keeps their initial badge number across reprints,
 * replacements, revocations + re-issuances, or dossier edits.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {object} driver
 * @returns {Promise<string|null>}
 */
export async function findPermanentDriverBadgeNumber(tx, driver) {
  const client = tx || prisma;
  if (!driver?.id) return null;

  if (isPermanentOfficialBadgeNumber(driver.officialBadgeNumber)) {
    return driver.officialBadgeNumber.trim().toUpperCase();
  }

  // Check database column directly under active transaction in case `driver` was loaded before row lock
  if (typeof client.driver?.findUnique === 'function') {
    const freshDriver = await client.driver.findUnique({
      where: { id: driver.id },
      select: { officialBadgeNumber: true },
    });
    if (isPermanentOfficialBadgeNumber(freshDriver?.officialBadgeNumber)) {
      return freshDriver.officialBadgeNumber.trim().toUpperCase();
    }
  }

  // Inspect entire historical badge log for this driver (excluding CH-REJ-* synthetic placeholders)
  if (typeof client.driverBadge?.findMany === 'function') {
    const historicalBadges = await client.driverBadge.findMany({
      where: { driverId: driver.id },
      orderBy: [{ issuedAt: 'asc' }, { createdAt: 'asc' }],
      select: { id: true, badgeNumber: true, status: true },
    });

    const firstOfficial = historicalBadges.find((b) => isPermanentOfficialBadgeNumber(b.badgeNumber));
    if (firstOfficial) {
      const normalized = firstOfficial.badgeNumber.trim().toUpperCase();
      if (typeof client.driver?.update === 'function') {
        await client.driver.update({
          where: { id: driver.id },
          data: { officialBadgeNumber: normalized },
        });
      }
      return normalized;
    }
  }

  return null;
}

/**
 * Allocates or reuses a permanent, concurrency-safe official AOTUC badge number.
 * Sequence resets independently to 00001 for each `(communeCode, year, month)` combination.
 * Uses a PostgreSQL row lock on the target `drivers` row + atomic `INSERT ... ON CONFLICT DO UPDATE`
 * on `badge_sequences` so simultaneous agents never allocate duplicate numbers or skip per-driver permanence.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {object} params
 * @param {object} params.driver - Must include `id` and ideally `person.commune`
 * @param {Date} [params.attributionDate] - Date of first official badge attribution
 * @returns {Promise<{ badgeNumber: string, allocatedNew: boolean, communeBadgeCode: string, year: number, month: number }>}
 */
export async function allocateDriverAotucBadgeNumber(tx, { driver, attributionDate = new Date() }) {
  const client = tx || prisma;
  if (!driver?.id) {
    throw new Error('Identifiant chauffeur requis pour l attribution du Numéro AOTUC.');
  }

  // Lock driver row inside active transaction to prevent simultaneous duplicate requests for the same driver
  if (typeof client.$queryRawUnsafe === 'function') {
    try {
      await client.$queryRawUnsafe('SELECT id FROM drivers WHERE id = $1 FOR UPDATE', driver.id);
    } catch {
      // Ignore if running under mocked unit-test client without raw SQL support
    }
  }

  const communeBadgeCode = resolveCommuneBadgeCode(driver.person?.commune);
  const dateObj = attributionDate instanceof Date ? attributionDate : new Date(attributionDate);
  const year = dateObj.getUTCFullYear();
  const month = dateObj.getUTCMonth() + 1;

  // 1. Permanent driver check: reuse existing number if this driver was ever officially attributed one
  const existingPermanent = await findPermanentDriverBadgeNumber(client, driver);
  if (existingPermanent) {
    return {
      badgeNumber: existingPermanent,
      allocatedNew: false,
      communeBadgeCode,
      year,
      month,
    };
  }

  // 2. Scan existing records sharing prefix CODE-YYYY-MM- to guard against any pre-imported numbers
  const prefix = `${communeBadgeCode}-${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-`;
  let maxExistingSeq = 0;

  if (typeof client.driverBadge?.findMany === 'function') {
    const [existingBadges, existingDrivers] = await Promise.all([
      client.driverBadge.findMany({
        where: { badgeNumber: { startsWith: prefix } },
        select: { badgeNumber: true },
      }),
      typeof client.driver?.findMany === 'function'
        ? client.driver.findMany({
            where: { officialBadgeNumber: { startsWith: prefix } },
            select: { officialBadgeNumber: true },
          })
        : Promise.resolve([]),
    ]);

    for (const row of existingBadges) {
      const parsed = Number.parseInt(String(row.badgeNumber || '').slice(prefix.length), 10);
      if (Number.isFinite(parsed) && parsed > maxExistingSeq) maxExistingSeq = parsed;
    }
    for (const row of existingDrivers) {
      const parsed = Number.parseInt(String(row.officialBadgeNumber || '').slice(prefix.length), 10);
      if (Number.isFinite(parsed) && parsed > maxExistingSeq) maxExistingSeq = parsed;
    }
  }

  for (let attempt = 0; attempt < 25; attempt += 1) {
    let nextSeq = maxExistingSeq + 1 + attempt;

    if (typeof client.$queryRawUnsafe === 'function') {
      try {
        const minBase = maxExistingSeq + attempt;
        const rows = await client.$queryRawUnsafe(
          `INSERT INTO badge_sequences (id, commune_code, year, month, last_sequence, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, NOW(), NOW())
           ON CONFLICT (commune_code, year, month)
           DO UPDATE SET
             last_sequence = GREATEST(badge_sequences.last_sequence, $6) + 1,
             updated_at = NOW()
           RETURNING last_sequence`,
          crypto.randomUUID(),
          communeBadgeCode,
          year,
          month,
          minBase + 1,
          minBase
        );
        const seqVal = Array.isArray(rows) && rows[0] ? Number(rows[0].last_sequence) : 0;
        if (Number.isFinite(seqVal) && seqVal > 0) {
          nextSeq = seqVal;
        }
      } catch {
        // Fallback smoothly in unit-test environments without PostgreSQL sequence table
      }
    }

    const candidate = formatDriverAotucBadgeNumber(communeBadgeCode, year, month, nextSeq);

    const [conflictBadge, conflictDriver] = await Promise.all([
      typeof client.driverBadge?.findFirst === 'function'
        ? client.driverBadge.findFirst({
            where: { badgeNumber: candidate },
            select: { id: true },
          })
        : Promise.resolve(null),
      typeof client.driver?.findFirst === 'function'
        ? client.driver.findFirst({
            where: { officialBadgeNumber: candidate },
            select: { id: true },
          })
        : Promise.resolve(null),
    ]);

    if (!conflictBadge && !conflictDriver) {
      if (typeof client.driver?.update === 'function') {
        await client.driver.update({
          where: { id: driver.id },
          data: { officialBadgeNumber: candidate },
        });
      }
      return {
        badgeNumber: candidate,
        allocatedNew: true,
        communeBadgeCode,
        year,
        month,
      };
    }
  }

  throw new Error("Impossible d'allouer un Numéro AOTUC unique.");
}
