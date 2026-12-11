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
  remoteCommandId: z.string().uuid().optional().nullable(),
  triggerType: z.string().max(40).optional().nullable(),
  items: z.array(syncPushItemSchema).min(1, 'La file de synchronisation doit contenir au moins un élément.'),
});

function sanitizeTelemetryText(val, maxLen = 160) {
  if (val === null || val === undefined) return null;
  let str = String(val).replace(/data:[a-z0-9/+.-]+;base64,[A-Za-z0-9+/=]+/gi, '[DOCUMENT_BINAIRE]');
  // Mask raw 9+ digit sequences (phones / NIN) to keep telemetry privacy-safe
  str = str.replace(/\b(\d{3})\d{3,8}(\d{2})\b/g, '$1***$2');
  return str.trim().slice(0, maxLen) || null;
}

export const heartbeatQueueItemSchema = z
  .object({
    clientGeneratedId: z.string().uuid(),
    entityType: z.enum([
      'DRIVER',
      'VEHICLE',
      'OWNER',
      'DOCUMENT',
      'UNION',
      'TRANSPORT_UNION',
      'FIELD_INSPECTION',
      'MISSION_REPORT',
    ]),
    localStatus: z.enum(['PENDING', 'SYNCING', 'FAILED', 'CONFLICT', 'SYNCED']),
    displayLabel: z.string().min(1).max(200).transform((v) => sanitizeTelemetryText(v, 160) || 'Dossier'),
    communeName: z.string().max(80).optional().nullable().transform((v) => sanitizeTelemetryText(v, 80)),
    parentClientMutationId: z.string().uuid().optional().nullable(),
    documentsCount: z.number().int().min(0).max(50).default(0),
    hasPhotos: z.boolean().default(false),
    retryCount: z.number().int().min(0).max(500).default(0),
    errorCode: z.string().max(80).optional().nullable(),
    errorMessage: z.string().max(300).optional().nullable().transform((v) => sanitizeTelemetryText(v, 240)),
    conflictCode: z.string().max(80).optional().nullable(),
    serverRecordId: z.string().max(80).optional().nullable(),
    createdOfflineAt: z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'Date invalide.'),
    lastAttemptAt: z.string().optional().nullable(),
    nextRetryAt: z.string().optional().nullable(),
  })
  .strict();

export const deviceHeartbeatSchema = z.object({
  deviceId: z.string().min(3).max(120),
  platform: z.enum(['MOBILE_FLUTTER', 'WEB_ADMIN']).default('MOBILE_FLUTTER'),
  appVersion: z.string().max(40).optional().nullable(),
  deviceModel: z.string().max(120).optional().nullable(),
  communeId: z.string().uuid().optional().nullable(),
  syncInProgress: z.boolean().default(false),
  lastSyncAt: z.string().optional().nullable(),
  items: z.array(heartbeatQueueItemSchema).max(500).default([]),
});

export const commandAckSchema = z.object({
  deviceId: z.string().min(3).max(120),
  totalItems: z.number().int().min(0).max(5000).default(0),
});

export const commandProgressSchema = z.object({
  deviceId: z.string().min(3).max(120),
  status: z.enum(['EXECUTING', 'COMPLETED', 'PARTIAL', 'FAILED']).optional(),
  totalItems: z.number().int().min(0).max(5000).default(0),
  processedItems: z.number().int().min(0).max(5000).default(0),
  acceptedCount: z.number().int().min(0).max(5000).default(0),
  duplicateCount: z.number().int().min(0).max(5000).default(0),
  conflictCount: z.number().int().min(0).max(5000).default(0),
  failedCount: z.number().int().min(0).max(5000).default(0),
  resultSummary: z.record(z.any()).optional().nullable(),
});
