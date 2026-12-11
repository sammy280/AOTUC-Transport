import 'dart:async';
import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import '../auth/auth_service.dart';
import '../database/offline_database.dart';
import '../services/media_and_gps_service.dart';

class SyncBatchSummary {
  final int totalItems;
  final int accepted;
  final int duplicates;
  final int conflicts;
  final int failed;
  final bool wasSkippedDuplicateCall;
  final bool networkFailed;
  final bool maintenanceBlocked;
  final String message;
  final DateTime timestamp;

  const SyncBatchSummary({
    required this.totalItems,
    required this.accepted,
    required this.duplicates,
    required this.conflicts,
    required this.failed,
    this.wasSkippedDuplicateCall = false,
    this.networkFailed = false,
    this.maintenanceBlocked = false,
    required this.message,
    required this.timestamp,
  });
}

class SyncManager extends ChangeNotifier {
  final String backendBaseUrl;
  final String authToken;
  final String agentUserId;
  final String? deviceId;
  final http.Client _httpClient;
  final AuthService? authService;

  // Mutex / In-flight lock to prevent simultaneous duplicate synchronization
  static final Map<String, Future<SyncBatchSummary>> _activeSyncByAgent = {};
  static final Map<String, SyncManager> _sharedByAgent = {};

  static SyncManager sharedFor(AuthService authService) {
    final user = authService.currentUser;
    final agentId = user?.id ?? '_anon';
    final token = authService.accessToken ?? '';
    final existing = _sharedByAgent[agentId];
    if (existing != null &&
        existing.backendBaseUrl == authService.backendBaseUrl &&
        existing.authToken == token) {
      return existing;
    }
    existing?.dispose();
    final created = SyncManager(
      backendBaseUrl: authService.backendBaseUrl,
      authToken: token,
      agentUserId: agentId,
      deviceId: authService.deviceId,
      httpClient: authService.httpClient,
      authService: authService,
    );
    _sharedByAgent[agentId] = created;
    return created;
  }

  static void clearSharedInstances() {
    for (final m in _sharedByAgent.values) {
      m.dispose();
    }
    _sharedByAgent.clear();
  }

  bool _isSyncing = false;
  bool _isOnline = false;
  bool _hasVerifiedConnectivity = false;
  int _totalInBatch = 0;
  int _processedInBatch = 0;
  String? _lastSyncedAt;
  String? _lastSummaryMessage;
  bool _lastSyncHadError = false;
  int _httpPushCallCount = 0;
  int _heartbeatCallCount = 0;
  String? _activeRemoteCommandId;
  String? _lastRemoteCommandMessage;
  Timer? _autoSyncTimer;

  SyncManager({
    required this.backendBaseUrl,
    required this.authToken,
    required this.agentUserId,
    this.deviceId,
    http.Client? httpClient,
    this.authService,
    bool initialIsOnline = false,
  })  : _httpClient = httpClient ?? http.Client(),
        _isOnline = initialIsOnline;

  bool get isSyncing => _isSyncing || _activeSyncByAgent.containsKey(agentUserId);
  bool get isOnline => _isOnline;
  bool get hasVerifiedConnectivity => _hasVerifiedConnectivity;
  int get totalInBatch => _totalInBatch;
  int get processedInBatch => _processedInBatch;
  String? get lastSyncedAt => _lastSyncedAt;
  String? get lastSummaryMessage => _lastSummaryMessage;
  bool get lastSyncHadError => _lastSyncHadError;
  int get httpPushCallCount => _httpPushCallCount;
  int get heartbeatCallCount => _heartbeatCallCount;
  String? get activeRemoteCommandId => _activeRemoteCommandId;
  String? get lastRemoteCommandMessage => _lastRemoteCommandMessage;

  static int computeBackoffDelaySeconds(int attemptCount) {
    return OfflineDatabase.computeBackoffSeconds(attemptCount);
  }

  /// Starts periodic connectivity probing and automatic synchronization when connection returns.
  void startBackgroundMonitor(
    String syncDeviceId, {
    Duration interval = const Duration(seconds: 20),
  }) {
    _autoSyncTimer?.cancel();
    _autoSyncTimer = Timer.periodic(interval, (_) {
      checkConnectivityAndAutoSync(syncDeviceId);
    });
  }

  void stopBackgroundMonitor() {
    _autoSyncTimer?.cancel();
    _autoSyncTimer = null;
  }

  @override
  void dispose() {
    stopBackgroundMonitor();
    super.dispose();
  }

  /// Loads persisted sync metadata and recovers any records interrupted during a previous crash.
  Future<void> initialize() async {
    await OfflineDatabase.instance.recoverInterruptedSyncingDrafts(
      agentUserId: agentUserId,
    );
    _lastSyncedAt = await OfflineDatabase.instance.getLastSyncTimestamp(
      agentUserId: agentUserId,
    );
    notifyListeners();
  }

  /// Probes server connectivity and automatically synchronizes pending/due-retry records when online.
  Future<bool> checkConnectivityAndAutoSync(String syncDeviceId) async {
    final wasOfflineOrUnverified = !_isOnline || !_hasVerifiedConnectivity;
    try {
      final uri = Uri.parse('$backendBaseUrl/api/v1/health');
      final response = await _httpClient
          .get(
            uri,
            headers: {
              if (authToken.isNotEmpty) 'Authorization': 'Bearer $authToken',
              'X-Device-Id': syncDeviceId,
            },
          )
          .timeout(const Duration(seconds: 4));

      _isOnline = response.statusCode >= 200 && response.statusCode < 500;
      _hasVerifiedConnectivity = true;
    } catch (_) {
      _isOnline = false;
      _hasVerifiedConnectivity = true;
    }
    notifyListeners();

    if (_isOnline) {
      if (wasOfflineOrUnverified) {
        await onConnectivityChanged(
          isConnected: true,
          syncDeviceId: syncDeviceId,
        );
      } else {
        // Also retry any due-backoff drafts when already online
        final pendingOrDue = await _hasPendingOrDueRetries();
        if (pendingOrDue && !isSyncing) {
          await synchronizePendingDrafts(
            syncDeviceId,
            trigger: 'AUTO_BACKOFF_RETRY',
          );
        }
      }

      if (authToken.isNotEmpty) {
        await sendHeartbeatAndCheckCommands(syncDeviceId);
      }
    }
    return _isOnline;
  }

  /// Sends safe queue telemetry heartbeat to IT supervision, reconciles items already
  /// confirmed by PostgreSQL, and executes any pending RemoteSyncCommand bound to this
  /// device & authenticated agent.
  Future<int> sendHeartbeatAndCheckCommands(
    String syncDeviceId, {
    bool isMaintenancePoll = false,
  }) async {
    if (authToken.isEmpty || agentUserId.isEmpty || agentUserId == '_anon') {
      return 0;
    }

    try {
      final safeItems = await OfflineDatabase.instance.buildSafeQueueTelemetry(
        agentUserId: agentUserId,
      );
      _heartbeatCallCount++;

      final uri = Uri.parse('$backendBaseUrl/api/v1/sync/device-heartbeat');
      final response = await _httpClient
          .post(
            uri,
            headers: {
              'Authorization': 'Bearer $authToken',
              'X-Device-Id': syncDeviceId,
              'Content-Type': 'application/json',
            },
            body: jsonEncode({
              'deviceId': syncDeviceId,
              'platform': 'MOBILE_FLUTTER',
              'appVersion': '2.0.0',
              'syncInProgress': isSyncing,
              'lastSyncAt': _lastSyncedAt,
              'items': safeItems,
            }),
          )
          .timeout(const Duration(seconds: 6));

      if (response.statusCode == 401 || response.statusCode == 403) {
        await authService?.handleHttpStatusRejection(response);
        return 0;
      }
      if (response.statusCode == 503) {
        if (!isMaintenancePoll) {
          await authService?.handleMaintenanceResponse(response);
        }
        return 0;
      }
      if (response.statusCode != 200) {
        return 0;
      }

      _isOnline = true;
      _hasVerifiedConnectivity = true;

      final body = jsonDecode(response.body) as Map<String, dynamic>?;
      final data = body?['data'] as Map<String, dynamic>?;
      if (data == null) return 0;

      final rawReconciled = (data['reconciledClientIds'] as List<dynamic>?) ?? [];
      final reconciledIds = rawReconciled.map((e) => e.toString()).toList();
      if (reconciledIds.isNotEmpty) {
        await OfflineDatabase.instance.reconcileServerConfirmedIds(
          agentUserId: agentUserId,
          clientIds: reconciledIds,
        );
        notifyListeners();
      }

      final rawCommands = (data['pendingCommands'] as List<dynamic>?) ?? [];
      int executedCount = 0;
      for (final rawCmd in rawCommands) {
        if (rawCmd is! Map) continue;
        final cmd = Map<String, dynamic>.from(rawCmd);
        final targetAgent = cmd['targetAgentUserId']?.toString();
        if (targetAgent != null &&
            targetAgent.isNotEmpty &&
            targetAgent != agentUserId) {
          // Strict shared-phone isolation: ignore commands targeting a different agent
          continue;
        }
        if (isMaintenancePoll && cmd['allowDuringMaintenance'] != true) {
          continue;
        }
        await executeRemoteCommand(cmd, syncDeviceId);
        executedCount++;
        break; // Sequential execution prevents concurrent push overlap
      }
      return executedCount;
    } catch (_) {
      return 0;
    }
  }

  /// Quietly polls only IT-authorized `allowDuringMaintenance` sync commands while
  /// Maintenance Mode remains locked on UI (never unlocks app screens or triggers `/sync/pull`).
  Future<int> pollMaintenanceRemoteCommands(String syncDeviceId) async {
    return await sendHeartbeatAndCheckCommands(
      syncDeviceId,
      isMaintenancePoll: true,
    );
  }

  Future<bool> _reportCommandProgress(
    String syncDeviceId, {
    required String remoteCommandId,
    required String status,
    required int totalItems,
    required int processedItems,
    required int acceptedCount,
    required int duplicateCount,
    required int conflictCount,
    required int failedCount,
  }) async {
    try {
      final uri =
          Uri.parse('$backendBaseUrl/api/v1/sync/commands/$remoteCommandId/progress');
      final res = await _httpClient
          .post(
            uri,
            headers: {
              if (authToken.isNotEmpty) 'Authorization': 'Bearer $authToken',
              'X-Device-Id': syncDeviceId,
              'X-IT-Sync-Command-Id': remoteCommandId,
              'Content-Type': 'application/json',
            },
            body: jsonEncode({
              'deviceId': syncDeviceId,
              'status': status,
              'totalItems': totalItems,
              'processedItems': processedItems,
              'acceptedCount': acceptedCount,
              'duplicateCount': duplicateCount,
              'conflictCount': conflictCount,
              'failedCount': failedCount,
            }),
          )
          .timeout(const Duration(seconds: 6));
      return res.statusCode >= 200 && res.statusCode < 300;
    } catch (_) {
      return false;
    }
  }

  /// Executes a server-verified IT RemoteSyncCommand under the active authenticated agent.
  /// Never exposes or syncs another agent's drafts, and never deletes local SQLite data
  /// if ACK, push, or completion fails or expires.
  Future<SyncBatchSummary> executeRemoteCommand(
    Map<String, dynamic> command,
    String syncDeviceId,
  ) async {
    final commandId = (command['id'] ?? '').toString().trim();
    final commandType = (command['commandType'] ?? 'SYNC_ALL').toString().toUpperCase();
    final targetAgent = command['targetAgentUserId']?.toString();
    final allowDuringMaintenance = command['allowDuringMaintenance'] == true;

    if (commandId.isEmpty) {
      return SyncBatchSummary(
        totalItems: 0,
        accepted: 0,
        duplicates: 0,
        conflicts: 0,
        failed: 0,
        message: 'Identifiant de commande distant invalide.',
        timestamp: DateTime.now(),
      );
    }

    if (targetAgent != null &&
        targetAgent.isNotEmpty &&
        targetAgent != agentUserId) {
      return SyncBatchSummary(
        totalItems: 0,
        accepted: 0,
        duplicates: 0,
        conflicts: 0,
        failed: 0,
        message: 'Isolation multi-agent : commande refusée pour un autre agent.',
        timestamp: DateTime.now(),
      );
    }

    List<String>? scopedClientIds;
    final rawIds = command['clientGeneratedIds'];
    if ((commandType == 'SYNC_BATCH' || commandType == 'SYNC_SINGLE') &&
        rawIds is List &&
        rawIds.isNotEmpty) {
      final seeds = rawIds.map((e) => e.toString()).where((e) => e.isNotEmpty).toList();
      scopedClientIds = await OfflineDatabase.instance.expandDependenciesForClientIds(
        agentUserId: agentUserId,
        seedClientIds: seeds,
      );
    }

    final initialMeta = await OfflineDatabase.instance.getDraftsMetadataForAgent(
      agentUserId: agentUserId,
    );
    final actionableSet = initialMeta
        .where((r) {
          final st = OfflineDatabase.normalizeStatus(r['sync_status']?.toString());
          return st != 'SYNCED';
        })
        .map((r) => r['client_id']?.toString() ?? '')
        .where((id) => id.isNotEmpty)
        .toSet();
    final expectedTotal = scopedClientIds != null
        ? scopedClientIds.where(actionableSet.contains).length
        : actionableSet.length;

    // Step 1: Send idempotent ACK
    try {
      final ackUri =
          Uri.parse('$backendBaseUrl/api/v1/sync/commands/$commandId/ack');
      final ackRes = await _httpClient
          .post(
            ackUri,
            headers: {
              if (authToken.isNotEmpty) 'Authorization': 'Bearer $authToken',
              'X-Device-Id': syncDeviceId,
              'X-IT-Sync-Command-Id': commandId,
              'Content-Type': 'application/json',
            },
            body: jsonEncode({
              'deviceId': syncDeviceId,
              'totalItems': expectedTotal,
            }),
          )
          .timeout(const Duration(seconds: 6));

      if (ackRes.statusCode < 200 || ackRes.statusCode >= 300) {
        if (ackRes.statusCode == 401 || ackRes.statusCode == 403) {
          await authService?.handleHttpStatusRejection(ackRes);
        }
        return SyncBatchSummary(
          totalItems: expectedTotal,
          accepted: 0,
          duplicates: 0,
          conflicts: 0,
          failed: 0,
          message: 'Accusé de réception refusé (${ackRes.statusCode}). Dossiers conservés localement.',
          timestamp: DateTime.now(),
        );
      }
    } catch (_) {
      return SyncBatchSummary(
        totalItems: expectedTotal,
        accepted: 0,
        duplicates: 0,
        conflicts: 0,
        failed: 0,
        networkFailed: true,
        message: 'Réseau indisponible pour démarrer la commande distante.',
        timestamp: DateTime.now(),
      );
    }

    _activeRemoteCommandId = commandId;
    _lastRemoteCommandMessage = 'Synchronisation IT ($commandType) en cours...';
    notifyListeners();

    try {
      return await synchronizePendingDrafts(
        syncDeviceId,
        trigger: 'REMOTE_$commandType',
        onlyClientIds: scopedClientIds,
        onlyFailedOrConflict: commandType == 'RETRY_FAILED',
        remoteCommandId: commandId,
        maintenanceCommandHeaderId: allowDuringMaintenance ? commandId : null,
      );
    } finally {
      _activeRemoteCommandId = null;
      _lastRemoteCommandMessage = null;
      notifyListeners();
    }
  }

  Future<bool> _hasPendingOrDueRetries() async {
    final meta = await OfflineDatabase.instance.getDraftsMetadataForAgent(
      agentUserId: agentUserId,
    );
    final now = DateTime.now();
    for (final row in meta) {
      final status = OfflineDatabase.normalizeStatus(row['sync_status']?.toString());
      if (status == 'PENDING') return true;
      if (status == 'FAILED' && _isRetryableErrorCode(row['error_code']?.toString())) {
        final nextRetryRaw = row['next_retry_at']?.toString();
        final nextRetry = nextRetryRaw != null ? DateTime.tryParse(nextRetryRaw) : null;
        if (nextRetry == null || !nextRetry.isAfter(now)) {
          return true;
        }
      }
    }
    return false;
  }

  static bool _isRetryableErrorCode(String? errorCode) {
    if (errorCode == null || errorCode.isEmpty) return true;
    const nonAutoRetryCodes = {
      'DOCUMENT_INTEGRITY_MISMATCH',
      'DOCUMENT_PHOTO_REQUIRED_WHEN_VALID',
      'INVALID_FILE_SIGNATURE',
      'INVALID_DOCUMENT_STATUS',
      'MISSING_REQUIRED_DOCUMENTS',
      'OWNER_NOT_FOUND',
      'RECORD_ARCHIVED',
      'INVALID_VIN_FORMAT',
      'MISSING_DRIVER_FIELDS',
      'MISSING_OWNER_FIELDS',
      'MISSING_VEHICLE_FIELDS',
      'INVALID_PHONE_FORMAT',
      'SYNC_CONFLICT',
      'HTTP_400',
      'HTTP_401',
      'HTTP_403',
      'HTTP_404',
      'HTTP_409',
      'HTTP_422',
    };
    return !nonAutoRetryCodes.contains(errorCode.toUpperCase());
  }

  /// Called when network connectivity state changes.
  /// When connectivity returns (`isConnected == true`), automatically retries network-interrupted
  /// drafts and synchronizes all pending records for [agentUserId].
  Future<SyncBatchSummary?> onConnectivityChanged({
    required bool isConnected,
    required String syncDeviceId,
  }) async {
    _isOnline = isConnected;
    _hasVerifiedConnectivity = true;
    notifyListeners();

    if (!isConnected) return null;

    return await synchronizePendingDrafts(
      syncDeviceId,
      trigger: 'AUTO_RECONNECT',
    );
  }

  /// Pulls incremental server updates (Public Keys, Revocations, Lines, Communes, Unions).
  Future<bool> pullIncrementalUpdates() async {
    try {
      final headers = <String, String>{
        if (authToken.isNotEmpty) 'Authorization': 'Bearer $authToken',
        if (deviceId != null) 'X-Device-Id': deviceId!,
        'Content-Type': 'application/json',
      };

      final uri = Uri.parse('$backendBaseUrl/api/v1/sync/pull');
      final response = await _httpClient
          .get(uri, headers: headers)
          .timeout(const Duration(seconds: 8));

      if (response.statusCode == 503) {
        await authService?.handleMaintenanceResponse(response);
        return false;
      }

      if (response.statusCode == 200) {
        _isOnline = true;
        final data =
            (jsonDecode(response.body) as Map<String, dynamic>)['data'] ?? {};
        final publicKeys = (data['publicKeys'] as List<dynamic>?) ?? [];
        final revocations = (data['revocations'] as List<dynamic>?) ?? [];
        final activeSerialNumbers =
            (data['activeSerialNumbers'] as List<dynamic>?) ?? [];
        final fieldAssignments = (data['fieldAssignments'] as List<dynamic>?) ?? [];
        final unions = (data['unions'] as List<dynamic>?) ?? [];
        final owners = (data['owners'] as List<dynamic>?) ?? [];
        final drivers = (data['drivers'] as List<dynamic>?) ?? [];

        if (publicKeys.isNotEmpty) {
          await OfflineDatabase.instance.savePublicKeysBatch(publicKeys);
        }
        if (revocations.isNotEmpty || activeSerialNumbers.isNotEmpty) {
          await OfflineDatabase.instance.saveRevocationsBatch(
            revocations,
            activeSerialNumbers: activeSerialNumbers,
          );
        }
        if (fieldAssignments.isNotEmpty) {
          await OfflineDatabase.instance.saveFieldAssignmentsBatch(fieldAssignments);
        }
        if (unions.isNotEmpty) {
          await OfflineDatabase.instance.saveUnionsBatch(unions);
        }
        if (owners.isNotEmpty || drivers.isNotEmpty) {
          await OfflineDatabase.instance.saveReferenceCatalogCache(
            owners: owners
                .whereType<Map>()
                .map((e) => Map<String, dynamic>.from(e))
                .toList(),
            drivers: drivers
                .whereType<Map>()
                .map((e) => Map<String, dynamic>.from(e))
                .toList(),
          );
        }
        notifyListeners();
        return true;
      }

      // Fallback to public badge security endpoints if /sync/pull was not reachable with token
      final keysRes = await _httpClient
          .get(Uri.parse('$backendBaseUrl/api/v1/badges/public-keys'), headers: headers)
          .timeout(const Duration(seconds: 6));
      final revRes = await _httpClient
          .get(Uri.parse('$backendBaseUrl/api/v1/badges/revocations'), headers: headers)
          .timeout(const Duration(seconds: 6));

      bool updatedAny = false;
      if (keysRes.statusCode == 200) {
        final keysData =
            (jsonDecode(keysRes.body) as Map<String, dynamic>)['data'];
        if (keysData is List) {
          await OfflineDatabase.instance.savePublicKeysBatch(keysData);
          updatedAny = true;
        }
      }
      if (revRes.statusCode == 200) {
        final revData =
            (jsonDecode(revRes.body) as Map<String, dynamic>)['data'];
        final revList =
            (revData is Map ? revData['revocations'] : revData) as List<dynamic>?;
        final activeSerials = revData is Map
            ? revData['activeSerialNumbers'] as List<dynamic>?
            : null;
        if (revList != null) {
          await OfflineDatabase.instance.saveRevocationsBatch(
            revList,
            activeSerialNumbers: activeSerials,
          );
          updatedAny = true;
        }
      }
      _isOnline = updatedAny;
      notifyListeners();
      return updatedAny;
    } catch (_) {
      _isOnline = false;
      notifyListeners();
      return false;
    }
  }

  /// Resolves cross-batch clientGeneratedId references (`ownerClientGeneratedId`,
  /// `driverClientGeneratedId`, `personClientGeneratedId`, `vehicleClientGeneratedId`)
  /// using previously synchronized records stored in SQLite.
  Future<Map<String, dynamic>> _preparePayloadWithResolvedRelationships(
    String entityType,
    Map<String, dynamic> rawPayload,
  ) async {
    final payload = Map<String, dynamic>.from(rawPayload);

    if (entityType == 'DRIVER' || entityType == 'OWNER') {
      final unionClientRef = payload['unionClientGeneratedId']?.toString();
      if ((payload['unionId'] == null || payload['unionId'].toString().isEmpty) &&
          unionClientRef != null &&
          unionClientRef.isNotEmpty) {
        final resolvedUnionId = await OfflineDatabase.instance.getResolvedServerId(
          clientId: unionClientRef,
          agentUserId: agentUserId,
        );
        if (resolvedUnionId != null && resolvedUnionId.isNotEmpty) {
          payload['unionId'] = resolvedUnionId;
        }
      }
    } else if (entityType == 'VEHICLE') {
      final ownerClientRef = payload['ownerClientGeneratedId']?.toString();
      if ((payload['ownerId'] == null || payload['ownerId'].toString().isEmpty) &&
          ownerClientRef != null &&
          ownerClientRef.isNotEmpty) {
        final resolvedOwnerId = await OfflineDatabase.instance.getResolvedServerId(
          clientId: ownerClientRef,
          agentUserId: agentUserId,
        );
        if (resolvedOwnerId != null && resolvedOwnerId.isNotEmpty) {
          payload['ownerId'] = resolvedOwnerId;
        }
      }

      final driverClientRef = payload['driverClientGeneratedId']?.toString();
      if ((payload['driverId'] == null || payload['driverId'].toString().isEmpty) &&
          driverClientRef != null &&
          driverClientRef.isNotEmpty) {
        final resolvedDriverId = await OfflineDatabase.instance.getResolvedServerId(
          clientId: driverClientRef,
          agentUserId: agentUserId,
        );
        if (resolvedDriverId != null && resolvedDriverId.isNotEmpty) {
          payload['driverId'] = resolvedDriverId;
        }
      }
    } else if (entityType == 'DOCUMENT') {
      final personClientRef = (payload['personClientGeneratedId'] ??
              payload['driverClientGeneratedId'] ??
              payload['ownerClientGeneratedId'])
          ?.toString();
      if ((payload['personId'] == null || payload['personId'].toString().isEmpty) &&
          personClientRef != null &&
          personClientRef.isNotEmpty) {
        final resolvedPersonId = await OfflineDatabase.instance.getResolvedPersonId(
          clientId: personClientRef,
          agentUserId: agentUserId,
        );
        if (resolvedPersonId != null && resolvedPersonId.isNotEmpty) {
          payload['personId'] = resolvedPersonId;
        }
      }

      final vehicleClientRef = payload['vehicleClientGeneratedId']?.toString();
      if ((payload['vehicleId'] == null || payload['vehicleId'].toString().isEmpty) &&
          vehicleClientRef != null &&
          vehicleClientRef.isNotEmpty) {
        final resolvedVehicleId = await OfflineDatabase.instance.getResolvedServerId(
          clientId: vehicleClientRef,
          agentUserId: agentUserId,
        );
        if (resolvedVehicleId != null && resolvedVehicleId.isNotEmpty) {
          payload['vehicleId'] = resolvedVehicleId;
        }
      }
    }

    return payload;
  }

  /// Verifies binary & SHA-256 integrity of any attached documents before uploading.
  Future<String?> _verifyDraftDocumentsIntegrity(
    String entityType,
    Map<String, dynamic> payload,
  ) async {
    if (entityType == 'DOCUMENT') {
      final ok = await MediaAndGpsService.verifyDocumentIntegrity(payload);
      if (!ok) {
        return 'Intégrité du fichier compromise (base64 ou empreinte SHA-256 invalide).';
      }
      return null;
    }

    for (final listKey in const ['documents', 'evidencePhotos', 'photos']) {
      final docs = payload[listKey];
      if (docs is List) {
        for (final d in docs) {
          if (d is Map) {
            final docMap = Map<String, dynamic>.from(d);
            if ((docMap['base64Data'] ?? '').toString().trim().isEmpty &&
                (docMap['fileUrl'] ?? '').toString().trim().isNotEmpty) {
              continue;
            }
            final ok = await MediaAndGpsService.verifyDocumentIntegrity(docMap);
            if (!ok) {
              final name = docMap['originalName'] ?? docMap['category'] ?? 'Document';
              return 'Intégrité compromise pour la pièce jointe "$name" (empreinte SHA-256 invalide).';
            }
          }
        }
      }
    }
    return null;
  }

  /// Synchronizes pending offline drafts for [agentUserId] in strict dependency order:
  /// OWNER -> DRIVER -> VEHICLE -> DOCUMENT.
  /// Prevents simultaneous duplicate synchronization via an in-flight mutex.
  Future<SyncBatchSummary> synchronizePendingDrafts(
    String syncDeviceId, {
    String trigger = 'MANUAL',
    List<String>? onlyClientIds,
    bool onlyFailedOrConflict = false,
    String? remoteCommandId,
    String? maintenanceCommandHeaderId,
  }) async {
    // 1. Prevent simultaneous duplicate synchronization
    final existingFuture = _activeSyncByAgent[agentUserId];
    if (existingFuture != null) {
      final completed = await existingFuture;
      return SyncBatchSummary(
        totalItems: completed.totalItems,
        accepted: completed.accepted,
        duplicates: completed.duplicates,
        conflicts: completed.conflicts,
        failed: completed.failed,
        wasSkippedDuplicateCall: true,
        networkFailed: completed.networkFailed,
        message: completed.message,
        timestamp: completed.timestamp,
      );
    }

    final syncFuture = _executeSyncInternal(
      syncDeviceId,
      trigger: trigger,
      onlyClientIds: onlyClientIds,
      onlyFailedOrConflict: onlyFailedOrConflict,
      remoteCommandId: remoteCommandId,
      maintenanceCommandHeaderId: maintenanceCommandHeaderId,
    );
    _activeSyncByAgent[agentUserId] = syncFuture;

    try {
      return await syncFuture;
    } finally {
      _activeSyncByAgent.remove(agentUserId);
    }
  }

  Future<SyncBatchSummary> _executeSyncInternal(
    String syncDeviceId, {
    required String trigger,
    List<String>? onlyClientIds,
    bool onlyFailedOrConflict = false,
    String? remoteCommandId,
    String? maintenanceCommandHeaderId,
  }) async {
    _isSyncing = true;
    _processedInBatch = 0;
    _totalInBatch = 0;
    notifyListeners();

    try {
      // Recover any records left in SYNCING from an earlier crash
      await OfflineDatabase.instance.recoverInterruptedSyncingDrafts(
        agentUserId: agentUserId,
      );

      // 2. Retry eligible FAILED drafts:
      // - MANUAL / BATCH_RETRY / REMOTE_IT: reset eligible FAILED drafts cleanly
      // - AUTO_RECONNECT / AUTO_BACKOFF_RETRY: reset retryable FAILED drafts whose backoff delay has elapsed
      final now = DateTime.now();
      final isAutoTrigger =
          trigger == 'AUTO_RECONNECT' || trigger == 'AUTO_BACKOFF_RETRY';
      final isRemoteTrigger = trigger.startsWith('REMOTE_');
      Set<String>? failedOnlyIds;

      if (onlyFailedOrConflict) {
        final metaBefore = await OfflineDatabase.instance.getDraftsMetadataForAgent(
          agentUserId: agentUserId,
        );
        final seeds = metaBefore
            .where((r) {
              final st = OfflineDatabase.normalizeStatus(r['sync_status']?.toString());
              return st == 'FAILED' || st == 'CONFLICT';
            })
            .map((r) => r['client_id']?.toString() ?? '')
            .where((id) => id.isNotEmpty)
            .toList();
        if (seeds.isNotEmpty) {
          final expanded = await OfflineDatabase.instance.expandDependenciesForClientIds(
            agentUserId: agentUserId,
            seedClientIds: seeds,
          );
          failedOnlyIds = expanded.toSet();
          for (final cid in expanded) {
            await OfflineDatabase.instance.resetDraftForRetry(
              clientId: cid,
              agentUserId: agentUserId,
            );
          }
        } else {
          failedOnlyIds = <String>{};
        }
      } else if (onlyClientIds != null && onlyClientIds.isNotEmpty && isRemoteTrigger) {
        // IT SYNC_BATCH / SYNC_SINGLE may explicitly target a FAILED draft
        for (final cid in onlyClientIds) {
          await OfflineDatabase.instance.resetDraftForRetry(
            clientId: cid,
            agentUserId: agentUserId,
          );
        }
      }

      if (!onlyFailedOrConflict &&
          (trigger == 'AUTO_RECONNECT' ||
              trigger == 'AUTO_BACKOFF_RETRY' ||
              trigger == 'MANUAL' ||
              trigger == 'BATCH_RETRY' ||
              trigger == 'REMOTE_SYNC_ALL')) {
        final metaRows = await OfflineDatabase.instance.getDraftsMetadataForAgent(
          agentUserId: agentUserId,
        );
        for (final row in metaRows) {
          if (row['sync_status'] != 'FAILED') continue;
          final errCode = row['error_code']?.toString();
          final retryable = isAutoTrigger
              ? _isRetryableErrorCode(errCode)
              : errCode == 'NETWORK_INTERRUPTED' || _isRetryableErrorCode(errCode);
          if (!retryable) continue;

          if (isAutoTrigger && errCode != 'NETWORK_INTERRUPTED') {
            final nextRetryRaw = row['next_retry_at']?.toString();
            final nextRetry =
                nextRetryRaw != null ? DateTime.tryParse(nextRetryRaw) : null;
            if (nextRetry != null && nextRetry.isAfter(now)) {
              continue; // Respect exponential backoff
            }
          }

          await OfflineDatabase.instance.resetDraftForRetry(
            clientId: row['client_id'] as String,
            agentUserId: agentUserId,
          );
        }
      }

      var pending = await OfflineDatabase.instance.getPendingSyncDrafts(
        agentUserId: agentUserId,
      );

      if (failedOnlyIds != null) {
        pending = pending
            .where((row) => failedOnlyIds!.contains(row['client_id']?.toString()))
            .toList();
      } else if (onlyClientIds != null && onlyClientIds.isNotEmpty) {
        final targetSet = onlyClientIds.toSet();
        pending = pending
            .where((row) => targetSet.contains(row['client_id']?.toString()))
            .toList();
      }

      if (pending.isEmpty) {
        const msg = 'Aucun dossier en attente de synchronisation.';
        _lastSummaryMessage = msg;
        _lastSyncHadError = false;
        if (remoteCommandId != null) {
          await _reportCommandProgress(
            syncDeviceId,
            remoteCommandId: remoteCommandId,
            status: 'COMPLETED',
            totalItems: 0,
            processedItems: 0,
            acceptedCount: 0,
            duplicateCount: 0,
            conflictCount: 0,
            failedCount: 0,
          );
        }
        return SyncBatchSummary(
          totalItems: 0,
          accepted: 0,
          duplicates: 0,
          conflicts: 0,
          failed: 0,
          message: msg,
          timestamp: DateTime.now(),
        );
      }

      _totalInBatch = pending.length;
      notifyListeners();

      final validRows = <Map<String, dynamic>>[];
      int localIntegrityFailures = 0;

      // Validate document integrity first (no HTTP push for locally corrupted attachments)
      for (final row in pending) {
        final clientId = row['client_id'] as String;
        final entityType = (row['entity_type'] as String).toUpperCase();
        final rawPayload =
            jsonDecode(row['payload_json'] as String) as Map<String, dynamic>;

        final integrityError = await _verifyDraftDocumentsIntegrity(
          entityType,
          rawPayload,
        );
        if (integrityError != null) {
          await OfflineDatabase.instance.markDraftFailed(
            clientId: clientId,
            errorCode: 'DOCUMENT_INTEGRITY_MISMATCH',
            message: integrityError,
            scheduleBackoff: false,
          );
          localIntegrityFailures++;
          _processedInBatch++;
          notifyListeners();
          continue;
        }

        final rawCreatedAt = row['created_at']?.toString().trim() ?? '';
        final parsedCreatedAt = DateTime.tryParse(rawCreatedAt);
        final createdOfflineAtIso = (parsedCreatedAt ?? DateTime.now())
            .toUtc()
            .toIso8601String();

        validRows.add({
          'clientGeneratedId': clientId,
          'entityType': entityType,
          'rawPayload': rawPayload,
          'createdOfflineAt': createdOfflineAtIso,
        });
      }

      if (validRows.isEmpty) {
        final msg =
            'Échec de vérification d intégrité sur $localIntegrityFailures dossier(s).';
        _lastSummaryMessage = msg;
        _lastSyncHadError = true;
        return SyncBatchSummary(
          totalItems: pending.length,
          accepted: 0,
          duplicates: 0,
          conflicts: 0,
          failed: localIntegrityFailures,
          message: msg,
          timestamp: DateTime.now(),
        );
      }

      // Build chunks: if total encoded payload <= 3MB and <= 5 items, send as a single batch;
      // otherwise split by <= 2.5MB / max 3 items per chunk in dependency order so large photo queues
      // never fail with HTTP 413 or Render timeouts, and partial progress is preserved cleanly.
      const int singleBatchMaxBytes = 3 * 1024 * 1024;
      const int chunkMaxBytes = 2500 * 1024;
      const int chunkMaxItems = 3;

      final estimatedTotalBytes = validRows.fold<int>(
        0,
        (acc, r) => acc + jsonEncode(r['rawPayload']).length,
      );

      final List<List<Map<String, dynamic>>> chunks = [];
      if (validRows.length <= 5 && estimatedTotalBytes <= singleBatchMaxBytes) {
        chunks.add(validRows);
      } else {
        var currentChunk = <Map<String, dynamic>>[];
        int currentBytes = 0;
        for (final row in validRows) {
          final itemBytes = jsonEncode(row['rawPayload']).length;
          if (currentChunk.isNotEmpty &&
              (currentChunk.length >= chunkMaxItems ||
                  currentBytes + itemBytes > chunkMaxBytes)) {
            chunks.add(currentChunk);
            currentChunk = <Map<String, dynamic>>[];
            currentBytes = 0;
          }
          currentChunk.add(row);
          currentBytes += itemBytes;
        }
        if (currentChunk.isNotEmpty) {
          chunks.add(currentChunk);
        }
      }

      int acceptedCount = 0;
      int duplicateCount = 0;
      int conflictCount = 0;
      int failedCount = localIntegrityFailures;
      String? lastSyncedAtIso;
      bool maintenanceBlocked = false;
      bool networkFailed = false;
      String? abortMessage;

      final uri = Uri.parse('$backendBaseUrl/api/v1/sync/push');

      for (final chunk in chunks) {
        final chunkItems = <Map<String, dynamic>>[];
        for (final r in chunk) {
          final clientId = r['clientGeneratedId'] as String;
          final entityType = r['entityType'] as String;
          final rawPayload = r['rawPayload'] as Map<String, dynamic>;
          final preparedPayload = await _preparePayloadWithResolvedRelationships(
            entityType,
            rawPayload,
          );
          await OfflineDatabase.instance.markDraftSyncing(clientId);
          chunkItems.add({
            'clientGeneratedId': clientId,
            'entityType': entityType,
            'payload': preparedPayload,
            'createdOfflineAt': r['createdOfflineAt'],
          });
        }

        try {
          _httpPushCallCount++;
          final cmdHeader = maintenanceCommandHeaderId ?? remoteCommandId;
          final response = await _httpClient
              .post(
                uri,
                headers: {
                  if (authToken.isNotEmpty) 'Authorization': 'Bearer $authToken',
                  'X-Device-Id': syncDeviceId,
                  if (cmdHeader != null && cmdHeader.isNotEmpty)
                    'X-IT-Sync-Command-Id': cmdHeader,
                  'Content-Type': 'application/json',
                },
                body: jsonEncode({
                  'deviceId': syncDeviceId,
                  if (remoteCommandId != null) 'remoteCommandId': remoteCommandId,
                  'triggerType': trigger,
                  'items': chunkItems,
                }),
              )
              .timeout(const Duration(seconds: 45));

          if (response.statusCode == 200) {
            _isOnline = true;
            _hasVerifiedConnectivity = true;
            final report =
                jsonDecode(response.body)['data'] as Map<String, dynamic>;
            final results = (report['results'] as List<dynamic>?) ?? [];
            final syncedAtIso =
                report['syncedAt']?.toString() ?? DateTime.now().toIso8601String();
            lastSyncedAtIso = syncedAtIso;

            final processedClientIds = <String>{};
            for (final rawRes in results) {
              final res = rawRes as Map<String, dynamic>;
              final clientId = res['clientGeneratedId'] as String;
              processedClientIds.add(clientId);
              final status = (res['status'] ?? '').toString().toUpperCase();
              final serverId = res['serverRecordId']?.toString();
              final personId = res['personId']?.toString();
              final docsPending = res['documentsPending'] == true;

              if ((status == 'SUCCESS' ||
                      status == 'ALREADY_SYNCED' ||
                      status == 'DUPLICATE') &&
                  serverId != null &&
                  serverId.isNotEmpty &&
                  !docsPending) {
                await OfflineDatabase.instance.markDraftSynced(
                  clientId,
                  serverRecordId: serverId,
                  personRecordId: personId,
                  syncedAt: syncedAtIso,
                );
                if (status == 'SUCCESS') {
                  acceptedCount++;
                } else {
                  duplicateCount++;
                }
              } else if (status == 'CONFLICT') {
                await OfflineDatabase.instance.markDraftConflict(
                  clientId: clientId,
                  conflictCode:
                      (res['conflictCode'] ?? 'SYNC_CONFLICT').toString(),
                  message: (res['message'] ??
                          'Conflit détecté sur le serveur AOTUC.')
                      .toString(),
                  serverRecordId: serverId,
                );
                conflictCount++;
              } else {
                await OfflineDatabase.instance.markDraftFailed(
                  clientId: clientId,
                  errorCode: (res['errorCode'] ??
                          (docsPending ? 'DOCUMENTS_INCOMPLETE' : 'SYNC_ERROR'))
                      .toString(),
                  message: (res['error'] ??
                          res['message'] ??
                          'Erreur lors de la validation du dossier.')
                      .toString(),
                );
                failedCount++;
              }
              _processedInBatch++;
              notifyListeners();
            }

            // Safety net: any item in chunkItems omitted from server response stays FAILED (not synced)
            for (final item in chunkItems) {
              final cid = item['clientGeneratedId'] as String;
              if (!processedClientIds.contains(cid)) {
                await OfflineDatabase.instance.markDraftFailed(
                  clientId: cid,
                  errorCode: 'MISSING_SERVER_ACK',
                  message:
                      'Aucune confirmation reçue du serveur pour ce dossier. Il reste conservé localement.',
                );
                failedCount++;
                _processedInBatch++;
              }
            }

            if (remoteCommandId != null) {
              await _reportCommandProgress(
                syncDeviceId,
                remoteCommandId: remoteCommandId,
                status: 'EXECUTING',
                totalItems: pending.length,
                processedItems: _processedInBatch,
                acceptedCount: acceptedCount,
                duplicateCount: duplicateCount,
                conflictCount: conflictCount,
                failedCount: failedCount,
              );
            }
          } else if (response.statusCode == 503) {
            if (remoteCommandId == null) {
              await authService?.handleMaintenanceResponse(response);
            }
            const maintMsg =
                'Maintenance système en cours : vos dossiers et photos restent en file locale (PENDING) et synchroniseront après rétablissement.';
            for (final item in chunkItems) {
              await OfflineDatabase.instance.resetDraftForRetry(
                clientId: item['clientGeneratedId'] as String,
                agentUserId: agentUserId,
              );
            }
            maintenanceBlocked = true;
            abortMessage = maintMsg;
            break;
          } else {
            if (response.statusCode == 401 || response.statusCode == 403) {
              await authService?.handleHttpStatusRejection(response);
            }
            String serverMsg =
                'Le serveur AOTUC a répondu avec le code ${response.statusCode}. Vos dossiers restent protégés hors-ligne.';
            try {
              final decoded = jsonDecode(response.body);
              if (decoded is Map<String, dynamic>) {
                final rawErrors = decoded['errors'];
                if (rawErrors is List && rawErrors.isNotEmpty) {
                  final details = rawErrors
                      .map((e) => e is Map ? e['message']?.toString() : e?.toString())
                      .whereType<String>()
                      .where((s) => s.trim().isNotEmpty)
                      .toList();
                  if (details.isNotEmpty) {
                    serverMsg = details.join(' • ');
                  }
                } else if (decoded['message'] is String &&
                    decoded['message'].toString().trim().isNotEmpty) {
                  serverMsg = decoded['message'].toString();
                }
              }
            } catch (_) {}
            for (final item in chunkItems) {
              await OfflineDatabase.instance.markDraftFailed(
                clientId: item['clientGeneratedId'] as String,
                errorCode: 'HTTP_${response.statusCode}',
                message: serverMsg,
              );
              failedCount++;
              _processedInBatch++;
            }
            networkFailed = response.statusCode >= 500 || response.statusCode == 408 || response.statusCode == 429;
            abortMessage = serverMsg;
            if (response.statusCode == 401 || response.statusCode == 403 || networkFailed) {
              break;
            }
          }
        } catch (_) {
          _isOnline = false;
          _hasVerifiedConnectivity = true;
          const netMsg =
              'Connexion interrompue pendant la synchronisation. Tous les dossiers non confirmés restent enregistrés hors-ligne.';
          for (final item in chunkItems) {
            await OfflineDatabase.instance.markDraftFailed(
              clientId: item['clientGeneratedId'] as String,
              errorCode: 'NETWORK_INTERRUPTED',
              message: netMsg,
            );
            failedCount++;
            _processedInBatch++;
          }
          networkFailed = true;
          abortMessage = netMsg;
          break;
        }
      }

      // Reset any leftover SYNCING records from remaining unpushed chunks cleanly
      final allAfter = await OfflineDatabase.instance.getDraftsMetadataForAgent(
        agentUserId: agentUserId,
      );
      for (final row in allAfter) {
        if (row['sync_status'] == 'SYNCING') {
          await OfflineDatabase.instance.resetDraftForRetry(
            clientId: row['client_id'] as String,
            agentUserId: agentUserId,
          );
        }
      }

      if ((acceptedCount > 0 || duplicateCount > 0) && lastSyncedAtIso != null) {
        _lastSyncedAt = lastSyncedAtIso;
        await OfflineDatabase.instance.setLastSyncTimestamp(
          agentUserId: agentUserId,
          timestampIso: lastSyncedAtIso,
        );
      }

      final hasIssues =
          conflictCount > 0 || failedCount > 0 || networkFailed || maintenanceBlocked;
      _lastSyncHadError = hasIssues;
      final summaryMsg = abortMessage != null && (acceptedCount == 0 && duplicateCount == 0)
          ? abortMessage
          : _buildSummaryMessage(
              accepted: acceptedCount,
              duplicates: duplicateCount,
              conflicts: conflictCount,
              failed: failedCount,
            );
      _lastSummaryMessage = summaryMsg;

      if (remoteCommandId != null) {
        final terminalStatus = (failedCount == 0 && conflictCount == 0 && !networkFailed && !maintenanceBlocked)
            ? 'COMPLETED'
            : ((acceptedCount + duplicateCount) > 0 ? 'PARTIAL' : 'FAILED');
        await _reportCommandProgress(
          syncDeviceId,
          remoteCommandId: remoteCommandId,
          status: terminalStatus,
          totalItems: pending.length,
          processedItems: _processedInBatch,
          acceptedCount: acceptedCount,
          duplicateCount: duplicateCount,
          conflictCount: conflictCount,
          failedCount: failedCount,
        );
      }

      return SyncBatchSummary(
        totalItems: pending.length,
        accepted: acceptedCount,
        duplicates: duplicateCount,
        conflicts: conflictCount,
        failed: failedCount,
        networkFailed: networkFailed,
        maintenanceBlocked: maintenanceBlocked,
        message: summaryMsg,
        timestamp: DateTime.now(),
      );
    } catch (_) {
      _isOnline = false;
      const netMsg =
          'Connexion interrompue pendant la synchronisation. Tous les dossiers et documents restent enregistrés hors-ligne.';
      final allRows = await OfflineDatabase.instance.getDraftsMetadataForAgent(
        agentUserId: agentUserId,
      );
      int interruptedCount = 0;
      for (final row in allRows) {
        if (row['sync_status'] == 'SYNCING') {
          await OfflineDatabase.instance.markDraftFailed(
            clientId: row['client_id'] as String,
            errorCode: 'NETWORK_INTERRUPTED',
            message: netMsg,
          );
          interruptedCount++;
        }
      }
      _lastSyncHadError = true;
      _lastSummaryMessage = netMsg;
      if (remoteCommandId != null) {
        await _reportCommandProgress(
          syncDeviceId,
          remoteCommandId: remoteCommandId,
          status: 'FAILED',
          totalItems: _totalInBatch,
          processedItems: _processedInBatch,
          acceptedCount: 0,
          duplicateCount: 0,
          conflictCount: 0,
          failedCount: interruptedCount,
        );
      }
      return SyncBatchSummary(
        totalItems: interruptedCount,
        accepted: 0,
        duplicates: 0,
        conflicts: 0,
        failed: interruptedCount,
        networkFailed: true,
        message: netMsg,
        timestamp: DateTime.now(),
      );
    } finally {
      _isSyncing = false;
      notifyListeners();
    }
  }

  /// Retries a single failed/pending/conflicted record (and automatically includes any
  /// unsynchronized parent OWNER/DRIVER/VEHICLE records it depends on).
  Future<SyncBatchSummary> retrySingleDraft(
    String clientId,
    String syncDeviceId,
  ) async {
    final allRows = await OfflineDatabase.instance.getAllDraftsForAgent(
      agentUserId: agentUserId,
    );

    final targetRow = allRows.where((r) => r['client_id'] == clientId).firstOrNull;
    if (targetRow == null) {
      return SyncBatchSummary(
        totalItems: 0,
        accepted: 0,
        duplicates: 0,
        conflicts: 0,
        failed: 0,
        message: 'Dossier introuvable.',
        timestamp: DateTime.now(),
      );
    }

    final idsToSync = <String>{clientId};
    final payload =
        jsonDecode(targetRow['payload_json'] as String) as Map<String, dynamic>;

    // Include any unsynchronized parent dependency (UNION / OWNER / DRIVER / VEHICLE)
    for (final depKey in [
      'unionClientGeneratedId',
      'ownerClientGeneratedId',
      'driverClientGeneratedId',
      'personClientGeneratedId',
      'vehicleClientGeneratedId',
    ]) {
      final depClientId = payload[depKey]?.toString();
      if (depClientId != null && depClientId.isNotEmpty) {
        final depRow =
            allRows.where((r) => r['client_id'] == depClientId).firstOrNull;
        if (depRow != null && depRow['sync_status'] != 'SYNCED') {
          await OfflineDatabase.instance.resetDraftForRetry(
            clientId: depClientId,
            agentUserId: agentUserId,
          );
          idsToSync.add(depClientId);
        }
      }
    }

    await OfflineDatabase.instance.resetDraftForRetry(
      clientId: clientId,
      agentUserId: agentUserId,
    );

    return await synchronizePendingDrafts(
      syncDeviceId,
      trigger: 'SINGLE_RETRY',
      onlyClientIds: idsToSync.toList(),
    );
  }

  /// Resets all FAILED records for [agentUserId] to PENDING and synchronizes them in order.
  Future<SyncBatchSummary> retryAllFailedDrafts(String syncDeviceId) async {
    final allRows = await OfflineDatabase.instance.getAllDraftsForAgent(
      agentUserId: agentUserId,
    );
    for (final row in allRows) {
      if (row['sync_status'] == 'FAILED') {
        await OfflineDatabase.instance.resetDraftForRetry(
          clientId: row['client_id'] as String,
          agentUserId: agentUserId,
        );
      }
    }
    return await synchronizePendingDrafts(syncDeviceId, trigger: 'BATCH_RETRY');
  }

  /// Updates a conflicted/failed draft's fields (without overwriting any server record)
  /// and retries synchronizing it.
  Future<SyncBatchSummary> resolveConflictAndRetry({
    required String clientId,
    required Map<String, dynamic> updatedPayload,
    required String syncDeviceId,
  }) async {
    await OfflineDatabase.instance.updateDraftPayload(
      clientId: clientId,
      agentUserId: agentUserId,
      payloadJson: jsonEncode(updatedPayload),
      resetToPending: true,
    );
    return await retrySingleDraft(clientId, syncDeviceId);
  }

  /// Legacy compatibility helper returning count of newly accepted records.
  Future<int> pushPendingDrafts(String syncDeviceId) async {
    final summary = await synchronizePendingDrafts(syncDeviceId);
    return summary.accepted + summary.duplicates;
  }

  String _buildSummaryMessage({
    required int accepted,
    required int duplicates,
    required int conflicts,
    required int failed,
  }) {
    final parts = <String>[];
    if (accepted > 0) parts.add('$accepted synchronisé(s)');
    if (duplicates > 0) parts.add('$duplicates déjà à jour');
    if (conflicts > 0) parts.add('$conflicts conflit(s) à vérifier');
    if (failed > 0) parts.add('$failed échec(s)');
    if (parts.isEmpty) return 'Synchronisation terminée.';
    return 'Synchronisation : ${parts.join(' • ')}.';
  }
}
