import { RoleType } from '../types';

/**
 * Granular Permissions matching backend matrix
 */
export const PERMISSIONS = {
  // Users & Administration
  USERS_READ: 'users.read',
  USERS_CREATE: 'users.create',
  USERS_UPDATE: 'users.update',
  USERS_DEACTIVATE: 'users.deactivate',
  USERS_ARCHIVE: 'users.archive',
  USERS_RESTORE: 'users.restore',
  ROLES_MANAGE: 'roles.manage',
  SYSTEM_SETTINGS_MANAGE: 'system.settings.manage',

  // Audit & Security
  AUDIT_READ: 'audit.read',
  AUDIT_VERIFY: 'audit.verify',

  // Drivers & Enrolment
  DRIVERS_CREATE: 'drivers.create',
  DRIVERS_READ: 'drivers.read',
  DRIVERS_UPDATE: 'drivers.update',
  DOCUMENTS_UPLOAD: 'documents.upload',
  DOCUMENTS_VERIFY: 'documents.verify',

  // Applications & Validation
  APPLICATIONS_SUBMIT: 'applications.submit',
  APPLICATIONS_REVIEW_L2: 'applications.review_l2',
  APPLICATIONS_APPROVE_L2: 'applications.approve_l2',
  APPLICATIONS_APPROVE_L3: 'applications.approve_l3',
  APPLICATIONS_REJECT: 'applications.reject',
  APPLICATIONS_RETURN: 'applications.return',

  // Official Credentials
  CREDENTIALS_ISSUE: 'credentials.issue',
  CREDENTIALS_EDIT_PHOTO_CROP: 'credentials.edit_photo_crop',
  CREDENTIALS_VERIFY: 'credentials.verify',
  CREDENTIALS_READ: 'credentials.read',

  // Ticketing & Finance
  TICKETS_SELL: 'tickets.sell',
  TRANSACTIONS_READ_OWN: 'transactions.read_own',
  TRANSACTIONS_READ_ALL: 'transactions.read_all',
  TRANSACTIONS_CREATE: 'transactions.create',
  TRANSACTIONS_REVERSE: 'transactions.reverse',
  FINANCIAL_REPORTS_READ: 'financial_reports.read',

  // Field Operations, Inspections & Mission Reports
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

  // Transport Unions / Syndicats Management
  UNIONS_CREATE: 'unions.create',
  UNIONS_MANAGE: 'unions.manage',
  UNIONS_READ: 'unions.read',

  // Administrative Authorities Management
  AUTHORITIES_READ: 'authorities.read',
  AUTHORITIES_CREATE: 'authorities.create',
  AUTHORITIES_UPDATE: 'authorities.update',
  AUTHORITIES_DELETE: 'authorities.delete',

  // Technical & Database Administration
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
  CHAT_ACCESS: 'chat.access',
  CHAT_RESPOND: 'chat.respond',
  CHAT_MANAGE_ALL: 'chat.manage_all',
  SYNC_SUPERVISE: 'sync.supervise',
  SYNC_TRIGGER_REMOTE: 'sync.trigger_remote',
} as const;

export type PermissionKey = typeof PERMISSIONS[keyof typeof PERMISSIONS];

/**
 * Role permissions mapping in frontend
 */
export const ROLE_PERMISSIONS: Record<RoleType, PermissionKey[]> = {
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
  SUPER_ADMIN: [
    PERMISSIONS.USERS_READ,
    PERMISSIONS.USERS_CREATE,
    PERMISSIONS.USERS_UPDATE,
    PERMISSIONS.USERS_DEACTIVATE,
    PERMISSIONS.ROLES_MANAGE,
    PERMISSIONS.SYSTEM_SETTINGS_MANAGE,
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
  ],
  IT: [
    PERMISSIONS.USERS_READ,
    PERMISSIONS.USERS_CREATE,
    PERMISSIONS.USERS_UPDATE,
    PERMISSIONS.USERS_DEACTIVATE,
    PERMISSIONS.USERS_ARCHIVE,
    PERMISSIONS.USERS_RESTORE,
    PERMISSIONS.USERS_DELETE,
    PERMISSIONS.ROLES_MANAGE,
    PERMISSIONS.SYSTEM_SETTINGS_MANAGE,
    PERMISSIONS.MAINTENANCE_MANAGE,
    PERMISSIONS.GLOBAL_DATA_MANAGE,
    PERMISSIONS.RECORDS_EDIT_ANY,
    PERMISSIONS.AUDIT_LOGS_DELETE,
    PERMISSIONS.AUDIT_READ,
    PERMISSIONS.AUDIT_VERIFY,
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
    PERMISSIONS.DRIVERS_CREATE,
    PERMISSIONS.DRIVERS_READ,
    PERMISSIONS.DRIVERS_UPDATE,
    PERMISSIONS.RECORDS_ARCHIVE,
    PERMISSIONS.RECORDS_RESTORE,
    PERMISSIONS.RECORDS_DELETE,
    PERMISSIONS.DOCUMENTS_UPLOAD,
    PERMISSIONS.DOCUMENTS_VERIFY,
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
    PERMISSIONS.DATABASE_QUERY,
    PERMISSIONS.DATABASE_MANAGE,
    PERMISSIONS.BACKUP_MANAGE,
    PERMISSIONS.BACKUP_RESTORE,
    PERMISSIONS.SYSTEM_DIAGNOSTICS,
    PERMISSIONS.CHAT_ACCESS,
    PERMISSIONS.CHAT_RESPOND,
    PERMISSIONS.CHAT_MANAGE_ALL,
    PERMISSIONS.SYNC_SUPERVISE,
    PERMISSIONS.SYNC_TRIGGER_REMOTE,
  ],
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
  DISTRIBUTEUR: [
    PERMISSIONS.TICKETS_SELL,
    PERMISSIONS.TRANSACTIONS_READ_OWN,
    PERMISSIONS.TRANSACTIONS_CREATE,
    PERMISSIONS.TRANSACTIONS_REVERSE,
    PERMISSIONS.CHAT_ACCESS,
  ],
  SYNDICAT: [
    PERMISSIONS.DRIVERS_READ,
    PERMISSIONS.CREDENTIALS_VERIFY,
    PERMISSIONS.UNIONS_READ,
    PERMISSIONS.CHAT_ACCESS,
  ],
  AUTHORITY: [
    PERMISSIONS.AUTHORITIES_READ,
    PERMISSIONS.FINANCIAL_REPORTS_READ,
    PERMISSIONS.CHAT_ACCESS,
  ],
};

/**
 * Allowed navigation tabs per role
 */
export const ROLE_ALLOWED_TABS: Record<RoleType, string[]> = {
  DIRECTOR: [
    'dashboard',
    'messages',
    'authorities',
    'field',
    'enrolment',
    'unions',
    'validation',
    'badges',
    'licences',
    'mapping',
    'ticketing',
    'audit',
  ],
  SUPER_ADMIN: [
    'dashboard',
    'messages',
    'authorities',
    'field',
    'validation',
    'enrolment',
    'unions',
    'badges',
    'licences',
    'users',
    'audit',
    'mapping',
  ],
  IT: [
    'dashboard',
    'messages',
    'it-console',
    'field',
    'enrolment',
    'unions',
    'authorities',
    'validation',
    'badges',
    'licences',
    'mapping',
    'ticketing',
    'users',
    'audit',
  ],
  CHEF_SERVICE: [
    'dashboard',
    'messages',
    'field',
    'validation',
    'enrolment',
    'unions',
    'badges',
    'licences',
    'mapping',
  ],
  AGENT_TERRAIN: [
    'dashboard',
    'messages',
    'field',
    'enrolment',
    'unions',
    'validation',
    'badges',
  ],
  DISTRIBUTEUR: [
    'dashboard',
    'messages',
    'ticketing',
    'mapping',
  ],
  SYNDICAT: [
    'dashboard',
    'messages',
    'unions',
    'mapping',
  ],
  AUTHORITY: [
    'dashboard',
    'messages',
  ],
};

/**
 * Default starting tab for each role upon login
 */
export const ROLE_DEFAULT_TAB: Record<RoleType, string> = {
  DIRECTOR: 'dashboard',
  SUPER_ADMIN: 'dashboard',
  IT: 'it-console',
  CHEF_SERVICE: 'dashboard',
  AGENT_TERRAIN: 'dashboard',
  DISTRIBUTEUR: 'dashboard',
  SYNDICAT: 'dashboard',
  AUTHORITY: 'dashboard',
};

export const OFFLINE_ALLOWED_TABS: string[] = ['enrolment', 'dashboard', 'field'];

export function hasRolePermission(
  role: RoleType,
  permission: PermissionKey,
  isOfflineSession: boolean = false
): boolean {
  if (isOfflineSession) {
    // Strictly restrict offline permissions to non-authoritative data collection only
    const offlinePermittedPermissions: PermissionKey[] = [
      PERMISSIONS.DRIVERS_CREATE,
      PERMISSIONS.DRIVERS_READ,
      PERMISSIONS.DOCUMENTS_UPLOAD,
      PERMISSIONS.FIELD_RECEIPTS_CREATE,
      PERMISSIONS.FIELD_RECEIPTS_READ,
      PERMISSIONS.INSPECTIONS_CREATE,
      PERMISSIONS.INSPECTIONS_READ,
      PERMISSIONS.MISSION_REPORTS_SUBMIT,
      PERMISSIONS.MISSION_REPORTS_READ,
    ];
    return offlinePermittedPermissions.includes(permission);
  }
  const perms = ROLE_PERMISSIONS[role] || [];
  return perms.includes(permission);
}

export function isTabAllowed(
  role: RoleType,
  tabId: string,
  isOfflineSession: boolean = false
): boolean {
  if (isOfflineSession) {
    // Strict containment: offline sessions cannot perform administrative, financial, badge or validation operations
    return OFFLINE_ALLOWED_TABS.includes(tabId);
  }
  const allowed = ROLE_ALLOWED_TABS[role] || [];
  return allowed.includes(tabId);
}

export function getDefaultTab(role: RoleType, isOfflineSession: boolean = false): string {
  if (isOfflineSession) {
    return 'enrolment'; // Default directly to enrolment desk when operating offline
  }
  return ROLE_DEFAULT_TAB[role] || 'dashboard';
}
