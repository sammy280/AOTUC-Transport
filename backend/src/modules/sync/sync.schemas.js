import { z } from 'zod';

export const syncPullSchema = z.object({
  lastSyncTimestamp: z.string().datetime().optional(),
  communeId: z.string().optional(),
  appVersion: z.string().default('2.0.0'),
});

export const syncPushItemSchema = z.object({
  clientGeneratedId: z.string().uuid('Identifiant client UUID obligatoire.'),
  agentUserId: z.string().optional(),
  entityType: z.enum(
    ['DRIVER', 'VEHICLE', 'OWNER', 'DOCUMENT', 'UNION', 'TRANSPORT_UNION', 'FIELD_INSPECTION', 'MISSION_REPORT'],
    {
      errorMap: () => ({
        message:
          'Type d entité non valide (DRIVER, VEHICLE, OWNER, DOCUMENT, UNION, TRANSPORT_UNION, FIELD_INSPECTION, MISSION_REPORT).',
      }),
    }
  ),
  payload: z.record(z.any()),
  createdOfflineAt: z
    .string({ required_error: 'La date de création hors-ligne est obligatoire.' })
    .refine(
      (val) =>
        typeof val === 'string' &&
        val.trim().length >= 10 &&
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(val.trim()) &&
        !Number.isNaN(Date.parse(val.trim())),
      { message: 'Date de création hors-ligne invalide.' }
    )
    .transform((val) => new Date(val.trim()).toISOString()),
});

export const syncPushSchema = z.object({
  deviceId: z.string().min(3).max(100),
  items: z.array(syncPushItemSchema).min(1, 'La file de synchronisation doit contenir au moins un élément.'),
});
