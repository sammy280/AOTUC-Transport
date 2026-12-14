import { encryptOfflineData, decryptOfflineData, EncryptedPayload } from './offlineCrypto';

export type OfflineEntityType =
  | 'DRIVER'
  | 'VEHICLE'
  | 'OWNER'
  | 'UNION'
  | 'DOCUMENT'
  | 'FIELD_INSPECTION'
  | 'MISSION_REPORT';
export type OfflineSyncStatus = 'PENDING' | 'SYNCING' | 'SYNCED' | 'FAILED' | 'CONFLICT' | 'DUPLICATE';

export interface StoredDocument {
  category: string;
  status?: 'VALIDE' | 'NON_VALIDE' | 'PAS_DISPONIBLE' | string;
  statusNote?: string | null;
  originalName?: string;
  mimeType?: string;
  blob?: Blob;
  arrayBuffer?: ArrayBuffer;
  base64Data?: string;
  fileHashSha256?: string;
}

export interface OfflineDraftRecord {
  clientGeneratedId: string;
  agentUserId: string;
  agentName: string;
  deviceId: string;
  entityType: OfflineEntityType;
  encryptedPayload: EncryptedPayload;
  documents: StoredDocument[];
  summary: {
    title: string;
    subtitle: string;
    commune?: string | null;
    referenceCode?: string | null;
  };
  createdAt: string;
  updatedAt: string;
  syncStatus: OfflineSyncStatus;
  retryCount: number;
  serverRecordId?: string | null;
  errorMessage?: string | null;
  lastErrorCode?: string | null;
  syncAttemptId?: string | null;
  syncStartedAt?: string | null;
  parentClientMutationId?: string | null;
  conflictDetails?: any;
}

export const DEFAULT_ORPHAN_SYNCING_THRESHOLD_MS = 90_000;
const SYNC_ACTIVE_LOCK_KEY = 'aotuc_web_sync_active_lock';

export interface ActiveSyncLockRecord {
  lockId: string;
  agentUserId: string;
  startedAt: string;
  heartbeatAt: string;
  draftIds?: string[];
}

export interface DecryptedDraft {
  draft: OfflineDraftRecord;
  payload: any;
}

const DB_NAME = 'aotuc_web_offline_db';
const DB_VERSION = 2;
export const STORE_DRAFTS = 'offline_drafts';
export const STORE_CACHE = 'reference_cache';
export const STORE_ENROLLED_USERS = 'enrolled_users';
export const STORE_DEVICE_BINDING = 'device_binding';

let dbPromise: Promise<IDBDatabase> | null = null;

function getIndexedDB(): IDBFactory {
  if (typeof window !== 'undefined' && window.indexedDB) {
    return window.indexedDB;
  }
  if (typeof globalThis !== 'undefined' && (globalThis as any).indexedDB) {
    return (globalThis as any).indexedDB;
  }
  throw new Error('IndexedDB is not supported in this runtime environment.');
}

export function openOfflineDatabase(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    try {
      const idb = getIndexedDB();
      const request = idb.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = (event: IDBVersionChangeEvent) => {
        const db = (event.target as IDBOpenDBRequest).result;

        // 1. Offline drafts table
        if (!db.objectStoreNames.contains(STORE_DRAFTS)) {
          const draftsStore = db.createObjectStore(STORE_DRAFTS, { keyPath: 'clientGeneratedId' });
          draftsStore.createIndex('agentUserId', 'agentUserId', { unique: false });
          draftsStore.createIndex('syncStatus', 'syncStatus', { unique: false });
          draftsStore.createIndex('entityType', 'entityType', { unique: false });
          draftsStore.createIndex('createdAt', 'createdAt', { unique: false });
        }

        // 2. Reference data cache (Communes, Unions, Owners)
        if (!db.objectStoreNames.contains(STORE_CACHE)) {
          db.createObjectStore(STORE_CACHE, { keyPath: 'key' });
        }

        // 3. Enrolled users for offline login (Phase 2 & 3)
        if (!db.objectStoreNames.contains(STORE_ENROLLED_USERS)) {
          const userStore = db.createObjectStore(STORE_ENROLLED_USERS, { keyPath: 'userId' });
          userStore.createIndex('identifierHash', 'identifierHash', { unique: true });
          userStore.createIndex('identifier', 'identifier', { unique: false });
        }

        // 4. Device cryptographic binding (Phase 2)
        if (!db.objectStoreNames.contains(STORE_DEVICE_BINDING)) {
          db.createObjectStore(STORE_DEVICE_BINDING, { keyPath: 'key' });
        }
      };

      request.onsuccess = () => resolve(request.result);
      request.onerror = () => {
        dbPromise = null;
        reject(request.error || new Error('Failed to open IndexedDB database.'));
      };
      request.onblocked = () => {
        console.warn('AOTUC IndexedDB upgrade blocked by open connections in other tabs.');
      };
    } catch (err) {
      dbPromise = null;
      reject(err);
    }
  });

  return dbPromise;
}

export function generateUuidV4(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/**
 * Gets or creates a persistent registered device identifier for this browser instance.
 */
export function getRegisteredDeviceId(): string {
  const DEVICE_STORAGE_KEY = 'aotuc_web_registered_device_id';
  if (typeof window === 'undefined' || !window.localStorage) {
    return 'web-default-device';
  }

  let id = localStorage.getItem(DEVICE_STORAGE_KEY);
  if (!id) {
    id = `web-${generateUuidV4()}`;
    try {
      localStorage.setItem(DEVICE_STORAGE_KEY, id);
    } catch (_) {}
  }
  return id;
}

/**
 * Saves a new or updated draft into IndexedDB with AES-256-GCM encryption.
 */
export async function saveOfflineDraft(input: {
  clientGeneratedId?: string;
  agentUserId: string;
  agentName: string;
  entityType: OfflineEntityType;
  payload: any;
  documents?: StoredDocument[];
  parentClientMutationId?: string | null;
  summary: {
    title: string;
    subtitle: string;
    commune?: string | null;
    referenceCode?: string | null;
  };
}): Promise<OfflineDraftRecord> {
  const db = await openOfflineDatabase();
  const clientGeneratedId = input.clientGeneratedId || generateUuidV4();

  // Encrypt payload containing citizen PII
  const encryptedPayload = await encryptOfflineData(input.payload);
  const now = new Date().toISOString();

  const record: OfflineDraftRecord = {
    clientGeneratedId,
    agentUserId: input.agentUserId,
    agentName: input.agentName,
    deviceId: getRegisteredDeviceId(),
    entityType: input.entityType,
    encryptedPayload,
    documents: input.documents || [],
    summary: input.summary,
    createdAt: now,
    updatedAt: now,
    syncStatus: 'PENDING',
    retryCount: 0,
    serverRecordId: null,
    errorMessage: null,
    lastErrorCode: null,
    syncAttemptId: null,
    syncStartedAt: null,
    parentClientMutationId:
      input.parentClientMutationId ??
      input.payload?.ownerClientGeneratedId ??
      null,
  };

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_DRAFTS, 'readwrite');
    const store = tx.objectStore(STORE_DRAFTS);
    const putReq = store.put(record);

    putReq.onsuccess = () => resolve(record);
    putReq.onerror = () => reject(putReq.error || new Error('Failed to save offline draft to IndexedDB.'));
  });
}

/**
 * Retrieves a single draft by client ID and decrypts its payload.
 * Strictly verifies agentUserId ownership for multi-agent isolation.
 */
export async function getOfflineDraftDecrypted(
  clientGeneratedId: string,
  agentUserId: string
): Promise<DecryptedDraft | null> {
  const db = await openOfflineDatabase();

  const record = await new Promise<OfflineDraftRecord | null>((resolve, reject) => {
    const tx = db.transaction(STORE_DRAFTS, 'readonly');
    const store = tx.objectStore(STORE_DRAFTS);
    const getReq = store.get(clientGeneratedId);

    getReq.onsuccess = () => resolve((getReq.result as OfflineDraftRecord) || null);
    getReq.onerror = () => reject(getReq.error);
  });

  if (!record || record.agentUserId !== agentUserId) {
    return null;
  }

  const payload = await decryptOfflineData(record.encryptedPayload);
  return { draft: record, payload };
}

/**
 * Lists all drafts for the authenticated agent (sorted by newest first).
 * Does not decrypt payloads immediately for fast UI rendering.
 */
export async function listAgentDrafts(agentUserId: string): Promise<OfflineDraftRecord[]> {
  const db = await openOfflineDatabase();

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_DRAFTS, 'readonly');
    const store = tx.objectStore(STORE_DRAFTS);
    const index = store.index('agentUserId');
    const req = index.getAll(agentUserId);

    req.onsuccess = () => {
      const records = (req.result as OfflineDraftRecord[]) || [];
      records.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      resolve(records);
    };
    req.onerror = () => reject(req.error);
  });
}

const memorySyncLocks = new Map<string, ActiveSyncLockRecord>();
const releasedAttemptIds = new Set<string>();

function readRawLockRecord(agentUserId: string): ActiveSyncLockRecord | null {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(`${SYNC_ACTIVE_LOCK_KEY}:${agentUserId}`);
      if (raw) return JSON.parse(raw) as ActiveSyncLockRecord;
    }
  } catch (_) {}
  return memorySyncLocks.get(agentUserId) || null;
}

function writeRawLockRecord(agentUserId: string, lock: ActiveSyncLockRecord | null): void {
  if (!lock) {
    memorySyncLocks.delete(agentUserId);
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(`${SYNC_ACTIVE_LOCK_KEY}:${agentUserId}`);
      }
    } catch (_) {}
    return;
  }
  memorySyncLocks.set(agentUserId, lock);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(`${SYNC_ACTIVE_LOCK_KEY}:${agentUserId}`, JSON.stringify(lock));
    }
  } catch (_) {}
}

export function getActiveOfflineSyncLock(
  agentUserId: string,
  staleThresholdMs: number = DEFAULT_ORPHAN_SYNCING_THRESHOLD_MS,
  nowMs: number = Date.now()
): ActiveSyncLockRecord | null {
  if (!agentUserId) return null;
  const lock = readRawLockRecord(agentUserId);
  if (!lock || lock.agentUserId !== agentUserId) return null;
  const hbMs = Date.parse(lock.heartbeatAt || lock.startedAt);
  if (Number.isNaN(hbMs) || nowMs - hbMs >= staleThresholdMs) {
    return null;
  }
  return lock;
}

export function acquireOfflineSyncLock({
  agentUserId,
  lockId,
  draftIds = [],
  staleThresholdMs = DEFAULT_ORPHAN_SYNCING_THRESHOLD_MS,
  nowMs = Date.now(),
}: {
  agentUserId: string;
  lockId: string;
  draftIds?: string[];
  staleThresholdMs?: number;
  nowMs?: number;
}): boolean {
  if (!agentUserId || !lockId) return false;
  const current = getActiveOfflineSyncLock(agentUserId, staleThresholdMs, nowMs);
  if (current && current.lockId !== lockId) {
    return false;
  }
  const nowIso = new Date(nowMs).toISOString();
  writeRawLockRecord(agentUserId, {
    lockId,
    agentUserId,
    startedAt: current?.startedAt || nowIso,
    heartbeatAt: nowIso,
    draftIds,
  });
  return true;
}

export function refreshOfflineSyncLock(
  agentUserId: string,
  lockId: string,
  draftIds?: string[],
  nowMs: number = Date.now()
): void {
  const current = readRawLockRecord(agentUserId);
  if (!current || current.lockId !== lockId) return;
  writeRawLockRecord(agentUserId, {
    ...current,
    heartbeatAt: new Date(nowMs).toISOString(),
    ...(Array.isArray(draftIds) ? { draftIds } : {}),
  });
}

export function releaseOfflineSyncLock(
  agentUserId: string,
  lockId: string,
  { markAttemptInterrupted = false }: { markAttemptInterrupted?: boolean } = {}
): void {
  if (markAttemptInterrupted && lockId) {
    releasedAttemptIds.add(lockId);
  }
  const current = readRawLockRecord(agentUserId);
  if (current && current.lockId === lockId) {
    writeRawLockRecord(agentUserId, null);
  }
}

export function isDraftSyncStaleOrOrphaned(
  draft: OfflineDraftRecord,
  {
    staleThresholdMs = DEFAULT_ORPHAN_SYNCING_THRESHOLD_MS,
    nowMs = Date.now(),
    isLocalSyncActive = false,
    activeRunId = null,
    activeLock = null,
  }: {
    staleThresholdMs?: number;
    nowMs?: number;
    isLocalSyncActive?: boolean;
    activeRunId?: string | null;
    activeLock?: ActiveSyncLockRecord | null;
  }
): boolean {
  if (draft.syncStatus !== 'SYNCING') return false;

  // Never recover a draft belonging to a currently executing request in this tab
  if (isLocalSyncActive && activeRunId && draft.syncAttemptId === activeRunId) {
    return false;
  }
  if (isLocalSyncActive && !activeRunId) {
    return false;
  }

  // Never recover a draft covered by a fresh cross-tab lock
  if (activeLock) {
    const ownedByLock =
      (draft.syncAttemptId && draft.syncAttemptId === activeLock.lockId) ||
      (Array.isArray(activeLock.draftIds) && activeLock.draftIds.includes(draft.clientGeneratedId)) ||
      !draft.syncAttemptId;
    if (ownedByLock) {
      return false;
    }
  }

  // Explicit interruption/pagehide release of an earlier sync attempt
  if (draft.syncAttemptId && releasedAttemptIds.has(draft.syncAttemptId)) {
    return true;
  }

  const startedAtIso = draft.syncStartedAt || draft.updatedAt || draft.createdAt;
  const startedMs = Date.parse(startedAtIso);
  if (Number.isNaN(startedMs)) {
    return true;
  }
  return nowMs - startedMs >= staleThresholdMs;
}

/**
 * Safely recovers orphaned SYNCING drafts back to PENDING after verifying no active request owns them.
 * Never deletes local records, photos, idempotent IDs, or parent relationships.
 */
export async function recoverOrphanedSyncingDrafts(
  agentUserId: string,
  options?: {
    staleThresholdMs?: number;
    nowMs?: number;
    isLocalSyncActive?: boolean;
    activeRunId?: string | null;
  }
): Promise<{ recoveredIds: string[]; skippedActiveIds: string[] }> {
  if (!agentUserId) return { recoveredIds: [], skippedActiveIds: [] };

  const staleThresholdMs = Math.max(
    0,
    Number(options?.staleThresholdMs ?? DEFAULT_ORPHAN_SYNCING_THRESHOLD_MS)
  );
  const nowMs = options?.nowMs ?? Date.now();
  const activeLock = getActiveOfflineSyncLock(agentUserId, staleThresholdMs, nowMs);

  // If the caller explicitly indicates a local sync is active and no per-attempt diffing applies
  const drafts = await listAgentDrafts(agentUserId);
  const syncingDrafts = drafts.filter((d) => d.syncStatus === 'SYNCING');
  if (syncingDrafts.length === 0) {
    return { recoveredIds: [], skippedActiveIds: [] };
  }

  const toRecover: OfflineDraftRecord[] = [];
  const skippedActiveIds: string[] = [];

  for (const draft of syncingDrafts) {
    const canRecover = isDraftSyncStaleOrOrphaned(draft, {
      staleThresholdMs,
      nowMs,
      isLocalSyncActive: Boolean(options?.isLocalSyncActive),
      activeRunId: options?.activeRunId || null,
      activeLock,
    });
    if (canRecover) {
      toRecover.push(draft);
    } else {
      skippedActiveIds.push(draft.clientGeneratedId);
    }
  }

  if (toRecover.length === 0) {
    return { recoveredIds: [], skippedActiveIds };
  }

  const db = await openOfflineDatabase();
  const recoveredIds: string[] = [];
  const nowIso = new Date(nowMs).toISOString();

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_DRAFTS, 'readwrite');
    const store = tx.objectStore(STORE_DRAFTS);

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Échec de récupération des brouillons SYNCING.'));

    for (const candidate of toRecover) {
      const getReq = store.get(candidate.clientGeneratedId);
      getReq.onsuccess = () => {
        const latest = getReq.result as OfflineDraftRecord | undefined;
        if (!latest || latest.agentUserId !== agentUserId || latest.syncStatus !== 'SYNCING') {
          return;
        }
        // Re-verify freshness inside the atomic IDB transaction before mutating
        const freshLockNow = getActiveOfflineSyncLock(agentUserId, staleThresholdMs, nowMs);
        if (
          !isDraftSyncStaleOrOrphaned(latest, {
            staleThresholdMs,
            nowMs,
            isLocalSyncActive: Boolean(options?.isLocalSyncActive),
            activeRunId: options?.activeRunId || null,
            activeLock: freshLockNow,
          })
        ) {
          return;
        }
        latest.syncStatus = 'PENDING';
        latest.syncAttemptId = null;
        latest.syncStartedAt = null;
        latest.updatedAt = nowIso;
        // Preserve errorMessage if present; otherwise annotate softly without losing retries
        if (!latest.errorMessage) {
          latest.errorMessage =
            'Envoi précédent interrompu avant confirmation serveur — prêt pour reprise sécurisée.';
        }
        store.put(latest);
        recoveredIds.push(latest.clientGeneratedId);
      };
    }
  });

  return { recoveredIds, skippedActiveIds };
}

/**
 * Retrieves all pending/retryable drafts for the authenticated agent, decrypted for synchronization.
 * Automatically recovers orphaned SYNCING drafts before returning the queue unless disabled.
 */
export async function getPendingAgentDrafts(
  agentUserId: string,
  options?: {
    recoverOrphaned?: boolean;
    staleThresholdMs?: number;
    nowMs?: number;
    isLocalSyncActive?: boolean;
    activeRunId?: string | null;
  }
): Promise<DecryptedDraft[]> {
  if (options?.recoverOrphaned !== false) {
    await recoverOrphanedSyncingDrafts(agentUserId, options);
  }

  const allDrafts = await listAgentDrafts(agentUserId);
  const pendingOrFailed = allDrafts.filter(
    (d) => d.syncStatus === 'PENDING' || d.syncStatus === 'FAILED'
  );

  const decryptedList: DecryptedDraft[] = [];
  for (const draft of pendingOrFailed) {
    try {
      const payload = await decryptOfflineData(draft.encryptedPayload);
      decryptedList.push({ draft, payload });
    } catch (err) {
      console.error(`Failed to decrypt draft ${draft.clientGeneratedId}:`, err);
    }
  }

  return decryptedList;
}

/**
 * Updates the sync status and server record ID of a draft.
 */
export async function updateDraftStatus(
  clientGeneratedId: string,
  status: OfflineSyncStatus,
  updates?: {
    serverRecordId?: string | null;
    errorMessage?: string | null;
    lastErrorCode?: string | null;
    conflictDetails?: any;
    incrementRetry?: boolean;
    syncAttemptId?: string | null;
    syncStartedAt?: string | null;
  }
): Promise<void> {
  const db = await openOfflineDatabase();

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_DRAFTS, 'readwrite');
    const store = tx.objectStore(STORE_DRAFTS);
    const getReq = store.get(clientGeneratedId);

    getReq.onsuccess = () => {
      const record = getReq.result as OfflineDraftRecord;
      if (!record) {
        return resolve();
      }

      record.syncStatus = status;
      record.updatedAt = new Date().toISOString();
      if (updates?.serverRecordId !== undefined) {
        record.serverRecordId = updates.serverRecordId;
      }
      if (updates?.errorMessage !== undefined) {
        record.errorMessage = updates.errorMessage;
      }
      if (updates?.lastErrorCode !== undefined) {
        record.lastErrorCode = updates.lastErrorCode;
      }
      if (updates?.conflictDetails !== undefined) {
        record.conflictDetails = updates.conflictDetails;
      }
      if (updates?.syncAttemptId !== undefined) {
        record.syncAttemptId = updates.syncAttemptId;
      } else if (status !== 'SYNCING') {
        record.syncAttemptId = null;
      }
      if (updates?.syncStartedAt !== undefined) {
        record.syncStartedAt = updates.syncStartedAt;
      } else if (status !== 'SYNCING') {
        record.syncStartedAt = null;
      }
      if (updates?.incrementRetry) {
        record.retryCount = (record.retryCount || 0) + 1;
      }

      const putReq = store.put(record);
      putReq.onsuccess = () => resolve();
      putReq.onerror = () => reject(putReq.error);
    };

    getReq.onerror = () => reject(getReq.error);
  });
}

/**
 * Deletes a draft from IndexedDB (strictly verifying agent ownership).
 */
export async function deleteOfflineDraft(
  clientGeneratedId: string,
  agentUserId: string
): Promise<boolean> {
  const db = await openOfflineDatabase();

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_DRAFTS, 'readwrite');
    const store = tx.objectStore(STORE_DRAFTS);
    const getReq = store.get(clientGeneratedId);

    getReq.onsuccess = () => {
      const record = getReq.result as OfflineDraftRecord;
      if (!record) return resolve(false);
      if (record.agentUserId !== agentUserId) {
        return reject(new Error('Interdit : Vous ne pouvez pas supprimer les enregistrements d un autre agent.'));
      }

      const delReq = store.delete(clientGeneratedId);
      delReq.onsuccess = () => resolve(true);
      delReq.onerror = () => reject(delReq.error);
    };

    getReq.onerror = () => reject(getReq.error);
  });
}

/**
 * Saves reference datasets (communes, unions, owners) to IndexedDB cache for offline form rendering.
 */
export async function cacheReferenceData(key: string, data: any): Promise<void> {
  const db = await openOfflineDatabase();

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CACHE, 'readwrite');
    const store = tx.objectStore(STORE_CACHE);
    const putReq = store.put({
      key,
      data,
      cachedAt: new Date().toISOString(),
    });

    putReq.onsuccess = () => resolve();
    putReq.onerror = () => reject(putReq.error);
  });
}

/**
 * Retrieves cached reference datasets from IndexedDB.
 */
export async function getCachedReferenceData<T = any>(key: string): Promise<T | null> {
  const db = await openOfflineDatabase();

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CACHE, 'readonly');
    const store = tx.objectStore(STORE_CACHE);
    const getReq = store.get(key);

    getReq.onsuccess = () => {
      const result = getReq.result;
      resolve(result ? (result.data as T) : null);
    };
    getReq.onerror = () => reject(getReq.error);
  });
}
