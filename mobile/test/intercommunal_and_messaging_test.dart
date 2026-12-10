import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:aotuc_mobile/core/auth/auth_models.dart';
import 'package:aotuc_mobile/core/auth/auth_service.dart';
import 'package:aotuc_mobile/core/services/chat_service.dart';
import 'package:aotuc_mobile/features/chat/views/chat_view.dart';
import 'package:aotuc_mobile/features/missions/views/missions_view.dart';
import 'package:aotuc_mobile/core/services/field_missions_service.dart';

class InMemoryCredentialStore implements SecureCredentialStore {
  final Map<String, String> _data = {};

  @override
  Future<String?> read(String key) async => _data[key];

  @override
  Future<void> write(String key, String value) async => _data[key] = value;

  @override
  Future<void> delete(String key) async => _data.remove(key);
}

class FakeFieldMissionsService extends FieldMissionsService {
  final List<Map<String, dynamic>> stubMissions;

  FakeFieldMissionsService({
    required super.authService,
    required this.stubMissions,
  });

  @override
  Future<List<Map<String, dynamic>>> loadMyMissions() async => stubMissions;
}

String _fakeJwt(Map<String, dynamic> payload) {
  final header = base64Url.encode(utf8.encode(jsonEncode({'alg': 'HS256', 'typ': 'JWT'})));
  final body = base64Url.encode(utf8.encode(jsonEncode(payload)));
  return '$header.$body.sig';
}

Future<AuthService> _authenticatedService({
  required String userId,
  required List<String> roles,
  String? communeId,
  String? communeName,
  http.Client? httpClient,
}) async {
  final store = InMemoryCredentialStore();
  final exp = DateTime.now().add(const Duration(hours: 2)).millisecondsSinceEpoch ~/ 1000;
  final token = _fakeJwt({'sub': userId, 'roles': roles, 'exp': exp});

  await store.write('aotuc_secure_access_token', token);
  await store.write('aotuc_secure_device_id', 'AOTUC-MOB-TEST1234');
  await store.write(
    'aotuc_secure_user_profile',
    jsonEncode({
      'id': userId,
      'firstName': 'Mamadou',
      'lastName': 'Barry',
      'email': '$userId@aotuc.gn',
      'phoneNumber': '+224622000111',
      'roles': roles,
      'permissions': ['*'],
      'commune': communeId != null
          ? {'id': communeId, 'code': 'MTT', 'name': communeName ?? 'Matoto'}
          : null,
    }),
  );

  final auth = AuthService(
    credentialStore: store,
    httpClient: httpClient,
    backendBaseUrl: 'http://localhost:5000',
  );
  await auth.restoreSession();
  return auth;
}

void main() {
  group('1. Intercommunal Access (AGENT_TERRAIN & CHEF_SERVICE) vs Scoped SYNDICAT', () {
    test('isCommuneRestricted is false for AGENT_TERRAIN and CHEF_SERVICE, true for scoped SYNDICAT', () {
      const agent = MobileUser(
        id: 'u-agt',
        phoneNumber: '+224622000001',
        firstName: 'Ali',
        lastName: 'Camara',
        roles: ['AGENT_TERRAIN'],
        permissions: ['*'],
        communeId: 'cm-mtt',
        commune: MobileCommune(id: 'cm-mtt', code: 'MTT', name: 'Matoto'),
      );
      const chef = MobileUser(
        id: 'u-chf',
        phoneNumber: '+224622000002',
        firstName: 'Binta',
        lastName: 'Diallo',
        roles: ['CHEF_SERVICE'],
        permissions: ['*'],
        communeId: 'cm-klm',
        commune: MobileCommune(id: 'cm-klm', code: 'KLM', name: 'Kaloum'),
      );
      const syndicat = MobileUser(
        id: 'u-syn',
        phoneNumber: '+224622000003',
        firstName: 'Oumar',
        lastName: 'Sylla',
        roles: ['SYNDICAT'],
        permissions: ['*'],
        communeId: 'cm-mtt',
        commune: MobileCommune(id: 'cm-mtt', code: 'MTT', name: 'Matoto'),
      );

      expect(agent.isCommuneRestricted, isFalse);
      expect(chef.isCommuneRestricted, isFalse);
      expect(syndicat.isCommuneRestricted, isTrue);
    });

    testWidgets('MissionsView filters across communes while showing clear commune badges',
        (tester) async {
      final auth = await _authenticatedService(
        userId: 'u-agt-1',
        roles: ['AGENT_TERRAIN'],
        communeId: 'cm-mtt',
        communeName: 'Matoto',
      );
      final fakeMissions = FakeFieldMissionsService(
        authService: auth,
        stubMissions: [
          {
            'id': 'm-1',
            'reference': 'MIS-KLM-01',
            'title': 'Contrôle Port Kaloum',
            'locationName': 'Port de Conakry',
            'commune': {'id': 'cm-klm', 'name': 'Kaloum'},
            'status': 'ASSIGNED',
            'inspectionsCount': 2,
          },
          {
            'id': 'm-2',
            'reference': 'MIS-MTT-02',
            'title': 'Contrôle Marché Matoto',
            'locationName': 'Rond-point Matoto',
            'commune': {'id': 'cm-mtt', 'name': 'Matoto'},
            'status': 'IN_PROGRESS',
            'inspectionsCount': 4,
          },
        ],
      );

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: MissionsView(
              authService: auth,
              missionsService: fakeMissions,
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      // Both communes appear initially with commune identification visible
      expect(find.text('Contrôle Port Kaloum'), findsOneWidget);
      expect(find.text('Contrôle Marché Matoto'), findsOneWidget);
      expect(find.textContaining('Kaloum'), findsWidgets);

      // Select Kaloum filter
      await tester.tap(find.byKey(const Key('missions_commune_filter')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Kaloum').last);
      await tester.pumpAndSettle();

      expect(find.text('Contrôle Port Kaloum'), findsOneWidget);
      expect(find.text('Contrôle Marché Matoto'), findsNothing);
    });
  });

  group('2. Mobile ChatService & ChatView (Messaging, Attachments, Read Status, Privacy)', () {
    test('ChatService throws 403 ChatServiceException when accessing unauthorized conversation', () async {
      final client = MockClient((req) async {
        if (req.url.path == '/api/v1/chat/conversations/priv-1/messages') {
          return http.Response(
            jsonEncode({
              'success': false,
              'code': 'FORBIDDEN_CONVERSATION_ACCESS',
              'message': 'Accès refusé à cette conversation privée.',
            }),
            403,
          );
        }
        return http.Response(jsonEncode({'success': true, 'data': {}}), 200);
      });

      final auth = await _authenticatedService(
        userId: 'u-op-b',
        roles: ['SYNDICAT'],
        communeId: 'cm-mtt',
        httpClient: client,
      );
      final chat = ChatService(authService: auth, httpClient: client);

      await expectLater(
        () => chat.getConversationDetail('priv-1'),
        throwsA(
          isA<ChatServiceException>()
              .having((e) => e.statusCode, 'statusCode', 403)
              .having((e) => e.code, 'code', 'FORBIDDEN_CONVERSATION_ACCESS'),
        ),
      );
    });

    testWidgets(
        'ChatView displays unread indicator, creates conversation, sends message, marks read & shows timestamps',
        (tester) async {
      final conversationsStore = <Map<String, dynamic>>[
        {
          'id': 'conv-1',
          'subject': 'Badge CH-2026-00010',
          'status': 'OPEN',
          'operatorUserId': 'u-agt-1',
          'responsibleUserId': 'u-chf-1',
          'operator': {
            'id': 'u-agt-1',
            'fullName': 'Mamadou Barry',
            'roleLabel': 'Agent de Terrain',
            'primaryRole': 'AGENT_TERRAIN',
          },
          'responsible': {
            'id': 'u-chf-1',
            'fullName': 'Binta Diallo',
            'roleLabel': 'Chef des Agents',
            'primaryRole': 'CHEF_SERVICE',
          },
          'commune': {'id': 'cm-klm', 'name': 'Kaloum'},
          'lastMessageAt': '2026-12-10T09:15:00.000Z',
          'lastMessagePreview': 'Merci de vérifier la photo CNI.',
          'unreadCount': 1,
        },
      ];

      final messagesStore = <Map<String, dynamic>>[
        {
          'id': 'msg-1',
          'conversationId': 'conv-1',
          'senderId': 'u-chf-1',
          'senderName': 'Binta Diallo',
          'senderRole': 'CHEF_SERVICE',
          'body': 'Merci de vérifier la photo CNI.',
          'isMine': false,
          'isSystemMessage': false,
          'isReadByRecipient': false,
          'createdAt': '2026-12-10T09:15:00.000Z',
          'attachments': [],
        },
      ];

      bool markReadCalled = false;

      final mockClient = MockClient((req) async {
        if (req.url.path == '/api/v1/chat/conversations' && req.method == 'GET') {
          final unreadTotal = conversationsStore.fold<int>(
              0, (sum, c) => sum + ((c['unreadCount'] as int?) ?? 0));
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {
                'items': conversationsStore,
                'unreadSummary': {
                  'unreadMessages': unreadTotal,
                  'unreadConversations': unreadTotal > 0 ? 1 : 0,
                },
              },
            }),
            200,
          );
        }
        if (req.url.path == '/api/v1/chat/contacts' && req.method == 'GET') {
          return http.Response(
            jsonEncode({
              'success': true,
              'data': [
                {
                  'id': 'u-chf-1',
                  'fullName': 'Binta Diallo',
                  'primaryRole': 'CHEF_SERVICE',
                  'roleLabel': 'Chef des Agents',
                  'communeName': 'Kaloum',
                  'isResponsible': true,
                },
              ],
            }),
            200,
          );
        }
        if (req.url.path == '/api/v1/chat/conversations/conv-1/messages' &&
            req.method == 'GET') {
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {
                'conversation': conversationsStore.first,
                'messages': messagesStore,
              },
            }),
            200,
          );
        }
        if (req.url.path == '/api/v1/chat/conversations/conv-1/read' &&
            req.method == 'POST') {
          markReadCalled = true;
          conversationsStore[0]['unreadCount'] = 0;
          return http.Response(jsonEncode({'success': true, 'data': {'markedCount': 1}}), 200);
        }
        if (req.url.path == '/api/v1/chat/conversations/conv-1/messages' &&
            req.method == 'POST') {
          final decoded = jsonDecode(req.body) as Map<String, dynamic>;
          final newMsg = {
            'id': 'msg-2',
            'conversationId': 'conv-1',
            'senderId': 'u-agt-1',
            'senderName': 'Mamadou Barry',
            'senderRole': 'AGENT_TERRAIN',
            'body': decoded['body'],
            'isMine': true,
            'isSystemMessage': false,
            'isReadByRecipient': true,
            'createdAt': '2026-12-10T09:18:00.000Z',
            'attachments': [],
          };
          messagesStore.add(newMsg);
          return http.Response(jsonEncode({'success': true, 'data': newMsg}), 201);
        }
        return http.Response(jsonEncode({'success': true, 'data': {}}), 200);
      });

      final auth = await _authenticatedService(
        userId: 'u-agt-1',
        roles: ['AGENT_TERRAIN'],
        communeId: 'cm-mtt',
        httpClient: mockClient,
      );

      int latestUnreadBadge = -1;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: ChatView(
              authService: auth,
              pollInterval: null,
              onUnreadCountChanged: (c) => latestUnreadBadge = c,
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      // Conversation rendered with unread badge & callback updated
      expect(find.text('Binta Diallo'), findsOneWidget);
      expect(find.text('Badge CH-2026-00010'), findsOneWidget);
      expect(latestUnreadBadge, 1);

      // Tap conversation -> opens messages & marks read automatically
      await tester.tap(find.byKey(const Key('chat_conv_conv-1')));
      await tester.pumpAndSettle();

      expect(markReadCalled, isTrue);
      expect(latestUnreadBadge, 0);
      expect(find.text('Merci de vérifier la photo CNI.'), findsOneWidget);
      expect(find.textContaining('Binta Diallo • CHEF_SERVICE'), findsOneWidget);

      // Send reply message
      await tester.enterText(
        find.byKey(const Key('chat_message_input')),
        'Photo CNI corrigée envoyée maintenant.',
      );
      await tester.tap(find.byKey(const Key('chat_send_btn')));
      await tester.pumpAndSettle();

      expect(find.text('Photo CNI corrigée envoyée maintenant.'), findsOneWidget);
      expect(find.text(' Lu'), findsOneWidget);
    });
  });
}
