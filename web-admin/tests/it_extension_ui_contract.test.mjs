import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const webAdminRoot = path.resolve(__dirname, '..');

function readRel(relPath) {
  return fs.readFileSync(path.join(webAdminRoot, relPath), 'utf8');
}

console.log('Running Web Admin IT Extension, Maintenance & Audit UI Contract Tests...');

// 1. Permissions definition check
const permTs = readRel('src/utils/permissions.ts');
for (const perm of [
  'USERS_ARCHIVE',
  'USERS_RESTORE',
  'RECORDS_ARCHIVE',
  'RECORDS_RESTORE',
  'MAINTENANCE_MANAGE',
]) {
  assert.match(permTs, new RegExp(`\\b${perm}\\b`), `Missing permission ${perm}`);
}

// Extract IT permission block and ensure all key governance perms are present while other roles lack MAINTENANCE_MANAGE
const itPermMatch = permTs.match(/\bIT:\s*\[([\s\S]*?)\]/);
assert.ok(itPermMatch, 'ROLE_PERMISSIONS.IT block missing');
for (const p of [
  'PERMISSIONS.USERS_ARCHIVE',
  'PERMISSIONS.USERS_RESTORE',
  'PERMISSIONS.RECORDS_ARCHIVE',
  'PERMISSIONS.RECORDS_RESTORE',
  'PERMISSIONS.MAINTENANCE_MANAGE',
  'PERMISSIONS.APPLICATIONS_REVIEW_L2',
  'PERMISSIONS.APPLICATIONS_APPROVE_L2',
  'PERMISSIONS.APPLICATIONS_APPROVE_L3',
  'PERMISSIONS.CREDENTIALS_ISSUE',
  'PERMISSIONS.TICKETS_SELL',
  'PERMISSIONS.TRANSACTIONS_REVERSE',
  'PERMISSIONS.MISSION_REPORTS_REVIEW',
]) {
  assert.ok(itPermMatch[1].includes(p), `IT role missing ${p}`);
}

for (const otherRole of [
  'SUPER_ADMIN',
  'DIRECTOR',
  'CHEF_SERVICE',
  'AGENT_TERRAIN',
  'DISTRIBUTEUR',
  'SYNDICAT',
  'AUTHORITY',
]) {
  const m = permTs.match(new RegExp(`\\b${otherRole}:\\s*\\[([\\s\\S]*?)\\]`));
  assert.ok(m, `Role ${otherRole} block missing`);
  assert.equal(
    m[1].includes('PERMISSIONS.MAINTENANCE_MANAGE'),
    false,
    `Role ${otherRole} must NOT have MAINTENANCE_MANAGE`
  );
  assert.equal(
    m[1].includes('PERMISSIONS.RECORDS_DELETE'),
    false,
    `Role ${otherRole} must NOT have RECORDS_DELETE`
  );
}

// 2. Maintenance UI & App wiring check
const appTsx = readRel('src/App.tsx');
assert.ok(appTsx.includes('MaintenanceScreen'), 'App.tsx must render MaintenanceScreen');
assert.ok(appTsx.includes('aotuc:maintenance-changed'), 'App.tsx must listen to aotuc:maintenance-changed');
assert.ok(appTsx.includes('fetchPublicMaintenanceStatus'), 'App.tsx must poll fetchPublicMaintenanceStatus');
assert.ok(appTsx.includes("currentUser?.role !== 'IT'"), 'App.tsx must allow IT to bypass MaintenanceScreen');

const maintTsx = readRel('src/components/MaintenanceScreen.tsx');
assert.ok(maintTsx.includes('AOTUC — MAINTENANCE EN COURS'), 'MaintenanceScreen header missing');

// 3. ITManagementView permanent status pill & Maintenance panel
const itView = readRel('src/features/it/ITManagementView.tsx');
assert.ok(itView.includes('Système opérationnel'), 'Missing Système opérationnel indicator');
assert.ok(itView.includes('Maintenance activée'), 'Missing Maintenance activée indicator');
assert.ok(itView.includes('/api/v1/it/maintenance/enable'), 'Missing enable maintenance endpoint');
assert.ok(itView.includes('/api/v1/it/maintenance/disable'), 'Missing disable maintenance endpoint');
assert.ok(itView.includes('/api/v1/it/maintenance/extend'), 'Missing extend maintenance endpoint');

// 4. Web Admin UI lifecycle controls (IT only + SUPPRIMER confirmation)
const lifecycleModal = readRel('src/components/ITLifecycleModal.tsx');
assert.ok(lifecycleModal.includes("SUPPRIMER"), 'ITLifecycleModal must require SUPPRIMER confirmation');
assert.ok(lifecycleModal.includes('HISTORICAL_INTEGRITY_CONFLICT'), 'ITLifecycleModal must surface conflict -> archive guidance');

const userMgmt = readRel('src/features/users/UserManagementView.tsx');
assert.ok(userMgmt.includes('ITLifecycleModal'), 'UserManagementView must mount ITLifecycleModal');
assert.ok(userMgmt.includes('Supprimer définitivement'), 'UserManagementView must have permanent delete button');
assert.ok(userMgmt.includes('Archiver'), 'UserManagementView must have Archive action');
assert.ok(userMgmt.includes('Restaurer'), 'UserManagementView must have Restore action');

const regDesk = readRel('src/features/enrolment/RegistrationDesk.tsx');
assert.ok(regDesk.includes('ITLifecycleModal'), 'RegistrationDesk must mount ITLifecycleModal');
assert.ok(regDesk.includes("activeTab === 'owners'"), 'RegistrationDesk must support Owners tab for IT lifecycle');
assert.ok(regDesk.includes('Supprimer définitivement'), 'RegistrationDesk must have permanent delete action');
assert.ok(regDesk.includes('Archiver'), 'RegistrationDesk must have Archive action');

// 5. AuditSecurityLogView live global audit + PDF/XLSX export
const auditView = readRel('src/features/audit/AuditSecurityLogView.tsx');
assert.ok(auditView.includes('/api/v1/audit/export'), 'AuditSecurityLogView must call /api/v1/audit/export');
assert.ok(auditView.includes("format=pdf") || auditView.includes("'pdf'"), 'AuditSecurityLogView must export PDF');
assert.ok(auditView.includes("format=xlsx") || auditView.includes("'xlsx'"), 'AuditSecurityLogView must export XLSX');

console.log('✅ All Web Admin IT Extension, Maintenance & Audit UI contract checks passed!');
