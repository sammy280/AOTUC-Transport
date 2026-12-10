import 'dart:convert';
import 'dart:typed_data';
import 'package:http/http.dart' as http;
import '../auth/auth_service.dart';

class ChatServiceException implements Exception {
  final int statusCode;
  final String code;
  final String message;

  const ChatServiceException(this.statusCode, this.code, this.message);

  @override
  String toString() => message;
}

class ChatService {
  final AuthService authService;
  final http.Client _httpClient;

  ChatService({
    required this.authService,
    http.Client? httpClient,
  }) : _httpClient = httpClient ?? authService.httpClient;

  Future<Map<String, String>> _headers({bool jsonBody = true}) async {
    final deviceId = await authService.getOrCreateDeviceId();
    return {
      if (jsonBody) 'Content-Type': 'application/json',
      'Accept': 'application/json',
      if (authService.accessToken != null)
        'Authorization': 'Bearer ${authService.accessToken}',
      'X-Device-Id': deviceId,
    };
  }

  Future<dynamic> _decodeOrThrow(http.Response res) async {
    if (res.statusCode == 503) {
      await authService.handleMaintenanceResponse(res);
    }

    Map<String, dynamic>? body;
    try {
      final decoded = jsonDecode(res.body);
      if (decoded is Map<String, dynamic>) {
        body = decoded;
      }
    } catch (_) {}

    if (res.statusCode >= 200 && res.statusCode < 300) {
      return body?['data'] ?? body;
    }

    final code = body?['code']?.toString() ?? 'CHAT_HTTP_${res.statusCode}';
    final message = body?['message']?.toString() ??
        'Erreur serveur messagerie (${res.statusCode}).';
    throw ChatServiceException(res.statusCode, code, message);
  }

  Future<int> fetchUnreadCount() async {
    final uri = Uri.parse('${authService.backendBaseUrl}/api/v1/chat/unread-summary');
    final res = await _httpClient
        .get(uri, headers: await _headers(jsonBody: false))
        .timeout(const Duration(seconds: 6));
    final data = await _decodeOrThrow(res);
    if (data is Map) {
      return int.tryParse((data['unreadMessages'] ?? data['totalUnread'] ?? 0).toString()) ?? 0;
    }
    return 0;
  }

  Future<List<Map<String, dynamic>>> listContacts() async {
    final uri = Uri.parse('${authService.backendBaseUrl}/api/v1/chat/contacts');
    final res = await _httpClient
        .get(uri, headers: await _headers(jsonBody: false))
        .timeout(const Duration(seconds: 8));
    final data = await _decodeOrThrow(res);
    if (data is List) {
      return data.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList();
    }
    return [];
  }

  Future<Map<String, dynamic>> listConversations({
    String? status,
    String? search,
    bool unreadOnly = false,
  }) async {
    final query = <String, String>{};
    if (status != null && status.isNotEmpty && status != 'ALL') {
      query['status'] = status;
    }
    if (search != null && search.trim().isNotEmpty) {
      query['search'] = search.trim();
    }
    if (unreadOnly) {
      query['unreadOnly'] = 'true';
    }
    final uri = Uri.parse('${authService.backendBaseUrl}/api/v1/chat/conversations')
        .replace(queryParameters: query.isEmpty ? null : query);
    final res = await _httpClient
        .get(uri, headers: await _headers(jsonBody: false))
        .timeout(const Duration(seconds: 8));
    final data = await _decodeOrThrow(res);
    if (data is Map) {
      final rawItems = (data['items'] as List?) ?? const [];
      final summary = data['unreadSummary'] is Map
          ? Map<String, dynamic>.from(data['unreadSummary'] as Map)
          : const <String, dynamic>{'unreadMessages': 0, 'unreadConversations': 0};
      return {
        'items': rawItems.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList(),
        'unreadSummary': summary,
      };
    }
    return {
      'items': <Map<String, dynamic>>[],
      'unreadSummary': const <String, dynamic>{'unreadMessages': 0, 'unreadConversations': 0},
    };
  }

  Future<Map<String, dynamic>> createConversation({
    required String recipientUserId,
    String? subject,
    String? initialMessage,
    List<Map<String, dynamic>> attachments = const [],
  }) async {
    final uri = Uri.parse('${authService.backendBaseUrl}/api/v1/chat/conversations');
    final payload = <String, dynamic>{
      'recipientUserId': recipientUserId,
      if (subject != null && subject.trim().isNotEmpty) 'subject': subject.trim(),
      if (initialMessage != null && initialMessage.trim().isNotEmpty)
        'initialMessage': initialMessage.trim(),
      if (attachments.isNotEmpty) 'attachments': attachments,
    };
    final res = await _httpClient
        .post(uri, headers: await _headers(), body: jsonEncode(payload))
        .timeout(const Duration(seconds: 12));
    final data = await _decodeOrThrow(res);
    return data is Map ? Map<String, dynamic>.from(data) : <String, dynamic>{};
  }

  Future<Map<String, dynamic>> getConversationDetail(String conversationId) async {
    final uri = Uri.parse(
      '${authService.backendBaseUrl}/api/v1/chat/conversations/$conversationId/messages',
    );
    final res = await _httpClient
        .get(uri, headers: await _headers(jsonBody: false))
        .timeout(const Duration(seconds: 8));
    final data = await _decodeOrThrow(res);
    if (data is Map) {
      return {
        'conversation': data['conversation'] is Map
            ? Map<String, dynamic>.from(data['conversation'] as Map)
            : null,
        'messages': ((data['messages'] as List?) ?? const [])
            .whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e))
            .toList(),
      };
    }
    return {'conversation': null, 'messages': <Map<String, dynamic>>[]};
  }

  Future<Map<String, dynamic>> sendMessage({
    required String conversationId,
    String? body,
    List<Map<String, dynamic>> attachments = const [],
  }) async {
    final uri = Uri.parse(
      '${authService.backendBaseUrl}/api/v1/chat/conversations/$conversationId/messages',
    );
    final payload = <String, dynamic>{
      if (body != null && body.trim().isNotEmpty) 'body': body.trim(),
      if (attachments.isNotEmpty) 'attachments': attachments,
    };
    final res = await _httpClient
        .post(uri, headers: await _headers(), body: jsonEncode(payload))
        .timeout(const Duration(seconds: 12));
    final data = await _decodeOrThrow(res);
    return data is Map ? Map<String, dynamic>.from(data) : <String, dynamic>{};
  }

  Future<void> markAsRead(String conversationId) async {
    final uri = Uri.parse(
      '${authService.backendBaseUrl}/api/v1/chat/conversations/$conversationId/read',
    );
    final res = await _httpClient
        .post(uri, headers: await _headers(), body: jsonEncode(const <String, dynamic>{}))
        .timeout(const Duration(seconds: 6));
    await _decodeOrThrow(res);
  }

  Future<Map<String, dynamic>> updateConversationStatus({
    required String conversationId,
    String? status,
    String? responsibleUserId,
    String? reason,
  }) async {
    final uri = Uri.parse(
      '${authService.backendBaseUrl}/api/v1/chat/conversations/$conversationId/status',
    );
    final payload = <String, dynamic>{
      if (status != null) 'status': status,
      if (responsibleUserId != null) 'responsibleUserId': responsibleUserId,
      if (reason != null) 'reason': reason,
    };
    final res = await _httpClient
        .patch(uri, headers: await _headers(), body: jsonEncode(payload))
        .timeout(const Duration(seconds: 8));
    final data = await _decodeOrThrow(res);
    return data is Map ? Map<String, dynamic>.from(data) : <String, dynamic>{};
  }

  Future<Uint8List?> fetchAttachmentBytes(String downloadUrl) async {
    final normalized = downloadUrl.startsWith('http')
        ? downloadUrl
        : '${authService.backendBaseUrl}$downloadUrl';
    final uri = Uri.parse(normalized);
    final res = await _httpClient
        .get(uri, headers: await _headers(jsonBody: false))
        .timeout(const Duration(seconds: 12));
    if (res.statusCode == 503) {
      await authService.handleMaintenanceResponse(res);
      return null;
    }
    if (res.statusCode >= 200 && res.statusCode < 300) {
      return res.bodyBytes;
    }
    return null;
  }
}
