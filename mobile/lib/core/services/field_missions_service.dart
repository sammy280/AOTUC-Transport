import 'dart:convert';
import 'package:http/http.dart' as http;
import 'package:uuid/uuid.dart';
import '../auth/auth_service.dart';
import '../database/offline_database.dart';
import 'media_and_gps_service.dart';

class FieldActionResult {
  final bool success;
  final String mode; // 'ONLINE' | 'OFFLINE_QUEUED' | 'REJECTED'
  final String message;
  final Map<String, dynamic>? data;

  const FieldActionResult({
    required this.success,
    required this.mode,
    required this.message,
    this.data,
  });
}

class FieldMissionsService {
  final AuthService authService;
  final http.Client _httpClient;

  FieldMissionsService({
    required this.authService,
    http.Client? httpClient,
  }) : _httpClient = httpClient ?? authService.httpClient;

  Map<String, String> _headers(String? deviceId) => {
        'Content-Type': 'application/json',
        if (authService.accessToken != null)
          'Authorization': 'Bearer ${authService.accessToken}',
        if (deviceId != null) 'X-Device-Id': deviceId,
      };

  static Map<String, dynamic> _normalizeOfflineRow(Map<String, dynamic> row) {
    List<dynamic> agents = [];
    final rawAgents = row['assigned_agents_json']?.toString();
    if (rawAgents != null && rawAgents.isNotEmpty) {
      try {
        final decoded = jsonDecode(rawAgents);
        if (decoded is List) agents = decoded;
      } catch (_) {}
    }
    return {
      'id': row['id'],
      'reference': row['reference'],
      'title': row['title'],
      'communeId': row['commune_id'],
      'locationName': row['location_name'],
      'latitude': row['latitude'],
      'longitude': row['longitude'],
      'assignedUserId': row['assigned_user_id'],
      'startDate': row['start_date'],
      'endDate': row['end_date'],
      'targetPeople': row['target_people'] ?? 0,
      'targetVehicles': row['target_vehicles'] ?? 0,
      'instructions': row['instructions'],
      'status': row['status'] ?? 'ASSIGNED',
      'assignedAgents': agents,
      '_offlineCached': true,
    };
  }

  /// Loads missions assigned to the current agent (Lead or Contributor), caching in SQLite.
  Future<List<Map<String, dynamic>>> loadMyMissions() async {
    final user = authService.currentUser;
    if (user == null) return [];

    final devId = await authService.getOrCreateDeviceId();
    final baseUrl = authService.backendBaseUrl;

    try {
      final res = await _httpClient
          .get(
            Uri.parse('$baseUrl/api/v1/field/assignments'),
            headers: _headers(devId),
          )
          .timeout(const Duration(seconds: 8));

      if (res.statusCode == 503) {
        await authService.handleMaintenanceResponse(res);
      } else if (res.statusCode == 200) {
        final decoded = jsonDecode(res.body) as Map<String, dynamic>;
        final rawList = (decoded['assignments'] ??
                decoded['data']?['assignments'] ??
                decoded['data'] ??
                []) as List<dynamic>;
        final missions = rawList
            .whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e))
            .toList();
        if (missions.isNotEmpty) {
          await OfflineDatabase.instance.saveFieldAssignmentsBatch(missions);
        }
        return missions;
      }
    } catch (_) {}

    final cachedRows = await OfflineDatabase.instance.getFieldAssignmentsForAgent(user.id);
    if (cachedRows.isNotEmpty) {
      return cachedRows.map(_normalizeOfflineRow).toList();
    }
    final allRows = await OfflineDatabase.instance.getAllFieldAssignments();
    return allRows
        .where((r) => user.roles.contains('DIRECTOR') || user.roles.contains('SUPER_ADMIN') || user.roles.contains('CHEF_SERVICE') || user.roles.contains('IT') || r['assigned_user_id'] == user.id)
        .map(_normalizeOfflineRow)
        .toList();
  }

  /// Loads full detail for a mission (online inspections + report + merged offline pending drafts).
  Future<Map<String, dynamic>> loadMissionDetail(
    String assignmentId, {
    Map<String, dynamic>? fallbackSummary,
  }) async {
    final user = authService.currentUser;
    Map<String, dynamic> detail = fallbackSummary != null
        ? Map<String, dynamic>.from(fallbackSummary)
        : <String, dynamic>{'id': assignmentId};

    final devId = await authService.getOrCreateDeviceId();
    try {
      final res = await _httpClient
          .get(
            Uri.parse('${authService.backendBaseUrl}/api/v1/field/assignments/$assignmentId'),
            headers: _headers(devId),
          )
          .timeout(const Duration(seconds: 8));
      if (res.statusCode == 200) {
        final body = jsonDecode(res.body) as Map<String, dynamic>;
        final raw = body['assignment'] ?? body['data']?['assignment'] ?? body['data'];
        if (raw is Map) {
          detail = Map<String, dynamic>.from(raw);
        }
      }
    } catch (_) {}

    final localInspections = <Map<String, dynamic>>[];
    final localObservations = <Map<String, dynamic>>[];
    Map<String, dynamic>? localPendingReport;

    if (user != null) {
      final drafts = await OfflineDatabase.instance.getAllDraftsForAgent(agentUserId: user.id);
      for (final row in drafts) {
        final entityType = (row['entity_type'] ?? '').toString().toUpperCase();
        final syncStatus = (row['sync_status'] ?? 'PENDING').toString();
        if (syncStatus == 'SYNCED') continue;
        try {
          final p = jsonDecode(row['payload_json'] as String) as Map<String, dynamic>;
          final draftMissionId = (p['missionId'] ?? p['assignmentId'])?.toString();
          if (draftMissionId != assignmentId) continue;
          if (entityType == 'FIELD_INSPECTION') {
            localInspections.add({
              ...p,
              'id': row['client_id'],
              'reference': 'HORS-LIGNE',
              'inspectedAt': row['created_at'],
              '_syncStatus': syncStatus,
            });
          } else if (entityType == 'MISSION_REPORT') {
            final act = (p['action'] ?? 'SUBMIT').toString().toUpperCase();
            if (act == 'CONTRIBUTE') {
              localObservations.add({
                'authorName': user.fullName,
                'observation': p['observation'] ?? '',
                'photos': p['photos'] ?? [],
                'timestamp': row['created_at'],
                '_syncStatus': syncStatus,
              });
            } else {
              localPendingReport = {
                ...p,
                'id': row['client_id'],
                'status': act == 'DRAFT' ? 'DRAFT' : 'SUBMITTED (En attente sync)',
                '_syncStatus': syncStatus,
              };
            }
          }
        } catch (_) {}
      }
    }

    final existingInspections =
        List<Map<String, dynamic>>.from((detail['inspections'] as List?) ?? []);
    detail['inspections'] = [...localInspections, ...existingInspections];
    detail['_localObservations'] = localObservations;
    if (localPendingReport != null) {
      detail['_localPendingReport'] = localPendingReport;
    }
    return detail;
  }

  /// Starts an assigned mission on the backend when online.
  Future<FieldActionResult> startMission(String assignmentId) async {
    final user = authService.currentUser;
    if (user == null) {
      return const FieldActionResult(
        success: false,
        mode: 'REJECTED',
        message: 'Session agent requise.',
      );
    }

    try {
      final devId = await authService.getOrCreateDeviceId();
      final res = await _httpClient
          .patch(
            Uri.parse('${authService.backendBaseUrl}/api/v1/field/assignments/$assignmentId/status'),
            headers: _headers(devId),
            body: jsonEncode({'status': 'IN_PROGRESS'}),
          )
          .timeout(const Duration(seconds: 8));
      if (res.statusCode == 503 && await authService.handleMaintenanceResponse(res)) {
        return const FieldActionResult(
          success: false,
          mode: 'REJECTED',
          message: 'Maintenance système en cours : les opérations en ligne sont suspendues.',
        );
      }
      final body = jsonDecode(res.body) as Map<String, dynamic>;
      if (res.statusCode == 200 || res.statusCode == 201) {
        final rawData = body['data'] ?? body['assignment'];
        return FieldActionResult(
          success: true,
          mode: 'ONLINE',
          message: body['message']?.toString() ?? 'Mission démarrée.',
          data: rawData is Map ? Map<String, dynamic>.from(rawData) : null,
        );
      }
      return FieldActionResult(
        success: false,
        mode: 'REJECTED',
        message: body['message']?.toString() ?? 'Impossible de démarrer la mission (${res.statusCode}).',
      );
    } catch (_) {
      return const FieldActionResult(
        success: false,
        mode: 'OFFLINE_QUEUED',
        message: 'Hors connexion : continuez vos contrôles et rapports localement, puis synchronisez au retour du réseau.',
      );
    }
  }

  /// Records a field inspection with camera/gallery photos (online API or encrypted SQLite queue).
  Future<FieldActionResult> submitInspection({
    required String missionId,
    required String targetType,
    String? vehiclePlate,
    String? driverName,
    String? driverPhone,
    String? driverLicenseNumber,
    String? vehicleType,
    required String checkpointDriverLicense,
    required String checkpointVehiclePermit,
    required String checkpointTechnicalVisit,
    required String isAuthorizedRoute,
    required String checkpointFireExtinguisher,
    required String outcome,
    required List<String> infractions,
    String? notes,
    double? latitude,
    double? longitude,
    String? locationName,
    required List<CapturedDocument> photos,
    bool preferOffline = false,
  }) async {
    final user = authService.currentUser;
    if (user == null) {
      return const FieldActionResult(
        success: false,
        mode: 'REJECTED',
        message: 'Authentification requise.',
      );
    }

    final docsPayload = photos
        .map((p) => p.toJson(overrideCategory: 'VIOLATION_EVIDENCE'))
        .toList();

    final payload = <String, dynamic>{
      'missionId': missionId,
      'assignmentId': missionId,
      'targetType': targetType,
      if (vehiclePlate != null && vehiclePlate.trim().isNotEmpty)
        'vehiclePlate': vehiclePlate.trim().toUpperCase(),
      if (driverName != null && driverName.trim().isNotEmpty)
        'driverName': driverName.trim(),
      if (driverPhone != null && driverPhone.trim().isNotEmpty)
        'driverPhone': driverPhone.trim(),
      if (driverLicenseNumber != null && driverLicenseNumber.trim().isNotEmpty)
        'driverLicenseNumber': driverLicenseNumber.trim().toUpperCase(),
      if (vehicleType != null && vehicleType.trim().isNotEmpty)
        'vehicleType': vehicleType.trim(),
      'checkpointDriverLicense': checkpointDriverLicense,
      'checkpointVehiclePermit': checkpointVehiclePermit,
      'checkpointTechnicalVisit': checkpointTechnicalVisit,
      'isAuthorizedRoute': isAuthorizedRoute,
      'checkpointFireExtinguisher': checkpointFireExtinguisher,
      'outcome': outcome,
      'infractions': infractions,
      if (notes != null && notes.trim().isNotEmpty) 'notes': notes.trim(),
      if (latitude != null) 'latitude': latitude,
      if (longitude != null) 'longitude': longitude,
      if (locationName != null && locationName.trim().isNotEmpty)
        'locationName': locationName.trim(),
      'documents': docsPayload,
    };

    if (!preferOffline) {
      try {
        final devId = await authService.getOrCreateDeviceId();
        final res = await _httpClient
            .post(
              Uri.parse('${authService.backendBaseUrl}/api/v1/field/inspections'),
              headers: _headers(devId),
              body: jsonEncode(payload),
            )
            .timeout(const Duration(seconds: 12));

        if (res.statusCode == 503 && await authService.handleMaintenanceResponse(res)) {
          throw StateError('MAINTENANCE_MODE_QUEUE_LOCALLY');
        }
        if (res.statusCode == 401 || res.statusCode == 403) {
          await authService.handleHttpStatusRejection(res);
        }

        final body = jsonDecode(res.body) as Map<String, dynamic>;
        if (res.statusCode == 201 || res.statusCode == 200) {
          return FieldActionResult(
            success: true,
            mode: 'ONLINE',
            message: 'Contrôle enregistré sur le serveur (${photos.length} photo(s)).',
            data: body['inspection'] is Map
                ? Map<String, dynamic>.from(body['inspection'])
                : null,
          );
        }
        return FieldActionResult(
          success: false,
          mode: 'REJECTED',
          message: body['message']?.toString() ?? 'Erreur lors de l enregistrement (${res.statusCode}).',
        );
      } catch (_) {}
    }

    final clientId = const Uuid().v4();
    await OfflineDatabase.instance.insertDraft(
      clientId: clientId,
      agentUserId: user.id,
      agentName: user.fullName,
      entityType: 'FIELD_INSPECTION',
      payloadJson: jsonEncode(payload),
    );

    return FieldActionResult(
      success: true,
      mode: 'OFFLINE_QUEUED',
      message: 'Contrôle sauvegardé localement hors-ligne (${photos.length} photo(s)) et prêt à synchroniser.',
      data: {'clientGeneratedId': clientId},
    );
  }

  /// Adds an observation (+ optional camera/gallery photos) to a mission report.
  Future<FieldActionResult> addReportObservation({
    required String assignmentId,
    String? reportId,
    required String observation,
    required List<CapturedDocument> photos,
    bool preferOffline = false,
  }) async {
    final user = authService.currentUser;
    if (user == null) {
      return const FieldActionResult(
        success: false,
        mode: 'REJECTED',
        message: 'Authentification requise.',
      );
    }

    final photosPayload = photos
        .map((p) => p.toJson(overrideCategory: 'REPORT_OBSERVATION'))
        .toList();

    final offlinePayload = <String, dynamic>{
      'assignmentId': assignmentId,
      'action': 'CONTRIBUTE',
      if (reportId != null) 'reportId': reportId,
      'observation': observation.trim(),
      'photos': photosPayload,
    };

    if (!preferOffline && reportId != null && reportId.isNotEmpty) {
      try {
        final devId = await authService.getOrCreateDeviceId();
        final res = await _httpClient
            .post(
              Uri.parse('${authService.backendBaseUrl}/api/v1/field/reports/$reportId/contribute'),
              headers: _headers(devId),
              body: jsonEncode({
                'observation': observation.trim(),
                'photos': photosPayload,
              }),
            )
            .timeout(const Duration(seconds: 12));
        if (res.statusCode == 503 && await authService.handleMaintenanceResponse(res)) {
          throw StateError('MAINTENANCE_MODE_QUEUE_LOCALLY');
        }
        final body = jsonDecode(res.body) as Map<String, dynamic>;
        if (res.statusCode == 200 || res.statusCode == 201) {
          return FieldActionResult(
            success: true,
            mode: 'ONLINE',
            message: 'Observation et photos enregistrées dans le journal de mission.',
            data: body['data'] is Map ? Map<String, dynamic>.from(body['data']) : null,
          );
        }
        return FieldActionResult(
          success: false,
          mode: 'REJECTED',
          message: body['message']?.toString() ?? 'Erreur serveur (${res.statusCode}).',
        );
      } catch (_) {}
    } else if (!preferOffline && (reportId == null || reportId.isEmpty)) {
      // No report yet on server: create/update a DRAFT report containing this observation
      return submitMissionReport(
        assignmentId: assignmentId,
        action: 'DRAFT',
        summary: 'Observations de terrain enregistrées pendant la mission.',
        observations: observation.trim(),
        evidencePhotos: photos,
        preferOffline: false,
      );
    }

    final clientId = const Uuid().v4();
    await OfflineDatabase.instance.insertDraft(
      clientId: clientId,
      agentUserId: user.id,
      agentName: user.fullName,
      entityType: 'MISSION_REPORT',
      payloadJson: jsonEncode(offlinePayload),
    );

    return FieldActionResult(
      success: true,
      mode: 'OFFLINE_QUEUED',
      message: 'Observation sauvegardée localement hors-ligne (${photos.length} photo(s)).',
      data: {'clientGeneratedId': clientId},
    );
  }

  /// Creates/updates a DRAFT or SUBMITS the official Mission Report with optional photos.
  Future<FieldActionResult> submitMissionReport({
    required String assignmentId,
    required String action, // 'DRAFT' | 'SUBMIT'
    required String summary,
    String? objectivesAssessed,
    String? observations,
    String? recommendations,
    String? conclusions,
    required List<CapturedDocument> evidencePhotos,
    bool preferOffline = false,
  }) async {
    final user = authService.currentUser;
    if (user == null) {
      return const FieldActionResult(
        success: false,
        mode: 'REJECTED',
        message: 'Authentification requise.',
      );
    }

    final photosPayload = evidencePhotos
        .map((p) => p.toJson(overrideCategory: 'REPORT_EVIDENCE'))
        .toList();

    final payload = <String, dynamic>{
      'assignmentId': assignmentId,
      'action': action.toUpperCase(),
      'summary': summary.trim(),
      if (objectivesAssessed != null && objectivesAssessed.trim().isNotEmpty)
        'objectivesAssessed': objectivesAssessed.trim(),
      if (observations != null && observations.trim().isNotEmpty)
        'observations': observations.trim(),
      if (recommendations != null && recommendations.trim().isNotEmpty)
        'recommendations': recommendations.trim(),
      if (conclusions != null && conclusions.trim().isNotEmpty)
        'conclusions': conclusions.trim(),
      'evidencePhotos': photosPayload,
    };

    if (!preferOffline) {
      final path = action.toUpperCase() == 'DRAFT'
          ? '/api/v1/field/reports/draft'
          : '/api/v1/field/reports';
      try {
        final devId = await authService.getOrCreateDeviceId();
        final res = await _httpClient
            .post(
              Uri.parse('${authService.backendBaseUrl}$path'),
              headers: _headers(devId),
              body: jsonEncode(payload),
            )
            .timeout(const Duration(seconds: 15));

        if (res.statusCode == 503 && await authService.handleMaintenanceResponse(res)) {
          throw StateError('MAINTENANCE_MODE_QUEUE_LOCALLY');
        }
        if (res.statusCode == 401 || res.statusCode == 403) {
          await authService.handleHttpStatusRejection(res);
        }

        final body = jsonDecode(res.body) as Map<String, dynamic>;
        if (res.statusCode == 200 || res.statusCode == 201) {
          return FieldActionResult(
            success: true,
            mode: 'ONLINE',
            message: action.toUpperCase() == 'DRAFT'
                ? 'Brouillon du rapport sauvegardé.'
                : 'Rapport de mission soumis avec succès (${evidencePhotos.length} photo(s)).',
            data: body['data'] is Map ? Map<String, dynamic>.from(body['data']) : null,
          );
        }
        return FieldActionResult(
          success: false,
          mode: 'REJECTED',
          message: body['message']?.toString() ?? 'Erreur lors de la soumission (${res.statusCode}).',
        );
      } catch (_) {}
    }

    final clientId = const Uuid().v4();
    await OfflineDatabase.instance.insertDraft(
      clientId: clientId,
      agentUserId: user.id,
      agentName: user.fullName,
      entityType: 'MISSION_REPORT',
      payloadJson: jsonEncode(payload),
    );

    return FieldActionResult(
      success: true,
      mode: 'OFFLINE_QUEUED',
      message: action.toUpperCase() == 'DRAFT'
          ? 'Brouillon de rapport sauvegardé hors-ligne.'
          : 'Rapport sauvegardé hors-ligne pour soumission automatique dès reconnexion.',
      data: {'clientGeneratedId': clientId},
    );
  }
}
