import crypto from 'crypto';
import logger from '../utils/logger.js';
import config from '../config/index.js';

/**
 * Asymmetric Ed25519 Cryptographic Engine for AOTUC Credentials (CR80 Badges & Licences)
 * Implements RFC 8032 Ed25519 digital signatures.
 *
 * - Derives a deterministic Ed25519 keypair from QR_SIGNING_SECRET / JWT_ACCESS_SECRET
 *   so signed badges remain cryptographically verifiable across all container restarts.
 * - Supports both 8-part legacy QR tokens and 9-part data-bound QR tokens:
 *   8-part: AOTUC1.<keyId>.<cid>.<typ>.<tid>.<iat>.<exp>.<sig>
 *   9-part: AOTUC1.<keyId>.<cid>.<typ>.<tid>.<iat>.<exp>.<dataHash>.<sig>
 * - Also extracts tokens transparently when scanned from a full verification URL
 *   (e.g. https://aotuc-transport-ashy.vercel.app/?verify=AOTUC1...).
 */

const ACTIVE_KEY_ID = process.env.QR_KEY_ID || 'aotuc-key-2026-v1';
const KNOWN_KEY_IDS = new Set([ACTIVE_KEY_ID, 'aotuc-2026-v1', 'ed25519_2026_01']);
const PUBLIC_VERIFICATION_BASE_URL = (
  process.env.PUBLIC_VERIFICATION_URL ||
  process.env.PUBLIC_APP_URL ||
  'https://aotuc-transport-ashy.vercel.app'
).replace(/\/+$/, '');

// ASN.1 PKCS#8 DER prefix for a 32-byte RFC 8032 Ed25519 private key seed
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

let currentKeyPair = null;

function initializeKeys() {
  if (currentKeyPair) return currentKeyPair;

  const secretMaterial =
    process.env.QR_SIGNING_SECRET ||
    config?.JWT_ACCESS_SECRET ||
    process.env.JWT_ACCESS_SECRET ||
    'aotuc-conakry-ed25519-master-signing-seed-2026';

  const seed = crypto
    .createHash('sha256')
    .update(`AOTUC_ED25519_V1:${secretMaterial}`)
    .digest();

  const privateKeyObj = crypto.createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]),
    format: 'der',
    type: 'pkcs8',
  });
  const publicKeyObj = crypto.createPublicKey(privateKeyObj);

  const publicKey = publicKeyObj.export({ type: 'spki', format: 'pem' });
  const privateKey = privateKeyObj.export({ type: 'pkcs8', format: 'pem' });

  currentKeyPair = {
    keyId: ACTIVE_KEY_ID,
    publicKey,
    privateKey,
    createdAt: '2026-01-01T00:00:00.000Z',
  };

  logger.info('Initialized Ed25519 cryptographic keypair', { keyId: ACTIVE_KEY_ID });
  return currentKeyPair;
}

export class CryptoSignatureService {
  /**
   * Computes a compact 16-hex-char SHA-256 data-binding digest over the chauffeur's core
   * badge attributes so no sensitive personal data is exposed in plaintext inside the QR code,
   * while cryptographically binding the QR signature to the chauffeur and badge record.
   */
  static computeBadgeDataHash({
    driverId,
    badgeNumber,
    licenseNumber = '',
    sectorCode = '',
  }) {
    const normalized = [
      String(driverId || '').trim(),
      String(badgeNumber || '').trim().toUpperCase(),
      String(licenseNumber || '').trim().toUpperCase(),
      String(sectorCode || '').trim().toUpperCase(),
    ].join(':');

    return crypto
      .createHash('sha256')
      .update(`AOTUC_BADGE_BIND_V1:${normalized}`)
      .digest('hex')
      .slice(0, 16);
  }

  /**
   * Extracts the raw AOTUC1... token (or credential serial) from either a raw string
   * or a full verification URL (e.g. https://.../?verify=AOTUC1...).
   */
  static extractQrToken(rawInput) {
    if (!rawInput || typeof rawInput !== 'string') return '';
    const trimmed = rawInput.trim();
    if (!trimmed) return '';

    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      try {
        const url = new URL(trimmed);
        const fromQuery = url.searchParams.get('verify') || url.searchParams.get('code');
        if (fromQuery) return decodeURIComponent(fromQuery).trim();
        const pathParts = url.pathname.split('/').filter(Boolean);
        const lastSeg = pathParts[pathParts.length - 1];
        if (lastSeg && lastSeg.startsWith('AOTUC1.')) {
          return decodeURIComponent(lastSeg).trim();
        }
      } catch (_) {}
    }

    const match = trimmed.match(/(AOTUC1\.[A-Za-z0-9_.\-]+)/);
    if (match) return match[1];

    return trimmed;
  }

  /**
   * Builds the full scannable verification URL for a signed QR payload so scanning the
   * QR code with a standard camera or inspector device opens the secure verification sheet.
   */
  static buildVerificationUrl(qrPayload, baseUrl = PUBLIC_VERIFICATION_BASE_URL) {
    const cleanBase = String(baseUrl || PUBLIC_VERIFICATION_BASE_URL).replace(/\/+$/, '');
    return `${cleanBase}/?verify=${encodeURIComponent(qrPayload)}`;
  }

  /**
   * Signs a credential payload using the backend Ed25519 private key.
   * Produces a compact, tamper-resistant QR string.
   */
  static signCredential({
    credentialId,
    type,
    targetId,
    issuedAt,
    expiresAt,
    dataHash = null,
  }) {
    const keys = initializeKeys();

    const iatSec = Math.floor(new Date(issuedAt).getTime() / 1000);
    const expSec = Math.floor(new Date(expiresAt).getTime() / 1000);

    const cleanHash =
      dataHash && typeof dataHash === 'string' && /^[a-f0-9]{8,64}$/i.test(dataHash.trim())
        ? dataHash.trim().toLowerCase()
        : null;

    // 1. Canonical data string to sign
    const canonicalString = cleanHash
      ? `${keys.keyId}:${credentialId}:${type}:${targetId}:${iatSec}:${expSec}:${cleanHash}`
      : `${keys.keyId}:${credentialId}:${type}:${targetId}:${iatSec}:${expSec}`;
    const dataBuffer = Buffer.from(canonicalString, 'utf8');

    // 2. Compute 64-byte Ed25519 signature
    const signature = crypto.sign(null, dataBuffer, keys.privateKey);
    const signatureBase64Url = signature.toString('base64url');

    // 3. Compact serialized QR payload
    const qrPayload = cleanHash
      ? `AOTUC1.${keys.keyId}.${credentialId}.${type}.${targetId}.${iatSec}.${expSec}.${cleanHash}.${signatureBase64Url}`
      : `AOTUC1.${keys.keyId}.${credentialId}.${type}.${targetId}.${iatSec}.${expSec}.${signatureBase64Url}`;

    return {
      keyId: keys.keyId,
      signature: signatureBase64Url,
      qrPayload,
      verificationUrl: this.buildVerificationUrl(qrPayload),
      canonicalString,
      dataHash: cleanHash,
    };
  }

  /**
   * Verifies an Ed25519 signed QR payload using the public key.
   * Accepts both raw AOTUC1... payloads and full verification URLs.
   */
  static verifyQrPayload(qrInput) {
    const qrString = this.extractQrToken(qrInput);

    if (!qrString || !qrString.startsWith('AOTUC1.')) {
      return {
        isValid: false,
        isExpired: false,
        code: 'UNRECOGNIZED_FORMAT',
        reason: 'Format de QR code AOTUC non reconnu.',
      };
    }

    const parts = qrString.split('.');
    if (parts.length !== 8 && parts.length !== 9) {
      return {
        isValid: false,
        isExpired: false,
        code: 'INVALID_STRUCTURE',
        reason: 'Structure du QR code invalide.',
      };
    }

    let keyId;
    let credentialId;
    let type;
    let targetId;
    let iatSecStr;
    let expSecStr;
    let dataHash = null;
    let signatureBase64Url;

    if (parts.length === 9) {
      [, keyId, credentialId, type, targetId, iatSecStr, expSecStr, dataHash, signatureBase64Url] =
        parts;
    } else {
      [, keyId, credentialId, type, targetId, iatSecStr, expSecStr, signatureBase64Url] = parts;
    }

    const keys = initializeKeys();

    if (!KNOWN_KEY_IDS.has(keyId) && keyId !== keys.keyId) {
      return {
        isValid: false,
        isExpired: false,
        code: 'UNKNOWN_KEY_ID',
        reason: `Clé publique inconnue (${keyId}). Une synchronisation est nécessaire.`,
      };
    }

    const canonicalString = dataHash
      ? `${keyId}:${credentialId}:${type}:${targetId}:${iatSecStr}:${expSecStr}:${dataHash}`
      : `${keyId}:${credentialId}:${type}:${targetId}:${iatSecStr}:${expSecStr}`;
    const dataBuffer = Buffer.from(canonicalString, 'utf8');

    let isSignatureValid = false;
    try {
      const signatureBuffer = Buffer.from(signatureBase64Url, 'base64url');
      if (signatureBuffer.length === 64) {
        isSignatureValid = crypto.verify(null, dataBuffer, keys.publicKey, signatureBuffer);
      }
    } catch (_) {
      isSignatureValid = false;
    }

    const expSec = parseInt(expSecStr, 10);
    const iatSec = parseInt(iatSecStr, 10);
    const nowSec = Math.floor(Date.now() / 1000);
    const isExpired = Number.isFinite(expSec) ? nowSec > expSec : true;

    const parsedPayload = {
      keyId,
      credentialId,
      type,
      targetId,
      dataHash,
      issuedAt: Number.isFinite(iatSec) ? new Date(iatSec * 1000).toISOString() : null,
      expiresAt: Number.isFinite(expSec) ? new Date(expSec * 1000).toISOString() : null,
    };

    if (!isSignatureValid) {
      return {
        isValid: false,
        isExpired,
        code: 'SIGNATURE_MISMATCH',
        reason: 'Signature cryptographique altérée ou contrefaite ! Titre non authentique.',
        parsedParts: {
          ...parsedPayload,
          signatureBase64Url,
          rawToken: qrString,
          partCount: parts.length,
        },
      };
    }

    return {
      isValid: true,
      isExpired,
      code: isExpired ? 'EXPIRED' : 'VALID',
      reason: isExpired
        ? 'Titre expiré.'
        : 'Signature cryptographique AOTUC valide et authentique.',
      payload: parsedPayload,
    };
  }

  /**
   * Returns public key metadata for distribution to mobile inspector devices.
   */
  static getPublicKeys() {
    const keys = initializeKeys();
    return [
      {
        keyId: keys.keyId,
        algorithm: 'Ed25519',
        publicKeyPem: keys.publicKey,
        validFrom: keys.createdAt,
        issuer: 'Autorité Organisatrice des Transports Urbains de Conakry (AOTUC)',
      },
    ];
  }

  static getActivePublicKeys() {
    return this.getPublicKeys();
  }
}

export default CryptoSignatureService;
