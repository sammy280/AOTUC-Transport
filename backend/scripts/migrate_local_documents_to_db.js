/**
 * AOTUC-TRANSPORT — Safe Idempotent Migration for Local Disk Documents -> PostgreSQL Data URI
 *
 * Defaults to DRY-RUN mode (read-only). Pass `--execute` to apply updates.
 * Never deletes records and never fabricates missing `/app/storage/documents/...` files.
 */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_STORAGE_DIR = path.resolve(__dirname, '../storage/documents');

function verifyMagicBytes(buffer, mime) {
  if (!buffer || buffer.length < 8) return false;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return mime === 'image/jpeg' || mime === 'image/jpg';
  }
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return mime === 'image/png';
  }
  if (
    buffer[0] === 0x25 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x44 &&
    buffer[3] === 0x46
  ) {
    return mime === 'application/pdf';
  }
  return false;
}

function parseCliArgs(argv) {
  const args = new Set(argv);
  const execute = args.has('--execute');
  const dbArg = argv.find((a) => a.startsWith('--database-url='));
  const dirArg = argv.find((a) => a.startsWith('--storage-dir='));
  return {
    execute,
    databaseUrl: dbArg ? dbArg.slice('--database-url='.length) : process.env.DATABASE_URL,
    storageDir: dirArg ? path.resolve(dirArg.slice('--storage-dir='.length)) : DEFAULT_STORAGE_DIR,
  };
}

async function main() {
  const { execute, databaseUrl, storageDir } = parseCliArgs(process.argv.slice(2));
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required.');
  }

  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });

  try {
    const candidates = await prisma.document.findMany({
      where: {
        AND: [
          { NOT: { storagePath: { startsWith: 'data:' } } },
          { NOT: { storagePath: { startsWith: 'http://' } } },
          { NOT: { storagePath: { startsWith: 'https://' } } },
        ],
      },
      select: {
        id: true,
        fileName: true,
        originalName: true,
        mimeType: true,
        fileSizeBytes: true,
        storagePath: true,
        fileHashSha256: true,
        category: true,
        personId: true,
        vehicleId: true,
        unionId: true,
        authorityId: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'asc' },
    });

    const summary = {
      mode: execute ? 'EXECUTE' : 'DRY_RUN',
      storageDir,
      totalNonDataCandidates: candidates.length,
      readyOrMigrated: 0,
      skippedMissingOnDisk: [],
      skippedHashOrMagicMismatch: [],
      migratedDocumentIds: [],
    };

    for (const doc of candidates) {
      const baseName = path.basename(doc.fileName || doc.storagePath || '');
      const dirCandidate = baseName ? path.join(storageDir, baseName) : null;
      const resolvedPath =
        dirCandidate && fs.existsSync(dirCandidate)
          ? dirCandidate
          : doc.storagePath && fs.existsSync(doc.storagePath)
          ? doc.storagePath
          : null;

      if (!resolvedPath) {
        summary.skippedMissingOnDisk.push({
          id: doc.id,
          category: doc.category,
          storagePath: doc.storagePath,
          personId: doc.personId,
        });
        continue;
      }

      const buf = fs.readFileSync(resolvedPath);
      const actualSha = crypto.createHash('sha256').update(buf).digest('hex');
      const validMagic = verifyMagicBytes(buf, doc.mimeType || 'image/jpeg');

      if (!validMagic || (doc.fileHashSha256 && actualSha !== doc.fileHashSha256)) {
        summary.skippedHashOrMagicMismatch.push({
          id: doc.id,
          resolvedPath,
          validMagic,
          expectedSha: doc.fileHashSha256,
          actualSha,
        });
        continue;
      }

      const dataUri = `data:${doc.mimeType || 'image/jpeg'};base64,${buf.toString('base64')}`;

      if (execute) {
        // Atomic guarded update preserving id, category, ownership, and all relations
        const updated = await prisma.document.updateMany({
          where: {
            id: doc.id,
            storagePath: doc.storagePath,
          },
          data: {
            storagePath: dataUri,
          },
        });
        if (updated.count === 1) {
          summary.readyOrMigrated += 1;
          summary.migratedDocumentIds.push(doc.id);
        }
      } else {
        summary.readyOrMigrated += 1;
        summary.migratedDocumentIds.push(doc.id);
      }
    }

    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('Migration error:', err);
  process.exit(1);
});
