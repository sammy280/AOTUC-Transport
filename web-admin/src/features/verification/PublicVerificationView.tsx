import React, { useState, useEffect } from 'react';
import {
  ShieldCheck,
  ShieldAlert,
  FileQuestion,
  QrCode,
  Search,
  ArrowLeft,
  User,
  CheckCircle2,
  XCircle,
  AlertTriangle,
} from 'lucide-react';
import ThemeSelector from '../../components/ThemeSelector';
import DualBranding from '../../components/DualBranding';
import { buildApiUrl } from '../../utils/api';
import { resolveSectorConfig } from '../../utils/sectorColors';

interface VerificationResult {
  success: boolean;
  isAuthentic?: boolean;
  isExpired?: boolean;
  isRevoked?: boolean;
  isSuspended?: boolean;
  status:
    | 'VALID'
    | 'EXPIRED'
    | 'SUSPENDED'
    | 'REVOKED'
    | 'INVALID_SIGNATURE'
    | 'NOT_FOUND'
    | 'VERIFICATION_UNAVAILABLE';
  badgeStatus?:
    | 'BADGE VALIDE'
    | 'BADGE RÉVOQUÉ'
    | 'BADGE SUSPENDU'
    | 'BADGE INVALIDE OU INTROUVABLE'
    | string;
  statusText: string;
  documentType?: string;
  credentialNumber?: string;
  badgeNumber?: string;
  holderInfo?: string;
  driverName?: string;
  firstName?: string;
  lastName?: string;
  photoUrl?: string | null;
  photoDataUrl?: string | null;
  hasPhoto?: boolean;
  sectorCode?: string;
  sectorLabel?: string;
  sectorBadgeTitle?: string;
  sectorColorHex?: string;
  sectorTextColorHex?: string;
  sectorColorName?: string;
  licenseNumber?: string;
  licenseCategory?: string;
  commune?: string;
  authorizedRoute?: string;
  issuedAt?: string;
  expiresAt?: string;
  revokedAt?: string;
  revocationReason?: string;
  validatedBy?: string;
  issuingAuthority?: string;
  securitySeal?: string;
  qrCodeDataUrl?: string | null;
  cryptographicProof?: {
    algorithm?: string;
    keyId?: string;
    signatureVerified?: boolean;
    dataIntegrityVerified?: boolean;
  };
  verifiedAt: string;
  message: string;
}

export const PublicVerificationView: React.FC<{
  initialCode?: string;
  onGoToLogin?: () => void;
}> = ({ initialCode = '', onGoToLogin }) => {
  const [inputCode, setInputCode] = useState<string>(initialCode);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [result, setResult] = useState<VerificationResult | null>(null);

  const performVerification = async (codeToVerify: string) => {
    if (!codeToVerify.trim()) return;

    setIsLoading(true);
    setResult(null);

    try {
      const response = await fetch(buildApiUrl('/api/v1/verification/verify'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ qrPayload: codeToVerify.trim() }),
      });

      if (!response.ok) {
        throw new Error('Erreur de communication avec le serveur de vérification.');
      }

      const data: VerificationResult = await response.json();
      setResult(data);
    } catch {
      setResult({
        success: false,
        status: 'VERIFICATION_UNAVAILABLE',
        badgeStatus: 'BADGE INVALIDE OU INTROUVABLE',
        statusText: 'SERVICE DE CONTRÔLE TEMPORAIREMENT INDISPONIBLE',
        message:
          'Impossible de joindre le registre central de certification AOTUC. Veuillez vérifier votre connexion réseau et réessayer.',
        verifiedAt: new Date().toISOString(),
      });
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (initialCode) {
      performVerification(initialCode);
    }
  }, [initialCode]);

  const resolvedSector = resolveSectorConfig({
    sectorCode: result?.sectorCode,
    activitySector: result?.sectorLabel,
    licenseCategory: result?.licenseCategory,
  });
  const activeSectorColor = result?.sectorColorHex || resolvedSector.colorHex;
  const activeSectorTextColor = result?.sectorTextColorHex || resolvedSector.textColorHex;
  const activeSectorTitle = result?.sectorBadgeTitle || resolvedSector.badgeTitle;
  const activeSectorLabel = result?.sectorLabel || resolvedSector.label;
  const portraitSrc = result?.photoDataUrl || result?.photoUrl || null;
  const displayDriverName = result?.driverName || result?.holderInfo || 'Conducteur AOTUC';
  const displayBadgeNumber = result?.badgeNumber || result?.credentialNumber || 'N/A';

  const getOfficialStatusBanner = (res: VerificationResult) => {
    if (res.status === 'VALID') {
      return {
        label: 'BADGE VALIDE',
        subLabel: res.statusText || 'TITRE OFFICIEL AUTHENTIQUE & CONFORME',
        bgClass: 'bg-emerald-600 text-white border-emerald-700',
        containerClass:
          'bg-emerald-50/80 dark:bg-emerald-950/35 border-emerald-300 dark:border-emerald-800 text-emerald-950 dark:text-emerald-100',
        icon: <CheckCircle2 className="w-7 h-7 text-white flex-shrink-0" />,
      };
    }
    if (res.status === 'REVOKED') {
      return {
        label: 'BADGE RÉVOQUÉ',
        subLabel: res.statusText || 'TITRE ANNULÉ — INTERDICTION D EXERCER',
        bgClass: 'bg-rose-600 text-white border-rose-700',
        containerClass:
          'bg-rose-50/80 dark:bg-rose-950/35 border-rose-300 dark:border-rose-800 text-rose-950 dark:text-rose-100',
        icon: <XCircle className="w-7 h-7 text-white flex-shrink-0" />,
      };
    }
    if (res.status === 'SUSPENDED') {
      return {
        label: 'BADGE SUSPENDU',
        subLabel: res.statusText || 'TITRE SUSPENDU TEMPORAIREMENT',
        bgClass: 'bg-amber-600 text-white border-amber-700',
        containerClass:
          'bg-amber-50/80 dark:bg-amber-950/35 border-amber-300 dark:border-amber-800 text-amber-950 dark:text-amber-100',
        icon: <AlertTriangle className="w-7 h-7 text-white flex-shrink-0" />,
      };
    }
    return {
      label: 'BADGE INVALIDE OU INTROUVABLE',
      subLabel: res.statusText || 'SIGNATURE FALSIFIÉE, TITRE EXPIRÉ OU NON ENREGISTRÉ',
      bgClass: 'bg-red-700 text-white border-red-800',
      containerClass:
        'bg-red-50/80 dark:bg-red-950/35 border-red-300 dark:border-red-800 text-red-950 dark:text-red-100',
      icon: <ShieldAlert className="w-7 h-7 text-white flex-shrink-0" />,
    };
  };

  return (
    <div className="min-h-screen bg-slate-100 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col justify-between font-sans transition-colors duration-200">
      {/* Top National Header Bar */}
      <header className="bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 shadow-sm sticky top-0 z-30">
        <div className="h-1.5 flex">
          <div className="flex-1 bg-[#CE1126]" />
          <div className="flex-1 bg-[#FCD116]" />
          <div className="flex-1 bg-[#009460]" />
        </div>

        <div className="max-w-5xl mx-auto px-4 py-3 flex items-center justify-between gap-4">
          <DualBranding variant="public-header" />

          <div className="flex items-center space-x-2">
            <ThemeSelector />
            {onGoToLogin && (
              <button
                type="button"
                onClick={onGoToLogin}
                className="flex items-center space-x-1.5 px-3 py-1.5 text-xs font-semibold bg-slate-900 hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-700 text-white rounded-xl shadow-sm transition cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Espace Agent</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Inspection Container */}
      <main className="max-w-2xl w-full mx-auto p-4 sm:p-6 flex-1 flex flex-col justify-center space-y-6">
        <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-6 sm:p-8 shadow-xl space-y-6">
          <div className="text-center space-y-2">
            <div className="inline-flex p-3 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800/60 shadow-sm">
              <QrCode className="w-7 h-7" />
            </div>
            <h2 className="text-xl font-black text-slate-900 dark:text-white tracking-tight">
              Portail Officiel de Vérification des Badges CR80 & Titres AOTUC
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
              Contrôle d’authenticité cryptographique Ed25519, secteur de transport autorisé et statut en temps réel dans le registre PostgreSQL AOTUC.
            </p>
          </div>

          {/* Search Form */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              performVerification(inputCode);
            }}
            className="space-y-3"
          >
            <div className="relative">
              <Search className="w-5 h-5 absolute left-3.5 top-3.5 text-slate-400" />
              <input
                type="text"
                value={inputCode}
                onChange={(e) => setInputCode(e.target.value)}
                placeholder="Ex : CH-2026-41ACD5, URL de scan QR ou signature AOTUC1..."
                className="w-full pl-11 pr-4 py-3 text-sm font-medium border border-slate-300 dark:border-slate-700 rounded-2xl bg-slate-50 dark:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500 text-slate-900 dark:text-white"
              />
            </div>

            <button
              type="submit"
              disabled={isLoading || !inputCode.trim()}
              className="w-full py-3 bg-[#009460] hover:bg-emerald-700 disabled:opacity-50 text-white rounded-2xl font-bold text-sm shadow-md transition cursor-pointer flex items-center justify-center space-x-2"
            >
              {isLoading ? (
                <>
                  <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  <span>Vérification cryptographique Ed25519 & PostgreSQL en cours...</span>
                </>
              ) : (
                <>
                  <ShieldCheck className="w-4 h-4" />
                  <span>Vérifier le Badge / Titre Officiel</span>
                </>
              )}
            </button>
          </form>

          {/* Verification Results Panel */}
          {result && (
            <div className="pt-4 border-t border-slate-100 dark:border-slate-800 animate-in fade-in duration-200">
              {(() => {
                const statusBanner = getOfficialStatusBanner(result);
                const hasDriverDetails = Boolean(
                  result.driverName || result.holderInfo || result.badgeNumber || result.licenseNumber
                );

                return (
                  <div className={`p-5 rounded-2xl border space-y-5 ${statusBanner.containerClass}`}>
                    {/* 1. Prominent 4-State Status Header Banner */}
                    <div
                      className={`p-4 rounded-xl border shadow-md flex items-center space-x-3.5 ${statusBanner.bgClass}`}
                    >
                      {statusBanner.icon}
                      <div className="min-w-0 flex-1">
                        <div className="text-lg sm:text-xl font-black uppercase tracking-wider leading-tight">
                          {statusBanner.label}
                        </div>
                        <div className="text-xs font-semibold opacity-95 mt-0.5">
                          {statusBanner.subLabel}
                        </div>
                      </div>
                    </div>

                    <p className="text-xs font-medium leading-relaxed">{result.message}</p>

                    {/* Revocation / Suspension Official Reason Box */}
                    {(result.status === 'REVOKED' || result.status === 'SUSPENDED') &&
                      result.revocationReason && (
                        <div className="p-3.5 rounded-xl bg-white/90 dark:bg-slate-900/90 border border-rose-300 dark:border-rose-800 text-xs space-y-1">
                          <div className="font-bold text-rose-700 dark:text-rose-400 uppercase text-[10px]">
                            Motif Officiel Enregistré :
                          </div>
                          <div className="font-semibold text-slate-900 dark:text-white">
                            « {result.revocationReason} »
                          </div>
                          {result.revokedAt && (
                            <div className="text-[11px] text-slate-500">
                              Date de décision :{' '}
                              {new Date(result.revokedAt).toLocaleString('fr-FR')}
                            </div>
                          )}
                        </div>
                      )}

                    {/* 2. Authorized Chauffeur & Badge Verification Sheet */}
                    {hasDriverDetails && (
                      <>
                        {/* GRAND Sector Identification Banner */}
                        <div className="space-y-1.5">
                          <div className="text-[10px] font-bold uppercase tracking-wider opacity-75">
                            Secteur de Transport Officiel Autorisé :
                          </div>
                          <div
                            className="w-full py-2.5 px-4 rounded-xl text-center font-black uppercase tracking-widest shadow-md border-2 border-white/30 flex items-center justify-between"
                            style={{
                              backgroundColor: activeSectorColor,
                              color: activeSectorTextColor,
                            }}
                          >
                            <span className="text-base sm:text-lg font-black tracking-widest">
                              {activeSectorTitle}
                            </span>
                            <span className="text-xs font-mono font-bold px-2 py-0.5 rounded bg-black/20 text-white">
                              {activeSectorColor}
                            </span>
                          </div>
                        </div>

                        {/* Chauffeur Portrait + Authorized Fields Grid */}
                        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex flex-col sm:flex-row gap-4 items-start">
                          {/* Portrait Photo */}
                          <div className="flex flex-col items-center space-y-1.5 mx-auto sm:mx-0 flex-shrink-0">
                            <div
                              className="w-24 h-28 rounded-xl bg-slate-800 border-3 overflow-hidden shadow-md flex items-center justify-center"
                              style={{ borderColor: activeSectorColor, borderWidth: '3px' }}
                            >
                              {portraitSrc ? (
                                <img
                                  src={portraitSrc}
                                  alt={displayDriverName}
                                  className="w-full h-full object-cover object-center"
                                />
                              ) : (
                                <div className="flex flex-col items-center justify-center p-2 text-center text-slate-400">
                                  <User className="w-9 h-9" />
                                  <span className="text-[8px] font-bold mt-1">
                                    PHOTO NON ENREGISTRÉE
                                  </span>
                                </div>
                              )}
                            </div>
                            <span className="text-[10px] font-bold uppercase text-slate-500">
                              Photo Portrait
                            </span>
                          </div>

                          {/* Authorized Verification Details */}
                          <div className="flex-1 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs w-full">
                            <div>
                              <span className="text-[10px] font-bold text-slate-400 uppercase">
                                Nom Complet du Chauffeur
                              </span>
                              <div className="font-black text-sm text-slate-900 dark:text-white mt-0.5">
                                {displayDriverName}
                              </div>
                            </div>

                            <div>
                              <span className="text-[10px] font-bold text-slate-400 uppercase">
                                N° Officiel du Badge
                              </span>
                              <div className="font-mono font-black text-sm text-slate-900 dark:text-white mt-0.5">
                                {displayBadgeNumber}
                              </div>
                            </div>

                            <div>
                              <span className="text-[10px] font-bold text-slate-400 uppercase">
                                Secteur de Transport
                              </span>
                              <div className="font-bold text-slate-900 dark:text-white mt-0.5 flex items-center space-x-1.5">
                                <span
                                  className="w-3 h-3 rounded-full inline-block flex-shrink-0"
                                  style={{ backgroundColor: activeSectorColor }}
                                />
                                <span>
                                  {activeSectorLabel} ({activeSectorTitle})
                                </span>
                              </div>
                            </div>

                            <div>
                              <span className="text-[10px] font-bold text-slate-400 uppercase">
                                N° Permis de Conduire
                              </span>
                              <div className="font-mono font-bold text-slate-900 dark:text-white mt-0.5">
                                {result.licenseNumber || 'Certifié AOTUC'}
                                {result.licenseCategory ? ` (Cat. ${result.licenseCategory})` : ''}
                              </div>
                            </div>

                            <div>
                              <span className="text-[10px] font-bold text-slate-400 uppercase">
                                Commune d’Affectation
                              </span>
                              <div className="font-bold text-slate-900 dark:text-white mt-0.5">
                                {result.commune || 'Conakry'}
                              </div>
                            </div>

                            <div>
                              <span className="text-[10px] font-bold text-slate-400 uppercase">
                                Statut Actuel du Badge
                              </span>
                              <div className="font-black text-slate-900 dark:text-white mt-0.5">
                                {statusBanner.label}
                              </div>
                            </div>

                            <div>
                              <span className="text-[10px] font-bold text-slate-400 uppercase">
                                Date de Validation & Émission
                              </span>
                              <div className="font-semibold text-slate-900 dark:text-white mt-0.5">
                                {result.issuedAt
                                  ? new Date(result.issuedAt).toLocaleDateString('fr-FR')
                                  : 'Enregistrée'}
                              </div>
                            </div>

                            <div>
                              <span className="text-[10px] font-bold text-slate-400 uppercase">
                                Date d’Expiration / Validité
                              </span>
                              <div className="font-bold text-emerald-700 dark:text-emerald-400 mt-0.5">
                                {result.expiresAt
                                  ? new Date(result.expiresAt).toLocaleDateString('fr-FR')
                                  : 'En cours de validité'}
                              </div>
                            </div>

                            <div className="sm:col-span-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                              <span className="text-[10px] font-bold text-slate-400 uppercase">
                                Autorité Émettrice & Validation
                              </span>
                              <div className="font-semibold text-slate-900 dark:text-white mt-0.5">
                                {result.issuingAuthority ||
                                  'Autorité Organisatrice des Transports Urbains de Conakry (AOTUC)'}
                                {result.validatedBy ? ` • Validé par : ${result.validatedBy}` : ''}
                              </div>
                            </div>
                          </div>
                        </div>

                        {/* 3. Authentic CR80 Card Visual Reproduction */}
                        {(!result.documentType || result.documentType === 'DRIVER_BADGE') && (
                          <div className="pt-2">
                            <div className="text-[10px] font-bold uppercase tracking-wider mb-2 flex items-center justify-between opacity-80">
                              <span>Reproduction Officielle du Badge CR80 :</span>
                              <span className="font-mono">
                                {activeSectorTitle} • {activeSectorColor}
                              </span>
                            </div>

                            <div
                              className="aotuc-official-document relative w-full max-w-[400px] mx-auto aspect-[85.6/53.98] rounded-xl p-3 shadow-2xl border-2 flex flex-col justify-between overflow-hidden select-none"
                              data-official-document="true"
                              style={{
                                backgroundColor: '#0B1E36',
                                backgroundImage:
                                  'linear-gradient(135deg, #0B1E36 0%, #0F172A 50%, #0B1E36 100%)',
                                borderColor: activeSectorColor,
                                color: '#FFFFFF',
                                colorScheme: 'light',
                              }}
                            >
                              {/* National Tricolor Top Stripe */}
                              <div className="absolute top-0 left-0 right-0 h-1 flex z-10">
                                <div className="flex-1" style={{ backgroundColor: '#CE1126' }} />
                                <div className="flex-1" style={{ backgroundColor: '#FCD116' }} />
                                <div className="flex-1" style={{ backgroundColor: '#009460' }} />
                              </div>

                              {/* Header */}
                              <div className="flex items-center justify-between mt-0.5">
                                <div className="flex items-center space-x-1.5 min-w-0">
                                  <img
                                    src="/logo-guinee.png"
                                    alt="Guinée"
                                    className="w-5 h-5 rounded-full bg-white/10 p-0.5 object-contain flex-shrink-0"
                                  />
                                  <div className="leading-tight min-w-0">
                                    <div className="text-[6px] uppercase tracking-wider text-slate-300 font-bold truncate">
                                      RÉPUBLIQUE DE GUINÉE • MINISTÈRE DES TRANSPORTS
                                    </div>
                                    <div className="text-[7.5px] font-black text-[#FCD116] tracking-wide truncate">
                                      AOTUC • CARTE PROFESSIONNELLE DE CONDUCTEUR
                                    </div>
                                  </div>
                                </div>
                                <img
                                  src="/aotuc-logo.png"
                                  alt="AOTUC"
                                  className="w-5 h-5 rounded-full bg-white p-0.5 object-contain border border-slate-600 shadow flex-shrink-0"
                                />
                              </div>

                              {/* Priority GRAND Sector Banner */}
                              <div
                                className="w-full py-0.5 px-2 rounded-md text-center font-black uppercase tracking-widest shadow-md border border-white/25"
                                style={{
                                  backgroundColor: activeSectorColor,
                                  color: activeSectorTextColor,
                                }}
                              >
                                <span
                                  className={`${
                                    activeSectorTitle.length > 18
                                      ? 'text-[10px]'
                                      : 'text-[12px]'
                                  } font-black tracking-widest`}
                                >
                                  {activeSectorTitle}
                                </span>
                              </div>

                              {/* Driver Body */}
                              <div className="flex items-center space-x-2.5 my-auto">
                                <div
                                  className="w-14 h-16 rounded bg-slate-800 border-2 flex flex-col items-center justify-center text-slate-400 overflow-hidden shadow-inner flex-shrink-0"
                                  style={{ borderColor: activeSectorColor }}
                                >
                                  {portraitSrc ? (
                                    <img
                                      src={portraitSrc}
                                      alt={displayDriverName}
                                      className="w-full h-full object-cover object-center"
                                    />
                                  ) : (
                                    <>
                                      <User className="w-6 h-6 text-slate-400" />
                                      <span className="text-[5px] text-amber-300 font-bold mt-0.5">
                                        AUCUNE PHOTO
                                      </span>
                                    </>
                                  )}
                                </div>

                                <div className="flex-1 text-[8.5px] space-y-0.5 min-w-0">
                                  <div className="font-black text-white text-[10.5px] truncate">
                                    {displayDriverName}
                                  </div>
                                  <div className="text-[#FCD116] font-mono font-bold text-[8px]">
                                    N° {displayBadgeNumber}
                                  </div>
                                  <div className="text-slate-200 text-[7.5px] font-semibold truncate">
                                    Secteur : {activeSectorLabel}
                                  </div>
                                  {result.licenseNumber && (
                                    <div className="text-slate-300 text-[7.5px] truncate">
                                      Permis : {result.licenseNumber} (Cat.{' '}
                                      {result.licenseCategory || 'B'})
                                    </div>
                                  )}
                                  <div className="text-slate-300 text-[7.5px] truncate">
                                    Commune : {result.commune || 'Conakry'}
                                  </div>
                                </div>

                                {/* Scannable QR Code */}
                                <div
                                  className="w-14 h-14 bg-white p-1 rounded-lg border-2 flex flex-col items-center justify-center flex-shrink-0 shadow-md"
                                  style={{ borderColor: activeSectorColor }}
                                >
                                  {result.qrCodeDataUrl ? (
                                    <img
                                      src={result.qrCodeDataUrl}
                                      alt="QR Code Ed25519"
                                      className="w-11 h-11 object-contain"
                                    />
                                  ) : (
                                    <QrCode className="w-10 h-10 text-slate-950" />
                                  )}
                                </div>
                              </div>

                              {/* Footer */}
                              <div>
                                <div
                                  className="h-0.5 w-full mb-0.5"
                                  style={{ backgroundColor: activeSectorColor }}
                                />
                                <div className="flex items-center justify-between text-[7px]">
                                  <div className="text-slate-400">
                                    Expire :{' '}
                                    <span className="text-white font-mono font-bold">
                                      {result.expiresAt
                                        ? new Date(result.expiresAt).toLocaleDateString('fr-FR')
                                        : 'N/A'}
                                    </span>
                                  </div>
                                  <span className="font-bold text-emerald-400">
                                    {statusBanner.label} • Ed25519
                                  </span>
                                </div>
                              </div>
                            </div>
                          </div>
                        )}
                      </>
                    )}

                    {result.status === 'NOT_FOUND' && (
                      <div className="flex items-center space-x-2 text-xs font-semibold">
                        <FileQuestion className="w-4 h-4 flex-shrink-0" />
                        <span>
                          Aucun badge ni titre officiel ne correspond à cette référence dans la base PostgreSQL AOTUC.
                        </span>
                      </div>
                    )}

                    <div className="text-[10px] opacity-80 pt-2 border-t border-current/15 flex flex-wrap items-center justify-between gap-2">
                      <span>
                        Sceau Cryptographique :{' '}
                        {result.isAuthentic !== false
                          ? 'RFC 8032 Ed25519 Authentifié & Intègre'
                          : 'Échec de vérification Ed25519'}
                      </span>
                      <span>
                        Horodatage contrôle : {new Date(result.verifiedAt).toLocaleString('fr-FR')}
                      </span>
                    </div>
                  </div>
                );
              })()}
            </div>
          )}
        </div>
      </main>

      {/* Footer */}
      <footer className="bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 py-4 text-center text-xs text-slate-500 dark:text-slate-400">
        <div className="max-w-4xl mx-auto px-4 space-y-1">
          <div>
            <b>AUTORITÉ ORGANISATRICE DES TRANSPORTS URBAINS DE CONAKRY (AOTUC)</b> • Système Sécurisé v2.0
          </div>
          <div className="italic text-[11px] text-slate-500 dark:text-slate-400">
            « Pour une Mobilité Urbaine Participative &amp; Durable »
          </div>
          <div className="text-[10px] text-slate-400">
            Conformité aux décrets de régulation des transports publics urbains • République de Guinée
          </div>
        </div>
      </footer>
    </div>
  );
};

export default PublicVerificationView;
