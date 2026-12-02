/**
 * AOTUC-TRANSPORT — Official 2-Letter Commune Codes for Chauffeur Badge Numbering
 * Format: CODE_COMMUNE-ANNÉE-MOIS-NUMÉRO_SÉQUENTIEL (e.g. MA-2026-12-00001)
 *
 * Preserves legacy 3-letter `communes.code` values (`KLM`, `MTT`, etc.) while assigning
 * 13 strictly unique, approved 2-letter codes for all 13 Conakry communes.
 */

export const COMMUNE_BADGE_CODES = [
  { code3: 'KLM', badgeCode: 'KL', name: 'Kaloum' },
  { code3: 'DXN', badgeCode: 'DI', name: 'Dixinn' },
  { code3: 'MTM', badgeCode: 'MT', name: 'Matam' },
  { code3: 'RTM', badgeCode: 'RA', name: 'Ratoma' },
  { code3: 'MTT', badgeCode: 'MA', name: 'Matoto' },
  { code3: 'KSS', badgeCode: 'KS', name: 'Kassa' },
  { code3: 'GBS', badgeCode: 'GB', name: 'Gbessia' },
  { code3: 'TMB', badgeCode: 'TO', name: 'Tombolia' },
  { code3: 'LBN', badgeCode: 'LA', name: 'Lambanyi' },
  { code3: 'SNF', badgeCode: 'SO', name: 'Sonfonia' },
  { code3: 'KGB', badgeCode: 'KG', name: 'Kagbélen' },
  { code3: 'SNY', badgeCode: 'SA', name: 'Sanoyah' },
  { code3: 'MNH', badgeCode: 'MN', name: 'Manéah' },
];

export const DEFAULT_FALLBACK_BADGE_CODE = 'KL';
export const AOTUC_BADGE_NUMBER_REGEX = /^[A-Z]{2}-\d{4}-\d{2}-\d{5,}$/i;

function normalizeText(raw) {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toUpperCase();
}

const BY_CODE3 = new Map(COMMUNE_BADGE_CODES.map((c) => [c.code3, c.badgeCode]));
const BY_BADGE2 = new Set(COMMUNE_BADGE_CODES.map((c) => c.badgeCode));
const BY_NAME = new Map(COMMUNE_BADGE_CODES.map((c) => [normalizeText(c.name), c.badgeCode]));

/**
 * Resolves the official 2-letter AOTUC commune badge code from a Commune object,
 * 3-letter code, 2-letter code, or commune name.
 * Falls back to `KL` (Kaloum — Conakry siège) only when no commune is linked.
 *
 * @param {object|string|null|undefined} communeOrHint
 * @returns {string}
 */
export function resolveCommuneBadgeCode(communeOrHint) {
  if (!communeOrHint) return DEFAULT_FALLBACK_BADGE_CODE;

  if (typeof communeOrHint === 'object') {
    const explicitBadge = normalizeText(communeOrHint.badgeCode);
    if (/^[A-Z]{2}$/.test(explicitBadge) && BY_BADGE2.has(explicitBadge)) {
      return explicitBadge;
    }

    const code3 = normalizeText(communeOrHint.code);
    if (BY_CODE3.has(code3)) return BY_CODE3.get(code3);
    if (/^[A-Z]{2}$/.test(code3) && BY_BADGE2.has(code3)) return code3;

    const byName = BY_NAME.get(normalizeText(communeOrHint.name));
    if (byName) return byName;

    return DEFAULT_FALLBACK_BADGE_CODE;
  }

  const normalized = normalizeText(communeOrHint);
  if (!normalized) return DEFAULT_FALLBACK_BADGE_CODE;
  if (BY_BADGE2.has(normalized)) return normalized;
  if (BY_CODE3.has(normalized)) return BY_CODE3.get(normalized);
  if (BY_NAME.has(normalized)) return BY_NAME.get(normalized);

  for (const [normName, badgeCode] of BY_NAME.entries()) {
    if (normalized.includes(normName)) return badgeCode;
  }

  return DEFAULT_FALLBACK_BADGE_CODE;
}

/**
 * Returns true if the string matches either the official AOTUC badge number
 * format (CODE-YYYY-MM-NNNNN) or a legacy issued CH- badge serial.
 */
export function isOfficialBadgeLookupSerial(value) {
  const s = String(value || '').trim();
  if (!s) return false;
  return AOTUC_BADGE_NUMBER_REGEX.test(s) || /^CH-/i.test(s);
}
