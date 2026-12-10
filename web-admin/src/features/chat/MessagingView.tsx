import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  MessageSquare,
  Send,
  Paperclip,
  Plus,
  Search,
  Check,
  CheckCheck,
  FileText,
  Download,
  RefreshCw,
  X,
  UserCheck,
  Lock,
  CheckCircle2,
  Clock,
  Image as ImageIcon,
} from 'lucide-react';
import { UserContext } from '../../types';
import {
  buildApiUrl,
  getStoredAuthToken,
  parseApiResponse,
  readFilesAsEncodedPhotos,
  fetchAuthenticatedMediaUrl,
} from '../../utils/api';

interface MessagingViewProps {
  currentUser: UserContext;
  onUnreadCountChange?: (count: number) => void;
  onNewMessageAlert?: (senderName: string, preview: string) => void;
}

interface ChatContact {
  id: string;
  fullName: string;
  primaryRole: string;
  roleLabel: string;
  jobTitle?: string | null;
  communeName?: string | null;
  isResponsible: boolean;
}

interface ChatAttachmentMeta {
  id: string;
  originalName: string;
  mimeType: string;
  fileSizeBytes: number;
  isImage: boolean;
  downloadUrl: string;
}

interface ChatMessageItem {
  id: string;
  conversationId: string;
  senderId: string;
  senderName: string;
  senderRole: string;
  body: string | null;
  isSystemMessage: boolean;
  isMine: boolean;
  isReadByRecipient: boolean;
  isReadByViewer: boolean;
  createdAt: string;
  attachments: ChatAttachmentMeta[];
}

interface ConversationSummary {
  id: string;
  subject: string | null;
  status: 'OPEN' | 'RESOLVED' | 'CLOSED';
  operatorUserId: string;
  responsibleUserId: string;
  operator: ChatContact | null;
  responsible: ChatContact | null;
  commune: { id: string; code: string; name: string } | null;
  lastMessageAt: string;
  lastMessagePreview: string | null;
  unreadCount: number;
  totalMessages: number;
}

const RESPONSIBLE_ROLES = new Set(['CHEF_SERVICE', 'DIRECTOR', 'SUPER_ADMIN', 'IT']);

const ROLE_LABELS_FR: Record<string, string> = {
  DIRECTOR: 'Directeur Général',
  SUPER_ADMIN: 'Super Admin DSI',
  IT: 'Contrôle IT',
  CHEF_SERVICE: 'Chef des Agents',
  AGENT_TERRAIN: 'Agent Terrain',
  SYNDICAT: 'Syndicat',
  DISTRIBUTEUR: 'Distributeur',
  AUTHORITY: 'Autorité',
};

const AuthenticatedChatAttachment: React.FC<{ attachment: ChatAttachmentMeta }> = ({ attachment }) => {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let revokeUrl: (() => void) | undefined;
    if (!attachment.isImage) return;
    fetchAuthenticatedMediaUrl(attachment.downloadUrl)
      .then((res) => {
        if (active) {
          setObjectUrl(res.url);
          revokeUrl = res.revoke;
        } else {
          res.revoke?.();
        }
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      revokeUrl?.();
    };
  }, [attachment.downloadUrl, attachment.isImage]);

  const handleDownload = async () => {
    try {
      let url = objectUrl;
      let revokeAfter: (() => void) | undefined;
      if (!url) {
        const res = await fetchAuthenticatedMediaUrl(attachment.downloadUrl);
        url = res.url;
        revokeAfter = res.revoke;
      }
      if (!url) return;
      const a = document.createElement('a');
      a.href = url;
      a.download = attachment.originalName;
      a.click();
      if (revokeAfter) setTimeout(revokeAfter, 2000);
    } catch {
      // ignore download error cleanly
    }
  };

  if (attachment.isImage && objectUrl && !failed) {
    return (
      <div className="mt-1.5 space-y-1">
        <a href={objectUrl} target="_blank" rel="noreferrer" className="block">
          <img
            src={objectUrl}
            alt={attachment.originalName}
            className="max-w-[240px] max-h-[180px] rounded-lg border border-black/10 object-cover"
          />
        </a>
        <button
          type="button"
          onClick={handleDownload}
          className="inline-flex items-center space-x-1 text-[10px] underline opacity-80 cursor-pointer"
        >
          <Download className="w-3 h-3" />
          <span>{attachment.originalName}</span>
        </button>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={handleDownload}
      className="mt-1.5 flex items-center space-x-2 px-2.5 py-1.5 rounded-lg bg-black/10 hover:bg-black/15 text-xs font-medium cursor-pointer"
    >
      <FileText className="w-4 h-4 flex-shrink-0" />
      <span className="truncate max-w-[180px]">{attachment.originalName}</span>
      <Download className="w-3.5 h-3.5 flex-shrink-0" />
    </button>
  );
};

export const MessagingView: React.FC<MessagingViewProps> = ({
  currentUser,
  onUnreadCountChange,
  onNewMessageAlert,
}) => {
  const isResponsible = RESPONSIBLE_ROLES.has(currentUser.role);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [selectedConvId, setSelectedConvId] = useState<string | null>(null);
  const [activeConversation, setActiveConversation] = useState<ConversationSummary | null>(null);
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [contacts, setContacts] = useState<ChatContact[]>([]);

  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [unreadOnly, setUnreadOnly] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [loadingList, setLoadingList] = useState<boolean>(true);
  const [loadingThread, setLoadingThread] = useState<boolean>(false);
  const [sending, setSending] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Composer state
  const [draftBody, setDraftBody] = useState<string>('');
  const [pendingAttachments, setPendingAttachments] = useState<any[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  // New conversation modal
  const [showNewModal, setShowNewModal] = useState<boolean>(false);
  const [newRecipientId, setNewRecipientId] = useState<string>('');
  const [newSubject, setNewSubject] = useState<string>('');
  const [newInitialMessage, setNewInitialMessage] = useState<string>('');
  const [creatingConv, setCreatingConv] = useState<boolean>(false);

  const getHeaders = useCallback(() => {
    const token = getStoredAuthToken();
    return {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };
  }, []);

  const loadContacts = useCallback(async () => {
    try {
      const res = await fetch(buildApiUrl('/api/v1/chat/contacts'), { headers: getHeaders() });
      const json = await parseApiResponse(res);
      if (res.ok && Array.isArray(json?.data)) {
        setContacts(json.data);
      }
    } catch {
      // non-blocking
    }
  }, [getHeaders]);

  const loadConversations = useCallback(
    async (silent = false) => {
      if (!silent) setLoadingList(true);
      try {
        const params = new URLSearchParams({ limit: '50' });
        if (statusFilter !== 'ALL') params.set('status', statusFilter);
        if (unreadOnly) params.set('unreadOnly', 'true');
        if (searchQuery.trim()) params.set('search', searchQuery.trim());

        const res = await fetch(buildApiUrl(`/api/v1/chat/conversations?${params.toString()}`), {
          headers: getHeaders(),
        });
        const json = await parseApiResponse(res);
        if (res.ok && json?.data) {
          const items: ConversationSummary[] = json.data.items || [];
          setConversations(items);
          const totalUnread = Number(json.data.unreadSummary?.unreadMessages ?? 0);
          onUnreadCountChange?.(totalUnread);
          setSelectedConvId((prev) => {
            if (prev && items.some((c) => c.id === prev)) return prev;
            return items.length > 0 ? items[0].id : null;
          });
        }
      } catch (err: any) {
        if (!silent) setError(err?.message || 'Impossible de charger les conversations.');
      } finally {
        if (!silent) setLoadingList(false);
      }
    },
    [statusFilter, unreadOnly, searchQuery, getHeaders, onUnreadCountChange]
  );

  const markConversationRead = useCallback(
    async (convId: string) => {
      try {
        await fetch(buildApiUrl(`/api/v1/chat/conversations/${convId}/read`), {
          method: 'POST',
          headers: getHeaders(),
        });
      } catch {
        // non-blocking
      }
    },
    [getHeaders]
  );

  const loadConversationDetail = useCallback(
    async (convId: string, silent = false) => {
      if (!convId) return;
      if (!silent) setLoadingThread(true);
      try {
        const res = await fetch(buildApiUrl(`/api/v1/chat/conversations/${convId}/messages`), {
          headers: getHeaders(),
        });
        const json = await parseApiResponse(res);
        if (res.ok && json?.data) {
          setActiveConversation(json.data.conversation);
          setMessages(json.data.messages || []);
          const hasUnread = (json.data.messages || []).some((m: ChatMessageItem) => !m.isMine && !m.isReadByViewer);
          if (hasUnread) {
            await markConversationRead(convId);
            loadConversations(true);
          }
        } else if (!silent) {
          setError(json?.message || 'Erreur chargement des messages.');
        }
      } catch (err: any) {
        if (!silent) setError(err?.message || 'Erreur réseau.');
      } finally {
        if (!silent) setLoadingThread(false);
      }
    },
    [getHeaders, markConversationRead, loadConversations]
  );

  useEffect(() => {
    loadContacts();
  }, [loadContacts]);

  useEffect(() => {
    loadConversations();
  }, [loadConversations]);

  useEffect(() => {
    if (selectedConvId) {
      loadConversationDetail(selectedConvId);
    } else {
      setActiveConversation(null);
      setMessages([]);
    }
  }, [selectedConvId, loadConversationDetail]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, selectedConvId]);

  // Real-time SSE stream + 5-second automatic refresh fallback
  useEffect(() => {
    const token = getStoredAuthToken();
    const controller = new AbortController();

    const connectSse = async () => {
      if (!token) return;
      try {
        const res = await fetch(buildApiUrl('/api/v1/chat/events'), {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
        });
        if (!res.ok || !res.body) return;
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\n\n');
          buffer = frames.pop() || '';
          for (const frame of frames) {
            const lines = frame.split('\n');
            let eventType = 'message';
            let dataStr = '';
            for (const line of lines) {
              if (line.startsWith('event:')) eventType = line.slice(6).trim();
              if (line.startsWith('data:')) dataStr += line.slice(5).trim();
            }
            if (!dataStr) continue;
            try {
              const payload = JSON.parse(dataStr);
              if (eventType === 'chat:message_created' || eventType === 'chat:conversation_created') {
                loadConversations(true);
                if (payload.conversationId === selectedConvId || payload.conversation?.id === selectedConvId) {
                  loadConversationDetail(selectedConvId!, true);
                }
              } else if (eventType === 'chat:messages_read' || eventType === 'chat:conversation_updated') {
                loadConversations(true);
                if (payload.conversationId === selectedConvId || payload.conversation?.id === selectedConvId) {
                  loadConversationDetail(selectedConvId!, true);
                }
              } else if (eventType === 'chat:new_message_notification') {
                onNewMessageAlert?.(payload.senderName || 'Message AOTUC', payload.preview || '');
              }
            } catch {
              // ignore malformed SSE chunk
            }
          }
        }
      } catch {
        // SSE closed or aborted on unmount — fallback polling handles sync cleanly
      }
    };

    connectSse();
    const poll = setInterval(() => {
      loadConversations(true);
      if (selectedConvId) {
        loadConversationDetail(selectedConvId, true);
      }
    }, 5000);

    return () => {
      controller.abort();
      clearInterval(poll);
    };
  }, [selectedConvId, loadConversations, loadConversationDetail, onNewMessageAlert]);

  const handleAttachFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    setError(null);
    try {
      const encoded = await readFilesAsEncodedPhotos(files);
      setPendingAttachments((prev) => [...prev, ...encoded].slice(0, 5));
    } catch (err: any) {
      setError(err?.message || 'Fichier non supporté (JPG, PNG ou PDF uniquement, max 5 Mo).');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedConvId) return;
    if (!draftBody.trim() && pendingAttachments.length === 0) return;

    setSending(true);
    setError(null);
    try {
      const res = await fetch(buildApiUrl(`/api/v1/chat/conversations/${selectedConvId}/messages`), {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify({
          body: draftBody.trim() || null,
          attachments: pendingAttachments.map((a) => ({
            originalName: a.originalName,
            mimeType: a.mimeType,
            base64Data: a.base64Data,
          })),
        }),
      });
      const json = await parseApiResponse(res);
      if (!res.ok) {
        setError(json?.message || 'Échec d envoi du message.');
        return;
      }
      setDraftBody('');
      setPendingAttachments([]);
      await Promise.all([loadConversationDetail(selectedConvId, true), loadConversations(true)]);
    } catch (err: any) {
      setError(err?.message || 'Erreur réseau lors de l envoi.');
    } finally {
      setSending(false);
    }
  };

  const handleCreateConversation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newRecipientId) {
      setError('Veuillez choisir un destinataire.');
      return;
    }
    setCreatingConv(true);
    setError(null);
    try {
      const res = await fetch(buildApiUrl('/api/v1/chat/conversations'), {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify({
          recipientUserId: newRecipientId,
          subject: newSubject.trim() || null,
          initialMessage: newInitialMessage.trim() || null,
        }),
      });
      const json = await parseApiResponse(res);
      if (!res.ok) {
        setError(json?.message || 'Impossible de créer la conversation.');
        return;
      }
      const createdId = json?.data?.conversation?.id;
      setShowNewModal(false);
      setNewRecipientId('');
      setNewSubject('');
      setNewInitialMessage('');
      await loadConversations(true);
      if (createdId) setSelectedConvId(createdId);
    } catch (err: any) {
      setError(err?.message || 'Erreur création conversation.');
    } finally {
      setCreatingConv(false);
    }
  };

  const handleStatusChange = async (nextStatus: 'OPEN' | 'RESOLVED' | 'CLOSED') => {
    if (!activeConversation) return;
    setError(null);
    try {
      const res = await fetch(
        buildApiUrl(`/api/v1/chat/conversations/${activeConversation.id}/status`),
        {
          method: 'PATCH',
          headers: getHeaders(),
          body: JSON.stringify({ status: nextStatus }),
        }
      );
      const json = await parseApiResponse(res);
      if (!res.ok) {
        setError(json?.message || 'Impossible de modifier le statut.');
        return;
      }
      await Promise.all([
        loadConversationDetail(activeConversation.id, true),
        loadConversations(true),
      ]);
    } catch (err: any) {
      setError(err?.message || 'Erreur réseau.');
    }
  };

  const handleReassignResponsible = async (newRespId: string) => {
    if (!activeConversation || !newRespId || newRespId === activeConversation.responsibleUserId) return;
    setError(null);
    try {
      const res = await fetch(
        buildApiUrl(`/api/v1/chat/conversations/${activeConversation.id}/status`),
        {
          method: 'PATCH',
          headers: getHeaders(),
          body: JSON.stringify({ responsibleUserId: newRespId, reason: 'Réaffectation responsable AOTUC' }),
        }
      );
      if (res.ok) {
        await Promise.all([
          loadConversationDetail(activeConversation.id, true),
          loadConversations(true),
        ]);
      }
    } catch (err: any) {
      setError(err?.message || 'Erreur réaffectation.');
    }
  };

  const responsibleContacts = useMemo(
    () => contacts.filter((c) => c.isResponsible),
    [contacts]
  );

  return (
    <div className="space-y-4" data-testid="aotuc-messaging-view">
      {/* Header Banner */}
      <div className="bg-slate-900 text-white rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center space-x-2">
            <span className="px-2.5 py-0.5 bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 rounded-full text-[11px] font-bold flex items-center space-x-1">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              <span>Messagerie Temps Réel AOTUC</span>
            </span>
          </div>
          <h1 className="text-xl font-black mt-1.5 flex items-center space-x-2">
            <MessageSquare className="w-5 h-5 text-[#FCD116]" />
            <span>
              {isResponsible
                ? 'Centre de Messagerie & Support Opérateurs AOTUC'
                : 'Messagerie Directe avec les Responsables AOTUC'}
            </span>
          </h1>
          <p className="text-xs text-slate-400 mt-0.5">
            {isResponsible
              ? 'Consultez et traitez les demandes des agents, syndicats, distributeurs et autorités avec historique, photos et documents sécurisés.'
              : 'Démarrez une conversation privée avec un responsable AOTUC (Chef des Agents, Direction, DSI ou IT), envoyez vos justificatifs et suivez les réponses.'}
          </p>
        </div>

        <button
          type="button"
          data-testid="chat-new-conversation-btn"
          onClick={() => setShowNewModal(true)}
          className="px-4 py-2.5 bg-[#CE1126] hover:bg-red-700 text-white text-xs font-bold rounded-xl shadow flex items-center space-x-2 cursor-pointer self-start sm:self-center"
        >
          <Plus className="w-4 h-4" />
          <span>Nouvelle conversation</span>
        </button>
      </div>

      {error && (
        <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 flex items-center justify-between">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="text-red-500 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Split Master-Detail Chat Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 min-h-[580px]">
        {/* Left Sidebar: Conversations List */}
        <div className="lg:col-span-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl flex flex-col overflow-hidden">
          <div className="p-3 border-b border-slate-100 dark:border-slate-800 space-y-2.5">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                data-testid="chat-search-input"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Rechercher conversation, expéditeur..."
                className="w-full pl-8 pr-3 py-1.5 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100"
              />
            </div>

            <div className="flex items-center justify-between gap-2 text-[11px]">
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 font-semibold"
              >
                <option value="ALL">Tous statuts</option>
                <option value="OPEN">Ouvertes</option>
                <option value="RESOLVED">Résolues</option>
                <option value="CLOSED">Clôturées</option>
              </select>

              <label className="inline-flex items-center space-x-1 font-semibold text-slate-600 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={unreadOnly}
                  onChange={(e) => setUnreadOnly(e.target.checked)}
                />
                <span>Non lues</span>
              </label>

              <button
                type="button"
                onClick={() => loadConversations()}
                className="p-1 text-slate-500 hover:text-slate-800 cursor-pointer"
                title="Actualiser"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingList ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 max-h-[540px]">
            {conversations.map((conv) => {
              const counterpart =
                conv.operatorUserId === currentUser.id ? conv.responsible : conv.operator;
              const isSelected = conv.id === selectedConvId;
              return (
                <button
                  key={conv.id}
                  type="button"
                  data-testid={`chat-conv-item-${conv.id}`}
                  onClick={() => setSelectedConvId(conv.id)}
                  className={`w-full text-left p-3.5 transition cursor-pointer ${
                    isSelected
                      ? 'bg-slate-100 dark:bg-slate-800/90 border-l-4 border-[#CE1126]'
                      : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-bold text-xs text-slate-900 dark:text-white truncate">
                        {counterpart?.fullName || 'Utilisateur AOTUC'}
                      </div>
                      <div className="text-[10px] font-semibold text-indigo-600 dark:text-indigo-400">
                        {counterpart ? ROLE_LABELS_FR[counterpart.primaryRole] || counterpart.roleLabel : ''}
                        {counterpart?.communeName ? ` • ${counterpart.communeName}` : ''}
                      </div>
                    </div>
                    <div className="text-right flex-shrink-0">
                      <div className="text-[10px] text-slate-400">
                        {new Date(conv.lastMessageAt).toLocaleTimeString('fr-FR', {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </div>
                      {conv.unreadCount > 0 && (
                        <span className="inline-block mt-1 px-1.5 py-0.5 bg-[#CE1126] text-white text-[10px] font-black rounded-full">
                          {conv.unreadCount}
                        </span>
                      )}
                    </div>
                  </div>
                  {conv.subject && (
                    <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-300 mt-1 truncate">
                      {conv.subject}
                    </div>
                  )}
                  <div className="text-[11px] text-slate-500 mt-0.5 truncate">
                    {conv.lastMessagePreview || 'Aucun message'}
                  </div>
                </button>
              );
            })}
            {!loadingList && conversations.length === 0 && (
              <div className="p-8 text-center text-xs text-slate-400">
                Aucune conversation pour le moment. Cliquez sur &quot;Nouvelle conversation&quot;.
              </div>
            )}
          </div>
        </div>

        {/* Right Panel: Thread View */}
        <div className="lg:col-span-8 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl flex flex-col overflow-hidden">
          {!activeConversation ? (
            <div className="flex-1 flex flex-col items-center justify-center p-10 text-center text-slate-400 space-y-2">
              <MessageSquare className="w-10 h-10 opacity-40" />
              <div className="text-sm font-bold text-slate-600 dark:text-slate-300">
                Sélectionnez une conversation ou démarrez-en une nouvelle
              </div>
              <div className="text-xs max-w-md">
                Les échanges entre opérateurs et responsables AOTUC sont chiffrés en transit, journalisés et isolés par permissions.
              </div>
            </div>
          ) : (
            <>
              {/* Thread Header */}
              <div className="p-4 border-b border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-50/70 dark:bg-slate-800/40">
                <div>
                  <div className="flex items-center space-x-2">
                    <h2 className="text-sm font-black text-slate-900 dark:text-white">
                      {activeConversation.subject || 'Conversation Support AOTUC'}
                    </h2>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        activeConversation.status === 'OPEN'
                          ? 'bg-emerald-100 text-emerald-800'
                          : activeConversation.status === 'RESOLVED'
                            ? 'bg-blue-100 text-blue-800'
                            : 'bg-slate-200 text-slate-700'
                      }`}
                    >
                      {activeConversation.status}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    Opérateur : <strong>{activeConversation.operator?.fullName}</strong> (
                    {ROLE_LABELS_FR[activeConversation.operator?.primaryRole || ''] ||
                      activeConversation.operator?.roleLabel}
                    ) ↔ Responsable : <strong>{activeConversation.responsible?.fullName}</strong> (
                    {ROLE_LABELS_FR[activeConversation.responsible?.primaryRole || ''] ||
                      activeConversation.responsible?.roleLabel}
                    )
                  </div>
                </div>

                {isResponsible && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {responsibleContacts.length > 0 && (
                      <select
                        value={activeConversation.responsibleUserId}
                        onChange={(e) => handleReassignResponsible(e.target.value)}
                        title="Réaffecter à un responsable"
                        className="px-2 py-1 text-[11px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 font-semibold"
                      >
                        {responsibleContacts.map((r) => (
                          <option key={r.id} value={r.id}>
                            Resp: {r.fullName} ({ROLE_LABELS_FR[r.primaryRole] || r.primaryRole})
                          </option>
                        ))}
                      </select>
                    )}
                    {activeConversation.status !== 'RESOLVED' && (
                      <button
                        type="button"
                        onClick={() => handleStatusChange('RESOLVED')}
                        className="px-2.5 py-1 bg-blue-50 hover:bg-blue-100 text-blue-700 rounded-lg text-[11px] font-bold flex items-center space-x-1 cursor-pointer"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Résolue</span>
                      </button>
                    )}
                    {activeConversation.status !== 'CLOSED' ? (
                      <button
                        type="button"
                        onClick={() => handleStatusChange('CLOSED')}
                        className="px-2.5 py-1 bg-slate-200 hover:bg-slate-300 text-slate-800 rounded-lg text-[11px] font-bold flex items-center space-x-1 cursor-pointer"
                      >
                        <Lock className="w-3.5 h-3.5" />
                        <span>Clôturer</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleStatusChange('OPEN')}
                        className="px-2.5 py-1 bg-emerald-100 hover:bg-emerald-200 text-emerald-800 rounded-lg text-[11px] font-bold flex items-center space-x-1 cursor-pointer"
                      >
                        <Clock className="w-3.5 h-3.5" />
                        <span>Rouvrir</span>
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* Messages Stream */}
              <div className="flex-1 overflow-y-auto p-4 space-y-3 max-h-[420px] bg-slate-50/40 dark:bg-slate-950/30">
                {loadingThread && messages.length === 0 ? (
                  <div className="py-10 text-center text-xs text-slate-400">Chargement des messages...</div>
                ) : (
                  messages.map((m) => (
                    <div
                      key={m.id}
                      className={`flex flex-col ${m.isMine ? 'items-end' : 'items-start'}`}
                    >
                      <div className="text-[10px] text-slate-500 mb-0.5 px-1">
                        <span className="font-bold text-slate-700 dark:text-slate-300">{m.senderName}</span>{' '}
                        <span className="text-indigo-600 dark:text-indigo-400 font-semibold">
                          ({ROLE_LABELS_FR[m.senderRole] || m.senderRole})
                        </span>{' '}
                        • {new Date(m.createdAt).toLocaleString('fr-FR')}
                      </div>

                      <div
                        className={`max-w-[82%] rounded-2xl px-3.5 py-2.5 text-xs shadow-xs ${
                          m.isMine
                            ? 'bg-slate-900 text-white rounded-tr-sm'
                            : 'bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700 rounded-tl-sm'
                        }`}
                      >
                        {m.body && <div className="whitespace-pre-wrap leading-relaxed">{m.body}</div>}
                        {m.attachments?.map((att) => (
                          <AuthenticatedChatAttachment key={att.id} attachment={att} />
                        ))}

                        {m.isMine && (
                          <div className="mt-1 flex items-center justify-end space-x-1 text-[10px] opacity-75">
                            {m.isReadByRecipient ? (
                              <>
                                <CheckCheck className="w-3 h-3 text-emerald-400" />
                                <span>Lu</span>
                              </>
                            ) : (
                              <>
                                <Check className="w-3 h-3" />
                                <span>Envoyé</span>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  ))
                )}
                <div ref={messagesEndRef} />
              </div>

              {/* Pending Attachments Preview + Composer */}
              {activeConversation.status === 'CLOSED' ? (
                <div className="p-3 bg-slate-100 dark:bg-slate-800 text-center text-xs text-slate-500 font-semibold">
                  Conversation clôturée — rouvrez-la pour envoyer de nouveaux messages.
                </div>
              ) : (
                <form
                  onSubmit={handleSendMessage}
                  className="p-3 border-t border-slate-100 dark:border-slate-800 space-y-2 bg-white dark:bg-slate-900"
                >
                  {pendingAttachments.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {pendingAttachments.map((att, idx) => (
                        <span
                          key={idx}
                          className="inline-flex items-center space-x-1.5 px-2.5 py-1 bg-indigo-50 text-indigo-800 rounded-lg text-[11px] font-semibold"
                        >
                          {att.mimeType?.startsWith('image/') ? (
                            <ImageIcon className="w-3 h-3" />
                          ) : (
                            <FileText className="w-3 h-3" />
                          )}
                          <span className="max-w-[140px] truncate">{att.originalName}</span>
                          <button
                            type="button"
                            onClick={() =>
                              setPendingAttachments((prev) => prev.filter((_, i) => i !== idx))
                            }
                            className="text-red-500 cursor-pointer"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="flex items-end space-x-2">
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf"
                      multiple
                      className="hidden"
                      onChange={handleAttachFiles}
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      title="Joindre photo ou PDF (max 5 Mo)"
                    >
                      <Paperclip className="w-4 h-4" />
                    </button>

                    <textarea
                      rows={1}
                      data-testid="chat-message-input"
                      value={draftBody}
                      onChange={(e) => setDraftBody(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          handleSendMessage(e);
                        }
                      }}
                      placeholder="Écrire un message à votre interlocuteur AOTUC..."
                      className="flex-1 px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 resize-none"
                    />

                    <button
                      type="submit"
                      data-testid="chat-send-btn"
                      disabled={sending || (!draftBody.trim() && pendingAttachments.length === 0)}
                      className="px-4 py-2.5 bg-[#009460] hover:bg-emerald-700 text-white text-xs font-bold rounded-xl disabled:opacity-50 flex items-center space-x-1.5 cursor-pointer"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>{sending ? '...' : 'Envoyer'}</span>
                    </button>
                  </div>
                </form>
              )}
            </>
          )}
        </div>
      </div>

      {/* Modal: Start New Conversation */}
      {showNewModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 max-w-lg w-full p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <h3 className="text-base font-black text-slate-900 dark:text-white flex items-center space-x-2">
                <UserCheck className="w-5 h-5 text-[#009460]" />
                <span>Démarrer une conversation AOTUC</span>
              </h3>
              <button type="button" onClick={() => setShowNewModal(false)} className="text-slate-400 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateConversation} className="space-y-3.5">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                  {isResponsible ? 'Destinataire (Opérateur ou Responsable) *' : 'Responsable AOTUC destinataire *'}
                </label>
                <select
                  required
                  data-testid="chat-new-recipient-select"
                  value={newRecipientId}
                  onChange={(e) => setNewRecipientId(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                >
                  <option value="">Sélectionnez un interlocuteur...</option>
                  {contacts.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.fullName} — {ROLE_LABELS_FR[c.primaryRole] || c.roleLabel}
                      {c.communeName ? ` (${c.communeName})` : ''}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                  Objet de la demande (facultatif)
                </label>
                <input
                  type="text"
                  data-testid="chat-new-subject-input"
                  value={newSubject}
                  onChange={(e) => setNewSubject(e.target.value)}
                  placeholder="Ex: Vérification pièce justificative ou question validation..."
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                  Premier message *
                </label>
                <textarea
                  rows={3}
                  required
                  data-testid="chat-new-message-input"
                  value={newInitialMessage}
                  onChange={(e) => setNewInitialMessage(e.target.value)}
                  placeholder="Décrivez votre demande..."
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                />
              </div>

              <div className="flex justify-end space-x-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowNewModal(false)}
                  className="px-4 py-2 rounded-xl text-xs font-bold border border-slate-300 text-slate-700 cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  data-testid="chat-create-submit-btn"
                  disabled={creatingConv}
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-[#009460] hover:bg-emerald-700 text-white disabled:opacity-50 cursor-pointer"
                >
                  {creatingConv ? 'Envoi...' : 'Démarrer la conversation'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default MessagingView;
