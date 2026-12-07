/**
 * AOTUC-TRANSPORT — Test Data Cleanup Plan & Dry-Run Inspector
 *
 * Strictly READ-ONLY unless invoked explicitly with BOTH `--execute` AND `--confirm=SUPPRIMER`.
 * Uses ITGlobalDataService (never raw SQL) so every deletion inspects dependencies,
 * uses DELETE_DEPENDENCIES cleanly, preserves shared entities/communes/roles/admins,
 * and records immutable ItSecurityTrace entries.
 */

import dotenv from 'dotenv';
import prisma from '../src/utils/prisma.js';
import ITGlobalDataService from '../src/modules/it/itGlobalData.service.js';

dotenv.config();

async function buildCleanupInventory() {
  const [
    communesCount,
    rolesCount,
    usersCount,
    itUsers,
    archivedDrivers,
    archivedVehicles,
    archivedOwners,
    badgesCount,
    licencesCount,
    valReqCount,
    valStepCount,
    vehAssignCount,
    fieldInspCount,
    docsCount,
    securityTracesCount,
  ] = await Promise.all([
    prisma.commune.count(),
    prisma.role.count(),
    prisma.user.count(),
    prisma.user.findMany({
      where: { roles: { some: { role: { name: { in: ['IT', 'SUPER_ADMIN'] } } } } },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        isActive: true,
        isArchived: true,
        roles: { select: { role: { select: { name: true } } } },
      },
    }),
    prisma.driver.findMany({
      where: { isArchived: true },
      select: { id: true, personId: true, officialBadgeNumber: true },
    }),
    prisma.vehicle.findMany({
      where: { isArchived: true },
      select: { id: true, plateNumber: true, ownerId: true },
    }),
    prisma.owner.findMany({
      where: { isArchived: true },
      select: { id: true, personId: true },
    }),
    prisma.driverBadge.count(),
    prisma.transportLicence.count(),
    prisma.validationRequest.count(),
    prisma.validationStep.count(),
    prisma.vehicleAssignment.count(),
    prisma.fieldInspection.count(),
    prisma.document.count(),
    prisma.itSecurityTrace.count(),
  ]);

  return {
    preservedInfrastructure: {
      communes: communesCount,
      roles: rolesCount,
      totalUsers: usersCount,
      protectedAdmins: itUsers,
      securityTraces: securityTracesCount,
    },
    cleanupTargets: {
      archivedDriversCount: archivedDrivers.length,
      archivedDriversIds: archivedDrivers.map((d) => d.id),
      archivedVehiclesCount: archivedVehicles.length,
      archivedVehiclesIds: archivedVehicles.map((v) => v.id),
      archivedOwnersCount: archivedOwners.length,
      archivedOwnersIds: archivedOwners.map((o) => o.id),
    },
    currentOperationalDependencies: {
      driverBadges: badgesCount,
      transportLicences: licencesCount,
      validationRequests: valReqCount,
      validationSteps: valStepCount,
      vehicleAssignments: vehAssignCount,
      fieldInspections: fieldInspCount,
      documents: docsCount,
    },
    orderedExecutionPlan: [
      {
        phase: 1,
        moduleKey: 'vehicle',
        strategy: 'DELETE_DEPENDENCIES',
        count: archivedVehicles.length,
        action:
          'Purger les véhicules archivés de test + licences + révocations + visites techniques + affectations + documents véhicule + validations VEHICLE',
      },
      {
        phase: 2,
        moduleKey: 'driver',
        strategy: 'DELETE_DEPENDENCIES',
        count: archivedDrivers.length,
        action:
          'Purger les conducteurs archivés de test + badges + révocations + mappings legacy + affectations + validations DRIVER + personnes orphelines non propriétaires',
      },
      {
        phase: 3,
        moduleKey: 'owner',
        strategy: 'DELETE_DEPENDENCIES',
        count: archivedOwners.length,
        action:
          'Purger les propriétaires archivés de test (après leurs véhicules) + personnes orphelines restantes + leurs documents',
      },
    ],
  };
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const shouldExecute = args.has('--execute') && args.has('--confirm=SUPPRIMER');

  const inventory = await buildCleanupInventory();

  if (!shouldExecute) {
    console.log(JSON.stringify({ mode: 'DRY_RUN_READ_ONLY', ...inventory }, null, 2));
    return;
  }

  const itActor = inventory.preservedInfrastructure.protectedAdmins.find(
    (u) => u.isActive && !u.isArchived && u.roles?.some((r) => r.role?.name === 'IT')
  );
  if (!itActor) {
    throw new Error('Aucun opérateur IT actif trouvé pour signer les traces de sécurité.');
  }

  const actor = { id: itActor.id, email: itActor.email, firstName: itActor.firstName, lastName: itActor.lastName };
  const reason = 'Purge définitive planifiée des données de test archivées avant mise en production réelle.';

  const vehicleRes = inventory.cleanupTargets.archivedVehiclesIds.length
    ? await ITGlobalDataService.deleteRecords({
        moduleKey: 'vehicle',
        ids: inventory.cleanupTargets.archivedVehiclesIds,
        strategy: 'DELETE_DEPENDENCIES',
        reason,
        confirmText: 'SUPPRIMER',
        actor,
      })
    : { deletedCount: 0, failedCount: 0 };

  const driverRes = inventory.cleanupTargets.archivedDriversIds.length
    ? await ITGlobalDataService.deleteRecords({
        moduleKey: 'driver',
        ids: inventory.cleanupTargets.archivedDriversIds,
        strategy: 'DELETE_DEPENDENCIES',
        reason,
        confirmText: 'SUPPRIMER',
        actor,
      })
    : { deletedCount: 0, failedCount: 0 };

  const ownerRes = inventory.cleanupTargets.archivedOwnersIds.length
    ? await ITGlobalDataService.deleteRecords({
        moduleKey: 'owner',
        ids: inventory.cleanupTargets.archivedOwnersIds,
        strategy: 'DELETE_DEPENDENCIES',
        reason,
        confirmText: 'SUPPRIMER',
        actor,
      })
    : { deletedCount: 0, failedCount: 0 };

  console.log(
    JSON.stringify(
      {
        mode: 'EXECUTED',
        before: inventory.currentOperationalDependencies,
        results: { vehicleRes, driverRes, ownerRes },
      },
      null,
      2
    )
  );
}

main()
  .catch((err) => {
    console.error('CLEANUP_SCRIPT_ERROR:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
