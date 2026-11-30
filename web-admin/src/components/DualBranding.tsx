import React from 'react';
import { AOTUC_BRANDING } from '../config/branding';

export type DualBrandingVariant =
  | 'navbar'
  | 'sidebar'
  | 'hero'
  | 'card'
  | 'page-header'
  | 'public-header'
  | 'compact';

interface DualBrandingProps {
  variant?: DualBrandingVariant;
  className?: string;
  showMotto?: boolean;
  darkSurface?: boolean;
}

/**
 * Shared Dual Branding Component for AOTUC-TRANSPORT
 *
 * Strictly enforces the official horizontal dual-identity layout across the entire platform:
 * - LEFT SIDE GROUP (RÉPUBLIQUE DE GUINÉE):
 *   Official République de Guinée emblem paired directly with:
 *   • RÉPUBLIQUE DE GUINÉE
 *   • MINISTÈRE DES TRANSPORTS
 *   • Travail — Justice — Solidarité (where displayed)
 * - RIGHT SIDE GROUP (AOTUC):
 *   Official AOTUC circular logo paired directly with:
 *   • AOTUC-TRANSPORT
 *   • Autorité Organisatrice des Transports Urbains de Conakry
 * - Positioned horizontally on opposite sides of the same header row (justify-between).
 * - Never uses a vertical divider line between the two identities.
 * - Uses explicit inline dimensions + object-fit: contain so neither logo is ever oversized, cropped, or distorted.
 */
export const DualBranding: React.FC<DualBrandingProps> = ({
  variant = 'navbar',
  className = '',
  showMotto = true,
  darkSurface = false,
}) => {
  const renderGuineaLogo = (sizePx: number) => (
    <div
      className="flex items-center justify-center shrink-0 select-none"
      style={{
        width: `${sizePx}px`,
        height: `${sizePx}px`,
        minWidth: `${sizePx}px`,
        minHeight: `${sizePx}px`,
      }}
    >
      <img
        src={AOTUC_BRANDING.assets.nationalCoatOfArms}
        alt="Armoiries Officielles de la République de Guinée — Ministère des Transports"
        decoding="sync"
        style={{
          width: `${sizePx}px`,
          height: `${sizePx}px`,
          maxWidth: `${sizePx}px`,
          maxHeight: `${sizePx}px`,
          objectFit: 'contain',
          display: 'block',
        }}
      />
    </div>
  );

  const renderAotucLogo = (outerSizePx: number, innerSizePx: number) => (
    <div
      className="rounded-full border border-slate-200 dark:border-slate-700 shadow-2xs flex items-center justify-center shrink-0 select-none"
      style={{
        width: `${outerSizePx}px`,
        height: `${outerSizePx}px`,
        minWidth: `${outerSizePx}px`,
        minHeight: `${outerSizePx}px`,
        backgroundColor: '#FFFFFF',
        padding: '1.5px',
        boxSizing: 'border-box',
      }}
    >
      <img
        src={AOTUC_BRANDING.assets.logo}
        alt="Logo Officiel AOTUC — Autorité Organisatrice des Transports Urbains de Conakry"
        decoding="sync"
        style={{
          width: `${innerSizePx}px`,
          height: `${innerSizePx}px`,
          maxWidth: `${innerSizePx}px`,
          maxHeight: `${innerSizePx}px`,
          objectFit: 'contain',
          display: 'block',
        }}
      />
    </div>
  );

  // ---------------------------------------------------------------------------
  // 1. NAVBAR VARIANT (Main Application Header Bar on All Logged-In Screens)
  // ---------------------------------------------------------------------------
  if (variant === 'navbar') {
    return (
      <div
        className={`flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 sm:gap-5 lg:gap-8 min-w-0 ${className}`}
      >
        {/* LEFT GROUP: RÉPUBLIQUE DE GUINÉE */}
        <div className="flex items-center gap-2 shrink-0">
          {renderGuineaLogo(36)}
          <div className="leading-tight select-none">
            <span className="block text-[10.5px] sm:text-xs font-black text-slate-900 dark:text-white uppercase tracking-wider">
              {AOTUC_BRANDING.countryOfficial}
            </span>
            <span className="block text-[8.5px] sm:text-[9.5px] font-bold text-slate-600 dark:text-slate-300 uppercase tracking-tight">
              {AOTUC_BRANDING.ministryOfficial}
            </span>
            <span className="hidden md:block text-[8px] font-semibold text-amber-600 dark:text-[#FCD116] uppercase tracking-widest">
              {AOTUC_BRANDING.countryMotto}
            </span>
          </div>
        </div>

        {/* RIGHT GROUP: AOTUC */}
        <div className="flex items-center gap-2 min-w-0">
          {renderAotucLogo(30, 26)}
          <div className="min-w-0 leading-tight select-none">
            <div className="flex items-center gap-1.5">
              <span className="text-[10.5px] sm:text-xs font-black text-slate-900 dark:text-white tracking-tight truncate">
                AOTUC-TRANSPORT
              </span>
              <span className="hidden xl:inline-flex px-1.5 py-0.2 text-[8.5px] font-extrabold bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-400 rounded-full border border-emerald-200 dark:border-emerald-800">
                v2.0
              </span>
            </div>
            <p className="text-[8px] sm:text-[9px] font-medium text-slate-500 dark:text-slate-400 truncate max-w-[130px] sm:max-w-[230px] lg:max-w-[300px]">
              {AOTUC_BRANDING.nameFr}
            </p>
          </div>
        </div>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // 2. SIDEBAR VARIANT (Top of Desktop Sidebar & Mobile Responsive Drawer)
  // ---------------------------------------------------------------------------
  if (variant === 'sidebar') {
    return (
      <div
        className={`p-2.5 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-200 dark:border-slate-700/80 shadow-xs space-y-2 ${className}`}
      >
        {/* Tricolor Accent Pill */}
        <div className="h-1 w-full flex rounded-full overflow-hidden">
          <div className="w-1/3 bg-[#CE1126]" />
          <div className="w-1/3 bg-[#FCD116]" />
          <div className="w-1/3 bg-[#009460]" />
        </div>

        {/* Horizontal Two-Identity Row (Left: République de Guinée | Right: AOTUC — No Divider) */}
        <div className="flex items-center justify-between gap-2">
          {/* LEFT GROUP: RÉPUBLIQUE DE GUINÉE */}
          <div className="flex items-center gap-1.5 min-w-0">
            {renderGuineaLogo(28)}
            <div className="leading-tight min-w-0">
              <span className="block text-[8.5px] font-black text-slate-900 dark:text-white uppercase tracking-tight leading-tight">
                {AOTUC_BRANDING.countryOfficial}
              </span>
              <span className="block text-[7.5px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-tight leading-tight">
                {AOTUC_BRANDING.ministryOfficial}
              </span>
            </div>
          </div>

          {/* RIGHT GROUP: AOTUC */}
          <div className="flex items-center gap-1.5 min-w-0 justify-end">
            {renderAotucLogo(24, 21)}
            <div className="leading-tight min-w-0">
              <span className="block text-[8.5px] font-black text-slate-900 dark:text-white tracking-tight leading-tight">
                AOTUC-TRANSPORT
              </span>
              <span className="block text-[7px] font-medium text-slate-500 dark:text-slate-400 leading-tight truncate max-w-[82px]">
                {AOTUC_BRANDING.nameFr}
              </span>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // 3. HERO VARIANT (Login Page Institutional Branding Section)
  // ---------------------------------------------------------------------------
  if (variant === 'hero') {
    return (
      <div className={`space-y-4 ${className}`}>
        {/* Horizontal Dual-Identity Header Row (Left: République de Guinée, Right: AOTUC — No Divider) */}
        <div className="p-3.5 sm:p-4 rounded-2xl bg-slate-800/80 border border-slate-700/80 shadow-lg flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3.5 sm:gap-4">
          {/* LEFT GROUP: RÉPUBLIQUE DE GUINÉE */}
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 text-left">
            {renderGuineaLogo(44)}
            <div className="leading-tight min-w-0">
              <span className="text-[9px] sm:text-[10px] font-black uppercase tracking-widest text-[#FCD116] block">
                {AOTUC_BRANDING.countryMotto}
              </span>
              <div className="text-xs sm:text-sm font-black tracking-wide text-white uppercase">
                {AOTUC_BRANDING.countryOfficial}
              </div>
              <div className="text-[10px] sm:text-[11px] font-bold text-slate-300 uppercase tracking-wider">
                {AOTUC_BRANDING.ministryOfficial}
              </div>
            </div>
          </div>

          {/* RIGHT GROUP: AOTUC */}
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 text-left sm:justify-end">
            {renderAotucLogo(36, 32)}
            <div className="leading-tight min-w-0">
              <span className="text-xs sm:text-sm font-black text-white block tracking-tight">
                AOTUC-TRANSPORT
              </span>
              <span className="text-[9.5px] sm:text-[10.5px] text-slate-300 block font-medium leading-snug max-w-[230px]">
                {AOTUC_BRANDING.nameFr}
              </span>
            </div>
          </div>
        </div>

        {/* Official Platform Slogan & Description */}
        <div className="text-center lg:text-left">
          <div className="inline-flex items-center px-3 py-1 rounded-lg bg-blue-500/20 border border-blue-400/30 text-blue-200 text-xs font-semibold italic">
            {AOTUC_BRANDING.mottoQuote}
          </div>
          <p className="text-xs text-slate-300 mt-2 leading-relaxed max-w-xl mx-auto lg:mx-0">
            {AOTUC_BRANDING.description}
          </p>
        </div>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // 4. CARD VARIANT (Login Card Top Branding Header)
  // ---------------------------------------------------------------------------
  if (variant === 'card') {
    return (
      <div
        className={`p-4 sm:p-5 bg-slate-50/90 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-800 space-y-3 ${className}`}
      >
        {/* Top Row: Two Official Identities Horizontally on Opposite Sides (No Vertical Divider) */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4">
          {/* LEFT GROUP: RÉPUBLIQUE DE GUINÉE */}
          <div className="flex items-center gap-2.5 min-w-0">
            {renderGuineaLogo(38)}
            <div className="leading-tight min-w-0">
              <span className="text-[8.5px] font-extrabold uppercase tracking-widest text-amber-600 dark:text-[#FCD116] block">
                {AOTUC_BRANDING.countryMotto}
              </span>
              <span className="text-[11px] sm:text-xs font-black uppercase tracking-wider text-slate-900 dark:text-white block">
                {AOTUC_BRANDING.countryOfficial}
              </span>
              <span className="text-[9.5px] sm:text-[10px] font-bold uppercase tracking-tight text-slate-600 dark:text-slate-300 block">
                {AOTUC_BRANDING.ministryOfficial}
              </span>
            </div>
          </div>

          {/* RIGHT GROUP: AOTUC */}
          <div className="flex items-center gap-2.5 min-w-0 sm:justify-end">
            {renderAotucLogo(32, 28)}
            <div className="leading-tight min-w-0">
              <span className="text-[11px] sm:text-xs font-black text-slate-900 dark:text-white block tracking-tight">
                AOTUC-TRANSPORT
              </span>
              <span className="text-[9.5px] sm:text-[10px] font-medium text-slate-600 dark:text-slate-300 block leading-snug max-w-[230px]">
                {AOTUC_BRANDING.nameFr}
              </span>
            </div>
          </div>
        </div>

        {/* Portal Title Subtitle Bar */}
        <div className="pt-2.5 border-t border-slate-200/80 dark:border-slate-700/70 flex items-center justify-between gap-2">
          <h2 className="text-xs sm:text-sm font-black text-slate-900 dark:text-white tracking-tight">
            Portail d&apos;Accès Sécurisé — Console de Gestion
          </h2>
          <span className="text-[9.5px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800 shrink-0">
            Accès Authentifié
          </span>
        </div>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // 5. PAGE-HEADER VARIANT (Dashboard & Administrative Feature Page Banners)
  // ---------------------------------------------------------------------------
  if (variant === 'page-header') {
    const titleTextClass = darkSurface
      ? 'text-white'
      : 'text-slate-900 dark:text-white';
    const subTextClass = darkSurface
      ? 'text-slate-300'
      : 'text-slate-600 dark:text-slate-300';
    const mottoClass = darkSurface
      ? 'text-[#FCD116]'
      : 'text-amber-600 dark:text-[#FCD116]';

    return (
      <div
        className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-6 w-full ${className}`}
      >
        {/* LEFT GROUP: RÉPUBLIQUE DE GUINÉE */}
        <div className="flex items-center gap-3 min-w-0">
          {renderGuineaLogo(42)}
          <div className="leading-tight min-w-0">
            {showMotto && (
              <span className={`text-[9px] font-extrabold uppercase tracking-widest block ${mottoClass}`}>
                {AOTUC_BRANDING.countryMotto}
              </span>
            )}
            <span className={`text-xs sm:text-sm font-black uppercase tracking-wider block ${titleTextClass}`}>
              {AOTUC_BRANDING.countryOfficial}
            </span>
            <span className={`text-[10px] sm:text-[11px] font-bold uppercase tracking-tight block ${subTextClass}`}>
              {AOTUC_BRANDING.ministryOfficial}
            </span>
          </div>
        </div>

        {/* RIGHT GROUP: AOTUC */}
        <div className="flex items-center gap-3 min-w-0 sm:justify-end">
          {renderAotucLogo(34, 30)}
          <div className="leading-tight min-w-0">
            <span className={`text-xs sm:text-sm font-black tracking-tight block ${titleTextClass}`}>
              AOTUC-TRANSPORT
            </span>
            <span className={`text-[10px] sm:text-[11px] font-medium leading-snug block ${subTextClass}`}>
              {AOTUC_BRANDING.nameFr}
            </span>
          </div>
        </div>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // 6. PUBLIC-HEADER VARIANT (Public QR Verification & Status Pages)
  // ---------------------------------------------------------------------------
  if (variant === 'public-header') {
    return (
      <div
        className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-6 flex-1 min-w-0 ${className}`}
      >
        {/* LEFT GROUP: RÉPUBLIQUE DE GUINÉE */}
        <div className="flex items-center gap-2.5 min-w-0">
          {renderGuineaLogo(40)}
          <div className="leading-tight min-w-0">
            <span className="text-[8.5px] font-extrabold uppercase tracking-widest text-amber-600 dark:text-[#FCD116] block">
              {AOTUC_BRANDING.countryMotto}
            </span>
            <div className="text-xs sm:text-sm font-black uppercase tracking-wider text-slate-900 dark:text-white">
              {AOTUC_BRANDING.countryOfficial}
            </div>
            <div className="text-[10px] font-bold uppercase tracking-tight text-slate-600 dark:text-slate-300">
              {AOTUC_BRANDING.ministryOfficial}
            </div>
          </div>
        </div>

        {/* RIGHT GROUP: AOTUC */}
        <div className="flex items-center gap-2.5 min-w-0 sm:justify-end">
          {renderAotucLogo(32, 28)}
          <div className="leading-tight min-w-0">
            <div className="text-xs sm:text-sm font-black text-slate-900 dark:text-white tracking-tight">
              AOTUC-TRANSPORT
            </div>
            <div className="text-[10px] font-medium text-slate-600 dark:text-slate-300 leading-snug">
              {AOTUC_BRANDING.nameFr}
            </div>
            {showMotto && (
              <div className="text-[9px] text-slate-500 dark:text-slate-400 italic font-medium hidden md:block">
                {AOTUC_BRANDING.mottoQuote}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // 7. COMPACT VARIANT (For modal headers, printable receipts, or cards)
  // ---------------------------------------------------------------------------
  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-3 w-full ${className}`}
    >
      {/* LEFT GROUP: RÉPUBLIQUE DE GUINÉE */}
      <div className="flex items-center gap-2 min-w-0">
        {renderGuineaLogo(30)}
        <div className="leading-tight">
          <span className="block text-[10px] font-black text-slate-900 dark:text-white tracking-wider uppercase">
            {AOTUC_BRANDING.countryOfficial}
          </span>
          <span className="block text-[8.5px] font-bold text-slate-500 dark:text-slate-400 uppercase">
            {AOTUC_BRANDING.ministryOfficial}
          </span>
        </div>
      </div>

      {/* RIGHT GROUP: AOTUC */}
      <div className="flex items-center gap-2 min-w-0">
        {renderAotucLogo(26, 22)}
        <div className="leading-tight">
          <span className="block text-[10px] font-black text-slate-900 dark:text-white tracking-tight">
            AOTUC-TRANSPORT
          </span>
          <span className="block text-[8.5px] font-medium text-slate-500 dark:text-slate-400">
            {AOTUC_BRANDING.nameFr}
          </span>
        </div>
      </div>
    </div>
  );
};

export default DualBranding;
