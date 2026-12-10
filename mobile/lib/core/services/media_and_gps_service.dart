import 'dart:convert';
import 'package:cryptography/cryptography.dart';
import 'package:flutter/services.dart';
import 'package:image_picker/image_picker.dart';

class CapturedDocument {
  final String category;
  final String label;
  final String originalName;
  final String mimeType;
  final String base64Data;
  final int sizeBytes;
  final String? fileHashSha256;
  final String? status;
  final String? statusNote;

  const CapturedDocument({
    required this.category,
    required this.label,
    required this.originalName,
    required this.mimeType,
    required this.base64Data,
    required this.sizeBytes,
    this.fileHashSha256,
    this.status,
    this.statusNote,
  });

  CapturedDocument copyWith({
    String? category,
    String? label,
    String? originalName,
    String? mimeType,
    String? base64Data,
    int? sizeBytes,
    String? fileHashSha256,
    String? status,
    String? statusNote,
  }) {
    return CapturedDocument(
      category: category ?? this.category,
      label: label ?? this.label,
      originalName: originalName ?? this.originalName,
      mimeType: mimeType ?? this.mimeType,
      base64Data: base64Data ?? this.base64Data,
      sizeBytes: sizeBytes ?? this.sizeBytes,
      fileHashSha256: fileHashSha256 ?? this.fileHashSha256,
      status: status ?? this.status,
      statusNote: statusNote ?? this.statusNote,
    );
  }

  Map<String, dynamic> toJson({String? overrideCategory, String? overrideStatus, String? overrideStatusNote}) => {
        'category': overrideCategory ?? category,
        if ((overrideStatus ?? status) != null) 'status': overrideStatus ?? status,
        if ((overrideStatusNote ?? statusNote) != null)
          'statusNote': overrideStatusNote ?? statusNote,
        if (originalName.isNotEmpty) 'originalName': originalName,
        if (mimeType.isNotEmpty) 'mimeType': mimeType,
        if (base64Data.isNotEmpty) 'base64Data': base64Data,
        'sizeBytes': sizeBytes,
        if (fileHashSha256 != null) 'fileHashSha256': fileHashSha256,
      };
}

class MediaPickerException implements Exception {
  final String code;
  final String message;

  const MediaPickerException(this.code, this.message);

  @override
  String toString() => message;
}

class GpsLocationResult {
  final String status; // 'OK', 'PERMISSION_DENIED', 'GPS_DISABLED', 'NO_FIX', 'ERROR'
  final double? latitude;
  final double? longitude;
  final DateTime? capturedAt;
  final String message;

  const GpsLocationResult({
    required this.status,
    this.latitude,
    this.longitude,
    this.capturedAt,
    required this.message,
  });

  bool get hasCoordinates => status == 'OK' && latitude != null && longitude != null;
}

class CameraPermissionResult {
  final String status; // 'GRANTED', 'PERMISSION_DENIED', 'DENIED', 'ERROR'
  final String message;

  const CameraPermissionResult({
    required this.status,
    required this.message,
  });

  bool get isGranted => status == 'GRANTED';
}

class MediaAndGpsService {
  static const MethodChannel _locationChannel =
      MethodChannel('gn.gov.aotuc/location');
  static const MethodChannel _cameraChannel =
      MethodChannel('gn.gov.aotuc/camera');

  static final ImagePicker _picker = ImagePicker();

  static Future<CapturedDocument?> Function({
    required String category,
    required String label,
    required ImageSource source,
  })? _testMediaOverride;

  static Future<GpsLocationResult> Function()? _testGpsOverride;
  static Future<CameraPermissionResult> Function()? _testCameraPermissionOverride;

  static void setTestOverrides({
    Future<CapturedDocument?> Function({
      required String category,
      required String label,
      required ImageSource source,
    })? mediaOverride,
    Future<GpsLocationResult> Function()? gpsOverride,
    Future<CameraPermissionResult> Function()? cameraPermissionOverride,
  }) {
    _testMediaOverride = mediaOverride;
    _testGpsOverride = gpsOverride;
    _testCameraPermissionOverride = cameraPermissionOverride;
  }

  /// Requests Android runtime camera permission for QR code scanning and photo capture.
  static Future<CameraPermissionResult> requestCameraPermission() async {
    if (_testCameraPermissionOverride != null) {
      return await _testCameraPermissionOverride!();
    }
    if (_testMediaOverride != null) {
      return const CameraPermissionResult(
        status: 'GRANTED',
        message: 'Permission caméra accordée.',
      );
    }
    try {
      final raw =
          await _cameraChannel.invokeMethod<dynamic>('requestCameraPermission');
      if (raw is Map) {
        final status = (raw['status'] ?? 'PERMISSION_DENIED').toString();
        final message = (raw['message'] ?? 'Statut caméra inconnu.').toString();
        return CameraPermissionResult(status: status, message: message);
      }
      return const CameraPermissionResult(
        status: 'GRANTED',
        message: 'Permission caméra accordée.',
      );
    } on MissingPluginException {
      // On desktop/headless test environments without the native channel, default to granted unless overridden
      return const CameraPermissionResult(
        status: 'GRANTED',
        message: 'Permission caméra accordée.',
      );
    } catch (e) {
      return CameraPermissionResult(
        status: 'PERMISSION_DENIED',
        message: 'Impossible d accéder à la caméra : $e',
      );
    }
  }

  /// Computes lowercase hex SHA-256 hash of a binary buffer for document integrity verification.
  static Future<String> computeSha256Hex(List<int> bytes) async {
    final hash = await Sha256().hash(bytes);
    return hash.bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
  }

  /// Detects real MIME type & file extension from binary magic bytes (JPEG, PNG, PDF, WebP, HEIC).
  /// Never mislabels unsupported or corrupted binaries as image/jpeg.
  static String detectMimeTypeFromBytes(List<int> bytes, {String fallbackName = ''}) {
    if (bytes.length >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF) {
      return 'image/jpeg';
    }
    if (bytes.length >= 4 &&
        bytes[0] == 0x89 &&
        bytes[1] == 0x50 &&
        bytes[2] == 0x4E &&
        bytes[3] == 0x47) {
      return 'image/png';
    }
    if (bytes.length >= 4 &&
        bytes[0] == 0x25 &&
        bytes[1] == 0x50 &&
        bytes[2] == 0x44 &&
        bytes[3] == 0x46) {
      return 'application/pdf';
    }
    if (bytes.length >= 12 &&
        bytes[0] == 0x52 &&
        bytes[1] == 0x49 &&
        bytes[2] == 0x46 &&
        bytes[3] == 0x46 &&
        bytes[8] == 0x57 &&
        bytes[9] == 0x45 &&
        bytes[10] == 0x42 &&
        bytes[11] == 0x50) {
      return 'image/webp';
    }
    if (bytes.length >= 12 &&
        bytes[4] == 0x66 &&
        bytes[5] == 0x74 &&
        bytes[6] == 0x79 &&
        bytes[7] == 0x70) {
      return 'image/heic';
    }
    final lowerName = fallbackName.toLowerCase();
    if (lowerName.endsWith('.png')) {
      return 'image/png';
    }
    return 'application/octet-stream';
  }

  /// Verifies that a document map has valid non-empty base64 data (unless NON_VALIDE / PAS_DISPONIBLE metadata-only)
  /// and matches its SHA-256 hash if present.
  static Future<bool> verifyDocumentIntegrity(Map<String, dynamic> doc) async {
    try {
      final rawB64 = (doc['base64Data'] ?? '').toString().trim();
      final status = (doc['status'] ?? '').toString().toUpperCase();
      if (rawB64.isEmpty) {
        return status == 'NON_VALIDE' || status == 'PAS_DISPONIBLE';
      }
      final cleanB64 = rawB64.replaceFirst(RegExp(r'^data:[^;]+;base64,'), '');
      final bytes = base64Decode(cleanB64);
      if (bytes.isEmpty) return false;

      final expectedHash = doc['fileHashSha256']?.toString().trim().toLowerCase();
      if (expectedHash != null && expectedHash.isNotEmpty) {
        final actualHash = await computeSha256Hex(bytes);
        if (actualHash != expectedHash) return false;
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  /// Captures an image from the device camera or selects from storage using `image_picker`,
  /// handling runtime camera permission, PlatformException errors, and Android LostData recovery.
  static Future<CapturedDocument?> pickDocumentImage({
    required String category,
    required String label,
    required ImageSource source,
  }) async {
    if (_testMediaOverride != null) {
      final doc = await _testMediaOverride!(
        category: category,
        label: label,
        source: source,
      );
      if (doc != null && doc.fileHashSha256 == null && doc.base64Data.isNotEmpty) {
        final bytes = base64Decode(doc.base64Data);
        final sha = await computeSha256Hex(bytes);
        return doc.copyWith(fileHashSha256: sha);
      }
      return doc;
    }

    if (source == ImageSource.camera) {
      final camPerm = await requestCameraPermission();
      if (!camPerm.isGranted) {
        throw MediaPickerException('CAMERA_DENIED', camPerm.message);
      }
    }

    XFile? file;
    try {
      file = await _picker.pickImage(
        source: source,
        imageQuality: 78,
        maxWidth: 1400,
        maxHeight: 1400,
      );
      if (file == null) {
        final lost = await _picker.retrieveLostData();
        if (!lost.isEmpty && lost.file != null) {
          file = lost.file;
        }
      }
    } on PlatformException catch (e) {
      final msg = e.code == 'camera_access_denied'
          ? 'Accès à la caméra refusé dans les paramètres Android.'
          : e.code == 'photo_access_denied'
              ? 'Accès à la galerie photos refusé dans les paramètres Android.'
              : 'Impossible d ouvrir ${source == ImageSource.camera ? "l appareil photo" : "la galerie"} (${e.message ?? e.code}).';
      throw MediaPickerException(e.code, msg);
    }

    if (file == null) return null;

    final bytes = await file.readAsBytes();
    if (bytes.isEmpty) {
      throw const MediaPickerException('EMPTY_IMAGE_FILE', 'Le fichier image sélectionné est vide.');
    }
    if (bytes.length > 5 * 1024 * 1024) {
      throw const MediaPickerException(
        'FILE_TOO_LARGE',
        'La photo dépasse la taille maximale de 5 Mo. Veuillez reprendre avec une résolution plus légère.',
      );
    }
    final sha256 = await computeSha256Hex(bytes);
    final mime = detectMimeTypeFromBytes(bytes, fallbackName: file.name);
    if (mime != 'image/jpeg' && mime != 'image/png' && mime != 'image/webp' && mime != 'application/pdf') {
      throw MediaPickerException(
        'UNSUPPORTED_IMAGE_FORMAT',
        'Format photo non pris en charge ($mime). Veuillez utiliser l appareil photo ou une image JPEG/PNG.',
      );
    }
    final ext = mime == 'image/png'
        ? 'png'
        : mime == 'image/webp'
            ? 'webp'
            : mime == 'application/pdf'
                ? 'pdf'
                : 'jpg';

    return CapturedDocument(
      category: category,
      label: label,
      originalName: file.name.isNotEmpty ? file.name : '${category.toLowerCase()}.$ext',
      mimeType: mime,
      base64Data: base64Encode(bytes),
      sizeBytes: bytes.length,
      fileHashSha256: sha256,
    );
  }

  /// Requests location permission and captures GPS coordinates from the device.
  static Future<GpsLocationResult> captureCurrentGps() async {
    if (_testGpsOverride != null) {
      return _testGpsOverride!();
    }

    try {
      final raw = await _locationChannel.invokeMethod<dynamic>('getCurrentLocation');
      if (raw is Map) {
        final status = (raw['status'] ?? 'ERROR').toString();
        if (status == 'OK') {
          final lat = (raw['latitude'] as num).toDouble();
          final lng = (raw['longitude'] as num).toDouble();
          final tsMs = raw['timestamp'] as int?;
          final dt = tsMs != null
              ? DateTime.fromMillisecondsSinceEpoch(tsMs)
              : DateTime.now();
          return GpsLocationResult(
            status: 'OK',
            latitude: lat,
            longitude: lng,
            capturedAt: dt,
            message:
                'Position GPS verrouillée (${lat.toStringAsFixed(5)}, ${lng.toStringAsFixed(5)})',
          );
        }
        return GpsLocationResult(
          status: status,
          message: (raw['message'] ?? 'Position GPS non disponible.').toString(),
        );
      }
      return const GpsLocationResult(
        status: 'NO_FIX',
        message: 'Service GPS indisponible sur cet environnement.',
      );
    } on MissingPluginException {
      return const GpsLocationResult(
        status: 'NO_FIX',
        message: 'Capteur GPS matériel non détecté sur cet appareil.',
      );
    } catch (e) {
      return GpsLocationResult(
        status: 'ERROR',
        message: 'Impossible d acquérir le signal GPS: $e',
      );
    }
  }
}
