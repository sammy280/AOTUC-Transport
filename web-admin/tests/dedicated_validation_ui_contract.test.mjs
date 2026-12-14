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

console.log('Running Web Admin "Dossiers de validation" UI & RBAC Contract Tests...');

// 1. Sidebar dedicated menu entry & internal tabId preserved
const sidebarTsx = readRel('src/components/Sidebar.tsx');
assert.ok(sidebarTsx.includes("id: 'validation'"), "Sidebar must preserve internal tab ID 'validation'");
assert.ok(
  sidebarTsx.includes("label: 'Dossiers de validation'"),
  "Sidebar must display dedicated label 'Dossiers de validation'"
);

// 2. Role tab access strictly preserved (no privilege escalation)
const permTs = readRel('src/utils/permissions.ts');
for (const roleWithValidation of ['DIRECTOR', 'SUPER_ADMIN', 'IT', 'CHEF_SERVICE', 'AGENT_TERRAIN']) {
  const m = permTs.match(new RegExp(`ROLE_ALLOWED_TABS[\\s\\S]*?${roleWithValidation}:\\s*\\[([\\s\\S]*?)\\]`));
  assert.ok(m, `Missing ROLE_ALLOWED_TABS entry for ${roleWithValidation}`);
  assert.ok(m[1].includes("'validation'"), `${roleWithValidation} should retain access to 'validation' tab`);
}
for (const roleWithoutValidation of ['AUTHORITY', 'DISTRIBUTEUR', 'SYNDICAT']) {
  const m = permTs.match(new RegExp(`ROLE_ALLOWED_TABS[\\s\\S]*?${roleWithoutValidation}:\\s*\\[([\\s\\S]*?)\\]`));
  assert.ok(m, `Missing ROLE_ALLOWED_TABS entry for ${roleWithoutValidation}`);
  assert.equal(
    m[1].includes("'validation'"),
    false,
    `${roleWithoutValidation} must NOT gain access to 'validation' tab`
  );
}
const superAdminPerms = permTs.match(/ROLE_PERMISSIONS[\s\S]*?SUPER_ADMIN:\s*\[([\s\S]*?)\]/);
assert.ok(superAdminPerms, 'ROLE_PERMISSIONS.SUPER_ADMIN block missing');
for (const forbidden of [
  'APPLICATIONS_APPROVE_L2',
  'APPLICATIONS_APPROVE_L3',
  'APPLICATIONS_REJECT',
  'APPLICATIONS_RETURN',
]) {
  assert.equal(
    superAdminPerms[1].includes(forbidden),
    false,
    `SUPER_ADMIN must NOT hold ${forbidden}`
  );
}

// 3. Dedicated ValidationQueue workspace structure (A, B, C, D + Filters + SUPER_ADMIN fix)
const vqTsx = readRel('src/features/validation/ValidationQueue.tsx');
for (const expectedHeading of [
  'Dossiers de validation',
  'En attente de validation du Chef de Service',
  'En attente de validation du Directeur',
  'Dossiers validés',
  'Dossiers rejetés / à corriger',
  'REJECTED_OR_RETURNED',
  'Filtrer par commune',
  'Filtrer par type de dossier',
  'Filtrer par statut de validation',
  'Filtrer par agent soumetteur',
  'Date de soumission début',
  'Date de soumission fin',
  'EN ATTENTE DIRECTEUR',
  'aotuc:validation-updated',
]) {
  assert.ok(vqTsx.includes(expectedHeading), `ValidationQueue.tsx missing required element: ${expectedHeading}`);
}

// Regression check: SUPER_ADMIN must NOT be included in Level 3 approval UI variable
const l3Match = vqTsx.match(/const canDirectorValidateL3\s*=([\s\S]*?);/);
assert.ok(l3Match, 'canDirectorValidateL3 assignment missing');
assert.equal(
  l3Match[1].includes('isSuperAdmin'),
  false,
  'ValidationQueue.tsx must NOT grant Level 3 approval buttons to SUPER_ADMIN'
);
assert.ok(
  l3Match[1].includes('canApproveL3') && l3Match[1].includes("selectedStatus === 'EN_ATTENTE_NIVEAU3'"),
  'canDirectorValidateL3 must be gated strictly by canApproveL3'
);
assert.equal(
  vqTsx.includes("toLowerCase().includes('chef')"),
  false,
  'ValidationQueue.tsx must derive Chef role from permissions/role, not jobTitle text'
);
assert.ok(
  vqTsx.includes('page > payload.data.pagination.totalPages'),
  'ValidationQueue.tsx must clamp page when items leave the current stage'
);

// 4. App.tsx live sidebar counter + Registry/Dashboard wiring
const appTsx = readRel('src/App.tsx');
assert.ok(appTsx.includes('/api/v1/validation/requests?limit=1'), 'App.tsx must poll live validation summary counts');
assert.ok(
  appTsx.includes("isTabAllowed(currentUser.role, 'validation', false)"),
  'App.tsx must guard validation count polling by role tab permission'
);
assert.ok(appTsx.includes('validationPendingCount'), 'App.tsx must pass live validationPendingCount to Sidebar');
assert.ok(appTsx.includes('onOpenValidationQueue'), 'App.tsx must pass onOpenValidationQueue to RegistrationDesk');
assert.ok(appTsx.includes('onNavigateTab={setCurrentTab}'), 'App.tsx must pass onNavigateTab to ValidationQueue');

// 5. RegistrationDesk & DashboardOverview integration without duplication
const regDeskTsx = readRel('src/features/enrolment/RegistrationDesk.tsx');
assert.ok(regDeskTsx.includes('onOpenValidationQueue'), 'RegistrationDesk must support navigation to Dossiers de validation');
assert.ok(regDeskTsx.includes('Suivre la validation'), 'RegistrationDesk modals must link to validation workspace');
assert.ok(regDeskTsx.includes('aotuc:validation-updated'), 'RegistrationDesk must notify validation counter after enrolment');

const dashTsx = readRel('src/features/dashboard/DashboardOverview.tsx');
assert.ok(dashTsx.includes('onOpenValidationQueue'), 'DashboardOverview must link to Dossiers de validation');
assert.ok(
  dashTsx.includes("isTabAllowed(currentUser.role, 'validation', false)"),
  'DashboardOverview must guard /validation/requests polling by role'
);
assert.ok(
  dashTsx.includes('PERMISSIONS.DRIVERS_READ') && dashTsx.includes('PERMISSIONS.AUTHORITIES_READ'),
  'DashboardOverview must guard registration and authority fetches by role permissions'
);

console.log('✅ All Web Admin "Dossiers de validation" UI & RBAC contract tests passed!');
