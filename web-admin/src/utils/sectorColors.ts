/**
 * AOTUC Official Transport Sector Color Scheme & Visual Identification Configuration (Frontend)
 * Approved by Management — Centralized Configuration (Annual Review Ready)
 *
 * Approved colors:
 * - Moto-taxi                : Yellow / Jaune   (#E5B323)
 * - Taxi                     : Orange           (#E87524)
 * - Minibus / Taxi collectif : Blue / Bleu      (#2878B8)
 * - Bus                      : Green / Vert     (#25834A)
 * - Transport interurbain    : Purple / Violet  (#7046A0)
 * - Transport spécialisé     : Red / Rouge      (#B73535)
 */

export type TransportSectorCode =
  | 'MOTO_TAXI'
  | 'TAXI'
  | 'MINIBUS_TAXI_COLLECTIF'
  | 'BUS'
  | 'TRANSPORT_INTERURBAIN'
  | 'TRANSPORT_SPECIALISE';

export interface TransportSectorConfig {
  code: TransportSectorCode;
  label: string;
  badgeTitle: string;
  colorName: string;
  colorHex: string;
  textColorHex: string;
  accentBorderHex: string;
}

export const AOTUC_SECTOR_SCHEME_VERSION = '2026.1';

export const AOTUC_TRANSPORT_SECTORS: Record<TransportSectorCode, TransportSectorConfig> = {
  MOTO_TAXI: {
    code: 'MOTO_TAXI',
    label: 'Moto-taxi',
    badgeTitle: 'MOTO-TAXI',
    colorName: 'Yellow / Jaune',
    colorHex: '#E5B323',
    textColorHex: '#0B1E36',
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
  if (cat === 'C') return AOTUC_TRANSPORT_SECTORS.TRANSPORT_INTERURBAIN;
  if (cat.startsWith('E')) return AOTUC_TRANSPORT_SECTORS.TRANSPORT_SPECIALISE;

  return AOTUC_TRANSPORT_SECTORS.TAXI;
}

export default AOTUC_TRANSPORT_SECTORS;
