import bcrypt from 'bcryptjs';
import { prisma } from '../../config/prisma.js';
import { PERMISSION_DEFINITIONS, SYSTEM_ROLE_CODES } from '../../constants/permissions.js';

export async function runSeed() {
  console.log('Starting enterprise database seed...');

  // 1. Upsert all granular permissions
  const permissionRecords = new Map();
  for (const def of PERMISSION_DEFINITIONS) {
    const perm = await prisma.permission.upsert({
      where: { code: def.code },
      update: {
        name: def.name,
        module: def.module,
        description: def.description,
      },
      create: def,
    });
    permissionRecords.set(def.code, perm);
  }
  console.log(`Seeded ${permissionRecords.size} permissions.`);

  // 2. Define baseline system roles
  const roleDefinitions = [
    {
      code: SYSTEM_ROLE_CODES.SUPER_ADMIN,
      name: 'Super Admin',
      description: 'Complete platform administration with unrestricted RBAC governance.',
      isSystem: true,
      permissions: PERMISSION_DEFINITIONS.map((p) => p.code),
    },
    {
      code: SYSTEM_ROLE_CODES.DATA_ADMIN,
      name: 'Data Administrator',
      description: 'Manages datasets, migrations, files, OCR documents, and explicit sharing.',
      isSystem: true,
      permissions: [
        'DASHBOARD_VIEW',
        'MIGRATION_VIEW',
        'MIGRATION_CREATE',
        'MIGRATION_CANCEL',
        'DATASET_VIEW',
        'DATASET_CREATE',
        'DATASET_UPDATE',
        'DATASET_DELETE',
        'DATASET_EXPORT',
        'DATA_RECORD_CREATE',
        'DATA_RECORD_UPDATE',
        'DATA_RECORD_DELETE',
        'DATA_RECORD_ROLLBACK',
        'FILE_VIEW',
        'FILE_UPLOAD',
        'FILE_UPDATE',
        'FILE_DELETE',
        'OCR_VIEW',
        'OCR_UPLOAD',
        'OCR_PROCESS',
        'OCR_UPDATE',
        'DATA_SHARING_MANAGE',
        'CAMPAIGN_VIEW',
        'CAMPAIGN_CREATE',
        'CAMPAIGN_UPDATE',
        'CAMPAIGN_DELETE',
        'SETTINGS_VIEW',
      ],
    },
    {
      code: SYSTEM_ROLE_CODES.ANALYST,
      name: 'Data Analyst',
      description: 'Views and edits authorized datasets, runs migrations, and reviews OCR documents.',
      isSystem: true,
      permissions: [
        'DASHBOARD_VIEW',
        'MIGRATION_VIEW',
        'MIGRATION_CREATE',
        'DATASET_VIEW',
        'DATASET_EXPORT',
        'DATA_RECORD_CREATE',
        'DATA_RECORD_UPDATE',
        'FILE_VIEW',
        'FILE_UPLOAD',
        'OCR_VIEW',
        'OCR_UPLOAD',
        'OCR_PROCESS',
        'OCR_UPDATE',
      ],
    },
    {
      code: SYSTEM_ROLE_CODES.VIEWER,
      name: 'Viewer',
      description: 'Read-only access to explicitly shared datasets, files, and OCR results.',
      isSystem: true,
      permissions: ['DASHBOARD_VIEW', 'DATASET_VIEW', 'FILE_VIEW', 'OCR_VIEW'],
    },
  ];

  const roleRecords = new Map();
  for (const rDef of roleDefinitions) {
    const role = await prisma.role.upsert({
      where: { code: rDef.code },
      update: {
        name: rDef.name,
        description: rDef.description,
        isSystem: rDef.isSystem,
      },
      create: {
        code: rDef.code,
        name: rDef.name,
        description: rDef.description,
        isSystem: rDef.isSystem,
      },
    });
    roleRecords.set(rDef.code, role);

    for (const code of rDef.permissions) {
      const perm = permissionRecords.get(code);
      if (!perm) continue;
      await prisma.rolePermission.upsert({
        where: {
          roleId_permissionId: {
            roleId: role.id,
            permissionId: perm.id,
          },
        },
        update: {},
        create: {
          roleId: role.id,
          permissionId: perm.id,
        },
      });
    }
  }
  console.log(`Seeded ${roleRecords.size} system roles.`);

  // 3. Seed default system settings
  const defaultSettings = [
    {
      key: 'allow_self_registration',
      value: { enabled: false },
      description: 'Allow users to self-register without an administrator invitation.',
    },
    {
      key: 'admin_private_dataset_access',
      value: { requireExplicitPermission: true, auditPrivilegedReads: true },
      description: 'Do not expose private datasets to administrators unless granted DATASET_VIEW_ALL, and audit privileged access.',
    },
    {
      key: 'storage_policy',
      value: {
        autoUploadImages: true,
        autoUploadPdfs: true,
        autoUploadDocuments: true,
        preserveOriginalUrls: true,
        maxFileSizeMb: 25,
      },
      description: 'Policy governing intelligent URL classification and Cloudinary migration.',
    },
    {
      key: 'password_policy',
      value: {
        minLength: 10,
        requireUppercase: true,
        requireLowercase: true,
        requireNumber: true,
        requireSymbol: true,
        maxFailedAttempts: 5,
        lockoutMinutes: 15,
      },
      description: 'Password complexity and brute-force lockout configuration.',
    },
  ];

  for (const setting of defaultSettings) {
    await prisma.systemSetting.upsert({
      where: { key: setting.key },
      update: {},
      create: setting,
    });
  }

  // 4. Seed initial Super Admin account
  const adminEmail = (process.env.SEED_SUPER_ADMIN_EMAIL || 'admin@enterprise.local').toLowerCase();
  const adminPassword = process.env.SEED_SUPER_ADMIN_PASSWORD || 'ChangeMe@123456!';
  const adminName = process.env.SEED_SUPER_ADMIN_NAME || 'System Super Admin';
  const superAdminRole = roleRecords.get(SYSTEM_ROLE_CODES.SUPER_ADMIN);

  let adminUser = await prisma.user.findUnique({ where: { email: adminEmail } });
  if (!adminUser) {
    const passwordHash = await bcrypt.hash(adminPassword, 12);
    adminUser = await prisma.user.create({
      data: {
        email: adminEmail,
        fullName: adminName,
        passwordHash,
        authProvider: 'LOCAL',
        isActive: true,
        emailVerified: true,
        mustChangePassword: true,
      },
    });
    console.log(`Created initial Super Admin: ${adminEmail} (must change password on first login).`);
  } else {
    console.log(`Super Admin already exists: ${adminEmail}`);
  }

  await prisma.userRole.upsert({
    where: {
      userId_roleId: {
        userId: adminUser.id,
        roleId: superAdminRole.id,
      },
    },
    update: {},
    create: {
      userId: adminUser.id,
      roleId: superAdminRole.id,
      assignedBy: adminUser.id,
    },
  });

  // Initial audit entry if empty
  const existingLogs = await prisma.activityLog.count();
  if (existingLogs === 0) {
    await prisma.activityLog.create({
      data: {
        actorUserId: adminUser.id,
        action: 'SYSTEM_SEEDED',
        module: 'SETTINGS',
        resourceType: 'System',
        resourceId: 'bootstrap',
        metadata: {
          permissionsSeeded: permissionRecords.size,
          rolesSeeded: roleRecords.size,
        },
      },
    });
  }

  console.log('Seed completed successfully.');
}

// Run when executed directly
if (process.argv[1] && process.argv[1].endsWith('seed.js')) {
  runSeed()
    .catch((err) => {
      console.error('Seed failed:', err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
