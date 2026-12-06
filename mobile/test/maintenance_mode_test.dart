import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'package:aotuc_mobile/core/auth/auth_service.dart';
import 'package:aotuc_mobile/core/database/offline_database.dart';
import 'package:aotuc_mobile/core/security/local_crypto_service.dart';
import 'package:aotuc_mobile/core/sync/sync_manager.dart';
import 'package:aotuc_mobile/main.dart';

class _InMemoryCredentialStore implements SecureCredentialStore {
  final Map<String, String> _data = {};

  @override
  Future<void> delete(String key) async {
    _data.remove(key);
  }

  @override
  Future<String?> read(String key) async => _data[key];

  @override
  Future<void> write(String key, String value) async {
    _data[key] = value;
  }
}

String _makeValidJwt() {
  final header = base64Url.encode(utf8.encode(jsonEncode({'alg': 'HS256', 'typ': 'JWT'})));
  final expSeconds = DateTime.now().add(const Duration(hours: 4)).millisecondsSinceEpoch ~/ 1000;
  final payload = base64Url.encode(utf8.encode(jsonEncode({'sub': 'u1', 'exp': expSeconds})));
  return '$header.$payload.sig';
}

void main() {
  setUp(() {
    OfflineDatabase.enableInMemoryTestMode();
    LocalCryptoService.setTestMasterKey(List<int>.generate(32, (i) => i + 1));
  });

  testWidgets('Non-IT agent sees MaintenanceScreen on 503 MAINTENANCE_MODE and unlocks when operational',
      (WidgetTester tester) async {
    bool maintenanceEnabled = true;

    final client = MockClient((req) async {
      if (req.url.path == '/api/v1/auth/me') {
        if (maintenanceEnabled) {
          return http.Response(
            jsonEncode({
              'success': false,
              'code': 'MAINTENANCE_MODE',
              'message': 'Maintenance planifiée AOTUC — retour imminent.',
              'maintenance': {
                'isEnabled': true,
                'status': 'MAINTENANCE',
                'message': 'Maintenance planifiée AOTUC — retour imminent.',
                'reason': 'Optimisation base PostgreSQL',
                'startedAt': '2026-12-06T12:00:00.000Z',
                'expiresAt': '2026-12-06T14:00:00.000Z',
              },
            }),
            503,
            headers: {'content-type': 'application/json'},
          );
        }
        return http.Response(
          jsonEncode({
            'success': true,
            'data': {
              'user': {
                'id': 'agent-matoto-1',
                'email': 'agent.matoto@aotuc.gov.gn',
                'phoneNumber': '+224620000101',
                'firstName': 'Ibrahima',
                'lastName': 'Bah',
                'roles': ['AGENT_TERRAIN'],
                'permissions': ['drivers.create', 'field_assignments.read'],
              },
            },
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }

      if (req.url.path == '/api/v1/system/maintenance-status') {
        return http.Response(
          jsonEncode({
            'success': true,
            'data': {
              'isEnabled': maintenanceEnabled,
              'status': maintenanceEnabled ? 'MAINTENANCE' : 'OPERATIONAL',
              'message': maintenanceEnabled
                  ? 'Maintenance planifiée AOTUC — retour imminent.'
                  : 'Système opérationnel.',
            },
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }

      return http.Response('{}', 200);
    });

    final store = _InMemoryCredentialStore();
    await store.write('aotuc_secure_access_token', _makeValidJwt());
    await store.write('aotuc_secure_refresh_token', _makeValidJwt());
    await store.write(
      'aotuc_secure_user_profile',
      jsonEncode({
        'id': 'agent-matoto-1',
        'email': 'agent.matoto@aotuc.gov.gn',
        'phoneNumber': '+224620000101',
        'firstName': 'Ibrahima',
        'lastName': 'Bah',
        'roles': ['AGENT_TERRAIN'],
        'permissions': ['drivers.create', 'field_assignments.read'],
      }),
    );

    final authService = AuthService(
      credentialStore: store,
      httpClient: client,
      backendBaseUrl: 'http://127.0.0.1:5000',
    );
    await authService.restoreSession();

    expect(authService.isMaintenanceBlockedForCurrentUser, isTrue);

    await tester.pumpWidget(
      AotucMobileApp(
        authService: authService,
        autoRestoreSession: false,
      ),
    );
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('mobile_maintenance_screen')), findsOneWidget);
    expect(find.textContaining('AOTUC — MAINTENANCE EN COURS'), findsOneWidget);
    expect(find.textContaining('Maintenance planifiée AOTUC'), findsOneWidget);
    expect(find.textContaining('Optimisation base PostgreSQL'), findsOneWidget);

    // Server ends maintenance; user taps refresh button
    maintenanceEnabled = false;
    await tester.tap(find.byKey(const Key('maintenance_refresh_button')));
    await tester.pumpAndSettle();

    expect(authService.isMaintenanceBlockedForCurrentUser, isFalse);
    expect(find.byKey(const Key('mobile_maintenance_screen')), findsNothing);
    expect(find.byKey(const Key('header_user_fullname')), findsOneWidget);
  });

  testWidgets('IT user bypasses MaintenanceScreen even when maintenance is active',
      (WidgetTester tester) async {
    final client = MockClient((req) async {
      if (req.url.path == '/api/v1/auth/me') {
        return http.Response(
          jsonEncode({
            'success': true,
            'data': {
              'user': {
                'id': 'it-admin-1',
                'email': 'it@aotuc.gov.gn',
                'phoneNumber': '+224629999001',
                'firstName': 'Controleur',
                'lastName': 'IT',
                'roles': ['IT'],
                'permissions': ['system.maintenance.manage', 'credentials.verify'],
              },
            },
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{}', 200);
    });

    final store = _InMemoryCredentialStore();
    await store.write('aotuc_secure_access_token', _makeValidJwt());
    await store.write('aotuc_secure_refresh_token', _makeValidJwt());
    await store.write(
      'aotuc_secure_user_profile',
      jsonEncode({
        'id': 'it-admin-1',
        'email': 'it@aotuc.gov.gn',
        'phoneNumber': '+224629999001',
        'firstName': 'Controleur',
        'lastName': 'IT',
        'roles': ['IT'],
        'permissions': ['system.maintenance.manage', 'credentials.verify'],
      }),
    );

    final authService = AuthService(
      credentialStore: store,
      httpClient: client,
      backendBaseUrl: 'http://127.0.0.1:5000',
    );
    await authService.restoreSession();

    // Even if a maintenance banner payload arrives on a 503 response, IT stays unblocked
    await authService.handleMaintenanceResponse(
      http.Response(
        jsonEncode({
          'success': false,
          'code': 'MAINTENANCE_MODE',
          'maintenance': {'isEnabled': true, 'status': 'MAINTENANCE', 'message': 'Maintenance active'},
        }),
        503,
      ),
    );
    expect(authService.isMaintenanceActive, isTrue);
    expect(authService.isMaintenanceBlockedForCurrentUser, isFalse);

    await tester.pumpWidget(
      AotucMobileApp(
        authService: authService,
        autoRestoreSession: false,
      ),
    );
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('mobile_maintenance_screen')), findsNothing);
    expect(find.byKey(const Key('header_user_fullname')), findsOneWidget);
  });

  test('Offline drafts with photos survive 503 MAINTENANCE_MODE intact as PENDING and sync cleanly afterwards',
      () async {
    bool serverInMaintenance = true;

    final client = MockClient((req) async {
      if (req.url.path == '/api/v1/sync/push') {
        if (serverInMaintenance) {
          return http.Response(
            jsonEncode({
              'success': false,
              'code': 'MAINTENANCE_MODE',
              'message': 'Maintenance en cours : synchronisation suspendue.',
              'maintenance': {
                'isEnabled': true,
                'status': 'MAINTENANCE',
                'message': 'Maintenance en cours : synchronisation suspendue.',
              },
            }),
            503,
            headers: {'content-type': 'application/json'},
          );
        }

        final decoded = jsonDecode(req.body) as Map<String, dynamic>;
        final items = (decoded['items'] as List<dynamic>);
        final first = items.first as Map<String, dynamic>;
        return http.Response(
          jsonEncode({
            'success': true,
            'data': {
              'syncedAt': '2026-12-06T15:00:00.000Z',
              'results': [
                {
                  'clientGeneratedId': first['clientGeneratedId'],
                  'status': 'SUCCESS',
                  'serverRecordId': 'drv-server-999',
                  'personId': 'per-server-999',
                },
              ],
            },
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{}', 200);
    });

    final store = _InMemoryCredentialStore();
    await store.write('aotuc_secure_access_token', _makeValidJwt());
    await store.write(
      'aotuc_secure_user_profile',
      jsonEncode({
        'id': 'agent-sync-1',
        'phoneNumber': '+224620000102',
        'firstName': 'Alpha',
        'lastName': 'Diallo',
        'roles': ['AGENT_TERRAIN'],
        'permissions': ['drivers.create'],
      }),
    );

    final authService = AuthService(
      credentialStore: store,
      httpClient: client,
      backendBaseUrl: 'http://127.0.0.1:5000',
    );
    await authService.restoreSession();

    const samplePhotoB64 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    await OfflineDatabase.instance.insertDraft(
      clientId: 'client-draft-maint-001',
      agentUserId: 'agent-sync-1',
      agentName: 'Alpha Diallo',
      entityType: 'DRIVER',
      payloadJson: jsonEncode({
        'firstName': 'Mamadou',
        'lastName': 'Camara',
        'phoneNumber': '+224622112233',
        'documents': [
          {
            'category': 'DRIVER_LICENSE',
            'status': 'VALIDE',
            'originalName': 'permis.png',
            'mimeType': 'image/png',
            'base64Data': samplePhotoB64,
          },
        ],
      }),
    );

    final syncManager = SyncManager(
      backendBaseUrl: 'http://127.0.0.1:5000',
      authToken: _makeValidJwt(),
      agentUserId: 'agent-sync-1',
      deviceId: 'AOTUC-MOB-TEST01',
      httpClient: client,
      authService: authService,
    );

    // 1. Push during maintenance -> blocked cleanly, draft stays PENDING, photo untouched
    final maintSummary = await syncManager.synchronizePendingDrafts('AOTUC-MOB-TEST01');
    expect(maintSummary.maintenanceBlocked, isTrue);
    expect(maintSummary.failed, 0);
    expect(authService.isMaintenanceBlockedForCurrentUser, isTrue);

    final pendingAfterMaint =
        await OfflineDatabase.instance.getPendingSyncDrafts(agentUserId: 'agent-sync-1');
    expect(pendingAfterMaint.length, 1);
    expect(pendingAfterMaint.first['sync_status'], 'PENDING');
    final savedPayload =
        jsonDecode(pendingAfterMaint.first['payload_json'] as String) as Map<String, dynamic>;
    final docs = savedPayload['documents'] as List<dynamic>;
    expect((docs.first as Map<String, dynamic>)['base64Data'], samplePhotoB64);

    // 2. Maintenance ends -> resume sync completes cleanly
    serverInMaintenance = false;
    final resumedSummary = await syncManager.synchronizePendingDrafts('AOTUC-MOB-TEST01');
    expect(resumedSummary.maintenanceBlocked, isFalse);
    expect(resumedSummary.accepted, 1);

    final remainingPending =
        await OfflineDatabase.instance.getPendingSyncDrafts(agentUserId: 'agent-sync-1');
    expect(remainingPending, isEmpty);
  });
}
