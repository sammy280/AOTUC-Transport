/**
 * Conakry Geographic Peninsula & Real AOTUC Transport Lines Projection Helpers
 *
 * Uses authentic Greater Conakry peninsula coordinates and the real registered AOTUC
 * urban transport line polylines (matching web-admin/src/features/mapping/gisData.ts).
 *
 * STRICT VISUAL RULE (Directeur AOTUC):
 * Render ONLY the Conakry map silhouette and the colored transport line polylines.
 * Do NOT render stop points, markers, circles, dots, or station icons on badges.
 */

export const CONAKRY_MAP_BOUNDS = {
  latMin: 9.488,
  latMax: 9.704,
  lngMin: -13.726,
  lngMax: -13.508,
};

// Authentic Conakry Peninsula + Grand Conakry coastal shoreline polygon ([lat, lng])
export const CONAKRY_PENINSULA_COASTLINE = [
  [9.503, -13.722], // Kaloum Pointe Tombo / Boulbinet tip
  [9.517, -13.713], // Corniche Nord Kaloum
  [9.533, -13.694], // Donka / Bellevue coast
  [9.555, -13.671], // Camayenne / Dixinn coast
  [9.583, -13.653], // Ratoma / Taouyah coast
  [9.609, -13.639], // Kipé coast
  [9.641, -13.606], // Lambanyi coast
  [9.668, -13.582], // Sonfonia coast
  [9.701, -13.538], // Nord-Est Sonfonia / Kagbélen approach
  [9.702, -13.508], // Kagbélen inland north-east boundary
  [9.655, -13.508], // Mainland east corridor
  [9.612, -13.545], // Entag / Tombolia mainland edge
  [9.582, -13.588], // Matoto south bay coast
  [9.563, -13.616], // Gbessia / Aéroport south bay
  [9.547, -13.648], // Dabondy / Bonfi south bay
  [9.528, -13.678], // Madina / Coleah south bay
  [9.509, -13.707], // Port Autonome de Conakry
  [9.500, -13.718], // Cap Kaloum south-west
];

// Secondary subtle Conakry peninsula arterial highway backbone (Autoroute Fidel Castro & Route Le Prince)
export const CONAKRY_SUBTLE_ARTERIES = [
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

// Real AOTUC Urban Transport Lines (exact coordinates from web-admin/src/features/mapping/gisData.ts)
export const CONAKRY_TRANSPORT_LINES = [
  {
    code: 'L-01',
    name: 'Kaloum Port — Matoto Rond-point',
    colorHex: '#2563EB',
    coordinates: [
      [9.5092, -13.7122],
      [9.5245, -13.6934],
      [9.5441, -13.6651],
      [9.5712, -13.6341],
      [9.5984, -13.6052],
    ],
  },
  {
    code: 'L-02',
    name: 'Dixinn Terrasse — Bambéto — Cosa — Enco5',
    colorHex: '#DC2626',
    coordinates: [
      [9.5381, -13.6821],
      [9.5612, -13.6511],
      [9.5855, -13.6288],
      [9.6041, -13.6121],
      [9.6215, -13.5954],
    ],
  },
  {
    code: 'L-03',
    name: 'Sonfonia Université — Kagbélen ZI',
    colorHex: '#16A34A',
    coordinates: [
      [9.6421, -13.5781],
      [9.6634, -13.5512],
      [9.6891, -13.5218],
    ],
  },
  {
    code: 'L-04',
    name: 'Kaloum Almamya — Kipé — Lambanyi Plage',
    colorHex: '#D97706',
    coordinates: [
      [9.5125, -13.7088],
      [9.5412, -13.6745],
      [9.5812, -13.6423],
      [9.6089, -13.6189],
      [9.6385, -13.5872],
    ],
  },
];

/**
 * Projects [lat, lng] into target rectangular viewport { x, y, width, height }.
 */
export function projectConakryCoord(lat, lng, viewport) {
  const { x = 0, y = 0, width = 228.65, height = 86 } = viewport;
  const xRatio = (lng - CONAKRY_MAP_BOUNDS.lngMin) / (CONAKRY_MAP_BOUNDS.lngMax - CONAKRY_MAP_BOUNDS.lngMin);
  const yRatio = (CONAKRY_MAP_BOUNDS.latMax - lat) / (CONAKRY_MAP_BOUNDS.latMax - CONAKRY_MAP_BOUNDS.latMin);
  return [
    Number((x + xRatio * width).toFixed(2)),
    Number((y + yRatio * height).toFixed(2)),
  ];
}

export function projectPolyline(coords, viewport) {
  return coords.map(([lat, lng]) => projectConakryCoord(lat, lng, viewport));
}
