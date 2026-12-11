import 'dart:convert';

enum AuthStatus {
  unauthenticated,
  authenticating,
  authenticated,
  sessionExpired,
  accountDeactivated,
  deviceRevoked,
}

class MaintenanceInfo {
  final bool isEnabled;
  final String status;
  final String message;
  final String? reason;
  final String? startedAt;
  final String? expiresAt;

  const MaintenanceInfo({
    required this.isEnabled,
    required this.status,
    required this.message,
    this.reason,
    this.startedAt,
    this.expiresAt,
  });

  factory MaintenanceInfo.fromJson(
    Map<String, dynamic> json, {
    String? fallbackMessage,
  }) {
    final enabled = json['isEnabled'] == true ||
        json['status']?.toString().toUpperCase() == 'MAINTENANCE';
    return MaintenanceInfo(
      isEnabled: enabled,
      status: enabled ? 'MAINTENANCE' : 'OPERATIONAL',
      message: (json['message']?.toString().trim().isNotEmpty == true
              ? json['message'].toString()
              : (fallbackMessage ??
                  'La plateforme AOTUC est temporairement en maintenance.'))
          .trim(),
      reason: json['reason']?.toString(),
      startedAt: json['startedAt']?.toString(),
      expiresAt: json['expiresAt']?.toString(),
    );
  }
}

class MobileCommune {
  final String id;
  final String code;
  final String name;

  const MobileCommune({
    required this.id,
    required this.code,
    required this.name,
  });

  factory MobileCommune.fromJson(Map<String, dynamic> json) {
    return MobileCommune(
      id: (json['id'] ?? '').toString(),
      code: (json['code'] ?? '').toString(),
      name: (json['name'] ?? '').toString(),
    );
  }

  Map<String, dynamic> toJson() => {
        'id': id,
        'code': code,
        'name': name,
      };
}

class MobileUnion {
  final String id;
  final String code;
  final String name;

  const MobileUnion({
    required this.id,
    required this.code,
    required this.name,
  });

  factory MobileUnion.fromJson(Map<String, dynamic> json) {
    return MobileUnion(
      id: (json['id'] ?? '').toString(),
      code: (json['code'] ?? '').toString(),
      name: (json['name'] ?? '').toString(),
    );
  }

  Map<String, dynamic> toJson() => {
        'id': id,
        'code': code,
        'name': name,
      };
}

class MobileUser {
  final String id;
  final String? email;
  final String phoneNumber;
  final String firstName;
  final String lastName;
  final String? jobTitle;
  final String? avatarUrl;
  final List<String> roles;
  final List<String> permissions;
  final String? communeId;
  final MobileCommune? commune;
  final String? unionId;
  final MobileUnion? union;

  const MobileUser({
    required this.id,
    this.email,
    required this.phoneNumber,
    required this.firstName,
    required this.lastName,
    this.jobTitle,
    this.avatarUrl,
    required this.roles,
    required this.permissions,
    this.communeId,
    this.commune,
    this.unionId,
    this.union,
  });

  String get fullName => '$firstName $lastName'.trim();

  String get primaryRole => roles.isNotEmpty ? roles.first : 'AGENT_TERRAIN';

  String get primaryRoleLabel {
    switch (primaryRole) {
      case 'SUPER_ADMIN':
        return 'Super Administrateur DSI';
      case 'IT':
        return 'Contrôleur Informatique (IT)';
      case 'DIRECTOR':
        return 'Directeur Général AOTUC';
      case 'CHEF_SERVICE':
        return 'Chef de Service Territorial';
      case 'AGENT_TERRAIN':
        return 'Agent de Recensement Terrain';
      case 'SYNDICAT':
        return 'Représentant Syndical';
      case 'DISTRIBUTEUR':
        return 'Distributeur Billetterie';
      default:
        return primaryRole;
    }
  }

  bool get isIT => roles.contains('IT');

  bool get canSuperviseSync => permissions.contains('sync.supervise') || isIT;

  bool get canTriggerRemoteSync => permissions.contains('sync.trigger_remote') || isIT;

  /// Whether this user has authority to register drivers, owners, and vehicles in the field.
  bool get canRegisterFieldRecords {
    if (permissions.isNotEmpty) {
      return permissions.contains('drivers.create');
    }
    return roles.contains('AGENT_TERRAIN') ||
        roles.contains('CHEF_SERVICE') ||
        roles.contains('IT');
  }

  /// Whether this user can consult/execute field missions, inspections, and mission reports.
  bool get canAccessFieldMissions {
    if (permissions.isNotEmpty) {
      return permissions.contains('field_assignments.read') ||
          permissions.contains('field_inspections.create') ||
          permissions.contains('drivers.create');
    }
    return roles.contains('AGENT_TERRAIN') ||
        roles.contains('CHEF_SERVICE') ||
        roles.contains('DIRECTOR') ||
        roles.contains('IT') ||
        roles.contains('SUPER_ADMIN');
  }

  /// Whether this user can inspect and verify QR badges and transport licences.
  bool get canVerifyCredentials {
    if (permissions.isNotEmpty) {
      return permissions.contains('credentials.verify') ||
          permissions.contains('credentials.read') ||
          permissions.contains('system.health.read');
    }
    return roles.contains('AGENT_TERRAIN') ||
        roles.contains('CHEF_SERVICE') ||
        roles.contains('DIRECTOR') ||
        roles.contains('SYNDICAT') ||
        roles.contains('IT') ||
        roles.contains('SUPER_ADMIN');
  }

  /// Whether this user is restricted to a single assigned commune.
  /// DIRECTOR, IT, SUPER_ADMIN, CHEF_SERVICE, and AGENT_TERRAIN operate across all communes.
  bool get isCommuneRestricted {
    if (roles.contains('DIRECTOR') ||
        roles.contains('IT') ||
        roles.contains('SUPER_ADMIN') ||
        roles.contains('CHEF_SERVICE') ||
        roles.contains('AGENT_TERRAIN')) {
      return false;
    }
    return (communeId != null && communeId!.isNotEmpty) || commune != null;
  }

  String? get assignedCommuneName => commune?.name;

  factory MobileUser.fromJson(Map<String, dynamic> json) {
    final rawRoles = (json['roles'] as List<dynamic>?)
            ?.map((e) => e.toString())
            .toList() ??
        <String>[];
    final rawPerms = (json['permissions'] as List<dynamic>?)
            ?.map((e) => e.toString())
            .toList() ??
        <String>[];

    final communeMap = json['commune'] is Map<String, dynamic>
        ? json['commune'] as Map<String, dynamic>
        : null;
    final unionMap = json['union'] is Map<String, dynamic>
        ? json['union'] as Map<String, dynamic>
        : null;

    return MobileUser(
      id: (json['id'] ?? '').toString(),
      email: json['email']?.toString(),
      phoneNumber: (json['phoneNumber'] ?? '').toString(),
      firstName: (json['firstName'] ?? 'Agent').toString(),
      lastName: (json['lastName'] ?? 'AOTUC').toString(),
      jobTitle: json['jobTitle']?.toString(),
      avatarUrl: json['avatarUrl']?.toString(),
      roles: rawRoles,
      permissions: rawPerms,
      communeId: (json['communeId'] ?? communeMap?['id'])?.toString(),
      commune: communeMap != null ? MobileCommune.fromJson(communeMap) : null,
      unionId: (json['unionId'] ?? unionMap?['id'])?.toString(),
      union: unionMap != null ? MobileUnion.fromJson(unionMap) : null,
    );
  }

  Map<String, dynamic> toJson() => {
        'id': id,
        'email': email,
        'phoneNumber': phoneNumber,
        'firstName': firstName,
        'lastName': lastName,
        'jobTitle': jobTitle,
        'avatarUrl': avatarUrl,
        'roles': roles,
        'permissions': permissions,
        'communeId': communeId,
        'commune': commune?.toJson(),
        'unionId': unionId,
        'union': union?.toJson(),
      };

  String toRawJson() => jsonEncode(toJson());

  factory MobileUser.fromRawJson(String source) =>
      MobileUser.fromJson(jsonDecode(source) as Map<String, dynamic>);
}
