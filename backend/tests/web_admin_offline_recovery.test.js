import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath, pathToFileURL } from 'url';
import { jest } from '@jest/globals';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WEB_ADMIN_UTILS_DIR = path.resolve(__dirname, '../../web-admin/src/utils');
const WEB_ADMIN_ENROLMENT_DIR = path.resolve(__dirname, '../../web-admin/src/features/enrolment');
const ESBUILD_ENTRY = path.resolve(__dirname, '../../web-admin/node_modules/esbuild/lib/main.js');
const BACKEND_FRAMING_PATH = path.resolve(__dirname, '../src/utils/badgePhotoFraming.js');

/**
 * Faithful in-memory W3C IndexedDB polyfill supporting objectStores, secondary indexes,
 * and chained transaction auto-commit semantics so real offlineStore.ts and offlineSyncManager.ts
 * run unmodified in Node Jest.
 */
function createInMemoryIndexedDb() {
  const databases = new Map();

  const makeRequest = () => ({
    result: undefined,
    error: null,
    onsuccess: null,
    onerror: null,
  });

  const makeStoreAccessor = (dbState, storeName, tx) => {
    const storeState = dbState.stores.get(storeName);

    const scheduleOp = (fn) => {
      tx._pending++;
      const req = makeRequest();
      queueMicrotask(() => {
        try {
          req.result = fn();
          if (typeof req.onsuccess === 'function') {
            req.onsuccess({ target: req });
          }
        } catch (err) {
          req.error = err;
          if (typeof req.onerror === 'function') {
            req.onerror({ target: req });
          }
        } finally {
          tx._pending--;
          if (tx._pending <= 0 && !tx._completed) {
            queueMicrotask(() => {
              if (tx._pending <= 0 && !tx._completed) {
                tx._completed = true;
                if (typeof tx.oncomplete === 'function') {
                  tx.oncomplete({ target: tx });
                }
              }
            });
          }
        }
      });
      return req;
    };

    const cloneRecord = (val) => {
      if (val === null || val === undefined || typeof val !== 'object') return val;
      if (val instanceof ArrayBuffer) return val.slice(0);
      if (Array.isArray(val)) return val.map(cloneRecord);
      const copy = {};
      for (const [k, v] of Object.entries(val)) {
        copy[k] = cloneRecord(v);
      }
      return copy;
    };

    return {
      put: (val) =>
        scheduleOp(() => {
          const key = val[storeState.keyPath];
          storeState.rows.set(key, cloneRecord(val));
          return key;
        }),
      get: (key) =>
        scheduleOp(() => {
          const hit = storeState.rows.get(key);
          return hit ? cloneRecord(hit) : undefined;
        }),
      delete: (key) =>
        scheduleOp(() => {
          storeState.rows.delete(key);
          return undefined;
        }),
      getAll: () =>
        scheduleOp(() => Array.from(storeState.rows.values()).map(cloneRecord)),
      createIndex: (idxName, keyPath, opts = {}) => {
        storeState.indexes.set(idxName, { keyPath, unique: Boolean(opts.unique) });
      },
      index: (idxName) => {
        const idxDef = storeState.indexes.get(idxName) || { keyPath: idxName };
        return {
          getAll: (matchKey) =>
            scheduleOp(() =>
              Array.from(storeState.rows.values())
                .filter((row) =>
                  matchKey === undefined ? true : row[idxDef.keyPath] === matchKey
                )
                .map(cloneRecord)
            ),
        };
      },
    };
  };

  return {
    _databases: databases,
    open: (name) => {
      const req = makeRequest();
      queueMicrotask(() => {
        let dbState = databases.get(name);
        const isUpgrade = !dbState;
        if (!dbState) {
          dbState = { name, stores: new Map() };
          databases.set(name, dbState);
        }

        const dbHandle = {
          objectStoreNames: {
            contains: (storeName) => dbState.stores.has(storeName),
          },
          createObjectStore: (storeName, opts = { keyPath: 'id' }) => {
            const storeState = {
              keyPath: opts.keyPath,
              rows: new Map(),
              indexes: new Map(),
            };
            dbState.stores.set(storeName, storeState);
            return makeStoreAccessor(dbState, storeName, {
              _pending: 0,
              _completed: false,
            });
          },
          transaction: (storeNames) => {
            const tx = {
              _pending: 0,
              _completed: false,
              oncomplete: null,
              onerror: null,
              error: null,
              objectStore: (storeName) => makeStoreAccessor(dbState, storeName, tx),
            };
            return tx;
          },
        };

        req.result = dbHandle;
        if (isUpgrade && typeof req.onupgradeneeded === 'function') {
          req.onupgradeneeded({ target: req });
        }
        if (typeof req.onsuccess === 'function') {
          req.onsuccess({ target: req });
        }
      });
      return req;
    },
    _resetAll: () => {
      for (const dbState of databases.values()) {
        for (const store of dbState.stores.values()) {
          store.rows.clear();
        }
      }
    },
  };
}

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      map.set(String(k), String(v));
    },
    removeItem: (k) => {
      map.delete(String(k));
    },
    clear: () => map.clear(),
  };
}

describe('Priority 1 & 2 Frontend Contract — Safe Orphan Recovery, 413/Timeout Sync, Dependency Barrier & Framing Parity', () => {
  jest.setTimeout(30000);

  let tempDir;
  let compiledBundlePath;
  let webModules;
  let backendFraming;
  let fakeIdb;
  let storageLocal;
  let storageSession;
  let windowListeners;
  let origFetch;
  let origWindow;
  let origDocument;
  let origImage;
  let origLocalStorage;
  let origSessionStorage;
  let origIndexedDb;
  let origNavigator;

  const AGENT_ID = 'agent-iphone-test-001';
  const TINY_PHOTO_1 = `data:image/jpeg;base64,${Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48, 0x00, 0x48, 0x00, 0x00, 0xff, 0xd9,
  ]).toString('base64')}`;

  beforeAll(async () => {
    backendFraming = await import(pathToFileURL(BACKEND_FRAMING_PATH).href);
    const esbuildMod = await import(pathToFileURL(ESBUILD_ENTRY).href);
    const esbuild = esbuildMod.default || esbuildMod;

    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aotuc-web-test-'));
    compiledBundlePath = path.join(tempDir, 'web_bundle.mjs');

    const entrySource = `
      export * as offlineStore from './offlineStore.ts';
      export * as offlineSyncManager from './offlineSyncManager.ts';
      export * as badgeFraming from './badgeFraming.ts';
      export * as api from './api.ts';
    `;

    const buildOut = await esbuild.build({
      stdin: {
        contents: entrySource,
        resolveDir: WEB_ADMIN_UTILS_DIR,
        loader: 'ts',
      },
      bundle: true,
      format: 'esm',
      platform: 'browser',
      target: ['es2022'],
      write: false,
    });

    fs.writeFileSync(compiledBundlePath, buildOut.outputFiles[0].text, 'utf8');

    origFetch = globalThis.fetch;
    origWindow = globalThis.window;
    origDocument = globalThis.document;
    origImage = globalThis.Image;
    origLocalStorage = globalThis.localStorage;
    origSessionStorage = globalThis.sessionStorage;
    origIndexedDb = globalThis.indexedDB;
    origNavigator = globalThis.navigator;

    fakeIdb = createInMemoryIndexedDb();
    storageLocal = createMemoryStorage();
    storageSession = createMemoryStorage();
    windowListeners = new Map();

    globalThis.localStorage = storageLocal;
    globalThis.sessionStorage = storageSession;
    globalThis.indexedDB = fakeIdb;

    if (!globalThis.crypto || !globalThis.crypto.subtle) {
      globalThis.crypto = crypto.webcrypto;
    }

    globalThis.document = {
      createElement: (tag) => {
        if (tag !== 'canvas') return {};
        return {
          width: 0,
          height: 0,
          getContext: () => ({
            fillStyle: '#FFFFFF',
            fillRect: () => {},
            drawImage: () => {},
          }),
          toDataURL: (_mime, quality = 0.82) => {
            // Produce progressively smaller JPEGs when quality is lowered for 413 transport retry
            const payloadLen = quality <= 0.5 ? 200 : quality <= 0.65 ? 500 : 1200;
            const buf = Buffer.concat([
              Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
              Buffer.alloc(payloadLen, 0x41),
              Buffer.from([0xff, 0xd9]),
            ]);
            return `data:image/jpeg;base64,${buf.toString('base64')}`;
          },
        };
      },
    };

    globalThis.Image = class MockImage {
      constructor() {
        this.naturalWidth = 1200;
        this.naturalHeight = 1600;
        this.width = 1200;
        this.height = 1600;
        this.onload = null;
        this.onerror = null;
      }
      set src(val) {
        this._src = val;
        queueMicrotask(() => {
          if (typeof this.onload === 'function') this.onload();
        });
      }
      get src() {
        return this._src;
      }
    };

    try {
      Object.defineProperty(globalThis, 'navigator', {
        value: {
          onLine: true,
          userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) Safari/605.1.15',
        },
        configurable: true,
        writable: true,
      });
    } catch (_) {}

    globalThis.window = {
      crypto: globalThis.crypto,
      localStorage: storageLocal,
      sessionStorage: storageSession,
      indexedDB: fakeIdb,
      navigator: globalThis.navigator,
      addEventListener: (evt, fn) => {
        if (!windowListeners.has(evt)) windowListeners.set(evt, []);
        windowListeners.get(evt).push(fn);
      },
      removeEventListener: () => {},
      fetch: (...args) => globalThis.fetch(...args),
    };

    storageLocal.setItem('aotuc_auth_token', 'test-jwt-agent-iphone');
    storageSession.setItem('aotuc_auth_token', 'test-jwt-agent-iphone');

    webModules = await import(pathToFileURL(compiledBundlePath).href);
    webModules.offlineSyncManager.syncManager.destroy();
  });

  afterAll(() => {
    try {
      webModules?.offlineSyncManager?.syncManager?.destroy();
    } catch (_) {}
    if (tempDir && fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
    globalThis.fetch = origFetch;
    globalThis.window = origWindow;
    globalThis.document = origDocument;
    globalThis.Image = origImage;
    globalThis.localStorage = origLocalStorage;
    globalThis.sessionStorage = origSessionStorage;
    globalThis.indexedDB = origIndexedDb;
    if (origNavigator !== undefined) {
      try {
        Object.defineProperty(globalThis, 'navigator', {
          value: origNavigator,
          configurable: true,
          writable: true,
        });
      } catch (_) {}
    }
  });

  beforeEach(() => {
    fakeIdb._resetAll();
    storageLocal.clear();
    storageSession.clear();
    storageLocal.setItem('aotuc_auth_token', 'test-jwt-agent-iphone');
    storageSession.setItem('aotuc_auth_token', 'test-jwt-agent-iphone');
    if (globalThis.navigator) {
      try {
        globalThis.navigator.onLine = true;
      } catch (_) {}
    }
  });

  async function seedSevenSafariStuckDrafts(staleAgeMs = 180_000) {
    const { offlineStore } = webModules;
    const ownerCid = offlineStore.generateUuidV4();
    const vehicleCid = offlineStore.generateUuidV4();
    const driverCids = Array.from({ length: 5 }, () => offlineStore.generateUuidV4());

    // 1 OWNER (4 photos)
    await offlineStore.saveOfflineDraft({
      clientGeneratedId: ownerCid,
      agentUserId: AGENT_ID,
      agentName: 'Mme Kaba',
      entityType: 'OWNER',
      payload: { firstName: 'Saliou', lastName: 'Kaba', phoneNumber: '+224621110001' },
      documents: Array.from({ length: 4 }, (_, idx) => ({
        category: idx === 0 ? 'CNI_RECTO' : 'AUTRE',
        status: 'VALIDE',
        originalName: `own_${idx}.jpg`,
        mimeType: 'image/jpeg',
        base64Data: TINY_PHOTO_1,
      })),
      summary: { title: 'Propriétaire : Saliou Kaba', subtitle: 'Tél: +224621110001', commune: 'Matoto' },
    });

    // 5 DRIVERS (3 photos each = 15 photos)
    for (let i = 0; i < 5; i++) {
      await offlineStore.saveOfflineDraft({
        clientGeneratedId: driverCids[i],
        agentUserId: AGENT_ID,
        agentName: 'Mme Kaba',
        entityType: 'DRIVER',
        payload: {
          firstName: `Chauffeur${i}`,
          lastName: 'Diallo',
          phoneNumber: `+22462222000${i}`,
          licenseCategory: 'B',
        },
        documents: [
          { category: 'PHOTO_PORTRAIT', status: 'VALIDE', originalName: `p_${i}.jpg`, mimeType: 'image/jpeg', base64Data: TINY_PHOTO_1 },
          { category: 'PERMIS_CONDUIRE_RECTO', status: 'VALIDE', originalName: `pr_${i}.jpg`, mimeType: 'image/jpeg', base64Data: TINY_PHOTO_1 },
          { category: 'CNI_RECTO', status: 'VALIDE', originalName: `cni_${i}.jpg`, mimeType: 'image/jpeg', base64Data: TINY_PHOTO_1 },
        ],
        summary: { title: `Chauffeur : Chauffeur${i} Diallo`, subtitle: 'B • Matoto', commune: 'Matoto' },
      });
    }

    // 1 VEHICLE (3 photos, including CARTE_GRISE + CARTE_GRISE_VERSO) linked to offline OWNER
    await offlineStore.saveOfflineDraft({
      clientGeneratedId: vehicleCid,
      agentUserId: AGENT_ID,
      agentName: 'Mme Kaba',
      entityType: 'VEHICLE',
      parentClientMutationId: ownerCid,
      payload: {
        ownerClientGeneratedId: ownerCid,
        plateNumber: 'RC-7788-IP',
        chassisVin: '1HGCM82633A778899',
        vehicleType: 'TAXI_COLLECTIF',
        make: 'Toyota',
        model: 'Corolla',
      },
      documents: [
        { category: 'CARTE_GRISE', status: 'VALIDE', originalName: 'cg_r.jpg', mimeType: 'image/jpeg', base64Data: TINY_PHOTO_1 },
        { category: 'CARTE_GRISE_VERSO', status: 'VALIDE', originalName: 'cg_v.jpg', mimeType: 'image/jpeg', base64Data: TINY_PHOTO_1 },
        { category: 'PHOTO_VEHICULE_AVANT', status: 'VALIDE', originalName: 'veh.jpg', mimeType: 'image/jpeg', base64Data: TINY_PHOTO_1 },
      ],
      summary: { title: 'Véhicule : RC-7788-IP', subtitle: 'Toyota Corolla', commune: 'Matoto' },
    });

    // Simulate all 7 drafts left orphaned in SYNCING (Safari interrupted, stale timestamp, 0 serverRecordId)
    const oldStartIso = new Date(Date.now() - staleAgeMs).toISOString();
    const allIds = [ownerCid, ...driverCids, vehicleCid];
    for (const cid of allIds) {
      await offlineStore.updateDraftStatus(cid, 'SYNCING', {
        syncAttemptId: 'interrupted-safari-run-1',
        syncStartedAt: oldStartIso,
        serverRecordId: null,
      });
    }

    return { ownerCid, vehicleCid, driverCids, allIds };
  }

  it('1. Safely recovers all 7 orphaned SYNCING drafts (22 photos) without losing photos, idempotent IDs, or parent links', async () => {
    const { offlineStore } = webModules;
    const { ownerCid, vehicleCid, allIds } = await seedSevenSafariStuckDrafts(180_000);

    const beforeDrafts = await offlineStore.listAgentDrafts(AGENT_ID);
    expect(beforeDrafts).toHaveLength(7);
    expect(beforeDrafts.every((d) => d.syncStatus === 'SYNCING')).toBe(true);

    const recoveryRes = await offlineStore.recoverOrphanedSyncingDrafts(AGENT_ID, {
      staleThresholdMs: 90_000,
    });
    expect(recoveryRes.recoveredIds).toHaveLength(7);
    expect(recoveryRes.skippedActiveIds).toEqual([]);

    const afterDrafts = await offlineStore.listAgentDrafts(AGENT_ID);
    expect(afterDrafts.every((d) => d.syncStatus === 'PENDING')).toBe(true);

    // Total photos across all 7 drafts must remain 22 (4 + 5*3 + 3)
    const totalPhotos = afterDrafts.reduce((sum, d) => sum + (d.documents?.length || 0), 0);
    expect(totalPhotos).toBe(22);

    const recoveredIds = new Set(afterDrafts.map((d) => d.clientGeneratedId));
    for (const id of allIds) {
      expect(recoveredIds.has(id)).toBe(true);
    }

    const recoveredVehicle = afterDrafts.find((d) => d.clientGeneratedId === vehicleCid);
    expect(recoveredVehicle.parentClientMutationId).toBe(ownerCid);
  });

  it('2. REFUSES to reset SYNCING drafts covered by an active request or fresh cross-tab lock', async () => {
    const { offlineStore } = webModules;
    const { ownerCid, vehicleCid } = await seedSevenSafariStuckDrafts(5_000);

    // Fresh lock held for active request
    const locked = offlineStore.acquireOfflineSyncLock({
      agentUserId: AGENT_ID,
      lockId: 'interrupted-safari-run-1',
      draftIds: [ownerCid, vehicleCid],
      staleThresholdMs: 90_000,
    });
    expect(locked).toBe(true);

    const resWithActiveLock = await offlineStore.recoverOrphanedSyncingDrafts(AGENT_ID, {
      staleThresholdMs: 1000, // even if caller asks for small threshold, lock protects active run
    });
    expect(resWithActiveLock.recoveredIds).toHaveLength(0);
    expect(resWithActiveLock.skippedActiveIds).toHaveLength(7);

    // Also verify explicit isLocalSyncActive + matching activeRunId protection
    offlineStore.releaseOfflineSyncLock(AGENT_ID, 'interrupted-safari-run-1');
    const resLocalActive = await offlineStore.recoverOrphanedSyncingDrafts(AGENT_ID, {
      staleThresholdMs: 0,
      isLocalSyncActive: true,
      activeRunId: 'interrupted-safari-run-1',
    });
    expect(resLocalActive.recoveredIds).toHaveLength(0);
    expect(resLocalActive.skippedActiveIds).toHaveLength(7);
  });

  it('3. Exposes stuck SYNCING & FAILED drafts in getPendingCount/getQueueCounters & UI modal (no invisible queue)', async () => {
    const { offlineStore, offlineSyncManager } = webModules;
    const manager = new offlineSyncManager.OfflineSyncManager();
    manager.setAgentUserId(AGENT_ID);
    await new Promise((r) => setTimeout(r, 20));

    // Seed stuck SYNCING drafts WITHOUT running recovery first (e.g. fresh 10s age < 90s)
    await seedSevenSafariStuckDrafts(10_000);
    const drafts = await offlineStore.listAgentDrafts(AGENT_ID);
    // Flip 1 to FAILED so counters show both stuck SYNCING and FAILED
    await offlineStore.updateDraftStatus(drafts[0].clientGeneratedId, 'FAILED', {
      errorMessage: 'Timeout test',
    });

    const counters = await manager.getQueueCounters();
    const pendingCount = await manager.getPendingCount();
    expect(counters.stuckSyncingCount).toBe(6);
    expect(counters.failedCount).toBe(1);
    expect(counters.actionableCount).toBe(7);
    expect(pendingCount).toBe(7);

    manager.destroy();

    // Check UI modal and banner contracts contain visible stuck SYNCING recovery + progress
    const modalSource = fs.readFileSync(path.join(WEB_ADMIN_ENROLMENT_DIR, 'OfflineQueueModal.tsx'), 'utf8');
    expect(modalSource).toContain('Bloqué (SYNCING)');
    expect(modalSource).toContain('Débloquer en attente');
    expect(modalSource).toContain('syncProgress');

    const deskSource = fs.readFileSync(path.join(WEB_ADMIN_ENROLMENT_DIR, 'RegistrationDesk.tsx'), 'utf8');
    expect(deskSource).toContain("(!isSyncing && d.syncStatus === 'SYNCING')");
    expect(deskSource).toContain('recoverStuckDrafts');
    expect(deskSource).toContain('syncProgress');
  });

  it('4. Handles HTTP 413 by splitting chunks 1-by-1 & tightening transport compression WITHOUT mutating IndexedDB originals, maintaining OWNER -> DRIVER -> VEHICLE order', async () => {
    const { offlineStore, offlineSyncManager } = webModules;
    const manager = new offlineSyncManager.OfflineSyncManager();
    manager.setStaleSyncThresholdMs(1000);
    manager.setAgentUserId(AGENT_ID);
    await new Promise((r) => setTimeout(r, 20));

    const { ownerCid, vehicleCid } = await seedSevenSafariStuckDrafts(5_000);
    // Snapshot original IndexedDB document strings before sync
    const draftsBefore = await offlineStore.listAgentDrafts(AGENT_ID);
    const vehicleDocBefore = draftsBefore.find((d) => d.clientGeneratedId === vehicleCid).documents[0].base64Data;

    const pushCalls = [];
    const seenEntityOrder = [];
    const progressEvents = [];
    const unsub = manager.subscribe((stats) => {
      if (stats.progress) progressEvents.push(stats.progress);
    });

    globalThis.fetch = async (url, init = {}) => {
      const urlStr = String(url);
      if (urlStr.includes('/sync/push')) {
        const parsed = JSON.parse(init.body);
        pushCalls.push(parsed.items.map((it) => it.entityType));
        // Reject any batch > 1 item with HTTP 413 to test adaptive single-item split
        if (parsed.items.length > 1) {
          return new Response(
            JSON.stringify({ success: false, message: 'Payload Too Large' }),
            { status: 413, headers: { 'Content-Type': 'application/json' } }
          );
        }
        const item = parsed.items[0];
        seenEntityOrder.push(item.entityType);
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              results: [
                {
                  clientGeneratedId: item.clientGeneratedId,
                  status: 'SUCCESS',
                  serverRecordId: `srv-${item.clientGeneratedId.slice(0, 6)}`,
                  documentsPending: false,
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ success: true, data: {} }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const res = await manager.syncPendingDrafts();
    unsub();
    expect(res.success).toBe(true);
    expect(res.synced).toBe(7);
    expect(res.failed).toBe(0);

    // Every single pushed entity type stayed strictly ordered: OWNER before DRIVER before VEHICLE
    const ownerIdx = seenEntityOrder.indexOf('OWNER');
    const firstDriverIdx = seenEntityOrder.indexOf('DRIVER');
    const vehicleIdx = seenEntityOrder.indexOf('VEHICLE');
    expect(ownerIdx).toBe(0);
    expect(firstDriverIdx).toBeGreaterThan(ownerIdx);
    expect(vehicleIdx).toBeGreaterThan(firstDriverIdx);

    // Original photo in IndexedDB remained unchanged by transport compression
    const draftsAfter = await offlineStore.listAgentDrafts(AGENT_ID);
    const vehicleAfter = draftsAfter.find((d) => d.clientGeneratedId === vehicleCid);
    expect(vehicleAfter.syncStatus).toBe('SYNCED');
    expect(vehicleAfter.serverRecordId).toContain('srv-');
    expect(vehicleAfter.documents[0].base64Data).toBe(vehicleDocBefore);
    expect(progressEvents.length).toBeGreaterThan(0);

    manager.destroy();
  });

  it('5. Handles request timeout (AbortError) and missing server ACK safely without marking SYNCED or deleting data', async () => {
    const { offlineStore, offlineSyncManager } = webModules;
    const manager = new offlineSyncManager.OfflineSyncManager();
    manager.setChunkRequestTimeoutMs(80);
    manager.setAgentUserId(AGENT_ID);
    await new Promise((r) => setTimeout(r, 20));

    const cid1 = offlineStore.generateUuidV4();
    await offlineStore.saveOfflineDraft({
      clientGeneratedId: cid1,
      agentUserId: AGENT_ID,
      agentName: 'Mme Kaba',
      entityType: 'DRIVER',
      payload: { firstName: 'Timeout', lastName: 'Driver', phoneNumber: '+224620000011', licenseCategory: 'B' },
      documents: [{ category: 'PHOTO_PORTRAIT', status: 'VALIDE', base64Data: TINY_PHOTO_1 }],
      summary: { title: 'Chauffeur : Timeout Driver', subtitle: 'B', commune: 'Matoto' },
    });

    // Simulate network hang triggering AbortController timeout
    globalThis.fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });

    const timeoutRes = await manager.syncPendingDrafts();
    expect(timeoutRes.success).toBe(false);

    const afterTimeout = (await offlineStore.listAgentDrafts(AGENT_ID))[0];
    expect(afterTimeout.syncStatus).toBe('FAILED');
    expect(afterTimeout.lastErrorCode).toBe('REQUEST_TIMEOUT');
    expect(afterTimeout.documents).toHaveLength(1); // zero photo loss

    // Now test false-positive ACK protection (documentsPending: true must NEVER become SYNCED)
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          success: true,
          data: {
            results: [
              {
                clientGeneratedId: cid1,
                status: 'SUCCESS',
                serverRecordId: 'srv-partial-1',
                documentsPending: true,
              },
            ],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );

    await manager.syncPendingDrafts();
    const afterIncompleteAck = (await offlineStore.listAgentDrafts(AGENT_ID))[0];
    expect(afterIncompleteAck.syncStatus).toBe('FAILED');
    expect(afterIncompleteAck.serverRecordId).toBeNull();

    manager.destroy();
  });

  it('6. Blocks dependent child VEHICLE when offline parent OWNER returns CONFLICT (never drops child draft)', async () => {
    const { offlineStore, offlineSyncManager } = webModules;
    const manager = new offlineSyncManager.OfflineSyncManager();
    manager.setAgentUserId(AGENT_ID);
    await new Promise((r) => setTimeout(r, 20));

    const ownerCid = offlineStore.generateUuidV4();
    const vehicleCid = offlineStore.generateUuidV4();

    await offlineStore.saveOfflineDraft({
      clientGeneratedId: ownerCid,
      agentUserId: AGENT_ID,
      agentName: 'Mme Kaba',
      entityType: 'OWNER',
      payload: { firstName: 'Ibrahima', lastName: 'Bah', phoneNumber: '+224621000099' },
      summary: { title: 'Propriétaire : Ibrahima Bah', subtitle: 'Conflict test', commune: 'Matoto' },
    });
    await offlineStore.saveOfflineDraft({
      clientGeneratedId: vehicleCid,
      agentUserId: AGENT_ID,
      agentName: 'Mme Kaba',
      entityType: 'VEHICLE',
      parentClientMutationId: ownerCid,
      payload: {
        ownerClientGeneratedId: ownerCid,
        plateNumber: 'RC-9999-CF',
        chassisVin: '1HGCM82633A999900',
        vehicleType: 'TAXI_COLLECTIF',
        make: 'Toyota',
        model: 'Yaris',
      },
      summary: { title: 'Véhicule : RC-9999-CF', subtitle: 'Toyota Yaris', commune: 'Matoto' },
    });

    const pushedTypes = [];
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('/sync/push')) {
        const parsed = JSON.parse(init.body);
        for (const it of parsed.items) pushedTypes.push(it.entityType);
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              results: parsed.items.map((it) => ({
                clientGeneratedId: it.clientGeneratedId,
                status: 'CONFLICT',
                conflictCode: 'OWNER_IDENTITY_MISMATCH_ON_PHONE',
                message: 'Ce téléphone appartient déjà à un autre propriétaire.',
              })),
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    };

    const res = await manager.syncPendingDrafts();
    expect(res.success).toBe(false);
    expect(pushedTypes).toEqual(['OWNER']); // Child VEHICLE was NEVER sent after OWNER conflicted!

    const stored = await offlineStore.listAgentDrafts(AGENT_ID);
    const ownerStored = stored.find((d) => d.clientGeneratedId === ownerCid);
    const vehStored = stored.find((d) => d.clientGeneratedId === vehicleCid);
    expect(ownerStored.syncStatus).toBe('CONFLICT');
    expect(vehStored.syncStatus).toBe('FAILED');
    expect(vehStored.lastErrorCode).toBe('PARENT_DEPENDENCY_UNRESOLVED');

    manager.destroy();
  });

  it('7. Verifies Web Admin CSS computeCssSquarePortraitStyle matches Backend PdfBadgeService computeSquareCoverPlacement across ratios, zooms, and edges', () => {
    const { badgeFraming } = webModules;
    const testCases = [
      { w: 1600, h: 900, framing: { zoom: 1.0, offsetX: 0.5, offsetY: 0.5 } },
      { w: 900, h: 1600, framing: { zoom: 1.85, offsetX: 0.2, offsetY: 0.85 } },
      { w: 800, h: 800, framing: { zoom: 2.5, offsetX: 0.0, offsetY: 1.0 } },
      { w: 1200, h: 900, framing: { zoom: 4.0, offsetX: 1.0, offsetY: 0.0 } },
    ];

    const boxSize = 100; // 100px / 100% percentage equivalence
    for (const tc of testCases) {
      const css = badgeFraming.computeCssSquarePortraitStyle({
        naturalWidth: tc.w,
        naturalHeight: tc.h,
        framing: tc.framing,
      });
      const pdf = backendFraming.computeSquareCoverPlacement({
        srcWidth: tc.w,
        srcHeight: tc.h,
        frameSize: boxSize,
        framing: tc.framing,
      });

      expect(parseFloat(css.width)).toBeCloseTo(pdf.drawWidth, 2);
      expect(parseFloat(css.height)).toBeCloseTo(pdf.drawHeight, 2);
      expect(parseFloat(css.left)).toBeCloseTo(pdf.dx, 2);
      expect(parseFloat(css.top)).toBeCloseTo(pdf.dy, 2);
    }
  });
});
