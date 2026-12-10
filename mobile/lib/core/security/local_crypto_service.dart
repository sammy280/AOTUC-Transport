import 'dart:convert';
import 'dart:isolate';
import 'dart:math';
import 'package:cryptography/cryptography.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

class MasterKeyMissingException implements Exception {
  final String message;
  const MasterKeyMissingException(this.message);
  @override
  String toString() => message;
}

/// Provides AES-256-GCM authenticated encryption for offline personal records in SQLite.
/// Uses hardware-backed FlutterSecureStorage for master key persistence and binds
/// each encrypted record to its owning [agentUserId] via Additional Authenticated Data (AAD).
class LocalCryptoService {
  static const String _masterKeyStorageKey = 'aotuc_local_aes256_master_key';

  static final AesGcm _cipher = AesGcm.with256bits();

  static const FlutterSecureStorage _secureStorage = FlutterSecureStorage(
    aOptions: AndroidOptions(encryptedSharedPreferences: true),
  );

  static SecretKey? _cachedSecretKey;
  static List<int>? _cachedKeyBytes;
  static Future<bool> Function()? _hasExistingEncryptedDataCheck;

  /// Allows injecting an in-memory key during unit tests where platform channels are mocked.
  static void setTestMasterKey(List<int> keyBytes) {
    _cachedKeyBytes = List<int>.from(keyBytes);
    _cachedSecretKey = SecretKey(_cachedKeyBytes!);
  }

  static void registerEncryptedDataPresenceCheck(Future<bool> Function() checkFn) {
    _hasExistingEncryptedDataCheck = checkFn;
  }

  static Future<List<int>> _getOrCreateMasterKeyBytes() async {
    if (_cachedKeyBytes != null) return _cachedKeyBytes!;
    if (_cachedSecretKey != null) {
      final extracted = await _cachedSecretKey!.extractBytes();
      _cachedKeyBytes = extracted;
      return extracted;
    }

    final existingBase64 = await _secureStorage.read(key: _masterKeyStorageKey);
    if (existingBase64 != null && existingBase64.isNotEmpty) {
      final bytes = base64Decode(existingBase64);
      if (bytes.length == 32) {
        _cachedKeyBytes = bytes;
        _cachedSecretKey = SecretKey(bytes);
        return bytes;
      }
    }

    // Never silently overwrite master key when encrypted records already exist in SQLite.
    if (_hasExistingEncryptedDataCheck != null) {
      final hasEncrypted = await _hasExistingEncryptedDataCheck!();
      if (hasEncrypted) {
        throw const MasterKeyMissingException(
          'Clé de chiffrement locale introuvable alors que des dossiers chiffrés existent.',
        );
      }
    }

    final random = Random.secure();
    final keyBytes = List<int>.generate(32, (_) => random.nextInt(256));
    await _secureStorage.write(
      key: _masterKeyStorageKey,
      value: base64Encode(keyBytes),
    );
    _cachedKeyBytes = keyBytes;
    _cachedSecretKey = SecretKey(keyBytes);
    return keyBytes;
  }

  static Future<String> _encryptInIsolate(
    List<int> keyBytes,
    String plainJson,
    String agentUserId,
  ) async {
    final cipher = AesGcm.with256bits();
    final nonce = cipher.newNonce();
    final secretBox = await cipher.encrypt(
      utf8.encode(plainJson),
      secretKey: SecretKey(keyBytes),
      nonce: nonce,
      aad: utf8.encode(agentUserId),
    );
    return jsonEncode({
      'v': 1,
      'alg': 'AES-256-GCM',
      'n': base64Encode(secretBox.nonce),
      'c': base64Encode(secretBox.cipherText),
      't': base64Encode(secretBox.mac.bytes),
    });
  }

  static Future<String> _decryptInIsolate(
    List<int> keyBytes,
    String storedValue,
    String agentUserId,
  ) async {
    final decoded = jsonDecode(storedValue) as Map<String, dynamic>;
    final cipher = AesGcm.with256bits();
    final secretBox = SecretBox(
      base64Decode(decoded['c'] as String),
      nonce: base64Decode(decoded['n'] as String),
      mac: Mac(base64Decode(decoded['t'] as String)),
    );
    final clearBytes = await cipher.decrypt(
      secretBox,
      secretKey: SecretKey(keyBytes),
      aad: utf8.encode(agentUserId),
    );
    return utf8.decode(clearBytes);
  }

  /// Encrypts [plainJson] using AES-256-GCM bound to [agentUserId] as AAD.
  static Future<String> encryptPayload(
    String plainJson, {
    required String agentUserId,
  }) async {
    final keyBytes = await _getOrCreateMasterKeyBytes();
    if (plainJson.length > 48 * 1024) {
      return await Isolate.run(
        () => _encryptInIsolate(keyBytes, plainJson, agentUserId),
      );
    }

    final secretKey = _cachedSecretKey ?? SecretKey(keyBytes);
    final nonce = _cipher.newNonce();
    final secretBox = await _cipher.encrypt(
      utf8.encode(plainJson),
      secretKey: secretKey,
      nonce: nonce,
      aad: utf8.encode(agentUserId),
    );

    final envelope = {
      'v': 1,
      'alg': 'AES-256-GCM',
      'n': base64Encode(secretBox.nonce),
      'c': base64Encode(secretBox.cipherText),
      't': base64Encode(secretBox.mac.bytes),
    };
    return jsonEncode(envelope);
  }

  /// Decrypts an encrypted envelope bound to [agentUserId].
  /// Throws [SecretBoxAuthenticationError] if another agent attempts to decrypt it.
  static Future<String> decryptPayload(
    String storedValue, {
    required String agentUserId,
  }) async {
    final decoded = jsonDecode(storedValue);
    if (decoded is! Map<String, dynamic> || decoded['alg'] != 'AES-256-GCM') {
      // Legacy unencrypted JSON fallback
      return storedValue;
    }

    final keyBytes = await _getOrCreateMasterKeyBytes();
    if (storedValue.length > 64 * 1024) {
      return await Isolate.run(
        () => _decryptInIsolate(keyBytes, storedValue, agentUserId),
      );
    }

    final secretKey = _cachedSecretKey ?? SecretKey(keyBytes);
    final secretBox = SecretBox(
      base64Decode(decoded['c'] as String),
      nonce: base64Decode(decoded['n'] as String),
      mac: Mac(base64Decode(decoded['t'] as String)),
    );

    final clearBytes = await _cipher.decrypt(
      secretBox,
      secretKey: secretKey,
      aad: utf8.encode(agentUserId),
    );
    return utf8.decode(clearBytes);
  }
}
