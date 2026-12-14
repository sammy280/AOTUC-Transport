import React, { useState, useRef } from 'react';
import { X, ZoomIn, RotateCcw, Check, Crop, Move } from 'lucide-react';
import {
  BadgePhotoFraming,
  BADGE_PHOTO_ZOOM_MIN,
  BADGE_PHOTO_ZOOM_MAX,
  DEFAULT_BADGE_PHOTO_FRAMING,
  computeCssSquarePortraitStyle,
  normalizeBadgePhotoFraming,
} from '../../utils/badgeFraming';
import ChauffeurBadgeCard, { ChauffeurBadgeCardProps } from './ChauffeurBadgeCard';

interface BadgePhotoCropModalProps {
  isOpen: boolean;
  onClose: () => void;
  photoUrl: string;
  initialFraming?: Partial<BadgePhotoFraming> | null;
  badgeCardProps: Omit<ChauffeurBadgeCardProps, 'photoFraming' | 'side' | 'photoUrl'>;
  onSave: (payload: {
    zoom: number;
    offsetX: number;
    offsetY: number;
    reset?: boolean;
    reason?: string | null;
  }) => Promise<void>;
}

export const BadgePhotoCropModal: React.FC<BadgePhotoCropModalProps> = ({
  isOpen,
  onClose,
  photoUrl,
  initialFraming,
  badgeCardProps,
  onSave,
}) => {
  const normalizedInitial = normalizeBadgePhotoFraming(initialFraming);
  const [framing, setFraming] = useState<BadgePhotoFraming>(normalizedInitial);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [reason, setReason] = useState<string>('');
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const dragStateRef = useRef<{
    startX: number;
    startY: number;
    origOffsetX: number;
    origOffsetY: number;
    framePx: number;
  } | null>(null);

  if (!isOpen) return null;

  const cropBoxStyle = computeCssSquarePortraitStyle({
    naturalWidth: naturalSize.w,
    naturalHeight: naturalSize.h,
    framing,
  });

  const clamp01 = (v: number) => Math.min(1, Math.max(0, Number(v.toFixed(4))));

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const rect = e.currentTarget.getBoundingClientRect();
    dragStateRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origOffsetX: framing.offsetX,
      origOffsetY: framing.offsetY,
      framePx: Math.max(120, rect.width),
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    // Moving mouse right shifts visible crop window left (decreases offsetX)
    const sensitivity = 1 / Math.max(0.5, framing.zoom * 0.8);
    const nextX = clamp01(drag.origOffsetX - (dx / drag.framePx) * sensitivity);
    const nextY = clamp01(drag.origOffsetY - (dy / drag.framePx) * sensitivity);
    setFraming((prev) => ({ ...prev, offsetX: nextX, offsetY: nextY }));
  };

  const handlePointerUp = () => {
    dragStateRef.current = null;
  };

  const handleReset = () => {
    setFraming({ ...DEFAULT_BADGE_PHOTO_FRAMING });
  };

  const handleSubmit = async (resetFlag = false) => {
    setIsSaving(true);
    setSaveError(null);
    try {
      const target = resetFlag ? DEFAULT_BADGE_PHOTO_FRAMING : framing;
      await onSave({
        zoom: target.zoom,
        offsetX: target.offsetX,
        offsetY: target.offsetY,
        reset: resetFlag,
        reason: reason.trim() || null,
      });
      onClose();
    } catch (err: any) {
      setSaveError(err?.message || "Impossible d'enregistrer le cadrage du portrait.");
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/70 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-700 max-w-4xl w-full overflow-hidden my-4">
        <div className="px-5 py-4 bg-slate-900 text-white flex items-center justify-between">
          <div className="flex items-center space-x-2.5">
            <Crop className="w-5 h-5 text-emerald-400" />
            <div>
              <h3 className="text-sm font-extrabold">
                Recadrer la Photo sur le Badge CR80 &amp; PDF
              </h3>
              <p className="text-[11px] text-slate-300">
                La photo originale du dossier chauffeur reste inchangée ; seul l&apos;affichage du badge est ajusté.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* Left: Interactive 1:1 crop & pan frame + sliders */}
          <div className="space-y-4">
            <div className="flex items-center justify-between text-xs font-bold text-slate-700 dark:text-slate-300">
              <span>Cadre Portrait Carré (1:1) — Glisser pour ajuster</span>
              <span className="inline-flex items-center text-[11px] font-mono text-slate-500">
                <Move className="w-3 h-3 mr-1" />
                {Math.round(framing.zoom * 100)}% • ({Math.round(framing.offsetX * 100)}%,{' '}
                {Math.round(framing.offsetY * 100)}%)
              </span>
            </div>

            <div className="flex justify-center">
              <div
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerUp}
                className="relative w-64 h-64 rounded-xl border-4 border-emerald-500/80 shadow-inner bg-slate-200 dark:bg-slate-800 overflow-hidden cursor-grab active:cursor-grabbing select-none touch-none"
                title="Glissez pour déplacer le visage dans le cadre carré 1:1"
              >
                <img
                  src={photoUrl}
                  alt="Aperçu recadrage badge"
                  draggable={false}
                  onLoad={(e) =>
                    setNaturalSize({
                      w: e.currentTarget.naturalWidth,
                      h: e.currentTarget.naturalHeight,
                    })
                  }
                  style={cropBoxStyle}
                />
                {/* Subtle rule-of-thirds & face oval guide */}
                <div className="pointer-events-none absolute inset-0 border border-white/50">
                  <div className="w-full h-1/3 border-b border-white/25" />
                  <div className="w-full h-1/3 border-b border-white/25" />
                </div>
              </div>
            </div>

            <div className="space-y-3 bg-slate-50 dark:bg-slate-800/60 p-3.5 rounded-xl border border-slate-200 dark:border-slate-700">
              <div>
                <div className="flex items-center justify-between text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                  <span className="inline-flex items-center gap-1">
                    <ZoomIn className="w-3.5 h-3.5 text-emerald-600" />
                    Zoom
                  </span>
                  <span className="font-mono">{framing.zoom.toFixed(2)}×</span>
                </div>
                <input
                  type="range"
                  aria-label="Zoom portrait badge"
                  min={BADGE_PHOTO_ZOOM_MIN}
                  max={BADGE_PHOTO_ZOOM_MAX}
                  step={0.05}
                  value={framing.zoom}
                  onChange={(e) =>
                    setFraming((p) => ({ ...p, zoom: Number(e.target.value) }))
                  }
                  className="w-full accent-emerald-600"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <div className="flex items-center justify-between text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                    <span>Position H</span>
                    <span className="font-mono">{Math.round(framing.offsetX * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    aria-label="Position horizontale portrait badge"
                    min={0}
                    max={1}
                    step={0.01}
                    value={framing.offsetX}
                    onChange={(e) =>
                      setFraming((p) => ({ ...p, offsetX: Number(e.target.value) }))
                    }
                    className="w-full accent-emerald-600"
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                    <span>Position V</span>
                    <span className="font-mono">{Math.round(framing.offsetY * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    aria-label="Position verticale portrait badge"
                    min={0}
                    max={1}
                    step={0.01}
                    value={framing.offsetY}
                    onChange={(e) =>
                      setFraming((p) => ({ ...p, offsetY: Number(e.target.value) }))
                    }
                    className="w-full accent-emerald-600"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between pt-1">
                <button
                  type="button"
                  onClick={handleReset}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 hover:bg-slate-100 text-xs font-bold text-slate-700 dark:text-slate-200 inline-flex items-center space-x-1.5 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Réinitialiser le cadrage</span>
                </button>
              </div>
            </div>
          </div>

          {/* Right: Live CR80 Badge Preview + Audit Note */}
          <div className="space-y-4">
            <div className="text-xs font-bold text-slate-700 dark:text-slate-300">
              Aperçu en Direct sur le Badge CR80 (Recto)
            </div>
            <div className="p-3 bg-slate-100 dark:bg-slate-800/70 rounded-xl border border-slate-200 dark:border-slate-700">
              <ChauffeurBadgeCard
                {...badgeCardProps}
                photoUrl={photoUrl}
                photoFraming={framing}
                side="recto"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                Motif de l&apos;ajustement (journal d&apos;audit, optionnel)
              </label>
              <input
                type="text"
                maxLength={300}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Ex : Recentrage du visage pour impression CR80..."
                className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
              />
            </div>

            {saveError && (
              <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold">
                {saveError}
              </div>
            )}
          </div>
        </div>

        <div className="px-5 py-3.5 bg-slate-50 dark:bg-slate-800/60 border-t border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            disabled={isSaving}
            onClick={() => handleSubmit(true)}
            className="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-600 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 cursor-pointer disabled:opacity-50"
          >
            Réinitialiser sur serveur
          </button>

          <div className="flex items-center space-x-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-600 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 cursor-pointer"
            >
              Annuler
            </button>
            <button
              type="button"
              disabled={isSaving}
              onClick={() => handleSubmit(false)}
              className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center space-x-1.5 shadow-sm cursor-pointer"
            >
              <Check className="w-4 h-4" />
              <span>{isSaving ? 'Enregistrement...' : 'Enregistrer le cadrage'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default BadgePhotoCropModal;
