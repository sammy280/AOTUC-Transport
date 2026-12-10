import 'dart:convert';
import 'package:http/http.dart' as http;
import 'package:uuid/uuid.dart';
import '../auth/auth_service.dart';
import '../database/offline_database.dart';

class ReferenceCatalog {
  final List<Map<String, dynamic>> owners;
  final List<Map<String, dynamic>> drivers;
  final List<Map<String, dynamic>> lines;
  final List<Map<String, dynamic>> unions;

  const ReferenceCatalog({
    this.owners = const [],
    this.drivers = const [],
    this.lines = const [],
    this.unions = const [],
  });
}

class RegistrationSubmissionResult {
  final bool success;
  final String mode; // 'ONLINE' | 'OFFLINE_QUEUED' | 'REJECTED'
  final String? recordId;
  final String? clientGeneratedId;
  final String message;

  const RegistrationSubmissionResult({
    required this.success,
    required this.mode,
    this.recordId,
    this.clientGeneratedId,
    required this.message,
  });
}

class RegistrationApiService {
  final AuthService authService;
  final http.Client _httpClient;

  RegistrationApiService({
    required this.authService,
    http.Client? httpClient,
  }) : _httpClient = httpClient ?? authService.httpClient;

  Map<String, String> _buildHeaders(String? deviceId) {
    return {
      'Content-Type': 'application/json',
      if (authService.accessToken != null)
        'Authorization': 'Bearer ${authService.accessToken}',
      if (deviceId != null) 'X-Device-Id': deviceId,
    };
  }

  /// Builds a ReferenceCatalog solely from SQLite offline cache and local drafts (<20ms, zero network wait).
  Future<ReferenceCatalog> loadLocalReferenceCatalog() async {
    final user = authService.currentUser;
    if (user == null) return const ReferenceCatalog();

    final owners = <Map<String, dynamic>>[];
    final drivers = <Map<String, dynamic>>[];
    final lines = <Map<String, dynamic>>[];
    final unions = <Map<String, dynamic>>[];

    final seenOwnerIds = <String>{};
    final seenDriverIds = <String>{};
    final seenUnionIds = <String>{};

    // 1. Local agent drafts (both PENDING/FAILED and SYNCED offline-created records)
    final localDrafts = await OfflineDatabase.instance.getLocallyStoredReferenceDrafts(
      agentUserId: user.id,
    );

    for (final row in localDrafts) {
      final entityType = (row['entity_type'] as String).toUpperCase();
      final clientId = row['client_id'] as String;
      final serverId = row['server_record_id']?.toString();
      final isSynced = OfflineDatabase.normalizeStatus(row['sync_status']?.toString()) == 'SYNCED';
      final payload = jsonDecode(row['payload_json'] as String) as Map<String, dynamic>;

      if (entityType == 'OWNER') {
        if (serverId != null && serverId.isNotEmpty) seenOwnerIds.add(serverId);
        final fullName = payload['ownerType'] == 'ENTREPRISE' &&
                (payload['businessName']?.toString().isNotEmpty ?? false)
            ? '${payload['businessName']} (${payload['firstName']} ${payload['lastName']})'
            : '${payload['firstName']} ${payload['lastName']}';
        final suffix = isSynced ? '(Synchronisé)' : '(Enregistré hors-ligne)';
        owners.add({
          'id': isSynced ? serverId : null,
          'clientGeneratedId': clientId,
          'label': '$fullName • NIN: ${payload['nin'] ?? "N/A"} $suffix',
          'nin': payload['nin'],
          'phoneNumber': payload['phoneNumber'],
          'isOfflineDraft': !isSynced,
        });
      } else if (entityType == 'DRIVER') {
        if (serverId != null && serverId.isNotEmpty) seenDriverIds.add(serverId);
        final suffix = isSynced ? '(Synchronisé)' : '(Enregistré hors-ligne)';
        drivers.add({
          'id': isSynced ? serverId : null,
          'clientGeneratedId': clientId,
          'label':
              '${payload['firstName']} ${payload['lastName']} • Permis: ${payload['drivingLicenseNumber'] ?? "N/A"} $suffix',
          'nin': payload['nin'],
          'drivingLicenseNumber': payload['drivingLicenseNumber'],
          'isOfflineDraft': !isSynced,
        });
      } else if (entityType == 'UNION' || entityType == 'TRANSPORT_UNION') {
        final effectiveId = (isSynced && serverId != null && serverId.isNotEmpty) ? serverId : clientId;
        seenUnionIds.add(effectiveId);
        final suffix = isSynced ? '' : ' (Enregistré hors-ligne)';
        unions.add({
          'id': isSynced ? serverId : null,
          'clientGeneratedId': clientId,
          'code': payload['code'],
          'name': payload['name'],
          'label': '${payload['code']} — ${payload['name']}$suffix',
          'registrationNumber': payload['registrationNumber'],
          'status': payload['status'] ?? 'ACTIF',
          'communeId': payload['communeId'],
          'isOfflineDraft': !isSynced,
        });
      }
    }

    // 2. Append SQLite cached server entities
    try {
      final cachedOwners = await OfflineDatabase.instance.getCachedOwners();
      for (final o in cachedOwners) {
        final id = o['id']?.toString();
        if (id != null && !seenOwnerIds.contains(id)) {
          seenOwnerIds.add(id);
          owners.add({
            'id': id,
            'clientGeneratedId': null,
            'label': o['label'],
            'nin': o['nin'],
            'phoneNumber': o['phone_number'],
            'isOfflineDraft': false,
          });
        }
      }
    } catch (_) {}

    try {
      final cachedDrivers = await OfflineDatabase.instance.getCachedDrivers();
      for (final d in cachedDrivers) {
        final id = d['id']?.toString();
        if (id != null && !seenDriverIds.contains(id)) {
          seenDriverIds.add(id);
          drivers.add({
            'id': id,
            'clientGeneratedId': null,
            'label': d['label'],
            'nin': d['nin'],
            'drivingLicenseNumber': d['driving_license_number'],
            'isOfflineDraft': false,
          });
        }
      }
    } catch (_) {}

    try {
      final cachedLines = await OfflineDatabase.instance.getCachedLines();
      for (final l in cachedLines) {
        lines.add({
          'id': l['id'],
          'code': l['code'],
          'name': l['name'],
        });
      }
    } catch (_) {}

    try {
      final cachedUnions = await OfflineDatabase.instance.getCachedUnions();
      for (final u in cachedUnions) {
        final id = u['id']?.toString();
        if (id != null && !seenUnionIds.contains(id)) {
          seenUnionIds.add(id);
          unions.add({
            'id': id,
            'code': u['code'],
            'name': u['name'],
            'registrationNumber': u['registration_number'],
            'status': u['status'],
            'communeId': u['commune_id'],
            'isOfflineDraft': false,
          });
        }
      }
    } catch (_) {}

    return ReferenceCatalog(
      owners: owners,
      drivers: drivers,
      lines: lines,
      unions: unions,
    );
  }

  /// Loads Owners, Drivers, Transport Lines, and Unions from local drafts & SQLite cache,
  /// optionally refreshing from the backend API in parallel (with short timeouts).
  Future<ReferenceCatalog> loadReferenceCatalog({bool includeNetwork = true}) async {
    final user = authService.currentUser;
    if (user == null) return const ReferenceCatalog();

    final local = await loadLocalReferenceCatalog();
    if (!includeNetwork) return local;

    final devId = await authService.getOrCreateDeviceId();
    final headers = _buildHeaders(devId);
    final baseUrl = authService.backendBaseUrl;

    final serverOwners = <Map<String, dynamic>>[];
    final serverDrivers = <Map<String, dynamic>>[];
    final serverLines = <Map<String, dynamic>>[];
    final serverUnions = <Map<String, dynamic>>[];

    await Future.wait([
      () async {
        try {
          final ownersRes = await _httpClient
              .get(Uri.parse('$baseUrl/api/v1/registration/owners?limit=200'), headers: headers)
              .timeout(const Duration(seconds: 6));
          if (ownersRes.statusCode == 200) {
            final body = jsonDecode(ownersRes.body) as Map<String, dynamic>;
            final items = (body['data']?['items'] as List<dynamic>?) ?? [];
            for (final item in items) {
              final person = item['person'] as Map<String, dynamic>? ?? {};
              final display = item['ownerType'] == 'ENTREPRISE' &&
                      (item['businessName']?.toString().isNotEmpty ?? false)
                  ? '${item['businessName']} (${person['firstName']} ${person['lastName']})'
                  : '${person['firstName']} ${person['lastName']}';
              serverOwners.add({
                'id': item['id'],
                'clientGeneratedId': null,
                'label':
                    '$display • NIM: ${person['nin'] ?? "Sans NIM"} • Tél: ${person['phoneNumber'] ?? ""}',
                'nin': person['nin'],
                'phoneNumber': person['phoneNumber'],
                'isOfflineDraft': false,
              });
            }
          }
        } catch (_) {}
      }(),
      () async {
        try {
          final driversRes = await _httpClient
              .get(Uri.parse('$baseUrl/api/v1/registration/drivers?limit=200'), headers: headers)
              .timeout(const Duration(seconds: 6));
          if (driversRes.statusCode == 200) {
            final body = jsonDecode(driversRes.body) as Map<String, dynamic>;
            final items = (body['data']?['items'] as List<dynamic>?) ?? [];
            for (final item in items) {
              final person = item['person'] as Map<String, dynamic>? ?? {};
              serverDrivers.add({
                'id': item['id'],
                'clientGeneratedId': null,
                'label':
                    '${person['firstName']} ${person['lastName']} • Permis: ${item['drivingLicenseNumber'] ?? "Sans N°"}',
                'nin': person['nin'],
                'drivingLicenseNumber': item['drivingLicenseNumber'],
                'isOfflineDraft': false,
              });
            }
          }
        } catch (_) {}
      }(),
      () async {
        try {
          final syncRes = await _httpClient
              .get(Uri.parse('$baseUrl/api/v1/sync/pull'), headers: headers)
              .timeout(const Duration(seconds: 6));
          if (syncRes.statusCode == 200) {
            final data = (jsonDecode(syncRes.body) as Map<String, dynamic>)['data'] ?? {};
            for (final l in (data['lines'] as List<dynamic>? ?? [])) {
              serverLines.add(Map<String, dynamic>.from(l as Map));
            }
            for (final u in (data['unions'] as List<dynamic>? ?? [])) {
              serverUnions.add(Map<String, dynamic>.from(u as Map));
            }
            if (serverOwners.isEmpty) {
              for (final o in (data['owners'] as List<dynamic>? ?? [])) {
                serverOwners.add(Map<String, dynamic>.from(o as Map));
              }
            }
            if (serverDrivers.isEmpty) {
              for (final d in (data['drivers'] as List<dynamic>? ?? [])) {
                serverDrivers.add(Map<String, dynamic>.from(d as Map));
              }
            }
          }
        } catch (_) {}
      }(),
    ]);

    if (serverOwners.isNotEmpty ||
        serverDrivers.isNotEmpty ||
        serverLines.isNotEmpty ||
        serverUnions.isNotEmpty) {
      await OfflineDatabase.instance.saveReferenceCatalogCache(
        owners: serverOwners.isNotEmpty ? serverOwners : null,
        drivers: serverDrivers.isNotEmpty ? serverDrivers : null,
        lines: serverLines.isNotEmpty ? serverLines : null,
        unions: serverUnions.isNotEmpty ? serverUnions : null,
      );
      return await loadLocalReferenceCatalog();
    }

    return local;
  }

  /// Searches existing drivers, owners, and vehicles (online + local offline drafts)
  /// so the agent can verify whether a person or vehicle is already registered.
  Future<List<Map<String, dynamic>>> searchExistingRecords(String rawQuery) async {
    final q = rawQuery.trim().toLowerCase();
    if (q.isEmpty) return [];

    final user = authService.currentUser;
    if (user == null) return [];

    final matches = <Map<String, dynamic>>[];

    // 1. Search local offline drafts
    final localDrafts = await OfflineDatabase.instance.getPendingSyncDrafts(
      agentUserId: user.id,
    );
    for (final row in localDrafts) {
      final entityType = row['entity_type'] as String;
      final payload = jsonDecode(row['payload_json'] as String) as Map<String, dynamic>;
      final serialized = jsonEncode(payload).toLowerCase();

      if (serialized.contains(q)) {
        if (entityType == 'DRIVER') {
          final docs = payload['documents'] as List<dynamic>? ?? [];
          String? photoBase64;
          for (final doc in docs) {
            if (doc is Map && doc['category'] == 'PHOTO_PORTRAIT') {
              photoBase64 = doc['base64Data']?.toString();
              break;
            }
          }
          final emergPhone = payload['emergencyContactPhone']?.toString();
          final emergName = payload['emergencyContactName']?.toString();
          final emergRel = payload['emergencyContactRelation']?.toString();
          final emergText = (emergPhone != null && emergPhone.isNotEmpty)
              ? ' • Urgence: $emergPhone${(emergName != null && emergName.isNotEmpty) ? ' ($emergName)' : ''}'
              : '';
          matches.add({
            'type': 'CHAUFFEUR (Hors-ligne)',
            'title': '${payload['firstName']} ${payload['lastName']}',
            'subtitle':
                'NIM: ${payload['nin'] ?? 'Non renseigné'} • Permis: ${payload['drivingLicenseNumber'] ?? 'Non renseigné'} • Tél: ${payload['phoneNumber']}$emergText',
            'emergencyContactPhone': emergPhone,
            'emergencyContactName': emergName,
            'emergencyContactRelation': emergRel,
            'photoBase64': photoBase64,
          });
        } else if (entityType == 'OWNER') {
          matches.add({
            'type': 'PROPRIÉTAIRE (Hors-ligne)',
            'title': payload['businessName']?.toString().isNotEmpty == true
                ? '${payload['businessName']} (${payload['firstName']} ${payload['lastName']})'
                : '${payload['firstName']} ${payload['lastName']}',
            'subtitle': 'NIM: ${payload['nin'] ?? 'Non renseigné'} • Tél: ${payload['phoneNumber']}',
          });
        } else if (entityType == 'VEHICLE') {
          matches.add({
            'type': 'VÉHICULE (Hors-ligne)',
            'title': '${payload['plateNumber']} — ${payload['make']} ${payload['model']}',
            'subtitle':
                'Carte Grise: ${payload['registrationCardNumber'] ?? 'Non renseignée'} • VIN: ${payload['chassisVin']}',
          });
        } else if (entityType == 'UNION' || entityType == 'TRANSPORT_UNION') {
          matches.add({
            'type': 'SYNDICAT (Hors-ligne)',
            'title': '${payload['code']} — ${payload['name']}',
            'subtitle':
                'Agrément: ${payload['registrationNumber'] ?? "En attente"} • Représentant: ${payload['presidentName'] ?? "N/A"}${payload['fonction'] != null ? " (${payload['fonction']})" : ""}',
          });
        }
      }
    }

    // 2. Search live backend endpoints if reachable
    final devId = await authService.getOrCreateDeviceId();
    final headers = _buildHeaders(devId);
    final baseUrl = authService.backendBaseUrl;
    final encoded = Uri.encodeQueryComponent(rawQuery.trim());

    try {
      final drvRes = await _httpClient
          .get(Uri.parse('$baseUrl/api/v1/registration/drivers?search=$encoded'), headers: headers)
          .timeout(const Duration(seconds: 5));
      if (drvRes.statusCode == 200) {
        final items =
            ((jsonDecode(drvRes.body) as Map<String, dynamic>)['data']?['items'] as List?) ?? [];
        for (final d in items) {
          final p = d['person'] as Map<String, dynamic>? ?? {};
          final emergPhone = d['emergencyContactPhone']?.toString();
          final emergName = d['emergencyContactName']?.toString();
          final emergRel = d['emergencyContactRelation']?.toString();
          final emergText = (emergPhone != null && emergPhone.isNotEmpty)
              ? ' • Urgence: $emergPhone${(emergName != null && emergName.isNotEmpty) ? ' ($emergName)' : ''}'
              : '';
          matches.add({
            'type': 'CHAUFFEUR (Serveur)',
            'title': '${p['firstName']} ${p['lastName']}',
            'subtitle':
                'NIM: ${p['nin'] ?? 'Non renseigné'} • Permis: ${d['drivingLicenseNumber'] ?? 'Non renseigné'} • Tél: ${p['phoneNumber']}$emergText',
            'emergencyContactPhone': emergPhone,
            'emergencyContactName': emergName,
            'emergencyContactRelation': emergRel,
          });
        }
      }
    } catch (_) {}

    try {
      final ownRes = await _httpClient
          .get(Uri.parse('$baseUrl/api/v1/registration/owners?search=$encoded'), headers: headers)
          .timeout(const Duration(seconds: 5));
      if (ownRes.statusCode == 200) {
        final items =
            ((jsonDecode(ownRes.body) as Map<String, dynamic>)['data']?['items'] as List?) ?? [];
        for (final o in items) {
          final p = o['person'] as Map<String, dynamic>? ?? {};
          matches.add({
            'type': 'PROPRIÉTAIRE (Serveur)',
            'title': o['businessName']?.toString().isNotEmpty == true
                ? '${o['businessName']} (${p['firstName']} ${p['lastName']})'
                : '${p['firstName']} ${p['lastName']}',
            'subtitle': 'NIM: ${p['nin'] ?? 'Non renseigné'} • Tél: ${p['phoneNumber']}',
          });
        }
      }
    } catch (_) {}

    try {
      final vehRes = await _httpClient
          .get(Uri.parse('$baseUrl/api/v1/registration/vehicles?search=$encoded'), headers: headers)
          .timeout(const Duration(seconds: 5));
      if (vehRes.statusCode == 200) {
        final items =
            ((jsonDecode(vehRes.body) as Map<String, dynamic>)['data']?['items'] as List?) ?? [];
        for (final v in items) {
          matches.add({
            'type': 'VÉHICULE (Serveur)',
            'title': '${v['plateNumber']} — ${v['make']} ${v['model']}',
            'subtitle':
                'Carte Grise: ${v['registrationCardNumber'] ?? 'Non renseignée'} • VIN: ${v['chassisVin']}',
          });
        }
      }
    } catch (_) {}

    try {
      final unionRes = await _httpClient
          .get(Uri.parse('$baseUrl/api/v1/unions?search=$encoded'), headers: headers)
          .timeout(const Duration(seconds: 5));
      if (unionRes.statusCode == 200) {
        final items =
            ((jsonDecode(unionRes.body) as Map<String, dynamic>)['data']?['items'] as List?) ?? [];
        for (final u in items) {
          matches.add({
            'type': 'SYNDICAT (Serveur)',
            'title': '${u['code']} — ${u['name']}',
            'subtitle':
                'Agrément: ${u['registrationNumber'] ?? "N/A"} • Représentant: ${u['presidentName'] ?? "N/A"}${u['fonction'] != null ? " (${u['fonction']})" : ""}',
          });
        }
      }
    } catch (_) {}

    return matches;
  }

  /// Checks local offline drafts for duplicates before saving or submitting.
  static String? _normalizePhoneKey(dynamic raw) {
    if (raw == null) return null;
    var cleaned = raw.toString().replaceAll(RegExp(r'[\s\-\.\(\)]'), '').trim();
    if (cleaned.isEmpty || cleaned == '+224') return null;
    if (cleaned.startsWith('00224')) {
      cleaned = '+224${cleaned.substring(5)}';
    } else if (!cleaned.startsWith('+224') && cleaned.startsWith('224') && cleaned.length == 12) {
      cleaned = '+$cleaned';
    } else if (!cleaned.startsWith('+')) {
      cleaned = '+224$cleaned';
    }
    return cleaned;
  }

  static String? _normalizeIdentifierKey(dynamic raw) {
    if (raw == null) return null;
    final cleaned = raw.toString().replaceAll(RegExp(r'[\s\-]+'), '').trim().toUpperCase();
    return cleaned.isEmpty ? null : cleaned;
  }

  Future<String?> checkLocalDuplicate({
    required String entityType,
    required Map<String, dynamic> payload,
  }) async {
    final user = authService.currentUser;
    if (user == null) return null;

    final drafts = await OfflineDatabase.instance.getPendingSyncDrafts(
      agentUserId: user.id,
    );

    final nin = payload['nin']?.toString().trim().toUpperCase();
    final phone = _normalizePhoneKey(payload['phoneNumber']);
    final license = payload['drivingLicenseNumber']?.toString().trim().toUpperCase();
    final plate = _normalizeIdentifierKey(payload['plateNumber']);
    final card = _normalizeIdentifierKey(payload['registrationCardNumber']);
    final vin = payload['chassisVin']?.toString().replaceAll(RegExp(r'\s+'), '').trim().toUpperCase();

    for (final row in drafts) {
      final rowType = row['entity_type'] as String;
      final existing = jsonDecode(row['payload_json'] as String) as Map<String, dynamic>;

      if (entityType == 'DRIVER' && rowType == 'DRIVER') {
        if (nin != null && nin.isNotEmpty && existing['nin'] == nin) {
          return 'Doublon détecté : un chauffeur avec le NIN "$nin" est déjà dans votre file hors-ligne.';
        }
        if (license != null &&
            license.isNotEmpty &&
            existing['drivingLicenseNumber'] == license) {
          return 'Doublon détecté : le permis "$license" est déjà enregistré dans votre file hors-ligne.';
        }
        final existingPhone = _normalizePhoneKey(existing['phoneNumber']);
        if (phone != null && existingPhone == phone) {
          return 'Doublon détecté : un chauffeur avec le numéro "$phone" existe déjà dans votre file.';
        }
      }

      if (entityType == 'OWNER' && rowType == 'OWNER') {
        if (nin != null && nin.isNotEmpty && existing['nin'] == nin) {
          return 'Doublon détecté : un propriétaire avec le NIN "$nin" est déjà dans votre file hors-ligne.';
        }
        final existingPhone = _normalizePhoneKey(existing['phoneNumber']);
        if (phone != null && existingPhone == phone) {
          return 'Doublon détecté : un propriétaire avec le numéro "$phone" est déjà dans votre file hors-ligne.';
        }
      }

      if (entityType == 'VEHICLE' && rowType == 'VEHICLE') {
        final existingPlate = _normalizeIdentifierKey(existing['plateNumber']);
        final existingCard = _normalizeIdentifierKey(existing['registrationCardNumber']);
        final existingVin = existing['chassisVin']?.toString().replaceAll(RegExp(r'\s+'), '').trim().toUpperCase();
        if (plate != null && existingPlate == plate) {
          return 'Doublon détecté : le véhicule immatriculé "${payload['plateNumber']}" est déjà dans votre file hors-ligne.';
        }
        if (card != null && existingCard == card) {
          return 'Doublon détecté : la carte grise "${payload['registrationCardNumber']}" est déjà enregistrée dans votre file.';
        }
        if (vin != null && vin.isNotEmpty && existingVin == vin) {
          return 'Doublon détecté : le châssis VIN "$vin" est déjà enregistré dans votre file.';
        }
      }

      if ((entityType == 'UNION' || entityType == 'TRANSPORT_UNION') &&
          (rowType == 'UNION' || rowType == 'TRANSPORT_UNION')) {
        final code = payload['code']?.toString().trim().toUpperCase();
        final name = payload['name']?.toString().trim().toUpperCase();
        final existingCode = existing['code']?.toString().trim().toUpperCase();
        final existingName = existing['name']?.toString().trim().toUpperCase();
        if (code != null && code.isNotEmpty && existingCode == code) {
          return 'Doublon détecté : un syndicat avec le sigle "$code" est déjà dans votre file hors-ligne.';
        }
        if (name != null && name.isNotEmpty && existingName == name) {
          return 'Doublon détecté : un syndicat nommé "$name" est déjà dans votre file hors-ligne.';
        }
      }
    }

    return null;
  }

  /// Submits a registration (DRIVER, OWNER, VEHICLE, or UNION).
  /// - Generates a persistent [clientGeneratedId] up-front and passes `Idempotency-Key`
  ///   so any dropped response after server commit NEVER causes duplicate records on sync retry.
  /// - If [preferOffline] or [knownOffline] is true (or parent entities are still offline drafts),
  ///   stores immediately in encrypted AES-256 SQLite queue (< 100ms) without waiting on HTTP.
  Future<RegistrationSubmissionResult> submitRegistration({
    required String entityType,
    required Map<String, dynamic> payload,
    bool preferOffline = false,
    bool knownOffline = false,
  }) async {
    final user = authService.currentUser;
    if (user == null || !user.canRegisterFieldRecords) {
      return const RegistrationSubmissionResult(
        success: false,
        mode: 'REJECTED',
        message: 'Accès refusé : votre rôle ne vous autorise pas à enregistrer des dossiers.',
      );
    }

    final payloadToSubmit = Map<String, dynamic>.from(payload);
    final clientGeneratedId =
        (payloadToSubmit['clientGeneratedId']?.toString().trim().isNotEmpty ?? false)
            ? payloadToSubmit['clientGeneratedId'].toString().trim()
            : const Uuid().v4();
    payloadToSubmit['clientGeneratedId'] = clientGeneratedId;

    // 0. If DRIVER has emergencyContactPhone, ensure it is distinct from primary phoneNumber
    if (entityType == 'DRIVER') {
      final primaryPhone =
          payloadToSubmit['phoneNumber']?.toString().replaceAll(RegExp(r'[\s\-\.\(\)]'), '') ?? '';
      final emergencyPhone = payloadToSubmit['emergencyContactPhone']
              ?.toString()
              .replaceAll(RegExp(r'[\s\-\.\(\)]'), '') ??
          '';
      if (emergencyPhone.isNotEmpty && primaryPhone.isNotEmpty && emergencyPhone == primaryPhone) {
        return const RegistrationSubmissionResult(
          success: false,
          mode: 'REJECTED',
          message:
              "Le numéro d'urgence doit être différent du numéro de téléphone principal du chauffeur.",
        );
      }
    }

    // 1. Check local duplicates first
    final localDupError = await checkLocalDuplicate(
      entityType: entityType,
      payload: payloadToSubmit,
    );
    if (localDupError != null) {
      return RegistrationSubmissionResult(
        success: false,
        mode: 'REJECTED',
        message: localDupError,
      );
    }

    // Entities referencing offline-queued parents (Owner, Driver, or Union) must queue together
    final hasOfflineVehicleParent = entityType == 'VEHICLE' &&
        (((payloadToSubmit['ownerId'] == null || payloadToSubmit['ownerId'].toString().isEmpty) &&
                payloadToSubmit['ownerClientGeneratedId'] != null) ||
            ((payloadToSubmit['driverId'] == null ||
                    payloadToSubmit['driverId'].toString().isEmpty) &&
                payloadToSubmit['driverClientGeneratedId'] != null));
    final hasOfflineUnionParent = (entityType == 'DRIVER' || entityType == 'OWNER') &&
        (payloadToSubmit['unionId'] == null || payloadToSubmit['unionId'].toString().isEmpty) &&
        payloadToSubmit['unionClientGeneratedId'] != null;
    final requiresBatchSync = hasOfflineVehicleParent || hasOfflineUnionParent;

    if (!preferOffline && !knownOffline && !requiresBatchSync) {
      final endpointPath = entityType == 'DRIVER'
          ? '/api/v1/registration/drivers'
          : entityType == 'OWNER'
              ? '/api/v1/registration/owners'
              : (entityType == 'UNION' || entityType == 'TRANSPORT_UNION')
                  ? '/api/v1/unions'
                  : '/api/v1/registration/vehicles';

      try {
        final devId = await authService.getOrCreateDeviceId();
        final reqHeaders = {
          ..._buildHeaders(devId),
          'Idempotency-Key': clientGeneratedId,
        };
        final response = await _httpClient
            .post(
              Uri.parse('${authService.backendBaseUrl}$endpointPath'),
              headers: reqHeaders,
              body: jsonEncode(payloadToSubmit),
            )
            .timeout(const Duration(seconds: 25));

        if (response.statusCode == 503) {
          final isMaint = await authService.handleMaintenanceResponse(response);
          if (isMaint) {
            throw StateError('MAINTENANCE_MODE_QUEUE_LOCALLY');
          }
        }

        if (response.statusCode == 401 || response.statusCode == 403) {
          await authService.handleHttpStatusRejection(response);
        }

        final body = jsonDecode(response.body) as Map<String, dynamic>;

        if ((response.statusCode == 201 || response.statusCode == 200) &&
            body['success'] == true) {
          final data = body['data'] as Map<String, dynamic>? ?? {};
          final createdId = data['id']?.toString();
          if (entityType == 'OWNER' && createdId != null && createdId.isNotEmpty) {
            try {
              final person = data['person'] as Map<String, dynamic>? ?? {};
              final fName = person['firstName'] ?? payloadToSubmit['firstName'] ?? '';
              final lName = person['lastName'] ?? payloadToSubmit['lastName'] ?? '';
              final bName = data['businessName'] ?? payloadToSubmit['businessName'];
              final display = (data['ownerType'] ?? payloadToSubmit['ownerType']) == 'ENTREPRISE' &&
                      (bName?.toString().isNotEmpty ?? false)
                  ? '$bName ($fName $lName)'.trim()
                  : '$fName $lName'.trim();
              final ownerNin = person['nin'] ?? payloadToSubmit['nin'];
              final ownerPhone = person['phoneNumber'] ?? payloadToSubmit['phoneNumber'];
              await OfflineDatabase.instance.saveReferenceCatalogCache(owners: [
                {
                  'id': createdId,
                  'label': '$display • NIM: ${ownerNin ?? "Sans NIM"} • Tél: ${ownerPhone ?? ""}',
                  'nin': ownerNin,
                  'phoneNumber': ownerPhone,
                }
              ]);
            } catch (_) {}
          }
          return RegistrationSubmissionResult(
            success: true,
            mode: 'ONLINE',
            recordId: createdId,
            clientGeneratedId: clientGeneratedId,
            message: body['message']?.toString() ?? 'Synchronisé avec succès sur le serveur AOTUC.',
          );
        }

        // Server explicitly rejected due to duplicate (409) or validation error (400/403)
        final rawErrors = body['errors'];
        String? detailedErrors;
        if (rawErrors is List && rawErrors.isNotEmpty) {
          final msgs = rawErrors
              .map((item) => item is Map ? item['message']?.toString() : item?.toString())
              .where((m) => m != null && m.trim().isNotEmpty)
              .cast<String>()
              .toList();
          if (msgs.isNotEmpty) {
            detailedErrors = msgs.join(' • ');
          }
        }
        final errorMsg = detailedErrors ??
            body['message']?.toString() ??
            'Enregistrement refusé par le serveur (code ${response.statusCode}).';
        return RegistrationSubmissionResult(
          success: false,
          mode: 'REJECTED',
          message: errorMsg,
        );
      } catch (_) {
        // Network unreachable / dropped mid-flight -> fall through cleanly with same clientGeneratedId
      }
    }

    // 2. Store encrypted in SQLite for guaranteed offline persistence & idempotent sync
    await OfflineDatabase.instance.insertDraft(
      clientId: clientGeneratedId,
      agentUserId: user.id,
      agentName: user.fullName,
      entityType: entityType,
      payloadJson: jsonEncode(payloadToSubmit),
    );

    return RegistrationSubmissionResult(
      success: true,
      mode: 'OFFLINE_QUEUED',
      recordId: clientGeneratedId,
      clientGeneratedId: clientGeneratedId,
      message:
          'Enregistré localement sur l appareil (chiffré AES-256) — En attente de synchronisation.',
    );
  }
}
