import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:image_picker/image_picker.dart';
import 'package:aotuc_mobile/main.dart';
import 'package:aotuc_mobile/core/auth/auth_service.dart';
import 'package:aotuc_mobile/core/database/offline_database.dart';
import 'package:aotuc_mobile/core/security/local_crypto_service.dart';
import 'package:aotuc_mobile/core/services/media_and_gps_service.dart';
import 'package:aotuc_mobile/core/sync/sync_manager.dart';

class _MemStore implements SecureCredentialStore {
  final Map<String, String> _data = {};
  @override
  Future<String?> read(String key) async => _data[key];
  @override
  Future<void> write(String key, String value) async => _data[key] = value;
  @override
  Future<void> delete(String key) async => _data.remove(key);
}

String _jwt({required String sub, int expSeconds = 7200}) {
  final header = base64Url.encode(utf8.encode(jsonEncode({'alg': 'HS256', 'typ': 'JWT'})));
  final exp = (DateTime.now().millisecondsSinceEpoch ~/ 1000) + expSeconds;
  final payload = base64Url.encode(utf8.encode(jsonEncode({'sub': sub, 'exp': exp})));
  return '$header.$payload.sig';
}

final String _tinyJpegB64 = base64Encode([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9,
]);

void main() {
  setUp(() {
    OfflineDatabase.enableInMemoryTestMode();
    LocalCryptoService.setTestMasterKey(List<int>.generate(32, (i) => i + 11));
    SyncManager.clearSharedInstances();
    MediaAndGpsService.setTestOverrides(
      mediaOverride: ({
        required String category,
        required String label,
        required ImageSource source,
      }) async {
        final suffix = category.toLowerCase();
        return CapturedDocument(
          category: category,
          label: label,
          originalName: 'capture_$suffix.jpg',
          mimeType: 'image/jpeg',
          base64Data: _tinyJpegB64,
          sizeBytes: 14,
        );
      },
    );
  });

  tearDown(() {
    SyncManager.clearSharedInstances();
  });

  testWidgets(
    'Priority 3: Vehicle supports legacy Recto-only, optional CARTE_GRISE_VERSO (VALIDE/NON_VALIDE/PAS_DISPONIBLE), offline SQLite save & sync',
    (tester) async {
      tester.view.physicalSize = const Size(1080, 2600);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(tester.view.resetPhysicalSize);

      final submittedVehicles = <Map<String, dynamic>>[];
      final pushedItems = <Map<String, dynamic>>[];

      final mockClient = MockClient((req) async {
        final path = req.url.path;
        if (path == '/api/v1/auth/login') {
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {
                'accessToken': _jwt(sub: 'agent-cg-verso'),
                'refreshToken': _jwt(sub: 'agent-cg-verso', expSeconds: 86400),
                'user': {
                  'id': 'agent-cg-verso',
                  'email': 'cg.agent@aotuc.gn',
                  'phoneNumber': '+224620001199',
                  'firstName': 'Fode',
                  'lastName': 'Soumah',
                  'roles': ['AGENT_TERRAIN'],
                  'permissions': ['drivers.create', 'owners.create', 'vehicles.create'],
                },
              },
            }),
            200,
          );
        }
        if (path == '/api/v1/registration/owners' && req.method == 'GET') {
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {
                'items': [
                  {
                    'id': 'own-cg-1',
                    'ownerType': 'INDIVIDU',
                    'person': {
                      'firstName': 'Mariama',
                      'lastName': 'Camara',
                      'nin': 'NIM-CG-01',
                      'phoneNumber': '+224621000011',
                    },
                  },
                ],
              },
            }),
            200,
          );
        }
        if (path == '/api/v1/registration/vehicles' && req.method == 'POST') {
          final body = jsonDecode(req.body) as Map<String, dynamic>;
          submittedVehicles.add(body);
          return http.Response(
            jsonEncode({'success': true, 'data': {'id': 'veh-${submittedVehicles.length}'}}),
            201,
          );
        }
        if (path == '/api/v1/sync/push' && req.method == 'POST') {
          final body = jsonDecode(req.body) as Map<String, dynamic>;
          final items = (body['items'] as List).cast<Map<String, dynamic>>();
          pushedItems.addAll(items);
          final results = items
              .map(
                (it) => {
                  'clientGeneratedId': it['clientGeneratedId'],
                  'entityType': it['entityType'],
                  'status': 'SUCCESS',
                  'serverRecordId': 'srv-veh-${pushedItems.length}',
                },
              )
              .toList();
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {'results': results, 'syncedAt': DateTime.now().toIso8601String()},
            }),
            200,
          );
        }
        return http.Response(jsonEncode({'success': true, 'data': {'items': []}}), 200);
      });

      final auth = AuthService(
        credentialStore: _MemStore(),
        httpClient: mockClient,
        backendBaseUrl: 'https://mock.aotuc.test',
      );

      await tester.pumpWidget(AotucMobileApp(authService: auth, autoRestoreSession: false));
      await tester.pumpAndSettle();

      await tester.enterText(find.byKey(const Key('login_identifier_input')), 'cg.agent@aotuc.gn');
      await tester.enterText(find.byKey(const Key('login_password_input')), 'Secret2026!');
      await tester.tap(find.byKey(const Key('login_submit_button')));
      await tester.pumpAndSettle();

      await tester.tap(find.text('Enrôlement Terrain'));
      await tester.pumpAndSettle();

      await tester.ensureVisible(find.byKey(const Key('tab_vehicle_registration')));
      await tester.tap(find.byKey(const Key('tab_vehicle_registration')));
      await tester.pumpAndSettle();

      Future<void> fillRequiredVehicleBase(String plate, String vin) async {
        await tester.ensureVisible(find.byKey(const Key('vehicle_owner_dropdown')));
        await tester.tap(find.byKey(const Key('vehicle_owner_dropdown')));
        await tester.pumpAndSettle();
        await tester.tap(find.textContaining('Mariama Camara').last);
        await tester.pumpAndSettle();

        await tester.enterText(find.byKey(const Key('vehicle_make_input')), 'Toyota');
        await tester.enterText(find.byKey(const Key('vehicle_model_input')), 'Corolla');
        await tester.enterText(find.byKey(const Key('vehicle_plate_input')), plate);
        await tester.ensureVisible(find.byKey(const Key('vehicle_vin_input')));
        await tester.enterText(find.byKey(const Key('vehicle_vin_input')), vin);

        await tester.ensureVisible(find.byKey(const Key('cam_btn_PHOTO_VEHICULE_AVANT')));
        await tester.tap(find.byKey(const Key('cam_btn_PHOTO_VEHICULE_AVANT')));
        await tester.pumpAndSettle();

        await tester.ensureVisible(find.byKey(const Key('cam_btn_CARTE_GRISE')));
        await tester.tap(find.byKey(const Key('cam_btn_CARTE_GRISE')));
        await tester.pumpAndSettle();
      }

      // 1. Legacy Recto-only vehicle (Verso left untouched) succeeds and emits only CARTE_GRISE
      await fillRequiredVehicleBase('RC-1001-L', '1HGCM82633A001001');
      await tester.ensureVisible(find.byKey(const Key('submit_vehicle_online_button')));
      await tester.tap(find.byKey(const Key('submit_vehicle_online_button')));
      await tester.pumpAndSettle();

      expect(submittedVehicles.length, 1);
      final docs1 = (submittedVehicles.first['documents'] as List).cast<Map<String, dynamic>>();
      expect(docs1.any((d) => d['category'] == 'CARTE_GRISE'), isTrue);
      expect(docs1.any((d) => d['category'] == 'CARTE_GRISE_VERSO'), isFalse);

      // 2. Selecting Verso VALIDE without photo blocks; capturing Verso photo then succeeds with both sides distinct
      await fillRequiredVehicleBase('RC-1002-RV', '1HGCM82633A001002');
      await tester.ensureVisible(find.byKey(const Key('vehicle_card_verso_status_dropdown')));
      await tester.tap(find.byKey(const Key('vehicle_card_verso_status_dropdown')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('VALIDE (Photo requise)').last);
      await tester.pumpAndSettle();

      await tester.ensureVisible(find.byKey(const Key('submit_vehicle_online_button')));
      await tester.tap(find.byKey(const Key('submit_vehicle_online_button')));
      await tester.pumpAndSettle();
      expect(submittedVehicles.length, 1); // blocked without Verso photo
      expect(find.textContaining('verso de la carte grise'), findsWidgets);

      await tester.ensureVisible(find.byKey(const Key('cam_btn_CARTE_GRISE_VERSO')));
      await tester.tap(find.byKey(const Key('cam_btn_CARTE_GRISE_VERSO')));
      await tester.pumpAndSettle();

      await tester.ensureVisible(find.byKey(const Key('submit_vehicle_online_button')));
      await tester.tap(find.byKey(const Key('submit_vehicle_online_button')));
      await tester.pumpAndSettle();

      expect(submittedVehicles.length, 2);
      final docs2 = (submittedVehicles[1]['documents'] as List).cast<Map<String, dynamic>>();
      final cgRecto2 = docs2.firstWhere((d) => d['category'] == 'CARTE_GRISE');
      final cgVerso2 = docs2.firstWhere((d) => d['category'] == 'CARTE_GRISE_VERSO');
      expect(cgRecto2['originalName'], 'capture_carte_grise.jpg');
      expect(cgVerso2['originalName'], 'capture_carte_grise_verso.jpg');
      expect(cgVerso2['status'], 'VALIDE');

      // 2b. Selecting Verso PAS_DISPONIBLE without photo succeeds without blocking
      await fillRequiredVehicleBase('RC-1002-PD', '1HGCM82633A001012');
      await tester.ensureVisible(find.byKey(const Key('vehicle_card_verso_status_dropdown')));
      await tester.tap(find.byKey(const Key('vehicle_card_verso_status_dropdown')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('PAS DISPONIBLE (Optionnel)').last);
      await tester.pumpAndSettle();

      await tester.ensureVisible(find.byKey(const Key('submit_vehicle_online_button')));
      await tester.tap(find.byKey(const Key('submit_vehicle_online_button')));
      await tester.pumpAndSettle();

      expect(submittedVehicles.length, 3);
      final docs2b = (submittedVehicles[2]['documents'] as List).cast<Map<String, dynamic>>();
      final cgVerso2b = docs2b.firstWhere((d) => d['category'] == 'CARTE_GRISE_VERSO');
      expect(cgVerso2b['status'], 'PAS_DISPONIBLE');
      expect(cgVerso2b['base64Data'], isNull);

      // Reset dropdown back to VALIDE for Test 3
      await tester.ensureVisible(find.byKey(const Key('vehicle_card_verso_status_dropdown')));
      await tester.tap(find.byKey(const Key('vehicle_card_verso_status_dropdown')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('VALIDE (Photo requise)').last);
      await tester.pumpAndSettle();

      // 3. Offline SQLite save with Recto + Verso (VALIDE) then SyncManager flush preserves both sides
      await fillRequiredVehicleBase('RC-1003-OFF', '1HGCM82633A001003');
      await tester.ensureVisible(find.byKey(const Key('cam_btn_CARTE_GRISE_VERSO')));
      await tester.tap(find.byKey(const Key('cam_btn_CARTE_GRISE_VERSO')));
      await tester.pumpAndSettle();

      await tester.ensureVisible(find.byKey(const Key('save_vehicle_offline_button')));
      await tester.tap(find.byKey(const Key('save_vehicle_offline_button')));
      await tester.pumpAndSettle();

      final countsBefore = await OfflineDatabase.instance.getSyncStatusCounts(agentUserId: 'agent-cg-verso');
      expect(countsBefore['PENDING'], 1);

      final syncMgr = SyncManager(
        backendBaseUrl: auth.backendBaseUrl,
        authToken: auth.accessToken!,
        agentUserId: 'agent-cg-verso',
        httpClient: mockClient,
        authService: auth,
      );
      final syncSummary = await syncMgr.synchronizePendingDrafts('DEV-FLUTTER-CG');
      expect(syncSummary.accepted, 1);
      expect(syncSummary.failed, 0);
      expect(pushedItems.length, 1);
      final syncedDocs = (pushedItems.first['payload']['documents'] as List).cast<Map<String, dynamic>>();
      expect(syncedDocs.any((d) => d['category'] == 'CARTE_GRISE'), isTrue);
      expect(syncedDocs.any((d) => d['category'] == 'CARTE_GRISE_VERSO'), isTrue);
    },
  );
}
