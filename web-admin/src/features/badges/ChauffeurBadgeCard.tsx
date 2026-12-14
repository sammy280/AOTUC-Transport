import React, { useState } from 'react';
import { QrCode, User, CheckCircle2, Clock, XCircle } from 'lucide-react';
import { resolveSectorConfig } from '../../utils/sectorColors';
import { BadgePhotoFraming, computeCssSquarePortraitStyle } from '../../utils/badgeFraming';
import {
  CONAKRY_PENINSULA_COASTLINE,
  CONAKRY_ISLANDS_COASTLINES,
  CONAKRY_TRUNK_ROADS,
  CONAKRY_PRIMARY_ROADS,
  CONAKRY_SECONDARY_ROADS,
  CONAKRY_TERTIARY_ROADS,
  CONAKRY_URBAN_STREETS,
  CONAKRY_BADGE_TRANSPORT_LINES,
  CONAKRY_MAP_ATTRIBUTION,
  buildSvgPolylinePoints,
} from '../../utils/conakryMapData';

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
  unionName?: string | null;
  atrNumber?: string | null;
  aotucLicenseNumber?: string | null;
  issueDate?: string;
  expiryDate: string;
  sectorCode?: string | null;
  sectorLabel?: string | null;
  sectorBadgeTitle?: string | null;
  sectorColorHex?: string | null;
  sectorTextColorHex?: string | null;
  sectorGeomDarkHex?: string | null;
  sectorGeomMidHex?: string | null;
  sectorGeomLightHex?: string | null;
  activitySector?: string | null;
  photoUrl?: string | null;
  photoFraming?: Partial<BadgePhotoFraming> | null;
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
 * Computes dark/mid/light geometric facet shades matching any category color.
 */
function resolveGeometricShades(
  resolvedSector: ReturnType<typeof resolveSectorConfig>,
  overrides?: { dark?: string | null; mid?: string | null; light?: string | null }
) {
  return {
    darkHex: overrides?.dark || resolvedSector.geomDarkHex || resolvedSector.colorHex,
    midHex: overrides?.mid || resolvedSector.geomMidHex || resolvedSector.colorHex,
    lightHex: overrides?.light || resolvedSector.geomLightHex || resolvedSector.colorHex,
  };
}

/**
 * Official AOTUC CR80 Chauffeur Identification & Authorization Card (85.60mm × 53.98mm)
 * Faithfully reproduces the reference badge composition:
 * - Crisp white (#FFFFFF) card outer margin framing an inset multi-facet geometric banner in category colors
 * - Top header inside banner: Left = République de Guinée | Right = AOTUC-TRANSPORT (no vertical divider)
 * - Prominent uppercase chauffeur category directly visible inside the top geometric banner
 * - White-framed square portrait photo overlapping the bottom-left edge of the colored banner
 * - Upper-right identity block: Driver Name, VERY LARGE BOLD HIGH-CONTRAST COMMUNE, and Groupe Syndicat
 * - Bottom-left 2-column metadata grid: N° Badge, N° ATR, Licence AOTUC, Permis & Cat., Expire le, Statut
 * - Bottom-right Direction Générale Visa + Scannable Ed25519 QR Code (replacing barcode)
 */
export const ChauffeurBadgeCard: React.FC<ChauffeurBadgeCardProps> = ({
  badgeNumber,
  registrationNumber,
  driverName,
  firstName,
  lastName,
  licenseNumber,
  categories,
  commune,
  unionName,
  atrNumber,
  aotucLicenseNumber,
  expiryDate,
  sectorCode,
  sectorLabel,
  sectorBadgeTitle,
  sectorColorHex,
  sectorTextColorHex,
  sectorGeomDarkHex,
  sectorGeomMidHex,
  sectorGeomLightHex,
  activitySector,
  photoUrl,
  photoFraming,
  qrCodeDataUrl,
  hasIssuedBadge = false,
  badgeWorkflowStatus,
  status,
  isPaymentConfirmed = true,
  isPrintMode = false,
  side = 'recto',
  className = '',
}) => {
  const [portraitNaturalSize, setPortraitNaturalSize] = useState<{ w: number; h: number }>({
    w: 0,
    h: 0,
  });
  const resolvedSector = resolveSectorConfig({
    sectorCode,
    activitySector: sectorLabel || activitySector,
    categories,
  });

  const activeColorHex = sectorColorHex || resolvedSector.colorHex;
  const activeTextColorHex = sectorTextColorHex || resolvedSector.textColorHex;
  const activeBadgeTitle = sectorBadgeTitle || resolvedSector.badgeTitle;
  const { darkHex, midHex, lightHex } = resolveGeometricShades(resolvedSector, {
    dark: sectorGeomDarkHex,
    mid: sectorGeomMidHex,
    light: sectorGeomLightHex,
  });

  const isYellowCategory = resolvedSector.code === 'MOTO_TAXI';
  const leftHeaderPrimaryColor = isYellowCategory ? '#0B1E36' : '#FFFFFF';
  const leftHeaderSecondaryColor = isYellowCategory ? '#1E293B' : '#E2E8F0';
  const leftHeaderMottoColor = isYellowCategory ? '#0F172A' : '#FEF08A';
  const categoryTitleTextColor = isYellowCategory ? '#0B1E36' : activeTextColorHex || '#FFFFFF';

  const parsedParts = driverName ? driverName.trim().split(/\s+/) : ['Conducteur', ''];
  const displayFirstName = firstName || parsedParts[0] || '';
  const displayLastName = (lastName || parsedParts.slice(1).join(' ') || '').toUpperCase();
  const fullDisplayName = `${displayFirstName} ${displayLastName}`.trim() || driverName;
  const displayBadgeNum = badgeNumber || registrationNumber || 'EN-ATTENTE';
  const displayCommune = (commune || 'CONAKRY').trim().toUpperCase();
  const displayUnion =
    unionName && unionName.trim() && unionName.trim().toLowerCase() !== 'indépendant'
      ? unionName.trim()
      : 'Non affilié';
  const displayAtr = atrNumber && atrNumber.trim() ? atrNumber.trim().toUpperCase() : 'Non renseigné';
  const displayAotucLicence =
    aotucLicenseNumber && aotucLicenseNumber.trim()
      ? aotucLicenseNumber.trim().toUpperCase()
      : 'En attente';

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

  /**
   * Subtle, high-contrast-safe OpenStreetMap Geographic Map of Conakry Peninsula, Îles de Loos,
   * real street hierarchy & registered AOTUC transport lines ONLY (zero stop dots/circles/markers).
   */
  const renderConakryMapBackdrop = () => {
    const mapViewport = { x: 0, y: 0, width: 1000, height: 368 };
    const coastlinePoints = buildSvgPolylinePoints(CONAKRY_PENINSULA_COASTLINE, mapViewport);
    const roadLayers = [
      { key: 'res', lines: CONAKRY_URBAN_STREETS, color: '#CBD5E1', width: 0.55, opacity: 0.45 },
      { key: 'ter', lines: CONAKRY_TERTIARY_ROADS, color: '#CBD5E1', width: 0.85, opacity: 0.52 },
      { key: 'sec', lines: CONAKRY_SECONDARY_ROADS, color: '#94A3B8', width: 1.1, opacity: 0.38 },
      { key: 'pri', lines: CONAKRY_PRIMARY_ROADS, color: '#94A3B8', width: 1.45, opacity: 0.44 },
      { key: 'trk', lines: CONAKRY_TRUNK_ROADS, color: '#64748B', width: 1.75, opacity: 0.34 },
    ];

    return (
      <div
        aria-hidden="true"
        style={{
          position: 'absolute',
          inset: 0,
          zIndex: 0,
          overflow: 'hidden',
          pointerEvents: 'none',
          backgroundColor: 'rgba(239, 245, 252, 0.65)',
          WebkitPrintColorAdjust: 'exact',
          printColorAdjust: 'exact',
        }}
      >
        <svg
          viewBox="0 0 1000 368"
          preserveAspectRatio="xMidYMid meet"
          style={{
            width: '100%',
            height: '100%',
            display: 'block',
            WebkitPrintColorAdjust: 'exact',
            printColorAdjust: 'exact',
          }}
        >
          {/* Coastal Atlantic Ocean subtle tint */}
          <rect x="0" y="0" width="1000" height="368" fill="#EFF5FC" fillOpacity="0.65" />

          {/* Conakry Peninsula & Mainland geographic landmass (OSM coastline) */}
          <polygon
            points={coastlinePoints}
            fill="#FFFFFF"
            fillOpacity="0.95"
            stroke="#94A3B8"
            strokeWidth="1.2"
            strokeOpacity="0.48"
            strokeLinejoin="round"
          />

          {/* Îles de Loos (Tamara, Roume, Kassa) & coastal islets (OSM) */}
          {CONAKRY_ISLANDS_COASTLINES.map((island, idx) => (
            <polygon
              key={`isl-${idx}`}
              points={buildSvgPolylinePoints(island, mapViewport)}
              fill="#FFFFFF"
              fillOpacity="0.95"
              stroke="#94A3B8"
              strokeWidth="1.1"
              strokeOpacity="0.48"
              strokeLinejoin="round"
            />
          ))}

          {/* Hierarchical OpenStreetMap street & road network */}
          {roadLayers.map((layer) =>
            layer.lines.map((coords, idx) => (
              <polyline
                key={`${layer.key}-${idx}`}
                points={buildSvgPolylinePoints(coords, mapViewport)}
                fill="none"
                stroke={layer.color}
                strokeWidth={layer.width}
                strokeOpacity={layer.opacity}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ))
          )}

          {/* Real Registered AOTUC Transport Lines L-01 to L-04 (ONLY lines — NO stops/circles/icons) */}
          {CONAKRY_BADGE_TRANSPORT_LINES.map((line) => (
            <polyline
              key={line.code}
              points={buildSvgPolylinePoints(line.coordinates, mapViewport)}
              fill="none"
              stroke={line.colorHex}
              strokeWidth="2.3"
              strokeOpacity="0.32"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ))}

          {/* Subtle OpenStreetMap Attribution placed cleanly clear of foreground elements */}
          <text
            x={side === 'recto' ? 712 : 990}
            y={side === 'recto' ? 362 : 326}
            textAnchor={side === 'recto' ? 'middle' : 'end'}
            fontSize="7"
            fontFamily="sans-serif"
            fill="#94A3B8"
            fillOpacity="0.28"
          >
            {CONAKRY_MAP_ATTRIBUTION}
          </text>
        </svg>
      </div>
    );
  };

  /**
   * Inset faceted geometric top banner shared across Front (Recto) & Back (Verso),
   * faithfully reproducing the layered diagonal polygons of the reference design.
   */
  const renderGeometricBannerBackdrop = () => (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        borderRadius: '4px',
        overflow: 'hidden',
        zIndex: 1,
      }}
    >
      <svg
        viewBox="0 0 1000 400"
        preserveAspectRatio="none"
        style={{ width: '100%', height: '100%', display: 'block' }}
      >
        <rect x="0" y="0" width="1000" height="400" fill={midHex} />
        <polygon points="0,0 300,0 190,400 0,400" fill={lightHex} />
        <polygon points="0,285 880,285 810,400 0,400" fill={activeColorHex} />
        <polygon points="340,0 1000,0 1000,400 810,400 495,180" fill={darkHex} />
        <polygon points="260,0 385,0 565,245 435,245" fill={activeColorHex} opacity="0.88" />
        {/* Subtle dark shading pill behind top-right AOTUC label on yellow banner so white text never fades */}
        {isYellowCategory && (
          <polygon points="480,0 1000,0 1000,400 780,400 560,150" fill="#785305" />
        )}
      </svg>
    </div>
  );

  /**
   * Paired Horizontal Dual-Identity Top Row inside the Geometric Banner
   * Left: République de Guinée | Right: AOTUC-TRANSPORT (Zero Vertical Divider)
   */
  const renderDualIdentityRow = () => (
    <div
      style={{
        position: 'relative',
        zIndex: 3,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '6px',
        padding: '4px 7px 2px 7px',
      }}
    >
      {/* LEFT GROUP — RÉPUBLIQUE DE GUINÉE */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '4.5px',
          minWidth: 0,
          flexShrink: 0,
        }}
      >
        <div
          style={{
            width: isPrintMode ? '27px' : 'clamp(24px, 6vw, 29px)',
            height: isPrintMode ? '27px' : 'clamp(24px, 6vw, 29px)',
            borderRadius: '9999px',
            backgroundColor: '#FFFFFF',
            border: '1.5px solid rgba(255,255,255,0.98)',
            padding: '1.5px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
            boxShadow: '0 2px 5px rgba(0,0,0,0.32)',
          }}
        >
          <img
            src="/logo-guinee.png?v=3"
            alt="République de Guinée"
            style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }}
          />
        </div>
        <div style={{ lineHeight: 1.08, textAlign: 'left' }}>
          <div
            style={{
              fontSize: isPrintMode ? '5.8px' : 'clamp(5.2px, 1.3vw, 6.2px)',
              fontWeight: 900,
              color: leftHeaderPrimaryColor,
              letterSpacing: '0.02em',
              textTransform: 'uppercase',
              whiteSpace: 'nowrap',
            }}
          >
            RÉPUBLIQUE DE GUINÉE
          </div>
          <div
            style={{
              fontSize: isPrintMode ? '4.6px' : 'clamp(4.2px, 1.05vw, 5px)',
              fontWeight: 800,
              color: leftHeaderSecondaryColor,
              textTransform: 'uppercase',
              whiteSpace: 'nowrap',
            }}
          >
            MINISTÈRE DES TRANSPORTS
          </div>
          <div
            style={{
              fontSize: isPrintMode ? '4px' : 'clamp(3.6px, 0.9vw, 4.3px)',
              fontWeight: 800,
              color: leftHeaderMottoColor,
              letterSpacing: '0.03em',
              textTransform: 'uppercase',
              whiteSpace: 'nowrap',
            }}
          >
            Travail — Justice — Solidarité
          </div>
        </div>
      </div>

      {/* RIGHT GROUP — AOTUC (Company Logo Slot in Reference) */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '4.5px',
          minWidth: 0,
          justifyContent: 'flex-end',
        }}
      >
        <div
          style={{
            width: isPrintMode ? '24.5px' : 'clamp(22px, 5.4vw, 26px)',
            height: isPrintMode ? '24.5px' : 'clamp(22px, 5.4vw, 26px)',
            borderRadius: '9999px',
            backgroundColor: '#FFFFFF',
            border: '1.5px solid rgba(255,255,255,0.98)',
            padding: '1.5px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
            boxShadow: '0 2px 5px rgba(0,0,0,0.34)',
          }}
        >
          <img
            src="/aotuc-logo.png?v=3"
            alt="AOTUC-TRANSPORT"
            style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }}
          />
        </div>
        <div style={{ lineHeight: 1.08, textAlign: 'right', minWidth: 0 }}>
          <div
            style={{
              fontSize: isPrintMode ? '5.8px' : 'clamp(5.2px, 1.3vw, 6.2px)',
              fontWeight: 900,
              color: '#FFFFFF',
              letterSpacing: '0.02em',
              whiteSpace: 'nowrap',
            }}
          >
            AOTUC-TRANSPORT
          </div>
          <div
            style={{
              fontSize: isPrintMode ? '4.1px' : 'clamp(3.7px, 0.92vw, 4.5px)',
              fontWeight: 600,
              color: '#E2E8F0',
              whiteSpace: 'nowrap',
            }}
          >
            Autorité Organisatrice des Transports
          </div>
          <div
            style={{
              fontSize: isPrintMode ? '4.1px' : 'clamp(3.7px, 0.92vw, 4.5px)',
              fontWeight: 600,
              color: '#E2E8F0',
              whiteSpace: 'nowrap',
            }}
          >
            Urbains de Conakry
          </div>
        </div>
      </div>
    </div>
  );

  // =========================================================================
  // VERSO (REVERSE SIDE) — Matching White Card + Faceted Geometric Header
  // =========================================================================
  if (side === 'verso') {
    return (
      <div
        className={`aotuc-cr80-card relative select-none rounded-xl overflow-hidden shadow-xl flex flex-col ${
          isPrintMode ? 'aotuc-print-exact-size' : 'w-full aspect-[85.6/53.98]'
        } ${className}`}
        data-official-document="true"
        style={{
          backgroundColor: '#FFFFFF',
          color: '#0F172A',
          border: '1px solid #CBD5E1',
          padding: isPrintMode ? '2.5mm' : '2.2% 2.6%',
          colorScheme: 'light',
          WebkitPrintColorAdjust: 'exact',
          printColorAdjust: 'exact',
        }}
      >
        <div
          style={{
            position: 'relative',
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
          }}
        >
          {/* Header Content inside Self-Contained Geometric Banner */}
          <div
            style={{
              position: 'relative',
              zIndex: 2,
              height: '33%',
              minHeight: '50px',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              flexShrink: 0,
            }}
          >
            {renderGeometricBannerBackdrop()}
            {renderDualIdentityRow()}
            <div
              style={{
                position: 'relative',
                zIndex: 3,
                padding: '1px 8px 3px 8px',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '1.5px',
              }}
            >
              <span
                style={{
                  fontSize: isPrintMode ? '5.8px' : 'clamp(5.2px, 1.3vw, 6.4px)',
                  fontWeight: 900,
                  color: isYellowCategory ? '#0B1E36' : '#FFFFFF',
                  letterSpacing: '0.07em',
                  textTransform: 'uppercase',
                  textShadow: isYellowCategory ? 'none' : '0 1px 2px rgba(0,0,0,0.35)',
                  whiteSpace: 'nowrap',
                }}
              >
                CARTE PROFESSIONNEL TRANSPORT URBAIN
              </span>
              <span
                style={{
                  fontSize: 'clamp(5.6px, 1.4vw, 7px)',
                  fontWeight: 900,
                  color: isYellowCategory ? '#0B1E36' : '#FFFFFF',
                  letterSpacing: '0.07em',
                  textTransform: 'uppercase',
                  backgroundColor: isYellowCategory ? 'rgba(254, 240, 138, 0.92)' : 'rgba(11, 30, 54, 0.35)',
                  padding: '1px 8px',
                  borderRadius: '3px',
                  whiteSpace: 'nowrap',
                }}
              >
                CONDITIONS D’EXERCICE • {activeBadgeTitle}
              </span>
            </div>
          </div>

          {/* Regulatory Text & Identity Summary on Crisp White Body + Conakry Map */}
          <div
            style={{
              position: 'relative',
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              padding: '5px 3px 2px 3px',
              fontSize: '6.6px',
              lineHeight: 1.28,
              color: '#1E293B',
              overflow: 'hidden',
              borderRadius: '0 0 4px 4px',
            }}
          >
            {renderConakryMapBackdrop()}
            <div style={{ position: 'relative', zIndex: 2, display: 'flex', flexDirection: 'column', gap: '2px' }}>
              <div>
                <b>1.</b> Carte professionnelle strictement personnelle, incessible et propriété de l’AOTUC.
              </div>
              <div>
                <b>2.</b> Présentation obligatoire à toute réquisition des contrôleurs AOTUC et de la Police Routière.
              </div>
              <div>
                <b>3.</b> Le scan du QR code Ed25519 certifie l’identité, la commune, le syndicat et la validité en temps réel.
              </div>
            </div>

            <div
              style={{
                position: 'relative',
                zIndex: 2,
                backgroundColor: 'rgba(248, 250, 252, 0.9)',
                border: '1px solid #E2E8F0',
                borderLeft: `3.5px solid ${activeColorHex}`,
                borderRadius: '5px',
                padding: '4px 7px',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '6px',
                  fontSize: '6.6px',
                  fontWeight: 800,
                  color: '#0F172A',
                }}
              >
                <span>TITULAIRE : {fullDisplayName}</span>
                <span style={{ fontFamily: 'monospace', color: darkHex }}>{displayBadgeNum}</span>
              </div>
              <div
                style={{
                  fontSize: '6.2px',
                  color: '#334155',
                  marginTop: '1px',
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: '6px',
                }}
              >
                <span>
                  <b>Commune :</b> {displayCommune}
                </span>
                <span>
                  <b>Syndicat :</b> {displayUnion}
                </span>
              </div>
              <div
                style={{
                  fontSize: '6px',
                  color: '#475569',
                  marginTop: '1px',
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: '6px',
                }}
              >
                <span>
                  <b>N° ATR :</b> {displayAtr}
                </span>
                <span>
                  <b>Licence AOTUC :</b> {displayAotucLicence}
                </span>
              </div>
            </div>

            {/* Bottom Strip */}
            <div
              style={{
                position: 'relative',
                zIndex: 2,
                borderTop: `2px solid ${activeColorHex}`,
                paddingTop: '3px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                fontSize: '5.8px',
                fontWeight: 700,
                color: '#475569',
              }}
            >
              <span>Urgence Contrôle : 117 • Conakry</span>
              <span style={{ color: darkHex, fontWeight: 800 }}>
                Certifié Ed25519 • aotuc.gov.gn/verify
              </span>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // RECTO (FRONT SIDE) — Faithful Reproduction of Reference Design
  // =========================================================================
  const bannerHeight = isPrintMode ? '22mm' : '40%';

  return (
    <div
      className={`aotuc-cr80-card relative select-none rounded-xl overflow-hidden shadow-xl flex flex-col ${
        isPrintMode ? 'aotuc-print-exact-size' : 'w-full aspect-[85.6/53.98]'
      } ${className}`}
      data-official-document="true"
      style={{
        backgroundColor: '#FFFFFF',
        color: '#0F172A',
        border: '1px solid #CBD5E1',
        padding: isPrintMode ? '2.2mm 2.5mm' : '2.2% 2.6%',
        colorScheme: 'light',
        WebkitPrintColorAdjust: 'exact',
        printColorAdjust: 'exact',
      }}
    >
      <div
        style={{
          position: 'relative',
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
        }}
      >
        {/* 1 & 2. Self-Contained Inset Layered Geometric Top Banner + Dual Logos + Category Title */}
        <div
          style={{
            position: 'relative',
            zIndex: 2,
            height: bannerHeight,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            flexShrink: 0,
          }}
        >
          {renderGeometricBannerBackdrop()}

          {renderDualIdentityRow()}

          {/* Middle Official Title inside Top Colored Geometric Banner */}
          <div
            style={{
              position: 'relative',
              zIndex: 3,
              paddingLeft: '22%',
              paddingRight: '7px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <span
              style={{
                fontSize: isPrintMode ? '6.6px' : 'clamp(6px, 1.55vw, 7.6px)',
                fontWeight: 900,
                letterSpacing: '0.07em',
                textTransform: 'uppercase',
                color: isYellowCategory ? '#0B1E36' : '#FFFFFF',
                textShadow: isYellowCategory ? 'none' : '0 1px 2px rgba(0,0,0,0.45)',
                whiteSpace: 'nowrap',
              }}
            >
              CARTE PROFESSIONNEL TRANSPORT URBAIN
            </span>
          </div>

          {/* Category Title Row inside Lower Banner (starts cleanly to the right of the overlapping portrait) */}
          <div
            style={{
              position: 'relative',
              zIndex: 3,
              paddingLeft: '27%',
              paddingRight: '7px',
              paddingBottom: '4px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'flex-end',
            }}
          >
            <div
              style={{
                display: 'inline-block',
                padding: isYellowCategory ? '1.5px 8px' : '1px 7px',
                borderRadius: '3px',
                backgroundColor: isYellowCategory
                  ? 'rgba(254, 240, 138, 0.94)'
                  : 'rgba(11, 30, 54, 0.28)',
                color: categoryTitleTextColor,
                fontSize:
                  activeBadgeTitle.length > 16
                    ? isPrintMode
                      ? '9.5px'
                      : 'clamp(9.5px, 2.3vw, 11.5px)'
                    : isPrintMode
                    ? '11px'
                    : 'clamp(11px, 2.7vw, 13.5px)',
                fontWeight: 900,
                letterSpacing: '0.07em',
                textTransform: 'uppercase',
                lineHeight: 1.1,
                textShadow: isYellowCategory ? 'none' : '0 1px 2px rgba(0,0,0,0.35)',
                whiteSpace: 'nowrap',
              }}
            >
              {activeBadgeTitle}
            </div>
          </div>
        </div>

        {/* 3. White Card Lower Body + Conakry Map Watermark + Overlapping Square Portrait */}
        <div
          style={{
            position: 'relative',
            zIndex: 4,
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            paddingTop: '3px',
          }}
        >
          {renderConakryMapBackdrop()}
          {/* Upper Identity Block: Overlapping Portrait on Left + Nom / LARGE COMMUNE / Union on Right */}
          <div
            style={{
              position: 'relative',
              zIndex: 2,
              display: 'flex',
              alignItems: 'flex-start',
              gap: '9px',
              paddingLeft: '6px',
              paddingRight: '2px',
            }}
          >
            {/* Square Portrait Box overlapping bottom edge of top geometric banner */}
            <div
              style={{
                position: 'relative',
                width: isPrintMode ? '17.5mm' : '20.5%',
                aspectRatio: '1 / 1',
                marginTop: isPrintMode ? '-7.5mm' : '-9.5%',
                borderRadius: '5px',
                border: '2.5px solid #FFFFFF',
                backgroundColor: '#E0F2FE',
                boxShadow: '0 3px 8px rgba(15, 23, 42, 0.24)',
                overflow: 'hidden',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              {photoUrl ? (
                <img
                  src={photoUrl}
                  alt={fullDisplayName}
                  onLoad={(e) =>
                    setPortraitNaturalSize({
                      w: e.currentTarget.naturalWidth,
                      h: e.currentTarget.naturalHeight,
                    })
                  }
                  style={computeCssSquarePortraitStyle({
                    naturalWidth: portraitNaturalSize.w,
                    naturalHeight: portraitNaturalSize.h,
                    framing: photoFraming,
                  })}
                />
              ) : (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: '#64748B',
                    padding: '4px',
                  }}
                >
                  <User style={{ width: '20px', height: '20px' }} />
                  <span style={{ fontSize: '5px', fontWeight: 800, marginTop: '2px' }}>
                    PORTRAIT
                  </span>
                </div>
              )}
            </div>

            {/* Upper-Right Driver Identity Block: Nom -> VERY LARGE COMMUNE -> Groupe Syndicat */}
            <div style={{ flex: 1, minWidth: 0, paddingTop: '1px' }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'baseline',
                  gap: '3.5px',
                  minWidth: 0,
                }}
              >
                <span
                  style={{
                    fontSize: '6px',
                    fontWeight: 800,
                    color: darkHex,
                    textTransform: 'uppercase',
                    letterSpacing: '0.06em',
                    flexShrink: 0,
                  }}
                >
                  NOM :
                </span>
                <span
                  style={{
                    fontSize: isPrintMode ? '11px' : 'clamp(10.5px, 2.65vw, 13.5px)',
                    fontWeight: 900,
                    color: '#0F172A',
                    lineHeight: 1.08,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {fullDisplayName}
                </span>
              </div>

              {/* COMMUNE in VERY LARGE, BOLD, HIGH-CONTRAST Typography */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'baseline',
                  gap: '4px',
                  marginTop: '2px',
                  minWidth: 0,
                }}
              >
                <span
                  style={{
                    fontSize: '6px',
                    fontWeight: 800,
                    color: darkHex,
                    textTransform: 'uppercase',
                    letterSpacing: '0.06em',
                    flexShrink: 0,
                  }}
                >
                  COMMUNE :
                </span>
                <span
                  style={{
                    fontSize: isPrintMode ? '12.5px' : 'clamp(12px, 3vw, 15.5px)',
                    fontWeight: 900,
                    color: '#0B1E36',
                    letterSpacing: '0.03em',
                    lineHeight: 1.02,
                    textTransform: 'uppercase',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {displayCommune}
                </span>
              </div>

              {/* GROUPE SYNDICAT directly underneath commune */}
              <div
                style={{
                  fontSize: isPrintMode ? '7px' : 'clamp(6.8px, 1.65vw, 8px)',
                  fontWeight: 700,
                  color: '#334155',
                  marginTop: '1.5px',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                <span style={{ color: '#64748B', fontWeight: 700 }}>Syndicat : </span>
                <span style={{ color: '#0F172A', fontWeight: 800 }}>{displayUnion}</span>
              </div>
            </div>
          </div>

          {/* Bottom Section: 2-Col Metadata Grid on Left + Authority Signature & Ed25519 QR on Right */}
          <div
            style={{
              position: 'relative',
              zIndex: 2,
              display: 'flex',
              alignItems: 'flex-end',
              justifyContent: 'space-between',
              gap: '6px',
              padding: '1px 3px 0px 5px',
            }}
          >
            {/* Bottom-Left 2-Column Metadata Grid (ID No / Joined / D.O.B / Expire position in Reference) */}
            <div
              style={{
                flex: 1,
                minWidth: 0,
                display: 'grid',
                gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.08fr)',
                columnGap: '6px',
                rowGap: '1.5px',
                lineHeight: 1.08,
              }}
            >
              <div>
                <div style={{ fontSize: '5px', fontWeight: 800, color: darkHex, textTransform: 'uppercase' }}>
                  N° AOTUC
                </div>
                <div
                  style={{
                    fontSize: '6.3px',
                    fontWeight: 900,
                    fontFamily: 'monospace',
                    color: '#0F172A',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {displayBadgeNum}
                </div>
              </div>

              <div>
                <div style={{ fontSize: '5px', fontWeight: 800, color: darkHex, textTransform: 'uppercase' }}>
                  Licence AOTUC
                </div>
                <div
                  style={{
                    fontSize: '6.1px',
                    fontWeight: 800,
                    fontFamily: 'monospace',
                    color: '#0F172A',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {displayAotucLicence}
                </div>
              </div>

              <div>
                <div style={{ fontSize: '5px', fontWeight: 800, color: darkHex, textTransform: 'uppercase' }}>
                  N° ATR
                </div>
                <div
                  style={{
                    fontSize: '6.2px',
                    fontWeight: 800,
                    fontFamily: 'monospace',
                    color: '#0F172A',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {displayAtr}
                </div>
              </div>

              <div>
                <div style={{ fontSize: '5px', fontWeight: 800, color: darkHex, textTransform: 'uppercase' }}>
                  Permis &amp; Cat.
                </div>
                <div
                  style={{
                    fontSize: '6.1px',
                    fontWeight: 800,
                    color: '#0F172A',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {licenseNumber} ({categories})
                </div>
              </div>

              <div>
                <div style={{ fontSize: '5px', fontWeight: 800, color: darkHex, textTransform: 'uppercase' }}>
                  Expire le
                </div>
                <div style={{ fontSize: '6.2px', fontWeight: 800, color: '#0F172A' }}>
                  {formattedExpiry}
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'flex-end' }}>
                {isValidated && isPaymentConfirmed !== false ? (
                  <span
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
                    <CheckCircle2 style={{ width: '6.5px', height: '6.5px', color: '#16A34A' }} />
                    BADGE VALIDÉ
                  </span>
                ) : isRejectedOrRevoked ? (
                  <span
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
                    <XCircle style={{ width: '6.5px', height: '6.5px', color: '#E11D48' }} />
                    {status === 'SUSPENDU' || status === 'SUSPENDED' ? 'SUSPENDU' : 'RÉVOQUÉ'}
                  </span>
                ) : (
                  <span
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
                    <Clock style={{ width: '6.5px', height: '6.5px', color: '#D97706' }} />
                    APERÇU
                  </span>
                )}
              </div>
            </div>

            {/* Bottom-Right Authority Signature + Scannable Ed25519 QR Code (Replaces Barcode) */}
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: '2px',
                flexShrink: 0,
              }}
            >
              <div style={{ textAlign: 'center', lineHeight: 1.08 }}>
                <div style={{ fontSize: '5.2px', color: '#64748B', fontWeight: 700 }}>
                  Direction Générale
                </div>
                <div style={{ fontSize: '5.8px', color: '#0F172A', fontWeight: 800 }}>
                  Visa AOTUC • Conakry
                </div>
              </div>

              <div
                style={{
                  width: isPrintMode ? '13.5mm' : 'clamp(38px, 10vw, 48px)',
                  height: isPrintMode ? '13.5mm' : 'clamp(38px, 10vw, 48px)',
                  backgroundColor: '#FFFFFF',
                  borderRadius: '4px',
                  border: '1px solid #CBD5E1',
                  padding: '2px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {qrCodeDataUrl ? (
                  <img
                    src={qrCodeDataUrl}
                    alt="QR Code de vérification Ed25519"
                    style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }}
                  />
                ) : (
                  <QrCode style={{ width: '36px', height: '36px', color: '#0F172A' }} />
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default ChauffeurBadgeCard;
