import { z } from 'zod';

const phoneRegex = /^(\+224|00224)?[6][0-9]{8}$/;

export function normalizeUnionPhone(phone) {
  let cleaned = String(phone || '').replace(/[\s\-\.\(\)]/g, '');
  if (!cleaned || cleaned === '+224' || cleaned === '00224') return null;
  if (cleaned.startsWith('00224')) {
    cleaned = '+' + cleaned.substring(2);
  } else if (!cleaned.startsWith('+224')) {
    cleaned = '+224' + cleaned;
  }
  return cleaned;
}

const optionalNullableString = (maxLen, label) =>
  z
    .any()
    .optional()
    .nullable()
    .transform((v) => {
      if (v === undefined || v === null) return null;
      const cleaned = String(v).trim();
      return cleaned.length > 0 ? cleaned : null;
    })
    .refine((v) => v === null || v.length <= maxLen, `${label} ne doit pas dépasser ${maxLen} caractères.`);

export const createUnionSchema = z.object({
  name: z
    .string({ required_error: 'Le nom officiel du syndicat est obligatoire.' })
    .trim()
    .min(2, 'Le nom doit comporter au moins 2 caractères.')
    .max(150, 'Le nom ne doit pas dépasser 150 caractères.'),
  code: z
    .string({ required_error: "Le sigle / acronyme de l'organisation est obligatoire." })
    .trim()
    .min(2, 'Le sigle doit comporter au moins 2 caractères.')
    .max(20, 'Le sigle ne doit pas dépasser 20 caractères.')
    .transform((val) => val.toUpperCase()),
  registrationNumber: optionalNullableString(100, "Le numéro d'agrément"),
  presidentName: optionalNullableString(150, 'Le nom du responsable'),
  fonction: optionalNullableString(100, 'La fonction'),
  photoUrl: optionalNullableString(500, 'URL photo'),
  cniNumber: optionalNullableString(50, 'Le numéro de CNI'),
  documents: z
    .array(
      z.object({
        category: z.enum([
          'PHOTO_PORTRAIT',
          'CNI_RECTO',
          'CNI_VERSO',
          'ATTESTATION_SYNDICALE',
          'AUTRE',
        ]),
        status: z.enum(['VALIDE', 'NON_VALIDE', 'PAS_DISPONIBLE']).optional(),
        statusNote: z.string().max(500).optional().nullable(),
        originalName: z.string().optional(),
        mimeType: z.string().optional(),
        base64Data: z.string().optional(),
        sizeBytes: z.number().optional(),
        fileHashSha256: z.string().optional(),
      })
    )
    .optional()
    .nullable(),
  contactPhone: z
    .any()
    .optional()
    .nullable()
    .transform((v) => {
      if (v === undefined || v === null) return null;
      const cleaned = String(v).replace(/[\s\-\.\(\)]/g, '').trim();
      if (!cleaned || cleaned === '+224' || cleaned === '00224') return null;
      return cleaned;
    })
    .refine((v) => !v || phoneRegex.test(v), {
      message: 'Numéro de téléphone guinéen invalide (ex: 622123456, +224 622 12 34 56).',
    })
    .transform((v) => (v ? normalizeUnionPhone(v) : null)),
  contactEmail: z
    .any()
    .optional()
    .nullable()
    .transform((v) => {
      if (v === undefined || v === null) return null;
      const cleaned = String(v).trim().toLowerCase();
      return cleaned.length > 0 ? cleaned : null;
    })
    .refine((v) => !v || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), {
      message: 'Adresse email invalide.',
    }),
  headquartersAddress: optionalNullableString(255, "L'adresse du siège"),
  communeId: optionalNullableString(100, 'La commune de rattachement'),
  commune: optionalNullableString(100, 'La commune de rattachement'),
  clientGeneratedId: z.string().uuid().optional().nullable(),
  logoUrl: optionalNullableString(500, 'URL logo'),
  latitude: z.coerce.number().min(-90).max(90).optional().nullable(),
  longitude: z.coerce.number().min(-180).max(180).optional().nullable(),
  status: z
    .enum(['ACTIF', 'SUSPENDU', 'EN_ATTENTE_VALIDATION', 'REJETE'], {
      invalid_type_error: 'Statut de syndicat invalide.',
    })
    .default('ACTIF'),
});

export const updateUnionSchema = createUnionSchema.partial().extend({
  removePhoto: z.boolean().optional(),
  removeDocuments: z.array(z.string()).optional(),
});

export const updateUnionStatusSchema = z.object({
  status: z.enum(['ACTIF', 'SUSPENDU', 'EN_ATTENTE_VALIDATION', 'REJETE'], {
    required_error: 'Le statut est obligatoire.',
    invalid_type_error: 'Statut de syndicat invalide.',
  }),
  reason: z
    .string()
    .trim()
    .max(500, 'Le motif ne doit pas dépasser 500 caractères.')
    .optional()
    .nullable(),
});

export const queryUnionsSchema = z.object({
  search: z.string().optional().default(''),
  status: z
    .enum(['ACTIF', 'SUSPENDU', 'EN_ATTENTE_VALIDATION', 'REJETE'])
    .optional(),
  communeId: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
