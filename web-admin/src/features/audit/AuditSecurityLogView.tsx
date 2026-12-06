import React, { useState, useEffect, useCallback } from 'react';
import {
  ShieldCheck,
  Search,
  Download,
  Lock,
  CheckCircle2,
  AlertTriangle,
  FileText,
  RefreshCw,
  Eye,
  X,
  FileSpreadsheet,
  Filter,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { UserContext } from '../../types';
import { buildApiUrl, getAuthHeaders, getStoredAuthToken, parseApiResponse } from '../../utils/api';

interface AuditSecurityLogViewProps {
  currentUser: UserContext;
}

interface GlobalAuditItem {
  id: string;
  timestamp: string;
  actorId: string | null;
  actorName: string;
  actorRole: string | null;
  targetModule: string;
  targetEntityType: string | null;
  targetRecordId: string | null;
  communeId: string | null;
  communeName: string | null;
  action: string;
  reason: string | null;
  outcome: 'SUCCESS' | 'DENIED' | 'FAILURE' | string;
  ipAddress: string | null;
  userAgent: string | null;
  integrityHash: string | null;
  previousValues: any;
  newValues: any;
  actor?: {
    id: string;
    firstName: string;
    lastName: string;
    email?: string | null;
    phoneNumber?: string | null;
  } | null;
}

const MODULES = [
  'ALL',
  'AUTH',
  'USERS',
  'REGISTRATION',
  'DOCUMENTS',
  'VALIDATION',
  'BADGES',
  'LICENCES',
  'TICKETING',
  'FIELD_OPERATIONS',
  'MAINTENANCE',
  'RECORDS',
  'DATABASE',
  'BACKUPS',
  'SECURITY',
];

const ROLES = [
  'ALL',
  'IT',
  'AGENT_TERRAIN',
  'CHEF_SERVICE',
  'DIRECTOR',
  'SUPER_ADMIN',
  'DISTRIBUTEUR',
  'SYNDICAT',
  'AUTHORITY',
  'SYSTEM',
];

export const AuditSecurityLogView: React.FC<AuditSecurityLogViewProps> = ({ currentUser }) => {
  const [logs, setLogs] = useState<GlobalAuditItem[]>([]);
  const [summary, setSummary] = useState({
    totalFiltered: 0,
    deniedEvents: 0,
    maintenanceEvents: 0,
    failedLogins: 0,
  });
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Filters
  const [searchTerm, setSearchTerm] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [moduleFilter, setModuleFilter] = useState('ALL');
  const [roleFilter, setRoleFilter] = useState('ALL');
  const [outcomeFilter, setOutcomeFilter] = useState('ALL');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  // Integrity & Export & Detail modal
  const [integrityReport, setIntegrityReport] = useState<any>(null);
  const [verifyingIntegrity, setVerifyingIntegrity] = useState(false);
  const [exportingFormat, setExportingFormat] = useState<string | null>(null);
  const [selectedEvent, setSelectedEvent] = useState<GlobalAuditItem | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setPage(1);
      setAppliedSearch(searchTerm.trim());
    }, 250);
    return () => clearTimeout(t);
  }, [searchTerm]);

  const buildFilterQuery = useCallback(
    (extra: Record<string, string | number> = {}) => {
      const params = new URLSearchParams();
      if (appliedSearch) params.set('search', appliedSearch);
      if (moduleFilter !== 'ALL') params.set('targetModule', moduleFilter);
      if (roleFilter !== 'ALL') params.set('actorRole', roleFilter);
      if (outcomeFilter !== 'ALL') params.set('outcome', outcomeFilter);
      if (dateFrom) params.set('dateFrom', dateFrom);
      if (dateTo) params.set('dateTo', dateTo);
      for (const [k, v] of Object.entries(extra)) {
        params.set(k, String(v));
      }
      return params.toString();
    },
    [appliedSearch, moduleFilter, roleFilter, outcomeFilter, dateFrom, dateTo]
  );

  const fetchAuditLogs = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const qs = buildFilterQuery({ page, limit: 30 });
      const res = await fetch(buildApiUrl(`/api/v1/audit/logs?${qs}`), {
        headers: getAuthHeaders(),
      });
      const json = await parseApiResponse(res);
      if (!res.ok) {
        setErrorMsg(json?.message || `Impossible de charger le journal d audit (HTTP ${res.status}).`);
        return;
      }
      setLogs(json?.items || []);
      if (json?.summary) setSummary(json.summary);
      setTotalPages(Math.max(1, json?.pagination?.totalPages || 1));
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erreur réseau lors du chargement des journaux d audit.');
    } finally {
      setLoading(false);
    }
  }, [buildFilterQuery, page]);

  useEffect(() => {
    fetchAuditLogs();
  }, [fetchAuditLogs]);

  const handleOpenDetail = async (item: GlobalAuditItem) => {
    setSelectedEvent(item);
    try {
      const res = await fetch(buildApiUrl(`/api/v1/audit/logs/${item.id}`), {
        headers: getAuthHeaders(),
      });
      const json = await parseApiResponse(res);
      if (res.ok && json?.data) {
        setSelectedEvent(json.data);
      }
    } catch (_) {
      // Keep list snapshot if detail fetch fails
    }
  };

  const handleVerifyIntegrity = async () => {
    setVerifyingIntegrity(true);
    try {
      const res = await fetch(buildApiUrl('/api/v1/audit/verify-integrity'), {
        headers: getAuthHeaders(),
      });
      const json = await parseApiResponse(res);
      if (res.ok && json?.data) {
        setIntegrityReport(json.data);
      } else {
        setErrorMsg(json?.message || 'Échec de vérification cryptographique.');
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erreur lors de la vérification SHA-256.');
    } finally {
      setVerifyingIntegrity(false);
    }
  };

  const handleExport = async (format: 'pdf' | 'xlsx' | 'csv') => {
    setExportingFormat(format);
    setErrorMsg(null);
    try {
      const token = getStoredAuthToken();
      const qs = buildFilterQuery({ format });
      const res = await fetch(buildApiUrl(`/api/v1/audit/export?${qs}`), {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) {
        const json = await parseApiResponse(res);
        setErrorMsg(json?.message || `Échec de l export ${format.toUpperCase()}.`);
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `AOTUC_Audit_Global_${new Date().toISOString().slice(0, 10)}.${format}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err: any) {
      setErrorMsg(err?.message || `Erreur lors de l export ${format.toUpperCase()}.`);
    } finally {
      setExportingFormat(null);
    }
  };

  const getOutcomeBadge = (outcome: string) => {
    if (outcome === 'DENIED') {
      return (
        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-red-100 text-red-800 border border-red-200">
          REFUSÉ
        </span>
      );
    }
    if (outcome === 'FAILURE') {
      return (
        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
          ÉCHEC
        </span>
      );
    }
    return (
      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
        SUCCÈS
      </span>
    );
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start space-x-3">
            <div className="p-2.5 bg-slate-900 rounded-xl text-white shrink-0">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-slate-900">
                Journal d&apos;Activité &amp; Audit Global AOTUC
              </h2>
              <p className="text-sm text-slate-500 mt-0.5">
                Historique append-only et inaltérable des actions de tous les rôles ({currentUser.role}).
                Consultation et exportation uniquement.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleVerifyIntegrity}
              disabled={verifyingIntegrity}
              className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold flex items-center space-x-1.5 transition cursor-pointer disabled:opacity-60"
            >
              <Lock className="w-3.5 h-3.5" />
              <span>{verifyingIntegrity ? 'Vérification...' : 'Vérifier Chaîne SHA-256'}</span>
            </button>
            <button
              type="button"
              data-testid="audit-export-pdf-btn"
              onClick={() => handleExport('pdf')}
              disabled={exportingFormat !== null}
              className="px-3 py-2 bg-red-700 hover:bg-red-800 text-white rounded-xl text-xs font-bold flex items-center space-x-1.5 transition cursor-pointer disabled:opacity-60"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>{exportingFormat === 'pdf' ? 'Export...' : 'Export PDF'}</span>
            </button>
            <button
              type="button"
              data-testid="audit-export-xlsx-btn"
              onClick={() => handleExport('xlsx')}
              disabled={exportingFormat !== null}
              className="px-3 py-2 bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl text-xs font-bold flex items-center space-x-1.5 transition cursor-pointer disabled:opacity-60"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>{exportingFormat === 'xlsx' ? 'Export...' : 'Export Excel'}</span>
            </button>
            <button
              type="button"
              onClick={() => handleExport('csv')}
              disabled={exportingFormat !== null}
              className="px-3 py-2 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 rounded-xl text-xs font-bold flex items-center space-x-1.5 transition cursor-pointer disabled:opacity-60"
            >
              <Download className="w-3.5 h-3.5" />
              <span>CSV</span>
            </button>
            <button
              type="button"
              onClick={fetchAuditLogs}
              className="p-2 bg-slate-100 hover:bg-slate-200 rounded-xl text-slate-700 cursor-pointer"
              title="Actualiser"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* Summary KPIs */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mt-6">
          <div className="bg-slate-50 p-4 rounded-xl border border-slate-200">
            <p className="text-[11px] font-bold text-slate-500 uppercase">Événements filtrés</p>
            <p className="text-2xl font-black text-slate-900 mt-1">{summary.totalFiltered}</p>
          </div>
          <div className="bg-red-50 p-4 rounded-xl border border-red-200">
            <p className="text-[11px] font-bold text-red-700 uppercase">Refus d&apos;accès (403 / Maint.)</p>
            <p className="text-2xl font-black text-red-900 mt-1">{summary.deniedEvents}</p>
          </div>
          <div className="bg-amber-50 p-4 rounded-xl border border-amber-200">
            <p className="text-[11px] font-bold text-amber-700 uppercase">Échecs de connexion</p>
            <p className="text-2xl font-black text-amber-900 mt-1">{summary.failedLogins}</p>
          </div>
          <div className="bg-indigo-50 p-4 rounded-xl border border-indigo-200">
            <p className="text-[11px] font-bold text-indigo-700 uppercase">Événements Maintenance</p>
            <p className="text-2xl font-black text-indigo-900 mt-1">{summary.maintenanceEvents}</p>
          </div>
        </div>

        {integrityReport && (
          <div className="mt-4 bg-emerald-50 border border-emerald-200 rounded-xl p-3 text-xs text-emerald-900 flex items-center justify-between gap-2">
            <div className="flex items-center space-x-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>
                <strong>Intégrité SHA-256 confirmée :</strong> {integrityReport.recordsChecked} événements récents vérifiés • Digest :{' '}
                <code className="font-mono text-[11px]">{String(integrityReport.rollingDigest || '').slice(0, 24)}...</code>
              </span>
            </div>
            <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded bg-emerald-200/70">
              Append-Only
            </span>
          </div>
        )}

        {errorMsg && (
          <div className="mt-4 bg-red-50 border border-red-200 rounded-xl p-3 text-xs text-red-800 flex items-center space-x-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}
      </div>

      {/* Filters Bar */}
      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-4 space-y-3">
        <div className="flex items-center space-x-2 text-xs font-bold text-slate-700">
          <Filter className="w-3.5 h-3.5" />
          <span>Filtres &amp; Recherche globale</span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
          <div className="lg:col-span-2 relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              data-testid="audit-search-input"
              placeholder="Auteur, action, ID cible, motif, commune..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-9 pr-3 py-2 border border-slate-200 rounded-xl text-xs bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-slate-400"
            />
          </div>

          <select
            value={moduleFilter}
            onChange={(e) => {
              setPage(1);
              setModuleFilter(e.target.value);
            }}
            className="border border-slate-200 rounded-xl px-3 py-2 text-xs font-semibold text-slate-700 bg-slate-50"
          >
            {MODULES.map((m) => (
              <option key={m} value={m}>
                {m === 'ALL' ? 'Module : Tous' : m}
              </option>
            ))}
          </select>

          <select
            value={roleFilter}
            onChange={(e) => {
              setPage(1);
              setRoleFilter(e.target.value);
            }}
            className="border border-slate-200 rounded-xl px-3 py-2 text-xs font-semibold text-slate-700 bg-slate-50"
          >
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {r === 'ALL' ? 'Rôle : Tous' : r}
              </option>
            ))}
          </select>

          <select
            value={outcomeFilter}
            onChange={(e) => {
              setPage(1);
              setOutcomeFilter(e.target.value);
            }}
            className="border border-slate-200 rounded-xl px-3 py-2 text-xs font-semibold text-slate-700 bg-slate-50"
          >
            <option value="ALL">Résultat : Tous</option>
            <option value="SUCCESS">SUCCÈS</option>
            <option value="DENIED">REFUSÉ</option>
            <option value="FAILURE">ÉCHEC</option>
          </select>

          <div className="flex items-center space-x-1">
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => {
                setPage(1);
                setDateFrom(e.target.value);
              }}
              className="w-1/2 border border-slate-200 rounded-xl px-2 py-2 text-[11px] bg-slate-50"
              title="Date début"
            />
            <input
              type="date"
              value={dateTo}
              onChange={(e) => {
                setPage(1);
                setDateTo(e.target.value);
              }}
              className="w-1/2 border border-slate-200 rounded-xl px-2 py-2 text-[11px] bg-slate-50"
              title="Date fin"
            />
          </div>
        </div>
      </div>

      {/* Audit Table */}
      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 text-slate-500 text-[11px] uppercase tracking-wider border-b border-slate-200">
                <th className="py-3 px-4">Date &amp; Heure</th>
                <th className="py-3 px-4">Auteur &amp; Rôle</th>
                <th className="py-3 px-4">Module &amp; Action</th>
                <th className="py-3 px-4">Enregistrement / Commune</th>
                <th className="py-3 px-4">Résultat</th>
                <th className="py-3 px-4">Motif</th>
                <th className="py-3 px-4 text-right">Détails</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {logs.map((log) => (
                <tr key={log.id} className="hover:bg-slate-50 transition-colors">
                  <td className="py-3 px-4 whitespace-nowrap font-mono text-[11px] text-slate-500">
                    {new Date(log.timestamp).toLocaleString('fr-FR')}
                  </td>
                  <td className="py-3 px-4">
                    <p className="font-bold text-slate-900">{log.actorName}</p>
                    <span className="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-mono text-[10px]">
                      {log.actorRole || '-'}
                    </span>
                  </td>
                  <td className="py-3 px-4">
                    <span className="font-bold text-indigo-700">{log.targetModule}</span>
                    <p className="font-mono text-[11px] text-slate-700">{log.action}</p>
                  </td>
                  <td className="py-3 px-4">
                    <p className="font-mono text-[11px] text-slate-700">
                      {log.targetEntityType ? `${log.targetEntityType}: ` : ''}
                      {log.targetRecordId ? `${String(log.targetRecordId).slice(0, 18)}` : '-'}
                    </p>
                    {log.communeName && (
                      <p className="text-[11px] text-slate-500">{log.communeName}</p>
                    )}
                  </td>
                  <td className="py-3 px-4">{getOutcomeBadge(log.outcome)}</td>
                  <td className="py-3 px-4 max-w-[240px] truncate text-slate-600" title={log.reason || ''}>
                    {log.reason || '-'}
                  </td>
                  <td className="py-3 px-4 text-right">
                    <button
                      type="button"
                      onClick={() => handleOpenDetail(log)}
                      className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold text-[11px] cursor-pointer"
                    >
                      <Eye className="w-3 h-3" />
                      <span>Inspecter</span>
                    </button>
                  </td>
                </tr>
              ))}
              {!loading && logs.length === 0 && (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-slate-400">
                    Aucun événement d&apos;audit ne correspond aux filtres sélectionnés.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600 bg-slate-50">
          <span>
            Page {page} / {totalPages}
          </span>
          <div className="flex items-center space-x-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="px-2.5 py-1 rounded-lg bg-white border border-slate-200 disabled:opacity-40 cursor-pointer inline-flex items-center"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="px-2.5 py-1 rounded-lg bg-white border border-slate-200 disabled:opacity-40 cursor-pointer inline-flex items-center"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Detailed Event Modal */}
      {selectedEvent && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-2xl w-full max-h-[90vh] overflow-y-auto shadow-2xl border border-slate-200">
            <div className="px-5 py-4 bg-slate-900 text-white flex items-center justify-between sticky top-0">
              <div>
                <h3 className="text-sm font-extrabold uppercase">Détail de l&apos;événement d&apos;audit</h3>
                <p className="text-[11px] font-mono text-slate-300">{selectedEvent.id}</p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedEvent(null)}
                className="p-1 hover:bg-white/20 rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div className="bg-slate-50 p-3 rounded-xl border border-slate-200">
                  <p className="text-[10px] font-bold text-slate-500 uppercase">Auteur &amp; Rôle</p>
                  <p className="font-bold text-slate-900 mt-0.5">{selectedEvent.actorName}</p>
                  <p className="font-mono text-[11px] text-slate-600">{selectedEvent.actorRole || '-'}</p>
                </div>
                <div className="bg-slate-50 p-3 rounded-xl border border-slate-200">
                  <p className="text-[10px] font-bold text-slate-500 uppercase">Action &amp; Résultat</p>
                  <p className="font-bold text-indigo-700 mt-0.5">
                    {selectedEvent.targetModule} • {selectedEvent.action}
                  </p>
                  <div className="mt-1">{getOutcomeBadge(selectedEvent.outcome)}</div>
                </div>
                <div className="bg-slate-50 p-3 rounded-xl border border-slate-200">
                  <p className="text-[10px] font-bold text-slate-500 uppercase">Enregistrement &amp; Commune</p>
                  <p className="font-mono text-[11px] text-slate-800 mt-0.5">
                    {selectedEvent.targetEntityType || '-'} / {selectedEvent.targetRecordId || '-'}
                  </p>
                  <p className="text-slate-600">{selectedEvent.communeName || 'Portée Nationale / N.A'}</p>
                </div>
                <div className="bg-slate-50 p-3 rounded-xl border border-slate-200">
                  <p className="text-[10px] font-bold text-slate-500 uppercase">Horodatage &amp; Origine</p>
                  <p className="font-semibold text-slate-800 mt-0.5">
                    {new Date(selectedEvent.timestamp).toLocaleString('fr-FR')}
                  </p>
                  <p className="font-mono text-[10px] text-slate-500 truncate">
                    IP: {selectedEvent.ipAddress || '-'}
                  </p>
                </div>
              </div>

              {selectedEvent.reason && (
                <div className="bg-amber-50 border border-amber-200 rounded-xl p-3">
                  <p className="font-bold text-amber-900 uppercase text-[10px]">Motif enregistré</p>
                  <p className="text-amber-950 mt-0.5">{selectedEvent.reason}</p>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <p className="font-bold text-slate-700 mb-1">Valeurs Avant (sanitisées)</p>
                  <pre className="bg-slate-900 text-slate-200 p-3 rounded-xl text-[11px] overflow-x-auto max-h-48">
                    {selectedEvent.previousValues
                      ? JSON.stringify(selectedEvent.previousValues, null, 2)
                      : 'Aucune valeur précédente enregistrée'}
                  </pre>
                </div>
                <div>
                  <p className="font-bold text-slate-700 mb-1">Valeurs Après (sanitisées)</p>
                  <pre className="bg-slate-900 text-emerald-300 p-3 rounded-xl text-[11px] overflow-x-auto max-h-48">
                    {selectedEvent.newValues
                      ? JSON.stringify(selectedEvent.newValues, null, 2)
                      : 'Aucune nouvelle valeur enregistrée'}
                  </pre>
                </div>
              </div>

              {selectedEvent.integrityHash && (
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 font-mono text-[11px] text-slate-600 break-all">
                  <strong className="text-slate-800">Empreinte SHA-256 :</strong> {selectedEvent.integrityHash}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default AuditSecurityLogView;
