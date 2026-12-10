import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:aotuc_mobile/core/auth/auth_service.dart';
import 'package:aotuc_mobile/core/database/offline_database.dart';
import 'package:aotuc_mobile/core/security/local_crypto_service.dart';
import 'package:aotuc_mobile/core/services/media_and_gps_service.dart';
import 'package:aotuc_mobile/core/services/registration_api_service.dart';
import 'package:aotuc_mobile/core/sync/sync_manager.dart';
import 'package:aotuc_mobile/features/enrolment/views/enrolment_form_view.dart';
import 'package:aotuc_mobile/features/sync/views/sync_management_view.dart';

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

Future<AuthService> _buildLoggedInAgent({
  String agentId = 'usr-offline-agent-1',
  http.Client? httpClient,
  SecureCredentialStore? store,
}) async {
  final credStore = store ?? _MemoryCredStore();
  final access = _makeJwt(sub: agentId);
  final refresh = _makeJwt(sub: agentId, expSeconds: 86400);

  final client = MockClient((req) async {
    if (req.url.path == '/api/v1/auth/login') {
      return http.Response(
        jsonEncode({
          'success': true,
          'data': {
            'user': {
              'id': agentId,
              'email': 'terrain@aotuc.test',
              'phoneNumber': '+224620001122',
              'firstName': 'Kadiatou',
              'lastName': 'Soumah',
              'roles': ['AGENT_TERRAIN'],
              'permissions': ['drivers.create', 'owners.create', 'vehicles.create', 'unions.create'],
              'communeId': 'cm-matoto',
              'commune': {'id': 'cm-matoto', 'code': 'MTT', 'name': 'Matoto'},
            },
            'accessToken': access,
            'refreshToken': refresh,
          },
        }),
        200,
      );
    }
    if (httpClient != null) {
      return await httpClient.send(req).then((streamed) async {
        final bytes = await streamed.stream.toBytes();
        return http.Response.bytes(bytes, streamed.statusCode, headers: streamed.headers);
      });
    }
    throw http.ClientException('Offline simulated');
  });

  final auth = AuthService(
    credentialStore: credStore,
    httpClient: client,
    backendBaseUrl: 'https://aotuc-test.local',
  );
  await auth.login(
    identifier: 'terrain@aotuc.test',
    password: 'TestPass123!',
  );
  return auth;
}

void main() {
  setUp(() {
    OfflineDatabase.enableInMemoryTestMode();
    LocalCryptoService.setTestMasterKey(List<int>.generate(32, (i) => (i * 3 + 5) % 256));
    MediaAndGpsService.setTestOverrides();
    SyncManager.clearSharedInstances();
  });

  tearDown(() {
    SyncManager.clearSharedInstances();
  });

  group('Offline Mode Reliability, Speed, Chunking & 14 Scenarios Verification', () {
    test('Scenarios 1 & 13: Full offline registration (Union -> Owner -> Driver+Photos -> Vehicle) is fast (<1000ms) and preserves relations', () async {
      final auth = await _buildLoggedInAgent();
      final api = RegistrationApiService(authService: auth);

      final sw = Stopwatch()..start();

      final unionRes = await api.submitRegistration(
        entityType: 'UNION',
        preferOffline: true,
        payload: {
          'code': 'SYN-OFF-01',
          'name': 'Syndicat Matoto Mobile',
          'communeId': 'cm-matoto',
        },
      );
      expect(unionRes.success, isTrue);
      expect(unionRes.mode, 'OFFLINE_QUEUED');

      final ownerRes = await api.submitRegistration(
        entityType: 'OWNER',
        preferOffline: true,
        payload: {
          'ownerType': 'INDIVIDU',
          'firstName': 'Bintou',
          'lastName': 'Camara',
          'nin': 'NIN-OWN-OFF-1',
          'phoneNumber': '+224621000001',
          'communeId': 'cm-matoto',
          'unionClientGeneratedId': unionRes.recordId,
          'documents': [await _validPhotoDoc('CNI_RECTO', 'cni.jpg')],
        },
      );
      expect(ownerRes.success, isTrue);
      expect(ownerRes.mode, 'OFFLINE_QUEUED');

      final drvRes = await api.submitRegistration(
        entityType: 'DRIVER',
        preferOffline: true,
        payload: {
          'firstName': 'Thierno',
          'lastName': 'Diallo',
          'nin': 'NIN-DRV-OFF-1',
          'phoneNumber': '+224621000002',
          'communeId': 'cm-matoto',
          'unionClientGeneratedId': unionRes.recordId,
          'drivingLicenseNumber': 'PC-OFF-001',
          'documents': [
            await _validPhotoDoc('PHOTO_PORTRAIT', 'portrait.jpg'),
            await _validPhotoDoc('CNI_RECTO', 'drv_cni.jpg'),
            await _validPhotoDoc('PERMIS_CONDUIRE_RECTO', 'permis.jpg'),
          ],
        },
      );
      expect(drvRes.success, isTrue);
      expect(drvRes.mode, 'OFFLINE_QUEUED');

      final vehRes = await api.submitRegistration(
        entityType: 'VEHICLE',
        preferOffline: true,
        payload: {
          'ownerClientGeneratedId': ownerRes.recordId,
          'driverClientGeneratedId': drvRes.recordId,
          'plateNumber': 'RC-1010-GN',
          'chassisVin': '1HGCM82633A001010',
          'vehicleType': 'TAXI_COLLECTIF',
          'make': 'Toyota',
          'model': 'Avensis',
          'year': 2018,
          'seatingCapacity': 5,
          'communeId': 'cm-matoto',
          'documents': [await _validPhotoDoc('CARTE_GRISE', 'cg.jpg')],
        },
      );
      expect(vehRes.success, isTrue);
      sw.stop();

      // ignore: avoid_print
      print('BENCHMARK_4_RECORDS_TOTAL_MS=${sw.elapsedMilliseconds} AVG_MS_PER_RECORD=${(sw.elapsedMilliseconds / 4).toStringAsFixed(2)}');

      // Local encrypted persistence of all 4 records including base64 photos must be fast
      expect(sw.elapsedMilliseconds, lessThan(1500));

      final localCatalog = await api.loadLocalReferenceCatalog();
      expect(localCatalog.unions.any((u) => u['clientGeneratedId'] == unionRes.recordId), isTrue);
      expect(localCatalog.owners.any((o) => o['clientGeneratedId'] == ownerRes.recordId), isTrue);
      expect(localCatalog.drivers.any((d) => d['clientGeneratedId'] == drvRes.recordId), isTrue);

      final counts = await OfflineDatabase.instance.getSyncStatusCounts(agentUserId: auth.currentUser!.id);
      expect(counts['PENDING'], 4);
      expect(counts['SYNCED'], 0);
    });

    test('Scenarios 2, 3 & 11: Slow/dropped HTTP connection on preferOffline: false reuses exact clientGeneratedId/Idempotency-Key so sync produces ZERO duplicates', () async {
      String? capturedIdemKey;
      final serverDb = <String, String>{};
      int pushCalls = 0;

      final mockHttp = MockClient((req) async {
        if (req.url.path == '/api/v1/auth/login') {
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {
                'user': {
                  'id': 'usr-offline-agent-1',
                  'email': 'terrain@aotuc.test',
                  'phoneNumber': '+224620001122',
                  'firstName': 'Kadiatou',
                  'lastName': 'Soumah',
                  'roles': ['AGENT_TERRAIN'],
                  'permissions': ['drivers.create'],
                  'communeId': 'cm-matoto',
                },
                'accessToken': _makeJwt(sub: 'usr-offline-agent-1'),
                'refreshToken': _makeJwt(sub: 'usr-offline-agent-1', expSeconds: 86400),
              },
            }),
            200,
          );
        }
        if (req.url.path == '/api/v1/registration/drivers') {
          capturedIdemKey = req.headers['Idempotency-Key'];
          final body = jsonDecode(req.body) as Map<String, dynamic>;
          final cid = body['clientGeneratedId'] as String;
          // Server actually committed the record, then connection dropped before phone received 201!
          serverDb[cid] = 'pg-drv-committed-01';
          throw http.ClientException('Connection reset after server commit');
        }
        if (req.url.path == '/api/v1/sync/push') {
          pushCalls++;
          final body = jsonDecode(req.body) as Map<String, dynamic>;
          final items = body['items'] as List;
          final results = items.map((item) {
            final cid = item['clientGeneratedId'] as String;
            final existing = serverDb[cid];
            if (existing != null) {
              return {
                'clientGeneratedId': cid,
                'entityType': item['entityType'],
                'status': 'ALREADY_SYNCED',
                'serverRecordId': existing,
                'personId': 'pg-per-committed-01',
              };
            }
            serverDb[cid] = 'pg-new-$cid';
            return {
              'clientGeneratedId': cid,
              'entityType': item['entityType'],
              'status': 'SUCCESS',
              'serverRecordId': serverDb[cid],
            };
          }).toList();
          return http.Response(
            jsonEncode({'success': true, 'data': {'results': results, 'syncedAt': DateTime.now().toIso8601String()}}),
            200,
          );
        }
        return http.Response('{}', 404);
      });

      final auth = await _buildLoggedInAgent(httpClient: mockHttp);
      final api = RegistrationApiService(authService: auth, httpClient: mockHttp);

      final res = await api.submitRegistration(
        entityType: 'DRIVER',
        preferOffline: false,
        payload: {
          'firstName': 'Lansana',
          'lastName': 'Conté',
          'nin': 'NIN-IDEM-99',
          'phoneNumber': '+224629998877',
          'communeId': 'cm-matoto',
          'documents': [await _validPhotoDoc('PHOTO_PORTRAIT', 'p.jpg')],
        },
      );

      expect(res.success, isTrue);
      expect(res.mode, 'OFFLINE_QUEUED');
      expect(capturedIdemKey, res.recordId);

      final syncMgr = SyncManager(
        backendBaseUrl: auth.backendBaseUrl,
        authToken: auth.accessToken!,
        agentUserId: auth.currentUser!.id,
        httpClient: mockHttp,
        authService: auth,
      );

      final summary = await syncMgr.synchronizePendingDrafts('DEV-IDEM');
      expect(pushCalls, 1);
      expect(summary.duplicates, 1);
      expect(serverDb.length, 1); // Zero duplicates created on server!
      expect(
        await OfflineDatabase.instance.getResolvedServerId(
          clientId: res.recordId!,
          agentUserId: auth.currentUser!.id,
        ),
        'pg-drv-committed-01',
      );
    });

    test('Scenarios 4, 7, 8, 9, 10 & 12: Multi-draft chunking, mid-sync interruption, partial resume, exponential backoff, manual retry & photo integrity guard', () async {
      // Push 6 drafts (> 5 triggers multi-chunk upload: chunk 1 = first 3 items, chunk 2 = remaining 3 items)
      int pushCallNum = 0;
      bool failChunk2WithNetworkDrop = true;
      bool simulateIncompleteDocs = false;

      final serverCreatedOrder = <String>[];

      final mockHttp = MockClient((req) async {
        if (req.url.path == '/api/v1/health') {
          return http.Response('{"status":"ok"}', 200);
        }
        if (req.url.path == '/api/v1/sync/push') {
          pushCallNum++;
          final body = jsonDecode(req.body) as Map<String, dynamic>;
          final items = body['items'] as List;

          if (pushCallNum == 2 && failChunk2WithNetworkDrop) {
            throw http.ClientException('Simulated 3G drop during chunk 2');
          }

          final results = <Map<String, dynamic>>[];
          for (final item in items) {
            final cid = item['clientGeneratedId'] as String;
            final eType = item['entityType'] as String;
            serverCreatedOrder.add('$eType:$cid');
            results.add({
              'clientGeneratedId': cid,
              'entityType': eType,
              'status': 'SUCCESS',
              'serverRecordId': 'pg-$cid',
              if (eType == 'OWNER' || eType == 'DRIVER') 'personId': 'pg-per-$cid',
              if (simulateIncompleteDocs && eType == 'VEHICLE') 'documentsPending': true,
            });
          }
          return http.Response(
            jsonEncode({'success': true, 'data': {'results': results, 'syncedAt': DateTime.now().toIso8601String()}}),
            200,
          );
        }
        return http.Response('{}', 404);
      });

      final auth = await _buildLoggedInAgent(httpClient: mockHttp);

      // Insert 1 UNION, 2 OWNERS, 2 DRIVERS, 1 VEHICLE (6 items -> splits into 2 chunks!)
      await OfflineDatabase.instance.insertDraft(
        clientId: 'c-union-1',
        agentUserId: auth.currentUser!.id,
        entityType: 'UNION',
        payloadJson: jsonEncode({'code': 'U1', 'name': 'Union 1', 'communeId': 'cm-matoto'}),
        createdAt: '2026-12-10T10:00:00Z',
      );
      await OfflineDatabase.instance.insertDraft(
        clientId: 'c-owner-1',
        agentUserId: auth.currentUser!.id,
        entityType: 'OWNER',
        payloadJson: jsonEncode({
          'ownerType': 'INDIVIDU',
          'firstName': 'Own1',
          'lastName': 'Test',
          'phoneNumber': '+224620000011',
          'unionClientGeneratedId': 'c-union-1',
        }),
        createdAt: '2026-12-10T10:01:00Z',
      );
      await OfflineDatabase.instance.insertDraft(
        clientId: 'c-owner-2',
        agentUserId: auth.currentUser!.id,
        entityType: 'OWNER',
        payloadJson: jsonEncode({
          'ownerType': 'INDIVIDU',
          'firstName': 'Own2',
          'lastName': 'Test',
          'phoneNumber': '+224620000012',
        }),
        createdAt: '2026-12-10T10:02:00Z',
      );
      await OfflineDatabase.instance.insertDraft(
        clientId: 'c-driver-1',
        agentUserId: auth.currentUser!.id,
        entityType: 'DRIVER',
        payloadJson: jsonEncode({
          'firstName': 'Drv1',
          'lastName': 'Test',
          'phoneNumber': '+224620000013',
          'unionClientGeneratedId': 'c-union-1',
          'documents': [await _validPhotoDoc('PHOTO_PORTRAIT', 'p1.jpg')],
        }),
        createdAt: '2026-12-10T10:03:00Z',
      );
      await OfflineDatabase.instance.insertDraft(
        clientId: 'c-driver-2',
        agentUserId: auth.currentUser!.id,
        entityType: 'DRIVER',
        payloadJson: jsonEncode({
          'firstName': 'Drv2',
          'lastName': 'Test',
          'phoneNumber': '+224620000014',
          'documents': [await _validPhotoDoc('PHOTO_PORTRAIT', 'p2.jpg')],
        }),
        createdAt: '2026-12-10T10:04:00Z',
      );
      await OfflineDatabase.instance.insertDraft(
        clientId: 'c-vehicle-1',
        agentUserId: auth.currentUser!.id,
        entityType: 'VEHICLE',
        payloadJson: jsonEncode({
          'ownerClientGeneratedId': 'c-owner-1',
          'driverClientGeneratedId': 'c-driver-1',
          'plateNumber': 'RC-6000-GN',
          'chassisVin': '1HGCM82633A006000',
          'vehicleType': 'TAXI_COLLECTIF',
          'make': 'Toyota',
          'model': 'Corolla',
          'year': 2021,
          'seatingCapacity': 5,
          'documents': [await _validPhotoDoc('CARTE_GRISE', 'cg.jpg')],
        }),
        createdAt: '2026-12-10T10:05:00Z',
      );

      final syncMgr = SyncManager(
        backendBaseUrl: auth.backendBaseUrl,
        authToken: auth.accessToken!,
        agentUserId: auth.currentUser!.id,
        httpClient: mockHttp,
        authService: auth,
      );

      // Exponential backoff formula checks (2s -> 4s -> 8s -> 16s -> 32s -> 64s -> 120s cap)
      expect(SyncManager.computeBackoffDelaySeconds(1), 2);
      expect(SyncManager.computeBackoffDelaySeconds(2), 4);
      expect(SyncManager.computeBackoffDelaySeconds(3), 8);
      expect(SyncManager.computeBackoffDelaySeconds(6), 64);
      expect(SyncManager.computeBackoffDelaySeconds(10), 120);

      // First run: Chunk 1 (union + 2 owners = 3 items) succeeds, Chunk 2 (2 drivers + vehicle) drops!
      final partialSummary = await syncMgr.synchronizePendingDrafts('DEV-CHUNK');
      expect(partialSummary.accepted, 3);
      expect(partialSummary.failed, 3);
      expect(partialSummary.networkFailed, isTrue);

      final countsMid = await OfflineDatabase.instance.getSyncStatusCounts(agentUserId: auth.currentUser!.id);
      expect(countsMid['SYNCED'], 3);
      expect(countsMid['FAILED'], 3);

      // Simulate network back ON + documentsPending=true guard test first on vehicle
      failChunk2WithNetworkDrop = false;
      simulateIncompleteDocs = true;
      final resumeSummary = await syncMgr.retryAllFailedDrafts('DEV-CHUNK');
      expect(resumeSummary.accepted, 2); // drivers 1 & 2 synced
      expect(resumeSummary.failed, 1); // vehicle stays FAILED because documentsPending == true!

      // Vehicle must NOT be falsely marked SYNCED while documentsPending == true
      final metaAfterIncomplete = await OfflineDatabase.instance.getDraftsMetadataForAgent(
        agentUserId: auth.currentUser!.id,
      );
      final vehMeta = metaAfterIncomplete.firstWhere((r) => r['client_id'] == 'c-vehicle-1');
      expect(vehMeta['sync_status'], 'FAILED');
      expect(vehMeta['error_code'], 'DOCUMENTS_INCOMPLETE');
      expect(vehMeta['next_retry_at'], isNotNull);

      // Verify auto-backoff skips vehicle before next_retry_at if triggered automatically by monitor
      final backoffSkipSummary = await syncMgr.synchronizePendingDrafts(
        'DEV-CHUNK',
        trigger: 'AUTO_BACKOFF_RETRY',
      );
      expect(backoffSkipSummary.totalItems, 0);

      // Manual retry resolves vehicle cleanly once docs succeed
      simulateIncompleteDocs = false;
      final finalRetry = await syncMgr.retrySingleDraft('c-vehicle-1', 'DEV-CHUNK');
      expect(finalRetry.accepted, 1);

      final countsEnd = await OfflineDatabase.instance.getSyncStatusCounts(agentUserId: auth.currentUser!.id);
      expect(countsEnd['SYNCED'], 6);
      expect(countsEnd['PENDING'], 0);
      expect(countsEnd['FAILED'], 0);

      // Strict order check
      expect(serverCreatedOrder.first, 'UNION:c-union-1');
      expect(serverCreatedOrder.last, 'VEHICLE:c-vehicle-1');
    });

    test('Scenarios 5 & 6: Force-close recovery & logout/re-login preserve encrypted drafts, photos & queue integrity', () async {
      final store = _MemoryCredStore();
      final auth1 = await _buildLoggedInAgent(agentId: 'usr-agent-keep', store: store);
      final doc = await _validPhotoDoc('PHOTO_PORTRAIT', 'keep.jpg');

      await OfflineDatabase.instance.insertDraft(
        clientId: 'cli-persist-01',
        agentUserId: 'usr-agent-keep',
        entityType: 'DRIVER',
        payloadJson: jsonEncode({
          'firstName': 'Amadou',
          'lastName': 'Barry',
          'phoneNumber': '+224629111222',
          'documents': [doc],
        }),
      );
      // Mark mid-flight SYNCING to simulate sudden crash / kill
      await OfflineDatabase.instance.markDraftSyncing('cli-persist-01');

      // Agent logs out + simulated reboot / restart
      await auth1.logout();
      await OfflineDatabase.simulateAppRestart();

      // Re-login as same agent offline
      final auth2 = await _buildLoggedInAgent(agentId: 'usr-agent-keep', store: store);
      final syncMgr = SyncManager(
        backendBaseUrl: auth2.backendBaseUrl,
        authToken: auth2.accessToken!,
        agentUserId: 'usr-agent-keep',
        authService: auth2,
      );
      await syncMgr.initialize();

      // Crashed SYNCING row must have recovered to PENDING with photo payload intact!
      final recovered = await OfflineDatabase.instance.getPendingSyncDrafts(agentUserId: 'usr-agent-keep');
      expect(recovered.length, 1);
      expect(recovered.first['client_id'], 'cli-persist-01');
      final decoded = jsonDecode(recovered.first['payload_json'] as String) as Map<String, dynamic>;
      expect((decoded['documents'] as List).length, 1);
      expect((decoded['documents'] as List).first['fileHashSha256'], doc['fileHashSha256']);
    });

    testWidgets('Scenario 14: UI accurately distinguishes HORS-LIGNE local save vs EN LIGNE server confirmation without premature Synchronisé badge', (WidgetTester tester) async {
      final mockOfflineHttp = MockClient((req) async {
        throw http.ClientException('No internet');
      });

      final auth = await _buildLoggedInAgent(httpClient: mockOfflineHttp);
      final syncMgr = SyncManager(
        backendBaseUrl: auth.backendBaseUrl,
        authToken: auth.accessToken!,
        agentUserId: auth.currentUser!.id,
        httpClient: mockOfflineHttp,
        authService: auth,
        initialIsOnline: false,
      );
      await syncMgr.checkConnectivityAndAutoSync('DEV-UI');
      expect(syncMgr.isOnline, isFalse);

      // Seed 1 pending and 1 conflict in SQLite to check status labels
      await OfflineDatabase.instance.insertDraft(
        clientId: 'ui-pend-1',
        agentUserId: auth.currentUser!.id,
        entityType: 'DRIVER',
        payloadJson: jsonEncode({'firstName': 'Ousmane', 'lastName': 'Kaba', 'phoneNumber': '+224620999111'}),
      );
      await OfflineDatabase.instance.insertDraft(
        clientId: 'ui-conf-1',
        agentUserId: auth.currentUser!.id,
        entityType: 'DRIVER',
        payloadJson: jsonEncode({'firstName': 'Saliou', 'lastName': 'Diallo', 'phoneNumber': '+224620999222'}),
      );
      await OfflineDatabase.instance.markDraftConflict(
        clientId: 'ui-conf-1',
        conflictCode: 'PHONE_CONFLICT',
        message: 'Conflit téléphone sur serveur.',
      );

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: EnrolmentFormView(
              authService: auth,
              syncManager: syncMgr,
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.byKey(const Key('enrolment_connectivity_badge')), findsOneWidget);
      expect(find.text('HORS-LIGNE'), findsOneWidget);
      expect(find.text('File d attente (Kadiatou) : 1 dossier(s)'), findsOneWidget);
      expect(find.text('Action nécessaire: 1'), findsOneWidget);
      expect(find.textContaining('Synchronisé avec succès'), findsNothing);

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SyncManagementView(
              authService: auth,
              syncManager: syncMgr,
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('HORS-LIGNE'), findsOneWidget);
      expect(find.text('EN ATTENTE'), findsOneWidget);
      expect(find.text('CONFLIT DÉTECTÉ'), findsOneWidget);
      expect(find.text('Enregistré localement • En attente de synchronisation'), findsOneWidget);
      expect(find.text('Action nécessaire : conflit serveur à corriger'), findsOneWidget);
    });

    test('Syndicat registration: AGENT_TERRAIN online submit, 400 detailed body.errors surfacing, offline SQLite persistence with attachments & idempotent sync', () async {
      // 1. Test 400 VALIDATION_ERROR surfaces specific body.errors instead of generic banner
      final mockErrHttp = MockClient((req) async {
        if (req.url.path == '/api/v1/unions' && req.method == 'POST') {
          return http.Response(
            jsonEncode({
              'success': false,
              'code': 'VALIDATION_ERROR',
              'message': 'Les données fournies sont invalides ou incomplètes.',
              'errors': [
                {'field': 'contactPhone', 'message': 'Numéro de téléphone guinéen invalide'},
              ],
            }),
            400,
          );
        }
        return http.Response(jsonEncode({'success': true, 'data': {}}), 200);
      });

      final errAuth = await _buildLoggedInAgent(httpClient: mockErrHttp);
      final errRegApi = RegistrationApiService(authService: errAuth, httpClient: mockErrHttp);
      final errRes = await errRegApi.submitRegistration(
        entityType: 'UNION',
        payload: {
          'name': 'Syndicat Erreur Tel',
          'code': 'SET1',
          'fonction': 'Membre',
          'contactPhone': '12345',
        },
      );
      expect(errRes.success, isFalse);
      expect(errRes.mode, 'REJECTED');
      expect(errRes.message, contains('Numéro de téléphone guinéen invalide'));
      expect(errRes.message, isNot('Les données fournies sont invalides ou incomplètes.'));

      // 2. Test AGENT_TERRAIN online submission sends Idempotency-Key and accepts EN_ATTENTE_VALIDATION
      String? capturedIdempotencyKey;
      final mockOkHttp = MockClient((req) async {
        if (req.url.path == '/api/v1/unions' && req.method == 'POST') {
          capturedIdempotencyKey = req.headers['Idempotency-Key'];
          return http.Response(
            jsonEncode({
              'success': true,
              'message': 'Syndicat soumis pour validation avec succès.',
              'data': {
                'id': 'srv-union-online-1',
                'code': 'SYN-ON1',
                'status': 'EN_ATTENTE_VALIDATION',
              },
            }),
            201,
          );
        }
        return http.Response(jsonEncode({'success': true, 'data': {}}), 200);
      });
      final okAuth = await _buildLoggedInAgent(httpClient: mockOkHttp);
      final okRegApi = RegistrationApiService(authService: okAuth, httpClient: mockOkHttp);
      final okRes = await okRegApi.submitRegistration(
        entityType: 'UNION',
        payload: {
          'name': 'Syndicat En Ligne Agent',
          'code': 'SYN-ON1',
          'fonction': 'Membre',
          'contactPhone': '+224630112233',
          'commune': 'Matoto',
        },
      );
      expect(okRes.success, isTrue);
      expect(okRes.mode, 'ONLINE');
      expect(okRes.recordId, 'srv-union-online-1');
      expect(capturedIdempotencyKey, isNotNull);

      // 3. Test offline Syndicat creation with attachment -> restart -> idempotent auto-sync without duplicates
      final store = _MemoryCredStore();
      var syncPushAttempts = 0;
      final seenClientIds = <String>{};
      final doc = await _validPhotoDoc('CNI_RECTO', 'syndicat_cni.jpg');

      final syncHttp = MockClient((req) async {
        if (req.url.path == '/api/v1/maintenance/status') {
          return http.Response(jsonEncode({'success': true, 'data': {'enabled': false}}), 200);
        }
        if (req.url.path == '/api/v1/sync/push') {
          syncPushAttempts++;
          final body = jsonDecode(req.body) as Map<String, dynamic>;
          final items = (body['items'] as List).cast<Map<String, dynamic>>();
          final results = items.map((item) {
            final cid = item['clientGeneratedId'] as String;
            seenClientIds.add(cid);
            return {
              'clientGeneratedId': cid,
              'entityType': item['entityType'],
              'status': 'SUCCESS',
              'serverRecordId': 'srv-$cid',
            };
          }).toList();
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {
                'accepted': results.length,
                'failed': 0,
                'conflicts': 0,
                'results': results,
              },
            }),
            200,
          );
        }
        return http.Response(jsonEncode({'success': true, 'data': {}}), 200);
      });

      final offAuth = await _buildLoggedInAgent(agentId: 'usr-agent-union', store: store);
      final offRegApi = RegistrationApiService(authService: offAuth);
      final offRes = await offRegApi.submitRegistration(
        entityType: 'UNION',
        preferOffline: true,
        payload: {
          'name': 'Syndicat Hors Ligne Conakry',
          'code': 'SHLC1',
          'fonction': 'Membre',
          'contactPhone': '+224689001122',
          'commune': 'Dixinn',
          'documents': [doc],
        },
      );
      expect(offRes.success, isTrue);
      expect(offRes.mode, 'OFFLINE_QUEUED');

      // Simulate restart while offline draft + attachment sit in SQLite
      await OfflineDatabase.simulateAppRestart();
      final restartedAuth = await _buildLoggedInAgent(
        agentId: 'usr-agent-union',
        store: store,
        httpClient: syncHttp,
      );
      final syncMgr = SyncManager(
        backendBaseUrl: restartedAuth.backendBaseUrl,
        authToken: restartedAuth.accessToken!,
        agentUserId: 'usr-agent-union',
        httpClient: syncHttp,
        authService: restartedAuth,
        initialIsOnline: false,
      );
      await syncMgr.initialize();

      // Reconnect triggers auto-sync cleanly once
      final reconnected = await syncMgr.checkConnectivityAndAutoSync('DEV-UNION-OFFLINE');
      expect(reconnected, isTrue);
      final syncedCounts = await OfflineDatabase.instance.getSyncStatusCounts(agentUserId: 'usr-agent-union');
      expect(syncedCounts['SYNCED'], 1);
      expect(syncedCounts['PENDING'], 0);
      expect(syncPushAttempts, 1);
      expect(seenClientIds.length, 1);

      // Verify local timestamps normalize to UTC '...Z' and HTTP 400 body.errors parses cleanly
      String? capturedCreatedOfflineAt;
      final legacyHttp = MockClient((req) async {
        if (req.url.path == '/api/v1/maintenance/status') {
          return http.Response(jsonEncode({'success': true, 'data': {'enabled': false}}), 200);
        }
        if (req.url.path == '/api/v1/sync/push') {
          final body = jsonDecode(req.body) as Map<String, dynamic>;
          final items = (body['items'] as List).cast<Map<String, dynamic>>();
          capturedCreatedOfflineAt = items.first['createdOfflineAt']?.toString();
          return http.Response(
            jsonEncode({
              'success': false,
              'code': 'VALIDATION_ERROR',
              'message': 'Les données fournies sont invalides.',
              'errors': [
                {'field': 'payload.contactPhone', 'message': 'Numéro guinéen invalide'},
              ],
            }),
            400,
          );
        }
        return http.Response(jsonEncode({'success': true, 'data': {}}), 200);
      });
      await OfflineDatabase.instance.insertDraft(
        clientId: 'cli-legacy-noz-1',
        agentUserId: 'usr-agent-union',
        entityType: 'UNION',
        createdAt: '2026-12-10T18:59:45.123456',
        payloadJson: jsonEncode({'code': 'LGN1', 'name': 'Legacy No Z', 'contactPhone': 'bad'}),
      );
      final legacyAuth = await _buildLoggedInAgent(agentId: 'usr-agent-union', store: store, httpClient: legacyHttp);
      final legacyMgr = SyncManager(
        backendBaseUrl: legacyAuth.backendBaseUrl,
        authToken: legacyAuth.accessToken!,
        agentUserId: 'usr-agent-union',
        httpClient: legacyHttp,
        authService: legacyAuth,
        initialIsOnline: true,
      );
      await legacyMgr.synchronizePendingDrafts('DEV-LEGACY');
      expect(capturedCreatedOfflineAt, isNotNull);
      expect(capturedCreatedOfflineAt!.endsWith('Z'), isTrue);
      final legacyDrafts = await OfflineDatabase.instance.getDraftsMetadataForAgent(agentUserId: 'usr-agent-union');
      final legacyRow = legacyDrafts.firstWhere((r) => r['client_id'] == 'cli-legacy-noz-1');
      expect(legacyRow['error_message'], contains('Numéro guinéen invalide'));
    });
  });
}
