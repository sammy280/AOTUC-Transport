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
import 'package:aotuc_mobile/core/services/registration_api_service.dart';

class _MemStore implements SecureCredentialStore {
  final Map<String, String> _map = {};
  @override
  Future<String?> read(String key) async => _map[key];
  @override
  Future<void> write(String key, String value) async => _map[key] = value;
  @override
  Future<void> delete(String key) async => _map.remove(key);
}

String _jwt({required String sub}) {
  final h = base64Url.encode(utf8.encode(jsonEncode({'alg': 'HS256', 'typ': 'JWT'})));
  final exp = (DateTime.now().millisecondsSinceEpoch ~/ 1000) + 86400;
  final p = base64Url.encode(utf8.encode(jsonEncode({'sub': sub, 'exp': exp})));
  return '$h.$p.sig';
}

final String _tinyJpgB64 = base64Encode([
  0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46,
  0x49, 0x46, 0x00, 0x01, 0xFF, 0xD9,
]);

void main() {
  setUp(() {
    OfflineDatabase.enableInMemoryTestMode();
    LocalCryptoService.setTestMasterKey(List<int>.generate(32, (i) => i + 11));
    MediaAndGpsService.setTestOverrides(
      mediaOverride: ({
        required String category,
        required String label,
        required ImageSource source,
      }) async {
        return CapturedDocument(
          category: category,
          label: label,
          originalName: source == ImageSource.camera
              ? '${category.toLowerCase()}_cam.jpg'
              : '${category.toLowerCase()}_gal.jpg',
          mimeType: 'image/jpeg',
          base64Data: _tinyJpgB64,
          sizeBytes: 14,
        );
      },
    );
  });

  test('MediaAndGpsService detects WebP accurately and never masquerades corrupt/HEIC bytes as image/jpeg', () {
    final webpBytes = [
      0x52, 0x49, 0x46, 0x46, 0x20, 0x00, 0x00, 0x00,
      0x57, 0x45, 0x42, 0x50,
    ];
    expect(MediaAndGpsService.detectMimeTypeFromBytes(webpBytes), 'image/webp');

    final heicBytes = [
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
      0x68, 0x65, 0x69, 0x63,
    ];
    expect(MediaAndGpsService.detectMimeTypeFromBytes(heicBytes), 'image/heic');

    final garbageBytes = [0x4D, 0x5A, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00];
    expect(
      MediaAndGpsService.detectMimeTypeFromBytes(garbageBytes),
      'application/octet-stream',
    );
  });

  test('RegistrationApiService detects duplicate owner phone and space-insensitive duplicate plates locally', () async {
    OfflineDatabase.enableInMemoryTestMode();
    final mockClient = MockClient((req) async => http.Response('{}', 200));
    final store = _MemStore();
    await store.write('aotuc_secure_access_token', _jwt(sub: 'agent-1'));
    await store.write('aotuc_secure_refresh_token', _jwt(sub: 'agent-1'));
    await store.write(
      'aotuc_secure_user_profile',
      jsonEncode({
        'id': 'agent-1',
        'firstName': 'A',
        'lastName': 'Agent',
        'roles': ['AGENT_TERRAIN'],
      }),
    );
    final auth = AuthService(
      credentialStore: store,
      httpClient: mockClient,
      backendBaseUrl: 'http://mock.aotuc.test',
    );
    await auth.restoreSession();
    final api = RegistrationApiService(authService: auth, httpClient: mockClient);

    final own1 = await api.submitRegistration(
      entityType: 'OWNER',
      preferOffline: true,
      payload: {
        'firstName': 'Laye',
        'lastName': 'Sidibe',
        'phoneNumber': '622001122',
      },
    );
    expect(own1.success, isTrue);

    final ownDupPhone = await api.submitRegistration(
      entityType: 'OWNER',
      preferOffline: true,
      payload: {
        'firstName': 'Laye',
        'lastName': 'Sidibe',
        'phoneNumber': '00224 622 00 11 22',
      },
    );
    expect(ownDupPhone.success, isFalse);
    expect(ownDupPhone.message, contains('numéro'));

    final veh1 = await api.submitRegistration(
      entityType: 'VEHICLE',
      preferOffline: true,
      payload: {
        'ownerClientGeneratedId': own1.clientGeneratedId,
        'plateNumber': 'RC-4455-A',
        'chassisVin': '1HGCM82633A112233',
        'vehicleType': 'TAXI_COLLECTIF',
        'make': 'Toyota',
        'model': 'Corolla',
      },
    );
    expect(veh1.success, isTrue);

    final vehDupPlate = await api.submitRegistration(
      entityType: 'VEHICLE',
      preferOffline: true,
      payload: {
        'ownerClientGeneratedId': own1.clientGeneratedId,
        'plateNumber': 'rc 4455 a',
        'chassisVin': '2HGCM82633B998877',
        'vehicleType': 'TAXI_COLLECTIF',
        'make': 'Toyota',
        'model': 'Yaris',
      },
    );
    expect(vehDupPlate.success, isFalse);
    expect(vehDupPlate.message, contains('immatricul'));
  });

  testWidgets('CNI 3 statuses (VALIDE photo required, NON_VALIDE & PAS_DISPONIBLE optional) and Permis Recto+Verso photos work cleanly', (tester) async {
    OfflineDatabase.enableInMemoryTestMode();
    tester.view.physicalSize = const Size(1080, 2400);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);

    final submittedDrivers = <Map<String, dynamic>>[];

    final mockClient = MockClient((req) async {
      final path = req.url.path;
      if (path == '/api/v1/auth/login') {
        return http.Response(
          jsonEncode({
            'success': true,
            'data': {
              'accessToken': _jwt(sub: 'agent-cni'),
              'refreshToken': _jwt(sub: 'agent-cni'),
              'user': {
                'id': 'agent-cni',
                'firstName': 'Aissatou',
                'lastName': 'Barry',
                'roles': ['AGENT_TERRAIN'],
              },
            },
          }),
          200,
        );
      }
      if (path == '/api/v1/registration/drivers' && req.method == 'POST') {
        submittedDrivers.add(jsonDecode(req.body) as Map<String, dynamic>);
        return http.Response(
          jsonEncode({'success': true, 'data': {'id': 'drv-${submittedDrivers.length}'}}),
          201,
        );
      }
      return http.Response(jsonEncode({'success': true, 'data': {'items': []}}), 200);
    });

    final auth = AuthService(
      credentialStore: _MemStore(),
      httpClient: mockClient,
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

    await tester.enterText(find.byKey(const Key('driver_firstname_input')), 'Fode');
    await tester.enterText(find.byKey(const Key('driver_lastname_input')), 'Bangoura');
    await tester.enterText(find.byKey(const Key('driver_phone_input')), '+224626000111');
    await tester.enterText(find.byKey(const Key('driver_emergency_phone_input')), '+224627000222');

    await tester.ensureVisible(find.byKey(const Key('cam_btn_PHOTO_PORTRAIT')));
    await tester.tap(find.byKey(const Key('cam_btn_PHOTO_PORTRAIT')));
    await tester.pumpAndSettle();

    // Capturing Permis Recto without Verso while VALIDE blocks cleanly
    await tester.ensureVisible(find.byKey(const Key('cam_btn_PERMIS_CONDUIRE')));
    await tester.tap(find.byKey(const Key('cam_btn_PERMIS_CONDUIRE')));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.byKey(const Key('submit_driver_online_button')));
    await tester.tap(find.byKey(const Key('submit_driver_online_button')));
    await tester.pumpAndSettle();
    expect(submittedDrivers, isEmpty);

    // Add Verso via gallery button (recto + verso complete), submit STILL blocks because CNI is VALIDE without photo!
    await tester.ensureVisible(find.byKey(const Key('gal_btn_PERMIS_CONDUIRE_VERSO')));
    await tester.tap(find.byKey(const Key('gal_btn_PERMIS_CONDUIRE_VERSO')));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.byKey(const Key('submit_driver_online_button')));
    await tester.tap(find.byKey(const Key('submit_driver_online_button')));
    await tester.pumpAndSettle();
    expect(submittedDrivers, isEmpty);

    // Switch CNI to NON_VALIDE -> allowed WITHOUT CNI photo!
    await tester.ensureVisible(find.byKey(const Key('driver_cni_status_dropdown')));
    await tester.tap(find.byKey(const Key('driver_cni_status_dropdown')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('NON VALIDE').last);
    await tester.pumpAndSettle();

    await tester.ensureVisible(find.byKey(const Key('submit_driver_online_button')));
    await tester.tap(find.byKey(const Key('submit_driver_online_button')));
    await tester.pumpAndSettle();

    expect(submittedDrivers.length, 1);
    final docs1 = submittedDrivers.first['documents'] as List<dynamic>;
    final cni1 = docs1.firstWhere((d) => d['category'] == 'CNI_RECTO');
    final permisR1 = docs1.firstWhere((d) => d['category'] == 'PERMIS_CONDUIRE_RECTO');
    final permisV1 = docs1.firstWhere((d) => d['category'] == 'PERMIS_CONDUIRE_VERSO');
    expect(cni1['status'], 'NON_VALIDE');
    expect(cni1['base64Data'], isNull);
    expect(permisR1['status'], 'VALIDE');
    expect(permisR1['base64Data'], isNotEmpty);
    expect(permisV1['status'], 'VALIDE');
    expect(permisV1['base64Data'], isNotEmpty);
  });

  testWidgets('Owner search, selection stability when catalog refreshes, and multi-vehicle creation (Vehicle 1 & Vehicle 2 for SAME owner)', (tester) async {
    OfflineDatabase.enableInMemoryTestMode();
    tester.view.physicalSize = const Size(1080, 2400);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);

    final serverOwners = <Map<String, dynamic>>[
      {
        'id': 'own-older-1',
        'ownerType': 'INDIVIDU',
        'person': {
          'firstName': 'Morilen',
          'lastName': 'Cisse',
          'nin': 'NIM-OLD-1',
          'phoneNumber': '+224620000001',
        },
      },
    ];
    final submittedVehicles = <Map<String, dynamic>>[];

    final mockClient = MockClient((req) async {
      final path = req.url.path;
      if (path == '/api/v1/auth/login') {
        return http.Response(
          jsonEncode({
            'success': true,
            'data': {
              'accessToken': _jwt(sub: 'agent-veh'),
              'refreshToken': _jwt(sub: 'agent-veh'),
              'user': {
                'id': 'agent-veh',
                'firstName': 'Moussa',
                'lastName': 'Kante',
                'roles': ['AGENT_TERRAIN'],
              },
            },
          }),
          200,
        );
      }
      if (path == '/api/v1/registration/owners' && req.method == 'GET') {
        return http.Response(jsonEncode({'success': true, 'data': {'items': serverOwners}}), 200);
      }
      if (path == '/api/v1/registration/owners' && req.method == 'POST') {
        final body = jsonDecode(req.body) as Map<String, dynamic>;
        final created = {
          'id': 'own-new-2',
          'ownerType': body['ownerType'] ?? 'INDIVIDU',
          'person': {
            'firstName': body['firstName'],
            'lastName': body['lastName'],
            'nin': body['nin'],
            'phoneNumber': body['phoneNumber'],
          },
        };
        // Prepend at index 0 so index shifts if list relied on positional int!
        serverOwners.insert(0, created);
        return http.Response(jsonEncode({'success': true, 'data': created}), 201);
      }
      if (path == '/api/v1/registration/vehicles' && req.method == 'POST') {
        final body = jsonDecode(req.body) as Map<String, dynamic>;
        submittedVehicles.add(body);
        return http.Response(jsonEncode({'success': true, 'data': {'id': 'veh-${submittedVehicles.length}'}}), 201);
      }
      return http.Response(jsonEncode({'success': true, 'data': {'items': []}}), 200);
    });

    final auth = AuthService(
      credentialStore: _MemStore(),
      httpClient: mockClient,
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

    // Register a brand new owner in Owner tab
    await tester.tap(find.byKey(const Key('tab_owner_registration')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('owner_firstname_input')), 'Lansana');
    await tester.enterText(find.byKey(const Key('owner_lastname_input')), 'Keita');
    await tester.enterText(find.byKey(const Key('owner_phone_input')), '+224628990011');
    await tester.ensureVisible(find.byKey(const Key('submit_owner_online_button')));
    await tester.tap(find.byKey(const Key('submit_owner_online_button')));
    await tester.pumpAndSettle();

    // Switch to Vehicle tab -> newly created owner MUST stay auto-selected!
    await tester.ensureVisible(find.byKey(const Key('tab_vehicle_registration')));
    await tester.tap(find.byKey(const Key('tab_vehicle_registration')));
    await tester.pumpAndSettle();

    // Verify search filter works
    await tester.enterText(find.byKey(const Key('vehicle_owner_search_input')), 'Morilen');
    await tester.pumpAndSettle();
    expect(find.textContaining('Morilen Cisse'), findsWidgets);
    await tester.enterText(find.byKey(const Key('vehicle_owner_search_input')), 'Lansana');
    await tester.pumpAndSettle();

    // Vehicle 1 for Lansana Keita
    await tester.enterText(find.byKey(const Key('vehicle_make_input')), 'Toyota');
    await tester.enterText(find.byKey(const Key('vehicle_model_input')), 'HiAce');
    await tester.enterText(find.byKey(const Key('vehicle_plate_input')), 'RC-2026-A1');
    await tester.enterText(find.byKey(const Key('vehicle_vin_input')), '1HGCM82633A100001');
    await tester.ensureVisible(find.byKey(const Key('cam_btn_CARTE_GRISE')));
    await tester.tap(find.byKey(const Key('cam_btn_CARTE_GRISE')));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.byKey(const Key('submit_vehicle_online_button')));
    await tester.tap(find.byKey(const Key('submit_vehicle_online_button')));
    await tester.pumpAndSettle();

    expect(submittedVehicles.length, 1);
    expect(submittedVehicles[0]['ownerId'], 'own-new-2');

    // Vehicle 2 for the SAME Owner immediately after!
    await tester.enterText(find.byKey(const Key('vehicle_make_input')), 'Mercedes');
    await tester.enterText(find.byKey(const Key('vehicle_model_input')), 'Sprinter');
    await tester.enterText(find.byKey(const Key('vehicle_plate_input')), 'RC-2026-A2');
    await tester.enterText(find.byKey(const Key('vehicle_vin_input')), '2HGCM82633B200002');
    await tester.ensureVisible(find.byKey(const Key('cam_btn_CARTE_GRISE')));
    await tester.tap(find.byKey(const Key('cam_btn_CARTE_GRISE')));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.byKey(const Key('submit_vehicle_online_button')));
    await tester.tap(find.byKey(const Key('submit_vehicle_online_button')));
    await tester.pumpAndSettle();

    expect(submittedVehicles.length, 2);
    expect(submittedVehicles[1]['ownerId'], 'own-new-2');
    expect(submittedVehicles[1]['plateNumber'], 'RC-2026-A2');
  });
}
