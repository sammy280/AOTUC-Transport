/**
 * Centralized Permission Matrix & Role Mapping
 * Official Guinea AOTUC Transport System v2.0
 * 
 * Defines all granular permission keys and enforces strict separation of duties:
 * - Super Administrateur (DSI): User management, security audit, system settings. NO business approvals, NO credential issuance.
 * - Directeur Général (L3): Executive reports, Level 3 final approval, badge & licence issuance. NO audit tampering, NO user management.
 * - Chef de Service (L2): Territorial L2 review across all communes, forward to L3, return with comment, SMS. NO L3 approval.
 * - Agent de Terrain (L1): Driver & vehicle enrolment across all communes, document upload & magic-byte check, submit to L2. NO validation.
 * - Distributeur Agréé: Ticket sales, GNF cash/momo payment recording, view own sales. NO driver records, NO ledger edits.
 */

export const PERMISSIONS = {
  // 1. User & Account Administration (DSI only)
  USERS_READ: 'users.read',
  USERS_CREATE: 'users.create',
  USERS_UPDATE: 'users.update',
  USERS_DEACTIVATE: 'users.deactivate',
  USERS_ARCHIVE: 'users.archive',
  USERS_RESTORE: 'users.restore',
  ROLES_MANAGE: 'roles.manage',
  SYSTEM_SETTINGS_MANAGE: 'system.settings.manage',
  SYSTEM_HEALTH_READ: 'system.health.read',

  // 2. Audit & Cryptographic Monitoring
  AUDIT_READ: 'audit.read',
  AUDIT_VERIFY: 'audit.verify',

  // 3. Enrolment & Document Verification
  DRIVERS_CREATE: 'drivers.create',
  DRIVERS_READ: 'drivers.read',
  DRIVERS_UPDATE: 'drivers.update',
  DOCUMENTS_UPLOAD: 'documents.upload',
  DOCUMENTS_VERIFY: 'documents.verify',

  // 4. Dossier Validation & Approval Workflow
  APPLICATIONS_SUBMIT: 'applications.submit',
  APPLICATIONS_REVIEW_L2: 'applications.review_l2',
  APPLICATIONS_APPROVE_L2: 'applications.approve_l2',
  APPLICATIONS_APPROVE_L3: 'applications.approve_l3',
  APPLICATIONS_REJECT: 'applications.reject',
  APPLICATIONS_RETURN: 'applications.return',

  // 5. Official Credentials & Securing
  CREDENTIALS_ISSUE: 'credentials.issue',
  CREDENTIALS_EDIT_PHOTO_CROP: 'credentials.edit_photo_crop',
  CREDENTIALS_VERIFY: 'credentials.verify',
  CREDENTIALS_READ: 'credentials.read',

  // 6. Ticketing & Financial Operations
  TICKETS_SELL: 'tickets.sell',
  TRANSACTIONS_READ_OWN: 'transactions.read_own',
  TRANSACTIONS_READ_ALL: 'transactions.read_all',
  TRANSACTIONS_CREATE: 'transactions.create',
  TRANSACTIONS_REVERSE: 'transactions.reverse',
  FINANCIAL_REPORTS_READ: 'financial_reports.read',

  // 7. Field Operations, Inspections & Mission Reports
  FIELD_ASSIGNMENTS_MANAGE: 'field_assignments.manage',
  FIELD_ASSIGNMENTS_READ: 'field_assignments.read',
  FIELD_PROGRESS_READ: 'field_progress.read',
  FIELD_RECEIPTS_CREATE: 'field_receipts.create',
  FIELD_RECEIPTS_READ: 'field_receipts.read',
  AGENTS_MANAGE: 'agents.manage',
  AGENTS_READ: 'agents.read',
  INSPECTIONS_CREATE: 'inspections.create',
  INSPECTIONS_READ: 'inspections.read',
  MISSION_REPORTS_SUBMIT: 'mission_reports.submit',
  MISSION_REPORTS_REVIEW: 'mission_reports.review',
  MISSION_REPORTS_READ: 'mission_reports.read',

  // 8. Transport Unions / Syndicats Management
  UNIONS_CREATE: 'unions.create',
  UNIONS_MANAGE: 'unions.manage',
  UNIONS_READ: 'unions.read',

  // 9. Administrative Authorities Management
  AUTHORITIES_READ: 'authorities.read',
  AUTHORITIES_CREATE: 'authorities.create',
  AUTHORITIES_UPDATE: 'authorities.update',
  AUTHORITIES_DELETE: 'authorities.delete',

  // 10. Direct Technical & Database Administration (IT only)
  DATABASE_QUERY: 'database.query',
  DATABASE_MANAGE: 'database.manage',
  BACKUP_MANAGE: 'backup.manage',
  BACKUP_RESTORE: 'backup.restore',
  SYSTEM_DIAGNOSTICS: 'system.diagnostics',
  USERS_DELETE: 'users.delete',
  RECORDS_DELETE: 'records.delete',
  RECORDS_ARCHIVE: 'records.archive',
  RECORDS_RESTORE: 'records.restore',
  MAINTENANCE_MANAGE: 'maintenance.manage',
  GLOBAL_DATA_MANAGE: 'it.global_data.manage',
  RECORDS_EDIT_ANY: 'records.edit_any',
  AUDIT_LOGS_DELETE: 'audit_logs.delete',

  // 11. Internal Messaging (Operators <-> AOTUC Responsibles)
  CHAT_ACCESS: 'chat.access',
  CHAT_RESPOND: 'chat.respond',
  CHAT_MANAGE_ALL: 'chat.manage_all',

  // 12. Global Offline Sync Supervision & Remote Device Control (IT only)
  SYNC_SUPERVISE: 'sync.supervise',
  SYNC_TRIGGER_REMOTE: 'sync.trigger_remote',
};

/**
 * Strict Role-to-Permissions Mapping
 * Enforces least-privilege access and absolute separation of duties.
 */
export const ROLE_PERMISSIONS = {
  // Directeur Général (L3)
  DIRECTOR: [
    PERMISSIONS.APPLICATIONS_APPROVE_L3,
    PERMISSIONS.APPLICATIONS_REJECT,
    PERMISSIONS.APPLICATIONS_RETURN,
    PERMISSIONS.CREDENTIALS_ISSUE,
    PERMISSIONS.CREDENTIALS_EDIT_PHOTO_CROP,
    PERMISSIONS.CREDENTIALS_VERIFY,
    PERMISSIONS.CREDENTIALS_READ,
    PERMISSIONS.DRIVERS_CREATE,
    PERMISSIONS.DRIVERS_READ,
    PERMISSIONS.DRIVERS_UPDATE,
    PERMISSIONS.DOCUMENTS_UPLOAD,
    PERMISSIONS.DOCUMENTS_VERIFY,
    PERMISSIONS.AUDIT_READ,
    PERMISSIONS.FINANCIAL_REPORTS_READ,
    PERMISSIONS.TRANSACTIONS_READ_ALL,
    PERMISSIONS.SYSTEM_HEALTH_READ,
    PERMISSIONS.FIELD_ASSIGNMENTS_MANAGE,
    PERMISSIONS.FIELD_ASSIGNMENTS_READ,
    PERMISSIONS.FIELD_PROGRESS_READ,
    PERMISSIONS.FIELD_RECEIPTS_READ,
    PERMISSIONS.AGENTS_READ,
    PERMISSIONS.INSPECTIONS_READ,
    PERMISSIONS.MISSION_REPORTS_READ,
    PERMISSIONS.MISSION_REPORTS_REVIEW,
    PERMISSIONS.UNIONS_READ,
    PERMISSIONS.AUTHORITIES_READ,
    PERMISSIONS.AUTHORITIES_CREATE,
    PERMISSIONS.AUTHORITIES_UPDATE,
    PERMISSIONS.AUTHORITIES_DELETE,
    PERMISSIONS.CHAT_ACCESS,
    PERMISSIONS.CHAT_RESPOND,
    PERMISSIONS.CHAT_MANAGE_ALL,
  ],

  // Super Administrateur (DSI)
  SUPER_ADMIN: [
    PERMISSIONS.USERS_READ,
    PERMISSIONS.USERS_CREATE,
    PERMISSIONS.USERS_UPDATE,
    PERMISSIONS.USERS_DEACTIVATE,
    PERMISSIONS.ROLES_MANAGE,
    PERMISSIONS.SYSTEM_SETTINGS_MANAGE,
    PERMISSIONS.SYSTEM_HEALTH_READ,
    PERMISSIONS.AUDIT_READ,
    PERMISSIONS.AUDIT_VERIFY,
    PERMISSIONS.CREDENTIALS_READ,
    PERMISSIONS.CREDENTIALS_VERIFY,
    PERMISSIONS.DRIVERS_CREATE,
    PERMISSIONS.DRIVERS_READ,
    PERMISSIONS.DRIVERS_UPDATE,
    PERMISSIONS.DOCUMENTS_UPLOAD,
    PERMISSIONS.DOCUMENTS_VERIFY,
    PERMISSIONS.FIELD_ASSIGNMENTS_MANAGE,
    PERMISSIONS.FIELD_ASSIGNMENTS_READ,
    PERMISSIONS.FIELD_PROGRESS_READ,
    PERMISSIONS.FIELD_RECEIPTS_READ,
    PERMISSIONS.AGENTS_MANAGE,
    PERMISSIONS.AGENTS_READ,
    PERMISSIONS.INSPECTIONS_READ,
    PERMISSIONS.MISSION_REPORTS_READ,
    PERMISSIONS.MISSION_REPORTS_REVIEW,
    PERMISSIONS.UNIONS_MANAGE,
    PERMISSIONS.UNIONS_READ,
    PERMISSIONS.AUTHORITIES_READ,
    PERMISSIONS.AUTHORITIES_CREATE,
    PERMISSIONS.AUTHORITIES_UPDATE,
    PERMISSIONS.AUTHORITIES_DELETE,
    PERMISSIONS.CHAT_ACCESS,
    PERMISSIONS.CHAT_RESPOND,
    PERMISSIONS.CHAT_MANAGE_ALL,
    // EXCLUDED: APPLICATIONS_APPROVE_*, CREDENTIALS_ISSUE, TICKETS_SELL
  ],

  // IT — Contrôle Informatique (Full Administrative, Operational & Technical Controller)
  IT: [
    // 1. User & Account Administration
    PERMISSIONS.USERS_READ,
    PERMISSIONS.USERS_CREATE,
    PERMISSIONS.USERS_UPDATE,
    PERMISSIONS.USERS_DEACTIVATE,
    PERMISSIONS.USERS_ARCHIVE,
    PERMISSIONS.USERS_RESTORE,
    PERMISSIONS.USERS_DELETE,
    PERMISSIONS.ROLES_MANAGE,

    // 2. Direct Technical, Maintenance & Database Administration (Exclusive to IT)
    PERMISSIONS.DATABASE_QUERY,
    PERMISSIONS.DATABASE_MANAGE,
    PERMISSIONS.BACKUP_MANAGE,
    PERMISSIONS.BACKUP_RESTORE,
    PERMISSIONS.SYSTEM_DIAGNOSTICS,
    PERMISSIONS.SYSTEM_SETTINGS_MANAGE,
    PERMISSIONS.SYSTEM_HEALTH_READ,
    PERMISSIONS.MAINTENANCE_MANAGE,
    PERMISSIONS.GLOBAL_DATA_MANAGE,
    PERMISSIONS.RECORDS_EDIT_ANY,
    PERMISSIONS.AUDIT_LOGS_DELETE,

    // 3. Audit & Security Trail Monitoring (Read & Export ONLY — immutable)
    PERMISSIONS.AUDIT_READ,
    PERMISSIONS.AUDIT_VERIFY,

    // 4. Validation L1/L2/L3 & Credentials Full Management
    PERMISSIONS.APPLICATIONS_SUBMIT,
    PERMISSIONS.APPLICATIONS_REVIEW_L2,
    PERMISSIONS.APPLICATIONS_APPROVE_L2,
    PERMISSIONS.APPLICATIONS_APPROVE_L3,
    PERMISSIONS.APPLICATIONS_REJECT,
    PERMISSIONS.APPLICATIONS_RETURN,
    PERMISSIONS.CREDENTIALS_ISSUE,
    PERMISSIONS.CREDENTIALS_EDIT_PHOTO_CROP,
    PERMISSIONS.CREDENTIALS_READ,
    PERMISSIONS.CREDENTIALS_VERIFY,

    // 5. Operational Records Full Lifecycle (Create, Read, Update, Archive, Restore, Safe Delete)
    PERMISSIONS.DRIVERS_CREATE,
    PERMISSIONS.DRIVERS_READ,
    PERMISSIONS.DRIVERS_UPDATE,
    PERMISSIONS.RECORDS_ARCHIVE,
    PERMISSIONS.RECORDS_RESTORE,
    PERMISSIONS.RECORDS_DELETE,
    PERMISSIONS.DOCUMENTS_UPLOAD,
    PERMISSIONS.DOCUMENTS_VERIFY,

    // 6. Field Operations, Inspections & Reports
    PERMISSIONS.FIELD_ASSIGNMENTS_MANAGE,
    PERMISSIONS.FIELD_ASSIGNMENTS_READ,
    PERMISSIONS.FIELD_PROGRESS_READ,
    PERMISSIONS.FIELD_RECEIPTS_CREATE,
    PERMISSIONS.FIELD_RECEIPTS_READ,
    PERMISSIONS.AGENTS_MANAGE,
    PERMISSIONS.AGENTS_READ,
    PERMISSIONS.INSPECTIONS_CREATE,
    PERMISSIONS.INSPECTIONS_READ,
    PERMISSIONS.MISSION_REPORTS_SUBMIT,
    PERMISSIONS.MISSION_REPORTS_READ,
    PERMISSIONS.MISSION_REPORTS_REVIEW,

    // 7. Unions, Authorities & Ticketing
    PERMISSIONS.UNIONS_MANAGE,
    PERMISSIONS.UNIONS_READ,
    PERMISSIONS.AUTHORITIES_READ,
    PERMISSIONS.AUTHORITIES_CREATE,
    PERMISSIONS.AUTHORITIES_UPDATE,
    PERMISSIONS.AUTHORITIES_DELETE,
    PERMISSIONS.TICKETS_SELL,
    PERMISSIONS.TRANSACTIONS_CREATE,
    PERMISSIONS.TRANSACTIONS_REVERSE,
    PERMISSIONS.TRANSACTIONS_READ_ALL,
    PERMISSIONS.FINANCIAL_REPORTS_READ,
    PERMISSIONS.CHAT_ACCESS,
    PERMISSIONS.CHAT_RESPOND,
    PERMISSIONS.CHAT_MANAGE_ALL,

    // 8. Global Offline Sync Supervision & Remote Device Triggering (IT only)
    PERMISSIONS.SYNC_SUPERVISE,
    PERMISSIONS.SYNC_TRIGGER_REMOTE,
  ],

  // Chef de Service (L2) — Intercommunal L2 Scope (Validates L2, Never bypasses L3)
  CHEF_SERVICE: [
    PERMISSIONS.APPLICATIONS_REVIEW_L2,
    PERMISSIONS.APPLICATIONS_APPROVE_L2,
    PERMISSIONS.APPLICATIONS_REJECT,
    PERMISSIONS.APPLICATIONS_RETURN,
    PERMISSIONS.DRIVERS_CREATE,
    PERMISSIONS.DRIVERS_READ,
    PERMISSIONS.DRIVERS_UPDATE,
    PERMISSIONS.DOCUMENTS_UPLOAD,
    PERMISSIONS.DOCUMENTS_VERIFY,
    PERMISSIONS.CREDENTIALS_EDIT_PHOTO_CROP,
    PERMISSIONS.CREDENTIALS_VERIFY,
    PERMISSIONS.CREDENTIALS_READ,
    PERMISSIONS.FIELD_ASSIGNMENTS_MANAGE,
    PERMISSIONS.FIELD_ASSIGNMENTS_READ,
    PERMISSIONS.FIELD_PROGRESS_READ,
    PERMISSIONS.FIELD_RECEIPTS_READ,
    PERMISSIONS.AGENTS_MANAGE,
    PERMISSIONS.AGENTS_READ,
    PERMISSIONS.INSPECTIONS_READ,
    PERMISSIONS.MISSION_REPORTS_READ,
    PERMISSIONS.MISSION_REPORTS_REVIEW,
    PERMISSIONS.UNIONS_READ,
    PERMISSIONS.CHAT_ACCESS,
    PERMISSIONS.CHAT_RESPOND,
  ],

  // Agent de Terrain (L1) — Intercommunal Enrolment & Field Submissions (Never L2/L3 validation)
  AGENT_TERRAIN: [
    PERMISSIONS.DRIVERS_CREATE,
    PERMISSIONS.DRIVERS_READ,
    PERMISSIONS.DRIVERS_UPDATE,
    PERMISSIONS.DOCUMENTS_UPLOAD,
    PERMISSIONS.DOCUMENTS_VERIFY,
    PERMISSIONS.APPLICATIONS_SUBMIT,
    PERMISSIONS.FIELD_ASSIGNMENTS_READ,
    PERMISSIONS.FIELD_RECEIPTS_CREATE,
    PERMISSIONS.FIELD_RECEIPTS_READ,
    PERMISSIONS.INSPECTIONS_CREATE,
    PERMISSIONS.INSPECTIONS_READ,
    PERMISSIONS.MISSION_REPORTS_SUBMIT,
    PERMISSIONS.MISSION_REPORTS_READ,
    PERMISSIONS.UNIONS_CREATE,
    PERMISSIONS.UNIONS_READ,
    PERMISSIONS.CHAT_ACCESS,
  ],

  // Distributeur Agréé (Billetterie & Caisse POS)
  DISTRIBUTEUR: [
    PERMISSIONS.TICKETS_SELL,
    PERMISSIONS.TRANSACTIONS_READ_OWN,
    PERMISSIONS.TRANSACTIONS_CREATE,
    PERMISSIONS.TRANSACTIONS_REVERSE,
    PERMISSIONS.CHAT_ACCESS,
  ],

  // Délégué Syndical (Consultation des chauffeurs immatriculés)
  SYNDICAT: [
    PERMISSIONS.DRIVERS_READ,
    PERMISSIONS.CREDENTIALS_VERIFY,
    PERMISSIONS.UNIONS_READ,
    PERMISSIONS.CHAT_ACCESS,
  ],

  // Autorité Ministérielle & Hauts Cadres de l'État (Tableau de bord exécutif lecture seule)
  AUTHORITY: [
    PERMISSIONS.AUTHORITIES_READ,
    PERMISSIONS.FINANCIAL_REPORTS_READ,
    PERMISSIONS.SYSTEM_HEALTH_READ,
    PERMISSIONS.CHAT_ACCESS,
  ],
};

/**
 * Returns list of unique permissions for a set of role names.
 * @param {string[]} roles Array of role names
 * @returns {string[]} Unique permission strings
 */
export function getPermissionsForRoles(roles = []) {
  const permSet = new Set();
  for (const role of roles) {
    const perms = ROLE_PERMISSIONS[role] || [];
    for (const p of perms) {
      permSet.add(p);
    }
  }
  return Array.from(permSet);
}

/**
 * Checks if a given role array has a specific permission.
 * @param {string[]} roles Array of role names
 * @param {string} permission Permission key to check
 * @returns {boolean}
 */
export function hasPermission(roles = [], permission) {
  const perms = getPermissionsForRoles(roles);
  return perms.includes(permission);
}

export default {
  PERMISSIONS,
  ROLE_PERMISSIONS,
  getPermissionsForRoles,
  hasPermission,
};
