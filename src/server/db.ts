import './loadEnv.js';
import { DatabaseSync } from 'node:sqlite';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// Reliable root directory regardless of PM2 / shell working directory
const projectRoot = path.resolve(__dirname, '../../');

const isProductionRuntime =
  process.env.NODE_ENV === 'production' ||
  process.argv.includes('--production') ||
  process.argv.includes('--prod');

function resolveDatabasePath(): string {
  const devDbPath = path.join(projectRoot, 'council.db');
  const buildDataDir = path.join(projectRoot, 'build-data');
  const buildDbPath = path.join(buildDataDir, 'council.db');

  const customPath = process.env.DB_PATH?.trim();
  if (customPath) {
    const resolvedCustomPath = path.isAbsolute(customPath)
      ? customPath
      : path.resolve(projectRoot, customPath);
    try {
      fs.mkdirSync(path.dirname(resolvedCustomPath), { recursive: true });
    } catch (e) {}

    // If DB_PATH points to a brand-new location, migrate the active existing DB cleanly instead of booting empty
    if (!fs.existsSync(resolvedCustomPath)) {
      const migrationSource =
        isProductionRuntime && fs.existsSync(buildDbPath)
          ? buildDbPath
          : fs.existsSync(devDbPath)
          ? devDbPath
          : fs.existsSync(buildDbPath)
          ? buildDbPath
          : null;

      if (migrationSource && path.resolve(migrationSource) !== path.resolve(resolvedCustomPath)) {
        try {
          const srcDb = new DatabaseSync(migrationSource);
          try {
            srcDb.exec('PRAGMA busy_timeout = 5000;');
            const escaped = resolvedCustomPath.replace(/'/g, "''");
            srcDb.exec(`VACUUM INTO '${escaped}'`);
          } finally {
            srcDb.close();
          }
          console.log(`[db] Migrated existing database from ${migrationSource} to DB_PATH=${resolvedCustomPath}`);
        } catch (err) {
          console.warn(`[db] Could not auto-migrate existing database to DB_PATH=${resolvedCustomPath}:`, err);
        }
      }
    }
    return resolvedCustomPath;
  }

  if (!isProductionRuntime) {
    return devDbPath;
  }

  // If production build DB doesn't exist yet, create a WAL-safe snapshot from dev DB automatically
  if (!fs.existsSync(buildDbPath) && fs.existsSync(devDbPath)) {
    try {
      fs.mkdirSync(buildDataDir, { recursive: true });
      const srcDb = new DatabaseSync(devDbPath);
      try {
        srcDb.exec('PRAGMA busy_timeout = 5000;');
        const escaped = buildDbPath.replace(/'/g, "''");
        srcDb.exec(`VACUUM INTO '${escaped}'`);
      } finally {
        srcDb.close();
      }
      console.log('[db] Created initial build database copy at build-data/council.db from dev council.db');
    } catch (err) {
      console.warn('[db] Could not copy dev DB to build-data/council.db; falling back to council.db:', err);
      return devDbPath;
    }
  }

  if (fs.existsSync(buildDbPath)) {
    return buildDbPath;
  }

  return devDbPath;
}

const dbPath = resolveDatabasePath();
export const activeDbPath = dbPath;

const rawDb = new DatabaseSync(dbPath);
rawDb.exec('PRAGMA busy_timeout = 5000;');
rawDb.exec('PRAGMA journal_mode = WAL;');
// Foreign keys are enabled after schema initialization and seeding

function normalizeArgs(args: any[]): any[] {
  const flatArgs = (args.length === 1 && Array.isArray(args[0])) ? args[0] : args;
  return flatArgs.map(val => {
    if (val === undefined) return null;
    if (typeof val === 'boolean') return val ? 1 : 0;
    return val;
  });
}

export interface StatementWrapper {
  run(...args: any[]): { lastInsertRowid: number | bigint; changes: number | bigint };
  get(...args: any[]): any;
  all(...args: any[]): any[];
}

export interface DatabaseWrapper {
  exec(sql: string): void;
  pragma(sql: string): void;
  prepare(sql: string): StatementWrapper;
  transaction<T>(fn: (...args: any[]) => T): (...args: any[]) => T;
}

const db: DatabaseWrapper = {
  exec(sql: string) {
    return rawDb.exec(sql);
  },
  pragma(str: string) {
    return rawDb.exec(`PRAGMA ${str};`);
  },
  prepare(sql: string): StatementWrapper {
    const stmt = rawDb.prepare(sql);
    return {
      run(...args: any[]) {
        return stmt.run(...normalizeArgs(args));
      },
      get(...args: any[]) {
        return stmt.get(...normalizeArgs(args));
      },
      all(...args: any[]) {
        return stmt.all(...normalizeArgs(args));
      },
    };
  },
  transaction<T>(fn: (...args: any[]) => T) {
    return (...args: any[]): T => {
      rawDb.exec('BEGIN');
      try {
        const res = fn(...args);
        rawDb.exec('COMMIT');
        return res;
      } catch (err) {
        rawDb.exec('ROLLBACK');
        throw err;
      }
    };
  },
};

export function generateOfflineAvatarSvg(name: string, seed: string): string {
  const initial = (name || '?').trim().charAt(0);
  const palettes = [
    ['#4f46e5', '#3730a3'], // Indigo
    ['#0284c7', '#0369a1'], // Sky
    ['#059669', '#047857'], // Emerald
    ['#d97706', '#b45309'], // Amber
    ['#7c3aed', '#6d28d9'], // Violet
    ['#e11d48', '#be123c'], // Rose
    ['#0891b2', '#0e7490'], // Cyan
  ];
  let hash = 0;
  for (let i = 0; i < (seed || name || 'x').length; i++) {
    hash = (hash << 5) - hash + (seed || name).charCodeAt(i);
    hash |= 0;
  }
  const [c1, c2] = palettes[Math.abs(hash) % palettes.length];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80" width="80" height="80"><defs><linearGradient id="g_${Math.abs(hash)}" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="${c1}"/><stop offset="100%" stop-color="${c2}"/></linearGradient></defs><rect width="80" height="80" rx="40" fill="url(#g_${Math.abs(hash)})"/><text x="40" y="47" font-family="system-ui, sans-serif" font-size="34" font-weight="bold" fill="#ffffff" text-anchor="middle" dominant-baseline="middle">${initial}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

export function initDatabase() {
  try {
    rawDb.exec('PRAGMA foreign_keys = OFF;');
  } catch (e) {}

  db.exec(`
    CREATE TABLE IF NOT EXISTS positions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT,
      color TEXT DEFAULT 'indigo',
      parentId TEXT REFERENCES positions(id) ON DELETE SET NULL,
      level INTEGER DEFAULT 1,
      orderIndex INTEGER DEFAULT 0,
      createdAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'COUNCIL', -- 'ADMIN' or 'COUNCIL'
      positionId TEXT REFERENCES positions(id) ON DELETE SET NULL,
      avatar TEXT,
      phone TEXT,
      createdAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS custom_entities (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL UNIQUE,
      description TEXT DEFAULT '',
      icon TEXT DEFAULT 'Database',
      fieldsJson TEXT DEFAULT '[]',
      isActive INTEGER DEFAULT 1,
      createdAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS custom_entity_records (
      id TEXT PRIMARY KEY,
      entityId TEXT NOT NULL REFERENCES custom_entities(id) ON DELETE CASCADE,
      displayLabel TEXT NOT NULL,
      dataJson TEXT DEFAULT '{}',
      createdById TEXT REFERENCES users(id) ON DELETE SET NULL,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS field_files (
      id TEXT PRIMARY KEY,
      fileName TEXT NOT NULL,
      fileSize INTEGER NOT NULL,
      fileType TEXT,
      filePath TEXT NOT NULL,
      uploadedBy TEXT REFERENCES users(id) ON DELETE SET NULL,
      createdAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS dynamic_fields (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      key TEXT UNIQUE NOT NULL,
      fieldType TEXT DEFAULT 'number', -- 'number', 'currency', 'text', 'file', 'checkbox', 'select', 'multiselect', 'entity', 'entity_select', 'entity_multiselect'
      unit TEXT DEFAULT 'نفر',
      defaultValue TEXT DEFAULT '1',
      optionsJson TEXT DEFAULT '[]',
      entityId TEXT REFERENCES custom_entities(id) ON DELETE SET NULL,
      fieldConfigJson TEXT DEFAULT '{}',
      required INTEGER DEFAULT 0,
      orderIndex INTEGER DEFAULT 0,
      isActive INTEGER DEFAULT 1,
      icon TEXT DEFAULT 'Users',
      category TEXT DEFAULT 'عوامل تولید',
      parentId TEXT REFERENCES dynamic_fields(id) ON DELETE SET NULL,
      createdAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS project_structures (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL UNIQUE,
      code TEXT,
      description TEXT,
      category TEXT DEFAULT 'تولید تلویزیونی',
      defaultWorkflowId TEXT REFERENCES workflows(id) ON DELETE SET NULL,
      orderIndex INTEGER DEFAULT 0,
      isActive INTEGER DEFAULT 1,
      createdAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workflows (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT,
      isDefault INTEGER DEFAULT 0,
      createdAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workflow_steps (
      id TEXT PRIMARY KEY,
      workflowId TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
      stepOrder INTEGER NOT NULL,
      title TEXT NOT NULL,
      structureId TEXT REFERENCES project_structures(id) ON DELETE SET NULL,
      positionId TEXT REFERENCES positions(id) ON DELETE SET NULL,
      positionIdsJson TEXT DEFAULT '[]',
      actionType TEXT DEFAULT 'REVIEW', -- 'REVIEW', 'TECHNICAL_APPROVE', 'BUDGET_APPROVE', 'CONTENT_APPROVE', 'FINAL_COUNCIL_VOTE', 'CUSTOM'
      description TEXT,
      configJson TEXT DEFAULT '{}'
    );

    CREATE TABLE IF NOT EXISTS workflow_step_approvals (
      id TEXT PRIMARY KEY,
      projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      stepOrder INTEGER NOT NULL,
      userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      positionId TEXT REFERENCES positions(id) ON DELETE SET NULL,
      decision TEXT NOT NULL DEFAULT 'APPROVE',
      comment TEXT,
      createdAt TEXT NOT NULL,
      UNIQUE(projectId, stepOrder, userId)
    );

    CREATE TABLE IF NOT EXISTS project_types (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL UNIQUE,
      description TEXT DEFAULT '',
      defaultWorkflowId TEXT REFERENCES workflows(id) ON DELETE SET NULL,
      orderIndex INTEGER DEFAULT 0,
      isActive INTEGER DEFAULT 1,
      createdAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS project_type_fields (
      projectTypeId TEXT NOT NULL REFERENCES project_types(id) ON DELETE CASCADE,
      fieldId TEXT NOT NULL REFERENCES dynamic_fields(id) ON DELETE CASCADE,
      orderIndex INTEGER DEFAULT 0,
      PRIMARY KEY (projectTypeId, fieldId)
    );

    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      code TEXT UNIQUE NOT NULL,
      description TEXT,
      productionType TEXT,
      projectTypeId TEXT REFERENCES project_types(id) ON DELETE SET NULL,
      location TEXT,
      deadline TEXT,
      budgetEstimated TEXT,
      status TEXT DEFAULT 'IN_REVIEW', -- 'IN_REVIEW', 'APPROVED', 'REJECTED', 'NEEDS_REVISION'
      majorityResult TEXT DEFAULT 'PENDING',
      requirementsJson TEXT DEFAULT '{}',
      createdById TEXT REFERENCES users(id) ON DELETE SET NULL,
      workflowId TEXT REFERENCES workflows(id) ON DELETE SET NULL,
      currentStepOrder INTEGER DEFAULT 1,
      currentPositionId TEXT REFERENCES positions(id) ON DELETE SET NULL,
      workflowTrackingCode TEXT,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workflow_logs (
      id TEXT PRIMARY KEY,
      projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      stepOrder INTEGER NOT NULL,
      fromUserId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      toPositionId TEXT REFERENCES positions(id) ON DELETE SET NULL,
      action TEXT NOT NULL, -- 'FORWARDED', 'APPROVED', 'REJECTED', 'NEEDS_REVISION', 'FINAL_APPROVED'
      comment TEXT,
      createdAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS permissions (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL,
      category TEXT NOT NULL,
      parentCode TEXT,
      description TEXT,
      isDanger INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS position_permissions (
      positionId TEXT NOT NULL REFERENCES positions(id) ON DELETE CASCADE,
      permissionCode TEXT NOT NULL REFERENCES permissions(code) ON DELETE CASCADE,
      PRIMARY KEY (positionId, permissionCode)
    );

    CREATE TABLE IF NOT EXISTS user_permissions (
      userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      permissionCode TEXT NOT NULL REFERENCES permissions(code) ON DELETE CASCADE,
      PRIMARY KEY (userId, permissionCode)
    );

    CREATE TABLE IF NOT EXISTS user_groups (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL UNIQUE,
      description TEXT,
      color TEXT DEFAULT 'indigo',
      createdAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_group_members (
      groupId TEXT NOT NULL REFERENCES user_groups(id) ON DELETE CASCADE,
      userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY (groupId, userId)
    );

    CREATE TABLE IF NOT EXISTS group_permissions (
      groupId TEXT NOT NULL REFERENCES user_groups(id) ON DELETE CASCADE,
      permissionCode TEXT NOT NULL REFERENCES permissions(code) ON DELETE CASCADE,
      PRIMARY KEY (groupId, permissionCode)
    );

    CREATE TABLE IF NOT EXISTS structure_positions (
      id TEXT PRIMARY KEY,
      structureId TEXT NOT NULL REFERENCES project_structures(id) ON DELETE CASCADE,
      positionId TEXT NOT NULL REFERENCES positions(id) ON DELETE CASCADE,
      parentId TEXT REFERENCES structure_positions(id) ON DELETE SET NULL,
      orderIndex INTEGER DEFAULT 0,
      createdAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS structure_position_users (
      structurePositionId TEXT NOT NULL REFERENCES structure_positions(id) ON DELETE CASCADE,
      userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY (structurePositionId, userId)
    );

    CREATE TABLE IF NOT EXISTS structure_position_permissions (
      structurePositionId TEXT NOT NULL REFERENCES structure_positions(id) ON DELETE CASCADE,
      permissionCode TEXT NOT NULL REFERENCES permissions(code) ON DELETE CASCADE,
      PRIMARY KEY (structurePositionId, permissionCode)
    );

    CREATE TABLE IF NOT EXISTS votes (
      id TEXT PRIMARY KEY,
      projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status TEXT NOT NULL, -- 'APPROVED', 'REJECTED', 'NEEDS_REVISION'
      reason TEXT,
      votedAt TEXT NOT NULL,
      UNIQUE(projectId, userId)
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      senderId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      receiverId TEXT REFERENCES users(id) ON DELETE CASCADE,
      isGroup INTEGER DEFAULT 0,
      content TEXT NOT NULL,
      projectId TEXT REFERENCES projects(id) ON DELETE SET NULL,
      createdAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS project_attachments (
      id TEXT PRIMARY KEY,
      projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      fileName TEXT NOT NULL,
      fileSize INTEGER NOT NULL,
      fileType TEXT,
      data TEXT NOT NULL,
      uploadedBy TEXT REFERENCES users(id) ON DELETE SET NULL,
      createdAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS system_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      description TEXT,
      updatedAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS password_reset_requests (
      id TEXT PRIMARY KEY,
      userId TEXT REFERENCES users(id) ON DELETE CASCADE,
      username TEXT NOT NULL,
      fullName TEXT,
      phone TEXT,
      status TEXT NOT NULL DEFAULT 'PENDING', -- 'PENDING', 'APPROVED', 'REJECTED'
      newPassword TEXT,
      adminNote TEXT,
      requestedAt TEXT NOT NULL,
      resolvedAt TEXT,
      resolvedBy TEXT REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS sms_rules (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      eventType TEXT NOT NULL,
      targetType TEXT NOT NULL,
      targetPositionIds TEXT,
      customPhones TEXT,
      messageTemplate TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sms_logs (
      id TEXT PRIMARY KEY,
      ruleId TEXT,
      recipientPhone TEXT NOT NULL,
      recipientName TEXT,
      message TEXT NOT NULL,
      eventType TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'SENT',
      providerResponse TEXT,
      sentAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_notifications (
      id TEXT PRIMARY KEY,
      userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      projectId TEXT REFERENCES projects(id) ON DELETE CASCADE,
      workflowId TEXT REFERENCES workflows(id) ON DELETE SET NULL,
      ruleId TEXT,
      channel TEXT NOT NULL, -- 'PUSH' or 'CARTABLE'
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      severity TEXT DEFAULT 'info', -- 'info', 'success', 'warning', 'danger'
      actorId TEXT REFERENCES users(id) ON DELETE SET NULL,
      actorName TEXT,
      stepOrder INTEGER,
      eventType TEXT,
      isRead INTEGER NOT NULL DEFAULT 0,
      isDismissed INTEGER NOT NULL DEFAULT 0,
      pushDelivered INTEGER NOT NULL DEFAULT 0,
      createdAt TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_user_notifications_user
      ON user_notifications(userId, channel, isDismissed, createdAt);

    CREATE TABLE IF NOT EXISTS mobile_otp_codes (
      phone TEXT PRIMARY KEY,
      codeHash TEXT NOT NULL,
      expiresAt TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      lastSentAt TEXT NOT NULL,
      createdAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS custom_forms (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      codePrefix TEXT DEFAULT 'FRM',
      description TEXT DEFAULT '',
      titleLabel TEXT DEFAULT 'عنوان درخواست',
      icon TEXT DEFAULT 'FileSpreadsheet',
      color TEXT DEFAULT 'indigo',
      fieldsJson TEXT DEFAULT '[]',
      defaultWorkflowId TEXT REFERENCES workflows(id) ON DELETE SET NULL,
      allowWorkflowSelect INTEGER DEFAULT 0,
      showLocation INTEGER DEFAULT 0,
      showDeadline INTEGER DEFAULT 0,
      showBudget INTEGER DEFAULT 0,
      showAttachments INTEGER DEFAULT 0,
      isActive INTEGER DEFAULT 1,
      orderIndex INTEGER DEFAULT 0,
      createdById TEXT REFERENCES users(id) ON DELETE SET NULL,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
  `);

  // Safe columns migration for positions if already existed
  try {
    db.prepare('ALTER TABLE positions ADD COLUMN parentId TEXT REFERENCES positions(id) ON DELETE SET NULL').run();
  } catch (e) {}
  try {
    db.prepare('ALTER TABLE positions ADD COLUMN level INTEGER DEFAULT 1').run();
  } catch (e) {}
  try {
    db.prepare('ALTER TABLE positions ADD COLUMN orderIndex INTEGER DEFAULT 0').run();
  } catch (e) {}

  // Safe columns migration for projects if already existed
  try {
    db.prepare('ALTER TABLE projects ADD COLUMN workflowId TEXT REFERENCES workflows(id) ON DELETE SET NULL').run();
  } catch (e) {}
  try {
    db.prepare('ALTER TABLE projects ADD COLUMN currentStepOrder INTEGER DEFAULT 1').run();
  } catch (e) {}
  try {
    db.prepare('ALTER TABLE projects ADD COLUMN currentPositionId TEXT REFERENCES positions(id) ON DELETE SET NULL').run();
  } catch (e) {}
  try {
    db.prepare('ALTER TABLE projects ADD COLUMN deliveryDate TEXT').run();
  } catch (e) {}
  try {
    db.prepare('ALTER TABLE workflow_steps ADD COLUMN structureId TEXT REFERENCES project_structures(id) ON DELETE SET NULL').run();
  } catch (e) {}
  try {
    db.prepare('ALTER TABLE project_attachments ADD COLUMN filePath TEXT').run();
  } catch (e) {}
  try {
    db.prepare('ALTER TABLE users ADD COLUMN hasCustomPermissions INTEGER DEFAULT 0').run();
  } catch (e) {}
  try {
    db.prepare('ALTER TABLE users ADD COLUMN hasSetPassword INTEGER DEFAULT 1').run();
  } catch (e) {}
  try {
    db.prepare('ALTER TABLE sms_rules ADD COLUMN actorPositionIds TEXT DEFAULT "[]"').run();
  } catch (e) {}
  try {
    db.prepare('ALTER TABLE sms_rules ADD COLUMN actorUserIds TEXT DEFAULT "[]"').run();
  } catch (e) {}
  try {
    db.prepare('ALTER TABLE sms_rules ADD COLUMN actionConditions TEXT DEFAULT "{}"').run();
  } catch (e) {}
  try {
    db.prepare('ALTER TABLE sms_rules ADD COLUMN description TEXT').run();
  } catch (e) {}
  try {
    db.prepare('ALTER TABLE dynamic_fields ADD COLUMN parentId TEXT REFERENCES dynamic_fields(id) ON DELETE SET NULL').run();
  } catch (e) {}
  try {
    db.prepare('ALTER TABLE dynamic_fields ADD COLUMN entityId TEXT REFERENCES custom_entities(id) ON DELETE SET NULL').run();
  } catch (e) {}
  try {
    db.prepare("ALTER TABLE dynamic_fields ADD COLUMN fieldConfigJson TEXT DEFAULT '{}'").run();
  } catch (e) {}
  try {
    db.prepare("ALTER TABLE workflow_steps ADD COLUMN configJson TEXT DEFAULT '{}'").run();
  } catch (e) {}
  try {
    db.prepare("ALTER TABLE workflow_steps ADD COLUMN positionIdsJson TEXT DEFAULT '[]'").run();
  } catch (e) {}
  try {
    db.prepare(`
      UPDATE workflow_steps
      SET positionIdsJson = json_array(positionId)
      WHERE (positionIdsJson IS NULL OR positionIdsJson = '' OR positionIdsJson = '[]')
        AND positionId IS NOT NULL
    `).run();
  } catch (e) {}
  try {
    db.prepare("ALTER TABLE workflow_step_approvals ADD COLUMN decision TEXT NOT NULL DEFAULT 'APPROVE'").run();
  } catch (e) {}
  try {
    db.prepare('ALTER TABLE projects ADD COLUMN workflowTrackingCode TEXT').run();
  } catch (e) {}
  try {
    rawDb.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_wf_tracking_code ON projects(workflowTrackingCode) WHERE workflowTrackingCode IS NOT NULL;');
  } catch (e) {}
  try {
    db.prepare('ALTER TABLE projects ADD COLUMN projectTypeId TEXT REFERENCES project_types(id) ON DELETE SET NULL').run();
  } catch (e) {}
  try {
    db.prepare('ALTER TABLE workflows ADD COLUMN diagramJson TEXT').run();
  } catch (e) {}
  try {
    db.prepare('ALTER TABLE projects ADD COLUMN currentTaskTitle TEXT').run();
  } catch (e) {}
  try {
    db.prepare("ALTER TABLE projects ADD COLUMN recordKind TEXT DEFAULT 'PROJECT'").run();
  } catch (e) {}
  try {
    db.prepare('ALTER TABLE projects ADD COLUMN formId TEXT REFERENCES custom_forms(id) ON DELETE SET NULL').run();
  } catch (e) {}
  try {
    db.prepare('ALTER TABLE projects ADD COLUMN formTitle TEXT').run();
  } catch (e) {}
  try {
    db.prepare('ALTER TABLE projects ADD COLUMN formFieldsJson TEXT').run();
  } catch (e) {}
  try {
    db.prepare('ALTER TABLE projects ADD COLUMN runtimeRoutingJson TEXT').run();
  } catch (e) {}

  try {
    const wfStepsTbl = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='workflow_steps'").get() as { sql?: string } | undefined;
    if (wfStepsTbl?.sql && /positionId\s+TEXT\s+NOT\s+NULL/i.test(wfStepsTbl.sql)) {
      const migrateStepsTx = db.transaction(() => {
        rawDb.exec(`
          CREATE TABLE workflow_steps_migrated (
            id TEXT PRIMARY KEY,
            workflowId TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
            stepOrder INTEGER NOT NULL,
            title TEXT NOT NULL,
            structureId TEXT REFERENCES project_structures(id) ON DELETE SET NULL,
            positionId TEXT REFERENCES positions(id) ON DELETE SET NULL,
            positionIdsJson TEXT DEFAULT '[]',
            actionType TEXT DEFAULT 'REVIEW',
            description TEXT,
            configJson TEXT DEFAULT '{}'
          );
          INSERT INTO workflow_steps_migrated (id, workflowId, stepOrder, title, structureId, positionId, positionIdsJson, actionType, description, configJson)
          SELECT id, workflowId, stepOrder, title, structureId, positionId, positionIdsJson, actionType, description, configJson FROM workflow_steps;
          DROP TABLE workflow_steps;
          ALTER TABLE workflow_steps_migrated RENAME TO workflow_steps;
        `);
      });
      migrateStepsTx();
    }
  } catch (e) {
    console.warn('Warning during workflow_steps nullable positionId migration:', e);
  }

  try {
    const posTbl = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='positions'").get() as { sql?: string } | undefined;
    if (posTbl?.sql && /title\s+TEXT\s+NOT\s+NULL\s+UNIQUE/i.test(posTbl.sql)) {
      const migratePosTx = db.transaction(() => {
        rawDb.exec(`
          CREATE TABLE positions_migrated (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            description TEXT,
            color TEXT DEFAULT 'indigo',
            parentId TEXT REFERENCES positions(id) ON DELETE SET NULL,
            level INTEGER DEFAULT 1,
            orderIndex INTEGER DEFAULT 0,
            createdAt TEXT NOT NULL
          );
          INSERT INTO positions_migrated (id, title, description, color, parentId, level, orderIndex, createdAt)
          SELECT id, title, description, color, parentId, level, orderIndex, createdAt FROM positions;
          DROP TABLE positions;
          ALTER TABLE positions_migrated RENAME TO positions;
        `);
      });
      migratePosTx();
    }
  } catch (e) {
    console.warn('Warning during positions non-unique title migration:', e);
  }

  try {
    seedInitialData();
  } catch (err) {
    console.warn('Warning during seedInitialData:', err);
  } finally {
    try {
      rawDb.exec('PRAGMA foreign_keys = ON;');
    } catch (e) {}
  }
}

function seedInitialData() {
  const now = new Date().toISOString();

  // 1. Seed & Synchronize Full Entity-Based CRUD Permissions Tree
  const isFirstCrudMigration = !db.prepare("SELECT 1 FROM permissions WHERE code = 'projects.view'").get();
  const isProjectListMigration = !db.prepare("SELECT 1 FROM permissions WHERE code = 'project_list.view'").get();
  const isLiveStatusMigration = !db.prepare("SELECT 1 FROM permissions WHERE code = 'workflow.live_status.view'").get();
  const isFormsPermMigration = !db.prepare("SELECT 1 FROM permissions WHERE code = 'forms.view'").get();

  const permissionsData: Array<[string, string, string, string, string | null, string, number]> = [
    // Entity 1: کارتابل گردش کار و پروژه‌ها
    ['p-12', 'projects', 'کارتابل گردش کار و پروژه‌ها', 'کارتابل', null, 'کنترل کارتابل گردش کار، ثبت پروژه، انجام گردش کار پروژه‌ها، ویرایش و تصویب نهایی', 0],
    ['p-29', 'projects.view', 'نمایش پروژه‌های کارتابل گردش کار', 'کارتابل', 'projects', 'مشاهده پروژه‌های مرتبط با کاربر در کارتابل گردش کار', 0],
    ['p-57', 'projects.cartable.view', 'نمایش فقط پروژه‌های کارتابل من', 'کارتابل', 'projects', 'کاربر فقط پروژه‌هایی را می‌بیند که هم‌اکنون در گردش کار به نوبت او ارجاع شده است', 0],
    ['p-14', 'projects.create', 'ثبت پروژه جدید', 'کارتابل', 'projects', 'تعریف پروژه جدید و ارسال به گردش کار و کارتابل', 0],
    ['p-75', 'projects.workflow.forward', 'انجام گردش کار پروژه‌ها (تایید و ارجاع پروژه)', 'کارتابل', 'projects', 'امکان تایید، اصلاح، رد و ارجاع مراحل گردش کار روی پروژه‌ها در کارتابل گردش کار', 0],
    ['p-15', 'projects.edit', 'ویرایش پروژه و فایل‌ها', 'کارتابل', 'projects', 'ویرایش مشخصات، بودجه و مدیریت فایل‌های پیوست پروژه', 0],
    ['p-16', 'projects.delete', 'حذف پروژه', 'کارتابل', 'projects', 'حذف کامل پروژه و سوابق آن از سامانه', 1],
    ['p-17', 'projects.finalize', 'تصویب نهایی و صدور ابلاغیه', 'کارتابل', 'projects', 'خاتمه گردش کار و صدور مصوبه رسمی شورا', 1],
    ['p-56', 'projects.manual_approve', 'تایید نهایی دستی (خارج از گردش کار)', 'کارتابل', 'projects', 'امکان تایید نهایی دستی پروژه بدون طی مراحل گردش کار (به طور پیش‌فرض حتی برای مدیران غیرفعال است)', 1],
    ['p-64', 'projects.edit_workflow_vote', 'امکان ویرایش رای در کارتابل', 'کارتابل', 'projects', 'در صورت نداشتن این دسترسی، کاربر پس از ثبت رای در مراحل گردش کار، پرونده در کارتابلش می‌ماند اما امکان تغییر یا ویرایش رای خود را ندارد (به‌طور پیش‌فرض غیرفعال است)', 0],

    // Entity 1.5: فهرست پروژه‌ها (نمای کل پروژه‌های سامانه)
    ['p-58', 'project_list', 'فهرست پروژه‌ها (نمای کل پروژه‌ها)', 'فهرست پروژه‌ها', null, 'دسترسی به بخش فهرست پروژه‌ها در سایدبار برای مشاهده و مدیریت همه پروژه‌های سامانه', 0],
    ['p-59', 'project_list.view', 'نمایش فهرست کامل پروژه‌ها', 'فهرست پروژه‌ها', 'project_list', 'مشاهده بخش فهرست پروژه‌ها و دسترسی به لیست تمام پروژه‌های سامانه', 0],
    ['p-60', 'project_list.create', 'ثبت پروژه جدید در فهرست', 'فهرست پروژه‌ها', 'project_list', 'امکان ثبت پروژه جدید از طریق بخش فهرست پروژه‌ها', 0],
    ['p-61', 'project_list.edit', 'ویرایش پروژه در فهرست', 'فهرست پروژه‌ها', 'project_list', 'امکان ویرایش مشخصات و فایل‌های پیوست پروژه‌ها از بخش فهرست پروژه‌ها', 0],
    ['p-62', 'project_list.delete', 'حذف پروژه از فهرست', 'فهرست پروژه‌ها', 'project_list', 'امکان حذف کامل پروژه از بخش فهرست پروژه‌ها', 1],

    // Entity 2: فیلدهای پویا و ویژگی‌های پروژه
    ['p-30', 'fields', 'فیلدهای پویای پروژه', 'فیلدهای پویا', null, 'مدیریت فیلدها و ویژگی‌های سلسله‌مراتبی فرم پروژه', 0],
    ['p-31', 'projects.fields.view', 'نمایش فیلدهای پویا', 'فیلدهای پویا', 'fields', 'مشاهده لیست و درخت ویژگی‌های فیلدهای پروژه', 0],
    ['p-32', 'projects.fields.create', 'ثبت فیلد یا ویژگی جدید', 'فیلدهای پویا', 'fields', 'افزودن فیلد جدید و زیرویژگی برای پروژه‌ها', 0],
    ['p-33', 'projects.fields.edit', 'ویرایش و چیدمان درختی فیلدها', 'فیلدهای پویا', 'fields', 'ویرایش مشخصات و جابجایی درختی فیلدها با درگ‌اند‌دراپ', 0],
    ['p-34', 'projects.fields.delete', 'حذف فیلد پویا', 'فیلدهای پویا', 'fields', 'حذف فیلدهای پویا از فرم پروژه', 1],

    // Entity 3: ساختارهای سازمانی
    ['p-35', 'structures', 'ساختارهای سازمانی', 'ساختارهای سازمانی', null, 'تعریف ساختارها و چیدمان درختی سمت‌ها در هر ساختار', 0],
    ['p-36', 'structures.view', 'نمایش ساختارهای سازمانی', 'ساختارهای سازمانی', 'structures', 'مشاهده ساختارها، چارت درختی و نفرات منتصب', 0],
    ['p-37', 'structures.create', 'ثبت ساختار و افزودن سمت', 'ساختارهای سازمانی', 'structures', 'ایجاد ساختار جدید و افزودن سمت به ساختار', 0],
    ['p-38', 'structures.edit', 'ویرایش ساختار، چیدمان و انتصاب نفرات', 'ساختارهای سازمانی', 'structures', 'ویرایش مشخصات، جابجایی درگ‌اند‌دراپ و انتصاب کاربران', 0],
    ['p-39', 'structures.delete', 'حذف ساختار یا گره از ساختار', 'ساختارهای سازمانی', 'structures', 'حذف ساختار سازمانی یا حذف سمت از درخت ساختار', 1],

    // Entity 4: سمت‌های سازمانی (چارت کلان)
    ['p-8', 'org', 'سمت‌های سازمانی و چارت کلان', 'سمت‌های سازمانی', null, 'مدیریت کتابخانه سمت‌های سازمانی و سلسله‌مراتب شورا', 0],
    ['p-9', 'org.positions.view', 'نمایش سمت‌ها و چارت سازمانی', 'سمت‌های سازمانی', 'org', 'مشاهده لیست سمت‌ها، چارت درختی و پرسنل هر سمت', 0],
    ['p-40', 'org.positions.create', 'ثبت سمت سازمانی جدید', 'سمت‌های سازمانی', 'org', 'ایجاد سمت و گره جدید در چارت سازمانی', 0],
    ['p-41', 'org.positions.edit', 'ویرایش سمت و جایگاه درختی', 'سمت‌های سازمانی', 'org', 'تغییر عنوان، شرح وظایف و سمت والد', 0],
    ['p-42', 'org.positions.delete', 'حذف سمت سازمانی', 'سمت‌های سازمانی', 'org', 'حذف سمت از چارت سازمانی', 1],
    ['p-11', 'org.positions.assign', 'انتصاب کاربران به سمت‌ها', 'سمت‌های سازمانی', 'org', 'انتصاب و جابجایی کاربران در سمت‌های شورا و ساختارها', 0],

    // Entity 5: گردش کار و ارجاعات
    ['p-18', 'workflow', 'گردش کار و ارجاعات', 'گردش کار', null, 'طراحی و اجرای فرآیندهای گردش کار روی پروژه‌ها', 0],
    ['p-43', 'workflow.view', 'نمایش فرآیندهای گردش کار', 'گردش کار', 'workflow', 'مشاهده مراحل، شروط و مسیرهای گردش کار تعریف‌شده', 0],
    ['p-44', 'workflow.create', 'ثبت و طراحی گردش کار جدید', 'گردش کار', 'workflow', 'ایجاد فرآیند گردش کار جدید با طراح بصری', 0],
    ['p-45', 'workflow.edit', 'ویرایش گردش کار و مراحل', 'گردش کار', 'workflow', 'ویرایش گام‌ها، شروط تایید/رد و تعیین گردش کار پیش‌فرض', 0],
    ['p-46', 'workflow.delete', 'حذف گردش کار', 'گردش کار', 'workflow', 'حذف فرآیند گردش کار از سامانه', 1],
    ['p-20', 'workflow.forward', 'انجام گردش کار (تایید و ارجاع در کارتابل گردش کار)', 'گردش کار', 'workflow', 'انجام مراحل کارتابل گردش کار (برای کاربران بدون دسترسی پروژه، فقط گردش کار فرم‌ها در کارتابل نمایش داده می‌شود)', 0],
    ['p-21', 'workflow.history.view', 'دیدن تاریخچه کامل انتخاب‌ها و توضیحات افراد', 'گردش کار', 'workflow', 'مشاهده کامل تاریخچه زمانی انتخاب‌ها، رای‌ها و توضیحات تمام افراد در همه مراحل گردش کار', 0],
    ['p-63', 'workflow.live_status.view', 'دیدن وضعیت لحظه‌ای افراد در مراحل کارتابل', 'گردش کار', 'workflow', 'مشاهده اینکه هم‌اکنون پرونده در کارتابل چه کسانی است، چه کسانی اقدام کرده‌اند و چه کسانی در انتظار اقدام هستند', 0],

    // Entity 6: کاربران و سطوح دسترسی
    ['p-1', 'system', 'کاربران و سطوح دسترسی', 'کاربران و امنیت', null, 'مدیریت حساب‌های کاربری، رمز عبور و ماتریس دسترسی‌ها', 1],
    ['p-2', 'system.users.view', 'نمایش لیست کاربران و پروفایل‌ها', 'کاربران و امنیت', 'system', 'مشاهده فهرست اعضا، سمت‌ها و اطلاعات تماس', 0],
    ['p-3', 'system.users.create', 'ثبت کاربر جدید', 'کاربران و امنیت', 'system', 'ایجاد حساب کاربری جدید با شناسه و سمت', 0],
    ['p-4', 'system.users.edit', 'ویرایش کاربران و درخواست‌های رمز', 'کاربران و امنیت', 'system', 'ویرایش مشخصات کاربران و تایید/رد درخواست تغییر رمز', 0],
    ['p-5', 'system.users.delete', 'حذف حساب کاربر', 'کاربران و امنیت', 'system', 'حذف کامل حساب کاربری از سامانه', 1],
    ['p-6', 'system.users.assign_admin', 'اعطای نقش مدیر ارشد به کاربر', 'کاربران و امنیت', 'system', 'ارتقای کاربر به سطح مدیرکل با دسترسی نامحدود', 1],
    ['p-7', 'system.permissions.manage', 'تنظیم ماتریس سطح دسترسی‌ها', 'کاربران و امنیت', 'system', 'ویرایش مجوزهای اختصاصی کاربران و سمت‌ها', 1],

    // Entity 7: تنظیمات سامانه و برندینگ
    ['p-47', 'settings', 'تنظیمات سامانه و ظاهر', 'تنظیمات سامانه', null, 'تنظیم مهلت ارزیابی، سقف حجم فایل و برندینگ صفحه ورود', 0],
    ['p-48', 'settings.view', 'نمایش تنظیمات سامانه', 'تنظیمات سامانه', 'settings', 'مشاهده تنظیمات مهلت، آپلود و ظاهر سامانه', 0],
    ['p-49', 'settings.edit', 'ویرایش تنظیمات سامانه و برندینگ', 'تنظیمات سامانه', 'settings', 'تغییر سیاست‌های مهلت، سقف فایل و لوگوی ورود', 1],

    // Entity 8: سامانه پیامک و شرط‌های اطلاع‌رسانی
    ['p-50', 'sms', 'سامانه پیامک و شرط‌های اطلاع‌رسانی', 'موتور پیامک', null, 'پیکربندی درگاه پیامک، شرط‌های ارسال خودکار و گزارش‌ها', 0],
    ['p-51', 'sms.rules.view', 'نمایش شرط‌ها و لاگ پیامک‌ها', 'موتور پیامک', 'sms', 'مشاهده شرط‌های پیامکی، تنظیمات درگاه و تاریخچه ارسال‌ها', 0],
    ['p-52', 'sms.rules.create', 'ثبت شرط پیامک جدید و ارسال تست', 'موتور پیامک', 'sms', 'تعریف شرط‌های ارسال خودکار پیامک و آزمایش وب‌سرویس', 0],
    ['p-53', 'sms.rules.edit', 'ویرایش و فعال‌سازی شرط‌های پیامک', 'موتور پیامک', 'sms', 'ویرایش، تغییر وضعیت و تنظیم وب‌سرویس پیامک', 0],
    ['p-54', 'sms.rules.delete', 'حذف شرط پیامک', 'موتور پیامک', 'sms', 'حذف شرط ارسال خودکار پیامک', 1],

    // Entity 9: رای‌گیری و نظارت شورا
    ['p-22', 'voting', 'رای‌گیری و نظارت شورا', 'آرا و کارتابل', null, 'ثبت رای تخصصی و مشاهده آرای محرمانه اعضا', 0],
    ['p-23', 'voting.cast', 'ثبت و ویرایش رای تخصصی', 'آرا و کارتابل', 'voting', 'ثبت رای موافق، مخالف یا نیاز به اصلاح در کارتابل', 0],
    ['p-24', 'voting.confidential.view_all', 'نمایش محرمانه آرای تمام اعضا', 'آرا و کارتابل', 'voting', 'مشاهده تفصیلی و محرمانه رای همه اعضای شورا', 1],

    // Entity 10: ارتباطات و تالار گفتگو
    ['p-25', 'chat', 'گفتگوی شورا و پیام‌رسان', 'ارتباطات', null, 'مشاهده تالار گفتگو و ارسال پیام گروهی یا خصوصی', 0],
    ['p-55', 'chat.view', 'نمایش تالار گفتگو و پیام‌ها', 'ارتباطات', 'chat', 'مشاهده تاریخچه پیام‌های گروهی و خصوصی شورا', 0],
    ['p-26', 'chat.group.send', 'ارسال پیام در گروه عمومی شورا', 'ارتباطات', 'chat', 'ثبت پیام جدید در گفتگوی گروهی اعضا', 0],
    ['p-27', 'chat.direct.send', 'ارسال پیام خصوصی (پی‌وی)', 'ارتباطات', 'chat', 'ارسال پیام دو نفره به اعضای شورا و مدیران', 0],

    // Entity 11: فرم‌ها و فرم‌ساز پویا
    ['p-65', 'forms', 'فرم‌ها و فرم‌ساز', 'فرم‌ها و فرم‌ساز', null, 'ایجاد فرم، ثبت فرم توسط کاربران، کارتابل فرم‌ها و مدیریت فرم‌های ثبت‌شده', 0],
    ['p-66', 'forms.view', 'مشاهده فهرست و باز کردن فقط فرم‌های ثبت‌شده توسط خودش', 'فرم‌ها و فرم‌ساز', 'forms', 'کاربر فقط در فرم‌های مجاز خود می‌تواند فهرست رکوردهایی را که خودش ثبت کرده ببیند و آن‌ها را باز کند (بدون مشاهده ثبت‌های سایر کاربران)', 0],
    ['p-72', 'forms.create', 'ایجاد فرم جدید (طراحی فرم در فرم‌ساز)', 'فرم‌ها و فرم‌ساز', 'forms', 'امکان ساخت فرم جدید با فیلدها و گردش کار دلخواه در بخش فرم‌ساز (بدون نیاز به دسترسی ویرایش/حذف سایر قالب‌ها)', 0],
    ['p-67', 'forms.submit', 'ثبت و پر کردن فرم', 'فرم‌ها و فرم‌ساز', 'forms', 'تکمیل و ارسال فرم‌های فعال مجاز تعریف‌شده در سامانه به گردش کار', 0],
    ['p-68', 'forms.manage', 'مدیریت کامل، ویرایش و حذف قالب‌های فرم‌ساز', 'فرم‌ها و فرم‌ساز', 'forms', 'مدیریت کامل بخش فرم‌ساز شامل ویرایش، فعال/غیرفعال‌سازی و حذف تمام قالب‌های فرم', 0],
    ['p-69', 'forms.view_all', 'مشاهده ثبت‌های همه کاربران (همه رکوردها)', 'فرم‌ها و فرم‌ساز', 'forms', 'کاربر در فرم‌های مجاز، رکوردهای ثبت‌شده توسط همه کاربران را نیز می‌بیند و می‌تواند باز کند (دسترسی مجزا از مشاهده ثبت‌های خودش)', 0],
    ['p-70', 'forms.edit', 'ویرایش فرم‌های ثبت‌شده', 'فرم‌ها و فرم‌ساز', 'forms', 'ویرایش اطلاعات و پیوست‌های فرم‌های ثبت‌شده', 0],
    ['p-71', 'forms.delete', 'حذف فرم‌های ثبت‌شده', 'فرم‌ها و فرم‌ساز', 'forms', 'حذف فرم‌های ثبت‌شده از سامانه', 1],
    ['p-73', 'forms.cartable_approve', 'فقط مشاهده و تایید فرم در کارتابل (گردش کار)', 'فرم‌ها و فرم‌ساز', 'forms', 'کاربر فقط زمانی که فرمی در گردش کار به سمت یا نام او بیاید آن را در کارتابل می‌بیند و پس از تایید/اقدام از کارتابلش خارج می‌شود (بدون دسترسی به بخش فرم‌ها و فرم‌ساز)', 0],

    // Entity 12: دسترسی موردی به فرم‌های خاص
    ['p-74', 'specific_forms', 'دسترسی موردی به فرم‌های خاص', 'دسترسی به فرم‌های خاص', null, 'تعیین دقیق فرم‌هایی که کاربر یا گروه می‌تواند مشاهده یا ثبت کند (در صورت انتخاب‌شدن فرم‌های خاص، دسترسی فقط به همان فرم‌ها محدود می‌شود)', 0],
  ];

  // Upsert all canonical permissions cleanly without breaking foreign keys
  const upsertPerm = db.prepare(`
    INSERT INTO permissions (id, code, title, category, parentCode, description, isDanger)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(code) DO UPDATE SET
      title = excluded.title,
      category = excluded.category,
      parentCode = excluded.parentCode,
      description = excluded.description,
      isDanger = excluded.isDanger
  `);
  for (const p of permissionsData) {
    upsertPerm.run(...p);
  }

  // Migrate legacy monolithic `.manage` grants to granular CRUD codes before removing legacy rows
  const legacyMigrations: Array<[string, string[]]> = [
    ['projects.fields.manage', ['fields', 'projects.fields.view', 'projects.fields.create', 'projects.fields.edit', 'projects.fields.delete']],
    ['system.structures.manage', ['structures', 'structures.view', 'structures.create', 'structures.edit', 'structures.delete']],
    ['org.positions.manage', ['org', 'org.positions.view', 'org.positions.create', 'org.positions.edit', 'org.positions.delete']],
    ['workflow.definitions.manage', ['workflow', 'workflow.view', 'workflow.create', 'workflow.edit', 'workflow.delete']],
  ];

  for (const [legacyCode, targetCodes] of legacyMigrations) {
    const posHolders = db.prepare('SELECT positionId FROM position_permissions WHERE permissionCode = ?').all(legacyCode) as { positionId: string }[];
    for (const h of posHolders) {
      for (const tc of targetCodes) {
        db.prepare('INSERT OR IGNORE INTO position_permissions (positionId, permissionCode) VALUES (?, ?)').run(h.positionId, tc);
      }
    }
    const userHolders = db.prepare('SELECT userId FROM user_permissions WHERE permissionCode = ?').all(legacyCode) as { userId: string }[];
    for (const h of userHolders) {
      for (const tc of targetCodes) {
        db.prepare('INSERT OR IGNORE INTO user_permissions (userId, permissionCode) VALUES (?, ?)').run(h.userId, tc);
      }
    }
    db.prepare('DELETE FROM position_permissions WHERE permissionCode = ?').run(legacyCode);
    db.prepare('DELETE FROM user_permissions WHERE permissionCode = ?').run(legacyCode);
    db.prepare('DELETE FROM permissions WHERE code = ?').run(legacyCode);
  }

  // 2. Seed Tree-structured Positions (چارت سازمانی درختی شورا)
  // Use INSERT OR IGNORE so existing positions are kept intact, while missing standard positions are safely created
  const insertPos = db.prepare(`
    INSERT OR IGNORE INTO positions (id, title, description, color, parentId, level, orderIndex, createdAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  // Level 1: Root
  insertPos.run('pos-root', 'ریاست عالیه شورا و مدیرکل', 'راهبری کلان، تنفیذ مصوبات نهایی و نظارت عالیه', 'rose', null, 1, 1, now);

  // Level 2: Directors / Secretaries
  insertPos.run('pos-1', 'دبیر شورا و مدیر جلسه', 'مدیریت ثبت پروژه‌ها، هدایت جلسات و پیگیری گردش کار', 'indigo', 'pos-root', 2, 1, now);
  insertPos.run('pos-dept-prod', 'مدیریت گروه تولید و برنامه‌ریزی', 'هماهنگی امور اجرایی، صحنه، فنی و لجستیک تولید', 'cyan', 'pos-root', 2, 2, now);
  insertPos.run('pos-dept-eval', 'مدیریت نظارت، کیفی و برآورد', 'ارزیابی محتوایی، بودجه و تطبیق استانداردها', 'emerald', 'pos-root', 2, 3, now);

  // Level 3: Specialists under Production Dept
  insertPos.run('pos-3', 'مدیر فنی و تصویربرداری', 'ارزیابی تجهیزات، عوامل فنی و نیازهای استودیو', 'cyan', 'pos-dept-prod', 3, 1, now);
  insertPos.run('pos-4', 'مدیر تولید و هماهنگی صحنه', 'برنامه‌ریزی اجرایی، عوامل صحنه، لوکیشن و زمان‌بندی', 'purple', 'pos-dept-prod', 3, 2, now);

  // Level 3: Specialists under Evaluation Dept
  insertPos.run('pos-2', 'ناظر کیفی و محتوایی', 'بررسی فیلم‌نامه، چارچوب محتوایی و انطباق با سیاست‌ها', 'emerald', 'pos-dept-eval', 3, 1, now);
  insertPos.run('pos-5', 'کارشناس برآورد و مالی', 'کنترل بودجه، دستمزدها و هزینه‌های عوامل تولید', 'amber', 'pos-dept-eval', 3, 2, now);

  // Auxiliary Organizational Positions for structures
  insertPos.run('pos-fin', 'مدیر امور مالی و بودجه', 'مسئول تایید و کنترل بودجه، تراکنش‌ها و هزینه‌ها در ساختارهای مختلف', 'amber', null, 1, 0, now);
  insertPos.run('pos-admin-affairs', 'مدیر امور اداری و پرسنلی', 'رسیدگی به امور کارکنان، مرخصی‌ها، احکام و رفاهیات', 'blue', null, 1, 0, now);
  insertPos.run('pos-mission-lead', 'سرپرست ماموریت‌ها و اعزام', 'برنامه‌ریزی، تایید و هماهنگی ماموریت‌های کاری و لجستیک', 'purple', null, 1, 0, now);

  // Assign permissions to positions on initial seed or first CRUD migration
  const posPermCount = (db.prepare('SELECT count(*) as count FROM position_permissions').get() as any).count;
  const existingPositions = (db.prepare('SELECT id FROM positions').all() as { id: string }[]).map(p => p.id);
  const existingPosSet = new Set(existingPositions);
  const allPerms = db.prepare('SELECT code FROM permissions').all() as { code: string }[];
  const insertPosPerm = db.prepare('INSERT OR IGNORE INTO position_permissions (positionId, permissionCode) VALUES (?, ?)');

  if (posPermCount === 0 || isFirstCrudMigration) {
    // Admin positions (pos-1 and pos-root) get standard permissions (never explicit-only overrides like projects.manual_approve)
    for (const p of allPerms) {
      if (p.code === 'projects.manual_approve' || p.code === 'projects.edit_workflow_vote') continue;
      if (existingPosSet.has('pos-1')) {
        try { insertPosPerm.run('pos-1', p.code); } catch (e) {}
      }
      if (existingPosSet.has('pos-root')) {
        try { insertPosPerm.run('pos-root', p.code); } catch (e) {}
      }
    }

    // Standard Council Positions get view, voting, chat, and workflow forward permissions
    const councilPerms = [
      'projects',
      'projects.view',
      'fields',
      'projects.fields.view',
      'structures',
      'structures.view',
      'system',
      'system.users.view',
      'org',
      'org.positions.view',
      'workflow',
      'workflow.view',
      'workflow.forward',
      'workflow.history.view',
      'workflow.live_status.view',
      'voting',
      'voting.cast',
      'chat',
      'chat.view',
      'chat.group.send',
      'chat.direct.send',
    ];

    const councilPosIds = ['pos-2', 'pos-3', 'pos-4', 'pos-5', 'pos-dept-prod', 'pos-dept-eval'];
    for (const posId of councilPosIds) {
      if (existingPosSet.has(posId)) {
        for (const pCode of councilPerms) {
          try { insertPosPerm.run(posId, pCode); } catch (e) {}
        }
      }
    }

      if (isFirstCrudMigration) {
        const voterPositions = db.prepare("SELECT DISTINCT positionId FROM position_permissions WHERE permissionCode IN ('voting.cast', 'chat.group.send')").all() as { positionId: string }[];
        for (const vp of voterPositions) {
          for (const viewCode of ['projects', 'projects.view', 'chat', 'chat.view']) {
            try { insertPosPerm.run(vp.positionId, viewCode); } catch (e) {}
          }
        }
      }
    }

  // One-time migration for project_list permissions: grant full project_list CRUD to admin positions & existing admin users
  if (isProjectListMigration) {
    const projectListCodes = ['project_list', 'project_list.view', 'project_list.create', 'project_list.edit', 'project_list.delete'];
    for (const posId of ['pos-1', 'pos-root']) {
      if (existingPosSet.has(posId)) {
        for (const code of projectListCodes) {
          try { insertPosPerm.run(posId, code); } catch (e) {}
        }
      }
    }
    try {
      const existingAdmins = db.prepare("SELECT id FROM users WHERE role = 'ADMIN'").all() as { id: string }[];
      const insertUsrPerm = db.prepare('INSERT OR IGNORE INTO user_permissions (userId, permissionCode) VALUES (?, ?)');
      for (const adm of existingAdmins) {
        for (const code of projectListCodes) {
          try { insertUsrPerm.run(adm.id, code); } catch (e) {}
        }
      }
    } catch (e) {}
  }

  // One-time migration for workflow.live_status.view: grant to admin positions & existing admin users
  if (isLiveStatusMigration) {
    for (const posId of ['pos-1', 'pos-root']) {
      if (existingPosSet.has(posId)) {
        try { insertPosPerm.run(posId, 'workflow.live_status.view'); } catch (e) {}
      }
    }
    try {
      const existingAdmins = db.prepare("SELECT id FROM users WHERE role = 'ADMIN'").all() as { id: string }[];
      const insertUsrPerm = db.prepare('INSERT OR IGNORE INTO user_permissions (userId, permissionCode) VALUES (?, ?)');
      for (const adm of existingAdmins) {
        try { insertUsrPerm.run(adm.id, 'workflow.live_status.view'); } catch (e) {}
      }
    } catch (e) {}
  }

  // One-time additive migration for Forms & Form Builder permissions
  if (isFormsPermMigration) {
    const allFormsCodes = [
      'forms',
      'forms.view',
      'forms.create',
      'forms.submit',
      'forms.manage',
      'forms.view_all',
      'forms.edit',
      'forms.delete',
      'forms.cartable_approve',
    ];
    const basicFormsCodes = ['forms', 'forms.view', 'forms.submit'];
    for (const posId of ['pos-1', 'pos-root']) {
      if (existingPosSet.has(posId)) {
        for (const code of allFormsCodes) {
          try { insertPosPerm.run(posId, code); } catch (e) {}
        }
      }
    }
    for (const posId of ['pos-2', 'pos-3', 'pos-4', 'pos-5', 'pos-dept-prod', 'pos-dept-eval']) {
      if (existingPosSet.has(posId)) {
        for (const code of basicFormsCodes) {
          try { insertPosPerm.run(posId, code); } catch (e) {}
        }
      }
    }
    try {
      const existingAdmins = db.prepare("SELECT id FROM users WHERE role = 'ADMIN'").all() as { id: string }[];
      const insertUsrPerm = db.prepare('INSERT OR IGNORE INTO user_permissions (userId, permissionCode) VALUES (?, ?)');
      for (const adm of existingAdmins) {
        for (const code of allFormsCodes) {
          try { insertUsrPerm.run(adm.id, code); } catch (e) {}
        }
      }
      const subRow = db.prepare("SELECT id FROM users WHERE username = 'karbar'").get() as { id: string } | undefined;
      if (subRow) {
        for (const code of basicFormsCodes) {
          try { insertUsrPerm.run(subRow.id, code); } catch (e) {}
        }
      }
      const insertSpp = db.prepare('INSERT OR IGNORE INTO structure_position_permissions (structurePositionId, permissionCode) VALUES (?, ?)');
      if (db.prepare("SELECT 1 FROM structure_positions WHERE id = 'sp-org-root'").get()) {
        for (const code of allFormsCodes) {
          try { insertSpp.run('sp-org-root', code); } catch (e) {}
        }
      }
    } catch (e) {}
  }

  // One-time additive migration for granular form permissions (forms.create + forms.cartable_approve)
  try {
    const isGranularFormsMigrated = db
      .prepare("SELECT 1 FROM system_settings WHERE key = 'migrated_forms_granular_v1'")
      .get();
    if (!isGranularFormsMigrated) {
      const adminGranularCodes = ['forms.create', 'forms.cartable_approve'];
      for (const posId of ['pos-1', 'pos-root']) {
        if (existingPosSet.has(posId)) {
          for (const code of adminGranularCodes) {
            try { insertPosPerm.run(posId, code); } catch (e) {}
          }
        }
      }
      const insertUsrPerm = db.prepare('INSERT OR IGNORE INTO user_permissions (userId, permissionCode) VALUES (?, ?)');
      const existingAdmins = db.prepare("SELECT id FROM users WHERE role = 'ADMIN'").all() as { id: string }[];
      for (const adm of existingAdmins) {
        for (const code of adminGranularCodes) {
          try { insertUsrPerm.run(adm.id, code); } catch (e) {}
        }
      }
      const insertSpp = db.prepare('INSERT OR IGNORE INTO structure_position_permissions (structurePositionId, permissionCode) VALUES (?, ?)');
      if (db.prepare("SELECT 1 FROM structure_positions WHERE id = 'sp-org-root'").get()) {
        for (const code of adminGranularCodes) {
          try { insertSpp.run('sp-org-root', code); } catch (e) {}
        }
      }

      // Anyone who already held forms.manage gets forms.create automatically (preserving existing managers)
      const manageUsers = db
        .prepare("SELECT userId FROM user_permissions WHERE permissionCode = 'forms.manage'")
        .all() as Array<{ userId: string }>;
      for (const r of manageUsers) {
        try { insertUsrPerm.run(r.userId, 'forms.create'); } catch (e) {}
      }
      const manageGroups = db
        .prepare("SELECT groupId FROM group_permissions WHERE permissionCode = 'forms.manage'")
        .all() as Array<{ groupId: string }>;
      const insertGrpPerm = db.prepare('INSERT OR IGNORE INTO group_permissions (groupId, permissionCode) VALUES (?, ?)');
      for (const r of manageGroups) {
        try { insertGrpPerm.run(r.groupId, 'forms.create'); } catch (e) {}
      }
      const managePos = db
        .prepare("SELECT positionId FROM position_permissions WHERE permissionCode = 'forms.manage'")
        .all() as Array<{ positionId: string }>;
      for (const r of managePos) {
        try { insertPosPerm.run(r.positionId, 'forms.create'); } catch (e) {}
      }
      const manageSp = db
        .prepare("SELECT structurePositionId FROM structure_position_permissions WHERE permissionCode = 'forms.manage'")
        .all() as Array<{ structurePositionId: string }>;
      for (const r of manageSp) {
        try { insertSpp.run(r.structurePositionId, 'forms.create'); } catch (e) {}
      }

      db.prepare(`
        INSERT OR REPLACE INTO system_settings (key, value, description, updatedAt)
        VALUES ('migrated_forms_granular_v1', '1', 'پرچم مهاجرت مجوزهای تفکیک‌شده فرم‌ساز', ?)
      `).run(now);
    }
  } catch (e) {}

  // One-time additive migration for explicit project workflow permission (`projects.workflow.forward`)
  try {
    const isPrjWfMigrated = db
      .prepare("SELECT 1 FROM system_settings WHERE key = 'migrated_projects_workflow_perm_v1'")
      .get();
    if (!isPrjWfMigrated) {
      const insertUsrPerm = db.prepare('INSERT OR IGNORE INTO user_permissions (userId, permissionCode) VALUES (?, ?)');
      const insertGrpPerm = db.prepare('INSERT OR IGNORE INTO group_permissions (groupId, permissionCode) VALUES (?, ?)');
      const insertSpp = db.prepare('INSERT OR IGNORE INTO structure_position_permissions (structurePositionId, permissionCode) VALUES (?, ?)');

      for (const posId of ['pos-1', 'pos-root']) {
        if (existingPosSet.has(posId)) {
          try { insertPosPerm.run(posId, 'projects.workflow.forward'); } catch (e) {}
        }
      }
      const existingAdmins = db.prepare("SELECT id FROM users WHERE role = 'ADMIN'").all() as { id: string }[];
      for (const adm of existingAdmins) {
        try { insertUsrPerm.run(adm.id, 'projects.workflow.forward'); } catch (e) {}
      }
      if (db.prepare("SELECT 1 FROM structure_positions WHERE id = 'sp-org-root'").get()) {
        try { insertSpp.run('sp-org-root', 'projects.workflow.forward'); } catch (e) {}
      }

      const projectPermClause = "('projects.view', 'projects.cartable.view', 'projects.create', 'project_list.view', 'voting.cast')";
      const wfUsers = db.prepare(`
        SELECT DISTINCT u1.userId FROM user_permissions u1
        WHERE u1.permissionCode = 'workflow.forward'
          AND EXISTS (SELECT 1 FROM user_permissions u2 WHERE u2.userId = u1.userId AND u2.permissionCode IN ${projectPermClause})
      `).all() as Array<{ userId: string }>;
      for (const r of wfUsers) {
        try { insertUsrPerm.run(r.userId, 'projects.workflow.forward'); } catch (e) {}
      }

      const wfGroups = db.prepare(`
        SELECT DISTINCT g1.groupId FROM group_permissions g1
        WHERE g1.permissionCode = 'workflow.forward'
          AND EXISTS (SELECT 1 FROM group_permissions g2 WHERE g2.groupId = g1.groupId AND g2.permissionCode IN ${projectPermClause})
      `).all() as Array<{ groupId: string }>;
      for (const r of wfGroups) {
        try { insertGrpPerm.run(r.groupId, 'projects.workflow.forward'); } catch (e) {}
      }

      const wfPositions = db.prepare(`
        SELECT DISTINCT p1.positionId FROM position_permissions p1
        WHERE p1.permissionCode = 'workflow.forward'
          AND EXISTS (SELECT 1 FROM position_permissions p2 WHERE p2.positionId = p1.positionId AND p2.permissionCode IN ${projectPermClause})
      `).all() as Array<{ positionId: string }>;
      for (const r of wfPositions) {
        try { insertPosPerm.run(r.positionId, 'projects.workflow.forward'); } catch (e) {}
      }

      const wfSps = db.prepare(`
        SELECT DISTINCT s1.structurePositionId FROM structure_position_permissions s1
        WHERE s1.permissionCode = 'workflow.forward'
          AND EXISTS (SELECT 1 FROM structure_position_permissions s2 WHERE s2.structurePositionId = s1.structurePositionId AND s2.permissionCode IN ${projectPermClause})
      `).all() as Array<{ structurePositionId: string }>;
      for (const r of wfSps) {
        try { insertSpp.run(r.structurePositionId, 'projects.workflow.forward'); } catch (e) {}
      }

      db.prepare(`
        INSERT OR REPLACE INTO system_settings (key, value, description, updatedAt)
        VALUES ('migrated_projects_workflow_perm_v1', '1', 'پرچم مهاجرت مجوز انجام گردش کار پروژه‌ها', ?)
      `).run(now);
    }
  } catch (e) {}

  // Synchronize per-form permission entries (`form_access.<formId>`) for all existing custom forms
  try {
    syncAllCustomFormPermissions();
  } catch (e) {}

  // 3. Seed Users
  const userCount = (db.prepare('SELECT count(*) as count FROM users').get() as any).count;
  if (userCount === 0) {
    const insertUser = db.prepare(`
      INSERT INTO users (id, username, password, name, role, positionId, avatar, phone, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    insertUser.run('usr-admin', 'admin', 'admin123', 'مهندس علیرضا علوی', 'ADMIN', 'pos-1', generateOfflineAvatarSvg('مهندس علیرضا علوی', 'usr-admin'), '09121112233', now);
    insertUser.run('usr-rezaei', 'rezaei', '123456', 'دکتر فاطمه رضایی', 'COUNCIL', 'pos-2', generateOfflineAvatarSvg('دکتر فاطمه رضایی', 'usr-rezaei'), '09122223344', now);
    insertUser.run('usr-tehrani', 'tehrani', '123456', 'مهندس سهراب تهرانی', 'COUNCIL', 'pos-3', generateOfflineAvatarSvg('مهندس سهراب تهرانی', 'usr-tehrani'), '09123334455', now);
    insertUser.run('usr-moradi', 'moradi', '123456', 'پیمان مرادی', 'COUNCIL', 'pos-4', generateOfflineAvatarSvg('پیمان مرادی', 'usr-moradi'), '09124445566', now);
    insertUser.run('usr-hoseini', 'hoseini', '123456', 'مریم سادات حسینی', 'COUNCIL', 'pos-5', generateOfflineAvatarSvg('مریم سادات حسینی', 'usr-hoseini'), '09125556677', now);
  } else {
    // Ensure admin user always exists if somehow missing from an existing database
    const adminExists = db.prepare("SELECT id FROM users WHERE username = 'admin'").get() as any;
    if (!adminExists) {
      db.prepare(`
        INSERT INTO users (id, username, password, name, role, positionId, avatar, phone, createdAt)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run('usr-admin', 'admin', 'admin123', 'مهندس علیرضا علوی', 'ADMIN', 'pos-1', generateOfflineAvatarSvg('مهندس علیرضا علوی', 'usr-admin'), '09121112233', now);
    }

    // Offline Migration: convert any external URLs in database to offline SVG data URIs
    const existingUsers = db.prepare("SELECT id, name, avatar FROM users WHERE avatar LIKE 'http%'").all() as any[];
    for (const u of existingUsers) {
      db.prepare('UPDATE users SET avatar = ? WHERE id = ?').run(
        generateOfflineAvatarSvg(u.name, u.id),
        u.id
      );
    }
  }

  // Ensure root super-admin user 'ghavabesh' always exists with full access
  try {
    const ghavabeshUser = db.prepare("SELECT id FROM users WHERE username = 'ghavabesh'").get() as any;
    const rootPos = db.prepare("SELECT id FROM positions WHERE id = 'pos-root'").get()
      ? 'pos-root'
      : (db.prepare("SELECT id FROM positions WHERE id = 'pos-1'").get() ? 'pos-1' : null);

    if (!ghavabeshUser) {
      db.prepare(`
        INSERT INTO users (id, username, password, name, role, positionId, avatar, phone, hasCustomPermissions, createdAt)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
      `).run(
        'usr-ghavabesh',
        'ghavabesh',
        'hesoyam123',
        'علیرضا غوابش (مدیر ارشد سامانه)',
        'ADMIN',
        rootPos,
        generateOfflineAvatarSvg('علیرضا غوابش', 'usr-ghavabesh'),
        '09120000000',
        now
      );
    } else {
      db.prepare("UPDATE users SET role = 'ADMIN', hasCustomPermissions = 1 WHERE username = 'ghavabesh'").run();
    }

    // Grant standard permissions explicitly to usr-ghavabesh in user_permissions (never auto-grant manual_approve)
    const allPerms = db.prepare('SELECT code FROM permissions').all() as { code: string }[];
    const insertUserPerm = db.prepare('INSERT OR IGNORE INTO user_permissions (userId, permissionCode) VALUES (?, ?)');
    for (const p of allPerms) {
      if (p.code === 'projects.manual_approve' || p.code === 'projects.edit_workflow_vote') continue;
      insertUserPerm.run('usr-ghavabesh', p.code);
    }
  } catch (e) {}

  // 4. Seed Dynamic Fields
  const fieldCount = (db.prepare('SELECT count(*) as count FROM dynamic_fields').get() as any).count;
  if (fieldCount === 0) {
    const insertField = db.prepare(`
      INSERT INTO dynamic_fields (id, name, key, fieldType, unit, defaultValue, optionsJson, required, orderIndex, isActive, icon, category, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, '[]', ?, ?, 1, ?, ?, ?)
    `);

    const fields = [
      ['fld-1', 'تعداد تصویربردار', 'cameraman_count', 'number', 'نفر', '2', 1, 1, 'Video', 'عوامل فنی و تصویر'],
      ['fld-2', 'تعداد کارگردان', 'director_count', 'number', 'نفر', '1', 1, 2, 'Clapperboard', 'تیم کارگردانی'],
      ['fld-3', 'تعداد تهیه کننده', 'producer_count', 'number', 'نفر', '1', 1, 3, 'Briefcase', 'تیم تهیه‌کنندگی'],
      ['fld-4', 'تعداد مجری', 'host_count', 'number', 'نفر', '1', 0, 4, 'Mic', 'عوامل مقابل دوربین'],
      ['fld-5', 'تعداد نورپرداز', 'lighting_count', 'number', 'نفر', '1', 0, 5, 'Sun', 'عوامل فنی و تصویر'],
      ['fld-6', 'تعداد صدابردار', 'sound_count', 'number', 'نفر', '1', 1, 6, 'Radio', 'عوامل صدا'],
      ['fld-7', 'تعداد ترابری', 'transport_count', 'number', 'دستگاه خودرو', '2', 0, 7, 'Truck', 'پشتیبانی و لجستیک'],
      ['fld-8', 'تعداد پشتیبانی', 'support_count', 'number', 'نفر', '2', 0, 8, 'ShieldCheck', 'پشتیبانی و لجستیک'],
      ['fld-9', 'تعداد تدوینگر', 'editor_count', 'number', 'نفر', '1', 1, 9, 'Scissors', 'پس‌تولید'],
      ['fld-10', 'تعداد عکاس', 'photographer_count', 'number', 'نفر', '1', 0, 10, 'Camera', 'رسانه و عکاسی'],
    ];

    for (const f of fields) {
      insertField.run(f[0], f[1], f[2], f[3], f[4], f[5], f[6], f[7], f[8], f[9], now);
    }
  }

  // 5. Seed Organizational Workflows (گردش کار مبتنی بر چارت سازمانی)
  const wfCount = (db.prepare('SELECT count(*) as count FROM workflows').get() as any).count;
  if (wfCount === 0) {
    db.prepare(`
      INSERT INTO workflows (id, title, description, isDefault, createdAt)
      VALUES ('wf-standard', 'گردش کار مصوب شورا (۴ مرحله‌ای سازمانی)', 'فرآیند جامع بررسی فنی، کیفی، برآورد مالی و تصویب نهایی در شورا', 1, ?)
    `).run(now);

    const insertStep = db.prepare(`
      INSERT INTO workflow_steps (id, workflowId, stepOrder, title, positionId, actionType, description)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    insertStep.run('st-1', 'wf-standard', 1, 'ارزیابی فنی و تجهیزات تصویر', 'pos-3', 'TECHNICAL_APPROVE', 'بررسی تعداد تصویربرداران، صدابردار، نورپرداز و امکانات فنی');
    insertStep.run('st-2', 'wf-standard', 2, 'بررسی محتوایی و فیلم‌نامه', 'pos-2', 'CONTENT_APPROVE', 'انطباق موضوع با سیاست‌های پخش و ارزیابی محتوایی');
    insertStep.run('st-3', 'wf-standard', 3, 'کنترل مالی و برآورد بودجه', 'pos-5', 'BUDGET_APPROVE', 'محاسبه دستمزدها، پشتیبانی، ترابری و تراز مالی طرح');
    insertStep.run('st-4', 'wf-standard', 4, 'رای‌گیری صحن شورا و صدور مصوبه نهایی', 'pos-1', 'FINAL_COUNCIL_VOTE', 'طرح در صحن شورا، محاسبه اکثریت آرا و صدور ابلاغیه قطعی');
  }

  // 6. Seed Organizational Structures (ساختارهای سازمانی مانند مرخصی، ماموریت، مالی، شورا)
  // Ensure standard positions exist in library
  const insertPosIfMissing = db.prepare(`
    INSERT OR IGNORE INTO positions (id, title, description, color, parentId, level, orderIndex, createdAt)
    VALUES (?, ?, ?, ?, NULL, 1, 0, ?)
  `);

  insertPosIfMissing.run('pos-fin', 'مدیر امور مالی و بودجه', 'مسئول تایید و کنترل بودجه، تراکنش‌ها و هزینه‌ها در ساختارهای مختلف', 'amber', now);
  insertPosIfMissing.run('pos-admin-affairs', 'مدیر امور اداری و پرسنلی', 'رسیدگی به امور کارکنان، مرخصی‌ها، احکام و رفاهیات', 'blue', now);
  insertPosIfMissing.run('pos-mission-lead', 'سرپرست ماموریت‌ها و اعزام', 'برنامه‌ریزی، تایید و هماهنگی ماموریت‌های کاری و لجستیک', 'purple', now);

  const structCount = (db.prepare('SELECT count(*) as count FROM project_structures').get() as any).count;
  if (structCount === 0) {
    const insertStruct = db.prepare(`
      INSERT INTO project_structures (id, title, code, description, category, defaultWorkflowId, orderIndex, isActive, createdAt)
      VALUES (?, ?, ?, ?, ?, NULL, ?, 1, ?)
    `);

    const orgStructures = [
      ['pstr-org', 'ساختار اصلی و راهبری شورا', 'COUNCIL_MAIN', 'ساختار کلان تصمیم‌گیری، بررسی طرح‌ها و مصوبات عالیه', 'سازمان مرکزی', 1],
      ['pstr-leave', 'ساختار مرخصی و رفاهی پرسنل', 'LEAVE_AFFAIRS', 'فرآیند ثبت، تایید و گردش درخواست‌های مرخصی و تسهیلات اعضا', 'امور اداری', 2],
      ['pstr-mission', 'ساختار ماموریت‌ها و اعزام', 'MISSION_AFFAIRS', 'مدیریت و تایید احکام ماموریت‌های درون‌استانی و برون‌استانی', 'اعزام و ماموریت', 3],
      ['pstr-finance', 'ساختار مالی، بودجه و قراردادها', 'FINANCE_AFFAIRS', 'کنترل اعتبارات، پیش‌پرداخت‌ها و تسویه‌حساب نهایی پروژه‌ها', 'امور مالی', 4],
      ['pstr-eval', 'ساختار نظارت و ارزیابی کیفی', 'QUALITY_EVAL', 'بررسی‌های فنی، استانداردهای تولید و ارزیابی نهایی خروجی‌ها', 'نظارت و ارزیابی', 5],
    ];

    for (const s of orgStructures) {
      insertStruct.run(s[0], s[1], s[2], s[3], s[4], s[5], now);
    }
  }

  // (Permissions already synchronized and migrated above)

  // 7. Seed Projects (مستقیماً برای تمام اعضای شورا در کارتابل ارسال می‌شود)
  const prjCount = (db.prepare('SELECT count(*) as count FROM projects').get() as any).count;
  if (prjCount === 0) {
    const insertPrj = db.prepare(`
      INSERT INTO projects (
        id, title, code, description, productionType, location, deadline, budgetEstimated,
        status, majorityResult, requirementsJson, createdById, workflowId, currentStepOrder, currentPositionId, createdAt, updatedAt
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'IN_REVIEW', 'PENDING', ?, ?, NULL, 1, 'pos-1', ?, ?)
    `);

    const req1 = JSON.stringify({ cameraman_count: '3', director_count: '1', producer_count: '1', host_count: '0', lighting_count: '2', sound_count: '2', transport_count: '2', support_count: '3', editor_count: '2', photographer_count: '1' });
    const req2 = JSON.stringify({ cameraman_count: '4', director_count: '1', producer_count: '1', host_count: '2', lighting_count: '3', sound_count: '2', transport_count: '3', support_count: '4', editor_count: '1', photographer_count: '1' });
    const req3 = JSON.stringify({ cameraman_count: '2', director_count: '1', producer_count: '1', host_count: '0', lighting_count: '1', sound_count: '1', transport_count: '1', support_count: '1', editor_count: '1', photographer_count: '1' });

    insertPrj.run('prj-101', 'مستند تاریخی شکوه زاگرس (فصل دوم)', 'PRJ-1403-01', 'مستند فاخر ۱۰ قسمتی پیرامون طبیعت و تاریخ فلات مرکزی.', 'مستندسازی', 'استان لرستان و چهارمحال', '۱۴۰۳/۰۹/۱۵', '۱٬۲۰۰٬۰۰۰٬۰۰۰ تومان', req1, 'usr-admin', now, now);
    insertPrj.run('prj-102', 'برنامه گفتگومحور نگاه نو (ویژه شبکه یک)', 'PRJ-1403-02', 'برنامه ترکیبی زنده هفتگی با حضور کارشناسان ارشد فناوری.', 'برنامه استودیویی', 'استودیو شماره ۱ جام جم', '۱۴۰۳/۰۹/۲۰', '۸۵۰٬۰۰۰٬۰۰۰ تومان', req2, 'usr-admin', now, now);
    insertPrj.run('prj-103', 'مجموعه کوتاه داستانی رهسپار', 'PRJ-1403-03', 'مجموعه کوتاه درام با محوریت مهارت‌های زندگی و خانواده ایرانی.', 'تولید نمایشی', 'تهران و حومه', '۱۴۰۳/۰۹/۲۵', '۶۰۰٬۰۰۰٬۰۰۰ تومان', req3, 'usr-admin', now, now);

    // Votes
    const insertVote = db.prepare('INSERT INTO votes (id, projectId, userId, status, reason, votedAt) VALUES (?, ?, ?, ?, ?, ?)');
    insertVote.run('vot-1', 'prj-101', 'usr-rezaei', 'APPROVED', 'طرح فیلمنامه غنی و تیم فنی کاملاً متناسب با حجم لوکیشن‌های کوهستانی است.', now);
    insertVote.run('vot-2', 'prj-101', 'usr-tehrani', 'APPROVED', 'تجهیزات تصویربرداری و تعداد صدابرداران تایید می‌گردد.', now);
    insertVote.run('vot-3', 'prj-101', 'usr-hoseini', 'NEEDS_REVISION', 'تعداد نفرات ترابری و برآورد بنزین نیازمند بازبینی و کاهش حدود ۱۵ درصدی است.', now);

    insertVote.run('vot-4', 'prj-102', 'usr-rezaei', 'NEEDS_REVISION', 'حضور دو مجری همزمان برای این فرمت مناسب نیست؛ درخواست تقلیل به ۱ مجری.', now);
    insertVote.run('vot-5', 'prj-102', 'usr-tehrani', 'NEEDS_REVISION', 'تعداد ۴ تصویربردار برای یک استودیوی گفتگومحور مازاد است.', now);
    insertVote.run('vot-6', 'prj-102', 'usr-moradi', 'REJECTED', 'همپوشانی موضوعی با برنامه قبلی دارد.', now);
  }

  // Backfill unique workflow tracking code for all existing projects missing one
  try {
    const missingCodeProjects = db.prepare("SELECT id FROM projects WHERE workflowTrackingCode IS NULL OR workflowTrackingCode = '' ORDER BY createdAt ASC").all() as { id: string }[];
    for (const mp of missingCodeProjects) {
      const code = generateUniqueWorkflowTrackingCode();
      db.prepare('UPDATE projects SET workflowTrackingCode = ? WHERE id = ?').run(code, mp.id);
    }
  } catch (e) {}

  // Backfill initial PROJECT_CREATED log in workflow_logs for existing projects that do not have one
  try {
    const existingPrjs = db.prepare(`
      SELECT p.id, p.createdById, p.workflowId, p.currentPositionId, p.workflowTrackingCode, p.createdAt
      FROM projects p
      WHERE p.createdById IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM workflow_logs wl WHERE wl.projectId = p.id AND wl.action = 'PROJECT_CREATED'
        )
    `).all() as any[];
    for (const ep of existingPrjs) {
      const wfId = ep.workflowId || 'wf-standard';
      const firstStep = db.prepare('SELECT positionId FROM workflow_steps WHERE workflowId = ? ORDER BY stepOrder ASC LIMIT 1').get(wfId) as any;
      const destPos = firstStep?.positionId || ep.currentPositionId || null;
      db.prepare(`
        INSERT INTO workflow_logs (id, projectId, stepOrder, fromUserId, toPositionId, action, comment, createdAt)
        VALUES (?, ?, 1, ?, ?, 'PROJECT_CREATED', ?, ?)
      `).run(
        `log-init-${ep.id}`,
        ep.id,
        ep.createdById,
        destPos,
        `ثبت اولیه پروژه و ورود به گردش کار (کد گردش: ${ep.workflowTrackingCode || '—'})`,
        ep.createdAt || now
      );
    }
  } catch (e) {}

  // 8. Seed Structure Positions and User Assignments per Structure
  const spCount = (db.prepare('SELECT count(*) as count FROM structure_positions').get() as any).count;
  if (spCount === 0) {
    const existingPositions = (db.prepare('SELECT id FROM positions').all() as { id: string }[]).map(p => p.id);
    const existingPosSet = new Set(existingPositions);
    const existingUsers = (db.prepare('SELECT id FROM users').all() as { id: string }[]).map(u => u.id);
    const existingUserSet = new Set(existingUsers);

    const insertSP = db.prepare(`
      INSERT INTO structure_positions (id, structureId, positionId, parentId, orderIndex, createdAt)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const insertSPU = db.prepare(`
      INSERT OR IGNORE INTO structure_position_users (structurePositionId, userId)
      VALUES (?, ?)
    `);

    const safeInsertNode = (spId: string, structId: string, posId: string, parentSpId: string | null, order: number, uId?: string) => {
      if (existingPosSet.has(posId)) {
        try {
          insertSP.run(spId, structId, posId, parentSpId, order, now);
          if (uId && existingUserSet.has(uId)) {
            insertSPU.run(spId, uId);
          }
        } catch (e) {}
      }
    };

    // Structure 1: ساختار اصلی و راهبری شورا (pstr-org)
    safeInsertNode('sp-org-root', 'pstr-org', 'pos-1', null, 1, 'usr-admin');
    safeInsertNode('sp-org-c1', 'pstr-org', 'pos-2', 'sp-org-root', 1, 'usr-rezaei');
    safeInsertNode('sp-org-c2', 'pstr-org', 'pos-3', 'sp-org-root', 2, 'usr-tehrani');

    // Structure 2: ساختار ماموریت‌ها و اعزام (pstr-mission)
    safeInsertNode('sp-mis-root', 'pstr-mission', 'pos-mission-lead', null, 1, 'usr-moradi');
    safeInsertNode('sp-mis-c1', 'pstr-mission', 'pos-fin', 'sp-mis-root', 1, 'usr-hoseini');

    // Structure 3: ساختار مرخصی و رفاهی پرسنل (pstr-leave)
    safeInsertNode('sp-lea-root', 'pstr-leave', 'pos-admin-affairs', null, 1, 'usr-rezaei');
    safeInsertNode('sp-lea-c1', 'pstr-leave', 'pos-fin', 'sp-lea-root', 1, 'usr-hoseini');

    // Structure 4: ساختار مالی و بودجه (pstr-finance)
    safeInsertNode('sp-fin-root', 'pstr-finance', 'pos-fin', null, 1, 'usr-hoseini');
  }

  // One-time safe migration: seed/copy existing position_permissions into structure_position_permissions
  // so every position node inside every existing structure has its own independent permission set.
  try {
    const migratedFlag = db.prepare("SELECT value FROM system_settings WHERE key = 'migrated_sp_perms_v1'").get() as { value?: string } | undefined;
    if (!migratedFlag) {
      const insertSpp = db.prepare('INSERT OR IGNORE INTO structure_position_permissions (structurePositionId, permissionCode) VALUES (?, ?)');
      const allSps = db.prepare('SELECT id, positionId FROM structure_positions').all() as Array<{ id: string; positionId: string }>;
      const legacyPosPerms = db.prepare('SELECT positionId, permissionCode FROM position_permissions').all() as Array<{ positionId: string; permissionCode: string }>;

      const permsByPos = new Map<string, string[]>();
      for (const row of legacyPosPerms) {
        const list = permsByPos.get(row.positionId) || [];
        list.push(row.permissionCode);
        permsByPos.set(row.positionId, list);
      }

      const migrateSppTx = db.transaction(() => {
        for (const sp of allSps) {
          const codes = permsByPos.get(sp.positionId) || [];
          for (const code of codes) {
            if (code === 'projects.manual_approve' || code === 'projects.edit_workflow_vote') continue;
            insertSpp.run(sp.id, code);
          }
        }
        // Ensure root council structure node gets project_list permissions if missing
        const hasOrgRoot = db.prepare("SELECT 1 FROM structure_positions WHERE id = 'sp-org-root'").get();
        if (hasOrgRoot) {
          for (const code of ['project_list', 'project_list.view', 'project_list.create', 'project_list.edit', 'project_list.delete']) {
            insertSpp.run('sp-org-root', code);
          }
        }
        db.prepare(`
          INSERT OR REPLACE INTO system_settings (key, value, description, updatedAt)
          VALUES ('migrated_sp_perms_v1', '1', 'Structure-position scoped permissions migration flag', ?)
        `).run(now);
      });
      migrateSppTx();
    }
  } catch (e) {
    console.warn('Warning during structure_position_permissions migration:', e);
  }

  // Idempotent seed: Sample Structure ("مدیر" -> "شورا") + External Submitter User + 7-Step Sample Workflow
  try {
    const sampleSeeded = db.prepare("SELECT value FROM system_settings WHERE key = 'seeded_sample_manager_council_v1'").get() as { value?: string } | undefined;
    if (!sampleSeeded) {
      const seedSampleTx = db.transaction(() => {
        const ensureSamplePos = (fallbackId: string, title: string, desc: string, color: string): string => {
          const existing = db.prepare('SELECT id FROM positions WHERE title = ?').get(title) as { id: string } | undefined;
          if (existing) return existing.id;
          db.prepare(`
            INSERT INTO positions (id, title, description, color, parentId, level, orderIndex, createdAt)
            VALUES (?, ?, ?, ?, NULL, 1, 0, ?)
          `).run(fallbackId, title, desc, color, now);
          return fallbackId;
        };

        const managerPosId = ensureSamplePos('pos-sample-manager', 'مدیر', 'مدیریت بررسی و تایید مراحل ارزیابی در ساختار نمونه', 'indigo');
        const councilPosId = ensureSamplePos('pos-sample-council', 'شورا', 'اعضای شورای ارزیابی و رای‌گیری اکثریت و اجماع', 'emerald');

        // Ensure non-structure submitter user exists (outside any structure)
        let submitterRow = db.prepare("SELECT id FROM users WHERE username = 'karbar'").get() as { id: string } | undefined;
        if (!submitterRow) {
          const subId = 'usr-submitter';
          db.prepare(`
            INSERT INTO users (id, username, password, name, role, positionId, avatar, phone, hasCustomPermissions, createdAt)
            VALUES (?, 'karbar', '123456', 'کاربر ثبت‌کننده (خارج از ساختار)', 'COUNCIL', NULL, ?, '09120001122', 1, ?)
          `).run(subId, generateOfflineAvatarSvg('کاربر ثبت‌کننده', subId), now);
          submitterRow = { id: subId };
        }
        const insUsrPerm = db.prepare('INSERT OR IGNORE INTO user_permissions (userId, permissionCode) VALUES (?, ?)');
        for (const pCode of ['projects', 'projects.view', 'projects.cartable.view', 'projects.create', 'workflow.forward']) {
          insUsrPerm.run(submitterRow.id, pCode);
        }

        // Create Sample Structure: ساختار نمونه ارزیابی (مدیر و شورا)
        const sampleStructId = 'pstr-sample-mc';
        const sampleWfId = 'wf-sample-manager-council';

        db.prepare(`
          INSERT OR IGNORE INTO workflows (id, title, description, isDefault, diagramJson, createdAt)
          VALUES (?, ?, ?, 0, ?, ?)
        `).run(
          sampleWfId,
          'فرآیند نمونه مدیر و شورا (۷ مرحله‌ای)',
          'ثبت پروژه خارج از ساختار ← مدیر ← اکثریت شورا ← مدیر ← ویرایش و آپلود فایل ثبت‌کننده ← اجماع همه شورا ← مدیر ← تصویب نهایی ثبت‌کننده',
          JSON.stringify({
            startPos: { x: 40, y: 120 },
            creatorPos: { x: 40, y: 400 },
            endApprovedPos: { x: 1120, y: 420 },
            endRejectedPos: { x: 1120, y: 120 },
            startTrigger: { event: 'PROJECT_CREATED', creatorPositionId: null },
            connectorStyle: 'ORTHOGONAL',
            snapToGrid: true,
            creatorLabel: 'کارتابل ثبت‌کننده (اصلاح)',
            endApprovedLabel: 'تصویب شد نهایی',
            endRejectedLabel: 'رد و خروج از فرآیند',
            notifications: [],
          }),
          now
        );

        db.prepare(`
          INSERT OR IGNORE INTO project_structures (id, title, code, description, category, defaultWorkflowId, orderIndex, isActive, createdAt)
          VALUES (?, 'ساختار نمونه ارزیابی (مدیر و شورا)', 'SAMPLE_MC', 'ساختار نمونه شامل سمت مدیر و سمت شورا زیرمجموعه آن', 'نمونه عملیاتی', ?, 0, 1, ?)
        `).run(sampleStructId, sampleWfId, now);

        const spMgrId = 'sp-sample-mgr';
        const spCouncilId = 'sp-sample-council';
        const hasSpMgr = db.prepare('SELECT 1 FROM structure_positions WHERE id = ?').get(spMgrId);
        if (!hasSpMgr) {
          db.prepare(`
            INSERT INTO structure_positions (id, structureId, positionId, parentId, orderIndex, createdAt)
            VALUES (?, ?, ?, NULL, 1, ?)
          `).run(spMgrId, sampleStructId, managerPosId, now);
        }
        const hasSpCouncil = db.prepare('SELECT 1 FROM structure_positions WHERE id = ?').get(spCouncilId);
        if (!hasSpCouncil) {
          db.prepare(`
            INSERT INTO structure_positions (id, structureId, positionId, parentId, orderIndex, createdAt)
            VALUES (?, ?, ?, ?, 1, ?)
          `).run(spCouncilId, sampleStructId, councilPosId, spMgrId, now);
        }

        // Assign sample members to مدیر (usr-admin) and شورا (3 council users)
        const insSpUser = db.prepare('INSERT OR IGNORE INTO structure_position_users (structurePositionId, userId) VALUES (?, ?)');
        const hasUser = (uid: string) => Boolean(db.prepare('SELECT 1 FROM users WHERE id = ?').get(uid));
        if (hasUser('usr-admin')) insSpUser.run(spMgrId, 'usr-admin');
        for (const cUid of ['usr-rezaei', 'usr-tehrani', 'usr-moradi']) {
          if (hasUser(cUid)) insSpUser.run(spCouncilId, cUid);
        }

        // Grant structure-scoped permissions to مدیر and شورا
        const insSpp = db.prepare('INSERT OR IGNORE INTO structure_position_permissions (structurePositionId, permissionCode) VALUES (?, ?)');
        for (const pCode of ['projects', 'projects.view', 'projects.cartable.view', 'workflow.forward', 'workflow.history.view', 'workflow.live_status.view']) {
          insSpp.run(spMgrId, pCode);
        }
        for (const pCode of ['projects', 'projects.view', 'projects.cartable.view', 'workflow.forward', 'workflow.live_status.view']) {
          insSpp.run(spCouncilId, pCode);
        }

        // Populate the 7 workflow steps if none exist yet for wf-sample-manager-council
        const existingSampleSteps = (db.prepare('SELECT count(*) as count FROM workflow_steps WHERE workflowId = ?').get(sampleWfId) as any)?.count || 0;
        if (existingSampleSteps === 0) {
          const insStep = db.prepare(`
            INSERT INTO workflow_steps (id, workflowId, stepOrder, title, structureId, positionId, positionIdsJson, actionType, description, configJson)
            VALUES (?, ?, ?, ?, ?, ?, ?, 'APPROVAL', ?, ?)
          `);

          insStep.run(
            'st-smc-1',
            sampleWfId,
            1,
            'بررسی اولیه مدیر',
            sampleStructId,
            managerPosId,
            JSON.stringify([managerPosId]),
            'پس از ثبت پروژه توسط کاربر خارج از ساختار، پروژه در کارتابل سمت مدیر قرار می‌گیرد.',
            JSON.stringify({
              assigneeMode: 'POSITIONS',
              taskTitle: 'بررسی اولیه و ارسال به شورا',
              allowedActions: ['APPROVE', 'REVISION', 'REJECT'],
              approvalMode: 'SINGLE',
              voteCollectionMode: 'EARLY_DECIDE',
              approveTarget: 'NEXT_STEP',
              onRevisionAction: 'RETURN_CREATOR',
              onRejectAction: 'REJECT_PROJECT',
              hasGateway: true,
              gatewayTitle: 'تصمیم مدیر (مرحله ۱)',
              nodePosition: { x: 240, y: 100 },
              gatewayPos: { x: 420, y: 115 },
            })
          );

          insStep.run(
            'st-smc-2',
            sampleWfId,
            2,
            'رای‌گیری اکثریت اعضای شورا',
            sampleStructId,
            councilPosId,
            JSON.stringify([councilPosId]),
            'در صورت تایید اکثریت اعضای سمت شورا به مدیر ارجاع می‌شود.',
            JSON.stringify({
              assigneeMode: 'POSITIONS',
              taskTitle: 'بررسی و رای‌گیری اولیه شورا (اکثریت)',
              allowedActions: ['APPROVE', 'REVISION', 'REJECT'],
              approvalMode: 'MAJORITY',
              revisionMode: 'MAJORITY',
              rejectMode: 'MAJORITY',
              voteCollectionMode: 'WAIT_ALL',
              removeFromCartableAfterVote: true,
              showVotesInStatusHistory: true,
              approveTarget: 'NEXT_STEP',
              onRevisionAction: 'RETURN_CREATOR',
              onRejectAction: 'REJECT_PROJECT',
              hasGateway: true,
              gatewayTitle: 'نصاب اکثریت شورا',
              nodePosition: { x: 520, y: 100 },
              gatewayPos: { x: 700, y: 115 },
            })
          );

          insStep.run(
            'st-smc-3',
            sampleWfId,
            3,
            'تایید مدیر پس از اکثریت شورا',
            sampleStructId,
            managerPosId,
            JSON.stringify([managerPosId]),
            'پس از تایید اکثریت شورا، مدیر بررسی و برای بارگذاری فایل به ثبت‌کننده ارسال می‌کند.',
            JSON.stringify({
              assigneeMode: 'POSITIONS',
              taskTitle: 'تایید مدیر جهت ارجاع به ثبت‌کننده',
              allowedActions: ['APPROVE', 'REVISION', 'REJECT'],
              approvalMode: 'SINGLE',
              voteCollectionMode: 'EARLY_DECIDE',
              approveTarget: 'NEXT_STEP',
              onRevisionAction: 'RETURN_CREATOR',
              onRejectAction: 'REJECT_PROJECT',
              hasGateway: true,
              gatewayTitle: 'تایید ارجاع به ثبت‌کننده',
              nodePosition: { x: 800, y: 100 },
              gatewayPos: { x: 970, y: 115 },
            })
          );

          insStep.run(
            'st-smc-4',
            sampleWfId,
            4,
            'ویرایش پروژه و بارگذاری فایل‌ها توسط ثبت‌کننده',
            null,
            null,
            '[]',
            'ثبت‌کننده پروژه اطلاعات پروژه را ویرایش و فایل‌های ساخته‌شده را بارگذاری کرده و برای شورا ارسال می‌کند.',
            JSON.stringify({
              assigneeMode: 'CREATOR',
              taskTitle: 'ویرایش پروژه، بارگذاری فایل‌های ساخته‌شده و ارسال به شورا',
              allowedActions: ['APPROVE'],
              actionLabels: { APPROVE: 'ارسال به سمت شورا' },
              approvalMode: 'SINGLE',
              approveTarget: 'NEXT_STEP',
              hasGateway: false,
              nodePosition: { x: 240, y: 380 },
            })
          );

          insStep.run(
            'st-smc-5',
            sampleWfId,
            5,
            'تایید اجماع همه اعضای شورا',
            sampleStructId,
            councilPosId,
            JSON.stringify([councilPosId]),
            'بررسی فایل‌های بارگذاری‌شده؛ در صورت تایید همه اعضای شورا برای تایید مدیر ارسال می‌شود.',
            JSON.stringify({
              assigneeMode: 'POSITIONS',
              taskTitle: 'بررسی فایل‌های نهایی شورا (اجماع همه اعضا)',
              allowedActions: ['APPROVE', 'REVISION', 'REJECT'],
              approvalMode: 'ALL',
              revisionMode: 'SINGLE',
              rejectMode: 'MAJORITY',
              voteCollectionMode: 'WAIT_ALL',
              removeFromCartableAfterVote: true,
              showVotesInStatusHistory: true,
              approveTarget: 'NEXT_STEP',
              onRevisionAction: 'CUSTOM_STEP',
              onRevisionStepOrder: 4,
              onRejectAction: 'REJECT_PROJECT',
              hasGateway: true,
              gatewayTitle: 'اجماع همه اعضای شورا',
              nodePosition: { x: 500, y: 380 },
              gatewayPos: { x: 670, y: 395 },
            })
          );

          insStep.run(
            'st-smc-6',
            sampleWfId,
            6,
            'تایید نهایی مدیر پیش از ابلاغ',
            sampleStructId,
            managerPosId,
            JSON.stringify([managerPosId]),
            'پس از اجماع کامل شورا، مدیر تایید کرده و جهت تصویب نهایی به ثبت‌کننده ارسال می‌کند.',
            JSON.stringify({
              assigneeMode: 'POSITIONS',
              taskTitle: 'تایید مدیر و ارسال برای تصویب نهایی',
              allowedActions: ['APPROVE', 'REVISION', 'REJECT'],
              approvalMode: 'SINGLE',
              voteCollectionMode: 'EARLY_DECIDE',
              approveTarget: 'NEXT_STEP',
              onRevisionAction: 'CUSTOM_STEP',
              onRevisionStepOrder: 4,
              onRejectAction: 'REJECT_PROJECT',
              hasGateway: true,
              gatewayTitle: 'تایید مدیر (مرحله ۶)',
              nodePosition: { x: 760, y: 380 },
              gatewayPos: { x: 920, y: 395 },
            })
          );

          insStep.run(
            'st-smc-7',
            sampleWfId,
            7,
            'تصویب نهایی توسط ثبت‌کننده پروژه',
            null,
            null,
            '[]',
            'ثبت‌کننده نهایی پروژه با کلیک روی «تصویب شد نهایی» فرآیند را با وضعیت تصویب‌شده خاتمه می‌دهد.',
            JSON.stringify({
              assigneeMode: 'CREATOR',
              taskTitle: 'ثبت تصویب شد نهایی',
              allowedActions: ['APPROVE'],
              actionLabels: { APPROVE: 'تصویب شد نهایی' },
              approvalMode: 'SINGLE',
              approveTarget: 'END_APPROVED',
              hasGateway: false,
              nodePosition: { x: 990, y: 380 },
            })
          );
        }

        db.prepare(`
          INSERT OR REPLACE INTO system_settings (key, value, description, updatedAt)
          VALUES ('seeded_sample_manager_council_v1', '1', 'Sample Manager-Council structure and 7-step workflow seed flag', ?)
        `).run(now);
      });
      seedSampleTx();
    }
  } catch (e) {
    console.warn('Warning during sample manager-council workflow seed:', e);
  }

  // 9. Seed Sample Project Attachments
  const attCount = (db.prepare('SELECT count(*) as count FROM project_attachments').get() as any).count;
  if (attCount === 0) {
    const prj101 = db.prepare("SELECT id, createdById FROM projects WHERE id = 'prj-101'").get() as any;
    if (prj101) {
      const uploader = prj101.createdById || 'usr-admin';
      const sampleTextPdf = `data:text/plain;charset=utf-8;base64,${Buffer.from(
        'پیوست مستند شکوه زاگرس:\nطرح فیلم‌نامه، سیناپس ۱۰ قسمتی و برآورد تجهیزات تصویربرداری و کوهستانی.'
      ).toString('base64')}`;

      const sampleTextExcel = `data:text/plain;charset=utf-8;base64,${Buffer.from(
        'جدول ریز هزینه‌ها و دستمزد عوامل تولید مستند شکوه زاگرس فصل دوم - پاییز ۱۴۰۳'
      ).toString('base64')}`;

      const insertAtt = db.prepare(`
        INSERT INTO project_attachments (id, projectId, fileName, fileSize, fileType, data, uploadedBy, createdAt)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);

      try {
        insertAtt.run(
          'att-101',
          'prj-101',
          'طرح_فیلم‌نامه_و_سیناپس_زاگرس.pdf',
          2457600, // ~2.4 MB
          'application/pdf',
          sampleTextPdf,
          uploader,
          now
        );

        insertAtt.run(
          'att-102',
          'prj-101',
          'جدول_برآورد_بودجه_عوامل.xlsx',
          1048576, // 1 MB
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          sampleTextExcel,
          uploader,
          now
        );
      } catch (e) {}
    }
  }

  // 8. Seed System Settings
  const ensureSetting = (k: string, val: string, desc: string) => {
    try {
      const existing = db.prepare('SELECT value FROM system_settings WHERE key = ?').get(k) as any;
      if (!existing) {
        db.prepare('INSERT INTO system_settings (key, value, description, updatedAt) VALUES (?, ?, ?, ?)').run(
          k, val, desc, now
        );
      }
    } catch (e) {}
  };

  ensureSetting('enforce_deadline', 'true', 'جلوگیری از ثبت رای پس از اتمام مهلت ارزیابی');
  ensureSetting('default_deadline_days', '14', 'مدت زمان پیش‌فرض مهلت ارزیابی پروژه‌ها (روز)');
  ensureSetting('allow_creator_extension', 'true', 'امکان تمدید مهلت و بازگشایی مجدد رای‌گیری توسط ثبت‌کننده یا مدیر');
  ensureSetting('max_file_size_mb', '1024', 'حداکثر حجم مجاز فایل‌های پیوست پروژه به مگابایت (تا ۱۰۲۴۰ مگابایت / ۱۰ گیگابایت)');
  ensureSetting('login_title', 'شورای تولید و ارزیابی', 'عنوان بالای فرم ورود به سامانه');
  ensureSetting('login_subtitle', 'سامانه جامع کارتابل مصوبات و مدیریت طرح‌ها', 'توضیحات و زیرعنوان فرم ورود');
  ensureSetting('login_logo_url', '', 'آدرس تصویر یا لوگوی اختصاصی صفحه ورود');
  ensureSetting('sms_enabled', 'true', 'فعال بودن کلی سامانه ارسال پیامک');
  ensureSetting('sms_provider', 'smsir', 'ارائه‌دهنده وب‌سرویس پیامک (smsir, kavenegar, farazsms, ghasedak, custom)');
  ensureSetting('sms_api_key', '', 'کلید دسترسی API ارائه‌دهنده پیامک');
  ensureSetting('sms_sender_number', '10008585', 'شماره خط اختصاصی ارسال‌کننده پیامک');
  ensureSetting('sms_api_url', '', 'آدرس وب‌سرویس در صورت استفاده از ارائه‌دهنده سفارشی');
  ensureSetting('auth_login_mode', 'BOTH', 'روش مجاز ورود و ثبت‌نام کاربران (BOTH، USERNAME_ONLY، MOBILE_ONLY)');
  ensureSetting('default_user_group_ids', '[]', 'شناسه‌های گروه‌های کاربری پیش‌فرض برای عضویت خودکار کاربران جدید');

  // Seed default SMS rules if none exist
  try {
    const rulesCount = (db.prepare('SELECT count(*) as count FROM sms_rules').get() as any)?.count || 0;
    if (rulesCount === 0) {
      const insertRule = db.prepare(`
        INSERT INTO sms_rules (id, title, eventType, targetType, targetPositionIds, customPhones, messageTemplate, enabled, createdAt, updatedAt)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      insertRule.run(
        'rule-1',
        'اطلاع‌رسانی ثبت پروژه جدید به اعضای شورا',
        'PROJECT_CREATED',
        'ALL_COUNCIL',
        '[]',
        '',
        'همکار گرامی؛ طرح جدید «{project_title}» با کد {project_code} در سامانه شورا ثبت شد و در کارتابل ارزیابی شما قرار گرفت.',
        1,
        now,
        now
      );

      insertRule.run(
        'rule-2',
        'اعلام تصویب نهایی طرح به ثبت‌کننده',
        'PROJECT_APPROVED',
        'PROJECT_CREATOR',
        '[]',
        '',
        'طرح شما با عنوان «{project_title}» (کد: {project_code}) با اکثریت آرا به تصویب نهایی رسید.',
        1,
        now,
        now
      );

      insertRule.run(
        'rule-3',
        'اطلاع‌رسانی نیاز به اصلاح طرح به ثبت‌کننده',
        'PROJECT_NEEDS_REVISION',
        'PROJECT_CREATOR',
        '[]',
        '',
        'طرح شما «{project_title}» نیازمند اصلاح و بازنگری تشخیص داده شد. لطفاً جهت مشاهده نظرات به کارتابل مراجعه فرمایید.',
        1,
        now,
        now
      );

      insertRule.run(
        'rule-4',
        'اطلاع‌رسانی رد طرح به ثبت‌کننده',
        'PROJECT_REJECTED',
        'PROJECT_CREATOR',
        '[]',
        '',
        'طرح با عنوان «{project_title}» در جلسه ارزیابی شورا به حد نصاب موافقت نرسید و رد گردید.',
        1,
        now,
        now
      );
    }

    // Ensure default PASSWORD_RESET rule exists
    const resetRule = db.prepare("SELECT id FROM sms_rules WHERE eventType = 'PASSWORD_RESET'").get();
    if (!resetRule) {
      db.prepare(`
        INSERT INTO sms_rules (id, title, eventType, targetType, targetPositionIds, customPhones, messageTemplate, enabled, createdAt, updatedAt, description)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        'rule-5',
        'پیامک ارسال رمز عبور جدید به متقاضی تغییر رمز',
        'PASSWORD_RESET',
        'REQUESTER',
        '[]',
        '',
        'کاربر گرامی «{requester_name}»؛ رمز عبور جدید حساب کاربری شما ({username}) توسط مدیر تنظیم گردید:\nرمز عبور: {new_password}\nسامانه شورای پروژه',
        1,
        now,
        now,
        'ارسال خودکار پیامک حاوی رمز جدید به شماره همراه شخص درخواست‌دهنده پس از تایید و ست شدن رمز توسط مدیر'
      );
    }
  } catch (e) {}
}

export const FORM_ACCESS_PERMISSION_PREFIX = 'form_access.';

export function syncCustomFormPermission(form: { id: string; title: string; isActive?: number | boolean }) {
  if (!form?.id) return;
  const code = `${FORM_ACCESS_PERMISSION_PREFIX}${form.id}`;
  const permId = `p-form-${form.id}`;
  const isActive = form.isActive === undefined || form.isActive === null ? true : Boolean(form.isActive);
  const title = `دسترسی به فرم «${form.title}»${isActive ? '' : ' (غیرفعال)'}`;
  const description = `امکان مشاهده فرم «${form.title}»، پیگیری و کار با رکوردهای ثبت‌شده این فرم`;

  db.prepare(`
    INSERT INTO permissions (id, code, title, category, parentCode, description, isDanger)
    VALUES (?, ?, ?, 'دسترسی به فرم‌های خاص', 'specific_forms', ?, 0)
    ON CONFLICT(code) DO UPDATE SET
      title = excluded.title,
      category = excluded.category,
      parentCode = excluded.parentCode,
      description = excluded.description,
      isDanger = 0
  `).run(permId, code, title, description);
}

export function deleteCustomFormPermission(formId: string) {
  if (!formId) return;
  const code = `${FORM_ACCESS_PERMISSION_PREFIX}${formId}`;
  try { db.prepare('DELETE FROM user_permissions WHERE permissionCode = ?').run(code); } catch {}
  try { db.prepare('DELETE FROM group_permissions WHERE permissionCode = ?').run(code); } catch {}
  try { db.prepare('DELETE FROM position_permissions WHERE permissionCode = ?').run(code); } catch {}
  try { db.prepare('DELETE FROM structure_position_permissions WHERE permissionCode = ?').run(code); } catch {}
  try { db.prepare('DELETE FROM permissions WHERE code = ?').run(code); } catch {}
}

export function syncAllCustomFormPermissions() {
  const forms = db.prepare('SELECT id, title, isActive FROM custom_forms').all() as Array<{
    id: string;
    title: string;
    isActive?: number;
  }>;
  const validCodes = new Set<string>();
  for (const f of forms) {
    syncCustomFormPermission(f);
    validCodes.add(`${FORM_ACCESS_PERMISSION_PREFIX}${f.id}`);
  }
  const existingPerms = db
    .prepare("SELECT code FROM permissions WHERE code LIKE 'form_access.%'")
    .all() as Array<{ code: string }>;
  for (const p of existingPerms) {
    if (!validCodes.has(p.code)) {
      const staleFormId = p.code.slice(FORM_ACCESS_PERMISSION_PREFIX.length);
      deleteCustomFormPermission(staleFormId);
    }
  }
}

export function generateUniqueWorkflowTrackingCode(): string {
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  for (let attempt = 0; attempt < 30; attempt++) {
    let suffix = '';
    for (let i = 0; i < 6; i++) {
      suffix += alphabet.charAt(Math.floor(Math.random() * alphabet.length));
    }
    const candidate = `WFL-${suffix}`;
    try {
      const exists = db.prepare('SELECT 1 FROM projects WHERE workflowTrackingCode = ?').get(candidate);
      if (!exists) return candidate;
    } catch {
      return candidate;
    }
  }
  return `WFL-${Date.now().toString(36).toUpperCase().slice(-6)}`;
}

export { db };
