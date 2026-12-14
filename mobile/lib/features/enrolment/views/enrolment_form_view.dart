import 'dart:convert';
import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import '../../../core/auth/auth_models.dart';
import '../../../core/auth/auth_service.dart';
import '../../../core/database/offline_database.dart';
import '../../../core/services/media_and_gps_service.dart';
import '../../../core/services/registration_api_service.dart';
import '../../../core/sync/sync_manager.dart';

class EnrolmentFormView extends StatefulWidget {
  final AuthService authService;
  final RegistrationApiService? apiService;
  final SyncManager? syncManager;

  const EnrolmentFormView({
    super.key,
    required this.authService,
    this.apiService,
    this.syncManager,
  });

  @override
  State<EnrolmentFormView> createState() => _EnrolmentFormViewState();
}

class _EnrolmentFormViewState extends State<EnrolmentFormView> {
  static const List<String> _allCommunes = [
    'Kaloum',
    'Dixinn',
    'Matam',
    'Ratoma',
    'Matoto',
    'Kassa',
    'Gbessia',
    'Tombolia',
    'Lambanyi',
    'Sonfonia',
    'Kagbélen',
    'Sanoyah',
    'Manéah',
  ];

  late final RegistrationApiService _apiService;

  // Sub-navigation: 0 = Driver, 1 = Owner, 2 = Vehicle, 3 = Search
  int _activeSection = 0;

  int _pendingCount = 0;
  Map<String, int> _statusCounts = const {
    'PENDING': 0,
    'SYNCING': 0,
    'SYNCED': 0,
    'FAILED': 0,
    'CONFLICT': 0,
    'TOTAL': 0,
  };
  bool _isSubmitting = false;
  bool _isSyncing = false;
  String? _statusMessage;
  bool _statusIsError = false;
  final Map<String, Uint8List> _previewBytesCache = {};

  // Reference Catalog (Owners, Drivers, Lines, Unions)
  ReferenceCatalog _catalog = const ReferenceCatalog();

  // Shared GPS State
  GpsLocationResult? _currentGps;
  bool _isCapturingGps = false;

  // --- 1. DRIVER FORM CONTROLLERS & STATE ---
  final _driverFormKey = GlobalKey<FormState>();
  final _drvFirstNameCtrl = TextEditingController();
  final _drvLastNameCtrl = TextEditingController();
  final _drvNinCtrl = TextEditingController();
  final _drvPhoneCtrl = TextEditingController(text: '+224 ');
  final _drvEmergencyPhoneCtrl = TextEditingController(text: '+224 ');
  final _drvEmergencyNameCtrl = TextEditingController();
  String _drvEmergencyRelation = 'Famille';
  final _drvEmailCtrl = TextEditingController();
  final _drvDobCtrl = TextEditingController(text: '1990-01-15');
  final _drvAddressCtrl = TextEditingController();
  final _drvLicenseCtrl = TextEditingController();
  final _drvLicenseExpCtrl = TextEditingController(text: '2029-12-31');
  String _drvLicenseCategory = 'B';
  String _drvLicenseStatus = 'VALIDE';
  final _drvLicenseStatusNoteCtrl = TextEditingController();
  String _drvCniStatus = 'VALIDE';
  final _drvCniStatusNoteCtrl = TextEditingController();
  String? _drvSelectedCommune;
  String? _drvSelectedUnionId;
  final Map<String, CapturedDocument> _driverDocs = {};

  // --- 2. OWNER FORM CONTROLLERS & STATE ---
  final _ownerFormKey = GlobalKey<FormState>();
  String _ownerType = 'INDIVIDU'; // INDIVIDU | ENTREPRISE
  final _ownFirstNameCtrl = TextEditingController();
  final _ownLastNameCtrl = TextEditingController();
  final _ownBusinessNameCtrl = TextEditingController();
  final _ownTaxNumberCtrl = TextEditingController();
  final _ownNinCtrl = TextEditingController();
  final _ownPhoneCtrl = TextEditingController(text: '+224 ');
  final _ownEmailCtrl = TextEditingController();
  final _ownAddressCtrl = TextEditingController();
  String? _ownSelectedCommune;
  String? _ownSelectedUnionId;
  final Map<String, CapturedDocument> _ownerDocs = {};

  // --- 3. VEHICLE FORM CONTROLLERS & STATE ---
  final _vehicleFormKey = GlobalKey<FormState>();
  final _vehPlateCtrl = TextEditingController();
  final _vehCardCtrl = TextEditingController();
  String _vehCardStatus = 'VALIDE';
  final _vehCardStatusNoteCtrl = TextEditingController();
  String _vehCardVersoStatus = '';
  final _vehCardVersoStatusNoteCtrl = TextEditingController();
  final _vehVinCtrl = TextEditingController();
  final _vehAtrCtrl = TextEditingController();
  final _vehAotucLicCtrl = TextEditingController();
  String _vehType = 'TAXI_COLLECTIF';
  final _vehMakeCtrl = TextEditingController();
  final _vehModelCtrl = TextEditingController();
  final _vehYearCtrl = TextEditingController(text: '2020');
  final _vehSeatsCtrl = TextEditingController(text: '5');
  final _vehInspCertCtrl = TextEditingController();
  final _vehInspCenterCtrl = TextEditingController(text: 'Centre Technique Conakry');
  final _vehInspExpCtrl = TextEditingController(text: '2027-12-31');
  final _vehOwnerSearchCtrl = TextEditingController();
  String _vehOwnerSearchQuery = '';
  String? _selectedOwnerKey;
  String? _selectedDriverKey;
  String? _selectedLineId;
  final Map<String, CapturedDocument> _vehicleDocs = {};

  // --- 4. SYNDICAT / UNION FORM CONTROLLERS & STATE ---
  final _unionFormKey = GlobalKey<FormState>();
  final _unionCodeCtrl = TextEditingController();
  final _unionNameCtrl = TextEditingController();
  final _unionRegNumCtrl = TextEditingController();
  final _unionLeaderCtrl = TextEditingController();
  String _unionFonction = 'Président';
  final _unionCustomFonctionCtrl = TextEditingController();
  final _unionCniCtrl = TextEditingController();
  final _unionPhoneCtrl = TextEditingController(text: '+224 ');
  final _unionEmailCtrl = TextEditingController();
  final _unionAddressCtrl = TextEditingController();
  String? _unionSelectedCommune;
  final Map<String, CapturedDocument> _unionDocs = {};

  // --- 5. SEARCH & DUPLICATE CHECK STATE ---
  final _searchCtrl = TextEditingController();
  bool _isSearching = false;
  List<Map<String, dynamic>> _searchResults = [];

  @override
  void initState() {
    super.initState();
    _apiService =
        widget.apiService ?? RegistrationApiService(authService: widget.authService);
    widget.syncManager?.addListener(_onSharedSyncChanged);
    final user = widget.authService.currentUser;
    if (user != null) {
      _drvSelectedCommune = user.assignedCommuneName ?? _allCommunes.first;
      _ownSelectedCommune = user.assignedCommuneName ?? _allCommunes.first;
      _unionSelectedCommune = user.assignedCommuneName ?? _allCommunes.first;
    }
    _refreshOutboxAndCatalog();
  }

  void _onSharedSyncChanged() {
    if (mounted) {
      _refreshOutboxAndCatalog(awaitNetwork: false);
    }
  }

  @override
  void dispose() {
    widget.syncManager?.removeListener(_onSharedSyncChanged);
    _previewBytesCache.clear();
    _drvFirstNameCtrl.dispose();
    _drvLastNameCtrl.dispose();
    _drvNinCtrl.dispose();
    _drvPhoneCtrl.dispose();
    _drvEmergencyPhoneCtrl.dispose();
    _drvEmergencyNameCtrl.dispose();
    _drvEmailCtrl.dispose();
    _drvDobCtrl.dispose();
    _drvAddressCtrl.dispose();
    _drvLicenseCtrl.dispose();
    _drvLicenseExpCtrl.dispose();
    _drvLicenseStatusNoteCtrl.dispose();
    _drvCniStatusNoteCtrl.dispose();
    _ownFirstNameCtrl.dispose();
    _ownLastNameCtrl.dispose();
    _ownBusinessNameCtrl.dispose();
    _ownTaxNumberCtrl.dispose();
    _ownNinCtrl.dispose();
    _ownPhoneCtrl.dispose();
    _ownEmailCtrl.dispose();
    _ownAddressCtrl.dispose();
    _vehPlateCtrl.dispose();
    _vehCardCtrl.dispose();
    _vehCardStatusNoteCtrl.dispose();
    _vehCardVersoStatusNoteCtrl.dispose();
    _vehVinCtrl.dispose();
    _vehAtrCtrl.dispose();
    _vehAotucLicCtrl.dispose();
    _vehOwnerSearchCtrl.dispose();
    _vehMakeCtrl.dispose();
    _vehModelCtrl.dispose();
    _vehYearCtrl.dispose();
    _vehSeatsCtrl.dispose();
    _vehInspCertCtrl.dispose();
    _vehInspCenterCtrl.dispose();
    _vehInspExpCtrl.dispose();
    _unionCodeCtrl.dispose();
    _unionNameCtrl.dispose();
    _unionRegNumCtrl.dispose();
    _unionLeaderCtrl.dispose();
    _unionCustomFonctionCtrl.dispose();
    _unionCniCtrl.dispose();
    _unionPhoneCtrl.dispose();
    _unionEmailCtrl.dispose();
    _unionAddressCtrl.dispose();
    _searchCtrl.dispose();
    super.dispose();
  }

  Map<String, dynamic> _resolveUnionReference(String? selectedUnionValue) {
    if (selectedUnionValue == null || selectedUnionValue.trim().isEmpty) {
      return const {'unionId': null, 'unionClientGeneratedId': null};
    }
    for (final u in _catalog.unions) {
      final serverId = u['id']?.toString();
      final clientId = u['clientGeneratedId']?.toString();
      if (serverId == selectedUnionValue || clientId == selectedUnionValue) {
        final hasServerId = serverId != null && serverId.isNotEmpty && serverId != clientId;
        return {
          'unionId': hasServerId ? serverId : null,
          'unionClientGeneratedId': hasServerId ? null : clientId,
        };
      }
    }
    return {'unionId': selectedUnionValue, 'unionClientGeneratedId': null};
  }

  Uint8List? _getCachedPreviewBytes(String cacheKey, String? rawB64) {
    if (rawB64 == null || rawB64.isEmpty) return null;
    final signature = '$cacheKey:${rawB64.length}:${rawB64.hashCode}';
    final existing = _previewBytesCache[signature];
    if (existing != null) return existing;
    try {
      final cleanB64 = rawB64.replaceFirst(RegExp(r'^data:[^;]+;base64,'), '');
      final decoded = base64Decode(cleanB64);
      if (decoded.isNotEmpty) {
        if (_previewBytesCache.length > 40) {
          _previewBytesCache.clear();
        }
        _previewBytesCache[signature] = decoded;
        return decoded;
      }
    } catch (_) {}
    return null;
  }

  String? _catalogKey(Map<String, dynamic> item) {
    final id = item['id']?.toString().trim();
    if (id != null && id.isNotEmpty) return id;
    final clientId = item['clientGeneratedId']?.toString().trim();
    if (clientId != null && clientId.isNotEmpty) return 'local:$clientId';
    return null;
  }

  Map<String, dynamic>? _findCatalogEntryByKey(
    List<Map<String, dynamic>> items,
    String? key,
  ) {
    if (key == null || key.isEmpty) return null;
    for (final item in items) {
      if (_catalogKey(item) == key) return item;
    }
    return null;
  }

  void _syncSelectionKeys(ReferenceCatalog nextCatalog, {String? preferredOwnerKey}) {
    if (preferredOwnerKey != null &&
        _findCatalogEntryByKey(nextCatalog.owners, preferredOwnerKey) != null) {
      _selectedOwnerKey = preferredOwnerKey;
    } else if (_selectedOwnerKey == null ||
        _findCatalogEntryByKey(nextCatalog.owners, _selectedOwnerKey) == null) {
      _selectedOwnerKey =
          nextCatalog.owners.isNotEmpty ? _catalogKey(nextCatalog.owners.first) : null;
    }

    if (_selectedDriverKey != null &&
        _findCatalogEntryByKey(nextCatalog.drivers, _selectedDriverKey) == null) {
      _selectedDriverKey = null;
    }
  }

  Future<void> _refreshOutboxAndCatalog({
    bool awaitNetwork = false,
    String? preferredOwnerKey,
  }) async {
    final user = widget.authService.currentUser;
    if (user == null) return;

    final results = await Future.wait([
      OfflineDatabase.instance.getSyncStatusCounts(agentUserId: user.id),
      _apiService.loadLocalReferenceCatalog(),
    ]);
    final counts = results[0] as Map<String, int>;
    final localCatalog = results[1] as ReferenceCatalog;

    if (mounted) {
      setState(() {
        _statusCounts = counts;
        _pendingCount = counts['PENDING'] ?? 0;
        _catalog = localCatalog;
        _syncSelectionKeys(localCatalog, preferredOwnerKey: preferredOwnerKey);
      });
    }

    if (awaitNetwork) {
      final netCatalog = await _apiService.loadReferenceCatalog(includeNetwork: true);
      if (mounted) {
        setState(() {
          _catalog = netCatalog;
          _syncSelectionKeys(netCatalog, preferredOwnerKey: preferredOwnerKey);
        });
      }
    } else if (widget.syncManager == null || widget.syncManager!.isOnline || !widget.syncManager!.hasVerifiedConnectivity) {
      // Refresh catalog in the background without ever blocking the form submission spinner
      _apiService.loadReferenceCatalog(includeNetwork: true).then((netCatalog) {
        if (mounted) {
          setState(() {
            _catalog = netCatalog;
            _syncSelectionKeys(netCatalog, preferredOwnerKey: preferredOwnerKey);
          });
        }
      }).catchError((_) {});
    }
  }

  Future<void> _handleCaptureGps() async {
    setState(() {
      _isCapturingGps = true;
    });
    final fix = await MediaAndGpsService.captureCurrentGps();
    if (mounted) {
      setState(() {
        _currentGps = fix;
        _isCapturingGps = false;
      });
    }
  }

  Future<void> _handlePickDocument({
    required Map<String, CapturedDocument> targetMap,
    required String category,
    required String label,
    required ImageSource source,
  }) async {
    if (source == ImageSource.camera) {
      final perm = await MediaAndGpsService.requestCameraPermission();
      if (!perm.isGranted) {
        if (mounted) {
          setState(() {
            _statusIsError = true;
            _statusMessage = perm.message.isNotEmpty
                ? perm.message
                : 'Accès à la caméra refusé. Veuillez autoriser la caméra pour prendre la photo.';
          });
        }
        return;
      }
    }

    try {
      final doc = await MediaAndGpsService.pickDocumentImage(
        category: category,
        label: label,
        source: source,
      );
      if (doc != null && mounted) {
        setState(() {
          targetMap[category] = doc;
          _statusIsError = false;
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _statusIsError = true;
          _statusMessage = e.toString();
        });
      }
    }
  }

  Future<void> _syncDraftsNow() async {
    final user = widget.authService.currentUser;
    final token = widget.authService.accessToken;
    if (user == null || token == null) return;

    setState(() {
      _isSyncing = true;
      _statusMessage = null;
    });

    try {
      final devId = await widget.authService.getOrCreateDeviceId();
      final syncManager = widget.syncManager ??
          SyncManager(
            backendBaseUrl: widget.authService.backendBaseUrl,
            authToken: token,
            agentUserId: user.id,
            deviceId: devId,
            httpClient: widget.authService.httpClient,
            authService: widget.authService,
          );
      final summary = await syncManager.synchronizePendingDrafts(devId);
      await _refreshOutboxAndCatalog(awaitNetwork: false);

      if (mounted) {
        setState(() {
          _statusIsError =
              summary.conflicts > 0 || summary.failed > 0 || summary.networkFailed;
          _statusMessage = summary.message;
        });
      }
    } finally {
      if (mounted) {
        setState(() {
          _isSyncing = false;
        });
      }
    }
  }

  Future<void> _submitDriver({required bool preferOffline}) async {
    if (!_driverFormKey.currentState!.validate()) return;

    final hasPermitRecto =
        _driverDocs.containsKey('PERMIS_CONDUIRE_RECTO') ||
        _driverDocs.containsKey('PERMIS_CONDUIRE');
    final hasPermitVerso = _driverDocs.containsKey('PERMIS_CONDUIRE_VERSO');
    final hasCniPhoto = _driverDocs.containsKey('CNI_RECTO');

    if (_drvLicenseStatus == 'VALIDE' && !hasPermitRecto) {
      setState(() {
        _statusIsError = true;
        _statusMessage =
            'La photo du permis de conduire (Recto) est obligatoire lorsque le permis est VALIDE.';
      });
      return;
    }
    if (_drvLicenseStatus == 'VALIDE' && !hasPermitVerso) {
      setState(() {
        _statusIsError = true;
        _statusMessage =
            'La photo du permis de conduire (Verso) est obligatoire lorsque le permis est VALIDE.';
      });
      return;
    }
    if (_drvCniStatus == 'VALIDE' && !hasCniPhoto) {
      setState(() {
        _statusIsError = true;
        _statusMessage =
            "La photo de la carte d'identité (CNI) est obligatoire lorsque son statut est VALIDE.";
      });
      return;
    }

    final user = widget.authService.currentUser!;

    setState(() {
      _isSubmitting = true;
      _statusMessage = null;
    });

    final effectiveCommune = user.isCommuneRestricted
        ? (user.assignedCommuneName ?? _drvSelectedCommune)
        : (_drvSelectedCommune ?? _allCommunes.first);

    final rawEmergencyPhone = _drvEmergencyPhoneCtrl.text.trim();
    final cleanedEmergencyPhone =
        (rawEmergencyPhone.isEmpty || rawEmergencyPhone == '+224') ? null : rawEmergencyPhone;

    final driverDocumentsJson = <Map<String, dynamic>>[];
    for (final entry in _driverDocs.entries) {
      final cat = entry.key == 'PERMIS_CONDUIRE'
          ? 'PERMIS_CONDUIRE_RECTO'
          : entry.key;
      final isPermit =
          cat == 'PERMIS_CONDUIRE_RECTO' || cat == 'PERMIS_CONDUIRE_VERSO';
      final isCni = cat == 'CNI_RECTO' || cat == 'CNI_VERSO';
      driverDocumentsJson.add(
        entry.value.toJson(
          overrideCategory: cat,
          overrideStatus: isPermit
              ? _drvLicenseStatus
              : (isCni ? _drvCniStatus : 'VALIDE'),
          overrideStatusNote: isPermit && _drvLicenseStatusNoteCtrl.text.trim().isNotEmpty
              ? _drvLicenseStatusNoteCtrl.text.trim()
              : (isCni && _drvCniStatusNoteCtrl.text.trim().isNotEmpty
                  ? _drvCniStatusNoteCtrl.text.trim()
                  : null),
        ),
      );
    }
    if (_drvLicenseStatus != 'VALIDE' &&
        !driverDocumentsJson.any((d) => d['category'] == 'PERMIS_CONDUIRE_RECTO')) {
      driverDocumentsJson.add({
        'category': 'PERMIS_CONDUIRE_RECTO',
        'status': _drvLicenseStatus,
        if (_drvLicenseStatusNoteCtrl.text.trim().isNotEmpty)
          'statusNote': _drvLicenseStatusNoteCtrl.text.trim(),
      });
    }
    if (_drvLicenseStatus != 'VALIDE' &&
        !driverDocumentsJson.any((d) => d['category'] == 'PERMIS_CONDUIRE_VERSO')) {
      driverDocumentsJson.add({
        'category': 'PERMIS_CONDUIRE_VERSO',
        'status': _drvLicenseStatus,
        if (_drvLicenseStatusNoteCtrl.text.trim().isNotEmpty)
          'statusNote': _drvLicenseStatusNoteCtrl.text.trim(),
      });
    }
    if (_drvCniStatus != 'VALIDE' &&
        !driverDocumentsJson.any((d) => d['category'] == 'CNI_RECTO')) {
      driverDocumentsJson.add({
        'category': 'CNI_RECTO',
        'status': _drvCniStatus,
        if (_drvCniStatusNoteCtrl.text.trim().isNotEmpty)
          'statusNote': _drvCniStatusNoteCtrl.text.trim(),
      });
    }

    final unionRef = _resolveUnionReference(_drvSelectedUnionId ?? user.unionId);
    final payload = <String, dynamic>{
      'firstName': _drvFirstNameCtrl.text.trim(),
      'lastName': _drvLastNameCtrl.text.trim(),
      'nin': _drvNinCtrl.text.trim().isEmpty ? null : _drvNinCtrl.text.trim().toUpperCase(),
      'phoneNumber': _drvPhoneCtrl.text.trim(),
      'emergencyContactPhone': cleanedEmergencyPhone,
      'emergencyContactName': _drvEmergencyNameCtrl.text.trim().isEmpty
          ? null
          : _drvEmergencyNameCtrl.text.trim(),
      'emergencyContactRelation':
          cleanedEmergencyPhone != null ? _drvEmergencyRelation : null,
      'email': _drvEmailCtrl.text.trim().isEmpty ? null : _drvEmailCtrl.text.trim(),
      'dateOfBirth': _drvDobCtrl.text.trim().isEmpty ? null : _drvDobCtrl.text.trim(),
      'address': _drvAddressCtrl.text.trim().isEmpty ? null : _drvAddressCtrl.text.trim(),
      'commune': effectiveCommune,
      if (user.isCommuneRestricted && user.communeId != null) 'communeId': user.communeId,
      'drivingLicenseNumber': _drvLicenseCtrl.text.trim().isEmpty
          ? null
          : _drvLicenseCtrl.text.trim().toUpperCase(),
      'licenseCategory': _drvLicenseCategory,
      'licenseExpirationDate': _drvLicenseExpCtrl.text.trim().isEmpty
          ? null
          : _drvLicenseExpCtrl.text.trim(),
      'unionId': unionRef['unionId'],
      if (unionRef['unionClientGeneratedId'] != null)
        'unionClientGeneratedId': unionRef['unionClientGeneratedId'],
      'registeredByUserId': user.id,
      if (_currentGps?.hasCoordinates == true) ...{
        'latitude': _currentGps!.latitude,
        'longitude': _currentGps!.longitude,
        'gpsCapturedAt': _currentGps!.capturedAt?.toIso8601String(),
      },
      'documents': driverDocumentsJson,
    };

    final knownOffline = widget.syncManager != null &&
        widget.syncManager!.hasVerifiedConnectivity &&
        !widget.syncManager!.isOnline;

    final res = await _apiService.submitRegistration(
      entityType: 'DRIVER',
      payload: payload,
      preferOffline: preferOffline,
      knownOffline: knownOffline,
    );

    await _refreshOutboxAndCatalog(awaitNetwork: false);

    if (mounted) {
      setState(() {
        _isSubmitting = false;
        _statusIsError = !res.success;
        _statusMessage = res.message;
        if (res.success) {
          _drvFirstNameCtrl.clear();
          _drvLastNameCtrl.clear();
          _drvNinCtrl.clear();
          _drvPhoneCtrl.text = '+224 ';
          _drvEmergencyPhoneCtrl.text = '+224 ';
          _drvEmergencyNameCtrl.clear();
          _drvEmergencyRelation = 'Famille';
          _drvEmailCtrl.clear();
          _drvAddressCtrl.clear();
          _drvLicenseCtrl.clear();
          _drvLicenseStatus = 'VALIDE';
          _drvLicenseStatusNoteCtrl.clear();
          _drvCniStatus = 'VALIDE';
          _drvCniStatusNoteCtrl.clear();
          _driverDocs.clear();
          _previewBytesCache.clear();
        }
      });
    }
  }

  Future<void> _submitOwner({required bool preferOffline}) async {
    if (!_ownerFormKey.currentState!.validate()) return;
    final user = widget.authService.currentUser!;

    setState(() {
      _isSubmitting = true;
      _statusMessage = null;
    });

    final effectiveCommune = user.isCommuneRestricted
        ? (user.assignedCommuneName ?? _ownSelectedCommune)
        : (_ownSelectedCommune ?? _allCommunes.first);

    final ownUnionRef = _resolveUnionReference(_ownSelectedUnionId);
    final payload = <String, dynamic>{
      'ownerType': _ownerType,
      'firstName': _ownFirstNameCtrl.text.trim(),
      'lastName': _ownLastNameCtrl.text.trim(),
      'businessName':
          _ownerType == 'ENTREPRISE' ? _ownBusinessNameCtrl.text.trim() : null,
      'taxNumber': _ownerType == 'ENTREPRISE' ? _ownTaxNumberCtrl.text.trim() : null,
      'nin': _ownNinCtrl.text.trim().isEmpty ? null : _ownNinCtrl.text.trim().toUpperCase(),
      'phoneNumber': _ownPhoneCtrl.text.trim(),
      'email': _ownEmailCtrl.text.trim().isEmpty ? null : _ownEmailCtrl.text.trim(),
      'address': _ownAddressCtrl.text.trim().isEmpty ? null : _ownAddressCtrl.text.trim(),
      'commune': effectiveCommune,
      if (user.isCommuneRestricted && user.communeId != null) 'communeId': user.communeId,
      'unionId': ownUnionRef['unionId'],
      if (ownUnionRef['unionClientGeneratedId'] != null)
        'unionClientGeneratedId': ownUnionRef['unionClientGeneratedId'],
      'registeredByUserId': user.id,
      if (_currentGps?.hasCoordinates == true) ...{
        'latitude': _currentGps!.latitude,
        'longitude': _currentGps!.longitude,
        'gpsCapturedAt': _currentGps!.capturedAt?.toIso8601String(),
      },
      'documents': _ownerDocs.values.map((d) => d.toJson()).toList(),
    };

    final knownOffline = widget.syncManager != null &&
        widget.syncManager!.hasVerifiedConnectivity &&
        !widget.syncManager!.isOnline;

    final res = await _apiService.submitRegistration(
      entityType: 'OWNER',
      payload: payload,
      preferOffline: preferOffline,
      knownOffline: knownOffline,
    );

    final createdOwnerKey = res.success
        ? ((res.mode == 'ONLINE' && res.recordId != null && res.recordId!.isNotEmpty)
            ? res.recordId!
            : (res.clientGeneratedId != null ? 'local:${res.clientGeneratedId}' : null))
        : null;

    await _refreshOutboxAndCatalog(
      awaitNetwork: false,
      preferredOwnerKey: createdOwnerKey,
    );

    if (mounted) {
      setState(() {
        _isSubmitting = false;
        _statusIsError = !res.success;
        _statusMessage = res.message;
        if (res.success) {
          _ownFirstNameCtrl.clear();
          _ownLastNameCtrl.clear();
          _ownBusinessNameCtrl.clear();
          _ownTaxNumberCtrl.clear();
          _ownNinCtrl.clear();
          _ownPhoneCtrl.text = '+224 ';
          _ownEmailCtrl.clear();
          _ownAddressCtrl.clear();
          _ownerDocs.clear();
          _previewBytesCache.clear();
        }
      });
    }
  }

  Future<void> _submitVehicle({required bool preferOffline}) async {
    if (!_vehicleFormKey.currentState!.validate()) return;
    final user = widget.authService.currentUser!;

    final chosenOwner = _findCatalogEntryByKey(_catalog.owners, _selectedOwnerKey);
    if (chosenOwner == null) {
      setState(() {
        _statusIsError = true;
        _statusMessage =
            'Veuillez d abord enregistrer ou sélectionner un propriétaire pour ce véhicule.';
      });
      return;
    }

    if (_vehCardStatus == 'VALIDE' && !_vehicleDocs.containsKey('CARTE_GRISE')) {
      setState(() {
        _statusIsError = true;
        _statusMessage =
            'La photo de la carte grise (recto) est obligatoire lorsque son statut est VALIDE.';
      });
      return;
    }

    if (_vehCardVersoStatus == 'VALIDE' && !_vehicleDocs.containsKey('CARTE_GRISE_VERSO')) {
      setState(() {
        _statusIsError = true;
        _statusMessage =
            'La photo du verso de la carte grise est obligatoire lorsque vous sélectionnez le statut VALIDE.';
      });
      return;
    }

    setState(() {
      _isSubmitting = true;
      _statusMessage = null;
    });

    final chosenDriver = _findCatalogEntryByKey(_catalog.drivers, _selectedDriverKey);

    final vehicleDocumentsJson = <Map<String, dynamic>>[];
    for (final entry in _vehicleDocs.entries) {
      final isCarteGrise = entry.key == 'CARTE_GRISE';
      final isCarteGriseVerso = entry.key == 'CARTE_GRISE_VERSO';
      final resolvedStatus = isCarteGrise
          ? _vehCardStatus
          : (isCarteGriseVerso
              ? (_vehCardVersoStatus.isNotEmpty ? _vehCardVersoStatus : 'VALIDE')
              : 'VALIDE');
      final resolvedNote = isCarteGrise
          ? (_vehCardStatusNoteCtrl.text.trim().isNotEmpty
              ? _vehCardStatusNoteCtrl.text.trim()
              : null)
          : (isCarteGriseVerso && _vehCardVersoStatusNoteCtrl.text.trim().isNotEmpty
              ? _vehCardVersoStatusNoteCtrl.text.trim()
              : null);
      vehicleDocumentsJson.add(
        entry.value.toJson(
          overrideStatus: resolvedStatus,
          overrideStatusNote: resolvedNote,
        ),
      );
    }
    if (_vehCardStatus != 'VALIDE' &&
        !vehicleDocumentsJson.any((d) => d['category'] == 'CARTE_GRISE')) {
      vehicleDocumentsJson.add({
        'category': 'CARTE_GRISE',
        'status': _vehCardStatus,
        if (_vehCardStatusNoteCtrl.text.trim().isNotEmpty)
          'statusNote': _vehCardStatusNoteCtrl.text.trim(),
      });
    }
    if (_vehCardVersoStatus.isNotEmpty &&
        _vehCardVersoStatus != 'VALIDE' &&
        !vehicleDocumentsJson.any((d) => d['category'] == 'CARTE_GRISE_VERSO')) {
      vehicleDocumentsJson.add({
        'category': 'CARTE_GRISE_VERSO',
        'status': _vehCardVersoStatus,
        if (_vehCardVersoStatusNoteCtrl.text.trim().isNotEmpty)
          'statusNote': _vehCardVersoStatusNoteCtrl.text.trim(),
      });
    }

    final payload = <String, dynamic>{
      'ownerId': chosenOwner['id'],
      'ownerClientGeneratedId': chosenOwner['clientGeneratedId'],
      'ownerNin': chosenOwner['nin'],
      'ownerPhone': chosenOwner['phoneNumber'],
      'driverId': chosenDriver?['id'],
      'driverClientGeneratedId': chosenDriver?['clientGeneratedId'],
      'transportLineId': _selectedLineId,
      'plateNumber': _vehPlateCtrl.text.trim().toUpperCase().replaceAll(RegExp(r'\s+'), ' '),
      'registrationCardNumber': _vehCardCtrl.text.trim().isEmpty
          ? null
          : _vehCardCtrl.text.trim().toUpperCase(),
      'chassisVin': _vehVinCtrl.text.replaceAll(RegExp(r'\s+'), '').trim().toUpperCase(),
      'atrNumber': _vehAtrCtrl.text.trim().isEmpty ? null : _vehAtrCtrl.text.trim().toUpperCase(),
      'aotucLicenseNumber': _vehAotucLicCtrl.text.trim().isEmpty ? null : _vehAotucLicCtrl.text.trim().toUpperCase(),
      'vehicleType': _vehType,
      'make': _vehMakeCtrl.text.trim(),
      'model': _vehModelCtrl.text.trim(),
      'year': int.tryParse(_vehYearCtrl.text.trim()) ?? 2020,
      'seatingCapacity': int.tryParse(_vehSeatsCtrl.text.trim()) ?? 5,
      'inspectionCertificateNumber': _vehInspCertCtrl.text.trim().isEmpty
          ? null
          : _vehInspCertCtrl.text.trim().toUpperCase(),
      'inspectionCenter': _vehInspCenterCtrl.text.trim(),
      'inspectionExpirationDate': _vehInspExpCtrl.text.trim(),
      if (user.isCommuneRestricted && user.communeId != null) 'communeId': user.communeId,
      'registeredByUserId': user.id,
      if (_currentGps?.hasCoordinates == true) ...{
        'latitude': _currentGps!.latitude,
        'longitude': _currentGps!.longitude,
        'gpsCapturedAt': _currentGps!.capturedAt?.toIso8601String(),
      },
      'documents': vehicleDocumentsJson,
    };

    final knownOffline = widget.syncManager != null &&
        widget.syncManager!.hasVerifiedConnectivity &&
        !widget.syncManager!.isOnline;

    final res = await _apiService.submitRegistration(
      entityType: 'VEHICLE',
      payload: payload,
      preferOffline: preferOffline,
      knownOffline: knownOffline,
    );

    final preservedOwnerKey = _selectedOwnerKey;
    await _refreshOutboxAndCatalog(
      awaitNetwork: false,
      preferredOwnerKey: preservedOwnerKey,
    );

    if (mounted) {
      setState(() {
        _isSubmitting = false;
        _statusIsError = !res.success;
        _statusMessage = res.message;
        if (res.success) {
          _vehPlateCtrl.clear();
          _vehCardCtrl.clear();
          _vehVinCtrl.clear();
          _vehAtrCtrl.clear();
          _vehAotucLicCtrl.clear();
          _vehMakeCtrl.clear();
          _vehModelCtrl.clear();
          _vehInspCertCtrl.clear();
          _selectedDriverKey = null;
          _selectedLineId = null;
          _vehCardStatus = 'VALIDE';
          _vehCardStatusNoteCtrl.clear();
          _vehCardVersoStatus = '';
          _vehCardVersoStatusNoteCtrl.clear();
          _vehicleDocs.clear();
          _previewBytesCache.clear();
        }
      });
    }
  }

  Future<void> _submitUnion({required bool preferOffline}) async {
    if (!_unionFormKey.currentState!.validate()) return;
    final user = widget.authService.currentUser!;

    setState(() {
      _isSubmitting = true;
      _statusMessage = null;
    });

    final fonctionValue = _unionFonction == 'Autre'
        ? _unionCustomFonctionCtrl.text.trim()
        : _unionFonction;

    final rawPhone = _unionPhoneCtrl.text.trim();
    final compactPhone = rawPhone.replaceAll(RegExp(r'[\s\-\.\(\)]'), '');
    String? normalizedPhone;
    if (compactPhone.isNotEmpty && compactPhone != '+224' && compactPhone != '00224') {
      if (compactPhone.startsWith('00224')) {
        normalizedPhone = '+${compactPhone.substring(2)}';
      } else if (compactPhone.startsWith('+224')) {
        normalizedPhone = compactPhone;
      } else {
        normalizedPhone = '+224$compactPhone';
      }
    }

    final payload = <String, dynamic>{
      'code': _unionCodeCtrl.text.trim().toUpperCase(),
      'name': _unionNameCtrl.text.trim(),
      'registrationNumber': _unionRegNumCtrl.text.trim().isEmpty
          ? null
          : _unionRegNumCtrl.text.trim(),
      'presidentName': _unionLeaderCtrl.text.trim().isEmpty
          ? null
          : _unionLeaderCtrl.text.trim(),
      'fonction': fonctionValue.isEmpty ? null : fonctionValue,
      'cniNumber': _unionCniCtrl.text.trim().isEmpty
          ? null
          : _unionCniCtrl.text.trim().toUpperCase(),
      'contactPhone': normalizedPhone,
      'contactEmail': _unionEmailCtrl.text.trim().isEmpty
          ? null
          : _unionEmailCtrl.text.trim().toLowerCase(),
      'headquartersAddress': _unionAddressCtrl.text.trim().isEmpty
          ? null
          : _unionAddressCtrl.text.trim(),
      if ((_unionSelectedCommune == null || user.isCommuneRestricted) && user.communeId != null)
        'communeId': user.communeId,
      'commune': _unionSelectedCommune ?? user.assignedCommuneName,
      'status': 'ACTIF',
      'registeredByUserId': user.id,
      if (_currentGps?.hasCoordinates == true) ...{
        'latitude': _currentGps!.latitude,
        'longitude': _currentGps!.longitude,
        'gpsCapturedAt': _currentGps!.capturedAt?.toIso8601String(),
      },
      'documents': _unionDocs.values.map((d) => d.toJson()).toList(),
    };

    final knownOffline = widget.syncManager != null &&
        widget.syncManager!.hasVerifiedConnectivity &&
        !widget.syncManager!.isOnline;

    final res = await _apiService.submitRegistration(
      entityType: 'UNION',
      payload: payload,
      preferOffline: preferOffline,
      knownOffline: knownOffline,
    );

    await _refreshOutboxAndCatalog(awaitNetwork: false);

    if (mounted) {
      setState(() {
        _isSubmitting = false;
        _statusIsError = !res.success;
        _statusMessage = res.message;
        if (res.success) {
          _unionCodeCtrl.clear();
          _unionNameCtrl.clear();
          _unionRegNumCtrl.clear();
          _unionLeaderCtrl.clear();
          _unionCustomFonctionCtrl.clear();
          _unionCniCtrl.clear();
          _unionPhoneCtrl.text = '+224 ';
          _unionEmailCtrl.clear();
          _unionAddressCtrl.clear();
          _unionDocs.clear();
          _previewBytesCache.clear();
        }
      });
    }
  }

  Future<void> _runSearch() async {
    setState(() {
      _isSearching = true;
    });
    final found = await _apiService.searchExistingRecords(_searchCtrl.text);
    if (mounted) {
      setState(() {
        _searchResults = found;
        _isSearching = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final user = widget.authService.currentUser;

    if (user == null || !user.canRegisterFieldRecords) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24.0),
          child: Card(
            color: const Color(0xFFFEF2F2),
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(12),
              side: const BorderSide(color: Color(0xFFDC2626)),
            ),
            child: Padding(
              padding: const EdgeInsets.all(20.0),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const Icon(Icons.lock_person, size: 42, color: Color(0xFFDC2626)),
                  const SizedBox(height: 12),
                  const Text(
                    'Accès Restreint — Enrôlement Terrain',
                    style: TextStyle(
                      fontWeight: FontWeight.bold,
                      fontSize: 15,
                      color: Color(0xFF991B1B),
                    ),
                  ),
                  const SizedBox(height: 8),
                  Text(
                    'Votre rôle (${user?.primaryRoleLabel ?? "Non autorisé"}) ne dispose pas de la permission "drivers.create" requise.',
                    textAlign: TextAlign.center,
                    style: const TextStyle(fontSize: 12, color: Color(0xFF991B1B)),
                  ),
                ],
              ),
            ),
          ),
        ),
      );
    }

    return SingleChildScrollView(
      padding: const EdgeInsets.all(14.0),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // 1. Outbox Queue & Sync Header
          Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: const Color(0xFFF8FAFC),
              borderRadius: BorderRadius.circular(10),
              border: Border.all(color: const Color(0xFFCBD5E1)),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Expanded(
                      child: Row(
                        children: [
                          const Icon(Icons.outbox, color: Color(0xFF0B1E36), size: 20),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              'File d attente (${user.firstName}) : $_pendingCount dossier(s)',
                              key: const Key('pending_drafts_counter'),
                              style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 12),
                            ),
                          ),
                        ],
                      ),
                    ),
                    if (widget.syncManager != null) ...[
                      Container(
                        key: const Key('enrolment_connectivity_badge'),
                        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                        decoration: BoxDecoration(
                          color: widget.syncManager!.isOnline
                              ? const Color(0xFFDCFCE7)
                              : const Color(0xFFFEE2E2),
                          borderRadius: BorderRadius.circular(8),
                        ),
                        child: Text(
                          widget.syncManager!.isOnline ? 'EN LIGNE' : 'HORS-LIGNE',
                          style: TextStyle(
                            fontSize: 9,
                            fontWeight: FontWeight.bold,
                            color: widget.syncManager!.isOnline
                                ? const Color(0xFF166534)
                                : const Color(0xFF991B1B),
                          ),
                        ),
                      ),
                      const SizedBox(width: 6),
                    ],
                    TextButton.icon(
                      key: const Key('sync_drafts_button'),
                      onPressed: ((_pendingCount > 0 || (_statusCounts['FAILED'] ?? 0) > 0) &&
                              !(_isSyncing || (widget.syncManager?.isSyncing ?? false)))
                          ? _syncDraftsNow
                          : null,
                      icon: const Icon(Icons.sync, size: 14),
                      label: Text(
                        (_isSyncing || (widget.syncManager?.isSyncing ?? false))
                            ? 'Synchro...'
                            : 'Envoyer',
                        style: const TextStyle(fontSize: 11),
                      ),
                    ),
                  ],
                ),
                if ((_statusCounts['TOTAL'] ?? 0) > 0) ...[
                  const SizedBox(height: 6),
                  Wrap(
                    spacing: 6,
                    runSpacing: 4,
                    children: [
                      if ((_statusCounts['PENDING'] ?? 0) > 0)
                        _buildMiniSyncPill(
                          'En attente: ${_statusCounts['PENDING']}',
                          const Color(0xFFFEF3C7),
                          const Color(0xFF92400E),
                        ),
                      if ((_statusCounts['SYNCING'] ?? 0) > 0 ||
                          (widget.syncManager?.isSyncing ?? false))
                        _buildMiniSyncPill(
                          'Synchronisation en cours',
                          const Color(0xFFDBEAFE),
                          const Color(0xFF1E40AF),
                        ),
                      if ((_statusCounts['SYNCED'] ?? 0) > 0)
                        _buildMiniSyncPill(
                          'Synchronisé avec succès: ${_statusCounts['SYNCED']}',
                          const Color(0xFFD1FAE5),
                          const Color(0xFF065F46),
                        ),
                      if ((_statusCounts['FAILED'] ?? 0) > 0)
                        _buildMiniSyncPill(
                          'Échec: ${_statusCounts['FAILED']}',
                          const Color(0xFFFEE2E2),
                          const Color(0xFF991B1B),
                        ),
                      if ((_statusCounts['CONFLICT'] ?? 0) > 0)
                        _buildMiniSyncPill(
                          'Action nécessaire: ${_statusCounts['CONFLICT']}',
                          const Color(0xFFFFEDD5),
                          const Color(0xFF9A3412),
                        ),
                    ],
                  ),
                ],
              ],
            ),
          ),
          const SizedBox(height: 10),

          // 2. Commune Scope Lock / Selector Banner
          _buildCommuneScopeBanner(user),
          const SizedBox(height: 10),

          // 3. GPS Capture Bar
          _buildGpsCaptureBar(),
          const SizedBox(height: 12),

          // 4. Section Switcher (Chauffeur | Propriétaire | Véhicule | Syndicat | Recherche)
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Row(
              children: [
                _buildTabChip(
                  index: 0,
                  key: const Key('tab_driver_registration'),
                  icon: Icons.badge_outlined,
                  label: '1. Chauffeur',
                ),
                const SizedBox(width: 6),
                _buildTabChip(
                  index: 1,
                  key: const Key('tab_owner_registration'),
                  icon: Icons.business_center_outlined,
                  label: '2. Propriétaire',
                ),
                const SizedBox(width: 6),
                _buildTabChip(
                  index: 2,
                  key: const Key('tab_vehicle_registration'),
                  icon: Icons.directions_bus_outlined,
                  label: '3. Véhicule',
                ),
                const SizedBox(width: 6),
                _buildTabChip(
                  index: 3,
                  key: const Key('tab_union_registration'),
                  icon: Icons.groups_outlined,
                  label: '4. Syndicat',
                ),
                const SizedBox(width: 6),
                _buildTabChip(
                  index: 4,
                  key: const Key('tab_search_duplicates'),
                  icon: Icons.manage_search,
                  label: 'Recherche / Doublons',
                ),
              ],
            ),
          ),
          const SizedBox(height: 12),

          // 5. Status / Error Feedback Banner
          if (_statusMessage != null)
            Container(
              key: const Key('registration_status_banner'),
              margin: const EdgeInsets.only(bottom: 12),
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: _statusIsError ? const Color(0xFFFEF2F2) : const Color(0xFFECFDF5),
                borderRadius: BorderRadius.circular(10),
                border: Border.all(
                  color: _statusIsError ? const Color(0xFFDC2626) : const Color(0xFF10B981),
                ),
              ),
              child: Row(
                children: [
                  Icon(
                    _statusIsError ? Icons.error_outline : Icons.check_circle_outline,
                    color: _statusIsError ? const Color(0xFFDC2626) : const Color(0xFF059669),
                    size: 20,
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      _statusMessage!,
                      style: TextStyle(
                        fontSize: 11,
                        fontWeight: FontWeight.w600,
                        color: _statusIsError
                            ? const Color(0xFF991B1B)
                            : const Color(0xFF065F46),
                      ),
                    ),
                  ),
                ],
              ),
            ),

          // 6. Active Form Section
          if (_activeSection == 0) _buildDriverSection(user),
          if (_activeSection == 1) _buildOwnerSection(user),
          if (_activeSection == 2) _buildVehicleSection(user),
          if (_activeSection == 3) _buildUnionSection(user),
          if (_activeSection == 4) _buildSearchSection(),
        ],
      ),
    );
  }

  Widget _buildTabChip({
    required int index,
    required Key key,
    required IconData icon,
    required String label,
  }) {
    final isSelected = _activeSection == index;
    return ChoiceChip(
      key: key,
      selected: isSelected,
      onSelected: (_) {
        setState(() {
          _activeSection = index;
          _statusMessage = null;
        });
      },
      avatar: Icon(
        icon,
        size: 16,
        color: isSelected ? Colors.white : const Color(0xFF0B1E36),
      ),
      label: Text(
        label,
        style: TextStyle(
          fontSize: 11,
          fontWeight: FontWeight.bold,
          color: isSelected ? Colors.white : const Color(0xFF0B1E36),
        ),
      ),
      selectedColor: const Color(0xFF0B1E36),
      backgroundColor: Colors.white,
    );
  }

  Widget _buildCommuneScopeBanner(MobileUser user) {
    if (user.isCommuneRestricted) {
      return Container(
        key: const Key('locked_commune_banner'),
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        decoration: BoxDecoration(
          color: const Color(0xFFECFDF5),
          borderRadius: BorderRadius.circular(8),
          border: Border.all(color: const Color(0xFF10B981)),
        ),
        child: Row(
          children: [
            const Icon(Icons.location_on, size: 18, color: Color(0xFF059669)),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                'Périmètre Territorial Assigné : Commune de ${user.assignedCommuneName ?? "Non définie"} (${user.commune?.code ?? ""}) — Verrouillé',
                style: const TextStyle(
                  fontSize: 11,
                  fontWeight: FontWeight.bold,
                  color: Color(0xFF065F46),
                ),
              ),
            ),
            const Icon(Icons.lock, size: 16, color: Color(0xFF059669)),
          ],
        ),
      );
    }

    return DropdownButtonFormField<String>(
      key: const Key('commune_dropdown'),
      isExpanded: true,
      initialValue: _drvSelectedCommune ?? _allCommunes.first,
      decoration: const InputDecoration(
        labelText: 'Commune d Affectation Terrain *',
        border: OutlineInputBorder(),
        contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
      ),
      items: _allCommunes
          .map((c) => DropdownMenuItem(value: c, child: Text(c)))
          .toList(),
      onChanged: (v) {
        setState(() {
          _drvSelectedCommune = v;
          _ownSelectedCommune = v;
        });
      },
    );
  }

  Widget _buildGpsCaptureBar() {
    final hasFix = _currentGps?.hasCoordinates == true;
    return Container(
      key: const Key('gps_capture_card'),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      decoration: BoxDecoration(
        color: hasFix ? const Color(0xFFF0FDF4) : const Color(0xFFF8FAFC),
        borderRadius: BorderRadius.circular(8),
        border: Border.all(
          color: hasFix ? const Color(0xFF22C55E) : const Color(0xFFCBD5E1),
        ),
      ),
      child: Row(
        children: [
          Icon(
            hasFix ? Icons.gps_fixed : Icons.gps_not_fixed,
            size: 18,
            color: hasFix ? const Color(0xFF15803D) : const Color(0xFF475569),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              _currentGps?.message ??
                  'Coordonnées GPS terrain : non capturées (cliquez sur Capturer GPS)',
              key: const Key('gps_status_text'),
              style: TextStyle(
                fontSize: 11,
                fontWeight: hasFix ? FontWeight.bold : FontWeight.normal,
                color: hasFix ? const Color(0xFF166534) : Colors.black87,
              ),
            ),
          ),
          TextButton.icon(
            key: const Key('capture_gps_button'),
            onPressed: _isCapturingGps ? null : _handleCaptureGps,
            icon: const Icon(Icons.my_location, size: 14),
            label: Text(
              _isCapturingGps ? 'Acquisition...' : 'Capturer GPS',
              style: const TextStyle(fontSize: 11, fontWeight: FontWeight.bold),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildMiniSyncPill(String text, Color bg, Color fg) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
      decoration: BoxDecoration(
        color: bg,
        borderRadius: BorderRadius.circular(6),
      ),
      child: Text(
        text,
        style: TextStyle(fontSize: 9, fontWeight: FontWeight.bold, color: fg),
      ),
    );
  }

  Widget _buildDocumentCaptureRow({
    required Map<String, CapturedDocument> docsMap,
    required String category,
    required String label,
  }) {
    final captured = docsMap[category];
    final Uint8List? previewBytes = _getCachedPreviewBytes(
      category,
      captured?.base64Data,
    );

    return Container(
      margin: const EdgeInsets.only(bottom: 8),
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
      decoration: BoxDecoration(
        color: captured != null ? const Color(0xFFF0FDF4) : Colors.white,
        borderRadius: BorderRadius.circular(8),
        border: Border.all(
          color: captured != null ? const Color(0xFF22C55E) : const Color(0xFFCBD5E1),
        ),
      ),
      child: Row(
        children: [
          if (previewBytes != null && previewBytes.isNotEmpty)
            ClipRRect(
              borderRadius: BorderRadius.circular(6),
              child: Image.memory(
                previewBytes,
                key: Key('preview_img_$category'),
                width: 42,
                height: 42,
                fit: BoxFit.cover,
                errorBuilder: (_, __, ___) => const Icon(
                  Icons.broken_image_outlined,
                  size: 22,
                  color: Color(0xFFD97706),
                ),
              ),
            )
          else
            Icon(
              captured != null ? Icons.check_circle : Icons.camera_alt_outlined,
              size: 18,
              color: captured != null ? const Color(0xFF16A34A) : Colors.black54,
            ),
          const SizedBox(width: 8),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  label,
                  style: const TextStyle(fontSize: 11, fontWeight: FontWeight.bold),
                ),
                if (captured != null)
                  Text(
                    '${captured.originalName} (${(captured.sizeBytes / 1024).toStringAsFixed(1)} Ko)',
                    style: const TextStyle(fontSize: 10, color: Color(0xFF166534)),
                  ),
              ],
            ),
          ),
          if (captured != null)
            TextButton.icon(
              key: Key('retake_btn_$category'),
              onPressed: () => _handlePickDocument(
                targetMap: docsMap,
                category: category,
                label: label,
                source: ImageSource.camera,
              ),
              icon: const Icon(Icons.replay, size: 14, color: Color(0xFFB45309)),
              label: const Text(
                'Reprendre',
                style: TextStyle(
                  fontSize: 10,
                  fontWeight: FontWeight.bold,
                  color: Color(0xFFB45309),
                ),
              ),
            ),
          IconButton(
            key: Key('cam_btn_$category'),
            onPressed: () => _handlePickDocument(
              targetMap: docsMap,
              category: category,
              label: label,
              source: ImageSource.camera,
            ),
            icon: const Icon(Icons.photo_camera, size: 18, color: Color(0xFF0B1E36)),
            tooltip: 'Prendre une photo (Caméra)',
          ),
          IconButton(
            key: Key('gal_btn_$category'),
            onPressed: () => _handlePickDocument(
              targetMap: docsMap,
              category: category,
              label: label,
              source: ImageSource.gallery,
            ),
            icon: const Icon(Icons.folder_open, size: 18, color: Color(0xFF0B1E36)),
            tooltip: 'Choisir depuis la galerie',
          ),
        ],
      ),
    );
  }

  Widget _buildSubmitButtons({
    required VoidCallback onOnlineSubmit,
    required VoidCallback onOfflineSubmit,
    required String offlineKey,
    required String onlineKey,
  }) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        ElevatedButton.icon(
          key: Key(onlineKey),
          onPressed: _isSubmitting ? null : onOnlineSubmit,
          icon: const Icon(Icons.cloud_upload, color: Colors.white),
          label: Text(
            _isSubmitting ? 'Traitement en cours...' : 'Enregistrer & Transmettre au Serveur',
            style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 12),
          ),
          style: ElevatedButton.styleFrom(
            backgroundColor: const Color(0xFF009460),
            foregroundColor: Colors.white,
            padding: const EdgeInsets.symmetric(vertical: 13),
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
          ),
        ),
        const SizedBox(height: 8),
        OutlinedButton.icon(
          key: Key(offlineKey),
          onPressed: _isSubmitting ? null : onOfflineSubmit,
          icon: const Icon(Icons.save_alt, color: Color(0xFF0B1E36)),
          label: const Text(
            'Enregistrer Hors-Ligne (Chiffré AES-256)',
            style: TextStyle(
              fontWeight: FontWeight.bold,
              fontSize: 12,
              color: Color(0xFF0B1E36),
            ),
          ),
          style: OutlinedButton.styleFrom(
            padding: const EdgeInsets.symmetric(vertical: 12),
            side: const BorderSide(color: Color(0xFF0B1E36)),
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
          ),
        ),
      ],
    );
  }

  // ===========================================================================
  // 1. DRIVER FORM SECTION
  // ===========================================================================
  Widget _buildDriverSection(MobileUser user) {
    return Form(
      key: _driverFormKey,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const Text(
            'A. ENRÔLEMENT CHAUFFEUR PROFESSIONNEL',
            style: TextStyle(
              fontWeight: FontWeight.bold,
              fontSize: 13,
              color: Color(0xFF0B1E36),
            ),
          ),
          const SizedBox(height: 10),
          Row(
            children: [
              Expanded(
                child: TextFormField(
                  key: const Key('driver_firstname_input'),
                  controller: _drvFirstNameCtrl,
                  decoration: const InputDecoration(
                    labelText: 'Prénom *',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                  validator: (v) => v == null || v.trim().length < 2 ? 'Requis' : null,
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: TextFormField(
                  key: const Key('driver_lastname_input'),
                  controller: _drvLastNameCtrl,
                  decoration: const InputDecoration(
                    labelText: 'Nom *',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                  validator: (v) => v == null || v.trim().length < 2 ? 'Requis' : null,
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),
          Row(
            children: [
              Expanded(
                child: TextFormField(
                  key: const Key('driver_nin_input'),
                  controller: _drvNinCtrl,
                  decoration: const InputDecoration(
                    labelText: 'N° NIM / NIN (optionnel)',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                  validator: (v) {
                    final clean = (v ?? '').trim();
                    if (clean.isEmpty) return null;
                    return clean.length < 5 ? 'Min. 5 caractères si saisi' : null;
                  },
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: TextFormField(
                  key: const Key('driver_phone_input'),
                  controller: _drvPhoneCtrl,
                  keyboardType: TextInputType.phone,
                  decoration: const InputDecoration(
                    labelText: 'Téléphone (+224) *',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                  validator: (v) =>
                      v == null || v.trim().length < 8 ? 'Téléphone requis' : null,
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          // Emergency Contact Row (Primary Phone vs Emergency Contact clearly distinguished)
          Row(
            children: [
              Expanded(
                flex: 3,
                child: TextFormField(
                  key: const Key('driver_emergency_phone_input'),
                  controller: _drvEmergencyPhoneCtrl,
                  keyboardType: TextInputType.phone,
                  decoration: const InputDecoration(
                    labelText: "Tél. Urgence (+224)",
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 8, vertical: 6),
                  ),
                  validator: (v) {
                    final raw = (v ?? '').trim();
                    if (raw.isEmpty || raw == '+224') return null;
                    final cleaned = raw.replaceAll(RegExp(r'[\s\-\.\(\)]'), '');
                    if (!RegExp(r'^(\+224|00224)?[6][0-9]{8}$').hasMatch(cleaned)) {
                      return "Numéro d'urgence invalide";
                    }
                    final primaryCleaned =
                        _drvPhoneCtrl.text.replaceAll(RegExp(r'[\s\-\.\(\)]'), '');
                    if (cleaned == primaryCleaned ||
                        cleaned.replaceFirst(RegExp(r'^(\+224|00224)'), '') ==
                            primaryCleaned.replaceFirst(RegExp(r'^(\+224|00224)'), '')) {
                      return "Différent du N° principal";
                    }
                    return null;
                  },
                ),
              ),
              const SizedBox(width: 6),
              Expanded(
                flex: 3,
                child: TextFormField(
                  key: const Key('driver_emergency_name_input'),
                  controller: _drvEmergencyNameCtrl,
                  decoration: const InputDecoration(
                    labelText: 'Nom Contact Urgence',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 8, vertical: 6),
                  ),
                ),
              ),
              const SizedBox(width: 6),
              Expanded(
                flex: 2,
                child: DropdownButtonFormField<String>(
                  key: const Key('driver_emergency_relation_dropdown'),
                  initialValue: _drvEmergencyRelation,
                  isExpanded: true,
                  decoration: const InputDecoration(
                    labelText: 'Lien',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 6, vertical: 6),
                  ),
                  items: const [
                    DropdownMenuItem(value: 'Famille', child: Text('Famille', style: TextStyle(fontSize: 11))),
                    DropdownMenuItem(value: 'Conjoint(e)', child: Text('Conjoint(e)', style: TextStyle(fontSize: 11))),
                    DropdownMenuItem(value: 'Parent', child: Text('Parent', style: TextStyle(fontSize: 11))),
                    DropdownMenuItem(value: 'Frère/Sœur', child: Text('Frère/Sœur', style: TextStyle(fontSize: 11))),
                    DropdownMenuItem(value: 'Ami(e)', child: Text('Ami(e)', style: TextStyle(fontSize: 11))),
                    DropdownMenuItem(value: 'Collègue', child: Text('Collègue', style: TextStyle(fontSize: 11))),
                    DropdownMenuItem(value: 'Autre', child: Text('Autre', style: TextStyle(fontSize: 11))),
                  ],
                  onChanged: (v) => setState(() => _drvEmergencyRelation = v ?? 'Famille'),
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          Row(
            children: [
              Expanded(
                child: TextFormField(
                  key: const Key('driver_email_input'),
                  controller: _drvEmailCtrl,
                  keyboardType: TextInputType.emailAddress,
                  decoration: const InputDecoration(
                    labelText: 'Email (optionnel)',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: TextFormField(
                  key: const Key('driver_dob_input'),
                  controller: _drvDobCtrl,
                  decoration: const InputDecoration(
                    labelText: 'Date de naissance (AAAA-MM-JJ)',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),
          TextFormField(
            key: const Key('driver_address_input'),
            controller: _drvAddressCtrl,
            decoration: const InputDecoration(
              labelText: 'Adresse / Quartier de résidence',
              border: OutlineInputBorder(),
              contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
            ),
          ),
          const SizedBox(height: 10),
          Row(
            children: [
              Expanded(
                flex: 2,
                child: TextFormField(
                  key: const Key('driver_license_input'),
                  controller: _drvLicenseCtrl,
                  decoration: const InputDecoration(
                    labelText: 'N° Permis de Conduire (optionnel)',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                  validator: (v) {
                    final clean = (v ?? '').trim();
                    if (clean.isEmpty) return null;
                    return clean.length < 4 ? 'Min. 4 caractères si saisi' : null;
                  },
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: DropdownButtonFormField<String>(
                  initialValue: _drvLicenseCategory,
                  decoration: const InputDecoration(
                    labelText: 'Catégorie',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                  items: const [
                    DropdownMenuItem(value: 'A', child: Text('A (Moto)')),
                    DropdownMenuItem(value: 'B', child: Text('B (Taxi)')),
                    DropdownMenuItem(value: 'C1', child: Text('C1 (Minibus)')),
                    DropdownMenuItem(value: 'C', child: Text('C')),
                    DropdownMenuItem(value: 'D', child: Text('D (Bus)')),
                  ],
                  onChanged: (v) => setState(() => _drvLicenseCategory = v!),
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),
          Row(
            children: [
              Expanded(
                child: TextFormField(
                  key: const Key('driver_license_exp_input'),
                  controller: _drvLicenseExpCtrl,
                  decoration: const InputDecoration(
                    labelText: 'Expiration Permis (AAAA-MM-JJ, optionnel)',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: DropdownButtonFormField<String?>(
                  isExpanded: true,
                  initialValue: _drvSelectedUnionId,
                  decoration: const InputDecoration(
                    labelText: 'Syndicat / Organisation',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                  items: [
                    const DropdownMenuItem<String?>(
                      value: null,
                      child: Text('Indépendant (Aucun)'),
                    ),
                    ..._catalog.unions.map(
                      (u) => DropdownMenuItem<String?>(
                        value: (u['id'] ?? u['clientGeneratedId'])?.toString(),
                        child: Text(
                          u['name'] != null && u['name'].toString().isNotEmpty
                              ? '${u['code']} — ${u['name']}'
                              : '${u['code']}',
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                    ),
                  ],
                  onChanged: (v) => setState(() => _drvSelectedUnionId = v),
                ),
              ),
            ],
          ),
          const SizedBox(height: 12),
          const Text(
            'Photographie & Pièces Justificatives du Chauffeur',
            style: TextStyle(fontSize: 11, fontWeight: FontWeight.bold),
          ),
          const SizedBox(height: 6),
          Row(
            children: [
              Expanded(
                child: DropdownButtonFormField<String>(
                  key: const Key('driver_license_status_dropdown'),
                  isExpanded: true,
                  initialValue: _drvLicenseStatus,
                  decoration: const InputDecoration(
                    labelText: 'Statut Permis',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                  items: const [
                    DropdownMenuItem(
                      value: 'VALIDE',
                      child: Text('VALIDE', overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 12)),
                    ),
                    DropdownMenuItem(
                      value: 'NON_VALIDE',
                      child: Text('NON VALIDE', overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 12)),
                    ),
                    DropdownMenuItem(
                      value: 'PAS_DISPONIBLE',
                      child: Text('PAS DISPONIBLE', overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 12)),
                    ),
                  ],
                  onChanged: (v) {
                    if (v != null) setState(() => _drvLicenseStatus = v);
                  },
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: TextFormField(
                  controller: _drvLicenseStatusNoteCtrl,
                  decoration: const InputDecoration(
                    labelText: 'Note statut permis (optionnel)',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          _buildDocumentCaptureRow(
            docsMap: _driverDocs,
            category: 'PHOTO_PORTRAIT',
            label: 'Photo Portrait Chauffeur (4x4)',
          ),
          _buildDocumentCaptureRow(
            docsMap: _driverDocs,
            category: 'PERMIS_CONDUIRE',
            label: _drvLicenseStatus == 'VALIDE'
                ? 'Permis de Conduire (Recto — Obligatoire)'
                : 'Permis de Conduire (Recto — Photo optionnelle)',
          ),
          _buildDocumentCaptureRow(
            docsMap: _driverDocs,
            category: 'PERMIS_CONDUIRE_VERSO',
            label: _drvLicenseStatus == 'VALIDE'
                ? 'Permis de Conduire (Verso — Obligatoire)'
                : 'Permis de Conduire (Verso — Photo optionnelle)',
          ),
          const SizedBox(height: 8),
          Row(
            children: [
              Expanded(
                child: DropdownButtonFormField<String>(
                  key: const Key('driver_cni_status_dropdown'),
                  isExpanded: true,
                  initialValue: _drvCniStatus,
                  decoration: const InputDecoration(
                    labelText: "Statut Carte d'Identité (CNI)",
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                  items: const [
                    DropdownMenuItem(
                      value: 'VALIDE',
                      child: Text('VALIDE', overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 12)),
                    ),
                    DropdownMenuItem(
                      value: 'NON_VALIDE',
                      child: Text('NON VALIDE', overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 12)),
                    ),
                    DropdownMenuItem(
                      value: 'PAS_DISPONIBLE',
                      child: Text('PAS DISPONIBLE', overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 12)),
                    ),
                  ],
                  onChanged: (v) {
                    if (v != null) setState(() => _drvCniStatus = v);
                  },
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: TextFormField(
                  key: const Key('driver_cni_status_note_input'),
                  controller: _drvCniStatusNoteCtrl,
                  decoration: const InputDecoration(
                    labelText: 'Note statut CNI (optionnel)',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          _buildDocumentCaptureRow(
            docsMap: _driverDocs,
            category: 'CNI_RECTO',
            label: _drvCniStatus == 'VALIDE'
                ? 'Pièce d Identité Nationale (CNI — Photo obligatoire)'
                : 'Pièce d Identité Nationale (CNI — Photo optionnelle)',
          ),
          const SizedBox(height: 12),
          _buildSubmitButtons(
            onOnlineSubmit: () => _submitDriver(preferOffline: false),
            onOfflineSubmit: () => _submitDriver(preferOffline: true),
            onlineKey: 'submit_driver_online_button',
            offlineKey: 'save_offline_draft_button',
          ),
        ],
      ),
    );
  }

  // ===========================================================================
  // 2. OWNER FORM SECTION
  // ===========================================================================
  Widget _buildOwnerSection(MobileUser user) {
    return Form(
      key: _ownerFormKey,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const Text(
            'B. ENRÔLEMENT PROPRIÉTAIRE (PARTICULIER OU ENTREPRISE)',
            style: TextStyle(
              fontWeight: FontWeight.bold,
              fontSize: 13,
              color: Color(0xFF0B1E36),
            ),
          ),
          const SizedBox(height: 10),
          DropdownButtonFormField<String>(
            key: const Key('owner_type_dropdown'),
            isExpanded: true,
            initialValue: _ownerType,
            decoration: const InputDecoration(
              labelText: 'Type de Propriétaire *',
              border: OutlineInputBorder(),
              contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
            ),
            items: const [
              DropdownMenuItem(
                value: 'INDIVIDU',
                child: Text(
                  'Propriétaire Individuel (Personne physique)',
                  overflow: TextOverflow.ellipsis,
                ),
              ),
              DropdownMenuItem(
                value: 'ENTREPRISE',
                child: Text(
                  'Entreprise / Société de Transport (Personne morale)',
                  overflow: TextOverflow.ellipsis,
                ),
              ),
            ],
            onChanged: (v) => setState(() => _ownerType = v!),
          ),
          const SizedBox(height: 10),
          if (_ownerType == 'ENTREPRISE') ...[
            Row(
              children: [
                Expanded(
                  child: TextFormField(
                    key: const Key('owner_business_name_input'),
                    controller: _ownBusinessNameCtrl,
                    decoration: const InputDecoration(
                      labelText: 'Raison Sociale / Nom Entreprise *',
                      border: OutlineInputBorder(),
                      contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                    ),
                    validator: (v) => _ownerType == 'ENTREPRISE' &&
                            (v == null || v.trim().length < 2)
                        ? 'Raison sociale requise'
                        : null,
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: TextFormField(
                    key: const Key('owner_tax_number_input'),
                    controller: _ownTaxNumberCtrl,
                    decoration: const InputDecoration(
                      labelText: 'N° RCCM / NIF Fiscal',
                      border: OutlineInputBorder(),
                      contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 10),
          ],
          Row(
            children: [
              Expanded(
                child: TextFormField(
                  key: const Key('owner_firstname_input'),
                  controller: _ownFirstNameCtrl,
                  decoration: InputDecoration(
                    labelText: _ownerType == 'ENTREPRISE'
                        ? 'Prénom du Représentant *'
                        : 'Prénom *',
                    border: const OutlineInputBorder(),
                    contentPadding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                  validator: (v) => v == null || v.trim().length < 2 ? 'Requis' : null,
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: TextFormField(
                  key: const Key('owner_lastname_input'),
                  controller: _ownLastNameCtrl,
                  decoration: InputDecoration(
                    labelText:
                        _ownerType == 'ENTREPRISE' ? 'Nom du Représentant *' : 'Nom *',
                    border: const OutlineInputBorder(),
                    contentPadding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                  validator: (v) => v == null || v.trim().length < 2 ? 'Requis' : null,
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),
          Row(
            children: [
              Expanded(
                child: TextFormField(
                  key: const Key('owner_nin_input'),
                  controller: _ownNinCtrl,
                  decoration: const InputDecoration(
                    labelText: 'N° NIM / NIN (optionnel)',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                  validator: (v) {
                    final clean = (v ?? '').trim();
                    if (clean.isEmpty) return null;
                    return clean.length < 5 ? 'Min. 5 caractères si saisi' : null;
                  },
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: TextFormField(
                  key: const Key('owner_phone_input'),
                  controller: _ownPhoneCtrl,
                  keyboardType: TextInputType.phone,
                  decoration: const InputDecoration(
                    labelText: 'Téléphone (+224) *',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                  validator: (v) =>
                      v == null || v.trim().length < 8 ? 'Téléphone requis' : null,
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),
          Row(
            children: [
              Expanded(
                child: TextFormField(
                  key: const Key('owner_email_input'),
                  controller: _ownEmailCtrl,
                  keyboardType: TextInputType.emailAddress,
                  decoration: const InputDecoration(
                    labelText: 'Email (optionnel)',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: TextFormField(
                  key: const Key('owner_address_input'),
                  controller: _ownAddressCtrl,
                  decoration: const InputDecoration(
                    labelText: 'Adresse / Siège',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),
          DropdownButtonFormField<String?>(
            key: const Key('owner_union_dropdown'),
            isExpanded: true,
            initialValue: _ownSelectedUnionId,
            decoration: const InputDecoration(
              labelText: 'Syndicat / Organisation Professionnelle (Optionnel)',
              border: OutlineInputBorder(),
              contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
            ),
            items: [
              const DropdownMenuItem<String?>(
                value: null,
                child: Text('Indépendant (Aucun syndicat)'),
              ),
              ..._catalog.unions.map(
                (u) => DropdownMenuItem<String?>(
                  value: (u['id'] ?? u['clientGeneratedId'])?.toString(),
                  child: Text(
                    u['name'] != null && u['name'].toString().isNotEmpty
                        ? '${u['code']} — ${u['name']}'
                        : '${u['code']}',
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
              ),
            ],
            onChanged: (v) => setState(() => _ownSelectedUnionId = v),
          ),
          const SizedBox(height: 12),
          const Text(
            'Documents d Identité & Justificatifs du Propriétaire',
            style: TextStyle(fontSize: 11, fontWeight: FontWeight.bold),
          ),
          const SizedBox(height: 6),
          _buildDocumentCaptureRow(
            docsMap: _ownerDocs,
            category: 'CNI_RECTO',
            label: 'Pièce d Identité du Propriétaire (CNI)',
          ),
          _buildDocumentCaptureRow(
            docsMap: _ownerDocs,
            category: 'ATTESTATION_SYNDICALE',
            label: 'Justificatif / RCCM / Attestation',
          ),
          const SizedBox(height: 12),
          _buildSubmitButtons(
            onOnlineSubmit: () => _submitOwner(preferOffline: false),
            onOfflineSubmit: () => _submitOwner(preferOffline: true),
            onlineKey: 'submit_owner_online_button',
            offlineKey: 'save_owner_offline_button',
          ),
        ],
      ),
    );
  }

  // ===========================================================================
  // 3. VEHICLE FORM SECTION
  // ===========================================================================
  Widget _buildVehicleSection(MobileUser user) {
    return Form(
      key: _vehicleFormKey,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const Text(
            'C. ENRÔLEMENT VÉHICULE DE TRANSPORT',
            style: TextStyle(
              fontWeight: FontWeight.bold,
              fontSize: 13,
              color: Color(0xFF0B1E36),
            ),
          ),
          const SizedBox(height: 10),

          // Owner Search & Stable Association Dropdown
          TextField(
            key: const Key('vehicle_owner_search_input'),
            controller: _vehOwnerSearchCtrl,
            decoration: const InputDecoration(
              labelText: 'Rechercher un propriétaire existant (nom, NIM, tél)',
              prefixIcon: Icon(Icons.search, size: 18),
              border: OutlineInputBorder(),
              contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
            ),
            onChanged: (val) => setState(() => _vehOwnerSearchQuery = val.trim().toLowerCase()),
          ),
          const SizedBox(height: 8),
          Builder(
            builder: (context) {
              final filteredOwners = _vehOwnerSearchQuery.isEmpty
                  ? _catalog.owners
                  : _catalog.owners.where((o) {
                      final txt = '${o['label']} ${o['nin'] ?? ''} ${o['phoneNumber'] ?? ''}'
                          .toLowerCase();
                      return txt.contains(_vehOwnerSearchQuery);
                    }).toList();

              final currentKeyInFiltered = filteredOwners.any((o) => _catalogKey(o) == _selectedOwnerKey)
                  ? _selectedOwnerKey
                  : (filteredOwners.isNotEmpty ? _catalogKey(filteredOwners.first) : null);

              return DropdownButtonFormField<String?>(
                key: const Key('vehicle_owner_dropdown'),
                isExpanded: true,
                initialValue: currentKeyInFiltered,
                decoration: const InputDecoration(
                  labelText: 'Propriétaire du Véhicule * (multi-véhicules autorisé)',
                  border: OutlineInputBorder(),
                  contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                ),
                hint: Text(
                  filteredOwners.isEmpty && _vehOwnerSearchQuery.isNotEmpty
                      ? 'Aucun propriétaire trouvé pour cette recherche'
                      : 'Sélectionnez un propriétaire enregistré',
                ),
                items: filteredOwners
                    .map(
                      (o) => DropdownMenuItem<String?>(
                        value: _catalogKey(o),
                        child: Text(
                          o['label'].toString(),
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(fontSize: 11),
                        ),
                      ),
                    )
                    .toList(),
                onChanged: (v) => setState(() => _selectedOwnerKey = v),
              );
            },
          ),
          const SizedBox(height: 10),

          // Marque and Modèle at the top
          Row(
            children: [
              Expanded(
                child: TextFormField(
                  key: const Key('vehicle_make_input'),
                  controller: _vehMakeCtrl,
                  decoration: const InputDecoration(
                    labelText: 'Marque *',
                    hintText: 'Toyota',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                  validator: (v) => v == null || v.trim().length < 2 ? 'Requis' : null,
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: TextFormField(
                  key: const Key('vehicle_model_input'),
                  controller: _vehModelCtrl,
                  decoration: const InputDecoration(
                    labelText: 'Modèle *',
                    hintText: 'HiAce',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                  validator: (v) => v == null || v.trim().isEmpty ? 'Requis' : null,
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),

          Row(
            children: [
              Expanded(
                child: TextFormField(
                  key: const Key('vehicle_plate_input'),
                  controller: _vehPlateCtrl,
                  decoration: const InputDecoration(
                    labelText: 'Plaque Immatriculation *',
                    hintText: 'RC-1234-A',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                  validator: (v) =>
                      v == null || v.trim().length < 4 ? 'Plaque requise' : null,
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: DropdownButtonFormField<String>(
                  key: const Key('vehicle_type_dropdown'),
                  isExpanded: true,
                  initialValue: _vehType,
                  decoration: const InputDecoration(
                    labelText: 'Type de Véhicule *',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                  items: const [
                    DropdownMenuItem(value: 'TAXI_COLLECTIF', child: Text('Taxi Collectif')),
                    DropdownMenuItem(value: 'MAGBANA_MINIBUS', child: Text('Minibus Magbana')),
                    DropdownMenuItem(value: 'BUS_URBAIN', child: Text('Bus Urbain')),
                    DropdownMenuItem(value: 'MOTOTAXI', child: Text('Moto-Taxi')),
                    DropdownMenuItem(value: 'AUTRE', child: Text('Autre')),
                  ],
                  onChanged: (v) => setState(() => _vehType = v!),
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),

          Row(
            children: [
              Expanded(
                child: TextFormField(
                  key: const Key('vehicle_card_input'),
                  controller: _vehCardCtrl,
                  decoration: const InputDecoration(
                    labelText: 'N° Carte Grise (optionnel)',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                  validator: (v) {
                    final clean = (v ?? '').trim();
                    if (clean.isEmpty) return null;
                    return clean.length < 4 ? 'Min. 4 caractères si saisi' : null;
                  },
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: TextFormField(
                  key: const Key('vehicle_vin_input'),
                  controller: _vehVinCtrl,
                  maxLength: 17,
                  decoration: const InputDecoration(
                    labelText: 'N° Châssis (VIN 17 car.) *',
                    counterText: '',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                  validator: (v) {
                    final clean = (v ?? '').replaceAll(RegExp(r'\s+'), '').trim().toUpperCase();
                    if (clean.length != 17) return 'VIN requis (17 car. exacts)';
                    if (RegExp(r'[IOQ]').hasMatch(clean)) return 'I, O, Q interdits';
                    if (!RegExp(r'^[A-HJ-NPR-Z0-9]{17}$').hasMatch(clean)) return 'Format VIN invalide';
                    return null;
                  },
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),

          // Distinct Numéro ATR and Numéro de licence AOTUC fields
          Row(
            children: [
              Expanded(
                child: TextFormField(
                  key: const Key('vehicle_atr_input'),
                  controller: _vehAtrCtrl,
                  decoration: const InputDecoration(
                    labelText: 'Numéro ATR',
                    hintText: 'Autorisation Transporteur',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: TextFormField(
                  key: const Key('vehicle_aotuc_lic_input'),
                  controller: _vehAotucLicCtrl,
                  decoration: const InputDecoration(
                    labelText: 'N° Licence AOTUC (auto)',
                    hintText: 'Laisser vide (auto-généré)',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),

          Row(
            children: [
              Expanded(
                child: TextFormField(
                  key: const Key('vehicle_year_input'),
                  controller: _vehYearCtrl,
                  keyboardType: TextInputType.number,
                  decoration: const InputDecoration(
                    labelText: 'Année',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: TextFormField(
                  key: const Key('vehicle_seats_input'),
                  controller: _vehSeatsCtrl,
                  keyboardType: TextInputType.number,
                  decoration: const InputDecoration(
                    labelText: 'Nombre de places',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),

          // Assigned Driver & Transport Line
          Builder(
            builder: (context) {
              final safeDriverKey = _catalog.drivers.any((d) => _catalogKey(d) == _selectedDriverKey)
                  ? _selectedDriverKey
                  : null;
              return DropdownButtonFormField<String?>(
                key: const Key('vehicle_driver_dropdown'),
                isExpanded: true,
                initialValue: safeDriverKey,
                decoration: const InputDecoration(
                  labelText: 'Chauffeur Affecté (optionnel)',
                  border: OutlineInputBorder(),
                  contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                ),
                items: [
                  const DropdownMenuItem<String?>(
                    value: null,
                    child: Text('Aucun chauffeur affecté pour l instant'),
                  ),
                  ..._catalog.drivers.map(
                    (d) => DropdownMenuItem<String?>(
                      value: _catalogKey(d),
                      child: Text(
                        d['label'].toString(),
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(fontSize: 11),
                      ),
                    ),
                  ),
                ],
                onChanged: (v) => setState(() => _selectedDriverKey = v),
              );
            },
          ),
          const SizedBox(height: 10),

          DropdownButtonFormField<String?>(
            key: const Key('vehicle_line_dropdown'),
            isExpanded: true,
            initialValue: _selectedLineId,
            decoration: const InputDecoration(
              labelText: 'Ligne de Transport (optionnel)',
              border: OutlineInputBorder(),
              contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
            ),
            items: [
              const DropdownMenuItem<String?>(
                value: null,
                child: Text('Non affecté à une ligne fixe', overflow: TextOverflow.ellipsis),
              ),
              ..._catalog.lines.map(
                (l) => DropdownMenuItem<String?>(
                  value: l['id']?.toString(),
                  child: Text(
                    '${l['code']} — ${l['name']}',
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(fontSize: 11),
                  ),
                ),
              ),
            ],
            onChanged: (v) => setState(() => _selectedLineId = v),
          ),
          const SizedBox(height: 10),

          // Technical Inspection Info
          Row(
            children: [
              Expanded(
                child: TextFormField(
                  key: const Key('vehicle_insp_cert_input'),
                  controller: _vehInspCertCtrl,
                  decoration: const InputDecoration(
                    labelText: 'N° Certificat Visite Technique',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: TextFormField(
                  key: const Key('vehicle_insp_exp_input'),
                  controller: _vehInspExpCtrl,
                  decoration: const InputDecoration(
                    labelText: 'Expiration Visite (AAAA-MM-JJ)',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 12),

          const Text(
            'Photographies & Documents du Véhicule',
            style: TextStyle(fontSize: 11, fontWeight: FontWeight.bold),
          ),
          const SizedBox(height: 6),
          Row(
            children: [
              Expanded(
                child: DropdownButtonFormField<String>(
                  key: const Key('vehicle_card_status_dropdown'),
                  isExpanded: true,
                  initialValue: _vehCardStatus,
                  decoration: const InputDecoration(
                    labelText: 'Statut Carte Grise (Recto)',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                  items: const [
                    DropdownMenuItem(
                      value: 'VALIDE',
                      child: Text('VALIDE', overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 12)),
                    ),
                    DropdownMenuItem(
                      value: 'NON_VALIDE',
                      child: Text('NON VALIDE', overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 12)),
                    ),
                    DropdownMenuItem(
                      value: 'PAS_DISPONIBLE',
                      child: Text('PAS DISPONIBLE', overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 12)),
                    ),
                  ],
                  onChanged: (v) {
                    if (v != null) setState(() => _vehCardStatus = v);
                  },
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: TextFormField(
                  controller: _vehCardStatusNoteCtrl,
                  decoration: const InputDecoration(
                    labelText: 'Note Carte Grise (optionnel)',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          _buildDocumentCaptureRow(
            docsMap: _vehicleDocs,
            category: 'PHOTO_VEHICULE_AVANT',
            label: 'Photographie du Véhicule (Face Avant)',
          ),
          _buildDocumentCaptureRow(
            docsMap: _vehicleDocs,
            category: 'CARTE_GRISE',
            label: _vehCardStatus == 'VALIDE'
                ? 'Carte Grise (Recto — Photo obligatoire)'
                : 'Carte Grise (Recto — Photo optionnelle)',
          ),
          const SizedBox(height: 6),
          Row(
            children: [
              Expanded(
                child: DropdownButtonFormField<String>(
                  key: const Key('vehicle_card_verso_status_dropdown'),
                  isExpanded: true,
                  initialValue: _vehCardVersoStatus,
                  decoration: const InputDecoration(
                    labelText: 'Statut Carte Grise (Verso — Optionnel)',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                  items: const [
                    DropdownMenuItem(
                      value: '',
                      child: Text('Non renseigné (optionnel)', overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 12)),
                    ),
                    DropdownMenuItem(
                      value: 'VALIDE',
                      child: Text('VALIDE (Photo requise)', overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 12)),
                    ),
                    DropdownMenuItem(
                      value: 'NON_VALIDE',
                      child: Text('NON VALIDE (Optionnel)', overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 12)),
                    ),
                    DropdownMenuItem(
                      value: 'PAS_DISPONIBLE',
                      child: Text('PAS DISPONIBLE (Optionnel)', overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 12)),
                    ),
                  ],
                  onChanged: (v) {
                    if (v != null) setState(() => _vehCardVersoStatus = v);
                  },
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: TextFormField(
                  controller: _vehCardVersoStatusNoteCtrl,
                  decoration: const InputDecoration(
                    labelText: 'Note Verso (optionnel)',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 6),
          _buildDocumentCaptureRow(
            docsMap: _vehicleDocs,
            category: 'CARTE_GRISE_VERSO',
            label: _vehCardVersoStatus == 'VALIDE'
                ? 'Carte Grise (Verso — Photo obligatoire)'
                : 'Carte Grise (Verso — Optionnel)',
          ),
          _buildDocumentCaptureRow(
            docsMap: _vehicleDocs,
            category: 'VISITE_TECHNIQUE',
            label: 'Certificat de Visite Technique',
          ),
          const SizedBox(height: 12),

          _buildSubmitButtons(
            onOnlineSubmit: () => _submitVehicle(preferOffline: false),
            onOfflineSubmit: () => _submitVehicle(preferOffline: true),
            onlineKey: 'submit_vehicle_online_button',
            offlineKey: 'save_vehicle_offline_button',
          ),
        ],
      ),
    );
  }

  // ===========================================================================
  // 4. SYNDICAT / UNION FORM SECTION
  // ===========================================================================
  Widget _buildUnionSection(MobileUser user) {
    return Form(
      key: _unionFormKey,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const Text(
            'D. ENRÔLEMENT SYNDICAT OU ORGANISATION PROFESSIONNELLE',
            style: TextStyle(
              fontWeight: FontWeight.bold,
              fontSize: 13,
              color: Color(0xFF0B1E36),
            ),
          ),
          const SizedBox(height: 10),
          Row(
            children: [
              Expanded(
                flex: 1,
                child: TextFormField(
                  key: const Key('union_code_input'),
                  controller: _unionCodeCtrl,
                  decoration: const InputDecoration(
                    labelText: 'Sigle / Acronyme *',
                    hintText: 'ex. FNTG, USTG',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                  validator: (v) => (v == null || v.trim().length < 2)
                      ? 'Sigle obligatoire (min. 2 car.)'
                      : null,
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                flex: 2,
                child: TextFormField(
                  key: const Key('union_name_input'),
                  controller: _unionNameCtrl,
                  decoration: const InputDecoration(
                    labelText: 'Nom Officiel de l Organisation *',
                    hintText: 'ex. Fédération Nationale...',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                  validator: (v) => (v == null || v.trim().length < 2)
                      ? 'Nom officiel obligatoire'
                      : null,
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),
          Row(
            children: [
              Expanded(
                child: TextFormField(
                  key: const Key('union_reg_number_input'),
                  controller: _unionRegNumCtrl,
                  decoration: const InputDecoration(
                    labelText: 'N° Agrément / Récépissé',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: TextFormField(
                  key: const Key('union_leader_input'),
                  controller: _unionLeaderCtrl,
                  decoration: const InputDecoration(
                    labelText: 'Nom du Responsable',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),
          Row(
            children: [
              Expanded(
                child: DropdownButtonFormField<String>(
                  key: const Key('union_fonction_dropdown'),
                  initialValue: _unionFonction,
                  decoration: const InputDecoration(
                    labelText: 'Fonction officielle',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                  items: const [
                    DropdownMenuItem(value: 'Président', child: Text('Président')),
                    DropdownMenuItem(value: 'Vice-président', child: Text('Vice-président')),
                    DropdownMenuItem(value: 'Secrétaire général', child: Text('Secrétaire général')),
                    DropdownMenuItem(value: 'Trésorier', child: Text('Trésorier')),
                    DropdownMenuItem(value: 'Responsable', child: Text('Responsable')),
                    DropdownMenuItem(value: 'Membre', child: Text('Membre')),
                    DropdownMenuItem(value: 'Autre', child: Text('Autre (préciser)')),
                  ],
                  onChanged: (v) => setState(() => _unionFonction = v ?? 'Président'),
                ),
              ),
              if (_unionFonction == 'Autre') ...[
                const SizedBox(width: 8),
                Expanded(
                  child: TextFormField(
                    key: const Key('union_custom_fonction_input'),
                    controller: _unionCustomFonctionCtrl,
                    decoration: const InputDecoration(
                      labelText: 'Préciser la fonction (optionnel)',
                      border: OutlineInputBorder(),
                      contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                    ),
                  ),
                ),
              ],
            ],
          ),
          const SizedBox(height: 10),
          Row(
            children: [
              Expanded(
                child: TextFormField(
                  key: const Key('union_cni_input'),
                  controller: _unionCniCtrl,
                  decoration: const InputDecoration(
                    labelText: 'N° Carte d Identité (CNI)',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: TextFormField(
                  key: const Key('union_phone_input'),
                  controller: _unionPhoneCtrl,
                  keyboardType: TextInputType.phone,
                  decoration: const InputDecoration(
                    labelText: 'Téléphone de Contact',
                    hintText: '+224 6XX XX XX XX',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                  validator: (v) {
                    final cleaned = (v ?? '').replaceAll(RegExp(r'[\s\-\.\(\)]'), '').trim();
                    if (cleaned.isEmpty || cleaned == '+224' || cleaned == '00224') {
                      return null;
                    }
                    if (!RegExp(r'^(\+224|00224)?[6][0-9]{8}$').hasMatch(cleaned)) {
                      return 'Numéro guinéen invalide (ex: 622123456)';
                    }
                    return null;
                  },
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),
          Row(
            children: [
              Expanded(
                child: TextFormField(
                  key: const Key('union_email_input'),
                  controller: _unionEmailCtrl,
                  keyboardType: TextInputType.emailAddress,
                  decoration: const InputDecoration(
                    labelText: 'Email de Contact',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                  validator: (v) {
                    final cleaned = (v ?? '').trim();
                    if (cleaned.isEmpty) return null;
                    if (!RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$').hasMatch(cleaned)) {
                      return 'Adresse email invalide';
                    }
                    return null;
                  },
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: DropdownButtonFormField<String>(
                  key: const Key('union_commune_dropdown'),
                  initialValue: _unionSelectedCommune,
                  decoration: const InputDecoration(
                    labelText: 'Commune de Siège',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                  items: _allCommunes
                      .map((c) => DropdownMenuItem(value: c, child: Text(c)))
                      .toList(),
                  onChanged: (v) => setState(() => _unionSelectedCommune = v),
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),
          TextFormField(
            key: const Key('union_address_input'),
            controller: _unionAddressCtrl,
            decoration: const InputDecoration(
              labelText: 'Adresse / Siège du Syndicat',
              border: OutlineInputBorder(),
              contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
            ),
          ),
          const SizedBox(height: 12),
          const Text(
            'Pièces Justificatives & Identité du Responsable',
            style: TextStyle(fontSize: 11, fontWeight: FontWeight.bold),
          ),
          const SizedBox(height: 6),
          _buildDocumentCaptureRow(
            docsMap: _unionDocs,
            category: 'PHOTO_PORTRAIT',
            label: 'Photo Portrait du Responsable (4x4)',
          ),
          _buildDocumentCaptureRow(
            docsMap: _unionDocs,
            category: 'CNI_RECTO',
            label: 'Carte d Identité CNI (Face Avant / Recto)',
          ),
          _buildDocumentCaptureRow(
            docsMap: _unionDocs,
            category: 'CNI_VERSO',
            label: 'Carte d Identité CNI (Face Arrière / Verso)',
          ),
          const SizedBox(height: 12),
          _buildSubmitButtons(
            onOnlineSubmit: () => _submitUnion(preferOffline: false),
            onOfflineSubmit: () => _submitUnion(preferOffline: true),
            onlineKey: 'submit_union_online_button',
            offlineKey: 'save_union_offline_button',
          ),
        ],
      ),
    );
  }

  // ===========================================================================
  // 5. SEARCH & DUPLICATE PREVENTION SECTION
  // ===========================================================================
  Widget _buildSearchSection() {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const Text(
          'RECHERCHE PRÉALABLE & VÉRIFICATION ANTI-DOUBLON',
          style: TextStyle(
            fontWeight: FontWeight.bold,
            fontSize: 13,
            color: Color(0xFF0B1E36),
          ),
        ),
        const SizedBox(height: 6),
        const Text(
          'Recherchez par NIN, numéro de téléphone, nom, permis, plaque d immatriculation ou châssis VIN avant de créer un dossier.',
          style: TextStyle(fontSize: 11, color: Colors.black54),
        ),
        const SizedBox(height: 10),
        Row(
          children: [
            Expanded(
              child: TextField(
                key: const Key('search_records_input'),
                controller: _searchCtrl,
                onSubmitted: (_) => _runSearch(),
                decoration: const InputDecoration(
                  hintText: 'NIN, téléphone, plaque RC-..., permis, nom...',
                  prefixIcon: Icon(Icons.search),
                  border: OutlineInputBorder(),
                  contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                ),
              ),
            ),
            const SizedBox(width: 8),
            ElevatedButton(
              key: const Key('search_records_button'),
              onPressed: _isSearching ? null : _runSearch,
              style: ElevatedButton.styleFrom(
                backgroundColor: const Color(0xFF0B1E36),
                foregroundColor: Colors.white,
                padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
              ),
              child: const Text('Vérifier'),
            ),
          ],
        ),
        const SizedBox(height: 12),
        if (_isSearching)
          const Center(
            child: Padding(
              padding: EdgeInsets.all(16.0),
              child: CircularProgressIndicator(),
            ),
          )
        else if (_searchResults.isEmpty)
          Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(
              color: Colors.white,
              borderRadius: BorderRadius.circular(8),
              border: Border.all(color: const Color(0xFFE2E8F0)),
            ),
            child: const Text(
              'Aucun dossier correspondant trouvé (base centrale & file locale).',
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: 12, color: Colors.black54),
            ),
          )
        else
          ..._searchResults.map(
            (item) {
              final rawB64 = item['photoBase64']?.toString();
              final Uint8List? photoBytes = _getCachedPreviewBytes(
                'search_${item['title'] ?? ''}',
                rawB64,
              );
              return Card(
                margin: const EdgeInsets.only(bottom: 8),
                child: ListTile(
                  dense: true,
                  leading: (photoBytes != null && photoBytes.isNotEmpty)
                      ? ClipRRect(
                          borderRadius: BorderRadius.circular(6),
                          child: Image.memory(
                            photoBytes,
                            width: 38,
                            height: 38,
                            fit: BoxFit.cover,
                            errorBuilder: (_, __, ___) =>
                                const Icon(Icons.verified_user, color: Color(0xFF0B1E36)),
                          ),
                        )
                      : const Icon(Icons.verified_user, color: Color(0xFF0B1E36)),
                  title: Text(
                    '${item['type']} — ${item['title']}',
                    style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 12),
                  ),
                  subtitle: Text(
                    item['subtitle']?.toString() ?? '',
                    style: const TextStyle(fontSize: 11),
                  ),
                ),
              );
            },
          ),
      ],
    );
  }
}
