/**
 * AOTUC Official Chauffeur Categories & Transport Sector Color Scheme (Frontend)
 * Centralized Configuration matching backend/src/config/sectorColors.js
 *
 * Five Official Chauffeur Categories:
 * 1. MOTO TAXI          : Yellow / Jaune         (#E5B323)
 * 2. CHAUFFEUR TAXI     : Orange                 (#E87524)
 * 3. CHAUFFEUR BUS      : Green / Vert           (#25834A)
 * 4. CHAUFFEUR MINI BUS : Blue / Bleu            (#2878B8)
 * 5. CHAUFFEUR CAMION   : Anthracite Poids Lourd (#334155)
 *
 * Preserved Legacy Sectors:
 * - TRANSPORT_INTERURBAIN : Purple / Violet (#7046A0)
 * - TRANSPORT_SPECIALISE  : Red / Rouge     (#B73535)
 */

export type TransportSectorCode =
  | 'MOTO_TAXI'
  | 'TAXI'
  | 'BUS'
  | 'MINIBUS_TAXI_COLLECTIF'
  | 'CHAUFFEUR_CAMION'
  | 'TRANSPORT_INTERURBAIN'
  | 'TRANSPORT_SPECIALISE';

export interface TransportSectorConfig {
  code: TransportSectorCode;
  label: string;
  badgeTitle: string;
  colorName: string;
  colorHex: string;
  geomDarkHex: string;
  geomMidHex: string;
  geomLightHex: string;
  textColorHex: string;
  accentBorderHex: string;
  isPrimaryChauffeurCategory?: boolean;
}

export const AOTUC_SECTOR_SCHEME_VERSION = '2026.2';

export const AOTUC_TRANSPORT_SECTORS: Record<TransportSectorCode, TransportSectorConfig> = {
  MOTO_TAXI: {
    code: 'MOTO_TAXI',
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
 * The 5 official chauffeur categories for registration & primary badge classification.
 */
export const AOTUC_CHAUFFEUR_CATEGORIES: TransportSectorConfig[] = [
  AOTUC_TRANSPORT_SECTORS.MOTO_TAXI,
  AOTUC_TRANSPORT_SECTORS.TAXI,
  AOTUC_TRANSPORT_SECTORS.BUS,
  AOTUC_TRANSPORT_SECTORS.MINIBUS_TAXI_COLLECTIF,
  AOTUC_TRANSPORT_SECTORS.CHAUFFEUR_CAMION,
];

export const AOTUC_SECTOR_LIST: TransportSectorConfig[] = Object.values(AOTUC_TRANSPORT_SECTORS);

function normalizeToken(value?: string | null): string {
  if (!value || typeof value !== 'string') return '';
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toUpperCase();
}

export function matchTransportSector(rawValue?: string | null): TransportSectorConfig | null {
  if (!rawValue) return null;
  const token = normalizeToken(rawValue);
  if (!token) return null;

  if (token in AOTUC_TRANSPORT_SECTORS) {
    return AOTUC_TRANSPORT_SECTORS[token as TransportSectorCode];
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

export function resolveSectorConfig(record?: {
  sectorCode?: string | null;
  transportSector?: string | null;
  activitySector?: string | null;
  categories?: string | null;
  licenseCategory?: string | null;
} | null): TransportSectorConfig {
  if (!record) return AOTUC_TRANSPORT_SECTORS.TAXI;

  const explicit =
    matchTransportSector(record.sectorCode) ||
    matchTransportSector(record.transportSector) ||
    matchTransportSector(record.activitySector);
  if (explicit) return explicit;

  const cat = normalizeToken(record.licenseCategory || record.categories || 'B');
  if (cat.startsWith('A')) return AOTUC_TRANSPORT_SECTORS.MOTO_TAXI;
  if (cat.includes('C1')) return AOTUC_TRANSPORT_SECTORS.MINIBUS_TAXI_COLLECTIF;
  if (cat.startsWith('D')) return AOTUC_TRANSPORT_SECTORS.BUS;
  if (cat === 'C' || cat.startsWith('E')) return AOTUC_TRANSPORT_SECTORS.CHAUFFEUR_CAMION;

  return AOTUC_TRANSPORT_SECTORS.TAXI;
}

export default AOTUC_TRANSPORT_SECTORS;
