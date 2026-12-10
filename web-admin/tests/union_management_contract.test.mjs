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

console.log('Running Web Admin Syndicat Registration, Commune & Error Surface Contract Tests...');

// 1. Granular AGENT_TERRAIN UNIONS_CREATE permission check
const permTs = readRel('src/utils/permissions.ts');
assert.match(permTs, /UNIONS_CREATE:\s*'unions\.create'/);

const agentBlockMatch = permTs.match(/\bAGENT_TERRAIN:\s*\[([\s\S]*?)\]/);
assert.ok(agentBlockMatch, 'ROLE_PERMISSIONS.AGENT_TERRAIN block missing');
assert.ok(
  agentBlockMatch[1].includes('PERMISSIONS.UNIONS_CREATE'),
  'AGENT_TERRAIN must have PERMISSIONS.UNIONS_CREATE'
);
assert.equal(
  agentBlockMatch[1].includes('PERMISSIONS.UNIONS_MANAGE'),
  false,
  'AGENT_TERRAIN must NOT have PERMISSIONS.UNIONS_MANAGE'
);

// 2. UnionManagementView.tsx contract checks
const unionView = readRel('src/features/unions/UnionManagementView.tsx');

// Loads official communes with UUIDs
assert.ok(
  unionView.includes('/api/v1/users/communes'),
  'UnionManagementView must load real communes from /api/v1/users/communes'
);

// Distinguishes UUID communeId vs fallback commune name
assert.ok(
  unionView.includes('UUID_REGEX.test(trimmedCommune)'),
  'UnionManagementView must distinguish UUID communeId from non-UUID commune name'
);

// Separates create CTA from management controls and displays backend errors array
assert.ok(
  unionView.includes('canCreateUnions'),
  'UnionManagementView must gate union creation with canCreateUnions'
);
assert.ok(
  unionView.includes('formatUnionApiError'),
  'UnionManagementView must use formatUnionApiError to display body.errors details'
);
assert.ok(
  unionView.includes("Array.isArray(body?.errors)"),
  'formatUnionApiError must read body.errors array'
);

// Optional governance fields must not mislead users as required
assert.equal(
  unionView.includes('3 nouveaux champs requis'),
  false,
  'Misleading "3 nouveaux champs requis" label must be removed'
);
assert.ok(
  unionView.includes('champs optionnels'),
  'Optional section subtitle must be present'
);
assert.equal(
  unionView.includes('<span>Fonction au sein du syndicat *</span>'),
  false,
  'Fonction label must not display required asterisk'
);

console.log('✅ All Web Admin Syndicat Registration contract checks passed!');
