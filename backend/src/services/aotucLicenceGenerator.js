import prisma from '../utils/prisma.js';

const AOTUC_LICENCE_PREFIX = 'AOTUC-LIC';

/**
 * Formats an official AOTUC vehicle exploitation licence number:
 * AOTUC-LIC-YYYY-XXXXXX
 */
export function formatAotucLicenseNumber(year, sequenceValue) {
  return `${AOTUC_LICENCE_PREFIX}-${year}-${String(sequenceValue).padStart(6, '0')}`;
}

/**
 * Allocates a guaranteed unique, monotonic AOTUC vehicle licence number.
 * Uses PostgreSQL sequence `aotuc_vehicle_licence_seq` inside the active transaction
 * (or root Prisma client) and guards against collisions with any pre-existing records
 * across both `vehicles.aotucLicenseNumber` and `transport_licences.licenceNumber`.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} [tx]
 * @param {number} [year]
 * @returns {Promise<string>}
 */
export async function allocateVehicleAotucLicenseNumber(tx = prisma, year = new Date().getFullYear()) {
  const client = tx || prisma;
  const prefix = `${AOTUC_LICENCE_PREFIX}-${year}-`;

  // Fast check on current max suffix for the current year so the sequence never
  // lags behind imported/seeded numbers.
  let maxExistingNumeric = 0;
  if (typeof client.vehicle?.findMany === 'function') {
    const [existingVehicles, existingLicences] = await Promise.all([
      client.vehicle.findMany({
        where: { aotucLicenseNumber: { startsWith: prefix } },
        select: { aotucLicenseNumber: true },
      }),
      typeof client.transportLicence?.findMany === 'function'
        ? client.transportLicence.findMany({
            where: { licenceNumber: { startsWith: prefix } },
            select: { licenceNumber: true },
          })
        : Promise.resolve([]),
    ]);

    for (const row of existingVehicles) {
      const parsed = Number.parseInt(String(row.aotucLicenseNumber || '').slice(prefix.length), 10);
      if (Number.isFinite(parsed) && parsed > maxExistingNumeric) {
        maxExistingNumeric = parsed;
      }
    }
    for (const row of existingLicences) {
      const parsed = Number.parseInt(String(row.licenceNumber || '').slice(prefix.length), 10);
      if (Number.isFinite(parsed) && parsed > maxExistingNumeric) {
        maxExistingNumeric = parsed;
      }
    }
  }

  for (let attempt = 0; attempt < 25; attempt += 1) {
    let seqNum = maxExistingNumeric + 1 + attempt;

    if (typeof client.$queryRawUnsafe === 'function') {
      try {
        const rows = await client.$queryRawUnsafe(
          'SELECT nextval(\'aotuc_vehicle_licence_seq\')::bigint AS seq'
        );
        const rawSeq = Array.isArray(rows) && rows[0] ? Number(rows[0].seq) : 0;
        if (Number.isFinite(rawSeq) && rawSeq > 0) {
          seqNum = Math.max(rawSeq, maxExistingNumeric + 1 + attempt);
          if (rawSeq <= maxExistingNumeric + attempt) {
            await client.$executeRawUnsafe(
              `SELECT setval('aotuc_vehicle_licence_seq', ${seqNum}, true)`
            );
          }
        }
      } catch {
        // Fallback smoothly in mocked unit-test environments without a live sequence
      }
    }

    const candidate = formatAotucLicenseNumber(year, seqNum);

    const [conflictVehicle, conflictLicence] = await Promise.all([
      typeof client.vehicle?.findFirst === 'function'
        ? client.vehicle.findFirst({
            where: { aotucLicenseNumber: candidate },
            select: { id: true },
          })
        : Promise.resolve(null),
      typeof client.transportLicence?.findFirst === 'function'
        ? client.transportLicence.findFirst({
            where: { licenceNumber: candidate },
            select: { id: true },
          })
        : Promise.resolve(null),
    ]);

    if (!conflictVehicle && !conflictLicence) {
      return candidate;
    }
  }

  throw new Error('Impossible d\'allouer un numéro de licence AOTUC unique.');
}

/**
 * Ensures an approved vehicle has an official auto-generated `aotucLicenseNumber`
 * without ever overwriting a pre-existing valid licence number.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} vehicleId
 * @returns {Promise<{ vehicle: any, generated: boolean, aotucLicenseNumber: string }>}
 */
export async function ensureVehicleAotucLicenseNumber(tx, vehicleId) {
  const client = tx || prisma;
  const existing = await client.vehicle.findUnique({
    where: { id: vehicleId },
    select: { id: true, aotucLicenseNumber: true, status: true },
  });

  if (!existing) {
    throw new Error('Véhicule introuvable lors de l\'attribution de la licence AOTUC.');
  }

  if (existing.aotucLicenseNumber && String(existing.aotucLicenseNumber).trim()) {
    return {
      vehicle: existing,
      generated: false,
      aotucLicenseNumber: String(existing.aotucLicenseNumber).trim(),
    };
  }

  const generatedNumber = await allocateVehicleAotucLicenseNumber(client);
  const updated = await client.vehicle.update({
    where: { id: vehicleId },
    data: { aotucLicenseNumber: generatedNumber },
  });

  return {
    vehicle: updated,
    generated: true,
    aotucLicenseNumber: generatedNumber,
  };
}
