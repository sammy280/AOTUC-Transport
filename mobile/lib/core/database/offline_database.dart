import 'dart:async';
import 'dart:convert';
import 'package:path/path.dart';
import 'package:sqflite/sqflite.dart';
import '../security/local_crypto_service.dart';

class OfflineDatabase {
  static final OfflineDatabase instance = OfflineDatabase._init();
  static Database? _database;

  // In-memory store fallback for headless unit/widget tests where native SQLite is not loaded
  static bool _useInMemoryTestStore = false;
  static final List<Map<String, dynamic>> _memoryDrafts = [];
  static final Map<String, Map<String, dynamic>> _memoryRevocations = {};
  static final Map<String, Map<String, dynamic>> _memoryPublicKeys = {};
  static final List<Map<String, dynamic>> _memoryInspectionLogs = [];
  static final Map<String, Map<String, dynamic>> _memorySyncMeta = {};
  static final Map<String, Map<String, dynamic>> _memoryFieldAssignments = {};
  static final Map<String, Map<String, dynamic>> _memoryCachedUnions = {};
  static final Map<String, Map<String, dynamic>> _memoryCachedOwners = {};
  static final Map<String, Map<String, dynamic>> _memoryCachedDrivers = {};
  static final Map<String, Map<String, dynamic>> _memoryCachedLines = {};

  OfflineDatabase._init() {
    LocalCryptoService.registerEncryptedDataPresenceCheck(hasAnyEncryptedDrafts);
  }

  static void enableInMemoryTestMode() {
    _useInMemoryTestStore = true;
    _memoryDrafts.clear();
    _memoryRevocations.clear();
    _memoryPublicKeys.clear();
    _memoryInspectionLogs.clear();
    _memorySyncMeta.clear();
    _memoryFieldAssignments.clear();
    _memoryCachedUnions.clear();
    _memoryCachedOwners.clear();
    _memoryCachedDrivers.clear();
    _memoryCachedLines.clear();
  }

  /// Simulates an application restart / cold boot while preserving durable SQLite data.
  static Future<void> simulateAppRestart() async {
    if (!_useInMemoryTestStore && _database != null) {
      await _database!.close();
      _database = null;
    }
  }

  static int _entityPriority(String entityType) {
    switch (entityType.toUpperCase()) {
      case 'UNION':
      case 'TRANSPORT_UNION':
        return 0;
      case 'OWNER':
        return 1;
      case 'DRIVER':
        return 2;
      case 'VEHICLE':
        return 3;
      case 'DOCUMENT':
        return 4;
      case 'FIELD_INSPECTION':
        return 5;
      case 'MISSION_REPORT':
        return 6;
      default:
        return 99;
    }
  }

  static String normalizeStatus(String? raw) {
    final s = (raw ?? 'PENDING').toUpperCase();
    if (s == 'QUEUED') return 'PENDING';
    return s;
  }

  Future<Database> get database async {
    if (_database != null) return _database!;
    _database = await _initDB('aotuc_offline.db');
    return _database!;
  }

  Future<Database> _initDB(String filePath) async {
    final dbPath = await getDatabasesPath();
    final path = join(dbPath, filePath);

    return await openDatabase(
      path,
      version: 7,
      onCreate: _createDB,
      onUpgrade: _upgradeDB,
    );
  }

  Future _createDB(Database db, int version) async {
    // 1. Offline drafts queue scoped by agent_user_id and encrypted with AES-256-GCM
    await db.execute('''
      CREATE TABLE offline_drafts (
        client_id TEXT PRIMARY KEY,
        agent_user_id TEXT NOT NULL,
        agent_name TEXT,
        entity_type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        is_encrypted INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT,
        synced_at TEXT,
        sync_status TEXT NOT NULL DEFAULT 'PENDING',
        server_record_id TEXT,
        person_record_id TEXT,
        error_code TEXT,
        error_message TEXT,
        retry_count INTEGER NOT NULL DEFAULT 0,
        next_retry_at TEXT
      )
    ''');
    await db.execute(
      'CREATE INDEX IF NOT EXISTS idx_offline_drafts_agent_status ON offline_drafts (agent_user_id, sync_status)',
    );

    // 2. Per-agent synchronization metadata (last successful sync timestamps)
    await db.execute('''
      CREATE TABLE sync_metadata (
        agent_user_id TEXT PRIMARY KEY,
        last_synced_at TEXT,
        last_pull_at TEXT
      )
    ''');

    // 3. Cached Ed25519 Public Keys for offline roadside verification
    await db.execute('''
      CREATE TABLE public_keys (
        key_id TEXT PRIMARY KEY,
        algorithm TEXT NOT NULL,
        public_key_pem TEXT NOT NULL,
        valid_from TEXT,
        cached_at TEXT NOT NULL
      )
    ''');

    // 4. Local Revocation Blacklist Snapshot
    await db.execute('''
      CREATE TABLE revocations (
        credential_id TEXT PRIMARY KEY,
        credential_type TEXT NOT NULL,
        revocation_reason TEXT NOT NULL,
        revoked_at TEXT NOT NULL
      )
    ''');

    // 5. Inspection Audit Log
    await db.execute('''
      CREATE TABLE inspection_logs (
        id TEXT PRIMARY KEY,
        scanned_qr TEXT NOT NULL,
        result TEXT NOT NULL,
        reason TEXT,
        timestamp TEXT NOT NULL,
        latitude REAL,
        longitude REAL
      )
    ''');

    // 6. Cached Field Assignments (Phase 6)
    await db.execute('''
      CREATE TABLE field_assignments (
        id TEXT PRIMARY KEY,
        reference TEXT NOT NULL,
        title TEXT NOT NULL,
        commune_id TEXT NOT NULL,
        location_name TEXT NOT NULL,
        latitude REAL,
        longitude REAL,
        assigned_user_id TEXT,
        start_date TEXT,
        end_date TEXT,
        target_people INTEGER NOT NULL DEFAULT 0,
        target_vehicles INTEGER NOT NULL DEFAULT 0,
        instructions TEXT,
        status TEXT NOT NULL DEFAULT 'ASSIGNED',
        assigned_agents_json TEXT
      )
    ''');

    // 7. Cached Transport Unions / Syndicats
    await db.execute('''
      CREATE TABLE cached_unions (
        id TEXT PRIMARY KEY,
        code TEXT NOT NULL,
        name TEXT NOT NULL,
        registration_number TEXT,
        status TEXT NOT NULL DEFAULT 'ACTIF',
        commune_id TEXT,
        cached_at TEXT NOT NULL
      )
    ''');

    // 8. Cached Owners, Drivers & Transport Lines for instant offline reference loading
    await db.execute('''
      CREATE TABLE cached_owners (
        id TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        nin TEXT,
        phone_number TEXT,
        cached_at TEXT NOT NULL
      )
    ''');
    await db.execute('''
      CREATE TABLE cached_drivers (
        id TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        nin TEXT,
        driving_license_number TEXT,
        cached_at TEXT NOT NULL
      )
    ''');
    await db.execute('''
      CREATE TABLE cached_lines (
        id TEXT PRIMARY KEY,
        code TEXT,
        name TEXT NOT NULL,
        cached_at TEXT NOT NULL
      )
    ''');
  }

  Future _upgradeDB(Database db, int oldVersion, int newVersion) async {
    if (oldVersion < 2) {
      await db.execute(
        "ALTER TABLE offline_drafts ADD COLUMN agent_user_id TEXT NOT NULL DEFAULT 'legacy'",
      );
      await db.execute(
        'ALTER TABLE offline_drafts ADD COLUMN is_encrypted INTEGER NOT NULL DEFAULT 0',
      );
    }
    if (oldVersion < 3) {
      final alterStatements = [
        'ALTER TABLE offline_drafts ADD COLUMN agent_name TEXT',
        'ALTER TABLE offline_drafts ADD COLUMN updated_at TEXT',
        'ALTER TABLE offline_drafts ADD COLUMN synced_at TEXT',
        'ALTER TABLE offline_drafts ADD COLUMN server_record_id TEXT',
        'ALTER TABLE offline_drafts ADD COLUMN person_record_id TEXT',
        'ALTER TABLE offline_drafts ADD COLUMN error_code TEXT',
        'ALTER TABLE offline_drafts ADD COLUMN error_message TEXT',
        'ALTER TABLE offline_drafts ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0',
      ];
      for (final stmt in alterStatements) {
        try {
          await db.execute(stmt);
        } catch (_) {
          // Column may already exist
        }
      }
      await db.execute('''
        CREATE TABLE IF NOT EXISTS sync_metadata (
          agent_user_id TEXT PRIMARY KEY,
          last_synced_at TEXT,
          last_pull_at TEXT
        )
      ''');
    }
    if (oldVersion < 4) {
      await db.execute('''
        CREATE TABLE IF NOT EXISTS field_assignments (
          id TEXT PRIMARY KEY,
          reference TEXT NOT NULL,
          title TEXT NOT NULL,
          commune_id TEXT NOT NULL,
          location_name TEXT NOT NULL,
          latitude REAL,
          longitude REAL,
          assigned_user_id TEXT,
          start_date TEXT,
          end_date TEXT,
          target_people INTEGER NOT NULL DEFAULT 0,
          target_vehicles INTEGER NOT NULL DEFAULT 0,
          instructions TEXT,
          status TEXT NOT NULL DEFAULT 'ASSIGNED'
        )
      ''');
    }
    if (oldVersion < 5) {
      await db.execute('''
        CREATE TABLE IF NOT EXISTS cached_unions (
          id TEXT PRIMARY KEY,
          code TEXT NOT NULL,
          name TEXT NOT NULL,
          registration_number TEXT,
          status TEXT NOT NULL DEFAULT 'ACTIF',
          commune_id TEXT,
          cached_at TEXT NOT NULL
        )
      ''');
    }
    if (oldVersion < 6) {
      try {
        await db.execute(
          'ALTER TABLE field_assignments ADD COLUMN assigned_agents_json TEXT',
        );
      } catch (_) {}
    }
    if (oldVersion < 7) {
      try {
        await db.execute(
          'ALTER TABLE offline_drafts ADD COLUMN next_retry_at TEXT',
        );
      } catch (_) {}
      try {
        await db.execute(
          'CREATE INDEX IF NOT EXISTS idx_offline_drafts_agent_status ON offline_drafts (agent_user_id, sync_status)',
        );
      } catch (_) {}
      await db.execute('''
        CREATE TABLE IF NOT EXISTS cached_owners (
          id TEXT PRIMARY KEY,
          label TEXT NOT NULL,
          nin TEXT,
          phone_number TEXT,
          cached_at TEXT NOT NULL
        )
      ''');
      await db.execute('''
        CREATE TABLE IF NOT EXISTS cached_drivers (
          id TEXT PRIMARY KEY,
          label TEXT NOT NULL,
          nin TEXT,
          driving_license_number TEXT,
          cached_at TEXT NOT NULL
        )
      ''');
      await db.execute('''
        CREATE TABLE IF NOT EXISTS cached_lines (
          id TEXT PRIMARY KEY,
          code TEXT,
          name TEXT NOT NULL,
          cached_at TEXT NOT NULL
        )
      ''');
    }
  }

  /// Inserts an encrypted draft strictly bound to [agentUserId].
  /// Never overwrites or discards unsynchronized records from other agents.
  Future<int> insertDraft({
    required String clientId,
    required String agentUserId,
    String? agentName,
    required String entityType,
    required String payloadJson,
    String? createdAt,
  }) async {
    final encryptedPayload = await LocalCryptoService.encryptPayload(
      payloadJson,
      agentUserId: agentUserId,
    );

    final nowIso = (createdAt != null && createdAt.trim().isNotEmpty)
        ? (DateTime.tryParse(createdAt.trim())?.toUtc().toIso8601String() ??
            createdAt.trim())
        : DateTime.now().toUtc().toIso8601String();
    final row = <String, dynamic>{
      'client_id': clientId,
      'agent_user_id': agentUserId,
      'agent_name': agentName,
      'entity_type': entityType.toUpperCase(),
      'payload_json': encryptedPayload,
      'is_encrypted': 1,
      'created_at': nowIso,
      'updated_at': nowIso,
      'synced_at': null,
      'sync_status': 'PENDING',
      'server_record_id': null,
      'person_record_id': null,
      'error_code': null,
      'error_message': null,
      'retry_count': 0,
      'next_retry_at': null,
    };

    if (_useInMemoryTestStore) {
      _memoryDrafts.removeWhere((d) => d['client_id'] == clientId);
      _memoryDrafts.add(row);
      return 1;
    }

    final db = await instance.database;
    return await db.transaction((txn) async {
      return await txn.insert(
        'offline_drafts',
        row,
        conflictAlgorithm: ConflictAlgorithm.replace,
      );
    });
  }

  /// Updates the encrypted payload of an existing draft (e.g., to resolve a conflict)
  /// while preserving its `client_id`, `created_at`, and agent ownership.
  Future<int> updateDraftPayload({
    required String clientId,
    required String agentUserId,
    required String payloadJson,
    bool resetToPending = true,
  }) async {
    final encryptedPayload = await LocalCryptoService.encryptPayload(
      payloadJson,
      agentUserId: agentUserId,
    );
    final nowIso = DateTime.now().toIso8601String();

    if (_useInMemoryTestStore) {
      for (final d in _memoryDrafts) {
        if (d['client_id'] == clientId && d['agent_user_id'] == agentUserId) {
          d['payload_json'] = encryptedPayload;
          d['updated_at'] = nowIso;
          if (resetToPending) {
            d['sync_status'] = 'PENDING';
            d['error_code'] = null;
            d['error_message'] = null;
          }
          return 1;
        }
      }
      return 0;
    }

    final db = await instance.database;
    return await db.update(
      'offline_drafts',
      {
        'payload_json': encryptedPayload,
        'updated_at': nowIso,
        if (resetToPending) ...{
          'sync_status': 'PENDING',
          'error_code': null,
          'error_message': null,
        },
      },
      where: 'client_id = ? AND agent_user_id = ?',
      whereArgs: [clientId, agentUserId],
    );
  }

  /// Returns raw stored rows in SQLite (used by security tests to verify ciphertext at rest).
  Future<List<Map<String, dynamic>>> getRawDraftRowsForTest() async {
    if (_useInMemoryTestStore) {
      return List<Map<String, dynamic>>.from(_memoryDrafts);
    }
    final db = await instance.database;
    return await db.query('offline_drafts');
  }

  Future<List<Map<String, dynamic>>> _decryptAgentRows(
    List<Map<String, dynamic>> rows,
    String agentUserId,
  ) async {
    final decryptedRows = <Map<String, dynamic>>[];
    for (final row in rows) {
      try {
        final storedPayload = row['payload_json'] as String;
        final isEncrypted = (row['is_encrypted'] as int? ?? 1) == 1;
        final clearJson = isEncrypted
            ? await LocalCryptoService.decryptPayload(
                storedPayload,
                agentUserId: agentUserId,
              )
            : storedPayload;

        decryptedRows.add({
          ...row,
          'sync_status': normalizeStatus(row['sync_status']?.toString()),
          'payload_json': clearJson,
        });
      } catch (_) {
        // Skip records that fail authenticated decryption for this agentUserId
      }
    }
    return decryptedRows;
  }

  /// Retrieves and decrypts pending drafts belonging ONLY to [agentUserId],
  /// sorted in relationship order: OWNER -> DRIVER -> VEHICLE -> DOCUMENT.
  Future<List<Map<String, dynamic>>> getPendingSyncDrafts({
    required String agentUserId,
  }) async {
    List<Map<String, dynamic>> rows;

    if (_useInMemoryTestStore) {
      rows = _memoryDrafts
          .where(
            (d) =>
                (d['sync_status'] == 'PENDING' || d['sync_status'] == 'QUEUED') &&
                d['agent_user_id'] == agentUserId,
          )
          .toList();
    } else {
      final db = await instance.database;
      rows = await db.query(
        'offline_drafts',
        where: "sync_status IN ('PENDING', 'QUEUED') AND agent_user_id = ?",
        whereArgs: [agentUserId],
        orderBy: 'created_at ASC',
      );
    }

    final decrypted = await _decryptAgentRows(rows, agentUserId);
    decrypted.sort((a, b) {
      final pA = _entityPriority((a['entity_type'] ?? '').toString());
      final pB = _entityPriority((b['entity_type'] ?? '').toString());
      if (pA != pB) return pA - pB;
      return (a['created_at'] ?? '')
          .toString()
          .compareTo((b['created_at'] ?? '').toString());
    });
    return decrypted;
  }

  /// Retrieves and decrypts ALL drafts (PENDING, SYNCING, SYNCED, CONFLICT, FAILED)
  /// belonging ONLY to [agentUserId] for the Synchronization Management Screen.
  Future<List<Map<String, dynamic>>> getAllDraftsForAgent({
    required String agentUserId,
    String? statusFilter,
  }) async {
    List<Map<String, dynamic>> rows;

    if (_useInMemoryTestStore) {
      rows = _memoryDrafts
          .where((d) => d['agent_user_id'] == agentUserId)
          .toList();
    } else {
      final db = await instance.database;
      rows = await db.query(
        'offline_drafts',
        where: 'agent_user_id = ?',
        whereArgs: [agentUserId],
        orderBy: 'created_at DESC',
      );
    }

    final decrypted = await _decryptAgentRows(rows, agentUserId);
    decrypted.sort(
      (a, b) => (b['created_at'] ?? '')
          .toString()
          .compareTo((a['created_at'] ?? '').toString()),
    );

    if (statusFilter != null && statusFilter.isNotEmpty && statusFilter != 'ALL') {
      final normalizedTarget = normalizeStatus(statusFilter);
      return decrypted
          .where((d) => normalizeStatus(d['sync_status']?.toString()) == normalizedTarget)
          .toList();
    }
    return decrypted;
  }

  /// Recovers any records stuck in 'SYNCING' after an unexpected app crash or network drop.
  Future<int> recoverInterruptedSyncingDrafts({required String agentUserId}) async {
    final nowIso = DateTime.now().toIso8601String();
    if (_useInMemoryTestStore) {
      int count = 0;
      for (final d in _memoryDrafts) {
        if (d['agent_user_id'] == agentUserId && d['sync_status'] == 'SYNCING') {
          d['sync_status'] = 'PENDING';
          d['updated_at'] = nowIso;
          count++;
        }
      }
      return count;
    }

    final db = await instance.database;
    return await db.update(
      'offline_drafts',
      {
        'sync_status': 'PENDING',
        'updated_at': nowIso,
      },
      where: "agent_user_id = ? AND sync_status = 'SYNCING'",
      whereArgs: [agentUserId],
    );
  }

  Future<int> markDraftSyncing(String clientId) async {
    final nowIso = DateTime.now().toIso8601String();
    if (_useInMemoryTestStore) {
      for (final d in _memoryDrafts) {
        if (d['client_id'] == clientId) {
          d['sync_status'] = 'SYNCING';
          d['updated_at'] = nowIso;
          return 1;
        }
      }
      return 0;
    }

    final db = await instance.database;
    return await db.update(
      'offline_drafts',
      {
        'sync_status': 'SYNCING',
        'updated_at': nowIso,
      },
      where: 'client_id = ?',
      whereArgs: [clientId],
    );
  }

  Future<int> markDraftSynced(
    String clientId, {
    String? serverRecordId,
    String? personRecordId,
    String? syncedAt,
  }) async {
    final nowIso = syncedAt ?? DateTime.now().toIso8601String();
    if (_useInMemoryTestStore) {
      for (final d in _memoryDrafts) {
        if (d['client_id'] == clientId) {
          d['sync_status'] = 'SYNCED';
          d['synced_at'] = nowIso;
          d['updated_at'] = nowIso;
          if (serverRecordId != null) d['server_record_id'] = serverRecordId;
          if (personRecordId != null) d['person_record_id'] = personRecordId;
          d['error_code'] = null;
          d['error_message'] = null;
          d['next_retry_at'] = null;
          return 1;
        }
      }
      return 0;
    }

    final db = await instance.database;
    return await db.update(
      'offline_drafts',
      {
        'sync_status': 'SYNCED',
        'synced_at': nowIso,
        'updated_at': nowIso,
        if (serverRecordId != null) 'server_record_id': serverRecordId,
        if (personRecordId != null) 'person_record_id': personRecordId,
        'error_code': null,
        'error_message': null,
        'next_retry_at': null,
      },
      where: 'client_id = ?',
      whereArgs: [clientId],
    );
  }

  Future<int> markDraftConflict({
    required String clientId,
    required String conflictCode,
    required String message,
    String? serverRecordId,
  }) async {
    final nowIso = DateTime.now().toIso8601String();
    if (_useInMemoryTestStore) {
      for (final d in _memoryDrafts) {
        if (d['client_id'] == clientId) {
          d['sync_status'] = 'CONFLICT';
          d['updated_at'] = nowIso;
          d['error_code'] = conflictCode;
          d['error_message'] = message;
          if (serverRecordId != null) d['server_record_id'] = serverRecordId;
          d['retry_count'] = ((d['retry_count'] as int?) ?? 0) + 1;
          d['next_retry_at'] = null;
          return 1;
        }
      }
      return 0;
    }

    final db = await instance.database;
    return await db.rawUpdate(
      '''
      UPDATE offline_drafts
      SET sync_status = 'CONFLICT',
          updated_at = ?,
          error_code = ?,
          error_message = ?,
          server_record_id = COALESCE(?, server_record_id),
          retry_count = COALESCE(retry_count, 0) + 1,
          next_retry_at = NULL
      WHERE client_id = ?
      ''',
      [nowIso, conflictCode, message, serverRecordId, clientId],
    );
  }

  static int computeBackoffSeconds(int attemptCount) {
    final safeAttempt = attemptCount < 1 ? 1 : attemptCount;
    final shift = safeAttempt - 1 > 6 ? 6 : safeAttempt - 1;
    final seconds = 2 * (1 << shift);
    return seconds > 120 ? 120 : seconds;
  }

  Future<int> markDraftFailed({
    required String clientId,
    required String errorCode,
    required String message,
    bool scheduleBackoff = true,
  }) async {
    final now = DateTime.now();
    final nowIso = now.toIso8601String();
    if (_useInMemoryTestStore) {
      for (final d in _memoryDrafts) {
        if (d['client_id'] == clientId) {
          final nextRetryCount = ((d['retry_count'] as int?) ?? 0) + 1;
          d['sync_status'] = 'FAILED';
          d['updated_at'] = nowIso;
          d['error_code'] = errorCode;
          d['error_message'] = message;
          d['retry_count'] = nextRetryCount;
          d['next_retry_at'] = scheduleBackoff
              ? now.add(Duration(seconds: computeBackoffSeconds(nextRetryCount))).toIso8601String()
              : null;
          return 1;
        }
      }
      return 0;
    }

    final db = await instance.database;
    final existing = await db.query(
      'offline_drafts',
      columns: ['retry_count'],
      where: 'client_id = ?',
      whereArgs: [clientId],
      limit: 1,
    );
    final currentRetries =
        existing.isNotEmpty ? ((existing.first['retry_count'] as int?) ?? 0) : 0;
    final nextRetryCount = currentRetries + 1;
    final nextRetryAtIso = scheduleBackoff
        ? now.add(Duration(seconds: computeBackoffSeconds(nextRetryCount))).toIso8601String()
        : null;

    return await db.update(
      'offline_drafts',
      {
        'sync_status': 'FAILED',
        'updated_at': nowIso,
        'error_code': errorCode,
        'error_message': message,
        'retry_count': nextRetryCount,
        'next_retry_at': nextRetryAtIso,
      },
      where: 'client_id = ?',
      whereArgs: [clientId],
    );
  }

  Future<int> resetDraftForRetry({
    required String clientId,
    required String agentUserId,
  }) async {
    final nowIso = DateTime.now().toIso8601String();
    if (_useInMemoryTestStore) {
      for (final d in _memoryDrafts) {
        if (d['client_id'] == clientId && d['agent_user_id'] == agentUserId) {
          d['sync_status'] = 'PENDING';
          d['updated_at'] = nowIso;
          d['error_code'] = null;
          d['error_message'] = null;
          d['next_retry_at'] = null;
          return 1;
        }
      }
      return 0;
    }

    final db = await instance.database;
    return await db.update(
      'offline_drafts',
      {
        'sync_status': 'PENDING',
        'updated_at': nowIso,
        'error_code': null,
        'error_message': null,
        'next_retry_at': null,
      },
      where: 'client_id = ? AND agent_user_id = ?',
      whereArgs: [clientId, agentUserId],
    );
  }

  /// Looks up a previously resolved PostgreSQL UUID for a clientGeneratedId.
  Future<String?> getResolvedServerId({
    required String clientId,
    required String agentUserId,
  }) async {
    if (_useInMemoryTestStore) {
      for (final d in _memoryDrafts) {
        if (d['client_id'] == clientId && d['agent_user_id'] == agentUserId) {
          return d['server_record_id']?.toString();
        }
      }
      return null;
    }

    final db = await instance.database;
    final rows = await db.query(
      'offline_drafts',
      columns: ['server_record_id'],
      where: 'client_id = ? AND agent_user_id = ?',
      whereArgs: [clientId, agentUserId],
      limit: 1,
    );
    if (rows.isEmpty) return null;
    return rows.first['server_record_id']?.toString();
  }

  /// Looks up a previously resolved PostgreSQL `personId` for an offline DRIVER or OWNER draft.
  Future<String?> getResolvedPersonId({
    required String clientId,
    required String agentUserId,
  }) async {
    if (_useInMemoryTestStore) {
      for (final d in _memoryDrafts) {
        if (d['client_id'] == clientId && d['agent_user_id'] == agentUserId) {
          return d['person_record_id']?.toString();
        }
      }
      return null;
    }

    final db = await instance.database;
    final rows = await db.query(
      'offline_drafts',
      columns: ['person_record_id'],
      where: 'client_id = ? AND agent_user_id = ?',
      whereArgs: [clientId, agentUserId],
      limit: 1,
    );
    if (rows.isEmpty) return null;
    return rows.first['person_record_id']?.toString();
  }

  Future<void> setLastSyncTimestamp({
    required String agentUserId,
    required String timestampIso,
  }) async {
    if (_useInMemoryTestStore) {
      _memorySyncMeta[agentUserId] = {
        ...(_memorySyncMeta[agentUserId] ?? {}),
        'agent_user_id': agentUserId,
        'last_synced_at': timestampIso,
      };
      return;
    }

    final db = await instance.database;
    await db.insert(
      'sync_metadata',
      {
        'agent_user_id': agentUserId,
        'last_synced_at': timestampIso,
      },
      conflictAlgorithm: ConflictAlgorithm.replace,
    );
  }

  Future<String?> getLastSyncTimestamp({required String agentUserId}) async {
    if (_useInMemoryTestStore) {
      return _memorySyncMeta[agentUserId]?['last_synced_at']?.toString();
    }

    final db = await instance.database;
    final rows = await db.query(
      'sync_metadata',
      where: 'agent_user_id = ?',
      whereArgs: [agentUserId],
      limit: 1,
    );
    if (rows.isEmpty) return null;
    return rows.first['last_synced_at']?.toString();
  }

  /// Saves or refreshes trusted Ed25519 public keys in SQLite `public_keys`.
  Future<void> savePublicKeysBatch(List<dynamic> publicKeys) async {
    final nowIso = DateTime.now().toIso8601String();
    if (_useInMemoryTestStore) {
      for (final rawKey in publicKeys) {
        if (rawKey is Map) {
          final keyId = (rawKey['keyId'] ?? rawKey['key_id'])?.toString();
          final pem = (rawKey['publicKeyPem'] ?? rawKey['public_key_pem'])?.toString();
          if (keyId != null && keyId.isNotEmpty && pem != null && pem.isNotEmpty) {
            _memoryPublicKeys[keyId] = {
              'key_id': keyId,
              'algorithm': (rawKey['algorithm'] ?? 'Ed25519').toString(),
              'public_key_pem': pem,
              'valid_from': (rawKey['validFrom'] ?? rawKey['valid_from'])?.toString(),
              'cached_at': (rawKey['cachedAt'] ?? rawKey['cached_at'] ?? nowIso).toString(),
            };
          }
        }
      }
      return;
    }

    final db = await instance.database;
    final batch = db.batch();
    for (final rawKey in publicKeys) {
      if (rawKey is Map) {
        final keyId = (rawKey['keyId'] ?? rawKey['key_id'])?.toString();
        final pem = (rawKey['publicKeyPem'] ?? rawKey['public_key_pem'])?.toString();
        if (keyId != null && keyId.isNotEmpty && pem != null && pem.isNotEmpty) {
          batch.insert(
            'public_keys',
            {
              'key_id': keyId,
              'algorithm': (rawKey['algorithm'] ?? 'Ed25519').toString(),
              'public_key_pem': pem,
              'valid_from': (rawKey['validFrom'] ?? rawKey['valid_from'])?.toString(),
              'cached_at': (rawKey['cachedAt'] ?? rawKey['cached_at'] ?? nowIso).toString(),
            },
            conflictAlgorithm: ConflictAlgorithm.replace,
          );
        }
      }
    }
    await batch.commit(noResult: true);
  }

  /// Retrieves a specific public key by [keyId] from SQLite `public_keys`.
  Future<Map<String, dynamic>?> getPublicKey(String keyId) async {
    if (_useInMemoryTestStore) {
      final found = _memoryPublicKeys[keyId];
      return found != null ? Map<String, dynamic>.from(found) : null;
    }

    final db = await instance.database;
    final rows = await db.query(
      'public_keys',
      where: 'key_id = ?',
      whereArgs: [keyId],
      limit: 1,
    );
    if (rows.isEmpty) return null;
    return Map<String, dynamic>.from(rows.first);
  }

  /// Returns all cached public keys from SQLite `public_keys`.
  Future<List<Map<String, dynamic>>> getAllPublicKeys() async {
    if (_useInMemoryTestStore) {
      return _memoryPublicKeys.values
          .map((e) => Map<String, dynamic>.from(e))
          .toList();
    }

    final db = await instance.database;
    final rows = await db.query('public_keys', orderBy: 'cached_at DESC');
    return rows.map((e) => Map<String, dynamic>.from(e)).toList();
  }

  /// Clears cached public keys (used in tests for unavailable key verification).
  Future<void> clearPublicKeys() async {
    if (_useInMemoryTestStore) {
      _memoryPublicKeys.clear();
      return;
    }
    final db = await instance.database;
    await db.delete('public_keys');
  }

  Future<void> saveRevocationsBatch(
    List<dynamic> revocations, {
    List<dynamic>? activeSerialNumbers,
  }) async {
    final activeSerials = (activeSerialNumbers ?? const [])
        .map((s) => s?.toString().trim() ?? '')
        .where((s) => s.isNotEmpty)
        .toList();

    if (_useInMemoryTestStore) {
      for (final active in activeSerials) {
        _memoryRevocations.remove(active);
      }
      for (final rev in revocations) {
        if (rev is Map) {
          final credId = (rev['credentialId'] ?? rev['credential_id'])?.toString();
          final sigKey = (rev['revokedSignature'] ?? rev['revoked_signature'])?.toString();
          final legacySigKey = (rev['legacySignature'] ?? rev['legacy_signature'])?.toString();
          final serial = (rev['serialNumber'] ?? rev['serial_number'])?.toString();
          final legacySerial = (rev['legacyBadgeNumber'] ?? rev['legacy_badge_number'])?.toString();
          final cType =
              (rev['credentialType'] ?? rev['type'] ?? 'DRIVER_BADGE').toString();
          final reason =
              (rev['reason'] ?? rev['revocationReason'] ?? 'Révoqué').toString();
          final revokedAt =
              (rev['revokedAt'] ?? DateTime.now().toIso8601String()).toString();

          for (final key in {credId, sigKey, legacySigKey, serial, legacySerial}) {
            if (key != null && key.trim().isNotEmpty) {
              _memoryRevocations[key.trim()] = {
                'credential_id': key.trim(),
                'credential_type': cType,
                'revocation_reason': reason,
                'revoked_at': revokedAt,
              };
            }
          }
        }
      }
      return;
    }

    final db = await instance.database;
    final batch = db.batch();
    for (final active in activeSerials) {
      batch.delete('revocations', where: 'credential_id = ?', whereArgs: [active]);
    }
    for (final rev in revocations) {
      if (rev is Map) {
        final credId = (rev['credentialId'] ?? rev['credential_id'])?.toString();
        final sigKey = (rev['revokedSignature'] ?? rev['revoked_signature'])?.toString();
        final legacySigKey = (rev['legacySignature'] ?? rev['legacy_signature'])?.toString();
        final serial = (rev['serialNumber'] ?? rev['serial_number'])?.toString();
        final legacySerial = (rev['legacyBadgeNumber'] ?? rev['legacy_badge_number'])?.toString();
        final cType =
            (rev['credentialType'] ?? rev['type'] ?? 'DRIVER_BADGE').toString();
        final reason =
            (rev['reason'] ?? rev['revocationReason'] ?? 'Révoqué').toString();
        final revokedAt =
            (rev['revokedAt'] ?? DateTime.now().toIso8601String()).toString();

        for (final key in {credId, sigKey, legacySigKey, serial, legacySerial}) {
          if (key != null && key.trim().isNotEmpty) {
            batch.insert(
              'revocations',
              {
                'credential_id': key.trim(),
                'credential_type': cType,
                'revocation_reason': reason,
                'revoked_at': revokedAt,
              },
              conflictAlgorithm: ConflictAlgorithm.replace,
            );
          }
        }
      }
    }
    await batch.commit(noResult: true);
  }

  Future<Map<String, dynamic>?> getRevocationRecord(String credentialId) async {
    final trimmed = credentialId.trim();
    if (_useInMemoryTestStore) {
      final rec = _memoryRevocations[trimmed];
      return rec != null ? Map<String, dynamic>.from(rec) : null;
    }
    final db = await instance.database;
    final result = await db.query(
      'revocations',
      where: 'credential_id = ?',
      whereArgs: [trimmed],
      limit: 1,
    );
    if (result.isEmpty) return null;
    return Map<String, dynamic>.from(result.first);
  }

  Future<int> getRevocationsCount() async {
    if (_useInMemoryTestStore) {
      return _memoryRevocations.length;
    }
    final db = await instance.database;
    final rows = await db.rawQuery('SELECT COUNT(*) AS cnt FROM revocations');
    if (rows.isEmpty) return 0;
    return (rows.first['cnt'] as int?) ?? 0;
  }

  Future<bool> isCredentialRevoked(String credentialId) async {
    final rec = await getRevocationRecord(credentialId);
    return rec != null;
  }

  Future<void> recordInspectionLog({
    required String id,
    required String scannedQr,
    required String result,
    String? reason,
    double? latitude,
    double? longitude,
  }) async {
    final row = <String, dynamic>{
      'id': id,
      'scanned_qr': scannedQr,
      'result': result,
      'reason': reason,
      'timestamp': DateTime.now().toIso8601String(),
      'latitude': latitude,
      'longitude': longitude,
    };
    if (_useInMemoryTestStore) {
      _memoryInspectionLogs.insert(0, row);
      return;
    }
    final db = await instance.database;
    await db.insert(
      'inspection_logs',
      row,
      conflictAlgorithm: ConflictAlgorithm.replace,
    );
  }

  Future<List<Map<String, dynamic>>> getRecentInspectionLogs({int limit = 15}) async {
    if (_useInMemoryTestStore) {
      return _memoryInspectionLogs
          .take(limit)
          .map((e) => Map<String, dynamic>.from(e))
          .toList();
    }
    final db = await instance.database;
    final rows = await db.query(
      'inspection_logs',
      orderBy: 'timestamp DESC',
      limit: limit,
    );
    return rows.map((e) => Map<String, dynamic>.from(e)).toList();
  }

  /// Caches or updates active field assignments received during /sync/pull.
  Future<void> saveFieldAssignmentsBatch(List<dynamic> assignments) async {
    if (_useInMemoryTestStore) {
      for (final raw in assignments) {
        if (raw is Map) {
          final id = (raw['id'] ?? raw['assignmentId'])?.toString();
          if (id != null && id.isNotEmpty) {
            _memoryFieldAssignments[id] = {
              'id': id,
              'reference': (raw['reference'] ?? 'ASN-REF').toString(),
              'title': (raw['title'] ?? 'Mission de terrain').toString(),
              'commune_id': (raw['communeId'] ?? raw['commune_id'] ?? '').toString(),
              'location_name': (raw['locationName'] ?? raw['location_name'] ?? 'Point terrain').toString(),
              'latitude': (raw['latitude'] is num) ? (raw['latitude'] as num).toDouble() : null,
              'longitude': (raw['longitude'] is num) ? (raw['longitude'] as num).toDouble() : null,
              'assigned_user_id': (raw['assignedUserId'] ?? raw['assigned_user_id'])?.toString(),
              'start_date': (raw['startDate'] ?? raw['start_date'])?.toString(),
              'end_date': (raw['endDate'] ?? raw['end_date'])?.toString(),
              'target_people': (raw['targetPeople'] ?? raw['target_people'] ?? 0) is int ? (raw['targetPeople'] ?? raw['target_people']) : 0,
              'target_vehicles': (raw['targetVehicles'] ?? raw['target_vehicles'] ?? 0) is int ? (raw['targetVehicles'] ?? raw['target_vehicles']) : 0,
              'instructions': (raw['instructions'])?.toString(),
              'status': (raw['status'] ?? 'ASSIGNED').toString(),
              'assigned_agents_json': raw['assignedAgents'] != null
                  ? jsonEncode(raw['assignedAgents'])
                  : (raw['assigned_agents_json']?.toString()),
            };
          }
        }
      }
      return;
    }

    final db = await instance.database;
    final batch = db.batch();
    for (final raw in assignments) {
      if (raw is Map) {
        final id = (raw['id'] ?? raw['assignmentId'])?.toString();
        if (id != null && id.isNotEmpty) {
          batch.insert(
            'field_assignments',
            {
              'id': id,
              'reference': (raw['reference'] ?? 'ASN-REF').toString(),
              'title': (raw['title'] ?? 'Mission de terrain').toString(),
              'commune_id': (raw['communeId'] ?? raw['commune_id'] ?? '').toString(),
              'location_name': (raw['locationName'] ?? raw['location_name'] ?? 'Point terrain').toString(),
              'latitude': (raw['latitude'] is num) ? (raw['latitude'] as num).toDouble() : null,
              'longitude': (raw['longitude'] is num) ? (raw['longitude'] as num).toDouble() : null,
              'assigned_user_id': (raw['assignedUserId'] ?? raw['assigned_user_id'])?.toString(),
              'start_date': (raw['startDate'] ?? raw['start_date'])?.toString(),
              'end_date': (raw['endDate'] ?? raw['end_date'])?.toString(),
              'target_people': (raw['targetPeople'] ?? raw['target_people'] ?? 0) is int ? (raw['targetPeople'] ?? raw['target_people']) : 0,
              'target_vehicles': (raw['targetVehicles'] ?? raw['target_vehicles'] ?? 0) is int ? (raw['targetVehicles'] ?? raw['target_vehicles']) : 0,
              'instructions': (raw['instructions'])?.toString(),
              'status': (raw['status'] ?? 'ASSIGNED').toString(),
              'assigned_agents_json': raw['assignedAgents'] != null
                  ? jsonEncode(raw['assignedAgents'])
                  : (raw['assigned_agents_json']?.toString()),
            },
            conflictAlgorithm: ConflictAlgorithm.replace,
          );
        }
      }
    }
    await batch.commit(noResult: true);
  }

  bool _isAgentAssignedToRow(Map<String, dynamic> row, String agentUserId) {
    if (row['assigned_user_id'] == agentUserId) return true;
    final rawJson = row['assigned_agents_json']?.toString();
    if (rawJson != null && rawJson.isNotEmpty) {
      try {
        final decoded = jsonDecode(rawJson);
        if (decoded is List) {
          for (final item in decoded) {
            if (item is Map && item['agentUserId']?.toString() == agentUserId) {
              return true;
            }
          }
        }
      } catch (_) {}
    }
    return false;
  }

  /// Returns cached field assignments assigned to [agentUserId] (as lead or contributor).
  Future<List<Map<String, dynamic>>> getFieldAssignmentsForAgent(String agentUserId) async {
    if (_useInMemoryTestStore) {
      return _memoryFieldAssignments.values
          .where((a) => _isAgentAssignedToRow(a, agentUserId))
          .map((e) => Map<String, dynamic>.from(e))
          .toList();
    }

    final db = await instance.database;
    final rows = await db.query(
      'field_assignments',
      orderBy: 'start_date DESC',
    );
    return rows
        .where((r) => _isAgentAssignedToRow(r, agentUserId))
        .map((e) => Map<String, dynamic>.from(e))
        .toList();
  }

  /// Returns all cached field assignments.
  Future<List<Map<String, dynamic>>> getAllFieldAssignments() async {
    if (_useInMemoryTestStore) {
      return _memoryFieldAssignments.values
          .map((e) => Map<String, dynamic>.from(e))
          .toList();
    }

    final db = await instance.database;
    final rows = await db.query('field_assignments', orderBy: 'start_date DESC');
    return rows.map((e) => Map<String, dynamic>.from(e)).toList();
  }

  /// Returns total count of cached field assignments.
  Future<int> getFieldAssignmentsCount() async {
    if (_useInMemoryTestStore) {
      return _memoryFieldAssignments.length;
    }
    final db = await instance.database;
    final rows = await db.rawQuery('SELECT COUNT(*) AS cnt FROM field_assignments');
    if (rows.isEmpty) return 0;
    return (rows.first['cnt'] as int?) ?? 0;
  }

  /// Caches or updates transport unions received from /sync/pull or API.
  Future<void> saveUnionsBatch(List<dynamic> unions) async {
    final nowIso = DateTime.now().toIso8601String();
    if (_useInMemoryTestStore) {
      for (final raw in unions) {
        if (raw is Map) {
          final id = (raw['id'] ?? raw['unionId'])?.toString();
          if (id != null && id.isNotEmpty) {
            _memoryCachedUnions[id] = {
              'id': id,
              'code': (raw['code'] ?? 'SYN').toString(),
              'name': (raw['name'] ?? 'Syndicat').toString(),
              'registration_number': raw['registrationNumber']?.toString() ?? raw['registration_number']?.toString(),
              'status': (raw['status'] ?? 'ACTIF').toString(),
              'commune_id': (raw['communeId'] ?? raw['commune_id'])?.toString(),
              'cached_at': nowIso,
            };
          }
        }
      }
      return;
    }

    final db = await instance.database;
    final batch = db.batch();
    for (final raw in unions) {
      if (raw is Map) {
        final id = (raw['id'] ?? raw['unionId'])?.toString();
        if (id != null && id.isNotEmpty) {
          batch.insert(
            'cached_unions',
            {
              'id': id,
              'code': (raw['code'] ?? 'SYN').toString(),
              'name': (raw['name'] ?? 'Syndicat').toString(),
              'registration_number': raw['registrationNumber']?.toString() ?? raw['registration_number']?.toString(),
              'status': (raw['status'] ?? 'ACTIF').toString(),
              'commune_id': (raw['communeId'] ?? raw['commune_id'])?.toString(),
              'cached_at': nowIso,
            },
            conflictAlgorithm: ConflictAlgorithm.replace,
          );
        }
      }
    }
    await batch.commit(noResult: true);
  }

  /// Retrieves all cached transport unions for offline selection.
  Future<List<Map<String, dynamic>>> getCachedUnions() async {
    if (_useInMemoryTestStore) {
      return _memoryCachedUnions.values
          .map((e) => Map<String, dynamic>.from(e))
          .toList()
        ..sort((a, b) => (a['code'] ?? '').toString().compareTo((b['code'] ?? '').toString()));
    }

    final db = await instance.database;
    final rows = await db.query(
      'cached_unions',
      where: "status != 'REJETE'",
      orderBy: 'code ASC',
    );
    return rows.map((e) => Map<String, dynamic>.from(e)).toList();
  }

  /// Returns total count of cached unions.
  Future<int> getCachedUnionsCount() async {
    if (_useInMemoryTestStore) {
      return _memoryCachedUnions.length;
    }
    final db = await instance.database;
    final rows = await db.rawQuery('SELECT COUNT(*) AS cnt FROM cached_unions');
    if (rows.isEmpty) return 0;
    return (rows.first['cnt'] as int?) ?? 0;
  }

  /// Checks whether any encrypted draft rows exist in SQLite/memory store.
  Future<bool> hasAnyEncryptedDrafts() async {
    if (_useInMemoryTestStore) {
      return _memoryDrafts.any((d) => (d['is_encrypted'] as int? ?? 0) == 1);
    }
    final db = await instance.database;
    final rows = await db.rawQuery(
      'SELECT COUNT(*) AS cnt FROM offline_drafts WHERE is_encrypted = 1',
    );
    if (rows.isEmpty) return false;
    return ((rows.first['cnt'] as int?) ?? 0) > 0;
  }

  /// Returns fast counts per normalized sync status without decrypting payload blobs.
  Future<Map<String, int>> getSyncStatusCounts({
    required String agentUserId,
  }) async {
    final counts = <String, int>{
      'PENDING': 0,
      'SYNCING': 0,
      'SYNCED': 0,
      'CONFLICT': 0,
      'FAILED': 0,
      'TOTAL': 0,
    };

    if (_useInMemoryTestStore) {
      for (final d in _memoryDrafts) {
        if (d['agent_user_id'] == agentUserId) {
          final norm = normalizeStatus(d['sync_status']?.toString());
          counts[norm] = (counts[norm] ?? 0) + 1;
          counts['TOTAL'] = (counts['TOTAL'] ?? 0) + 1;
        }
      }
      return counts;
    }

    final db = await instance.database;
    final rows = await db.rawQuery(
      'SELECT sync_status, COUNT(*) AS cnt FROM offline_drafts WHERE agent_user_id = ? GROUP BY sync_status',
      [agentUserId],
    );
    for (final row in rows) {
      final norm = normalizeStatus(row['sync_status']?.toString());
      final cnt = (row['cnt'] as int?) ?? 0;
      counts[norm] = (counts[norm] ?? 0) + cnt;
      counts['TOTAL'] = (counts['TOTAL'] ?? 0) + cnt;
    }
    return counts;
  }

  /// Returns count of drafts awaiting or requiring sync action (`PENDING + SYNCING + FAILED + CONFLICT`).
  Future<int> getActionableQueueCount({required String agentUserId}) async {
    final counts = await getSyncStatusCounts(agentUserId: agentUserId);
    return (counts['PENDING'] ?? 0) +
        (counts['SYNCING'] ?? 0) +
        (counts['FAILED'] ?? 0) +
        (counts['CONFLICT'] ?? 0);
  }

  /// Retrieves lightweight status metadata rows without decrypting photo payloads.
  Future<List<Map<String, dynamic>>> getDraftsMetadataForAgent({
    required String agentUserId,
  }) async {
    if (_useInMemoryTestStore) {
      return _memoryDrafts
          .where((d) => d['agent_user_id'] == agentUserId)
          .map((d) => {
                'client_id': d['client_id'],
                'entity_type': d['entity_type'],
                'sync_status': normalizeStatus(d['sync_status']?.toString()),
                'server_record_id': d['server_record_id'],
                'person_record_id': d['person_record_id'],
                'error_code': d['error_code'],
                'error_message': d['error_message'],
                'retry_count': d['retry_count'] ?? 0,
                'next_retry_at': d['next_retry_at'],
                'created_at': d['created_at'],
                'updated_at': d['updated_at'],
                'synced_at': d['synced_at'],
              })
          .toList();
    }

    final db = await instance.database;
    final rows = await db.query(
      'offline_drafts',
      columns: [
        'client_id',
        'entity_type',
        'sync_status',
        'server_record_id',
        'person_record_id',
        'error_code',
        'error_message',
        'retry_count',
        'next_retry_at',
        'created_at',
        'updated_at',
        'synced_at',
      ],
      where: 'agent_user_id = ?',
      whereArgs: [agentUserId],
      orderBy: 'created_at ASC',
    );
    return rows
        .map((r) => {
              ...r,
              'sync_status': normalizeStatus(r['sync_status']?.toString()),
            })
        .toList();
  }

  /// Retrieves locally saved OWNER/DRIVER/UNION drafts (including already SYNCED ones)
  /// so offline vehicle/driver enrollment still has access to offline-created parents.
  Future<List<Map<String, dynamic>>> getLocallyStoredReferenceDrafts({
    required String agentUserId,
  }) async {
    List<Map<String, dynamic>> rows;
    if (_useInMemoryTestStore) {
      rows = _memoryDrafts
          .where((d) =>
              d['agent_user_id'] == agentUserId &&
              d['sync_status'] != 'CONFLICT' &&
              (d['entity_type'] == 'OWNER' ||
                  d['entity_type'] == 'DRIVER' ||
                  d['entity_type'] == 'UNION' ||
                  d['entity_type'] == 'TRANSPORT_UNION'))
          .toList();
    } else {
      final db = await instance.database;
      rows = await db.query(
        'offline_drafts',
        where:
            "agent_user_id = ? AND sync_status != 'CONFLICT' AND entity_type IN ('OWNER', 'DRIVER', 'UNION', 'TRANSPORT_UNION')",
        whereArgs: [agentUserId],
        orderBy: 'created_at DESC',
      );
    }
    return await _decryptAgentRows(rows, agentUserId);
  }

  /// Atomically caches server owners, drivers, transport lines, and unions in SQLite.
  Future<void> saveReferenceCatalogCache({
    List<Map<String, dynamic>>? owners,
    List<Map<String, dynamic>>? drivers,
    List<Map<String, dynamic>>? lines,
    List<Map<String, dynamic>>? unions,
  }) async {
    final nowIso = DateTime.now().toIso8601String();
    if (_useInMemoryTestStore) {
      if (owners != null) {
        for (final o in owners) {
          final id = o['id']?.toString();
          if (id != null && id.isNotEmpty) {
            _memoryCachedOwners[id] = {
              'id': id,
              'label': (o['label'] ?? '').toString(),
              'nin': o['nin']?.toString(),
              'phone_number': o['phoneNumber']?.toString(),
              'cached_at': nowIso,
            };
          }
        }
      }
      if (drivers != null) {
        for (final d in drivers) {
          final id = d['id']?.toString();
          if (id != null && id.isNotEmpty) {
            _memoryCachedDrivers[id] = {
              'id': id,
              'label': (d['label'] ?? '').toString(),
              'nin': d['nin']?.toString(),
              'driving_license_number': d['drivingLicenseNumber']?.toString(),
              'cached_at': nowIso,
            };
          }
        }
      }
      if (lines != null) {
        for (final l in lines) {
          final id = l['id']?.toString();
          if (id != null && id.isNotEmpty) {
            _memoryCachedLines[id] = {
              'id': id,
              'code': l['code']?.toString(),
              'name': (l['name'] ?? '').toString(),
              'cached_at': nowIso,
            };
          }
        }
      }
      if (unions != null) {
        await saveUnionsBatch(unions);
      }
      return;
    }

    final db = await instance.database;
    await db.transaction((txn) async {
      final batch = txn.batch();
      if (owners != null) {
        for (final o in owners) {
          final id = o['id']?.toString();
          if (id != null && id.isNotEmpty) {
            batch.insert(
              'cached_owners',
              {
                'id': id,
                'label': (o['label'] ?? '').toString(),
                'nin': o['nin']?.toString(),
                'phone_number': o['phoneNumber']?.toString(),
                'cached_at': nowIso,
              },
              conflictAlgorithm: ConflictAlgorithm.replace,
            );
          }
        }
      }
      if (drivers != null) {
        for (final d in drivers) {
          final id = d['id']?.toString();
          if (id != null && id.isNotEmpty) {
            batch.insert(
              'cached_drivers',
              {
                'id': id,
                'label': (d['label'] ?? '').toString(),
                'nin': d['nin']?.toString(),
                'driving_license_number': d['drivingLicenseNumber']?.toString(),
                'cached_at': nowIso,
              },
              conflictAlgorithm: ConflictAlgorithm.replace,
            );
          }
        }
      }
      if (lines != null) {
        for (final l in lines) {
          final id = l['id']?.toString();
          if (id != null && id.isNotEmpty) {
            batch.insert(
              'cached_lines',
              {
                'id': id,
                'code': l['code']?.toString(),
                'name': (l['name'] ?? '').toString(),
                'cached_at': nowIso,
              },
              conflictAlgorithm: ConflictAlgorithm.replace,
            );
          }
        }
      }
      if (unions != null) {
        for (final raw in unions) {
          final id = (raw['id'] ?? raw['unionId'])?.toString();
          if (id != null && id.isNotEmpty) {
            batch.insert(
              'cached_unions',
              {
                'id': id,
                'code': (raw['code'] ?? 'SYN').toString(),
                'name': (raw['name'] ?? 'Syndicat').toString(),
                'registration_number':
                    raw['registrationNumber']?.toString() ?? raw['registration_number']?.toString(),
                'status': (raw['status'] ?? 'ACTIF').toString(),
                'commune_id': (raw['communeId'] ?? raw['commune_id'])?.toString(),
                'cached_at': nowIso,
              },
              conflictAlgorithm: ConflictAlgorithm.replace,
            );
          }
        }
      }
      await batch.commit(noResult: true);
    });
  }

  Future<List<Map<String, dynamic>>> getCachedOwners() async {
    if (_useInMemoryTestStore) {
      return _memoryCachedOwners.values.map((e) => Map<String, dynamic>.from(e)).toList();
    }
    final db = await instance.database;
    final rows = await db.query('cached_owners', orderBy: 'cached_at DESC', limit: 100);
    return rows.map((e) => Map<String, dynamic>.from(e)).toList();
  }

  Future<List<Map<String, dynamic>>> getCachedDrivers() async {
    if (_useInMemoryTestStore) {
      return _memoryCachedDrivers.values.map((e) => Map<String, dynamic>.from(e)).toList();
    }
    final db = await instance.database;
    final rows = await db.query('cached_drivers', orderBy: 'cached_at DESC', limit: 100);
    return rows.map((e) => Map<String, dynamic>.from(e)).toList();
  }

  Future<List<Map<String, dynamic>>> getCachedLines() async {
    if (_useInMemoryTestStore) {
      return _memoryCachedLines.values.map((e) => Map<String, dynamic>.from(e)).toList();
    }
    final db = await instance.database;
    final rows = await db.query('cached_lines', orderBy: 'code ASC');
    return rows.map((e) => Map<String, dynamic>.from(e)).toList();
  }

  /// Strips embedded binary data URIs and masks 9+ digit sequences (phones / NIN)
  /// before queue telemetry ever leaves the device.
  static String sanitizeTelemetryText(String? raw, {int maxLen = 160}) {
    if (raw == null || raw.isEmpty) return '';
    var text = raw.replaceAll(
      RegExp(r'data:[a-z0-9/+.-]+;base64,[A-Za-z0-9+/=]+', caseSensitive: false),
      '[DOCUMENT_BINAIRE]',
    );
    text = text.replaceAllMapped(
      RegExp(r'\b(\d{3})\d{3,8}(\d{2})\b'),
      (m) => '${m.group(1)}***${m.group(2)}',
    );
    text = text.trim();
    if (text.length > maxLen) {
      text = text.substring(0, maxLen);
    }
    return text;
  }

  /// Builds a privacy-safe metadata-only queue snapshot strictly isolated to [agentUserId].
  /// Never exposes raw NIN, raw phone numbers, or Base64 photo bytes.
  Future<List<Map<String, dynamic>>> buildSafeQueueTelemetry({
    required String agentUserId,
  }) async {
    final rows = await getAllDraftsForAgent(agentUserId: agentUserId);
    final items = <Map<String, dynamic>>[];

    for (final row in rows.take(200)) {
      final clientId = row['client_id']?.toString() ?? '';
      if (clientId.isEmpty) continue;
      final entityType = (row['entity_type'] ?? 'DRIVER').toString().toUpperCase();
      final statusRaw = normalizeStatus(row['sync_status']?.toString());
      final localStatus = const {'PENDING', 'SYNCING', 'FAILED', 'CONFLICT', 'SYNCED'}.contains(statusRaw)
          ? statusRaw
          : 'PENDING';

      Map<String, dynamic> payload = {};
      try {
        payload = jsonDecode((row['payload_json'] ?? '{}').toString()) as Map<String, dynamic>;
      } catch (_) {}

      String rawLabel;
      if (entityType == 'DRIVER' || entityType == 'OWNER') {
        final fullName = '${payload['firstName'] ?? ''} ${payload['lastName'] ?? ''}'.trim();
        rawLabel = fullName.isNotEmpty ? fullName : entityType;
      } else if (entityType == 'VEHICLE') {
        rawLabel = '${payload['plateNumber'] ?? ''} ${payload['vehicleType'] ?? ''}'.trim();
        if (rawLabel.isEmpty) rawLabel = 'Véhicule';
      } else if (entityType == 'UNION' || entityType == 'TRANSPORT_UNION') {
        rawLabel = (payload['name'] ?? payload['code'] ?? 'Syndicat').toString();
      } else if (entityType == 'DOCUMENT') {
        rawLabel = (payload['originalName'] ?? payload['category'] ?? 'Document').toString();
      } else {
        rawLabel = (payload['reference'] ?? payload['title'] ?? entityType).toString();
      }

      final displayLabel = sanitizeTelemetryText(rawLabel, maxLen: 160);
      final communeName = sanitizeTelemetryText(
        (payload['communeName'] ?? payload['commune'])?.toString(),
        maxLen: 80,
      );

      String? parentClientMutationId;
      for (final depKey in const [
        'unionClientGeneratedId',
        'ownerClientGeneratedId',
        'driverClientGeneratedId',
        'personClientGeneratedId',
        'vehicleClientGeneratedId',
      ]) {
        final candidate = payload[depKey]?.toString().trim();
        if (candidate != null && candidate.isNotEmpty) {
          parentClientMutationId = candidate;
          break;
        }
      }

      int docsCount = 0;
      bool hasPhotos = false;
      for (final listKey in const ['documents', 'evidencePhotos', 'photos']) {
        final docs = payload[listKey];
        if (docs is List && docs.isNotEmpty) {
          docsCount += docs.length;
          for (final d in docs) {
            if (d is Map && ((d['base64Data'] ?? '').toString().isNotEmpty || (d['fileUrl'] ?? '').toString().isNotEmpty)) {
              hasPhotos = true;
            }
          }
        }
      }
      if (entityType == 'DOCUMENT') {
        docsCount = docsCount > 0 ? docsCount : 1;
        hasPhotos = hasPhotos || (payload['base64Data'] ?? '').toString().isNotEmpty;
      }

      final safeErr = sanitizeTelemetryText(row['error_message']?.toString(), maxLen: 240);

      items.add({
        'clientGeneratedId': clientId,
        'entityType': entityType,
        'localStatus': localStatus,
        'displayLabel': displayLabel.isNotEmpty ? displayLabel : entityType,
        'communeName': communeName.isNotEmpty ? communeName : null,
        'parentClientMutationId': parentClientMutationId,
        'documentsCount': docsCount,
        'hasPhotos': hasPhotos,
        'retryCount': (row['retry_count'] as int?) ?? 0,
        'errorCode': row['error_code']?.toString(),
        'errorMessage': safeErr.isNotEmpty ? safeErr : null,
        'conflictCode': row['error_code']?.toString() == 'SYNC_CONFLICT' ? 'SYNC_CONFLICT' : null,
        'serverRecordId': row['server_record_id']?.toString(),
        'createdOfflineAt': (row['created_at'] ?? DateTime.now().toUtc().toIso8601String()).toString(),
        'lastAttemptAt': row['updated_at']?.toString(),
        'nextRetryAt': row['next_retry_at']?.toString(),
      });
    }

    return items;
  }

  /// Marks drafts belonging strictly to [agentUserId] whose client IDs are confirmed on
  /// the server as SYNCED without affecting any other agent's local drafts.
  Future<int> reconcileServerConfirmedIds({
    required String agentUserId,
    required List<String> clientIds,
    String? syncedAtIso,
  }) async {
    if (clientIds.isEmpty) return 0;
    final targetSet = clientIds.toSet();
    final nowIso = syncedAtIso ?? DateTime.now().toUtc().toIso8601String();

    if (_useInMemoryTestStore) {
      int updated = 0;
      for (final d in _memoryDrafts) {
        if (d['agent_user_id'] == agentUserId &&
            targetSet.contains(d['client_id']) &&
            normalizeStatus(d['sync_status']?.toString()) != 'SYNCED') {
          d['sync_status'] = 'SYNCED';
          d['error_code'] = null;
          d['error_message'] = null;
          d['synced_at'] = nowIso;
          d['updated_at'] = nowIso;
          updated++;
        }
      }
      return updated;
    }

    final db = await instance.database;
    int updated = 0;
    await db.transaction((txn) async {
      for (final cid in targetSet) {
        updated += await txn.update(
          'offline_drafts',
          {
            'sync_status': 'SYNCED',
            'error_code': null,
            'error_message': null,
            'synced_at': nowIso,
            'updated_at': nowIso,
          },
          where: "client_id = ? AND agent_user_id = ? AND sync_status != 'SYNCED'",
          whereArgs: [cid, agentUserId],
        );
      }
    });
    return updated;
  }

  /// Expands [seedClientIds] with any unsynchronized parent drafts belonging to the same [agentUserId]
  /// (UNION -> OWNER -> DRIVER -> VEHICLE -> DOCUMENT) using topological BFS.
  Future<List<String>> expandDependenciesForClientIds({
    required String agentUserId,
    required List<String> seedClientIds,
  }) async {
    if (seedClientIds.isEmpty) return <String>[];
    final allRows = await getAllDraftsForAgent(agentUserId: agentUserId);
    final byId = <String, Map<String, dynamic>>{
      for (final r in allRows) (r['client_id']?.toString() ?? ''): r,
    };

    final visited = <String>{};
    final queue = <String>[];
    for (final rawId in seedClientIds) {
      final cid = rawId.trim();
      if (cid.isNotEmpty && byId.containsKey(cid) && visited.add(cid)) {
        queue.add(cid);
      }
    }

    while (queue.isNotEmpty) {
      final current = queue.removeAt(0);
      final row = byId[current];
      if (row == null) continue;
      Map<String, dynamic> payload = {};
      try {
        payload = jsonDecode((row['payload_json'] ?? '{}').toString()) as Map<String, dynamic>;
      } catch (_) {}

      for (final depKey in const [
        'unionClientGeneratedId',
        'ownerClientGeneratedId',
        'driverClientGeneratedId',
        'personClientGeneratedId',
        'vehicleClientGeneratedId',
      ]) {
        final depId = payload[depKey]?.toString().trim();
        if (depId != null && depId.isNotEmpty && byId.containsKey(depId)) {
          final depRow = byId[depId]!;
          if (normalizeStatus(depRow['sync_status']?.toString()) != 'SYNCED' &&
              visited.add(depId)) {
            queue.add(depId);
          }
        }
      }
    }

    final ordered = visited.toList();
    ordered.sort((a, b) {
      final rA = byId[a]!;
      final rB = byId[b]!;
      final pA = _entityPriority((rA['entity_type'] ?? '').toString());
      final pB = _entityPriority((rB['entity_type'] ?? '').toString());
      if (pA != pB) return pA - pB;
      return (rA['created_at'] ?? '').toString().compareTo((rB['created_at'] ?? '').toString());
    });
    return ordered;
  }

  Future close() async {
    if (_useInMemoryTestStore) return;
    final db = await instance.database;
    await db.close();
  }
}
