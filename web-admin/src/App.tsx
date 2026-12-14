import React, { useState } from 'react';
import {
  UserContext,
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
import LoginView from './features/auth/LoginView';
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
  PublicMaintenanceStatus,
} from './utils/api';
import { useTheme } from './context/ThemeContext';
import { isCurrentSessionOffline, clearActiveOfflineSession } from './utils/offlineAuthService';
import { syncManager } from './utils/offlineSyncManager';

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
    return isCurrentSessionOffline();
  });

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
    if (isOfflineSession) return;

    let cancelled = false;

    const syncProfileAndSession = async () => {
      let token = getStoredAuthToken();
      if (!token) return;

      // Proactively rotate if token is already expired or within 30 minutes of expiry
      if (isJwtExpiringSoon(token, 1800) && getStoredRefreshToken() && navigator.onLine) {
        const refreshed = await refreshAuthSessionOnce();
        if (refreshed) token = refreshed;
      }

      try {
        let res = await fetch(buildApiUrl('/api/v1/auth/me'), {
          headers: { Authorization: `Bearer ${token}` },
        });

        if (res.status === 401 && getStoredRefreshToken() && navigator.onLine) {
          const refreshed = await refreshAuthSessionOnce();
          if (refreshed) {
            res = await fetch(buildApiUrl('/api/v1/auth/me'), {
              headers: { Authorization: `Bearer ${refreshed}` },
            });
          }
        }

        if (cancelled) return;

        if (res.status === 401 && typeof navigator !== 'undefined' && navigator.onLine) {
          clearStoredAuthSession();
          setIsAuthenticated(false);
          setUser(null);
          return;
        }

        if (res.ok) {
          const body = await res.json().catch(() => null);
          const apiUser = body?.data?.user || body?.data;
          if (apiUser && apiUser.id) {
            setCurrentUser((prev) => {
              const updated: UserContext = {
                ...prev,
                id: apiUser.id,
                name: `${apiUser.firstName || ''} ${apiUser.lastName || ''}`.trim() || prev.name,
                email: apiUser.email || prev.email,
                phoneNumber: apiUser.phoneNumber || prev.phoneNumber,
                jobTitle: apiUser.jobTitle || prev.jobTitle,
                avatarUrl: apiUser.avatarUrl ?? prev.avatarUrl ?? null,
                communeId: apiUser.communeId ?? prev.communeId ?? null,
                communeName: apiUser.commune?.name || prev.communeName,
              };
              sessionStorage.setItem('aotuc_user', JSON.stringify(updated));
              localStorage.setItem('aotuc_user', JSON.stringify(updated));
              return updated;
            });
          }
        }
      } catch (_) {}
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
    return getDefaultTab(currentUser.role);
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
    const offlineMode = isOffline !== undefined ? isOffline : isCurrentSessionOffline();
    setIsOfflineSession(offlineMode);
    sessionStorage.setItem('aotuc_session_active', 'true');
    sessionStorage.setItem('aotuc_user', JSON.stringify(user));
    if (!offlineMode) {
      localStorage.setItem('aotuc_user', JSON.stringify(user));
      if (!localStorage.getItem('aotuc_session_expires_at')) {
        localStorage.setItem('aotuc_session_expires_at', String(Date.now() + 8 * 3600 * 1000));
      }
    }
    if (offlineMode) {
      sessionStorage.setItem('aotuc_is_offline_session', 'true');
    } else {
      sessionStorage.removeItem('aotuc_is_offline_session');
    }
    if (token) {
      storeAuthToken(token, !offlineMode);
    }
    if (refreshToken) {
      storeRefreshToken(refreshToken, !offlineMode);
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
        'Session Hors Ligne Active',
        `Authentification locale validée pour ${user.name}. Accès restreint à l'enrôlement et aux opérations de terrain.`
      );
    } else {
      showToast('success', 'Authentification Réussie', `Bienvenue ${user.name} (${user.roleLabel}).`);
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
      if (isTabAllowed(currentUser.role, item.linkTab)) {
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
