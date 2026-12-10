/**
 * AOTUC-TRANSPORT — Global IT Governance Module Registry
 *
 * Declarative registry covering ALL 39 application Prisma models across 8 domains
 * while strictly excluding protected infrastructure & security trace tables.
 *
 * Every module explicitly defines:
 *  - moduleKey, domain, labelFr, tableName, prismaDelegate
 *  - searchFields (string scalar or dotted relation paths)
 *  - editableFields (typed & validated; never blind mass-assignment)
 *  - supportsDetach (whether optional foreign references can be nullified cleanly)
 *  - dependencyNotes (human-readable impact guidance for Web Admin IT UI)
 */

export const DELETION_STRATEGIES = {
  FAIL_ON_DEPENDENCIES: 'FAIL_ON_DEPENDENCIES',
  DETACH_REFERENCES: 'DETACH_REFERENCES',
  DELETE_DEPENDENCIES: 'DELETE_DEPENDENCIES',
};

export const PROTECTED_TECHNICAL_TARGETS = new Set([
  'itSecurityTrace',
  'it_security_traces',
  'itsecuritytrace',
  '_prisma_migrations',
  'prisma_migrations',
  'pg_catalog',
  'information_schema',
  'schema',
  'database',
  'env',
  'environment',
  '.env',
  'render',
  'vercel',
  'supabase',
]);

export const DOMAIN_LABELS = {
  USERS_ACCESS: 'Utilisateurs & Accès',
  REGISTRY_ENTITIES: 'Conducteurs, Propriétaires & Véhicules',
  CREDENTIALS_DOCUMENTS: 'Badges, Licences, Révocations & Documents',
  VALIDATIONS: 'Validations & Étapes',
  GOVERNANCE_REFERENTIALS: 'Syndicats, Autorités, Communes & Lignes',
  FIELD_OPERATIONS: 'Missions Terrain, Inspections & Rapports',
  TICKETING_FINANCE: 'Billetterie, Lots, Ventes & Grand Livre',
  AUDIT_SYSTEM: 'Journaux d Audit & Maintenance Système',
  MESSAGING: 'Messagerie Interne Opérateurs ↔ Responsables',
};

const field = (name, label, type = 'string', opts = {}) => ({
  name,
  label,
  type,
  nullable: Boolean(opts.nullable),
  enumValues: opts.enumValues || null,
  uppercase: Boolean(opts.uppercase),
  minLength: opts.minLength || null,
});

export const IT_GLOBAL_MODULES = {
  // ===========================================================================
  // 1. UTILISATEURS & ACCÈS
  // ===========================================================================
  user: {
    moduleKey: 'user',
    domain: 'USERS_ACCESS',
    labelFr: 'Utilisateurs & Administrateurs',
    tableName: 'users',
    delegate: 'user',
    searchFields: ['id', 'firstName', 'lastName', 'email', 'phoneNumber', 'employeeNumber', 'jobTitle'],
    include: { roles: { include: { role: true } }, commune: true, union: true },
    orderBy: { createdAt: 'desc' },
    supportsDetach: true,
    dependencyNotes:
      'Gère UserRole, RefreshToken, soumissions de validation, inspections terrain, rapports, ventes de tickets, écritures comptables et références audit/commune.',
    editableFields: [
      field('firstName', 'Prénom', 'string', { minLength: 1 }),
      field('lastName', 'Nom', 'string', { minLength: 1 }),
      field('email', 'Email', 'string', { nullable: true }),
      field('phoneNumber', 'Téléphone', 'string', { minLength: 6 }),
      field('jobTitle', 'Fonction', 'string', { nullable: true }),
      field('employeeNumber', 'Matricule', 'string', { nullable: true }),
      field('address', 'Adresse', 'string', { nullable: true }),
      field('isActive', 'Compte actif', 'boolean'),
      field('accountStatus', 'Statut compte', 'enum', {
        enumValues: ['ACTIVE', 'SUSPENDED', 'INACTIVE'],
      }),
      field('communeId', 'ID Commune', 'string', { nullable: true }),
      field('unionId', 'ID Syndicat', 'string', { nullable: true }),
      field('assignedTeamId', 'ID Équipe terrain', 'string', { nullable: true }),
      field('isArchived', 'Archivé', 'boolean'),
      field('archiveReason', 'Motif d archivage', 'string', { nullable: true }),
      field('roleIds', 'IDs des Rôles (JSON Array)', 'roleIds'),
    ],
    formatSummary: (r) => ({
      title: `${r.firstName} ${r.lastName}`,
      subtitle: `${r.phoneNumber}${r.email ? ` • ${r.email}` : ''}`,
      code: r.employeeNumber || r.roles?.map((ur) => ur.role?.name).filter(Boolean).join(', ') || r.id.slice(0, 8),
      status: r.isArchived ? 'ARCHIVED' : r.accountStatus || (r.isActive ? 'ACTIVE' : 'INACTIVE'),
    }),
  },

  userRole: {
    moduleKey: 'userRole',
    domain: 'USERS_ACCESS',
    labelFr: 'Affectations de Rôles (UserRole)',
    tableName: 'user_roles',
    delegate: 'userRole',
    searchFields: ['id', 'userId', 'roleId', 'user.email', 'user.phoneNumber', 'role.labelFr'],
    include: { user: { select: { id: true, firstName: true, lastName: true, email: true } }, role: true },
    orderBy: { assignedAt: 'desc' },
    supportsDetach: false,
    dependencyNotes: 'Table de liaison utilisateur ↔ rôle.',
    editableFields: [field('roleId', 'ID Rôle', 'string', { minLength: 1 })],
    formatSummary: (r) => ({
      title: r.user ? `${r.user.firstName} ${r.user.lastName}` : r.userId,
      subtitle: r.role ? `${r.role.name} (${r.role.labelFr})` : r.roleId,
      code: r.role?.name || r.id.slice(0, 8),
      status: 'ASSIGNED',
    }),
  },

  role: {
    moduleKey: 'role',
    domain: 'USERS_ACCESS',
    labelFr: 'Rôles Applicatifs',
    tableName: 'roles',
    delegate: 'role',
    searchFields: ['id', 'labelFr', 'description'],
    include: { _count: { select: { userRoles: true } } },
    orderBy: { name: 'asc' },
    supportsDetach: false,
    dependencyNotes: 'Rôles système. Lié à UserRole.',
    editableFields: [
      field('labelFr', 'Libellé FR', 'string', { minLength: 2 }),
      field('description', 'Description', 'string', { nullable: true }),
    ],
    formatSummary: (r) => ({
      title: `${r.name} — ${r.labelFr}`,
      subtitle: r.description || 'Rôle AOTUC',
      code: r.name,
      status: `${r._count?.userRoles ?? 0} user(s)`,
    }),
  },

  refreshToken: {
    moduleKey: 'refreshToken',
    domain: 'USERS_ACCESS',
    labelFr: 'Jetons de Session (RefreshToken)',
    tableName: 'refresh_tokens',
    delegate: 'refreshToken',
    searchFields: ['id', 'userId', 'family'],
    include: { user: { select: { id: true, firstName: true, lastName: true, email: true } } },
    orderBy: { createdAt: 'desc' },
    supportsDetach: false,
    dependencyNotes: 'Sessions d authentification actives ou révoquées.',
    editableFields: [field('isRevoked', 'Révoqué', 'boolean')],
    formatSummary: (r) => ({
      title: r.user ? `${r.user.firstName} ${r.user.lastName}` : r.userId,
      subtitle: `Famille: ${r.family}`,
      code: r.id.slice(0, 8),
      status: r.isRevoked ? 'REVOKED' : 'ACTIVE',
    }),
  },

  // ===========================================================================
  // 2. CONDUCTEURS, PROPRIÉTAIRES & VÉHICULES
  // ===========================================================================
  person: {
    moduleKey: 'person',
    domain: 'REGISTRY_ENTITIES',
    labelFr: 'Personnes Physiques (Identités)',
    tableName: 'persons',
    delegate: 'person',
    searchFields: ['id', 'firstName', 'lastName', 'nin', 'phoneNumber', 'email'],
    include: { commune: true, driver: { select: { id: true, status: true } }, owner: { select: { id: true, ownerType: true } } },
    orderBy: { createdAt: 'desc' },
    supportsDetach: true,
    dependencyNotes: 'Peut porter un profil Conducteur et/ou Propriétaire, des Documents, Reçus et Inspections.',
    editableFields: [
      field('firstName', 'Prénom', 'string', { minLength: 1 }),
      field('lastName', 'Nom', 'string', { minLength: 1 }),
      field('nin', 'Numéro NIN', 'string', { nullable: true, uppercase: true }),
      field('phoneNumber', 'Téléphone', 'string', { minLength: 6 }),
      field('email', 'Email', 'string', { nullable: true }),
      field('dateOfBirth', 'Date de naissance (ISO)', 'date', { nullable: true }),
      field('address', 'Adresse', 'string', { nullable: true }),
      field('communeId', 'ID Commune', 'string', { nullable: true }),
    ],
    formatSummary: (r) => ({
      title: `${r.firstName} ${r.lastName}`,
      subtitle: `${r.phoneNumber}${r.nin ? ` • NIN: ${r.nin}` : ''}`,
      code: r.nin || r.id.slice(0, 8),
      status: [r.driver ? 'DRIVER' : null, r.owner ? 'OWNER' : null].filter(Boolean).join(' + ') || 'PERSON',
    }),
  },

  driver: {
    moduleKey: 'driver',
    domain: 'REGISTRY_ENTITIES',
    labelFr: 'Conducteurs',
    tableName: 'drivers',
    delegate: 'driver',
    searchFields: [
      'id',
      'officialBadgeNumber',
      'drivingLicenseNumber',
      'person.firstName',
      'person.lastName',
      'person.nin',
      'person.phoneNumber',
    ],
    include: { person: true, union: true },
    orderBy: { createdAt: 'desc' },
    supportsDetach: true,
    dependencyNotes:
      'Gère Badges, Mappings Legacy, Affectations véhicules, ValidationRequest (DRIVER), Inspections terrain et nettoyage du Person orphelin.',
    editableFields: [
      field('officialBadgeNumber', 'N° Badge Officiel', 'string', { nullable: true, uppercase: true }),
      field('drivingLicenseNumber', 'N° Permis de conduire', 'string', { nullable: true, uppercase: true }),
      field('licenseCategory', 'Catégorie permis', 'string', { minLength: 1 }),
      field('transportSector', 'Secteur transport', 'string', { nullable: true }),
      field('licenseExpirationDate', 'Expiration permis (ISO)', 'date', { nullable: true }),
      field('status', 'Statut conducteur', 'enum', {
        enumValues: ['BROUILLON', 'EN_ATTENTE_VALIDATION', 'ACTIF', 'SUSPENDU', 'INACTIF'],
      }),
      field('isPaymentConfirmed', 'Paiement confirmé', 'boolean'),
      field('emergencyContactName', 'Contact urgence', 'string', { nullable: true }),
      field('emergencyContactPhone', 'Tél urgence', 'string', { nullable: true }),
      field('emergencyContactRelation', 'Lien contact urgence', 'string', { nullable: true }),
      field('unionId', 'ID Syndicat', 'string', { nullable: true }),
      field('isArchived', 'Archivé', 'boolean'),
      field('archiveReason', 'Motif archivage', 'string', { nullable: true }),
    ],
    formatSummary: (r) => ({
      title: r.person ? `${r.person.firstName} ${r.person.lastName}` : r.id,
      subtitle: `${r.person?.phoneNumber || ''}${r.person?.nin ? ` • NIN ${r.person.nin}` : ''}`,
      code: r.officialBadgeNumber || r.drivingLicenseNumber || r.id.slice(0, 8),
      status: r.isArchived ? 'ARCHIVED' : r.status,
    }),
  },

  owner: {
    moduleKey: 'owner',
    domain: 'REGISTRY_ENTITIES',
    labelFr: 'Propriétaires',
    tableName: 'owners',
    delegate: 'owner',
    searchFields: ['id', 'businessName', 'taxNumber', 'person.firstName', 'person.lastName', 'person.nin', 'person.phoneNumber'],
    include: { person: true, union: true, _count: { select: { vehicles: true } } },
    orderBy: { createdAt: 'desc' },
    supportsDetach: false,
    dependencyNotes: 'Gère ses Véhicules (et sous-dépendances) ainsi que le nettoyage du Person orphelin si non conducteur.',
    editableFields: [
      field('ownerType', 'Type propriétaire', 'enum', { enumValues: ['INDIVIDU', 'ENTREPRISE'] }),
      field('businessName', 'Raison sociale', 'string', { nullable: true }),
      field('taxNumber', 'NIF / Taxe', 'string', { nullable: true, uppercase: true }),
      field('unionId', 'ID Syndicat', 'string', { nullable: true }),
      field('isArchived', 'Archivé', 'boolean'),
      field('archiveReason', 'Motif archivage', 'string', { nullable: true }),
    ],
    formatSummary: (r) => ({
      title: r.businessName || (r.person ? `${r.person.firstName} ${r.person.lastName}` : r.id),
      subtitle: `${r.ownerType} • ${r._count?.vehicles ?? 0} véhicule(s)`,
      code: r.taxNumber || r.person?.nin || r.id.slice(0, 8),
      status: r.isArchived ? 'ARCHIVED' : 'ACTIVE',
    }),
  },

  vehicle: {
    moduleKey: 'vehicle',
    domain: 'REGISTRY_ENTITIES',
    labelFr: 'Véhicules',
    tableName: 'vehicles',
    delegate: 'vehicle',
    searchFields: ['id', 'plateNumber', 'chassisVin', 'registrationCardNumber', 'atrNumber', 'aotucLicenseNumber', 'make', 'model'],
    include: { owner: { include: { person: true } } },
    orderBy: { createdAt: 'desc' },
    supportsDetach: true,
    dependencyNotes:
      'Gère Licences de transport, Révocations, Visites techniques, Affectations conducteurs, Documents, ValidationRequest (VEHICLE), Reçus & Inspections.',
    editableFields: [
      field('plateNumber', 'Immatriculation', 'string', { minLength: 2, uppercase: true }),
      field('chassisVin', 'Numéro de châssis (VIN 17 car.)', 'vin', { uppercase: true }),
      field('registrationCardNumber', 'N° Carte Grise (facultatif)', 'string', { nullable: true, uppercase: true }),
      field('atrNumber', 'N° ATR', 'string', { nullable: true, uppercase: true }),
      field('aotucLicenseNumber', 'N° Licence AOTUC', 'string', { nullable: true, uppercase: true }),
      field('vehicleType', 'Catégorie véhicule', 'enum', {
        enumValues: ['TAXI_COLLECTIF', 'MAGBANA_MINIBUS', 'BUS_URBAIN', 'MOTOTAXI', 'CAMION', 'AUTRE'],
      }),
      field('make', 'Marque', 'string', { minLength: 1 }),
      field('model', 'Modèle', 'string', { minLength: 1 }),
      field('year', 'Année', 'int', { nullable: true }),
      field('seatingCapacity', 'Places assises', 'int', { nullable: true }),
      field('status', 'Statut véhicule', 'enum', {
        enumValues: ['BROUILLON', 'EN_ATTENTE_VALIDATION', 'ACTIF', 'EN_PANNE', 'SUSPENDU', 'RETIRE'],
      }),
      field('isPaymentConfirmed', 'Paiement confirmé', 'boolean'),
      field('superAdminConfirmed', 'Confirmé SuperAdmin', 'boolean'),
      field('ownerId', 'ID Propriétaire', 'string', { minLength: 1 }),
      field('isArchived', 'Archivé', 'boolean'),
      field('archiveReason', 'Motif archivage', 'string', { nullable: true }),
    ],
    formatSummary: (r) => ({
      title: `${r.plateNumber} — ${r.make} ${r.model}`,
      subtitle: `VIN: ${r.chassisVin}${r.owner?.person ? ` • Prop: ${r.owner.person.firstName} ${r.owner.person.lastName}` : ''}`,
      code: r.plateNumber,
      status: r.isArchived ? 'ARCHIVED' : r.status,
    }),
  },

  vehicleInspection: {
    moduleKey: 'vehicleInspection',
    domain: 'REGISTRY_ENTITIES',
    labelFr: 'Visites Techniques Véhicules',
    tableName: 'vehicle_inspections',
    delegate: 'vehicleInspection',
    searchFields: ['id', 'certificateNumber', 'inspectionCenter', 'vehicleId'],
    include: { vehicle: { select: { id: true, plateNumber: true, make: true, model: true } } },
    orderBy: { createdAt: 'desc' },
    supportsDetach: false,
    dependencyNotes: 'Aucun enfant dépendant.',
    editableFields: [
      field('certificateNumber', 'N° Certificat', 'string', { minLength: 2, uppercase: true }),
      field('inspectionCenter', 'Centre d inspection', 'string', { minLength: 2 }),
      field('inspectionDate', 'Date visite (ISO)', 'date'),
      field('expirationDate', 'Date expiration (ISO)', 'date'),
      field('isConform', 'Conforme', 'boolean'),
      field('remarks', 'Remarques', 'string', { nullable: true }),
    ],
    formatSummary: (r) => ({
      title: `${r.certificateNumber} — ${r.vehicle?.plateNumber || r.vehicleId}`,
      subtitle: r.inspectionCenter,
      code: r.certificateNumber,
      status: r.isConform ? 'CONFORME' : 'NON_CONFORME',
    }),
  },

  vehicleAssignment: {
    moduleKey: 'vehicleAssignment',
    domain: 'REGISTRY_ENTITIES',
    labelFr: 'Affectations Conducteur ↔ Véhicule',
    tableName: 'vehicle_assignments',
    delegate: 'vehicleAssignment',
    searchFields: ['id', 'vehicleId', 'driverId', 'transportLineId'],
    include: {
      vehicle: { select: { id: true, plateNumber: true } },
      driver: { include: { person: { select: { firstName: true, lastName: true } } } },
    },
    orderBy: { createdAt: 'desc' },
    supportsDetach: false,
    dependencyNotes: 'Aucun enfant dépendant.',
    editableFields: [
      field('startDate', 'Date début (ISO)', 'date'),
      field('endDate', 'Date fin (ISO)', 'date', { nullable: true }),
      field('isActive', 'Active', 'boolean'),
      field('transportLineId', 'ID Ligne transport', 'string', { nullable: true }),
    ],
    formatSummary: (r) => ({
      title: `${r.driver?.person ? `${r.driver.person.firstName} ${r.driver.person.lastName}` : r.driverId} → ${r.vehicle?.plateNumber || r.vehicleId}`,
      subtitle: `Début: ${new Date(r.startDate).toLocaleDateString('fr-FR')}`,
      code: r.vehicle?.plateNumber || r.id.slice(0, 8),
      status: r.isActive ? 'ACTIVE' : 'ENDED',
    }),
  },

  // ===========================================================================
  // 3. BADGES, LICENCES, RÉVOCATIONS & DOCUMENTS
  // ===========================================================================
  driverBadge: {
    moduleKey: 'driverBadge',
    domain: 'CREDENTIALS_DOCUMENTS',
    labelFr: 'Badges Conducteurs & QR Codes',
    tableName: 'driver_badges',
    delegate: 'driverBadge',
    searchFields: ['id', 'badgeNumber', 'driverId', 'paymentReference', 'keyId'],
    include: { driver: { include: { person: true } }, legacyMapping: true },
    orderBy: { issuedAt: 'desc' },
    supportsDetach: true,
    dependencyNotes: 'Gère BadgeLegacyMapping, CredentialRevocation et Driver.officialBadgeNumber.',
    editableFields: [
      field('badgeNumber', 'Numéro badge', 'string', { minLength: 3, uppercase: true }),
      field('status', 'Statut titre', 'enum', { enumValues: ['ACTIF', 'SUSPENDU', 'EXPIRE', 'PERDU', 'REMPLACE', 'REVOQUE'] }),
      field('expiresAt', 'Date expiration (ISO)', 'date'),
      field('suspensionReason', 'Motif suspension', 'string', { nullable: true }),
      field('isPaymentConfirmed', 'Paiement confirmé', 'boolean'),
      field('paymentReference', 'Référence paiement', 'string', { nullable: true }),
      field('printCount', 'Compteur impression', 'int'),
    ],
    formatSummary: (r) => ({
      title: r.badgeNumber,
      subtitle: r.driver?.person ? `${r.driver.person.firstName} ${r.driver.person.lastName}` : r.driverId,
      code: r.badgeNumber,
      status: r.status,
    }),
  },

  badgeLegacyMapping: {
    moduleKey: 'badgeLegacyMapping',
    domain: 'CREDENTIALS_DOCUMENTS',
    labelFr: 'Correspondances Badges Anciens (Legacy)',
    tableName: 'badge_legacy_mappings',
    delegate: 'badgeLegacyMapping',
    searchFields: ['id', 'legacyBadgeNumber', 'officialBadgeNumber', 'communeBadgeCode', 'badgeId', 'driverId'],
    orderBy: { createdAt: 'desc' },
    supportsDetach: false,
    dependencyNotes: 'Archive de correspondance QR/badge historique.',
    editableFields: [
      field('communeBadgeCode', 'Code commune badge', 'string', { minLength: 2, uppercase: true }),
      field('isProvisionalCommune', 'Commune provisoire', 'boolean'),
    ],
    formatSummary: (r) => ({
      title: `${r.legacyBadgeNumber} → ${r.officialBadgeNumber}`,
      subtitle: `Commune: ${r.communeBadgeCode}`,
      code: r.officialBadgeNumber,
      status: r.isProvisionalCommune ? 'PROVISIONAL' : 'MAPPED',
    }),
  },

  badgeSequence: {
    moduleKey: 'badgeSequence',
    domain: 'CREDENTIALS_DOCUMENTS',
    labelFr: 'Compteurs Numérotation Badges',
    tableName: 'badge_sequences',
    delegate: 'badgeSequence',
    searchFields: ['id', 'communeCode'],
    orderBy: [{ year: 'desc' }, { month: 'desc' }],
    supportsDetach: false,
    dependencyNotes: 'Séquence de génération des numéros officiels AOTUC.',
    editableFields: [field('lastSequence', 'Dernier numéro séquentiel', 'int')],
    formatSummary: (r) => ({
      title: `${r.communeCode} — ${r.year}/${String(r.month).padStart(2, '0')}`,
      subtitle: `Dernier index: ${r.lastSequence}`,
      code: r.communeCode,
      status: `#${r.lastSequence}`,
    }),
  },

  transportLicence: {
    moduleKey: 'transportLicence',
    domain: 'CREDENTIALS_DOCUMENTS',
    labelFr: 'Licences de Transport',
    tableName: 'transport_licences',
    delegate: 'transportLicence',
    searchFields: ['id', 'licenceNumber', 'transportLineCode', 'vehicleId'],
    include: { vehicle: { select: { id: true, plateNumber: true, make: true, model: true } } },
    orderBy: { issuedAt: 'desc' },
    supportsDetach: false,
    dependencyNotes: 'Gère CredentialRevocation (TRANSPORT_LICENCE).',
    editableFields: [
      field('licenceNumber', 'N° Licence', 'string', { minLength: 3, uppercase: true }),
      field('transportLineCode', 'Code ligne', 'string', { nullable: true, uppercase: true }),
      field('status', 'Statut titre', 'enum', { enumValues: ['ACTIF', 'SUSPENDU', 'EXPIRE', 'PERDU', 'REMPLACE', 'REVOQUE'] }),
      field('expiresAt', 'Date expiration (ISO)', 'date'),
      field('suspensionReason', 'Motif suspension', 'string', { nullable: true }),
      field('isPaymentConfirmed', 'Paiement confirmé', 'boolean'),
      field('printCount', 'Compteur impression', 'int'),
    ],
    formatSummary: (r) => ({
      title: r.licenceNumber,
      subtitle: r.vehicle ? `${r.vehicle.plateNumber} (${r.vehicle.make})` : r.vehicleId,
      code: r.licenceNumber,
      status: r.status,
    }),
  },

  credentialRevocation: {
    moduleKey: 'credentialRevocation',
    domain: 'CREDENTIALS_DOCUMENTS',
    labelFr: 'Révocations de Titres & QR',
    tableName: 'credential_revocations',
    delegate: 'credentialRevocation',
    searchFields: ['id', 'serialNumber', 'credentialId', 'reason'],
    orderBy: { revokedAt: 'desc' },
    supportsDetach: false,
    dependencyNotes: 'Registre de révocation de badges ou licences.',
    editableFields: [
      field('reason', 'Motif révocation', 'string', { minLength: 3 }),
      field('isPermanent', 'Révocation permanente', 'boolean'),
    ],
    formatSummary: (r) => ({
      title: `${r.credentialType} — ${r.serialNumber}`,
      subtitle: r.reason,
      code: r.serialNumber,
      status: r.isPermanent ? 'PERMANENT' : 'TEMPORARY',
    }),
  },

  document: {
    moduleKey: 'document',
    domain: 'CREDENTIALS_DOCUMENTS',
    labelFr: 'Documents, Photos & Pièces Jointes',
    tableName: 'documents',
    delegate: 'document',
    searchFields: ['id', 'originalName', 'fileName', 'personId', 'vehicleId', 'unionId', 'authorityId'],
    include: {
      person: { select: { id: true, firstName: true, lastName: true } },
      vehicle: { select: { id: true, plateNumber: true } },
    },
    orderBy: { createdAt: 'desc' },
    supportsDetach: false,
    dependencyNotes: 'Supprime également le fichier physique local associé si présent sur disque.',
    editableFields: [
      field('category', 'Catégorie', 'enum', {
        enumValues: [
          'PHOTO_PORTRAIT',
          'CNI_RECTO',
          'CNI_VERSO',
          'PERMIS_CONDUIRE',
          'PERMIS_CONDUIRE_RECTO',
          'PERMIS_CONDUIRE_VERSO',
          'CARTE_GRISE',
          'VISITE_TECHNIQUE',
          'PHOTO_VEHICULE_AVANT',
          'PHOTO_VEHICULE_ARRIERE',
          'PHOTO_VEHICULE_GAUCHE',
          'PHOTO_VEHICULE_DROITE',
          'ATTESTATION_SYNDICALE',
          'AUTRE',
        ],
      }),
      field('status', 'Statut document', 'enum', { enumValues: ['VALIDE', 'NON_VALIDE', 'PAS_DISPONIBLE'] }),
      field('statusNote', 'Note de statut', 'string', { nullable: true }),
      field('originalName', 'Nom original', 'string', { nullable: true }),
      field('personId', 'ID Personne', 'string', { nullable: true }),
      field('vehicleId', 'ID Véhicule', 'string', { nullable: true }),
      field('unionId', 'ID Syndicat', 'string', { nullable: true }),
      field('authorityId', 'ID Autorité', 'string', { nullable: true }),
    ],
    formatSummary: (r) => ({
      title: `${r.category} — ${r.originalName || r.fileName || 'Métadonnée sans fichier'}`,
      subtitle: r.person
        ? `${r.person.firstName} ${r.person.lastName}`
        : r.vehicle
          ? r.vehicle.plateNumber
          : r.unionId || r.authorityId || '-',
      code: r.category,
      status: r.status,
    }),
  },

  // ===========================================================================
  // 4. VALIDATIONS & ÉTAPES
  // ===========================================================================
  validationRequest: {
    moduleKey: 'validationRequest',
    domain: 'VALIDATIONS',
    labelFr: 'Demandes de Validation',
    tableName: 'validation_requests',
    delegate: 'validationRequest',
    searchFields: ['id', 'requestNumber', 'targetEntityId'],
    include: { commune: true, _count: { select: { steps: true } } },
    orderBy: { createdAt: 'desc' },
    supportsDetach: false,
    dependencyNotes: 'Gère les étapes ValidationStep[] associées.',
    editableFields: [
      field('currentLevel', 'Niveau courant', 'int'),
      field('currentStatus', 'Statut validation', 'enum', {
        enumValues: [
          'BROUILLON',
          'SOUMIS_NIVEAU2',
          'EN_ATTENTE_NIVEAU3',
          'RETOURNE_POUR_CORRECTION',
          'VALIDE',
          'REJETE',
        ],
      }),
      field('communeId', 'ID Commune', 'string', { nullable: true }),
    ],
    formatSummary: (r) => ({
      title: `${r.requestNumber} (${r.entityType})`,
      subtitle: `Cible: ${r.targetEntityId} • ${r._count?.steps ?? 0} étape(s)`,
      code: r.requestNumber,
      status: r.currentStatus,
    }),
  },

  validationStep: {
    moduleKey: 'validationStep',
    domain: 'VALIDATIONS',
    labelFr: 'Étapes / Historique de Validation',
    tableName: 'validation_steps',
    delegate: 'validationStep',
    searchFields: ['id', 'validationRequestId', 'reviewerId', 'comment'],
    include: { validationRequest: { select: { requestNumber: true } } },
    orderBy: { decidedAt: 'desc' },
    supportsDetach: false,
    dependencyNotes: 'Aucun enfant dépendant.',
    editableFields: [
      field('action', 'Action', 'enum', { enumValues: ['SUBMIT', 'FORWARD_TO_L3', 'RETURN_FOR_CORRECTION', 'APPROVE_FINAL', 'REJECT'] }),
      field('comment', 'Commentaire', 'string', { nullable: true }),
    ],
    formatSummary: (r) => ({
      title: `${r.validationRequest?.requestNumber || r.validationRequestId} (Niveau ${r.level})`,
      subtitle: `${r.action}: ${r.previousStatus} → ${r.newStatus}`,
      code: `L${r.level}`,
      status: r.action,
    }),
  },

  // ===========================================================================
  // 5. SYNDICATS, AUTORITÉS, COMMUNES & LIGNES
  // ===========================================================================
  transportUnion: {
    moduleKey: 'transportUnion',
    domain: 'GOVERNANCE_REFERENTIALS',
    labelFr: 'Syndicats & Unions de Transport',
    tableName: 'transport_unions',
    delegate: 'transportUnion',
    searchFields: ['id', 'code', 'name', 'registrationNumber', 'presidentName', 'contactPhone', 'contactEmail'],
    include: { commune: true, _count: { select: { members: true, owners: true, users: true, documents: true } } },
    orderBy: { createdAt: 'desc' },
    supportsDetach: true,
    dependencyNotes: 'Détache Conducteurs, Propriétaires, Utilisateurs et supprime/détache les Documents du syndicat.',
    editableFields: [
      field('code', 'Code syndicat', 'string', { minLength: 2, uppercase: true }),
      field('name', 'Nom syndicat', 'string', { minLength: 2 }),
      field('registrationNumber', 'N° Agrément', 'string', { nullable: true }),
      field('presidentName', 'Président', 'string', { nullable: true }),
      field('fonction', 'Fonction', 'string', { nullable: true }),
      field('contactPhone', 'Téléphone', 'string', { nullable: true }),
      field('contactEmail', 'Email', 'string', { nullable: true }),
      field('headquartersAddress', 'Adresse siège', 'string', { nullable: true }),
      field('cniNumber', 'CNI Président', 'string', { nullable: true }),
      field('status', 'Statut', 'enum', { enumValues: ['ACTIF', 'SUSPENDU', 'EN_ATTENTE_VALIDATION', 'REJETE'] }),
      field('communeId', 'ID Commune', 'string', { nullable: true }),
    ],
    formatSummary: (r) => ({
      title: `${r.code} — ${r.name}`,
      subtitle: `Membres: ${r._count?.members ?? 0} • Prop: ${r._count?.owners ?? 0}`,
      code: r.code,
      status: r.status,
    }),
  },

  authority: {
    moduleKey: 'authority',
    domain: 'GOVERNANCE_REFERENTIALS',
    labelFr: 'Autorités Administratives',
    tableName: 'authorities',
    delegate: 'authority',
    searchFields: ['id', 'fullName', 'fonction', 'institution', 'service', 'badgeNumber', 'cniNumber'],
    include: { commune: true, _count: { select: { documents: true } } },
    orderBy: { createdAt: 'desc' },
    supportsDetach: true,
    dependencyNotes: 'Détache ou supprime les Documents associés.',
    editableFields: [
      field('fullName', 'Nom complet', 'string', { minLength: 2 }),
      field('fonction', 'Fonction', 'string', { minLength: 2 }),
      field('institution', 'Institution', 'string', { minLength: 2 }),
      field('service', 'Service', 'string', { nullable: true }),
      field('phoneNumber', 'Téléphone', 'string', { nullable: true }),
      field('email', 'Email', 'string', { nullable: true }),
      field('cniNumber', 'N° CNI', 'string', { nullable: true }),
      field('badgeNumber', 'N° Badge', 'string', { nullable: true }),
      field('status', 'Statut', 'enum', { enumValues: ['ACTIF', 'EN_ATTENTE_VALIDATION', 'SUSPENDU', 'INACTIF'] }),
      field('notes', 'Notes', 'string', { nullable: true }),
      field('communeId', 'ID Commune', 'string', { nullable: true }),
    ],
    formatSummary: (r) => ({
      title: r.fullName,
      subtitle: `${r.fonction} • ${r.institution}`,
      code: r.badgeNumber || r.id.slice(0, 8),
      status: r.status,
    }),
  },

  commune: {
    moduleKey: 'commune',
    domain: 'GOVERNANCE_REFERENTIALS',
    labelFr: 'Communes de Conakry',
    tableName: 'communes',
    delegate: 'commune',
    searchFields: ['id', 'code', 'badgeCode', 'name', 'administrativeOrigin'],
    include: { _count: { select: { users: true, persons: true, unions: true, fieldAssignments: true, fieldInspections: true } } },
    orderBy: { name: 'asc' },
    supportsDetach: true,
    dependencyNotes:
      'Référentiel critique. Lié aux Utilisateurs, Personnes, Syndicats, Arrêts, Missions (Restrict) et Inspections (Restrict).',
    editableFields: [
      field('code', 'Code commune', 'string', { minLength: 2, uppercase: true }),
      field('badgeCode', 'Code badge 2 lettres', 'string', { nullable: true, uppercase: true }),
      field('name', 'Nom commune', 'string', { minLength: 2 }),
      field('description', 'Description', 'string', { nullable: true }),
      field('administrativeOrigin', 'Origine administrative', 'string', { nullable: true }),
    ],
    formatSummary: (r) => ({
      title: `${r.name} (${r.code})`,
      subtitle: `Badge: ${r.badgeCode || '-'} • Utilisateurs: ${r._count?.users ?? 0} • Personnes: ${r._count?.persons ?? 0}`,
      code: r.badgeCode || r.code,
      status: 'COMMUNE',
    }),
  },

  transportLine: {
    moduleKey: 'transportLine',
    domain: 'GOVERNANCE_REFERENTIALS',
    labelFr: 'Lignes de Transport',
    tableName: 'transport_lines',
    delegate: 'transportLine',
    searchFields: ['id', 'code', 'name', 'originName', 'destinationName'],
    include: { _count: { select: { stops: true, assignments: true } } },
    orderBy: { code: 'asc' },
    supportsDetach: true,
    dependencyNotes: 'Gère LineStop[] et détache VehicleAssignment.transportLineId.',
    editableFields: [
      field('code', 'Code ligne', 'string', { minLength: 1, uppercase: true }),
      field('name', 'Nom ligne', 'string', { minLength: 2 }),
      field('colorHex', 'Couleur Hex', 'string'),
      field('description', 'Description', 'string', { nullable: true }),
      field('originName', 'Origine', 'string', { minLength: 1 }),
      field('destinationName', 'Destination', 'string', { minLength: 1 }),
      field('distanceKm', 'Distance (km)', 'float', { nullable: true }),
      field('estimatedMinutes', 'Durée estimée (min)', 'int', { nullable: true }),
      field('isActive', 'Active', 'boolean'),
    ],
    formatSummary: (r) => ({
      title: `${r.code} — ${r.name}`,
      subtitle: `${r.originName} ↔ ${r.destinationName}`,
      code: r.code,
      status: r.isActive ? 'ACTIVE' : 'INACTIVE',
    }),
  },

  transportStop: {
    moduleKey: 'transportStop',
    domain: 'GOVERNANCE_REFERENTIALS',
    labelFr: 'Arrêts de Transport',
    tableName: 'transport_stops',
    delegate: 'transportStop',
    searchFields: ['id', 'code', 'name'],
    include: { commune: true, _count: { select: { lines: true } } },
    orderBy: { name: 'asc' },
    supportsDetach: false,
    dependencyNotes: 'Gère LineStop[] associés.',
    editableFields: [
      field('code', 'Code arrêt', 'string', { minLength: 1, uppercase: true }),
      field('name', 'Nom arrêt', 'string', { minLength: 1 }),
      field('communeId', 'ID Commune', 'string', { nullable: true }),
      field('latitude', 'Latitude', 'float'),
      field('longitude', 'Longitude', 'float'),
      field('isSheltered', 'Abrité', 'boolean'),
    ],
    formatSummary: (r) => ({
      title: `${r.code} — ${r.name}`,
      subtitle: r.commune?.name || `${r.latitude}, ${r.longitude}`,
      code: r.code,
      status: r.isSheltered ? 'SHELTERED' : 'OPEN',
    }),
  },

  lineStop: {
    moduleKey: 'lineStop',
    domain: 'GOVERNANCE_REFERENTIALS',
    labelFr: 'Liaisons Ligne ↔ Arrêt',
    tableName: 'line_stops',
    delegate: 'lineStop',
    searchFields: ['id', 'lineId', 'stopId'],
    include: { line: { select: { code: true, name: true } }, stop: { select: { code: true, name: true } } },
    orderBy: { stopOrder: 'asc' },
    supportsDetach: false,
    dependencyNotes: 'Table de liaison ligne/arrêt.',
    editableFields: [
      field('stopOrder', 'Ordre arrêt', 'int'),
      field('direction', 'Sens', 'enum', { enumValues: ['ALLER', 'RETOUR', 'CIRCULAIRE'] }),
      field('distanceFromStartKm', 'Distance départ (km)', 'float', { nullable: true }),
    ],
    formatSummary: (r) => ({
      title: `${r.line?.code || r.lineId} → ${r.stop?.name || r.stopId}`,
      subtitle: `${r.direction} • Ordre #${r.stopOrder}`,
      code: `#${r.stopOrder}`,
      status: r.direction,
    }),
  },

  // ===========================================================================
  // 6. MISSIONS TERRAIN, INSPECTIONS & RAPPORTS
  // ===========================================================================
  fieldTeam: {
    moduleKey: 'fieldTeam',
    domain: 'FIELD_OPERATIONS',
    labelFr: 'Équipes Terrain',
    tableName: 'field_teams',
    delegate: 'fieldTeam',
    searchFields: ['id', 'code', 'name'],
    include: { commune: true, leader: { select: { firstName: true, lastName: true } }, _count: { select: { assignments: true, members: true } } },
    orderBy: { createdAt: 'desc' },
    supportsDetach: true,
    dependencyNotes: 'Détache User.assignedTeamId et FieldAssignment.teamId.',
    editableFields: [
      field('code', 'Code équipe', 'string', { minLength: 2, uppercase: true }),
      field('name', 'Nom équipe', 'string', { minLength: 2 }),
      field('communeId', 'ID Commune', 'string', { nullable: true }),
      field('leaderId', 'ID Chef d équipe', 'string', { nullable: true }),
      field('isActive', 'Active', 'boolean'),
    ],
    formatSummary: (r) => ({
      title: `${r.code} — ${r.name}`,
      subtitle: `${r._count?.members ?? 0} membre(s) • ${r._count?.assignments ?? 0} mission(s)`,
      code: r.code,
      status: r.isActive ? 'ACTIVE' : 'INACTIVE',
    }),
  },

  fieldAssignment: {
    moduleKey: 'fieldAssignment',
    domain: 'FIELD_OPERATIONS',
    labelFr: 'Missions & Affectations Terrain',
    tableName: 'field_assignments',
    delegate: 'fieldAssignment',
    searchFields: ['id', 'reference', 'title', 'locationName'],
    include: { commune: true, _count: { select: { inspections: true, assignedAgents: true, receipts: true } } },
    orderBy: { createdAt: 'desc' },
    supportsDetach: true,
    dependencyNotes: 'Gère Agents affectés, Inspections terrain, Pièces inspections, Rapports mission, Versions et Reçus.',
    editableFields: [
      field('reference', 'Référence mission', 'string', { minLength: 2, uppercase: true }),
      field('title', 'Titre', 'string', { minLength: 2 }),
      field('communeId', 'ID Commune', 'string', { minLength: 1 }),
      field('locationName', 'Zone / Lieu', 'string', { minLength: 1 }),
      field('status', 'Statut mission', 'enum', {
        enumValues: [
          'DRAFT',
          'PLANNED',
          'ASSIGNED',
          'IN_PROGRESS',
          'AWAITING_REPORT',
          'SUBMITTED',
          'CHANGES_REQUESTED',
          'APPROVED',
          'REJECTED',
          'COMPLETED',
          'CANCELLED',
        ],
      }),
      field('targetPeople', 'Objectif personnes', 'int'),
      field('targetVehicles', 'Objectif véhicules', 'int'),
      field('instructions', 'Instructions', 'string', { nullable: true }),
      field('supervisorNotes', 'Notes superviseur', 'string', { nullable: true }),
      field('objectives', 'Objectifs', 'string', { nullable: true }),
      field('cancellationReason', 'Motif annulation', 'string', { nullable: true }),
    ],
    formatSummary: (r) => ({
      title: `${r.reference} — ${r.title}`,
      subtitle: `${r.commune?.name || r.communeId} • ${r.locationName}`,
      code: r.reference,
      status: r.status,
    }),
  },

  fieldAssignmentAgent: {
    moduleKey: 'fieldAssignmentAgent',
    domain: 'FIELD_OPERATIONS',
    labelFr: 'Agents de Mission Terrain',
    tableName: 'field_assignment_agents',
    delegate: 'fieldAssignmentAgent',
    searchFields: ['id', 'assignmentId', 'agentUserId', 'roleInMission'],
    include: {
      assignment: { select: { reference: true, title: true } },
      agentUser: { select: { firstName: true, lastName: true } },
    },
    orderBy: { assignedAt: 'desc' },
    supportsDetach: false,
    dependencyNotes: 'Lien mission ↔ agent terrain.',
    editableFields: [field('roleInMission', 'Rôle dans la mission', 'string', { minLength: 1 })],
    formatSummary: (r) => ({
      title: r.agentUser ? `${r.agentUser.firstName} ${r.agentUser.lastName}` : r.agentUserId,
      subtitle: r.assignment ? `${r.assignment.reference} — ${r.roleInMission}` : r.assignmentId,
      code: r.roleInMission,
      status: 'ASSIGNED',
    }),
  },

  fieldReceipt: {
    moduleKey: 'fieldReceipt',
    domain: 'FIELD_OPERATIONS',
    labelFr: 'Récépissés Terrain',
    tableName: 'field_receipts',
    delegate: 'fieldReceipt',
    searchFields: ['id', 'receiptNumber', 'notes', 'agentUserId'],
    orderBy: { createdAt: 'desc' },
    supportsDetach: false,
    dependencyNotes: 'Aucun enfant dépendant.',
    editableFields: [
      field('notes', 'Notes', 'string', { nullable: true }),
      field('communeId', 'ID Commune', 'string', { nullable: true }),
    ],
    formatSummary: (r) => ({
      title: r.receiptNumber,
      subtitle: r.notes || 'Récépissé terrain',
      code: r.receiptNumber,
      status: 'ISSUED',
    }),
  },

  fieldInspection: {
    moduleKey: 'fieldInspection',
    domain: 'FIELD_OPERATIONS',
    labelFr: 'Contrôles & Inspections Terrain',
    tableName: 'field_inspections',
    delegate: 'fieldInspection',
    searchFields: ['id', 'reference', 'driverName', 'driverPhone', 'licenseNumber', 'plateNumber', 'locationName'],
    include: { commune: true, _count: { select: { documents: true } } },
    orderBy: { createdAt: 'desc' },
    supportsDetach: false,
    dependencyNotes: 'Gère InspectionDocument[] associés.',
    editableFields: [
      field('reference', 'Référence inspection', 'string', { minLength: 2, uppercase: true }),
      field('driverName', 'Nom conducteur', 'string', { nullable: true }),
      field('driverPhone', 'Tél conducteur', 'string', { nullable: true }),
      field('licenseNumber', 'N° Permis', 'string', { nullable: true }),
      field('plateNumber', 'Immatriculation', 'string', { nullable: true, uppercase: true }),
      field('outcome', 'Verdict', 'enum', { enumValues: ['NOT_ASSESSED', 'CONFORME', 'NON_CONFORME', 'AVERTISSEMENT', 'INFRACTION'] }),
      field('observations', 'Observations', 'string', { nullable: true }),
      field('locationName', 'Lieu', 'string', { nullable: true }),
    ],
    formatSummary: (r) => ({
      title: `${r.reference} — ${r.plateNumber || r.driverName || r.targetType}`,
      subtitle: `${r.commune?.name || r.communeId} • ${r.locationName || '-'}`,
      code: r.reference,
      status: r.outcome,
    }),
  },

  inspectionDocument: {
    moduleKey: 'inspectionDocument',
    domain: 'FIELD_OPERATIONS',
    labelFr: 'Pièces Jointes d Inspection / Rapport',
    tableName: 'inspection_documents',
    delegate: 'inspectionDocument',
    searchFields: ['id', 'originalName', 'category', 'inspectionId', 'missionReportId'],
    orderBy: { createdAt: 'desc' },
    supportsDetach: false,
    dependencyNotes: 'Supprime le fichier physique associé si présent.',
    editableFields: [
      field('category', 'Catégorie', 'string', { minLength: 1 }),
      field('originalName', 'Nom original', 'string', { nullable: true }),
    ],
    formatSummary: (r) => ({
      title: r.originalName || r.id,
      subtitle: `${r.category} • ${r.mimeType}`,
      code: r.category,
      status: 'ATTACHED',
    }),
  },

  missionReport: {
    moduleKey: 'missionReport',
    domain: 'FIELD_OPERATIONS',
    labelFr: 'Rapports de Mission',
    tableName: 'mission_reports',
    delegate: 'missionReport',
    searchFields: ['id', 'reference', 'summary', 'assignmentId'],
    include: { _count: { select: { versions: true, documents: true } } },
    orderBy: { createdAt: 'desc' },
    supportsDetach: false,
    dependencyNotes: 'Gère MissionReportVersion[] et InspectionDocument[].',
    editableFields: [
      field('reference', 'Référence rapport', 'string', { minLength: 2, uppercase: true }),
      field('status', 'Statut rapport', 'enum', { enumValues: ['DRAFT', 'SUBMITTED', 'CHANGES_REQUESTED', 'APPROVED', 'REJECTED'] }),
      field('summary', 'Résumé', 'string', { minLength: 2 }),
      field('observations', 'Observations', 'string', { nullable: true }),
      field('recommendations', 'Recommandations', 'string', { nullable: true }),
      field('conclusions', 'Conclusions', 'string', { nullable: true }),
      field('supervisorNotes', 'Notes superviseur', 'string', { nullable: true }),
    ],
    formatSummary: (r) => ({
      title: r.reference,
      subtitle: r.summary?.slice(0, 80) || '-',
      code: r.reference,
      status: r.status,
    }),
  },

  missionReportVersion: {
    moduleKey: 'missionReportVersion',
    domain: 'FIELD_OPERATIONS',
    labelFr: 'Versions de Rapports de Mission',
    tableName: 'mission_report_versions',
    delegate: 'missionReportVersion',
    searchFields: ['id', 'reportId', 'summary'],
    include: { report: { select: { reference: true } } },
    orderBy: { submittedAt: 'desc' },
    supportsDetach: false,
    dependencyNotes: 'Aucun enfant dépendant.',
    editableFields: [
      field('summary', 'Résumé', 'string', { minLength: 2 }),
      field('observations', 'Observations', 'string', { nullable: true }),
      field('recommendations', 'Recommandations', 'string', { nullable: true }),
      field('conclusions', 'Conclusions', 'string', { nullable: true }),
      field('supervisorComments', 'Commentaires superviseur', 'string', { nullable: true }),
    ],
    formatSummary: (r) => ({
      title: `${r.report?.reference || r.reportId} v${r.versionNumber}`,
      subtitle: r.summary?.slice(0, 80) || '-',
      code: `v${r.versionNumber}`,
      status: r.decision || 'SUBMITTED',
    }),
  },

  // ===========================================================================
  // 7. BILLETTERIE, LOTS, VENTES & COMPTABILITÉ
  // ===========================================================================
  ticketTariff: {
    moduleKey: 'ticketTariff',
    domain: 'TICKETING_FINANCE',
    labelFr: 'Tarifs de Billetterie',
    tableName: 'ticket_tariffs',
    delegate: 'ticketTariff',
    searchFields: ['id', 'code', 'name', 'vehicleCategory'],
    include: { _count: { select: { batches: true, sales: true } } },
    orderBy: { code: 'asc' },
    supportsDetach: false,
    dependencyNotes: 'Lié à TicketBatch[] et TicketSale[].',
    editableFields: [
      field('code', 'Code tarif', 'string', { minLength: 2, uppercase: true }),
      field('name', 'Libellé tarif', 'string', { minLength: 2 }),
      field('priceGnf', 'Prix (GNF)', 'int'),
      field('vehicleCategory', 'Catégorie véhicule', 'string', { nullable: true }),
      field('isActive', 'Actif', 'boolean'),
    ],
    formatSummary: (r) => ({
      title: `${r.code} — ${r.name}`,
      subtitle: `${r.priceGnf} GNF • ${r._count?.batches ?? 0} lot(s)`,
      code: r.code,
      status: r.isActive ? 'ACTIVE' : 'INACTIVE',
    }),
  },

  ticketBatch: {
    moduleKey: 'ticketBatch',
    domain: 'TICKETING_FINANCE',
    labelFr: 'Lots / Carnets de Tickets',
    tableName: 'ticket_batches',
    delegate: 'ticketBatch',
    searchFields: ['id', 'batchNumber', 'tariffId', 'allocatedToUserId'],
    include: { tariff: true, _count: { select: { sales: true } } },
    orderBy: { createdAt: 'desc' },
    supportsDetach: true,
    dependencyNotes: 'Lié à TicketSale[].',
    editableFields: [
      field('batchNumber', 'N° Lot', 'string', { minLength: 2, uppercase: true }),
      field('remainingCount', 'Tickets restants', 'int'),
      field('status', 'Statut lot', 'enum', { enumValues: ['EN_STOCK_CENTRAL', 'ALLOUE_DISTRIBUTEUR', 'EPUISE', 'ANNULE'] }),
      field('allocatedToUserId', 'ID Distributeur', 'string', { nullable: true }),
    ],
    formatSummary: (r) => ({
      title: r.batchNumber,
      subtitle: `${r.tariff?.name || r.tariffId} • ${r.remainingCount}/${r.totalCount} restant(s)`,
      code: r.batchNumber,
      status: r.status,
    }),
  },

  ticketSale: {
    moduleKey: 'ticketSale',
    domain: 'TICKETING_FINANCE',
    labelFr: 'Ventes de Tickets',
    tableName: 'ticket_sales',
    delegate: 'ticketSale',
    searchFields: ['id', 'receiptNumber', 'paymentRef', 'buyerName', 'buyerPhone'],
    include: { tariff: true, batch: true },
    orderBy: { saleTimestamp: 'desc' },
    supportsDetach: false,
    dependencyNotes: 'Aucun enfant direct.',
    editableFields: [
      field('buyerName', 'Nom acheteur', 'string', { nullable: true }),
      field('buyerPhone', 'Téléphone acheteur', 'string', { nullable: true }),
      field('paymentMethod', 'Méthode paiement', 'enum', { enumValues: ['ESPECES', 'ORANGE_MONEY', 'MTN_MOMO', 'VIREMENT_BANCAIRE'] }),
      field('paymentRef', 'Réf paiement', 'string', { nullable: true }),
      field('quantitySold', 'Quantité vendue', 'int'),
      field('unitPriceGnf', 'Prix unitaire GNF', 'int'),
      field('totalAmountGnf', 'Montant total GNF', 'bigint'),
    ],
    formatSummary: (r) => ({
      title: `${r.receiptNumber} — ${String(r.totalAmountGnf)} GNF`,
      subtitle: `${r.quantitySold} ticket(s) • ${r.paymentMethod}`,
      code: r.receiptNumber,
      status: r.paymentMethod,
    }),
  },

  financialAccount: {
    moduleKey: 'financialAccount',
    domain: 'TICKETING_FINANCE',
    labelFr: 'Comptes Financiers',
    tableName: 'financial_accounts',
    delegate: 'financialAccount',
    searchFields: ['id', 'accountCode', 'name'],
    include: { _count: { select: { debitEntries: true, creditEntries: true } } },
    orderBy: { accountCode: 'asc' },
    supportsDetach: false,
    dependencyNotes: 'Lié à FinancialLedgerEntry (débit/crédit).',
    editableFields: [
      field('accountCode', 'Code compte', 'string', { minLength: 2, uppercase: true }),
      field('name', 'Nom compte', 'string', { minLength: 2 }),
      field('type', 'Type compte', 'enum', { enumValues: ['ACTIF', 'PASSIF', 'PRODUIT', 'CHARGE'] }),
      field('balanceGnf', 'Solde (GNF)', 'bigint'),
      field('isActive', 'Actif', 'boolean'),
    ],
    formatSummary: (r) => ({
      title: `${r.accountCode} — ${r.name}`,
      subtitle: `Solde: ${String(r.balanceGnf)} ${r.currency}`,
      code: r.accountCode,
      status: r.type,
    }),
  },

  financialLedgerEntry: {
    moduleKey: 'financialLedgerEntry',
    domain: 'TICKETING_FINANCE',
    labelFr: 'Écritures Comptables (Grand Livre)',
    tableName: 'financial_ledger_entries',
    delegate: 'financialLedgerEntry',
    searchFields: ['id', 'entryNumber', 'referenceCode', 'description'],
    include: { debitAccount: { select: { accountCode: true } }, creditAccount: { select: { accountCode: true } } },
    orderBy: { createdAt: 'desc' },
    supportsDetach: false,
    dependencyNotes: 'Écriture comptable. Toute édition/suppression génère une trace de sécurité IT immuable.',
    editableFields: [
      field('referenceCode', 'Référence', 'string', { minLength: 1 }),
      field('description', 'Description', 'string', { minLength: 2 }),
      field('amountGnf', 'Montant (GNF)', 'bigint'),
      field('transactionType', 'Type écriture', 'enum', {
        enumValues: [
          'ALLOCATION_DISTRIBUTEUR',
          'VENTE_TICKETS_DIRECTE',
          'ENCAISSEMENT_MOBILE_MONEY',
          'VERSEMENT_BANQUE_BCRG',
          'REGULARISATION_COMPTABLE',
        ],
      }),
    ],
    formatSummary: (r) => ({
      title: `${r.entryNumber} — ${String(r.amountGnf)} GNF`,
      subtitle: `${r.debitAccount?.accountCode || ''} → ${r.creditAccount?.accountCode || ''} • ${r.description}`,
      code: r.entryNumber,
      status: r.transactionType,
    }),
  },

  // ===========================================================================
  // 8. JOURNAUX D'AUDIT APPLICATIFS & MAINTENANCE SYSTÈME
  // ===========================================================================
  auditLog: {
    moduleKey: 'auditLog',
    domain: 'AUDIT_SYSTEM',
    labelFr: 'Journaux d Audit Applicatifs',
    tableName: 'audit_logs',
    delegate: 'auditLog',
    searchFields: ['id', 'action', 'targetModule', 'targetEntityType', 'targetRecordId', 'reason', 'communeName', 'actorRole'],
    include: { actor: { select: { id: true, firstName: true, lastName: true, email: true } } },
    orderBy: { timestamp: 'desc' },
    supportsDetach: false,
    dependencyNotes:
      'Chaque suppression ou modification d un journal d audit applicatif est obligatoirement enregistrée dans la trace de sécurité IT immuable (it_security_traces).',
    editableFields: [
      field('reason', 'Motif', 'string', { nullable: true }),
      field('outcome', 'Résultat', 'string', { minLength: 2 }),
      field('communeName', 'Commune', 'string', { nullable: true }),
    ],
    formatSummary: (r) => ({
      title: `${r.action} — ${r.targetModule}`,
      subtitle: `${r.actor ? `${r.actor.firstName} ${r.actor.lastName}` : 'Système'} • ${r.reason || r.targetRecordId || '-'}`,
      code: r.outcome,
      status: r.targetEntityType || r.targetModule,
    }),
  },

  systemMaintenanceState: {
    moduleKey: 'systemMaintenanceState',
    domain: 'AUDIT_SYSTEM',
    labelFr: 'États de Maintenance Système',
    tableName: 'system_maintenance_states',
    delegate: 'systemMaintenanceState',
    searchFields: ['id', 'reason', 'message', 'activatedByName', 'deactivatedByName'],
    orderBy: { updatedAt: 'desc' },
    supportsDetach: false,
    dependencyNotes: 'Historique et état courant du mode Maintenance global.',
    editableFields: [
      field('isEnabled', 'Activé', 'boolean'),
      field('message', 'Message affiché', 'string', { nullable: true }),
      field('reason', 'Motif', 'string', { nullable: true }),
      field('expiresAt', 'Expiration (ISO)', 'date', { nullable: true }),
    ],
    formatSummary: (r) => ({
      title: r.id === 'global' ? 'État Global Actuel' : `Historique Maintenance (${r.id.slice(0, 8)})`,
      subtitle: r.reason || r.message?.slice(0, 70) || '-',
      code: r.id,
      status: r.isEnabled ? 'ENABLED' : 'DISABLED',
    }),
  },

  // ===========================================================================
  // 9. MESSAGERIE INTERNE AOTUC
  // ===========================================================================
  conversation: {
    moduleKey: 'conversation',
    domain: 'MESSAGING',
    labelFr: 'Conversations Messagerie',
    tableName: 'conversations',
    delegate: 'conversation',
    searchFields: ['id', 'subject', 'lastMessagePreview', 'operatorUserId', 'responsibleUserId'],
    include: {
      operatorUser: { select: { id: true, firstName: true, lastName: true, email: true } },
      responsibleUser: { select: { id: true, firstName: true, lastName: true, email: true } },
      commune: true,
      _count: { select: { messages: true, attachments: true } },
    },
    orderBy: { lastMessageAt: 'desc' },
    supportsDetach: false,
    dependencyNotes: 'Gère ChatMessage[] et ChatAttachment[] associés.',
    editableFields: [
      field('subject', 'Sujet', 'string', { nullable: true }),
      field('status', 'Statut conversation', 'enum', { enumValues: ['OPEN', 'RESOLVED', 'CLOSED'] }),
      field('responsibleUserId', 'ID Responsable AOTUC', 'string', { minLength: 1 }),
      field('communeId', 'ID Commune', 'string', { nullable: true }),
    ],
    formatSummary: (r) => ({
      title: r.subject || 'Conversation AOTUC',
      subtitle: `${r.operatorUser ? `${r.operatorUser.firstName} ${r.operatorUser.lastName}` : r.operatorUserId} ↔ ${r.responsibleUser ? `${r.responsibleUser.firstName} ${r.responsibleUser.lastName}` : r.responsibleUserId}`,
      code: r.status,
      status: `${r._count?.messages ?? 0} msg(s)`,
    }),
  },

  chatMessage: {
    moduleKey: 'chatMessage',
    domain: 'MESSAGING',
    labelFr: 'Messages Chat',
    tableName: 'chat_messages',
    delegate: 'chatMessage',
    searchFields: ['id', 'conversationId', 'senderName', 'senderRole', 'body'],
    include: {
      conversation: { select: { id: true, subject: true } },
      _count: { select: { attachments: true } },
    },
    orderBy: { createdAt: 'desc' },
    supportsDetach: false,
    dependencyNotes: 'Gère ChatAttachment[] du message.',
    editableFields: [field('body', 'Contenu message', 'string', { nullable: true })],
    formatSummary: (r) => ({
      title: `${r.senderName} (${r.senderRole})`,
      subtitle: r.body?.slice(0, 80) || '[Pièce jointe]',
      code: r.senderRole,
      status: `${r._count?.attachments ?? 0} PJ`,
    }),
  },

  chatAttachment: {
    moduleKey: 'chatAttachment',
    domain: 'MESSAGING',
    labelFr: 'Pièces Jointes Messagerie',
    tableName: 'chat_attachments',
    delegate: 'chatAttachment',
    searchFields: ['id', 'originalName', 'mimeType', 'conversationId', 'messageId'],
    orderBy: { createdAt: 'desc' },
    supportsDetach: false,
    dependencyNotes: 'Supprime également le fichier cache local s il existe.',
    editableFields: [field('originalName', 'Nom original', 'string', { minLength: 1 })],
    formatSummary: (r) => ({
      title: r.originalName,
      subtitle: `${r.mimeType} • ${r.fileSizeBytes} o`,
      code: r.mimeType,
      status: 'ATTACHED',
    }),
  },

  offlineSyncMutation: {
    moduleKey: 'offlineSyncMutation',
    domain: 'AUDIT_SYSTEM',
    labelFr: 'Mutations Synchronisation Hors-Ligne',
    tableName: 'offline_sync_mutations',
    delegate: 'offlineSyncMutation',
    searchFields: ['id', 'clientMutationId', 'agentUserId', 'entityType', 'serverRecordId', 'deviceId'],
    orderBy: { updatedAt: 'desc' },
    supportsDetach: false,
    dependencyNotes: 'Journal d idempotence atomique pour éviter les doublons de synchronisation mobile.',
    editableFields: [
      field('status', 'Statut', 'string', { minLength: 2 }),
      field('documentsSynced', 'Documents synchronisés', 'boolean'),
    ],
    formatSummary: (r) => ({
      title: `${r.entityType} — ${r.clientMutationId.slice(0, 8)}`,
      subtitle: `Agent ${r.agentUserId} • Serveur ${r.serverRecordId || '-'}`,
      code: r.status,
      status: r.documentsSynced ? 'DOCS_OK' : 'DOCS_PENDING',
    }),
  },
};

export function assertMutableModule(moduleKey) {
  const raw = String(moduleKey || '').trim();
  const normalized = raw.toLowerCase();
  if (!raw || PROTECTED_TECHNICAL_TARGETS.has(normalized) || PROTECTED_TECHNICAL_TARGETS.has(raw)) {
    return { allowed: false, code: 'PROTECTED_SECURITY_OR_INFRA_TARGET' };
  }
  const spec = IT_GLOBAL_MODULES[raw];
  if (!spec) {
    return { allowed: false, code: 'UNKNOWN_MODULE' };
  }
  return { allowed: true, spec };
}
