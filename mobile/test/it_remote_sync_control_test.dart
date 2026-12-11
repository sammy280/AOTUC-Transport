import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:aotuc_mobile/core/auth/auth_service.dart';
import 'package:aotuc_mobile/core/database/offline_database.dart';
import 'package:aotuc_mobile/core/security/local_crypto_service.dart';
import 'package:aotuc_mobile/core/services/media_and_gps_service.dart';
import 'package:aotuc_mobile/core/sync/sync_manager.dart';
import 'package:aotuc_mobile/features/maintenance/views/maintenance_screen.dart';
import 'package:aotuc_mobile/main.dart';

class _MemoryCredStore implements SecureCredentialStore {
  final Map<String, String> _map = {};
  @override
  Future<String?> read(String key) async => _map[key];
  @override
  Future<void> write(String key, String value) async => _map[key] = value;
  @override
  Future<void> delete(String key) async => _map.remove(key);
}

String _makeJwt({required String sub, int expSeconds = 7200}) {
  final header = base64Url.encode(utf8.encode(jsonEncode({'alg': 'HS256', 'typ': 'JWT'})));
  final exp = (DateTime.now().millisecondsSinceEpoch ~/ 1000) + expSeconds;
  final payload = base64Url.encode(utf8.encode(jsonEncode({'sub': sub, 'exp': exp})));
  return '$header.$payload.sig';
}

Future<Map<String, dynamic>> _validPhotoDoc(String category, String name) async {
  final bytes = <int>[
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46,
    0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48,
    0x00, 0x48, 0x00, 0x00, 0xff, 0xd9,
  ];
  final sha = await MediaAndGpsService.computeSha256Hex(bytes);
  return {
    'category': category,
    'status': 'VALIDE',
    'originalName': name,
    'mimeType': 'image/jpeg',
    'base64Data': base64Encode(bytes),
    'sizeBytes': bytes.length,
    'fileHashSha256': sha,
  };
}

Future<AuthService> _loginAgent({
  required String agentId,
  required String role,
  required http.Client client,
  SecureCredentialStore? store,
  List<String> permissions = const ['drivers.create', 'owners.create', 'vehicles.create'],
}) async {
  final cred = store ?? _MemoryCredStore();
  final access = _makeJwt(sub: agentId);
  final refresh = _makeJwt(sub: agentId, expSeconds: 86400);

  final bootClient = MockClient((req) async {
    if (req.url.path == '/api/v1/auth/login') {
      return http.Response(
        jsonEncode({
          'success': true,
          'data': {
            'user': {
              'id': agentId,
              'email': '$agentId@aotuc.test',
              'phoneNumber': '+224620001122',
              'firstName': 'Agent',
              'lastName': agentId,
              'roles': [role],
              'permissions': permissions,
              'communeId': 'cm-matoto',
            },
            'accessToken': access,
            'refreshToken': refresh,
          },
        }),
        200,
      );
    }
    return client.send(req).then(http.Response.fromStream);
  });

  final auth = AuthService(
    credentialStore: cred,
    httpClient: bootClient,
    backendBaseUrl: 'http://localhost:5000',
  );
  final ok = await auth.login(identifier: '$agentId@aotuc.test', password: 'pw');
  expect(ok, isTrue);
  auth.setHttpClient(client);
  return auth;
}

void main() {
  setUp(() {
    OfflineDatabase.enableInMemoryTestMode();
    LocalCryptoService.setTestMasterKey(
      List<int>.generate(32, (i) => (i * 3 + 5) % 256),
    );
    MediaAndGpsService.setTestOverrides();
    SyncManager.clearSharedInstances();
  });

  tearDown(() {
    SyncManager.clearSharedInstances();
  });

  test('1. Télémétrie sans PII/base64 + isolation stricte entre agents sur téléphone partagé', () async {
    const agentA = 'usr-shared-phone-a';
    const agentB = 'usr-shared-phone-b';
    final doc = await _validPhotoDoc('CARTE_IDENTITE', 'cni_confidentiel.jpg');

    await OfflineDatabase.instance.insertDraft(
      clientId: 'cid-a-driver',
      agentUserId: agentA,
      entityType: 'DRIVER',
      payloadJson: jsonEncode({
        'firstName': 'Mamadou',
        'lastName': 'Sylla 622998877',
        'nin': '998877665544',
        'phoneNumber': '+224622998877',
        'communeName': 'Matoto',
        'documents': [doc],
      }),
    );

    await OfflineDatabase.instance.insertDraft(
      clientId: 'cid-b-owner',
      agentUserId: agentB,
      entityType: 'OWNER',
      payloadJson: jsonEncode({
        'firstName': 'Mariama',
        'lastName': 'Camara',
        'nin': '112233445566',
        'communeName': 'Dixinn',
      }),
    );

    final telemetryA = await OfflineDatabase.instance.buildSafeQueueTelemetry(
      agentUserId: agentA,
    );
    expect(telemetryA.length, 1);
    expect(telemetryA.first['clientGeneratedId'], 'cid-a-driver');
    expect(telemetryA.first['documentsCount'], 1);
    expect(telemetryA.first['hasPhotos'], isTrue);

    final serializedA = jsonEncode(telemetryA);
    // Zero raw NIN, raw 9-digit phone, or base64 leaked
    expect(serializedA.contains('998877665544'), isFalse);
    expect(serializedA.contains('622998877'), isFalse);
    expect(serializedA.contains(doc['base64Data'] as String), isFalse);
    expect(telemetryA.first['displayLabel'].toString().contains('622***77'), isTrue);

    // Agent B's SyncManager MUST REFUSE a remote command targeting Agent A
    final pushed = <String>[];
    final client = MockClient((req) async {
      if (req.url.path == '/api/v1/sync/push') {
        pushed.add(req.body);
      }
      return http.Response(jsonEncode({'success': true, 'data': {}}), 200);
    });
    final authB = await _loginAgent(agentId: agentB, role: 'AGENT_TERRAIN', client: client);
    final syncB = SyncManager.sharedFor(authB);
    final res = await syncB.executeRemoteCommand(
      {
        'id': 'cmd-target-a',
        'commandType': 'SYNC_ALL',
        'targetAgentUserId': agentA,
      },
      'DEV-SHARED-PHONE',
    );
    expect(res.accepted, 0);
    expect(pushed, isEmpty);
  });

  test('2. Commande IT en file (QUEUED_OFFLINE) -> reconnexion, réconciliation serveur, ACK, ordre dépendances et progression', () async {
    const agentA = 'usr-agent-remote-flow';
    await OfflineDatabase.instance.insertDraft(
      clientId: '11111111-1111-4111-8111-111111111111',
      agentUserId: agentA,
      entityType: 'OWNER',
      payloadJson: jsonEncode({
        'firstName': 'Alhassane',
        'lastName': 'Barry',
        'phoneNumber': '+224622101010',
      }),
    );
    await OfflineDatabase.instance.insertDraft(
      clientId: '22222222-2222-4222-8222-222222222222',
      agentUserId: agentA,
      entityType: 'VEHICLE',
      payloadJson: jsonEncode({
        'plateNumber': 'RC-2026-GN',
        'chassisVin': '1HGCM82633A000099',
        'ownerClientGeneratedId': '11111111-1111-4111-8111-111111111111',
      }),
    );
    // Mark VEHICLE as FAILED initially so SYNC_SINGLE targeting VEHICLE must auto-expand + reset both!
    await OfflineDatabase.instance.markDraftFailed(
      clientId: '22222222-2222-4222-8222-222222222222',
      errorCode: 'NETWORK_INTERRUPTED',
      message: 'Coupure réseau initiale',
    );

    final ackCalls = <String>[];
    final progressStatuses = <String>[];
    final pushedOrder = <String>[];
    String? pushCmdHeader;

    final client = MockClient((req) async {
      if (req.url.path == '/api/v1/sync/device-heartbeat') {
        return http.Response(
          jsonEncode({
            'success': true,
            'data': {
              'deviceId': 'DEV-FLUTTER-1',
              'reconciledClientIds': <String>[],
              'pendingCommands': [
                {
                  'id': '33333333-3333-4333-8333-333333333333',
                  'commandType': 'SYNC_SINGLE',
                  'targetAgentUserId': agentA,
                  'clientGeneratedIds': ['22222222-2222-4222-8222-222222222222'],
                  'allowDuringMaintenance': false,
                },
              ],
            },
          }),
          200,
        );
      }
      if (req.url.path.endsWith('/ack')) {
        ackCalls.add(req.url.path);
        return http.Response(
          jsonEncode({'success': true, 'data': {'command': {'id': '33333333-3333-4333-8333-333333333333', 'status': 'EXECUTING'}}}),
          200,
        );
      }
      if (req.url.path == '/api/v1/sync/push') {
        pushCmdHeader = req.headers['X-IT-Sync-Command-Id'];
        final body = jsonDecode(req.body) as Map<String, dynamic>;
        final items = (body['items'] as List).cast<Map<String, dynamic>>();
        for (final it in items) {
          pushedOrder.add(it['entityType'] as String);
        }
        return http.Response(
          jsonEncode({
            'success': true,
            'data': {
              'syncedAt': DateTime.now().toUtc().toIso8601String(),
              'results': items
                  .map((it) => {
                        'clientGeneratedId': it['clientGeneratedId'],
                        'status': 'SUCCESS',
                        'serverRecordId': 'srv-${it['entityType']}',
                      })
                  .toList(),
            },
          }),
          200,
        );
      }
      if (req.url.path.endsWith('/progress')) {
        final body = jsonDecode(req.body) as Map<String, dynamic>;
        progressStatuses.add(body['status'] as String);
        return http.Response(jsonEncode({'success': true, 'data': {'command': {'status': body['status']}}}), 200);
      }
      return http.Response(jsonEncode({'success': true, 'data': {}}), 200);
    });

    final authA = await _loginAgent(agentId: agentA, role: 'AGENT_TERRAIN', client: client);
    final syncA = SyncManager.sharedFor(authA);

    final executed = await syncA.sendHeartbeatAndCheckCommands('DEV-FLUTTER-1');
    expect(executed, 1);
    expect(ackCalls.length, 1);
    expect(pushCmdHeader, '33333333-3333-4333-8333-333333333333');
    // Dependency expansion forced OWNER before VEHICLE!
    expect(pushedOrder, ['OWNER', 'VEHICLE']);
    expect(progressStatuses, contains('EXECUTING'));
    expect(progressStatuses.last, 'COMPLETED');

    final counts = await OfflineDatabase.instance.getSyncStatusCounts(agentUserId: agentA);
    expect(counts['SYNCED'], 2);
    expect(counts['FAILED'], 0);
  });

  test('3. Échec ou refus d une commande ne supprime JAMAIS les brouillons ni photos SQLite', () async {
    const agentA = 'usr-agent-keep-drafts';
    final photo = await _validPhotoDoc('PERMIS_CONDUIRE', 'permis.jpg');
    await OfflineDatabase.instance.insertDraft(
      clientId: '44444444-4444-4444-8444-444444444444',
      agentUserId: agentA,
      entityType: 'DRIVER',
      payloadJson: jsonEncode({
        'firstName': 'Ibrahima',
        'lastName': 'Sow',
        'documents': [photo],
      }),
    );

    final client = MockClient((req) async {
      if (req.url.path.endsWith('/ack')) {
        return http.Response(
          jsonEncode({'success': false, 'code': 'COMMAND_NOT_EXECUTABLE', 'message': 'Expirée'}),
          409,
        );
      }
      return http.Response(jsonEncode({'success': true, 'data': {}}), 200);
    });

    final auth = await _loginAgent(agentId: agentA, role: 'AGENT_TERRAIN', client: client);
    final syncMgr = SyncManager.sharedFor(auth);
    final res = await syncMgr.executeRemoteCommand(
      {
        'id': '55555555-5555-4555-8555-555555555555',
        'commandType': 'SYNC_ALL',
        'targetAgentUserId': agentA,
      },
      'DEV-ERR-1',
    );
    expect(res.accepted, 0);

    final remaining = await OfflineDatabase.instance.getAllDraftsForAgent(agentUserId: agentA);
    expect(remaining.length, 1);
    final decodedPayload = jsonDecode(remaining.first['payload_json'] as String) as Map<String, dynamic>;
    expect((decodedPayload['documents'] as List).length, 1);
  });

  testWidgets('4. Mode Maintenance : commande autorisée s exécute silencieusement tout en gardant MaintenanceScreen verrouillé', (tester) async {
    const agentA = 'usr-agent-maint-silent';
    await OfflineDatabase.instance.insertDraft(
      clientId: '66666666-6666-4666-8666-666666666666',
      agentUserId: agentA,
      entityType: 'OWNER',
      payloadJson: jsonEncode({
        'firstName': 'Sékou',
        'lastName': 'Kourouma',
        'phoneNumber': '+224621112233',
      }),
    );

    int allowedPushCount = 0;
    int disallowedPushAttempt = 0;
    final client = MockClient((req) async {
      if (req.url.path == '/api/v1/system/maintenance-status') {
        return http.Response(
          jsonEncode({
            'success': true,
            'data': {
              'isEnabled': true,
              'status': 'MAINTENANCE',
              'message': 'Intervention technique AOTUC.',
              'reason': 'Maintenance système',
            },
          }),
          200,
        );
      }
      if (req.url.path == '/api/v1/sync/device-heartbeat') {
        return http.Response(
          jsonEncode({
            'success': true,
            'data': {
              'deviceId': 'DEV-MAINT-1',
              'maintenanceRestricted': true,
              'reconciledClientIds': <String>[],
              'pendingCommands': [
                {
                  'id': '77777777-7777-4777-8777-777777777777',
                  'commandType': 'SYNC_ALL',
                  'targetAgentUserId': agentA,
                  'allowDuringMaintenance': false,
                },
                {
                  'id': '88888888-8888-4888-8888-888888888888',
                  'commandType': 'SYNC_SINGLE',
                  'targetAgentUserId': agentA,
                  'clientGeneratedIds': ['66666666-6666-4666-8666-666666666666'],
                  'allowDuringMaintenance': true,
                },
              ],
            },
          }),
          200,
        );
      }
      if (req.url.path.endsWith('/ack')) {
        if (req.url.path.contains('77777777')) {
          disallowedPushAttempt++;
          return http.Response(jsonEncode({'success': false, 'code': 'MAINTENANCE_MODE'}), 503);
        }
        return http.Response(jsonEncode({'success': true, 'data': {'command': {'status': 'EXECUTING'}}}), 200);
      }
      if (req.url.path == '/api/v1/sync/push') {
        expect(req.headers['X-IT-Sync-Command-Id'], '88888888-8888-4888-8888-888888888888');
        allowedPushCount++;
        return http.Response(
          jsonEncode({
            'success': true,
            'data': {
              'syncedAt': DateTime.now().toUtc().toIso8601String(),
              'results': [
                {
                  'clientGeneratedId': '66666666-6666-4666-8666-666666666666',
                  'status': 'SUCCESS',
                  'serverRecordId': 'srv-owner-maint',
                }
              ],
            },
          }),
          200,
        );
      }
      if (req.url.path.endsWith('/progress')) {
        return http.Response(jsonEncode({'success': true, 'data': {'command': {'status': 'COMPLETED'}}}), 200);
      }
      return http.Response(jsonEncode({'success': true, 'data': {}}), 200);
    });

    final auth = await _loginAgent(agentId: agentA, role: 'AGENT_TERRAIN', client: client);
    await auth.checkMaintenanceStatus();
    expect(auth.isMaintenanceBlockedForCurrentUser, isTrue);

    await tester.pumpWidget(AotucMobileApp(authService: auth, autoRestoreSession: false));
    await tester.pump(const Duration(milliseconds: 100));
    await tester.pump(const Duration(milliseconds: 100));

    // MaintenanceScreen MUST stay locked for non-IT agent
    expect(find.byType(MaintenanceScreen), findsOneWidget);
    expect(disallowedPushAttempt, 0);
    expect(allowedPushCount, 1);
    // Screen remains locked even after background sync finishes!
    expect(auth.isMaintenanceBlockedForCurrentUser, isTrue);
    expect(find.byType(MaintenanceScreen), findsOneWidget);

    final counts = await OfflineDatabase.instance.getSyncStatusCounts(agentUserId: agentA);
    expect(counts['SYNCED'], 1);

    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pump();
  });

  test('5. Perte réseau en plein transfert par lots de photos volumineuses (>2.5Mo) + reprise ACK perdu sans doublon', () async {
    const agentA = 'usr-agent-chunk-drop';
    // Build > 1.3 MB valid-magic-byte synthetic photo payload per record so 3+ items exceed 2.5MB and force multi-chunking
    final largeBytes = <int>[0xff, 0xd8, 0xff, 0xe0, ...List<int>.filled(980 * 1024, 0x2a), 0xff, 0xd9];
    final largeSha = await MediaAndGpsService.computeSha256Hex(largeBytes);
    final largeDoc = {
      'category': 'CARTE_GRISE',
      'status': 'VALIDE',
      'originalName': 'large_photo.jpg',
      'mimeType': 'image/jpeg',
      'base64Data': base64Encode(largeBytes),
      'sizeBytes': largeBytes.length,
      'fileHashSha256': largeSha,
    };

    const ownerCid = 'aaaa1111-1111-4111-8111-111111111111';
    const driverCid = 'aaaa2222-2222-4222-8222-222222222222';
    const vehicleCid = 'aaaa3333-3333-4333-8333-333333333333';

    await OfflineDatabase.instance.insertDraft(
      clientId: ownerCid,
      agentUserId: agentA,
      entityType: 'OWNER',
      payloadJson: jsonEncode({
        'ownerType': 'INDIVIDU',
        'firstName': 'Moussa',
        'lastName': 'Conde',
        'phoneNumber': '+224625111111',
        'documents': [largeDoc],
      }),
    );
    await OfflineDatabase.instance.insertDraft(
      clientId: driverCid,
      agentUserId: agentA,
      entityType: 'DRIVER',
      payloadJson: jsonEncode({
        'firstName': 'Ibrahima',
        'lastName': 'Camara',
        'phoneNumber': '+224625222222',
        'documents': [largeDoc],
      }),
    );
    await OfflineDatabase.instance.insertDraft(
      clientId: vehicleCid,
      agentUserId: agentA,
      entityType: 'VEHICLE',
      payloadJson: jsonEncode({
        'plateNumber': 'RC-8888-GN',
        'chassisVin': '1HGCM82633A888888',
        'ownerClientGeneratedId': ownerCid,
        'driverClientGeneratedId': driverCid,
        'documents': [largeDoc],
      }),
    );

    int pushAttemptCount = 0;
    int ackAttempts = 0;
    bool simulateChunk2Drop = true;
    final seenPushedClientIds = <String>[];
    final reportedStatuses = <String>[];

    final client = MockClient((req) async {
      if (req.url.path.endsWith('/ack')) {
        ackAttempts++;
        return http.Response(
          jsonEncode({'success': true, 'data': {'command': {'status': 'EXECUTING'}}}),
          200,
        );
      }
      if (req.url.path == '/api/v1/sync/push') {
        pushAttemptCount++;
        final body = jsonDecode(req.body) as Map<String, dynamic>;
        final items = (body['items'] as List).cast<Map<String, dynamic>>();
        // Chunk 1 succeeds; Chunk 2 throws mid-transfer on first run
        if (simulateChunk2Drop && pushAttemptCount == 2) {
          throw http.ClientException('Connection reset mid-transfer');
        }
        for (final it in items) {
          seenPushedClientIds.add(it['clientGeneratedId'] as String);
        }
        return http.Response(
          jsonEncode({
            'success': true,
            'data': {
              'syncedAt': DateTime.now().toUtc().toIso8601String(),
              'results': items
                  .map((it) => {
                        'clientGeneratedId': it['clientGeneratedId'],
                        'status': 'SUCCESS',
                        'serverRecordId': 'srv-${it['entityType']}',
                      })
                  .toList(),
            },
          }),
          200,
        );
      }
      if (req.url.path.endsWith('/progress')) {
        final body = jsonDecode(req.body) as Map<String, dynamic>;
        reportedStatuses.add(body['status'] as String);
        return http.Response(jsonEncode({'success': true, 'data': {'command': {'status': body['status']}}}), 200);
      }
      return http.Response(jsonEncode({'success': true, 'data': {}}), 200);
    });

    final auth = await _loginAgent(agentId: agentA, role: 'AGENT_TERRAIN', client: client);
    final syncMgr = SyncManager.sharedFor(auth);

    // First run splits into multiple chunks (> 2.5MB) and drops mid-transfer on chunk 2
    final partialRes = await syncMgr.executeRemoteCommand(
      {
        'id': 'cccccccc-1111-4111-8111-111111111111',
        'commandType': 'SYNC_ALL',
        'targetAgentUserId': agentA,
      },
      'DEV-LARGE-1',
    );
    expect(pushAttemptCount, 2);
    expect(partialRes.networkFailed, isTrue);
    expect(reportedStatuses, contains('PARTIAL'));

    // Chunk 1 items are SYNCED, Chunk 2 remaining item is FAILED (NETWORK_INTERRUPTED), ZERO local deletion!
    final midRows = await OfflineDatabase.instance.getAllDraftsForAgent(agentUserId: agentA);
    expect(midRows.length, 3);
    final midCounts = await OfflineDatabase.instance.getSyncStatusCounts(agentUserId: agentA);
    expect(midCounts['SYNCED'], greaterThanOrEqualTo(1));
    expect(midCounts['FAILED'], greaterThanOrEqualTo(1));

    // Retry / Lost ACK recovery resumes remaining chunk 2 & 3 items cleanly with ZERO duplicate pushes of chunk 1
    simulateChunk2Drop = false;
    final retryRes = await syncMgr.executeRemoteCommand(
      {
        'id': 'cccccccc-1111-4111-8111-111111111111',
        'commandType': 'SYNC_ALL',
        'targetAgentUserId': agentA,
      },
      'DEV-LARGE-1',
    );
    expect(ackAttempts, 2);
    expect(retryRes.failed, 0);
    final finalCounts = await OfflineDatabase.instance.getSyncStatusCounts(agentUserId: agentA);
    expect(finalCounts['SYNCED'], 3);
    // Every draft was accepted cleanly ONCE (no duplicate push of already-synced items)
    expect(seenPushedClientIds.toSet().length, 3);
    expect(seenPushedClientIds.length, 3);
  });

  test('6. Fermeture forcée puis réouverture de l application : reprise SYNCING + commande IT en attente', () async {
    const agentA = 'usr-agent-restart-cmd';
    const killedCid = 'dddd1111-1111-4111-8111-111111111111';
    final doc = await _validPhotoDoc('PHOTO_PORTRAIT', 'portrait.jpg');

    await OfflineDatabase.instance.insertDraft(
      clientId: killedCid,
      agentUserId: agentA,
      entityType: 'DRIVER',
      payloadJson: jsonEncode({
        'firstName': 'Alpha',
        'lastName': 'Diallo',
        'phoneNumber': '+224626000111',
        'documents': [doc],
      }),
    );
    await OfflineDatabase.instance.markDraftSyncing(killedCid);

    // Simulate OS killing the app mid-sync and user relaunching later
    await OfflineDatabase.simulateAppRestart();

    final client = MockClient((req) async {
      if (req.url.path == '/api/v1/health') {
        return http.Response(jsonEncode({'status': 'ok'}), 200);
      }
      if (req.url.path == '/api/v1/sync/device-heartbeat') {
        return http.Response(
          jsonEncode({
            'success': true,
            'data': {
              'deviceId': 'DEV-REBOOT-1',
              'reconciledClientIds': <String>[],
              'pendingCommands': [
                {
                  'id': 'eeee1111-1111-4111-8111-111111111111',
                  'commandType': 'SYNC_ALL',
                  'targetAgentUserId': agentA,
                  'allowDuringMaintenance': false,
                },
              ],
            },
          }),
          200,
        );
      }
      if (req.url.path.endsWith('/ack')) {
        return http.Response(jsonEncode({'success': true, 'data': {'command': {'status': 'EXECUTING'}}}), 200);
      }
      if (req.url.path == '/api/v1/sync/push') {
        final body = jsonDecode(req.body) as Map<String, dynamic>;
        final items = (body['items'] as List).cast<Map<String, dynamic>>();
        return http.Response(
          jsonEncode({
            'success': true,
            'data': {
              'syncedAt': DateTime.now().toUtc().toIso8601String(),
              'results': items
                  .map((it) => {
                        'clientGeneratedId': it['clientGeneratedId'],
                        'status': 'SUCCESS',
                        'serverRecordId': 'srv-driver-reboot',
                      })
                  .toList(),
            },
          }),
          200,
        );
      }
      if (req.url.path.endsWith('/progress')) {
        return http.Response(jsonEncode({'success': true, 'data': {'command': {'status': 'COMPLETED'}}}), 200);
      }
      return http.Response(jsonEncode({'success': true, 'data': {}}), 200);
    });

    final restartedAuth = await _loginAgent(agentId: agentA, role: 'AGENT_TERRAIN', client: client);
    final syncMgr = SyncManager.sharedFor(restartedAuth);
    await syncMgr.initialize();

    // Crash recovery transitioned SYNCING -> PENDING immediately without losing photo data
    final recoveredCounts = await OfflineDatabase.instance.getSyncStatusCounts(agentUserId: agentA);
    expect(recoveredCounts['PENDING'], 1);
    expect(recoveredCounts['SYNCING'], 0);

    final online = await syncMgr.checkConnectivityAndAutoSync('DEV-REBOOT-1');
    expect(online, isTrue);

    final finalCounts = await OfflineDatabase.instance.getSyncStatusCounts(agentUserId: agentA);
    expect(finalCounts['SYNCED'], 1);
  });
}
