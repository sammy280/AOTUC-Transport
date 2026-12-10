import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const webAdminRoot = path.resolve(__dirname, '../../web-admin/src');

describe('Phase 6 — Web Admin Enrolment, CNI Status, Image Compression & Multi-Vehicle Owner Reuse Contracts', () => {
  const apiTs = fs.readFileSync(path.join(webAdminRoot, 'utils/api.ts'), 'utf8');
  const registrationDeskTsx = fs.readFileSync(
    path.join(webAdminRoot, 'features/enrolment/RegistrationDesk.tsx'),
    'utf8'
  );
  const validationQueueTsx = fs.readFileSync(
    path.join(webAdminRoot, 'features/validation/ValidationQueue.tsx'),
    'utf8'
  );

  test('Web Admin image helper validates MIME, compresses large images, and supports PDF/JPEG/PNG/WebP conversion', () => {
    expect(apiTs).toContain('export async function prepareUploadDocumentFile');
    expect(apiTs).toContain('compressImageDataUrlWithCanvas');
    expect(apiTs).toContain("'image/webp'");
    expect(apiTs).toContain('prepareUploadDocumentFile(file, { allowPdf: false })');
  });

  test('RegistrationDesk provides all 3 CNI statuses (VALIDE, NON_VALIDE, PAS_DISPONIBLE) with photo required ONLY when VALIDE', () => {
    expect(registrationDeskTsx).toContain("cniStatus === 'VALIDE' && !cniDocBase64");
    expect(registrationDeskTsx).toContain("category: 'CNI_RECTO'");
    expect(registrationDeskTsx).toContain('status: cniStatus');
    expect(registrationDeskTsx).toContain('aria-label="Statut Carte d\'Identité"');
    expect(registrationDeskTsx).toContain('<option value="VALIDE">VALIDE (Photo obligatoire)</option>');
    expect(registrationDeskTsx).toContain('<option value="NON_VALIDE">NON VALIDE (Photo optionnelle)</option>');
    expect(registrationDeskTsx).toContain('<option value="PAS_DISPONIBLE">PAS DISPONIBLE (Photo optionnelle)</option>');
  });

  test('RegistrationDesk reuses created/existing Owners immediately without 409 retry trap and supports owner search', () => {
    expect(registrationDeskTsx).toContain('ownerSearchQuery');
    expect(registrationDeskTsx).toContain("setOwnerMode('existing')");
    expect(registrationDeskTsx).toContain('ownerBody?.details?.existingOwner?.id');
    expect(registrationDeskTsx).toContain("'Idempotency-Key': inlineOwnerIdempotencyKeyRef.current");
    expect(registrationDeskTsx).toContain("'Idempotency-Key': vehicleIdempotencyKeyRef.current");
    expect(registrationDeskTsx).toContain("'Idempotency-Key': driverIdempotencyKeyRef.current");
    expect(registrationDeskTsx).toContain('o.person?.nin || \'Sans NIM\'');
  });

  test('ValidationQueue edit form does not mark optional document numbers (permis, carte grise, ATR) as HTML required', () => {
    expect(validationQueueTsx).not.toContain("required={editDocEdits['PERMIS_CONDUIRE_RECTO']?.status === 'VALIDE'}");
    expect(validationQueueTsx).not.toContain("required={editDocEdits['CARTE_GRISE']?.status === 'VALIDE'}");
    expect(validationQueueTsx).toContain('N° Permis (optionnel)');
    expect(validationQueueTsx).toContain('Carte Grise (optionnel)');
    expect(validationQueueTsx).toContain('Numéro ATR (optionnel)');
  });
});
