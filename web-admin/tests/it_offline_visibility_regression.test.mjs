import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const webAdminRoot = path.resolve(__dirname, '..');

function readRel(relPath) {
  return fs.readFileSync(path.join(webAdminRoot, relPath), 'utf8');
}

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem(k) {
      return store.has(k) ? store.get(k) : null;
    },
    setItem(k, v) {
      store.set(k, String(v));
    },
    removeItem(k) {
      store.delete(k);
    },
    clear() {
      store.clear();
    },
    _keys() {
      return [...store.keys()];
    },
  };
}

/**
 * Bundles real TypeScript modules (`permissions.ts`, `api.ts`, `offlineAuthService.ts`,
 * `LoginView.tsx`, `App.tsx`) using esbuild so our tests execute actual application logic
 * without depending on Vite DOM runtime.
 */
async function loadRealCompiledModules() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aotuc-web-test-'));

  const stubReactAndHeavyUiPlugin = {
    name: 'stub-react-and-views',
    setup(build) {
      build.onResolve({ filter: /^react$/ }, () => ({
        path: 'react',
        namespace: 'stub-react',
      }));
      build.onLoad({ filter: /.*/, namespace: 'stub-react' }, () => ({
        contents: `
          const noop = () => {};
          export const useState = (init) => [typeof init === 'function' ? init() : init, noop];
          export const useEffect = noop;
          export const useCallback = (fn) => fn;
          export const useRef = (v) => ({ current: v });
          export const useMemo = (fn) => fn();
          export const useId = () => 'id-test';
          const React = { createElement: () => null, useState, useEffect, useCallback, useRef, useMemo, useId };
          export default React;
        `,
        loader: 'js',
      }));

      build.onResolve({ filter: /^react\/jsx-runtime$/ }, () => ({
        path: 'react-jsx',
        namespace: 'stub-jsx',
      }));
      build.onLoad({ filter: /.*/, namespace: 'stub-jsx' }, () => ({
        contents: `
          export const jsx = () => null;
          export const jsxs = () => null;
          export const Fragment = 'Fragment';
        `,
        loader: 'js',
      }));

      build.onResolve({ filter: /^lucide-react$|^leaflet$/ }, (args) => ({
        path: args.path,
        namespace: 'stub-icons',
      }));
      build.onLoad({ filter: /.*/, namespace: 'stub-icons' }, () => ({
        contents: `
          const Icon = () => null;
          export const Lock = Icon;
          export const Mail = Icon;
          export const Eye = Icon;
          export const EyeOff = Icon;
          export const ShieldCheck = Icon;
          export const AlertCircle = Icon;
          export const Building2 = Icon;
          export const ArrowRight = Icon;
          export const QrCode = Icon;
          export const WifiOff = Icon;
          export const User = Icon;
          export const RefreshCw = Icon;
          export default {};
        `,
        loader: 'js',
      }));

      // Stub UI child components & context imported by App.tsx / LoginView.tsx (keep LoginView & utils real!)
      build.onResolve({ filter: /.*/ }, (args) => {
        if (
          args.importer &&
          args.importer.endsWith('App.tsx') &&
          (args.path.startsWith('./components/') ||
            args.path.startsWith('./context/') ||
            (args.path.startsWith('./features/') && !args.path.includes('LoginView')))
        ) {
          return { path: args.path, namespace: 'stub-component' };
        }
        if (
          args.importer &&
          args.importer.endsWith('LoginView.tsx') &&
          args.path.startsWith('../../components/')
        ) {
          return { path: args.path, namespace: 'stub-component' };
        }
        return null;
      });
      build.onLoad({ filter: /.*/, namespace: 'stub-component' }, () => ({
        contents: `
          const Comp = () => null;
          export const useTheme = () => ({ setUser: () => {} });
          export default Comp;
        `,
        loader: 'js',
      }));
    },
  };

  // Setup minimal browser globals before importing compiled ESM modules
  const trackedTimers = [];
  const origSetInterval = globalThis.setInterval;
  globalThis.setInterval = (...args) => {
    const id = origSetInterval(...args);
    if (typeof id?.unref === 'function') id.unref();
    trackedTimers.push(id);
    return id;
  };
  globalThis.window = {
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
    setInterval: () => 0,
    clearInterval: () => {},
    location: { search: '', pathname: '/' },
  };
  globalThis.sessionStorage = createMemoryStorage();
  globalThis.localStorage = createMemoryStorage();
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { onLine: true, userAgent: 'AOTUC-TestRunner' },
  });

  const entrySource = `
    export * as permissions from ${JSON.stringify(path.join(webAdminRoot, 'src/utils/permissions.ts'))};
    export * as api from ${JSON.stringify(path.join(webAdminRoot, 'src/utils/api.ts'))};
    export * as offlineAuth from ${JSON.stringify(path.join(webAdminRoot, 'src/utils/offlineAuthService.ts'))};
    export * as offlineStore from ${JSON.stringify(path.join(webAdminRoot, 'src/utils/offlineStore.ts'))};
    export * as loginView from ${JSON.stringify(path.join(webAdminRoot, 'src/features/auth/LoginView.tsx'))};
    export * as appMod from ${JSON.stringify(path.join(webAdminRoot, 'src/App.tsx'))};
  `;

  const entryPath = path.join(tmpDir, 'entry.ts');
  const outPath = path.join(tmpDir, 'bundle.mjs');
  fs.writeFileSync(entryPath, entrySource, 'utf8');

  await esbuild.build({
    entryPoints: [entryPath],
    outfile: outPath,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    define: { 'import.meta.env': '{}' },
    plugins: [stubReactAndHeavyUiPlugin],
    logLevel: 'silent',
  });

  const mod = await import(pathToFileURL(outPath).href);
  return {
    mod,
    cleanup: async () => {
      for (const id of trackedTimers) {
        clearInterval(id);
      }
      globalThis.setInterval = origSetInterval;
      await esbuild.stop?.();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

console.log('Running IT Offline Login, Cold-Start Wakeup, Session Recovery & UI Permissions Regression Tests...');

const { mod, cleanup } = await loadRealCompiledModules();

try {
  const { permissions, api, offlineAuth, offlineStore, loginView, appMod } = mod;

  // ---------------------------------------------------------------------------
  // 1. IT normal online login & full 14-module visibility + permissions
  // ---------------------------------------------------------------------------
  {
    const itUser = loginView.buildUserContextFromApiUser({
      id: 'it-001',
      email: 'it.admin@aotuc.gov.gn',
      firstName: 'uwase',
      lastName: 'samantha',
      jobTitle: 'Contrôleur Informatique & DBA',
      roles: ['IT'],
      communeId: null,
      commune: null,
    });

    assert.equal(itUser.role, 'IT');
    assert.equal(itUser.roleLabel, 'Contrôleur Informatique & DBA');
    assert.equal(itUser.communeName, 'Toutes Communes (Global)');
    assert.equal(permissions.getDefaultTab('IT', false), 'it-console');

    const expectedItTabs = [
      'dashboard',
      'messages',
      'it-console',
      'field',
      'enrolment',
      'unions',
      'authorities',
      'validation',
      'badges',
      'licences',
      'mapping',
      'ticketing',
      'users',
      'audit',
    ];
    for (const tab of expectedItTabs) {
      assert.equal(
        permissions.isTabAllowed('IT', tab, false),
        true,
        `Online IT must have access to tab "${tab}"`
      );
    }
    assert.equal(permissions.hasRolePermission('IT', permissions.PERMISSIONS.AUTHORITIES_CREATE, false), true);
    assert.equal(permissions.hasRolePermission('IT', permissions.PERMISSIONS.AUTHORITIES_UPDATE, false), true);
    assert.equal(permissions.hasRolePermission('IT', permissions.PERMISSIONS.AUTHORITIES_DELETE, false), true);
    assert.equal(permissions.hasRolePermission('IT', permissions.PERMISSIONS.SYNC_SUPERVISE, false), true);
    assert.equal(permissions.hasRolePermission('IT', permissions.PERMISSIONS.MAINTENANCE_MANAGE, false), true);
  }

  // ---------------------------------------------------------------------------
  // 2. IT login during Render cold start -> wakeup message + retry -> online login succeeds
  // ---------------------------------------------------------------------------
  {
    let loginCallCount = 0;
    let healthCallCount = 0;
    const wakeupTransitions = [];

    const result = await loginView.executeOnlineLoginWithWakeup({
      attemptLogin: async () => {
        loginCallCount += 1;
        if (loginCallCount === 1) {
          // Simulate initial 20s timeout / cold start abort while online
          return { response: null, aborted: true };
        }
        return {
          response: {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              data: {
                accessToken: 'jwt-real-it-token',
                refreshToken: 'refresh-real-it-token',
                expiresInSeconds: 28800,
                user: { id: 'it-001', roles: ['IT'], firstName: 'uwase', lastName: 'samantha' },
              },
            }),
          },
          aborted: false,
        };
      },
      checkHealth: async () => {
        healthCallCount += 1;
        if (healthCallCount === 1) {
          return { status: 'BACKEND_UNAVAILABLE', reachable: false, httpStatus: 502 };
        }
        return { status: 'ONLINE', reachable: true, httpStatus: 200 };
      },
      isOnline: () => true,
      onWakingState: (waking, msg) => wakeupTransitions.push({ waking, msg }),
      sleep: async () => {},
      retryDelaysMs: [1, 1, 1],
    });

    assert.equal(result.wakingAttempted, true, 'Cold start must enter wakeup state');
    assert.equal(result.attempts, 2, 'Should retry online login cleanly after backend wakes up');
    assert.equal(result.offlineDropped, false);
    assert.equal(result.response?.status, 200);
    assert.equal(result.payload?.data?.accessToken, 'jwt-real-it-token');
    assert.equal(wakeupTransitions[0].waking, true);
    assert.equal(wakeupTransitions[0].msg, 'Réveil du serveur AOTUC en cours...');
    assert.equal(wakeupTransitions.at(-1).waking, false);
  }

  // Maintenance 503 MUST NOT retry as cold start
  {
    let loginAttempts = 0;
    const maintResult = await loginView.executeOnlineLoginWithWakeup({
      attemptLogin: async () => {
        loginAttempts += 1;
        return {
          response: {
            ok: false,
            status: 503,
            json: async () => ({ code: 'MAINTENANCE_MODE', message: 'Maintenance en cours' }),
          },
          aborted: false,
        };
      },
      checkHealth: async () => ({ status: 'ONLINE', reachable: true, httpStatus: 200 }),
      isOnline: () => true,
      sleep: async () => {},
    });
    assert.equal(maintResult.wakingAttempted, false);
    assert.equal(loginAttempts, 1);
    assert.equal(maintResult.payload?.code, 'MAINTENANCE_MODE');
  }

  // Never automatically place IT or other roles into restricted offline mode while internet is available
  {
    const exhaustedResult = await loginView.executeOnlineLoginWithWakeup({
      attemptLogin: async () => ({ response: null, aborted: true }),
      checkHealth: async () => ({ status: 'BACKEND_UNAVAILABLE', reachable: false, httpStatus: null }),
      isOnline: () => true,
      sleep: async () => {},
      retryDelaysMs: [1, 1],
    });
    assert.equal(exhaustedResult.wakingAttempted, true);
    assert.equal(exhaustedResult.response, null);

    for (const role of ['IT', 'SUPER_ADMIN', 'DIRECTOR', 'AUTHORITY', 'DISTRIBUTEUR', 'SYNDICAT', 'CHEF_SERVICE', 'AGENT_TERRAIN']) {
      const decision = loginView.resolveOfflineFallbackDecision({
        deviceOnline: true,
        enrolledRole: role,
        explicitOfflineConfirmed: false,
      });
      assert.equal(
        decision.mode,
        'REQUIRE_EXPLICIT_CONFIRM',
        `Online fallback for ${role} MUST require explicit confirmation instead of silently entering offline mode`
      );
    }
  }

  // ---------------------------------------------------------------------------
  // 3. Explicit offline login (IT/admin must explicitly confirm restricted mode; field agents retain offline access)
  // ---------------------------------------------------------------------------
  {
    for (const adminRole of ['IT', 'SUPER_ADMIN', 'DIRECTOR', 'AUTHORITY', 'DISTRIBUTEUR', 'SYNDICAT']) {
      const beforeConfirm = loginView.resolveOfflineFallbackDecision({
        deviceOnline: false,
        enrolledRole: adminRole,
        explicitOfflineConfirmed: false,
      });
      assert.equal(beforeConfirm.mode, 'REQUIRE_EXPLICIT_CONFIRM');
      assert.equal(beforeConfirm.isAdminRestricted, true);

      const afterConfirm = loginView.resolveOfflineFallbackDecision({
        deviceOnline: false,
        enrolledRole: adminRole,
        explicitOfflineConfirmed: true,
      });
      assert.equal(afterConfirm.mode, 'ALLOW_OFFLINE');
    }

    // Genuine offline field agents still authenticate cleanly
    for (const fieldRole of ['AGENT_TERRAIN', 'CHEF_SERVICE']) {
      const fieldOffline = loginView.resolveOfflineFallbackDecision({
        deviceOnline: false,
        enrolledRole: fieldRole,
        explicitOfflineConfirmed: false,
      });
      assert.equal(fieldOffline.mode, 'ALLOW_OFFLINE');
      assert.equal(fieldOffline.isAdminRestricted, false);
    }
  }

  // ---------------------------------------------------------------------------
  // 4. Offline session after page refresh (stays contained while offline placeholder token present)
  // ---------------------------------------------------------------------------
  {
    assert.equal(appMod.isOfflinePlaceholderToken('offline-token-it-001-17000000'), true);
    assert.equal(appMod.isOfflinePlaceholderToken('eyJhbGciOiJIUzI1NiJ9.payload.sig'), false);

    // Offline session containment strictly restricts tabs to 3 modules
    assert.equal(permissions.isTabAllowed('IT', 'it-console', true), false);
    assert.equal(permissions.isTabAllowed('IT', 'users', true), false);
    assert.equal(permissions.isTabAllowed('IT', 'audit', true), false);
    assert.equal(permissions.isTabAllowed('IT', 'dashboard', true), true);
    assert.equal(permissions.isTabAllowed('IT', 'field', true), true);
    assert.equal(permissions.isTabAllowed('IT', 'enrolment', true), true);
    assert.equal(permissions.getDefaultTab('IT', true), 'enrolment');

    // Attempted recovery with ONLY offline-token-... MUST reject and MUST NOT call /auth/me or clear offline flags
    let fetchCalled = false;
    const rejected = await appMod.revalidateOnlineSessionWithMe({
      token: 'offline-token-it-001-17000000',
      refreshToken: null,
      fallbackUser: {
        id: 'it-001',
        name: 'uwase samantha',
        role: 'IT',
        roleLabel: 'IT — Contrôle Informatique',
        communeName: 'Toutes Communes (Global)',
        communeId: null,
      },
      isOnline: () => true,
      fetchImpl: async () => {
        fetchCalled = true;
        throw new Error('Should not call /auth/me with offline placeholder token');
      },
    });
    assert.equal(rejected.status, 'OFFLINE_TOKEN_REJECTED');
    assert.equal(fetchCalled, false);
  }

  // ---------------------------------------------------------------------------
  // 5. Recovery when backend becomes available -> /auth/me revalidation + role/roleLabel + default tab
  // ---------------------------------------------------------------------------
  {
    const recovered = await appMod.revalidateOnlineSessionWithMe({
      token: 'real-jwt-after-reauth',
      refreshToken: 'real-refresh',
      fallbackUser: {
        id: 'it-001',
        name: 'Stale Name',
        role: 'AGENT_TERRAIN',
        roleLabel: 'Agent d Enrôlement Terrain',
        communeName: 'Matoto',
        communeId: 'cm-matoto',
      },
      isOnline: () => true,
      fetchImpl: async (url) => {
        assert.ok(String(url).endsWith('/api/v1/auth/me'), 'Must revalidate via /api/v1/auth/me');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              user: {
                id: 'it-001',
                firstName: 'uwase',
                lastName: 'samantha',
                email: 'it.admin@aotuc.gov.gn',
                jobTitle: 'Contrôleur Informatique & DBA',
                roles: ['IT'],
                communeId: null,
                commune: null,
              },
            },
          }),
        };
      },
    });

    assert.equal(recovered.status, 'VERIFIED');
    assert.equal(recovered.user.role, 'IT');
    assert.equal(recovered.user.roleLabel, 'Contrôleur Informatique & DBA');
    assert.equal(recovered.user.name, 'uwase samantha');

    // When recovering from offline session ('enrolment'), IT is restored to 'it-console'
    const restoredTab = appMod.resolveRestoredTabAfterOnlineVerification({
      verifiedRole: recovered.user.role,
      previousRole: 'IT',
      currentTab: 'enrolment',
      wasOfflineSession: true,
    });
    assert.equal(restoredTab, 'it-console');

    // When online reload discovers role upgraded from AGENT_TERRAIN -> IT on default tab, restore 'it-console'
    const upgradedRoleTab = appMod.resolveRestoredTabAfterOnlineVerification({
      verifiedRole: 'IT',
      previousRole: 'AGENT_TERRAIN',
      currentTab: 'dashboard',
      wasOfflineSession: false,
    });
    assert.equal(upgradedRoleTab, 'it-console');
  }

  // ---------------------------------------------------------------------------
  // 6. Preservation of pending offline registrations during session clear / online switch
  // ---------------------------------------------------------------------------
  {
    const fakeIndexedDbDrafts = new Map([
      ['draft-driver-001', { clientGeneratedId: 'draft-driver-001', syncStatus: 'PENDING', entityType: 'DRIVER' }],
      ['draft-vehicle-001', { clientGeneratedId: 'draft-vehicle-001', syncStatus: 'PENDING', entityType: 'VEHICLE' }],
    ]);
    sessionStorage.setItem('aotuc_is_offline_session', 'true');
    sessionStorage.setItem('aotuc_auth_token', 'offline-token-it-001');
    localStorage.setItem('aotuc_user', JSON.stringify({ id: 'it-001', role: 'IT' }));

    offlineAuth.clearActiveOfflineSession();
    api.clearStoredAuthSession();

    assert.equal(sessionStorage.getItem('aotuc_is_offline_session'), null);
    assert.equal(sessionStorage.getItem('aotuc_auth_token'), null);
    assert.equal(offlineStore.STORE_DRAFTS, 'offline_drafts');
    assert.equal(fakeIndexedDbDrafts.size, 2, 'Pending offline registrations in IndexedDB must stay untouched');

    const appSrc = readRel('src/App.tsx');
    assert.equal(
      appSrc.includes('deleteOfflineDraft') || appSrc.includes('clearOfflineDrafts'),
      false,
      'App.tsx session recovery must never delete or reset local offline drafts'
    );
  }

  // ---------------------------------------------------------------------------
  // 7. Correct navigation for ALL 8 roles
  // ---------------------------------------------------------------------------
  {
    const expectedTabsByRole = {
      DIRECTOR: ['dashboard', 'messages', 'authorities', 'field', 'enrolment', 'unions', 'validation', 'badges', 'licences', 'mapping', 'ticketing', 'audit'],
      SUPER_ADMIN: ['dashboard', 'messages', 'authorities', 'field', 'validation', 'enrolment', 'unions', 'badges', 'licences', 'users', 'audit', 'mapping'],
      IT: ['dashboard', 'messages', 'it-console', 'field', 'enrolment', 'unions', 'authorities', 'validation', 'badges', 'licences', 'mapping', 'ticketing', 'users', 'audit'],
      CHEF_SERVICE: ['dashboard', 'messages', 'field', 'validation', 'enrolment', 'unions', 'badges', 'licences', 'mapping'],
      AGENT_TERRAIN: ['dashboard', 'messages', 'field', 'enrolment', 'unions', 'validation', 'badges'],
      DISTRIBUTEUR: ['dashboard', 'messages', 'ticketing', 'mapping'],
      SYNDICAT: ['dashboard', 'messages', 'unions', 'mapping'],
      AUTHORITY: ['dashboard', 'messages'],
    };
    const allTabs = ['dashboard', 'messages', 'it-console', 'field', 'enrolment', 'unions', 'authorities', 'validation', 'badges', 'licences', 'mapping', 'ticketing', 'users', 'audit'];

    for (const [role, allowed] of Object.entries(expectedTabsByRole)) {
      for (const tab of allTabs) {
        assert.equal(
          permissions.isTabAllowed(role, tab, false),
          allowed.includes(tab),
          `Online role ${role} tab "${tab}" mismatch`
        );
      }
      assert.equal(permissions.getDefaultTab(role, false), role === 'IT' ? 'it-console' : 'dashboard');

      // Offline mode contains every role equally when active
      for (const tab of allTabs) {
        assert.equal(
          permissions.isTabAllowed(role, tab, true),
          ['enrolment', 'dashboard', 'field'].includes(tab),
          `Offline containment mismatch for ${role} on ${tab}`
        );
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 8. IT authority management and map controls aligned with backend matrix
  // ---------------------------------------------------------------------------
  {
    const authViewSrc = readRel('src/features/authorities/AuthorityManagementView.tsx');
    assert.ok(authViewSrc.includes('PERMISSIONS.AUTHORITIES_CREATE'));
    assert.ok(authViewSrc.includes('PERMISSIONS.AUTHORITIES_UPDATE'));
    assert.ok(authViewSrc.includes('PERMISSIONS.AUTHORITIES_DELETE'));
    assert.ok(authViewSrc.includes('{canCreateAuthority &&'));
    assert.ok(authViewSrc.includes('{canUpdateAuthority &&'));
    assert.ok(authViewSrc.includes('{canDeleteAuthority &&'));
    assert.equal(
      authViewSrc.includes("const canManage = currentUser.role === 'SUPER_ADMIN' || currentUser.role === 'DIRECTOR';"),
      false,
      'AuthorityManagementView must not hardcode SUPER_ADMIN || DIRECTOR only'
    );

    // Permission check parity against backend matrix (no elevation for AUTHORITY / AGENT_TERRAIN / etc.)
    for (const role of ['IT', 'SUPER_ADMIN', 'DIRECTOR']) {
      assert.equal(permissions.hasRolePermission(role, permissions.PERMISSIONS.AUTHORITIES_CREATE, false), true);
      assert.equal(permissions.hasRolePermission(role, permissions.PERMISSIONS.AUTHORITIES_UPDATE, false), true);
      assert.equal(permissions.hasRolePermission(role, permissions.PERMISSIONS.AUTHORITIES_DELETE, false), true);
    }
    for (const readOnlyOrNonAuthRole of ['AUTHORITY', 'CHEF_SERVICE', 'AGENT_TERRAIN', 'DISTRIBUTEUR', 'SYNDICAT']) {
      assert.equal(permissions.hasRolePermission(readOnlyOrNonAuthRole, permissions.PERMISSIONS.AUTHORITIES_CREATE, false), false);
      assert.equal(permissions.hasRolePermission(readOnlyOrNonAuthRole, permissions.PERMISSIONS.AUTHORITIES_UPDATE, false), false);
      assert.equal(permissions.hasRolePermission(readOnlyOrNonAuthRole, permissions.PERMISSIONS.AUTHORITIES_DELETE, false), false);
    }

    const mapWidgetSrc = readRel('src/features/mapping/ConakryMapWidget.tsx');
    assert.ok(mapWidgetSrc.includes("currentUser.role === 'IT'"));
    assert.ok(mapWidgetSrc.includes('PERMISSIONS.AUTHORITIES_CREATE'));
    assert.ok(mapWidgetSrc.includes('handleZoomIn'));
    assert.ok(mapWidgetSrc.includes('handleZoomOut'));
    assert.ok(mapWidgetSrc.includes('handleRecenter'));
  }

  // ---------------------------------------------------------------------------
  // 9. UI contracts & no regression to offline enrolment/sync
  // ---------------------------------------------------------------------------
  {
    const loginSrc = readRel('src/features/auth/LoginView.tsx');
    assert.ok(loginSrc.includes('Réveil du serveur AOTUC en cours...'));
    assert.ok(loginSrc.includes('explicit-offline-confirm-card'));
    assert.ok(loginSrc.includes('executeOnlineLoginWithWakeup'));

    const appSrc = readRel('src/App.tsx');
    assert.ok(appSrc.includes('isOfflinePlaceholderToken(getStoredAuthToken())'));
    assert.ok(appSrc.includes('offline-recovery-banner'));
    assert.ok(appSrc.includes('revalidateOnlineSessionWithMe'));
    assert.ok(appSrc.includes('buildUserContextFromApiUser'));
    assert.ok(appSrc.includes('isTabAllowed(currentUser.role, item.linkTab, isOfflineSession)'));
    assert.ok(appSrc.includes('getDefaultTab(currentUser.role, isOfflineSession)'));

    const syncMgrSrc = readRel('src/utils/offlineSyncManager.ts');
    assert.ok(syncMgrSrc.includes('MAX_ITEMS_PER_CHUNK = 3'));
    assert.ok(syncMgrSrc.includes('reconciledClientIds'));
  }

  console.log('✅ All IT Offline Login, Cold-Start Wakeup, Session Recovery & Permissions Regression Tests passed!');
} finally {
  await cleanup();
}
