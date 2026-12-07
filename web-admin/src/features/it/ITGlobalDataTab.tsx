import React, { useState, useEffect, useMemo } from 'react';
import {
  Search,
  Trash2,
  Edit3,
  Eye,
  ShieldAlert,
  ShieldCheck,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  RefreshCw,
  ChevronLeft,
  ChevronRight,
  Layers,
  Lock,
  History,
  X,
} from 'lucide-react';
import { UserContext } from '../../types';
import { buildApiUrl, getStoredAuthToken, parseApiResponse } from '../../utils/api';

interface ITGlobalDataTabProps {
  currentUser: UserContext;
}

interface EditableFieldDef {
  name: string;
  label: string;
  type: 'string' | 'boolean' | 'int' | 'float' | 'bigint' | 'date' | 'enum' | 'vin' | 'roleIds';
  nullable: boolean;
  enumValues: string[] | null;
  uppercase: boolean;
  minLength: number | null;
}

interface ModuleDescriptor {
  moduleKey: string;
  domain: string;
  domainLabel: string;
  labelFr: string;
  tableName: string;
  supportsDetach: boolean;
  dependencyNotes: string;
  rowCount: number;
  editableFields: EditableFieldDef[];
}

export const ITGlobalDataTab: React.FC<ITGlobalDataTabProps> = ({ currentUser }) => {
  const isIT =
    currentUser?.role === 'IT' ||
    (Array.isArray((currentUser as any)?.roles) && (currentUser as any).roles.includes('IT'));
  const token = getStoredAuthToken();

  const [subView, setSubView] = useState<'governance' | 'traces'>('governance');
  const [modules, setModules] = useState<ModuleDescriptor[]>([]);
  const [domains, setDomains] = useState<Record<string, string>>({});
  const [protectedTargets, setProtectedTargets] = useState<string[]>([]);
  const [selectedDomain, setSelectedDomain] = useState<string>('ALL');
  const [selectedModuleKey, setSelectedModuleKey] = useState<string>('driver');

  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [records, setRecords] = useState<any[]>([]);
  const [pagination, setPagination] = useState<{ page: number; limit: number; total: number; totalPages: number }>({
    page: 1,
    limit: 25,
    total: 0,
    totalPages: 1,
  });

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Dependency Inspection & Deletion Modal
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [inspectLoading, setInspectLoading] = useState(false);
  const [inspectedItems, setInspectedItems] = useState<any[]>([]);
  const [deleteStrategy, setDeleteStrategy] = useState<'FAIL_ON_DEPENDENCIES' | 'DETACH_REFERENCES' | 'DELETE_DEPENDENCIES'>(
    'FAIL_ON_DEPENDENCIES'
  );
  const [deleteReason, setDeleteReason] = useState('');
  const [confirmText, setConfirmText] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteReport, setDeleteReport] = useState<any>(null);

  // Edit Modal ("edit too")
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<any>(null);
  const [editValues, setEditValues] = useState<Record<string, any>>({});
  const [editReason, setEditReason] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  // Security Traces Sub-View
  const [traces, setTraces] = useState<any[]>([]);
  const [tracesPage, setTracesPage] = useState(1);
  const [tracesTotalPages, setTracesTotalPages] = useState(1);
  const [tracesSearch, setTracesSearch] = useState('');
  const [tracesLoading, setTracesLoading] = useState(false);

  const getHeaders = () => ({
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  });

  useEffect(() => {
    if (!isIT) return;
    loadModules();
  }, [isIT]);

  useEffect(() => {
    if (!isIT || !selectedModuleKey) return;
    setSelectedIds([]);
    loadRecords(selectedModuleKey, 1, searchQuery);
  }, [selectedModuleKey]);

  useEffect(() => {
    if (isIT && subView === 'traces') {
      loadSecurityTraces(1, tracesSearch);
    }
  }, [subView]);

  const currentModule = useMemo(
    () => modules.find((m) => m.moduleKey === selectedModuleKey) || null,
    [modules, selectedModuleKey]
  );

  const filteredModules = useMemo(
    () => (selectedDomain === 'ALL' ? modules : modules.filter((m) => m.domain === selectedDomain)),
    [modules, selectedDomain]
  );

  const loadModules = async () => {
    try {
      const res = await fetch(buildApiUrl('/api/v1/it/global-data/modules'), { headers: getHeaders() });
      const json = await parseApiResponse(res);
      if (res.ok && json?.data) {
        setModules(json.data.modules || []);
        setDomains(json.data.domains || {});
        setProtectedTargets(json.data.protectedTargets || []);
      }
    } catch (err: any) {
      setError(err.message || 'Impossible de charger les modules IT.');
    }
  };

  const loadRecords = async (moduleKey: string, targetPage = 1, q = searchQuery) => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ page: String(targetPage), limit: '25', search: q || '' });
      const res = await fetch(buildApiUrl(`/api/v1/it/global-data/${moduleKey}/records?${params.toString()}`), {
        headers: getHeaders(),
      });
      const json = await parseApiResponse(res);
      if (res.ok && json?.data) {
        setRecords(json.data.records || []);
        setPagination(json.data.pagination || { page: 1, limit: 25, total: 0, totalPages: 1 });
        setPage(targetPage);
      } else {
        setError(json?.message || 'Erreur lors du chargement des enregistrements.');
      }
    } catch (err: any) {
      setError(err.message || 'Erreur réseau.');
    } finally {
      setLoading(false);
    }
  };

  const loadSecurityTraces = async (targetPage = 1, q = tracesSearch) => {
    setTracesLoading(true);
    try {
      const params = new URLSearchParams({ page: String(targetPage), limit: '25', search: q || '' });
      const res = await fetch(buildApiUrl(`/api/v1/it/global-data/security-traces?${params.toString()}`), {
        headers: getHeaders(),
      });
      const json = await parseApiResponse(res);
      if (res.ok && json?.data) {
        setTraces(json.data.items || []);
        setTracesPage(json.data.pagination?.page || 1);
        setTracesTotalPages(json.data.pagination?.totalPages || 1);
      }
    } catch (err: any) {
      setError(err.message || 'Erreur chargement des traces de sécurité.');
    } finally {
      setTracesLoading(false);
    }
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  const toggleSelectAllPage = () => {
    const pageIds = records.map((r) => r.id);
    const allSelected = pageIds.length > 0 && pageIds.every((id) => selectedIds.includes(id));
    if (allSelected) {
      setSelectedIds((prev) => prev.filter((id) => !pageIds.includes(id)));
    } else {
      setSelectedIds((prev) => [...new Set([...prev, ...pageIds])]);
    }
  };

  const openInspectAndDeleteModal = async (targetIds: string[]) => {
    if (targetIds.length === 0) return;
    setError(null);
    setSuccessMsg(null);
    setDeleteReport(null);
    setDeleteReason('');
    setConfirmText('');
    setDeleteStrategy('FAIL_ON_DEPENDENCIES');
    setDeleteModalOpen(true);
    setInspectLoading(true);
    setInspectedItems([]);

    try {
      const res = await fetch(buildApiUrl(`/api/v1/it/global-data/${selectedModuleKey}/inspect`), {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify({ ids: targetIds }),
      });
      const json = await parseApiResponse(res);
      if (res.ok && json?.data) {
        const items = json.data.items || [];
        setInspectedItems(items);
        const hasRequired = items.some((it: any) => (it.requiredDependencies || 0) > 0);
        const hasDetachableOnly = !hasRequired && items.some((it: any) => (it.detachableDependencies || 0) > 0);
        if (hasRequired) setDeleteStrategy('DELETE_DEPENDENCIES');
        else if (hasDetachableOnly) setDeleteStrategy('DETACH_REFERENCES');
        else setDeleteStrategy('FAIL_ON_DEPENDENCIES');
      } else {
        setError(json?.message || 'Erreur lors de l inspection des dépendances.');
      }
    } catch (err: any) {
      setError(err.message || 'Erreur inspection dépendances.');
    } finally {
      setInspectLoading(false);
    }
  };

  const executePermanentDeletion = async () => {
    const targetIds = inspectedItems.map((i) => i.id).filter(Boolean);
    if (targetIds.length === 0) return;
    if (deleteReason.trim().length < 5) {
      setError('Un motif obligatoire (minimum 5 caractères) est requis.');
      return;
    }
    if (confirmText.trim().toUpperCase() !== 'SUPPRIMER') {
      setError('Veuillez saisir exactement "SUPPRIMER" pour confirmer.');
      return;
    }

    setDeleting(true);
    setError(null);
    try {
      const res = await fetch(buildApiUrl(`/api/v1/it/global-data/${selectedModuleKey}/delete`), {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify({
          ids: targetIds,
          strategy: deleteStrategy,
          reason: deleteReason.trim(),
          confirmText: confirmText.trim(),
        }),
      });
      const json = await parseApiResponse(res);
      if (!res.ok) {
        setError(json?.message || 'Échec de l opération de suppression.');
        return;
      }
      setDeleteReport(json.data);
      setSuccessMsg(
        `Suppression terminée : ${json.data.deletedCount}/${json.data.requestedCount} supprimé(s), ${json.data.failedCount} échec(s). Trace de sécurité enregistrée.`
      );
      setSelectedIds([]);
      await Promise.all([loadRecords(selectedModuleKey, page, searchQuery), loadModules()]);
    } catch (err: any) {
      setError(err.message || 'Erreur réseau lors de la suppression.');
    } finally {
      setDeleting(false);
    }
  };

  const openEditModal = (row: any) => {
    if (!currentModule) return;
    const initial: Record<string, any> = {};
    for (const f of currentModule.editableFields) {
      if (f.type === 'roleIds') {
        const ids = Array.isArray(row.raw?.roles) ? row.raw.roles.map((r: any) => r.roleId || r.role?.id).filter(Boolean) : [];
        initial[f.name] = JSON.stringify(ids);
      } else if (f.type === 'boolean') {
        initial[f.name] = Boolean(row.raw?.[f.name]);
      } else if (f.type === 'date') {
        initial[f.name] = row.raw?.[f.name] ? String(row.raw[f.name]).slice(0, 16) : '';
      } else {
        initial[f.name] = row.raw?.[f.name] ?? '';
      }
    }
    setEditTarget(row);
    setEditValues(initial);
    setEditReason('');
    setEditModalOpen(true);
    setError(null);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget || !currentModule) return;
    if (editReason.trim().length < 5) {
      setError('Un motif obligatoire (minimum 5 caractères) est requis pour toute modification.');
      return;
    }

    const updates: Record<string, any> = {};
    try {
      for (const f of currentModule.editableFields) {
        const nextVal = editValues[f.name];
        const origRaw = editTarget.raw?.[f.name];
        if (f.type === 'roleIds') {
          const parsed = JSON.parse(String(nextVal || '[]'));
          const origIds = Array.isArray(editTarget.raw?.roles) ? editTarget.raw.roles.map((r: any) => r.roleId || r.role?.id).filter(Boolean) : [];
          if (JSON.stringify(parsed) !== JSON.stringify(origIds)) {
            updates[f.name] = parsed;
          }
          continue;
        }
        if (f.type === 'boolean') {
          if (Boolean(nextVal) !== Boolean(origRaw)) updates[f.name] = Boolean(nextVal);
          continue;
        }
        if (f.type === 'date') {
          const origStr = origRaw ? String(origRaw).slice(0, 16) : '';
          if ((nextVal || '') !== origStr) {
            updates[f.name] = nextVal ? new Date(nextVal).toISOString() : null;
          }
          continue;
        }
        const origNorm = origRaw === null || origRaw === undefined ? '' : String(origRaw);
        const nextNorm = nextVal === null || nextVal === undefined ? '' : String(nextVal);
        if (nextNorm !== origNorm) {
          updates[f.name] = nextNorm === '' && f.nullable ? null : nextVal;
        }
      }
    } catch (parseErr: any) {
      setError(`Erreur format champ : ${parseErr.message}`);
      return;
    }

    if (Object.keys(updates).length === 0) {
      setError('Aucune modification détectée.');
      return;
    }

    setSavingEdit(true);
    setError(null);
    try {
      const res = await fetch(buildApiUrl(`/api/v1/it/global-data/${selectedModuleKey}/records/${editTarget.id}`), {
        method: 'PATCH',
        headers: getHeaders(),
        body: JSON.stringify({ updates, reason: editReason.trim() }),
      });
      const json = await parseApiResponse(res);
      if (!res.ok) {
        setError(json?.message || 'Échec de la modification.');
        return;
      }
      setEditModalOpen(false);
      setSuccessMsg(`Enregistrement modifié avec succès. Trace immuable : ${json.data?.traceNumber}`);
      await loadRecords(selectedModuleKey, page, searchQuery);
    } catch (err: any) {
      setError(err.message || 'Erreur lors de la sauvegarde.');
    } finally {
      setSavingEdit(false);
    }
  };

  if (!isIT) {
    return (
      <div className="bg-red-50 border border-red-200 rounded-xl p-6 text-red-800 text-sm font-bold flex items-center space-x-3">
        <Lock className="w-5 h-5" />
        <span>Accès strictement réservé au rôle IT — Contrôle Informatique.</span>
      </div>
    );
  }

  return (
    <div className="space-y-5" data-testid="it-global-data-panel">
      {/* Sub-navigation + Immutable Infrastructure Notice */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-black text-slate-900 dark:text-white flex items-center space-x-2">
            <ShieldAlert className="w-5 h-5 text-[#CE1126]" />
            <span>Autorité Globale IT — Édition & Suppression Définitive (Tous Modules)</span>
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Gestion complète avec inspection des dépendances, stratégie explicite, motif obligatoire et trace de sécurité immuable.
            Protégés : {protectedTargets.slice(0, 4).join(', ')}...
          </p>
        </div>

        <div className="flex items-center space-x-2">
          <button
            type="button"
            onClick={() => setSubView('governance')}
            data-testid="it-subtab-governance"
            className={`px-3.5 py-2 rounded-xl text-xs font-bold transition cursor-pointer flex items-center space-x-1.5 ${
              subView === 'governance'
                ? 'bg-slate-900 text-white'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>Modules ({modules.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setSubView('traces')}
            data-testid="it-subtab-traces"
            className={`px-3.5 py-2 rounded-xl text-xs font-bold transition cursor-pointer flex items-center space-x-1.5 ${
              subView === 'traces'
                ? 'bg-[#CE1126] text-white'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            <span>Traces Sécurité Immuables</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-800 text-xs flex items-center space-x-2">
          <AlertTriangle className="w-4 h-4 text-red-600 flex-shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {successMsg && (
        <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-800 text-xs flex items-center space-x-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 flex-shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}

      {subView === 'governance' && (
        <>
          {/* Filter Bar: Domain, Module, Search */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-bold uppercase text-slate-500 mb-1">Domaine</label>
                <select
                  value={selectedDomain}
                  onChange={(e) => {
                    const nextDom = e.target.value;
                    setSelectedDomain(nextDom);
                    const nextList = nextDom === 'ALL' ? modules : modules.filter((m) => m.domain === nextDom);
                    if (nextList.length > 0 && !nextList.some((m) => m.moduleKey === selectedModuleKey)) {
                      setSelectedModuleKey(nextList[0].moduleKey);
                    }
                  }}
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200"
                >
                  <option value="ALL">Tous les domaines ({modules.length} modules)</option>
                  {Object.entries(domains).map(([k, lbl]) => (
                    <option key={k} value={k}>
                      {lbl}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-bold uppercase text-slate-500 mb-1">Module cible</label>
                <select
                  data-testid="it-global-module-select"
                  value={selectedModuleKey}
                  onChange={(e) => setSelectedModuleKey(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200 font-semibold"
                >
                  {filteredModules.map((m) => (
                    <option key={m.moduleKey} value={m.moduleKey}>
                      {m.labelFr} ({m.rowCount}) — [{m.tableName}]
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-bold uppercase text-slate-500 mb-1">Recherche par identifiant / texte</label>
                <div className="flex space-x-2">
                  <div className="relative flex-1">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
                    <input
                      data-testid="it-global-search-input"
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && loadRecords(selectedModuleKey, 1, searchQuery)}
                      placeholder="ID, NIN, plaque, VIN, téléphone..."
                      className="w-full pl-8 pr-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => loadRecords(selectedModuleKey, 1, searchQuery)}
                    className="px-3 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold cursor-pointer"
                  >
                    Filtrer
                  </button>
                </div>
              </div>
            </div>

            {currentModule && (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-slate-50 dark:bg-slate-800/60 px-3.5 py-2.5 rounded-xl text-xs">
                <div className="text-slate-600 dark:text-slate-300">
                  <span className="font-bold text-slate-900 dark:text-white">{currentModule.labelFr} :</span>{' '}
                  {currentModule.dependencyNotes}
                </div>
                <div className="flex items-center space-x-2 flex-shrink-0">
                  {selectedIds.length > 0 && (
                    <button
                      type="button"
                      data-testid="it-bulk-delete-btn"
                      onClick={() => openInspectAndDeleteModal(selectedIds)}
                      className="px-3 py-1.5 bg-[#CE1126] hover:bg-red-700 text-white rounded-lg text-xs font-bold flex items-center space-x-1.5 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Supprimer la sélection ({selectedIds.length})</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => loadRecords(selectedModuleKey, page, searchQuery)}
                    className="px-2.5 py-1.5 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg text-xs font-semibold flex items-center space-x-1 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                    <span>Actualiser</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Records Table */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden shadow-sm">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 uppercase text-[10px]">
                  <tr>
                    <th className="px-3 py-3 w-8">
                      <input
                        type="checkbox"
                        checked={records.length > 0 && records.every((r) => selectedIds.includes(r.id))}
                        onChange={toggleSelectAllPage}
                      />
                    </th>
                    <th className="px-3 py-3">Identifiant</th>
                    <th className="px-3 py-3">Enregistrement</th>
                    <th className="px-3 py-3">Code / Réf</th>
                    <th className="px-3 py-3">Statut</th>
                    <th className="px-3 py-3 text-right">Actions IT</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {records.map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-3 py-2.5">
                        <input
                          type="checkbox"
                          checked={selectedIds.includes(r.id)}
                          onChange={() => toggleSelect(r.id)}
                        />
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[11px] text-slate-500 max-w-[140px] truncate" title={r.id}>
                        {r.id}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="font-bold text-slate-900 dark:text-white">{r.title}</div>
                        <div className="text-[11px] text-slate-500">{r.subtitle}</div>
                      </td>
                      <td className="px-3 py-2.5 font-mono text-indigo-600 dark:text-indigo-400 font-semibold">{r.code}</td>
                      <td className="px-3 py-2.5">
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                          {r.status}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-right whitespace-nowrap space-x-1.5">
                        <button
                          type="button"
                          onClick={() => openEditModal(r)}
                          data-testid={`it-edit-btn-${r.id}`}
                          className="inline-flex items-center space-x-1 px-2.5 py-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded-lg font-bold cursor-pointer"
                        >
                          <Edit3 className="w-3 h-3" />
                          <span>Éditer</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => openInspectAndDeleteModal([r.id])}
                          data-testid={`it-delete-btn-${r.id}`}
                          className="inline-flex items-center space-x-1 px-2.5 py-1 bg-red-50 hover:bg-red-100 text-red-700 rounded-lg font-bold cursor-pointer"
                        >
                          <Eye className="w-3 h-3" />
                          <span>Inspecter / Supprimer</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                  {!loading && records.length === 0 && (
                    <tr>
                      <td colSpan={6} className="py-10 text-center text-slate-400">
                        Aucun enregistrement trouvé dans ce module.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="px-4 py-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs text-slate-500">
              <span>
                Page {pagination.page} / {pagination.totalPages} — {pagination.total} enregistrement(s)
              </span>
              <div className="flex items-center space-x-2">
                <button
                  type="button"
                  disabled={pagination.page <= 1}
                  onClick={() => loadRecords(selectedModuleKey, pagination.page - 1, searchQuery)}
                  className="p-1.5 rounded-lg border border-slate-200 disabled:opacity-40 cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  disabled={pagination.page >= pagination.totalPages}
                  onClick={() => loadRecords(selectedModuleKey, pagination.page + 1, searchQuery)}
                  className="p-1.5 rounded-lg border border-slate-200 disabled:opacity-40 cursor-pointer"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      {/* SUB-VIEW 2: INDEPENDENT IMMUTABLE SECURITY TRACES */}
      {subView === 'traces' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center space-x-2">
              <ShieldCheck className="w-5 h-5 text-emerald-600" />
              <div>
                <h3 className="text-sm font-black text-slate-900 dark:text-white">
                  Traces de Sécurité IT Indépendantes (Protégées & Immuables)
                </h3>
                <p className="text-[11px] text-slate-500">
                  Journal append-only protégé par trigger PostgreSQL. Persiste même lorsque des journaux d audit applicatifs sont purgés.
                </p>
              </div>
            </div>

            <div className="flex space-x-2">
              <input
                type="text"
                value={tracesSearch}
                onChange={(e) => setTracesSearch(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && loadSecurityTraces(1, tracesSearch)}
                placeholder="Rechercher N° trace, ID cible, motif..."
                className="px-3 py-1.5 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
              />
              <button
                type="button"
                onClick={() => loadSecurityTraces(1, tracesSearch)}
                className="px-3 py-1.5 bg-slate-900 text-white rounded-xl text-xs font-bold cursor-pointer"
              >
                {tracesLoading ? '...' : 'Chercher'}
              </button>
            </div>
          </div>

          <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-100 dark:bg-slate-800 text-[10px] uppercase text-slate-600 dark:text-slate-300">
                <tr>
                  <th className="px-3 py-2.5">Date</th>
                  <th className="px-3 py-2.5">Trace N°</th>
                  <th className="px-3 py-2.5">Action / Stratégie</th>
                  <th className="px-3 py-2.5">Module / ID Cible</th>
                  <th className="px-3 py-2.5">Opérateur IT</th>
                  <th className="px-3 py-2.5">Motif</th>
                  <th className="px-3 py-2.5">Hash SHA-256</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {traces.map((t) => (
                  <tr key={t.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-3 py-2 whitespace-nowrap text-slate-500">
                      {new Date(t.createdAt).toLocaleString('fr-FR')}
                    </td>
                    <td className="px-3 py-2 font-mono font-bold text-slate-900 dark:text-white">{t.traceNumber}</td>
                    <td className="px-3 py-2">
                      <span className="font-bold text-[#CE1126]">{t.action}</span>
                      {t.strategy && <div className="text-[10px] font-mono text-slate-500">{t.strategy}</div>}
                    </td>
                    <td className="px-3 py-2 font-mono text-[11px]">
                      <div className="text-indigo-600 font-bold">{t.targetModule}</div>
                      <div className="text-slate-500 truncate max-w-[140px]" title={t.targetRecordId || ''}>
                        {t.targetRecordId}
                      </div>
                    </td>
                    <td className="px-3 py-2">
                      <div>{t.actorName || t.actorEmail || t.actorId}</div>
                    </td>
                    <td className="px-3 py-2 max-w-[220px]">{t.reason}</td>
                    <td className="px-3 py-2 font-mono text-[10px] text-slate-400" title={t.integrityHash || ''}>
                      {t.integrityHash ? `${t.integrityHash.slice(0, 14)}…` : '-'}
                    </td>
                  </tr>
                ))}
                {traces.length === 0 && (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-slate-400">
                      Aucune trace de sécurité enregistrée pour le moment.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>
              Page {tracesPage} / {tracesTotalPages}
            </span>
            <div className="flex space-x-2">
              <button
                type="button"
                disabled={tracesPage <= 1}
                onClick={() => loadSecurityTraces(tracesPage - 1, tracesSearch)}
                className="p-1.5 rounded-lg border border-slate-200 disabled:opacity-40 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                disabled={tracesPage >= tracesTotalPages}
                onClick={() => loadSecurityTraces(tracesPage + 1, tracesSearch)}
                className="p-1.5 rounded-lg border border-slate-200 disabled:opacity-40 cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 1: EDIT RECORD ("EDIT TOO") */}
      {editModalOpen && currentModule && editTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 max-w-2xl w-full max-h-[90vh] overflow-y-auto p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-black text-slate-900 dark:text-white flex items-center space-x-2">
                  <Edit3 className="w-4 h-4 text-indigo-600" />
                  <span>Édition Globale IT — {currentModule.labelFr}</span>
                </h3>
                <p className="text-[11px] font-mono text-slate-500">ID: {editTarget.id}</p>
              </div>
              <button type="button" onClick={() => setEditModalOpen(false)} className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveEdit} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {currentModule.editableFields.map((f) => (
                  <div key={f.name} className={f.type === 'roleIds' ? 'sm:col-span-2' : ''}>
                    <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                      {f.label} {f.nullable ? '(facultatif)' : '*'}
                    </label>
                    {f.type === 'boolean' ? (
                      <label className="inline-flex items-center space-x-2 text-xs font-semibold">
                        <input
                          type="checkbox"
                          checked={Boolean(editValues[f.name])}
                          onChange={(e) => setEditValues((prev) => ({ ...prev, [f.name]: e.target.checked }))}
                        />
                        <span>{editValues[f.name] ? 'Oui (true)' : 'Non (false)'}</span>
                      </label>
                    ) : f.type === 'enum' && f.enumValues ? (
                      <select
                        value={editValues[f.name] ?? ''}
                        onChange={(e) => setEditValues((prev) => ({ ...prev, [f.name]: e.target.value }))}
                        className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                      >
                        {f.nullable && <option value="">— Vide —</option>}
                        {f.enumValues.map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        type={f.type === 'int' || f.type === 'float' ? 'number' : f.type === 'date' ? 'datetime-local' : 'text'}
                        step={f.type === 'float' ? 'any' : undefined}
                        value={editValues[f.name] ?? ''}
                        onChange={(e) => setEditValues((prev) => ({ ...prev, [f.name]: e.target.value }))}
                        className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                      />
                    )}
                  </div>
                ))}
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                  Motif technique obligatoire (min. 5 caractères) *
                </label>
                <textarea
                  rows={2}
                  required
                  value={editReason}
                  onChange={(e) => setEditReason(e.target.value)}
                  placeholder="Expliquez la raison de cette correction..."
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                />
              </div>

              <div className="flex justify-end space-x-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setEditModalOpen(false)}
                  className="px-4 py-2 rounded-xl text-xs font-bold border border-slate-300 text-slate-700 cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white disabled:opacity-50 cursor-pointer"
                >
                  {savingEdit ? 'Enregistrement...' : 'Enregistrer et tracer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: INSPECT DEPENDENCIES + SINGLE/BULK PERMANENT DELETE */}
      {deleteModalOpen && currentModule && (
        <div className="fixed inset-0 z-50 bg-slate-950/75 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 max-w-3xl w-full max-h-[92vh] overflow-y-auto p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-black text-red-700 flex items-center space-x-2">
                  <Trash2 className="w-5 h-5" />
                  <span>Suppression Définitive Globale IT — {currentModule.labelFr}</span>
                </h3>
                <p className="text-xs text-slate-500">
                  {inspectedItems.length} élément(s) sélectionné(s) — Inspection complète des relations avant suppression.
                </p>
              </div>
              <button type="button" onClick={() => setDeleteModalOpen(false)} className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            {inspectLoading ? (
              <div className="py-10 text-center text-xs text-slate-500">Analyse des dépendances en cours...</div>
            ) : (
              <>
                {/* Dependency breakdown per selected record */}
                <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                  {inspectedItems.map((item) => (
                    <div key={item.id} className="border border-slate-200 dark:border-slate-800 rounded-xl p-3 space-y-1.5 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-slate-900 dark:text-white">{item.title || item.id}</span>
                        <span className="font-mono text-[11px] text-slate-500">
                          {item.totalDependencies || 0} dépendance(s)
                        </span>
                      </div>
                      {item.selfDeleteBlocked && (
                        <div className="p-2 bg-red-50 border border-red-200 rounded-lg text-red-800 font-bold">
                          Auto-suppression interdite : compte IT actuellement connecté.
                        </div>
                      )}
                      {item.orphanNote && <div className="text-[11px] text-amber-700">{item.orphanNote}</div>}
                      {item.dependencies?.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {item.dependencies.map((d: any) => (
                            <span
                              key={d.relation}
                              className={`px-2 py-0.5 rounded-md text-[10px] font-semibold ${
                                d.mode === 'REQUIRED' ? 'bg-red-100 text-red-800' : 'bg-amber-100 text-amber-800'
                              }`}
                            >
                              {d.label}: {d.count} ({d.mode})
                            </span>
                          ))}
                        </div>
                      ) : (
                        <div className="text-[11px] text-emerald-700">Aucune dépendance bloquante détectée.</div>
                      )}
                    </div>
                  ))}
                </div>

                {/* Strategy + Reason + Confirmation (only shown before completion or to retry failed items) */}
                {!deleteReport && (
                  <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-slate-800">
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                        Stratégie de gestion des dépendances *
                      </label>
                      <select
                        data-testid="it-delete-strategy-select"
                        value={deleteStrategy}
                        onChange={(e) => setDeleteStrategy(e.target.value as any)}
                        className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-semibold"
                      >
                        <option value="FAIL_ON_DEPENDENCIES">
                          FAIL_ON_DEPENDENCIES — Bloquer si des dépendances existent
                        </option>
                        <option value="DETACH_REFERENCES" disabled={!currentModule.supportsDetach}>
                          DETACH_REFERENCES — Détacher les liens optionnels (NULL) uniquement
                        </option>
                        <option value="DELETE_DEPENDENCIES">
                          DELETE_DEPENDENCIES — Supprimer proprement l arbre des dépendances sans orphelins
                        </option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                        Motif obligatoire (min. 5 caractères) *
                      </label>
                      <input
                        data-testid="it-delete-reason-input"
                        type="text"
                        value={deleteReason}
                        onChange={(e) => setDeleteReason(e.target.value)}
                        placeholder="Ex: Purge définitive données de test validée par la Direction"
                        className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-red-700 mb-1">
                        Confirmation explicite : saisissez exactement SUPPRIMER *
                      </label>
                      <input
                        data-testid="it-delete-confirm-input"
                        type="text"
                        value={confirmText}
                        onChange={(e) => setConfirmText(e.target.value)}
                        placeholder="SUPPRIMER"
                        className="w-full px-3 py-2 text-xs rounded-xl border border-red-300 bg-red-50/40 font-mono uppercase"
                      />
                    </div>

                    <div className="flex justify-end space-x-2 pt-2">
                      <button
                        type="button"
                        onClick={() => setDeleteModalOpen(false)}
                        className="px-4 py-2 rounded-xl text-xs font-bold border border-slate-300 text-slate-700 cursor-pointer"
                      >
                        Fermer
                      </button>
                      <button
                        type="button"
                        data-testid="it-confirm-delete-btn"
                        disabled={deleting}
                        onClick={executePermanentDeletion}
                        className="px-4 py-2 rounded-xl text-xs font-bold bg-[#CE1126] hover:bg-red-700 text-white disabled:opacity-50 cursor-pointer"
                      >
                        {deleting ? 'Suppression en cours...' : `Exécuter la suppression définitive (${inspectedItems.length})`}
                      </button>
                    </div>
                  </div>
                )}

                {/* Detailed Per-Item Report */}
                {deleteReport && (
                  <div className="space-y-3 pt-2 border-t border-slate-200" data-testid="it-delete-results-report">
                    <div className="flex items-center justify-between text-xs font-bold">
                      <span>
                        Résultat détaillé : {deleteReport.deletedCount} supprimé(s) / {deleteReport.failedCount} échec(s)
                      </span>
                      {deleteReport.batchTraceNumber && (
                        <span className="font-mono text-indigo-600">Trace lot : {deleteReport.batchTraceNumber}</span>
                      )}
                    </div>
                    <div className="max-h-56 overflow-y-auto border border-slate-200 rounded-xl divide-y divide-slate-100 text-xs">
                      {deleteReport.results?.map((res: any) => (
                        <div key={res.id} className="p-2.5 flex items-start justify-between gap-3">
                          <div className="space-y-0.5">
                            <div className="font-bold flex items-center space-x-1.5">
                              {res.status === 'DELETED' ? (
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                              ) : (
                                <XCircle className="w-3.5 h-3.5 text-red-600" />
                              )}
                              <span>{res.label || res.id}</span>
                            </div>
                            {res.status === 'DELETED' ? (
                              <div className="text-[11px] text-slate-500">
                                Trace: <span className="font-mono">{res.traceNumber}</span>
                                {Object.keys(res.deletedDependencies || {}).length > 0 &&
                                  ` • Suppr. liées: ${JSON.stringify(res.deletedDependencies)}`}
                                {Object.keys(res.detachedDependencies || {}).length > 0 &&
                                  ` • Détachées: ${JSON.stringify(res.detachedDependencies)}`}
                              </div>
                            ) : (
                              <div className="text-[11px] text-red-600">{res.message}</div>
                            )}
                          </div>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              res.status === 'DELETED' ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-800'
                            }`}
                          >
                            {res.status}
                          </span>
                        </div>
                      ))}
                    </div>
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => setDeleteModalOpen(false)}
                        className="px-4 py-2 rounded-xl text-xs font-bold bg-slate-900 text-white cursor-pointer"
                      >
                        Terminer
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default ITGlobalDataTab;
