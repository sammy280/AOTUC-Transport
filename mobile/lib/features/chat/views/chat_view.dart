import 'dart:async';
import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import '../../../core/auth/auth_service.dart';
import '../../../core/services/chat_service.dart';
import '../../../core/services/media_and_gps_service.dart';

class ChatView extends StatefulWidget {
  final AuthService authService;
  final ChatService? chatService;
  final ValueChanged<int>? onUnreadCountChanged;
  final Duration? pollInterval;

  const ChatView({
    super.key,
    required this.authService,
    this.chatService,
    this.onUnreadCountChanged,
    this.pollInterval = const Duration(seconds: 6),
  });

  @override
  State<ChatView> createState() => _ChatViewState();
}

class _ChatViewState extends State<ChatView> {
  static const List<String> _responsibleRoles = [
    'CHEF_SERVICE',
    'DIRECTOR',
    'SUPER_ADMIN',
    'IT',
  ];

  late final ChatService _chatService;
  final TextEditingController _searchController = TextEditingController();
  final TextEditingController _composerController = TextEditingController();
  final ScrollController _messagesScrollController = ScrollController();

  List<Map<String, dynamic>> _conversations = [];
  List<Map<String, dynamic>> _contacts = [];
  List<Map<String, dynamic>> _messages = [];
  Map<String, dynamic>? _activeConversation;

  final List<Map<String, dynamic>> _pendingAttachments = [];
  final Map<String, Uint8List> _imageCache = {};

  String _statusFilter = 'ALL';
  bool _unreadOnly = false;
  bool _loadingList = true;
  bool _loadingThread = false;
  bool _sending = false;
  String? _errorBanner;
  int _lastKnownUnread = 0;

  Timer? _pollTimer;

  bool get _isResponsible {
    final user = widget.authService.currentUser;
    if (user == null) return false;
    return user.roles.any(_responsibleRoles.contains);
  }

  @override
  void initState() {
    super.initState();
    _chatService = widget.chatService ?? ChatService(authService: widget.authService);
    _loadConversations();
    if (widget.pollInterval != null) {
      _pollTimer = Timer.periodic(widget.pollInterval!, (_) => _silentRefresh());
    }
  }

  @override
  void dispose() {
    _pollTimer?.cancel();
    _searchController.dispose();
    _composerController.dispose();
    _messagesScrollController.dispose();
    super.dispose();
  }

  Future<void> _silentRefresh() async {
    if (!mounted) return;
    await _loadConversations(silent: true);
    final activeId = _activeConversation?['id']?.toString();
    if (activeId != null) {
      await _openConversation(activeId, silent: true);
    }
  }

  Future<void> _loadConversations({bool silent = false}) async {
    if (!silent && mounted) {
      setState(() {
        _loadingList = true;
        _errorBanner = null;
      });
    }
    try {
      final result = await _chatService.listConversations(
        status: _statusFilter,
        search: _searchController.text,
        unreadOnly: _unreadOnly,
      );
      if (!mounted) return;
      final items = (result['items'] as List<Map<String, dynamic>>?) ?? [];
      final summary = result['unreadSummary'] as Map<String, dynamic>? ?? {};
      final totalUnread =
          int.tryParse((summary['unreadMessages'] ?? 0).toString()) ?? 0;

      if (silent && totalUnread > _lastKnownUnread) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              'Nouveau message AOTUC ($totalUnread non lu${totalUnread > 1 ? 's' : ''})',
            ),
            backgroundColor: const Color(0xFF009460),
            duration: const Duration(seconds: 3),
          ),
        );
      }
      _lastKnownUnread = totalUnread;
      widget.onUnreadCountChanged?.call(totalUnread);

      setState(() {
        _conversations = items;
        _loadingList = false;
        _errorBanner = null;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loadingList = false;
        if (!silent) {
          _errorBanner =
              'Connexion requise pour la messagerie (${e.toString()}). Vos brouillons locaux restent protégés.';
        }
      });
    }
  }

  Future<void> _openConversation(String conversationId, {bool silent = false}) async {
    if (!silent && mounted) {
      setState(() {
        _loadingThread = true;
        _errorBanner = null;
      });
    }
    try {
      final detail = await _chatService.getConversationDetail(conversationId);
      if (!mounted) return;
      final conv = detail['conversation'] as Map<String, dynamic>?;
      final msgs = (detail['messages'] as List<Map<String, dynamic>>?) ?? [];

      setState(() {
        _activeConversation = conv;
        _messages = msgs;
        _loadingThread = false;
      });

      final unreadCount = int.tryParse((conv?['unreadCount'] ?? 0).toString()) ?? 0;
      if (unreadCount > 0) {
        await _chatService.markAsRead(conversationId);
        await _loadConversations(silent: true);
      }

      if (!silent) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (_messagesScrollController.hasClients) {
            _messagesScrollController.jumpTo(
              _messagesScrollController.position.maxScrollExtent,
            );
          }
        });
      }
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loadingThread = false;
        _errorBanner = e.toString();
      });
    }
  }

  Future<void> _pickAttachmentImage(
    ImageSource source, {
    List<Map<String, dynamic>>? targetList,
    VoidCallback? onUpdated,
  }) async {
    try {
      final captured = await MediaAndGpsService.pickDocumentImage(
        category: 'CHAT_ATTACHMENT',
        label: 'Pièce jointe messagerie',
        source: source,
      );
      if (captured == null || !mounted) return;
      final item = <String, dynamic>{
        'originalName': captured.originalName,
        'mimeType': captured.mimeType,
        'base64Data': captured.base64Data,
        'sizeBytes': captured.sizeBytes,
        if (captured.fileHashSha256 != null) 'fileHashSha256': captured.fileHashSha256,
      };
      if (targetList != null) {
        targetList.add(item);
        onUpdated?.call();
      } else {
        setState(() {
          if (_pendingAttachments.length < 5) {
            _pendingAttachments.add(item);
          }
        });
      }
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(e.toString()),
          backgroundColor: const Color(0xFFCE1126),
        ),
      );
    }
  }

  Future<void> _sendMessage() async {
    final convId = _activeConversation?['id']?.toString();
    if (convId == null) return;
    final text = _composerController.text.trim();
    if (text.isEmpty && _pendingAttachments.isEmpty) return;

    setState(() => _sending = true);
    try {
      await _chatService.sendMessage(
        conversationId: convId,
        body: text,
        attachments: List<Map<String, dynamic>>.from(_pendingAttachments),
      );
      if (!mounted) return;
      _composerController.clear();
      setState(() {
        _pendingAttachments.clear();
        _sending = false;
      });
      await _openConversation(convId);
      await _loadConversations(silent: true);
    } catch (e) {
      if (!mounted) return;
      setState(() => _sending = false);
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(e.toString()),
          backgroundColor: const Color(0xFFCE1126),
        ),
      );
    }
  }

  Future<void> _updateStatus(String status) async {
    final convId = _activeConversation?['id']?.toString();
    if (convId == null) return;
    try {
      await _chatService.updateConversationStatus(
        conversationId: convId,
        status: status,
      );
      await _openConversation(convId);
      await _loadConversations(silent: true);
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(e.toString()), backgroundColor: const Color(0xFFCE1126)),
      );
    }
  }

  Future<void> _openNewConversationDialog() async {
    if (_contacts.isEmpty) {
      try {
        final loaded = await _chatService.listContacts();
        if (mounted) {
          setState(() => _contacts = loaded);
        }
      } catch (e) {
        if (!mounted) return;
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(e.toString()), backgroundColor: const Color(0xFFCE1126)),
        );
        return;
      }
    }

    if (!mounted) return;
    String? selectedRecipientId =
        _contacts.isNotEmpty ? _contacts.first['id']?.toString() : null;
    final subjectCtrl = TextEditingController();
    final msgCtrl = TextEditingController();
    final modalAttachments = <Map<String, dynamic>>[];
    bool submitting = false;

    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(18)),
      ),
      builder: (ctx) {
        return StatefulBuilder(
          builder: (modalCtx, setModalState) {
            return Padding(
              padding: EdgeInsets.only(
                left: 16,
                right: 16,
                top: 16,
                bottom: MediaQuery.of(modalCtx).viewInsets.bottom + 16,
              ),
              child: SingleChildScrollView(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Text(
                          _isResponsible
                              ? 'Contacter un opérateur / collègue'
                              : 'Écrire à un responsable AOTUC',
                          style: const TextStyle(
                            fontSize: 16,
                            fontWeight: FontWeight.bold,
                            color: Color(0xFF0B1E36),
                          ),
                        ),
                        IconButton(
                          icon: const Icon(Icons.close),
                          onPressed: () => Navigator.of(modalCtx).pop(),
                        ),
                      ],
                    ),
                    const SizedBox(height: 8),
                    DropdownButtonFormField<String>(
                      key: const Key('chat_recipient_dropdown'),
                      initialValue: selectedRecipientId,
                      isExpanded: true,
                      decoration: const InputDecoration(
                        labelText: 'Destinataire *',
                        border: OutlineInputBorder(),
                        isDense: true,
                      ),
                      items: _contacts.map((c) {
                        final id = c['id'].toString();
                        final name = c['fullName']?.toString() ?? 'Utilisateur';
                        final role = c['roleLabel']?.toString() ??
                            c['primaryRole']?.toString() ??
                            '';
                        final comm = c['communeName']?.toString();
                        return DropdownMenuItem<String>(
                          value: id,
                          child: Text(
                            '$name ($role)${comm != null ? ' • $comm' : ''}',
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(fontSize: 13),
                          ),
                        );
                      }).toList(),
                      onChanged: (val) => setModalState(() => selectedRecipientId = val),
                    ),
                    const SizedBox(height: 10),
                    TextField(
                      key: const Key('chat_subject_input'),
                      controller: subjectCtrl,
                      decoration: const InputDecoration(
                        labelText: 'Objet (optionnel)',
                        hintText: 'Ex: Dossier CH-2026-00012 / Problème terrain',
                        border: OutlineInputBorder(),
                        isDense: true,
                      ),
                    ),
                    const SizedBox(height: 10),
                    TextField(
                      key: const Key('chat_initial_message_input'),
                      controller: msgCtrl,
                      maxLines: 3,
                      decoration: const InputDecoration(
                        labelText: 'Message *',
                        hintText: 'Décrivez votre demande...',
                        border: OutlineInputBorder(),
                      ),
                    ),
                    const SizedBox(height: 8),
                    Wrap(
                      spacing: 8,
                      children: [
                        OutlinedButton.icon(
                          onPressed: () => _pickAttachmentImage(
                            ImageSource.camera,
                            targetList: modalAttachments,
                            onUpdated: () => setModalState(() {}),
                          ),
                          icon: const Icon(Icons.camera_alt_outlined, size: 16),
                          label: const Text('Photo', style: TextStyle(fontSize: 12)),
                        ),
                        OutlinedButton.icon(
                          onPressed: () => _pickAttachmentImage(
                            ImageSource.gallery,
                            targetList: modalAttachments,
                            onUpdated: () => setModalState(() {}),
                          ),
                          icon: const Icon(Icons.photo_library_outlined, size: 16),
                          label: const Text('Galerie', style: TextStyle(fontSize: 12)),
                        ),
                      ],
                    ),
                    if (modalAttachments.isNotEmpty) ...[
                      const SizedBox(height: 6),
                      Wrap(
                        spacing: 6,
                        children: modalAttachments
                            .asMap()
                            .entries
                            .map(
                              (entry) => Chip(
                                label: Text(
                                  entry.value['originalName'].toString(),
                                  style: const TextStyle(fontSize: 11),
                                ),
                                onDeleted: () => setModalState(
                                  () => modalAttachments.removeAt(entry.key),
                                ),
                              ),
                            )
                            .toList(),
                      ),
                    ],
                    const SizedBox(height: 12),
                    ElevatedButton.icon(
                      key: const Key('chat_create_submit_btn'),
                      style: ElevatedButton.styleFrom(
                        backgroundColor: const Color(0xFF009460),
                        foregroundColor: Colors.white,
                        padding: const EdgeInsets.symmetric(vertical: 12),
                      ),
                      onPressed: submitting ||
                              selectedRecipientId == null ||
                              (msgCtrl.text.trim().isEmpty && modalAttachments.isEmpty)
                          ? null
                          : () async {
                              setModalState(() => submitting = true);
                              try {
                                final created = await _chatService.createConversation(
                                  recipientUserId: selectedRecipientId!,
                                  subject: subjectCtrl.text,
                                  initialMessage: msgCtrl.text,
                                  attachments: modalAttachments,
                                );
                                if (!modalCtx.mounted) return;
                                Navigator.of(modalCtx).pop();
                                final convId =
                                    created['conversation']?['id']?.toString() ??
                                        created['id']?.toString();
                                await _loadConversations(silent: true);
                                if (convId != null) {
                                  await _openConversation(convId);
                                }
                              } catch (e) {
                                setModalState(() => submitting = false);
                                if (mounted) {
                                  ScaffoldMessenger.of(context).showSnackBar(
                                    SnackBar(
                                      content: Text(e.toString()),
                                      backgroundColor: const Color(0xFFCE1126),
                                    ),
                                  );
                                }
                              }
                            },
                      icon: const Icon(Icons.send, size: 16),
                      label: Text(
                        submitting ? 'Envoi...' : 'Démarrer la conversation',
                      ),
                    ),
                  ],
                ),
              ),
            );
          },
        );
      },
    );
  }

  String _formatTimestamp(dynamic raw) {
    if (raw == null) return '';
    final dt = DateTime.tryParse(raw.toString())?.toLocal();
    if (dt == null) return raw.toString();
    final dd = dt.day.toString().padLeft(2, '0');
    final mm = dt.month.toString().padLeft(2, '0');
    final hh = dt.hour.toString().padLeft(2, '0');
    final min = dt.minute.toString().padLeft(2, '0');
    return '$dd/$mm $hh:$min';
  }

  Widget _buildStatusBadge(String status) {
    Color bg;
    Color fg;
    String label;
    switch (status) {
      case 'RESOLVED':
        bg = const Color(0xFFDCFCE7);
        fg = const Color(0xFF15803D);
        label = 'Résolue';
        break;
      case 'CLOSED':
        bg = const Color(0xFFE2E8F0);
        fg = const Color(0xFF334155);
        label = 'Clôturée';
        break;
      default:
        bg = const Color(0xFFDBEAFE);
        fg = const Color(0xFF1D4ED8);
        label = 'Ouverte';
    }
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
      decoration: BoxDecoration(color: bg, borderRadius: BorderRadius.circular(12)),
      child: Text(label, style: TextStyle(color: fg, fontSize: 10, fontWeight: FontWeight.bold)),
    );
  }

  Widget _buildAttachmentPreview(Map<String, dynamic> att) {
    final attId = att['id']?.toString() ?? '';
    final name = att['originalName']?.toString() ?? 'Pièce jointe';
    final isImage = att['isImage'] == true ||
        (att['mimeType']?.toString().startsWith('image/') ?? false);
    final downloadUrl = att['downloadUrl']?.toString() ?? '';

    if (isImage && _imageCache.containsKey(attId)) {
      return Padding(
        padding: const EdgeInsets.only(top: 6),
        child: ClipRRect(
          borderRadius: BorderRadius.circular(8),
          child: Image.memory(
            _imageCache[attId]!,
            width: 180,
            height: 130,
            fit: BoxFit.cover,
          ),
        ),
      );
    }

    return Padding(
      padding: const EdgeInsets.only(top: 6),
      child: OutlinedButton.icon(
        style: OutlinedButton.styleFrom(
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
          visualDensity: VisualDensity.compact,
        ),
        onPressed: () async {
          if (downloadUrl.isEmpty) return;
          final bytes = await _chatService.fetchAttachmentBytes(downloadUrl);
          if (!mounted) return;
          if (bytes == null) {
            ScaffoldMessenger.of(context).showSnackBar(
              const SnackBar(
                content: Text('Impossible de charger la pièce jointe.'),
                backgroundColor: Color(0xFFCE1126),
              ),
            );
            return;
          }
          if (isImage) {
            setState(() => _imageCache[attId] = bytes);
          } else {
            ScaffoldMessenger.of(context).showSnackBar(
              SnackBar(
                content: Text('Document téléchargé ($name • ${bytes.length} octets)'),
                backgroundColor: const Color(0xFF009460),
              ),
            );
          }
        },
        icon: Icon(isImage ? Icons.image_outlined : Icons.picture_as_pdf_outlined, size: 16),
        label: Text(
          isImage ? 'Afficher photo ($name)' : name,
          style: const TextStyle(fontSize: 11),
          overflow: TextOverflow.ellipsis,
        ),
      ),
    );
  }

  Widget _buildConversationList() {
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 12, 12, 8),
          child: Column(
            children: [
              Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text(
                          'Messagerie interne AOTUC',
                          style: TextStyle(
                            fontSize: 16,
                            fontWeight: FontWeight.bold,
                            color: Color(0xFF0B1E36),
                          ),
                        ),
                        Text(
                          _isResponsible
                              ? 'Échanges privés avec les opérateurs'
                              : 'Assistance directe auprès des responsables AOTUC',
                          style: TextStyle(fontSize: 11, color: Colors.grey[700]),
                        ),
                      ],
                    ),
                  ),
                  ElevatedButton.icon(
                    key: const Key('chat_new_conversation_btn'),
                    style: ElevatedButton.styleFrom(
                      backgroundColor: const Color(0xFF009460),
                      foregroundColor: Colors.white,
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                    ),
                    onPressed: _openNewConversationDialog,
                    icon: const Icon(Icons.add_comment_outlined, size: 16),
                    label: const Text('Nouveau', style: TextStyle(fontSize: 12)),
                  ),
                ],
              ),
              const SizedBox(height: 8),
              Row(
                children: [
                  Expanded(
                    child: TextField(
                      key: const Key('chat_search_input'),
                      controller: _searchController,
                      decoration: InputDecoration(
                        hintText: 'Rechercher une discussion...',
                        prefixIcon: const Icon(Icons.search, size: 18),
                        isDense: true,
                        border: OutlineInputBorder(borderRadius: BorderRadius.circular(10)),
                        contentPadding: const EdgeInsets.symmetric(vertical: 8),
                      ),
                      onSubmitted: (_) => _loadConversations(),
                    ),
                  ),
                  const SizedBox(width: 8),
                  FilterChip(
                    label: const Text('Non lus', style: TextStyle(fontSize: 11)),
                    selected: _unreadOnly,
                    onSelected: (val) {
                      setState(() => _unreadOnly = val);
                      _loadConversations();
                    },
                  ),
                  IconButton(
                    icon: const Icon(Icons.refresh, size: 20),
                    onPressed: () => _loadConversations(),
                    tooltip: 'Actualiser',
                  ),
                ],
              ),
              const SizedBox(height: 6),
              SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: Row(
                  children: [
                    for (final entry in const [
                      ('ALL', 'Tous'),
                      ('OPEN', 'Ouvertes'),
                      ('RESOLVED', 'Résolues'),
                      ('CLOSED', 'Clôturées'),
                    ])
                      Padding(
                        padding: const EdgeInsets.only(right: 6),
                        child: ChoiceChip(
                          label: Text(entry.$2, style: const TextStyle(fontSize: 11)),
                          selected: _statusFilter == entry.$1,
                          onSelected: (_) {
                            setState(() => _statusFilter = entry.$1);
                            _loadConversations();
                          },
                        ),
                      ),
                  ],
                ),
              ),
            ],
          ),
        ),
        if (_errorBanner != null)
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
            child: Container(
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(
                color: const Color(0xFFFEF3C7),
                borderRadius: BorderRadius.circular(8),
                border: Border.all(color: const Color(0xFFF59E0B)),
              ),
              child: Text(
                _errorBanner!,
                style: const TextStyle(fontSize: 12, color: Color(0xFF92400E)),
              ),
            ),
          ),
        Expanded(
          child: _loadingList
              ? const Center(child: CircularProgressIndicator())
              : _conversations.isEmpty
                  ? Center(
                      child: Padding(
                        padding: const EdgeInsets.all(24),
                        child: Text(
                          'Aucune conversation pour le moment.\nAppuyez sur "Nouveau" pour contacter un responsable AOTUC.',
                          textAlign: TextAlign.center,
                          style: TextStyle(color: Colors.grey[600], fontSize: 13),
                        ),
                      ),
                    )
                  : RefreshIndicator(
                      onRefresh: _loadConversations,
                      child: ListView.separated(
                        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                        itemCount: _conversations.length,
                        separatorBuilder: (_, __) => const SizedBox(height: 6),
                        itemBuilder: (context, index) {
                          final conv = _conversations[index];
                          final currentId = widget.authService.currentUser?.id;
                          final isOperatorViewer =
                              conv['operatorUserId']?.toString() == currentId;
                          final counterpart = (isOperatorViewer
                                  ? conv['responsible']
                                  : conv['operator']) as Map<String, dynamic>? ??
                              {};
                          final unread =
                              int.tryParse((conv['unreadCount'] ?? 0).toString()) ?? 0;
                          final commune = conv['commune'] is Map
                              ? conv['commune']['name']?.toString()
                              : null;

                          return Card(
                            key: Key('chat_conv_${conv['id']}'),
                            elevation: unread > 0 ? 2 : 0.5,
                            shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(12),
                              side: BorderSide(
                                color: unread > 0
                                    ? const Color(0xFF009460)
                                    : Colors.grey.shade300,
                              ),
                            ),
                            child: ListTile(
                              onTap: () => _openConversation(conv['id'].toString()),
                              leading: CircleAvatar(
                                backgroundColor: const Color(0xFF0B1E36),
                                child: Text(
                                  (counterpart['fullName']?.toString() ?? 'A')
                                      .substring(0, 1)
                                      .toUpperCase(),
                                  style: const TextStyle(color: Colors.white),
                                ),
                              ),
                              title: Row(
                                children: [
                                  Expanded(
                                    child: Text(
                                      counterpart['fullName']?.toString() ?? 'Interlocuteur',
                                      style: TextStyle(
                                        fontSize: 13,
                                        fontWeight:
                                            unread > 0 ? FontWeight.bold : FontWeight.w600,
                                      ),
                                      overflow: TextOverflow.ellipsis,
                                    ),
                                  ),
                                  _buildStatusBadge(conv['status']?.toString() ?? 'OPEN'),
                                ],
                              ),
                              subtitle: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    '${counterpart['roleLabel'] ?? counterpart['primaryRole'] ?? ''}'
                                    '${commune != null ? ' • $commune' : ''}',
                                    style: TextStyle(fontSize: 10, color: Colors.grey[600]),
                                  ),
                                  if (conv['subject'] != null)
                                    Text(
                                      conv['subject'].toString(),
                                      style: const TextStyle(
                                        fontSize: 11,
                                        fontWeight: FontWeight.w600,
                                      ),
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                    ),
                                  Text(
                                    conv['lastMessagePreview']?.toString() ?? '',
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: const TextStyle(fontSize: 12),
                                  ),
                                ],
                              ),
                              trailing: Column(
                                mainAxisAlignment: MainAxisAlignment.center,
                                crossAxisAlignment: CrossAxisAlignment.end,
                                children: [
                                  Text(
                                    _formatTimestamp(conv['lastMessageAt']),
                                    style: TextStyle(fontSize: 10, color: Colors.grey[600]),
                                  ),
                                  if (unread > 0) ...[
                                    const SizedBox(height: 4),
                                    Container(
                                      padding: const EdgeInsets.symmetric(
                                          horizontal: 7, vertical: 2),
                                      decoration: BoxDecoration(
                                        color: const Color(0xFF009460),
                                        borderRadius: BorderRadius.circular(10),
                                      ),
                                      child: Text(
                                        '$unread',
                                        style: const TextStyle(
                                          color: Colors.white,
                                          fontSize: 10,
                                          fontWeight: FontWeight.bold,
                                        ),
                                      ),
                                    ),
                                  ],
                                ],
                              ),
                            ),
                          );
                        },
                      ),
                    ),
        ),
      ],
    );
  }

  Widget _buildThreadView() {
    final conv = _activeConversation!;
    final currentId = widget.authService.currentUser?.id;
    final isOperatorViewer = conv['operatorUserId']?.toString() == currentId;
    final counterpart =
        (isOperatorViewer ? conv['responsible'] : conv['operator'])
                as Map<String, dynamic>? ??
            {};
    final isClosed = conv['status']?.toString() == 'CLOSED';

    return Column(
      children: [
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 8),
          decoration: BoxDecoration(
            color: Colors.white,
            border: Border(bottom: BorderSide(color: Colors.grey.shade300)),
          ),
          child: Row(
            children: [
              IconButton(
                key: const Key('chat_back_btn'),
                icon: const Icon(Icons.arrow_back),
                onPressed: () {
                  setState(() {
                    _activeConversation = null;
                    _messages = [];
                  });
                  _loadConversations(silent: true);
                },
              ),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      counterpart['fullName']?.toString() ?? 'Interlocuteur',
                      style: const TextStyle(fontSize: 14, fontWeight: FontWeight.bold),
                      overflow: TextOverflow.ellipsis,
                    ),
                    Text(
                      '${counterpart['roleLabel'] ?? ''}${conv['subject'] != null ? ' • ${conv['subject']}' : ''}',
                      style: TextStyle(fontSize: 11, color: Colors.grey[700]),
                      overflow: TextOverflow.ellipsis,
                    ),
                  ],
                ),
              ),
              _buildStatusBadge(conv['status']?.toString() ?? 'OPEN'),
              if (_isResponsible)
                PopupMenuButton<String>(
                  key: const Key('chat_status_menu_btn'),
                  onSelected: _updateStatus,
                  itemBuilder: (_) => const [
                    PopupMenuItem(value: 'OPEN', child: Text('Marquer Ouverte')),
                    PopupMenuItem(value: 'RESOLVED', child: Text('Marquer Résolue')),
                    PopupMenuItem(value: 'CLOSED', child: Text('Clôturer')),
                  ],
                ),
            ],
          ),
        ),
        Expanded(
          child: _loadingThread
              ? const Center(child: CircularProgressIndicator())
              : ListView.builder(
                  controller: _messagesScrollController,
                  padding: const EdgeInsets.all(12),
                  itemCount: _messages.length,
                  itemBuilder: (context, index) {
                    final msg = _messages[index];
                    if (msg['isSystemMessage'] == true) {
                      return Center(
                        child: Container(
                          margin: const EdgeInsets.symmetric(vertical: 6),
                          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                          decoration: BoxDecoration(
                            color: Colors.grey.shade200,
                            borderRadius: BorderRadius.circular(10),
                          ),
                          child: Text(
                            msg['body']?.toString() ?? '',
                            style: TextStyle(fontSize: 11, color: Colors.grey.shade700),
                          ),
                        ),
                      );
                    }

                    final isMine = msg['isMine'] == true;
                    final isRead = msg['isReadByRecipient'] == true;
                    final attachments =
                        (msg['attachments'] as List?)?.whereType<Map>().toList() ?? [];

                    return Align(
                      alignment: isMine ? Alignment.centerRight : Alignment.centerLeft,
                      child: Container(
                        constraints: const BoxConstraints(maxWidth: 310),
                        margin: const EdgeInsets.symmetric(vertical: 4),
                        padding: const EdgeInsets.all(10),
                        decoration: BoxDecoration(
                          color: isMine ? const Color(0xFF0B1E36) : Colors.grey.shade100,
                          borderRadius: BorderRadius.circular(12),
                          border: isMine
                              ? null
                              : Border.all(color: Colors.grey.shade300),
                        ),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              '${msg['senderName'] ?? ''} • ${msg['senderRole'] ?? ''}',
                              style: TextStyle(
                                fontSize: 10,
                                fontWeight: FontWeight.bold,
                                color: isMine
                                    ? const Color(0xFFFCD116)
                                    : const Color(0xFF009460),
                              ),
                            ),
                            if (msg['body'] != null &&
                                msg['body'].toString().trim().isNotEmpty) ...[
                              const SizedBox(height: 4),
                              Text(
                                msg['body'].toString(),
                                style: TextStyle(
                                  fontSize: 13,
                                  color: isMine ? Colors.white : Colors.black87,
                                ),
                              ),
                            ],
                            for (final att in attachments)
                              _buildAttachmentPreview(Map<String, dynamic>.from(att)),
                            const SizedBox(height: 4),
                            Row(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Text(
                                  _formatTimestamp(msg['createdAt']),
                                  style: TextStyle(
                                    fontSize: 10,
                                    color: isMine ? Colors.white70 : Colors.grey[600],
                                  ),
                                ),
                                if (isMine) ...[
                                  const SizedBox(width: 4),
                                  Icon(
                                    isRead ? Icons.done_all : Icons.done,
                                    size: 14,
                                    color: isRead
                                        ? const Color(0xFF4ADE80)
                                        : Colors.white60,
                                  ),
                                  Text(
                                    isRead ? ' Lu' : ' Envoyé',
                                    style: TextStyle(
                                      fontSize: 9,
                                      color: isRead
                                          ? const Color(0xFF4ADE80)
                                          : Colors.white60,
                                    ),
                                  ),
                                ],
                              ],
                            ),
                          ],
                        ),
                      ),
                    );
                  },
                ),
        ),
        if (_pendingAttachments.isNotEmpty)
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
            color: Colors.grey.shade100,
            child: Wrap(
              spacing: 6,
              children: _pendingAttachments
                  .asMap()
                  .entries
                  .map(
                    (entry) => Chip(
                      label: Text(
                        entry.value['originalName'].toString(),
                        style: const TextStyle(fontSize: 11),
                      ),
                      onDeleted: () =>
                          setState(() => _pendingAttachments.removeAt(entry.key)),
                    ),
                  )
                  .toList(),
            ),
          ),
        SafeArea(
          top: false,
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 8),
            decoration: BoxDecoration(
              color: Colors.white,
              border: Border(top: BorderSide(color: Colors.grey.shade300)),
            ),
            child: isClosed
                ? const Text(
                    'Conversation clôturée par un responsable AOTUC.',
                    textAlign: TextAlign.center,
                    style: TextStyle(fontSize: 12, color: Colors.grey),
                  )
                : Row(
                    children: [
                      IconButton(
                        icon: const Icon(Icons.camera_alt_outlined, size: 20),
                        tooltip: 'Prendre une photo',
                        onPressed: () => _pickAttachmentImage(ImageSource.camera),
                      ),
                      IconButton(
                        icon: const Icon(Icons.photo_library_outlined, size: 20),
                        tooltip: 'Joindre une image',
                        onPressed: () => _pickAttachmentImage(ImageSource.gallery),
                      ),
                      Expanded(
                        child: TextField(
                          key: const Key('chat_message_input'),
                          controller: _composerController,
                          minLines: 1,
                          maxLines: 3,
                          decoration: const InputDecoration(
                            hintText: 'Votre message...',
                            border: OutlineInputBorder(),
                            isDense: true,
                            contentPadding:
                                EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                          ),
                        ),
                      ),
                      const SizedBox(width: 6),
                      IconButton.filled(
                        key: const Key('chat_send_btn'),
                        style: IconButton.styleFrom(
                          backgroundColor: const Color(0xFF009460),
                          foregroundColor: Colors.white,
                        ),
                        onPressed: _sending ? null : _sendMessage,
                        icon: const Icon(Icons.send, size: 18),
                      ),
                    ],
                  ),
          ),
        ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    if (_activeConversation != null) {
      return _buildThreadView();
    }
    return _buildConversationList();
  }
}
