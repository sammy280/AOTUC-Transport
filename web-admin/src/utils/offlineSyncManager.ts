import { buildApiUrl, getStoredAuthToken, optimizeImageDataUrlForTransport } from './api';
import {
  acquireOfflineSyncLock,
  DecryptedDraft,
  DEFAULT_ORPHAN_SYNCING_THRESHOLD_MS,
  generateUuidV4,
  getPendingAgentDrafts,
  getRegisteredDeviceId,
  listAgentDrafts,
  OfflineDraftRecord,
  recoverOrphanedSyncingDrafts,
  refreshOfflineSyncLock,
  releaseOfflineSyncLock,
  StoredDocument,
  updateDraftStatus,
} from './offlineStore';

const MAX_ITEMS_PER_CHUNK = 3;
const MAX_BYTES_PER_CHUNK = Math.floor(2.0 * 1024 * 1024);
const SINGLE_ITEM_OPTIMIZE_THRESHOLD_BYTES = Math.floor(1.6 * 1024 * 1024);
const DEFAULT_CHUNK_TIMEOUT_MS = 45_000;

const ENTITY_DEPENDENCY_PRIORITY: Record<string, number> = {
  UNION: 0,
  TRANSPORT_UNION: 0,
  OWNER: 1,
  DRIVER: 2,
  VEHICLE: 3,
  DOCUMENT: 4,
  FIELD_INSPECTION: 5,
  MISSION_REPORT: 5,
};

function sanitizeTelemetryLabel(raw?: string | null, maxLen = 160): string | null {
  if (!raw) return null;
  let text = String(raw).replace(/data:[a-z0-9/+.-]+;base64,[A-Za-z0-9+/=]+/gi, '[DOCUMENT_BINAIRE]');
  // Mask raw phone / NIN sequences in telemetry labels
  text = text.replace(/\b(\d{3})\d{3,8}(\d{2})\b/g, '$1***$2');
  const trimmed = text.trim().slice(0, maxLen);
  return trimmed || null;
}

export interface RemoteSyncCommandPayload {
  id: string;
  deviceId: string;
  targetAgentUserId?: string | null;
  commandType: 'SYNC_ALL' | 'SYNC_BATCH' | 'SYNC_SINGLE' | 'RETRY_FAILED';
  clientGeneratedIds?: string[] | null;
  allowDuringMaintenance?: boolean;
  status: string;
  expiresAt: string;
}

export interface SyncProgressSnapshot {
  total: number;
  processed: number;
  synced: number;
  failed: number;
  currentLabel: string | null;
}

export interface SyncManagerStats {
  isOnline: boolean;
  isSyncing: boolean;
  pendingCount: number;
  stuckSyncingCount: number;
  failedCount: number;
  lastSyncAt: string | null;
  lastSyncSummary: string | null;
  lastSyncError: string | null;
  activeRemoteCommandId?: string | null;
  progress: SyncProgressSnapshot | null;
}

export type SyncListener = (stats: SyncManagerStats) => void;

export class OfflineSyncManager {
  private isOnline: boolean = typeof navigator !== 'undefined' ? navigator.onLine : true;
  private isSyncing: boolean = false;
  private activeRunId: string | null = null;
  private activeAbortController: AbortController | null = null;
  private staleThresholdMs: number = DEFAULT_ORPHAN_SYNCING_THRESHOLD_MS;
  private chunkTimeoutMs: number = DEFAULT_CHUNK_TIMEOUT_MS;
  private lastSyncAt: string | null = null;
  private lastSyncSummary: string | null = null;
  private lastSyncError: string | null = null;
  private currentAgentUserId: string | null = null;
  private listeners: Set<SyncListener> = new Set();
  private heartbeatIntervalId: any = null;
  private activeRemoteCommandId: string | null = null;
  private progress: SyncProgressSnapshot | null = null;

  constructor() {
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => this.handleNetworkChange(true));
      window.addEventListener('offline', () => this.handleNetworkChange(false));
      window.addEventListener('pagehide', () => this.handlePageUnload());

      // Periodic connectivity & IT telemetry heartbeat
      this.heartbeatIntervalId = setInterval(() => {
        this.probeConnectivity();
      }, 30000);
    }
  }

  public setStaleSyncThresholdMs(ms: number) {
    this.staleThresholdMs = Math.max(0, Number(ms) || DEFAULT_ORPHAN_SYNCING_THRESHOLD_MS);
  }

  public setChunkRequestTimeoutMs(ms: number) {
    this.chunkTimeoutMs = Math.max(50, Number(ms) || DEFAULT_CHUNK_TIMEOUT_MS);
  }

  private handlePageUnload() {
    if (this.currentAgentUserId && this.activeRunId) {
      releaseOfflineSyncLock(this.currentAgentUserId, this.activeRunId, {
        markAttemptInterrupted: true,
      });
    }
    try {
      this.activeAbortController?.abort();
    } catch (_) {}
    this.isSyncing = false;
    this.activeRunId = null;
  }

  public setAgentUserId(agentUserId: string | null) {
    if (this.currentAgentUserId !== agentUserId) {
      this.currentAgentUserId = agentUserId;
      if (agentUserId) {
        // Recover orphaned SYNCING drafts left behind by an interrupted tab or Safari crash
        void this.recoverStuckDrafts().then(() => {
          this.notifyListeners();
        });
      } else {
        this.notifyListeners();
      }
    }
  }

  public async recoverStuckDrafts(options?: {
    staleThresholdMs?: number;
  }): Promise<{ recoveredIds: string[]; skippedActiveIds: string[] }> {
    if (!this.currentAgentUserId) {
      return { recoveredIds: [], skippedActiveIds: [] };
    }
    const res = await recoverOrphanedSyncingDrafts(this.currentAgentUserId, {
      staleThresholdMs: options?.staleThresholdMs ?? this.staleThresholdMs,
      isLocalSyncActive: this.isSyncing,
      activeRunId: this.activeRunId,
    });
    if (res.recoveredIds.length > 0) {
      this.notifyListeners();
    }
    return res;
  }

  public getStats(
    pendingCount: number = 0,
    extra: { stuckSyncingCount?: number; failedCount?: number } = {}
  ): SyncManagerStats {
    return {
      isOnline: this.isOnline,
      isSyncing: this.isSyncing,
      pendingCount,
      stuckSyncingCount: extra.stuckSyncingCount ?? 0,
      failedCount: extra.failedCount ?? 0,
      lastSyncAt: this.lastSyncAt,
      lastSyncSummary: this.lastSyncSummary,
      lastSyncError: this.lastSyncError,
      activeRemoteCommandId: this.activeRemoteCommandId,
      progress: this.progress ? { ...this.progress } : null,
    };
  }

  public subscribe(listener: SyncListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public notifyListeners() {
    if (this.listeners.size === 0) return;
    this.getQueueCounters().then((counters) => {
      const stats = this.getStats(counters.actionableCount, {
        stuckSyncingCount: counters.stuckSyncingCount,
        failedCount: counters.failedCount,
      });
      this.listeners.forEach((fn) => {
        try {
          fn(stats);
        } catch (_) {}
      });
    });
  }

  public async getQueueCounters(): Promise<{
    actionableCount: number;
    pendingCount: number;
    failedCount: number;
    stuckSyncingCount: number;
    syncedCount: number;
  }> {
    if (!this.currentAgentUserId) {
      return { actionableCount: 0, pendingCount: 0, failedCount: 0, stuckSyncingCount: 0, syncedCount: 0 };
    }
    try {
      const drafts = await listAgentDrafts(this.currentAgentUserId);
      const pendingCount = drafts.filter((d) => d.syncStatus === 'PENDING').length;
      const failedCount = drafts.filter(
        (d) => d.syncStatus === 'FAILED' || d.syncStatus === 'CONFLICT'
      ).length;
      const stuckSyncingCount = !this.isSyncing
        ? drafts.filter((d) => d.syncStatus === 'SYNCING').length
        : 0;
      const syncedCount = drafts.filter(
        (d) => d.syncStatus === 'SYNCED' || d.syncStatus === 'DUPLICATE'
      ).length;
      // Include PENDING, FAILED and orphaned SYNCING in actionable count so blocked items are never invisible
      const actionableCount = pendingCount + drafts.filter((d) => d.syncStatus === 'FAILED').length + stuckSyncingCount;
      return {
        actionableCount,
        pendingCount,
        failedCount,
        stuckSyncingCount,
        syncedCount,
      };
    } catch (_) {
      return { actionableCount: 0, pendingCount: 0, failedCount: 0, stuckSyncingCount: 0, syncedCount: 0 };
    }
  }

  public async getPendingCount(): Promise<number> {
    const counters = await this.getQueueCounters();
    return counters.actionableCount;
  }

  public async probeConnectivity(): Promise<boolean> {
    if (typeof window === 'undefined') return true;
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 4000);

      const res = await fetch(buildApiUrl('/api/v1/health'), {
        method: 'GET',
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      const reachable = res.status >= 200 && res.status < 500;
      this.handleNetworkChange(reachable);
      return reachable;
    } catch (_) {
      this.handleNetworkChange(false);
      return false;
    }
  }

  private handleNetworkChange(online: boolean) {
    const wasOffline = !this.isOnline;
    this.isOnline = online;

    if (wasOffline && online) {
      // Reconnected: recover any stale SYNCING items, report telemetry, run queued remote commands, and auto-sync
      this.recoverStuckDrafts()
        .then(() => this.sendHeartbeatAndCheckCommands())
        .then(() => {
          if (!this.isSyncing) {
            this.syncPendingDrafts();
          }
        });
    } else {
      this.notifyListeners();
    }
  }

  /**
   * Converts stored binary Blobs/ArrayBuffers into Base64 for the sync API contract.
   */
  private async formatInlineDocument(doc: StoredDocument): Promise<any> {
    let base64 = doc.base64Data || '';

    if (!base64 && doc.blob) {
      base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(doc.blob!);
      });
    } else if (!base64 && doc.arrayBuffer) {
      let binary = '';
      const bytes = new Uint8Array(doc.arrayBuffer);
      for (let i = 0; i < bytes.byteLength; i++) {
        binary += String.fromCharCode(bytes[i]);
      }
      base64 = `data:${doc.mimeType || 'image/jpeg'};base64,${btoa(binary)}`;
    }

    return {
      category: doc.category,
      status: doc.status || (base64 ? 'VALIDE' : 'PAS_DISPONIBLE'),
      statusNote: doc.statusNote ?? null,
      originalName: doc.originalName || `${doc.category.toLowerCase()}.jpg`,
      mimeType: doc.mimeType || 'image/jpeg',
      base64Data: base64,
      fileHashSha256: doc.fileHashSha256 || null,
    };
  }

  /**
   * Builds metadata-only privacy-safe telemetry items for the active agent.
   * Zero decrypted citizen PII, NIN, raw phones, or Base64 attachments leave this function.
   */
  public async buildSafeQueueTelemetry(agentUserId: string): Promise<any[]> {
    const drafts: OfflineDraftRecord[] = await listAgentDrafts(agentUserId);
    const ordered = drafts
      .filter((d) => d.agentUserId === agentUserId)
      .slice(0, 200);

    return ordered.map((d) => {
      const normalizedStatus =
        d.syncStatus === 'DUPLICATE' ? 'SYNCED' : d.syncStatus || 'PENDING';
      const labelSource = `${d.summary?.title || d.entityType}${d.summary?.referenceCode ? ` • ${d.summary.referenceCode}` : ''}`;
      return {
        clientGeneratedId: d.clientGeneratedId,
        entityType: d.entityType === 'UNION' ? 'UNION' : d.entityType,
        localStatus: ['PENDING', 'SYNCING', 'FAILED', 'CONFLICT', 'SYNCED'].includes(normalizedStatus)
          ? normalizedStatus
          : 'PENDING',
        displayLabel: sanitizeTelemetryLabel(labelSource, 160) || d.entityType,
        communeName: sanitizeTelemetryLabel(d.summary?.commune || null, 80),
        parentClientMutationId: d.parentClientMutationId || null,
        documentsCount: Array.isArray(d.documents) ? d.documents.length : 0,
        hasPhotos:
          Array.isArray(d.documents) &&
          d.documents.some((doc) => Boolean(doc.base64Data || doc.blob || doc.arrayBuffer)),
        retryCount: Number(d.retryCount || 0),
        errorCode: d.lastErrorCode || null,
        errorMessage: sanitizeTelemetryLabel(d.errorMessage || null, 240),
        conflictCode: d.conflictDetails?.conflictCode || null,
        serverRecordId: d.serverRecordId || null,
        createdOfflineAt: d.createdAt,
        lastAttemptAt: d.updatedAt || null,
      };
    });
  }

  /**
   * Sends device queue telemetry heartbeat, reconciles items already confirmed on server,
   * and executes any pending RemoteSyncCommand authorized for this device & agent.
   */
  public async sendHeartbeatAndCheckCommands(options?: {
    communeId?: string | null;
    allowExecuteCommand?: boolean;
  }): Promise<{ ok: boolean; reconciledCount: number; pendingCommandsCount: number }> {
    const token = getStoredAuthToken();
    if (!token || !this.currentAgentUserId) {
      return { ok: false, reconciledCount: 0, pendingCommandsCount: 0 };
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { ok: false, reconciledCount: 0, pendingCommandsCount: 0 };
    }

    try {
      if (!this.isSyncing) {
        await this.recoverStuckDrafts();
      }
      const deviceId = getRegisteredDeviceId();
      const items = await this.buildSafeQueueTelemetry(this.currentAgentUserId);
      const res = await fetch(buildApiUrl('/api/v1/sync/device-heartbeat'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'X-Device-Id': deviceId,
        },
        body: JSON.stringify({
          deviceId,
          platform: 'WEB_ADMIN',
          appVersion: 'web-2.0.0',
          deviceModel:
            typeof navigator !== 'undefined' && navigator.userAgent
              ? navigator.userAgent.slice(0, 100)
              : 'Web Browser',
          communeId: options?.communeId || null,
          syncInProgress: this.isSyncing,
          lastSyncAt: this.lastSyncAt,
          items,
        }),
      });

      if (!res.ok) {
        return { ok: false, reconciledCount: 0, pendingCommandsCount: 0 };
      }

      const body = await res.json().catch(() => null);
      const data = body?.data;
      const reconciledIds: string[] = Array.isArray(data?.reconciledClientIds)
        ? data.reconciledClientIds
        : [];
      for (const cid of reconciledIds) {
        await updateDraftStatus(cid, 'SYNCED', {
          errorMessage: null,
        });
      }
      if (reconciledIds.length > 0) {
        this.notifyListeners();
      }

      const commands: RemoteSyncCommandPayload[] = Array.isArray(data?.pendingCommands)
        ? data.pendingCommands
        : [];

      if (options?.allowExecuteCommand !== false && commands.length > 0 && !this.isSyncing) {
        const eligible = commands.find(
          (cmd) =>
            !cmd.targetAgentUserId || cmd.targetAgentUserId === this.currentAgentUserId
        );
        if (eligible) {
          await this.executeRemoteCommand(eligible);
        }
      }

      return {
        ok: true,
        reconciledCount: reconciledIds.length,
        pendingCommandsCount: commands.length,
      };
    } catch (_) {
      return { ok: false, reconciledCount: 0, pendingCommandsCount: 0 };
    }
  }

  /**
   * Executes an IT-initiated RemoteSyncCommand cleanly under the active agent's session,
   * sending ACK + per-chunk progress while strictly isolating drafts to currentAgentUserId.
   */
  public async executeRemoteCommand(command: RemoteSyncCommandPayload): Promise<{
    success: boolean;
    total: number;
    synced: number;
    failed: number;
    message: string;
  }> {
    if (command.targetAgentUserId && command.targetAgentUserId !== this.currentAgentUserId) {
      return {
        success: false,
        total: 0,
        synced: 0,
        failed: 0,
        message: 'Commande ciblant un autre agent — exécution bloquée par isolation locale.',
      };
    }

    const token = getStoredAuthToken();
    const deviceId = getRegisteredDeviceId();
    if (!token || !this.currentAgentUserId) {
      return { success: false, total: 0, synced: 0, failed: 0, message: 'Session absente.' };
    }

    const headerCmd: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      'X-Device-Id': deviceId,
      'X-IT-Sync-Command-Id': command.id,
    };

    try {
      const ackRes = await fetch(buildApiUrl(`/api/v1/sync/commands/${command.id}/ack`), {
        method: 'POST',
        headers: headerCmd,
        body: JSON.stringify({ deviceId, totalItems: 0 }),
      });
      if (!ackRes.ok) {
        const errBody = await ackRes.json().catch(() => null);
        return {
          success: false,
          total: 0,
          synced: 0,
          failed: 0,
          message: errBody?.message || 'Accusé de réception refusé par le serveur.',
        };
      }
    } catch (_) {
      return { success: false, total: 0, synced: 0, failed: 0, message: 'Réseau indisponible pour ACK.' };
    }

    this.activeRemoteCommandId = command.id;
    try {
      const onlyClientIds =
        command.commandType === 'SYNC_BATCH' || command.commandType === 'SYNC_SINGLE'
          ? Array.isArray(command.clientGeneratedIds)
            ? command.clientGeneratedIds
            : []
          : undefined;

      const summary = await this.syncPendingDrafts({
        onlyClientIds,
        onlyFailedOrConflict: command.commandType === 'RETRY_FAILED',
        remoteCommandId: command.id,
        triggerType: `REMOTE_${command.commandType}`,
      });
      return summary;
    } finally {
      this.activeRemoteCommandId = null;
      this.notifyListeners();
    }
  }

  /**
   * Re-encodes oversized inline image attachments ONLY on a transient HTTP wire copy.
   * Original attachments inside IndexedDB remain completely untouched.
   */
  private async compressWireItemForTransport(
    wireItem: any,
    options: { maxDimension?: number; targetMaxBytes?: number } = {}
  ): Promise<{ wireItem: any; byteEstimate: number }> {
    const docs: any[] = Array.isArray(wireItem?.payload?.documents)
      ? wireItem.payload.documents
      : [];
    if (docs.length === 0) {
      return { wireItem, byteEstimate: JSON.stringify(wireItem).length };
    }

    const compressedDocs: any[] = [];
    for (const doc of docs) {
      if (doc?.base64Data && String(doc.base64Data).startsWith('data:image/')) {
        try {
          const opt = await optimizeImageDataUrlForTransport(doc.base64Data, {
            maxDimension: options.maxDimension ?? 1200,
            targetMaxBytes: options.targetMaxBytes ?? 360 * 1024,
          });
          if (opt && opt.dataUrl.length < String(doc.base64Data).length) {
            compressedDocs.push({
              ...doc,
              mimeType: opt.mimeType,
              base64Data: opt.dataUrl,
              fileHashSha256: opt.fileHashSha256 || doc.fileHashSha256 || null,
            });
            continue;
          }
        } catch (_) {}
      }
      compressedDocs.push(doc);
    }

    const nextWireItem = {
      ...wireItem,
      payload: {
        ...wireItem.payload,
        documents: compressedDocs,
      },
    };
    return { wireItem: nextWireItem, byteEstimate: JSON.stringify(nextWireItem).length };
  }

  private async sendChunkFetchWithTimeout({
    token,
    deviceId,
    remoteCommandId,
    triggerType,
    items,
  }: {
    token: string;
    deviceId: string;
    remoteCommandId: string | null;
    triggerType: string;
    items: any[];
  }): Promise<Response> {
    const pushHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      'X-Device-Id': deviceId,
    };
    if (remoteCommandId) {
      pushHeaders['X-IT-Sync-Command-Id'] = remoteCommandId;
    }

    const controller = new AbortController();
    this.activeAbortController = controller;
    const timeoutId = setTimeout(() => controller.abort(), this.chunkTimeoutMs);

    try {
      return await fetch(buildApiUrl('/api/v1/sync/push'), {
        method: 'POST',
        headers: pushHeaders,
        signal: controller.signal,
        body: JSON.stringify({
          deviceId,
          remoteCommandId,
          triggerType,
          items,
        }),
      });
    } finally {
      clearTimeout(timeoutId);
      if (this.activeAbortController === controller) {
        this.activeAbortController = null;
      }
    }
  }

  /**
   * Main synchronization routine: safely recovers orphaned SYNCING drafts, acquires a cross-tab lock,
   * respects strict topological dependencies (OWNER -> DRIVER -> VEHICLE -> DOCUMENT), compresses oversized
   * wire payloads without mutating IndexedDB originals, handles HTTP 413 with single-item splitting & timeouts,
   * and marks SYNCED strictly upon explicit server ACK.
   */
  public async syncPendingDrafts(options?: {
    onlyClientIds?: string[];
    onlyFailedOrConflict?: boolean;
    remoteCommandId?: string | null;
    triggerType?: string;
    staleThresholdMs?: number;
  }): Promise<{
    success: boolean;
    total: number;
    synced: number;
    failed: number;
    message: string;
  }> {
    if (this.isSyncing) {
      return {
        success: false,
        total: 0,
        synced: 0,
        failed: 0,
        message: 'Une synchronisation est déjà en cours.',
      };
    }

    if (!this.currentAgentUserId) {
      return {
        success: false,
        total: 0,
        synced: 0,
        failed: 0,
        message: 'Aucun utilisateur connecté pour la synchronisation.',
      };
    }

    const token = getStoredAuthToken();
    if (!token) {
      this.lastSyncError = 'Session expirée. Veuillez vous reconnecter pour synchroniser.';
      this.notifyListeners();
      return {
        success: false,
        total: 0,
        synced: 0,
        failed: 0,
        message: 'Session expirée. Veuillez vous reconnecter.',
      };
    }

    const agentId = this.currentAgentUserId;
    const staleMs = options?.staleThresholdMs ?? this.staleThresholdMs;
    const runId = generateUuidV4();

    if (!acquireOfflineSyncLock({ agentUserId: agentId, lockId: runId, staleThresholdMs: staleMs })) {
      return {
        success: false,
        total: 0,
        synced: 0,
        failed: 0,
        message: 'Une synchronisation active est déjà verrouillée dans un autre onglet.',
      };
    }

    this.isSyncing = true;
    this.activeRunId = runId;
    this.lastSyncError = null;
    this.progress = null;
    this.notifyListeners();

    const lockHeartbeat = setInterval(() => {
      refreshOfflineSyncLock(agentId, runId);
    }, 4000);

    const deviceId = getRegisteredDeviceId();
    const remoteCommandId = options?.remoteCommandId || null;
    const triggerType = options?.triggerType || (remoteCommandId ? 'REMOTE_IT' : 'MANUAL');

    const reportRemoteProgress = async (payload: {
      status: 'EXECUTING' | 'COMPLETED' | 'PARTIAL' | 'FAILED';
      totalItems: number;
      processedItems: number;
      acceptedCount: number;
      duplicateCount: number;
      conflictCount: number;
      failedCount: number;
    }) => {
      if (!remoteCommandId) return;
      await fetch(buildApiUrl(`/api/v1/sync/commands/${remoteCommandId}/progress`), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'X-Device-Id': deviceId,
          'X-IT-Sync-Command-Id': remoteCommandId,
        },
        body: JSON.stringify({ deviceId, ...payload }),
      }).catch(() => {});
    };

    try {
      // Recover any stale/orphaned SYNCING drafts from crashed/closed tabs BEFORE querying candidates
      await recoverOrphanedSyncingDrafts(agentId, {
        staleThresholdMs: staleMs,
        isLocalSyncActive: false,
        activeRunId: null,
      });

      let candidateDrafts: DecryptedDraft[];
      if (options?.onlyFailedOrConflict) {
        const all = await listAgentDrafts(agentId);
        const filtered = all.filter(
          (d) =>
            (d.syncStatus === 'FAILED' || d.syncStatus === 'CONFLICT') &&
            (!options.onlyClientIds || options.onlyClientIds.includes(d.clientGeneratedId))
        );
        const allPending = await getPendingAgentDrafts(agentId, { recoverOrphaned: false });
        const pendingMap = new Map(allPending.map((p) => [p.draft.clientGeneratedId, p]));
        candidateDrafts = filtered
          .map((d) => pendingMap.get(d.clientGeneratedId))
          .filter((x): x is DecryptedDraft => Boolean(x));
      } else {
        const allPending = await getPendingAgentDrafts(agentId, { recoverOrphaned: false });
        candidateDrafts = Array.isArray(options?.onlyClientIds)
          ? allPending.filter((p) => options.onlyClientIds!.includes(p.draft.clientGeneratedId))
          : allPending;
      }

      // Strict topological sort: UNION (0) -> OWNER (1) -> DRIVER (2) -> VEHICLE (3) -> DOCUMENT (4)
      candidateDrafts.sort((a, b) => {
        const pa = ENTITY_DEPENDENCY_PRIORITY[a.draft.entityType] ?? 9;
        const pb = ENTITY_DEPENDENCY_PRIORITY[b.draft.entityType] ?? 9;
        if (pa !== pb) return pa - pb;
        return new Date(a.draft.createdAt).getTime() - new Date(b.draft.createdAt).getTime();
      });

      if (candidateDrafts.length === 0) {
        await reportRemoteProgress({
          status: 'COMPLETED',
          totalItems: 0,
          processedItems: 0,
          acceptedCount: 0,
          duplicateCount: 0,
          conflictCount: 0,
          failedCount: 0,
        });
        this.isSyncing = false;
        this.activeRunId = null;
        this.progress = null;
        this.lastSyncSummary = 'Aucun enregistrement en attente.';
        this.notifyListeners();
        return {
          success: true,
          total: 0,
          synced: 0,
          failed: 0,
          message: 'Aucun enregistrement en attente de synchronisation.',
        };
      }

      const runStartedIso = new Date().toISOString();
      const draftIds = candidateDrafts.map((c) => c.draft.clientGeneratedId);
      refreshOfflineSyncLock(agentId, runId, draftIds);

      for (const item of candidateDrafts) {
        await updateDraftStatus(item.draft.clientGeneratedId, 'SYNCING', {
          syncAttemptId: runId,
          syncStartedAt: runStartedIso,
        });
      }
      this.progress = {
        total: candidateDrafts.length,
        processed: 0,
        synced: 0,
        failed: 0,
        currentLabel: candidateDrafts[0]?.draft.summary?.title || null,
      };
      this.notifyListeners();

      const preparedEntries: Array<{ draftItem: DecryptedDraft; wireItem: any; byteEstimate: number }> = [];
      for (const item of candidateDrafts) {
        const formattedDocs = [];
        if (Array.isArray(item.draft.documents) && item.draft.documents.length > 0) {
          for (const doc of item.draft.documents) {
            try {
              const formatted = await this.formatInlineDocument(doc);
              if (formatted.base64Data || formatted.status) {
                formattedDocs.push(formatted);
              }
            } catch (docErr) {
              console.warn(`Could not format document for draft ${item.draft.clientGeneratedId}:`, docErr);
            }
          }
        }

        let wireItem = {
          clientGeneratedId: item.draft.clientGeneratedId,
          agentUserId: item.draft.agentUserId,
          entityType: item.draft.entityType,
          createdOfflineAt: item.draft.createdAt,
          payload: {
            ...item.payload,
            agentUserId: item.draft.agentUserId,
            agentName: item.draft.agentName,
            documents: formattedDocs,
          },
        };
        let byteEstimate = JSON.stringify(wireItem).length;

        // Protect single multi-photo items from HTTP 413 without modifying IndexedDB originals
        if (byteEstimate > SINGLE_ITEM_OPTIMIZE_THRESHOLD_BYTES) {
          const optimized = await this.compressWireItemForTransport(wireItem);
          wireItem = optimized.wireItem;
          byteEstimate = optimized.byteEstimate;
        }

        preparedEntries.push({
          draftItem: item,
          wireItem,
          byteEstimate,
        });
      }

      // Partition into dependency-ordered payload-safe chunks (keep different priorities isolated if owner/vehicle pairing could split across chunks)
      const chunks: typeof preparedEntries[] = [];
      let currentChunk: typeof preparedEntries = [];
      let currentBytes = 0;
      for (const entry of preparedEntries) {
        const priority = ENTITY_DEPENDENCY_PRIORITY[entry.draftItem.draft.entityType] ?? 9;
        const currentChunkHasLowerOrDifferentParentTier =
          currentChunk.length > 0 &&
          priority >= 3 &&
          currentChunk.some(
            (c) => (ENTITY_DEPENDENCY_PRIORITY[c.draftItem.draft.entityType] ?? 9) < 3
          );
        if (
          currentChunk.length >= MAX_ITEMS_PER_CHUNK ||
          currentChunkHasLowerOrDifferentParentTier ||
          (currentChunk.length > 0 && currentBytes + entry.byteEstimate > MAX_BYTES_PER_CHUNK)
        ) {
          chunks.push(currentChunk);
          currentChunk = [];
          currentBytes = 0;
        }
        currentChunk.push(entry);
        currentBytes += entry.byteEstimate;
      }
      if (currentChunk.length > 0) chunks.push(currentChunk);

      let syncedCount = 0;
      let duplicateCount = 0;
      let conflictCount = 0;
      let failedCount = 0;
      let processedCount = 0;
      const blockedParentClientIds = new Set<string>();

      const applyMatchedResults = async (
        targetEntries: typeof preparedEntries,
        results: any[]
      ) => {
        for (const entry of targetEntries) {
          const cid = entry.draftItem.draft.clientGeneratedId;
          const matched = results.find((r) => r.clientGeneratedId === cid);
          processedCount++;
          this.progress = {
            total: candidateDrafts.length,
            processed: processedCount,
            synced: syncedCount,
            failed: failedCount,
            currentLabel: entry.draftItem.draft.summary?.title || null,
          };

          if (matched) {
            const hasConfirmedAck =
              (matched.status === 'SUCCESS' ||
                matched.status === 'ALREADY_SYNCED' ||
                matched.status === 'DUPLICATE') &&
              !matched.documentsPending &&
              Boolean(matched.serverRecordId || matched.personId);

            if (hasConfirmedAck) {
              await updateDraftStatus(cid, 'SYNCED', {
                serverRecordId: matched.serverRecordId || matched.personId || null,
                errorMessage: null,
                lastErrorCode: null,
              });
              syncedCount++;
              if (matched.status !== 'SUCCESS') duplicateCount++;
            } else if (matched.status === 'CONFLICT') {
              blockedParentClientIds.add(cid);
              await updateDraftStatus(cid, 'CONFLICT', {
                errorMessage: matched.message || 'Conflit détecté avec un enregistrement existant.',
                lastErrorCode: matched.conflictCode || 'SYNC_CONFLICT',
                conflictDetails: matched,
              });
              conflictCount++;
              failedCount++;
            } else {
              blockedParentClientIds.add(cid);
              await updateDraftStatus(cid, 'FAILED', {
                errorMessage:
                  matched.error ||
                  matched.message ||
                  (matched.documentsPending
                    ? 'Pièces jointes incomplètes côté serveur — nouvelle tentative requise.'
                    : 'Échec de synchronisation.'),
                lastErrorCode: matched.errorCode || 'SYNC_ITEM_FAILED',
                incrementRetry: true,
              });
              failedCount++;
            }
          } else {
            await updateDraftStatus(cid, 'PENDING', {
              errorMessage: 'Aucune confirmation serveur reçue pour ce dossier.',
              lastErrorCode: 'MISSING_SERVER_ACK',
              incrementRetry: true,
            });
            failedCount++;
          }
        }
      };

      const processEntryBatch = async (batch: typeof preparedEntries, allowSingleSplit = true): Promise<void> => {
        // Guard against sending vehicles whose dependent offline OWNER failed or conflicted
        const sendable: typeof preparedEntries = [];
        for (const entry of batch) {
          const parentOwnerCid =
            entry.draftItem.draft.parentClientMutationId ||
            entry.draftItem.payload?.ownerClientGeneratedId ||
            null;
          if (
            entry.draftItem.draft.entityType === 'VEHICLE' &&
            parentOwnerCid &&
            blockedParentClientIds.has(parentOwnerCid)
          ) {
            processedCount++;
            failedCount++;
            await updateDraftStatus(entry.draftItem.draft.clientGeneratedId, 'FAILED', {
              errorMessage:
                'Propriétaire associé non résolu (conflit ou erreur) — véhicule conservé localement en sécurité.',
              lastErrorCode: 'PARENT_DEPENDENCY_UNRESOLVED',
            });
            continue;
          }
          sendable.push(entry);
        }

        if (sendable.length === 0) return;

        let response: Response;
        try {
          response = await this.sendChunkFetchWithTimeout({
            token,
            deviceId,
            remoteCommandId,
            triggerType,
            items: sendable.map((c) => c.wireItem),
          });
        } catch (chunkErr: any) {
          const isTimeout = chunkErr?.name === 'AbortError';
          if (isTimeout) {
            for (const entry of sendable) {
              processedCount++;
              failedCount++;
              blockedParentClientIds.add(entry.draftItem.draft.clientGeneratedId);
              await updateDraftStatus(entry.draftItem.draft.clientGeneratedId, 'FAILED', {
                errorMessage:
                  'Délai d attente dépassé lors de l envoi au serveur (timeout) — dossier et photos conservés.',
                lastErrorCode: 'REQUEST_TIMEOUT',
                incrementRetry: true,
              });
            }
            return;
          }
          throw chunkErr;
        }

        if (response.status === 413) {
          // HTTP 413 Payload Too Large -> split multi-item chunks 1-by-1 and optimize wire attachments
          if (allowSingleSplit && sendable.length > 1) {
            for (const single of sendable) {
              await processEntryBatch([single], false);
            }
            return;
          }
          if (sendable.length === 1) {
            const retried = await this.compressWireItemForTransport(sendable[0].wireItem, {
              maxDimension: 960,
              targetMaxBytes: 240 * 1024,
            });
            const retryRes = await this.sendChunkFetchWithTimeout({
              token,
              deviceId,
              remoteCommandId,
              triggerType,
              items: [retried.wireItem],
            });
            if (retryRes.ok) {
              const retryBody = await retryRes.json();
              const retryResults: any[] = Array.isArray(retryBody?.data?.results)
                ? retryBody.data.results
                : [];
              await applyMatchedResults(sendable, retryResults);
              return;
            }
          }

          for (const entry of sendable) {
            processedCount++;
            failedCount++;
            blockedParentClientIds.add(entry.draftItem.draft.clientGeneratedId);
            await updateDraftStatus(entry.draftItem.draft.clientGeneratedId, 'FAILED', {
              errorMessage:
                'Lot trop volumineux (HTTP 413) — photos conservées localement. Essayez un envoi individuel ou réduisez la résolution.',
              lastErrorCode: 'HTTP_413_PAYLOAD_TOO_LARGE',
              incrementRetry: true,
            });
          }
          return;
        }

        if (!response.ok) {
          const errorBody = await response.json().catch(() => null);
          for (const entry of sendable) {
            processedCount++;
            failedCount++;
            blockedParentClientIds.add(entry.draftItem.draft.clientGeneratedId);
            await updateDraftStatus(entry.draftItem.draft.clientGeneratedId, 'FAILED', {
              errorMessage:
                errorBody?.message ||
                `Le serveur a répondu avec l'erreur HTTP ${response.status} lors de la synchronisation.`,
              lastErrorCode: errorBody?.code || `HTTP_${response.status}`,
              incrementRetry: true,
            });
          }
          return;
        }

        const syncResult = await response.json();
        const results: any[] = Array.isArray(syncResult?.data?.results)
          ? syncResult.data.results
          : [];
        await applyMatchedResults(sendable, results);
      };

      for (const chunk of chunks) {
        this.progress = {
          total: candidateDrafts.length,
          processed: processedCount,
          synced: syncedCount,
          failed: failedCount,
          currentLabel: chunk[0]?.draftItem.draft.summary?.title || null,
        };
        this.notifyListeners();

        await processEntryBatch(chunk, true);

        await reportRemoteProgress({
          status: 'EXECUTING',
          totalItems: candidateDrafts.length,
          processedItems: processedCount,
          acceptedCount: Math.max(0, syncedCount - duplicateCount),
          duplicateCount,
          conflictCount,
          failedCount,
        });
        this.notifyListeners();
      }

      const terminalStatus =
        failedCount === 0
          ? 'COMPLETED'
          : syncedCount > 0
          ? 'PARTIAL'
          : 'FAILED';

      await reportRemoteProgress({
        status: terminalStatus,
        totalItems: candidateDrafts.length,
        processedItems: candidateDrafts.length,
        acceptedCount: Math.max(0, syncedCount - duplicateCount),
        duplicateCount,
        conflictCount,
        failedCount,
      });

      this.isOnline = true;
      this.lastSyncAt = new Date().toISOString();
      this.lastSyncSummary = `${syncedCount} synchronisé(s), ${failedCount} échec(s) / conflit(s)`;

      return {
        success: failedCount === 0,
        total: candidateDrafts.length,
        synced: syncedCount,
        failed: failedCount,
        message: this.lastSyncSummary,
      };
    } catch (err: any) {
      console.error('Offline synchronization failed:', err);

      // Revert ONLY drafts belonging to THIS run back to PENDING — NEVER delete unconfirmed local records
      const allDrafts = await listAgentDrafts(agentId);
      for (const draft of allDrafts) {
        if (
          draft.syncStatus === 'SYNCING' &&
          (!draft.syncAttemptId || draft.syncAttemptId === runId)
        ) {
          await updateDraftStatus(draft.clientGeneratedId, 'PENDING', {
            errorMessage:
              err?.message ||
              'Synchronisation interrompue avant confirmation serveur — dossier conservé.',
            lastErrorCode: err?.name === 'AbortError' ? 'REQUEST_TIMEOUT' : 'NETWORK_INTERRUPTED',
            incrementRetry: true,
          });
        }
      }

      const isNetworkIssue =
        err?.name === 'TypeError' ||
        err?.message?.includes('fetch') ||
        err?.message?.includes('Network');
      if (isNetworkIssue) {
        this.isOnline = false;
      }

      this.lastSyncError = err?.message || 'Erreur réseau lors de la synchronisation.';
      return {
        success: false,
        total: 0,
        synced: 0,
        failed: 1,
        message: this.lastSyncError || 'Erreur de synchronisation.',
      };
    } finally {
      clearInterval(lockHeartbeat);
      releaseOfflineSyncLock(agentId, runId);
      this.isSyncing = false;
      this.activeRunId = null;
      this.progress = null;
      this.notifyListeners();
    }
  }

  public destroy() {
    if (this.heartbeatIntervalId) {
      clearInterval(this.heartbeatIntervalId);
    }
    this.listeners.clear();
  }
}

export const syncManager = new OfflineSyncManager();
