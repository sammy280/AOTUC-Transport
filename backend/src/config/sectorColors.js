/**
 * AOTUC Official Transport Sector Color Scheme & Visual Identification Configuration
 * Approved by Management — Centralized Configuration (Annual Review Ready)
 *
 * Never modify approved hex codes without explicit management authorization:
 * - Moto-taxi                : Yellow / Jaune   (#E5B323)
 * - Taxi                     : Orange           (#E87524)
 * - Minibus / Taxi collectif : Blue / Bleu      (#2878B8)
 * - Bus                      : Green / Vert     (#25834A)
 * - Transport interurbain    : Purple / Violet  (#7046A0)
 * - Transport spécialisé     : Red / Rouge      (#B73535)
 */

export const AOTUC_SECTOR_SCHEME_VERSION = '2026.1';

export const AOTUC_TRANSPORT_SECTORS = {
  MOTO_TAXI: {
    code: 'MOTO_TAXI',
    label: 'Moto-taxi',
    badgeTitle: 'MOTO-TAXI',
    colorName: 'Yellow / Jaune',
    colorHex: '#E5B323',
    textColorHex: '#0B1E36', // High-contrast dark navy text on yellow background for print legibility
    accentBorderHex: '#FCD116',
  },
  TAXI: {
    code: 'TAXI',
    label: 'Taxi',
    badgeTitle: 'TAXI',
    colorName: 'Orange',
    colorHex: '#E87524',
    textColorHex: '#FFFFFF',
    accentBorderHex: '#F59E0B',
  },
  MINIBUS_TAXI_COLLECTIF: {
    code: 'MINIBUS_TAXI_COLLECTIF',
    label: 'Minibus / Taxi collectif',
    badgeTitle: 'MINIBUS / TAXI COLLECTIF',
    colorName: 'Blue / Bleu',
    colorHex: '#2878B8',
    textColorHex: '#FFFFFF',
    accentBorderHex: '#60A5FA',
  },
  BUS: {
    code: 'BUS',
    label: 'Bus',
    badgeTitle: 'BUS',
    colorName: 'Green / Vert',
    colorHex: '#25834A',
    textColorHex: '#FFFFFF',
    accentBorderHex: '#34D399',
  },
  TRANSPORT_INTERURBAIN: {
    code: 'TRANSPORT_INTERURBAIN',
    label: 'Transport interurbain',
    badgeTitle: 'TRANSPORT INTERURBAIN',
    colorName: 'Purple / Violet',
    colorHex: '#7046A0',
    textColorHex: '#FFFFFF',
    accentBorderHex: '#C084FC',
  },
  TRANSPORT_SPECIALISE: {
    code: 'TRANSPORT_SPECIALISE',
    label: 'Transport spécialisé',
    badgeTitle: 'TRANSPORT SPÉCIALISÉ',
    colorName: 'Red / Rouge',
    colorHex: '#B73535',
    textColorHex: '#FFFFFF',
    accentBorderHex: '#F87171',
  },
};

export const AOTUC_SECTOR_LIST = Object.values(AOTUC_TRANSPORT_SECTORS);
export const VALID_SECTOR_CODES = Object.keys(AOTUC_TRANSPORT_SECTORS);

/**
 * Normalizes an arbitrary string (removing diacritics and trimming) to uppercase ASCII.
 */
function normalizeToken(value) {
  if (!value || typeof value !== 'string') return '';
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toUpperCase();
}

/**
 * Matches a raw sector code or label to one of the 6 official AOTUC transport sectors.
 * Returns null if the input does not match a recognized sector.
 */
export function matchTransportSector(rawValue) {
  if (!rawValue) return null;
  const token = normalizeToken(rawValue);
  if (!token) return null;

  if (AOTUC_TRANSPORT_SECTORS[token]) {
    return AOTUC_TRANSPORT_SECTORS[token];
  }

  if (
    token === 'MOTOTAXI' ||
    token === 'MOTO-TAXI' ||
    token === 'MOTO TAXI' ||
    token.includes('MOTO-TAXI') ||
    token.includes('MOTOTAXI') ||
    token.includes('MOTO_TAXI') ||
    token === 'MOTO'
  ) {
    return AOTUC_TRANSPORT_SECTORS.MOTO_TAXI;
  }

  if (
    token === 'MINIBUS_TAXI_COLLECTIF' ||
    token === 'MINIBUS / TAXI COLLECTIF' ||
    token.includes('MINIBUS') ||
    token.includes('MAGBANA') ||
    token.includes('TAXI COLLECTIF') ||
    token.includes('TAXI_COLLECTIF')
  ) {
    return AOTUC_TRANSPORT_SECTORS.MINIBUS_TAXI_COLLECTIF;
  }

  if (
    token === 'TRANSPORT_INTERURBAIN' ||
    token.includes('INTERURBAIN') ||
    token.includes('INTER-URBAIN') ||
    token.includes('INTER URBAIN')
  ) {
    return AOTUC_TRANSPORT_SECTORS.TRANSPORT_INTERURBAIN;
  }

  if (
    token === 'TRANSPORT_SPECIALISE' ||
    token.includes('SPECIALISE') ||
    token.includes('SCOLAIRE') ||
    token.includes('MARCHANDISE') ||
    token.includes('CONVOYAGE')
  ) {
    return AOTUC_TRANSPORT_SECTORS.TRANSPORT_SPECIALISE;
  }

  if (
    token === 'BUS' ||
    token === 'BUS_URBAIN' ||
    token === 'BUS URBAIN' ||
    token.includes('AUTOBUS') ||
    /\bBUS\b/.test(token)
  ) {
    return AOTUC_TRANSPORT_SECTORS.BUS;
  }

  if (
    token === 'TAXI' ||
    token.includes('TAXI COMMUNAL') ||
    token.includes('TAXI URBAIN') ||
    token.includes('TAXI INDIVIDUEL') ||
    /\bTAXI\b/.test(token)
  ) {
    return AOTUC_TRANSPORT_SECTORS.TAXI;
  }

  return null;
}

/**
 * Resolves the official AOTUC transport sector for a chauffeur strictly from their official
 * chauffeur/vehicle/licence data in PostgreSQL — never from user roles, communes, or account types.
 */
export function resolveDriverTransportSector(driver = {}) {
  if (!driver) return AOTUC_TRANSPORT_SECTORS.TAXI;

  // 1. Explicit transportSector recorded on the driver in PostgreSQL
  const fromExplicit = matchTransportSector(driver.transportSector || driver.sectorCode);
  if (fromExplicit) return fromExplicit;

  // 2. Active vehicle assignment (VehicleType registered in AOTUC)
  if (Array.isArray(driver.assignments) && driver.assignments.length > 0) {
    const activeAssign =
      driver.assignments.find((a) => a?.isActive !== false && a?.vehicle?.vehicleType) ||
      driver.assignments.find((a) => a?.vehicle?.vehicleType);
    const vType = activeAssign?.vehicle?.vehicleType;
    if (vType === 'MOTOTAXI') return AOTUC_TRANSPORT_SECTORS.MOTO_TAXI;
    if (vType === 'MAGBANA_MINIBUS' || vType === 'TAXI_COLLECTIF') {
      return AOTUC_TRANSPORT_SECTORS.MINIBUS_TAXI_COLLECTIF;
    }
    if (vType === 'BUS_URBAIN') return AOTUC_TRANSPORT_SECTORS.BUS;
    if (vType === 'AUTRE') {
      const modelMatched = matchTransportSector(
        `${activeAssign?.vehicle?.make || ''} ${activeAssign?.vehicle?.model || ''}`
      );
      return modelMatched || AOTUC_TRANSPORT_SECTORS.TRANSPORT_SPECIALISE;
    }
  }

  // 3. Official Transport Union affiliation name/code if it specifies a sector
  if (driver.union) {
    const fromUnion = matchTransportSector(`${driver.union.code || ''} ${driver.union.name || ''}`);
    if (fromUnion) return fromUnion;
  }

  // 4. Official driving license category recorded on the chauffeur
  const cat = normalizeToken(driver.licenseCategory || driver.categories || 'B');
  if (cat.startsWith('A')) return AOTUC_TRANSPORT_SECTORS.MOTO_TAXI;
  if (cat.includes('C1')) return AOTUC_TRANSPORT_SECTORS.MINIBUS_TAXI_COLLECTIF;
  if (cat.startsWith('D')) return AOTUC_TRANSPORT_SECTORS.BUS;
  if (cat === 'C') return AOTUC_TRANSPORT_SECTORS.TRANSPORT_INTERURBAIN;
  if (cat.startsWith('E')) return AOTUC_TRANSPORT_SECTORS.TRANSPORT_SPECIALISE;

  return AOTUC_TRANSPORT_SECTORS.TAXI;
}

export default AOTUC_TRANSPORT_SECTORS;
