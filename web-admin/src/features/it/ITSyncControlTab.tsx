import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Database,
  Layers,
  Play,
  Power,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  Shield,
  Users,
  XCircle,
} from 'lucide-react';
import { UserContext } from '../../types';
import { buildApiUrl, getStoredAuthToken, parseApiResponse } from '../../utils/api';

interface ITSyncControlTabProps {
  currentUser: UserContext;
}

type SubPanel = 'devices' | 'queue' | 'commands' | 'attempts';

interface ActionModalState {
  type: 'TRIGGER_DEVICE' | 'TRIGGER_BATCH' | 'CANCEL_COMMAND' | 'REVOKE_DEVICE' | 'DEACTIVATE_DEVICE' | 'RESTORE_DEVICE';
  deviceId?: string;
  deviceOnline?: boolean;
  targetAgentUserId?: string | null;
  commandId?: string;
  commandType?: 'SYNC_ALL' | 'SYNC_BATCH' | 'SYNC_SINGLE' | 'RETRY_FAILED';
  clientGeneratedIds?: string[];
  label: string;
}

function formatDateTime(raw?: string | null): string {
  if (!raw) return '—';
  try {
    return new Date(raw).toLocaleString('fr-FR', {
      dateStyle: 'short',
      timeStyle: 'medium',
    });
  } catch {
    return raw;
  }
}

export const ITSyncControlTab: React.FC<ITSyncControlTabProps> = ({ currentUser }) => {
  const [subPanel, setSubPanel] = useState<SubPanel>('devices');
  const [loading, setLoading] = useState(false);
  const [sseConnected, setSseConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [overview, setOverview] = useState<any>(null);
  const [devices, setDevices] = useState<any[]>([]);
  const [queueItems, setQueueItems] = useState<any[]>([]);
  const [commands, setCommands] = useState<any[]>([]);
  const [attempts, setAttempts] = useState<any[]>([]);
  const [selectedCommandDetail, setSelectedCommandDetail] = useState<any>(null);

  // Filters
  const [deviceStatusFilter, setDeviceStatusFilter] = useState<string>('ALL');
  const [deviceSearch, setDeviceSearch] = useState<string>('');
  const [queueStatusFilter, setQueueStatusFilter] = useState<string>('ALL');
  const [queueEntityFilter, setQueueEntityFilter] = useState<string>('ALL');
  const [queueSearch, setQueueSearch] = useState<string>('');
  const [includeStale, setIncludeStale] = useState<boolean>(false);
  const [commandStatusFilter, setCommandStatusFilter] = useState<string>('ALL');
  const [attemptOutcomeFilter, setAttemptOutcomeFilter] = useState<string>('ALL');

  // Batch queue item selection (clientMutationId -> queueItem)
  const [selectedQueueMap, setSelectedQueueMap] = useState<Record<string, any>>({});

  // Modal state for IT commands & device actions
  const [modal, setModal] = useState<ActionModalState | null>(null);
  const [actionReason, setActionReason] = useState('');
  const [allowDuringMaintenance, setAllowDuringMaintenance] = useState(false);
  const [ttlMinutes, setTtlMinutes] = useState<number>(60);
  const [submitting, setSubmitting] = useState(false);

  const getAuthHeaders = useCallback(() => {
    const token = getStoredAuthToken();
    return {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };
  }, []);

  const loadAllData = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const headers = getAuthHeaders();
      const devParams = new URLSearchParams({
        status: deviceStatusFilter,
        search: deviceSearch.trim(),
        limit: '100',
      });
      const qParams = new URLSearchParams({
        localStatus: queueStatusFilter,
        entityType: queueEntityFilter,
        search: queueSearch.trim(),
        includeStale: String(includeStale),
        limit: '100',
      });
      const cmdParams = new URLSearchParams({
        status: commandStatusFilter,
        limit: '50',
      });
      const attParams = new URLSearchParams({
        outcome: attemptOutcomeFilter,
        limit: '80',
      });

      const [ovRes, devRes, qRes, cmdRes, attRes] = await Promise.all([
        fetch(buildApiUrl('/api/v1/it/sync/overview'), { headers }),
        fetch(buildApiUrl(`/api/v1/it/sync/devices?${devParams.toString()}`), { headers }),
        fetch(buildApiUrl(`/api/v1/it/sync/items?${qParams.toString()}`), { headers }),
        fetch(buildApiUrl(`/api/v1/it/sync/commands?${cmdParams.toString()}`), { headers }),
        fetch(buildApiUrl(`/api/v1/it/sync/attempts?${attParams.toString()}`), { headers }),
      ]);

      const [ovBody, devBody, qBody, cmdBody, attBody] = await Promise.all([
        parseApiResponse(ovRes),
        parseApiResponse(devRes),
        parseApiResponse(qRes),
        parseApiResponse(cmdRes),
        parseApiResponse(attRes),
      ]);

      if (ovRes.ok && ovBody?.data) setOverview(ovBody.data);
      if (devRes.ok && devBody?.data?.items) setDevices(devBody.data.items);
      if (qRes.ok && qBody?.data?.items) setQueueItems(qBody.data.items);
      if (cmdRes.ok && cmdBody?.data?.items) setCommands(cmdBody.data.items);
      if (attRes.ok && attBody?.data?.items) setAttempts(attBody.data.items);
    } catch (err: any) {
      if (!silent) {
        setError(err?.message || 'Erreur lors du chargement de la supervision de synchronisation.');
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, [
    getAuthHeaders,
    deviceStatusFilter,
    deviceSearch,
    queueStatusFilter,
    queueEntityFilter,
    queueSearch,
    includeStale,
    commandStatusFilter,
    attemptOutcomeFilter,
  ]);

  useEffect(() => {
    loadAllData();
  }, [loadAllData]);

  // Live SSE feed + 5-second fallback polling
  useEffect(() => {
    const token = getStoredAuthToken();
    if (!token) return;
    const controller = new AbortController();

    const connectSse = async () => {
      try {
        const res = await fetch(buildApiUrl('/api/v1/it/sync/events'), {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
        });
        if (!res.ok || !res.body) return;
        setSseConnected(true);
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\n\n');
          buffer = frames.pop() || '';
          let shouldRefresh = false;
          for (const frame of frames) {
            if (frame.includes('event: sync:')) {
              shouldRefresh = true;
            }
          }
          if (shouldRefresh) {
            loadAllData(true);
          }
        }
      } catch {
        setSseConnected(false);
      }
    };

    connectSse();
    const timer = window.setInterval(() => {
      loadAllData(true);
    }, 5000);

    return () => {
      controller.abort();
      setSseConnected(false);
      window.clearInterval(timer);
    };
  }, [loadAllData]);

  const selectedItems = useMemo(() => Object.values(selectedQueueMap), [selectedQueueMap]);

  const toggleQueueSelection = (item: any) => {
    setSelectedQueueMap((prev) => {
      const next = { ...prev };
      if (next[item.clientMutationId]) {
        delete next[item.clientMutationId];
      } else {
        next[item.clientMutationId] = item;
      }
      return next;
    });
  };

  const openTriggerModal = (opts: Partial<ActionModalState> & { type: ActionModalState['type']; label: string }) => {
    setActionReason('');
    setAllowDuringMaintenance(false);
    setTtlMinutes(allowDuringMaintenance ? 30 : 120);
    setError(null);
    setSuccessMsg(null);
    setModal({
      commandType: 'SYNC_ALL',
      ...opts,
    });
  };

  const handleOpenBatchModal = () => {
    if (selectedItems.length === 0) return;
    openTriggerModal({
      type: 'TRIGGER_BATCH',
      label: `Synchronisation groupée de ${selectedItems.length} dossier(s) sélectionné(s)`,
      commandType: 'SYNC_BATCH',
    });
  };

  const handleInspectCommand = async (commandId: string) => {
    try {
      const res = await fetch(buildApiUrl(`/api/v1/it/sync/commands/${commandId}`), {
        headers: getAuthHeaders(),
      });
      const body = await parseApiResponse(res);
      if (res.ok && body?.data?.command) {
        setSelectedCommandDetail(body.data.command);
      }
    } catch {
      // ignore
    }
  };

  const handleConfirmModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!modal) return;
    const cleanReason = actionReason.trim();
    if (cleanReason.length < 3) {
      setError('Un motif d au moins 3 caractères est obligatoire.');
      return;
    }

    setSubmitting(true);
    setError(null);
    setSuccessMsg(null);

    try {
      const headers = getAuthHeaders();
      const effectiveTtl = allowDuringMaintenance ? Math.min(ttlMinutes || 30, 30) : ttlMinutes || 120;

      if (modal.type === 'TRIGGER_DEVICE') {
        const res = await fetch(buildApiUrl('/api/v1/it/sync/commands'), {
          method: 'POST',
          headers,
          body: JSON.stringify({
            deviceId: modal.deviceId,
            targetAgentUserId: modal.targetAgentUserId || null,
            commandType: modal.commandType || 'SYNC_ALL',
            clientGeneratedIds: modal.clientGeneratedIds || null,
            reason: cleanReason,
            allowDuringMaintenance,
            ttlMinutes: effectiveTtl,
          }),
        });
        const body = await parseApiResponse(res);
        if (!res.ok) {
          throw new Error(body?.message || `Erreur HTTP ${res.status}`);
        }
        setSuccessMsg(body?.message || 'Commande de synchronisation enregistrée.');
      } else if (modal.type === 'TRIGGER_BATCH') {
        // Group strictly by (deviceId, agentUserId) to respect shared-phone multi-agent isolation
        const grouped = new Map<string, { deviceId: string; targetAgentUserId: string | null; clientGeneratedIds: string[] }>();
        for (const item of selectedItems) {
          const key = `${item.deviceId}::${item.agentUserId || ''}`;
          if (!grouped.has(key)) {
            grouped.set(key, {
              deviceId: item.deviceId,
              targetAgentUserId: item.agentUserId || null,
              clientGeneratedIds: [],
            });
          }
          grouped.get(key)!.clientGeneratedIds.push(item.clientMutationId);
        }

        const targets = Array.from(grouped.values()).map((t) => ({
          ...t,
          commandType: 'SYNC_BATCH',
        }));

        if (targets.length === 1) {
          const single = targets[0];
          const res = await fetch(buildApiUrl('/api/v1/it/sync/commands'), {
            method: 'POST',
            headers,
            body: JSON.stringify({
              deviceId: single.deviceId,
              targetAgentUserId: single.targetAgentUserId,
              commandType: 'SYNC_BATCH',
              clientGeneratedIds: single.clientGeneratedIds,
              reason: cleanReason,
              allowDuringMaintenance,
              ttlMinutes: effectiveTtl,
            }),
          });
          const body = await parseApiResponse(res);
          if (!res.ok) {
            throw new Error(body?.message || `Erreur HTTP ${res.status}`);
          }
          setSuccessMsg(body?.message || 'Lot de synchronisation planifié.');
        } else {
          const res = await fetch(buildApiUrl('/api/v1/it/sync/commands/batch'), {
            method: 'POST',
            headers,
            body: JSON.stringify({
              targets,
              commandType: 'SYNC_BATCH',
              reason: cleanReason,
              allowDuringMaintenance,
              ttlMinutes: effectiveTtl,
            }),
          });
          const body = await parseApiResponse(res);
          if (!res.ok) {
            throw new Error(body?.message || `Erreur HTTP ${res.status}`);
          }
          setSuccessMsg(body?.message || `${body?.data?.succeededCount || 0} lot(s) planifié(s).`);
        }
        setSelectedQueueMap({});
      } else if (modal.type === 'CANCEL_COMMAND' && modal.commandId) {
        const res = await fetch(buildApiUrl(`/api/v1/it/sync/commands/${modal.commandId}/cancel`), {
          method: 'POST',
          headers,
          body: JSON.stringify({ reason: cleanReason }),
        });
        const body = await parseApiResponse(res);
        if (!res.ok) throw new Error(body?.message || `Erreur HTTP ${res.status}`);
        setSuccessMsg(body?.message || 'Commande annulée.');
      } else if (modal.type === 'REVOKE_DEVICE' && modal.deviceId) {
        const res = await fetch(buildApiUrl(`/api/v1/it/sync/devices/${encodeURIComponent(modal.deviceId)}/revoke`), {
          method: 'POST',
          headers,
          body: JSON.stringify({ reason: cleanReason }),
        });
        const body = await parseApiResponse(res);
        if (!res.ok) throw new Error(body?.message || `Erreur HTTP ${res.status}`);
        setSuccessMsg(body?.message || 'Appareil révoqué.');
      } else if (modal.type === 'DEACTIVATE_DEVICE' && modal.deviceId) {
        const res = await fetch(buildApiUrl(`/api/v1/it/sync/devices/${encodeURIComponent(modal.deviceId)}/deactivate`), {
          method: 'POST',
          headers,
          body: JSON.stringify({ reason: cleanReason }),
        });
        const body = await parseApiResponse(res);
        if (!res.ok) throw new Error(body?.message || `Erreur HTTP ${res.status}`);
        setSuccessMsg(body?.message || 'Appareil désactivé logiquement.');
      } else if (modal.type === 'RESTORE_DEVICE' && modal.deviceId) {
        const res = await fetch(buildApiUrl(`/api/v1/it/sync/devices/${encodeURIComponent(modal.deviceId)}/restore`), {
          method: 'POST',
          headers,
          body: JSON.stringify({ reason: cleanReason }),
        });
        const body = await parseApiResponse(res);
        if (!res.ok) throw new Error(body?.message || `Erreur HTTP ${res.status}`);
        setSuccessMsg(body?.message || 'Appareil réactivé.');
      }

      setModal(null);
      await loadAllData();
    } catch (err: any) {
      setError(err?.message || 'Échec de l opération IT.');
    } finally {
      setSubmitting(false);
    }
  };

  const declared = overview?.deviceDeclaredCounts || {};
  const confirmed = overview?.serverConfirmedCounts || {};
  const devSummary = overview?.devicesSummary || {};

  return (
    <div className="space-y-5" data-testid="it-sync-control-tab">
      {/* Header & Android Execution Limitation Notice */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-black text-slate-900 dark:text-white flex items-center space-x-2">
              <RefreshCw className="w-5 h-5 text-emerald-600" />
              <span>SUPERVISION &amp; CONTRÔLE GLOBAL DE SYNCHRONISATION (IT)</span>
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Opérateur IT actif : <strong className="text-slate-700 dark:text-slate-200">{currentUser.name}</strong> — les terminaux transmettent sous l&apos;identité authentifiée de chaque agent d&apos;origine sans aucune usurpation.
            </p>
          </div>
          <div className="flex items-center space-x-2">
            <span
              className={`px-2.5 py-1 rounded-full text-[11px] font-bold flex items-center space-x-1.5 ${
                sseConnected
                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                  : 'bg-slate-100 text-slate-600 border border-slate-200'
              }`}
            >
              <span className={`w-2 h-2 rounded-full ${sseConnected ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'}`} />
              <span>{sseConnected ? 'Flux temps réel SSE actif' : 'Actualisation auto 5s'}</span>
            </span>
            <button
              type="button"
              onClick={() => loadAllData()}
              className="px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 flex items-center space-x-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Actualiser</span>
            </button>
          </div>
        </div>

        {/* Explicit Android Background Limitation + Safety Guarantee */}
        <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-xl p-3 text-xs text-amber-900 dark:text-amber-200 flex items-start space-x-2.5">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p>
              <strong>Règle Android &amp; exécution à distance :</strong> lorsqu&apos;un appareil est <strong>APPAREIL HORS LIGNE</strong> ou que l&apos;application Flutter est fermée par le système Android, la commande est conservée en statut <code className="font-mono font-bold">QUEUED_OFFLINE</code> et s&apos;exécute automatiquement dès la réouverture de l&apos;application avec connexion réseau.
            </p>
            <p className="text-[11px] text-amber-800 dark:text-amber-300">
              Protection des données : aucune commande échouée, expirée ou annulée ne supprime les brouillons SQLite ou photos locales avant confirmation explicite du serveur PostgreSQL.
            </p>
          </div>
        </div>

        {error && (
          <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs flex items-center space-x-2">
            <XCircle className="w-4 h-4 text-red-600 shrink-0" />
            <span>{error}</span>
          </div>
        )}
        {successMsg && (
          <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-center space-x-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{successMsg}</span>
          </div>
        )}
      </div>

      {/* KPI Grid clearly separating Device-Declared vs Server-Confirmed */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-2">
          <div className="flex items-center justify-between text-xs font-bold text-slate-500 uppercase">
            <span>File déclarée (terminaux)</span>
            <Clock className="w-4 h-4 text-amber-500" />
          </div>
          <div className="flex items-baseline space-x-3">
            <span className="text-2xl font-black text-slate-900 dark:text-white">
              {(declared.PENDING || 0) + (declared.SYNCING || 0)}
            </span>
            <span className="text-xs text-slate-500">en attente / en cours</span>
          </div>
          <div className="flex items-center space-x-3 text-[11px] font-semibold">
            <span className="text-red-600">{declared.FAILED || 0} échec(s)</span>
            <span className="text-amber-600">{declared.CONFLICT || 0} conflit(s)</span>
            <span className="text-slate-400">Source : DEVICE_DECLARED</span>
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-2">
          <div className="flex items-center justify-between text-xs font-bold text-slate-500 uppercase">
            <span>Confirmé serveur</span>
            <Database className="w-4 h-4 text-emerald-600" />
          </div>
          <div className="flex items-baseline space-x-3">
            <span className="text-2xl font-black text-emerald-600">
              {confirmed.succeededMutations || 0}
            </span>
            <span className="text-xs text-slate-500">mutations idempotentes</span>
          </div>
          <div className="text-[11px] text-slate-500 truncate">
            {Object.entries(confirmed.byEntityType || {})
              .map(([k, v]) => `${k}: ${v}`)
              .join(' • ') || 'Aucune mutation confirmée'}
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-2">
          <div className="flex items-center justify-between text-xs font-bold text-slate-500 uppercase">
            <span>Appareils &amp; Présence</span>
            <Server className="w-4 h-4 text-blue-600" />
          </div>
          <div className="flex items-baseline space-x-3">
            <span className="text-2xl font-black text-slate-900 dark:text-white">
              {devSummary.online || 0}
            </span>
            <span className="text-xs font-bold text-emerald-600">CONNECTÉ</span>
            <span className="text-xs text-slate-400">/ {devSummary.total || 0}</span>
          </div>
          <div className="flex flex-wrap gap-x-2 text-[11px] font-semibold">
            <span className="text-slate-600">{devSummary.offline || 0} hors ligne</span>
            <span className="text-red-600">{devSummary.revoked || 0} révoqué(s)</span>
            <span className="text-amber-600">{devSummary.staleTelemetry || 0} &gt;24h</span>
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-2">
          <div className="flex items-center justify-between text-xs font-bold text-slate-500 uppercase">
            <span>Commandes &amp; Audit Append-Only</span>
            <Shield className="w-4 h-4 text-indigo-600" />
          </div>
          <div className="flex items-baseline space-x-3">
            <span className="text-2xl font-black text-indigo-600">
              {overview?.activeCommandsCount || 0}
            </span>
            <span className="text-xs text-slate-500">commande(s) active(s)</span>
          </div>
          <div className="text-[11px] font-semibold text-slate-500">
            {confirmed.totalAttemptLogs || 0} tentative(s) journalisée(s) (immuables)
          </div>
        </div>
      </div>

      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-white dark:bg-slate-900 p-1.5 rounded-xl border border-slate-200 dark:border-slate-800">
        <div className="flex flex-wrap items-center gap-1">
          {[
            { id: 'devices', label: `Appareils (${devices.length})`, icon: Server },
            { id: 'queue', label: `File & Lots (${queueItems.length})`, icon: Layers },
            { id: 'commands', label: `Commandes IT (${commands.length})`, icon: Play },
            { id: 'attempts', label: `Historique tentatives (${attempts.length})`, icon: Activity },
          ].map((item) => {
            const Icon = item.icon;
            const active = subPanel === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSubPanel(item.id as SubPanel)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center space-x-1.5 cursor-pointer transition ${
                  active
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        {selectedItems.length > 0 && (
          <div className="flex items-center space-x-2">
            <span className="text-xs font-bold text-indigo-700 bg-indigo-50 px-2.5 py-1 rounded-lg border border-indigo-200">
              {selectedItems.length} sélectionné(s)
            </span>
            <button
              type="button"
              onClick={handleOpenBatchModal}
              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center space-x-1.5 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              <span>Synchroniser le lot</span>
            </button>
            <button
              type="button"
              onClick={() => setSelectedQueueMap({})}
              className="px-2 py-1.5 rounded-lg text-xs text-slate-500 hover:bg-slate-100 cursor-pointer"
            >
              Effacer
            </button>
          </div>
        )}
      </div>

      {/* PANEL 1: DEVICES */}
      {subPanel === 'devices' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={deviceSearch}
                  onChange={(e) => setDeviceSearch(e.target.value)}
                  placeholder="Rechercher deviceId, agent, modèle..."
                  className="pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 w-64"
                />
              </div>
              <select
                value={deviceStatusFilter}
                onChange={(e) => setDeviceStatusFilter(e.target.value)}
                className="px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-semibold"
              >
                <option value="ALL">Tous les statuts</option>
                <option value="ONLINE">CONNECTÉ uniquement</option>
                <option value="OFFLINE">APPAREIL HORS LIGNE</option>
                <option value="REVOKED">RÉVOQUÉS</option>
                <option value="DEACTIVATED">DÉSACTIVÉS</option>
              </select>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase text-slate-500">
                <tr>
                  <th className="py-2.5 px-3">Terminal</th>
                  <th className="py-2.5 px-3">Dernier agent / Commune</th>
                  <th className="py-2.5 px-3">État présence</th>
                  <th className="py-2.5 px-3">File déclarée</th>
                  <th className="py-2.5 px-3">Activité</th>
                  <th className="py-2.5 px-3 text-right">Actions IT</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {devices.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-slate-400">
                      Aucun appareil enregistré pour ces critères.
                    </td>
                  </tr>
                ) : (
                  devices.map((dev) => {
                    const isOnline = dev.connectionState === 'CONNECTÉ';
                    return (
                      <tr key={dev.deviceId} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="py-3 px-3">
                          <p className="font-mono font-bold text-slate-900 dark:text-white">{dev.deviceId}</p>
                          <p className="text-[11px] text-slate-500">
                            {dev.platform} {dev.deviceModel ? `• ${dev.deviceModel}` : ''} {dev.appVersion ? `• v${dev.appVersion}` : ''}
                          </p>
                        </td>
                        <td className="py-3 px-3">
                          <p className="font-semibold text-slate-800 dark:text-slate-200 flex items-center space-x-1">
                            <Users className="w-3 h-3 text-slate-400" />
                            <span>{dev.lastAgentName || 'Non attribué'}</span>
                          </p>
                          <p className="text-[11px] text-slate-500">{dev.lastAgent?.commune?.name || 'Intercommunal'}</p>
                        </td>
                        <td className="py-3 px-3">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold ${
                              dev.isRevoked
                                ? 'bg-red-100 text-red-800'
                                : !dev.isActive
                                ? 'bg-slate-200 text-slate-700'
                                : isOnline
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {dev.connectionState}
                          </span>
                          {dev.isStaleTelemetry && (
                            <span className="ml-1.5 text-[10px] font-bold text-orange-600">(Télémétrie &gt;24h)</span>
                          )}
                          {dev.activeCommand && (
                            <p className="text-[10px] font-semibold text-indigo-600 mt-1">
                              Cmd: {dev.activeCommand.status} ({dev.activeCommand.processedItems}/{dev.activeCommand.totalItems})
                            </p>
                          )}
                        </td>
                        <td className="py-3 px-3 font-semibold">
                          <span className="text-amber-600">{dev.pendingCount || 0} att.</span> •{' '}
                          <span className="text-red-600">{dev.failedCount || 0} éch.</span> •{' '}
                          <span className="text-orange-600">{dev.conflictCount || 0} conf.</span>
                        </td>
                        <td className="py-3 px-3 text-[11px] text-slate-500">
                          <div>Vu : {formatDateTime(dev.lastSeenAt)}</div>
                          <div>Sync : {formatDateTime(dev.lastSyncAt)}</div>
                        </td>
                        <td className="py-3 px-3 text-right space-x-1.5 whitespace-nowrap">
                          {!dev.isRevoked && dev.isActive ? (
                            <>
                              <button
                                type="button"
                                onClick={() =>
                                  openTriggerModal({
                                    type: 'TRIGGER_DEVICE',
                                    deviceId: dev.deviceId,
                                    deviceOnline: isOnline,
                                    commandType: 'SYNC_ALL',
                                    label: isOnline
                                      ? `Synchroniser à distance l'appareil ${dev.deviceId}`
                                      : `APPAREIL HORS LIGNE — Mettre en file une commande pour ${dev.deviceId}`,
                                  })
                                }
                                className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-[11px] cursor-pointer"
                              >
                                {isOnline ? 'Sync auto/manuelle' : 'Mettre en file'}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  openTriggerModal({
                                    type: 'TRIGGER_DEVICE',
                                    deviceId: dev.deviceId,
                                    deviceOnline: isOnline,
                                    commandType: 'RETRY_FAILED',
                                    label: `Relancer les échecs sur ${dev.deviceId}`,
                                  })
                                }
                                className="px-2 py-1 rounded-lg bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-100 font-semibold text-[11px] cursor-pointer"
                              >
                                Relancer échecs
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  openTriggerModal({
                                    type: 'DEACTIVATE_DEVICE',
                                    deviceId: dev.deviceId,
                                    label: `Désactiver logiquement l'appareil ${dev.deviceId}`,
                                  })
                                }
                                className="px-2 py-1 rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200 font-semibold text-[11px] cursor-pointer"
                              >
                                Désactiver
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  openTriggerModal({
                                    type: 'REVOKE_DEVICE',
                                    deviceId: dev.deviceId,
                                    label: `Révoquer l'appareil ${dev.deviceId} (sessions terminées)`,
                                  })
                                }
                                className="px-2 py-1 rounded-lg bg-red-50 text-red-700 border border-red-200 hover:bg-red-100 font-semibold text-[11px] cursor-pointer"
                              >
                                Révoquer
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                openTriggerModal({
                                  type: 'RESTORE_DEVICE',
                                  deviceId: dev.deviceId,
                                  label: `Réactiver l'appareil ${dev.deviceId}`,
                                })
                              }
                              className="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100 font-semibold text-[11px] cursor-pointer"
                            >
                              Réactiver
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* PANEL 2: QUEUE ITEMS & BATCH SELECTION */}
      {subPanel === 'queue' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={queueSearch}
                onChange={(e) => setQueueSearch(e.target.value)}
                placeholder="Rechercher dossier, clientId, erreur..."
                className="pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 w-60"
              />
            </div>
            <select
              value={queueStatusFilter}
              onChange={(e) => setQueueStatusFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-semibold"
            >
              <option value="ALL">Tous statuts</option>
              <option value="PENDING">PENDING</option>
              <option value="SYNCING">SYNCING</option>
              <option value="FAILED">FAILED</option>
              <option value="CONFLICT">CONFLICT</option>
              <option value="SYNCED">SYNCED (Confirmé)</option>
              <option value="STALE">STALE (Obsolète)</option>
            </select>
            <select
              value={queueEntityFilter}
              onChange={(e) => setQueueEntityFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-semibold"
            >
              <option value="ALL">Toutes entités</option>
              <option value="DRIVER">DRIVER</option>
              <option value="OWNER">OWNER</option>
              <option value="VEHICLE">VEHICLE</option>
              <option value="UNION">UNION</option>
              <option value="DOCUMENT">DOCUMENT</option>
              <option value="FIELD_INSPECTION">FIELD_INSPECTION</option>
              <option value="MISSION_REPORT">MISSION_REPORT</option>
            </select>
            <label className="flex items-center space-x-1.5 text-xs text-slate-600 dark:text-slate-300 cursor-pointer ml-2">
              <input
                type="checkbox"
                checked={includeStale}
                onChange={(e) => setIncludeStale(e.target.checked)}
              />
              <span>Inclure obsolètes (STALE)</span>
            </label>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase text-slate-500">
                <tr>
                  <th className="py-2.5 px-2 w-8">Lot</th>
                  <th className="py-2.5 px-3">Dossier (masqué PII)</th>
                  <th className="py-2.5 px-3">Statut &amp; Source</th>
                  <th className="py-2.5 px-3">Appareil / Agent</th>
                  <th className="py-2.5 px-3">Docs &amp; Erreur</th>
                  <th className="py-2.5 px-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {queueItems.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-slate-400">
                      Aucun dossier en file de synchronisation correspondant.
                    </td>
                  </tr>
                ) : (
                  queueItems.map((item) => {
                    const selectable = !['SYNCED', 'STALE'].includes(item.localStatus);
                    const isChecked = Boolean(selectedQueueMap[item.clientMutationId]);
                    return (
                      <tr key={item.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="py-2.5 px-2">
                          <input
                            type="checkbox"
                            disabled={!selectable}
                            checked={isChecked}
                            onChange={() => toggleQueueSelection(item)}
                          />
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-bold text-slate-900 dark:text-white">
                            [{item.entityType}] {item.displayLabel}
                          </div>
                          <div className="font-mono text-[10px] text-slate-400">
                            {item.clientMutationId} {item.communeName ? `• ${item.communeName}` : ''}
                          </div>
                        </td>
                        <td className="py-2.5 px-3">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              item.localStatus === 'SYNCED'
                                ? 'bg-emerald-100 text-emerald-800'
                                : item.localStatus === 'FAILED'
                                ? 'bg-red-100 text-red-800'
                                : item.localStatus === 'CONFLICT'
                                ? 'bg-orange-100 text-orange-800'
                                : item.localStatus === 'STALE'
                                ? 'bg-slate-200 text-slate-600'
                                : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {item.localStatus}
                          </span>
                          <div className="text-[10px] text-slate-400 mt-0.5">{item.queueSourceKind}</div>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-mono text-[11px]">{item.deviceId}</div>
                          <div className="text-[11px] text-slate-500">
                            {item.agent ? `${item.agent.firstName} ${item.agent.lastName}` : item.agentUserId} • {item.deviceConnectionState}
                          </div>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="text-[11px]">
                            Docs: <strong>{item.documentsCount}</strong> • Essais: <strong>{item.retryCount}</strong>
                          </div>
                          {(item.errorMessage || item.conflictCode) && (
                            <div className="text-[11px] text-red-600 max-w-xs truncate" title={item.errorMessage || ''}>
                              {item.conflictCode || item.errorCode || ''} {item.errorMessage}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          {selectable && (
                            <button
                              type="button"
                              onClick={() =>
                                openTriggerModal({
                                  type: 'TRIGGER_DEVICE',
                                  deviceId: item.deviceId,
                                  deviceOnline: item.deviceOnline,
                                  targetAgentUserId: item.agentUserId,
                                  commandType: 'SYNC_SINGLE',
                                  clientGeneratedIds: [item.clientMutationId],
                                  label: `Relancer "${item.displayLabel}" (dépendances incluses automatiquement)`,
                                })
                              }
                              className="px-2.5 py-1 rounded-lg bg-slate-900 text-white hover:bg-slate-700 text-[11px] font-semibold cursor-pointer"
                            >
                              Relancer dossier
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* PANEL 3: REMOTE COMMANDS */}
      {subPanel === 'commands' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-4">
          <div className="flex items-center justify-between">
            <select
              value={commandStatusFilter}
              onChange={(e) => setCommandStatusFilter(e.target.value)}
              className="px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-semibold"
            >
              <option value="ALL">Tous statuts commandes</option>
              <option value="QUEUED_OFFLINE">QUEUED_OFFLINE</option>
              <option value="DISPATCHED">DISPATCHED</option>
              <option value="EXECUTING">EXECUTING</option>
              <option value="COMPLETED">COMPLETED</option>
              <option value="PARTIAL">PARTIAL</option>
              <option value="FAILED">FAILED</option>
              <option value="CANCELLED">CANCELLED</option>
              <option value="EXPIRED">EXPIRED</option>
            </select>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase text-slate-500">
                <tr>
                  <th className="py-2.5 px-3">Commande &amp; Type</th>
                  <th className="py-2.5 px-3">Appareil / Agent cible</th>
                  <th className="py-2.5 px-3">Statut &amp; Maintenance</th>
                  <th className="py-2.5 px-3">Progression</th>
                  <th className="py-2.5 px-3">Dates &amp; Expiration</th>
                  <th className="py-2.5 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {commands.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-slate-400">
                      Aucune commande de synchronisation trouvée.
                    </td>
                  </tr>
                ) : (
                  commands.map((cmd) => (
                    <tr key={cmd.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 px-3">
                        <div className="font-bold text-slate-900 dark:text-white">{cmd.commandType}</div>
                        <div className="font-mono text-[10px] text-slate-400">{cmd.id}</div>
                        <div className="text-[11px] text-slate-500 max-w-xs truncate">{cmd.reason}</div>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-mono text-[11px]">{cmd.deviceId}</div>
                        <div className="text-[11px] text-slate-500">
                          {cmd.targetAgent
                            ? `${cmd.targetAgent.firstName} ${cmd.targetAgent.lastName}`
                            : 'Agent connecté actif'}
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            cmd.status === 'COMPLETED'
                              ? 'bg-emerald-100 text-emerald-800'
                              : cmd.status === 'EXECUTING' || cmd.status === 'DISPATCHED'
                              ? 'bg-indigo-100 text-indigo-800'
                              : cmd.status === 'QUEUED_OFFLINE'
                              ? 'bg-amber-100 text-amber-800'
                              : cmd.status === 'FAILED' || cmd.status === 'CANCELLED'
                              ? 'bg-red-100 text-red-800'
                              : 'bg-slate-200 text-slate-700'
                          }`}
                        >
                          {cmd.status}
                        </span>
                        {cmd.allowDuringMaintenance && (
                          <div className="text-[10px] font-bold text-amber-700 mt-0.5">
                            Exception Maintenance autorisée
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-semibold">
                          {cmd.processedItems || 0} / {cmd.totalItems || 0} traités
                        </div>
                        <div className="text-[10px] text-slate-500">
                          OK: {cmd.acceptedCount || 0} • Dup: {cmd.duplicateCount || 0} • Éch: {cmd.failedCount || 0}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-[11px] text-slate-500">
                        <div>Créée : {formatDateTime(cmd.createdAt)}</div>
                        <div>Exp : {formatDateTime(cmd.expiresAt)}</div>
                      </td>
                      <td className="py-2.5 px-3 text-right space-x-1.5 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => handleInspectCommand(cmd.id)}
                          className="px-2 py-1 rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200 text-[11px] font-semibold cursor-pointer"
                        >
                          Détails
                        </button>
                        {['QUEUED_OFFLINE', 'DISPATCHED'].includes(cmd.status) && (
                          <button
                            type="button"
                            onClick={() =>
                              openTriggerModal({
                                type: 'CANCEL_COMMAND',
                                commandId: cmd.id,
                                label: `Annuler la commande ${cmd.commandType} (${cmd.id.slice(0, 8)}...)`,
                              })
                            }
                            className="px-2 py-1 rounded-lg bg-red-50 text-red-700 border border-red-200 hover:bg-red-100 text-[11px] font-semibold cursor-pointer"
                          >
                            Annuler
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* PANEL 4: IMMUTABLE ATTEMPT LOGS */}
      {subPanel === 'attempts' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <select
              value={attemptOutcomeFilter}
              onChange={(e) => setAttemptOutcomeFilter(e.target.value)}
              className="px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-semibold"
            >
              <option value="ALL">Tous résultats</option>
              <option value="SUCCESS">SUCCESS</option>
              <option value="ALREADY_SYNCED">ALREADY_SYNCED</option>
              <option value="DUPLICATE">DUPLICATE</option>
              <option value="CONFLICT">CONFLICT</option>
              <option value="ERROR">ERROR</option>
            </select>
            <span className="text-[11px] font-bold text-slate-500 flex items-center space-x-1">
              <Shield className="w-3.5 h-3.5 text-emerald-600" />
              <span>Journal SyncAttemptLog append-only protégé par triggers PostgreSQL</span>
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase text-slate-500">
                <tr>
                  <th className="py-2.5 px-3">Date &amp; Déclencheur</th>
                  <th className="py-2.5 px-3">Appareil &amp; Client ID</th>
                  <th className="py-2.5 px-3">Entité &amp; Résultat</th>
                  <th className="py-2.5 px-3">Auteur exécutant</th>
                  <th className="py-2.5 px-3">Détail erreur / ID serveur</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {attempts.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-slate-400">
                      Aucune tentative enregistrée.
                    </td>
                  </tr>
                ) : (
                  attempts.map((att) => (
                    <tr key={att.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 px-3">
                        <div className="font-semibold">{formatDateTime(att.createdAt)}</div>
                        <div className="text-[10px] text-slate-500">{att.triggerType} • {att.sourceKind}</div>
                      </td>
                      <td className="py-2.5 px-3 font-mono text-[11px]">
                        <div>{att.deviceId}</div>
                        <div className="text-[10px] text-slate-400">{att.clientMutationId}</div>
                      </td>
                      <td className="py-2.5 px-3">
                        <span className="font-bold mr-2">{att.entityType}</span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            att.outcome === 'SUCCESS' || att.outcome === 'ALREADY_SYNCED' || att.outcome === 'DUPLICATE'
                              ? 'bg-emerald-100 text-emerald-800'
                              : att.outcome === 'CONFLICT'
                              ? 'bg-orange-100 text-orange-800'
                              : 'bg-red-100 text-red-800'
                          }`}
                        >
                          {att.outcome}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-[11px]">
                        <div>{att.triggeredByRole}</div>
                        <div className="font-mono text-[10px] text-slate-400">{att.triggeredByUserId}</div>
                      </td>
                      <td className="py-2.5 px-3 text-[11px] max-w-xs truncate">
                        {att.errorMessage ? (
                          <span className="text-red-600">{att.errorCode ? `[${att.errorCode}] ` : ''}{att.errorMessage}</span>
                        ) : (
                          <span className="font-mono text-emerald-700">{att.serverRecordId || '—'}</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Command Detail Drawer / Modal */}
      {selectedCommandDetail && (
        <div className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl max-w-2xl w-full p-6 border border-slate-200 dark:border-slate-700 shadow-2xl space-y-4 max-h-[85vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div>
                <h3 className="font-black text-sm text-slate-900 dark:text-white">
                  Détail de commande {selectedCommandDetail.commandType} ({selectedCommandDetail.status})
                </h3>
                <p className="font-mono text-[11px] text-slate-500">{selectedCommandDetail.id}</p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedCommandDetail(null)}
                className="px-3 py-1 rounded-lg bg-slate-100 text-slate-700 text-xs font-bold cursor-pointer"
              >
                Fermer
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs bg-slate-50 dark:bg-slate-800/50 p-3 rounded-xl">
              <div><strong>Appareil :</strong> {selectedCommandDetail.deviceId}</div>
              <div><strong>Initiée par :</strong> {selectedCommandDetail.requestedByItEmail}</div>
              <div><strong>Motif :</strong> {selectedCommandDetail.reason}</div>
              <div><strong>Maintenance autorisée :</strong> {selectedCommandDetail.allowDuringMaintenance ? 'Oui (TTL strict)' : 'Non'}</div>
            </div>
            <div>
              <h4 className="font-bold text-xs mb-2">Tentatives associées ({selectedCommandDetail.attemptLogs?.length || 0})</h4>
              <div className="space-y-1.5 max-h-60 overflow-y-auto text-xs">
                {(selectedCommandDetail.attemptLogs || []).map((log: any) => (
                  <div key={log.id} className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 flex justify-between items-center">
                    <div>
                      <span className="font-bold">{log.entityType}</span> •{' '}
                      <span className="font-mono text-[11px]">{log.clientMutationId}</span>
                      {log.errorMessage && <div className="text-red-600 text-[11px]">{log.errorMessage}</div>}
                    </div>
                    <span className="font-bold text-[11px]">{log.outcome}</span>
                  </div>
                ))}
                {(selectedCommandDetail.attemptLogs || []).length === 0 && (
                  <p className="text-slate-400">Aucune tentative encore transmise.</p>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Action / Reason / Maintenance Confirmation Modal */}
      {modal && (
        <div className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmModal}
            className="bg-white dark:bg-slate-900 rounded-2xl max-w-lg w-full p-6 border border-slate-200 dark:border-slate-700 shadow-2xl space-y-4"
          >
            <div className="flex items-start space-x-3">
              <div className="w-10 h-10 rounded-xl bg-slate-900 text-white flex items-center justify-center shrink-0">
                <Power className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-black text-sm text-slate-900 dark:text-white">{modal.label}</h3>
                <p className="text-xs text-slate-500 mt-1">
                  Cette action IT sera journalisée de façon immuable dans <code className="font-mono">AuditLog</code> et <code className="font-mono">ItSecurityTrace</code>.
                </p>
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                Motif obligatoire <span className="text-red-500">*</span>
              </label>
              <textarea
                required
                minLength={3}
                rows={3}
                value={actionReason}
                onChange={(e) => setActionReason(e.target.value)}
                placeholder="Ex: Reprise des dossiers terrain bloqués après perte réseau à Matoto..."
                className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
              />
            </div>

            {(modal.type === 'TRIGGER_DEVICE' || modal.type === 'TRIGGER_BATCH') && (
              <div className="space-y-3 bg-slate-50 dark:bg-slate-800/60 p-3.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs">
                <label className="flex items-start space-x-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={allowDuringMaintenance}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setAllowDuringMaintenance(next);
                      if (next && ttlMinutes > 30) setTtlMinutes(30);
                    }}
                    className="mt-0.5"
                  />
                  <span>
                    <strong className="text-amber-700 dark:text-amber-400">
                      Autoriser exceptionnellement pendant le mode Maintenance
                    </strong>
                    <span className="block text-[11px] text-slate-500">
                      Débloque uniquement les endpoints de poussée pour cette commande et cette liste d&apos;identifiants (TTL max 30 min). Toutes les autres routes métier restent bloquées en HTTP 503.
                    </span>
                  </span>
                </label>

                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">Expiration (TTL minutes)</span>
                  <input
                    type="number"
                    min={5}
                    max={allowDuringMaintenance ? 30 : 4320}
                    value={ttlMinutes}
                    onChange={(e) => setTtlMinutes(Number(e.target.value || 30))}
                    className="w-24 px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-600 text-xs font-bold"
                  />
                </div>
              </div>
            )}

            <div className="flex items-center justify-end space-x-2 pt-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setModal(null)}
                className="px-4 py-2 rounded-xl bg-slate-100 text-slate-700 text-xs font-bold hover:bg-slate-200 cursor-pointer"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={submitting || actionReason.trim().length < 3}
                className={`px-4 py-2 rounded-xl text-white text-xs font-bold flex items-center space-x-1.5 cursor-pointer disabled:opacity-50 ${
                  modal.type === 'REVOKE_DEVICE' || modal.type === 'CANCEL_COMMAND'
                    ? 'bg-red-600 hover:bg-red-700'
                    : 'bg-emerald-600 hover:bg-emerald-700'
                }`}
              >
                <RotateCcw className={`w-3.5 h-3.5 ${submitting ? 'animate-spin' : ''}`} />
                <span>{submitting ? 'Exécution...' : 'Confirmer'}</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

export default ITSyncControlTab;
