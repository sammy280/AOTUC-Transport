import { INITIAL_CONAKRY_LINES } from '../features/mapping/gisData';

/**
 * Shared Conakry Peninsula Map & Real AOTUC Transport Lines for CR80 Badge Rendering
 * Mirrors backend/src/config/conakryMapData.js so preview, print and PDF are 100% consistent.
 *
 * STRICT VISUAL RULE: Render ONLY map contours and transport line traces (NO stop dots/circles/markers).
 */
export const CONAKRY_MAP_BOUNDS = {
  latMin: 9.488,
  latMax: 9.704,
  lngMin: -13.726,
  lngMax: -13.508,
};

export const CONAKRY_PENINSULA_COASTLINE: [number, number][] = [
  [9.503, -13.722],
  [9.517, -13.713],
  [9.533, -13.694],
  [9.555, -13.671],
  [9.583, -13.653],
  [9.609, -13.639],
  [9.641, -13.606],
  [9.668, -13.582],
  [9.701, -13.538],
  [9.702, -13.508],
  [9.655, -13.508],
  [9.612, -13.545],
  [9.582, -13.588],
  [9.563, -13.616],
  [9.547, -13.648],
  [9.528, -13.678],
  [9.509, -13.707],
  [9.500, -13.718],
];

export const CONAKRY_SUBTLE_ARTERIES: [number, number][][] = [
  [
    [9.508, -13.715],
    [9.532, -13.686],
    [9.566, -13.642],
    [9.598, -13.603],
    [9.644, -13.556],
    [9.692, -13.516],
  ],
  [
    [9.538, -13.688],
    [9.579, -13.646],
    [9.615, -13.614],
    [9.653, -13.579],
  ],
];

export const CONAKRY_BADGE_TRANSPORT_LINES = INITIAL_CONAKRY_LINES.map((line) => ({
  code: line.code,
  name: line.name,
  colorHex: line.colorHex,
  coordinates: line.coordinates,
}));

export function projectConakryCoord(
  lat: number,
  lng: number,
  viewport: { x?: number; y?: number; width?: number; height?: number } = {}
): [number, number] {
  const { x = 0, y = 0, width = 1000, height = 380 } = viewport;
  const xRatio = (lng - CONAKRY_MAP_BOUNDS.lngMin) / (CONAKRY_MAP_BOUNDS.lngMax - CONAKRY_MAP_BOUNDS.lngMin);
  const yRatio = (CONAKRY_MAP_BOUNDS.latMax - lat) / (CONAKRY_MAP_BOUNDS.latMax - CONAKRY_MAP_BOUNDS.latMin);
  return [
    Number((x + xRatio * width).toFixed(2)),
    Number((y + yRatio * height).toFixed(2)),
  ];
}

export function buildSvgPolylinePoints(
  coords: [number, number][],
  viewport: { x?: number; y?: number; width?: number; height?: number } = {}
): string {
  return coords
    .map(([lat, lng]) => projectConakryCoord(lat, lng, viewport).join(','))
    .join(' ');
}
