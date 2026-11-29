import React from 'react';
import { QrCode, User, CheckCircle2, Clock, XCircle } from 'lucide-react';
import { resolveSectorConfig } from '../../utils/sectorColors';

export interface ChauffeurBadgeCardProps {
  badgeNumber: string;
  registrationNumber?: string;
  driverName: string;
  firstName?: string;
  lastName?: string;
  dateOfBirth?: string;
  licenseNumber: string;
  categories: string;
  commune: string;
  issueDate?: string;
  expiryDate: string;
  sectorCode?: string | null;
  sectorLabel?: string | null;
  sectorBadgeTitle?: string | null;
  sectorColorHex?: string | null;
  sectorTextColorHex?: string | null;
  activitySector?: string | null;
  photoUrl?: string | null;
  qrCodeDataUrl?: string | null;
  hasIssuedBadge?: boolean;
  badgeWorkflowStatus?: string;
  status?: string;
  isPaymentConfirmed?: boolean;
  isPrintMode?: boolean;
  side?: 'recto' | 'verso';
  className?: string;
}

/**
 * Official AOTUC CR80 Chauffeur Identification & Authorization Card (85.60mm × 53.98mm)
 * Shared across:
 * 1. On-screen preview in BadgeLicenceCenter.tsx ("Aperçu & Validation Badge CR80")
 * 2. Physical CR80 print modal & print sheet in PrintCredentialModal.tsx
 * 3. Public QR verification portal in PublicVerificationView.tsx
 */
export const ChauffeurBadgeCard: React.FC<ChauffeurBadgeCardProps> = ({
  badgeNumber,
  registrationNumber,
  driverName,
  firstName,
  lastName,
  dateOfBirth,
  licenseNumber,
  categories,
  commune,
  expiryDate,
  sectorCode,
  sectorLabel,
  sectorBadgeTitle,
  sectorColorHex,
  sectorTextColorHex,
  activitySector,
  photoUrl,
  qrCodeDataUrl,
  hasIssuedBadge = false,
  badgeWorkflowStatus,
  status,
  isPaymentConfirmed = true,
  isPrintMode = false,
  side = 'recto',
  className = '',
}) => {
  const resolvedSector = resolveSectorConfig({
    sectorCode,
    activitySector: sectorLabel || activitySector,
    categories,
  });

  const activeColorHex = sectorColorHex || resolvedSector.colorHex;
  const activeTextColorHex = sectorTextColorHex || resolvedSector.textColorHex;
  const activeBadgeTitle = sectorBadgeTitle || resolvedSector.badgeTitle;
  const activeSectorLabel = sectorLabel || resolvedSector.label;

  const parsedParts = driverName ? driverName.trim().split(/\s+/) : ['Conducteur', ''];
  const displayFirstName = firstName || parsedParts[0] || '';
  const displayLastName = (lastName || parsedParts.slice(1).join(' ') || '').toUpperCase();
  const fullDisplayName = `${displayFirstName} ${displayLastName}`.trim() || driverName;
  const displayBadgeNum = badgeNumber || registrationNumber || 'EN-ATTENTE';
  const displayDob =
    dateOfBirth && dateOfBirth !== 'Non renseignée' ? dateOfBirth : null;

  const isValidated =
    badgeWorkflowStatus === 'VALIDE' ||
    status === 'ACTIF' ||
    status === 'VALID' ||
    (hasIssuedBadge && status !== 'REVOQUE' && status !== 'SUSPENDU');
  const isRejectedOrRevoked =
    badgeWorkflowStatus === 'REJETE' ||
    status === 'REVOQUE' ||
    status === 'REVOKED' ||
    status === 'SUSPENDU' ||
    status === 'SUSPENDED';

  const formattedExpiry = (() => {
    if (!expiryDate) return '—';
    if (/^\d{4}-\d{2}-\d{2}/.test(expiryDate)) {
      const d = new Date(expiryDate);
      if (!Number.isNaN(d.getTime())) {
        return d.toLocaleDateString('fr-FR');
      }
    }
    return expiryDate;
  })();

  if (side === 'verso') {
    return (
      <div
        className={`aotuc-cr80-card relative select-none rounded-xl overflow-hidden shadow-xl flex flex-col justify-between ${
          isPrintMode ? 'aotuc-print-exact-size' : 'w-full aspect-[85.6/53.98]'
        } ${className}`}
        data-official-document="true"
        style={{
          backgroundColor: '#F8FAFC',
          color: '#0F172A',
          border: `1.5px solid ${activeColorHex}`,
          colorScheme: 'light',
          WebkitPrintColorAdjust: 'exact',
          printColorAdjust: 'exact',
        }}
      >
        {/* 1. Guinea National Tricolor Top Bar */}
        <div style={{ height: '3.5px', display: 'flex', width: '100%', flexShrink: 0 }}>
          <div style={{ flex: 1, backgroundColor: '#CE1126' }} />
          <div style={{ flex: 1, backgroundColor: '#FCD116' }} />
          <div style={{ flex: 1, backgroundColor: '#009460' }} />
        </div>

        {/* 2. Institutional Header with Side-by-Side Official Logos */}
        <div
          style={{
            backgroundColor: '#0B1E36',
            color: '#FFFFFF',
            padding: '5px 10px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
            <div
              style={{
                width: '24px',
                height: '24px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <img
                src="/logo-guinee.png"
                alt="République de Guinée"
                style={{
                  width: '24px',
                  height: '24px',
                  maxWidth: '24px',
                  maxHeight: '24px',
                  objectFit: 'contain',
                  display: 'block',
                }}
              />
            </div>
            <div
              style={{
                width: '1px',
                height: '18px',
                backgroundColor: 'rgba(255,255,255,0.25)',
                flexShrink: 0,
              }}
            />
            <div
              style={{
                width: '20px',
                height: '20px',
                borderRadius: '9999px',
                backgroundColor: '#FFFFFF',
                padding: '1.5px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <img
                src="/aotuc-logo.png"
                alt="AOTUC"
                style={{
                  width: '17px',
                  height: '17px',
                  maxWidth: '17px',
                  maxHeight: '17px',
                  objectFit: 'contain',
                  display: 'block',
                }}
              />
            </div>
          </div>

          <div style={{ flex: 1, minWidth: 0, textAlign: 'right', lineHeight: 1.15 }}>
            <div
              style={{
                fontSize: '6.5px',
                fontWeight: 800,
                color: '#FCD116',
                letterSpacing: '0.05em',
                textTransform: 'uppercase',
              }}
            >
              CONDITIONS RÉGLEMENTAIRES D’EXERCICE
            </div>
            <div
              style={{
                fontSize: '5.8px',
                fontWeight: 600,
                color: '#CBD5E1',
                textTransform: 'uppercase',
              }}
            >
              RÉPUBLIQUE DE GUINÉE • MINISTÈRE DES TRANSPORTS • AOTUC
            </div>
          </div>
        </div>

        {/* 3. Full-Width Sector Authorization Bar */}
        <div
          style={{
            backgroundColor: activeColorHex,
            color: activeTextColorHex,
            padding: '2.5px 10px',
            textAlign: 'center',
            fontSize: '8px',
            fontWeight: 900,
            letterSpacing: '0.08em',
            textTransform: 'uppercase',
            flexShrink: 0,
          }}
        >
          SECTEUR AUTORISÉ : {activeBadgeTitle}
        </div>

        {/* 4. Regulatory Notices & Authority Seal */}
        <div
          style={{
            padding: '6px 10px',
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            backgroundColor: '#F8FAFC',
            color: '#1E293B',
            fontSize: '6.8px',
            lineHeight: 1.3,
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: '2.5px' }}>
            <div>
              <b>1.</b> Cette carte professionnelle est strictement personnelle, incessible et
              demeure la propriété de l’AOTUC.
            </div>
            <div>
              <b>2.</b> Le conducteur doit la présenter à toute réquisition des agents de contrôle
              AOTUC et de la Police Routière.
            </div>
            <div>
              <b>3.</b> Le scan du QR code Ed25519 permet de contrôler en temps réel l’identité, le
              secteur autorisé et la validité du titre.
            </div>
          </div>

          <div
            style={{
              marginTop: '4px',
              padding: '4px 8px',
              borderRadius: '6px',
              backgroundColor: '#FFFFFF',
              border: '1px solid #CBD5E1',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <div>
              <div style={{ fontSize: '6px', color: '#64748B', fontWeight: 700 }}>
                TITULAIRE & RÉFÉRENCE
              </div>
              <div style={{ fontSize: '7px', color: '#0B1E36', fontWeight: 800 }}>
                {fullDisplayName} • <span style={{ fontFamily: 'monospace' }}>{displayBadgeNum}</span>
              </div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div style={{ fontSize: '6.5px', color: '#0B1E36', fontWeight: 800 }}>
                Direction Générale de l’AOTUC
              </div>
              <div style={{ fontSize: '5.5px', color: '#64748B', fontStyle: 'italic' }}>
                Signature Électronique Ed25519 Certifiée
              </div>
            </div>
          </div>
        </div>

        {/* 5. Footer */}
        <div>
          <div style={{ height: '2px', width: '100%', backgroundColor: activeColorHex }} />
          <div
            style={{
              backgroundColor: '#0B1E36',
              color: '#CBD5E1',
              padding: '3px 10px',
              fontSize: '6px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <span>Urgence / Contrôle Routier : 117 • Conakry</span>
            <span style={{ color: '#FCD116', fontWeight: 700 }}>
              Vérification QR : aotuc.gov.gn/verify
            </span>
          </div>
        </div>
      </div>
    );
  }

  // ===========================================================================
  // RECTO (FRONT) — Official Government Chauffeur Authorization Badge
  // ===========================================================================
  return (
    <div
      className={`aotuc-cr80-card relative select-none rounded-xl overflow-hidden shadow-xl flex flex-col justify-between ${
        isPrintMode ? 'aotuc-print-exact-size' : 'w-full aspect-[85.6/53.98]'
      } ${className}`}
      data-official-document="true"
      style={{
        backgroundColor: '#F8FAFC',
        color: '#0F172A',
        border: `1.5px solid ${activeColorHex}`,
        colorScheme: 'light',
        WebkitPrintColorAdjust: 'exact',
        printColorAdjust: 'exact',
      }}
    >
      {/* 1. Guinea National Tricolor Top Bar */}
      <div style={{ height: '3.5px', display: 'flex', width: '100%', flexShrink: 0 }}>
        <div style={{ flex: 1, backgroundColor: '#CE1126' }} />
        <div style={{ flex: 1, backgroundColor: '#FCD116' }} />
        <div style={{ flex: 1, backgroundColor: '#009460' }} />
      </div>

      {/* 2. Official Government Header with Side-by-Side Logos (Guinea Coat of Arms slightly larger than AOTUC Logo) */}
      <div
        style={{
          backgroundColor: '#0B1E36',
          color: '#FFFFFF',
          padding: '5px 10px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
          flexShrink: 0,
        }}
      >
        {/* Side-by-Side Logos Container */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '7px', flexShrink: 0 }}>
          {/* Primary Logo: République de Guinée (30px x 30px, uncropped, object-fit: contain) */}
          <div
            style={{
              width: '30px',
              height: '30px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            <img
              src="/logo-guinee.png"
              alt="Armoiries de la République de Guinée — Ministère des Transports"
              style={{
                width: '30px',
                height: '30px',
                maxWidth: '30px',
                maxHeight: '30px',
                objectFit: 'contain',
                display: 'block',
              }}
            />
          </div>

          {/* Subtle Institutional Divider */}
          <div
            style={{
              width: '1px',
              height: '22px',
              backgroundColor: 'rgba(255, 255, 255, 0.25)',
              flexShrink: 0,
            }}
          />

          {/* Secondary Logo: AOTUC (24px x 24px inside 26px clean white disc, uncropped, object-fit: contain) */}
          <div
            style={{
              width: '26px',
              height: '26px',
              borderRadius: '9999px',
              backgroundColor: '#FFFFFF',
              padding: '2px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
              boxShadow: '0 1px 2px rgba(0,0,0,0.25)',
            }}
          >
            <img
              src="/aotuc-logo.png"
              alt="AOTUC — Transport Urbain de Conakry"
              style={{
                width: '22px',
                height: '22px',
                maxWidth: '22px',
                maxHeight: '22px',
                objectFit: 'contain',
                display: 'block',
              }}
            />
          </div>
        </div>

        {/* Full Institutional Text Identifying République de Guinée, Ministère des Transports, and AOTUC */}
        <div style={{ flex: 1, minWidth: 0, lineHeight: 1.15 }}>
          <div
            style={{
              fontSize: '7px',
              fontWeight: 800,
              color: '#FFFFFF',
              letterSpacing: '0.04em',
              textTransform: 'uppercase',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            RÉPUBLIQUE DE GUINÉE • MINISTÈRE DES TRANSPORTS
          </div>
          <div
            style={{
              fontSize: '5.8px',
              fontWeight: 600,
              color: '#CBD5E1',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            Autorité Organisatrice des Transports Urbains de Conakry (AOTUC)
          </div>
          <div
            style={{
              fontSize: '7.5px',
              fontWeight: 900,
              color: '#FCD116',
              letterSpacing: '0.04em',
              textTransform: 'uppercase',
              marginTop: '1px',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            CARTE PROFESSIONNELLE DE CONDUCTEUR
          </div>
        </div>
      </div>

      {/* 3. Full-Width Prominent Transport Sector Banner */}
      <div
        style={{
          backgroundColor: activeColorHex,
          color: activeTextColorHex,
          width: '100%',
          padding: '3.5px 10px',
          textAlign: 'center',
          borderTop: '1px solid rgba(255,255,255,0.25)',
          borderBottom: '1px solid rgba(15,23,42,0.12)',
          flexShrink: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <span
          style={{
            fontSize: activeBadgeTitle.length > 18 ? '10px' : '11.5px',
            fontWeight: 900,
            letterSpacing: '0.1em',
            textTransform: 'uppercase',
            lineHeight: 1.1,
          }}
        >
          {activeBadgeTitle}
        </span>
      </div>

      {/* 4. Balanced 3-Column Identity Body (Portrait Left, Identity Center, QR & Status Right) */}
      <div
        style={{
          flex: 1,
          padding: '6px 10px',
          backgroundColor: '#F8FAFC',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '10px',
          minHeight: 0,
        }}
      >
        {/* Left: Driver Portrait Photo (Preserves aspect ratio, never stretched) */}
        <div
          style={{
            width: '62px',
            height: '76px',
            borderRadius: '6px',
            backgroundColor: '#E2E8F0',
            border: `2px solid ${activeColorHex}`,
            overflow: 'hidden',
            flexShrink: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            boxShadow: 'inset 0 1px 2px rgba(15,23,42,0.1)',
          }}
        >
          {photoUrl ? (
            <img
              src={photoUrl}
              alt={fullDisplayName}
              style={{
                width: '100%',
                height: '100%',
                objectFit: 'cover',
                objectPosition: 'center',
                display: 'block',
              }}
            />
          ) : (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '4px',
                textAlign: 'center',
              }}
            >
              <User style={{ width: '22px', height: '22px', color: '#64748B' }} />
              <span
                style={{
                  fontSize: '5px',
                  fontWeight: 800,
                  color: '#475569',
                  lineHeight: 1.15,
                  marginTop: '3px',
                }}
              >
                AUCUNE PHOTO
              </span>
            </div>
          )}
        </div>

        {/* Center: Driver Identity & Official Registration Details */}
        <div
          style={{
            flex: 1,
            minWidth: 0,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
            gap: '2.5px',
          }}
        >
          {/* Full Driver Name */}
          <div>
            <div
              style={{
                fontSize: '5.5px',
                fontWeight: 700,
                color: '#64748B',
                textTransform: 'uppercase',
                letterSpacing: '0.04em',
              }}
            >
              NOM & PRÉNOM DU CHAUFFEUR
            </div>
            <div
              style={{
                fontSize: '10.5px',
                fontWeight: 900,
                color: '#0B1E36',
                lineHeight: 1.15,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              {displayFirstName}{' '}
              <span style={{ color: '#0F172A' }}>{displayLastName}</span>
            </div>
          </div>

          {/* Official Badge Number */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <span
              style={{
                fontSize: '6px',
                fontWeight: 700,
                color: '#64748B',
                textTransform: 'uppercase',
              }}
            >
              N° BADGE :
            </span>
            <span
              style={{
                fontSize: '8.5px',
                fontWeight: 900,
                fontFamily: 'monospace',
                color: '#0B1E36',
                backgroundColor: '#E2E8F0',
                padding: '0.5px 5px',
                borderRadius: '3px',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              {displayBadgeNum}
            </span>
          </div>

          {/* Driver's Licence Number & Category */}
          <div
            style={{
              fontSize: '7.5px',
              color: '#1E293B',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            <span style={{ color: '#64748B', fontWeight: 700 }}>Permis : </span>
            <span style={{ fontFamily: 'monospace', fontWeight: 800, color: '#0F172A' }}>
              {licenseNumber}
            </span>{' '}
            <span style={{ fontWeight: 700, color: '#334155' }}>(Cat. {categories})</span>
          </div>

          {/* Commune & Date of Birth */}
          <div
            style={{
              fontSize: '7.5px',
              color: '#1E293B',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            <span style={{ color: '#64748B', fontWeight: 700 }}>Commune : </span>
            <span style={{ fontWeight: 800, color: '#0F172A' }}>{commune}</span>
            {displayDob && (
              <span style={{ color: '#475569', fontSize: '7px' }}> • Né(e) : {displayDob}</span>
            )}
          </div>

          {/* Transport Sector Label */}
          <div
            style={{
              fontSize: '7px',
              color: '#334155',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            <span style={{ color: '#64748B', fontWeight: 700 }}>Catégorie : </span>
            <span style={{ fontWeight: 800, color: '#0B1E36' }}>{activeSectorLabel}</span>
          </div>
        </div>

        {/* Right: Scannable QR Code & Subtle Validation Status Pill */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '3px',
            flexShrink: 0,
          }}
        >
          <div
            style={{
              width: '62px',
              height: '62px',
              backgroundColor: '#FFFFFF',
              borderRadius: '6px',
              border: '1.5px solid #CBD5E1',
              padding: '3px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: '0 1px 2px rgba(15,23,42,0.08)',
            }}
          >
            {qrCodeDataUrl ? (
              <img
                src={qrCodeDataUrl}
                alt="QR Code de vérification Ed25519"
                style={{
                  width: '54px',
                  height: '54px',
                  maxWidth: '54px',
                  maxHeight: '54px',
                  objectFit: 'contain',
                  display: 'block',
                }}
              />
            ) : (
              <QrCode style={{ width: '44px', height: '44px', color: '#0F172A' }} />
            )}
          </div>

          {/* Validation Status Pill */}
          {isValidated && isPaymentConfirmed !== false ? (
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '2px',
                padding: '1px 5px',
                borderRadius: '9999px',
                backgroundColor: '#DCFCE7',
                border: '1px solid #86EFAC',
                color: '#166534',
                fontSize: '5.5px',
                fontWeight: 800,
                textTransform: 'uppercase',
              }}
            >
              <CheckCircle2 style={{ width: '7px', height: '7px', color: '#16A34A' }} />
              <span>BADGE VALIDÉ</span>
            </div>
          ) : isRejectedOrRevoked ? (
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '2px',
                padding: '1px 5px',
                borderRadius: '9999px',
                backgroundColor: '#FFE4E6',
                border: '1px solid #FDA4AF',
                color: '#9F1239',
                fontSize: '5.5px',
                fontWeight: 800,
                textTransform: 'uppercase',
              }}
            >
              <XCircle style={{ width: '7px', height: '7px', color: '#E11D48' }} />
              <span>{status === 'SUSPENDU' || status === 'SUSPENDED' ? 'SUSPENDU' : 'RÉVOQUÉ'}</span>
            </div>
          ) : (
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '2px',
                padding: '1px 5px',
                borderRadius: '9999px',
                backgroundColor: '#FEF3C7',
                border: '1px solid #FDE68A',
                color: '#92400E',
                fontSize: '5.5px',
                fontWeight: 800,
                textTransform: 'uppercase',
              }}
            >
              <Clock style={{ width: '7px', height: '7px', color: '#D97706' }} />
              <span>APERÇU</span>
            </div>
          )}
        </div>
      </div>

      {/* 5. Official Security Footer Bar */}
      <div style={{ flexShrink: 0 }}>
        <div style={{ height: '2.5px', width: '100%', backgroundColor: activeColorHex }} />
        <div
          style={{
            backgroundColor: '#0B1E36',
            color: '#FFFFFF',
            padding: '3px 10px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: '6.5px',
          }}
        >
          <div style={{ color: '#CBD5E1', fontWeight: 600 }}>
            Validité / Expire le :{' '}
            <span style={{ color: '#FFFFFF', fontFamily: 'monospace', fontWeight: 800 }}>
              {formattedExpiry}
            </span>
          </div>
          <div style={{ color: '#FCD116', fontWeight: 700, letterSpacing: '0.03em' }}>
            CERTIFIÉ RFC 8032 Ed25519 • AOTUC CONAKRY
          </div>
        </div>
      </div>
    </div>
  );
};

export default ChauffeurBadgeCard;
