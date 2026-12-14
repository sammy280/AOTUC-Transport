import { z } from 'zod';

// Standard ISO 3779 17-character alphanumeric VIN (excludes I, O, Q; uppercase, no spaces)
export const VIN_REGEX = /^[A-HJ-NPR-Z0-9]{17}$/;

export const REQUIRED_NEW_DRIVER_DOCS = [
  'PHOTO_PORTRAIT',
  'PERMIS_CONDUIRE_RECTO',
  'PERMIS_CONDUIRE_VERSO',
  'CNI_RECTO',
];

export const REQUIRED_NEW_VEHICLE_DOCS = [
  'CARTE_GRISE',
  'PHOTO_VEHICULE_AVANT',
];

// Guinean phone normalization regex: +224 6XX XX XX XX
export const phoneRegex = /^(\+224|00224)?[6][0-9]{8}$/;

export function normalizeGuineanPhone(phone) {
  let cleaned = String(phone || '').replace(/[\s\-\.\(\)]/g, '');
  if (cleaned.startsWith('00224')) {
    cleaned = '+' + cleaned.substring(2);
  } else if (!cleaned.startsWith('+224')) {
    cleaned = '+224' + cleaned;
  }
  return cleaned;
}

export function normalizeVehiclePlate(plate) {
  return String(plate || '')
    .trim()
    .toUpperCase()
    .replace(/\s*-\s*/g, '-')
    .replace(/\s+/g, ' ');
}

export function buildIdentifierVariants(value) {
  if (!value) return [];
  const cleaned = String(value).trim().toUpperCase();
  if (!cleaned) return [];
  const variants = new Set([
    cleaned,
    normalizeVehiclePlate(cleaned),
    cleaned.replace(/\s+/g, '-'),
    cleaned.replace(/[\s\-]+/g, ''),
    cleaned.replace(/-/g, ' '),
  ]);
  return Array.from(variants).filter(Boolean);
}

export const ALLOWED_DOCUMENT_CATEGORIES = [
  'PHOTO_PORTRAIT',
  'CNI_RECTO',
  'CNI_VERSO',
  'PERMIS_CONDUIRE',
  'PERMIS_CONDUIRE_RECTO',
  'PERMIS_CONDUIRE_VERSO',
  'CARTE_GRISE',
  'CARTE_GRISE_VERSO',
  'VISITE_TECHNIQUE',
  'PHOTO_VEHICULE_AVANT',
  'PHOTO_VEHICULE_ARRIERE',
  'PHOTO_VEHICULE_GAUCHE',
  'PHOTO_VEHICULE_DROITE',
  'ATTESTATION_SYNDICALE',
  'AUTRE',
];

const gpsFields = {
  latitude: z.coerce.number().min(-90).max(90).optional().nullable(),
  longitude: z.coerce.number().min(-180).max(180).optional().nullable(),
  gpsCapturedAt: z.string().optional().nullable(),
};

const documentStatusPreprocessor = (val) => {
  if (val === undefined || val === null || String(val).trim() === '') return undefined;
  const norm = String(val).trim().toUpperCase().replace(/[\s\-]+/g, '_');
  if (norm === 'VALID') return 'VALIDE';
  if (norm === 'INVALIDE' || norm === 'INVALID') return 'NON_VALIDE';
  if (norm === 'INDISPONIBLE' || norm === 'NON_DISPONIBLE' || norm === 'NOT_AVAILABLE') {
    return 'PAS_DISPONIBLE';
  }
  return norm;
};

export const inlineDocumentSchema = z.object({
  category: z.preprocess(
    (val) => String(val || '').trim().toUpperCase(),
    z.enum(ALLOWED_DOCUMENT_CATEGORIES, {
      errorMap: () => ({ message: 'Catégorie de document invalide.' }),
    })
  ),
  status: z.preprocess(documentStatusPreprocessor, z.enum(['VALIDE', 'NON_VALIDE', 'PAS_DISPONIBLE'])).optional(),
  statusNote: z.string().max(500).optional().nullable(),
  originalName: z.string().optional().nullable(),
  mimeType: z.string().optional().nullable(),
  base64Data: z.string().optional().nullable(),
  fileHashSha256: z.string().optional().nullable(),
  clearPhoto: z.boolean().optional(),
});

function hasNonValidOrUnavailableCategory(documents, categories) {
  if (!Array.isArray(documents)) return false;
  return documents.some((doc) => {
    if (!doc || !doc.category) return false;
    const cat = String(doc.category).trim().toUpperCase();
    if (!categories.includes(cat)) return false;
    const status = documentStatusPreprocessor(doc.status) || 'VALIDE';
    return status === 'NON_VALIDE' || status === 'PAS_DISPONIBLE';
  });
}

function requiredTrimmedString(minLength, message) {
  return z
    .string({ required_error: message })
    .transform((v) => String(v || '').trim())
    .refine((v) => v.length >= minLength, message);
}

function optionalTrimmedString({ minLength = 0, uppercase = false, message = 'Champ invalide.' } = {}) {
  return z
    .any()
    .optional()
    .nullable()
    .transform((v) => {
      if (v === undefined || v === null) return null;
      const cleaned = String(v).trim();
      if (!cleaned) return null;
      return uppercase ? cleaned.toUpperCase() : cleaned;
    })
    .refine((v) => v === null || v.length >= minLength, message);
}

export const registerDriverSchema = z
  .object({
    firstName: requiredTrimmedString(2, 'Le prénom doit contenir au moins 2 caractères.'),
    lastName: requiredTrimmedString(2, 'Le nom doit contenir au moins 2 caractères.'),
    nin: optionalTrimmedString({
      minLength: 5,
      uppercase: true,
      message: 'Le numéro NIM/NIN doit contenir au moins 5 caractères lorsqu il est saisi.',
    }),
    phoneNumber: z
      .string()
      .transform((v) => v.replace(/[\s\-\.\(\)]/g, ''))
      .refine((v) => phoneRegex.test(v), 'Numéro de téléphone guinéen invalide (ex: +224 620 12 34 56).'),
    emergencyContactPhone: z
      .string()
      .optional()
      .nullable()
      .transform((v) => (v && v.trim() ? v.replace(/[\s\-\.\(\)]/g, '') : null))
      .refine((v) => !v || phoneRegex.test(v), "Numéro de téléphone d'urgence guinéen invalide (ex: +224 620 12 34 56).")
      .transform((v) => (v ? normalizeGuineanPhone(v) : null)),
    emergencyContactName: z
      .string()
      .max(120, "Nom du contact d'urgence trop long.")
      .optional()
      .nullable()
      .transform((v) => (v && v.trim() ? v.trim() : null)),
    emergencyContactRelation: z
      .string()
      .max(80, 'Lien de parenté trop long.')
      .optional()
      .nullable()
      .transform((v) => (v && v.trim() ? v.trim() : null)),
    email: z.string().email('Adresse email invalide.').optional().or(z.literal('')).nullable(),
    dateOfBirth: z.string().optional().nullable(),
    address: z.string().optional().nullable(),
    communeId: z.string().optional().nullable(),
    commune: z.string().optional().nullable(),

    drivingLicenseNumber: optionalTrimmedString({
      minLength: 4,
      uppercase: true,
      message: 'Le numéro de permis de conduire doit contenir au moins 4 caractères lorsqu il est saisi.',
    }),
    licenseCategory: z.enum(['A', 'B', 'C', 'C1', 'D', 'E']).default('B'),
    transportSector: z.string().max(80).optional().nullable(),
    licenseExpirationDate: z
      .string()
      .optional()
      .nullable()
      .transform((v) => (v && String(v).trim() ? String(v).trim() : null)),
    unionId: z.string().uuid('Syndicat invalide.').optional().nullable(),
    clientGeneratedId: z.string().uuid().optional().nullable(),
    documents: z.array(inlineDocumentSchema).optional(),
    ...gpsFields,
  })
  .superRefine((data, ctx) => {
    if (
      data.emergencyContactPhone &&
      normalizeGuineanPhone(data.emergencyContactPhone) === normalizeGuineanPhone(data.phoneNumber)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Le numéro d'urgence doit être différent du numéro de téléphone principal du chauffeur.",
        path: ['emergencyContactPhone'],
      });
    }
  });

export const registerOwnerSchema = z.object({
  firstName: requiredTrimmedString(2, 'Le prénom doit contenir au moins 2 caractères.'),
  lastName: requiredTrimmedString(2, 'Le nom doit contenir au moins 2 caractères.'),
  nin: optionalTrimmedString({
    minLength: 5,
    uppercase: true,
    message: 'Le numéro NIM/NIN doit contenir au moins 5 caractères lorsqu il est saisi.',
  }),
  phoneNumber: z
    .string()
    .transform((v) => v.replace(/[\s\-\.\(\)]/g, ''))
    .refine((v) => phoneRegex.test(v), 'Numéro de téléphone guinéen invalide.'),
  email: z.string().email().optional().or(z.literal('')).nullable(),
  dateOfBirth: z.string().optional().nullable(),
  address: z.string().optional().nullable(),
  communeId: z.string().optional().nullable(),
  commune: z.string().optional().nullable(),

  ownerType: z.enum(['INDIVIDU', 'ENTREPRISE']).default('INDIVIDU'),
  businessName: z.string().optional().nullable(),
  taxNumber: z.string().optional().nullable(),
  unionId: z.string().uuid('Syndicat invalide.').optional().nullable(),
  clientGeneratedId: z.string().uuid().optional().nullable(),
  documents: z.array(inlineDocumentSchema).optional(),
  ...gpsFields,
});

export const updateDriverSchema = z.object({
  firstName: z.string().min(2, 'Le prénom doit contenir au moins 2 caractères.').optional(),
  lastName: z.string().min(2, 'Le nom doit contenir au moins 2 caractères.').optional(),
  phoneNumber: z
    .string()
    .transform((v) => v.replace(/[\s\-\.\(\)]/g, ''))
    .refine((v) => phoneRegex.test(v), 'Numéro de téléphone guinéen invalide.')
    .optional(),
  email: z.string().email('Adresse email invalide.').optional().or(z.literal('')).nullable(),
  communeId: z.string().optional().nullable(),
  commune: z.string().optional().nullable(),
  unionId: z.string().uuid('Syndicat invalide.').optional().nullable(),
  nin: optionalTrimmedString({
    minLength: 5,
    uppercase: true,
    message: 'Le numéro NIM/NIN doit contenir au moins 5 caractères lorsqu il est saisi.',
  }),
  drivingLicenseNumber: optionalTrimmedString({
    minLength: 4,
    uppercase: true,
    message: 'Le numéro de permis doit contenir au moins 4 caractères lorsqu il est saisi.',
  }),
  licenseCategory: z.enum(['A', 'B', 'C', 'C1', 'D', 'E']).optional(),
  transportSector: z.string().max(80).optional().nullable(),
  licenseExpirationDate: z
    .string()
    .optional()
    .nullable()
    .transform((v) => (v && String(v).trim() ? String(v).trim() : null)),
  emergencyContactName: z.string().max(120).optional().nullable(),
  emergencyContactPhone: z
    .string()
    .optional()
    .nullable()
    .transform((v) => (v && v.trim() ? v.replace(/[\s\-\.\(\)]/g, '') : null))
    .refine((v) => !v || phoneRegex.test(v), "Numéro de téléphone d'urgence guinéen invalide.")
    .transform((v) => (v ? normalizeGuineanPhone(v) : null)),
  emergencyContactRelation: z.string().max(80).optional().nullable(),
  address: z.string().optional().nullable(),
  correctionReason: z.string().max(500).optional().nullable(),
  documents: z.array(inlineDocumentSchema).optional(),
  resubmit: z.boolean().optional(),
});

export const updateOwnerSchema = z.object({
  firstName: z.string().min(2, 'Le prénom doit contenir au moins 2 caractères.').optional(),
  lastName: z.string().min(2, 'Le nom doit contenir au moins 2 caractères.').optional(),
  phoneNumber: z
    .string()
    .transform((v) => v.replace(/[\s\-\.\(\)]/g, ''))
    .refine((v) => phoneRegex.test(v), 'Numéro de téléphone guinéen invalide.')
    .optional(),
  email: z.string().email('Adresse email invalide.').optional().or(z.literal('')).nullable(),
  communeId: z.string().optional().nullable(),
  commune: z.string().optional().nullable(),
  unionId: z.string().uuid('Syndicat invalide.').optional().nullable(),
  ownerType: z.enum(['INDIVIDU', 'ENTREPRISE']).optional(),
  businessName: z.string().optional().nullable(),
  taxNumber: z.string().optional().nullable(),
  address: z.string().optional().nullable(),
  correctionReason: z.string().max(500).optional().nullable(),
  documents: z.array(inlineDocumentSchema).optional(),
  resubmit: z.boolean().optional(),
});

export const updateVehicleSchema = z.object({
  plateNumber: z.string().min(4, 'Le numéro d immatriculation est obligatoire.').optional(),
  registrationCardNumber: optionalTrimmedString({
    minLength: 4,
    uppercase: true,
    message: 'Le numéro de carte grise doit contenir au moins 4 caractères lorsqu il est saisi.',
  }),
  chassisVin: z
    .string()
    .transform((v) => String(v || '').trim().toUpperCase())
    .refine((v) => !/\s/.test(v), 'Le numéro de châssis (VIN) ne doit pas contenir d\'espaces.')
    .refine((v) => v.length === 17, 'Le numéro de châssis (VIN) doit contenir exactement 17 caractères.')
    .refine((v) => !/[IOQ]/.test(v), 'Le numéro de châssis (VIN) ne peut pas contenir les lettres I, O ou Q.')
    .refine(
      (v) => VIN_REGEX.test(v),
      'Le numéro de châssis (VIN) doit contenir exactement 17 caractères alphanumériques majuscules (hors I, O, Q).'
    )
    .optional(),
  atrNumber: optionalTrimmedString({
    minLength: 3,
    uppercase: true,
    message: 'Le numéro ATR doit contenir au moins 3 caractères lorsqu il est saisi.',
  }).refine((v) => v === null || v.length <= 80, 'Numéro ATR trop long.'),
  vehicleType: z.enum(['TAXI_COLLECTIF', 'MAGBANA_MINIBUS', 'BUS_URBAIN', 'MOTOTAXI', 'CAMION', 'AUTRE']).optional(),
  make: z.string().min(2, 'La marque du véhicule est obligatoire.').optional(),
  model: z.string().min(1, 'Le modèle du véhicule est obligatoire.').optional(),
  year: z.coerce.number().int().min(1970).max(2030).optional().nullable(),
  seatingCapacity: z.coerce.number().int().min(1).max(120).optional().nullable(),
  driverId: z.string().uuid().optional().nullable(),
  transportLineId: z.string().uuid().optional().nullable(),
  communeId: z.string().optional().nullable(),
  commune: z.string().optional().nullable(),
  correctionReason: z.string().max(500).optional().nullable(),
  documents: z.array(inlineDocumentSchema).optional(),
  resubmit: z.boolean().optional(),
});

export const registerVehicleSchema = z.object({
  ownerId: z.string().uuid('Le propriétaire est obligatoire.'),
  plateNumber: requiredTrimmedString(4, 'Le numéro d immatriculation est obligatoire.'),
  registrationCardNumber: optionalTrimmedString({
    minLength: 4,
    uppercase: true,
    message: 'Le numéro de carte grise doit contenir au moins 4 caractères lorsqu il est saisi.',
  }),
  chassisVin: z
    .string({ required_error: 'Le numéro de châssis (VIN) est obligatoire.' })
    .transform((v) => String(v || '').trim().toUpperCase())
    .refine((v) => !/\s/.test(v), 'Le numéro de châssis (VIN) ne doit pas contenir d\'espaces.')
    .refine((v) => v.length === 17, 'Le numéro de châssis (VIN) doit contenir exactement 17 caractères.')
    .refine((v) => !/[IOQ]/.test(v), 'Le numéro de châssis (VIN) ne peut pas contenir les lettres I, O ou Q.')
    .refine(
      (v) => VIN_REGEX.test(v),
      'Le numéro de châssis (VIN) doit contenir exactement 17 caractères alphanumériques majuscules (hors I, O, Q).'
    ),
  atrNumber: optionalTrimmedString({
    minLength: 3,
    uppercase: true,
    message: 'Le numéro ATR doit contenir au moins 3 caractères lorsqu il est saisi.',
  }).refine((v) => v === null || v.length <= 80, 'Numéro ATR trop long.'),
  aotucLicenseNumber: z
    .string()
    .optional()
    .nullable()
    .transform((v) => (v && v.trim() ? v.trim() : null))
    .refine(
      (v) => v === null,
      'Le numéro de licence AOTUC est généré automatiquement après validation et ne doit pas être saisi manuellement.'
    ),
  vehicleType: z.enum(['TAXI_COLLECTIF', 'MAGBANA_MINIBUS', 'BUS_URBAIN', 'MOTOTAXI', 'CAMION', 'AUTRE']),
  make: requiredTrimmedString(2, 'La marque du véhicule est obligatoire.'),
  model: requiredTrimmedString(1, 'Le modèle du véhicule est obligatoire.'),
  year: z.coerce.number().int().min(1970).max(2030).optional().nullable(),
  seatingCapacity: z.coerce.number().int().min(1).max(120).optional().nullable(),
  driverId: z.string().uuid().optional().nullable(),
  transportLineId: z.string().uuid().optional().nullable(),
  communeId: z.string().optional().nullable(),
  commune: z.string().optional().nullable(),
  inspectionCertificateNumber: z.string().optional().nullable(),
  inspectionCenter: z.string().optional().nullable(),
  inspectionExpirationDate: z.string().optional().nullable(),
  clientGeneratedId: z.string().uuid().optional().nullable(),
  documents: z.array(inlineDocumentSchema).optional(),
  ...gpsFields,
});
