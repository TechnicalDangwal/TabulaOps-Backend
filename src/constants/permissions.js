export const PERMISSIONS = {
  DASHBOARD_VIEW: 'DASHBOARD_VIEW',

  USERS_VIEW: 'USERS_VIEW',
  USERS_CREATE: 'USERS_CREATE',
  USERS_UPDATE: 'USERS_UPDATE',
  USERS_DELETE: 'USERS_DELETE',

  ROLES_VIEW: 'ROLES_VIEW',
  ROLES_CREATE: 'ROLES_CREATE',
  ROLES_UPDATE: 'ROLES_UPDATE',
  ROLES_DELETE: 'ROLES_DELETE',

  PERMISSIONS_MANAGE: 'PERMISSIONS_MANAGE',

  ACTIVITY_LOGS_VIEW: 'ACTIVITY_LOGS_VIEW',

  MIGRATION_VIEW: 'MIGRATION_VIEW',
  MIGRATION_CREATE: 'MIGRATION_CREATE',
  MIGRATION_CANCEL: 'MIGRATION_CANCEL',

  DATASET_VIEW: 'DATASET_VIEW',
  DATASET_CREATE: 'DATASET_CREATE',
  DATASET_UPDATE: 'DATASET_UPDATE',
  DATASET_DELETE: 'DATASET_DELETE',
  DATASET_EXPORT: 'DATASET_EXPORT',
  DATASET_VIEW_ALL: 'DATASET_VIEW_ALL',

  DATA_RECORD_CREATE: 'DATA_RECORD_CREATE',
  DATA_RECORD_UPDATE: 'DATA_RECORD_UPDATE',
  DATA_RECORD_DELETE: 'DATA_RECORD_DELETE',
  DATA_RECORD_ROLLBACK: 'DATA_RECORD_ROLLBACK',

  FILE_VIEW: 'FILE_VIEW',
  FILE_UPLOAD: 'FILE_UPLOAD',
  FILE_UPDATE: 'FILE_UPDATE',
  FILE_DELETE: 'FILE_DELETE',

  OCR_VIEW: 'OCR_VIEW',
  OCR_UPLOAD: 'OCR_UPLOAD',
  OCR_PROCESS: 'OCR_PROCESS',
  OCR_UPDATE: 'OCR_UPDATE',

  DATA_SHARING_MANAGE: 'DATA_SHARING_MANAGE',

  CAMPAIGN_VIEW: 'CAMPAIGN_VIEW',
  CAMPAIGN_CREATE: 'CAMPAIGN_CREATE',
  CAMPAIGN_UPDATE: 'CAMPAIGN_UPDATE',
  CAMPAIGN_DELETE: 'CAMPAIGN_DELETE',

  SETTINGS_VIEW: 'SETTINGS_VIEW',
  SETTINGS_UPDATE: 'SETTINGS_UPDATE',
};

export const PERMISSION_DEFINITIONS = [
  { code: 'DASHBOARD_VIEW', name: 'View Dashboard', module: 'Dashboard', description: 'Access executive analytics and KPI overview' },

  { code: 'USERS_VIEW', name: 'View Users', module: 'Users', description: 'View user accounts and profiles' },
  { code: 'USERS_CREATE', name: 'Create Users', module: 'Users', description: 'Create user accounts and issue invitations' },
  { code: 'USERS_UPDATE', name: 'Update Users', module: 'Users', description: 'Modify user profiles, status, and credentials' },
  { code: 'USERS_DELETE', name: 'Delete Users', module: 'Users', description: 'Soft-delete user accounts' },

  { code: 'ROLES_VIEW', name: 'View Roles', module: 'Roles', description: 'View dynamic roles and assignments' },
  { code: 'ROLES_CREATE', name: 'Create Roles', module: 'Roles', description: 'Create and clone custom roles' },
  { code: 'ROLES_UPDATE', name: 'Update Roles', module: 'Roles', description: 'Edit roles and assigned permissions' },
  { code: 'ROLES_DELETE', name: 'Delete Roles', module: 'Roles', description: 'Delete unassigned non-system roles' },

  { code: 'PERMISSIONS_MANAGE', name: 'Manage Permissions', module: 'Permissions', description: 'Grant or explicitly deny user-level permission overrides' },

  { code: 'ACTIVITY_LOGS_VIEW', name: 'View Activity Logs', module: 'Activity Logs', description: 'View and filter append-only audit logs' },

  { code: 'MIGRATION_VIEW', name: 'View Migrations', module: 'Migration', description: 'View migration jobs, previews, and reports' },
  { code: 'MIGRATION_CREATE', name: 'Create Migrations', module: 'Migration', description: 'Import from Google Sheets, Excel, and CSV' },
  { code: 'MIGRATION_CANCEL', name: 'Cancel Migrations', module: 'Migration', description: 'Cancel running migration jobs' },

  { code: 'DATASET_VIEW', name: 'View Datasets', module: 'Datasets', description: 'View owned and explicitly shared datasets' },
  { code: 'DATASET_CREATE', name: 'Create Datasets', module: 'Datasets', description: 'Create new datasets and schemas' },
  { code: 'DATASET_UPDATE', name: 'Update Datasets', module: 'Datasets', description: 'Update dataset metadata and columns' },
  { code: 'DATASET_DELETE', name: 'Delete Datasets', module: 'Datasets', description: 'Soft-delete datasets' },
  { code: 'DATASET_EXPORT', name: 'Export Datasets', module: 'Datasets', description: 'Export dataset records to CSV or Excel' },
  { code: 'DATASET_VIEW_ALL', name: 'View All Datasets (Policy)', module: 'Datasets', description: 'Access private datasets platform-wide with privileged audit logging' },

  { code: 'DATA_RECORD_CREATE', name: 'Create Records', module: 'Data Management', description: 'Add rows to authorized datasets' },
  { code: 'DATA_RECORD_UPDATE', name: 'Update Records', module: 'Data Management', description: 'Edit rows and cells with revision tracking' },
  { code: 'DATA_RECORD_DELETE', name: 'Delete Records', module: 'Data Management', description: 'Soft-delete rows from authorized datasets' },
  { code: 'DATA_RECORD_ROLLBACK', name: 'Rollback Records', module: 'Data Management', description: 'Restore previous versions from revision history' },

  { code: 'FILE_VIEW', name: 'View Files', module: 'File Management', description: 'Browse and preview authorized files' },
  { code: 'FILE_UPLOAD', name: 'Upload Files', module: 'File Management', description: 'Upload binary files to external storage' },
  { code: 'FILE_UPDATE', name: 'Update Files', module: 'File Management', description: 'Replace existing files and update metadata' },
  { code: 'FILE_DELETE', name: 'Delete Files', module: 'File Management', description: 'Delete unreferenced files' },

  { code: 'OCR_VIEW', name: 'View OCR Documents', module: 'OCR', description: 'View uploaded PDFs and extracted OCR results' },
  { code: 'OCR_UPLOAD', name: 'Upload OCR Documents', module: 'OCR', description: 'Upload PDF documents for text extraction' },
  { code: 'OCR_PROCESS', name: 'Process OCR Jobs', module: 'OCR', description: 'Trigger or retry OCR extraction jobs' },
  { code: 'OCR_UPDATE', name: 'Review & Approve OCR', module: 'OCR', description: 'Correct extracted fields and approve into datasets' },

  { code: 'DATA_SHARING_MANAGE', name: 'Manage Data Sharing', module: 'Data Sharing', description: 'Grant, modify, and revoke dataset/record shares' },

  { code: 'CAMPAIGN_VIEW', name: 'View Campaigns', module: 'Campaigns', description: 'View scheduled email and WhatsApp campaigns and delivery logs' },
  { code: 'CAMPAIGN_CREATE', name: 'Create Campaigns', module: 'Campaigns', description: 'Create and schedule email and WhatsApp campaigns' },
  { code: 'CAMPAIGN_UPDATE', name: 'Update Campaigns', module: 'Campaigns', description: 'Edit, pause, resume, and trigger campaigns' },
  { code: 'CAMPAIGN_DELETE', name: 'Delete Campaigns', module: 'Campaigns', description: 'Delete campaigns' },

  { code: 'SETTINGS_VIEW', name: 'View Settings', module: 'Settings', description: 'View platform settings and integration status' },
  { code: 'SETTINGS_UPDATE', name: 'Update Settings', module: 'Settings', description: 'Modify platform policies and security settings' },
];

export const SYSTEM_ROLE_CODES = {
  SUPER_ADMIN: 'SUPER_ADMIN',
  DATA_ADMIN: 'DATA_ADMIN',
  ANALYST: 'ANALYST',
  VIEWER: 'VIEWER',
};

export const AUDIT_MODULES = {
  AUTH: 'AUTH',
  USERS: 'USERS',
  ROLES: 'ROLES',
  PERMISSIONS: 'PERMISSIONS',
  DATASETS: 'DATASETS',
  DATA_RECORDS: 'DATA_RECORDS',
  MIGRATION: 'MIGRATION',
  STORAGE: 'STORAGE',
  FILES: 'FILES',
  OCR: 'OCR',
  DATA_SHARING: 'DATA_SHARING',
  CAMPAIGNS: 'CAMPAIGNS',
  SETTINGS: 'SETTINGS',
};
