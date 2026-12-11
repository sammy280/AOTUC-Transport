import 'dart:async';
import 'package:flutter/material.dart';
import '../../../core/auth/auth_service.dart';
import '../../../core/sync/sync_manager.dart';

class MaintenanceScreen extends StatefulWidget {
  final AuthService authService;

  const MaintenanceScreen({
    super.key,
    required this.authService,
  });

  @override
  State<MaintenanceScreen> createState() => _MaintenanceScreenState();
}

class _MaintenanceScreenState extends State<MaintenanceScreen> {
  bool _isChecking = false;
  Timer? _maintenanceSyncTimer;

  @override
  void initState() {
    super.initState();
    _pollAuthorizedMaintenanceSync();
    _maintenanceSyncTimer = Timer.periodic(const Duration(seconds: 25), (_) {
      _pollAuthorizedMaintenanceSync();
    });
  }

  Future<void> _pollAuthorizedMaintenanceSync() async {
    if (!widget.authService.isAuthenticated) return;
    try {
      final devId = await widget.authService.getOrCreateDeviceId();
      await SyncManager.sharedFor(widget.authService).pollMaintenanceRemoteCommands(devId);
    } catch (_) {}
  }

  @override
  void dispose() {
    _maintenanceSyncTimer?.cancel();
    super.dispose();
  }

  Future<void> _handleRefresh() async {
    if (_isChecking) return;
    setState(() => _isChecking = true);
    try {
      await widget.authService.checkMaintenanceStatus();
    } finally {
      if (mounted) {
        setState(() => _isChecking = false);
      }
    }
  }

  String _formatIsoDate(String? raw) {
    if (raw == null || raw.isEmpty) return '';
    try {
      final dt = DateTime.parse(raw).toLocal();
      final dd = dt.day.toString().padLeft(2, '0');
      final mm = dt.month.toString().padLeft(2, '0');
      final yyyy = dt.year.toString();
      final hh = dt.hour.toString().padLeft(2, '0');
      final min = dt.minute.toString().padLeft(2, '0');
      return '$dd/$mm/$yyyy à $hh:$min';
    } catch (_) {
      return raw;
    }
  }

  @override
  Widget build(BuildContext context) {
    final info = widget.authService.maintenanceInfo;
    final message = (info?.message.trim().isNotEmpty == true)
        ? info!.message
        : 'La plateforme AOTUC est temporairement indisponible pour une intervention technique.\n\nNos équipes travaillent actuellement à l\'amélioration du système.\n\nMerci de votre compréhension.';

    return Scaffold(
      key: const Key('mobile_maintenance_screen'),
      backgroundColor: const Color(0xFF0B1E36),
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(20),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 440),
              child: Card(
                elevation: 8,
                color: Colors.white,
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(20),
                ),
                clipBehavior: Clip.antiAlias,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Container(
                      color: const Color(0xFFD97706),
                      padding: const EdgeInsets.symmetric(
                        horizontal: 20,
                        vertical: 18,
                      ),
                      child: Row(
                        children: [
                          Container(
                            width: 44,
                            height: 44,
                            decoration: BoxDecoration(
                              color: Colors.white.withValues(alpha: 0.18),
                              borderRadius: BorderRadius.circular(12),
                            ),
                            child: const Icon(
                              Icons.build_rounded,
                              color: Colors.white,
                              size: 24,
                            ),
                          ),
                          const SizedBox(width: 12),
                          const Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  'RÉPUBLIQUE DE GUINÉE — AOTUC',
                                  style: TextStyle(
                                    color: Color(0xFFFEF3C7),
                                    fontSize: 10,
                                    fontWeight: FontWeight.bold,
                                    letterSpacing: 1.0,
                                  ),
                                ),
                                SizedBox(height: 2),
                                Text(
                                  'AOTUC — MAINTENANCE EN COURS',
                                  style: TextStyle(
                                    color: Colors.white,
                                    fontSize: 15,
                                    fontWeight: FontWeight.w800,
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ],
                      ),
                    ),
                    Padding(
                      padding: const EdgeInsets.all(20),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          Container(
                            padding: const EdgeInsets.all(14),
                            decoration: BoxDecoration(
                              color: const Color(0xFFFFFBEB),
                              borderRadius: BorderRadius.circular(12),
                              border: Border.all(
                                color: const Color(0xFFFDE68A),
                              ),
                            ),
                            child: Text(
                              message,
                              key: const Key('maintenance_message_text'),
                              style: const TextStyle(
                                fontSize: 13.5,
                                color: Color(0xFF1E293B),
                                height: 1.45,
                                fontWeight: FontWeight.w500,
                              ),
                            ),
                          ),
                          if (info?.reason != null &&
                              info!.reason!.trim().isNotEmpty) ...[
                            const SizedBox(height: 12),
                            Container(
                              padding: const EdgeInsets.all(12),
                              decoration: BoxDecoration(
                                color: const Color(0xFFF8FAFC),
                                borderRadius: BorderRadius.circular(10),
                                border: Border.all(
                                  color: const Color(0xFFE2E8F0),
                                ),
                              ),
                              child: Row(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  const Icon(
                                    Icons.info_outline,
                                    size: 18,
                                    color: Color(0xFFD97706),
                                  ),
                                  const SizedBox(width: 8),
                                  Expanded(
                                    child: Text(
                                      'Motif : ${info.reason}',
                                      style: const TextStyle(
                                        fontSize: 12,
                                        color: Color(0xFF334155),
                                        fontWeight: FontWeight.w600,
                                      ),
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ],
                          if ((info?.startedAt ?? '').isNotEmpty ||
                              (info?.expiresAt ?? '').isNotEmpty) ...[
                            const SizedBox(height: 12),
                            Container(
                              padding: const EdgeInsets.all(12),
                              decoration: BoxDecoration(
                                color: const Color(0xFFF8FAFC),
                                borderRadius: BorderRadius.circular(10),
                                border: Border.all(
                                  color: const Color(0xFFE2E8F0),
                                ),
                              ),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  if ((info?.startedAt ?? '').isNotEmpty)
                                    Text(
                                      'Début : ${_formatIsoDate(info?.startedAt)}',
                                      style: const TextStyle(
                                        fontSize: 12,
                                        color: Color(0xFF475569),
                                      ),
                                    ),
                                  if ((info?.expiresAt ?? '').isNotEmpty) ...[
                                    const SizedBox(height: 4),
                                    Text(
                                      'Reprise prévue : ${_formatIsoDate(info?.expiresAt)}',
                                      style: const TextStyle(
                                        fontSize: 12,
                                        color: Color(0xFF047857),
                                        fontWeight: FontWeight.bold,
                                      ),
                                    ),
                                  ],
                                ],
                              ),
                            ),
                          ],
                          const SizedBox(height: 14),
                          Container(
                            padding: const EdgeInsets.all(12),
                            decoration: BoxDecoration(
                              color: const Color(0xFFECFDF5),
                              borderRadius: BorderRadius.circular(10),
                              border: Border.all(
                                color: const Color(0xFFA7F3D0),
                              ),
                            ),
                            child: const Row(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Icon(
                                  Icons.lock_clock,
                                  size: 18,
                                  color: Color(0xFF047857),
                                ),
                                SizedBox(width: 8),
                                Expanded(
                                  child: Text(
                                    'Vos dossiers et photos enregistrés localement hors-ligne restent chiffrés et intacts. La synchronisation reprendra automatiquement après l\'intervention.',
                                    style: TextStyle(
                                      fontSize: 11.5,
                                      color: Color(0xFF065F46),
                                      height: 1.35,
                                    ),
                                  ),
                                ),
                              ],
                            ),
                          ),
                          const SizedBox(height: 18),
                          ElevatedButton.icon(
                            key: const Key('maintenance_refresh_button'),
                            onPressed: _isChecking ? null : _handleRefresh,
                            style: ElevatedButton.styleFrom(
                              backgroundColor: const Color(0xFF0B1E36),
                              foregroundColor: Colors.white,
                              padding: const EdgeInsets.symmetric(vertical: 13),
                              shape: RoundedRectangleBorder(
                                borderRadius: BorderRadius.circular(10),
                              ),
                            ),
                            icon: _isChecking
                                ? const SizedBox(
                                    width: 16,
                                    height: 16,
                                    child: CircularProgressIndicator(
                                      strokeWidth: 2,
                                      color: Colors.white,
                                    ),
                                  )
                                : const Icon(Icons.refresh, size: 18),
                            label: Text(
                              _isChecking
                                  ? 'Vérification en cours...'
                                  : 'Vérifier le rétablissement du service',
                              style: const TextStyle(
                                fontWeight: FontWeight.bold,
                                fontSize: 13,
                              ),
                            ),
                          ),
                          const SizedBox(height: 10),
                          OutlinedButton.icon(
                            key: const Key('maintenance_logout_button'),
                            onPressed: () async {
                              await widget.authService.logout();
                            },
                            style: OutlinedButton.styleFrom(
                              foregroundColor: const Color(0xFF475569),
                              padding: const EdgeInsets.symmetric(vertical: 12),
                              shape: RoundedRectangleBorder(
                                borderRadius: BorderRadius.circular(10),
                              ),
                            ),
                            icon: const Icon(Icons.logout, size: 17),
                            label: const Text(
                              'Se déconnecter / Connexion IT',
                              style: TextStyle(
                                fontWeight: FontWeight.w600,
                                fontSize: 12.5,
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
