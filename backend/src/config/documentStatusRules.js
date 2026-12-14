import { AppError } from '../middlewares/errorHandler.js';

export const DOCUMENT_STATUS_VALUES = ['VALIDE', 'NON_VALIDE', 'PAS_DISPONIBLE'];

export const DOCUMENT_STATUS_LABELS = {
  VALIDE: 'Valide',
  NON_VALIDE: 'Non valide',
  PAS_DISPONIBLE: 'Pas disponible',
};

export const STATUS_GOVERNED_DOC_CATEGORIES = new Set([
  'CNI_RECTO',
  'CNI_VERSO',
  'PERMIS_CONDUIRE',
  'PERMIS_CONDUIRE_RECTO',
  'PERMIS_CONDUIRE_VERSO',
  'CARTE_GRISE',
  'CARTE_GRISE_VERSO',
]);

export const DOC_CATEGORY_LABELS = {
  PHOTO_PORTRAIT: 'Photo Portrait',
  PERMIS_CONDUIRE: 'Permis de conduire',
  PERMIS_CONDUIRE_RECTO: 'Permis de conduire (Recto)',
  PERMIS_CONDUIRE_VERSO: 'Permis de conduire (Verso)',
  CNI_RECTO: 'CNI (Recto)',
  CNI_VERSO: 'CNI (Verso)',
  CARTE_GRISE: 'Carte grise du véhicule (Recto)',
  CARTE_GRISE_VERSO: 'Carte grise du véhicule (Verso)',
  VISITE_TECHNIQUE: 'Visite technique',
  PHOTO_VEHICULE_AVANT: 'Photo du véhicule (Vue avant)',
  PHOTO_VEHICULE_ARRIERE: 'Photo du véhicule (Vue arrière)',
  PHOTO_VEHICULE_GAUCHE: 'Photo du véhicule (Côté gauche)',
  PHOTO_VEHICULE_DROITE: 'Photo du véhicule (Côté droit)',
  ATTESTATION_SYNDICALE: 'Attestation syndicale',
  AUTRE: 'Autre document',
};

/**
 * Normalizes any incoming document status ("NON VALIDE", "PAS DISPONIBLE", etc.)
 * into one of the canonical Prisma `DocumentStatus` enum values.
 */
export function normalizeDocumentStatus(rawStatus, defaultStatus = 'VALIDE') {
  if (rawStatus === undefined || rawStatus === null || String(rawStatus).trim() === '') {
    return defaultStatus;
  }

  const normalized = String(rawStatus)
    .trim()
    .toUpperCase()
    .replace(/[\s\-]+/g, '_');

  if (normalized === 'VALIDE' || normalized === 'VALID') {
    return 'VALIDE';
  }
  if (normalized === 'NON_VALIDE' || normalized === 'INVALIDE' || normalized === 'INVALID') {
    return 'NON_VALIDE';
  }
  if (
    normalized === 'PAS_DISPONIBLE' ||
    normalized === 'INDISPONIBLE' ||
    normalized === 'NON_DISPONIBLE' ||
    normalized === 'NOT_AVAILABLE'
  ) {
    return 'PAS_DISPONIBLE';
  }

  throw new AppError(
    `Statut documentaire invalide : "${rawStatus}". Valeurs autorisées : VALIDE, NON_VALIDE, PAS_DISPONIBLE.`,
    400,
    'INVALID_DOCUMENT_STATUS'
  );
}

/**
 * Returns whether a photo binary is mandatory given category and normalized status.
 * Rules for Permis de conduire & Carte grise (and any status-managed doc):
 * - VALIDE: photo is MANDATORY
 * - NON_VALIDE / PAS_DISPONIBLE: photo is OPTIONAL (dossier must NOT be blocked)
 */
export function isPhotoRequiredForStatus(status) {
  return normalizeDocumentStatus(status) === 'VALIDE';
}

/**
 * Validates all inline document payloads and verifies required categories are satisfied:
 * - A document marked VALIDE MUST provide a photo (or already have a photo on record during updates).
 * - A document marked NON_VALIDE or PAS_DISPONIBLE does NOT require a photo and NEVER blocks the dossier.
 */
export function validateRegistrationDocuments(
  documents,
  requiredCategories,
  contextLabel,
  { existingDocsByCategory = new Map(), allowMissingIfNonValidOrUnavailable = true } = {}
) {
  const entries = Array.isArray(documents) ? documents : [];
  const satisfiedCategories = new Set();

  for (const doc of entries) {
    if (!doc || !doc.category) continue;
    const cat = String(doc.category).trim().toUpperCase();
    const status = normalizeDocumentStatus(doc.status, 'VALIDE');
    const hasNewPhoto = Boolean(doc.base64Data && String(doc.base64Data).trim());
    const existingDoc = existingDocsByCategory.get(cat) || null;
    const hasExistingPhoto = Boolean(existingDoc && existingDoc.storagePath);

    if (isPhotoRequiredForStatus(status) && !hasNewPhoto && !hasExistingPhoto) {
      const label = DOC_CATEGORY_LABELS[cat] || cat;
      throw new AppError(
        `Photo obligatoire manquante (${contextLabel}) : le document « ${label} » a le statut VALIDE et doit comporter une photo.`,
        400,
        'DOCUMENT_PHOTO_REQUIRED_WHEN_VALID',
        { category: cat, status }
      );
    }

    if (hasNewPhoto || (allowMissingIfNonValidOrUnavailable && status !== 'VALIDE')) {
      satisfiedCategories.add(cat);
      if (cat === 'PERMIS_CONDUIRE') {
        satisfiedCategories.add('PERMIS_CONDUIRE_RECTO');
      }
    }
  }

  if (Array.isArray(requiredCategories) && requiredCategories.length > 0) {
    const missing = requiredCategories.filter((cat) => !satisfiedCategories.has(cat));
    if (missing.length > 0) {
      const labels = missing.map((cat) => DOC_CATEGORY_LABELS[cat] || cat);
      throw new AppError(
        `Pièces justificatives obligatoires manquantes (${contextLabel}) : ${labels.join(', ')}.`,
        400,
        'MISSING_REQUIRED_DOCUMENTS',
        { missingCategories: missing }
      );
    }
  }
}

/**
 * Summarizes the latest document records per category (keeping status and photo availability independent).
 */
export function summarizeDocumentsByCategory(documents = []) {
  const latestByCategory = new Map();
  // Sort newest-first safely if unordered
  const sorted = [...(Array.isArray(documents) ? documents : [])].sort((a, b) => {
    const ta = a?.updatedAt || a?.createdAt ? new Date(a.updatedAt || a.createdAt).getTime() : 0;
    const tb = b?.updatedAt || b?.createdAt ? new Date(b.updatedAt || b.createdAt).getTime() : 0;
    return tb - ta;
  });

  for (const doc of sorted) {
    if (!doc || !doc.category) continue;
    if (!latestByCategory.has(doc.category)) {
      const hasPhoto = Boolean(doc.storagePath || doc.fileSizeBytes || doc.fileName);
      latestByCategory.set(doc.category, {
        id: doc.id,
        category: doc.category,
        label: DOC_CATEGORY_LABELS[doc.category] || doc.category,
        status: doc.status || 'VALIDE',
        statusLabel: DOCUMENT_STATUS_LABELS[doc.status || 'VALIDE'] || doc.status || 'Valide',
        statusNote: doc.statusNote || null,
        hasPhoto,
        mimeType: doc.mimeType || null,
        fileSizeBytes: doc.fileSizeBytes ?? null,
        url: hasPhoto ? `/api/v1/documents/${doc.id}/stream` : null,
        createdAt: doc.createdAt || null,
        updatedAt: doc.updatedAt || doc.createdAt || null,
      });
    }
  }

  return Array.from(latestByCategory.values());
}
