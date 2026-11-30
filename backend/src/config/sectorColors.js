/**
 * AOTUC Official Chauffeur Categories & Transport Sector Color Scheme
 * Centralized Configuration — Single Source of Truth for Backend, Badges, QR Verification & PDFs
 *
 * Five Official Chauffeur Categories:
 * 1. MOTO TAXI          : Yellow / Jaune          (#E5B323)
 * 2. CHAUFFEUR TAXI     : Orange                  (#E87524)
 * 3. CHAUFFEUR BUS      : Green / Vert            (#25834A)
 * 4. CHAUFFEUR MINI BUS : Blue / Bleu             (#2878B8)
 * 5. CHAUFFEUR CAMION   : Anthracite Poids Lourd  (#334155)
 *
 * Preserved Legacy Sectors (retained for historical production badge compatibility):
 * - TRANSPORT_INTERURBAIN : Purple / Violet       (#7046A0)
 * - TRANSPORT_SPECIALISE  : Red / Rouge           (#B73535)
 */

export const AOTUC_SECTOR_SCHEME_VERSION = '2026.2';

export const AOTUC_TRANSPORT_SECTORS = {
  MOTO_TAXI: {
    code: 'MOTO_TAXI',
    categoryCode: 'MOTO_TAXI',
    label: 'Moto Taxi',
    badgeTitle: 'MOTO TAXI',
    colorName: 'Yellow / Jaune',
    colorHex: '#E5B323',
    geomDarkHex: '#9A740D',
    geomMidHex: '#C89817',
    geomLightHex: '#F3CD4B',
    textColorHex: '#0B1E36',
    accentBorderHex: '#C89817',
    isPrimaryChauffeurCategory: true,
  },
  TAXI: {
    code: 'TAXI',
    categoryCode: 'TAXI',
    label: 'Chauffeur Taxi',
    badgeTitle: 'CHAUFFEUR TAXI',
    colorName: 'Orange',
    colorHex: '#E87524',
    geomDarkHex: '#9C450B',
    geomMidHex: '#C95D14',
    geomLightHex: '#F5934D',
    textColorHex: '#FFFFFF',
    accentBorderHex: '#C95D14',
    isPrimaryChauffeurCategory: true,
  },
  BUS: {
    code: 'BUS',
    categoryCode: 'BUS',
    label: 'Chauffeur Bus',
    badgeTitle: 'CHAUFFEUR BUS',
    colorName: 'Green / Vert',
    colorHex: '#25834A',
    geomDarkHex: '#134D2A',
    geomMidHex: '#1D6B3B',
    geomLightHex: '#3AA162',
    textColorHex: '#FFFFFF',
    accentBorderHex: '#1D6B3B',
    isPrimaryChauffeurCategory: true,
  },
  MINIBUS_TAXI_COLLECTIF: {
    code: 'MINIBUS_TAXI_COLLECTIF',
    categoryCode: 'MINIBUS_TAXI_COLLECTIF',
    label: 'Chauffeur Mini Bus',
    badgeTitle: 'CHAUFFEUR MINI BUS',
    colorName: 'Blue / Bleu',
    colorHex: '#2878B8',
    geomDarkHex: '#0E3868',
    geomMidHex: '#1A5A96',
    geomLightHex: '#4294D4',
    textColorHex: '#FFFFFF',
    accentBorderHex: '#1A5A96',
    isPrimaryChauffeurCategory: true,
  },
  CHAUFFEUR_CAMION: {
    code: 'CHAUFFEUR_CAMION',
    categoryCode: 'CHAUFFEUR_CAMION',
    label: 'Chauffeur Camion',
    badgeTitle: 'CHAUFFEUR CAMION',
    colorName: 'Anthracite / Poids Lourd',
    colorHex: '#334155',
    geomDarkHex: '#0F172A',
    geomMidHex: '#1E293B',
    geomLightHex: '#475569',
    textColorHex: '#FFFFFF',
    accentBorderHex: '#1E293B',
    isPrimaryChauffeurCategory: true,
  },
  TRANSPORT_INTERURBAIN: {
    code: 'TRANSPORT_INTERURBAIN',
    categoryCode: 'TRANSPORT_INTERURBAIN',
    label: 'Transport interurbain',
    badgeTitle: 'TRANSPORT INTERURBAIN',
    colorName: 'Purple / Violet',
    colorHex: '#7046A0',
    geomDarkHex: '#45246B',
    geomMidHex: '#5C3587',
    geomLightHex: '#8C62BD',
    textColorHex: '#FFFFFF',
    accentBorderHex: '#5C3587',
    isPrimaryChauffeurCategory: false,
  },
  TRANSPORT_SPECIALISE: {
    code: 'TRANSPORT_SPECIALISE',
    categoryCode: 'TRANSPORT_SPECIALISE',
    label: 'Transport spécialisé',
    badgeTitle: 'TRANSPORT SPÉCIALISÉ',
    colorName: 'Red / Rouge',
    colorHex: '#B73535',
    geomDarkHex: '#7A1C1C',
    geomMidHex: '#9A2929',
    geomLightHex: '#D45353',
    textColorHex: '#FFFFFF',
    accentBorderHex: '#9A2929',
    isPrimaryChauffeurCategory: false,
  },
};

/**
 * The 5 official chauffeur categories displayed prominently during registration and badge assignment.
 */
export const AOTUC_CHAUFFEUR_CATEGORIES = [
  AOTUC_TRANSPORT_SECTORS.MOTO_TAXI,
  AOTUC_TRANSPORT_SECTORS.TAXI,
  AOTUC_TRANSPORT_SECTORS.BUS,
  AOTUC_TRANSPORT_SECTORS.MINIBUS_TAXI_COLLECTIF,
  AOTUC_TRANSPORT_SECTORS.CHAUFFEUR_CAMION,
];

/**
 * All valid sector codes (5 primary chauffeur categories + 2 preserved legacy sectors).
 */
export const AOTUC_SECTOR_LIST = Object.values(AOTUC_TRANSPORT_SECTORS);
export const VALID_SECTOR_CODES = Object.keys(AOTUC_TRANSPORT_SECTORS);

function normalizeToken(value) {
  if (!value || typeof value !== 'string') return '';
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toUpperCase();
}

/**
 * Matches a raw category/sector code or label to the centralized sector configuration.
 * Preserves legacy sectors without merging or deleting them.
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
    token.includes('MOTO TAXI') ||
    token === 'MOTO'
  ) {
    return AOTUC_TRANSPORT_SECTORS.MOTO_TAXI;
  }

  if (
    token === 'CHAUFFEUR_CAMION' ||
    token === 'CHAUFFEUR CAMION' ||
    token === 'CAMION' ||
    token.includes('CAMION') ||
    token.includes('POIDS LOURD')
  ) {
    return AOTUC_TRANSPORT_SECTORS.CHAUFFEUR_CAMION;
  }

  if (
    token === 'MINIBUS_TAXI_COLLECTIF' ||
    token === 'CHAUFFEUR_MINI_BUS' ||
    token === 'CHAUFFEUR MINI BUS' ||
    token === 'CHAUFFEUR MINIBUS' ||
    token === 'MINI BUS' ||
    token.includes('MINI BUS') ||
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
    token.includes('CONVOYAGE')
  ) {
    return AOTUC_TRANSPORT_SECTORS.TRANSPORT_SPECIALISE;
  }

  if (
    token === 'BUS' ||
    token === 'CHAUFFEUR_BUS' ||
    token === 'CHAUFFEUR BUS' ||
    token === 'BUS_URBAIN' ||
    token === 'BUS URBAIN' ||
    token.includes('AUTOBUS') ||
    /\bBUS\b/.test(token)
  ) {
    return AOTUC_TRANSPORT_SECTORS.BUS;
  }

  if (
    token === 'TAXI' ||
    token === 'CHAUFFEUR_TAXI' ||
    token === 'CHAUFFEUR TAXI' ||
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
 * Resolves the official AOTUC transport category/sector for a chauffeur strictly from their
 * official PostgreSQL record (explicit transportSector -> active vehicle -> union -> license category).
 */
export function resolveDriverTransportSector(driver = {}) {
  if (!driver) return AOTUC_TRANSPORT_SECTORS.TAXI;

  const fromExplicit = matchTransportSector(driver.transportSector || driver.sectorCode);
  if (fromExplicit) return fromExplicit;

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
    if (vType === 'CAMION') return AOTUC_TRANSPORT_SECTORS.CHAUFFEUR_CAMION;
    if (vType === 'AUTRE') {
      const modelMatched = matchTransportSector(
        `${activeAssign?.vehicle?.make || ''} ${activeAssign?.vehicle?.model || ''}`
      );
      return modelMatched || AOTUC_TRANSPORT_SECTORS.TRANSPORT_SPECIALISE;
    }
  }

  if (driver.union) {
    const fromUnion = matchTransportSector(`${driver.union.code || ''} ${driver.union.name || ''}`);
    if (fromUnion) return fromUnion;
  }

  const cat = normalizeToken(driver.licenseCategory || driver.categories || 'B');
  if (cat.startsWith('A')) return AOTUC_TRANSPORT_SECTORS.MOTO_TAXI;
  if (cat.includes('C1')) return AOTUC_TRANSPORT_SECTORS.MINIBUS_TAXI_COLLECTIF;
  if (cat.startsWith('D')) return AOTUC_TRANSPORT_SECTORS.BUS;
  if (cat === 'C' || cat.startsWith('E')) return AOTUC_TRANSPORT_SECTORS.CHAUFFEUR_CAMION;

  return AOTUC_TRANSPORT_SECTORS.TAXI;
}

export default AOTUC_TRANSPORT_SECTORS;
