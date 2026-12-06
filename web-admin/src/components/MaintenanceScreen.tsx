import React from 'react';
import { Wrench, Clock, RefreshCw, LogOut, ShieldAlert } from 'lucide-react';
import { PublicMaintenanceStatus } from '../utils/api';

interface MaintenanceScreenProps {
  maintenance: PublicMaintenanceStatus | null;
  onRefreshStatus: () => Promise<void> | void;
  onLogout?: () => void;
  isChecking?: boolean;
}

export const MaintenanceScreen: React.FC<MaintenanceScreenProps> = ({
  maintenance,
  onRefreshStatus,
  onLogout,
  isChecking = false,
}) => {
  const customMessage =
    maintenance?.message ||
    'La plateforme AOTUC est temporairement indisponible pour une intervention technique.\n\nNos équipes travaillent actuellement à l amélioration du système.\n\nMerci de votre compréhension. Veuillez réessayer ultérieurement.';

  return (
    <div
      data-testid="maintenance-blocking-screen"
      className="min-h-screen bg-gradient-to-br from-slate-900 via-[#0B1E36] to-slate-950 flex items-center justify-center p-4 sm:p-6"
    >
      <div className="max-w-xl w-full bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden">
        <div className="bg-amber-600 px-6 py-5 text-white flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className="w-11 h-11 rounded-xl bg-white/15 flex items-center justify-center">
              <Wrench className="w-6 h-6 text-white" />
            </div>
            <div>
              <p className="text-[11px] uppercase tracking-widest font-bold text-amber-100">
                République de Guinée — AOTUC
              </p>
              <h1 className="text-lg font-extrabold tracking-tight">
                AOTUC — MAINTENANCE EN COURS
              </h1>
            </div>
          </div>
          <span className="px-2.5 py-1 rounded-full bg-white/20 text-[11px] font-bold uppercase">
            Intervention
          </span>
        </div>

        <div className="p-6 space-y-5">
          <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm text-slate-800 whitespace-pre-line leading-relaxed font-medium">
            {customMessage}
          </div>

          {maintenance?.reason && (
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 text-xs text-slate-700 flex items-start space-x-2.5">
              <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold text-slate-900">Objet de l&apos;intervention :</p>
                <p className="mt-0.5">{maintenance.reason}</p>
              </div>
            </div>
          )}

          {(maintenance?.startedAt || maintenance?.expiresAt) && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              {maintenance?.startedAt && (
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 flex items-center space-x-2">
                  <Clock className="w-4 h-4 text-slate-500 shrink-0" />
                  <div>
                    <p className="text-[10px] uppercase font-bold text-slate-500">Début</p>
                    <p className="font-semibold text-slate-800">
                      {new Date(maintenance.startedAt).toLocaleString('fr-FR')}
                    </p>
                  </div>
                </div>
              )}
              {maintenance?.expiresAt && (
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 flex items-center space-x-2">
                  <Clock className="w-4 h-4 text-emerald-600 shrink-0" />
                  <div>
                    <p className="text-[10px] uppercase font-bold text-slate-500">
                      Reprise prévue
                    </p>
                    <p className="font-semibold text-slate-800">
                      {new Date(maintenance.expiresAt).toLocaleString('fr-FR')}
                    </p>
                  </div>
                </div>
              )}
            </div>
          )}

          <p className="text-xs text-slate-500 leading-relaxed">
            Vos brouillons et données enregistrés localement hors-ligne restent intactes.
            L&apos;accès complet sera automatiquement rétabli dès la fin de l&apos;intervention.
          </p>

          <div className="flex flex-col sm:flex-row gap-2.5 pt-2">
            <button
              type="button"
              onClick={onRefreshStatus}
              disabled={isChecking}
              className="flex-1 inline-flex items-center justify-center space-x-2 px-4 py-2.5 rounded-xl bg-[#0B1E36] hover:bg-slate-800 text-white text-xs font-bold transition disabled:opacity-60 cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${isChecking ? 'animate-spin' : ''}`} />
              <span>{isChecking ? 'Vérification...' : "Actualiser l'état du système"}</span>
            </button>

            {onLogout && (
              <button
                type="button"
                onClick={onLogout}
                className="inline-flex items-center justify-center space-x-2 px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
                <span>Changer de compte</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default MaintenanceScreen;
