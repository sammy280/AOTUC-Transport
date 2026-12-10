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

class InMemorySecureStore implements SecureCredentialStore {
  final Map<String, String> _data = {};

  @override
  Future<String?> read(String key) async => _data[key];

  @override
  Future<void> write(String key, String value) async {
    _data[key] = value;
  }

  @override
  Future<void> delete(String key) async {
    _data.remove(key);
  }
}

String _buildTestJwt({required String sub, required int expSecondsFromNow}) {
  final header = base64Url.encode(utf8.encode(jsonEncode({'alg': 'HS256', 'typ': 'JWT'})));
  final exp = (DateTime.now().millisecondsSinceEpoch ~/ 1000) + expSecondsFromNow;
  final payload = base64Url.encode(utf8.encode(jsonEncode({'sub': sub, 'exp': exp})));
  return '$header.$payload.sig';
}

// Valid 1x1 JPEG header + EOI bytes
final String _validTinyJpegB64 = base64Encode([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01, 0xFF, 0xD9]);

void main() {
  setUp(() {
    OfflineDatabase.enableInMemoryTestMode();
    LocalCryptoService.setTestMasterKey(List<int>.generate(32, (i) => i + 7));
    MediaAndGpsService.setTestOverrides(
      mediaOverride: ({
        required String category,
        required String label,
        required ImageSource source,
      }) async {
        return CapturedDocument(
          category: category,
          label: label,
          originalName: source == ImageSource.camera ? 'cam_photo.jpg' : 'gal_photo.jpg',
          mimeType: 'image/jpeg',
          base64Data: _validTinyJpegB64,
          sizeBytes: 14,
        );
      },
    );
  });

  test('MediaAndGpsService detects magic bytes and allows status-only NON_VALIDE/PAS_DISPONIBLE in integrity verification', () async {
    expect(
      MediaAndGpsService.detectMimeTypeFromBytes([0xFF, 0xD8, 0xFF, 0xE0]),
      'image/jpeg',
    );
    expect(
      MediaAndGpsService.detectMimeTypeFromBytes([0x89, 0x50, 0x4E, 0x47]),
      'image/png',
    );
    expect(
      MediaAndGpsService.detectMimeTypeFromBytes([0x25, 0x50, 0x44, 0x46]),
      'application/pdf',
    );

    expect(
      await MediaAndGpsService.verifyDocumentIntegrity({
        'category': 'PERMIS_CONDUIRE_RECTO',
        'status': 'NON_VALIDE',
        'base64Data': '',
      }),
      isTrue,
    );
    expect(
      await MediaAndGpsService.verifyDocumentIntegrity({
        'category': 'CARTE_GRISE',
        'status': 'PAS_DISPONIBLE',
      }),
      isTrue,
    );
    expect(
      await MediaAndGpsService.verifyDocumentIntegrity({
        'category': 'CARTE_GRISE',
        'status': 'VALIDE',
        'base64Data': '',
      }),
      isFalse,
    );
  });

  test('OfflineDatabase caches & returns multi-agent missions for both LEAD and CONTRIBUTOR', () async {
    await OfflineDatabase.instance.saveFieldAssignmentsBatch([
      {
        'id': 'mis-multi-001',
        'reference': 'MIS-MAT-2026-001',
        'title': 'Contrôle Rond-Point Cosa',
        'communeId': 'com-matoto',
        'locationName': 'Rond-Point Cosa',
        'assignedUserId': 'usr-lead-1',
        'status': 'ASSIGNED',
        'targetPeople': 25,
        'targetVehicles': 15,
        'assignedAgents': [
          {'agentUserId': 'usr-lead-1', 'roleInMission': 'LEAD'},
          {'agentUserId': 'usr-contrib-2', 'roleInMission': 'CONTRIBUTOR'},
        ],
      },
    ]);

    final leadMissions = await OfflineDatabase.instance.getFieldAssignmentsForAgent('usr-lead-1');
    final contribMissions = await OfflineDatabase.instance.getFieldAssignmentsForAgent('usr-contrib-2');
    final unrelatedMissions = await OfflineDatabase.instance.getFieldAssignmentsForAgent('usr-other-9');

    expect(leadMissions.length, 1);
    expect(contribMissions.length, 1);
    expect(unrelatedMissions, isEmpty);
  });

  testWidgets(
    'Directives 1 & 2 Mobile UI: Document NON_VALIDE/PAS_DISPONIBLE non-blocking + Field Mission camera/gallery photo capture & offline sync',
    (WidgetTester tester) async {
      final submittedDrivers = <Map<String, dynamic>>[];
      final pushedBatches = <List<dynamic>>[];

      final mockHttp = MockClient((request) async {
        final path = request.url.path;
        if (path == '/api/v1/auth/login') {
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {
                'accessToken': _buildTestJwt(sub: 'usr-agent-01', expSecondsFromNow: 3600),
                'refreshToken': 'ref-token-01',
                'user': {
                  'id': 'usr-agent-01',
                  'email': 'agent@aotuc.gn',
                  'phoneNumber': '+224621000001',
                  'firstName': 'Ibrahima',
                  'lastName': 'Bah',
                  'roles': ['AGENT_TERRAIN'],
                  'permissions': ['drivers.create', 'field_assignments.read', 'field_inspections.create'],
                  'commune': {'id': 'com-kaloum', 'code': 'KL', 'name': 'Kaloum'},
                },
              },
            }),
            200,
          );
        }
        if (path == '/api/v1/sync/pull') {
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {
                'publicKeys': [],
                'revocations': [],
                'activeSerialNumbers': [],
                'unions': [],
                'lines': [],
                'fieldAssignments': [
                  {
                    'id': 'mis-kaloum-01',
                    'reference': 'MIS-KL-2026-009',
                    'title': 'Patrouille Port de Kaloum',
                    'communeId': 'com-kaloum',
                    'commune': {'id': 'com-kaloum', 'code': 'KL', 'name': 'Kaloum'},
                    'locationName': 'Gare Routière Port',
                    'assignedUserId': 'usr-agent-01',
                    'status': 'ASSIGNED',
                    'targetPeople': 20,
                    'targetVehicles': 10,
                  },
                ],
              },
            }),
            200,
          );
        }
        if (path == '/api/v1/field/assignments') {
          return http.Response(
            jsonEncode({
              'success': true,
              'assignments': [
                {
                  'id': 'mis-kaloum-01',
                  'reference': 'MIS-KL-2026-009',
                  'title': 'Patrouille Port de Kaloum',
                  'communeId': 'com-kaloum',
                  'commune': {'id': 'com-kaloum', 'code': 'KL', 'name': 'Kaloum'},
                  'locationName': 'Gare Routière Port',
                  'assignedUserId': 'usr-agent-01',
                  'status': 'ASSIGNED',
                  'targetPeople': 20,
                  'targetVehicles': 10,
                },
              ],
            }),
            200,
          );
        }
        if (path == '/api/v1/field/assignments/mis-kaloum-01') {
          return http.Response(
            jsonEncode({
              'success': true,
              'assignment': {
                'id': 'mis-kaloum-01',
                'reference': 'MIS-KL-2026-009',
                'title': 'Patrouille Port de Kaloum',
                'locationName': 'Gare Routière Port',
                'status': 'IN_PROGRESS',
                'inspections': [],
                'missionReport': null,
              },
            }),
            200,
          );
        }
        if (path == '/api/v1/registration/owners' ||
            path == '/api/v1/registration/drivers' ||
            path == '/api/v1/unions') {
          if (request.method == 'POST' && path == '/api/v1/registration/drivers') {
            final decoded = jsonDecode(request.body) as Map<String, dynamic>;
            submittedDrivers.add(decoded);
            return http.Response(
              jsonEncode({'success': true, 'data': {'id': 'drv-created-1'}}),
              201,
            );
          }
          return http.Response(jsonEncode({'success': true, 'data': {'items': []}}), 200);
        }
        if (path == '/api/v1/sync/push') {
          final body = jsonDecode(request.body) as Map<String, dynamic>;
          final items = body['items'] as List<dynamic>;
          pushedBatches.add(items);
          final results = items
              .map(
                (i) => {
                  'clientGeneratedId': (i as Map)['clientGeneratedId'],
                  'status': 'SUCCESS',
                  'serverRecordId': 'srv-${i['clientGeneratedId']}',
                },
              )
              .toList();
          return http.Response(
            jsonEncode({'success': true, 'data': {'results': results, 'syncedAt': DateTime.now().toIso8601String()}}),
            200,
          );
        }
        return http.Response(jsonEncode({'success': true}), 200);
      });

      final auth = AuthService(
        credentialStore: InMemorySecureStore(),
        httpClient: mockHttp,
        backendBaseUrl: 'http://mock.aotuc.test',
      );

      await tester.pumpWidget(AotucMobileApp(authService: auth, autoRestoreSession: false));
      await tester.pumpAndSettle();

      await tester.enterText(find.byKey(const Key('login_identifier_input')), 'agent@aotuc.gn');
      await tester.enterText(find.byKey(const Key('login_password_input')), 'Secret2026!');
      await tester.tap(find.byKey(const Key('login_submit_button')));
      await tester.pumpAndSettle();

      // Part A: Navigate to Enrôlement Terrain, mark driving licence NON_VALIDE with NO photo & submit online
      await tester.tap(find.text('Enrôlement Terrain'));
      await tester.pumpAndSettle();

      await tester.enterText(find.byKey(const Key('driver_firstname_input')), 'Ousmane');
      await tester.enterText(find.byKey(const Key('driver_lastname_input')), 'Diallo');
      await tester.enterText(find.byKey(const Key('driver_nin_input')), 'NIN-KL-00099');
      await tester.enterText(find.byKey(const Key('driver_phone_input')), '+224622112233');

      await tester.ensureVisible(find.byKey(const Key('driver_license_status_dropdown')));
      await tester.tap(find.byKey(const Key('driver_license_status_dropdown')));
      await tester.pumpAndSettle();
      await tester.tap(find.textContaining('NON VALIDE').last);
      await tester.pumpAndSettle();

      await tester.ensureVisible(find.byKey(const Key('driver_cni_status_dropdown')));
      await tester.tap(find.byKey(const Key('driver_cni_status_dropdown')));
      await tester.pumpAndSettle();
      await tester.tap(find.textContaining('PAS DISPONIBLE').last);
      await tester.pumpAndSettle();

      await tester.ensureVisible(find.byKey(const Key('submit_driver_online_button')));
      await tester.tap(find.byKey(const Key('submit_driver_online_button')));
      await tester.pumpAndSettle();

      expect(submittedDrivers.length, 1);
      final sentDocs = submittedDrivers.first['documents'] as List<dynamic>;
      expect(sentDocs.firstWhere((d) => d['category'] == 'PERMIS_CONDUIRE_RECTO')['status'], 'NON_VALIDE');
      expect(sentDocs.firstWhere((d) => d['category'] == 'CNI_RECTO')['status'], 'PAS_DISPONIBLE');

      // Part B: Navigate to Missions, open mission, take Camera + Gallery photos for inspection & report offline, then sync!
      await tester.tap(find.text('Missions'));
      await tester.pumpAndSettle();

      expect(find.byKey(const Key('mission_card_mis-kaloum-01')), findsOneWidget);
      await tester.tap(find.byKey(const Key('mission_card_mis-kaloum-01')));
      await tester.pumpAndSettle();

      await tester.enterText(find.byKey(const Key('mission_insp_plate_input')), 'RC-4455-B');
      await tester.dragUntilVisible(
        find.byKey(const Key('insp_camera_btn')),
        find.byType(ListView).last,
        const Offset(0, -150),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('insp_camera_btn')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('insp_gallery_btn')));
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.byKey(const Key('insp_photo_1')));

      expect(find.byKey(const Key('insp_photo_0')), findsOneWidget);
      expect(find.byKey(const Key('insp_photo_1')), findsOneWidget);

      await tester.dragUntilVisible(
        find.byKey(const Key('mission_insp_save_offline_btn')),
        find.byType(ListView).last,
        const Offset(0, -150),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('mission_insp_save_offline_btn')));
      await tester.pumpAndSettle();

      // Switch to Report tab, attach gallery photo & save offline
      await tester.dragUntilVisible(
        find.byKey(const Key('mission_tab_report')),
        find.byType(ListView).last,
        const Offset(0, 200),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('mission_tab_report')));
      await tester.pumpAndSettle();

      await tester.enterText(
        find.byKey(const Key('mission_report_summary_input')),
        'Patrouille complète réalisée au Port de Kaloum avec preuves photographiques.',
      );
      await tester.dragUntilVisible(
        find.byKey(const Key('report_gallery_btn')),
        find.byType(ListView).last,
        const Offset(0, -150),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('report_gallery_btn')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('report_photo_0')), findsOneWidget);

      await tester.dragUntilVisible(
        find.byKey(const Key('mission_report_offline_btn')),
        find.byType(ListView).last,
        const Offset(0, -150),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('mission_report_offline_btn')));
      await tester.pumpAndSettle();

      // Verify both FIELD_INSPECTION and MISSION_REPORT were stored offline & sync cleanly
      final syncMgr = SyncManager(
        backendBaseUrl: auth.backendBaseUrl,
        authToken: auth.accessToken!,
        agentUserId: auth.currentUser!.id,
        deviceId: 'dev-test-01',
        httpClient: mockHttp,
      );
      final summary = await syncMgr.synchronizePendingDrafts('dev-test-01');
      expect(summary.accepted, 2);
      expect(summary.failed, 0);
      expect(pushedBatches.single.map((i) => i['entityType']), ['FIELD_INSPECTION', 'MISSION_REPORT']);
    },
  );

  testWidgets(
    'Optional document numbers (NIM, permis, carte grise, ATR) succeed while 17-char VIN stays strictly mandatory',
    (WidgetTester tester) async {
      final submittedDrivers = <Map<String, dynamic>>[];
      final submittedOwners = <Map<String, dynamic>>[];
      final submittedVehicles = <Map<String, dynamic>>[];

      final mockHttp = MockClient((request) async {
        final path = request.url.path;
        if (path == '/api/v1/auth/login') {
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {
                'accessToken': _buildTestJwt(sub: 'usr-agent-01', expSecondsFromNow: 3600),
                'refreshToken': 'ref-token-01',
                'user': {
                  'id': 'usr-agent-01',
                  'email': 'agent@aotuc.gn',
                  'phoneNumber': '+224621000001',
                  'firstName': 'Ibrahima',
                  'lastName': 'Bah',
                  'roles': ['AGENT_TERRAIN'],
                  'permissions': ['drivers.create', 'owners.create', 'vehicles.create'],
                  'commune': {'id': 'com-kaloum', 'code': 'KL', 'name': 'Kaloum'},
                },
              },
            }),
            200,
          );
        }
        if (path == '/api/v1/sync/pull') {
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {
                'publicKeys': [],
                'revocations': [],
                'activeSerialNumbers': [],
                'unions': [],
                'lines': [],
                'fieldAssignments': [],
              },
            }),
            200,
          );
        }
        if (path == '/api/v1/registration/owners') {
          if (request.method == 'POST') {
            final decoded = jsonDecode(request.body) as Map<String, dynamic>;
            submittedOwners.add(decoded);
            return http.Response(
              jsonEncode({'success': true, 'data': {'id': 'own-opt-1'}}),
              201,
            );
          }
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {
                'items': [
                  {
                    'id': 'own-opt-1',
                    'person': {'firstName': 'Mariama', 'lastName': 'Camara'},
                  },
                ],
              },
            }),
            200,
          );
        }
        if (path == '/api/v1/registration/drivers' && request.method == 'POST') {
          final decoded = jsonDecode(request.body) as Map<String, dynamic>;
          submittedDrivers.add(decoded);
          return http.Response(
            jsonEncode({'success': true, 'data': {'id': 'drv-opt-1'}}),
            201,
          );
        }
        if (path == '/api/v1/registration/vehicles' && request.method == 'POST') {
          final decoded = jsonDecode(request.body) as Map<String, dynamic>;
          submittedVehicles.add(decoded);
          return http.Response(
            jsonEncode({'success': true, 'data': {'id': 'veh-opt-1'}}),
            201,
          );
        }
        return http.Response(jsonEncode({'success': true, 'data': {'items': []}}), 200);
      });

      final auth = AuthService(
        credentialStore: InMemorySecureStore(),
        httpClient: mockHttp,
        backendBaseUrl: 'http://mock.aotuc.test',
      );

      await tester.pumpWidget(AotucMobileApp(authService: auth, autoRestoreSession: false));
      await tester.pumpAndSettle();

      await tester.enterText(find.byKey(const Key('login_identifier_input')), 'agent@aotuc.gn');
      await tester.enterText(find.byKey(const Key('login_password_input')), 'Secret2026!');
      await tester.tap(find.byKey(const Key('login_submit_button')));
      await tester.pumpAndSettle();

      await tester.tap(find.text('Enrôlement Terrain'));
      await tester.pumpAndSettle();

      // 1. Driver with EMPTY NIM, EMPTY Permis N°, EMPTY Expiration & VALIDE + photo
      await tester.enterText(find.byKey(const Key('driver_firstname_input')), 'Alseny');
      await tester.enterText(find.byKey(const Key('driver_lastname_input')), 'Toure');
      await tester.enterText(find.byKey(const Key('driver_phone_input')), '+224622334455');
      await tester.enterText(find.byKey(const Key('driver_license_exp_input')), '');

      await tester.ensureVisible(find.byKey(const Key('cam_btn_PERMIS_CONDUIRE')));
      await tester.tap(find.byKey(const Key('cam_btn_PERMIS_CONDUIRE')));
      await tester.pumpAndSettle();

      await tester.ensureVisible(find.byKey(const Key('cam_btn_PERMIS_CONDUIRE_VERSO')));
      await tester.tap(find.byKey(const Key('cam_btn_PERMIS_CONDUIRE_VERSO')));
      await tester.pumpAndSettle();

      await tester.ensureVisible(find.byKey(const Key('cam_btn_CNI_RECTO')));
      await tester.tap(find.byKey(const Key('cam_btn_CNI_RECTO')));
      await tester.pumpAndSettle();

      await tester.ensureVisible(find.byKey(const Key('submit_driver_online_button')));
      await tester.tap(find.byKey(const Key('submit_driver_online_button')));
      await tester.pumpAndSettle();

      expect(submittedDrivers.length, 1);
      expect(submittedDrivers.first['nin'], isNull);
      expect(submittedDrivers.first['drivingLicenseNumber'], isNull);
      expect(submittedDrivers.first['licenseExpirationDate'], isNull);

      // 2. Owner with EMPTY NIM
      await tester.ensureVisible(find.byKey(const Key('tab_owner_registration')));
      await tester.tap(find.byKey(const Key('tab_owner_registration')));
      await tester.pumpAndSettle();

      await tester.enterText(find.byKey(const Key('owner_firstname_input')), 'Mariama');
      await tester.enterText(find.byKey(const Key('owner_lastname_input')), 'Camara');
      await tester.enterText(find.byKey(const Key('owner_phone_input')), '+224622445566');
      await tester.ensureVisible(find.byKey(const Key('submit_owner_online_button')));
      await tester.tap(find.byKey(const Key('submit_owner_online_button')));
      await tester.pumpAndSettle();

      expect(submittedOwners.length, 1);
      expect(submittedOwners.first['nin'], isNull);

      // 3. Vehicle: reject short/invalid VIN while allowing empty Carte Grise & ATR
      await tester.ensureVisible(find.byKey(const Key('tab_vehicle_registration')));
      await tester.tap(find.byKey(const Key('tab_vehicle_registration')));
      await tester.pumpAndSettle();

      await tester.ensureVisible(find.byKey(const Key('vehicle_owner_dropdown')));
      await tester.tap(find.byKey(const Key('vehicle_owner_dropdown')));
      await tester.pumpAndSettle();
      await tester.tap(find.textContaining('Mariama Camara').last);
      await tester.pumpAndSettle();

      await tester.enterText(find.byKey(const Key('vehicle_make_input')), 'Toyota');
      await tester.enterText(find.byKey(const Key('vehicle_model_input')), 'Corolla');
      await tester.enterText(find.byKey(const Key('vehicle_plate_input')), 'RC-7788-C');
      await tester.ensureVisible(find.byKey(const Key('vehicle_vin_input')));
      await tester.enterText(find.byKey(const Key('vehicle_vin_input')), 'SHORTVIN');

      await tester.ensureVisible(find.byKey(const Key('cam_btn_PHOTO_VEHICULE_AVANT')));
      await tester.tap(find.byKey(const Key('cam_btn_PHOTO_VEHICULE_AVANT')));
      await tester.pumpAndSettle();

      // Switch Carte Grise status to PAS DISPONIBLE so photo isn't needed
      await tester.ensureVisible(find.byKey(const Key('vehicle_card_status_dropdown')));
      await tester.tap(find.byKey(const Key('vehicle_card_status_dropdown')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('PAS DISPONIBLE').last);
      await tester.pumpAndSettle();

      await tester.ensureVisible(find.byKey(const Key('submit_vehicle_online_button')));
      await tester.tap(find.byKey(const Key('submit_vehicle_online_button')));
      await tester.pumpAndSettle();

      // Blocked because VIN is invalid (< 17 chars)
      expect(submittedVehicles, isEmpty);
      expect(find.textContaining('17 car'), findsWidgets);

      // Now enter valid 17-char ISO 3779 VIN (keeping Carte Grise & ATR empty)
      await tester.ensureVisible(find.byKey(const Key('vehicle_vin_input')));
      await tester.enterText(find.byKey(const Key('vehicle_vin_input')), '1HGCM82633A007788');
      await tester.ensureVisible(find.byKey(const Key('submit_vehicle_online_button')));
      await tester.tap(find.byKey(const Key('submit_vehicle_online_button')));
      await tester.pumpAndSettle();

      expect(submittedVehicles.length, 1);
      expect(submittedVehicles.first['registrationCardNumber'], isNull);
      expect(submittedVehicles.first['atrNumber'], isNull);
      expect(submittedVehicles.first['chassisVin'], '1HGCM82633A007788');
    },
  );
}
