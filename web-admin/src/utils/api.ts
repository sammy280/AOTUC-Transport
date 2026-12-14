import { getRegisteredDeviceId } from './offlineStore';

/**
 * Centralized API URL & Auth Token Helper for Web Admin.
 *
 * Canonical Convention:
 * - `getApiBaseUrl()` always returns the backend ORIGIN ONLY (e.g. `https://backend.example.com` or `''` for same-origin proxy),
 *   automatically stripping any trailing `/`, `/api/v1`, or `/api` from `VITE_API_URL`.
 * - `buildApiUrl(path)` ensures the path begins with a single `/api/v1/` prefix and never duplicates `/api/v1/api/v1`.
 */
export function normalizeBaseOrigin(rawBaseUrl?: string | null): string {
  if (typeof rawBaseUrl !== 'string') return '';
  let cleaned = rawBaseUrl.trim();
  if (!cleaned) return '';

  // Strip trailing slashes
  cleaned = cleaned.replace(/\/+$/, '');

  // Repeatedly strip any trailing `/api/v1` or `/api` from the configured base URL
  while (/\/api(\/v1)?$/i.test(cleaned)) {
    cleaned = cleaned.replace(/\/api(\/v1)?$/i, '').replace(/\/+$/, '');
  }

  return cleaned;
}

export function getApiBaseUrl(overrideEnvUrl?: string): string {
  const envUrl =
    overrideEnvUrl !== undefined
      ? overrideEnvUrl
      : (import.meta as any).env?.VITE_API_URL;
  return normalizeBaseOrigin(envUrl);
}

export function buildApiUrl(path: string, overrideEnvUrl?: string): string {
  const base = getApiBaseUrl(overrideEnvUrl);
  let cleanPath = String(path || '').trim();

  if (!cleanPath.startsWith('/')) {
    cleanPath = `/${cleanPath}`;
  }

  // Collapse any accidental duplicate `/api/v1/api/v1` or `/api/api/v1` prefixes
  cleanPath = cleanPath.replace(/^(\/api(\/v1)?)+(?=\/|$)/i, '/api/v1');

  // Ensure API paths always begin with `/api/v1`
  if (!cleanPath.startsWith('/api/v1')) {
    cleanPath = `/api/v1${cleanPath}`;
  }

  return `${base}${cleanPath}`;
}

export function getStoredAuthToken(): string | null {
  if (typeof window === 'undefined') return null;
  const expiryRaw = localStorage.getItem('aotuc_session_expires_at');
  if (expiryRaw) {
    const expiryMs = Number(expiryRaw);
    if (Number.isFinite(expiryMs) && expiryMs > 0 && Date.now() > expiryMs && !sessionStorage.getItem('aotuc_session_active')) {
      clearStoredAuthSession();
      return null;
    }
  }
  const token =
    sessionStorage.getItem('aotuc_auth_token') ||
    localStorage.getItem('aotuc_auth_token');
  if (!token || token === 'session-token' || token === 'mock-jwt-token-aotuc-2026') {
    return null;
  }
  return token;
}

export function getAuthHeaders(extraHeaders: Record<string, string> = {}): Record<string, string> {
  const token = getStoredAuthToken();
  return {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...extraHeaders,
  };
}

export function getStoredRefreshToken(): string | null {
  if (typeof window === 'undefined') return null;
  const refresh =
    sessionStorage.getItem('aotuc_refresh_token') ||
    localStorage.getItem('aotuc_refresh_token');
  return refresh && refresh.trim() ? refresh.trim() : null;
}

export function getStoredAuthUser(): any | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem('aotuc_user') || localStorage.getItem('aotuc_user');
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

export function storeAuthToken(token: string, persistToLocalStorage = true): void {
  if (typeof window === 'undefined') return;
  sessionStorage.setItem('aotuc_auth_token', token);
  if (persistToLocalStorage) {
    localStorage.setItem('aotuc_auth_token', token);
  }
}

export function storeRefreshToken(refreshToken: string, persistToLocalStorage = true): void {
  if (typeof window === 'undefined' || !refreshToken) return;
  sessionStorage.setItem('aotuc_refresh_token', refreshToken);
  if (persistToLocalStorage) {
    localStorage.setItem('aotuc_refresh_token', refreshToken);
  }
}

export function clearStoredAuthSession(): void {
  if (typeof window === 'undefined') return;
  sessionStorage.removeItem('aotuc_session_active');
  sessionStorage.removeItem('aotuc_user');
  sessionStorage.removeItem('aotuc_auth_token');
  sessionStorage.removeItem('aotuc_refresh_token');
  sessionStorage.removeItem('aotuc_is_offline_session');
  sessionStorage.removeItem('aotuc_current_tab');
  localStorage.removeItem('aotuc_auth_token');
  localStorage.removeItem('aotuc_refresh_token');
  localStorage.removeItem('aotuc_user');
  localStorage.removeItem('aotuc_session_expires_at');
}

export function decodeJwtExpirationSeconds(token: string | null): number | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const json = atob(padded);
    const payload = JSON.parse(json);
    return typeof payload?.exp === 'number' ? payload.exp : null;
  } catch (_) {
    return null;
  }
}

export function isJwtExpiringSoon(token: string | null, bufferSeconds = 1800): boolean {
  const exp = decodeJwtExpirationSeconds(token);
  if (!exp) return false;
  const nowSeconds = Math.floor(Date.now() / 1000);
  return exp - nowSeconds <= bufferSeconds;
}

let inFlightRefreshPromise: Promise<string | null> | null = null;
let nativeFetchRef: typeof window.fetch | null = null;

/**
 * Single-flight refresh token exchange: prevents duplicate rotation requests when
 * multiple UI widgets or browser tabs refresh simultaneously.
 */
export async function refreshAuthSessionOnce(forceLogoutOnInvalid?: () => void): Promise<string | null> {
  if (typeof window === 'undefined') return null;
  if (inFlightRefreshPromise) return inFlightRefreshPromise;

  const refreshToken = getStoredRefreshToken();
  if (!refreshToken) return null;

  const fetchImpl = nativeFetchRef || window.fetch.bind(window);

  inFlightRefreshPromise = (async () => {
    try {
      const deviceId = getRegisteredDeviceId();
      const res = await fetchImpl(buildApiUrl('/api/v1/auth/refresh'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Device-Id': deviceId,
        },
        body: JSON.stringify({ refreshToken, deviceId }),
      });

      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          clearStoredAuthSession();
          if (forceLogoutOnInvalid) forceLogoutOnInvalid();
        }
        return null;
      }

      const body = await res.json().catch(() => null);
      const nextAccess = body?.data?.accessToken;
      const nextRefresh = body?.data?.refreshToken;
      const expiresInSeconds = Number(body?.data?.expiresInSeconds) || 8 * 3600;

      if (!nextAccess) return null;

      storeAuthToken(nextAccess, true);
      if (nextRefresh) {
        storeRefreshToken(nextRefresh, true);
      }
      sessionStorage.setItem('aotuc_session_active', 'true');
      localStorage.setItem(
        'aotuc_session_expires_at',
        String(Date.now() + Math.max(4 * 3600, expiresInSeconds) * 1000)
      );

      return nextAccess;
    } catch (_) {
      // Transient network / offline error: keep existing local session intact
      return null;
    } finally {
      inFlightRefreshPromise = null;
    }
  })();

  return inFlightRefreshPromise;
}

let isAuthInterceptorInstalled = false;

/**
 * Installs a transparent fetch wrapper for AOTUC API calls so expiring tokens are
 * refreshed proactively and transient 401 token expirations retry once seamlessly.
 */
export function installAuthFetchInterceptor(onSessionExpired?: () => void): void {
  if (typeof window === 'undefined' || isAuthInterceptorInstalled) return;
  isAuthInterceptorInstalled = true;
  nativeFetchRef = window.fetch.bind(window);
  const rawFetch = nativeFetchRef;

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
    const isApiRequest =
      urlStr.includes('/api/v1/') &&
      !urlStr.includes('/api/v1/auth/login') &&
      !urlStr.includes('/api/v1/auth/refresh') &&
      !urlStr.includes('/api/v1/auth/logout') &&
      !urlStr.includes('/api/v1/verification/');

    if (!isApiRequest) {
      return rawFetch(input, init);
    }

    let currentToken = getStoredAuthToken();
    const hasRefresh = Boolean(getStoredRefreshToken());
    if (currentToken && hasRefresh && isJwtExpiringSoon(currentToken, 900) && navigator.onLine) {
      const refreshed = await refreshAuthSessionOnce(onSessionExpired);
      if (refreshed) {
        currentToken = refreshed;
      }
    }

    const withAuthHeaders = (tokenToUse: string | null): RequestInit | undefined => {
      if (!tokenToUse) return init;
      const existingAuth =
        (init?.headers instanceof Headers
          ? init.headers.get('Authorization')
          : Array.isArray(init?.headers)
          ? init.headers.find(([k]) => k.toLowerCase() === 'authorization')?.[1]
          : (init?.headers as Record<string, string> | undefined)?.Authorization ||
            (init?.headers as Record<string, string> | undefined)?.authorization) || null;
      if (!existingAuth) return init;
      const nextHeaders = new Headers(init?.headers || {});
      nextHeaders.set('Authorization', `Bearer ${tokenToUse}`);
      if (!nextHeaders.has('X-Device-Id')) {
        nextHeaders.set('X-Device-Id', getRegisteredDeviceId());
      }
      return { ...init, headers: nextHeaders };
    };

    const response = await rawFetch(input, withAuthHeaders(currentToken));

    if ((response.status === 401 || response.status === 403) && typeof window !== 'undefined') {
      try {
        const clonedAuth = response.clone();
        const errBody = await clonedAuth.json();
        if (errBody?.code === 'DEVICE_REVOKED' || errBody?.code === 'DEVICE_IDENTITY_MISMATCH') {
          window.dispatchEvent(
            new CustomEvent('aotuc:device-revoked', {
              detail: { code: errBody.code, message: errBody.message },
            })
          );
          if (errBody.code === 'DEVICE_REVOKED') {
            clearStoredAuthSession();
            if (onSessionExpired) onSessionExpired();
            return response;
          }
        }
      } catch (_) {}
    }

    if (response.status === 503 && typeof window !== 'undefined') {
      try {
        const cloned = response.clone();
        const body = await cloned.json();
        if (body?.code === 'MAINTENANCE_MODE') {
          window.dispatchEvent(
            new CustomEvent('aotuc:maintenance-changed', {
              detail: body.maintenance || body.details?.maintenance || {
                isEnabled: true,
                status: 'MAINTENANCE',
                message: body.message,
              },
            })
          );
        }
      } catch (_) {
        // Non-JSON 503
      }
    }

    if (response.status === 401 && hasRefresh && navigator.onLine) {
      const refreshed = await refreshAuthSessionOnce(onSessionExpired);
      if (refreshed) {
        return rawFetch(input, withAuthHeaders(refreshed));
      }
    }

    return response;
  };
}

export async function parseApiResponse<T = any>(response: Response): Promise<T | null> {
  try {
    return (await response.json()) as T;
  } catch (_) {
    return null;
  }
}

export interface PublicMaintenanceStatus {
  isEnabled: boolean;
  status: 'OPERATIONAL' | 'MAINTENANCE';
  message?: string | null;
  reason?: string | null;
  startedAt?: string | null;
  expiresAt?: string | null;
}

export async function fetchPublicMaintenanceStatus(timeoutMs = 5000): Promise<PublicMaintenanceStatus | null> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;
  const fetchImpl =
    nativeFetchRef ||
    (typeof window !== 'undefined' && window.fetch ? window.fetch.bind(window) : fetch);
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetchImpl(buildApiUrl('/api/v1/system/maintenance-status'), {
      method: 'GET',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      signal: controller?.signal,
    });
    if (!res.ok) return null;
    const json = await res.json().catch(() => null);
    return (json?.data as PublicMaintenanceStatus) || null;
  } catch (_) {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export type BackendAvailabilityStatus = 'ONLINE' | 'BACKEND_UNAVAILABLE' | 'OFFLINE';

export interface BackendAvailabilityResult {
  status: BackendAvailabilityStatus;
  reachable: boolean;
  httpStatus: number | null;
  networkError?: boolean;
}

/**
 * Probes `/api/v1/health` directly to distinguish:
 * - true device offline (`navigator.onLine === false`)
 * - healthy backend (`ONLINE`)
 * - device online but backend unreachable / 503 suspended / CORS failure (`BACKEND_UNAVAILABLE`).
 */
export async function checkBackendAvailability(timeoutMs = 7000): Promise<BackendAvailabilityResult> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { status: 'OFFLINE', reachable: false, httpStatus: null };
  }

  const fetchImpl =
    nativeFetchRef ||
    (typeof window !== 'undefined' && window.fetch ? window.fetch.bind(window) : fetch);
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  try {
    const response = await fetchImpl(buildApiUrl('/api/v1/health'), {
      method: 'GET',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      signal: controller?.signal,
    });

    if (response.ok) {
      return { status: 'ONLINE', reachable: true, httpStatus: response.status };
    }

    return {
      status: 'BACKEND_UNAVAILABLE',
      reachable: false,
      httpStatus: response.status,
    };
  } catch (_) {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { status: 'OFFLINE', reachable: false, httpStatus: null, networkError: true };
    }
    return {
      status: 'BACKEND_UNAVAILABLE',
      reachable: false,
      httpStatus: null,
      networkError: true,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Normalizes legacy `/api/v1/documents/:id/view` URLs to `/api/v1/documents/:id/stream`.
 */
export function normalizeDocumentApiPath(rawUrl?: string | null): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  return trimmed.replace(/(\/api\/v1\/documents\/[^/?#]+)\/view(\?.*)?$/i, '$1/stream$2');
}

/**
 * Fetches an authenticated image/document resource into a Blob URL (or passes through data:/blob: URLs).
 */
export async function fetchAuthenticatedMediaUrl(
  rawUrl?: string | null,
  signal?: AbortSignal
): Promise<{ url: string | null; revoke?: () => void }> {
  const normalized = normalizeDocumentApiPath(rawUrl);
  if (!normalized) return { url: null };
  if (normalized.startsWith('data:') || normalized.startsWith('blob:')) {
    return { url: normalized };
  }

  const isBackendApiPath =
    normalized.startsWith('/api/') ||
    /^https?:\/\/[^/]+\/api\//i.test(normalized);

  if (!isBackendApiPath) {
    return { url: normalized };
  }

  const targetUrl = normalized.startsWith('/api/') ? buildApiUrl(normalized) : normalized;
  const token = getStoredAuthToken();
  const res = await fetch(targetUrl, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    signal,
  });
  if (!res.ok) {
    return { url: null };
  }
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  return {
    url: objectUrl,
    revoke: () => URL.revokeObjectURL(objectUrl),
  };
}

export interface EncodedPhotoPayload {
  originalName: string;
  mimeType: string;
  base64Data: string;
  previewUrl: string;
  dataUrl: string;
  sizeBytes: number;
}

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
]);

function inferExtensionFromName(name: string): string {
  const match = String(name || '').toLowerCase().match(/\.([a-z0-9]+)$/);
  return match ? match[1] : '';
}

function normalizeClientMimeType(file: File): string {
  const rawType = String(file.type || '').trim().toLowerCase();
  if (rawType === 'image/jpg') return 'image/jpeg';
  if (rawType) return rawType;
  const ext = inferExtensionFromName(file.name);
  if (ext === 'pdf') return 'application/pdf';
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'heic' || ext === 'heif') return `image/${ext}`;
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  return '';
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(`Impossible de lire le fichier "${file.name}".`));
    reader.readAsDataURL(file);
  });
}

async function compressImageDataUrlWithCanvas(
  file: File,
  rawDataUrl: string,
  maxDimension = 1400,
  targetMaxBytes = 900 * 1024
): Promise<{ dataUrl: string; mimeType: string; sizeBytes: number } | null> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return null;
  const canvas = document.createElement('canvas');
  if (!canvas || typeof canvas.getContext !== 'function') return null;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const objectUrl = typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
    ? URL.createObjectURL(file)
    : null;

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Impossible de décoder l image sélectionnée.'));
      el.src = objectUrl || rawDataUrl;
    });

    const srcW = img.naturalWidth || img.width || 0;
    const srcH = img.naturalHeight || img.height || 0;
    if (srcW <= 0 || srcH <= 0) return null;

    const scale = Math.min(1, maxDimension / Math.max(srcW, srcH));
    canvas.width = Math.max(1, Math.round(srcW * scale));
    canvas.height = Math.max(1, Math.round(srcH * scale));
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    let quality = 0.82;
    let outUrl = canvas.toDataURL('image/jpeg', quality);
    let approxBytes = Math.floor((outUrl.length - 'data:image/jpeg;base64,'.length) * 0.75);
    for (const nextQuality of [0.7, 0.58]) {
      if (approxBytes <= targetMaxBytes) break;
      quality = nextQuality;
      outUrl = canvas.toDataURL('image/jpeg', quality);
      approxBytes = Math.floor((outUrl.length - 'data:image/jpeg;base64,'.length) * 0.75);
    }
    return { dataUrl: outUrl, mimeType: 'image/jpeg', sizeBytes: approxBytes };
  } finally {
    if (objectUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(objectUrl);
    }
  }
}

export async function computeSha256HexFromDataUrl(dataUrlOrBase64: string): Promise<string | null> {
  try {
    if (typeof crypto === 'undefined' || !crypto.subtle) return null;
    const raw = String(dataUrlOrBase64 || '').trim();
    const commaIdx = raw.indexOf(',');
    const b64 = commaIdx >= 0 ? raw.slice(commaIdx + 1) : raw;
    if (!b64) return null;
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  } catch (_) {
    return null;
  }
}

/**
 * Compresses an existing Data URL strictly in memory for HTTP transport without mutating
 * the original file persisted in IndexedDB.
 */
export async function optimizeImageDataUrlForTransport(
  rawDataUrl: string,
  {
    maxDimension = 1200,
    targetMaxBytes = 380 * 1024,
  }: { maxDimension?: number; targetMaxBytes?: number } = {}
): Promise<{ dataUrl: string; mimeType: string; sizeBytes: number; fileHashSha256: string | null } | null> {
  if (!rawDataUrl || typeof document === 'undefined' || typeof Image === 'undefined') return null;
  const normalized = rawDataUrl.trim();
  if (!normalized.startsWith('data:image/')) return null;

  const canvas = document.createElement('canvas');
  if (!canvas || typeof canvas.getContext !== 'function') return null;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Décodage image impossible.'));
    el.src = normalized;
  });

  const srcW = img.naturalWidth || img.width || 0;
  const srcH = img.naturalHeight || img.height || 0;
  if (srcW <= 0 || srcH <= 0) return null;

  const scale = Math.min(1, maxDimension / Math.max(srcW, srcH));
  canvas.width = Math.max(1, Math.round(srcW * scale));
  canvas.height = Math.max(1, Math.round(srcH * scale));
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  let outUrl = canvas.toDataURL('image/jpeg', 0.78);
  let approxBytes = Math.floor((outUrl.length - 'data:image/jpeg;base64,'.length) * 0.75);
  for (const nextQuality of [0.66, 0.54]) {
    if (approxBytes <= targetMaxBytes) break;
    outUrl = canvas.toDataURL('image/jpeg', nextQuality);
    approxBytes = Math.floor((outUrl.length - 'data:image/jpeg;base64,'.length) * 0.75);
  }
  const fileHashSha256 = await computeSha256HexFromDataUrl(outUrl);
  return { dataUrl: outUrl, mimeType: 'image/jpeg', sizeBytes: approxBytes, fileHashSha256 };
}

/**
 * Validates, resizes/compresses oversized browser camera/gallery photos cleanly,
 * and emits an upload-ready payload without corrupting or oversized-rejecting mobile photos.
 */
export async function prepareUploadDocumentFile(
  file: File,
  { allowPdf = true, maxDimension = 1400 }: { allowPdf?: boolean; maxDimension?: number } = {}
): Promise<EncodedPhotoPayload> {
  const mimeType = normalizeClientMimeType(file);
  const maxRawBytes = 15 * 1024 * 1024;
  const maxFinalBytes = 5 * 1024 * 1024;

  if (file.size <= 0) {
    throw new Error(`Le fichier "${file.name}" est vide.`);
  }
  if (file.size > maxRawBytes) {
    throw new Error('Le fichier sélectionné est trop volumineux (max 15 Mo avant compression).');
  }

  const isPdf = mimeType === 'application/pdf';
  if (isPdf) {
    if (!allowPdf) {
      throw new Error('Format non autorisé. Veuillez sélectionner une image JPEG ou PNG.');
    }
    if (file.size > maxFinalBytes) {
      throw new Error('Le document PDF dépasse la taille maximale autorisée (5 Mo).');
    }
    const dataUrl = await readFileAsDataUrl(file);
    const parts = dataUrl.split(',');
    if (parts.length < 2 || !parts[1]) {
      throw new Error(`Impossible de lire le document "${file.name}".`);
    }
    return {
      originalName: file.name || 'document.pdf',
      mimeType: 'application/pdf',
      base64Data: parts[1],
      previewUrl: dataUrl,
      dataUrl,
      sizeBytes: file.size,
    };
  }

  if (mimeType && !ALLOWED_IMAGE_MIME_TYPES.has(mimeType)) {
    throw new Error(
      allowPdf
        ? 'Format non autorisé. Veuillez sélectionner une image JPEG/PNG ou un PDF.'
        : 'Format de photo non autorisé. Veuillez sélectionner une image JPEG ou PNG.'
    );
  }

  const rawDataUrl = await readFileAsDataUrl(file);
  const needsTranscodeOrResize =
    file.size > 450 * 1024 ||
    !['image/jpeg', 'image/png'].includes(mimeType);

  let finalDataUrl = rawDataUrl;
  let finalMime = ['image/jpeg', 'image/png'].includes(mimeType) ? mimeType : 'image/jpeg';
  let finalSize = file.size;

  if (needsTranscodeOrResize) {
    try {
      const compressed = await compressImageDataUrlWithCanvas(file, rawDataUrl, maxDimension, 450 * 1024);
      if (compressed && compressed.dataUrl.startsWith('data:image/jpeg;base64,')) {
        finalDataUrl = compressed.dataUrl;
        finalMime = 'image/jpeg';
        finalSize = compressed.sizeBytes;
      } else if (!['image/jpeg', 'image/png'].includes(mimeType)) {
        throw new Error('Format d image non supporté par ce navigateur. Utilisez JPEG ou PNG.');
      }
    } catch (err: any) {
      if (!['image/jpeg', 'image/png'].includes(mimeType) || file.size > maxFinalBytes) {
        throw new Error(err?.message || 'Impossible de préparer l image sélectionnée. Veuillez choisir une image JPEG ou PNG.');
      }
    }
  }

  if (finalSize > maxFinalBytes) {
    throw new Error('La photo dépasse la taille maximale autorisée (5 Mo) même après compression.');
  }

  const parts = finalDataUrl.split(',');
  if (parts.length < 2 || !parts[1]) {
    throw new Error(`Impossible de lire l image "${file.name}".`);
  }

  const normalizedName =
    finalMime === 'image/jpeg' && !/\.(jpe?g)$/i.test(file.name || '')
      ? `${(file.name || 'photo').replace(/\.[^.]+$/, '')}.jpg`
      : file.name || 'photo.jpg';

  return {
    originalName: normalizedName,
    mimeType: finalMime,
    base64Data: parts[1],
    previewUrl: finalDataUrl,
    dataUrl: finalDataUrl,
    sizeBytes: finalSize,
  };
}

/**
 * Encodes selected browser image files to base64 payloads compatible with backend field/document APIs.
 */
export async function readFilesAsEncodedPhotos(
  files: FileList | File[],
  maxFiles = 8
): Promise<EncodedPhotoPayload[]> {
  const list = Array.from(files || []).slice(0, maxFiles);
  const results: EncodedPhotoPayload[] = [];

  for (const file of list) {
    const mime = normalizeClientMimeType(file);
    if (!mime.startsWith('image/') && !/\.(jpe?g|png|webp|heic|heif)$/i.test(file.name || '')) {
      continue;
    }
    const prepared = await prepareUploadDocumentFile(file, { allowPdf: false });
    results.push(prepared);
  }

  return results;
}
