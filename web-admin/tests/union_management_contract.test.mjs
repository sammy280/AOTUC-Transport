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

// 3. Adherent Statistics KPI cards, enriched Affilies column, and >50 drawer fix
const typesTs = readRel('src/types/index.ts');
assert.ok(typesTs.includes('interface UnionMemberStats'), 'types/index.ts must define UnionMemberStats');
assert.ok(typesTs.includes('interface UnionGlobalStatsSummary'), 'types/index.ts must define UnionGlobalStatsSummary');
assert.ok(typesTs.includes('memberStats?: UnionMemberStats'), 'TransportUnionRecord must include optional memberStats');

assert.ok(unionView.includes('data-testid="union-kpi-cards"'), 'UnionManagementView must render the 4 KPI summary cards');
assert.ok(unionView.includes('Total des adhérents uniques'), 'KPI 1 label must be present');
assert.ok(unionView.includes('Chauffeurs affiliés'), 'KPI 2 label must be present');
assert.ok(unionView.includes('Propriétaires rattachés'), 'KPI 3 label must be present');
assert.ok(unionView.includes('Organisations syndicales'), 'KPI 4 label must be present');

// Server-computed summary & per-union stats (never client-side summation of unions array)
assert.ok(unionView.includes('unionSummary'), 'UnionManagementView must store server-computed unionSummary');
assert.ok(unionView.includes('body.data?.summary || body.summary'), 'UnionManagementView must read summary from backend API response');
assert.ok(unionView.includes('getUnionMemberStats'), 'UnionManagementView must extract per-union memberStats cleanly');
assert.equal(
  /unions\.reduce\s*\([^)]*(?:uniqueAdherents|driversCount|ownersCount|members)/.test(unionView),
  false,
  'Frontend must NOT sum paginated union rows for national adherent totals'
);

// Details drawer must NOT use truncated .members.length ahead of server counts (>50 members fix)
assert.ok(
  unionView.includes('detailedUnion.memberStats?.driversCount ?? detailedUnion._count?.members'),
  'Drivers drawer tab badge must prioritize server driversCount/_count over truncated members.length'
);
assert.ok(
  unionView.includes('detailedUnion.memberStats?.ownersCount ?? detailedUnion._count?.owners'),
  'Owners drawer tab badge must prioritize server ownersCount/_count over truncated owners.length'
);
assert.equal(
  unionView.includes('detailedUnion.members?.length ?? detailedUnion._count?.members'),
  false,
  'Deprecated 50-item cap pattern detailedUnion.members?.length ?? ... must not remain'
);

console.log('✅ All Web Admin Syndicat Registration & Statistics contract checks passed!');
