import 'dart:convert';
import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import '../../../core/auth/auth_service.dart';
import '../../../core/services/field_missions_service.dart';
import '../../../core/services/media_and_gps_service.dart';

class MissionsView extends StatefulWidget {
  final AuthService authService;
  final FieldMissionsService? missionsService;

  const MissionsView({
    super.key,
    required this.authService,
    this.missionsService,
  });

  @override
  State<MissionsView> createState() => _MissionsViewState();
}

class _MissionsViewState extends State<MissionsView> {
  late final FieldMissionsService _service;
  bool _isLoading = true;
  List<Map<String, dynamic>> _missions = [];
  String _statusFilter = 'ALL'; // ALL | ACTIVE | COMPLETED
  String _communeFilter = 'ALL';
  String? _errorBanner;

  @override
  void initState() {
    super.initState();
    _service =
        widget.missionsService ?? FieldMissionsService(authService: widget.authService);
    _loadMissions();
  }

  Future<void> _loadMissions() async {
    if (mounted) {
      setState(() {
        _isLoading = true;
        _errorBanner = null;
      });
    }
    try {
      final list = await _service.loadMyMissions();
      if (mounted) {
        setState(() {
          _missions = list;
          _isLoading = false;
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _isLoading = false;
          _errorBanner = 'Impossible de charger les missions : $e';
        });
      }
    }
  }

  List<String> get _availableCommunes {
    final names = <String>{};
    for (final m in _missions) {
      final c = (m['commune'] is Map) ? (m['commune']['name'] ?? '').toString().trim() : '';
      if (c.isNotEmpty) names.add(c);
    }
    final sorted = names.toList()..sort();
    return sorted;
  }

  List<Map<String, dynamic>> get _filteredMissions {
    return _missions.where((m) {
      if (_communeFilter != 'ALL') {
        final c = (m['commune'] is Map) ? (m['commune']['name'] ?? '').toString().trim() : '';
        if (c.toLowerCase() != _communeFilter.toLowerCase()) return false;
      }
      if (_statusFilter == 'ALL') return true;
      final st = (m['status'] ?? '').toString().toUpperCase();
      if (_statusFilter == 'ACTIVE') {
        return st == 'ASSIGNED' ||
            st == 'IN_PROGRESS' ||
            st == 'PLANNED' ||
            st == 'AWAITING_REPORT' ||
            st == 'CHANGES_REQUESTED';
      }
      return st == 'COMPLETED' || st == 'APPROVED' || st == 'SUBMITTED';
    }).toList();
  }

  @override
  Widget build(BuildContext context) {
    final filtered = _filteredMissions;
    return RefreshIndicator(
      onRefresh: _loadMissions,
      child: ListView(
        padding: const EdgeInsets.all(14),
        children: [
          Container(
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(
              color: const Color(0xFF0B1E36),
              borderRadius: BorderRadius.circular(12),
            ),
            child: Row(
              children: [
                const Icon(
                  Icons.assignment_turned_in_outlined,
                  color: Color(0xFFFCD116),
                  size: 28,
                ),
                const SizedBox(width: 12),
                const Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'MISSIONS DE TERRAIN & RAPPORTS',
                        style: TextStyle(
                          color: Colors.white,
                          fontWeight: FontWeight.bold,
                          fontSize: 13,
                        ),
                      ),
                      SizedBox(height: 2),
                      Text(
                        'Consultez vos missions, réalisez les contrôles, prenez des photos et soumettez vos rapports (même hors connexion).',
                        style: TextStyle(color: Colors.white70, fontSize: 11),
                      ),
                    ],
                  ),
                ),
                IconButton(
                  key: const Key('refresh_missions_button'),
                  onPressed: _loadMissions,
                  icon: const Icon(Icons.refresh, color: Colors.white),
                  tooltip: 'Actualiser',
                ),
              ],
            ),
          ),
          const SizedBox(height: 10),
          Wrap(
            spacing: 8,
            children: [
              ChoiceChip(
                label: Text('Toutes (${_missions.length})', style: const TextStyle(fontSize: 11)),
                selected: _statusFilter == 'ALL',
                onSelected: (_) => setState(() => _statusFilter = 'ALL'),
              ),
              ChoiceChip(
                label: const Text('Actives', style: TextStyle(fontSize: 11)),
                selected: _statusFilter == 'ACTIVE',
                onSelected: (_) => setState(() => _statusFilter = 'ACTIVE'),
              ),
              ChoiceChip(
                label: const Text('Clôturées / Soumises', style: TextStyle(fontSize: 11)),
                selected: _statusFilter == 'COMPLETED',
                onSelected: (_) => setState(() => _statusFilter = 'COMPLETED'),
              ),
              if (_availableCommunes.isNotEmpty)
                DropdownButton<String>(
                  key: const Key('missions_commune_filter'),
                  value: _availableCommunes.contains(_communeFilter) ? _communeFilter : 'ALL',
                  underline: const SizedBox.shrink(),
                  style: const TextStyle(fontSize: 11, color: Colors.black87, fontWeight: FontWeight.w600),
                  items: [
                    const DropdownMenuItem(value: 'ALL', child: Text('Toutes communes')),
                    ..._availableCommunes.map((c) => DropdownMenuItem(value: c, child: Text(c))),
                  ],
                  onChanged: (v) => setState(() => _communeFilter = v ?? 'ALL'),
                ),
            ],
          ),
          const SizedBox(height: 10),
          if (_errorBanner != null)
            Container(
              padding: const EdgeInsets.all(10),
              margin: const EdgeInsets.only(bottom: 10),
              decoration: BoxDecoration(
                color: const Color(0xFFFEF2F2),
                borderRadius: BorderRadius.circular(8),
                border: Border.all(color: const Color(0xFFDC2626)),
              ),
              child: Text(
                _errorBanner!,
                style: const TextStyle(fontSize: 11, color: Color(0xFF991B1B)),
              ),
            ),
          if (_isLoading)
            const Padding(
              padding: EdgeInsets.all(32.0),
              child: Center(child: CircularProgressIndicator()),
            )
          else if (filtered.isEmpty)
            Container(
              key: const Key('missions_empty_state'),
              padding: const EdgeInsets.all(24),
              decoration: BoxDecoration(
                color: Colors.white,
                borderRadius: BorderRadius.circular(12),
                border: Border.all(color: const Color(0xFFE2E8F0)),
              ),
              child: const Text(
                'Aucune mission de terrain assignée pour le moment. Tirez vers le bas pour actualiser dès que vous êtes connecté.',
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 12, color: Colors.black54),
              ),
            )
          else
            ...filtered.map(_buildMissionCard),
        ],
      ),
    );
  }

  Widget _buildMissionCard(Map<String, dynamic> mission) {
    final id = (mission['id'] ?? '').toString();
    final ref = (mission['reference'] ?? 'MIS').toString();
    final title = (mission['title'] ?? 'Mission terrain').toString();
    final location = (mission['locationName'] ?? '').toString();
    final communeName = (mission['commune'] is Map)
        ? (mission['commune']['name'] ?? '').toString()
        : '';
    final status = (mission['status'] ?? 'ASSIGNED').toString().toUpperCase();
    final targetPeople = mission['targetPeople'] ?? 0;
    final targetVehicles = mission['targetVehicles'] ?? 0;

    return Card(
      key: Key('mission_card_$id'),
      margin: const EdgeInsets.only(bottom: 10),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(12),
        side: const BorderSide(color: Color(0xFFCBD5E1)),
      ),
      child: InkWell(
        borderRadius: BorderRadius.circular(12),
        onTap: () async {
          await Navigator.of(context).push(
            MaterialPageRoute(
              builder: (_) => MissionDetailScreen(
                authService: widget.authService,
                missionsService: _service,
                assignmentId: id,
                initialMission: mission,
              ),
            ),
          );
          _loadMissions();
        },
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Text(
                    ref,
                    style: const TextStyle(
                      fontFamily: 'monospace',
                      fontWeight: FontWeight.bold,
                      fontSize: 11,
                      color: Color(0xFF0B1E36),
                    ),
                  ),
                  _MissionStatusPill(status: status),
                ],
              ),
              const SizedBox(height: 6),
              Text(
                title,
                style: const TextStyle(fontSize: 14, fontWeight: FontWeight.bold),
              ),
              const SizedBox(height: 4),
              Row(
                children: [
                  const Icon(Icons.location_on, size: 14, color: Color(0xFF009460)),
                  const SizedBox(width: 4),
                  Expanded(
                    child: Text(
                      communeName.isNotEmpty ? '$location ($communeName)' : location,
                      style: const TextStyle(fontSize: 11, color: Colors.black87),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 6),
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Text(
                    'Objectifs : $targetPeople pers. • $targetVehicles véh.',
                    style: const TextStyle(fontSize: 11, color: Colors.black54),
                  ),
                  const Row(
                    children: [
                      Text(
                        'Ouvrir la mission',
                        style: TextStyle(
                          fontSize: 11,
                          fontWeight: FontWeight.bold,
                          color: Color(0xFF009460),
                        ),
                      ),
                      Icon(Icons.chevron_right, size: 16, color: Color(0xFF009460)),
                    ],
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _MissionStatusPill extends StatelessWidget {
  final String status;

  const _MissionStatusPill({required this.status});

  @override
  Widget build(BuildContext context) {
    Color bg = const Color(0xFFDBEAFE);
    Color fg = const Color(0xFF1E40AF);
    String label = status;

    switch (status) {
      case 'IN_PROGRESS':
        bg = const Color(0xFFFEF3C7);
        fg = const Color(0xFF92400E);
        label = 'EN COURS';
        break;
      case 'ASSIGNED':
        label = 'ASSIGNÉE';
        break;
      case 'AWAITING_REPORT':
        bg = const Color(0xFFF3E8FF);
        fg = const Color(0xFF6B21A8);
        label = 'ATTENTE RAPPORT';
        break;
      case 'SUBMITTED':
        bg = const Color(0xFFE0E7FF);
        fg = const Color(0xFF3730A3);
        label = 'RAPPORT SOUMIS';
        break;
      case 'APPROVED':
      case 'COMPLETED':
        bg = const Color(0xFFD1FAE5);
        fg = const Color(0xFF065F46);
        label = 'TERMINÉE';
        break;
      case 'CHANGES_REQUESTED':
        bg = const Color(0xFFFFEDD5);
        fg = const Color(0xFF9A3412);
        label = 'CORRECTIONS REQUISES';
        break;
      case 'CANCELLED':
      case 'REJECTED':
        bg = const Color(0xFFFEE2E2);
        fg = const Color(0xFF991B1B);
        label = status == 'REJECTED' ? 'REJETÉE' : 'ANNULÉE';
        break;
    }

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(
        color: bg,
        borderRadius: BorderRadius.circular(10),
      ),
      child: Text(
        label,
        style: TextStyle(fontSize: 10, fontWeight: FontWeight.bold, color: fg),
      ),
    );
  }
}

class MissionDetailScreen extends StatefulWidget {
  final AuthService authService;
  final FieldMissionsService missionsService;
  final String assignmentId;
  final Map<String, dynamic> initialMission;

  const MissionDetailScreen({
    super.key,
    required this.authService,
    required this.missionsService,
    required this.assignmentId,
    required this.initialMission,
  });

  @override
  State<MissionDetailScreen> createState() => _MissionDetailScreenState();
}

class _MissionDetailScreenState extends State<MissionDetailScreen> {
  late Map<String, dynamic> _mission;
  bool _isLoading = true;
  int _activeTab = 0; // 0 = Contrôles & Photos, 1 = Observations, 2 = Rapport Final
  String? _statusBanner;
  bool _statusIsError = false;
  bool _isBusy = false;

  // Inspection form
  String _inspTargetType = 'VEHICLE';
  final _inspPlateCtrl = TextEditingController();
  final _inspDriverCtrl = TextEditingController();
  final _inspLicenseCtrl = TextEditingController();
  final _inspPhoneCtrl = TextEditingController();
  final _inspNotesCtrl = TextEditingController();
  final _inspInfractionCtrl = TextEditingController();
  String _chkLicense = 'YES';
  String _chkPermit = 'YES';
  String _chkTech = 'YES';
  String _chkRoute = 'YES';
  String _chkSafety = 'YES';
  String _inspOutcome = 'CONFORME';
  final List<String> _inspInfractions = [];
  final List<CapturedDocument> _inspPhotos = [];
  GpsLocationResult? _inspGps;

  // Observation form
  final _obsCtrl = TextEditingController();
  final List<CapturedDocument> _obsPhotos = [];

  // Report form
  final _repSummaryCtrl = TextEditingController();
  final _repObjectivesCtrl = TextEditingController();
  final _repRecommendationsCtrl = TextEditingController();
  final _repConclusionsCtrl = TextEditingController();
  final List<CapturedDocument> _repPhotos = [];

  @override
  void initState() {
    super.initState();
    _mission = Map<String, dynamic>.from(widget.initialMission);
    _loadDetail();
  }

  @override
  void dispose() {
    _inspPlateCtrl.dispose();
    _inspDriverCtrl.dispose();
    _inspLicenseCtrl.dispose();
    _inspPhoneCtrl.dispose();
    _inspNotesCtrl.dispose();
    _inspInfractionCtrl.dispose();
    _obsCtrl.dispose();
    _repSummaryCtrl.dispose();
    _repObjectivesCtrl.dispose();
    _repRecommendationsCtrl.dispose();
    _repConclusionsCtrl.dispose();
    super.dispose();
  }

  Future<void> _loadDetail() async {
    setState(() => _isLoading = true);
    final detail = await widget.missionsService.loadMissionDetail(
      widget.assignmentId,
      fallbackSummary: widget.initialMission,
    );
    if (!mounted) return;
    final report = detail['_localPendingReport'] ?? detail['missionReport'];
    if (report is Map) {
      if (_repSummaryCtrl.text.isEmpty && report['summary'] != null) {
        _repSummaryCtrl.text = report['summary'].toString();
      }
      if (_repObjectivesCtrl.text.isEmpty && report['objectivesAssessed'] != null) {
        _repObjectivesCtrl.text = report['objectivesAssessed'].toString();
      }
      if (_repRecommendationsCtrl.text.isEmpty && report['recommendations'] != null) {
        _repRecommendationsCtrl.text = report['recommendations'].toString();
      }
      if (_repConclusionsCtrl.text.isEmpty && report['conclusions'] != null) {
        _repConclusionsCtrl.text = report['conclusions'].toString();
      }
    }
    setState(() {
      _mission = detail;
      _isLoading = false;
    });
  }

  Future<void> _pickPhotoInto(
    List<CapturedDocument> targetList, {
    required String category,
    required String label,
    required ImageSource source,
  }) async {
    try {
      final doc = await MediaAndGpsService.pickDocumentImage(
        category: category,
        label: label,
        source: source,
      );
      if (doc != null && mounted) {
        setState(() {
          targetList.add(doc);
          _statusIsError = false;
          _statusBanner = 'Photo ajoutée (${doc.originalName}).';
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _statusIsError = true;
          _statusBanner = e.toString();
        });
      }
    }
  }

  Future<void> _handleStartMission() async {
    setState(() {
      _isBusy = true;
      _statusBanner = null;
    });
    final res = await widget.missionsService.startMission(widget.assignmentId);
    if (mounted) {
      setState(() {
        _isBusy = false;
        _statusIsError = !res.success;
        _statusBanner = res.message;
        if (res.data != null) {
          _mission = {..._mission, ...res.data!};
        }
      });
    }
  }

  Future<void> _handleSubmitInspection({required bool preferOffline}) async {
    setState(() {
      _isBusy = true;
      _statusBanner = null;
    });

    final res = await widget.missionsService.submitInspection(
      missionId: widget.assignmentId,
      targetType: _inspTargetType,
      vehiclePlate: _inspPlateCtrl.text,
      driverName: _inspDriverCtrl.text,
      driverPhone: _inspPhoneCtrl.text,
      driverLicenseNumber: _inspLicenseCtrl.text,
      checkpointDriverLicense: _chkLicense,
      checkpointVehiclePermit: _chkPermit,
      checkpointTechnicalVisit: _chkTech,
      isAuthorizedRoute: _chkRoute,
      checkpointFireExtinguisher: _chkSafety,
      outcome: _inspOutcome,
      infractions: List<String>.from(_inspInfractions),
      notes: _inspNotesCtrl.text,
      latitude: _inspGps?.latitude,
      longitude: _inspGps?.longitude,
      locationName: _mission['locationName']?.toString(),
      photos: List<CapturedDocument>.from(_inspPhotos),
      preferOffline: preferOffline,
    );

    if (mounted) {
      setState(() {
        _isBusy = false;
        _statusIsError = !res.success;
        _statusBanner = res.message;
        if (res.success) {
          _inspPlateCtrl.clear();
          _inspDriverCtrl.clear();
          _inspLicenseCtrl.clear();
          _inspPhoneCtrl.clear();
          _inspNotesCtrl.clear();
          _inspInfractions.clear();
          _inspPhotos.clear();
        }
      });
      if (res.success) await _loadDetail();
    }
  }

  Future<void> _handleAddObservation({required bool preferOffline}) async {
    if (_obsCtrl.text.trim().length < 3) {
      setState(() {
        _statusIsError = true;
        _statusBanner = 'Veuillez saisir une observation (au moins 3 caractères).';
      });
      return;
    }

    setState(() {
      _isBusy = true;
      _statusBanner = null;
    });
    final existingReport = _mission['missionReport'] is Map
        ? _mission['missionReport'] as Map<String, dynamic>
        : null;
    final res = await widget.missionsService.addReportObservation(
      assignmentId: widget.assignmentId,
      reportId: existingReport?['id']?.toString(),
      observation: _obsCtrl.text,
      photos: List<CapturedDocument>.from(_obsPhotos),
      preferOffline: preferOffline,
    );

    if (mounted) {
      setState(() {
        _isBusy = false;
        _statusIsError = !res.success;
        _statusBanner = res.message;
        if (res.success) {
          _obsCtrl.clear();
          _obsPhotos.clear();
        }
      });
      if (res.success) await _loadDetail();
    }
  }

  Future<void> _handleSubmitReport({
    required String action,
    required bool preferOffline,
  }) async {
    if (_repSummaryCtrl.text.trim().length < 5) {
      setState(() {
        _statusIsError = true;
        _statusBanner = 'Le résumé du rapport de mission doit contenir au moins 5 caractères.';
      });
      return;
    }

    setState(() {
      _isBusy = true;
      _statusBanner = null;
    });
    final res = await widget.missionsService.submitMissionReport(
      assignmentId: widget.assignmentId,
      action: action,
      summary: _repSummaryCtrl.text,
      objectivesAssessed: _repObjectivesCtrl.text,
      recommendations: _repRecommendationsCtrl.text,
      conclusions: _repConclusionsCtrl.text,
      evidencePhotos: List<CapturedDocument>.from(_repPhotos),
      preferOffline: preferOffline,
    );

    if (mounted) {
      setState(() {
        _isBusy = false;
        _statusIsError = !res.success;
        _statusBanner = res.message;
        if (res.success) {
          _repPhotos.clear();
        }
      });
      if (res.success) await _loadDetail();
    }
  }

  Widget _buildPhotoPickerSection({
    required String sectionKeyPrefix,
    required List<CapturedDocument> photos,
    required String category,
    required String label,
  }) {
    return Container(
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(
        color: const Color(0xFFF8FAFC),
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: const Color(0xFFCBD5E1)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              const Icon(Icons.photo_library_outlined, size: 16, color: Color(0xFF0B1E36)),
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  '$label (${photos.length})',
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(fontSize: 11, fontWeight: FontWeight.bold),
                ),
              ),
              OutlinedButton.icon(
                key: Key('${sectionKeyPrefix}_camera_btn'),
                onPressed: _isBusy
                    ? null
                    : () => _pickPhotoInto(
                          photos,
                          category: category,
                          label: label,
                          source: ImageSource.camera,
                        ),
                icon: const Icon(Icons.photo_camera, size: 14),
                label: const Text('Caméra', style: TextStyle(fontSize: 11)),
                style: OutlinedButton.styleFrom(
                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                  minimumSize: Size.zero,
                ),
              ),
              const SizedBox(width: 4),
              OutlinedButton.icon(
                key: Key('${sectionKeyPrefix}_gallery_btn'),
                onPressed: _isBusy
                    ? null
                    : () => _pickPhotoInto(
                          photos,
                          category: category,
                          label: label,
                          source: ImageSource.gallery,
                        ),
                icon: const Icon(Icons.folder_open, size: 14),
                label: const Text('Galerie', style: TextStyle(fontSize: 11)),
                style: OutlinedButton.styleFrom(
                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                  minimumSize: Size.zero,
                ),
              ),
            ],
          ),
          if (photos.isNotEmpty) ...[
            const SizedBox(height: 8),
            SizedBox(
              height: 76,
              child: ListView.separated(
                scrollDirection: Axis.horizontal,
                itemCount: photos.length,
                separatorBuilder: (_, __) => const SizedBox(width: 8),
                itemBuilder: (context, idx) {
                  final p = photos[idx];
                  Uint8List? bytes;
                  try {
                    bytes = base64Decode(
                      p.base64Data.replaceFirst(RegExp(r'^data:[^;]+;base64,'), ''),
                    );
                  } catch (_) {}
                  return Stack(
                    children: [
                      ClipRRect(
                        borderRadius: BorderRadius.circular(8),
                        child: bytes != null && bytes.isNotEmpty
                            ? Image.memory(
                                bytes,
                                key: Key('${sectionKeyPrefix}_photo_$idx'),
                                width: 76,
                                height: 76,
                                fit: BoxFit.cover,
                                errorBuilder: (_, __, ___) => _fallbackPhotoThumb(p.originalName),
                              )
                            : _fallbackPhotoThumb(p.originalName),
                      ),
                      Positioned(
                        top: 2,
                        right: 2,
                        child: InkWell(
                          onTap: () => setState(() => photos.removeAt(idx)),
                          child: Container(
                            decoration: const BoxDecoration(
                              color: Colors.black87,
                              shape: BoxShape.circle,
                            ),
                            padding: const EdgeInsets.all(2),
                            child: const Icon(Icons.close, size: 12, color: Colors.white),
                          ),
                        ),
                      ),
                    ],
                  );
                },
              ),
            ),
          ],
        ],
      ),
    );
  }

  Widget _fallbackPhotoThumb(String name) {
    return Container(
      width: 76,
      height: 76,
      color: const Color(0xFFE2E8F0),
      alignment: Alignment.center,
      padding: const EdgeInsets.all(4),
      child: Text(
        name,
        maxLines: 2,
        overflow: TextOverflow.ellipsis,
        style: const TextStyle(fontSize: 9),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final status = (_mission['status'] ?? 'ASSIGNED').toString().toUpperCase();
    final inspections = (_mission['inspections'] as List?) ?? [];
    final serverReport = _mission['missionReport'] as Map<String, dynamic>?;
    final serverContributors =
        (serverReport?['contributors'] as List?) ?? <dynamic>[];
    final localObservations = (_mission['_localObservations'] as List?) ?? <dynamic>[];

    return Scaffold(
      appBar: AppBar(
        backgroundColor: const Color(0xFF0B1E36),
        foregroundColor: Colors.white,
        title: Text(
          'Mission ${_mission['reference'] ?? ''}',
          style: const TextStyle(fontSize: 15, fontWeight: FontWeight.bold),
        ),
        actions: [
          IconButton(
            onPressed: _loadDetail,
            icon: const Icon(Icons.refresh),
          ),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.all(14),
        children: [
          Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: Colors.white,
              borderRadius: BorderRadius.circular(12),
              border: Border.all(color: const Color(0xFFCBD5E1)),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Expanded(
                      child: Text(
                        (_mission['title'] ?? '').toString(),
                        style: const TextStyle(fontSize: 15, fontWeight: FontWeight.bold),
                      ),
                    ),
                    _MissionStatusPill(status: status),
                  ],
                ),
                const SizedBox(height: 6),
                Text(
                  'Lieu : ${_mission['locationName'] ?? '-'}',
                  style: const TextStyle(fontSize: 12, color: Colors.black87),
                ),
                if (_mission['instructions'] != null &&
                    _mission['instructions'].toString().trim().isNotEmpty) ...[
                  const SizedBox(height: 4),
                  Text(
                    'Consignes : ${_mission['instructions']}',
                    style: const TextStyle(fontSize: 11, color: Colors.black54),
                  ),
                ],
                if (status == 'ASSIGNED' || status == 'PLANNED') ...[
                  const SizedBox(height: 10),
                  SizedBox(
                    width: double.infinity,
                    child: ElevatedButton.icon(
                      key: const Key('start_mission_button'),
                      onPressed: _isBusy ? null : _handleStartMission,
                      icon: const Icon(Icons.play_arrow),
                      label: const Text('Démarrer la Mission sur le Terrain'),
                      style: ElevatedButton.styleFrom(
                        backgroundColor: const Color(0xFF009460),
                        foregroundColor: Colors.white,
                      ),
                    ),
                  ),
                ],
              ],
            ),
          ),
          const SizedBox(height: 10),
          if (_statusBanner != null)
            Container(
              key: const Key('mission_status_banner'),
              margin: const EdgeInsets.only(bottom: 10),
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(
                color: _statusIsError ? const Color(0xFFFEF2F2) : const Color(0xFFECFDF5),
                borderRadius: BorderRadius.circular(8),
                border: Border.all(
                  color: _statusIsError ? const Color(0xFFDC2626) : const Color(0xFF10B981),
                ),
              ),
              child: Text(
                _statusBanner!,
                style: TextStyle(
                  fontSize: 11,
                  fontWeight: FontWeight.w600,
                  color: _statusIsError ? const Color(0xFF991B1B) : const Color(0xFF065F46),
                ),
              ),
            ),
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Row(
              children: [
                ChoiceChip(
                  key: const Key('mission_tab_inspections'),
                  label: Text('Contrôles (${inspections.length})'),
                  selected: _activeTab == 0,
                  onSelected: (_) => setState(() => _activeTab = 0),
                ),
                const SizedBox(width: 8),
                ChoiceChip(
                  key: const Key('mission_tab_observations'),
                  label: Text(
                    'Observations (${serverContributors.length + localObservations.length})',
                  ),
                  selected: _activeTab == 1,
                  onSelected: (_) => setState(() => _activeTab = 1),
                ),
                const SizedBox(width: 8),
                ChoiceChip(
                  key: const Key('mission_tab_report'),
                  label: const Text('Rapport de Mission'),
                  selected: _activeTab == 2,
                  onSelected: (_) => setState(() => _activeTab = 2),
                ),
              ],
            ),
          ),
          const SizedBox(height: 12),
          if (_isLoading)
            const Center(child: CircularProgressIndicator())
          else if (_activeTab == 0)
            _buildInspectionsTab(inspections)
          else if (_activeTab == 1)
            _buildObservationsTab([...localObservations, ...serverContributors])
          else
            _buildReportTab(serverReport),
        ],
      ),
    );
  }

  Widget _buildInspectionsTab(List<dynamic> inspections) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Card(
          child: Padding(
            padding: const EdgeInsets.all(12),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                const Text(
                  'Nouveau Contrôle de Mission',
                  style: TextStyle(fontSize: 13, fontWeight: FontWeight.bold),
                ),
                const SizedBox(height: 8),
                Row(
                  children: [
                    Expanded(
                      child: DropdownButtonFormField<String>(
                        isExpanded: true,
                        initialValue: _inspTargetType,
                        decoration: const InputDecoration(
                          labelText: 'Cible',
                          border: OutlineInputBorder(),
                          contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                        ),
                        items: const [
                          DropdownMenuItem(value: 'VEHICLE', child: Text('Véhicule', overflow: TextOverflow.ellipsis)),
                          DropdownMenuItem(value: 'DRIVER', child: Text('Chauffeur', overflow: TextOverflow.ellipsis)),
                          DropdownMenuItem(value: 'ROUTE_STATION', child: Text('Station / Gare', overflow: TextOverflow.ellipsis)),
                        ],
                        onChanged: (v) {
                          if (v != null) setState(() => _inspTargetType = v);
                        },
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: TextFormField(
                        key: const Key('mission_insp_plate_input'),
                        controller: _inspPlateCtrl,
                        decoration: const InputDecoration(
                          labelText: 'Plaque / Immat.',
                          border: OutlineInputBorder(),
                          contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 8),
                Row(
                  children: [
                    Expanded(
                      child: TextFormField(
                        key: const Key('mission_insp_driver_input'),
                        controller: _inspDriverCtrl,
                        decoration: const InputDecoration(
                          labelText: 'Nom Chauffeur',
                          border: OutlineInputBorder(),
                          contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: TextFormField(
                        controller: _inspLicenseCtrl,
                        decoration: const InputDecoration(
                          labelText: 'N° Permis / Badge',
                          border: OutlineInputBorder(),
                          contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 8),
                DropdownButtonFormField<String>(
                  isExpanded: true,
                  initialValue: _inspOutcome,
                  decoration: const InputDecoration(
                    labelText: 'Résultat / Issue du contrôle',
                    border: OutlineInputBorder(),
                    contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  ),
                  items: const [
                    DropdownMenuItem(value: 'CONFORME', child: Text('CONFORME')),
                    DropdownMenuItem(value: 'AVERTISSEMENT', child: Text('AVERTISSEMENT / RÉSERVES')),
                    DropdownMenuItem(value: 'NON_CONFORME', child: Text('NON CONFORME')),
                    DropdownMenuItem(value: 'INFRACTION', child: Text('INFRACTION')),
                  ],
                  onChanged: (v) {
                    if (v != null) setState(() => _inspOutcome = v);
                  },
                ),
                const SizedBox(height: 8),
                Wrap(
                  spacing: 8,
                  runSpacing: 6,
                  children: [
                    _chkDropdown('Permis', _chkLicense, (v) => setState(() => _chkLicense = v)),
                    _chkDropdown('Carte Grise / Vignette', _chkPermit, (v) => setState(() => _chkPermit = v)),
                    _chkDropdown('Visite Tech.', _chkTech, (v) => setState(() => _chkTech = v)),
                    _chkDropdown('Itinéraire', _chkRoute, (v) => setState(() => _chkRoute = v)),
                    _chkDropdown('Sécurité', _chkSafety, (v) => setState(() => _chkSafety = v)),
                  ],
                ),
                const SizedBox(height: 8),
                TextFormField(
                  key: const Key('mission_insp_notes_input'),
                  controller: _inspNotesCtrl,
                  maxLines: 2,
                  decoration: const InputDecoration(
                    labelText: 'Observations du contrôle',
                    border: OutlineInputBorder(),
                  ),
                ),
                const SizedBox(height: 8),
                Row(
                  children: [
                    OutlinedButton.icon(
                      onPressed: () async {
                        final res = await MediaAndGpsService.captureCurrentGps();
                        if (mounted) setState(() => _inspGps = res);
                      },
                      icon: const Icon(Icons.my_location, size: 15),
                      label: Text(
                        _inspGps?.hasCoordinates == true
                            ? 'GPS (${_inspGps!.latitude!.toStringAsFixed(4)}, ${_inspGps!.longitude!.toStringAsFixed(4)})'
                            : 'GPS Terrain',
                        style: const TextStyle(fontSize: 11),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 8),
                _buildPhotoPickerSection(
                  sectionKeyPrefix: 'insp',
                  photos: _inspPhotos,
                  category: 'VIOLATION_EVIDENCE',
                  label: 'Photos du Contrôle',
                ),
                const SizedBox(height: 10),
                Row(
                  children: [
                    Expanded(
                      child: ElevatedButton.icon(
                        key: const Key('mission_insp_submit_online_btn'),
                        onPressed: _isBusy ? null : () => _handleSubmitInspection(preferOffline: false),
                        icon: const Icon(Icons.cloud_upload, size: 16),
                        label: const Text('Enregistrer', style: TextStyle(fontSize: 11)),
                        style: ElevatedButton.styleFrom(
                          backgroundColor: const Color(0xFF009460),
                          foregroundColor: Colors.white,
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: OutlinedButton.icon(
                        key: const Key('mission_insp_save_offline_btn'),
                        onPressed: _isBusy ? null : () => _handleSubmitInspection(preferOffline: true),
                        icon: const Icon(Icons.save_alt, size: 16),
                        label: const Text('Sauver Hors-ligne', style: TextStyle(fontSize: 11)),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
        const SizedBox(height: 10),
        ...inspections.map((item) {
          final insp = Map<String, dynamic>.from(item as Map);
          final docsCount = (insp['documents'] as List?)?.length ?? 0;
          return Card(
            child: ListTile(
              dense: true,
              leading: const Icon(Icons.fact_check, color: Color(0xFF0B1E36)),
              title: Text(
                '${insp['reference'] ?? 'CTR'} • ${insp['plateNumber'] ?? insp['vehiclePlate'] ?? insp['driverName'] ?? insp['targetType']}',
                style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 12),
              ),
              subtitle: Text(
                'Issue: ${insp['outcome'] ?? 'N/A'} • $docsCount photo(s)${insp['_syncStatus'] != null ? ' • Hors-ligne (${insp['_syncStatus']})' : ''}',
                style: const TextStyle(fontSize: 11),
              ),
            ),
          );
        }),
      ],
    );
  }

  Widget _chkDropdown(String label, String value, ValueChanged<String> onChanged) {
    return SizedBox(
      width: 155,
      child: DropdownButtonFormField<String>(
        isExpanded: true,
        initialValue: value,
        isDense: true,
        decoration: InputDecoration(
          labelText: label,
          border: const OutlineInputBorder(),
          contentPadding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
        ),
        items: const [
          DropdownMenuItem(value: 'YES', child: Text('Conforme', overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 11))),
          DropdownMenuItem(value: 'NO', child: Text('Non conf.', overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 11))),
          DropdownMenuItem(value: 'NOT_CHECKED', child: Text('Non vérifié', overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 11))),
        ],
        onChanged: (v) {
          if (v != null) onChanged(v);
        },
      ),
    );
  }

  Widget _buildObservationsTab(List<dynamic> observations) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Card(
          child: Padding(
            padding: const EdgeInsets.all(12),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                const Text(
                  'Ajouter une Observation de Mission',
                  style: TextStyle(fontSize: 13, fontWeight: FontWeight.bold),
                ),
                const SizedBox(height: 8),
                TextFormField(
                  key: const Key('mission_obs_input'),
                  controller: _obsCtrl,
                  maxLines: 3,
                  decoration: const InputDecoration(
                    labelText: 'Observation / constat sur le terrain *',
                    border: OutlineInputBorder(),
                  ),
                ),
                const SizedBox(height: 8),
                _buildPhotoPickerSection(
                  sectionKeyPrefix: 'obs',
                  photos: _obsPhotos,
                  category: 'REPORT_OBSERVATION',
                  label: 'Photos jointes à l observation',
                ),
                const SizedBox(height: 10),
                Row(
                  children: [
                    Expanded(
                      child: ElevatedButton.icon(
                        key: const Key('mission_obs_submit_online_btn'),
                        onPressed: _isBusy ? null : () => _handleAddObservation(preferOffline: false),
                        icon: const Icon(Icons.add_comment, size: 16),
                        label: const Text('Ajouter Note', style: TextStyle(fontSize: 11)),
                        style: ElevatedButton.styleFrom(
                          backgroundColor: const Color(0xFF0B1E36),
                          foregroundColor: Colors.white,
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: OutlinedButton.icon(
                        key: const Key('mission_obs_save_offline_btn'),
                        onPressed: _isBusy ? null : () => _handleAddObservation(preferOffline: true),
                        icon: const Icon(Icons.save_alt, size: 16),
                        label: const Text('Sauver Hors-ligne', style: TextStyle(fontSize: 11)),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
        const SizedBox(height: 10),
        ...observations.map((raw) {
          final obs = Map<String, dynamic>.from(raw as Map);
          final photos = (obs['photos'] as List?) ?? [];
          return Card(
            child: ListTile(
              dense: true,
              leading: const Icon(Icons.comment_outlined, color: Color(0xFF009460)),
              title: Text(
                (obs['authorName'] ?? obs['agentName'] ?? 'Agent').toString(),
                style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 12),
              ),
              subtitle: Text(
                '${obs['observation'] ?? obs['text'] ?? ''}${photos.isNotEmpty ? ' • ${photos.length} photo(s)' : ''}',
                style: const TextStyle(fontSize: 11),
              ),
            ),
          );
        }),
      ],
    );
  }

  Widget _buildReportTab(Map<String, dynamic>? serverReport) {
    final localReport = _mission['_localPendingReport'] as Map<String, dynamic>?;
    final currentStatus =
        (localReport?['status'] ?? serverReport?['status'] ?? 'NOUVEAU').toString();

    return Card(
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                const Text(
                  'Rapport Officiel de Mission',
                  style: TextStyle(fontSize: 13, fontWeight: FontWeight.bold),
                ),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                  decoration: BoxDecoration(
                    color: const Color(0xFFE0E7FF),
                    borderRadius: BorderRadius.circular(8),
                  ),
                  child: Text(
                    currentStatus,
                    style: const TextStyle(fontSize: 10, fontWeight: FontWeight.bold),
                  ),
                ),
              ],
            ),
            if (serverReport?['supervisorNotes'] != null &&
                serverReport!['supervisorNotes'].toString().isNotEmpty) ...[
              const SizedBox(height: 8),
              Container(
                padding: const EdgeInsets.all(8),
                decoration: BoxDecoration(
                  color: const Color(0xFFFFFBEB),
                  borderRadius: BorderRadius.circular(8),
                  border: Border.all(color: const Color(0xFFF59E0B)),
                ),
                child: Text(
                  'Avis Superviseur : ${serverReport['supervisorNotes']}',
                  style: const TextStyle(fontSize: 11, color: Color(0xFF92400E)),
                ),
              ),
            ],
            const SizedBox(height: 10),
            TextFormField(
              key: const Key('mission_report_summary_input'),
              controller: _repSummaryCtrl,
              maxLines: 3,
              decoration: const InputDecoration(
                labelText: 'Résumé exécutif & Déroulement *',
                border: OutlineInputBorder(),
              ),
            ),
            const SizedBox(height: 8),
            TextFormField(
              controller: _repObjectivesCtrl,
              maxLines: 2,
              decoration: const InputDecoration(
                labelText: 'Évaluation des objectifs',
                border: OutlineInputBorder(),
              ),
            ),
            const SizedBox(height: 8),
            TextFormField(
              controller: _repRecommendationsCtrl,
              maxLines: 2,
              decoration: const InputDecoration(
                labelText: 'Recommandations',
                border: OutlineInputBorder(),
              ),
            ),
            const SizedBox(height: 8),
            TextFormField(
              controller: _repConclusionsCtrl,
              maxLines: 2,
              decoration: const InputDecoration(
                labelText: 'Conclusions générales',
                border: OutlineInputBorder(),
              ),
            ),
            const SizedBox(height: 8),
            _buildPhotoPickerSection(
              sectionKeyPrefix: 'report',
              photos: _repPhotos,
              category: 'REPORT_EVIDENCE',
              label: 'Photos jointes au Rapport',
            ),
            const SizedBox(height: 12),
            Row(
              children: [
                Expanded(
                  child: OutlinedButton(
                    key: const Key('mission_report_draft_btn'),
                    onPressed: _isBusy
                        ? null
                        : () => _handleSubmitReport(action: 'DRAFT', preferOffline: false),
                    child: const Text('Brouillon', style: TextStyle(fontSize: 11)),
                  ),
                ),
                const SizedBox(width: 6),
                Expanded(
                  child: OutlinedButton(
                    key: const Key('mission_report_offline_btn'),
                    onPressed: _isBusy
                        ? null
                        : () => _handleSubmitReport(action: 'SUBMIT', preferOffline: true),
                    child: const Text('Sauver Hors-ligne', style: TextStyle(fontSize: 11)),
                  ),
                ),
                const SizedBox(width: 6),
                Expanded(
                  child: ElevatedButton(
                    key: const Key('mission_report_submit_btn'),
                    onPressed: _isBusy
                        ? null
                        : () => _handleSubmitReport(action: 'SUBMIT', preferOffline: false),
                    style: ElevatedButton.styleFrom(
                      backgroundColor: const Color(0xFF009460),
                      foregroundColor: Colors.white,
                    ),
                    child: const Text('Soumettre', style: TextStyle(fontSize: 11)),
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
