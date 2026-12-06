import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  RotateCcw,
  Trash2,
  X,
  ShieldAlert,
  CheckCircle2,
  Loader2,
} from 'lucide-react';
import { buildApiUrl, getAuthHeaders, parseApiResponse } from '../utils/api';

export type LifecycleEntityType = 'user' | 'driver' | 'owner' | 'vehicle';
export type LifecycleActionMode = 'archive' | 'restore' | 'delete';

interface ITLifecycleModalProps {
  isOpen: boolean;
  entityType: LifecycleEntityType;
  entityId: string;
  entityLabel: string;
  entitySubtitle?: string;
  initialMode: LifecycleActionMode;
  onClose: () => void;
  onSuccess: (message: string) => void;
}

const ENTITY_TYPE_LABELS: Record<LifecycleEntityType, string> = {
  user: 'Utilisateur',
  driver: 'Chauffeur',
  owner: 'Propriétaire',
  vehicle: 'Véhicule',
};

export const ITLifecycleModal: React.FC<ITLifecycleModalProps> = ({
  isOpen,
  entityType,
  entityId,
  entityLabel,
  entitySubtitle,
  initialMode,
  onClose,
  onSuccess,
}) => {
  const [mode, setMode] = useState<LifecycleActionMode>(initialMode);
  const [reason, setReason] = useState('');
  const [confirmText, setConfirmText] = useState('');
  const [loadingDeps, setLoadingDeps] = useState(false);
  const [depsData, setDepsData] = useState<any>(null);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [recommendArchive, setRecommendArchive] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setMode(initialMode);
    setReason('');
    setConfirmText('');
    setErrorMsg(null);
    setRecommendArchive(false);
    setDepsData(null);

    const loadDependencies = async () => {
      setLoadingDeps(true);
      try {
        const url =
          entityType === 'user'
            ? buildApiUrl(`/api/v1/it/users/${entityId}/dependencies`)
            : buildApiUrl(`/api/v1/it/records/${entityType}/${entityId}/dependencies`);
        const res = await fetch(url, { headers: getAuthHeaders() });
        const json = await parseApiResponse(res);
        if (res.ok && json?.data) {
          setDepsData(json.data);
          if (json.data.recommendArchive) setRecommendArchive(true);
        }
      } catch (_) {
        // Non-blocking precheck fallback
      } finally {
        setLoadingDeps(false);
      }
    };

    loadDependencies();
  }, [isOpen, entityType, entityId, initialMode]);

  if (!isOpen) return null;

  const isPermanentDelete = mode === 'delete';
  const isRestore = mode === 'restore';
  const minReasonLen = isRestore ? 3 : 5;
  const isConfirmTextValid = !isPermanentDelete || confirmText.trim().toUpperCase() === 'SUPPRIMER';
  const isReasonValid = isRestore
    ? reason.trim().length === 0 || reason.trim().length >= 3
    : reason.trim().length >= minReasonLen;

  const blockingReasons: string[] = depsData?.blockingReasons || [];
  const cascadeEffects: string[] = depsData?.cascadeEffects || [];
  const depCounts: Record<string, number> = depsData?.dependencies || {};

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (!isReasonValid) {
      setErrorMsg(`Veuillez saisir un motif d'au moins ${minReasonLen} caractères.`);
      return;
    }
    if (!isConfirmTextValid) {
      setErrorMsg('Pour confirmer la suppression définitive, tapez exactement le mot SUPPRIMER.');
      return;
    }

    setSubmitting(true);
    try {
      let url = '';
      let method = 'POST';
      const bodyPayload: Record<string, any> = {
        reason: reason.trim() || (isRestore ? 'Restauration administrative IT' : ''),
      };

      if (entityType === 'user') {
        if (mode === 'archive') url = buildApiUrl(`/api/v1/it/users/${entityId}/archive`);
        else if (mode === 'restore') url = buildApiUrl(`/api/v1/it/users/${entityId}/restore`);
        else {
          url = buildApiUrl(`/api/v1/it/users/${entityId}`);
          method = 'DELETE';
          bodyPayload.confirmText = confirmText.trim().toUpperCase();
        }
      } else {
        if (mode === 'archive') url = buildApiUrl(`/api/v1/it/records/${entityType}/${entityId}/archive`);
        else if (mode === 'restore') url = buildApiUrl(`/api/v1/it/records/${entityType}/${entityId}/restore`);
        else {
          url = buildApiUrl(`/api/v1/it/records/${entityType}/${entityId}`);
          method = 'DELETE';
          bodyPayload.confirmText = confirmText.trim().toUpperCase();
        }
      }

      const res = await fetch(url, {
        method,
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(bodyPayload),
      });
      const json = await parseApiResponse(res);

      if (!res.ok) {
        if (json?.code === 'HISTORICAL_INTEGRITY_CONFLICT' || json?.details?.recommendArchive) {
          setRecommendArchive(true);
        }
        setErrorMsg(json?.message || `Erreur serveur (HTTP ${res.status})`);
        return;
      }

      const successMessage =
        json?.data?.message || json?.message || 'Opération exécutée avec succès.';
      onSuccess(successMessage);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erreur de communication avec le serveur.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl max-w-lg w-full shadow-2xl border border-slate-200 overflow-hidden">
        <div
          className={`px-5 py-4 flex items-center justify-between text-white ${
            isPermanentDelete
              ? 'bg-red-700'
              : isRestore
              ? 'bg-emerald-700'
              : 'bg-amber-700'
          }`}
        >
          <div className="flex items-center space-x-2.5">
            {isPermanentDelete ? (
              <Trash2 className="w-5 h-5" />
            ) : isRestore ? (
              <RotateCcw className="w-5 h-5" />
            ) : (
              <Archive className="w-5 h-5" />
            )}
            <div>
              <h3 className="text-sm font-extrabold uppercase tracking-wide">
                {isPermanentDelete
                  ? `Suppression définitive — ${ENTITY_TYPE_LABELS[entityType]}`
                  : isRestore
                  ? `Restauration — ${ENTITY_TYPE_LABELS[entityType]}`
                  : `Archivage sécurisé — ${ENTITY_TYPE_LABELS[entityType]}`}
              </h3>
              <p className="text-[11px] opacity-90">Contrôle administratif IT (traçabilité audit)</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 hover:bg-white/20 rounded-lg cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {/* 1. Identity & Record Type */}
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-bold text-slate-500 uppercase">
                {ENTITY_TYPE_LABELS[entityType]} ciblé
              </span>
              <span className="font-mono text-[10px] text-slate-500">{entityId}</span>
            </div>
            <p className="text-sm font-extrabold text-slate-900 mt-1">{entityLabel}</p>
            {entitySubtitle && <p className="text-slate-600 mt-0.5">{entitySubtitle}</p>}
          </div>

          {/* 2. Dependency & Cascade Inspection */}
          <div className="border border-slate-200 rounded-xl p-3.5 text-xs space-y-2">
            <p className="font-bold text-slate-800 flex items-center space-x-1.5">
              <ShieldAlert className="w-4 h-4 text-slate-600" />
              <span>Analyse des relations & conséquences</span>
            </p>
            {loadingDeps ? (
              <div className="flex items-center space-x-2 text-slate-500 py-1">
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Inspection des dépendances Prisma en cours...</span>
              </div>
            ) : (
              <>
                <div className="flex flex-wrap gap-1.5">
                  {Object.entries(depCounts)
                    .filter(([, count]) => Number(count) > 0)
                    .map(([key, count]) => (
                      <span
                        key={key}
                        className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-semibold text-[11px]"
                      >
                        {key}: {count}
                      </span>
                    ))}
                  {Object.values(depCounts).every((c) => Number(c) === 0) && (
                    <span className="text-emerald-700 font-medium inline-flex items-center space-x-1">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Aucune dépendance historique bloquante détectée.</span>
                    </span>
                  )}
                </div>

                {mode === 'archive' && (
                  <p className="text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2">
                    <strong>Conséquence :</strong> L&apos;enregistrement sera masqué des opérations actives tout en préservant les numéros officiels AOTUC, les badges, les documents et l&apos;historique. Restauration possible à tout moment.
                  </p>
                )}

                {isRestore && (
                  <p className="text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg p-2">
                    <strong>Conséquence :</strong> L&apos;enregistrement retrouvera son accès actif et toutes ses relations précédentes.
                  </p>
                )}

                {isPermanentDelete && (
                  <div className="space-y-1.5">
                    <p className="text-red-800 bg-red-50 border border-red-200 rounded-lg p-2">
                      <strong>Conséquence :</strong> Action irréversible. Les journaux d&apos;audit et les historiques financiers ne sont jamais supprimés.
                    </p>
                    {cascadeEffects.length > 0 && (
                      <ul className="list-disc list-inside text-slate-700 space-y-0.5">
                        {cascadeEffects.map((eff, idx) => (
                          <li key={idx}>{eff}</li>
                        ))}
                      </ul>
                    )}
                    {blockingReasons.length > 0 && (
                      <div className="bg-red-50 border border-red-300 rounded-lg p-2 text-red-900 space-y-1">
                        <p className="font-bold flex items-center space-x-1">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                          <span>Intégrité historique protégée :</span>
                        </p>
                        <ul className="list-disc list-inside text-[11px]">
                          {blockingReasons.map((b, idx) => (
                            <li key={idx}>{b}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>

          {/* 3. Mandatory Reason */}
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">
              Motif administratif {isRestore ? '(optionnel)' : '* (min. 5 caractères)'}
            </label>
            <textarea
              data-testid="it-lifecycle-reason-input"
              rows={2}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Indiquez le motif de cette opération pour le journal d'audit..."
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs focus:ring-2 focus:ring-slate-500 outline-none"
            />
          </div>

          {/* 4. Reinforced confirmation for Permanent Delete */}
          {isPermanentDelete && (
            <div>
              <label className="block text-xs font-bold text-red-700 mb-1">
                Confirmation renforcée : tapez <span className="font-mono">SUPPRIMER</span> *
              </label>
              <input
                data-testid="it-lifecycle-confirm-input"
                type="text"
                value={confirmText}
                onChange={(e) => setConfirmText(e.target.value)}
                placeholder="SUPPRIMER"
                className="w-full rounded-xl border border-red-300 px-3 py-2 text-xs font-mono focus:ring-2 focus:ring-red-500 outline-none"
              />
            </div>
          )}

          {errorMsg && (
            <div className="bg-red-50 border border-red-300 rounded-xl p-3 text-xs text-red-800 space-y-2">
              <p className="font-semibold">{errorMsg}</p>
              {recommendArchive && isPermanentDelete && depsData?.canArchive !== false && (
                <button
                  type="button"
                  onClick={() => {
                    setMode('archive');
                    setErrorMsg(null);
                  }}
                  className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs cursor-pointer"
                >
                  <Archive className="w-3.5 h-3.5" />
                  <span>Basculer vers l&apos;Archivage sécurisé</span>
                </button>
              )}
            </div>
          )}

          <div className="flex items-center justify-end space-x-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer"
            >
              Annuler
            </button>
            <button
              data-testid="it-lifecycle-submit-btn"
              type="submit"
              disabled={submitting || !isReasonValid || !isConfirmTextValid}
              className={`px-4 py-2 rounded-xl text-white text-xs font-bold inline-flex items-center space-x-1.5 disabled:opacity-50 cursor-pointer ${
                isPermanentDelete
                  ? 'bg-red-700 hover:bg-red-800'
                  : isRestore
                  ? 'bg-emerald-700 hover:bg-emerald-800'
                  : 'bg-amber-700 hover:bg-amber-800'
              }`}
            >
              {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>
                {isPermanentDelete
                  ? 'Confirmer la suppression définitive'
                  : isRestore
                  ? "Confirmer la restauration"
                  : "Confirmer l'archivage"}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default ITLifecycleModal;
