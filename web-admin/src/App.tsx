import React, { useState } from 'react';
import {
  UserContext,
  RoleType,
  NotificationItem,
  ToastMessage,
  NotificationCategory,
  NotificationPriority,
} from './types';
import Navbar from './components/Navbar';
import Sidebar from './components/Sidebar';
import DashboardOverview from './features/dashboard/DashboardOverview';
import ValidationQueue from './features/validation/ValidationQueue';
import NetworkMapView from './features/mapping/NetworkMapView';
import BadgeLicenceCenter from './features/badges/BadgeLicenceCenter';
import TicketingLedgerView from './features/ticketing/TicketingLedgerView';
import RegistrationDesk from './features/enrolment/RegistrationDesk';
import AuditSecurityLogView from './features/audit/AuditSecurityLogView';
import UserManagementView from './features/users/UserManagementView';
import FieldOperationsView from './features/field/FieldOperationsView';
import UnionManagementView from './features/unions/UnionManagementView';
import AuthorityManagementView from './features/authorities/AuthorityManagementView';
import ITManagementView from './features/it/ITManagementView';
import MessagingView from './features/chat/MessagingView';
import ToastContainer from './components/ToastContainer';
import LoginView, { buildUserContextFromApiUser } from './features/auth/LoginView';
import AccessDenied from './components/AccessDenied';
import PublicVerificationView from './features/verification/PublicVerificationView';
import MaintenanceScreen from './components/MaintenanceScreen';
import { isTabAllowed, getDefaultTab } from './utils/permissions';
import {
  buildApiUrl,
  getStoredAuthToken,
  getStoredRefreshToken,
  storeAuthToken,
  storeRefreshToken,
  clearStoredAuthSession,
  isJwtExpiringSoon,
  refreshAuthSessionOnce,
  installAuthFetchInterceptor,
  fetchPublicMaintenanceStatus,
  checkBackendAvailability,
  PublicMaintenanceStatus,
} from './utils/api';
import { useTheme } from './context/ThemeContext';
import {
  isCurrentSessionOffline,
  clearActiveOfflineSession,
  enrollUserForOfflineAuth,
} from './utils/offlineAuthService';
import { getRegisteredDeviceId } from './utils/offlineStore';
import { syncManager } from './utils/offlineSyncManager';

export function isOfflinePlaceholderToken(token?: string | null): boolean {
  return Boolean(token && String(token).trim().startsWith('offline-token-'));
}

export async function revalidateOnlineSessionWithMe(params: {
  token: string | null;
  refreshToken: string | null;
  fallbackUser: UserContext;
  isOnline: () => boolean;
  fetchImpl?: typeof fetch;
  refreshFn?: () => Promise<string | null>;
}): Promise<
  | { status: 'VERIFIED'; user: UserContext; accessToken: string }
  | { status: 'UNAUTHORIZED' }
  | { status: 'OFFLINE_TOKEN_REJECTED' }
  | { status: 'UNAVAILABLE' }
> {
  const {
    token,
    refreshToken,
    fallbackUser,
    isOnline,
    fetchImpl = fetch,
    refreshFn,
  } = params;

  let activeToken = token && !isOfflinePlaceholderToken(token) ? token : null;
  if (!activeToken && refreshToken && isOnline() && refreshFn) {
    const rotated = await refreshFn();
    if (rotated && !isOfflinePlaceholderToken(rotated)) {
      activeToken = rotated;
    }
  }

  if (!activeToken || isOfflinePlaceholderToken(activeToken)) {
    return { status: 'OFFLINE_TOKEN_REJECTED' };
  }

  try {
    let res = await fetchImpl(buildApiUrl('/api/v1/auth/me'), {
      headers: { Authorization: `Bearer ${activeToken}` },
    });

    if (res.status === 401 && refreshToken && isOnline() && refreshFn) {
      const refreshed = await refreshFn();
      if (refreshed && !isOfflinePlaceholderToken(refreshed)) {
        activeToken = refreshed;
        res = await fetchImpl(buildApiUrl('/api/v1/auth/me'), {
          headers: { Authorization: `Bearer ${activeToken}` },
        });
      }
    }

    if (res.status === 401) {
      return { status: 'UNAUTHORIZED' };
    }

    if (!res.ok) {
      return { status: 'UNAVAILABLE' };
    }

    const body = await res.json().catch(() => null);
    const apiUser = body?.data?.user || body?.data;
    if (!apiUser || !apiUser.id) {
      return { status: 'UNAVAILABLE' };
    }

    return {
      status: 'VERIFIED',
      user: buildUserContextFromApiUser(apiUser, fallbackUser),
      accessToken: activeToken,
    };
  } catch {
    return { status: 'UNAVAILABLE' };
  }
}

export function resolveRestoredTabAfterOnlineVerification(params: {
  verifiedRole: RoleType;
  previousRole: RoleType;
  currentTab: string;
  wasOfflineSession: boolean;
}): string {
  const { verifiedRole, previousRole, currentTab, wasOfflineSession } = params;
  if (wasOfflineSession) {
    return getDefaultTab(verifiedRole, false);
  }
  if (!isTabAllowed(verifiedRole, currentTab, false)) {
    return getDefaultTab(verifiedRole, false);
  }
  if (verifiedRole !== previousRole && currentTab === getDefaultTab(previousRole, false)) {
    return getDefaultTab(verifiedRole, false);
  }
  return currentTab;
}

const INITIAL_NOTIFICATIONS: NotificationItem[] = [
  {
    id: 'notif-1',
    category: 'VALIDATION',
    priority: 'WARNING',
    title: 'Dossier en attente d approbation Niveau 3',
    message: 'Le dossier DOS-2026-00441 (Thierno Mamadou Bah) a été validé au Niveau 2 par le Chef de Service et attend votre décret final.',
    timestamp: 'Il y a 4 min',
    isRead: false,
    linkTab: 'validation',
  },
  {
    id: 'notif-2',
    category: 'SECURITY',
    priority: 'CRITICAL',
    title: 'Alerte Anti-Fraude : Auto-approbation bloquée',
    message: 'Un agent communal a tenté de valider son propre dossier d enrôlement à Matoto. Blocage strict 403 enregistré dans le journal d intégrité.',
    timestamp: 'Il y a 18 min',
    isRead: false,
    linkTab: 'audit',
  },
  {
    id: 'notif-3',
    category: 'SMS',
    priority: 'INFO',
    title: 'SMS Orange Guinée délivré au conducteur',
    message: 'Notification de mise à disposition du badge transmise avec succès au +224 622 11 22 33 (Réf: SMS-8419201).',
    timestamp: 'Il y a 35 min',
    isRead: false,
  },
  {
    id: 'notif-4',
    category: 'TICKETING',
    priority: 'SUCCESS',
    title: 'Encaissement Mobile Money reçu (20 000 GNF)',
    message: 'Vente de 10 tickets urbains via Orange Money (Réf OM-GN-98412) au guichet Kaloum. Écriture en partie double générée.',
    timestamp: 'Il y a 1h',
    isRead: true,
    linkTab: 'ticketing',
  },
];

export const App: React.FC = () => {
  const { setUser } = useTheme();

  // Strict Security Gate: The user MUST authenticate with a real JWT token to access the system
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(() => {
    const hasToken = getStoredAuthToken() !== null;
    const hasSession =
      sessionStorage.getItem('aotuc_session_active') === 'true' ||
      Boolean(localStorage.getItem('aotuc_user'));
    return hasSession && hasToken;
  });

  const [isOfflineSession, setIsOfflineSession] = useState<boolean>(() => {
    return isCurrentSessionOffline() || isOfflinePlaceholderToken(getStoredAuthToken());
  });
  const [offlineBackendRestored, setOfflineBackendRestored] = useState<boolean>(false);
  const [showOnlineRecoveryModal, setShowOnlineRecoveryModal] = useState<boolean>(false);
  const [recoveryPassword, setRecoveryPassword] = useState<string>('');
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const [isRecoveringOnline, setIsRecoveringOnline] = useState<boolean>(false);
  const [loginPrefill, setLoginPrefill] = useState<{
    identifier?: string;
    notice?: string | null;
  }>({});

  const [maintenanceState, setMaintenanceState] = useState<PublicMaintenanceStatus | null>(null);
  const [checkingMaintenance, setCheckingMaintenance] = useState(false);

  const refreshMaintenanceState = React.useCallback(async () => {
    setCheckingMaintenance(true);
    try {
      const status = await fetchPublicMaintenanceStatus();
      if (status) setMaintenanceState(status);
    } finally {
      setCheckingMaintenance(false);
    }
  }, []);

  // Public QR Code Verification Portal check (no login required for roadside checks)
  const [showPublicVerification, setShowPublicVerification] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const params = new URLSearchParams(window.location.search);
    return window.location.pathname.startsWith('/verify') || params.has('verify') || params.has('code');
  });

  const [verifyInitialCode] = useState<string>(() => {
    if (typeof window === 'undefined') return '';
    const params = new URLSearchParams(window.location.search);
    return params.get('verify') || params.get('code') || '';
  });

  const [currentUser, setCurrentUser] = useState<UserContext>(() => {
    const saved = sessionStorage.getItem('aotuc_user') || localStorage.getItem('aotuc_user');
    if (saved) {
      try {
        return JSON.parse(saved);
      } catch {
        // fallback
      }
    }
    return {
      id: 'usr-001',
      name: 'Mamadou Camara',
      role: 'DIRECTOR',
      roleLabel: 'Directeur Général AOTUC',
      communeName: 'Direction Générale (Conakry)',
      communeId: null,
      email: 'directeur@aotuc.test',
      phoneNumber: '+224 620 00 00 02',
    };
  });

  // Keep ThemeContext synchronized, keep active session refreshed (>= 4h+ lifetime & across F5 reloads),
  // and refresh profile (including avatarUrl) from PostgreSQL.
  React.useEffect(() => {
    installAuthFetchInterceptor(() => {
      clearActiveOfflineSession();
      clearStoredAuthSession();
      setIsOfflineSession(false);
      setUser(null);
      setIsAuthenticated(false);
    });

    const handleMaintenanceEvent = (ev: Event) => {
      const detail = (ev as CustomEvent<PublicMaintenanceStatus>).detail;
      if (detail) setMaintenanceState(detail);
    };
    const handleDeviceRevokedEvent = (ev: Event) => {
      const detail = (ev as CustomEvent<{ code?: string; message?: string }>).detail;
      if (detail?.message) {
        showToast('error', 'Appareil révoqué', detail.message);
      }
    };
    window.addEventListener('aotuc:maintenance-changed', handleMaintenanceEvent);
    window.addEventListener('aotuc:device-revoked', handleDeviceRevokedEvent);
    refreshMaintenanceState();

    const pollId = window.setInterval(() => {
      refreshMaintenanceState();
    }, 30000);

    return () => {
      window.removeEventListener('aotuc:maintenance-changed', handleMaintenanceEvent);
      window.removeEventListener('aotuc:device-revoked', handleDeviceRevokedEvent);
      window.clearInterval(pollId);
    };
  }, [setUser, refreshMaintenanceState]);

  React.useEffect(() => {
    if (!isAuthenticated || !currentUser?.id) {
      setUser(null);
      syncManager.setAgentUserId(null);
      return;
    }

    setUser(currentUser.id);
    syncManager.setAgentUserId(currentUser.id);

    const finalizeVerifiedOnlineSession = (verifiedUser: UserContext, wasOffline: boolean) => {
      sessionStorage.removeItem('aotuc_offline_session_active');
      sessionStorage.removeItem('aotuc_is_offline_session');
      sessionStorage.removeItem('aotuc_offline_user');
      sessionStorage.setItem('aotuc_session_active', 'true');
      sessionStorage.setItem('aotuc_user', JSON.stringify(verifiedUser));
      localStorage.setItem('aotuc_user', JSON.stringify(verifiedUser));

      if (wasOffline) {
        setIsOfflineSession(false);
        setOfflineBackendRestored(false);
        setShowOnlineRecoveryModal(false);
      }

      setCurrentTab((prevTab) => {
        const nextTab = resolveRestoredTabAfterOnlineVerification({
          verifiedRole: verifiedUser.role,
          previousRole: currentUser.role,
          currentTab: prevTab,
          wasOfflineSession: wasOffline,
        });
        sessionStorage.setItem('aotuc_current_tab', nextTab);
        return nextTab;
      });

      setCurrentUser(verifiedUser);
      setUser(verifiedUser.id);
      syncManager.setAgentUserId(verifiedUser.id);
      if (wasOffline) {
        showToast(
          'success',
          'Session en ligne rétablie',
          `Accès complet restauré pour ${verifiedUser.name} (${verifiedUser.roleLabel}). Vos dossiers hors ligne locaux sont conservés.`
        );
      }
    };

    if (isOfflineSession) {
      let cancelledOffline = false;

      const probeAndRecoverOnline = async () => {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          setOfflineBackendRestored(false);
          return;
        }
        const health = await checkBackendAvailability(5000);
        if (cancelledOffline) return;
        if (health.status !== 'ONLINE') {
          setOfflineBackendRestored(false);
          return;
        }

        // Attempt silent recovery ONLY if a real non-offline JWT/refreshToken exists and validates against /auth/me
        const storedToken = getStoredAuthToken();
        const storedRefresh = getStoredRefreshToken();
        const verification = await revalidateOnlineSessionWithMe({
          token: storedToken,
          refreshToken: storedRefresh,
          fallbackUser: currentUser,
          isOnline: () => (typeof navigator !== 'undefined' ? navigator.onLine : true),
          refreshFn: () => refreshAuthSessionOnce(),
        });

        if (cancelledOffline) return;
        if (verification.status === 'VERIFIED') {
          finalizeVerifiedOnlineSession(verification.user, true);
        } else {
          // Never clear isOfflineSession while holding an offline placeholder token; prompt explicit re-auth
          setOfflineBackendRestored(true);
        }
      };

      void probeAndRecoverOnline();
      const handleOnlineRestored = () => {
        void probeAndRecoverOnline();
      };
      const handleVisibilityOffline = () => {
        if (document.visibilityState === 'visible') {
          void probeAndRecoverOnline();
        }
      };
      window.addEventListener('online', handleOnlineRestored);
      document.addEventListener('visibilitychange', handleVisibilityOffline);
      const offlineProbeInterval = window.setInterval(() => {
        void probeAndRecoverOnline();
      }, 15000);

      return () => {
        cancelledOffline = true;
        window.removeEventListener('online', handleOnlineRestored);
        document.removeEventListener('visibilitychange', handleVisibilityOffline);
        window.clearInterval(offlineProbeInterval);
      };
    }

    let cancelled = false;

    const syncProfileAndSession = async () => {
      let token = getStoredAuthToken();
      if (!token) return;

      // Never trust an offline placeholder token as an online session
      if (isOfflinePlaceholderToken(token)) {
        setIsOfflineSession(true);
        return;
      }

      // Proactively rotate if token is already expired or within 30 minutes of expiry
      if (isJwtExpiringSoon(token, 1800) && getStoredRefreshToken() && navigator.onLine) {
        const refreshed = await refreshAuthSessionOnce();
        if (refreshed) token = refreshed;
      }

      const verification = await revalidateOnlineSessionWithMe({
        token,
        refreshToken: getStoredRefreshToken(),
        fallbackUser: currentUser,
        isOnline: () => (typeof navigator !== 'undefined' ? navigator.onLine : true),
        refreshFn: () => refreshAuthSessionOnce(),
      });

      if (cancelled) return;

      if (verification.status === 'OFFLINE_TOKEN_REJECTED') {
        setIsOfflineSession(true);
        return;
      }

      if (verification.status === 'UNAUTHORIZED' && typeof navigator !== 'undefined' && navigator.onLine) {
        clearStoredAuthSession();
        setIsAuthenticated(false);
        setUser(null);
        return;
      }

      if (verification.status === 'VERIFIED') {
        finalizeVerifiedOnlineSession(verification.user, false);
      }
    };

    syncProfileAndSession();
    syncManager.sendHeartbeatAndCheckCommands({ communeId: currentUser?.communeId || null });

    const intervalId = window.setInterval(() => {
      const tok = getStoredAuthToken();
      if (tok && isJwtExpiringSoon(tok, 1800) && navigator.onLine) {
        refreshAuthSessionOnce();
      }
      if (tok && navigator.onLine) {
        syncManager.sendHeartbeatAndCheckCommands({ communeId: currentUser?.communeId || null });
      }
    }, 30000);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        const tok = getStoredAuthToken();
        if (tok && isJwtExpiringSoon(tok, 1800) && navigator.onLine) {
          refreshAuthSessionOnce();
        }
        if (tok && navigator.onLine) {
          syncManager.sendHeartbeatAndCheckCommands({ communeId: currentUser?.communeId || null });
        }
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [isAuthenticated, currentUser?.id, isOfflineSession, setUser]);

  const handleUpdateCurrentUser = (patch: Partial<UserContext>) => {
    setCurrentUser((prev) => {
      const updated = { ...prev, ...patch };
      sessionStorage.setItem('aotuc_user', JSON.stringify(updated));
      localStorage.setItem('aotuc_user', JSON.stringify(updated));
      return updated;
    });
  };

  const [currentTab, setCurrentTab] = useState<string>(() => {
    if (typeof window !== 'undefined') {
      const savedTab = sessionStorage.getItem('aotuc_current_tab');
      if (savedTab && isTabAllowed(currentUser.role, savedTab, isOfflineSession)) {
        return savedTab;
      }
    }
    return getDefaultTab(currentUser.role, isOfflineSession);
  });

  React.useEffect(() => {
    if (isAuthenticated && currentTab) {
      sessionStorage.setItem('aotuc_current_tab', currentTab);
    }
  }, [isAuthenticated, currentTab]);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState<boolean>(false);
  const [notifications, setNotifications] = useState<NotificationItem[]>(INITIAL_NOTIFICATIONS);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [chatUnreadCount, setChatUnreadCount] = useState<number>(0);
  const [validationPendingCount, setValidationPendingCount] = useState<number>(0);
  const prevUnreadCountRef = React.useRef<number>(0);

  const showToast = (type: ToastMessage['type'], title: string, message: string) => {
    const newToast: ToastMessage = {
      id: `toast-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      type,
      title,
      message,
    };
    setToasts((prev) => [...prev, newToast]);

    // Auto-dismiss after 4.5 seconds
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== newToast.id));
    }, 4500);
  };

  React.useEffect(() => {
    if (!isAuthenticated || !currentUser?.id || isOfflineSession) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;

    let cancelled = false;
    const pollUnreadChat = async () => {
      const token = getStoredAuthToken();
      if (!token) return;
      try {
        const res = await fetch(buildApiUrl('/api/v1/chat/unread-summary'), {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok || cancelled) return;
        const body = await res.json().catch(() => null);
        const total = Number(body?.data?.unreadMessages ?? body?.data?.totalUnread ?? 0);
        const prev = prevUnreadCountRef.current;
        prevUnreadCountRef.current = total;
        setChatUnreadCount(total);
        if (total > prev && currentTab !== 'messages') {
          showToast(
            'info',
            'Nouveau message AOTUC',
            `Vous avez ${total} message(s) non lu(s) dans la messagerie interne.`
          );
        }
      } catch {
        // Silent fallback on transient offline states
      }
    };

    pollUnreadChat();
    const timerId = window.setInterval(pollUnreadChat, 12000);
    return () => {
      cancelled = true;
      window.clearInterval(timerId);
    };
  }, [isAuthenticated, currentUser?.id, isOfflineSession, currentTab]);

  React.useEffect(() => {
    if (
      !isAuthenticated ||
      !currentUser?.id ||
      isOfflineSession ||
      !isTabAllowed(currentUser.role, 'validation', false)
    ) {
      setValidationPendingCount(0);
      return;
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;

    let cancelled = false;
    const pollValidationPending = async () => {
      const token = getStoredAuthToken();
      if (!token) return;
      try {
        const res = await fetch(buildApiUrl('/api/v1/validation/requests?limit=1'), {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok || cancelled) return;
        const body = await res.json().catch(() => null);
        const s = body?.data?.summary ?? body?.summary ?? {};
        const n2 = Number(s.SOUMIS_NIVEAU2 || 0);
        const n3 = Number(s.EN_ATTENTE_NIVEAU3 || 0);
        const returned = Number(s.RETOURNE_POUR_CORRECTION || 0);
        if (currentUser.role === 'CHEF_SERVICE') {
          setValidationPendingCount(n2);
        } else if (currentUser.role === 'DIRECTOR') {
          setValidationPendingCount(n3);
        } else if (currentUser.role === 'AGENT_TERRAIN') {
          setValidationPendingCount(returned);
        } else {
          setValidationPendingCount(n2 + n3);
        }
      } catch {
        // Keep last known count on transient offline state
      }
    };

    pollValidationPending();
    const handleValidationUpdated = () => {
      void pollValidationPending();
    };
    window.addEventListener('aotuc:validation-updated', handleValidationUpdated);
    const timerId = window.setInterval(pollValidationPending, 30000);
    return () => {
      cancelled = true;
      window.removeEventListener('aotuc:validation-updated', handleValidationUpdated);
      window.clearInterval(timerId);
    };
  }, [isAuthenticated, currentUser?.id, currentUser?.role, isOfflineSession]);

  const handleDismissToast = (id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  };

  const handleLoginSuccess = (user: UserContext, token?: string, isOffline?: boolean, refreshToken?: string) => {
    const requestedOffline = isOffline !== undefined ? isOffline : isCurrentSessionOffline();
    const resolvedToken = token ?? getStoredAuthToken();
    const offlineMode = requestedOffline || !resolvedToken || isOfflinePlaceholderToken(resolvedToken);
    setIsOfflineSession(offlineMode);
    setOfflineBackendRestored(false);
    setShowOnlineRecoveryModal(false);
    setRecoveryPassword('');
    setRecoveryError(null);
    setLoginPrefill({});
    sessionStorage.setItem('aotuc_session_active', 'true');
    sessionStorage.setItem('aotuc_user', JSON.stringify(user));
    if (!offlineMode && resolvedToken) {
      sessionStorage.removeItem('aotuc_offline_session_active');
      sessionStorage.removeItem('aotuc_is_offline_session');
      sessionStorage.removeItem('aotuc_offline_user');
      localStorage.setItem('aotuc_user', JSON.stringify(user));
      if (!localStorage.getItem('aotuc_session_expires_at')) {
        localStorage.setItem('aotuc_session_expires_at', String(Date.now() + 8 * 3600 * 1000));
      }
    } else {
      sessionStorage.setItem('aotuc_is_offline_session', 'true');
    }
    if (token) {
      storeAuthToken(token, !offlineMode);
    }
    if (refreshToken && !offlineMode) {
      storeRefreshToken(refreshToken, true);
    }
    setCurrentUser(user);
    setUser(user.id);
    setIsAuthenticated(true);
    const defaultTab = getDefaultTab(user.role, offlineMode);
    setCurrentTab(defaultTab);
    sessionStorage.setItem('aotuc_current_tab', defaultTab);
    if (offlineMode) {
      showToast(
        'warning',
        'Session Hors Ligne Restreinte Active',
        `Authentification locale validée pour ${user.name}. Accès restreint à 3 modules (Tableau de bord, Terrain, Enrôlement).`
      );
    } else {
      showToast('success', 'Authentification Réussie', `Bienvenue ${user.name} (${user.roleLabel}).`);
    }
  };

  const handleSwitchToOnlineLogin = () => {
    const rememberedIdentifier = currentUser.email || currentUser.phoneNumber || '';
    // Only clear auth/offline session tokens; preserve all local offline_drafts in IndexedDB!
    clearActiveOfflineSession();
    clearStoredAuthSession();
    setIsOfflineSession(false);
    setOfflineBackendRestored(false);
    setShowOnlineRecoveryModal(false);
    setRecoveryPassword('');
    setRecoveryError(null);
    setLoginPrefill({
      identifier: rememberedIdentifier,
      notice:
        'Connexion au serveur AOTUC rétablie. Authentifiez-vous pour restaurer tous les modules de votre rôle — vos enregistrements hors ligne non synchronisés sont conservés.',
    });
    setUser(null);
    setIsAuthenticated(false);
  };

  const handleInlineOnlineRecovery = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanIdentifier = (currentUser.email || currentUser.phoneNumber || '').trim();
    const cleanPassword = recoveryPassword.trim();
    if (!cleanIdentifier || !cleanPassword) {
      setRecoveryError('Veuillez saisir votre mot de passe pour rétablir la session en ligne.');
      return;
    }

    setIsRecoveringOnline(true);
    setRecoveryError(null);
    try {
      const deviceId = getRegisteredDeviceId();
      const deviceName =
        typeof navigator !== 'undefined' && navigator.userAgent
          ? `Web Admin (${navigator.userAgent.slice(0, 70)})`
          : 'Web Admin Browser';

      const loginRes = await fetch(buildApiUrl('/api/v1/auth/login'), {
        method: 'POST',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          'X-Device-Id': deviceId,
        },
        body: JSON.stringify({
          identifier: cleanIdentifier,
          password: cleanPassword,
          deviceId,
          deviceName,
        }),
      });

      const loginPayload = await loginRes.json().catch(() => ({}));
      if (!loginRes.ok || !loginPayload?.success || !loginPayload?.data?.accessToken) {
        setRecoveryError(
          loginPayload?.message || 'Mot de passe incorrect ou échec de validation serveur.'
        );
        return;
      }

      const accessToken = loginPayload.data.accessToken as string;
      const refreshToken = loginPayload.data.refreshToken as string | undefined;
      const expiresInSeconds = Number(loginPayload.data.expiresInSeconds) || 8 * 3600;
      const fallbackUser = buildUserContextFromApiUser(loginPayload.data.user, currentUser);

      // Revalidate immediately via /api/v1/auth/me before leaving offline containment
      const meVerification = await revalidateOnlineSessionWithMe({
        token: accessToken,
        refreshToken: refreshToken || null,
        fallbackUser,
        isOnline: () => true,
      });

      if (meVerification.status !== 'VERIFIED') {
        setRecoveryError(
          "Impossible de revalider votre profil via /api/v1/auth/me. Réessayez dans un instant."
        );
        return;
      }

      const verifiedUser = meVerification.user;
      sessionStorage.removeItem('aotuc_offline_session_active');
      sessionStorage.removeItem('aotuc_is_offline_session');
      sessionStorage.removeItem('aotuc_offline_user');
      storeAuthToken(meVerification.accessToken, true);
      if (refreshToken) {
        storeRefreshToken(refreshToken, true);
      }
      localStorage.setItem(
        'aotuc_session_expires_at',
        String(Date.now() + Math.max(4 * 3600, expiresInSeconds) * 1000)
      );
      sessionStorage.setItem('aotuc_session_active', 'true');
      sessionStorage.setItem('aotuc_user', JSON.stringify(verifiedUser));
      localStorage.setItem('aotuc_user', JSON.stringify(verifiedUser));

      try {
        await enrollUserForOfflineAuth(verifiedUser, cleanPassword);
      } catch (_) {}

      setCurrentUser(verifiedUser);
      setUser(verifiedUser.id);
      syncManager.setAgentUserId(verifiedUser.id);
      setIsOfflineSession(false);
      setOfflineBackendRestored(false);
      setShowOnlineRecoveryModal(false);
      setRecoveryPassword('');

      const restoredTab = resolveRestoredTabAfterOnlineVerification({
        verifiedRole: verifiedUser.role,
        previousRole: currentUser.role,
        currentTab,
        wasOfflineSession: true,
      });
      setCurrentTab(restoredTab);
      sessionStorage.setItem('aotuc_current_tab', restoredTab);

      showToast(
        'success',
        'Session en ligne rétablie',
        `Accès complet restauré pour ${verifiedUser.name} (${verifiedUser.roleLabel}). Vos dossiers hors ligne locaux sont préservés.`
      );
    } catch {
      setRecoveryError('Erreur réseau lors de la reconnexion au serveur AOTUC.');
    } finally {
      setIsRecoveringOnline(false);
    }
  };

  const handleLogout = () => {
    const refreshToken = getStoredRefreshToken();
    const accessToken = getStoredAuthToken();
    if (refreshToken && accessToken && navigator.onLine) {
      fetch(buildApiUrl('/api/v1/auth/logout'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ refreshToken }),
      }).catch(() => {});
    }
    clearActiveOfflineSession();
    clearStoredAuthSession();
    setIsOfflineSession(false);
    setOfflineBackendRestored(false);
    setShowOnlineRecoveryModal(false);
    setRecoveryPassword('');
    setRecoveryError(null);
    setLoginPrefill({});
    setChatUnreadCount(0);
    prevUnreadCountRef.current = 0;
    setUser(null);
    setIsAuthenticated(false);
    showToast('info', 'Session Clôturée', 'Vous avez été déconnecté avec succès du système AOTUC.');
  };

  const handleMarkAsRead = (id: string) => {
    setNotifications((prev) =>
      prev.map((item) => (item.id === id ? { ...item, isRead: true } : item))
    );
  };

  const handleMarkAllAsRead = () => {
    setNotifications((prev) => prev.map((item) => ({ ...item, isRead: true })));
    showToast('success', 'Notifications', 'Toutes les alertes ont été marquées comme lues.');
  };

  const handleClearAll = () => {
    setNotifications([]);
    showToast('info', 'Notifications', 'Historique des notifications effacé.');
  };

  const handleSelectNotification = (item: NotificationItem) => {
    if (item.linkTab) {
      if (isTabAllowed(currentUser.role, item.linkTab, isOfflineSession)) {
        setCurrentTab(item.linkTab);
        showToast('info', 'Navigation AOTUC', `Ouverture du module "${item.title}".`);
      } else {
        showToast(
          'warning',
          'Accès Restreint',
          `Votre rôle (${currentUser.roleLabel}) ne vous autorise pas à ouvrir le module "${item.linkTab}".`
        );
      }
    }
  };

  const handleTriggerTestNotification = () => {
    const samples: Array<{
      category: NotificationCategory;
      priority: NotificationPriority;
      title: string;
      message: string;
      linkTab?: 'validation' | 'ticketing' | 'audit' | 'badges';
    }> = [
      {
        category: 'VALIDATION',
        priority: 'SUCCESS',
        title: 'Nouveau dossier enrôlé à Kaloum',
        message: 'L agent Sekou Conte vient de soumettre le dossier conducteur DOS-2026-00445 pour visa.',
        linkTab: 'validation',
      },
      {
        category: 'TICKETING',
        priority: 'INFO',
        title: 'Allocation de carnet de tickets',
        message: 'Le lot de carnets LOT-2026-0002 (1 000 tickets) a été alloué au point de vente Madina.',
        linkTab: 'ticketing',
      },
      {
        category: 'SECURITY',
        priority: 'CRITICAL',
        title: 'Contrôle routier : Permis suspendu détecté',
        message: 'L application mobile d inspection routière a identifié le badge CH-2026-00019 déclaré suspendu.',
        linkTab: 'audit',
      },
      {
        category: 'SMS',
        priority: 'SUCCESS',
        title: 'Passerelle SMS MTN Guinée active',
        message: 'Accusé de réception 100% délivré pour les alertes de convocation aux guichets AOTUC.',
      },
    ];

    const randomItem = samples[Math.floor(Math.random() * samples.length)];
    const newNotif: NotificationItem = {
      id: `notif-${Date.now()}`,
      category: randomItem.category,
      priority: randomItem.priority,
      title: randomItem.title,
      message: randomItem.message,
      timestamp: 'À l instant',
      isRead: false,
      linkTab: randomItem.linkTab,
    };

    setNotifications((prev) => [newNotif, ...prev]);
    showToast(
      randomItem.priority === 'CRITICAL' || randomItem.priority === 'WARNING'
        ? 'warning'
        : 'success',
      randomItem.title,
      randomItem.message
    );
  };

  // If public verification was requested (via URL or button), show public verification screen
  if (showPublicVerification) {
    return (
      <PublicVerificationView
        initialCode={verifyInitialCode}
        onGoToLogin={() => setShowPublicVerification(false)}
      />
    );
  }

  // If user is not authenticated, render Login Page
  if (!isAuthenticated) {
    return (
      <>
        <LoginView
          onLoginSuccess={handleLoginSuccess}
          onOpenPublicVerification={() => setShowPublicVerification(true)}
          initialIdentifier={loginPrefill.identifier}
          recoveryNotice={loginPrefill.notice}
        />
        <ToastContainer toasts={toasts} onDismiss={handleDismissToast} />
      </>
    );
  }

  // Global Maintenance Mode Gate: ONLY IT retains access; all other roles see MaintenanceScreen
  if (isAuthenticated && maintenanceState?.isEnabled && currentUser?.role !== 'IT') {
    return (
      <>
        <MaintenanceScreen
          maintenance={maintenanceState}
          onRefreshStatus={refreshMaintenanceState}
          onLogout={handleLogout}
          isChecking={checkingMaintenance}
        />
        <ToastContainer toasts={toasts} onDismiss={handleDismissToast} />
      </>
    );
  }

  // Check if current tab is permitted for the authenticated user's role and offline status
  const isCurrentTabPermitted = isTabAllowed(currentUser.role, currentTab, isOfflineSession);

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col font-sans transition-colors duration-200">
      <Navbar
        currentUser={currentUser}
        notifications={notifications}
        onMarkAsRead={handleMarkAsRead}
        onMarkAllAsRead={handleMarkAllAsRead}
        onClearAll={handleClearAll}
        onSelectNotification={handleSelectNotification}
        onTriggerTestNotification={handleTriggerTestNotification}
        onLogout={handleLogout}
        isMobileMenuOpen={isMobileMenuOpen}
        onToggleMobileMenu={() => setIsMobileMenuOpen((prev) => !prev)}
        isOfflineSession={isOfflineSession}
      />

      <div className="flex-1 flex max-w-7xl w-full mx-auto min-w-0 overflow-x-hidden">
        <Sidebar
          currentTab={currentTab}
          onSelectTab={(tab) => {
            if (!isTabAllowed(currentUser.role, tab, isOfflineSession)) {
              showToast('error', 'Module Indisponible Hors Ligne', 'Ce module requiert une connexion active au serveur AOTUC.');
              return;
            }
            setCurrentTab(tab);
            setIsMobileMenuOpen(false);
          }}
          pendingCount={validationPendingCount}
          chatUnreadCount={chatUnreadCount}
          currentUser={currentUser}
          isOpenMobile={isMobileMenuOpen}
          onCloseMobile={() => setIsMobileMenuOpen(false)}
          onLogout={handleLogout}
          isOfflineSession={isOfflineSession}
        />

        <main className="flex-1 p-3 sm:p-5 md:p-6 overflow-y-auto overflow-x-hidden min-w-0">
          {isOfflineSession && offlineBackendRestored && (
            <div
              data-testid="offline-recovery-banner"
              className="mb-4 p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-300 dark:border-emerald-700/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-emerald-950 dark:text-emerald-100 shadow-sm"
            >
              <div>
                <div className="font-bold">
                  Connexion serveur AOTUC rétablie — Session hors ligne restreinte active
                </div>
                <div className="text-[11px] text-emerald-800 dark:text-emerald-300 mt-0.5">
                  Vos enregistrements hors ligne non synchronisés sont conservés localement. Revalidez votre connexion pour restaurer tous les modules de votre rôle ({currentUser.role}).
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setRecoveryError(null);
                    setShowOnlineRecoveryModal(true);
                  }}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px] transition cursor-pointer"
                >
                  Restaurer la session en ligne
                </button>
                <button
                  type="button"
                  onClick={handleSwitchToOnlineLogin}
                  className="px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 border border-emerald-300 dark:border-emerald-700 text-emerald-900 dark:text-emerald-200 font-semibold text-[11px] hover:bg-emerald-100 transition cursor-pointer"
                >
                  Écran de connexion
                </button>
              </div>
            </div>
          )}

          {showOnlineRecoveryModal && isOfflineSession && (
            <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
              <form
                onSubmit={handleInlineOnlineRecovery}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl max-w-md w-full p-5 space-y-4 shadow-2xl text-xs"
              >
                <div className="font-bold text-sm text-slate-900 dark:text-white">
                  Rétablir la session en ligne AOTUC
                </div>
                <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                  Compte : <strong>{currentUser.name}</strong> ({currentUser.email || currentUser.phoneNumber}). Vos brouillons et dossiers hors ligne locaux sont préservés et resteront prêts pour la synchronisation.
                </p>
                {recoveryError && (
                  <div className="p-2.5 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300">
                    {recoveryError}
                  </div>
                )}
                <div>
                  <label className="block font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider mb-1 text-[11px]">
                    Mot de passe
                  </label>
                  <input
                    type="password"
                    value={recoveryPassword}
                    onChange={(e) => setRecoveryPassword(e.target.value)}
                    placeholder="••••••••••••"
                    required
                    autoFocus
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-white font-mono"
                  />
                </div>
                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setShowOnlineRecoveryModal(false);
                      setRecoveryPassword('');
                      setRecoveryError(null);
                    }}
                    className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-semibold cursor-pointer"
                  >
                    Annuler
                  </button>
                  <button
                    type="submit"
                    disabled={isRecoveringOnline}
                    className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold disabled:opacity-50 cursor-pointer"
                  >
                    {isRecoveringOnline ? 'Validation en cours...' : 'Valider et restaurer'}
                  </button>
                </div>
              </form>
            </div>
          )}

          {!isCurrentTabPermitted ? (
            <AccessDenied
              currentUser={currentUser}
              attemptedTab={currentTab}
              onNavigateHome={() => setCurrentTab(getDefaultTab(currentUser.role, isOfflineSession))}
            />
          ) : (
            <>
              {currentTab === 'dashboard' && (
                <DashboardOverview
                  currentUser={currentUser}
                  onOpenValidationQueue={() => setCurrentTab('validation')}
                  onNavigateTab={setCurrentTab}
                />
              )}

              {currentTab === 'it-console' && (
                <ITManagementView currentUser={currentUser} />
              )}

              {currentTab === 'field' && (
                <FieldOperationsView currentUser={currentUser} />
              )}

              {currentTab === 'users' && (
                <UserManagementView
                  currentUser={currentUser}
                  onUpdateCurrentUser={handleUpdateCurrentUser}
                />
              )}

              {currentTab === 'validation' && (
                <ValidationQueue
                  currentUser={currentUser}
                  onNavigateTab={setCurrentTab}
                />
              )}

              {currentTab === 'enrolment' && (
                <RegistrationDesk
                  currentUser={currentUser}
                  onOpenValidationQueue={() => setCurrentTab('validation')}
                />
              )}

              {currentTab === 'unions' && (
                <UnionManagementView currentUser={currentUser} />
              )}

              {currentTab === 'authorities' && (
                <AuthorityManagementView currentUser={currentUser} />
              )}

              {currentTab === 'mapping' && (
                <NetworkMapView />
              )}

              {(currentTab === 'badges' || currentTab === 'licences') && (
                <BadgeLicenceCenter
                  currentUser={currentUser}
                  initialTab={currentTab === 'licences' ? 'licences' : 'badges'}
                />
              )}

              {currentTab === 'ticketing' && (
                <TicketingLedgerView currentUser={currentUser} />
              )}

              {currentTab === 'audit' && (
                <AuditSecurityLogView currentUser={currentUser} />
              )}

              {currentTab === 'messages' && (
                <MessagingView
                  currentUser={currentUser}
                  onUnreadCountChange={(count) => {
                    prevUnreadCountRef.current = count;
                    setChatUnreadCount(count);
                  }}
                  onNewMessageAlert={(senderName, preview) => {
                    showToast('info', `Nouveau message de ${senderName}`, preview);
                  }}
                />
              )}
            </>
          )}
        </main>
      </div>

      {/* Global Toast Alerts */}
      <ToastContainer toasts={toasts} onDismiss={handleDismissToast} />
    </div>
  );
};

export default App;
