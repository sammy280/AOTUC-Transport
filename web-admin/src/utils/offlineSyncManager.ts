import { buildApiUrl, getStoredAuthToken } from './api';
import {
  DecryptedDraft,
  getPendingAgentDrafts,
  getRegisteredDeviceId,
  listAgentDrafts,
  OfflineDraftRecord,
  StoredDocument,
  updateDraftStatus,
} from './offlineStore';

const MAX_ITEMS_PER_CHUNK = 3;
const MAX_BYTES_PER_CHUNK = Math.floor(2.5 * 1024 * 1024);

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

export interface SyncManagerStats {
  isOnline: boolean;
  isSyncing: boolean;
  pendingCount: number;
  lastSyncAt: string | null;
  lastSyncSummary: string | null;
  lastSyncError: string | null;
  activeRemoteCommandId?: string | null;
}

export type SyncListener = (stats: SyncManagerStats) => void;

class OfflineSyncManager {
  private isOnline: boolean = typeof navigator !== 'undefined' ? navigator.onLine : true;
  private isSyncing: boolean = false;
  private lastSyncAt: string | null = null;
  private lastSyncSummary: string | null = null;
  private lastSyncError: string | null = null;
  private currentAgentUserId: string | null = null;
  private listeners: Set<SyncListener> = new Set();
  private heartbeatIntervalId: any = null;
  private activeRemoteCommandId: string | null = null;

  constructor() {
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => this.handleNetworkChange(true));
      window.addEventListener('offline', () => this.handleNetworkChange(false));

      // Periodic connectivity & IT telemetry heartbeat
      this.heartbeatIntervalId = setInterval(() => {
        this.probeConnectivity();
      }, 30000);
    }
  }

  public setAgentUserId(agentUserId: string | null) {
    if (this.currentAgentUserId !== agentUserId) {
      this.currentAgentUserId = agentUserId;
      this.notifyListeners();
    }
  }

  public getStats(pendingCount: number = 0): SyncManagerStats {
    return {
      isOnline: this.isOnline,
      isSyncing: this.isSyncing,
      pendingCount,
      lastSyncAt: this.lastSyncAt,
      lastSyncSummary: this.lastSyncSummary,
      lastSyncError: this.lastSyncError,
      activeRemoteCommandId: this.activeRemoteCommandId,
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
    this.getPendingCount().then((count) => {
      const stats = this.getStats(count);
      this.listeners.forEach((fn) => {
        try {
          fn(stats);
        } catch (_) {}
      });
    });
  }

  public async getPendingCount(): Promise<number> {
    if (!this.currentAgentUserId) return 0;
    try {
      const drafts = await listAgentDrafts(this.currentAgentUserId);
      return drafts.filter((d) => d.syncStatus === 'PENDING' || d.syncStatus === 'FAILED').length;
    } catch (_) {
      return 0;
    }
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
      // Reconnected: report telemetry, run any queued remote commands, and trigger auto-sync
      this.sendHeartbeatAndCheckCommands().then(() => {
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
        parentClientMutationId: null,
        documentsCount: Array.isArray(d.documents) ? d.documents.length : 0,
        hasPhotos:
          Array.isArray(d.documents) &&
          d.documents.some((doc) => Boolean(doc.base64Data || doc.blob || doc.arrayBuffer)),
        retryCount: Number(d.retryCount || 0),
        errorCode: null,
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
   * Main synchronization routine: sorts drafts topologically, sends bounded chunks (<=3 items, <=2.5MB)
   * to /api/v1/sync/push, reconciles per-item results without ever deleting unconfirmed local drafts,
   * and reports cumulative progress when driven by a RemoteSyncCommand.
   */
  public async syncPendingDrafts(options?: {
    onlyClientIds?: string[];
    onlyFailedOrConflict?: boolean;
    remoteCommandId?: string | null;
    triggerType?: string;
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

    this.isSyncing = true;
    this.lastSyncError = null;
    this.notifyListeners();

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
      let candidateDrafts: DecryptedDraft[];
      if (options?.onlyFailedOrConflict) {
        const all = await listAgentDrafts(this.currentAgentUserId);
        const filtered = all.filter(
          (d) =>
            (d.syncStatus === 'FAILED' || d.syncStatus === 'CONFLICT') &&
            (!options.onlyClientIds || options.onlyClientIds.includes(d.clientGeneratedId))
        );
        const allPending = await getPendingAgentDrafts(this.currentAgentUserId);
        const pendingMap = new Map(allPending.map((p) => [p.draft.clientGeneratedId, p]));
        candidateDrafts = filtered
          .map((d) => pendingMap.get(d.clientGeneratedId))
          .filter((x): x is DecryptedDraft => Boolean(x));
      } else {
        const allPending = await getPendingAgentDrafts(this.currentAgentUserId);
        candidateDrafts = Array.isArray(options?.onlyClientIds)
          ? allPending.filter((p) => options.onlyClientIds!.includes(p.draft.clientGeneratedId))
          : allPending;
      }

      // Topological sort: parent entities (UNION/OWNER/DRIVER) before children (VEHICLE/DOCUMENT/INSPECTION)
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

      for (const item of candidateDrafts) {
        await updateDraftStatus(item.draft.clientGeneratedId, 'SYNCING');
      }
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

        const wireItem = {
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
        preparedEntries.push({
          draftItem: item,
          wireItem,
          byteEstimate: JSON.stringify(wireItem).length,
        });
      }

      // Partition into sequential payload-safe chunks (<= 3 items, <= 2.5 MB)
      const chunks: typeof preparedEntries[] = [];
      let currentChunk: typeof preparedEntries = [];
      let currentBytes = 0;
      for (const entry of preparedEntries) {
        if (
          currentChunk.length >= MAX_ITEMS_PER_CHUNK ||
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

      for (const chunk of chunks) {
        const pushHeaders: Record<string, string> = {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'X-Device-Id': deviceId,
        };
        if (remoteCommandId) {
          pushHeaders['X-IT-Sync-Command-Id'] = remoteCommandId;
        }

        const response = await fetch(buildApiUrl('/api/v1/sync/push'), {
          method: 'POST',
          headers: pushHeaders,
          body: JSON.stringify({
            deviceId,
            remoteCommandId,
            triggerType,
            items: chunk.map((c) => c.wireItem),
          }),
        });

        if (!response.ok) {
          const errorBody = await response.json().catch(() => null);
          for (const entry of chunk) {
            await updateDraftStatus(entry.draftItem.draft.clientGeneratedId, 'FAILED', {
              errorMessage:
                errorBody?.message ||
                `Le serveur a répondu avec l'erreur HTTP ${response.status} lors de la synchronisation.`,
              incrementRetry: true,
            });
            failedCount++;
            processedCount++;
          }
          await reportRemoteProgress({
            status: 'EXECUTING',
            totalItems: candidateDrafts.length,
            processedItems: processedCount,
            acceptedCount: syncedCount - duplicateCount,
            duplicateCount,
            conflictCount,
            failedCount,
          });
          continue;
        }

        const syncResult = await response.json();
        const results: any[] = Array.isArray(syncResult?.data?.results)
          ? syncResult.data.results
          : [];

        for (const entry of chunk) {
          const cid = entry.draftItem.draft.clientGeneratedId;
          const matched = results.find((r) => r.clientGeneratedId === cid);
          processedCount++;

          if (matched) {
            if (
              matched.status === 'SUCCESS' ||
              matched.status === 'ALREADY_SYNCED' ||
              matched.status === 'DUPLICATE'
            ) {
              await updateDraftStatus(cid, 'SYNCED', {
                serverRecordId: matched.serverRecordId || matched.personId || null,
                errorMessage: null,
              });
              syncedCount++;
              if (matched.status !== 'SUCCESS') duplicateCount++;
            } else if (matched.status === 'CONFLICT') {
              await updateDraftStatus(cid, 'CONFLICT', {
                errorMessage: matched.message || 'Conflit détecté avec un enregistrement existant.',
                conflictDetails: matched,
              });
              conflictCount++;
              failedCount++;
            } else {
              await updateDraftStatus(cid, 'FAILED', {
                errorMessage: matched.error || matched.message || 'Échec de synchronisation.',
                incrementRetry: true,
              });
              failedCount++;
            }
          } else {
            await updateDraftStatus(cid, 'PENDING', { incrementRetry: true });
            failedCount++;
          }
        }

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

      // Revert SYNCING drafts back to PENDING — NEVER delete unconfirmed local records
      if (this.currentAgentUserId) {
        const allDrafts = await listAgentDrafts(this.currentAgentUserId);
        for (const draft of allDrafts) {
          if (draft.syncStatus === 'SYNCING') {
            await updateDraftStatus(draft.clientGeneratedId, 'PENDING', {
              incrementRetry: true,
            });
          }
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
      this.isSyncing = false;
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
