import { z } from 'zod';
import { BADGE_PHOTO_ZOOM_MIN, BADGE_PHOTO_ZOOM_MAX } from '../../utils/badgePhotoFraming.js';

export const updateBadgePhotoFramingSchema = z
  .object({
    zoom: z.coerce
      .number({ invalid_type_error: 'Le niveau de zoom doit être un nombre.' })
      .min(BADGE_PHOTO_ZOOM_MIN, `Le zoom doit être compris entre ${BADGE_PHOTO_ZOOM_MIN} et ${BADGE_PHOTO_ZOOM_MAX}.`)
      .max(BADGE_PHOTO_ZOOM_MAX, `Le zoom doit être compris entre ${BADGE_PHOTO_ZOOM_MIN} et ${BADGE_PHOTO_ZOOM_MAX}.`)
      .optional(),
    offsetX: z.coerce
      .number({ invalid_type_error: 'La position horizontale doit être un nombre.' })
      .min(0, 'La position horizontale doit être comprise entre 0 et 1.')
      .max(1, 'La position horizontale doit être comprise entre 0 et 1.')
      .optional(),
    offsetY: z.coerce
      .number({ invalid_type_error: 'La position verticale doit être un nombre.' })
      .min(0, 'La position verticale doit être comprise entre 0 et 1.')
      .max(1, 'La position verticale doit être comprise entre 0 et 1.')
      .optional(),
    reset: z.boolean().optional(),
    reason: z.string().trim().max(300, 'Le motif ne peut pas dépasser 300 caractères.').optional().nullable(),
  })
  .refine(
    (val) =>
      val.reset === true ||
      (val.zoom !== undefined && val.offsetX !== undefined && val.offsetY !== undefined),
    {
      message: 'Veuillez fournir zoom, offsetX et offsetY (ou reset: true).',
    }
  );
