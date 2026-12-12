import express, { Request, Response } from 'express';
import {
  db,
  generateOfflineAvatarSvg,
  generateUniqueWorkflowTrackingCode,
  syncCustomFormPermission,
  deleteCustomFormPermission,
  FORM_ACCESS_PERMISSION_PREFIX,
} from './db.js';
import { createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'crypto';
import { createJwtToken, getServerHmacSecret, verifyJwtToken } from './jwt.js';
import { isDeadlineExpired } from '../utils/formatters.js';
import { findMatchingWorkflowFieldRule } from '../utils/workflowConditions.js';
import {
  triggerSmsForEvent,
  sendSmsViaProvider,
  appendSmsCancelFooter,
  SmsSendResult,
  evaluateGhasedakResponse,
  fetchTextWithTimeout,
  isAbortOrTimeoutError,
} from './sms.js';
import {
  dispatchWorkflowNotifications,
  registerNotificationClient,
  unregisterNotificationClient,
} from './notifications.js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { pipeline } from 'stream/promises';
import { getSystemDocumentationData } from './docsContent.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '../../');
const customUploadsDir = process.env.UPLOADS_DIR?.trim();
const uploadsDir = customUploadsDir
  ? (path.isAbsolute(customUploadsDir) ? customUploadsDir : path.resolve(projectRoot, customUploadsDir))
  : path.resolve(projectRoot, 'uploads');
if (!fs.existsSync(uploadsDir)) {
  try {
    fs.mkdirSync(uploadsDir, { recursive: true });
  } catch (e) {}
}

export const apiRouter = express.Router();

// Helper to get authenticated user from request header or query using JWT
function getCurrentUser(req: Request) {
  const authHeader = req.headers.authorization;
  let rawToken = '';
  if (authHeader && authHeader.startsWith('Bearer ')) {
    rawToken = authHeader.substring(7).trim();
  } else if (req.query.token && typeof req.query.token === 'string') {
    rawToken = req.query.token.trim();
  } else if (req.query.userId && typeof req.query.userId === 'string') {
    rawToken = req.query.userId;
  }

  if (!rawToken) return null;

  let userId = '';
  if (rawToken.includes('.')) {
    // Standard JWT token verification
    const decoded = verifyJwtToken(rawToken);
    if (!decoded || !decoded.sub) return null;
    userId = decoded.sub;
  } else {
    // Fallback for raw user id (e.g. backward-compatibility or tests)
    userId = rawToken;
  }

  const userRow = db.prepare(`
    SELECT u.id, u.username, u.name, u.role, u.avatar, u.phone,
           u.hasSetPassword, u.password as _rawPwd
    FROM users u
    WHERE u.id = ?
  `).get(userId) as any;

  if (!userRow) return null;
  const hasSetPassword = computeUserHasSetPassword(userRow);
  const { _rawPwd, hasSetPassword: _hsp, ...user } = userRow;
  const permissions = getUserPermissionsList(user);
  const structSummary = getUserStructurePositionSummary(user.id);
  return {
    ...user,
    positionId: null,
    positionTitle: structSummary.positionTitle,
    positionColor: null,
    hasSetPassword,
    permissions,
  };
}

function computeUserHasSetPassword(row: {
  username?: string | null;
  password?: string | null;
  _rawPwd?: string | null;
  hasSetPassword?: number | boolean | null;
}): boolean {
  if (row?.hasSetPassword === 0 || row?.hasSetPassword === false) return false;
  const pwd = String(row?._rawPwd ?? row?.password ?? '');
  const uname = String(row?.username || '');
  if (uname.startsWith('m_') && /^[0-9a-f]{48}$/.test(pwd)) return false;
  return true;
}

const EXPLICIT_ONLY_PERMISSIONS = new Set([
  'projects.manual_approve',
  'projects.edit_workflow_vote',
  'project_list.view',
  'project_list.create',
  'project_list.edit',
  'project_list.delete',
]);

// Unified helper to collect position-inherited and group-inherited permissions
export function getUserPositionInheritance(user: { id: string; positionId?: string | null }): {
  permissionCodes: Set<string>;
  sources: Array<{
    sourceType: 'STRUCTURE_POSITION' | 'GROUP';
    structurePositionId?: string;
    positionId?: string;
    positionTitle?: string;
    structureId?: string;
    structureTitle?: string;
    groupId?: string;
    groupTitle?: string;
  }>;
} {
  const permissionCodes = new Set<string>();
  const sources: Array<{
    sourceType: 'STRUCTURE_POSITION' | 'GROUP';
    structurePositionId?: string;
    positionId?: string;
    positionTitle?: string;
    structureId?: string;
    structureTitle?: string;
    groupId?: string;
    groupTitle?: string;
  }> = [];
  const seenSourceIds = new Set<string>();

  try {
    const structPositions = db.prepare(`
      SELECT sp.id as structurePositionId, sp.structureId, sp.positionId,
             p.title as positionTitle, ps.title as structureTitle
      FROM structure_position_users spu
      JOIN structure_positions sp ON spu.structurePositionId = sp.id
      JOIN positions p ON sp.positionId = p.id
      LEFT JOIN project_structures ps ON sp.structureId = ps.id
      WHERE spu.userId = ?
      ORDER BY ps.orderIndex ASC, ps.title ASC, p.title ASC
    `).all(user.id) as Array<{
      structurePositionId: string;
      structureId: string;
      positionId: string;
      positionTitle: string;
      structureTitle?: string;
    }>;

    for (const sp of structPositions) {
      if (!seenSourceIds.has(`sp:${sp.structurePositionId}`)) {
        seenSourceIds.add(`sp:${sp.structurePositionId}`);
        sources.push({
          sourceType: 'STRUCTURE_POSITION',
          structurePositionId: sp.structurePositionId,
          positionId: sp.positionId,
          positionTitle: sp.positionTitle,
          structureId: sp.structureId,
          structureTitle: sp.structureTitle,
        });
      }
    }

    const structPosP = db.prepare(`
      SELECT DISTINCT spp.permissionCode
      FROM structure_position_users spu
      JOIN structure_position_permissions spp ON spu.structurePositionId = spp.structurePositionId
      WHERE spu.userId = ?
    `).all(user.id) as { permissionCode: string }[];
    structPosP.forEach((p) => permissionCodes.add(p.permissionCode));
  } catch (e) {}

  // Also inherit permissions from any user_groups the user belongs to
  try {
    const userGroups = db.prepare(`
      SELECT ug.id as groupId, ug.title as groupTitle
      FROM user_group_members ugm
      JOIN user_groups ug ON ugm.groupId = ug.id
      WHERE ugm.userId = ?
      ORDER BY ug.title ASC
    `).all(user.id) as Array<{ groupId: string; groupTitle: string }>;

    for (const grp of userGroups) {
      if (!seenSourceIds.has(`grp:${grp.groupId}`)) {
        seenSourceIds.add(`grp:${grp.groupId}`);
        sources.push({
          sourceType: 'GROUP',
          groupId: grp.groupId,
          groupTitle: grp.groupTitle,
        });
      }
    }

    const groupPerms = db.prepare(`
      SELECT DISTINCT gp.permissionCode
      FROM user_group_members ugm
      JOIN group_permissions gp ON ugm.groupId = gp.groupId
      WHERE ugm.userId = ?
    `).all(user.id) as { permissionCode: string }[];
    groupPerms.forEach((p) => permissionCodes.add(p.permissionCode));
  } catch (e) {}

  return { permissionCodes, sources };
}

// Unified helper to get all effective permissions for a user
// Always inherits permissions from structure positions & user groups unioned with explicit user permissions.
export function getUserPermissionsList(user: { id: string; role: string; positionId?: string | null; hasCustomPermissions?: number | boolean }): string[] {
  const combined = new Set<string>();

  try {
    const userP = db.prepare('SELECT permissionCode FROM user_permissions WHERE userId = ?').all(user.id) as { permissionCode: string }[];
    userP.forEach((p) => combined.add(p.permissionCode));
  } catch (e) {}

  const { permissionCodes: posInherited } = getUserPositionInheritance(user);
  posInherited.forEach((c) => combined.add(c));

  if (user.role === 'ADMIN') {
    const allP = db.prepare('SELECT code FROM permissions').all() as { code: string }[];
    return allP
      .map((p) => p.code)
      .filter((code) => !EXPLICIT_ONLY_PERMISSIONS.has(code) || combined.has(code));
  }

  return Array.from(combined);
}

// Check permission helper (supports single code or array of acceptable codes)
function hasPermission(user: any, permissionCode: string | string[]): boolean {
  if (!user) return false;
  const perms = Array.isArray(user.permissions) ? user.permissions : [];
  const checkSingle = (c: string) => {
    if (EXPLICIT_ONLY_PERMISSIONS.has(c)) {
      return perms.includes(c);
    }
    return user.role === 'ADMIN' || perms.includes(c);
  };
  if (Array.isArray(permissionCode)) {
    return permissionCode.some((c) => checkSingle(c));
  }
  return checkSingle(permissionCode);
}

function getUserSpecificFormIds(user: any): string[] {
  if (!user || !Array.isArray(user.permissions)) return [];
  const ids: string[] = [];
  for (const code of user.permissions) {
    if (typeof code === 'string' && code.startsWith(FORM_ACCESS_PERMISSION_PREFIX)) {
      const fid = code.slice(FORM_ACCESS_PERMISSION_PREFIX.length).trim();
      if (fid) ids.push(fid);
    }
  }
  return ids;
}

function hasAnySpecificFormPerm(user: any): boolean {
  return getUserSpecificFormIds(user).length > 0;
}

// Returns null when unrestricted (ADMIN or forms.manage / project_list.view, or no specific form filter applied);
// returns a Set<string> of allowed form IDs when user has one or more `form_access.<formId>` grants.
function getUserAllowedFormIds(user: any): Set<string> | null {
  if (!user) return new Set<string>();
  if (
    user.role === 'ADMIN' ||
    hasPermission(user, ['forms.manage', 'project_list.view'])
  ) {
    return null;
  }
  const specificIds = getUserSpecificFormIds(user);
  if (specificIds.length > 0) {
    return new Set(specificIds);
  }
  return null;
}

function canAccessFormsWorkspace(user: any): boolean {
  if (!user) return false;
  return (
    hasPermission(user, [
      'forms.view',
      'forms.submit',
      'forms.create',
      'forms.manage',
      'forms.view_all',
      'forms.edit',
      'forms.delete',
    ]) || hasAnySpecificFormPerm(user)
  );
}

function hasProjectCartableAccess(user: any): boolean {
  if (!user) return false;
  if (user.role === 'ADMIN') return true;
  return hasPermission(user, [
    'projects.view',
    'projects.cartable.view',
    'projects.create',
    'projects.edit',
    'projects.delete',
    'projects.workflow.forward',
    'voting.cast',
    'voting.confidential.view_all',
    'project_list.view',
  ]);
}

function hasFormCartableAccess(user: any): boolean {
  if (!user) return false;
  if (user.role === 'ADMIN') return true;
  return (
    hasPermission(user, [
      'forms.cartable_approve',
      'forms.view',
      'forms.submit',
      'forms.view_all',
      'forms.manage',
      'workflow.forward',
    ]) || hasAnySpecificFormPerm(user)
  );
}

function hasFormCartableOnlyMode(user: any): boolean {
  if (!user || user.role === 'ADMIN') return false;
  return hasFormCartableAccess(user) && !hasProjectCartableAccess(user);
}

// Majority calculator helper
function calculateMajorityForProject(projectId: string) {
  const votes = db.prepare('SELECT status FROM votes WHERE projectId = ?').all(projectId) as { status: string }[];
  if (votes.length === 0) {
    return { majority: 'PENDING', counts: { APPROVED: 0, REJECTED: 0, NEEDS_REVISION: 0, total: 0 } };
  }

  let approved = 0;
  let rejected = 0;
  let needsRevision = 0;

  for (const v of votes) {
    if (v.status === 'APPROVED') approved++;
    else if (v.status === 'REJECTED') rejected++;
    else if (v.status === 'NEEDS_REVISION') needsRevision++;
  }

  const max = Math.max(approved, rejected, needsRevision);
  const ties = [
    approved === max ? 'APPROVED' : null,
    rejected === max ? 'REJECTED' : null,
    needsRevision === max ? 'NEEDS_REVISION' : null,
  ].filter(Boolean);

  let majority = 'PENDING';
  if (ties.length === 1) {
    majority = ties[0] as string;
  } else {
    majority = 'TIED';
  }

  return {
    majority,
    counts: {
      APPROVED: approved,
      REJECTED: rejected,
      NEEDS_REVISION: needsRevision,
      total: votes.length,
    },
  };
}

// Audit & Status History Helper (records every project/workflow operation)
function recordProjectHistory(params: {
  projectId: string;
  stepOrder?: number | null;
  fromUserId: string;
  toPositionId?: string | null;
  action: string;
  comment?: string;
  createdAt?: string;
}) {
  try {
    db.prepare(`
      INSERT INTO workflow_logs (id, projectId, stepOrder, fromUserId, toPositionId, action, comment, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      `log-${randomUUID().substring(0, 8)}`,
      params.projectId,
      params.stepOrder || 1,
      params.fromUserId,
      params.toPositionId || null,
      params.action,
      params.comment || '',
      params.createdAt || new Date().toISOString()
    );
  } catch (e) {
    console.error('Failed to record project history:', e);
  }
}

// Enforce full choice & comment history permission (`workflow.history.view`) plus confidential vote masking
function sanitizeWorkflowLogsForViewer(
  logs: any[],
  viewer: any,
  getStepConfigForLog?: (log: any) => any
) {
  const canInspectConfidential = hasPermission(viewer, 'voting.confidential.view_all');
  const canInspectWorkflowHistory = hasPermission(viewer, [
    'workflow.history.view',
    'voting.confidential.view_all',
  ]);

  // Without workflow.history.view (or confidential view_all), a user only sees their own actions/comments
  const scopedLogs = canInspectWorkflowHistory
    ? logs
    : logs.filter((l) => viewer?.id && l.fromUserId === viewer.id);

  return scopedLogs.map((l) => {
    if (
      !canInspectConfidential &&
      viewer?.id !== l.fromUserId &&
      (l.action === 'VOTE_CAST' || l.action === 'VOTE_UPDATED')
    ) {
      return {
        ...l,
        comment: 'ثبت / بروزرسانی رای تخصصی در کارتابل (محتوای رای محرمانه است)',
      };
    }
    const stepCfg = getStepConfigForLog ? getStepConfigForLog(l) : null;
    const isStepVoteVisible = stepCfg?.showVotesInStatusHistory !== false;
    if (
      !isStepVoteVisible &&
      !canInspectWorkflowHistory &&
      viewer?.id !== l.fromUserId &&
      [
        'STEP_APPROVED',
        'STEP_REVISION',
        'STEP_REJECTED',
        'FORWARD',
        'FINAL_APPROVED',
        'MANUAL_APPROVED',
        'REJECTED',
        'STATUS_CHANGED',
      ].includes(l.action)
    ) {
      return {
        ...l,
        comment: 'جزئیات و توضیحات این اقدام محرمانه است (نیازمند دسترسی مشاهده جزئیات گردش کار)',
      };
    }
    return l;
  });
}

function toEnglishDigits(input: string): string {
  return String(input || '')
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
}

function normalizeIranMobile(raw: any): string | null {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  let cleaned = toEnglishDigits(String(raw)).replace(/[\s\-().]/g, '').trim();
  if (!cleaned) return null;
  if (cleaned.startsWith('0098')) {
    cleaned = '0' + cleaned.slice(4);
  } else if (cleaned.startsWith('+98')) {
    cleaned = '0' + cleaned.slice(3);
  } else if (cleaned.startsWith('98') && cleaned.length === 12) {
    cleaned = '0' + cleaned.slice(2);
  } else if (cleaned.startsWith('9') && cleaned.length === 10) {
    cleaned = '0' + cleaned;
  }
  if (!/^09\d{9}$/.test(cleaned)) return null;
  return cleaned;
}

type AuthLoginMode = 'BOTH' | 'USERNAME_ONLY' | 'MOBILE_ONLY';

function getAuthLoginMode(): AuthLoginMode {
  try {
    const row = db
      .prepare("SELECT value FROM system_settings WHERE key = 'auth_login_mode'")
      .get() as { value?: string } | undefined;
    if (row?.value === 'USERNAME_ONLY' || row?.value === 'MOBILE_ONLY') {
      return row.value;
    }
  } catch (e) {}
  return 'BOTH';
}

function getDefaultUserGroupIds(): string[] {
  try {
    const row = db
      .prepare("SELECT value FROM system_settings WHERE key = 'default_user_group_ids'")
      .get() as { value?: string } | undefined;
    if (!row?.value) return [];
    let parsed: any = [];
    try {
      parsed = JSON.parse(row.value);
    } catch {
      parsed = row.value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }
    if (!Array.isArray(parsed)) return [];
    const candidateIds = Array.from(
      new Set(
        parsed
          .filter((x) => typeof x === 'string' && x.trim().length > 0)
          .map((x) => x.trim())
      )
    );
    if (candidateIds.length === 0) return [];
    const existingRows = db.prepare('SELECT id FROM user_groups').all() as Array<{ id: string }>;
    const existingSet = new Set(existingRows.map((g) => g.id));
    return candidateIds.filter((id) => existingSet.has(id));
  } catch (e) {
    return [];
  }
}

function assignDefaultGroupsToUser(userId: string): string[] {
  const defaultGroupIds = getDefaultUserGroupIds();
  if (defaultGroupIds.length === 0) return [];
  const insMem = db.prepare(
    'INSERT OR IGNORE INTO user_group_members (groupId, userId) VALUES (?, ?)'
  );
  for (const gid of defaultGroupIds) {
    insMem.run(gid, userId);
  }
  return defaultGroupIds;
}

function getUserAssignedGroups(userId: string) {
  return db
    .prepare(`
      SELECT ug.id, ug.title, COALESCE(ug.color, 'indigo') as color
      FROM user_group_members ugm
      JOIN user_groups ug ON ugm.groupId = ug.id
      WHERE ugm.userId = ?
      ORDER BY ug.title ASC
    `)
    .all(userId);
}

function getUserStructurePositionSummary(userId: string): {
  positionTitle: string | null;
} {
  try {
    const rows = db.prepare(`
      SELECT pos.title as positionTitle
      FROM structure_position_users spu
      JOIN structure_positions sp ON spu.structurePositionId = sp.id
      JOIN positions pos ON sp.positionId = pos.id
      LEFT JOIN project_structures ps ON sp.structureId = ps.id
      WHERE spu.userId = ?
      ORDER BY ps.orderIndex ASC, ps.title ASC, pos.title ASC
    `).all(userId) as Array<{ positionTitle: string }>;
    if (rows.length === 0) return { positionTitle: null };
    const uniqueTitles = Array.from(new Set(rows.map((r) => r.positionTitle).filter(Boolean)));
    return { positionTitle: uniqueTitles.join('، ') || null };
  } catch {
    return { positionTitle: null };
  }
}

function hashOtpCode(phone: string, code: string): string {
  return createHmac('sha256', getServerHmacSecret())
    .update(`${phone}:${code}`)
    .digest('hex');
}

// --------------------------------------------------------------------------
// 1. AUTH & USERS
// --------------------------------------------------------------------------

apiRouter.post('/auth/login', (req: Request, res: Response) => {
  const loginMode = getAuthLoginMode();
  if (loginMode === 'MOBILE_ONLY') {
    return res.status(403).json({
      error: 'ورود با نام کاربری در تنظیمات سامانه غیرفعال شده است. لطفاً با شماره موبایل وارد شوید.',
    });
  }

  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ error: 'نام کاربری و رمز عبور الزامی است.' });
  }

  const userRow = db.prepare(`
    SELECT u.id, u.username, u.name, u.role, u.avatar, u.phone,
           u.hasSetPassword, u.password as _rawPwd
    FROM users u
    WHERE u.username = ? AND u.password = ?
  `).get(username.trim().toLowerCase(), password) as any;

  if (!userRow) {
    return res.status(401).json({ error: 'نام کاربری یا رمز عبور اشتباه است.' });
  }

  const hasSetPassword = computeUserHasSetPassword(userRow);
  const { _rawPwd, hasSetPassword: _hsp, ...user } = userRow;
  const permissions = getUserPermissionsList(user);
  const groups = getUserAssignedGroups(user.id);
  const structSummary = getUserStructurePositionSummary(user.id);
  const fullUser = {
    ...user,
    positionId: null,
    positionTitle: structSummary.positionTitle,
    positionColor: null,
    hasSetPassword,
    permissions,
    groups,
  };
  const token = createJwtToken({
    sub: user.id,
    username: user.username,
    role: user.role,
  });
  res.json({ token, user: fullUser });
});

// Mobile OTP Step 1: Send verification code via SMS (login or auto-register)
apiRouter.post('/auth/mobile/send-otp', async (req: Request, res: Response) => {
  const loginMode = getAuthLoginMode();
  if (loginMode === 'USERNAME_ONLY') {
    return res.status(403).json({
      error: 'ورود و ثبت‌نام با شماره موبایل در تنظیمات سامانه غیرفعال شده است.',
    });
  }

  const normalizedPhone = normalizeIranMobile(req.body?.phone);
  if (!normalizedPhone) {
    return res.status(400).json({
      error: 'لطفاً شماره موبایل معتبر ۱۱ رقمی (شروع با 09) وارد فرمایید.',
    });
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  // Rate limit: 60s cooldown between OTP requests for the same phone
  const existingOtp = db
    .prepare('SELECT lastSentAt FROM mobile_otp_codes WHERE phone = ?')
    .get(normalizedPhone) as { lastSentAt?: string } | undefined;
  if (existingOtp?.lastSentAt) {
    const elapsedSec = Math.floor((nowMs - new Date(existingOtp.lastSentAt).getTime()) / 1000);
    if (elapsedSec < 60) {
      const waitSeconds = 60 - elapsedSec;
      return res.status(429).json({
        error: `لطفاً ${waitSeconds} ثانیه دیگر برای ارسال مجدد کد تایید صبر کنید.`,
        waitSeconds,
      });
    }
  }

  const otpCode = String(randomInt(100000, 1000000));
  const codeHash = hashOtpCode(normalizedPhone, otpCode);
  const expiresAt = new Date(nowMs + 5 * 60 * 1000).toISOString();

  db.prepare(`
    INSERT INTO mobile_otp_codes (phone, codeHash, expiresAt, attempts, lastSentAt, createdAt)
    VALUES (?, ?, ?, 0, ?, ?)
    ON CONFLICT(phone) DO UPDATE SET
      codeHash = excluded.codeHash,
      expiresAt = excluded.expiresAt,
      attempts = 0,
      lastSentAt = excluded.lastSentAt,
      createdAt = excluded.createdAt
  `).run(normalizedPhone, codeHash, expiresAt, nowIso, nowIso);

  const settingRows = db
    .prepare("SELECT key, value FROM system_settings WHERE key LIKE 'sms_%' OR key = 'login_title'")
    .all() as Array<{ key: string; value: string }>;
  const settingsMap: Record<string, string> = {};
  for (const row of settingRows) {
    settingsMap[row.key] = row.value;
  }

  const appTitle = settingsMap.login_title?.trim() || 'سامانه شورا';
  const otpMessage = appendSmsCancelFooter(`کد تایید ورود به ${appTitle}: ${otpCode}\nمدت اعتبار: ۵ دقیقه`);

  let sendResult: SmsSendResult;
  if (settingsMap.sms_enabled === 'false' || !(settingsMap.sms_api_key || '').trim()) {
    sendResult = {
      success: true,
      simulated: true,
      timedOut: false,
      providerResponse: `ارسال آزمایشی کد تایید (درگاه پیامک فعال/پیکربندی نشده است — شماره: ${normalizedPhone})`,
    };
  } else {
    sendResult = await sendSmsViaProvider(normalizedPhone, otpMessage, settingsMap);
  }

  const logStatus = sendResult.timedOut
    ? 'TIMEOUT'
    : sendResult.success
    ? sendResult.simulated
      ? 'SIMULATED'
      : 'SENT'
    : 'FAILED';

  try {
    db.prepare(`
      INSERT INTO sms_logs (id, ruleId, recipientPhone, recipientName, message, eventType, status, providerResponse, sentAt)
      VALUES (?, NULL, ?, NULL, ?, 'OTP_LOGIN', ?, ?, ?)
    `).run(
      `sms-${randomUUID().substring(0, 8)}`,
      normalizedPhone,
      sendResult.simulated
        ? appendSmsCancelFooter(`کد تایید ورود به ${appTitle} (آزمایشی)`)
        : appendSmsCancelFooter(`کد تایید ورود به ${appTitle}`),
      logStatus,
      sendResult.providerResponse || '',
      nowIso
    );
  } catch (e) {}

  // در صورت Timeout (قطع ارتباط پس از ۲۰ ثانیه)، کد تایید همچنان معتبر نگه داشته می‌شود
  // تا اگر پیامک با تأخیر از سمت مخابرات رسید، کاربر بتواند کد را وارد کند.
  if (!sendResult.success && !sendResult.simulated && !sendResult.timedOut) {
    return res.status(502).json({
      error: sendResult.errorMessage
        ? `ارسال پیامک کد تایید ناموفق بود: ${sendResult.errorMessage}`
        : 'ارسال پیامک کد تایید ناموفق بود. لطفاً تنظیمات درگاه پیامک را بررسی کنید.',
    });
  }

  res.json({
    success: true,
    phone: normalizedPhone,
    expiresInSeconds: 300,
    simulated: Boolean(sendResult.simulated),
    timedOut: Boolean(sendResult.timedOut),
    ...(sendResult.timedOut
      ? {
          message:
            'پاسخ درگاه پیامک با تأخیر مواجه شد (Timeout ۲۰ ثانیه)، اما کد تایید همچنان معتبر است؛ در صورت دریافت پیامک، آن را در کادر زیر وارد کنید.',
        }
      : {}),
    ...(sendResult.simulated ? { demoCode: otpCode } : {}),
  });
});

// Mobile OTP Step 2: Verify code -> login existing user OR create new user & auto-assign default groups
apiRouter.post('/auth/mobile/verify-otp', (req: Request, res: Response) => {
  const loginMode = getAuthLoginMode();
  if (loginMode === 'USERNAME_ONLY') {
    return res.status(403).json({
      error: 'ورود و ثبت‌نام با شماره موبایل در تنظیمات سامانه غیرفعال شده است.',
    });
  }

  const normalizedPhone = normalizeIranMobile(req.body?.phone);
  const rawCode = toEnglishDigits(String(req.body?.code || '')).trim();
  const providedName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';

  if (!normalizedPhone || !/^\d{6}$/.test(rawCode)) {
    return res.status(400).json({
      error: 'شماره موبایل معتبر و کد تایید ۶ رقمی الزامی است.',
    });
  }

  const otpRow = db
    .prepare('SELECT * FROM mobile_otp_codes WHERE phone = ?')
    .get(normalizedPhone) as
    | { phone: string; codeHash: string; expiresAt: string; attempts: number }
    | undefined;

  if (!otpRow) {
    return res.status(400).json({
      error: 'کد تاییدی برای این شماره ثبت نشده یا قبلاً استفاده شده است. لطفاً کد جدید دریافت کنید.',
    });
  }

  if (new Date(otpRow.expiresAt).getTime() < Date.now()) {
    db.prepare('DELETE FROM mobile_otp_codes WHERE phone = ?').run(normalizedPhone);
    return res.status(400).json({
      error: 'کد تایید منقضی شده است. لطفاً درخواست کد جدید بدهید.',
    });
  }

  if (Number(otpRow.attempts || 0) >= 5) {
    db.prepare('DELETE FROM mobile_otp_codes WHERE phone = ?').run(normalizedPhone);
    return res.status(429).json({
      error: 'تعداد تلاش‌های اشتباه بیش از حد مجاز است. لطفاً کد جدید دریافت کنید.',
    });
  }

  const candidateHash = hashOtpCode(normalizedPhone, rawCode);
  const a = Buffer.from(candidateHash, 'utf8');
  const b = Buffer.from(otpRow.codeHash, 'utf8');
  const isMatch = a.length === b.length && timingSafeEqual(a, b);

  if (!isMatch) {
    db.prepare('UPDATE mobile_otp_codes SET attempts = attempts + 1 WHERE phone = ?').run(
      normalizedPhone
    );
    return res.status(401).json({
      error: 'کد تایید واردشده صحیح نیست.',
    });
  }

  // Consume OTP immediately (single-use)
  db.prepare('DELETE FROM mobile_otp_codes WHERE phone = ?').run(normalizedPhone);

  // Locate existing user by normalized phone
  const candidateUsers = db
    .prepare(`
      SELECT u.id, u.username, u.name, u.role, u.positionId, u.avatar, u.phone,
             u.hasSetPassword, u.password as _rawPwd,
             p.title as positionTitle, p.color as positionColor
      FROM users u
      LEFT JOIN positions p ON u.positionId = p.id
      WHERE u.phone IS NOT NULL AND TRIM(u.phone) != ''
      ORDER BY u.createdAt ASC
    `)
    .all() as any[];

  let userRow = candidateUsers.find((u) => normalizeIranMobile(u.phone) === normalizedPhone);
  let isNewUser = false;

  if (!userRow) {
    isNewUser = true;
    const newId = `usr-${randomUUID().substring(0, 8)}`;
    const cleanName = providedName.length >= 2 ? providedName : `کاربر ${normalizedPhone}`;
    const avatar = generateOfflineAvatarSvg(cleanName, newId);
    const createdAt = new Date().toISOString();
    const randomPassword = randomBytes(24).toString('hex');

    let baseUsername = `m_${normalizedPhone}`;
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(baseUsername)) {
      baseUsername = `m_${normalizedPhone}_${randomUUID().substring(0, 4)}`;
    }

    const createTx = db.transaction(() => {
      db.prepare(`
        INSERT INTO users (id, username, password, name, role, positionId, avatar, phone, hasSetPassword, createdAt)
        VALUES (?, ?, ?, ?, 'COUNCIL', NULL, ?, ?, 0, ?)
      `).run(newId, baseUsername, randomPassword, cleanName, avatar, normalizedPhone, createdAt);

      assignDefaultGroupsToUser(newId);
      // Do NOT auto-grant project cartable or form permissions on signup.
      // Permissions come strictly from configured default group(s) or explicit admin assignment.
    });
    createTx();

    userRow = db
      .prepare(`
        SELECT u.id, u.username, u.name, u.role, u.positionId, u.avatar, u.phone,
               u.hasSetPassword, u.password as _rawPwd,
               p.title as positionTitle, p.color as positionColor
        FROM users u
        LEFT JOIN positions p ON u.positionId = p.id
        WHERE u.id = ?
      `)
      .get(newId) as any;
  }

  const hasSetPassword = computeUserHasSetPassword(userRow);
  const { _rawPwd, hasSetPassword: _hsp, ...user } = userRow;
  const permissions = getUserPermissionsList(user);
  const groups = getUserAssignedGroups(user.id);
  const structSummary = getUserStructurePositionSummary(user.id);
  const fullUser = {
    ...user,
    positionId: null,
    positionTitle: structSummary.positionTitle,
    positionColor: null,
    hasSetPassword,
    permissions,
    groups,
  };
  const token = createJwtToken({
    sub: user.id,
    username: user.username,
    role: user.role,
  });
  res.json({ token, user: fullUser, isNewUser });
});

apiRouter.get('/auth/me', (req: Request, res: Response) => {
  const user = getCurrentUser(req);
  if (!user) {
    return res.status(401).json({ error: 'کاربر احراز هویت نشده است.' });
  }
  res.json({ user });
});

// User self password change (فقط رمز عبور خودش)
apiRouter.post('/auth/change-password', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser) {
    return res.status(401).json({ error: 'کاربر احراز هویت نشده است.' });
  }

  const { currentPassword, newPassword } = req.body || {};
  if (!newPassword || String(newPassword).trim().length < 4) {
    return res.status(400).json({ error: 'رمز عبور جدید باید حداقل ۴ کاراکتر باشد.' });
  }

  const dbUser = db
    .prepare('SELECT username, password, hasSetPassword FROM users WHERE id = ?')
    .get(currentUser.id) as any;
  if (!dbUser) {
    return res.status(404).json({ error: 'حساب کاربری یافت نشد.' });
  }

  const hasExistingPwd = computeUserHasSetPassword(dbUser);
  if (hasExistingPwd) {
    if (!currentPassword || dbUser.password !== currentPassword) {
      return res.status(400).json({ error: 'رمز عبور فعلی اشتباه است.' });
    }
  }

  db.prepare('UPDATE users SET password = ?, hasSetPassword = 1 WHERE id = ?').run(
    String(newPassword).trim(),
    currentUser.id
  );
  res.json({ success: true, message: 'رمز عبور با موفقیت تغییر یافت.' });
});

// User self profile edit: name, username, and optional password (فقط پروفایل خودش)
apiRouter.put('/auth/profile', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser) {
    return res.status(401).json({ error: 'کاربر احراز هویت نشده است.' });
  }

  const { name, username, currentPassword, newPassword } = req.body || {};
  const cleanName = typeof name === 'string' ? name.trim() : '';
  const cleanUsername = typeof username === 'string' ? username.trim().toLowerCase() : '';
  const cleanNewPassword = typeof newPassword === 'string' ? newPassword.trim() : '';

  if (cleanName.length < 2 || cleanName.length > 100) {
    return res.status(400).json({ error: 'نام و نام خانوادگی باید بین ۲ تا ۱۰۰ کاراکتر باشد.' });
  }
  if (!/^[a-z0-9._-]{3,40}$/.test(cleanUsername)) {
    return res.status(400).json({
      error: 'نام کاربری باید بین ۳ تا ۴۰ کاراکتر و شامل حروف کوچک انگلیسی، عدد یا علائم . _ - باشد.',
    });
  }

  const dbUser = db
    .prepare('SELECT id, username, name, password, avatar, hasSetPassword FROM users WHERE id = ?')
    .get(currentUser.id) as any;
  if (!dbUser) {
    return res.status(404).json({ error: 'حساب کاربری یافت نشد.' });
  }

  const effectiveHasSetPassword = computeUserHasSetPassword(dbUser);
  const usernameChanged = cleanUsername !== String(dbUser.username || '').toLowerCase();
  const wantsPasswordChange = cleanNewPassword.length > 0;

  if (wantsPasswordChange && cleanNewPassword.length < 4) {
    return res.status(400).json({ error: 'رمز عبور جدید باید حداقل ۴ کاراکتر باشد.' });
  }
  if (wantsPasswordChange && effectiveHasSetPassword && cleanNewPassword === dbUser.password) {
    return res.status(400).json({ error: 'رمز عبور جدید نمی‌تواند مشابه رمز عبور فعلی باشد.' });
  }

  if ((usernameChanged || wantsPasswordChange) && effectiveHasSetPassword) {
    if (!currentPassword || typeof currentPassword !== 'string') {
      return res.status(400).json({
        error: 'برای تغییر نام کاربری یا رمز عبور، وارد کردن رمز عبور فعلی الزامی است.',
      });
    }
    if (dbUser.password !== currentPassword) {
      return res.status(400).json({ error: 'رمز عبور فعلی اشتباه است.' });
    }
  }

  if (usernameChanged) {
    const duplicate = db
      .prepare('SELECT id FROM users WHERE LOWER(username) = ? AND id != ?')
      .get(cleanUsername, currentUser.id);
    if (duplicate) {
      return res.status(400).json({
        error: 'این نام کاربری قبلاً توسط کاربر دیگری ثبت شده است. لطفاً نام کاربری دیگری انتخاب کنید.',
      });
    }
  }

  const nextAvatar =
    cleanName !== dbUser.name &&
    (!dbUser.avatar || String(dbUser.avatar).startsWith('data:image/svg+xml'))
      ? generateOfflineAvatarSvg(cleanName, currentUser.id)
      : dbUser.avatar || '';

  try {
    if (wantsPasswordChange) {
      db.prepare(`
        UPDATE users
        SET name = ?, username = ?, avatar = ?, password = ?, hasSetPassword = 1
        WHERE id = ?
      `).run(cleanName, cleanUsername, nextAvatar, cleanNewPassword, currentUser.id);
    } else {
      db.prepare(`
        UPDATE users
        SET name = ?, username = ?, avatar = ?
        WHERE id = ?
      `).run(cleanName, cleanUsername, nextAvatar, currentUser.id);
    }
  } catch (err: any) {
    if (err?.message && err.message.includes('UNIQUE')) {
      return res.status(400).json({ error: 'این نام کاربری قبلاً در سامانه ثبت شده است.' });
    }
    return res.status(500).json({ error: 'خطا در بروزرسانی مشخصات پروفایل.' });
  }

  const updatedRow = db
    .prepare(`
      SELECT u.id, u.username, u.name, u.role, u.avatar, u.phone,
             u.hasSetPassword, u.password as _rawPwd
      FROM users u
      WHERE u.id = ?
    `)
    .get(currentUser.id) as any;

  const hasSetPassword = computeUserHasSetPassword(updatedRow);
  const { _rawPwd, hasSetPassword: _hsp, ...user } = updatedRow;
  const permissions = getUserPermissionsList(user);
  const groups = getUserAssignedGroups(user.id);
  const structSummary = getUserStructurePositionSummary(user.id);
  const fullUser = {
    ...user,
    positionId: null,
    positionTitle: structSummary.positionTitle,
    positionColor: null,
    hasSetPassword,
    permissions,
    groups,
  };
  const token = createJwtToken({
    sub: user.id,
    username: user.username,
    role: user.role,
  });

  res.json({
    success: true,
    message: 'مشخصات پروفایل کاربری با موفقیت بروزرسانی شد.',
    token,
    user: fullUser,
  });
});

// Forgot password request from login screen (عمومی)
apiRouter.post('/auth/forgot-password', (req: Request, res: Response) => {
  const { username, phone, note } = req.body;
  if (!username || !username.trim()) {
    return res.status(400).json({ error: 'نام کاربری الزامی است.' });
  }

  const cleanUsername = username.trim().toLowerCase();
  const user = db.prepare('SELECT id, name, username, phone FROM users WHERE username = ?').get(cleanUsername) as any;
  if (!user) {
    return res.status(404).json({ error: 'کاربری با این نام کاربری در سامانه یافت نشد.' });
  }

  const now = new Date().toISOString();
  const existingPending = db.prepare("SELECT id FROM password_reset_requests WHERE username = ? AND status = 'PENDING'").get(cleanUsername) as any;

  if (existingPending) {
    db.prepare(`
      UPDATE password_reset_requests
      SET phone = ?, adminNote = ?, requestedAt = ?
      WHERE id = ?
    `).run(phone?.trim() || user.phone || null, note?.trim() || null, now, existingPending.id);
    return res.json({ success: true, requestId: existingPending.id, message: 'درخواست شما از قبل ثبت شده و در انتظار تایید مدیر است.' });
  }

  const reqId = `rst-${randomUUID().substring(0, 8)}`;
  db.prepare(`
    INSERT INTO password_reset_requests (id, userId, username, fullName, phone, status, adminNote, requestedAt)
    VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?)
  `).run(reqId, user.id, user.username, user.name, phone?.trim() || user.phone || null, note?.trim() || null, now);

  res.json({ success: true, requestId: reqId, message: 'درخواست تغییر رمز با موفقیت در کارتابل مدیر ثبت شد.' });
});

// Check status of forgot password request (عمومی)
apiRouter.get('/auth/reset-status/:username', (req: Request, res: Response) => {
  const { username } = req.params;
  const cleanUsername = username.trim().toLowerCase();

  const latest = db.prepare(`
    SELECT prr.*, u.name as resolvedByName
    FROM password_reset_requests prr
    LEFT JOIN users u ON prr.resolvedBy = u.id
    WHERE prr.username = ?
    ORDER BY prr.requestedAt DESC
    LIMIT 1
  `).get(cleanUsername) as any;

  if (!latest) {
    return res.json({ found: false });
  }

  res.json({ found: true, request: latest });
});

// Admin list of password reset requests
apiRouter.get('/password-reset-requests', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || (currentUser.role !== 'ADMIN' && !hasPermission(currentUser, 'system.users.edit'))) {
    return res.status(403).json({ error: 'فقط مدیر جلسه مجاز به مشاهده درخواست‌های بازیابی رمز است.' });
  }

  const requests = db.prepare(`
    SELECT prr.*, u.name as resolvedByName
    FROM password_reset_requests prr
    LEFT JOIN users u ON prr.resolvedBy = u.id
    ORDER BY prr.requestedAt DESC
  `).all() as any[];

  res.json({ requests });
});

// Admin resolves (approves with new password or rejects) a reset request
apiRouter.post('/password-reset-requests/:id/resolve', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || (currentUser.role !== 'ADMIN' && !hasPermission(currentUser, 'system.users.edit'))) {
    return res.status(403).json({ error: 'فقط مدیر جلسه مجاز به تایید یا تغییر رمز عبور کاربران است.' });
  }

  const { id } = req.params;
  const { action, newPassword, adminNote } = req.body;

  const currentReq = db.prepare('SELECT * FROM password_reset_requests WHERE id = ?').get(id) as any;
  if (!currentReq) {
    return res.status(404).json({ error: 'درخواست یافت نشد.' });
  }

  const now = new Date().toISOString();

  if (action === 'APPROVE') {
    if (!newPassword || newPassword.trim().length < 4) {
      return res.status(400).json({ error: 'رمز عبور جدید باید حداقل ۴ کاراکتر باشد.' });
    }

    const cleanPass = newPassword.trim();
    const tx = db.transaction(() => {
      // 1. Update user password
      db.prepare('UPDATE users SET password = ? WHERE username = ?').run(cleanPass, currentReq.username);

      // 2. Mark request approved with issued password
      db.prepare(`
        UPDATE password_reset_requests
        SET status = 'APPROVED', newPassword = ?, resolvedAt = ?, resolvedBy = ?, adminNote = ?
        WHERE id = ?
      `).run(cleanPass, now, currentUser.id, adminNote?.trim() || null, id);
    });
    tx();

    // Determine phone number of requester (entered in request or in user profile)
    let recipientPhone = currentReq.phone ? currentReq.phone.trim() : '';
    if (!recipientPhone && currentReq.userId) {
      const u = db.prepare('SELECT phone FROM users WHERE id = ?').get(currentReq.userId) as any;
      if (u?.phone) recipientPhone = u.phone.trim();
    }

    // Trigger SMS notification to user if rule exists
    triggerSmsForEvent({
      eventType: 'PASSWORD_RESET',
      targetUserId: currentReq.userId,
      targetPhone: recipientPhone,
      targetUserName: currentReq.fullName || currentReq.username,
      actor: currentUser,
      extraData: {
        new_password: cleanPass,
        password: cleanPass,
        username: currentReq.username,
        requester_name: currentReq.fullName || currentReq.username,
        admin_note: adminNote?.trim() || '',
      },
    }).catch(console.error);

    return res.json({ success: true, message: `رمز عبور جدید برای کاربر «${currentReq.fullName || currentReq.username}» ثبت گردید.` });
  } else {
    db.prepare(`
      UPDATE password_reset_requests
      SET status = 'REJECTED', resolvedAt = ?, resolvedBy = ?, adminNote = ?
      WHERE id = ?
    `).run(now, currentUser.id, adminNote?.trim() || null, id);

    return res.json({ success: true, message: 'درخواست رد شد.' });
  }
});

apiRouter.get('/users', (_req: Request, res: Response) => {
  const users = db.prepare(`
    SELECT u.id, u.username, u.name, u.role, u.avatar, u.phone, u.createdAt
    FROM users u
    ORDER BY u.role DESC, u.name ASC
  `).all() as any[];

  const structPositionsRows = db.prepare(`
    SELECT spu.userId, sp.id as structurePositionId, sp.structureId, ps.title as structureTitle, sp.positionId, pos.title as positionTitle
    FROM structure_position_users spu
    JOIN structure_positions sp ON spu.structurePositionId = sp.id
    JOIN project_structures ps ON sp.structureId = ps.id
    JOIN positions pos ON sp.positionId = pos.id
    ORDER BY ps.title ASC, pos.title ASC
  `).all() as Array<{
    userId: string;
    structurePositionId: string;
    structureId: string;
    structureTitle: string;
    positionId: string;
    positionTitle: string;
  }>;

  const groupMemberRows = db.prepare(`
    SELECT ugm.userId, ug.id as groupId, ug.title as groupTitle, ug.color as groupColor
    FROM user_group_members ugm
    JOIN user_groups ug ON ugm.groupId = ug.id
    ORDER BY ug.title ASC
  `).all() as Array<{ userId: string; groupId: string; groupTitle: string; groupColor?: string }>;

  // Attach unified permissions, structure positions & groups for each user (positions come strictly from structures)
  const result = users.map((u) => {
    const permissions = getUserPermissionsList(u);
    const structurePositions = structPositionsRows
      .filter((r) => r.userId === u.id)
      .map(({ structurePositionId, structureId, structureTitle, positionId, positionTitle }) => ({
        structurePositionId,
        structureId,
        structureTitle,
        positionId,
        positionTitle,
      }));
    const uniqueTitles = Array.from(new Set(structurePositions.map((sp) => sp.positionTitle).filter(Boolean)));
    const groups = groupMemberRows
      .filter((g) => g.userId === u.id)
      .map(({ groupId, groupTitle, groupColor }) => ({
        id: groupId,
        title: groupTitle,
        color: groupColor || 'indigo',
      }));
    return {
      ...u,
      positionId: null,
      positionTitle: uniqueTitles.join('، ') || null,
      positionColor: null,
      permissions,
      structurePositions,
      groups,
    };
  });

  res.json({ users: result });
});

apiRouter.post('/users', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'system.users.create')) {
    return res.status(403).json({ error: 'شما دسترسی لازم برای تعریف کاربر جدید را ندارید.' });
  }

  const { username, password, name, role, phone } = req.body;
  if (!username || !password || !name) {
    return res.status(400).json({ error: 'نام، نام کاربری و رمز عبور الزامی هستند.' });
  }

  // STRICT REQUIREMENT: "هرکسی نتونه ادمین اضاف کنه"
  if (role === 'ADMIN' && !hasPermission(currentUser, 'system.users.assign_admin')) {
    return res.status(403).json({
      error: 'خطای عدم دسترسی: شما مجاز به ارتقای کاربر به سطح «مدیر/ادمین» نیستید. این مجوز فقط در اختیار مدیر ارشد است.',
    });
  }

  const id = `usr-${randomUUID().substring(0, 8)}`;
  const avatar = generateOfflineAvatarSvg(name, id);

  try {
    const cleanUsername = username.trim().toLowerCase();
    const cleanName = name.trim();
    const effectiveRole = role === 'ADMIN' ? 'ADMIN' : 'COUNCIL';
    const createdAt = new Date().toISOString();

    const tx = db.transaction(() => {
      db.prepare(`
        INSERT INTO users (id, username, password, name, role, positionId, avatar, phone, createdAt)
        VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)
      `).run(
        id,
        cleanUsername,
        password,
        cleanName,
        effectiveRole,
        avatar,
        phone || '',
        createdAt
      );

      // Auto-assign configured default user groups from system settings (no forced project cartable grant)
      assignDefaultGroupsToUser(id);
    });
    tx();

    const newUser = db.prepare(`
      SELECT u.id, u.username, u.name, u.role, u.avatar, u.phone, u.createdAt
      FROM users u
      WHERE u.id = ?
    `).get(id) as any;

    const permissions = newUser ? getUserPermissionsList(newUser) : [];
    const groups = newUser ? getUserAssignedGroups(newUser.id) : [];
    res.json({
      success: true,
      user: newUser
        ? { ...newUser, positionId: null, positionTitle: null, positionColor: null, permissions, groups }
        : null,
    });
  } catch (err: any) {
    if (err.message && err.message.includes('UNIQUE')) {
      return res.status(400).json({ error: 'این نام کاربری قبلاً در سامانه ثبت شده است.' });
    }
    res.status(500).json({ error: 'خطا در ثبت کاربر جدید.' });
  }
});

apiRouter.put('/users/:id', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'system.users.edit')) {
    return res.status(403).json({ error: 'شما دسترسی لازم برای ویرایش کاربران را ندارید.' });
  }

  const { id } = req.params;
  const { name, role, phone, password } = req.body;

  // STRICT REQUIREMENT: Prevent appointing admin if lacking permission
  if (role === 'ADMIN' && !hasPermission(currentUser, 'system.users.assign_admin')) {
    const existing = db.prepare('SELECT role FROM users WHERE id = ?').get(id) as any;
    if (existing?.role !== 'ADMIN') {
      return res.status(403).json({
        error: 'خطای عدم دسترسی: شما مجاز به ارتقای کاربر به سطح «مدیر/ادمین» نیستید.',
      });
    }
  }

  try {
    if (password && password.trim()) {
      db.prepare(`
        UPDATE users
        SET name = ?, role = ?, positionId = NULL, phone = ?, password = ?, hasSetPassword = 1
        WHERE id = ?
      `).run(name, role, phone || '', password.trim(), id);
    } else {
      db.prepare(`
        UPDATE users
        SET name = ?, role = ?, positionId = NULL, phone = ?
        WHERE id = ?
      `).run(name, role, phone || '', id);
    }

    const updatedUser = db.prepare(`
      SELECT u.id, u.username, u.name, u.role, u.avatar, u.phone, u.createdAt
      FROM users u
      WHERE u.id = ?
    `).get(id) as any;
    const structSummary = updatedUser ? getUserStructurePositionSummary(updatedUser.id) : { positionTitle: null };

    res.json({
      success: true,
      user: updatedUser
        ? { ...updatedUser, positionId: null, positionTitle: structSummary.positionTitle, positionColor: null }
        : null,
    });
  } catch (err: any) {
    res.status(500).json({ error: 'خطا در بروزرسانی کاربر.' });
  }
});

apiRouter.delete('/users/:id', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'system.users.delete')) {
    return res.status(403).json({ error: 'شما مجاز به حذف کاربران نیستید.' });
  }
  const { id } = req.params;
  if (id === currentUser.id) {
    return res.status(400).json({ error: 'شما نمی‌توانید حساب کاربری خودتان را حذف کنید.' });
  }

  db.prepare('DELETE FROM users WHERE id = ?').run(id);
  res.json({ success: true });
});

// --------------------------------------------------------------------------
// 2. PERMISSIONS TREE (ساختار درختی دسترسی‌ها)
// --------------------------------------------------------------------------

apiRouter.get('/permissions', (_req: Request, res: Response) => {
  const allPerms = db.prepare(`
    SELECT * FROM permissions
    ORDER BY category ASC, code ASC
  `).all() as any[];

  // Organize into tree
  const rootNodes = allPerms.filter((p) => !p.parentCode);
  const tree = rootNodes.map((root) => {
    const children = allPerms.filter((p) => p.parentCode === root.code);
    return {
      ...root,
      children,
    };
  });

  res.json({ permissions: allPerms, tree });
});

// Structure-position scoped permissions endpoints
apiRouter.get('/structure-positions', (_req: Request, res: Response) => {
  const rows = db.prepare(`
    SELECT sp.id, sp.structureId, sp.positionId, sp.parentId, sp.orderIndex,
           ps.title as structureTitle, ps.code as structureCode,
           p.title as positionTitle,
           parentP.title as parentTitle
    FROM structure_positions sp
    JOIN project_structures ps ON sp.structureId = ps.id
    JOIN positions p ON sp.positionId = p.id
    LEFT JOIN structure_positions parentSp ON sp.parentId = parentSp.id
    LEFT JOIN positions parentP ON parentSp.positionId = parentP.id
    ORDER BY ps.orderIndex ASC, ps.title ASC, sp.orderIndex ASC, p.title ASC
  `).all() as any[];

  const userCountsRaw = db.prepare(`
    SELECT structurePositionId, COUNT(*) as cnt
    FROM structure_position_users
    GROUP BY structurePositionId
  `).all() as Array<{ structurePositionId: string; cnt: number }>;
  const userCountMap = new Map(userCountsRaw.map((r) => [r.structurePositionId, r.cnt]));

  const permsRaw = db.prepare(`
    SELECT structurePositionId, permissionCode
    FROM structure_position_permissions
  `).all() as Array<{ structurePositionId: string; permissionCode: string }>;
  const permMap = new Map<string, string[]>();
  for (const r of permsRaw) {
    const list = permMap.get(r.structurePositionId) || [];
    list.push(r.permissionCode);
    permMap.set(r.structurePositionId, list);
  }

  const structurePositions = rows.map((r) => {
    const permissions = permMap.get(r.id) || [];
    return {
      ...r,
      userCount: userCountMap.get(r.id) || 0,
      permissionCount: permissions.length,
      permissions,
    };
  });

  res.json({ structurePositions });
});

apiRouter.get('/structure-positions/:spId/permissions', (req: Request, res: Response) => {
  const { spId } = req.params;
  const sp = db.prepare(`
    SELECT sp.id, sp.structureId, sp.positionId, ps.title as structureTitle, p.title as positionTitle
    FROM structure_positions sp
    JOIN project_structures ps ON sp.structureId = ps.id
    JOIN positions p ON sp.positionId = p.id
    WHERE sp.id = ?
  `).get(spId) as any;

  if (!sp) {
    return res.status(404).json({ error: 'سمت مورد نظر در ساختار یافت نشد.' });
  }

  const perms = db.prepare(`
    SELECT permissionCode FROM structure_position_permissions
    WHERE structurePositionId = ?
  `).all(spId) as { permissionCode: string }[];

  res.json({
    permissions: perms.map((p) => p.permissionCode),
    structurePosition: sp,
  });
});

apiRouter.put('/structure-positions/:spId/permissions', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'system.permissions.manage')) {
    return res.status(403).json({ error: 'تنها مدیر ارشد با مجوز مدیریت دسترسی‌ها امکان تغییر ماتریس مجوزها را دارد.' });
  }

  const { spId } = req.params;
  const { permissions } = req.body as { permissions: string[] };

  if (!Array.isArray(permissions)) {
    return res.status(400).json({ error: 'لیست مجوزها نامعتبر است.' });
  }

  const spExists = db.prepare('SELECT id FROM structure_positions WHERE id = ?').get(spId);
  if (!spExists) {
    return res.status(404).json({ error: 'گره سمت در ساختار یافت نشد.' });
  }

  const deleteStmt = db.prepare('DELETE FROM structure_position_permissions WHERE structurePositionId = ?');
  const insertStmt = db.prepare('INSERT OR IGNORE INTO structure_position_permissions (structurePositionId, permissionCode) VALUES (?, ?)');

  const tx = db.transaction(() => {
    deleteStmt.run(spId);
    for (const code of permissions) {
      insertStmt.run(spId, code);
    }
  });

  tx();

  res.json({ success: true, count: permissions.length });
});

apiRouter.get('/positions/:id/permissions', (req: Request, res: Response) => {
  const { id } = req.params;
  const perms = db.prepare(`
    SELECT permissionCode FROM position_permissions
    WHERE positionId = ?
  `).all(id) as { permissionCode: string }[];
  res.json({ permissions: perms.map((p) => p.permissionCode) });
});

apiRouter.put('/positions/:id/permissions', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'system.permissions.manage')) {
    return res.status(403).json({ error: 'تنها مدیر ارشد با مجوز مدیریت دسترسی‌ها امکان تغییر ماتریس مجوزها را دارد.' });
  }

  const { id: positionId } = req.params;
  const { permissions } = req.body as { permissions: string[] };

  if (!Array.isArray(permissions)) {
    return res.status(400).json({ error: 'لیست مجوزها نامعتبر است.' });
  }

  const deleteStmt = db.prepare('DELETE FROM position_permissions WHERE positionId = ?');
  const insertStmt = db.prepare('INSERT INTO position_permissions (positionId, permissionCode) VALUES (?, ?)');

  const tx = db.transaction(() => {
    deleteStmt.run(positionId);
    for (const code of permissions) {
      insertStmt.run(positionId, code);
    }
  });

  tx();

  res.json({ success: true, count: permissions.length });
});

apiRouter.get('/users/:id/permissions', (req: Request, res: Response) => {
  const { id: userId } = req.params;
  const user = db.prepare('SELECT id, name, username, role, positionId, hasCustomPermissions FROM users WHERE id = ?').get(userId) as any;
  if (!user) {
    return res.status(404).json({ error: 'کاربر یافت نشد.' });
  }

  const effective = getUserPermissionsList(user);

  // Custom direct user permissions
  const custom = db.prepare('SELECT permissionCode FROM user_permissions WHERE userId = ?').all(userId) as { permissionCode: string }[];

  // Inherited permissions from primary position + all structure positions
  const { permissionCodes: inheritedSet, sources: inheritedSources } = getUserPositionInheritance(user);

  res.json({
    permissions: effective,
    customPermissions: custom.map((c) => c.permissionCode),
    inheritedPermissions: Array.from(inheritedSet),
    inheritedSources,
    hasCustomPermissions: Boolean(user.hasCustomPermissions),
  });
});

apiRouter.put('/users/:id/permissions', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'system.permissions.manage')) {
    return res.status(403).json({ error: 'تنها مدیر ارشد با مجوز مدیریت دسترسی‌ها امکان تغییر مجوزهای کاربر را دارد.' });
  }

  const { id: userId } = req.params;
  const { permissions } = req.body as { permissions: string[] };

  if (!Array.isArray(permissions)) {
    return res.status(400).json({ error: 'لیست مجوزها نامعتبر است.' });
  }

  const deleteStmt = db.prepare('DELETE FROM user_permissions WHERE userId = ?');
  const insertStmt = db.prepare('INSERT INTO user_permissions (userId, permissionCode) VALUES (?, ?)');
  const updateFlagStmt = db.prepare('UPDATE users SET hasCustomPermissions = 1 WHERE id = ?');

  const tx = db.transaction(() => {
    deleteStmt.run(userId);
    for (const code of permissions) {
      insertStmt.run(userId, code);
    }
    updateFlagStmt.run(userId);
  });

  tx();

  res.json({ success: true, count: permissions.length });
});

apiRouter.post('/users/:id/permissions/reset', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'system.permissions.manage')) {
    return res.status(403).json({ error: 'تنها مدیر ارشد با مجوز مدیریت دسترسی‌ها امکان بازنشانی مجوزها را دارد.' });
  }

  const { id: userId } = req.params;
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM user_permissions WHERE userId = ?').run(userId);
    db.prepare('UPDATE users SET hasCustomPermissions = 0 WHERE id = ?').run(userId);
  });
  tx();

  res.json({ success: true });
});

// --------------------------------------------------------------------------
// 2.5. USER GROUPS & GROUP PERMISSIONS (گروه‌بندی کاربران و دسترسی گروهی)
// --------------------------------------------------------------------------

apiRouter.get('/groups', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser) {
    return res.status(401).json({ error: 'کاربر احراز هویت نشده است.' });
  }

  const groups = db.prepare(`
    SELECT * FROM user_groups
    ORDER BY createdAt DESC, title ASC
  `).all() as any[];

  const membersRaw = db.prepare(`
    SELECT ugm.groupId, u.id, u.name, u.username, u.role, u.avatar, p.title as positionTitle
    FROM user_group_members ugm
    JOIN users u ON ugm.userId = u.id
    LEFT JOIN positions p ON u.positionId = p.id
    ORDER BY u.name ASC
  `).all() as any[];

  const permsRaw = db.prepare(`
    SELECT groupId, permissionCode FROM group_permissions
  `).all() as Array<{ groupId: string; permissionCode: string }>;

  const enriched = groups.map((g) => {
    const members = membersRaw
      .filter((m) => m.groupId === g.id)
      .map(({ id, name, username, role, avatar, positionTitle }) => ({
        id,
        name,
        username,
        role,
        avatar,
        positionTitle,
      }));
    const permissions = permsRaw
      .filter((p) => p.groupId === g.id)
      .map((p) => p.permissionCode);
    return {
      ...g,
      memberCount: members.length,
      permissionCount: permissions.length,
      members,
      permissions,
    };
  });

  res.json({ groups: enriched });
});

apiRouter.post('/groups', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, ['system.permissions.manage', 'system.users.edit', 'system.users.create'])) {
    return res.status(403).json({ error: 'شما مجوز ایجاد گروه کاربری جدید را ندارید.' });
  }

  const { title, description, color, userIds } = req.body as {
    title?: string;
    description?: string;
    color?: string;
    userIds?: string[];
  };

  if (!title || !title.trim()) {
    return res.status(400).json({ error: 'عنوان گروه کاربری الزامی است.' });
  }

  const id = `grp-${randomUUID().substring(0, 8)}`;
  const now = new Date().toISOString();

  try {
    const tx = db.transaction(() => {
      db.prepare(`
        INSERT INTO user_groups (id, title, description, color, createdAt)
        VALUES (?, ?, ?, ?, ?)
      `).run(id, title.trim(), (description || '').trim(), color || 'indigo', now);

      if (Array.isArray(userIds)) {
        const insMem = db.prepare('INSERT OR IGNORE INTO user_group_members (groupId, userId) VALUES (?, ?)');
        for (const uid of userIds) {
          if (typeof uid === 'string' && uid.trim()) {
            insMem.run(id, uid.trim());
          }
        }
      }
    });
    tx();

    const created = db.prepare('SELECT * FROM user_groups WHERE id = ?').get(id);
    res.json({ success: true, group: created });
  } catch (err: any) {
    if (err.message && err.message.includes('UNIQUE')) {
      return res.status(400).json({ error: 'گروهی با این نام قبلاً ثبت شده است.' });
    }
    res.status(500).json({ error: 'خطا در ثبت گروه کاربری.' });
  }
});

apiRouter.put('/groups/:id', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, ['system.permissions.manage', 'system.users.edit'])) {
    return res.status(403).json({ error: 'شما مجوز ویرایش گروه کاربری را ندارید.' });
  }

  const { id } = req.params;
  const existing = db.prepare('SELECT id FROM user_groups WHERE id = ?').get(id);
  if (!existing) {
    return res.status(404).json({ error: 'گروه کاربری یافت نشد.' });
  }

  const { title, description, color, userIds } = req.body as {
    title?: string;
    description?: string;
    color?: string;
    userIds?: string[];
  };

  if (!title || !title.trim()) {
    return res.status(400).json({ error: 'عنوان گروه کاربری الزامی است.' });
  }

  try {
    const tx = db.transaction(() => {
      db.prepare(`
        UPDATE user_groups
        SET title = ?, description = ?, color = ?
        WHERE id = ?
      `).run(title.trim(), (description || '').trim(), color || 'indigo', id);

      if (Array.isArray(userIds)) {
        db.prepare('DELETE FROM user_group_members WHERE groupId = ?').run(id);
        const insMem = db.prepare('INSERT OR IGNORE INTO user_group_members (groupId, userId) VALUES (?, ?)');
        for (const uid of userIds) {
          if (typeof uid === 'string' && uid.trim()) {
            insMem.run(id, uid.trim());
          }
        }
      }
    });
    tx();

    const updated = db.prepare('SELECT * FROM user_groups WHERE id = ?').get(id);
    res.json({ success: true, group: updated });
  } catch (err: any) {
    if (err.message && err.message.includes('UNIQUE')) {
      return res.status(400).json({ error: 'گروهی با این نام قبلاً ثبت شده است.' });
    }
    res.status(500).json({ error: 'خطا در بروزرسانی گروه کاربری.' });
  }
});

apiRouter.delete('/groups/:id', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, ['system.permissions.manage', 'system.users.delete'])) {
    return res.status(403).json({ error: 'شما مجوز حذف گروه کاربری را ندارید.' });
  }

  const { id } = req.params;
  const existing = db.prepare('SELECT id FROM user_groups WHERE id = ?').get(id);
  if (!existing) {
    return res.status(404).json({ error: 'گروه کاربری یافت نشد.' });
  }

  db.prepare('DELETE FROM user_groups WHERE id = ?').run(id);
  res.json({ success: true });
});

apiRouter.get('/groups/:id/permissions', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser) {
    return res.status(401).json({ error: 'کاربر احراز هویت نشده است.' });
  }
  const { id } = req.params;
  const perms = db.prepare(`
    SELECT permissionCode FROM group_permissions
    WHERE groupId = ?
  `).all(id) as { permissionCode: string }[];
  res.json({ permissions: perms.map((p) => p.permissionCode) });
});

apiRouter.put('/groups/:id/permissions', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'system.permissions.manage')) {
    return res.status(403).json({ error: 'تنها دارنده مجوز مدیریت ماتریس دسترسی‌ها امکان تنظیم دسترسی گروه را دارد.' });
  }

  const { id } = req.params;
  const { permissions } = req.body as { permissions: string[] };
  if (!Array.isArray(permissions)) {
    return res.status(400).json({ error: 'لیست مجوزها نامعتبر است.' });
  }

  const groupExists = db.prepare('SELECT id FROM user_groups WHERE id = ?').get(id);
  if (!groupExists) {
    return res.status(404).json({ error: 'گروه کاربری یافت نشد.' });
  }

  const deleteStmt = db.prepare('DELETE FROM group_permissions WHERE groupId = ?');
  const insertStmt = db.prepare('INSERT OR IGNORE INTO group_permissions (groupId, permissionCode) VALUES (?, ?)');

  const tx = db.transaction(() => {
    deleteStmt.run(id);
    for (const code of permissions) {
      if (typeof code === 'string' && code.trim()) {
        insertStmt.run(id, code.trim());
      }
    }
  });
  tx();

  res.json({ success: true, count: permissions.length });
});

// --------------------------------------------------------------------------
// 3. POSITIONS & ORGANIZATIONAL TREE (ساختار درختی سمت‌ها)
// --------------------------------------------------------------------------

apiRouter.get('/positions', (_req: Request, res: Response) => {
  const positions = db.prepare(`
    SELECT p.*, parent.title as parentTitle
    FROM positions p
    LEFT JOIN positions parent ON p.parentId = parent.id
    ORDER BY p.level ASC, p.orderIndex ASC, p.title ASC
  `).all() as any[];

  // Attach structure-assigned users, structures, and permissions to each position (positions only exist in structures)
  const allPerms = db.prepare(`
    SELECT positionId, permissionCode FROM position_permissions
  `).all() as any[];

  const structLinks = db.prepare(`
    SELECT sp.positionId, ps.id as structureId, ps.title as structureTitle
    FROM structure_positions sp
    JOIN project_structures ps ON sp.structureId = ps.id
    ORDER BY ps.orderIndex ASC, ps.title ASC
  `).all() as Array<{ positionId: string; structureId: string; structureTitle: string }>;

  const structUsers = db.prepare(`
    SELECT sp.positionId, u.id, u.name, u.username, u.role, u.avatar
    FROM structure_position_users spu
    JOIN structure_positions sp ON spu.structurePositionId = sp.id
    JOIN users u ON spu.userId = u.id
  `).all() as Array<{ positionId: string; id: string; name: string; username: string; role: string; avatar?: string }>;

  const enriched = positions.map((pos) => {
    const userMap = new Map<string, any>();
    for (const su of structUsers) {
      if (su.positionId === pos.id && !userMap.has(su.id)) {
        userMap.set(su.id, {
          id: su.id,
          name: su.name,
          username: su.username,
          role: su.role,
          positionId: null,
          avatar: su.avatar,
        });
      }
    }
    const posUsers = Array.from(userMap.values());
    const posPerms = allPerms.filter((p) => p.positionId === pos.id).map((p) => p.permissionCode);
    const posStructsMap = new Map<string, { id: string; title: string }>();
    for (const sl of structLinks) {
      if (sl.positionId === pos.id && !posStructsMap.has(sl.structureId)) {
        posStructsMap.set(sl.structureId, { id: sl.structureId, title: sl.structureTitle });
      }
    }
    return {
      ...pos,
      userCount: posUsers.length,
      users: posUsers,
      permissions: posPerms,
      structures: Array.from(posStructsMap.values()),
    };
  });

  res.json({ positions: enriched });
});

apiRouter.post('/positions', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'org.positions.create')) {
    return res.status(403).json({ error: 'شما مجاز به ایجاد سمت و گره جدید در چارت سازمانی نیستید.' });
  }

  const { title, description, color, parentId } = req.body;
  if (!title || !title.trim()) {
    return res.status(400).json({ error: 'عنوان سمت الزامی است.' });
  }

  const id = `pos-${randomUUID().substring(0, 8)}`;
  let level = 1;

  if (parentId) {
    const parent = db.prepare('SELECT level FROM positions WHERE id = ?').get(parentId) as any;
    if (parent) {
      level = (parent.level || 1) + 1;
    }
  }

  try {
    db.prepare(`
      INSERT INTO positions (id, title, description, color, parentId, level, orderIndex, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, 0, ?)
    `).run(id, title.trim(), description || '', color || 'indigo', parentId || null, level, new Date().toISOString());

    const created = db.prepare('SELECT * FROM positions WHERE id = ?').get(id);
    res.json({ success: true, position: created });
  } catch (err: any) {
    if (err.message && err.message.includes('UNIQUE')) {
      return res.status(400).json({ error: 'این عنوان سمت قبلاً در چارت ثبت شده است.' });
    }
    res.status(500).json({ error: 'خطا در ثبت سمت جدید.' });
  }
});

apiRouter.put('/positions/:id', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'org.positions.edit')) {
    return res.status(403).json({ error: 'شما مجاز به ویرایش چارت و سمت‌ها نیستید.' });
  }

  const { id } = req.params;
  const { title, description, color, parentId } = req.body;
  if (!title || !title.trim()) {
    return res.status(400).json({ error: 'عنوان سمت الزامی است.' });
  }

  // Prevent circular hierarchy
  if (parentId === id) {
    return res.status(400).json({ error: 'یک سمت نمی‌تواند والد خودش باشد.' });
  }

  let level = 1;
  if (parentId) {
    const parent = db.prepare('SELECT level FROM positions WHERE id = ?').get(parentId) as any;
    if (parent) {
      level = (parent.level || 1) + 1;
    }
  }

  db.prepare(`
    UPDATE positions
    SET title = ?, description = ?, color = ?, parentId = ?, level = ?
    WHERE id = ?
  `).run(title.trim(), description || '', color || 'indigo', parentId || null, level, id);

  const updated = db.prepare('SELECT * FROM positions WHERE id = ?').get(id);
  res.json({ success: true, position: updated });
});

apiRouter.delete('/positions/:id', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'org.positions.delete')) {
    return res.status(403).json({ error: 'شما مجاز به حذف سمت‌ها نیستید.' });
  }
  const { id } = req.params;

  // Re-parent children of this node to this node's parent
  const current = db.prepare('SELECT parentId FROM positions WHERE id = ?').get(id) as any;
  const parentId = current?.parentId || null;
  db.prepare('UPDATE positions SET parentId = ? WHERE parentId = ?').run(parentId, id);

  // Detach users
  db.prepare('UPDATE users SET positionId = NULL WHERE positionId = ?').run(id);
  db.prepare('DELETE FROM position_permissions WHERE positionId = ?').run(id);
  db.prepare('DELETE FROM positions WHERE id = ?').run(id);
  res.json({ success: true });
});

// --------------------------------------------------------------------------
// 4. WORKFLOW DEFINITIONS & TRANSITIONS (تعریف و اجرای گردش کار سازمانی)
// --------------------------------------------------------------------------

const CREATOR_POSITION_SENTINEL = '__CREATOR__';

function parseStepConfig(configJson?: string | null) {
  if (!configJson) return {};
  try {
    return JSON.parse(configJson);
  } catch {
    return {};
  }
}

function parseWorkflowDiagram(diagramJson?: string | null) {
  if (!diagramJson) return null;
  try {
    return JSON.parse(diagramJson);
  } catch {
    return null;
  }
}

function parseStepPositionIds(step: any): string[] {
  if (!step) return [];
  const cfg = step.config || parseStepConfig(step.configJson);
  if (cfg?.assigneeMode === 'CREATOR') return [];
  const cleanIds = (arr: any[]) =>
    Array.from(
      new Set(
        arr.filter(
          (id: any) => typeof id === 'string' && id.trim() && id.trim() !== CREATOR_POSITION_SENTINEL
        )
      )
    );
  if (Array.isArray(step.positionIds) && step.positionIds.length > 0) {
    return cleanIds(step.positionIds);
  }
  if (step.positionIdsJson) {
    try {
      const parsed = JSON.parse(step.positionIdsJson);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return cleanIds(parsed);
      }
    } catch {}
  }
  return step.positionId && step.positionId !== CREATOR_POSITION_SENTINEL ? [step.positionId] : [];
}

function getPositionsLookupMap() {
  const rows = db.prepare('SELECT id, title, color FROM positions').all() as Array<{ id: string; title: string; color?: string }>;
  const map = new Map<string, { id: string; title: string; color?: string }>();
  for (const r of rows) {
    map.set(r.id, r);
  }
  return map;
}

function enrichStepObject(step: any, posMap: Map<string, { id: string; title: string; color?: string }>) {
  const config = parseStepConfig(step.configJson);
  const isCreatorStep = config?.assigneeMode === 'CREATOR';
  const positionIds = isCreatorStep ? [] : parseStepPositionIds(step);
  const positions = isCreatorStep
    ? []
    : positionIds
        .map((pid) => posMap.get(pid))
        .filter((p): p is { id: string; title: string; color?: string } => Boolean(p));

  if (!isCreatorStep && positions.length === 0 && step.positionId && step.positionTitle) {
    positions.push({ id: step.positionId, title: step.positionTitle, color: step.positionColor });
  }

  return {
    ...step,
    positionId: isCreatorStep ? '' : (positionIds[0] || step.positionId || ''),
    positionIds,
    positions,
    positionTitle: isCreatorStep
      ? 'ثبت‌کننده اولیه پروژه'
      : positions.length > 0
      ? positions.map((p) => p.title).join('، ')
      : step.positionTitle,
    config,
  };
}

function normalizeStepPositionRefs(
  positionIds: string[],
  structureId: string | null | undefined,
  positionRefs?: Array<{ positionId: string; structureId?: string | null }>
): Array<{ positionId: string; structureId: string | null }> {
  if (Array.isArray(positionRefs) && positionRefs.length > 0) {
    const dedup = new Map<string, { positionId: string; structureId: string | null }>();
    for (const r of positionRefs) {
      if (!r || typeof r.positionId !== 'string') continue;
      const pid = r.positionId.trim();
      if (!pid || pid === CREATOR_POSITION_SENTINEL) continue;
      const sid = r.structureId !== undefined ? (r.structureId || null) : (structureId || null);
      const key = `${pid}::${sid || ''}`;
      if (!dedup.has(key)) dedup.set(key, { positionId: pid, structureId: sid });
    }
    if (dedup.size > 0) return Array.from(dedup.values());
  }
  return (positionIds || [])
    .filter((pid) => typeof pid === 'string' && pid.trim() && pid.trim() !== CREATOR_POSITION_SENTINEL)
    .map((pid) => ({ positionId: pid.trim(), structureId: structureId || null }));
}

function parseRuntimeRouting(raw: unknown): any | null {
  if (!raw) return null;
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (parsed && typeof parsed === 'object' && parsed.active === true) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function findMatchingWorkflowStepForDynamicTarget(
  steps: any[],
  currentStepNum: number,
  targetPositionRefs: Array<{ positionId: string; structureId?: string | null }>,
  targetUserIds: string[],
  structAssignments: Array<{ userId: string; positionId: string; structureId: string; structureTitle?: string }>
): any | null {
  if (!Array.isArray(steps) || steps.length === 0) return null;
  const cleanPosRefs = targetPositionRefs || [];
  const cleanUids = targetUserIds || [];

  const matchesStep = (st: any): boolean => {
    if (!st || Number(st.stepOrder) === currentStepNum) return false;
    const stCfg = parseStepConfig(st.configJson);
    if (stCfg.assigneeMode === 'CREATOR') return false;
    const stRefs = normalizeStepPositionRefs(
      parseStepPositionIds(st),
      st.structureId || null,
      stCfg.positionRefs
    );
    if (cleanPosRefs.length > 0) {
      const posHit = stRefs.some((sr) =>
        cleanPosRefs.some(
          (pr) =>
            pr.positionId === sr.positionId &&
            (!sr.structureId || !pr.structureId || pr.structureId === sr.structureId)
        )
      );
      if (posHit) return true;
    }
    if (cleanUids.length > 0) {
      const explicitCfgUids: string[] = Array.isArray(stCfg.userIds) ? stCfg.userIds : [];
      if (explicitCfgUids.some((uid) => cleanUids.includes(uid))) return true;
      if (cleanPosRefs.length === 0) {
        const userPosHit = cleanUids.some((uid) =>
          structAssignments.some(
            (sa) =>
              sa.userId === uid &&
              stRefs.some(
                (sr) =>
                  sr.positionId === sa.positionId &&
                  (!sr.structureId || sr.structureId === sa.structureId)
              )
          )
        );
        if (userPosHit) return true;
      }
    }
    return false;
  };

  const candidates = steps.filter(matchesStep);
  if (candidates.length === 0) return null;

  const exactNext = candidates.find((s) => Number(s.stepOrder) === currentStepNum + 1);
  if (exactNext) return exactNext;

  const forwardMatches = candidates
    .filter((s) => Number(s.stepOrder) > currentStepNum)
    .sort((a, b) => Number(a.stepOrder) - Number(b.stepOrder));
  if (forwardMatches.length > 0) return forwardMatches[0];

  return candidates[0];
}

function resolveActiveStepContext(
  project: any,
  stepObj: any,
  creatorUserObj: any,
  allUsers: any[],
  structAssignments: Array<{ userId: string; positionId: string; structureId: string; structureTitle?: string }>,
  posMap?: Map<string, { id: string; title: string; color?: string }>
) {
  const rt = parseRuntimeRouting(project?.runtimeRoutingJson);
  if (rt && rt.active) {
    const isCreatorMode = rt.mode === 'CREATOR';
    const positionRefs = isCreatorMode ? [] : normalizeStepPositionRefs([], null, rt.positionRefs);
    const positionIds = Array.from(new Set(positionRefs.map((r) => r.positionId)));
    const userIds: string[] = isCreatorMode ? [] : (Array.isArray(rt.userIds) ? rt.userIds : []);
    const rawAssignees = isCreatorMode
      ? creatorUserObj
        ? [
            {
              id: creatorUserObj.id,
              name: creatorUserObj.name,
              username: creatorUserObj.username,
              avatar: creatorUserObj.avatar,
              phone: creatorUserObj.phone,
              role: creatorUserObj.role,
              positionTitle: creatorUserObj.positionTitle,
              sources: ['ثبت‌کننده اولیه (ارجاع پویا)'],
            },
          ]
        : []
      : resolveAssigneesForStepPositions(
          positionIds,
          null,
          allUsers,
          structAssignments,
          posMap,
          userIds,
          'POSITIONS',
          creatorUserObj,
          positionRefs
        );
    const assignees =
      !isCreatorMode && userIds.length > 0
        ? rawAssignees.filter((a) => userIds.includes(a.id))
        : rawAssignees;
    const distinctStructs = Array.from(
      new Set(positionRefs.map((r) => r.structureId).filter((sid): sid is string => Boolean(sid)))
    );
    return {
      runtimeRouting: rt,
      isRuntimeOverride: true,
      isCreatorMode,
      positionIds,
      positionRefs,
      userIds,
      structureId: distinctStructs.length === 1 ? distinctStructs[0] : null,
      assignees,
    };
  }

  const isCreatorMode = Boolean(stepObj?.config?.assigneeMode === 'CREATOR');
  const positionIds: string[] = isCreatorMode
    ? []
    : stepObj
    ? (stepObj.positionIds || parseStepPositionIds(stepObj))
    : project?.currentPositionId
    ? [String(project.currentPositionId)]
    : [];
  const positionRefs = isCreatorMode
    ? []
    : normalizeStepPositionRefs(positionIds, stepObj?.structureId || null, stepObj?.config?.positionRefs);
  const userIds: string[] = Array.isArray(stepObj?.config?.userIds) ? stepObj.config.userIds : [];
  const assignees = resolveAssigneesForStepPositions(
    positionIds,
    stepObj?.structureId || null,
    allUsers,
    structAssignments,
    posMap,
    userIds,
    stepObj?.config?.assigneeMode,
    creatorUserObj,
    stepObj?.config?.positionRefs
  );
  return {
    runtimeRouting: null,
    isRuntimeOverride: false,
    isCreatorMode,
    positionIds,
    positionRefs,
    userIds,
    structureId: stepObj?.structureId || null,
    assignees,
  };
}

function buildConditionEvalRecord(project: any) {
  let attachmentsCount = 0;
  try {
    if (project?.id) {
      attachmentsCount =
        (db.prepare('SELECT COUNT(*) as cnt FROM project_attachments WHERE projectId = ?').get(project.id) as any)
          ?.cnt || 0;
    }
  } catch {}
  return {
    title: project?.title || '',
    description: project?.description || '',
    productionType: project?.productionType || '',
    projectTypeId: project?.projectTypeId || null,
    formId: project?.formId || null,
    recordKind: project?.recordKind || 'PROJECT',
    location: project?.location || '',
    budgetEstimated: project?.budgetEstimated || '',
    deadline: project?.deadline || '',
    deliveryDate: project?.deliveryDate || '',
    createdById: project?.createdById || null,
    attachmentsCount,
    requirements: project?.requirements || undefined,
    requirementsJson: project?.requirementsJson || '{}',
    formFields: project?.formFields || undefined,
    formFieldsJson: project?.formFieldsJson || null,
  };
}

function resolveRuntimeOrStepAutoRouteOnEnter(params: {
  project: any;
  steps: any[];
  initialStepOrder: number;
  initialPositionId: string | null;
  initialTaskTitle: string | null;
  initialStatus: string;
  initialMajorityResult: string;
  actorUserId: string;
  now: string;
}): {
  status: string;
  majorityResult: string;
  stepOrder: number;
  positionId: string | null;
  taskTitle: string | null;
  runtimeRoutingJson: string | null;
  autoHopLogs: Array<{ fromStepOrder: number; toPositionId: string | null; comment: string }>;
} {
  let status = params.initialStatus;
  let majorityResult = params.initialMajorityResult;
  let stepOrder = params.initialStepOrder;
  let positionId = params.initialPositionId;
  let taskTitle = params.initialTaskTitle;
  let runtimeRoutingJson: string | null = null;
  const autoHopLogs: Array<{ fromStepOrder: number; toPositionId: string | null; comment: string }> = [];

  if (status !== 'IN_REVIEW' || params.steps.length === 0) {
    return { status, majorityResult, stepOrder, positionId, taskTitle, runtimeRoutingJson, autoHopLogs };
  }

  const evalRecord = buildConditionEvalRecord(params.project);
  const maxHops = params.steps.length + 2;

  for (let hop = 0; hop < maxHops; hop++) {
    const stepRow = params.steps.find((s) => Number(s.stepOrder) === Number(stepOrder));
    if (!stepRow) break;
    const cfg = parseStepConfig(stepRow.configJson);
    if (cfg?.approveTarget !== 'CONDITIONAL_RULES' || cfg?.autoRouteOnEnter !== true) {
      break;
    }

    const matchedRule = findMatchingWorkflowFieldRule(evalRecord, cfg.fieldRoutingRules);
    const targetKind = matchedRule ? matchedRule.targetKind : (cfg.conditionalFallbackTarget || 'NEXT_STEP');
    const ruleLabel = matchedRule ? matchedRule.label : 'مسیر پیش‌فرض شرطی';

    if (targetKind === 'DYNAMIC_PICKER') {
      // Cannot auto-hop without user input; pause on this step so assignee can pick
      break;
    }

    if (targetKind === 'END_APPROVED') {
      status = 'APPROVED';
      majorityResult = 'APPROVED';
      positionId = null;
      taskTitle = null;
      runtimeRoutingJson = null;
      autoHopLogs.push({
        fromStepOrder: stepOrder,
        toPositionId: null,
        comment: `مسیریابی خودکار بر اساس فیلد (${ruleLabel}): تایید و اتمام گردش کار`,
      });
      break;
    }

    if (targetKind === 'POSITIONS' || targetKind === 'USERS' || targetKind === 'CREATOR') {
      const refs = matchedRule
        ? normalizeStepPositionRefs([], null, matchedRule.targetPositionRefs)
        : normalizeStepPositionRefs([], null, cfg.conditionalFallbackPositionRefs);
      const userIds = matchedRule && Array.isArray(matchedRule.targetUserIds) ? matchedRule.targetUserIds : [];
      const afterAction = matchedRule
        ? (matchedRule.afterAction || 'NEXT_STEP')
        : (cfg.conditionalFallbackAfterAction || 'NEXT_STEP');
      const customTask = matchedRule?.customTaskTitle?.trim() || null;

      if (targetKind === 'POSITIONS' && refs.length === 0 && userIds.length === 0) {
        break;
      }

      const rtMode =
        targetKind === 'CREATOR'
          ? 'CREATOR'
          : refs.length > 0 && userIds.length > 0
          ? 'HYBRID'
          : userIds.length > 0
          ? 'USERS'
          : 'POSITIONS';

      const rtObj = {
        active: true,
        mode: rtMode,
        positionRefs: refs,
        userIds,
        taskTitle: customTask || stepRow.title || 'بررسی ارجاع شرطی',
        priority: 'NORMAL',
        afterAction,
        continuationStepOrder: matchedRule?.continuationStepOrder || null,
        returnToStepOrder: stepOrder,
        matchedRuleLabel: ruleLabel,
        assignedByUserId: params.actorUserId,
        assignedAt: params.now,
      };
      runtimeRoutingJson = JSON.stringify(rtObj);
      positionId = refs[0]?.positionId || null;
      taskTitle = rtObj.taskTitle;
      autoHopLogs.push({
        fromStepOrder: stepOrder,
        toPositionId: positionId,
        comment: `مسیریابی خودکار بر اساس فیلد (${ruleLabel})`,
      });
      break;
    }

    // Target is STEP / NEXT_STEP / CUSTOM_STEP
    let nextOrd = stepOrder + 1;
    if (matchedRule && matchedRule.targetKind === 'STEP' && matchedRule.targetStepOrder) {
      nextOrd = Number(matchedRule.targetStepOrder);
    } else if (!matchedRule && targetKind === 'CUSTOM_STEP' && cfg.conditionalFallbackStepOrder) {
      nextOrd = Number(cfg.conditionalFallbackStepOrder);
    }

    if (nextOrd > params.steps.length) {
      status = 'APPROVED';
      majorityResult = 'APPROVED';
      positionId = null;
      taskTitle = null;
      runtimeRoutingJson = null;
      autoHopLogs.push({
        fromStepOrder: stepOrder,
        toPositionId: null,
        comment: `مسیریابی خودکار بر اساس فیلد (${ruleLabel}): تایید نهایی`,
      });
      break;
    }

    const nextStepRow = params.steps.find((s) => Number(s.stepOrder) === nextOrd);
    if (!nextStepRow) break;
    const nextCfg = parseStepConfig(nextStepRow.configJson);
    const nextPosIds = parseStepPositionIds(nextStepRow);
    stepOrder = nextOrd;
    positionId = nextCfg?.assigneeMode === 'CREATOR' ? null : (nextPosIds[0] || nextStepRow.positionId || null);
    taskTitle = matchedRule?.customTaskTitle?.trim() || nextCfg?.taskTitle || nextStepRow.title || null;
    runtimeRoutingJson = null;
    autoHopLogs.push({
      fromStepOrder: Number(stepRow.stepOrder),
      toPositionId: positionId,
      comment: `مسیریابی خودکار بر اساس فیلد (${ruleLabel}) ← گام ${stepOrder}: ${nextStepRow.title}`,
    });
  }

  return { status, majorityResult, stepOrder, positionId, taskTitle, runtimeRoutingJson, autoHopLogs };
}

function resolveAssigneesForStepPositions(
  positionIds: string[],
  structureId: string | null | undefined,
  allUsers: any[],
  structAssignments: Array<{ userId: string; positionId: string; structureId: string; structureTitle?: string }>,
  posMap?: Map<string, { id: string; title: string; color?: string }>,
  explicitUserIds?: string[],
  assigneeMode?: string,
  creatorUser?: any,
  positionRefs?: Array<{ positionId: string; structureId?: string | null }>
) {
  const map = new Map<string, {
    id: string;
    name: string;
    username: string;
    avatar?: string;
    phone?: string;
    role: string;
    positionTitle?: string;
    sources: string[];
  }>();

  if (assigneeMode === 'CREATOR') {
    if (creatorUser) {
      map.set(creatorUser.id, {
        id: creatorUser.id,
        name: creatorUser.name,
        username: creatorUser.username,
        avatar: creatorUser.avatar,
        phone: creatorUser.phone,
        role: creatorUser.role,
        positionTitle: creatorUser.positionTitle,
        sources: ['ثبت‌کننده اولیه پروژه'],
      });
    }
    if (Array.isArray(explicitUserIds)) {
      for (const uid of explicitUserIds) {
        const u = allUsers.find((usr) => usr.id === uid);
        if (!u) continue;
        if (!map.has(u.id)) {
          map.set(u.id, {
            id: u.id,
            name: u.name,
            username: u.username,
            avatar: u.avatar,
            phone: u.phone,
            role: u.role,
            positionTitle: u.positionTitle,
            sources: ['انتخاب مستقیم در مرحله'],
          });
        }
      }
    }
    return Array.from(map.values());
  }

  const effectiveRefs = normalizeStepPositionRefs(positionIds, structureId, positionRefs);
  const hasExplicitUsers = Array.isArray(explicitUserIds) && explicitUserIds.length > 0;
  if (effectiveRefs.length === 0 && !hasExplicitUsers) return [];

  const getPosLabel = (pid: string) => posMap?.get(pid)?.title || 'سمت سازمانی';

  // Structure-specific position holders strictly scoped per positionRef (or step structureId)
  for (const ref of effectiveRefs) {
    for (const sa of structAssignments) {
      if (sa.positionId === ref.positionId && (!ref.structureId || sa.structureId === ref.structureId)) {
        const u = allUsers.find((usr) => usr.id === sa.userId);
        if (!u) continue;
        const posPrefix = effectiveRefs.length > 1 ? ` (${getPosLabel(sa.positionId)})` : '';
        const srcLabel = (sa.structureTitle ? `ساختار: ${sa.structureTitle}` : 'ساختار سازمانی') + posPrefix;
        const existing = map.get(u.id);
        if (existing) {
          if (!existing.sources.includes(srcLabel)) existing.sources.push(srcLabel);
        } else {
          map.set(u.id, {
            id: u.id,
            name: u.name,
            username: u.username,
            avatar: u.avatar,
            phone: u.phone,
            role: u.role,
            positionTitle: u.positionTitle,
            sources: [srcLabel],
          });
        }
      }
    }
  }

  // Explicit per-step users (if configured in step.config.userIds)
  if (hasExplicitUsers) {
    for (const uid of explicitUserIds!) {
      const u = allUsers.find((usr) => usr.id === uid);
      if (!u) continue;
      const existing = map.get(u.id);
      if (existing) {
        if (!existing.sources.includes('انتخاب مستقیم در مرحله')) {
          existing.sources.push('انتخاب مستقیم در مرحله');
        }
      } else {
        map.set(u.id, {
          id: u.id,
          name: u.name,
          username: u.username,
          avatar: u.avatar,
          phone: u.phone,
          role: u.role,
          positionTitle: u.positionTitle,
          sources: ['انتخاب مستقیم در مرحله'],
        });
      }
    }
  }

  return Array.from(map.values());
}

function getUserAllPositionIds(userId: string, _legacyPositionId?: string | null): Set<string> {
  const set = new Set<string>();
  try {
    const rows = db.prepare(`
      SELECT DISTINCT sp.positionId
      FROM structure_position_users spu
      JOIN structure_positions sp ON spu.structurePositionId = sp.id
      WHERE spu.userId = ?
    `).all(userId) as Array<{ positionId: string }>;
    rows.forEach((r) => {
      if (r.positionId) set.add(r.positionId);
    });
  } catch {}
  return set;
}

function resolveStartTriggerWorkflow(opts: {
  recordKind?: 'PROJECT' | 'FORM';
  projectTypeId?: string | null;
  formId?: string | null;
  creatorUser: { id: string; positionId?: string | null };
}): string | null {
  const kind = opts.recordKind === 'FORM' ? 'FORM' : 'PROJECT';
  const allWfs = db.prepare('SELECT id, isDefault, diagramJson FROM workflows ORDER BY isDefault DESC, createdAt ASC').all() as any[];
  const creatorPosIds = getUserAllPositionIds(opts.creatorUser.id, opts.creatorUser.positionId);
  const candidates: Array<{ id: string; score: number }> = [];

  for (const wf of allWfs) {
    const diagram = parseWorkflowDiagram(wf.diagramJson);
    const trigger = diagram?.startTrigger;
    if (!trigger || trigger.event !== 'PROJECT_CREATED') continue;
    if (trigger.recordKind === 'FORM' && kind !== 'FORM') continue;
    if (trigger.recordKind === 'PROJECT' && kind !== 'PROJECT') continue;
    if (trigger.formId && (kind !== 'FORM' || trigger.formId !== opts.formId)) continue;
    if (trigger.projectTypeId && (kind !== 'PROJECT' || trigger.projectTypeId !== opts.projectTypeId)) continue;
    if (trigger.creatorPositionId && !creatorPosIds.has(trigger.creatorPositionId)) continue;
    const stepCount = (db.prepare('SELECT count(*) as count FROM workflow_steps WHERE workflowId = ?').get(wf.id) as any)?.count || 0;
    if (stepCount === 0) continue;
    let score = 1;
    if (trigger.formId) score += 5;
    if (trigger.projectTypeId) score += 4;
    if (trigger.recordKind && trigger.recordKind !== 'ALL') score += 2;
    if (trigger.creatorPositionId) score += 4;
    if (wf.isDefault) score += 1;
    candidates.push({ id: wf.id, score });
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0].id;
}

function triggerPostApprovalWorkflows(projectId: string, actorUserId: string, now: string): boolean {
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId) as any;
  if (!project || project.status !== 'APPROVED') return false;
  const projKind: 'PROJECT' | 'FORM' = project.recordKind === 'FORM' ? 'FORM' : 'PROJECT';

  const creatorRow = project.createdById
    ? (db.prepare('SELECT id, positionId FROM users WHERE id = ?').get(project.createdById) as any)
    : null;
  const creatorPosIds = creatorRow ? getUserAllPositionIds(creatorRow.id, creatorRow.positionId) : new Set<string>();

  const allWfs = db.prepare('SELECT id, title, isDefault, diagramJson FROM workflows ORDER BY isDefault DESC, createdAt ASC').all() as any[];
  const candidates: Array<{ wf: any; score: number }> = [];

  for (const wf of allWfs) {
    if (wf.id === project.workflowId) continue; // Prevent infinite self-loop
    const diagram = parseWorkflowDiagram(wf.diagramJson);
    const trigger = diagram?.startTrigger;
    if (!trigger || trigger.event !== 'PROJECT_APPROVED') continue;
    if (trigger.recordKind === 'FORM' && projKind !== 'FORM') continue;
    if (trigger.recordKind === 'PROJECT' && projKind !== 'PROJECT') continue;
    if (trigger.sourceWorkflowId && trigger.sourceWorkflowId !== project.workflowId) continue;
    if (trigger.formId && (projKind !== 'FORM' || trigger.formId !== project.formId)) continue;
    if (trigger.projectTypeId && (projKind !== 'PROJECT' || trigger.projectTypeId !== project.projectTypeId)) continue;
    if (trigger.creatorPositionId && !creatorPosIds.has(trigger.creatorPositionId)) continue;
    const stepCount = (db.prepare('SELECT count(*) as count FROM workflow_steps WHERE workflowId = ?').get(wf.id) as any)?.count || 0;
    if (stepCount === 0) continue;
    let score = 1;
    if (trigger.sourceWorkflowId) score += 4;
    if (trigger.formId) score += 4;
    if (trigger.projectTypeId) score += 3;
    if (trigger.recordKind && trigger.recordKind !== 'ALL') score += 2;
    if (trigger.creatorPositionId) score += 3;
    candidates.push({ wf, score });
  }

  if (candidates.length === 0) return false;
  candidates.sort((a, b) => b.score - a.score);
  const nextWf = candidates[0].wf;

  const firstStep = db.prepare('SELECT * FROM workflow_steps WHERE workflowId = ? ORDER BY stepOrder ASC LIMIT 1').get(nextWf.id) as any;
  if (!firstStep) return false;

  const firstCfg = parseStepConfig(firstStep.configJson);
  const firstPosIds = parseStepPositionIds(firstStep);
  const nextPosId = firstCfg.assigneeMode === 'CREATOR' ? null : (firstPosIds[0] || firstStep.positionId || null);
  const nextTaskTitle = firstCfg.taskTitle || firstStep.title || null;

  db.prepare('DELETE FROM workflow_step_approvals WHERE projectId = ?').run(projectId);
  db.prepare(`
    UPDATE projects
    SET workflowId = ?, status = 'IN_REVIEW', majorityResult = 'PENDING', currentStepOrder = 1,
        currentPositionId = ?, currentTaskTitle = ?, updatedAt = ?
    WHERE id = ?
  `).run(nextWf.id, nextPosId, nextTaskTitle, now, projectId);

  recordProjectHistory({
    projectId,
    stepOrder: 1,
    fromUserId: actorUserId,
    toPositionId: nextPosId,
    action: 'WORKFLOW_AUTO_STARTED',
    comment: `پس از تایید ${projKind === 'FORM' ? 'فرم' : 'پروژه'}، گردش کار «${nextWf.title}» به صورت خودکار از گام اول آغاز شد`,
    createdAt: now,
  });

  const actorRow = db.prepare('SELECT id, name, role, positionId FROM users WHERE id = ?').get(actorUserId) as any;
  dispatchWorkflowNotifications({
    workflowId: nextWf.id,
    projectId,
    triggerEvent: 'ON_WORKFLOW_START',
    stepOrder: 1,
    stepTitle: firstStep.title,
    taskTitle: nextTaskTitle,
    actorUser: actorRow || { id: actorUserId, name: 'سامانه' },
  }).catch(console.error);
  dispatchWorkflowNotifications({
    workflowId: nextWf.id,
    projectId,
    triggerEvent: 'ON_STEP_ENTER',
    stepOrder: 1,
    stepTitle: firstStep.title,
    taskTitle: nextTaskTitle,
    actorUser: actorRow || { id: actorUserId, name: 'سامانه' },
  }).catch(console.error);

  return true;
}

function getRequiredApprovalsForMode(mode: string | undefined, totalAssignees: number): number {
  const n = Math.max(1, totalAssignees);
  if (mode === 'ALL') return n;
  if (mode === 'MAJORITY') return Math.floor(n / 2) + 1;
  return 1;
}

function resolveEffectiveBranchMode(
  branchMode: string | undefined,
  approvalMode: string | undefined,
  branchKind: 'revision' | 'reject'
): 'SINGLE' | 'MAJORITY' | 'ALL' {
  if (branchMode === 'SINGLE' || branchMode === 'MAJORITY' || branchMode === 'ALL') {
    return branchMode;
  }
  // Legacy fallback when FOLLOW_APPROVAL or unset
  if (branchKind === 'revision') {
    if (approvalMode === 'MAJORITY' || approvalMode === 'ALL') return 'MAJORITY';
    return 'SINGLE';
  }
  if (approvalMode === 'MAJORITY') return 'MAJORITY';
  return 'SINGLE';
}

function getThresholdForActionMode(
  effMode: 'SINGLE' | 'MAJORITY' | 'ALL',
  totalAssignees: number
): number {
  const n = Math.max(1, totalAssignees);
  if (effMode === 'ALL') return n;
  if (effMode === 'MAJORITY') return Math.floor(n / 2) + 1;
  return 1;
}

function buildStepApprovalProgress(
  projectId: string,
  stepOrder: number,
  stepConfigOrMode: any,
  assignees: any[],
  viewerUserId?: string,
  canInspectHistory = true
) {
  const cfg =
    typeof stepConfigOrMode === 'string'
      ? { approvalMode: stepConfigOrMode }
      : stepConfigOrMode || {};
  const mode = (cfg.approvalMode || 'SINGLE') as 'SINGLE' | 'MAJORITY' | 'ALL' | 'NOTIFY_ONLY';
  const voteCollectionMode = (cfg.voteCollectionMode || 'EARLY_DECIDE') as 'EARLY_DECIDE' | 'WAIT_ALL';
  const effectiveRevisionMode = resolveEffectiveBranchMode(cfg.revisionMode, mode, 'revision');
  const effectiveRejectMode = resolveEffectiveBranchMode(cfg.rejectMode, mode, 'reject');

  const rows = db.prepare(`
    SELECT wsa.userId, wsa.createdAt, COALESCE(wsa.decision, 'APPROVE') as decision,
           COALESCE(wsa.comment, '') as comment,
           u.name as userName, p.title as positionTitle
    FROM workflow_step_approvals wsa
    JOIN users u ON wsa.userId = u.id
    LEFT JOIN positions p ON u.positionId = p.id
    WHERE wsa.projectId = ? AND wsa.stepOrder = ?
    ORDER BY wsa.createdAt ASC
  `).all(projectId, stepOrder) as Array<{
    userId: string;
    userName: string;
    positionTitle?: string;
    decision: string;
    comment: string;
    createdAt: string;
  }>;

  const approvedRows = rows.filter((r) => r.decision === 'APPROVE');
  const revisionRows = rows.filter((r) => r.decision === 'REVISION');
  const rejectedRows = rows.filter((r) => r.decision === 'REJECT');

  const visibleApprovedUsers = canInspectHistory
    ? approvedRows
    : viewerUserId
    ? approvedRows.filter((r) => r.userId === viewerUserId)
    : [];
  const visibleRevisionUsers = canInspectHistory
    ? revisionRows
    : viewerUserId
    ? revisionRows.filter((r) => r.userId === viewerUserId)
    : [];
  const visibleRejectedUsers = canInspectHistory
    ? rejectedRows
    : viewerUserId
    ? rejectedRows.filter((r) => r.userId === viewerUserId)
    : [];

  const requiredCount = getRequiredApprovalsForMode(mode, assignees.length);
  const revisionRequiredCount = getThresholdForActionMode(effectiveRevisionMode, assignees.length);
  const rejectRequiredCount = getThresholdForActionMode(effectiveRejectMode, assignees.length);
  const viewerRow = viewerUserId ? rows.find((r) => r.userId === viewerUserId) : null;

  return {
    mode,
    revisionMode: effectiveRevisionMode,
    rejectMode: effectiveRejectMode,
    voteCollectionMode,
    approvedUserIds: approvedRows.map((r) => r.userId),
    approvedUsers: visibleApprovedUsers,
    revisionUserIds: revisionRows.map((r) => r.userId),
    revisionUsers: visibleRevisionUsers,
    rejectedUserIds: rejectedRows.map((r) => r.userId),
    rejectedUsers: visibleRejectedUsers,
    totalAssignees: assignees.length,
    requiredCount,
    revisionRequiredCount,
    rejectRequiredCount,
    hasCurrentUserApproved: Boolean(viewerUserId && approvedRows.some((r) => r.userId === viewerUserId)),
    hasCurrentUserRequestedRevision: Boolean(
      viewerUserId && revisionRows.some((r) => r.userId === viewerUserId)
    ),
    hasCurrentUserRejected: Boolean(viewerUserId && rejectedRows.some((r) => r.userId === viewerUserId)),
    hasCurrentUserVoted: Boolean(viewerRow),
    userVoteDecision: (viewerRow?.decision as 'APPROVE' | 'REVISION' | 'REJECT' | undefined) || null,
  };
}

apiRouter.get('/workflows', (_req: Request, res: Response) => {
  const workflows = db.prepare('SELECT * FROM workflows ORDER BY isDefault DESC, title ASC').all() as any[];
  const steps = db.prepare(`
    SELECT s.*, p.title as positionTitle, p.color as positionColor, ps.title as structureTitle
    FROM workflow_steps s
    LEFT JOIN positions p ON s.positionId = p.id
    LEFT JOIN project_structures ps ON s.structureId = ps.id
    ORDER BY s.workflowId ASC, s.stepOrder ASC
  `).all() as any[];

  const posMap = getPositionsLookupMap();

  const projectCountMap = new Map<string, number>();
  (
    db
      .prepare('SELECT workflowId, COUNT(*) as cnt FROM projects WHERE workflowId IS NOT NULL GROUP BY workflowId')
      .all() as Array<{ workflowId: string; cnt: number }>
  ).forEach((row) => projectCountMap.set(row.workflowId, Number(row.cnt || 0)));

  const structureCountMap = new Map<string, number>();
  (
    db
      .prepare(
        'SELECT defaultWorkflowId as workflowId, COUNT(*) as cnt FROM project_structures WHERE defaultWorkflowId IS NOT NULL GROUP BY defaultWorkflowId'
      )
      .all() as Array<{ workflowId: string; cnt: number }>
  ).forEach((row) => structureCountMap.set(row.workflowId, Number(row.cnt || 0)));

  const typeCountMap = new Map<string, number>();
  (
    db
      .prepare(
        'SELECT defaultWorkflowId as workflowId, COUNT(*) as cnt FROM project_types WHERE defaultWorkflowId IS NOT NULL GROUP BY defaultWorkflowId'
      )
      .all() as Array<{ workflowId: string; cnt: number }>
  ).forEach((row) => typeCountMap.set(row.workflowId, Number(row.cnt || 0)));

  const formCountMap = new Map<string, number>();
  const formTitlesMap = new Map<string, string[]>();
  (
    db
      .prepare(
        'SELECT defaultWorkflowId as workflowId, title FROM custom_forms WHERE defaultWorkflowId IS NOT NULL ORDER BY title ASC'
      )
      .all() as Array<{ workflowId: string; title: string }>
  ).forEach((row) => {
    formCountMap.set(row.workflowId, (formCountMap.get(row.workflowId) || 0) + 1);
    const list = formTitlesMap.get(row.workflowId) || [];
    list.push(row.title);
    formTitlesMap.set(row.workflowId, list);
  });

  const result = workflows.map((wf) => {
    const wfSteps = steps
      .filter((s) => s.workflowId === wf.id)
      .map((s) => enrichStepObject(s, posMap));
    let diagram = null;
    if (wf.diagramJson) {
      try {
        diagram = JSON.parse(wf.diagramJson);
      } catch {
        diagram = null;
      }
    }
    return {
      ...wf,
      diagram,
      projectCount: projectCountMap.get(wf.id) || 0,
      linkedStructureCount: structureCountMap.get(wf.id) || 0,
      linkedTypeCount: typeCountMap.get(wf.id) || 0,
      linkedFormCount: formCountMap.get(wf.id) || 0,
      linkedFormTitles: formTitlesMap.get(wf.id) || [],
      steps: wfSteps,
    };
  });

  res.json({ workflows: result });
});

apiRouter.get('/workflows/tracking', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser) {
    return res.status(401).json({ error: 'کاربر احراز هویت نشده است.' });
  }
  if (
    !hasPermission(currentUser, [
      'workflow.view',
      'workflow.history.view',
      'workflow.live_status.view',
      'workflow.create',
      'workflow.edit',
      'workflow.delete',
      'projects.view',
      'forms.view',
      'forms.view_all',
    ])
  ) {
    return res.status(403).json({ error: 'شما مجوز مشاهده و رهگیری گردش کارها را ندارید.' });
  }
  const canViewAllProjects = hasPermission(currentUser, ['projects.view', 'project_list.view']);
  const canViewAllForms = hasPermission(currentUser, ['forms.view_all', 'project_list.view']);
  const canViewForms = hasPermission(currentUser, 'forms.view');
  const canInspectLiveStatus = hasPermission(currentUser, [
    'workflow.live_status.view',
    'voting.confidential.view_all',
  ]);

  const projects = db.prepare(`
    SELECT p.*, u.name as creatorName, u.username as creatorUsername,
           uPos.title as creatorPositionTitle,
           w.title as workflowTitle,
           pos.title as currentPositionTitle, pos.color as currentPositionColor
    FROM projects p
    LEFT JOIN users u ON p.createdById = u.id
    LEFT JOIN positions uPos ON u.positionId = uPos.id
    LEFT JOIN workflows w ON p.workflowId = w.id
    LEFT JOIN positions pos ON p.currentPositionId = pos.id
    ORDER BY p.createdAt DESC
  `).all() as any[];

  const allStepsRaw = db.prepare(`
    SELECT s.*, p.title as positionTitle, p.color as positionColor, ps.title as structureTitle
    FROM workflow_steps s
    LEFT JOIN positions p ON s.positionId = p.id
    LEFT JOIN project_structures ps ON s.structureId = ps.id
    ORDER BY s.stepOrder ASC
  `).all() as any[];

  const posMap = getPositionsLookupMap();
  const allSteps = allStepsRaw.map((s) => enrichStepObject(s, posMap));
  const projectWfMap = new Map<string, string>();
  projects.forEach((p) => {
    if (p.workflowId) projectWfMap.set(p.id, p.workflowId);
  });

  const allStepApprovals = db.prepare(`
    SELECT projectId, stepOrder, userId, COALESCE(decision, 'APPROVE') as decision
    FROM workflow_step_approvals
  `).all() as Array<{ projectId: string; stepOrder: number; userId: string; decision: string }>;

  const allLogsRaw = db.prepare(`
    SELECT l.*, u.name as fromUserName, u.username as fromUsername, pos.title as toPositionTitle, uPos.title as fromUserPosition
    FROM workflow_logs l
    JOIN users u ON l.fromUserId = u.id
    LEFT JOIN positions uPos ON u.positionId = uPos.id
    LEFT JOIN positions pos ON l.toPositionId = pos.id
    ORDER BY l.createdAt ASC
  `).all() as any[];
  const allLogs = sanitizeWorkflowLogsForViewer(allLogsRaw, currentUser, (log) => {
    const wfId = projectWfMap.get(log.projectId);
    if (!wfId) return null;
    const st = allSteps.find((s) => s.workflowId === wfId && Number(s.stepOrder) === Number(log.stepOrder));
    return st?.config || null;
  });

  const allUsers = db.prepare(`
    SELECT u.id, u.username, u.name, u.role, u.positionId, u.avatar, u.phone,
           p.title as positionTitle, p.color as positionColor
    FROM users u
    LEFT JOIN positions p ON u.positionId = p.id
  `).all() as any[];

  const structAssignments = db.prepare(`
    SELECT spu.userId, sp.positionId, sp.structureId, ps.title as structureTitle
    FROM structure_position_users spu
    JOIN structure_positions sp ON spu.structurePositionId = sp.id
    LEFT JOIN project_structures ps ON sp.structureId = ps.id
  `).all() as Array<{ userId: string; positionId: string; structureId: string; structureTitle?: string }>;

  let items = projects.map((prj) => {
    const creatorUserObj = prj.createdById ? allUsers.find((u) => u.id === prj.createdById) : null;
    const prjStepsRaw = prj.workflowId ? allSteps.filter((s) => s.workflowId === prj.workflowId) : [];
    const steps = prjStepsRaw.map((st) => ({
      ...st,
      assignees: resolveAssigneesForStepPositions(
        st.positionIds,
        st.structureId,
        allUsers,
        structAssignments,
        posMap,
        st.config?.userIds,
        st.config?.assigneeMode,
        creatorUserObj,
        st.config?.positionRefs
      ),
    }));
    const stepOrderNum =
      prj.currentStepOrder !== null && prj.currentStepOrder !== undefined
        ? Number(prj.currentStepOrder)
        : 1;
    const isCompletedOrRejected = prj.status === 'APPROVED' || prj.status === 'REJECTED';
    const isCreatorRevisionTurn = Boolean(
      prj.workflowId &&
        steps.length > 0 &&
        !isCompletedOrRejected &&
        prj.status === 'NEEDS_REVISION' &&
        stepOrderNum === 0
    );

    const currentStep = isCreatorRevisionTurn
      ? null
      : steps.find((s) => s.stepOrder === stepOrderNum) || null;
    const activeCtx = isCompletedOrRejected || isCreatorRevisionTurn
      ? null
      : resolveActiveStepContext(prj, currentStep, creatorUserObj, allUsers, structAssignments);
    const isCreatorStepTurn = Boolean(!isCreatorRevisionTurn && activeCtx?.isCreatorMode);
    const currentPositionIds: string[] = isCreatorRevisionTurn || isCreatorStepTurn
      ? []
      : activeCtx
      ? activeCtx.positionIds
      : currentStep
      ? currentStep.positionIds || []
      : prj.currentPositionId
      ? [String(prj.currentPositionId)]
      : [];
    const currentPositions = currentPositionIds
      .map((pid: string) => posMap.get(pid))
      .filter((p: { id: string; title: string; color?: string } | undefined): p is { id: string; title: string; color?: string } => Boolean(p));

    const creatorAssignee = creatorUserObj
      ? {
          id: creatorUserObj.id,
          name: creatorUserObj.name,
          username: creatorUserObj.username,
          avatar: creatorUserObj.avatar,
          phone: creatorUserObj.phone,
          role: creatorUserObj.role,
          positionTitle: creatorUserObj.positionTitle,
          sources: [
            isCreatorRevisionTurn
              ? `ثبت‌کننده پروژه (${prj.currentTaskTitle || 'نیاز به اصلاح'})`
              : 'ثبت‌کننده اولیه پروژه',
          ],
        }
      : null;

    const currentAssignees = isCompletedOrRejected
      ? []
      : isCreatorRevisionTurn
      ? creatorAssignee
        ? [creatorAssignee]
        : []
      : activeCtx
      ? activeCtx.assignees
      : [];

    const isAdHocRt = Boolean(
      activeCtx?.isRuntimeOverride && !activeCtx.runtimeRouting?.isScopedStepEntry
    );

    const effectiveStepCfgForProgress = isAdHocRt
      ? {
          ...(currentStep?.config || {}),
          approvalMode: 'SINGLE' as const,
          revisionMode: 'SINGLE' as const,
          rejectMode: 'SINGLE' as const,
          voteCollectionMode: 'EARLY_DECIDE' as const,
          removeFromCartableAfterVote: false,
        }
      : currentStep?.config;

    const currentStepApprovalProgress =
      isCompletedOrRejected || isCreatorRevisionTurn
        ? null
        : buildStepApprovalProgress(
            prj.id,
            stepOrderNum || 1,
            effectiveStepCfgForProgress,
            currentAssignees,
            currentUser.id,
            canInspectLiveStatus
          );

    const logs = allLogs.filter((l) => l.projectId === prj.id);
    const expired = isDeadlineExpired(prj.deadline);

    const stepCfg = currentStep?.config || {};
    const shouldLeaveAfterVote = isAdHocRt
      ? false
      : Boolean(stepCfg.removeFromCartableAfterVote ?? (stepCfg.voteCollectionMode === 'WAIT_ALL'));
    const hasCurrentUserVotedInStep = allStepApprovals.some(
      (sa) => sa.projectId === prj.id && Number(sa.stepOrder) === stepOrderNum && sa.userId === currentUser.id
    );

    let isMyWorkflowTurn =
      Boolean(prj.workflowId && (steps.length > 0 || activeCtx?.isRuntimeOverride) && !isCompletedOrRejected) &&
      (isCreatorRevisionTurn
        ? Boolean(prj.createdById && prj.createdById === currentUser.id)
        : currentAssignees.some((a) => a.id === currentUser.id));

    if (isMyWorkflowTurn && !isCreatorRevisionTurn && shouldLeaveAfterVote && hasCurrentUserVotedInStep) {
      isMyWorkflowTurn = false;
    }

    const visibleCurrentAssignees = canInspectLiveStatus
      ? currentAssignees
      : currentAssignees.filter((a) => a.id === currentUser.id);

    const visibleSteps = canInspectLiveStatus
      ? steps
      : steps.map((st) => ({
          ...st,
          assignees: (st.assignees || []).filter((a: any) => a.id === currentUser.id),
        }));

    const effectiveTaskTitle = isCompletedOrRejected
      ? null
      : isCreatorRevisionTurn
      ? (prj.currentTaskTitle || 'نیاز به اصلاح')
      : (activeCtx?.runtimeRouting?.taskTitle || prj.currentTaskTitle || currentStep?.config?.taskTitle || currentStep?.title || null);

    const hasParticipatedInRecord = Boolean(
      prj.createdById === currentUser.id ||
      allStepApprovals.some((sa) => sa.projectId === prj.id && sa.userId === currentUser.id) ||
      logs.some((l) => l.fromUserId === currentUser.id)
    );
    const recordKind = prj.recordKind === 'FORM' ? 'FORM' : 'PROJECT';
    const dynamicHolderPosLabel =
      activeCtx?.isRuntimeOverride && activeCtx.runtimeRouting?.mode === 'USERS'
        ? activeCtx.assignees.map((a) => a.name).join('، ') || 'کاربر انتخاب‌شده'
        : null;

    return {
      projectId: prj.id,
      projectTitle: prj.title,
      projectCode: prj.code,
      recordKind,
      formId: prj.formId || null,
      formTitle: prj.formTitle || null,
      workflowTrackingCode: prj.workflowTrackingCode || '',
      productionType: prj.productionType || '',
      budgetEstimated: prj.budgetEstimated || '',
      deadline: prj.deadline || '',
      deliveryDate: prj.deliveryDate || '',
      isDeadlineExpired: expired,
      status: prj.status,
      majorityResult: prj.majorityResult,
      workflowId: prj.workflowId || null,
      workflowTitle: prj.workflowId ? (prj.workflowTitle || 'گردش کار') : 'بدون گردش کار',
      currentStepOrder: isCreatorRevisionTurn ? 0 : stepOrderNum || 1,
      totalSteps: steps.length,
      currentStepTitle: isCreatorRevisionTurn
        ? `در کارتابل ثبت‌کننده (${effectiveTaskTitle || 'نیاز به اصلاح'})`
        : currentStep?.title || '',
      currentTaskTitle: effectiveTaskTitle,
      currentStepActionType: isCreatorRevisionTurn ? 'CREATOR_REVISION' : currentStep?.actionType || '',
      currentStructureId: activeCtx?.structureId ?? currentStep?.structureId ?? null,
      currentStructureTitle: currentStep?.structureTitle || null,
      currentPositionId: isCreatorRevisionTurn || isCreatorStepTurn ? null : prj.currentPositionId || currentPositionIds[0] || null,
      currentPositionIds,
      currentPositions,
      currentPositionTitle: isCreatorRevisionTurn
        ? `ثبت‌کننده (${effectiveTaskTitle || 'نیاز به اصلاح'})`
        : isCreatorStepTurn
        ? 'ثبت‌کننده اولیه'
        : dynamicHolderPosLabel
        ? dynamicHolderPosLabel
        : currentPositions.length > 0
        ? currentPositions.map((p) => p.title).join('، ')
        : prj.currentPositionTitle || currentStep?.positionTitle || null,
      currentPositionColor: prj.currentPositionColor || currentStep?.positionColor || 'indigo',
      currentAssignees: visibleCurrentAssignees,
      currentStepApprovalProgress,
      runtimeRouting: activeCtx?.runtimeRouting || null,
      isMyWorkflowTurn,
      _hasParticipated: hasParticipatedInRecord,
      creatorId: prj.createdById || null,
      creatorName: prj.creatorName || 'نامشخص',
      creatorUsername: prj.creatorUsername || '',
      creatorPositionTitle: prj.creatorPositionTitle || '',
      createdAt: prj.createdAt,
      updatedAt: prj.updatedAt,
      steps: visibleSteps,
      logs,
    };
  });

  const trackingAllowedFormIds = getUserAllowedFormIds(currentUser);
  items = items.filter((it) => {
    if (it.recordKind === 'FORM') {
      if (trackingAllowedFormIds !== null) {
        if (!it.isMyWorkflowTurn && !(it.formId && trackingAllowedFormIds.has(it.formId))) {
          return false;
        }
      }
      return canViewAllForms || Boolean(it.isMyWorkflowTurn) || (canViewForms && Boolean(it._hasParticipated));
    }
    return canViewAllProjects || Boolean(it.isMyWorkflowTurn);
  });

  // Strip internal helper field
  items = items.map(({ _hasParticipated, ...rest }) => rest as any);

  // Apply optional query filters
  const qSearch = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
  const qCode = typeof req.query.code === 'string' ? req.query.code.trim().toLowerCase() : '';
  const effectiveSearch = qCode || qSearch;
  const qPersonId = typeof req.query.personId === 'string' ? req.query.personId.trim() : '';
  const qPersonRole = typeof req.query.personRole === 'string' ? req.query.personRole.trim() : 'CURRENT_ASSIGNEE';
  const qWorkflowId = typeof req.query.workflowId === 'string' ? req.query.workflowId.trim() : '';
  const qPositionId = typeof req.query.positionId === 'string' ? req.query.positionId.trim() : '';
  const qStatus = typeof req.query.status === 'string' ? req.query.status.trim() : '';
  const qDateFrom = typeof req.query.dateFrom === 'string' ? req.query.dateFrom.trim() : '';
  const qDateTo = typeof req.query.dateTo === 'string' ? req.query.dateTo.trim() : '';
  const qDeadlineState = typeof req.query.deadlineState === 'string' ? req.query.deadlineState.trim() : '';
  const qAction = typeof req.query.action === 'string' ? req.query.action.trim() : '';

  if (effectiveSearch) {
    items = items.filter(
      (it) =>
        it.workflowTrackingCode.toLowerCase().includes(effectiveSearch) ||
        it.projectCode.toLowerCase().includes(effectiveSearch) ||
        it.projectTitle.toLowerCase().includes(effectiveSearch) ||
        (it.formTitle || '').toLowerCase().includes(effectiveSearch) ||
        it.workflowTitle.toLowerCase().includes(effectiveSearch) ||
        (it.currentPositionTitle || '').toLowerCase().includes(effectiveSearch) ||
        it.currentAssignees.some(
          (a) =>
            a.name.toLowerCase().includes(effectiveSearch) ||
            a.username.toLowerCase().includes(effectiveSearch)
        )
    );
  }
  if (qPersonId) {
    items = items.filter((it) => {
      if (qPersonRole === 'CREATOR') return it.creatorId === qPersonId;
      if (qPersonRole === 'ANY') {
        return (
          it.creatorId === qPersonId ||
          it.currentAssignees.some((a) => a.id === qPersonId) ||
          it.logs.some((l) => l.fromUserId === qPersonId)
        );
      }
      return it.currentAssignees.some((a) => a.id === qPersonId);
    });
  }
  if (qWorkflowId) {
    items = items.filter((it) => it.workflowId === qWorkflowId);
  }
  if (qPositionId) {
    items = items.filter(
      (it) => it.currentPositionId === qPositionId || (it.currentPositionIds && it.currentPositionIds.includes(qPositionId))
    );
  }
  if (qStatus) {
    items = items.filter((it) => it.status === qStatus);
  }
  if (qDateFrom) {
    items = items.filter((it) => (it.createdAt || '').slice(0, 10) >= qDateFrom);
  }
  if (qDateTo) {
    items = items.filter((it) => (it.createdAt || '').slice(0, 10) <= qDateTo);
  }
  if (qDeadlineState === 'EXPIRED') {
    items = items.filter((it) => it.isDeadlineExpired);
  } else if (qDeadlineState === 'ACTIVE') {
    items = items.filter((it) => !it.isDeadlineExpired);
  }
  if (qAction) {
    items = items.filter((it) => it.logs.some((l: any) => l.action === qAction));
  }

  res.json({ items });
});

apiRouter.post('/workflows', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'workflow.create')) {
    return res.status(403).json({ error: 'شما مجاز به طراحی و تعریف فرآیند گردش کار نیستید.' });
  }

  const { title, description, isDefault, steps, diagram } = req.body;
  if (!title || !title.trim() || !Array.isArray(steps) || steps.length === 0) {
    return res.status(400).json({ error: 'عنوان گردش کار و حداقل یک مرحله الزامی است.' });
  }

  for (let i = 0; i < steps.length; i++) {
    const cfg = steps[i].config || parseStepConfig(steps[i].configJson);
    const isCreatorStep = cfg?.assigneeMode === 'CREATOR';
    const posIds = parseStepPositionIds(steps[i]);
    if (!isCreatorStep && posIds.length === 0) {
      return res.status(400).json({ error: `برای گام ${i + 1} حداقل یک سمت سازمانی یا «ثبت‌کننده اولیه پروژه» را انتخاب کنید.` });
    }
  }

  const id = `wf-${randomUUID().substring(0, 8)}`;
  const now = new Date().toISOString();
  const diagramStr = diagram ? JSON.stringify(diagram) : null;

  const insertWf = db.prepare('INSERT INTO workflows (id, title, description, isDefault, diagramJson, createdAt) VALUES (?, ?, ?, ?, ?, ?)');
  const insertStep = db.prepare(`
    INSERT INTO workflow_steps (id, workflowId, stepOrder, title, structureId, positionId, positionIdsJson, actionType, description, configJson)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const tx = db.transaction(() => {
    if (isDefault) {
      db.prepare('UPDATE workflows SET isDefault = 0').run();
    }
    insertWf.run(id, title.trim(), description || '', isDefault ? 1 : 0, diagramStr, now);
    steps.forEach((s: any, idx: number) => {
      const cfg = { ...(s.config || parseStepConfig(s.configJson)) };
      const isCreatorStep = cfg?.assigneeMode === 'CREATOR';
      const posIds = isCreatorStep ? [] : parseStepPositionIds(s);
      let resolvedStructId: string | null = isCreatorStep ? null : (s.structureId || null);
      if (isCreatorStep) {
        delete cfg.positionRefs;
      } else {
        const refs = normalizeStepPositionRefs(posIds, resolvedStructId, cfg.positionRefs);
        if (refs.length > 0) {
          cfg.positionRefs = refs;
          const distinctStructs = Array.from(
            new Set(refs.map((r) => r.structureId).filter((sid): sid is string => Boolean(sid)))
          );
          if (distinctStructs.length === 1 && refs.every((r) => r.structureId === distinctStructs[0])) {
            resolvedStructId = distinctStructs[0];
          } else if (distinctStructs.length > 1) {
            resolvedStructId = null;
          }
        }
      }
      insertStep.run(
        `st-${randomUUID().substring(0, 8)}`,
        id,
        idx + 1,
        s.title || `گام ${idx + 1}`,
        resolvedStructId,
        isCreatorStep ? null : (posIds[0] || null),
        JSON.stringify(posIds),
        s.actionType || 'APPROVAL',
        s.description || '',
        JSON.stringify(cfg || {})
      );
    });
  });

  tx();

  res.json({ success: true, workflowId: id });
});

apiRouter.put('/workflows/:id', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'workflow.edit')) {
    return res.status(403).json({ error: 'شما مجاز به ویرایش فرآیند گردش کار نیستید.' });
  }

  const { id } = req.params;
  const { title, description, isDefault, steps, diagram } = req.body;
  if (!title || !title.trim() || !Array.isArray(steps) || steps.length === 0) {
    return res.status(400).json({ error: 'عنوان گردش کار و حداقل یک مرحله الزامی است.' });
  }

  for (let i = 0; i < steps.length; i++) {
    const cfg = steps[i].config || parseStepConfig(steps[i].configJson);
    const isCreatorStep = cfg?.assigneeMode === 'CREATOR';
    const posIds = parseStepPositionIds(steps[i]);
    if (!isCreatorStep && posIds.length === 0) {
      return res.status(400).json({ error: `برای گام ${i + 1} حداقل یک سمت سازمانی یا «ثبت‌کننده اولیه پروژه» را انتخاب کنید.` });
    }
  }

  const diagramStr = diagram ? JSON.stringify(diagram) : null;

  const tx = db.transaction(() => {
    if (isDefault) {
      db.prepare('UPDATE workflows SET isDefault = 0 WHERE id != ?').run(id);
    }
    db.prepare('UPDATE workflows SET title = ?, description = ?, isDefault = ?, diagramJson = ? WHERE id = ?')
      .run(title.trim(), description || '', isDefault ? 1 : 0, diagramStr, id);

    db.prepare('DELETE FROM workflow_steps WHERE workflowId = ?').run(id);

    const insertStep = db.prepare(`
      INSERT INTO workflow_steps (id, workflowId, stepOrder, title, structureId, positionId, positionIdsJson, actionType, description, configJson)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    steps.forEach((s: any, idx: number) => {
      const cfg = { ...(s.config || parseStepConfig(s.configJson)) };
      const isCreatorStep = cfg?.assigneeMode === 'CREATOR';
      const posIds = isCreatorStep ? [] : parseStepPositionIds(s);
      let resolvedStructId: string | null = isCreatorStep ? null : (s.structureId || null);
      if (isCreatorStep) {
        delete cfg.positionRefs;
      } else {
        const refs = normalizeStepPositionRefs(posIds, resolvedStructId, cfg.positionRefs);
        if (refs.length > 0) {
          cfg.positionRefs = refs;
          const distinctStructs = Array.from(
            new Set(refs.map((r) => r.structureId).filter((sid): sid is string => Boolean(sid)))
          );
          if (distinctStructs.length === 1 && refs.every((r) => r.structureId === distinctStructs[0])) {
            resolvedStructId = distinctStructs[0];
          } else if (distinctStructs.length > 1) {
            resolvedStructId = null;
          }
        }
      }
      insertStep.run(
        s.id && !s.id.startsWith('new-') ? s.id : `st-${randomUUID().substring(0, 8)}`,
        id,
        idx + 1,
        s.title || `گام ${idx + 1}`,
        resolvedStructId,
        isCreatorStep ? null : (posIds[0] || null),
        JSON.stringify(posIds),
        s.actionType || 'APPROVAL',
        s.description || '',
        JSON.stringify(cfg || {})
      );
    });
  });

  tx();

  res.json({ success: true });
});

apiRouter.delete('/workflows/:id', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'workflow.delete')) {
    return res.status(403).json({ error: 'شما مجاز به حذف گردش کار نیستید.' });
  }

  const { id } = req.params;
  const wf = db.prepare('SELECT id, title, isDefault FROM workflows WHERE id = ?').get(id) as
    | { id: string; title: string; isDefault: number }
    | undefined;
  if (!wf) {
    return res.status(404).json({ error: 'گردش کار مورد نظر یافت نشد.' });
  }

  if (wf.isDefault) {
    return res.status(400).json({
      error: `گردش کار «${wf.title}» به عنوان گردش کار پیش‌فرض سیستم تنظیم شده و قابل حذف نیست. ابتدا گردش کار دیگری را به عنوان پیش‌فرض انتخاب کنید و سپس اقدام به حذف نمایید.`,
    });
  }

  const linkedProjects = db
    .prepare(
      "SELECT id, code, title, COALESCE(recordKind, 'PROJECT') as recordKind FROM projects WHERE workflowId = ? ORDER BY updatedAt DESC"
    )
    .all(id) as Array<{ id: string; code: string; title: string; recordKind: string }>;
  if (linkedProjects.length > 0) {
    const preview = linkedProjects
      .slice(0, 5)
      .map((p) => `${p.code} (${p.title})`)
      .join('، ');
    const moreText = linkedProjects.length > 5 ? ` و ${linkedProjects.length - 5} مورد دیگر` : '';
    return res.status(400).json({
      error: `امکان حذف وجود ندارد: تعداد ${linkedProjects.length} پرونده (پروژه یا فرم ثبت‌شده) به این گردش کار متصل هستند (${preview}${moreText}). برای حذف این گردش کار، ابتدا گردش کار آن‌ها را تغییر دهید یا پرونده‌های وابسته را حذف کنید.`,
    });
  }

  try {
    const tx = db.transaction(() => {
      db.prepare('UPDATE project_structures SET defaultWorkflowId = NULL WHERE defaultWorkflowId = ?').run(id);
      db.prepare('UPDATE project_types SET defaultWorkflowId = NULL WHERE defaultWorkflowId = ?').run(id);
      db.prepare('UPDATE custom_forms SET defaultWorkflowId = NULL WHERE defaultWorkflowId = ?').run(id);
      db.prepare('DELETE FROM workflow_steps WHERE workflowId = ?').run(id);
      db.prepare('DELETE FROM workflows WHERE id = ?').run(id);
    });
    tx();
    res.json({ success: true });
  } catch (err: any) {
    console.error('Error deleting workflow:', err);
    res.status(400).json({
      error: `خطای فنی در حذف گردش کار (وابستگی پایگاه داده): ${err?.message || 'امکان حذف به دلیل وابستگی رکوردها وجود ندارد.'}`,
    });
  }
});

apiRouter.post('/workflows/:id/set-default', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'workflow.edit')) {
    return res.status(403).json({ error: 'شما مجاز به تعیین گردش کار پیش‌فرض نیستید.' });
  }
  const { id } = req.params;

  const tx = db.transaction(() => {
    db.prepare('UPDATE workflows SET isDefault = 0').run();
    db.prepare('UPDATE workflows SET isDefault = 1 WHERE id = ?').run(id);
  });
  tx();

  res.json({ success: true });
});

apiRouter.post('/workflows/:id/duplicate', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'workflow.create')) {
    return res.status(403).json({ error: 'شما مجاز به ایجاد یا کپی گردش کار نیستید.' });
  }

  const { id } = req.params;
  const source = db.prepare('SELECT * FROM workflows WHERE id = ?').get(id) as any;
  if (!source) {
    return res.status(404).json({ error: 'گردش کار مبدأ یافت نشد.' });
  }

  const cleanTitle = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
  if (!cleanTitle) {
    return res.status(400).json({ error: 'وارد کردن نام جدید برای کپی گردش کار الزامی است.' });
  }

  const normalizedNew = cleanTitle.toLowerCase();
  const normalizedSource = String(source.title || '').trim().toLowerCase();
  if (normalizedNew === normalizedSource) {
    return res.status(400).json({
      error: 'نام گردش کار جدید نمی‌تواند با نام گردش کار مبدأ یکسان باشد. لطفاً نام دیگری وارد کنید.',
    });
  }

  const titleConflict = db
    .prepare('SELECT id FROM workflows WHERE LOWER(TRIM(title)) = ?')
    .get(normalizedNew);
  if (titleConflict) {
    return res.status(400).json({
      error: 'گردش کاری با این نام از قبل در سامانه وجود دارد. لطفاً نام دیگری انتخاب کنید.',
    });
  }

  const cleanDescription =
    typeof req.body?.description === 'string' ? req.body.description.trim() : source.description || '';

  const sourceSteps = db
    .prepare('SELECT * FROM workflow_steps WHERE workflowId = ? ORDER BY stepOrder ASC')
    .all(id) as any[];

  const newWorkflowId = `wf-${randomUUID().substring(0, 8)}`;
  const now = new Date().toISOString();

  const insertWf = db.prepare(
    'INSERT INTO workflows (id, title, description, isDefault, diagramJson, createdAt) VALUES (?, ?, ?, 0, ?, ?)'
  );
  const insertStep = db.prepare(`
    INSERT INTO workflow_steps (id, workflowId, stepOrder, title, structureId, positionId, positionIdsJson, actionType, description, configJson)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const tx = db.transaction(() => {
    insertWf.run(newWorkflowId, cleanTitle, cleanDescription, source.diagramJson || null, now);
    sourceSteps.forEach((s, idx) => {
      insertStep.run(
        `st-${randomUUID().substring(0, 8)}`,
        newWorkflowId,
        s.stepOrder || idx + 1,
        s.title || `گام ${idx + 1}`,
        s.structureId || null,
        s.positionId || null,
        s.positionIdsJson || '[]',
        s.actionType || 'APPROVAL',
        s.description || '',
        s.configJson || '{}'
      );
    });
  });

  tx();

  const createdWf = db.prepare('SELECT * FROM workflows WHERE id = ?').get(newWorkflowId) as any;
  const createdSteps = db
    .prepare(`
      SELECT s.*, p.title as positionTitle, p.color as positionColor, ps.title as structureTitle
      FROM workflow_steps s
      LEFT JOIN positions p ON s.positionId = p.id
      LEFT JOIN project_structures ps ON s.structureId = ps.id
      WHERE s.workflowId = ?
      ORDER BY s.stepOrder ASC
    `)
    .all(newWorkflowId) as any[];
  const posMap = getPositionsLookupMap();
  let diagram = null;
  if (createdWf?.diagramJson) {
    try {
      diagram = JSON.parse(createdWf.diagramJson);
    } catch {
      diagram = null;
    }
  }

  res.json({
    success: true,
    workflowId: newWorkflowId,
    workflow: {
      ...createdWf,
      diagram,
      projectCount: 0,
      linkedStructureCount: 0,
      linkedTypeCount: 0,
      linkedFormCount: 0,
      linkedFormTitles: [],
      steps: createdSteps.map((s) => enrichStepObject(s, posMap)),
    },
  });
});

apiRouter.post('/projects/:id/workflow-transition', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser) {
    return res.status(401).json({ error: 'کاربر احراز هویت نشده است.' });
  }

  const { id: projectId } = req.params;
  const { action, comment, nextStepOrder, nextPositionId, adminOverride, dynamicTarget } = req.body;

  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId) as any;
  if (!project) {
    return res.status(404).json({ error: 'پروژه یافت نشد.' });
  }
  if (project.status === 'APPROVED' || project.status === 'REJECTED') {
    return res.status(400).json({ error: 'این پروژه قبلاً در گردش کار نهایی و مختومه شده است.' });
  }

  const steps = db.prepare(`
    SELECT * FROM workflow_steps
    WHERE workflowId = ?
    ORDER BY stepOrder ASC
  `).all(project.workflowId || 'wf-standard') as any[];

  const existingRuntimeRouting = parseRuntimeRouting(project.runtimeRoutingJson);
  const isCreatorRevisionState =
    project.status === 'NEEDS_REVISION' && Number(project.currentStepOrder) === 0;
  const isCreatorUser = Boolean(project.createdById && project.createdById === currentUser.id);
  const activeStep = isCreatorRevisionState
    ? null
    : steps.find((s) => s.stepOrder === (project.currentStepOrder || 1));
  const activeStepConfig = parseStepConfig(activeStep?.configJson);
  const isCreatorAssignedStepTurn = Boolean(
    !isCreatorRevisionState &&
      ((existingRuntimeRouting?.active && existingRuntimeRouting.mode === 'CREATOR') ||
        (!existingRuntimeRouting?.active && activeStepConfig?.assigneeMode === 'CREATOR')) &&
      isCreatorUser
  );

  const isFormRecord = project.recordKind === 'FORM';
  const hasFormCartableApproveTurn = Boolean(
    isFormRecord &&
      hasPermission(currentUser, 'forms.cartable_approve') &&
      isUserActiveWorkflowStepAssignee(project, currentUser).isAssignee
  );
  const canForwardCurrentRecord = isFormRecord
    ? hasPermission(currentUser, 'workflow.forward') || hasFormCartableApproveTurn
    : hasPermission(currentUser, 'projects.workflow.forward') ||
      (hasPermission(currentUser, 'workflow.forward') && hasProjectCartableAccess(currentUser));

  if (
    !canForwardCurrentRecord &&
    !(isCreatorRevisionState && isCreatorUser) &&
    !isCreatorAssignedStepTurn
  ) {
    return res.status(403).json({ error: 'شما مجاز به ارجاع در این گردش کار نیستید.' });
  }

  const now = new Date().toISOString();
  const logId = `log-${randomUUID().substring(0, 8)}`;

  // Handle resubmission / action when project is in the Project Creator's revision cartable (currentStepOrder === 0)
  if (isCreatorRevisionState) {
    if (!isCreatorUser && !(currentUser.role === 'ADMIN' && adminOverride)) {
      const creatorRow = project.createdById
        ? (db.prepare('SELECT name FROM users WHERE id = ?').get(project.createdById) as any)
        : null;
      return res.status(403).json({
        error: creatorRow?.name
          ? `این پروژه جهت اصلاح در کارتابل ثبت‌کننده (${creatorRow.name}) قرار دارد.`
          : 'این پروژه جهت اصلاح در کارتابل ثبت‌کننده قرار دارد.',
      });
    }

    if (action === 'REJECTED') {
      db.prepare('DELETE FROM workflow_step_approvals WHERE projectId = ?').run(projectId);
      db.prepare(`
        INSERT INTO workflow_logs (id, projectId, stepOrder, fromUserId, toPositionId, action, comment, createdAt)
        VALUES (?, ?, 0, ?, NULL, 'REJECTED', ?, ?)
      `).run(logId, projectId, currentUser.id, comment || 'انصراف / رد پروژه از کارتابل ثبت‌کننده', now);
      db.prepare(`
        UPDATE projects
        SET currentStepOrder = 0, currentPositionId = NULL, currentTaskTitle = NULL,
            status = 'REJECTED', majorityResult = 'REJECTED', updatedAt = ?
        WHERE id = ?
      `).run(now, projectId);
      dispatchWorkflowNotifications({
        workflowId: project.workflowId || 'wf-standard',
        projectId,
        triggerEvent: 'ON_WORKFLOW_END',
        stepOrder: 0,
        endOutcome: 'REJECTED',
        branchOutcome: 'REJECT',
        actorUser: currentUser,
        comment: comment || 'انصراف / رد پروژه از کارتابل ثبت‌کننده',
      }).catch(console.error);
      return res.json({
        success: true,
        advanced: true,
        currentStepOrder: 0,
        currentPositionId: null,
        currentTaskTitle: null,
        status: 'REJECTED',
        majorityResult: 'REJECTED',
      });
    }

    // Resubmit back to Step 1
    const firstStep = steps[0];
    const firstCfg = parseStepConfig(firstStep?.configJson);
    const firstPosIds = parseStepPositionIds(firstStep);
    const targetStepOrder = 1;
    const targetPositionId =
      firstCfg.assigneeMode === 'CREATOR' ? null : (nextPositionId || firstPosIds[0] || null);
    const nextTaskTitle = firstCfg.taskTitle || firstStep?.title || null;
    db.prepare('DELETE FROM workflow_step_approvals WHERE projectId = ?').run(projectId);
    db.prepare(`
      INSERT INTO workflow_logs (id, projectId, stepOrder, fromUserId, toPositionId, action, comment, createdAt)
      VALUES (?, ?, 0, ?, ?, 'FORWARD', ?, ?)
    `).run(
      logId,
      projectId,
      currentUser.id,
      targetPositionId,
      comment || 'اصلاحات انجام شد و پرونده مجدداً به گام اول گردش کار ارسال گردید',
      now
    );
    db.prepare(`
      UPDATE projects
      SET currentStepOrder = ?, currentPositionId = ?, currentTaskTitle = ?,
          status = 'IN_REVIEW', majorityResult = 'PENDING', updatedAt = ?
      WHERE id = ?
    `).run(targetStepOrder, targetPositionId, nextTaskTitle, now, projectId);
    db.prepare(`
      INSERT INTO messages (id, senderId, receiverId, isGroup, content, projectId, createdAt)
      VALUES (?, ?, NULL, 1, ?, ?, ?)
    `).run(
      `msg-${randomUUID().substring(0, 8)}`,
      currentUser.id,
      `پروژه «${project.title}» پس از اصلاح توسط ${currentUser.name} مجدداً به مرحله اول گردش کار ارسال شد.${comment ? ` توضیح: ${comment}` : ''}`,
      projectId,
      now
    );
    dispatchWorkflowNotifications({
      workflowId: project.workflowId || 'wf-standard',
      projectId,
      triggerEvent: 'ON_STEP_ENTER',
      stepOrder: targetStepOrder,
      stepTitle: firstStep?.title,
      taskTitle: nextTaskTitle,
      actorUser: currentUser,
      comment: comment || 'اصلاحات انجام شد و پرونده مجدداً به گام اول گردش کار ارسال گردید',
    }).catch(console.error);
    return res.json({
      success: true,
      advanced: true,
      currentStepOrder: targetStepOrder,
      currentPositionId: targetPositionId,
      currentTaskTitle: nextTaskTitle,
      status: 'IN_REVIEW',
      majorityResult: 'PENDING',
    });
  }

  let targetStepOrder = Number(project.currentStepOrder || 1);
  let targetPositionId: string | null = project.currentPositionId || null;
  let newStatus = project.status;
  const currentStep = activeStep;
  const currentConfig = activeStepConfig;
  const currentPosIds = parseStepPositionIds(currentStep);

  const requestedActionKey: 'APPROVE' | 'REVISION' | 'REJECT' =
    action === 'NEEDS_REVISION' ? 'REVISION' : action === 'REJECTED' ? 'REJECT' : 'APPROVE';

  const isExistingAdHocRuntime = Boolean(
    existingRuntimeRouting?.active && !existingRuntimeRouting.isScopedStepEntry
  );

  if (
    !isExistingAdHocRuntime &&
    Array.isArray(currentConfig.allowedActions) &&
    currentConfig.allowedActions.length > 0 &&
    !adminOverride &&
    !currentConfig.allowedActions.includes(requestedActionKey)
  ) {
    return res.status(400).json({ error: 'اقدام انتخاب‌شده در تنظیمات این مرحله مجاز نیست.' });
  }

  // Resolve current step assignees for turn guard & approval quorum checks
  const allUsers = db.prepare(`
    SELECT u.id, u.username, u.name, u.role, u.positionId, p.title as positionTitle
    FROM users u
    LEFT JOIN positions p ON u.positionId = p.id
  `).all() as any[];
  const structAssignments = db.prepare(`
    SELECT spu.userId, sp.positionId, sp.structureId, ps.title as structureTitle
    FROM structure_position_users spu
    JOIN structure_positions sp ON spu.structurePositionId = sp.id
    LEFT JOIN project_structures ps ON sp.structureId = ps.id
  `).all() as Array<{ userId: string; positionId: string; structureId: string; structureTitle?: string }>;
  const creatorUserObj = project.createdById ? allUsers.find((u) => u.id === project.createdById) : null;
  const activeCtx = resolveActiveStepContext(
    project,
    currentStep
      ? { ...currentStep, positionIds: currentPosIds, config: currentConfig }
      : null,
    creatorUserObj,
    allUsers,
    structAssignments
  );
  const stepAssignees = activeCtx.assignees;

  const isAssignee = stepAssignees.some((a) => a.id === currentUser.id);
  if (!isAssignee) {
    if (currentUser.role !== 'ADMIN') {
      const holderNames = stepAssignees.map((a) => a.name).join('، ');
      return res.status(403).json({
        error: holderNames
          ? `نوبت بررسی این مرحله در کارتابل شما نیست. متصدی(ان) فعلی: ${holderNames}`
          : 'نوبت بررسی این مرحله در کارتابل شما نیست.',
      });
    }
    if (!adminOverride) {
      return res.status(400).json({
        error: 'این مرحله در نوبت کارتابل سمت دیگری است؛ برای اقدام مدیریتی خارج از نوبت، گزینه مربوطه را در فرم تایید کنید.',
      });
    }
  }

  // Enforce configured step prerequisite controls (unless Admin explicitly overrides)
  const isAdminBypassingControls = currentUser.role === 'ADMIN' && Boolean(adminOverride);
  if (!isAdminBypassingControls) {
    if (action === 'FORWARD') {
      if (currentConfig.requireAttachment) {
        const minRequired = Math.max(1, Number(currentConfig.minAttachmentsCount || 1));
        let matchingCount = 0;
        if (currentConfig.requireNewAttachmentInStep) {
          const lastEntry = db
            .prepare(
              `SELECT createdAt FROM workflow_logs
               WHERE projectId = ? AND action IN ('PROJECT_CREATED', 'FORWARD', 'NEEDS_REVISION')
               ORDER BY createdAt DESC, rowid DESC LIMIT 1`
            )
            .get(projectId) as { createdAt?: string } | undefined;
          const stepEnteredAt = lastEntry?.createdAt || project.createdAt || '';
          matchingCount =
            (
              db
                .prepare(
                  'SELECT COUNT(*) as cnt FROM project_attachments WHERE projectId = ? AND createdAt >= ?'
                )
                .get(projectId, stepEnteredAt) as any
            )?.cnt || 0;
        } else {
          matchingCount =
            (
              db
                .prepare('SELECT COUNT(*) as cnt FROM project_attachments WHERE projectId = ?')
                .get(projectId) as any
            )?.cnt || 0;
        }
        if (matchingCount < minRequired) {
          const defaultMsg = currentConfig.requireNewAttachmentInStep
            ? minRequired === 1
              ? 'بر اساس کنترل تعریف‌شده در این مرحله، بارگذاری حداقل یک فایل پیوست جدید در همین مرحله پیش از تایید و ارجاع الزامی است.'
              : `بر اساس کنترل تعریف‌شده در این مرحله، بارگذاری حداقل ${minRequired} فایل پیوست جدید در همین مرحله پیش از تایید و ارجاع الزامی است (تاکنون ${matchingCount} فایل بارگذاری شده).`
            : minRequired === 1
            ? 'بر اساس کنترل تعریف‌شده در این مرحله، وجود حداقل یک فایل پیوست در پروژه پیش از تایید و ارجاع الزامی است.'
            : `بر اساس کنترل تعریف‌شده در این مرحله، وجود حداقل ${minRequired} فایل پیوست در پروژه پیش از تایید و ارجاع الزامی است (تاکنون ${matchingCount} فایل پیوست شده).`;
          return res.status(400).json({
            error: currentConfig.attachmentRequirementMessage?.trim() || defaultMsg,
          });
        }
      }

      if (currentConfig.requireCommentOnApprove && (!comment || !String(comment).trim())) {
        return res.status(400).json({
          error: 'بر اساس کنترل تعریف‌شده در این مرحله، ثبت توضیحات / هامش برای تایید و ارجاع الزامی است.',
        });
      }
    }

    if (action === 'REJECTED' && currentConfig.requireCommentOnReject && (!comment || !String(comment).trim())) {
      return res.status(400).json({
        error: 'بر اساس کنترل تعریف‌شده در این مرحله، ثبت دلیل / توضیحات برای رد طرح الزامی است.',
      });
    }
  }

  const approvalMode = (currentConfig.approvalMode || 'SINGLE') as 'SINGLE' | 'MAJORITY' | 'ALL' | 'NOTIFY_ONLY';
  const effRevMode = resolveEffectiveBranchMode(currentConfig.revisionMode, approvalMode, 'revision');
  const effRejMode = resolveEffectiveBranchMode(currentConfig.rejectMode, approvalMode, 'reject');
  const voteCollectionMode = (currentConfig.voteCollectionMode || 'EARLY_DECIDE') as 'EARLY_DECIDE' | 'WAIT_ALL';
  const shouldLeaveAfterVote = Boolean(
    currentConfig.removeFromCartableAfterVote ?? (voteCollectionMode === 'WAIT_ALL')
  );
  const currentStepNum = Number(project.currentStepOrder || 1);

  if (!adminOverride) {
    const existingVote = db.prepare(`
      SELECT id FROM workflow_step_approvals
      WHERE projectId = ? AND stepOrder = ? AND userId = ?
    `).get(projectId, currentStepNum, currentUser.id);
    if (existingVote) {
      if (shouldLeaveAfterVote) {
        return res.status(400).json({
          error: 'رای شما قبلاً در این مرحله ثبت شده و پرونده از کارتابل شما خارج شده است.',
        });
      }
      if (!hasPermission(currentUser, 'projects.edit_workflow_vote')) {
        return res.status(403).json({
          error: 'رای شما قبلاً در این مرحله ثبت شده است. پرونده در کارتابل شما می‌ماند اما بدون دسترسی «امکان ویرایش رای در کارتابل» امکان تغییر رای وجود ندارد.',
          forbidden: true,
        });
      }
    }
  }

  const hasAnyRecordAndWait =
    currentConfig.approveBehavior === 'RECORD_AND_WAIT' ||
    currentConfig.revisionBehavior === 'RECORD_AND_WAIT' ||
    currentConfig.rejectBehavior === 'RECORD_AND_WAIT';

  const isMultiUserVotingStep =
    !isExistingAdHocRuntime &&
    stepAssignees.length > 1 &&
    (approvalMode === 'MAJORITY' ||
      approvalMode === 'ALL' ||
      effRevMode === 'MAJORITY' ||
      effRevMode === 'ALL' ||
      effRejMode === 'MAJORITY' ||
      effRejMode === 'ALL' ||
      voteCollectionMode === 'WAIT_ALL' ||
      Boolean(currentConfig.removeFromCartableAfterVote) ||
      hasAnyRecordAndWait);

  const voteDecision: 'APPROVE' | 'REVISION' | 'REJECT' = requestedActionKey;
  let resolvedOutcome: 'APPROVE' | 'REVISION' | 'REJECT' = voteDecision;
  let multiUserVoteInserted = false;

  if (isMultiUserVotingStep && !adminOverride) {
    const currentStepRefs = normalizeStepPositionRefs(
      currentPosIds,
      currentStep?.structureId || null,
      currentConfig.positionRefs
    );
    const matchedUserPosId =
      structAssignments.find((sa) =>
        sa.userId === currentUser.id &&
        currentStepRefs.some(
          (ref) => ref.positionId === sa.positionId && (!ref.structureId || sa.structureId === ref.structureId)
        )
      )?.positionId ||
      currentPosIds[0] ||
      null;
    db.prepare(`
      INSERT INTO workflow_step_approvals (id, projectId, stepOrder, userId, positionId, decision, comment, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(projectId, stepOrder, userId) DO UPDATE SET
        decision = excluded.decision,
        comment = excluded.comment,
        createdAt = excluded.createdAt
    `).run(
      `wsa-${randomUUID().substring(0, 8)}`,
      projectId,
      currentStepNum,
      currentUser.id,
      matchedUserPosId,
      voteDecision,
      comment || '',
      now
    );

    const currentVotes = db.prepare(`
      SELECT userId, COALESCE(decision, 'APPROVE') as decision
      FROM workflow_step_approvals
      WHERE projectId = ? AND stepOrder = ?
    `).all(projectId, currentStepNum) as Array<{ userId: string; decision: string }>;

    const assigneeSet = new Set(stepAssignees.map((a) => a.id));
    const matchedVotes = currentVotes.filter((v) => assigneeSet.has(v.userId));
    const approveCount = matchedVotes.filter((v) => v.decision === 'APPROVE').length;
    const revisionCount = matchedVotes.filter((v) => v.decision === 'REVISION').length;
    const rejectCount = matchedVotes.filter((v) => v.decision === 'REJECT').length;
    const totalVoted = matchedVotes.length;
    const totalAssignees = stepAssignees.length;

    const requiredCount = getRequiredApprovalsForMode(approvalMode, totalAssignees);
    const revisionRequiredCount = getThresholdForActionMode(effRevMode, totalAssignees);
    const rejectRequiredCount = getThresholdForActionMode(effRejMode, totalAssignees);

    const resolveCompletedOutcome = (): 'APPROVE' | 'REVISION' | 'REJECT' => {
      const approveMet = approveCount >= requiredCount;
      const revMet = revisionCount >= revisionRequiredCount;
      const rejMet = rejectCount >= rejectRequiredCount;

      const metCandidates: Array<{ key: 'APPROVE' | 'REVISION' | 'REJECT'; count: number }> = [];
      if (approveMet) metCandidates.push({ key: 'APPROVE', count: approveCount });
      if (revMet) metCandidates.push({ key: 'REVISION', count: revisionCount });
      if (rejMet) metCandidates.push({ key: 'REJECT', count: rejectCount });

      if (metCandidates.length === 1) {
        return metCandidates[0].key;
      }

      const pool =
        metCandidates.length > 1
          ? metCandidates
          : ([
              approvalMode !== 'ALL' || approveCount >= totalAssignees
                ? { key: 'APPROVE' as const, count: approveCount }
                : null,
              effRevMode !== 'ALL' || revisionCount >= totalAssignees
                ? { key: 'REVISION' as const, count: revisionCount }
                : null,
              effRejMode !== 'ALL' || rejectCount >= totalAssignees
                ? { key: 'REJECT' as const, count: rejectCount }
                : null,
            ].filter(Boolean) as Array<{ key: 'APPROVE' | 'REVISION' | 'REJECT'; count: number }>);

      const finalPool =
        pool.length > 0
          ? pool
          : [
              { key: 'APPROVE' as const, count: approveCount },
              { key: 'REVISION' as const, count: revisionCount },
              { key: 'REJECT' as const, count: rejectCount },
            ];

      const maxVotes = Math.max(...finalPool.map((p) => p.count));
      const tied = finalPool.filter((p) => p.count === maxVotes);
      if (tied.length === 1) return tied[0].key;

      const tb = currentConfig.tieBreaker || 'REVISION';
      if (tb === 'APPROVE' && tied.some((t) => t.key === 'APPROVE')) return 'APPROVE';
      if (tb === 'REJECT' && tied.some((t) => t.key === 'REJECT')) return 'REJECT';
      if (tied.some((t) => t.key === 'REVISION')) return 'REVISION';
      if (tied.some((t) => t.key === 'REJECT')) return 'REJECT';
      return tied[0].key;
    };

    const approveBehavior = (currentConfig.approveBehavior || 'ROUTE') as 'ROUTE' | 'RECORD_AND_WAIT';
    const revisionBehavior = (currentConfig.revisionBehavior || 'ROUTE') as 'ROUTE' | 'RECORD_AND_WAIT';
    const rejectBehavior = (currentConfig.rejectBehavior || 'ROUTE') as 'ROUTE' | 'RECORD_AND_WAIT';

    let decided: 'APPROVE' | 'REVISION' | 'REJECT' | null = null;

    if (voteCollectionMode === 'WAIT_ALL') {
      if (totalVoted >= totalAssignees) {
        decided = resolveCompletedOutcome();
      }
    } else {
      if (approveBehavior === 'ROUTE' && approveCount >= requiredCount) {
        decided = 'APPROVE';
      } else if (revisionBehavior === 'ROUTE' && revisionCount >= revisionRequiredCount) {
        decided = 'REVISION';
      } else if (rejectBehavior === 'ROUTE' && rejectCount >= rejectRequiredCount) {
        decided = 'REJECT';
      } else if (totalVoted >= totalAssignees) {
        decided = resolveCompletedOutcome();
      }
    }

    // ALWAYS log this individual user's vote & comment in workflow_logs BEFORE checking if gateway resolved
    const stepActionName =
      voteDecision === 'REVISION'
        ? 'STEP_REVISION'
        : voteDecision === 'REJECT'
        ? 'STEP_REJECTED'
        : 'STEP_APPROVED';
    const stepLabel = currentStep?.title || `گام ${currentStepNum}`;
    const customBtnLabel = currentConfig.actionLabels?.[voteDecision];
    const voteVerb =
      customBtnLabel?.trim() ||
      (voteDecision === 'REVISION'
        ? 'درخواست اصلاح'
        : voteDecision === 'REJECT'
        ? 'رای مخالف / رد'
        : 'رای موافق / تایید');
    const stepNote =
      voteDecision === 'REVISION'
        ? `«${voteVerb}» در مرحله «${stepLabel}» ثبت شد (${revisionCount} اصلاح — ${totalVoted} از ${totalAssignees} نفر)${comment ? ` — ${comment}` : ''}`
        : voteDecision === 'REJECT'
        ? `«${voteVerb}» در مرحله «${stepLabel}» ثبت شد (${rejectCount} مخالف — ${totalVoted} از ${totalAssignees} نفر)${comment ? ` — ${comment}` : ''}`
        : `«${voteVerb}» در مرحله «${stepLabel}» ثبت شد (${approveCount} موافق — ${totalVoted} از ${totalAssignees} نفر)${comment ? ` — ${comment}` : ''}`;

    db.prepare(`
      INSERT INTO workflow_logs (id, projectId, stepOrder, fromUserId, toPositionId, action, comment, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      `log-${randomUUID().substring(0, 8)}`,
      projectId,
      currentStepNum,
      currentUser.id,
      currentPosIds[0] || project.currentPositionId || null,
      stepActionName,
      stepNote,
      now
    );
    multiUserVoteInserted = true;

    dispatchWorkflowNotifications({
      workflowId: project.workflowId || 'wf-standard',
      projectId,
      triggerEvent: 'ON_STEP_VOTE',
      stepOrder: currentStepNum,
      branchOutcome: voteDecision,
      stepTitle: currentStep?.title,
      taskTitle: project.currentTaskTitle || currentConfig.taskTitle || currentStep?.title || null,
      actorUser: currentUser,
      comment: comment || '',
    }).catch(console.error);

    if (!decided) {
      db.prepare('UPDATE projects SET updatedAt = ? WHERE id = ?').run(now, projectId);

      return res.json({
        success: true,
        advanced: false,
        decided: false,
        leftCartable: shouldLeaveAfterVote,
        approvedCount: approveCount,
        revisionCount,
        rejectedCount: rejectCount,
        requiredCount,
        revisionRequiredCount,
        rejectRequiredCount,
        totalAssignees,
        currentStepOrder: currentStepNum,
        currentPositionId: project.currentPositionId,
        currentTaskTitle: project.currentTaskTitle || currentConfig.taskTitle || currentStep?.title || null,
        status: project.status,
        majorityResult: project.majorityResult || 'PENDING',
      });
    }

    resolvedOutcome = decided;
  } else {
    dispatchWorkflowNotifications({
      workflowId: project.workflowId || 'wf-standard',
      projectId,
      triggerEvent: 'ON_STEP_VOTE',
      stepOrder: currentStepNum,
      branchOutcome: voteDecision,
      stepTitle: currentStep?.title,
      taskTitle: project.currentTaskTitle || currentConfig.taskTitle || currentStep?.title || null,
      actorUser: currentUser,
      comment: comment || '',
    }).catch(console.error);
  }

  // Execute the decided branch transition (APPROVE / REVISION / REJECT)
  const effectiveAction =
    resolvedOutcome === 'APPROVE'
      ? 'FORWARD'
      : resolvedOutcome === 'REVISION'
      ? 'NEEDS_REVISION'
      : 'REJECTED';

  let nextTaskTitle: string | null = null;
  let nextMajorityResult = 'PENDING';
  let nextRuntimeRoutingJson: string | null = null;
  let dynamicNoteSuffix = '';
  const extraAutoHopLogs: Array<{ fromStepOrder: number; toPositionId: string | null; comment: string }> = [];

  const applyTargetSelection = (
    sel: {
      targetKind: 'STEP' | 'POSITIONS' | 'USERS' | 'CREATOR' | 'END_APPROVED';
      stepOrder?: number;
      positionRefs?: Array<{ positionId: string; structureId?: string | null }>;
      sourcePositionRefs?: Array<{ positionId: string; structureId?: string | null }>;
      userIds?: string[];
      taskTitle?: string;
      customNote?: string;
      priority?: 'NORMAL' | 'URGENT' | 'IMMEDIATE';
      afterAction?: 'NEXT_STEP' | 'RETURN_TO_SENDER_STEP' | 'DYNAMIC_CHAIN' | 'END_APPROVED' | 'CUSTOM_STEP';
      explicitAfterActionChoice?: boolean;
      continuationStepOrder?: number;
    },
    matchedRuleLabel?: string | null
  ): { error?: string } => {
    if (sel.targetKind === 'END_APPROVED') {
      newStatus = 'APPROVED';
      nextMajorityResult = 'APPROVED';
      targetStepOrder = currentStepNum;
      targetPositionId = null;
      nextTaskTitle = null;
      nextRuntimeRoutingJson = null;
      if (matchedRuleLabel) dynamicNoteSuffix = ` (بر اساس قانون «${matchedRuleLabel}»)`;
      return {};
    }
    if (sel.targetKind === 'STEP') {
      const ord = Number(sel.stepOrder || 0);
      if (!ord || ord < 1 || ord > steps.length) {
        return { error: 'گام مقصد انتخاب‌شده در این گردش کار معتبر نیست.' };
      }
      targetStepOrder = ord;
      const tStep = steps.find((s) => Number(s.stepOrder) === ord);
      const tCfg = parseStepConfig(tStep?.configJson);
      targetPositionId =
        tCfg.assigneeMode === 'CREATOR' ? null : (parseStepPositionIds(tStep)[0] || null);
      nextTaskTitle = sel.taskTitle?.trim() || tCfg.taskTitle || tStep?.title || null;
      newStatus = 'IN_REVIEW';
      nextMajorityResult = 'PENDING';
      nextRuntimeRoutingJson = null;
      if (matchedRuleLabel) {
        dynamicNoteSuffix = ` (مسیریابی شرطی «${matchedRuleLabel}» ← گام ${ord})`;
      } else {
        dynamicNoteSuffix = ` (ارجاع مستقیم به گام ${ord}: ${tStep?.title || ''})`;
      }
      return {};
    }

    const cleanRefs = normalizeStepPositionRefs([], null, sel.positionRefs);
    const cleanSourceRefs = normalizeStepPositionRefs([], null, sel.sourcePositionRefs);
    const cleanUserIds = Array.isArray(sel.userIds)
      ? Array.from(new Set(sel.userIds.filter((uid) => typeof uid === 'string' && uid.trim())))
      : [];
    if (sel.targetKind === 'POSITIONS' && cleanRefs.length === 0 && cleanUserIds.length === 0) {
      return { error: 'حداقل یک سمت سازمانی یا عضو سمت مقصد را انتخاب کنید.' };
    }
    if (sel.targetKind === 'USERS' && cleanUserIds.length === 0 && cleanRefs.length === 0) {
      return { error: 'حداقل یک کاربر مقصد را انتخاب کنید.' };
    }

    const rtMode =
      sel.targetKind === 'CREATOR'
        ? 'CREATOR'
        : cleanRefs.length > 0 && cleanUserIds.length > 0
        ? 'HYBRID'
        : cleanUserIds.length > 0
        ? 'USERS'
        : 'POSITIONS';

    const effectivePosRefs = cleanRefs.length > 0 ? cleanRefs : cleanSourceRefs;
    const matchedTargetStep =
      rtMode === 'CREATOR'
        ? null
        : findMatchingWorkflowStepForDynamicTarget(
            steps,
            currentStepNum,
            effectivePosRefs,
            cleanUserIds,
            structAssignments
          );

    let resolvedAfterAction =
      sel.afterAction ||
      currentConfig.dynamicRouting?.defaultAfterAction ||
      'NEXT_STEP';
    const hasExplicitInquiry = Boolean(
      sel.explicitAfterActionChoice
        ? resolvedAfterAction === 'RETURN_TO_SENDER_STEP'
        : currentConfig.dynamicRouting?.explicitInquiryReturn
    );
    if (
      resolvedAfterAction === 'RETURN_TO_SENDER_STEP' &&
      !hasExplicitInquiry &&
      matchedTargetStep &&
      Number(matchedTargetStep.stepOrder) > currentStepNum
    ) {
      resolvedAfterAction = 'NEXT_STEP';
    }

    const shouldEnterMatchedStep = Boolean(
      matchedTargetStep &&
      resolvedAfterAction !== 'RETURN_TO_SENDER_STEP' &&
      resolvedAfterAction !== 'END_APPROVED'
    );
    const matchedStepCfg = shouldEnterMatchedStep ? parseStepConfig(matchedTargetStep?.configJson) : {};

    const rtObj = {
      active: true,
      mode: rtMode,
      isScopedStepEntry: shouldEnterMatchedStep,
      targetStepOrder: shouldEnterMatchedStep ? Number(matchedTargetStep.stepOrder) : null,
      positionRefs:
        rtMode === 'CREATOR'
          ? []
          : shouldEnterMatchedStep
          ? effectivePosRefs
          : cleanRefs,
      sourcePositionRefs: rtMode === 'CREATOR' ? [] : cleanSourceRefs,
      userIds: rtMode === 'CREATOR' ? [] : cleanUserIds,
      taskTitle:
        sel.taskTitle?.trim() ||
        (shouldEnterMatchedStep
          ? matchedStepCfg.taskTitle || matchedTargetStep?.title || 'بررسی در مرحله'
          : rtMode === 'CREATOR'
          ? 'ارسال به ثبت‌کننده اولیه'
          : 'بررسی ارجاع پویا'),
      customNote: sel.customNote?.trim() || null,
      priority: sel.priority || 'NORMAL',
      afterAction: resolvedAfterAction,
      continuationStepOrder: sel.continuationStepOrder || null,
      returnToStepOrder: currentStepNum,
      matchedRuleLabel: matchedRuleLabel || null,
      assignedByUserId: currentUser.id,
      assignedByName: currentUser.name,
      assignedAt: now,
    };

    newStatus = 'IN_REVIEW';
    nextMajorityResult = 'PENDING';
    targetStepOrder = shouldEnterMatchedStep ? Number(matchedTargetStep.stepOrder) : currentStepNum;
    targetPositionId =
      rtMode === 'CREATOR'
        ? null
        : effectivePosRefs[0]?.positionId ||
          (shouldEnterMatchedStep ? parseStepPositionIds(matchedTargetStep)[0] : null) ||
          null;
    nextTaskTitle = rtObj.taskTitle;
    nextRuntimeRoutingJson = JSON.stringify(rtObj);

    const posNames = effectivePosRefs
      .map((r) => (db.prepare('SELECT title FROM positions WHERE id = ?').get(r.positionId) as any)?.title)
      .filter(Boolean);
    const userNames = cleanUserIds
      .map((uid) => allUsers.find((u) => u.id === uid)?.name)
      .filter(Boolean);
    const destDesc =
      rtMode === 'CREATOR'
        ? 'ثبت‌کننده اولیه'
        : [...posNames, ...userNames].join('، ') || 'سمت/کاربر منتخب';
    dynamicNoteSuffix = matchedRuleLabel
      ? ` (بر اساس قانون «${matchedRuleLabel}» ← ${destDesc})`
      : shouldEnterMatchedStep
      ? ` (ارسال به گام ${targetStepOrder}: ${matchedTargetStep?.title || ''} — ${destDesc})`
      : ` (ارجاع پویا به: ${destDesc})`;
    return {};
  };

  if (resolvedOutcome === 'APPROVE') {
    db.prepare('DELETE FROM workflow_step_approvals WHERE projectId = ? AND stepOrder = ?')
      .run(projectId, currentStepNum);

    const shouldHandleAdHocRuntime = Boolean(
      existingRuntimeRouting?.active && !existingRuntimeRouting.isScopedStepEntry
    );
    const shouldChainFromScopedStep = Boolean(
      existingRuntimeRouting?.active &&
      existingRuntimeRouting.isScopedStepEntry &&
      existingRuntimeRouting.afterAction === 'DYNAMIC_CHAIN' &&
      dynamicTarget
    );
    const shouldJumpCustomFromScopedStep = Boolean(
      existingRuntimeRouting?.active &&
      existingRuntimeRouting.isScopedStepEntry &&
      existingRuntimeRouting.afterAction === 'CUSTOM_STEP' &&
      existingRuntimeRouting.continuationStepOrder
    );

    // 1) Check if currently inside an ad-hoc dynamic runtime routing hop (or chained/custom scoped hop)
    if (shouldHandleAdHocRuntime) {
      const canChain = existingRuntimeRouting.afterAction === 'DYNAMIC_CHAIN' || Boolean(adminOverride);
      if (dynamicTarget && canChain) {
        const errRes = applyTargetSelection(dynamicTarget);
        if (errRes.error) return res.status(400).json({ error: errRes.error });
      } else {
        const afterAct = existingRuntimeRouting.afterAction || 'NEXT_STEP';
        if (afterAct === 'RETURN_TO_SENDER_STEP') {
          const senderOrd = Math.min(
            Math.max(1, steps.length),
            Math.max(1, Number(existingRuntimeRouting.returnToStepOrder || currentStepNum))
          );
          targetStepOrder = senderOrd;
          const senderStep = steps.find((s) => Number(s.stepOrder) === senderOrd);
          const senderCfg = parseStepConfig(senderStep?.configJson);
          targetPositionId =
            senderCfg.assigneeMode === 'CREATOR' ? null : (parseStepPositionIds(senderStep)[0] || null);
          nextTaskTitle = senderCfg.taskTitle || senderStep?.title || null;
          newStatus = 'IN_REVIEW';
          nextMajorityResult = 'PENDING';
          nextRuntimeRoutingJson = null;
          dynamicNoteSuffix = ` (بازگشت نتیجه بررسی به گام ${senderOrd}: ${senderStep?.title || ''})`;
        } else if (afterAct === 'END_APPROVED') {
          newStatus = 'APPROVED';
          nextMajorityResult = 'APPROVED';
          targetStepOrder = currentStepNum;
          targetPositionId = null;
          nextTaskTitle = null;
          nextRuntimeRoutingJson = null;
        } else {
          const contOrd =
            afterAct === 'CUSTOM_STEP' && existingRuntimeRouting.continuationStepOrder
              ? Number(existingRuntimeRouting.continuationStepOrder)
              : currentStepNum + 1;
          if (contOrd > steps.length || steps.length === 0) {
            newStatus = 'APPROVED';
            nextMajorityResult = 'APPROVED';
            targetStepOrder = currentStepNum;
            targetPositionId = null;
            nextTaskTitle = null;
            nextRuntimeRoutingJson = null;
          } else {
            targetStepOrder = Math.max(1, contOrd);
            const nextStep = steps.find((s) => Number(s.stepOrder) === targetStepOrder);
            const nextCfg = parseStepConfig(nextStep?.configJson);
            targetPositionId =
              nextCfg.assigneeMode === 'CREATOR' ? null : (parseStepPositionIds(nextStep)[0] || null);
            nextTaskTitle = nextCfg.taskTitle || nextStep?.title || null;
            newStatus = 'IN_REVIEW';
            nextMajorityResult = 'PENDING';
            nextRuntimeRoutingJson = null;
          }
        }
      }
    } else if (shouldChainFromScopedStep) {
      const errRes = applyTargetSelection(dynamicTarget);
      if (errRes.error) return res.status(400).json({ error: errRes.error });
    } else if (shouldJumpCustomFromScopedStep) {
      const contOrd = Math.min(
        Math.max(1, steps.length),
        Math.max(1, Number(existingRuntimeRouting.continuationStepOrder))
      );
      targetStepOrder = contOrd;
      const nextStep = steps.find((s) => Number(s.stepOrder) === contOrd);
      const nextCfg = parseStepConfig(nextStep?.configJson);
      targetPositionId =
        nextCfg.assigneeMode === 'CREATOR' ? null : (parseStepPositionIds(nextStep)[0] || null);
      nextTaskTitle = nextCfg.taskTitle || nextStep?.title || null;
      newStatus = 'IN_REVIEW';
      nextMajorityResult = 'PENDING';
      nextRuntimeRoutingJson = null;
    } else if (
      currentConfig.approveTarget === 'DYNAMIC_PICKER' ||
      (currentConfig.allowDynamicTargetOverride && dynamicTarget) ||
      Boolean(dynamicTarget)
    ) {
      if (!dynamicTarget) {
        return res.status(400).json({
          error: 'لطفاً سمت سازمانی، کاربر یا مرحله مقصد بعدی را برای ارسال به کارتابل انتخاب کنید.',
        });
      }
      if (currentConfig.approveTarget === 'DYNAMIC_PICKER' && !adminOverride) {
        const dynCfg = currentConfig.dynamicRouting || { targetScope: 'BOTH_STEPS_AND_POSITIONS' };
        if (dynamicTarget.targetKind === 'END_APPROVED' && dynCfg.allowEndApproved === false) {
          return res.status(400).json({ error: 'تصویب نهایی مستقیم در تنظیمات این گام مجاز نشده است.' });
        }
        if (dynamicTarget.targetKind === 'CREATOR' && dynCfg.allowCreatorTarget === false) {
          return res.status(400).json({ error: 'ارجاع به ثبت‌کننده در تنظیمات این گام مجاز نشده است.' });
        }
        if (
          dynamicTarget.targetKind === 'USERS' &&
          (dynCfg.allowPickUsers === false || dynCfg.targetScope === 'WORKFLOW_STEPS')
        ) {
          return res.status(400).json({ error: 'انتخاب مستقیم کاربر خاص در تنظیمات این گام مجاز نیست.' });
        }
        if (dynamicTarget.targetKind === 'POSITIONS' && dynCfg.targetScope === 'WORKFLOW_STEPS') {
          return res.status(400).json({ error: 'در این گام فقط انتخاب گام‌های گردش کار مجاز است.' });
        }
        if (
          dynamicTarget.targetKind === 'STEP' &&
          (dynCfg.targetScope === 'ANY_POSITION' || dynCfg.targetScope === 'ALLOWED_POSITIONS')
        ) {
          return res.status(400).json({ error: 'در این گام انتخاب گام گردش کار مجاز نیست؛ لطفاً سمت سازمانی انتخاب کنید.' });
        }
        if (dynCfg.allowMultipleTargets === false) {
          const pickedPosCount = Array.isArray(dynamicTarget.positionRefs) ? dynamicTarget.positionRefs.length : 0;
          const pickedSrcCount = Array.isArray(dynamicTarget.sourcePositionRefs) ? dynamicTarget.sourcePositionRefs.length : 0;
          const pickedUsrCount = Array.isArray(dynamicTarget.userIds) ? dynamicTarget.userIds.length : 0;
          if (pickedPosCount > 1 || pickedUsrCount > 1 || pickedSrcCount > 1) {
            return res.status(400).json({ error: 'در این گام امکان انتخاب بیش از یک نفر به‌صورت هم‌زمان وجود ندارد.' });
          }
          if (pickedPosCount === 1 && pickedUsrCount === 0 && dynCfg.allowPickUsers !== false) {
            const ref0 = normalizeStepPositionRefs([], null, dynamicTarget.positionRefs)[0];
            if (ref0) {
              const membersOfPicked = structAssignments.filter(
                (sa) =>
                  sa.positionId === ref0.positionId &&
                  (!ref0.structureId || sa.structureId === ref0.structureId)
              );
              const uniqueMemberIds = new Set(membersOfPicked.map((m) => m.userId));
              if (uniqueMemberIds.size > 1) {
                return res.status(400).json({
                  error: 'در این گام باید دقیقاً یک نفر را از اعضای این سمت انتخاب کنید.',
                });
              }
            }
          }
        }
        if (
          dynamicTarget.targetKind === 'STEP' &&
          dynCfg.targetScope === 'WORKFLOW_STEPS' &&
          Array.isArray(dynCfg.allowedStepOrders) &&
          dynCfg.allowedStepOrders.length > 0 &&
          !dynCfg.allowedStepOrders.includes(Number(dynamicTarget.stepOrder))
        ) {
          return res.status(400).json({ error: 'گام انتخاب‌شده در فهرست گام‌های مجاز این مرحله نیست.' });
        }
        if (
          dynamicTarget.targetKind === 'POSITIONS' &&
          dynCfg.targetScope === 'ALLOWED_POSITIONS' &&
          Array.isArray(dynCfg.allowedPositionRefs) &&
          dynCfg.allowedPositionRefs.length > 0
        ) {
          const pickedRefs = normalizeStepPositionRefs([], null, dynamicTarget.positionRefs);
          const allAllowedRefs = pickedRefs.every((pr) =>
            dynCfg.allowedPositionRefs!.some(
              (ar: any) =>
                ar.positionId === pr.positionId &&
                (!ar.structureId || ar.structureId === pr.structureId)
            )
          );
          if (!allAllowedRefs) {
            return res.status(400).json({ error: 'سمت انتخاب‌شده خارج از فهرست سمت‌های مجاز این مرحله است.' });
          }
          // When picking specific user(s) from inside an allowed position, verify each user actually holds one of the allowed (positionId, structureId) slots
          const pickedUids: string[] = Array.isArray(dynamicTarget.userIds) ? dynamicTarget.userIds : [];
          if (pickedUids.length > 0) {
            const allUsersInAllowed = pickedUids.every((uid) =>
              structAssignments.some(
                (sa) =>
                  sa.userId === uid &&
                  dynCfg.allowedPositionRefs!.some(
                    (ar: any) =>
                      ar.positionId === sa.positionId &&
                      (!ar.structureId || ar.structureId === sa.structureId)
                  )
              )
            );
            if (!allUsersInAllowed) {
              return res.status(400).json({ error: 'کاربر انتخاب‌شده عضو هیچ‌یک از سمت‌های مجاز این مرحله نیست.' });
            }
          }
        } else if (
          dynamicTarget.targetKind === 'POSITIONS' &&
          Array.isArray(dynamicTarget.userIds) &&
          dynamicTarget.userIds.length > 0 &&
          Array.isArray(dynamicTarget.sourcePositionRefs) &&
          dynamicTarget.sourcePositionRefs.length > 0
        ) {
          const srcRefs = normalizeStepPositionRefs([], null, dynamicTarget.sourcePositionRefs);
          const pickedUids: string[] = dynamicTarget.userIds;
          const allHoldSelectedPos = pickedUids.every((uid) =>
            structAssignments.some(
              (sa) =>
                sa.userId === uid &&
                srcRefs.some(
                  (sr) =>
                    sr.positionId === sa.positionId &&
                    (!sr.structureId || sr.structureId === sa.structureId)
                )
            )
          );
          if (!allHoldSelectedPos) {
            return res.status(400).json({ error: 'کاربر انتخاب‌شده عضو سمت سازمانی تعیین‌شده نیست.' });
          }
        }
      }
      const errRes = applyTargetSelection(dynamicTarget);
      if (errRes.error) return res.status(400).json({ error: errRes.error });
    } else if (currentConfig.approveTarget === 'CONDITIONAL_RULES') {
      const evalRecord = buildConditionEvalRecord(project);
      const matchedRule = findMatchingWorkflowFieldRule(evalRecord, currentConfig.fieldRoutingRules);

      if (matchedRule) {
        if (matchedRule.targetKind === 'DYNAMIC_PICKER') {
          if (!dynamicTarget) {
            return res.status(400).json({
              error: `بر اساس قانون «${matchedRule.label}»، باید سمت یا مرحله مقصد بعدی را انتخاب کنید.`,
            });
          }
          const errRes = applyTargetSelection(dynamicTarget, matchedRule.label);
          if (errRes.error) return res.status(400).json({ error: errRes.error });
        } else {
          const errRes = applyTargetSelection(
            {
              targetKind: matchedRule.targetKind,
              stepOrder: matchedRule.targetStepOrder,
              positionRefs: matchedRule.targetPositionRefs,
              userIds: matchedRule.targetUserIds,
              taskTitle: matchedRule.customTaskTitle,
              afterAction: matchedRule.afterAction,
              continuationStepOrder: matchedRule.continuationStepOrder || undefined,
            },
            matchedRule.label
          );
          if (errRes.error) return res.status(400).json({ error: errRes.error });
        }
      } else {
        // Fallback path when no rule matched
        const fbTarget = currentConfig.conditionalFallbackTarget || 'NEXT_STEP';
        if (fbTarget === 'DYNAMIC_PICKER') {
          if (!dynamicTarget) {
            return res.status(400).json({
              error: 'هیچ‌یک از شرط‌ها برقرار نبود؛ لطفاً مقصد بعدی را به‌صورت دستی انتخاب کنید.',
            });
          }
          const errRes = applyTargetSelection(dynamicTarget, 'مسیر پیش‌فرض');
          if (errRes.error) return res.status(400).json({ error: errRes.error });
        } else if (fbTarget === 'POSITIONS') {
          const errRes = applyTargetSelection(
            {
              targetKind: 'POSITIONS',
              positionRefs: currentConfig.conditionalFallbackPositionRefs || [],
              afterAction: currentConfig.conditionalFallbackAfterAction || 'NEXT_STEP',
            },
            'مسیر پیش‌فرض'
          );
          if (errRes.error) return res.status(400).json({ error: errRes.error });
        } else if (fbTarget === 'END_APPROVED') {
          newStatus = 'APPROVED';
          nextMajorityResult = 'APPROVED';
          targetStepOrder = currentStepNum;
          targetPositionId = null;
          nextTaskTitle = null;
          nextRuntimeRoutingJson = null;
        } else if (fbTarget === 'CUSTOM_STEP' && currentConfig.conditionalFallbackStepOrder) {
          const errRes = applyTargetSelection(
            { targetKind: 'STEP', stepOrder: currentConfig.conditionalFallbackStepOrder },
            'مسیر پیش‌فرض'
          );
          if (errRes.error) return res.status(400).json({ error: errRes.error });
        } else {
          const isCurrentlyLastStep = steps.length === 0 || currentStepNum >= steps.length;
          if (isCurrentlyLastStep) {
            newStatus = 'APPROVED';
            nextMajorityResult = 'APPROVED';
            targetStepOrder = currentStepNum;
            targetPositionId = null;
            nextTaskTitle = null;
            nextRuntimeRoutingJson = null;
          } else {
            const errRes = applyTargetSelection({ targetKind: 'STEP', stepOrder: currentStepNum + 1 });
            if (errRes.error) return res.status(400).json({ error: errRes.error });
          }
        }
      }
    } else {
      const approveTarget = currentConfig.approveTarget;
      if (approveTarget === 'NONE') {
        return res.status(400).json({ error: 'برای مسیر تایید این گام هنوز مقصد خروجی متصل نشده است.' });
      }
      if (approveTarget === 'END_APPROVED') {
        newStatus = 'APPROVED';
        nextMajorityResult = 'APPROVED';
        targetStepOrder = currentStepNum;
        targetPositionId = null;
        nextTaskTitle = null;
        nextRuntimeRoutingJson = null;
      } else if (
        approveTarget === 'CUSTOM_STEP' &&
        currentConfig.onApproveStepOrder &&
        currentConfig.onApproveStepOrder >= 1 &&
        currentConfig.onApproveStepOrder <= steps.length
      ) {
        targetStepOrder = currentConfig.onApproveStepOrder;
        const targetStep = steps.find((s) => s.stepOrder === targetStepOrder);
        const targetCfg = parseStepConfig(targetStep?.configJson);
        targetPositionId =
          targetCfg.assigneeMode === 'CREATOR'
            ? null
            : (nextPositionId || parseStepPositionIds(targetStep)[0] || null);
        nextTaskTitle = targetCfg.taskTitle || targetStep?.title || null;
        newStatus = 'IN_REVIEW';
        nextMajorityResult = 'PENDING';
        nextRuntimeRoutingJson = null;
      } else {
        const isCurrentlyLastStep = steps.length === 0 || currentStepNum >= steps.length;
        if (nextStepOrder) {
          targetStepOrder = nextStepOrder;
        } else if (
          currentConfig.onApproveStepOrder &&
          currentConfig.onApproveStepOrder >= 1 &&
          currentConfig.onApproveStepOrder <= steps.length
        ) {
          targetStepOrder = currentConfig.onApproveStepOrder;
        } else {
          targetStepOrder = Math.min(Math.max(1, steps.length), currentStepNum + 1);
        }

        if (isCurrentlyLastStep && targetStepOrder >= Math.max(1, steps.length)) {
          newStatus = 'APPROVED';
          nextMajorityResult = 'APPROVED';
          targetPositionId = null;
          nextTaskTitle = null;
          nextRuntimeRoutingJson = null;
        } else {
          const targetStep = steps.find((s) => s.stepOrder === targetStepOrder);
          const targetCfg = parseStepConfig(targetStep?.configJson);
          const targetPosIds = parseStepPositionIds(targetStep);
          targetPositionId =
            targetCfg.assigneeMode === 'CREATOR'
              ? null
              : (nextPositionId || targetPosIds[0] || null);
          nextTaskTitle = targetCfg.taskTitle || targetStep?.title || null;
          newStatus = 'IN_REVIEW';
          nextMajorityResult = 'PENDING';
          nextRuntimeRoutingJson = null;
        }
      }
    }

    // If landed on a workflow step (not runtime dynamic override), apply autoRouteOnEnter if configured
    if (newStatus === 'IN_REVIEW' && !nextRuntimeRoutingJson && targetStepOrder >= 1) {
      const autoRes = resolveRuntimeOrStepAutoRouteOnEnter({
        project,
        steps,
        initialStepOrder: targetStepOrder,
        initialPositionId: targetPositionId,
        initialTaskTitle: nextTaskTitle,
        initialStatus: newStatus,
        initialMajorityResult: nextMajorityResult,
        actorUserId: currentUser.id,
        now,
      });
      newStatus = autoRes.status;
      nextMajorityResult = autoRes.majorityResult;
      targetStepOrder = autoRes.stepOrder;
      targetPositionId = autoRes.positionId;
      nextTaskTitle = autoRes.taskTitle;
      nextRuntimeRoutingJson = autoRes.runtimeRoutingJson;
      extraAutoHopLogs.push(...autoRes.autoHopLogs);
    }
  } else if (resolvedOutcome === 'REVISION') {
    nextRuntimeRoutingJson = null;
    if (currentConfig.onRevisionAction === 'NONE') {
      return res.status(400).json({ error: 'برای مسیر درخواست اصلاح این گام هنوز مقصدی متصل نشده است.' });
    }
    const revRule = currentConfig.onRevisionAction || currentConfig.onRejectAction || 'RETURN_PREV';
    const revStepOrder = currentConfig.onRevisionStepOrder ?? currentConfig.onRejectStepOrder;
    if (existingRuntimeRouting?.active && !existingRuntimeRouting.isScopedStepEntry && revRule === 'RETURN_PREV' && existingRuntimeRouting.returnToStepOrder) {
      newStatus = 'NEEDS_REVISION';
      nextMajorityResult = 'NEEDS_REVISION';
      targetStepOrder = Math.min(steps.length, Math.max(1, Number(existingRuntimeRouting.returnToStepOrder)));
      const targetStep = steps.find((s) => s.stepOrder === targetStepOrder);
      const targetCfg = parseStepConfig(targetStep?.configJson);
      targetPositionId =
        targetCfg.assigneeMode === 'CREATOR' ? null : (parseStepPositionIds(targetStep)[0] || null);
      nextTaskTitle = targetCfg.taskTitle || targetStep?.title || null;
      db.prepare('DELETE FROM workflow_step_approvals WHERE projectId = ? AND stepOrder >= ?')
        .run(projectId, targetStepOrder);
    } else if (revRule === 'REJECT_PROJECT') {
      db.prepare('DELETE FROM workflow_step_approvals WHERE projectId = ?').run(projectId);
      newStatus = 'REJECTED';
      nextMajorityResult = 'REJECTED';
      targetPositionId = null;
      nextTaskTitle = null;
    } else if (revRule === 'RETURN_CREATOR') {
      newStatus = 'NEEDS_REVISION';
      nextMajorityResult = 'NEEDS_REVISION';
      targetStepOrder = 0;
      targetPositionId = null;
      nextTaskTitle =
        currentConfig.returnCreatorTaskTitle && currentConfig.returnCreatorTaskTitle.trim()
          ? currentConfig.returnCreatorTaskTitle.trim()
          : 'نیاز به اصلاح';
      db.prepare('DELETE FROM workflow_step_approvals WHERE projectId = ?').run(projectId);
    } else if (revRule === 'RETURN_STEP_1') {
      newStatus = 'NEEDS_REVISION';
      nextMajorityResult = 'NEEDS_REVISION';
      targetStepOrder = 1;
      const targetStep = steps.find((s) => s.stepOrder === 1);
      const targetCfg = parseStepConfig(targetStep?.configJson);
      targetPositionId =
        targetCfg.assigneeMode === 'CREATOR' ? null : (parseStepPositionIds(targetStep)[0] || null);
      nextTaskTitle = targetCfg.taskTitle || targetStep?.title || null;
      db.prepare('DELETE FROM workflow_step_approvals WHERE projectId = ? AND stepOrder >= 1').run(projectId);
    } else if (revRule === 'CUSTOM_STEP' && revStepOrder) {
      newStatus = 'NEEDS_REVISION';
      nextMajorityResult = 'NEEDS_REVISION';
      targetStepOrder = Math.min(steps.length, Math.max(1, revStepOrder));
      const targetStep = steps.find((s) => s.stepOrder === targetStepOrder);
      const targetCfg = parseStepConfig(targetStep?.configJson);
      targetPositionId =
        targetCfg.assigneeMode === 'CREATOR' ? null : (parseStepPositionIds(targetStep)[0] || null);
      nextTaskTitle = targetCfg.taskTitle || targetStep?.title || null;
      db.prepare('DELETE FROM workflow_step_approvals WHERE projectId = ? AND stepOrder >= ?')
        .run(projectId, targetStepOrder);
    } else {
      newStatus = 'NEEDS_REVISION';
      nextMajorityResult = 'NEEDS_REVISION';
      targetStepOrder = Math.max(1, currentStepNum - 1);
      const targetStep = steps.find((s) => s.stepOrder === targetStepOrder);
      const targetCfg = parseStepConfig(targetStep?.configJson);
      targetPositionId =
        targetCfg.assigneeMode === 'CREATOR' ? null : (parseStepPositionIds(targetStep)[0] || null);
      nextTaskTitle = targetCfg.taskTitle || targetStep?.title || null;
      db.prepare('DELETE FROM workflow_step_approvals WHERE projectId = ? AND stepOrder >= ?')
        .run(projectId, targetStepOrder);
    }
  } else {
    // REJECT
    nextRuntimeRoutingJson = null;
    if (currentConfig.onRejectAction === 'NONE') {
      return res.status(400).json({ error: 'برای مسیر رد این گام هنوز مقصدی متصل نشده است.' });
    }
    const rejectRule =
      currentConfig.onRevisionAction !== undefined
        ? currentConfig.onRejectAction || 'REJECT_PROJECT'
        : currentConfig.onRejectAction === 'RETURN_CREATOR' ||
          currentConfig.onRejectAction === 'RETURN_STEP_1' ||
          currentConfig.onRejectAction === 'CUSTOM_STEP'
        ? currentConfig.onRejectAction
        : 'REJECT_PROJECT';
    if (rejectRule === 'RETURN_CREATOR') {
      newStatus = 'NEEDS_REVISION';
      nextMajorityResult = 'NEEDS_REVISION';
      targetStepOrder = 0;
      targetPositionId = null;
      nextTaskTitle =
        currentConfig.returnCreatorTaskTitle && currentConfig.returnCreatorTaskTitle.trim()
          ? currentConfig.returnCreatorTaskTitle.trim()
          : 'نیاز به اصلاح';
      db.prepare('DELETE FROM workflow_step_approvals WHERE projectId = ?').run(projectId);
    } else if (rejectRule === 'RETURN_STEP_1') {
      newStatus = 'NEEDS_REVISION';
      nextMajorityResult = 'NEEDS_REVISION';
      targetStepOrder = 1;
      const targetStep = steps.find((s) => s.stepOrder === 1);
      const targetCfg = parseStepConfig(targetStep?.configJson);
      targetPositionId =
        targetCfg.assigneeMode === 'CREATOR' ? null : (parseStepPositionIds(targetStep)[0] || null);
      nextTaskTitle = targetCfg.taskTitle || targetStep?.title || null;
      db.prepare('DELETE FROM workflow_step_approvals WHERE projectId = ? AND stepOrder >= 1').run(projectId);
    } else if (rejectRule === 'RETURN_PREV') {
      newStatus = 'NEEDS_REVISION';
      nextMajorityResult = 'NEEDS_REVISION';
      targetStepOrder = Math.max(1, currentStepNum - 1);
      const targetStep = steps.find((s) => s.stepOrder === targetStepOrder);
      const targetCfg = parseStepConfig(targetStep?.configJson);
      targetPositionId =
        targetCfg.assigneeMode === 'CREATOR' ? null : (parseStepPositionIds(targetStep)[0] || null);
      nextTaskTitle = targetCfg.taskTitle || targetStep?.title || null;
      db.prepare('DELETE FROM workflow_step_approvals WHERE projectId = ? AND stepOrder >= ?')
        .run(projectId, targetStepOrder);
    } else if (rejectRule === 'CUSTOM_STEP' && currentConfig.onRejectStepOrder) {
      newStatus = 'NEEDS_REVISION';
      nextMajorityResult = 'NEEDS_REVISION';
      targetStepOrder = Math.min(steps.length, Math.max(1, currentConfig.onRejectStepOrder));
      const targetStep = steps.find((s) => s.stepOrder === targetStepOrder);
      const targetCfg = parseStepConfig(targetStep?.configJson);
      targetPositionId =
        targetCfg.assigneeMode === 'CREATOR' ? null : (parseStepPositionIds(targetStep)[0] || null);
      nextTaskTitle = targetCfg.taskTitle || targetStep?.title || null;
      db.prepare('DELETE FROM workflow_step_approvals WHERE projectId = ? AND stepOrder >= ?')
        .run(projectId, targetStepOrder);
    } else {
      db.prepare('DELETE FROM workflow_step_approvals WHERE projectId = ?').run(projectId);
      newStatus = 'REJECTED';
      nextMajorityResult = 'REJECTED';
      targetPositionId = null;
      nextTaskTitle = null;
    }
  }

  const loggedAction =
    effectiveAction === 'FORWARD' && newStatus === 'APPROVED'
      ? 'FINAL_APPROVED'
      : effectiveAction;

  const customStepBtnLabel = currentConfig.actionLabels?.[resolvedOutcome];
  const stepTitleTxt = currentStep?.title || `گام ${currentStepNum}`;
  let logComment = '';
  if (multiUserVoteInserted) {
    if (newStatus === 'APPROVED') {
      logComment = `نتیجه نهایی دروازه تصمیم‌گیری مرحله «${stepTitleTxt}»: تایید اکثریت / تصویب نهایی${dynamicNoteSuffix}`;
    } else if (newStatus === 'REJECTED') {
      logComment = `نتیجه نهایی دروازه تصمیم‌گیری مرحله «${stepTitleTxt}»: رد اکثریت / مختومه شدن طرح`;
    } else if (targetStepOrder === 0) {
      logComment = `نتیجه نهایی دروازه تصمیم‌گیری مرحله «${stepTitleTxt}»: ارسال به کارتابل ثبت‌کننده با عنوان «${nextTaskTitle || 'نیاز به اصلاح'}»`;
    } else {
      logComment = `نتیجه نهایی دروازه تصمیم‌گیری مرحله «${stepTitleTxt}»: ارجاع به گام ${targetStepOrder}${dynamicNoteSuffix}`;
    }
  } else if (effectiveAction === 'NEEDS_REVISION' && targetStepOrder === 0) {
    const revBanner = `ارسال به کارتابل ثبت‌کننده با عنوان «${nextTaskTitle || 'نیاز به اصلاح'}»`;
    logComment = comment ? `${comment} (${revBanner})` : revBanner;
  } else {
    const baseMsg = comment || (customStepBtnLabel ? `اقدام «${customStepBtnLabel}» ثبت شد` : 'تایید و ارجاع');
    logComment = dynamicNoteSuffix ? `${baseMsg}${dynamicNoteSuffix}` : (comment || (customStepBtnLabel ? `اقدام «${customStepBtnLabel}» ثبت شد` : ''));
  }

  const finalLogTime = multiUserVoteInserted
    ? new Date(Date.now() + 2).toISOString()
    : now;

  db.prepare(`
    INSERT INTO workflow_logs (id, projectId, stepOrder, fromUserId, toPositionId, action, comment, createdAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    logId,
    projectId,
    project.currentStepOrder || 1,
    currentUser.id,
    targetPositionId,
    loggedAction,
    logComment,
    finalLogTime
  );

  for (let i = 0; i < extraAutoHopLogs.length; i++) {
    const hLog = extraAutoHopLogs[i];
    db.prepare(`
      INSERT INTO workflow_logs (id, projectId, stepOrder, fromUserId, toPositionId, action, comment, createdAt)
      VALUES (?, ?, ?, ?, ?, 'FORWARD', ?, ?)
    `).run(
      `log-${randomUUID().substring(0, 8)}`,
      projectId,
      hLog.fromStepOrder,
      currentUser.id,
      hLog.toPositionId,
      hLog.comment,
      new Date(Date.now() + 3 + i).toISOString()
    );
  }

  db.prepare(`
    UPDATE projects
    SET currentStepOrder = ?, currentPositionId = ?, currentTaskTitle = ?,
        status = ?, majorityResult = ?, runtimeRoutingJson = ?, updatedAt = ?
    WHERE id = ?
  `).run(targetStepOrder, targetPositionId, nextTaskTitle, newStatus, nextMajorityResult, nextRuntimeRoutingJson, finalLogTime, projectId);

  // Send group notification to chat
  const actionText =
    loggedAction === 'FINAL_APPROVED'
      ? 'تصویب نهایی و اتمام گردش کار'
      : effectiveAction === 'FORWARD'
      ? customStepBtnLabel || 'تایید و ارجاع در گردش کار'
      : effectiveAction === 'NEEDS_REVISION' && targetStepOrder === 0
      ? `${nextTaskTitle || 'نیاز به اصلاح'} و ارسال به کارتابل ثبت‌کننده`
      : effectiveAction === 'NEEDS_REVISION'
      ? 'درخواست اصلاح و ارجاع برای بازبینی'
      : effectiveAction === 'REJECTED'
      ? 'رد طرح در گردش کار'
      : 'تایید نهایی';
  db.prepare(`
    INSERT INTO messages (id, senderId, receiverId, isGroup, content, projectId, createdAt)
    VALUES (?, ?, NULL, 1, ?, ?, ?)
  `).run(
    `msg-${randomUUID().substring(0, 8)}`,
    currentUser.id,
    `گردش کار پروژه «${project.title}»: ${currentUser.name} (${currentUser.positionTitle || 'عضو شورا'}) اقدام «${actionText}» را ثبت کرد.${comment ? ` توضیح: ${comment}` : ''}`,
    projectId,
    finalLogTime
  );

  const wfIdForNotif = project.workflowId || 'wf-standard';
  dispatchWorkflowNotifications({
    workflowId: wfIdForNotif,
    projectId,
    triggerEvent: 'ON_GATEWAY_OUTCOME',
    stepOrder: currentStepNum,
    branchOutcome: resolvedOutcome,
    stepTitle: currentStep?.title,
    taskTitle: currentConfig.taskTitle || currentStep?.title || null,
    actorUser: currentUser,
    comment: comment || logComment || '',
  }).catch(console.error);

  if (newStatus === 'APPROVED' || newStatus === 'REJECTED' || targetStepOrder === 0) {
    dispatchWorkflowNotifications({
      workflowId: wfIdForNotif,
      projectId,
      triggerEvent: 'ON_WORKFLOW_END',
      stepOrder: targetStepOrder,
      endOutcome: newStatus === 'APPROVED' ? 'APPROVED' : newStatus === 'REJECTED' ? 'REJECTED' : 'NEEDS_REVISION',
      branchOutcome: resolvedOutcome,
      stepTitle: currentStep?.title,
      taskTitle: nextTaskTitle,
      actorUser: currentUser,
      comment: comment || logComment || '',
    }).catch(console.error);
  } else if (targetStepOrder >= 1) {
    const enteredStepRow = steps.find((s) => Number(s.stepOrder) === Number(targetStepOrder));
    dispatchWorkflowNotifications({
      workflowId: wfIdForNotif,
      projectId,
      triggerEvent: 'ON_STEP_ENTER',
      stepOrder: targetStepOrder,
      stepTitle: enteredStepRow?.title,
      taskTitle: nextTaskTitle,
      actorUser: currentUser,
      comment: comment || logComment || '',
    }).catch(console.error);
  }

  if (newStatus === 'APPROVED') {
    const autoStarted = triggerPostApprovalWorkflows(
      projectId,
      currentUser.id,
      new Date(Date.now() + 5).toISOString()
    );
    if (autoStarted) {
      const updated = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId) as any;
      return res.json({
        success: true,
        advanced: true,
        autoStartedNextWorkflow: true,
        workflowId: updated.workflowId,
        currentStepOrder: updated.currentStepOrder,
        currentPositionId: updated.currentPositionId,
        currentTaskTitle: updated.currentTaskTitle,
        status: updated.status,
        majorityResult: updated.majorityResult,
      });
    }
  }

  res.json({
    success: true,
    advanced: true,
    currentStepOrder: targetStepOrder,
    currentPositionId: targetPositionId,
    currentTaskTitle: nextTaskTitle,
    status: newStatus,
    majorityResult: nextMajorityResult,
  });
});

apiRouter.get('/projects/:id/workflow-logs', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser) {
    return res.status(401).json({ error: 'کاربر احراز هویت نشده است.' });
  }
  const { id } = req.params;
  const project = db.prepare('SELECT workflowId FROM projects WHERE id = ?').get(id) as any;
  const stepConfigMap = new Map<number, any>();
  if (project?.workflowId) {
    const wfSteps = db.prepare('SELECT stepOrder, configJson FROM workflow_steps WHERE workflowId = ?').all(project.workflowId) as any[];
    wfSteps.forEach((s) => stepConfigMap.set(Number(s.stepOrder), parseStepConfig(s.configJson)));
  }

  const rawLogs = db.prepare(`
    SELECT l.*, u.name as fromUserName, u.username as fromUsername, pos.title as toPositionTitle, uPos.title as fromUserPosition
    FROM workflow_logs l
    JOIN users u ON l.fromUserId = u.id
    LEFT JOIN positions uPos ON u.positionId = uPos.id
    LEFT JOIN positions pos ON l.toPositionId = pos.id
    WHERE l.projectId = ?
    ORDER BY l.createdAt ASC
  `).all(id) as any[];

  res.json({
    logs: sanitizeWorkflowLogsForViewer(rawLogs, currentUser, (log) =>
      stepConfigMap.get(Number(log.stepOrder))
    ),
  });
});

// --------------------------------------------------------------------------
// 4.5. PROJECT STRUCTURES & TYPES (تعریف انواع و ساختارهای پویا و غیر استاتیک پروژه)
// --------------------------------------------------------------------------

apiRouter.get('/project-structures', (_req: Request, res: Response) => {
  const structures = db.prepare(`
    SELECT ps.*, w.title as defaultWorkflowTitle,
           (SELECT COUNT(*) FROM projects p WHERE p.productionType = ps.title) as projectCount,
           (SELECT COUNT(*) FROM structure_positions sp WHERE sp.structureId = ps.id) as positionCount,
           (SELECT COUNT(DISTINCT spu.userId) FROM structure_positions sp JOIN structure_position_users spu ON sp.id = spu.structurePositionId WHERE sp.structureId = ps.id) as userCount
    FROM project_structures ps
    LEFT JOIN workflows w ON ps.defaultWorkflowId = w.id
    ORDER BY ps.orderIndex ASC, ps.title ASC
  `).all();
  res.json({ structures });
});

apiRouter.post('/project-structures', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'structures.create')) {
    return res.status(403).json({ error: 'شما مجاز به تعریف ساختار سازمانی جدید نیستید.' });
  }

  const { title, code, description, category, defaultWorkflowId, orderIndex, isActive } = req.body;
  if (!title || !title.trim()) {
    return res.status(400).json({ error: 'عنوان ساختار سازمانی الزامی است.' });
  }

  const id = `pstr-${randomUUID().substring(0, 8)}`;
  const now = new Date().toISOString();

  try {
    db.prepare(`
      INSERT INTO project_structures (id, title, code, description, category, defaultWorkflowId, orderIndex, isActive, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      title.trim(),
      code ? code.trim() : null,
      description || '',
      category || 'امور اداری و سازمانی',
      defaultWorkflowId || null,
      orderIndex || 0,
      isActive !== undefined ? (isActive ? 1 : 0) : 1,
      now
    );

    const created = db.prepare(`
      SELECT ps.*, w.title as defaultWorkflowTitle, 0 as projectCount, 0 as positionCount, 0 as userCount
      FROM project_structures ps
      LEFT JOIN workflows w ON ps.defaultWorkflowId = w.id
      WHERE ps.id = ?
    `).get(id);

    res.json({ success: true, structure: created });
  } catch (err: any) {
    if (err.message && err.message.includes('UNIQUE')) {
      return res.status(400).json({ error: 'این ساختار سازمانی قبلاً ثبت شده است.' });
    }
    res.status(500).json({ error: 'خطا در ثبت ساختار سازمانی جدید.' });
  }
});

apiRouter.put('/project-structures/:id', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'structures.edit')) {
    return res.status(403).json({ error: 'شما مجاز به ویرایش این ساختار سازمانی نیستید.' });
  }

  const { id } = req.params;
  const { title, code, description, category, defaultWorkflowId, orderIndex, isActive } = req.body;
  if (!title || !title.trim()) {
    return res.status(400).json({ error: 'عنوان ساختار الزامی است.' });
  }

  const current = db.prepare('SELECT title FROM project_structures WHERE id = ?').get(id) as any;
  if (!current) {
    return res.status(404).json({ error: 'ساختار مورد نظر یافت نشد.' });
  }

  try {
    const tx = db.transaction(() => {
      db.prepare(`
        UPDATE project_structures
        SET title = ?, code = ?, description = ?, category = ?, defaultWorkflowId = ?, orderIndex = ?, isActive = ?
        WHERE id = ?
      `).run(
        title.trim(),
        code ? code.trim() : null,
        description || '',
        category || 'تولید تلویزیونی',
        defaultWorkflowId || null,
        orderIndex !== undefined ? orderIndex : 0,
        isActive !== undefined ? (isActive ? 1 : 0) : 1,
        id
      );

      // If title changed, sync projects with previous title
      if (current.title !== title.trim()) {
        db.prepare('UPDATE projects SET productionType = ? WHERE productionType = ?').run(title.trim(), current.title);
      }
    });
    tx();

    const updated = db.prepare(`
      SELECT ps.*, w.title as defaultWorkflowTitle,
             (SELECT COUNT(*) FROM projects p WHERE p.productionType = ps.title) as projectCount,
             (SELECT COUNT(*) FROM structure_positions sp WHERE sp.structureId = ps.id) as positionCount,
             (SELECT COUNT(DISTINCT spu.userId) FROM structure_positions sp JOIN structure_position_users spu ON sp.id = spu.structurePositionId WHERE sp.structureId = ps.id) as userCount
      FROM project_structures ps
      LEFT JOIN workflows w ON ps.defaultWorkflowId = w.id
      WHERE ps.id = ?
    `).get(id);

    res.json({ success: true, structure: updated });
  } catch (err: any) {
    if (err.message && err.message.includes('UNIQUE')) {
      return res.status(400).json({ error: 'این عنوان ساختار تکراری است.' });
    }
    res.status(500).json({ error: 'خطا در ویرایش ساختار سازمانی.' });
  }
});

apiRouter.delete('/project-structures/:id', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'structures.delete')) {
    return res.status(403).json({ error: 'شما مجاز به حذف این ساختار سازمانی نیستید.' });
  }

  const { id } = req.params;
  const current = db.prepare('SELECT title FROM project_structures WHERE id = ?').get(id) as any;
  if (!current) {
    return res.status(404).json({ error: 'ساختار یافت نشد.' });
  }

  const count = (db.prepare('SELECT COUNT(*) as c FROM projects WHERE productionType = ?').get(current.title) as any)?.c || 0;
  if (count > 0) {
    return res.status(400).json({ error: `این ساختار در ${count} پروژه ثبت شده استفاده شده است و امکان حذف مستقیم ندارد. می‌توانید آن را غیرفعال کنید.` });
  }

  db.prepare('DELETE FROM project_structures WHERE id = ?').run(id);
  res.json({ success: true });
});

apiRouter.post('/project-structures/:id/duplicate', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'structures.create')) {
    return res.status(403).json({ error: 'شما مجاز به کپی یا تعریف ساختار سازمانی جدید نیستید.' });
  }

  const { id } = req.params;
  const source = db.prepare('SELECT * FROM project_structures WHERE id = ?').get(id) as any;
  if (!source) {
    return res.status(404).json({ error: 'ساختار مبدأ یافت نشد.' });
  }

  const cleanTitle = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
  if (!cleanTitle) {
    return res.status(400).json({ error: 'وارد کردن نام جدید برای کپی ساختار الزامی است.' });
  }

  if (cleanTitle.toLowerCase() === String(source.title || '').trim().toLowerCase()) {
    return res.status(400).json({
      error: 'نام ساختار جدید نمی‌تواند با نام ساختار مبدأ یکسان باشد. لطفاً نام دیگری وارد کنید.',
    });
  }

  const conflict = db
    .prepare('SELECT id FROM project_structures WHERE LOWER(TRIM(title)) = ?')
    .get(cleanTitle.toLowerCase());
  if (conflict) {
    return res.status(400).json({ error: 'ساختاری با این نام از قبل در سامانه ثبت شده است.' });
  }

  const cleanCode =
    typeof req.body?.code === 'string'
      ? req.body.code.trim() || null
      : source.code || null;
  const cleanDescription =
    typeof req.body?.description === 'string'
      ? req.body.description.trim()
      : source.description || '';
  const includeMembers = req.body?.includeMembers !== false;
  const includePermissions = req.body?.includePermissions !== false;

  const newStructureId = `pstr-${randomUUID().substring(0, 8)}`;
  const now = new Date().toISOString();

  const sourceNodes = db
    .prepare('SELECT * FROM structure_positions WHERE structureId = ? ORDER BY orderIndex ASC, createdAt ASC')
    .all(id) as any[];

  const spIdMap = new Map<string, string>();
  sourceNodes.forEach((n) => {
    spIdMap.set(n.id, `sp-${randomUUID().substring(0, 8)}`);
  });

  try {
    const tx = db.transaction(() => {
      db.prepare(`
        INSERT INTO project_structures (id, title, code, description, category, defaultWorkflowId, orderIndex, isActive, createdAt)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        newStructureId,
        cleanTitle,
        cleanCode,
        cleanDescription,
        source.category || 'امور اداری و سازمانی',
        source.defaultWorkflowId || null,
        source.orderIndex || 0,
        source.isActive !== undefined ? source.isActive : 1,
        now
      );

      const insertSp = db.prepare(`
        INSERT INTO structure_positions (id, structureId, positionId, parentId, orderIndex, createdAt)
        VALUES (?, ?, ?, ?, ?, ?)
      `);

      // Disable FK temporarily within transaction for parentId self-reference order independence
      // Or insert roots first cleanly in topological order:
      const remaining = [...sourceNodes];
      const insertedOldIds = new Set<string>();
      while (remaining.length > 0) {
        const nextIdx = remaining.findIndex(
          (n) => !n.parentId || insertedOldIds.has(n.parentId) || !spIdMap.has(n.parentId)
        );
        const idxToUse = nextIdx >= 0 ? nextIdx : 0;
        const node = remaining.splice(idxToUse, 1)[0];
        const newSpId = spIdMap.get(node.id)!;
        const newParentId = node.parentId && spIdMap.has(node.parentId) ? spIdMap.get(node.parentId)! : null;
        insertSp.run(
          newSpId,
          newStructureId,
          node.positionId,
          insertedOldIds.has(node.parentId) ? newParentId : null,
          node.orderIndex || 0,
          now
        );
        insertedOldIds.add(node.id);
      }

      if (includeMembers && sourceNodes.length > 0) {
        const insertSpUser = db.prepare(
          'INSERT OR IGNORE INTO structure_position_users (structurePositionId, userId) VALUES (?, ?)'
        );
        const spUsers = db
          .prepare(`
            SELECT spu.structurePositionId, spu.userId
            FROM structure_position_users spu
            JOIN structure_positions sp ON sp.id = spu.structurePositionId
            WHERE sp.structureId = ?
          `)
          .all(id) as Array<{ structurePositionId: string; userId: string }>;
        for (const row of spUsers) {
          const mappedSpId = spIdMap.get(row.structurePositionId);
          if (mappedSpId) {
            insertSpUser.run(mappedSpId, row.userId);
          }
        }
      }

      if (includePermissions && sourceNodes.length > 0) {
        const insertSpPerm = db.prepare(
          'INSERT OR IGNORE INTO structure_position_permissions (structurePositionId, permissionCode) VALUES (?, ?)'
        );
        const spPerms = db
          .prepare(`
            SELECT spp.structurePositionId, spp.permissionCode
            FROM structure_position_permissions spp
            JOIN structure_positions sp ON sp.id = spp.structurePositionId
            WHERE sp.structureId = ?
          `)
          .all(id) as Array<{ structurePositionId: string; permissionCode: string }>;
        for (const row of spPerms) {
          const mappedSpId = spIdMap.get(row.structurePositionId);
          if (mappedSpId) {
            insertSpPerm.run(mappedSpId, row.permissionCode);
          }
        }
      }
    });

    tx();

    const created = db
      .prepare(`
        SELECT ps.*, w.title as defaultWorkflowTitle,
               0 as projectCount,
               (SELECT COUNT(*) FROM structure_positions sp WHERE sp.structureId = ps.id) as positionCount,
               (SELECT COUNT(DISTINCT spu.userId) FROM structure_positions sp JOIN structure_position_users spu ON sp.id = spu.structurePositionId WHERE sp.structureId = ps.id) as userCount
        FROM project_structures ps
        LEFT JOIN workflows w ON ps.defaultWorkflowId = w.id
        WHERE ps.id = ?
      `)
      .get(newStructureId);

    res.json({ success: true, structure: created });
  } catch (err: any) {
    if (err?.message && err.message.includes('UNIQUE')) {
      return res.status(400).json({ error: 'این عنوان ساختار قبلاً ثبت شده است.' });
    }
    res.status(500).json({ error: 'خطا در کپی ساختار سازمانی.' });
  }
});

// --------------------------------------------------------------------------
// 4.6. STRUCTURE POSITIONS & TREE (درخت سمت‌ها و انتصاب پرسنل و دسترسی‌ها در ساختار)
// --------------------------------------------------------------------------

// Get hierarchical positions tree for a specific structure
apiRouter.get('/project-structures/:id/positions', (req: Request, res: Response) => {
  const { id: structureId } = req.params;
  const structure = db.prepare('SELECT * FROM project_structures WHERE id = ?').get(structureId) as any;
  if (!structure) {
    return res.status(404).json({ error: 'ساختار مورد نظر یافت نشد.' });
  }

  // Get all structure positions with underlying position details
  const rawNodes = db.prepare(`
    SELECT sp.id, sp.structureId, sp.positionId, sp.parentId, sp.orderIndex, sp.createdAt,
           p.title, p.description, p.color,
           parentP.title as parentTitle
    FROM structure_positions sp
    JOIN positions p ON sp.positionId = p.id
    LEFT JOIN structure_positions parentSp ON sp.parentId = parentSp.id
    LEFT JOIN positions parentP ON parentSp.positionId = parentP.id
    WHERE sp.structureId = ?
    ORDER BY sp.orderIndex ASC, sp.createdAt ASC
  `).all(structureId) as any[];

  // Get all assigned users per structure_position
  const assignedUsersRaw = db.prepare(`
    SELECT spu.structurePositionId, u.id, u.username, u.name, u.role, u.positionId, u.avatar, u.phone
    FROM structure_position_users spu
    JOIN users u ON spu.userId = u.id
    WHERE spu.structurePositionId IN (SELECT id FROM structure_positions WHERE structureId = ?)
  `).all(structureId) as any[];

  // Get structure-position scoped permissions (isolated per structure node!)
  const spPermsRaw = db.prepare(`
    SELECT spp.structurePositionId, spp.permissionCode
    FROM structure_position_permissions spp
    WHERE spp.structurePositionId IN (SELECT id FROM structure_positions WHERE structureId = ?)
  `).all(structureId) as Array<{ structurePositionId: string; permissionCode: string }>;

  // Enrich nodes
  const nodes = rawNodes.map((n) => {
    const nodeUsers = assignedUsersRaw
      .filter((u) => u.structurePositionId === n.id)
      .map((u) => ({
        ...u,
        permissions: getUserPermissionsList(u),
      }));

    const permissions = spPermsRaw
      .filter((p) => p.structurePositionId === n.id)
      .map((p) => p.permissionCode);

    return {
      ...n,
      users: nodeUsers,
      permissions,
    };
  });

  // Build recursive tree
  const buildTree = (parentId: string | null = null, depth = 1): any[] => {
    return nodes
      .filter((n) => (parentId === null ? !n.parentId : n.parentId === parentId))
      .map((n) => ({
        ...n,
        level: depth,
        children: buildTree(n.id, depth + 1),
      }));
  };

  const tree = buildTree(null, 1);

  res.json({
    structure,
    positions: nodes,
    tree,
  });
});

// Add a position to a structure's tree (reusing existing position or creating new)
apiRouter.post('/project-structures/:id/positions', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, ['structures.create', 'structures.edit', 'org.positions.create'])) {
    return res.status(403).json({ error: 'شما مجاز به تعریف و چینش سمت در ساختار نیستید.' });
  }

  const { id: structureId } = req.params;
  const { positionId, title, description, color, parentId, userIds } = req.body;

  let resolvedPositionId = positionId;

  // If no positionId, always create a dedicated position record for this structure so identically named positions across different structures never collide or share users
  if (!resolvedPositionId) {
    if (!title || !title.trim()) {
      return res.status(400).json({ error: 'عنوان سمت الزامی است.' });
    }

    resolvedPositionId = `pos-${randomUUID().substring(0, 8)}`;
    db.prepare(`
      INSERT INTO positions (id, title, description, color, parentId, level, orderIndex, createdAt)
      VALUES (?, ?, ?, ?, NULL, 1, 0, ?)
    `).run(resolvedPositionId, title.trim(), description || '', color || 'indigo', new Date().toISOString());
  }

  // Prevent duplicate same position in same structure directly
  const duplicate = db.prepare('SELECT id FROM structure_positions WHERE structureId = ? AND positionId = ?').get(structureId, resolvedPositionId) as any;
  if (duplicate) {
    return res.status(400).json({ error: 'این سمت در حال حاضر در درخت این ساختار تعریف شده است.' });
  }

  const spId = `sp-${randomUUID().substring(0, 8)}`;
  const now = new Date().toISOString();

  const maxOrder = (db.prepare('SELECT MAX(orderIndex) as mo FROM structure_positions WHERE structureId = ?').get(structureId) as any)?.mo || 0;

  const tx = db.transaction(() => {
    db.prepare(`
      INSERT INTO structure_positions (id, structureId, positionId, parentId, orderIndex, createdAt)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(spId, structureId, resolvedPositionId, parentId || null, maxOrder + 1, now);

    // If initial users assigned
    if (Array.isArray(userIds) && userIds.length > 0) {
      const insertSPU = db.prepare('INSERT OR IGNORE INTO structure_position_users (structurePositionId, userId) VALUES (?, ?)');
      for (const uId of userIds) {
        insertSPU.run(spId, uId);
      }
    }
  });

  tx();

  res.json({ success: true, structurePositionId: spId });
});

// Helper to detect ancestor cycle in parent-child node lists
function hasParentCycle(items: Array<{ id: string; parentId?: string | null }>, nodeId: string, candidateParentId: string | null): boolean {
  if (!candidateParentId) return false;
  if (candidateParentId === nodeId) return true;
  const parentMap = new Map<string, string | null>();
  items.forEach((it) => parentMap.set(it.id, it.parentId || null));
  let cur: string | null = candidateParentId;
  const visited = new Set<string>([nodeId]);
  while (cur) {
    if (visited.has(cur)) return true;
    visited.add(cur);
    cur = parentMap.get(cur) || null;
  }
  return false;
}

// Batch reorder / re-parent structure positions (drag & drop)
apiRouter.put('/project-structures/:id/positions-reorder', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, ['structures.edit', 'org.positions.edit'])) {
    return res.status(403).json({ error: 'شما مجاز به تغییر چینش ساختار نیستید.' });
  }

  const { id: structureId } = req.params;
  const { items } = req.body as { items: Array<{ id: string; parentId: string | null; orderIndex: number }> };
  if (!Array.isArray(items)) {
    return res.status(400).json({ error: 'لیست چینش سمت‌ها معتبر نیست.' });
  }

  const existing = db.prepare('SELECT id, parentId FROM structure_positions WHERE structureId = ?').all(structureId) as Array<{ id: string; parentId: string | null }>;
  const existingIds = new Set(existing.map((e) => e.id));

  // Merge proposed updates to validate cycle safety across full tree
  const merged = existing.map((e) => {
    const upd = items.find((i) => i.id === e.id);
    return { id: e.id, parentId: upd ? (upd.parentId || null) : e.parentId };
  });

  for (const item of items) {
    if (!existingIds.has(item.id)) continue;
    if (item.parentId && !existingIds.has(item.parentId)) {
      return res.status(400).json({ error: 'سمت والد انتخاب شده در این ساختار وجود ندارد.' });
    }
    if (hasParentCycle(merged, item.id, item.parentId || null)) {
      return res.status(400).json({ error: 'انتقال نامعتبر: یک سمت نمی‌تواند زیرمجموعه زیرشاخه‌های خودش قرار گیرد.' });
    }
  }

  const updateStmt = db.prepare('UPDATE structure_positions SET parentId = ?, orderIndex = ? WHERE id = ? AND structureId = ?');
  const tx = db.transaction(() => {
    for (const item of items) {
      updateStmt.run(item.parentId || null, item.orderIndex ?? 0, item.id, structureId);
    }
  });
  tx();

  res.json({ success: true });
});

// Update a position node in a structure (change parent, update position details)
apiRouter.put('/project-structures/:id/positions/:spId', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, ['structures.edit', 'org.positions.edit'])) {
    return res.status(403).json({ error: 'شما مجاز به ویرایش سمت در ساختار نیستید.' });
  }

  const { id: structureId, spId } = req.params;
  const { parentId, orderIndex, title, description, color } = req.body;

  const currentSP = db.prepare('SELECT * FROM structure_positions WHERE id = ? AND structureId = ?').get(spId, structureId) as any;
  if (!currentSP) {
    return res.status(404).json({ error: 'گره سمت در این ساختار یافت نشد.' });
  }

  if (parentId !== undefined && parentId !== null) {
    const allNodes = db.prepare('SELECT id, parentId FROM structure_positions WHERE structureId = ?').all(structureId) as Array<{ id: string; parentId: string | null }>;
    if (hasParentCycle(allNodes, spId, parentId)) {
      return res.status(400).json({ error: 'یک سمت نمی‌تواند والد خودش یا زیرمجموعه زیرشاخه‌هایش باشد.' });
    }
  }

  const tx = db.transaction(() => {
    // Update node links
    db.prepare(`
      UPDATE structure_positions
      SET parentId = ?, orderIndex = ?
      WHERE id = ?
    `).run(
      parentId !== undefined ? (parentId || null) : currentSP.parentId,
      orderIndex !== undefined ? orderIndex : currentSP.orderIndex,
      spId
    );

    // If title or details updated, avoid mutating another structure if this positionId is shared
    if (title && title.trim()) {
      const shareCount =
        (
          db
            .prepare('SELECT COUNT(*) as cnt FROM structure_positions WHERE positionId = ?')
            .get(currentSP.positionId) as any
        )?.cnt || 0;
      if (shareCount > 1) {
        const forkedPosId = `pos-${randomUUID().substring(0, 8)}`;
        db.prepare(`
          INSERT INTO positions (id, title, description, color, parentId, level, orderIndex, createdAt)
          VALUES (?, ?, ?, ?, NULL, 1, 0, ?)
        `).run(forkedPosId, title.trim(), description || '', color || 'indigo', new Date().toISOString());
        db.prepare('UPDATE structure_positions SET positionId = ? WHERE id = ?').run(forkedPosId, spId);
      } else {
        db.prepare(`
          UPDATE positions
          SET title = ?, description = ?, color = ?
          WHERE id = ?
        `).run(title.trim(), description || '', color || 'indigo', currentSP.positionId);
      }
    }
  });

  tx();

  res.json({ success: true });
});

// Delete position from structure's tree
apiRouter.delete('/project-structures/:id/positions/:spId', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, ['structures.delete', 'org.positions.delete'])) {
    return res.status(403).json({ error: 'شما مجاز به حذف سمت از این ساختار نیستید.' });
  }

  const { id: structureId, spId } = req.params;
  const currentSP = db.prepare('SELECT * FROM structure_positions WHERE id = ? AND structureId = ?').get(spId, structureId) as any;
  if (!currentSP) {
    return res.status(404).json({ error: 'گره سمت در این ساختار یافت نشد.' });
  }

  const tx = db.transaction(() => {
    // Re-parent children to current parent to preserve tree integrity
    db.prepare('UPDATE structure_positions SET parentId = ? WHERE parentId = ?').run(currentSP.parentId, spId);
    // Delete scoped permissions and user assignments
    db.prepare('DELETE FROM structure_position_permissions WHERE structurePositionId = ?').run(spId);
    db.prepare('DELETE FROM structure_position_users WHERE structurePositionId = ?').run(spId);
    // Delete node
    db.prepare('DELETE FROM structure_positions WHERE id = ?').run(spId);
  });

  tx();

  res.json({ success: true });
});

// Assign user to a structure position
apiRouter.post('/project-structures/:id/positions/:spId/users', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, ['structures.edit', 'org.positions.assign'])) {
    return res.status(403).json({ error: 'شما مجاز به انتصاب کاربر به این سمت نیستید.' });
  }

  const { id: structureId, spId } = req.params;
  const { userId } = req.body;

  if (!userId) {
    return res.status(400).json({ error: 'شناسه کاربر الزامی است.' });
  }

  const sp = db.prepare('SELECT id FROM structure_positions WHERE id = ? AND structureId = ?').get(spId, structureId);
  if (!sp) {
    return res.status(404).json({ error: 'سمت در این ساختار یافت نشد.' });
  }

  const user = db.prepare('SELECT id, name FROM users WHERE id = ?').get(userId);
  if (!user) {
    return res.status(404).json({ error: 'کاربر یافت نشد.' });
  }

  db.prepare(`
    INSERT OR IGNORE INTO structure_position_users (structurePositionId, userId)
    VALUES (?, ?)
  `).run(spId, userId);

  res.json({ success: true });
});

// Remove user from a structure position
apiRouter.delete('/project-structures/:id/positions/:spId/users/:userId', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, ['structures.edit', 'org.positions.assign'])) {
    return res.status(403).json({ error: 'شما مجاز به لغو انتصاب کاربر از این سمت نیستید.' });
  }

  const { spId, userId } = req.params;

  db.prepare('DELETE FROM structure_position_users WHERE structurePositionId = ? AND userId = ?').run(spId, userId);

  res.json({ success: true });
});

// --------------------------------------------------------------------------
// 5. DYNAMIC FIELDS (تعریف پویای فیلدها با کنترل سطح دسترسی)
// --------------------------------------------------------------------------

const VALID_DYNAMIC_FIELD_TYPES = new Set([
  'number',
  'currency',
  'text',
  'file',
  'checkbox',
  'select',
  'multiselect',
  'entity',
  'entity_select',
  'entity_multiselect',
]);

const ENTITY_BACKED_FIELD_TYPES = new Set(['entity', 'entity_select', 'entity_multiselect']);

function sanitizeEntityFields(rawFields: any): Array<{
  key: string;
  label: string;
  fieldType: string;
  unit?: string;
  options?: string[];
  required?: boolean;
  isPrimaryDisplay?: boolean;
}> {
  if (!Array.isArray(rawFields)) return [];
  const usedKeys = new Set<string>();
  return rawFields
    .filter((f) => f && String(f.label || '').trim())
    .map((f, idx) => {
      const label = String(f.label).trim();
      let baseKey = String(f.key || '')
        .trim()
        .replace(/[^a-zA-Z0-9_\u0600-\u06FF]/g, '_')
        .replace(/_+/g, '_');
      if (!baseKey) baseKey = `attr_${idx + 1}`;
      let key = baseKey;
      let counter = 2;
      while (usedKeys.has(key)) {
        key = `${baseKey}_${counter++}`;
      }
      usedKeys.add(key);

      const allowedTypes = new Set(['text', 'number', 'currency', 'checkbox', 'select', 'multiselect', 'file']);
      const fieldType = allowedTypes.has(f.fieldType) ? f.fieldType : 'text';
      const options = Array.isArray(f.options)
        ? f.options.map((o: any) => String(o).trim()).filter(Boolean)
        : [];
      return {
        key,
        label,
        fieldType,
        unit: f.unit ? String(f.unit).trim() : '',
        options,
        required: Boolean(f.required),
        isPrimaryDisplay: Boolean(f.isPrimaryDisplay),
      };
    });
}

function deriveEntityRecordLabel(
  fields: Array<{ key: string; label: string; fieldType: string; isPrimaryDisplay?: boolean }>,
  data: Record<string, any>,
  explicitLabel?: string
): string {
  if (explicitLabel && String(explicitLabel).trim()) {
    return String(explicitLabel).trim();
  }
  const primaryField = fields.find((f) => f.isPrimaryDisplay);
  if (primaryField) {
    const val = data[primaryField.key];
    if (val !== undefined && val !== null && String(val).trim() !== '') {
      return String(val).trim();
    }
  }
  for (const f of fields) {
    if (f.fieldType === 'file' || f.fieldType === 'checkbox') continue;
    const val = data[f.key];
    if (Array.isArray(val) && val.length > 0) return val.join('، ');
    if (val !== undefined && val !== null && String(val).trim() !== '') {
      return String(val).trim();
    }
  }
  return `رکورد ${new Date().toLocaleDateString('fa-IR')}`;
}

function hydrateEntityRow(row: any, includeRecords = true) {
  let fields: any[] = [];
  try {
    const parsed = JSON.parse(row.fieldsJson || '[]');
    if (Array.isArray(parsed)) fields = parsed;
  } catch {}
  const recordRows = includeRecords
    ? (db
        .prepare(
          `SELECT r.*, u.name as createdByName
           FROM custom_entity_records r
           LEFT JOIN users u ON r.createdById = u.id
           WHERE r.entityId = ?
           ORDER BY r.createdAt DESC`
        )
        .all(row.id) as any[])
    : [];
  const records = recordRows.map((r) => {
    let data: Record<string, any> = {};
    try {
      data = JSON.parse(r.dataJson || '{}') || {};
    } catch {}
    return {
      id: r.id,
      entityId: r.entityId,
      displayLabel: r.displayLabel,
      data,
      createdById: r.createdById,
      createdByName: r.createdByName,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  });
  const countRow = includeRecords
    ? null
    : (db.prepare('SELECT count(*) as cnt FROM custom_entity_records WHERE entityId = ?').get(row.id) as any);
  return {
    id: row.id,
    title: row.title,
    description: row.description || '',
    icon: row.icon || 'Database',
    fields,
    isActive: row.isActive,
    recordCount: includeRecords ? records.length : (countRow?.cnt || 0),
    records: includeRecords ? records : undefined,
    createdAt: row.createdAt,
  };
}

apiRouter.get('/dynamic-fields', (_req: Request, res: Response) => {
  const fields = db.prepare(`
    SELECT df.*, parentDf.name as parentName, ce.title as entityTitle
    FROM dynamic_fields df
    LEFT JOIN dynamic_fields parentDf ON df.parentId = parentDf.id
    LEFT JOIN custom_entities ce ON df.entityId = ce.id
    WHERE df.isActive = 1
    ORDER BY df.orderIndex ASC, df.name ASC
  `).all();
  res.json({ fields });
});

apiRouter.post('/dynamic-fields', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'projects.fields.create')) {
    return res.status(403).json({
      error: 'عدم دسترسی: شما مجوز ثبت فیلد یا ویژگی پویای جدید را ندارید.',
    });
  }

  const {
    name,
    key,
    fieldType,
    unit,
    defaultValue,
    optionsJson,
    entityId,
    fieldConfigJson,
    required,
    category,
    icon,
    parentId,
    orderIndex,
  } = req.body;
  if (!name || !name.trim()) {
    return res.status(400).json({ error: 'نام فیلد الزامی است.' });
  }

  const normalizedType = VALID_DYNAMIC_FIELD_TYPES.has(fieldType) ? fieldType : 'number';

  if (ENTITY_BACKED_FIELD_TYPES.has(normalizedType)) {
    if (!entityId) {
      return res.status(400).json({ error: 'برای فیلدهای از نوع موجودیت، انتخاب موجودیت مرتبط الزامی است.' });
    }
    const entityExists = db.prepare('SELECT id FROM custom_entities WHERE id = ?').get(entityId);
    if (!entityExists) {
      return res.status(400).json({ error: 'موجودیت انتخاب‌شده یافت نشد.' });
    }
  }

  if (parentId) {
    const parentExists = db.prepare('SELECT id FROM dynamic_fields WHERE id = ? AND isActive = 1').get(parentId);
    if (!parentExists) {
      return res.status(400).json({ error: 'فیلد والد انتخاب‌شده یافت نشد.' });
    }
  }

  const safeKey = (key && key.trim())
    ? key.trim().toLowerCase().replace(/\s+/g, '_')
    : `field_${Date.now()}`;

  const id = `fld-${randomUUID().substring(0, 8)}`;
  const maxOrder = db.prepare('SELECT MAX(orderIndex) as maxO FROM dynamic_fields').get() as any;
  const nextOrder = orderIndex !== undefined ? orderIndex : ((maxOrder?.maxO || 0) + 1);

  const resolvedUnit =
    unit !== undefined
      ? unit
      : normalizedType === 'currency'
      ? 'تومان'
      : normalizedType === 'number'
      ? 'نفر'
      : '';
  const resolvedDefault =
    defaultValue !== undefined
      ? String(defaultValue)
      : normalizedType === 'number'
      ? '1'
      : normalizedType === 'currency'
      ? '0'
      : normalizedType === 'checkbox'
      ? 'false'
      : '';

  try {
    db.prepare(`
      INSERT INTO dynamic_fields (id, name, key, fieldType, unit, defaultValue, optionsJson, entityId, fieldConfigJson, required, orderIndex, isActive, icon, category, parentId, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
    `).run(
      id,
      name.trim(),
      safeKey,
      normalizedType,
      resolvedUnit,
      resolvedDefault,
      optionsJson || '[]',
      ENTITY_BACKED_FIELD_TYPES.has(normalizedType) ? entityId : null,
      fieldConfigJson || '{}',
      required ? 1 : 0,
      nextOrder,
      icon || 'Users',
      category || 'عوامل تولید',
      parentId || null,
      new Date().toISOString()
    );

    const created = db.prepare(`
      SELECT df.*, parentDf.name as parentName, ce.title as entityTitle
      FROM dynamic_fields df
      LEFT JOIN dynamic_fields parentDf ON df.parentId = parentDf.id
      LEFT JOIN custom_entities ce ON df.entityId = ce.id
      WHERE df.id = ?
    `).get(id);
    res.json({ success: true, field: created });
  } catch (err: any) {
    if (err.message && err.message.includes('UNIQUE')) {
      return res.status(400).json({ error: 'کلید شناسایی فیلد تکراری است.' });
    }
    res.status(500).json({ error: 'خطا در ثبت فیلد پویای پروژه.' });
  }
});

// MUST be registered before /dynamic-fields/:id
apiRouter.put('/dynamic-fields/reorder', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'projects.fields.edit')) {
    return res.status(403).json({ error: 'عدم دسترسی: شما مجاز به تغییر ترتیب و ساختار فیلدهای پروژه نیستید.' });
  }

  const { items } = req.body as { items: Array<{ id: string; parentId: string | null; orderIndex: number }> };
  if (!Array.isArray(items)) {
    return res.status(400).json({ error: 'داده‌های چینش فیلدها نامعتبر است.' });
  }

  const allFields = db.prepare('SELECT id, parentId FROM dynamic_fields WHERE isActive = 1').all() as Array<{ id: string; parentId: string | null }>;
  const existingIds = new Set(allFields.map((f) => f.id));

  const merged = allFields.map((f) => {
    const upd = items.find((i) => i.id === f.id);
    return { id: f.id, parentId: upd ? (upd.parentId || null) : f.parentId };
  });

  for (const item of items) {
    if (!existingIds.has(item.id)) continue;
    if (item.parentId && !existingIds.has(item.parentId)) {
      return res.status(400).json({ error: 'فیلد والد انتخاب‌شده وجود ندارد.' });
    }
    if (hasParentCycle(merged, item.id, item.parentId || null)) {
      return res.status(400).json({ error: 'انتقال نامعتبر: یک فیلد نمی‌تواند زیرمجموعه خودش یا زیرشاخه‌هایش باشد.' });
    }
  }

  const stmt = db.prepare('UPDATE dynamic_fields SET parentId = ?, orderIndex = ? WHERE id = ?');
  const tx = db.transaction(() => {
    for (const item of items) {
      stmt.run(item.parentId || null, item.orderIndex ?? 0, item.id);
    }
  });
  tx();

  res.json({ success: true });
});

apiRouter.put('/dynamic-fields/:id', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'projects.fields.edit')) {
    return res.status(403).json({ error: 'عدم دسترسی: شما مجاز به ویرایش فیلدهای پروژه نیستید.' });
  }

  const { id } = req.params;
  const existing = db.prepare('SELECT * FROM dynamic_fields WHERE id = ?').get(id) as any;
  if (!existing) {
    return res.status(404).json({ error: 'فیلد مورد نظر یافت نشد.' });
  }

  const {
    name,
    fieldType,
    unit,
    defaultValue,
    optionsJson,
    entityId,
    fieldConfigJson,
    required,
    category,
    icon,
    parentId,
    orderIndex,
  } = req.body;
  if (name !== undefined && !String(name).trim()) {
    return res.status(400).json({ error: 'نام فیلد نمی‌تواند خالی باشد.' });
  }

  const nextType =
    fieldType !== undefined && VALID_DYNAMIC_FIELD_TYPES.has(fieldType)
      ? fieldType
      : existing.fieldType;

  const nextEntityId =
    entityId !== undefined
      ? entityId || null
      : existing.entityId || null;

  if (ENTITY_BACKED_FIELD_TYPES.has(nextType)) {
    if (!nextEntityId) {
      return res.status(400).json({ error: 'برای فیلدهای از نوع موجودیت، انتخاب موجودیت مرتبط الزامی است.' });
    }
    const entityExists = db.prepare('SELECT id FROM custom_entities WHERE id = ?').get(nextEntityId);
    if (!entityExists) {
      return res.status(400).json({ error: 'موجودیت انتخاب‌شده یافت نشد.' });
    }
  }

  if (parentId !== undefined && parentId !== null) {
    const allFields = db.prepare('SELECT id, parentId FROM dynamic_fields WHERE isActive = 1').all() as Array<{ id: string; parentId: string | null }>;
    if (hasParentCycle(allFields, id, parentId)) {
      return res.status(400).json({ error: 'فیلد نمی‌تواند والد خودش یا زیرمجموعه زیرشاخه‌هایش باشد.' });
    }
  }

  db.prepare(`
    UPDATE dynamic_fields
    SET name = ?, fieldType = ?, unit = ?, defaultValue = ?, optionsJson = ?, entityId = ?, fieldConfigJson = ?, required = ?, category = ?, icon = ?, parentId = ?, orderIndex = ?
    WHERE id = ?
  `).run(
    name !== undefined ? String(name).trim() : existing.name,
    nextType,
    unit !== undefined ? unit : existing.unit,
    defaultValue !== undefined ? String(defaultValue) : existing.defaultValue,
    optionsJson !== undefined ? optionsJson : existing.optionsJson,
    ENTITY_BACKED_FIELD_TYPES.has(nextType) ? nextEntityId : null,
    fieldConfigJson !== undefined ? fieldConfigJson : (existing.fieldConfigJson || '{}'),
    required !== undefined ? (required ? 1 : 0) : existing.required,
    category !== undefined ? category : existing.category,
    icon !== undefined ? icon : existing.icon,
    parentId !== undefined ? (parentId || null) : existing.parentId,
    orderIndex !== undefined ? orderIndex : existing.orderIndex,
    id
  );

  const updated = db.prepare(`
    SELECT df.*, parentDf.name as parentName, ce.title as entityTitle
    FROM dynamic_fields df
    LEFT JOIN dynamic_fields parentDf ON df.parentId = parentDf.id
    LEFT JOIN custom_entities ce ON df.entityId = ce.id
    WHERE df.id = ?
  `).get(id);

  res.json({ success: true, field: updated });
});

apiRouter.delete('/dynamic-fields/:id', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'projects.fields.delete')) {
    return res.status(403).json({ error: 'عدم دسترسی: شما مجاز به حذف فیلدهای پروژه نیستید.' });
  }
  const { id } = req.params;
  const current = db.prepare('SELECT parentId FROM dynamic_fields WHERE id = ?').get(id) as any;
  const tx = db.transaction(() => {
    if (current) {
      db.prepare('UPDATE dynamic_fields SET parentId = ? WHERE parentId = ?').run(current.parentId || null, id);
    }
    db.prepare('DELETE FROM dynamic_fields WHERE id = ?').run(id);
  });
  tx();
  res.json({ success: true });
});

// --------------------------------------------------------------------------
// 5.2. CUSTOM ENTITIES & ENTITY RECORDS (تعریف موجودیت‌ها و رکوردها)
// --------------------------------------------------------------------------

apiRouter.get('/entities', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser) {
    return res.status(401).json({ error: 'احراز هویت نشده است.' });
  }
  const includeRecords = req.query.includeRecords !== '0';
  const rows = db.prepare('SELECT * FROM custom_entities ORDER BY createdAt DESC, title ASC').all() as any[];
  const entities = rows.map((row) => hydrateEntityRow(row, includeRecords));
  res.json({ entities });
});

apiRouter.post('/entities', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'projects.fields.create')) {
    return res.status(403).json({ error: 'عدم دسترسی: شما مجاز به تعریف موجودیت جدید نیستید.' });
  }

  const { title, description, icon, fields, isActive } = req.body;
  if (!title || !String(title).trim()) {
    return res.status(400).json({ error: 'عنوان موجودیت الزامی است.' });
  }

  const sanitizedFields = sanitizeEntityFields(fields);
  if (sanitizedFields.length === 0) {
    return res.status(400).json({ error: 'حداقل یک فیلد برای موجودیت تعریف کنید.' });
  }

  const id = `ent-${randomUUID().substring(0, 8)}`;
  const now = new Date().toISOString();

  try {
    db.prepare(`
      INSERT INTO custom_entities (id, title, description, icon, fieldsJson, isActive, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      String(title).trim(),
      description ? String(description).trim() : '',
      icon || 'Database',
      JSON.stringify(sanitizedFields),
      isActive === false ? 0 : 1,
      now
    );

    const row = db.prepare('SELECT * FROM custom_entities WHERE id = ?').get(id) as any;
    res.json({ success: true, entity: hydrateEntityRow(row, true) });
  } catch (err: any) {
    if (err.message && err.message.includes('UNIQUE')) {
      return res.status(400).json({ error: 'موجودیتی با این عنوان قبلاً ثبت شده است.' });
    }
    res.status(500).json({ error: 'خطا در ایجاد موجودیت جدید.' });
  }
});

apiRouter.put('/entities/:id', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'projects.fields.edit')) {
    return res.status(403).json({ error: 'عدم دسترسی: شما مجاز به ویرایش موجودیت‌ها نیستید.' });
  }

  const { id } = req.params;
  const existing = db.prepare('SELECT * FROM custom_entities WHERE id = ?').get(id) as any;
  if (!existing) {
    return res.status(404).json({ error: 'موجودیت مورد نظر یافت نشد.' });
  }

  const { title, description, icon, fields, isActive } = req.body;
  if (title !== undefined && !String(title).trim()) {
    return res.status(400).json({ error: 'عنوان موجودیت نمی‌تواند خالی باشد.' });
  }

  let nextFieldsJson = existing.fieldsJson;
  if (fields !== undefined) {
    const sanitized = sanitizeEntityFields(fields);
    if (sanitized.length === 0) {
      return res.status(400).json({ error: 'موجودیت باید حداقل یک فیلد داشته باشد.' });
    }
    nextFieldsJson = JSON.stringify(sanitized);
  }

  try {
    db.prepare(`
      UPDATE custom_entities
      SET title = ?, description = ?, icon = ?, fieldsJson = ?, isActive = ?
      WHERE id = ?
    `).run(
      title !== undefined ? String(title).trim() : existing.title,
      description !== undefined ? String(description).trim() : existing.description,
      icon !== undefined ? icon : existing.icon,
      nextFieldsJson,
      isActive !== undefined ? (isActive ? 1 : 0) : existing.isActive,
      id
    );

    const updated = db.prepare('SELECT * FROM custom_entities WHERE id = ?').get(id) as any;
    res.json({ success: true, entity: hydrateEntityRow(updated, true) });
  } catch (err: any) {
    if (err.message && err.message.includes('UNIQUE')) {
      return res.status(400).json({ error: 'موجودیت دیگری با این عنوان وجود دارد.' });
    }
    res.status(500).json({ error: 'خطا در ویرایش موجودیت.' });
  }
});

apiRouter.delete('/entities/:id', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'projects.fields.delete')) {
    return res.status(403).json({ error: 'عدم دسترسی: شما مجاز به حذف موجودیت‌ها نیستید.' });
  }

  const { id } = req.params;
  const linkedFields = db
    .prepare('SELECT name FROM dynamic_fields WHERE entityId = ? AND isActive = 1')
    .all(id) as Array<{ name: string }>;
  if (linkedFields.length > 0) {
    const names = linkedFields.map((f) => `«${f.name}»`).join('، ');
    return res.status(400).json({
      error: `امکان حذف موجودیت وجود ندارد؛ این موجودیت به فیلدهای پویای ${names} متصل است. ابتدا اتصال فیلدها را تغییر دهید یا آن‌ها را حذف کنید.`,
    });
  }

  db.prepare('DELETE FROM custom_entities WHERE id = ?').run(id);
  res.json({ success: true });
});

apiRouter.get('/entities/:entityId/records', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser) {
    return res.status(401).json({ error: 'احراز هویت نشده است.' });
  }
  const { entityId } = req.params;
  const rows = db
    .prepare(
      `SELECT r.*, u.name as createdByName
       FROM custom_entity_records r
       LEFT JOIN users u ON r.createdById = u.id
       WHERE r.entityId = ?
       ORDER BY r.createdAt DESC`
    )
    .all(entityId) as any[];
  const records = rows.map((r) => {
    let data: Record<string, any> = {};
    try {
      data = JSON.parse(r.dataJson || '{}') || {};
    } catch {}
    return {
      id: r.id,
      entityId: r.entityId,
      displayLabel: r.displayLabel,
      data,
      createdById: r.createdById,
      createdByName: r.createdByName,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  });
  res.json({ records });
});

apiRouter.post('/entities/:entityId/records', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (
    !currentUser ||
    !hasPermission(currentUser, [
      'projects.fields.create',
      'projects.fields.edit',
      'projects.create',
      'project_list.create',
      'projects.edit',
      'project_list.edit',
    ])
  ) {
    return res.status(403).json({ error: 'عدم دسترسی: شما مجاز به ثبت رکورد برای موجودیت نیستید.' });
  }

  const { entityId } = req.params;
  const entity = db.prepare('SELECT * FROM custom_entities WHERE id = ?').get(entityId) as any;
  if (!entity) {
    return res.status(404).json({ error: 'موجودیت مورد نظر یافت نشد.' });
  }

  let entityFields: any[] = [];
  try {
    entityFields = JSON.parse(entity.fieldsJson || '[]') || [];
  } catch {}

  const rawData = req.body.data && typeof req.body.data === 'object' ? req.body.data : {};
  for (const ef of entityFields) {
    if (ef.required) {
      const val = rawData[ef.key];
      const missing =
        val === undefined ||
        val === null ||
        val === '' ||
        (Array.isArray(val) && val.length === 0) ||
        (ef.fieldType === 'file' && !val?.fileId);
      if (missing) {
        return res.status(400).json({ error: `تکمیل فیلد «${ef.label}» برای موجودیت «${entity.title}» الزامی است.` });
      }
    }
  }

  const id = `rec-${randomUUID().substring(0, 8)}`;
  const now = new Date().toISOString();
  const displayLabel = deriveEntityRecordLabel(entityFields, rawData, req.body.displayLabel);

  db.prepare(`
    INSERT INTO custom_entity_records (id, entityId, displayLabel, dataJson, createdById, createdAt, updatedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(id, entityId, displayLabel, JSON.stringify(rawData), currentUser.id, now, now);

  res.json({
    success: true,
    record: {
      id,
      entityId,
      displayLabel,
      data: rawData,
      createdById: currentUser.id,
      createdByName: currentUser.name,
      createdAt: now,
      updatedAt: now,
    },
  });
});

apiRouter.put('/entities/:entityId/records/:recordId', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (
    !currentUser ||
    !hasPermission(currentUser, [
      'projects.fields.edit',
      'projects.edit',
      'project_list.edit',
    ])
  ) {
    return res.status(403).json({ error: 'عدم دسترسی: شما مجاز به ویرایش رکورد موجودیت نیستید.' });
  }

  const { entityId, recordId } = req.params;
  const entity = db.prepare('SELECT * FROM custom_entities WHERE id = ?').get(entityId) as any;
  if (!entity) {
    return res.status(404).json({ error: 'موجودیت مورد نظر یافت نشد.' });
  }

  const existing = db
    .prepare('SELECT * FROM custom_entity_records WHERE id = ? AND entityId = ?')
    .get(recordId, entityId) as any;
  if (!existing) {
    return res.status(404).json({ error: 'رکورد مورد نظر یافت نشد.' });
  }

  let entityFields: any[] = [];
  try {
    entityFields = JSON.parse(entity.fieldsJson || '[]') || [];
  } catch {}

  const rawData =
    req.body.data && typeof req.body.data === 'object'
      ? req.body.data
      : JSON.parse(existing.dataJson || '{}');
  for (const ef of entityFields) {
    if (ef.required) {
      const val = rawData[ef.key];
      const missing =
        val === undefined ||
        val === null ||
        val === '' ||
        (Array.isArray(val) && val.length === 0) ||
        (ef.fieldType === 'file' && !val?.fileId);
      if (missing) {
        return res.status(400).json({ error: `تکمیل فیلد «${ef.label}» الزامی است.` });
      }
    }
  }

  const now = new Date().toISOString();
  const displayLabel = deriveEntityRecordLabel(entityFields, rawData, req.body.displayLabel);

  db.prepare(`
    UPDATE custom_entity_records
    SET displayLabel = ?, dataJson = ?, updatedAt = ?
    WHERE id = ? AND entityId = ?
  `).run(displayLabel, JSON.stringify(rawData), now, recordId, entityId);

  res.json({
    success: true,
    record: {
      id: recordId,
      entityId,
      displayLabel,
      data: rawData,
      createdById: existing.createdById,
      createdAt: existing.createdAt,
      updatedAt: now,
    },
  });
});

apiRouter.delete('/entities/:entityId/records/:recordId', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (
    !currentUser ||
    !hasPermission(currentUser, ['projects.fields.delete', 'projects.fields.edit'])
  ) {
    return res.status(403).json({ error: 'عدم دسترسی: شما مجاز به حذف رکورد موجودیت نیستید.' });
  }
  const { entityId, recordId } = req.params;
  db.prepare('DELETE FROM custom_entity_records WHERE id = ? AND entityId = ?').run(recordId, entityId);
  res.json({ success: true });
});

// --------------------------------------------------------------------------
// 5.5. PROJECT TYPES & LINKED DYNAMIC FIELDS (انواع پروژه و اتصال فیلدها)
// --------------------------------------------------------------------------

function getProjectTypeWithFields(typeRow: any, allLinks: Array<{ projectTypeId: string; fieldId: string }>) {
  const fieldIds = allLinks
    .filter((l) => l.projectTypeId === typeRow.id)
    .map((l) => l.fieldId);
  return {
    ...typeRow,
    fieldIds,
    fieldCount: fieldIds.length,
  };
}

apiRouter.get('/project-types', (_req: Request, res: Response) => {
  const rows = db.prepare(`
    SELECT pt.*, w.title as defaultWorkflowTitle,
           (SELECT COUNT(*) FROM projects p WHERE p.projectTypeId = pt.id) as projectCount
    FROM project_types pt
    LEFT JOIN workflows w ON pt.defaultWorkflowId = w.id
    ORDER BY pt.orderIndex ASC, pt.title ASC
  `).all() as any[];

  const links = db.prepare(`
    SELECT ptf.projectTypeId, ptf.fieldId
    FROM project_type_fields ptf
    JOIN dynamic_fields df ON ptf.fieldId = df.id
    WHERE df.isActive = 1
    ORDER BY ptf.orderIndex ASC
  `).all() as Array<{ projectTypeId: string; fieldId: string }>;

  const projectTypes = rows.map((r) => getProjectTypeWithFields(r, links));
  res.json({ projectTypes });
});

apiRouter.post('/project-types', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'projects.fields.create')) {
    return res.status(403).json({ error: 'عدم دسترسی: شما مجوز تعریف نوع پروژه جدید را ندارید.' });
  }

  const { title, description, defaultWorkflowId, isActive, fieldIds } = req.body;
  if (!title || !String(title).trim()) {
    return res.status(400).json({ error: 'عنوان نوع پروژه الزامی است.' });
  }

  const cleanFieldIds = Array.isArray(fieldIds)
    ? Array.from(new Set(fieldIds.filter((id: any) => typeof id === 'string' && id.trim())))
    : [];

  const id = `ptype-${randomUUID().substring(0, 8)}`;
  const now = new Date().toISOString();
  const maxOrder = (db.prepare('SELECT MAX(orderIndex) as maxO FROM project_types').get() as any)?.maxO || 0;

  try {
    const tx = db.transaction(() => {
      db.prepare(`
        INSERT INTO project_types (id, title, description, defaultWorkflowId, orderIndex, isActive, createdAt)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        String(title).trim(),
        description ? String(description).trim() : '',
        defaultWorkflowId || null,
        maxOrder + 1,
        isActive === false || isActive === 0 ? 0 : 1,
        now
      );

      const insertLink = db.prepare(`
        INSERT OR IGNORE INTO project_type_fields (projectTypeId, fieldId, orderIndex)
        VALUES (?, ?, ?)
      `);
      cleanFieldIds.forEach((fid, idx) => {
        insertLink.run(id, fid, idx);
      });
    });
    tx();

    const createdRow = db.prepare(`
      SELECT pt.*, w.title as defaultWorkflowTitle, 0 as projectCount
      FROM project_types pt
      LEFT JOIN workflows w ON pt.defaultWorkflowId = w.id
      WHERE pt.id = ?
    `).get(id) as any;

    res.json({
      success: true,
      projectType: {
        ...createdRow,
        fieldIds: cleanFieldIds,
        fieldCount: cleanFieldIds.length,
      },
    });
  } catch (err: any) {
    if (err.message && err.message.includes('UNIQUE')) {
      return res.status(400).json({ error: 'این عنوان نوع پروژه قبلاً ثبت شده است.' });
    }
    res.status(500).json({ error: 'خطا در ثبت نوع پروژه.' });
  }
});

apiRouter.put('/project-types/:id', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'projects.fields.edit')) {
    return res.status(403).json({ error: 'عدم دسترسی: شما مجوز ویرایش نوع پروژه را ندارید.' });
  }

  const { id } = req.params;
  const existing = db.prepare('SELECT * FROM project_types WHERE id = ?').get(id) as any;
  if (!existing) {
    return res.status(404).json({ error: 'نوع پروژه یافت نشد.' });
  }

  const { title, description, defaultWorkflowId, isActive, fieldIds } = req.body;
  if (title !== undefined && !String(title).trim()) {
    return res.status(400).json({ error: 'عنوان نوع پروژه نمی‌تواند خالی باشد.' });
  }

  try {
    const tx = db.transaction(() => {
      db.prepare(`
        UPDATE project_types
        SET title = ?, description = ?, defaultWorkflowId = ?, isActive = ?
        WHERE id = ?
      `).run(
        title !== undefined ? String(title).trim() : existing.title,
        description !== undefined ? String(description).trim() : existing.description,
        defaultWorkflowId !== undefined ? (defaultWorkflowId || null) : existing.defaultWorkflowId,
        isActive !== undefined ? (isActive === false || isActive === 0 ? 0 : 1) : existing.isActive,
        id
      );

      if (Array.isArray(fieldIds)) {
        const cleanFieldIds = Array.from(
          new Set(fieldIds.filter((fid: any) => typeof fid === 'string' && fid.trim()))
        );
        db.prepare('DELETE FROM project_type_fields WHERE projectTypeId = ?').run(id);
        const insertLink = db.prepare(`
          INSERT OR IGNORE INTO project_type_fields (projectTypeId, fieldId, orderIndex)
          VALUES (?, ?, ?)
        `);
        cleanFieldIds.forEach((fid, idx) => {
          insertLink.run(id, fid, idx);
        });
      }
    });
    tx();

    const updatedRow = db.prepare(`
      SELECT pt.*, w.title as defaultWorkflowTitle,
             (SELECT COUNT(*) FROM projects p WHERE p.projectTypeId = pt.id) as projectCount
      FROM project_types pt
      LEFT JOIN workflows w ON pt.defaultWorkflowId = w.id
      WHERE pt.id = ?
    `).get(id) as any;

    const links = db.prepare(`
      SELECT projectTypeId, fieldId
      FROM project_type_fields
      WHERE projectTypeId = ?
      ORDER BY orderIndex ASC
    `).all(id) as Array<{ projectTypeId: string; fieldId: string }>;

    res.json({
      success: true,
      projectType: getProjectTypeWithFields(updatedRow, links),
    });
  } catch (err: any) {
    if (err.message && err.message.includes('UNIQUE')) {
      return res.status(400).json({ error: 'این عنوان نوع پروژه قبلاً ثبت شده است.' });
    }
    res.status(500).json({ error: 'خطا در ویرایش نوع پروژه.' });
  }
});

apiRouter.delete('/project-types/:id', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'projects.fields.delete')) {
    return res.status(403).json({ error: 'عدم دسترسی: شما مجاز به حذف نوع پروژه نیستید.' });
  }

  const { id } = req.params;
  const tx = db.transaction(() => {
    db.prepare('UPDATE projects SET projectTypeId = NULL WHERE projectTypeId = ?').run(id);
    db.prepare('DELETE FROM project_type_fields WHERE projectTypeId = ?').run(id);
    db.prepare('DELETE FROM project_types WHERE id = ?').run(id);
  });
  tx();
  res.json({ success: true });
});

// --------------------------------------------------------------------------
// 6. PROJECTS & CARTABLE (پروژه‌ها و کارتابل با پشتیبانی از گردش کار و محرمانگی)
// --------------------------------------------------------------------------

function enrichProjectsForViewer(projects: any[], currentUser: any) {
  const totalCouncilCount = (db.prepare("SELECT count(*) as count FROM users WHERE role = 'COUNCIL'").get() as any)?.count || 0;

  // Pre-fetch all attachments without heavy base64 data
  const allAttachments = db.prepare(`
    SELECT a.id, a.projectId, a.fileName, a.fileSize, a.fileType, a.uploadedBy, a.createdAt,
           u.name as uploaderName
    FROM project_attachments a
    LEFT JOIN users u ON a.uploadedBy = u.id
    ORDER BY a.createdAt DESC
  `).all() as any[];

  // Pre-fetch workflow steps, approvals, and logs
  const allStepsRaw = db.prepare(`
    SELECT s.*, p.title as positionTitle, p.color as positionColor, ps.title as structureTitle
    FROM workflow_steps s
    LEFT JOIN positions p ON s.positionId = p.id
    LEFT JOIN project_structures ps ON s.structureId = ps.id
    ORDER BY s.stepOrder ASC
  `).all() as any[];

  const allStepApprovals = db.prepare(`
    SELECT projectId, stepOrder, userId, COALESCE(decision, 'APPROVE') as decision FROM workflow_step_approvals
  `).all() as Array<{ projectId: string; stepOrder: number; userId: string; decision: string }>;

  const posMap = getPositionsLookupMap();
  const allSteps = allStepsRaw.map((s) => enrichStepObject(s, posMap));
  const stepCfgLookup = new Map<string, any>();
  allSteps.forEach((st) => {
    stepCfgLookup.set(`${st.workflowId}::${st.stepOrder}`, st.config || {});
  });
  const projectWfMap = new Map<string, string>();
  projects.forEach((p) => {
    if (p.workflowId) projectWfMap.set(p.id, p.workflowId);
  });

  const allLogsRaw = db.prepare(`
    SELECT l.*, u.name as fromUserName, u.username as fromUsername, pos.title as toPositionTitle, uPos.title as fromUserPosition
    FROM workflow_logs l
    JOIN users u ON l.fromUserId = u.id
    LEFT JOIN positions uPos ON u.positionId = uPos.id
    LEFT JOIN positions pos ON l.toPositionId = pos.id
    ORDER BY l.createdAt ASC
  `).all() as any[];
  const allLogs = sanitizeWorkflowLogsForViewer(allLogsRaw, currentUser, (log) => {
    const wfId = projectWfMap.get(log.projectId);
    return wfId ? stepCfgLookup.get(`${wfId}::${log.stepOrder}`) : null;
  });

  const canViewConfidential = hasPermission(currentUser, 'voting.confidential.view_all');
  const canInspectLiveStatus = hasPermission(currentUser, [
    'workflow.live_status.view',
    'voting.confidential.view_all',
  ]);

  // Pre-fetch users & structure assignments so multi-position steps and member counts resolve consistently
  const allUsers = db.prepare(`
    SELECT u.id, u.username, u.name, u.role, u.positionId, u.avatar, u.phone,
           p.title as positionTitle, p.color as positionColor
    FROM users u
    LEFT JOIN positions p ON u.positionId = p.id
  `).all() as any[];

  const allStructAssignments = db.prepare(`
    SELECT spu.userId, sp.positionId, sp.structureId, ps.title as structureTitle
    FROM structure_position_users spu
    JOIN structure_positions sp ON spu.structurePositionId = sp.id
    LEFT JOIN project_structures ps ON sp.structureId = ps.id
  `).all() as Array<{ userId: string; positionId: string; structureId: string; structureTitle?: string }>;

  const userStructureAssignments = allStructAssignments.filter((sa) => sa.userId === currentUser.id);
  const WORKFLOW_PARTICIPATION_ACTIONS = new Set([
    'FORWARD',
    'STEP_APPROVED',
    'STEP_REVISION',
    'STEP_REJECTED',
    'APPROVED',
    'FINAL_APPROVED',
    'MANUAL_APPROVED',
    'NEEDS_REVISION',
    'REJECTED',
  ]);

  const customFormsShowAttMap = new Map<string, boolean>();
  try {
    const cfRows = db.prepare('SELECT id, showAttachments FROM custom_forms').all() as Array<{ id: string; showAttachments: number }>;
    for (const r of cfRows) {
      customFormsShowAttMap.set(r.id, Boolean(r.showAttachments));
    }
  } catch {}

  const result = projects.map((prj) => {
    let requirements = {};
    try {
      requirements = JSON.parse(prj.requirementsJson || '{}');
    } catch (e) {
      requirements = {};
    }
    let formFields: any[] = [];
    if (prj.formFieldsJson) {
      try {
        const parsed = JSON.parse(prj.formFieldsJson);
        if (Array.isArray(parsed)) {
          formFields = parsed.map((f: any, idx: number) => {
            const ft = String(f?.fieldType || f?.type || 'text').trim() || 'text';
            const ord = typeof f?.orderIndex === 'number' ? f.orderIndex : (typeof f?.order === 'number' ? f.order : idx + 1);
            return {
              ...f,
              key: f?.key || f?.id,
              fieldType: ft,
              type: ft,
              orderIndex: ord,
              order: ord,
            };
          });
        }
      } catch (e) {
        formFields = [];
      }
    }
    const recordKind = prj.recordKind === 'FORM' ? 'FORM' : 'PROJECT';
    const formShowAttachments = recordKind === 'FORM' && prj.formId
      ? Boolean(customFormsShowAttMap.get(prj.formId))
      : false;

    const majorityInfo = calculateMajorityForProject(prj.id);
    const creatorUserObj = prj.createdById ? allUsers.find((u) => u.id === prj.createdById) : null;
    const prjSteps = prj.workflowId
      ? allSteps
          .filter((s) => s.workflowId === prj.workflowId)
          .map((st) => ({
            ...st,
            assignees: resolveAssigneesForStepPositions(
              st.positionIds || [],
              st.structureId || null,
              allUsers,
              allStructAssignments,
              posMap,
              st.config?.userIds,
              st.config?.assigneeMode,
              creatorUserObj,
              st.config?.positionRefs
            ),
          }))
      : [];
    const hasWorkflow = Boolean(prj.workflowId && prjSteps.length > 0);
    const prjLogs = allLogs.filter((l) => l.projectId === prj.id);
    const prjAttachments = allAttachments.filter((a) => a.projectId === prj.id);

    const stepOrderNum =
      prj.currentStepOrder !== null && prj.currentStepOrder !== undefined
        ? Number(prj.currentStepOrder)
        : 1;
    const isCompletedOrRejected = prj.status === 'APPROVED' || prj.status === 'REJECTED';
    const isCreatorRevisionTurn = Boolean(
      hasWorkflow && !isCompletedOrRejected && prj.status === 'NEEDS_REVISION' && stepOrderNum === 0
    );

    const currentStepObj = isCreatorRevisionTurn
      ? undefined
      : prjSteps.find((s) => s.stepOrder === stepOrderNum);
    const creatorAssignee = creatorUserObj
      ? {
          id: creatorUserObj.id,
          name: creatorUserObj.name,
          username: creatorUserObj.username,
          avatar: creatorUserObj.avatar,
          phone: creatorUserObj.phone,
          role: creatorUserObj.role,
          positionTitle: creatorUserObj.positionTitle,
          sources: [`ثبت‌کننده پروژه (${prj.currentTaskTitle || 'نیاز به اصلاح'})`],
        }
      : null;

    const activeCtx = isCreatorRevisionTurn
      ? null
      : resolveActiveStepContext(prj, currentStepObj, creatorUserObj, allUsers, allStructAssignments, posMap);
    const isCurrentStepCreatorMode = Boolean(!isCreatorRevisionTurn && activeCtx?.isCreatorMode);
    const currentPositionIds: string[] = isCreatorRevisionTurn || isCurrentStepCreatorMode
      ? []
      : activeCtx?.positionIds || [];
    const currentPositions = currentPositionIds
      .map((pid) => posMap.get(pid))
      .filter((p): p is { id: string; title: string; color?: string } => Boolean(p));

    const currentAssignees = isCompletedOrRejected
      ? []
      : isCreatorRevisionTurn
      ? creatorAssignee
        ? [creatorAssignee]
        : []
      : activeCtx?.assignees || [];

    const dynamicHolderPosLabel =
      activeCtx?.isRuntimeOverride && currentPositions.length === 0 && currentAssignees.length > 0
        ? `ارجاع پویا به: ${currentAssignees.map((a) => a.name).join('، ')}`
        : null;

    const currentPositionTitle = isCreatorRevisionTurn
      ? `ثبت‌کننده پروژه (${prj.currentTaskTitle || 'نیاز به اصلاح'})`
      : isCurrentStepCreatorMode
      ? 'ثبت‌کننده اولیه پروژه'
      : currentPositions.length > 0
      ? currentPositions.map((p) => p.title).join('، ')
      : dynamicHolderPosLabel || prj.currentPositionTitle || currentStepObj?.positionTitle || '';

    const isAdHocRt = Boolean(
      activeCtx?.isRuntimeOverride && !activeCtx.runtimeRouting?.isScopedStepEntry
    );

    const effectiveStepCfgForProgress = isAdHocRt
      ? { ...(currentStepObj?.config || {}), approvalMode: 'SINGLE', voteCollectionMode: 'EARLY_DECIDE', removeFromCartableAfterVote: false }
      : currentStepObj?.config;

    const currentStepApprovalProgress =
      isCompletedOrRejected || isCreatorRevisionTurn
        ? null
        : buildStepApprovalProgress(
            prj.id,
            stepOrderNum || 1,
            effectiveStepCfgForProgress,
            currentAssignees,
            currentUser.id,
            canInspectLiveStatus
          );

    const visibleCurrentAssignees = canInspectLiveStatus
      ? currentAssignees
      : currentAssignees.filter((a) => a.id === currentUser.id);

    const visiblePrjSteps = canInspectLiveStatus
      ? prjSteps
      : prjSteps.map((st) => ({
          ...st,
          assignees: (st.assignees || []).filter((a: any) => a.id === currentUser.id),
        }));

    const activeRefs = isCreatorRevisionTurn
      ? []
      : activeCtx?.positionRefs || [];
    const isStructPosMatch = Boolean(
      !isCompletedOrRejected &&
      !isCreatorRevisionTurn &&
      !isCurrentStepCreatorMode &&
      activeRefs.length > 0 &&
      userStructureAssignments.some((a) =>
        activeRefs.some(
          (ref) => ref.positionId === a.positionId && (!ref.structureId || a.structureId === ref.structureId)
        )
      )
    );
    const isExplicitUserMatch = Boolean(
      !isCompletedOrRejected &&
      !isCreatorRevisionTurn &&
      Array.isArray(activeCtx?.userIds) &&
      activeCtx!.userIds.includes(currentUser.id)
    );
    const isCreatorStepMatch = Boolean(
      !isCompletedOrRejected &&
      isCurrentStepCreatorMode &&
      prj.createdById &&
      prj.createdById === currentUser.id
    );
    const hasExplicitUserScope = Boolean(
      !isCurrentStepCreatorMode &&
      Array.isArray(activeCtx?.userIds) &&
      activeCtx!.userIds.length > 0
    );

    let isMyWorkflowTurn =
      hasWorkflow &&
      !isCompletedOrRejected &&
      (isCreatorRevisionTurn
        ? Boolean(prj.createdById && prj.createdById === currentUser.id)
        : isCreatorStepMatch ||
          (hasExplicitUserScope ? isExplicitUserMatch : isStructPosMatch || isExplicitUserMatch));

    const stepVoteCollMode = currentStepObj?.config?.voteCollectionMode || 'EARLY_DECIDE';
    const stepLeaveAfterVote = isAdHocRt
      ? false
      : Boolean(currentStepObj?.config?.removeFromCartableAfterVote ?? (stepVoteCollMode === 'WAIT_ALL'));
    if (
      isMyWorkflowTurn &&
      !isCreatorRevisionTurn &&
      stepLeaveAfterVote &&
      Boolean(currentStepApprovalProgress?.hasCurrentUserVoted)
    ) {
      isMyWorkflowTurn = false;
    }

    const resolvedTaskTitle = isCompletedOrRejected
      ? null
      : isCreatorRevisionTurn
      ? (prj.currentTaskTitle || 'نیاز به اصلاح')
      : (activeCtx?.runtimeRouting?.taskTitle || prj.currentTaskTitle || currentStepObj?.config?.taskTitle || currentStepObj?.title || null);

    // Accurate deduplicated participant count across ALL positions + explicit users in all workflow steps
    const workflowParticipantIds = new Set<string>();
    for (const st of prjSteps) {
      const stAssignees = resolveAssigneesForStepPositions(
        st.positionIds || [],
        st.structureId || null,
        allUsers,
        allStructAssignments,
        posMap,
        st.config?.userIds,
        st.config?.assigneeMode,
        creatorUserObj,
        st.config?.positionRefs
      );
      for (const a of stAssignees) {
        workflowParticipantIds.add(a.id);
      }
    }
    const workflowTotalParticipants = workflowParticipantIds.size;

    // Count unique users who have actually performed a workflow action on this project
    const participatedUserIds = new Set<string>();
    for (const l of prjLogs) {
      if (WORKFLOW_PARTICIPATION_ACTIONS.has(l.action) && l.fromUserId) {
        participatedUserIds.add(l.fromUserId);
      }
    }
    for (const sa of allStepApprovals) {
      if (sa.projectId === prj.id && sa.userId) {
        participatedUserIds.add(sa.userId);
      }
    }
    const workflowParticipatedCount = participatedUserIds.size;

    const projectExpectedVoters = hasWorkflow
      ? workflowTotalParticipants
      : (totalCouncilCount || 4);
    const expired = isDeadlineExpired(prj.deadline);

    const authoritativeMajorityResult = hasWorkflow
      ? (prj.majorityResult || 'PENDING')
      : (prj.majorityResult && prj.majorityResult !== 'PENDING'
          ? prj.majorityResult
          : majorityInfo.majority);

    // Always include currentUser's own vote so anyone with voting.cast (including senior admins) can vote & edit
    const myVote = db.prepare(`
      SELECT v.id, v.status, v.reason, v.votedAt
      FROM votes v
      WHERE v.projectId = ? AND v.userId = ?
    `).get(prj.id, currentUser.id);

    if (canViewConfidential) {
      // User with confidential voting inspection permission (Admin / Board Chair)
      const allVotes = db.prepare(`
        SELECT v.id, v.status, v.reason, v.votedAt, v.userId,
               u.name as userName, u.avatar as userAvatar,
               pos.title as userPositionTitle, pos.color as userPositionColor
        FROM votes v
        JOIN users u ON v.userId = u.id
        LEFT JOIN positions pos ON u.positionId = pos.id
        WHERE v.projectId = ?
        ORDER BY v.votedAt DESC
      `).all(prj.id);

      return {
        ...prj,
        recordKind,
        formId: prj.formId || null,
        formTitle: prj.formTitle || null,
        formShowAttachments,
        formFields,
        hasWorkflow,
        projectTypeId: prj.projectTypeId || null,
        projectTypeTitle: prj.projectTypeTitle || prj.productionType || '',
        workflowParticipatedCount,
        workflowTotalParticipants,
        currentPositionIds,
        currentPositions,
        currentPositionTitle,
        currentTaskTitle: resolvedTaskTitle,
        currentAssignees: visibleCurrentAssignees,
        currentStepApprovalProgress,
        runtimeRouting: activeCtx?.runtimeRouting || null,
        deliveryDate: prj.deliveryDate || '',
        isDeadlineExpired: expired,
        isMyWorkflowTurn,
        requirements,
        attachments: prjAttachments,
        attachmentCount: prjAttachments.length,
        majorityResult: authoritativeMajorityResult,
        voteCounts: majorityInfo.counts,
        totalCouncilMembers: projectExpectedVoters,
        hasVoted: !!myVote,
        userVote: myVote || null,
        allVotes,
        workflowSteps: visiblePrjSteps,
        workflowLogs: prjLogs,
      };
    } else {
      // Standard Council Member (CONFIDENTIALITY ENFORCED)
      return {
        ...prj,
        recordKind,
        formId: prj.formId || null,
        formTitle: prj.formTitle || null,
        formShowAttachments,
        formFields,
        hasWorkflow,
        projectTypeId: prj.projectTypeId || null,
        projectTypeTitle: prj.projectTypeTitle || prj.productionType || '',
        workflowParticipatedCount,
        workflowTotalParticipants,
        currentPositionIds,
        currentPositions,
        currentPositionTitle,
        currentTaskTitle: resolvedTaskTitle,
        currentAssignees: visibleCurrentAssignees,
        currentStepApprovalProgress,
        runtimeRouting: activeCtx?.runtimeRouting || null,
        deliveryDate: prj.deliveryDate || '',
        isDeadlineExpired: expired,
        isMyWorkflowTurn,
        requirements,
        attachments: prjAttachments,
        attachmentCount: prjAttachments.length,
        majorityResult: authoritativeMajorityResult,
        voteCounts: majorityInfo.counts,
        totalCouncilMembers: projectExpectedVoters,
        hasVoted: !!myVote,
        userVote: myVote || null,
        workflowSteps: visiblePrjSteps,
        workflowLogs: prjLogs,
      };
    }
  });

  return result;
}

apiRouter.get('/projects', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser) {
    return res.status(401).json({ error: 'احراز هویت نشده است.' });
  }

  const scope = req.query.scope === 'all' ? 'all' : 'cartable';
  if (scope === 'all' && !hasPermission(currentUser, 'project_list.view')) {
    return res.status(403).json({ error: 'شما مجوز مشاهده فهرست کامل پروژه‌ها را ندارید.', forbidden: true });
  }

  const projects = db.prepare(`
    SELECT p.*, u.name as creatorName, w.title as workflowTitle,
           pos.title as currentPositionTitle, pos.color as currentPositionColor,
           COALESCE(pt.title, p.productionType) as projectTypeTitle
    FROM projects p
    LEFT JOIN users u ON p.createdById = u.id
    LEFT JOIN workflows w ON p.workflowId = w.id
    LEFT JOIN positions pos ON p.currentPositionId = pos.id
    LEFT JOIN project_types pt ON p.projectTypeId = pt.id
    ORDER BY p.createdAt DESC
  `).all() as any[];

  const result = enrichProjectsForViewer(projects, currentUser);

  if (scope === 'all') {
    const includeForms = req.query.includeForms === '1';
    const filteredProjects = includeForms ? result : result.filter((p) => p.recordKind !== 'FORM');
    return res.json({ projects: filteredProjects, scope: 'all' });
  }

  const canCastVote = hasPermission(currentUser, 'voting.cast');
  const canSeeProjectCartable = hasProjectCartableAccess(currentUser);
  const canSeeFormCartable = hasFormCartableAccess(currentUser);
  const cartableOnly = result.filter((p) => {
    if (p.recordKind === 'FORM') {
      return canSeeFormCartable && Boolean(p.isMyWorkflowTurn);
    }
    if (!canSeeProjectCartable) return false;
    if (p.isMyWorkflowTurn) return true;
    if (!p.hasWorkflow && (canCastVote || p.hasVoted)) return true;
    return false;
  });
  const hasScopedCartableAccess =
    canSeeProjectCartable ||
    hasPermission(currentUser, ['workflow.forward', 'forms.cartable_approve']) ||
    cartableOnly.length > 0;
  return res.json({
    projects: cartableOnly,
    scope: 'cartable',
    restrictedView: cartableOnly.length === 0 && !hasScopedCartableAccess,
    scopedWorkflowCartable: true,
  });
});

apiRouter.get('/projects/:id', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser) {
    return res.status(401).json({ error: 'احراز هویت نشده است.' });
  }
  const { id } = req.params;
  const projectRow = db.prepare(`
    SELECT p.*, u.name as creatorName, w.title as workflowTitle,
           pos.title as currentPositionTitle, pos.color as currentPositionColor,
           COALESCE(pt.title, p.productionType) as projectTypeTitle
    FROM projects p
    LEFT JOIN users u ON p.createdById = u.id
    LEFT JOIN workflows w ON p.workflowId = w.id
    LEFT JOIN positions pos ON p.currentPositionId = pos.id
    LEFT JOIN project_types pt ON p.projectTypeId = pt.id
    WHERE p.id = ?
  `).get(id) as any;

  if (!projectRow) {
    return res.status(404).json({ error: 'پرونده مورد نظر یافت نشد.' });
  }

  const [enriched] = enrichProjectsForViewer([projectRow], currentUser);
  const hasNotifAccess = Boolean(
    db.prepare('SELECT id FROM user_notifications WHERE userId = ? AND projectId = ? LIMIT 1').get(currentUser.id, id)
  );
  const isFormRow = projectRow.recordKind === 'FORM';
  const formCartableOnly = hasFormCartableOnlyMode(currentUser);
  const allowedFormIds = isFormRow ? getUserAllowedFormIds(currentUser) : null;
  const formIsAllowedForUser =
    !isFormRow || allowedFormIds === null || Boolean(projectRow.formId && allowedFormIds.has(projectRow.formId));
  const canViewAllFormSubmissions =
    currentUser.role === 'ADMIN' ||
    hasPermission(currentUser, ['forms.view_all', 'forms.manage', 'project_list.view']);
  const canViewOwnFormSubmission = Boolean(
    isFormRow &&
      projectRow.createdById === currentUser.id &&
      hasPermission(currentUser, ['forms.view', 'forms.view_all', 'forms.manage', 'forms.edit', 'forms.delete'])
  );
  const hasSpecificFormView = Boolean(
    isFormRow && formIsAllowedForUser && (canViewAllFormSubmissions || canViewOwnFormSubmission)
  );
  const canAccess = !isFormRow
    ? currentUser.role === 'ADMIN' ||
      (hasProjectCartableAccess(currentUser) &&
        (hasPermission(currentUser, ['project_list.view', 'projects.view', 'projects.cartable.view', 'projects.workflow.forward']) ||
          enriched.isMyWorkflowTurn ||
          projectRow.createdById === currentUser.id ||
          hasNotifAccess)) ||
      projectRow.createdById === currentUser.id
    : formCartableOnly
    ? Boolean(enriched.isMyWorkflowTurn || hasSpecificFormView)
    : currentUser.role === 'ADMIN' ||
      hasPermission(currentUser, ['project_list.view', 'projects.view']) ||
      hasSpecificFormView ||
      enriched.isMyWorkflowTurn ||
      hasNotifAccess;

  if (!canAccess) {
    return res.status(403).json({ error: 'شما مجوز مشاهده این پرونده را ندارید.' });
  }

  return res.json({ project: enriched });
});

apiRouter.post('/projects', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, ['projects.create', 'project_list.create'])) {
    return res.status(403).json({ error: 'شما مجاز به ایجاد پروژه جدید نیستید.' });
  }

  const { title, code, description, productionType, projectTypeId, location, deadline, deliveryDate, budgetEstimated, requirements, workflowId, status: requestedStatus } = req.body;
  if (!title || !title.trim()) {
    return res.status(400).json({ error: 'نام پروژه الزامی است.' });
  }

  let resolvedProductionType = productionType ? String(productionType).trim() : '';
  let resolvedProjectTypeId: string | null = projectTypeId || null;
  if (resolvedProjectTypeId) {
    const ptRow = db.prepare('SELECT id, title FROM project_types WHERE id = ?').get(resolvedProjectTypeId) as any;
    if (ptRow) {
      if (!resolvedProductionType) resolvedProductionType = ptRow.title;
    } else {
      resolvedProjectTypeId = null;
    }
  }
  if (!resolvedProductionType) resolvedProductionType = 'طرح عمومی شورا';

  const id = `prj-${Date.now()}`;
  const prjCode = code && code.trim() ? code.trim() : `PRJ-${Math.floor(1000 + Math.random() * 9000)}`;
  const workflowTrackingCode = generateUniqueWorkflowTrackingCode();
  const now = new Date().toISOString();

  // Resolve target workflow: specified, matching PROJECT_CREATED trigger, or default workflow
  let targetWorkflowId = workflowId;
  if (!targetWorkflowId) {
    targetWorkflowId = resolveStartTriggerWorkflow({
      recordKind: 'PROJECT',
      projectTypeId: resolvedProjectTypeId,
      creatorUser: currentUser,
    });
  }
  if (!targetWorkflowId) {
    const defaultWf = db.prepare('SELECT id FROM workflows WHERE isDefault = 1 LIMIT 1').get() as any;
    targetWorkflowId = defaultWf?.id || 'wf-standard';
  }

  const wfStepsCount = (db.prepare('SELECT count(*) as count FROM workflow_steps WHERE workflowId = ?').get(targetWorkflowId) as any)?.count || 0;
  if (requestedStatus === 'APPROVED' && wfStepsCount > 0 && !hasPermission(currentUser, 'projects.manual_approve')) {
    return res.status(403).json({ error: 'امکان تایید نهایی دستی بدون طی گردش کار وجود ندارد (نیازمند دسترسی تایید نهایی دستی).' });
  }

  const initialStatus = requestedStatus === 'APPROVED' ? 'APPROVED' : 'IN_REVIEW';
  const initialMajorityResult = initialStatus === 'APPROVED' ? 'APPROVED' : 'PENDING';

  const wfSteps = db
    .prepare('SELECT * FROM workflow_steps WHERE workflowId = ? ORDER BY stepOrder ASC')
    .all(targetWorkflowId) as any[];
  const firstStep = wfSteps[0];
  const firstStepCfg = parseStepConfig(firstStep?.configJson);
  const firstStepPosIds = parseStepPositionIds(firstStep);
  const baseInitialPositionId =
    initialStatus === 'APPROVED' || firstStepCfg.assigneeMode === 'CREATOR'
      ? null
      : (firstStepPosIds[0] || firstStep?.positionId || null);
  const baseInitialTaskTitle =
    initialStatus === 'APPROVED' ? null : (firstStepCfg.taskTitle || firstStep?.title || null);

  const entryRouting = resolveRuntimeOrStepAutoRouteOnEnter({
    project: {
      title: title.trim(),
      description: description || '',
      productionType: resolvedProductionType,
      projectTypeId: resolvedProjectTypeId,
      recordKind: 'PROJECT',
      location: location || '',
      budgetEstimated: budgetEstimated || '',
      deadline: deadline || '',
      deliveryDate: deliveryDate || '',
      createdById: currentUser.id,
      requirementsJson: JSON.stringify(requirements || {}),
    },
    steps: wfSteps,
    initialStepOrder: 1,
    initialPositionId: baseInitialPositionId,
    initialTaskTitle: baseInitialTaskTitle,
    initialStatus,
    initialMajorityResult,
    actorUserId: currentUser.id,
    now,
  });

  try {
    db.prepare(`
      INSERT INTO projects (
        id, title, code, description, productionType, projectTypeId, location, deadline, deliveryDate, budgetEstimated,
        status, majorityResult, requirementsJson, createdById, workflowId, currentStepOrder, currentPositionId, currentTaskTitle, workflowTrackingCode, runtimeRoutingJson, createdAt, updatedAt
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      title.trim(),
      prjCode,
      description || '',
      resolvedProductionType,
      resolvedProjectTypeId,
      location || '',
      deadline || '',
      deliveryDate || '',
      budgetEstimated || '',
      entryRouting.status,
      entryRouting.majorityResult,
      JSON.stringify(requirements || {}),
      currentUser.id,
      targetWorkflowId,
      entryRouting.stepOrder,
      entryRouting.positionId,
      entryRouting.taskTitle,
      workflowTrackingCode,
      entryRouting.runtimeRoutingJson,
      now,
      now
    );

    // Record initial PROJECT_CREATED audit log in workflow history
    recordProjectHistory({
      projectId: id,
      stepOrder: 1,
      fromUserId: currentUser.id,
      toPositionId: baseInitialPositionId,
      action: 'PROJECT_CREATED',
      comment: `ثبت اولیه پروژه «${title.trim()}» و ورود به گردش کار (کد گردش: ${workflowTrackingCode})`,
      createdAt: now,
    });
    for (let i = 0; i < entryRouting.autoHopLogs.length; i++) {
      const hLog = entryRouting.autoHopLogs[i];
      recordProjectHistory({
        projectId: id,
        stepOrder: hLog.fromStepOrder,
        fromUserId: currentUser.id,
        toPositionId: hLog.toPositionId,
        action: 'FORWARD',
        comment: hLog.comment,
        createdAt: new Date(Date.now() + 2 + i).toISOString(),
      });
    }

    // Broadcast notification to Council Chat
    db.prepare(`
      INSERT INTO messages (id, senderId, receiverId, isGroup, content, projectId, createdAt)
      VALUES (?, ?, NULL, 1, ?, ?, ?)
    `).run(
      `msg-${randomUUID().substring(0, 8)}`,
      currentUser.id,
      `طرح جدید «${title.trim()}» با کد پروژه ${prjCode} و کد رهگیری گردش کار ${workflowTrackingCode} ثبت شد و در کارتابل ارزیابی قرار گرفت.`,
      id,
      now
    );

    // Dispatch SMS trigger according to defined rules
    triggerSmsForEvent({
      eventType: 'PROJECT_CREATED',
      project: {
        id,
        title: title.trim(),
        code: prjCode,
        author: currentUser.name,
        creatorId: currentUser.id,
        budget: budgetEstimated,
        budgetEstimated,
        deadline,
        location,
      },
      actor: currentUser,
    }).catch(console.error);

    // Dispatch Visio workflow 3-channel notifications (start + first step or immediate end)
    dispatchWorkflowNotifications({
      workflowId: targetWorkflowId,
      projectId: id,
      triggerEvent: 'ON_WORKFLOW_START',
      stepOrder: entryRouting.stepOrder,
      stepTitle: firstStep?.title,
      taskTitle: entryRouting.taskTitle,
      actorUser: currentUser,
    }).catch(console.error);

    if (entryRouting.status === 'APPROVED') {
      dispatchWorkflowNotifications({
        workflowId: targetWorkflowId,
        projectId: id,
        triggerEvent: 'ON_WORKFLOW_END',
        stepOrder: entryRouting.stepOrder,
        endOutcome: 'APPROVED',
        actorUser: currentUser,
      }).catch(console.error);
    } else if (wfStepsCount > 0) {
      const enteredRow = wfSteps.find((s) => Number(s.stepOrder) === entryRouting.stepOrder);
      dispatchWorkflowNotifications({
        workflowId: targetWorkflowId,
        projectId: id,
        triggerEvent: 'ON_STEP_ENTER',
        stepOrder: entryRouting.stepOrder,
        stepTitle: enteredRow?.title,
        taskTitle: entryRouting.taskTitle,
        actorUser: currentUser,
      }).catch(console.error);
    }

    res.json({ success: true, projectId: id, workflowId: targetWorkflowId, workflowTrackingCode });
  } catch (err: any) {
    if (err.message && err.message.includes('UNIQUE')) {
      return res.status(400).json({ error: 'کد پروژه تکراری است.' });
    }
    res.status(500).json({ error: 'خطا در ثبت پروژه.' });
  }
});

function isUserActiveCreatorStepTurn(project: any, userId: string): boolean {
  if (!project || !userId || project.createdById !== userId) return false;
  if (project.status === 'APPROVED' || project.status === 'REJECTED') return false;
  if (project.status === 'NEEDS_REVISION' && Number(project.currentStepOrder) === 0) return true;
  if (!project.workflowId) return false;
  const stepOrder = Number(project.currentStepOrder || 1);
  const stepRow = db
    .prepare('SELECT configJson FROM workflow_steps WHERE workflowId = ? AND stepOrder = ?')
    .get(project.workflowId, stepOrder) as { configJson?: string } | undefined;
  const cfg = parseStepConfig(stepRow?.configJson);
  return cfg?.assigneeMode === 'CREATOR';
}

function isUserActiveWorkflowStepAssignee(
  project: any,
  currentUser: { id: string; positionId?: string | null }
): { isAssignee: boolean; allowUpload: boolean } {
  if (!project || !currentUser) return { isAssignee: false, allowUpload: false };
  if (project.status === 'APPROVED' || project.status === 'REJECTED') {
    return { isAssignee: false, allowUpload: false };
  }
  if (project.status === 'NEEDS_REVISION' && Number(project.currentStepOrder) === 0) {
    const isCreator = Boolean(project.createdById && project.createdById === currentUser.id);
    return { isAssignee: isCreator, allowUpload: isCreator };
  }
  if (!project.workflowId) return { isAssignee: false, allowUpload: false };

  const stepOrder = Number(project.currentStepOrder || 1);
  const stepRow = db
    .prepare('SELECT * FROM workflow_steps WHERE workflowId = ? AND stepOrder = ?')
    .get(project.workflowId, stepOrder) as any;
  const existingRt = parseRuntimeRouting(project.runtimeRoutingJson);
  if (!stepRow && !existingRt) return { isAssignee: false, allowUpload: false };

  const cfg = parseStepConfig(stepRow?.configJson);
  const allowUploadSetting = cfg?.allowAttachmentUploadInStep !== false;

  const allUsers = db
    .prepare(
      `SELECT u.id, u.username, u.name, u.role, u.positionId, p.title as positionTitle
       FROM users u LEFT JOIN positions p ON u.positionId = p.id`
    )
    .all() as any[];
  const structAssignments = db
    .prepare(
      `SELECT spu.userId, sp.positionId, sp.structureId, ps.title as structureTitle
       FROM structure_position_users spu
       JOIN structure_positions sp ON spu.structurePositionId = sp.id
       LEFT JOIN project_structures ps ON sp.structureId = ps.id`
    )
    .all() as Array<{ userId: string; positionId: string; structureId: string; structureTitle?: string }>;
  const creatorObj = project.createdById ? allUsers.find((u) => u.id === project.createdById) : null;
  const activeCtx = resolveActiveStepContext(
    project,
    stepRow ? { ...stepRow, positionIds: parseStepPositionIds(stepRow), config: cfg } : null,
    creatorObj,
    allUsers,
    structAssignments
  );
  const isAssignee = activeCtx.assignees.some((a) => a.id === currentUser.id);
  return { isAssignee, allowUpload: isAssignee && allowUploadSetting };
}

apiRouter.put('/projects/:id', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser) {
    return res.status(401).json({ error: 'احراز هویت نشده است.' });
  }

  const { id } = req.params;
  const prevProject = db.prepare('SELECT id, title, recordKind, formId, status, majorityResult, deadline, workflowId, currentStepOrder, currentPositionId, currentTaskTitle, projectTypeId, createdById FROM projects WHERE id = ?').get(id) as any;
  const isCreatorStepEdit = isUserActiveCreatorStepTurn(prevProject, currentUser.id);
  const canViewAllFormRecords =
    currentUser.role === 'ADMIN' ||
    hasPermission(currentUser, ['forms.view_all', 'forms.manage', 'project_list.view', 'projects.edit', 'project_list.edit']);
  const allowedFormIdsPut = prevProject?.recordKind === 'FORM' ? getUserAllowedFormIds(currentUser) : null;
  const isFormAllowedPut =
    prevProject?.recordKind !== 'FORM' ||
    allowedFormIdsPut === null ||
    Boolean(prevProject?.formId && allowedFormIdsPut.has(prevProject.formId));
  const isFormEdit = Boolean(
    prevProject?.recordKind === 'FORM' &&
      hasPermission(currentUser, 'forms.edit') &&
      isFormAllowedPut &&
      (canViewAllFormRecords || prevProject.createdById === currentUser.id)
  );
  if (!hasPermission(currentUser, ['projects.edit', 'project_list.edit']) && !isCreatorStepEdit && !isFormEdit) {
    return res.status(403).json({ error: 'شما مجاز به ویرایش این پرونده نیستید.' });
  }
  const { title, code, description, productionType, projectTypeId, location, deadline, deliveryDate, budgetEstimated, requirements, status, workflowId } = req.body;

  // Guard: Manual final approval of workflow projects requires explicit projects.manual_approve permission (even for ADMIN)
  if (status === 'APPROVED' && prevProject?.status !== 'APPROVED') {
    const effectiveWfId = workflowId || prevProject?.workflowId || 'wf-standard';
    const hasWorkflowSteps = ((db.prepare('SELECT count(*) as count FROM workflow_steps WHERE workflowId = ?').get(effectiveWfId) as any)?.count || 0) > 0;
    if (hasWorkflowSteps && !hasPermission(currentUser, 'projects.manual_approve')) {
      return res.status(403).json({
        error: 'امکان تایید نهایی دستی وجود ندارد؛ پرونده باید از طریق مراحل گردش کار تایید شود (نیازمند دسترسی تایید نهایی دستی).',
      });
    }
  }

  let resolvedProjectTypeId = projectTypeId !== undefined ? (projectTypeId || null) : prevProject?.projectTypeId || null;
  let resolvedProductionType = productionType !== undefined ? String(productionType || '') : undefined;
  if (resolvedProjectTypeId) {
    const ptRow = db.prepare('SELECT id, title FROM project_types WHERE id = ?').get(resolvedProjectTypeId) as any;
    if (ptRow) {
      if (!resolvedProductionType) resolvedProductionType = ptRow.title;
    } else {
      resolvedProjectTypeId = null;
    }
  }

  const hasFullProjectEdit = hasPermission(currentUser, ['projects.edit', 'project_list.edit']) || isFormEdit;
  const effectiveWorkflowId = hasFullProjectEdit ? workflowId : prevProject?.workflowId;
  const effectiveStatus = hasFullProjectEdit ? status : undefined;

  const now = new Date().toISOString();
  const isWorkflowChanged = Boolean(effectiveWorkflowId && prevProject && effectiveWorkflowId !== prevProject.workflowId);

  let nextStepOrder = prevProject?.currentStepOrder ?? 1;
  let nextPositionId = prevProject?.currentPositionId ?? null;
  let nextTaskTitle = prevProject?.currentTaskTitle ?? null;
  let nextMajorityResult = prevProject?.majorityResult ?? 'PENDING';

  if (isWorkflowChanged) {
    nextStepOrder = 1;
    const firstStep = db.prepare(
      'SELECT title, positionId, positionIdsJson, configJson FROM workflow_steps WHERE workflowId = ? ORDER BY stepOrder ASC LIMIT 1'
    ).get(effectiveWorkflowId) as any;
    const firstCfg = parseStepConfig(firstStep?.configJson);
    const firstPosIds = parseStepPositionIds(firstStep);
    nextPositionId = firstCfg.assigneeMode === 'CREATOR' ? null : (firstPosIds[0] || firstStep?.positionId || null);
    nextTaskTitle = firstCfg.taskTitle || firstStep?.title || null;
    nextMajorityResult = 'PENDING';
    db.prepare('DELETE FROM workflow_step_approvals WHERE projectId = ?').run(id);
  }

  if (effectiveStatus === 'APPROVED') {
    nextMajorityResult = 'APPROVED';
    nextPositionId = null;
    nextTaskTitle = null;
  } else if (effectiveStatus === 'REJECTED') {
    nextMajorityResult = 'REJECTED';
    nextPositionId = null;
    nextTaskTitle = null;
  } else if (effectiveStatus === 'NEEDS_REVISION') {
    nextMajorityResult = 'NEEDS_REVISION';
  }

  db.prepare(`
    UPDATE projects
    SET title = ?, code = ?, description = ?, productionType = COALESCE(?, productionType), projectTypeId = ?, location = ?,
        deadline = ?, deliveryDate = ?, budgetEstimated = ?, requirementsJson = ?, status = COALESCE(?, status),
        majorityResult = ?, workflowId = COALESCE(?, workflowId), currentStepOrder = ?, currentPositionId = ?, currentTaskTitle = ?, updatedAt = ?
    WHERE id = ?
  `).run(
    title,
    code,
    description || '',
    resolvedProductionType !== undefined ? resolvedProductionType : null,
    resolvedProjectTypeId,
    location || '',
    deadline || '',
    deliveryDate || '',
    budgetEstimated || '',
    JSON.stringify(requirements || {}),
    effectiveStatus || null,
    nextMajorityResult,
    effectiveWorkflowId || null,
    nextStepOrder,
    nextPositionId,
    nextTaskTitle,
    now,
    id
  );

  // Record audit history for edit / status change / deadline extension
  if (prevProject) {
    const statusLabels: Record<string, string> = {
      IN_REVIEW: 'در حال بررسی',
      APPROVED: 'تایید نهایی',
      NEEDS_REVISION: 'نیازمند اصلاح',
      REJECTED: 'رد شده',
    };
    const isStatusChanged = Boolean(status && status !== prevProject.status);
    const changes: string[] = [];
    if (isStatusChanged) {
      changes.push(`تغییر وضعیت از «${statusLabels[prevProject.status] || prevProject.status}» به «${statusLabels[status] || status}»`);
    }
    if ((deadline || '') !== (prevProject.deadline || '')) {
      changes.push(`بروزرسانی مهلت ارزیابی به «${deadline || 'بدون مهلت'}»`);
    }
    if (isWorkflowChanged) {
      changes.push('تغییر فرآیند گردش کار و بازگشت به گام اول');
    }
    if (title && title !== prevProject.title) {
      changes.push(`تغییر عنوان به «${title}»`);
    }
    recordProjectHistory({
      projectId: id,
      stepOrder: nextStepOrder,
      fromUserId: currentUser.id,
      toPositionId: nextPositionId,
      action: isStatusChanged ? 'STATUS_CHANGED' : 'PROJECT_EDITED',
      comment: changes.length > 0 ? changes.join(' • ') : `ویرایش مشخصات پروژه «${title || prevProject.title}»`,
      createdAt: now,
    });

    if (status === 'APPROVED' && prevProject.status !== 'APPROVED') {
      triggerPostApprovalWorkflows(id, currentUser.id, new Date(Date.now() + 5).toISOString());
    }
  }

  res.json({ success: true });
});

// Explicit manual final approval outside workflow (strictly requires projects.manual_approve even for ADMIN)
apiRouter.post('/projects/:id/manual-approve', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'projects.manual_approve')) {
    return res.status(403).json({
      error: 'عدم دسترسی: فقط کاربران دارای مجوز «تایید نهایی دستی (خارج از گردش کار)» مجاز به تایید دستی پروژه هستند.',
    });
  }

  const { id } = req.params;
  const { comment } = req.body || {};
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as any;
  if (!project) {
    return res.status(404).json({ error: 'پروژه یافت نشد.' });
  }

  const now = new Date().toISOString();
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM workflow_step_approvals WHERE projectId = ?').run(id);
    db.prepare(
      "UPDATE projects SET status = 'APPROVED', majorityResult = 'APPROVED', currentPositionId = NULL, currentTaskTitle = NULL, updatedAt = ? WHERE id = ?"
    ).run(now, id);

    recordProjectHistory({
      projectId: id,
      stepOrder: project.currentStepOrder || 1,
      fromUserId: currentUser.id,
      toPositionId: null,
      action: 'MANUAL_APPROVED',
      comment: comment?.trim()
        ? `تایید نهایی دستی خارج از گردش کار — ${comment.trim()}`
        : 'تایید نهایی دستی پروژه توسط دارنده مجوز ویژه (خارج از روال عادی گردش کار)',
      createdAt: now,
    });

    db.prepare(`
      INSERT INTO messages (id, senderId, receiverId, isGroup, content, projectId, createdAt)
      VALUES (?, ?, NULL, 1, ?, ?, ?)
    `).run(
      `msg-${randomUUID().substring(0, 8)}`,
      currentUser.id,
      `پروژه «${project.title}» توسط ${currentUser.name} با مجوز تایید نهایی دستی به تصویب رسید.`,
      id,
      now
    );
  });
  tx();

  if (project.workflowId) {
    dispatchWorkflowNotifications({
      workflowId: project.workflowId,
      projectId: id,
      triggerEvent: 'ON_WORKFLOW_END',
      stepOrder: project.currentStepOrder || 1,
      endOutcome: 'APPROVED',
      branchOutcome: 'APPROVE',
      actorUser: currentUser,
      comment: comment?.trim() || 'تایید نهایی دستی پروژه',
    }).catch(console.error);
  }

  const autoStarted = triggerPostApprovalWorkflows(
    id,
    currentUser.id,
    new Date(Date.now() + 5).toISOString()
  );

  res.json({ success: true, status: 'APPROVED', autoStartedNextWorkflow: autoStarted });
});

apiRouter.delete('/projects/:id', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser) {
    return res.status(401).json({ error: 'احراز هویت نشده است.' });
  }
  const { id } = req.params;
  const existingRow = db.prepare('SELECT id, recordKind, formId, createdById FROM projects WHERE id = ?').get(id) as any;
  if (!existingRow) {
    return res.status(404).json({ error: 'پرونده مورد نظر یافت نشد.' });
  }
  let allowed = false;
  if (existingRow.recordKind === 'FORM') {
    const hasDeletePerm = hasPermission(currentUser, ['forms.delete', 'project_list.delete', 'projects.delete']);
    const allowedFormIdsDel = getUserAllowedFormIds(currentUser);
    const formAllowed =
      allowedFormIdsDel === null || Boolean(existingRow.formId && allowedFormIdsDel.has(existingRow.formId));
    const canDeleteAllForms =
      currentUser.role === 'ADMIN' ||
      hasPermission(currentUser, ['forms.view_all', 'forms.manage', 'project_list.view', 'project_list.delete', 'projects.delete']);
    allowed = Boolean(hasDeletePerm && formAllowed && (canDeleteAllForms || existingRow.createdById === currentUser.id));
  } else {
    allowed = hasPermission(currentUser, ['projects.delete', 'project_list.delete']);
  }
  if (!allowed) {
    return res.status(403).json({ error: 'شما مجاز به حذف این پرونده نیستید.' });
  }
  db.prepare('DELETE FROM user_notifications WHERE projectId = ?').run(id);
  db.prepare('DELETE FROM workflow_step_approvals WHERE projectId = ?').run(id);
  db.prepare('DELETE FROM project_attachments WHERE projectId = ?').run(id);
  db.prepare('DELETE FROM votes WHERE projectId = ?').run(id);
  db.prepare('DELETE FROM messages WHERE projectId = ?').run(id);
  db.prepare('DELETE FROM workflow_logs WHERE projectId = ?').run(id);
  db.prepare('DELETE FROM projects WHERE id = ?').run(id);
  res.json({ success: true });
});

// --------------------------------------------------------------------------
// 6.5. PROJECT ATTACHMENTS & FILES (آپلود، حذف، جایگزینی و دانلود فایل‌های پروژه)
// --------------------------------------------------------------------------

// List attachments for a specific project
apiRouter.get('/projects/:id/attachments', (req: Request, res: Response) => {
  const { id: projectId } = req.params;
  const attachments = db.prepare(`
    SELECT a.id, a.projectId, a.fileName, a.fileSize, a.fileType, a.uploadedBy, a.createdAt,
           u.name as uploaderName
    FROM project_attachments a
    LEFT JOIN users u ON a.uploadedBy = u.id
    WHERE a.projectId = ?
    ORDER BY a.createdAt DESC
  `).all(projectId);

  res.json({ attachments });
});

// Get single attachment details (including data)
apiRouter.get('/projects/:id/attachments/:attachmentId', (req: Request, res: Response) => {
  const { id: projectId, attachmentId } = req.params;
  const attachment = db.prepare(`
    SELECT a.*, u.name as uploaderName
    FROM project_attachments a
    LEFT JOIN users u ON a.uploadedBy = u.id
    WHERE a.id = ? AND a.projectId = ?
  `).get(attachmentId, projectId);

  if (!attachment) {
    return res.status(404).json({ error: 'فایل پیوست یافت نشد.' });
  }

  res.json({ attachment });
});

// Direct Download endpoint (supports disk streaming for files up to 10GB and legacy base64)
apiRouter.get('/attachments/:id/download', (req: Request, res: Response) => {
  const { id } = req.params;
  const att = db.prepare('SELECT * FROM project_attachments WHERE id = ?').get(id) as any;
  if (!att) {
    return res.status(404).json({ error: 'فایل پیوست یافت نشد.' });
  }

  const mimeType = att.fileType || 'application/octet-stream';
  const safeFileName = encodeURIComponent(att.fileName);

  // 1. If stored on disk, stream directly to response (O(1) memory for up to 10GB)
  if (att.filePath) {
    const fullPath = path.resolve(uploadsDir, att.filePath);
    if (fullPath.startsWith(uploadsDir) && fs.existsSync(fullPath)) {
      try {
        const stat = fs.statSync(fullPath);
        res.setHeader('Content-Type', mimeType);
        res.setHeader('Content-Disposition', `attachment; filename="${safeFileName}"`);
        res.setHeader('Content-Length', stat.size);
        const stream = fs.createReadStream(fullPath);
        stream.pipe(res);
        return;
      } catch (err: any) {
        return res.status(500).json({ error: 'خطا در خواندن فایل از دیسک.' });
      }
    }
  }

  // 2. Fallback to legacy in-database base64 data
  if (att.data) {
    try {
      let buffer: Buffer;
      if (att.data.startsWith('data:')) {
        const match = att.data.match(/^data:([^;]+);base64,(.+)$/);
        if (match) {
          buffer = Buffer.from(match[2], 'base64');
        } else {
          const parts = att.data.split(',');
          buffer = Buffer.from(parts[1] || parts[0], 'base64');
        }
      } else {
        buffer = Buffer.from(att.data, 'base64');
      }

      res.setHeader('Content-Type', mimeType);
      res.setHeader('Content-Disposition', `attachment; filename="${safeFileName}"`);
      res.setHeader('Content-Length', buffer.length);
      res.send(buffer);
      return;
    } catch (err: any) {
      return res.status(500).json({ error: 'خطا در بارگیری فایل.' });
    }
  }

  res.status(404).json({ error: 'داده‌های فایل پیوست در سرور یافت نشد.' });
});

// Upload & Download endpoints for dynamic/entity file fields (independent of an existing projectId)
apiRouter.post('/field-files/stream', async (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser) {
    return res.status(401).json({ error: 'احراز هویت نشده است.' });
  }

  const rawFileName = (req.query.fileName as string) || (req.headers['x-file-name'] as string) || 'field-file.dat';
  let fileName = rawFileName;
  try {
    fileName = decodeURIComponent(rawFileName);
  } catch {}
  const fileType = (req.headers['content-type'] as string) || 'application/octet-stream';

  const maxSetting = db.prepare("SELECT value FROM system_settings WHERE key = 'max_file_size_mb'").get() as any;
  const maxMb = parseInt(maxSetting?.value || '1024', 10);
  const maxBytes = maxMb * 1024 * 1024;

  const headerContentLength = parseInt(req.headers['content-length'] || '0', 10);
  if (headerContentLength > maxBytes) {
    const sizeDisplay = (headerContentLength / (1024 * 1024)).toFixed(1);
    const maxDisplay = maxMb >= 1024 ? `${(maxMb / 1024).toFixed(1)} گیگابایت` : `${maxMb} مگابایت`;
    return res.status(413).json({
      error: `حجم فایل ارسالی (${sizeDisplay} مگابایت) بیش از سقف مجاز سیستم (${maxDisplay}) است.`,
    });
  }

  const ext = path.extname(path.basename(fileName)) || '';
  const id = `ff-${randomUUID().substring(0, 10)}`;
  const diskFileName = `${id}${ext}`;
  const diskFilePath = path.join(uploadsDir, diskFileName);

  try {
    let bytesWritten = 0;
    let limitExceeded = false;
    const fileWriteStream = fs.createWriteStream(diskFilePath);

    req.on('data', (chunk) => {
      bytesWritten += chunk.length;
      if (bytesWritten > maxBytes && !limitExceeded) {
        limitExceeded = true;
        fileWriteStream.destroy();
        try { if (fs.existsSync(diskFilePath)) fs.unlinkSync(diskFilePath); } catch (e) {}
      }
    });

    await pipeline(req, fileWriteStream);

    if (limitExceeded) {
      const maxDisplay = maxMb >= 1024 ? `${(maxMb / 1024).toFixed(1)} گیگابایت` : `${maxMb} مگابایت`;
      return res.status(413).json({
        error: `حجم فایل ارسالی از سقف مجاز سیستم (${maxDisplay}) فراتر رفت.`,
      });
    }

    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO field_files (id, fileName, fileSize, fileType, filePath, uploadedBy, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(id, fileName.trim(), bytesWritten, fileType, diskFileName, currentUser.id, now);

    res.json({
      success: true,
      file: {
        fileId: id,
        fileName: fileName.trim(),
        fileSize: bytesWritten,
        fileType,
      },
    });
  } catch (err: any) {
    try { if (fs.existsSync(diskFilePath)) fs.unlinkSync(diskFilePath); } catch (e) {}
    res.status(500).json({ error: 'خطا در ذخیره‌سازی فایل فیلد.' });
  }
});

apiRouter.get('/field-files/:id/download', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser) {
    return res.status(401).json({ error: 'احراز هویت نشده است.' });
  }
  const { id } = req.params;
  const row = db.prepare('SELECT * FROM field_files WHERE id = ?').get(id) as any;
  if (!row) {
    return res.status(404).json({ error: 'فایل مورد نظر یافت نشد.' });
  }
  const fullPath = path.resolve(uploadsDir, row.filePath);
  if (!fullPath.startsWith(uploadsDir) || !fs.existsSync(fullPath)) {
    return res.status(404).json({ error: 'فایل در سرور یافت نشد.' });
  }
  try {
    const stat = fs.statSync(fullPath);
    res.setHeader('Content-Type', row.fileType || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(row.fileName)}"`);
    res.setHeader('Content-Length', stat.size);
    fs.createReadStream(fullPath).pipe(res);
  } catch {
    res.status(500).json({ error: 'خطا در خواندن فایل.' });
  }
});

// Binary Streaming Upload endpoint (supports huge files up to 10GB without memory buffer)
apiRouter.post('/projects/:id/attachments/stream', async (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser) {
    return res.status(401).json({ error: 'احراز هویت نشده است.' });
  }

  const { id: projectId } = req.params;
  const project = db.prepare('SELECT id, title, recordKind, createdById, status, workflowId, currentStepOrder FROM projects WHERE id = ?').get(projectId) as any;
  if (!project) {
    return res.status(404).json({ error: 'پرونده مورد نظر یافت نشد.' });
  }

  const isCreatorStepTurn = isUserActiveCreatorStepTurn(project, currentUser.id);
  const activeStepTurn = isUserActiveWorkflowStepAssignee(project, currentUser);
  const isFormUploadAllowed =
    project.recordKind === 'FORM' &&
    (hasPermission(currentUser, 'forms.edit') ||
      (hasPermission(currentUser, 'forms.submit') &&
        project.createdById === currentUser.id &&
        project.status !== 'APPROVED' &&
        project.status !== 'REJECTED'));
  const canUpload =
    hasPermission(currentUser, ['projects.edit', 'project_list.edit']) ||
    isFormUploadAllowed ||
    isCreatorStepTurn ||
    activeStepTurn.allowUpload ||
    (hasPermission(currentUser, ['projects.create', 'project_list.create']) && project.createdById === currentUser.id);
  if (!canUpload) {
    return res.status(403).json({ error: 'عدم دسترسی: شما مجاز به پیوست فایل برای این پرونده نیستید.' });
  }

  const rawFileName = (req.query.fileName as string) || (req.headers['x-file-name'] as string) || 'attachment.dat';
  const fileName = decodeURIComponent(rawFileName);
  const fileType = (req.headers['content-type'] as string) || 'application/octet-stream';

  // Read configurable max file size limit from system settings (default: 1024 MB = 1 GB, configurable up to 10240 MB = 10 GB)
  const maxSetting = db.prepare("SELECT value FROM system_settings WHERE key = 'max_file_size_mb'").get() as any;
  const maxMb = parseInt(maxSetting?.value || '1024', 10);
  const maxBytes = maxMb * 1024 * 1024;

  const headerContentLength = parseInt(req.headers['content-length'] || '0', 10);
  if (headerContentLength > maxBytes) {
    const sizeDisplay = (headerContentLength / (1024 * 1024)).toFixed(1);
    const maxDisplay = maxMb >= 1024 ? `${(maxMb / 1024).toFixed(1)} گیگابایت` : `${maxMb} مگابایت`;
    return res.status(413).json({
      error: `حجم فایل ارسالی (${sizeDisplay} مگابایت) بیش از سقف مجاز تعریف‌شده در تنظیمات سیستم (${maxDisplay}) است.`,
    });
  }

  const ext = path.extname(fileName) || '';
  const id = `att-${randomUUID().substring(0, 8)}`;
  const diskFileName = `${id}${ext}`;
  const diskFilePath = path.join(uploadsDir, diskFileName);

  try {
    let bytesWritten = 0;
    let limitExceeded = false;
    const fileWriteStream = fs.createWriteStream(diskFilePath);

    req.on('data', (chunk) => {
      bytesWritten += chunk.length;
      if (bytesWritten > maxBytes && !limitExceeded) {
        limitExceeded = true;
        fileWriteStream.destroy();
        try { if (fs.existsSync(diskFilePath)) fs.unlinkSync(diskFilePath); } catch (e) {}
      }
    });

    await pipeline(req, fileWriteStream);

    if (limitExceeded) {
      const maxDisplay = maxMb >= 1024 ? `${(maxMb / 1024).toFixed(1)} گیگابایت` : `${maxMb} مگابایت`;
      return res.status(413).json({
        error: `حجم فایل ارسالی از سقف مجاز تعریف‌شده در سیستم (${maxDisplay}) فراتر رفت.`,
      });
    }

    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO project_attachments (id, projectId, fileName, fileSize, fileType, data, filePath, uploadedBy, createdAt)
      VALUES (?, ?, ?, ?, ?, '', ?, ?, ?)
    `).run(
      id,
      projectId,
      fileName.trim(),
      bytesWritten,
      fileType,
      diskFileName,
      currentUser.id,
      now
    );

    const sizeFormatted = bytesWritten >= 1024 * 1024 * 1024
      ? `${(bytesWritten / (1024 * 1024 * 1024)).toFixed(2)} گیگابایت`
      : `${(bytesWritten / (1024 * 1024)).toFixed(1)} مگابایت`;

    // Broadcast file addition notification to council chat
    db.prepare(`
      INSERT INTO messages (id, senderId, receiverId, isGroup, content, projectId, createdAt)
      VALUES (?, ?, NULL, 1, ?, ?, ?)
    `).run(
      `msg-${randomUUID().substring(0, 8)}`,
      currentUser.id,
      `فایل پیوست «${fileName.trim()}» با حجم ${sizeFormatted} توسط ${currentUser.name} اضافه گردید.`,
      projectId,
      now
    );

    const prjStepInfo = db.prepare('SELECT currentStepOrder, currentPositionId FROM projects WHERE id = ?').get(projectId) as any;
    recordProjectHistory({
      projectId,
      stepOrder: prjStepInfo?.currentStepOrder || 1,
      fromUserId: currentUser.id,
      toPositionId: prjStepInfo?.currentPositionId || null,
      action: 'ATTACHMENT_UPLOADED',
      comment: `پیوست فایل «${fileName.trim()}» (${sizeFormatted})`,
      createdAt: now,
    });

    const created = db.prepare(`
      SELECT a.id, a.projectId, a.fileName, a.fileSize, a.fileType, a.uploadedBy, a.createdAt,
             u.name as uploaderName
      FROM project_attachments a
      LEFT JOIN users u ON a.uploadedBy = u.id
      WHERE a.id = ?
    `).get(id);

    res.json({ success: true, attachment: created });
  } catch (err: any) {
    try { if (fs.existsSync(diskFilePath)) fs.unlinkSync(diskFilePath); } catch (e) {}
    if (!res.headersSent) {
      res.status(500).json({ error: 'خطا در بارگذاری و ذخیره فایل بر روی سرور: ' + err.message });
    }
  }
});

// Upload a new attachment to a project (JSON fallback)
apiRouter.post('/projects/:id/attachments', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser) {
    return res.status(401).json({ error: 'احراز هویت نشده است.' });
  }

  const { id: projectId } = req.params;
  const project = db.prepare('SELECT id, title, recordKind, createdById, status, workflowId, currentStepOrder FROM projects WHERE id = ?').get(projectId) as any;
  if (!project) {
    return res.status(404).json({ error: 'پرونده مورد نظر یافت نشد.' });
  }

  const isCreatorStepTurn = isUserActiveCreatorStepTurn(project, currentUser.id);
  const activeStepTurn = isUserActiveWorkflowStepAssignee(project, currentUser);
  const isFormUploadAllowed =
    project.recordKind === 'FORM' &&
    (hasPermission(currentUser, 'forms.edit') ||
      (hasPermission(currentUser, 'forms.submit') &&
        project.createdById === currentUser.id &&
        project.status !== 'APPROVED' &&
        project.status !== 'REJECTED'));
  const canUpload =
    hasPermission(currentUser, ['projects.edit', 'project_list.edit']) ||
    isFormUploadAllowed ||
    isCreatorStepTurn ||
    activeStepTurn.allowUpload ||
    (hasPermission(currentUser, ['projects.create', 'project_list.create']) && project.createdById === currentUser.id);
  if (!canUpload) {
    return res.status(403).json({ error: 'عدم دسترسی: شما مجاز به پیوست فایل برای این پرونده نیستید.' });
  }

  const { fileName, fileSize, fileType, data } = req.body;
  if (!fileName || !fileName.trim() || !data) {
    return res.status(400).json({ error: 'نام فایل و داده‌های بارگذاری الزامی هستند.' });
  }

  const parsedSize = typeof fileSize === 'number' ? fileSize : parseInt(fileSize, 10) || 0;

  // Validate against system max file size
  const maxSetting = db.prepare("SELECT value FROM system_settings WHERE key = 'max_file_size_mb'").get() as any;
  const maxMb = parseInt(maxSetting?.value || '1024', 10);
  const maxBytes = maxMb * 1024 * 1024;

  if (parsedSize > maxBytes) {
    const maxDisplay = maxMb >= 1024 ? `${(maxMb / 1024).toFixed(1)} گیگابایت` : `${maxMb} مگابایت`;
    return res.status(413).json({
      error: `حجم فایل ارسالی بیش از سقف مجاز تعریف‌شده در سیستم (${maxDisplay}) است.`,
    });
  }

  const id = `att-${randomUUID().substring(0, 8)}`;
  const now = new Date().toISOString();

  try {
    db.prepare(`
      INSERT INTO project_attachments (id, projectId, fileName, fileSize, fileType, data, uploadedBy, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      projectId,
      fileName.trim(),
      parsedSize,
      fileType || 'application/octet-stream',
      data,
      currentUser.id,
      now
    );

    // Broadcast file addition notification to council chat
    db.prepare(`
      INSERT INTO messages (id, senderId, receiverId, isGroup, content, projectId, createdAt)
      VALUES (?, ?, NULL, 1, ?, ?, ?)
    `).run(
      `msg-${randomUUID().substring(0, 8)}`,
      currentUser.id,
      `فایل جدید «${fileName.trim()}» توسط ${currentUser.name} به پروژه «${project.title}» پیوست شد.`,
      projectId,
      now
    );

    const prjStepInfo = db.prepare('SELECT currentStepOrder, currentPositionId FROM projects WHERE id = ?').get(projectId) as any;
    recordProjectHistory({
      projectId,
      stepOrder: prjStepInfo?.currentStepOrder || 1,
      fromUserId: currentUser.id,
      toPositionId: prjStepInfo?.currentPositionId || null,
      action: 'ATTACHMENT_UPLOADED',
      comment: `پیوست فایل «${fileName.trim()}»`,
      createdAt: now,
    });

    const created = db.prepare(`
      SELECT a.id, a.projectId, a.fileName, a.fileSize, a.fileType, a.uploadedBy, a.createdAt,
             u.name as uploaderName
      FROM project_attachments a
      LEFT JOIN users u ON a.uploadedBy = u.id
      WHERE a.id = ?
    `).get(id);

    res.json({ success: true, attachment: created });
  } catch (err: any) {
    res.status(500).json({ error: 'خطا در ذخیره فایل در پایگاه داده.' });
  }
});

// Delete an attachment from a project
apiRouter.delete('/projects/:id/attachments/:attachmentId', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  const { id: projectId, attachmentId } = req.params;
  const project = db.prepare('SELECT id, title, recordKind, createdById, status, workflowId, currentStepOrder FROM projects WHERE id = ?').get(projectId) as any;
  const existing = db.prepare('SELECT * FROM project_attachments WHERE id = ? AND projectId = ?').get(attachmentId, projectId) as any;

  if (!existing) {
    return res.status(404).json({ error: 'فایل پیوست یافت نشد.' });
  }

  const isCreatorStepTurn = Boolean(currentUser && isUserActiveCreatorStepTurn(project, currentUser.id));
  const activeStepTurn = currentUser
    ? isUserActiveWorkflowStepAssignee(project, currentUser)
    : { isAssignee: false, allowUpload: false };
  const canDeleteOwnInStep = Boolean(
    currentUser && activeStepTurn.allowUpload && existing.uploadedBy === currentUser.id
  );
  const isFormDeleteAllowed = Boolean(
    currentUser &&
      project?.recordKind === 'FORM' &&
      (hasPermission(currentUser, 'forms.edit') ||
        (hasPermission(currentUser, 'forms.submit') &&
          project.createdById === currentUser.id &&
          project.status !== 'APPROVED' &&
          project.status !== 'REJECTED'))
  );
  if (
    !currentUser ||
    (!hasPermission(currentUser, ['projects.edit', 'project_list.edit']) &&
      !isFormDeleteAllowed &&
      !isCreatorStepTurn &&
      !canDeleteOwnInStep)
  ) {
    return res.status(403).json({ error: 'عدم دسترسی: شما مجاز به حذف فایل‌های این پرونده نیستید.' });
  }

  try {
    // Delete physical file from disk if present
    if (existing.filePath) {
      const fullPath = path.resolve(uploadsDir, existing.filePath);
      try {
        if (fs.existsSync(fullPath)) {
          fs.unlinkSync(fullPath);
        }
      } catch (e) {}
    }

    db.prepare('DELETE FROM project_attachments WHERE id = ? AND projectId = ?').run(attachmentId, projectId);

    // Broadcast file deletion notification
    if (project) {
      const delNow = new Date().toISOString();
      db.prepare(`
        INSERT INTO messages (id, senderId, receiverId, isGroup, content, projectId, createdAt)
        VALUES (?, ?, NULL, 1, ?, ?, ?)
      `).run(
        `msg-${randomUUID().substring(0, 8)}`,
        currentUser.id,
        `فایل «${existing.fileName}» توسط ${currentUser.name} از پروژه «${project.title}» حذف گردید.`,
        projectId,
        delNow
      );

      const prjStepInfo = db.prepare('SELECT currentStepOrder, currentPositionId FROM projects WHERE id = ?').get(projectId) as any;
      recordProjectHistory({
        projectId,
        stepOrder: prjStepInfo?.currentStepOrder || 1,
        fromUserId: currentUser.id,
        toPositionId: prjStepInfo?.currentPositionId || null,
        action: 'ATTACHMENT_DELETED',
        comment: `حذف فایل پیوست «${existing.fileName}»`,
        createdAt: delNow,
      });
    }

    res.json({ success: true, deletedId: attachmentId });
  } catch (err: any) {
    res.status(500).json({ error: 'خطا در حذف فایل.' });
  }
});

// --------------------------------------------------------------------------
// 7. VOTING
// --------------------------------------------------------------------------

apiRouter.post('/projects/:id/vote', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'voting.cast')) {
    return res.status(403).json({ error: 'شما مجوز ثبت رای در شورا را ندارید.' });
  }

  const { id: projectId } = req.params;
  const { status, reason } = req.body;

  const validStatuses = ['APPROVED', 'REJECTED', 'NEEDS_REVISION'];
  if (!validStatuses.includes(status)) {
    return res.status(400).json({ error: 'نوع رای نامعتبر است.' });
  }

  // MANDATORY: If NEEDS_REVISION, reason is strictly required!
  if (status === 'NEEDS_REVISION' && (!reason || !reason.trim())) {
    return res.status(400).json({
      error: 'در صورت انتخاب گزینه «نیاز به اصلاح»، شرح دلیل و موارد اصلاحی الزامی است.',
    });
  }

  const project = db.prepare('SELECT id, title, deadline, workflowId FROM projects WHERE id = ?').get(projectId) as any;
  if (!project) {
    return res.status(404).json({ error: 'پروژه مورد نظر یافت نشد.' });
  }

  // Enforce: Workflow-governed projects must be reviewed via workflow transitions, NOT separate council voting
  const wfStepsCount = project.workflowId
    ? ((db.prepare('SELECT count(*) as count FROM workflow_steps WHERE workflowId = ?').get(project.workflowId) as any)?.count || 0)
    : 0;
  if (wfStepsCount > 0) {
    return res.status(400).json({
      error: 'این پروژه دارای گردش کار است و تمام اقدامات و تاییدها باید صرفاً از طریق مراحل گردش کار ثبت شود.',
    });
  }

  // Enforce evaluation deadline check based on system settings
  const enforceSetting = db.prepare("SELECT value FROM system_settings WHERE key = 'enforce_deadline'").get() as any;
  const isEnforced = !enforceSetting || enforceSetting.value === 'true';
  if (isEnforced && isDeadlineExpired(project.deadline)) {
    return res.status(400).json({
      error: 'مهلت قانونی ارزیابی این پروژه به پایان رسیده است و ثبت رای امکان‌پذیر نیست. ثبت‌کننده طرح یا مدیر ارشد سیستم می‌تواند با ویرایش پروژه و تمدید تاریخ، مجدداً امکان رای‌گیری را بازگشایی نماید.',
    });
  }

  const voteId = `vot-${randomUUID().substring(0, 8)}`;
  const now = new Date().toISOString();

  const existingVote = db.prepare('SELECT id FROM votes WHERE projectId = ? AND userId = ?').get(projectId, currentUser.id);

  if (existingVote) {
    db.prepare(`
      UPDATE votes
      SET status = ?, reason = ?, votedAt = ?
      WHERE projectId = ? AND userId = ?
    `).run(status, reason ? reason.trim() : null, now, projectId, currentUser.id);
  } else {
    db.prepare(`
      INSERT INTO votes (id, projectId, userId, status, reason, votedAt)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(voteId, projectId, currentUser.id, status, reason ? reason.trim() : null, now);
  }

  // Recalculate majority
  const majorityInfo = calculateMajorityForProject(projectId);
  db.prepare(`
    UPDATE projects
    SET majorityResult = ?, updatedAt = ?
    WHERE id = ?
  `).run(majorityInfo.majority, now, projectId);

  // Record vote action in workflow/audit history (comment redacted for non-confidential viewers)
  const voteStatusLabel =
    status === 'APPROVED' ? 'موافق / تایید' : status === 'REJECTED' ? 'مخالف / رد' : 'نیاز به اصلاح';
  const prjStepInfo = db.prepare('SELECT currentStepOrder, currentPositionId FROM projects WHERE id = ?').get(projectId) as any;
  recordProjectHistory({
    projectId,
    stepOrder: prjStepInfo?.currentStepOrder || 1,
    fromUserId: currentUser.id,
    toPositionId: prjStepInfo?.currentPositionId || null,
    action: existingVote ? 'VOTE_UPDATED' : 'VOTE_CAST',
    comment: `${existingVote ? 'ویرایش' : 'ثبت'} رای: ${voteStatusLabel}${reason && reason.trim() ? ` — «${reason.trim()}»` : ''}`,
    createdAt: now,
  });

  // Trigger SMS rules for vote and majority outcome
  const prj = db.prepare('SELECT id, title, code, createdById, budgetEstimated, deadline, location FROM projects WHERE id = ?').get(projectId) as any;
  if (prj) {
    const projectPayload = {
      id: prj.id,
      title: prj.title,
      code: prj.code,
      creatorId: prj.createdById,
      budget: prj.budgetEstimated,
      budgetEstimated: prj.budgetEstimated,
      deadline: prj.deadline,
      location: prj.location,
    };

    triggerSmsForEvent({
      eventType: 'NEW_VOTE_CAST',
      project: projectPayload,
      actor: currentUser,
      extraData: { vote_status: status },
    }).catch(console.error);

    if (majorityInfo.majority === 'APPROVED') {
      triggerSmsForEvent({
        eventType: 'PROJECT_APPROVED',
        project: { ...projectPayload, majorityResult: 'APPROVED' },
        actor: currentUser,
      }).catch(console.error);
    } else if (majorityInfo.majority === 'REJECTED') {
      triggerSmsForEvent({
        eventType: 'PROJECT_REJECTED',
        project: { ...projectPayload, majorityResult: 'REJECTED' },
        actor: currentUser,
      }).catch(console.error);
    } else if (majorityInfo.majority === 'NEEDS_REVISION') {
      triggerSmsForEvent({
        eventType: 'PROJECT_NEEDS_REVISION',
        project: { ...projectPayload, majorityResult: 'NEEDS_REVISION' },
        actor: currentUser,
      }).catch(console.error);
    }
  }

  res.json({
    success: true,
    vote: {
      status,
      reason: reason ? reason.trim() : null,
      votedAt: now,
    },
    majorityResult: majorityInfo.majority,
  });
});

// --------------------------------------------------------------------------
// 8. CHAT & MESSAGES
// --------------------------------------------------------------------------

apiRouter.get('/messages', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser) {
    return res.status(401).json({ error: 'احراز هویت نشده است.' });
  }
  if (!hasPermission(currentUser, ['chat.view', 'chat.group.send', 'chat.direct.send'])) {
    return res.json({ messages: [], restrictedView: true });
  }

  const isGroup = req.query.isGroup === '1' || req.query.isGroup === 'true';
  const partnerId = req.query.partnerId as string;

  let messages: any[] = [];

  if (isGroup) {
    messages = db.prepare(`
      SELECT m.*, u.name as senderName, u.avatar as senderAvatar, u.role as senderRole,
             pos.title as senderPosition, p.title as projectTitle
      FROM messages m
      JOIN users u ON m.senderId = u.id
      LEFT JOIN positions pos ON u.positionId = pos.id
      LEFT JOIN projects p ON m.projectId = p.id
      WHERE m.isGroup = 1
      ORDER BY m.createdAt ASC
      LIMIT 150
    `).all();
  } else if (partnerId) {
    messages = db.prepare(`
      SELECT m.*, u.name as senderName, u.avatar as senderAvatar, u.role as senderRole,
             pos.title as senderPosition, p.title as projectTitle
      FROM messages m
      JOIN users u ON m.senderId = u.id
      LEFT JOIN positions pos ON u.positionId = pos.id
      LEFT JOIN projects p ON m.projectId = p.id
      WHERE m.isGroup = 0 AND (
        (m.senderId = ? AND m.receiverId = ?) OR
        (m.senderId = ? AND m.receiverId = ?)
      )
      ORDER BY m.createdAt ASC
      LIMIT 150
    `).all(currentUser.id, partnerId, partnerId, currentUser.id);
  }

  res.json({ messages });
});

apiRouter.post('/messages', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser) {
    return res.status(401).json({ error: 'احراز هویت نشده است.' });
  }

  const { content, isGroup, receiverId, projectId } = req.body;
  const requiredPerm = isGroup ? 'chat.group.send' : 'chat.direct.send';
  if (!hasPermission(currentUser, requiredPerm)) {
    return res.status(403).json({
      error: isGroup ? 'شما مجاز به ارسال پیام در تالار گروهی شورا نیستید.' : 'شما مجاز به ارسال پیام خصوصی نیستید.',
    });
  }
  if (!content || !content.trim()) {
    return res.status(400).json({ error: 'متن پیام خالی است.' });
  }

  const id = `msg-${randomUUID().substring(0, 8)}`;
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO messages (id, senderId, receiverId, isGroup, content, projectId, createdAt)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    currentUser.id,
    isGroup ? null : (receiverId || null),
    isGroup ? 1 : 0,
    content.trim(),
    projectId || null,
    now
  );

  const message = db.prepare(`
    SELECT m.*, u.name as senderName, u.avatar as senderAvatar, u.role as senderRole,
           pos.title as senderPosition, p.title as projectTitle
    FROM messages m
    JOIN users u ON m.senderId = u.id
    LEFT JOIN positions pos ON u.positionId = pos.id
    LEFT JOIN projects p ON m.projectId = p.id
    WHERE m.id = ?
  `).get(id);

  res.json({ success: true, message });
});

// --------------------------------------------------------------------------
// 9. DASHBOARD STATS
// --------------------------------------------------------------------------

apiRouter.get('/dashboard/stats', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser) {
    return res.status(401).json({ error: 'احراز هویت نشده است.' });
  }

  const totalProjects = (db.prepare('SELECT count(*) as count FROM projects').get() as any)?.count || 0;
  const totalCouncil = (db.prepare("SELECT count(*) as count FROM users WHERE role = 'COUNCIL'").get() as any)?.count || 0;
  const totalVotesCast = (db.prepare('SELECT count(*) as count FROM votes').get() as any)?.count || 0;
  const totalPositions = (db.prepare('SELECT count(*) as count FROM positions').get() as any)?.count || 0;
  const activeWorkflows = (db.prepare('SELECT count(*) as count FROM workflows').get() as any)?.count || 0;

  const approvedMajority = (db.prepare("SELECT count(*) as count FROM projects WHERE majorityResult = 'APPROVED'").get() as any)?.count || 0;
  const revisionMajority = (db.prepare("SELECT count(*) as count FROM projects WHERE majorityResult = 'NEEDS_REVISION'").get() as any)?.count || 0;
  const rejectedMajority = (db.prepare("SELECT count(*) as count FROM projects WHERE majorityResult = 'REJECTED'").get() as any)?.count || 0;
  const pendingMajority = (db.prepare("SELECT count(*) as count FROM projects WHERE majorityResult = 'PENDING' OR majorityResult = 'TIED'").get() as any)?.count || 0;

  let userPendingCount = 0;
  if (hasPermission(currentUser, 'voting.cast') && hasPermission(currentUser, ['projects.view', 'projects.cartable.view', 'project_list.view'])) {
    const unvoted = db.prepare(`
      SELECT count(*) as count FROM projects p
      WHERE NOT EXISTS (SELECT 1 FROM votes v WHERE v.projectId = p.id AND v.userId = ?)
    `).get(currentUser.id) as any;
    userPendingCount = unvoted?.count || 0;
  }

  res.json({
    totalProjects,
    totalCouncil,
    totalVotesCast,
    approvedMajority,
    revisionMajority,
    rejectedMajority,
    pendingMajority,
    userPendingCount,
    totalPositions,
    activeWorkflows,
  });
});

// --------------------------------------------------------------------------
// 9. SYSTEM SETTINGS (تنظیمات سامانه و مهلت ارزیابی)
// --------------------------------------------------------------------------

apiRouter.get('/settings', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser) {
    return res.status(401).json({ error: 'احراز هویت نشده است.' });
  }

  const canSeeSensitiveSettings = hasPermission(currentUser, ['settings.view', 'settings.edit', 'sms.rules.view', 'sms.rules.create', 'sms.rules.edit']);
  const list = db.prepare('SELECT key, value, description, updatedAt FROM system_settings').all() as any[];
  const settings: Record<string, string> = {};
  for (const item of list) {
    if (!canSeeSensitiveSettings && item.key === 'sms_api_key') {
      continue;
    }
    settings[item.key] = item.value;
  }

  res.json({ settings, list: canSeeSensitiveSettings ? list : list.filter((i) => i.key !== 'sms_api_key') });
});

apiRouter.put('/settings', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, ['settings.edit', 'sms.rules.edit'])) {
    return res.status(403).json({ error: 'دسترسی غیرمجاز: شما مجوز ویرایش تنظیمات سامانه را ندارید.' });
  }

  const { settings } = req.body;
  if (!settings || typeof settings !== 'object') {
    return res.status(400).json({ error: 'داده‌های ارسالی تنظیمات نامعتبر است.' });
  }

  const now = new Date().toISOString();
  const updateStmt = db.prepare(`
    INSERT INTO system_settings (key, value, updatedAt)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updatedAt = excluded.updatedAt
  `);

  const tx = db.transaction(() => {
    for (const [key, val] of Object.entries(settings)) {
      if (key === 'auth_login_mode') {
        const cleanMode =
          val === 'USERNAME_ONLY' || val === 'MOBILE_ONLY' || val === 'BOTH'
            ? val
            : 'BOTH';
        updateStmt.run(key, cleanMode, now);
        continue;
      }
      if (key === 'default_user_group_ids') {
        let parsed: any = [];
        if (Array.isArray(val)) {
          parsed = val;
        } else if (typeof val === 'string') {
          try {
            parsed = JSON.parse(val);
          } catch {
            parsed = [];
          }
        }
        const cleanIds = Array.isArray(parsed)
          ? Array.from(new Set(parsed.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim())))
          : [];
        updateStmt.run(key, JSON.stringify(cleanIds), now);
        continue;
      }
      updateStmt.run(key, String(val), now);
    }
  });
  tx();

  const updatedList = db.prepare('SELECT key, value, description, updatedAt FROM system_settings').all() as any[];
  const updatedSettings: Record<string, string> = {};
  for (const item of updatedList) {
    updatedSettings[item.key] = item.value;
  }

  res.json({ success: true, settings: updatedSettings, list: updatedList });
});

// --------------------------------------------------------------------------
// 10. PUBLIC SETTINGS & LOGIN BRANDING (قابل دسترسی برای عموم و صفحه لاگین)
// --------------------------------------------------------------------------

apiRouter.get('/system/public-settings', (req: Request, res: Response) => {
  const list = db.prepare(`
    SELECT key, value FROM system_settings 
    WHERE key IN ('login_title', 'login_subtitle', 'login_logo_url', 'max_file_size_mb', 'auth_login_mode')
  `).all() as any[];
  const settings: Record<string, string> = {
    login_title: 'شورای تولید و ارزیابی',
    login_subtitle: 'سامانه جامع کارتابل مصوبات و مدیریت طرح‌ها',
    login_logo_url: '',
    max_file_size_mb: '1024',
    auth_login_mode: 'BOTH',
  };
  for (const item of list) {
    settings[item.key] = item.value;
  }
  const authMode =
    settings.auth_login_mode === 'USERNAME_ONLY' || settings.auth_login_mode === 'MOBILE_ONLY'
      ? settings.auth_login_mode
      : 'BOTH';
  settings.auth_login_mode = authMode;

  res.json({
    settings,
    ...settings,
    login_title: settings.login_title,
    login_subtitle: settings.login_subtitle,
    login_logo_url: settings.login_logo_url || null,
    auth_login_mode: authMode,
  });
});

// Upload login logo image
apiRouter.post('/system/upload-logo', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'settings.edit')) {
    return res.status(403).json({ error: 'شما مجوز تغییر لوگو و ظاهر سامانه را ندارید.' });
  }

  const { logoData, fileName } = req.body;
  if (!logoData || typeof logoData !== 'string') {
    return res.status(400).json({ error: 'تصویر ارسالی نامعتبر است.' });
  }

  try {
    let logoUrl = logoData;
    // If it's a data URI (base64), save to uploads directory
    if (logoData.startsWith('data:image')) {
      const extMatch = logoData.match(/^data:image\/([a-zA-Z0-9+]+);base64,/);
      const ext = extMatch ? extMatch[1].replace('svg+xml', 'svg') : 'png';
      const base64Content = logoData.replace(/^data:image\/[a-zA-Z0-9+]+;base64,/, '');
      const buffer = Buffer.from(base64Content, 'base64');
      
      const fileId = `logo_${Date.now()}.${ext}`;
      const filePath = path.resolve(uploadsDir, fileId);
      fs.writeFileSync(filePath, buffer);
      logoUrl = `/api/system/logo?t=${Date.now()}`;
      
      // Update system settings
      db.prepare(`
        INSERT INTO system_settings (key, value, updatedAt)
        VALUES ('login_logo_url', ?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updatedAt = excluded.updatedAt
      `).run(logoUrl, new Date().toISOString());

      db.prepare(`
        INSERT INTO system_settings (key, value, updatedAt)
        VALUES ('login_logo_path', ?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updatedAt = excluded.updatedAt
      `).run(fileId, new Date().toISOString());
    } else {
      db.prepare(`
        INSERT INTO system_settings (key, value, updatedAt)
        VALUES ('login_logo_url', ?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updatedAt = excluded.updatedAt
      `).run(logoUrl, new Date().toISOString());
    }

    res.json({ success: true, logoUrl });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'خطا در بارگذاری لوگو' });
  }
});

// Serve current logo image
apiRouter.get('/system/logo', (req: Request, res: Response) => {
  const logoPathSetting = db.prepare("SELECT value FROM system_settings WHERE key = 'login_logo_path'").get() as any;
  if (logoPathSetting && logoPathSetting.value) {
    const fullPath = path.resolve(uploadsDir, logoPathSetting.value);
    if (fs.existsSync(fullPath)) {
      const ext = path.extname(fullPath).toLowerCase();
      const mimeTypes: Record<string, string> = {
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.svg': 'image/svg+xml',
        '.webp': 'image/webp',
        '.ico': 'image/x-icon',
      };
      res.setHeader('Content-Type', mimeTypes[ext] || 'application/octet-stream');
      return res.sendFile(fullPath);
    }
  }

  // Fallback to data url if stored directly
  const logoUrlSetting = db.prepare("SELECT value FROM system_settings WHERE key = 'login_logo_url'").get() as any;
  if (logoUrlSetting?.value && logoUrlSetting.value.startsWith('data:image')) {
    const match = logoUrlSetting.value.match(/^data:([^;]+);base64,(.+)$/);
    if (match) {
      res.setHeader('Content-Type', match[1]);
      return res.send(Buffer.from(match[2], 'base64'));
    }
  }

  res.status(404).send('Logo not found');
});

// --------------------------------------------------------------------------
// 11. SMS GATEWAY & TRIGGER RULES (وب‌سرویس و شرط‌های ارسال پیامک)
// --------------------------------------------------------------------------

// Get all SMS rules
apiRouter.get('/sms/rules', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser) return res.status(401).json({ error: 'احراز هویت نشده است.' });
  if (!hasPermission(currentUser, ['sms.rules.view', 'sms.rules.create', 'sms.rules.edit', 'sms.rules.delete', 'settings.view'])) {
    return res.status(403).json({ error: 'شما مجوز مشاهده شرط‌های پیامک را ندارید.' });
  }

  const rawRules = db.prepare('SELECT * FROM sms_rules ORDER BY createdAt DESC').all() as any[];
  const rules = rawRules.map((r) => {
    let targetPositionIds: string[] = [];
    let actorPositionIds: string[] = [];
    let actorUserIds: string[] = [];
    let customNumbers: string[] = [];

    try { targetPositionIds = JSON.parse(r.targetPositionIds || '[]'); } catch (e) {}
    try { actorPositionIds = JSON.parse(r.actorPositionIds || '[]'); } catch (e) {}
    try { actorUserIds = JSON.parse(r.actorUserIds || '[]'); } catch (e) {}
    if (r.customPhones) {
      customNumbers = r.customPhones.split(/[,;\n\s]+/).map((s: string) => s.trim()).filter((s: string) => s.length >= 10);
    }

    return {
      ...r,
      title: r.title || r.description || 'شرط ارسال پیامک',
      event: r.eventType,
      target: r.targetType,
      template: r.messageTemplate,
      actorPositionIds,
      actorUserIds,
      targetPositionIds,
      targetCustomNumbers: customNumbers,
      enabled: Boolean(r.enabled),
    };
  });

  res.json({ rules });
});

// Create SMS rule
apiRouter.post('/sms/rules', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'sms.rules.create')) {
    return res.status(403).json({ error: 'شما مجوز ثبت شرط پیامک جدید را ندارید.' });
  }

  const {
    title,
    description,
    event,
    eventType,
    target,
    targetType,
    actorPositionIds,
    actorUserIds,
    targetPositionIds,
    targetCustomNumbers,
    customPhones,
    template,
    messageTemplate,
    enabled,
  } = req.body;

  const finalTitle = (title || description || '').trim() || 'شرط ارسال پیامک';
  const finalEvent = eventType || event;
  const finalTarget = targetType || target || 'ALL_COUNCIL';
  const rawTemplate = (messageTemplate || template || '').trim();

  if (!rawTemplate) {
    return res.status(400).json({ error: 'متن قالب پیامک الزامی است.' });
  }
  const finalTemplate = appendSmsCancelFooter(rawTemplate);
  if (!finalEvent) {
    return res.status(400).json({ error: 'انتخاب نوع رویداد فعال‌ساز الزامی است.' });
  }

  // Handle custom phones array or string
  let cleanPhones = '';
  if (Array.isArray(targetCustomNumbers) && targetCustomNumbers.length > 0) {
    cleanPhones = targetCustomNumbers.join(', ');
  } else if (customPhones) {
    cleanPhones = String(customPhones).trim();
  }

  const id = `rule-${randomUUID().substring(0, 8)}`;
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO sms_rules (
      id, title, eventType, targetType, actorPositionIds, actorUserIds,
      targetPositionIds, customPhones, messageTemplate, description, enabled, createdAt, updatedAt
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    finalTitle,
    finalEvent,
    finalTarget,
    JSON.stringify(actorPositionIds || []),
    JSON.stringify(actorUserIds || []),
    JSON.stringify(targetPositionIds || []),
    cleanPhones,
    finalTemplate,
    description?.trim() || finalTitle,
    enabled === false ? 0 : 1,
    now,
    now
  );

  res.json({ success: true, ruleId: id });
});

// Update SMS rule
apiRouter.put('/sms/rules/:id', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'sms.rules.edit')) {
    return res.status(403).json({ error: 'شما مجوز ویرایش شرط پیامک را ندارید.' });
  }

  const { id } = req.params;
  const {
    title,
    description,
    event,
    eventType,
    target,
    targetType,
    actorPositionIds,
    actorUserIds,
    targetPositionIds,
    targetCustomNumbers,
    customPhones,
    template,
    messageTemplate,
    enabled,
  } = req.body;

  const now = new Date().toISOString();
  const finalTitle = title !== undefined ? title.trim() : (description ? description.trim() : null);
  const finalEvent = eventType || event || null;
  const finalTarget = targetType || target || null;
  const rawTemplate = messageTemplate !== undefined ? messageTemplate.trim() : (template !== undefined ? template.trim() : null);
  const finalTemplate = rawTemplate !== null && rawTemplate !== '' ? appendSmsCancelFooter(rawTemplate) : rawTemplate;

  let cleanPhones: string | null = null;
  if (targetCustomNumbers !== undefined) {
    cleanPhones = Array.isArray(targetCustomNumbers) ? targetCustomNumbers.join(', ') : String(targetCustomNumbers);
  } else if (customPhones !== undefined) {
    cleanPhones = String(customPhones);
  }

  db.prepare(`
    UPDATE sms_rules
    SET title = COALESCE(?, title),
        eventType = COALESCE(?, eventType),
        targetType = COALESCE(?, targetType),
        actorPositionIds = COALESCE(?, actorPositionIds),
        actorUserIds = COALESCE(?, actorUserIds),
        targetPositionIds = COALESCE(?, targetPositionIds),
        customPhones = COALESCE(?, customPhones),
        messageTemplate = COALESCE(?, messageTemplate),
        description = COALESCE(?, description),
        enabled = COALESCE(?, enabled),
        updatedAt = ?
    WHERE id = ?
  `).run(
    finalTitle,
    finalEvent,
    finalTarget,
    actorPositionIds !== undefined ? JSON.stringify(actorPositionIds) : null,
    actorUserIds !== undefined ? JSON.stringify(actorUserIds) : null,
    targetPositionIds !== undefined ? JSON.stringify(targetPositionIds) : null,
    cleanPhones,
    finalTemplate,
    description !== undefined ? description.trim() : null,
    enabled !== undefined ? (enabled ? 1 : 0) : null,
    now,
    id
  );

  res.json({ success: true });
});

// Toggle rule active/inactive
apiRouter.post('/sms/rules/:id/toggle', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'sms.rules.edit')) {
    return res.status(403).json({ error: 'دسترسی غیرمجاز برای تغییر وضعیت شرط پیامک.' });
  }

  const { id } = req.params;
  const rule = db.prepare('SELECT enabled FROM sms_rules WHERE id = ?').get(id) as any;
  if (!rule) return res.status(404).json({ error: 'شرط مورد نظر یافت نشد.' });

  const newStatus = rule.enabled ? 0 : 1;
  db.prepare('UPDATE sms_rules SET enabled = ?, updatedAt = ? WHERE id = ?').run(
    newStatus,
    new Date().toISOString(),
    id
  );

  res.json({ success: true, enabled: Boolean(newStatus) });
});

// Delete SMS rule
apiRouter.delete('/sms/rules/:id', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'sms.rules.delete')) {
    return res.status(403).json({ error: 'شما مجوز حذف شرط پیامک را ندارید.' });
  }

  const { id } = req.params;
  db.prepare('DELETE FROM sms_rules WHERE id = ?').run(id);
  res.json({ success: true });
});

// Send test SMS
apiRouter.post('/sms/send-test', async (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, ['sms.rules.create', 'sms.rules.edit'])) {
    return res.status(403).json({ error: 'شما مجوز ارسال پیامک تستی را ندارید.' });
  }

  const { phone, message } = req.body;
  if (!phone || !phone.trim()) {
    return res.status(400).json({ error: 'شماره تلفن همراه الزامی است.' });
  }

  const cleanPhone = phone.trim();
  const testMsg = appendSmsCancelFooter(
    message?.trim() || `پیامک تستی از سامانه کارتابل و مصوبات شورا.\nزمان: ${new Date().toLocaleTimeString('fa-IR')}`
  );

  const settingRows = db.prepare("SELECT key, value FROM system_settings WHERE key LIKE 'sms_%'").all() as any[];
  const settings: Record<string, string> = {};
  for (const row of settingRows) {
    settings[row.key] = row.value;
  }

  const result = await sendSmsViaProvider(cleanPhone, testMsg, settings);

  // Log in sms_logs
  const logId = `sms-${randomUUID().substring(0, 8)}`;
  const logStatus = result.timedOut
    ? 'TIMEOUT'
    : result.success
    ? result.simulated
      ? 'SIMULATED'
      : 'SENT'
    : 'FAILED';
  db.prepare(`
    INSERT INTO sms_logs (id, ruleId, recipientPhone, recipientName, message, eventType, status, providerResponse, sentAt)
    VALUES (?, NULL, ?, ?, ?, 'TEST_SMS', ?, ?, ?)
  `).run(
    logId,
    cleanPhone,
    currentUser.name,
    testMsg,
    logStatus,
    result.providerResponse,
    new Date().toISOString()
  );

  res.json({
    success: result.success,
    simulated: result.simulated,
    timedOut: Boolean(result.timedOut),
    messageId: result.messageId || null,
    cost: result.cost ?? null,
    statusCode: result.statusCode ?? null,
    errorMessage: result.errorMessage || null,
    message: result.providerResponse,
  });
});

// Get SMS logs
apiRouter.get('/sms/logs', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, ['sms.rules.view', 'sms.rules.create', 'sms.rules.edit'])) {
    return res.status(403).json({ error: 'دسترسی غیرمجاز به لاگ پیامک‌ها.' });
  }

  const logs = db.prepare('SELECT * FROM sms_logs ORDER BY sentAt DESC LIMIT 100').all() as any[];
  res.json({ logs });
});

// Dedicated Interactive SMS Diagnostic & Test Endpoint
apiRouter.post('/sms/test-direct', async (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser) {
    return res.status(401).json({ error: 'ابتدا وارد سامانه شوید.' });
  }
  if (
    currentUser.role !== 'ADMIN' &&
    !hasPermission(currentUser, ['settings.view', 'settings.edit', 'sms.rules.view', 'sms.rules.create', 'sms.rules.edit'])
  ) {
    return res.status(403).json({ error: 'دسترسی غیرمجاز برای تست مستقیم وب‌سرویس پیامک.' });
  }

  const { provider, apiKey, senderNumber, phone, message, method } = req.body;

  if (!phone || !phone.trim()) {
    return res.status(400).json({ error: 'شماره گیرنده الزامی است.' });
  }

  const cleanPhone = phone.trim();
  const cleanKey = (apiKey || '').trim();
  const cleanSender = (senderNumber || '').trim();
  const testMessage = appendSmsCancelFooter((message || '').trim() || 'تست ارسال پیامک از سامانه شورای ارزیابی');

  let serverOutboundIp = 'نامشخص';
  try {
    const ipRes = await fetch('https://api.ipify.org?format=json', { signal: AbortSignal.timeout(2000) }).then((r) => r.json());
    if (ipRes?.ip) serverOutboundIp = ipRes.ip;
  } catch (e) {}

  const diagnostics: Record<string, any> = {
    provider: provider || 'ghasedak',
    phone: cleanPhone,
    senderNumber: cleanSender,
    hasApiKey: Boolean(cleanKey),
    apiKeyLength: cleanKey.length,
    serverOutboundIp,
    requestedAt: new Date().toISOString(),
  };

  try {
    if (provider === 'ghasedak') {
      const results: any[] = [];

      // ۱. ارسال تکی به یک نفر: api.ghasedaksms.com/v2/sms/send/simple
      if (!method || method === 'simple' || method === 'all') {
        try {
          const paramsSimple: Record<string, string> = {
            message: testMessage,
            receptor: cleanPhone.split(/[,;\s]+/)[0] || cleanPhone,
          };
          if (cleanSender && cleanSender !== '10008585' && cleanSender !== 'default') {
            paramsSimple.linenumber = cleanSender;
            paramsSimple.sender = cleanSender;
          }

          const startSimple = Date.now();
          const { res: resSimple, rawText: textSimple } = await fetchTextWithTimeout(
            'https://api.ghasedaksms.com/v2/sms/send/simple',
            {
              method: 'POST',
              headers: {
                'apikey': cleanKey,
                'Content-Type': 'application/x-www-form-urlencoded',
                'cache-control': 'no-cache',
              },
              body: new URLSearchParams(paramsSimple).toString(),
            }
          );
          const timeSimple = Date.now() - startSimple;
          const evalSimple = evaluateGhasedakResponse(resSimple.ok, resSimple.status, textSimple);

          results.push({
            endpoint: 'https://api.ghasedaksms.com/v2/sms/send/simple',
            name: '۱. ارسال تکی به یک نفر (send/simple)',
            status: resSimple.status,
            statusText: resSimple.statusText,
            durationMs: timeSimple,
            headersSent: {
              'apikey': cleanKey ? `${cleanKey.slice(0, 4)}...${cleanKey.slice(-4)}` : '(none)',
              'Content-Type': 'application/x-www-form-urlencoded',
              'cache-control': 'no-cache',
            },
            payloadSent: paramsSimple,
            responseBody: evalSimple.data || textSimple,
            isSuccess: evalSimple.success,
            timedOut: false,
            statusCodeNum: evalSimple.statusCodeNum,
            messageId: evalSimple.messageId,
            cost: evalSimple.cost,
            hasExplicitError: evalSimple.hasExplicitError,
            hasExplicitSuccess: evalSimple.hasExplicitSuccess,
            errorMessage: evalSimple.errorMessage,
          });
        } catch (err: any) {
          const timedOut = isAbortOrTimeoutError(err);
          results.push({
            endpoint: 'https://api.ghasedaksms.com/v2/sms/send/simple',
            name: '۱. ارسال تکی به یک نفر (send/simple)',
            isSuccess: false,
            timedOut,
            error: timedOut
              ? 'اتصال به سرور قاصدک پس از ۲۰ ثانیه قطع شد (Timeout)'
              : err.message,
          });
        }
      }

      // ۲. ارسال گروهی: api.ghasedaksms.com/v2/sms/send/bulk2
      if (!method || method === 'bulk2' || method === 'all') {
        try {
          const paramsBulk2: Record<string, string> = {
            message: testMessage,
            receptor: cleanPhone,
          };
          if (cleanSender && cleanSender !== '10008585' && cleanSender !== 'default') {
            paramsBulk2.sender = cleanSender;
            paramsBulk2.linenumber = cleanSender;
          }

          const startB2 = Date.now();
          const { res: resB2, rawText: textB2 } = await fetchTextWithTimeout(
            'https://api.ghasedaksms.com/v2/sms/send/bulk2',
            {
              method: 'POST',
              headers: {
                'apikey': cleanKey,
                'Content-Type': 'application/x-www-form-urlencoded',
                'cache-control': 'no-cache',
              },
              body: new URLSearchParams(paramsBulk2).toString(),
            }
          );
          const timeB2 = Date.now() - startB2;
          const evalB2 = evaluateGhasedakResponse(resB2.ok, resB2.status, textB2);

          results.push({
            endpoint: 'https://api.ghasedaksms.com/v2/sms/send/bulk2',
            name: '۲. ارسال گروهی (send/bulk2)',
            status: resB2.status,
            statusText: resB2.statusText,
            durationMs: timeB2,
            headersSent: {
              'apikey': cleanKey ? `${cleanKey.slice(0, 4)}...${cleanKey.slice(-4)}` : '(none)',
              'Content-Type': 'application/x-www-form-urlencoded',
              'cache-control': 'no-cache',
            },
            payloadSent: paramsBulk2,
            responseBody: evalB2.data || textB2,
            isSuccess: evalB2.success,
            timedOut: false,
            statusCodeNum: evalB2.statusCodeNum,
            messageId: evalB2.messageId,
            cost: evalB2.cost,
            hasExplicitError: evalB2.hasExplicitError,
            hasExplicitSuccess: evalB2.hasExplicitSuccess,
            errorMessage: evalB2.errorMessage,
          });
        } catch (err: any) {
          const timedOut = isAbortOrTimeoutError(err);
          results.push({
            endpoint: 'https://api.ghasedaksms.com/v2/sms/send/bulk2',
            name: '۲. ارسال گروهی (send/bulk2)',
            isSuccess: false,
            timedOut,
            error: timedOut
              ? 'اتصال به سرور قاصدک پس از ۲۰ ثانیه قطع شد (Timeout)'
              : err.message,
          });
        }
      }

      return res.json({
        provider: 'ghasedak',
        diagnostics,
        attempts: results,
        overallSuccess: results.some(r => r.isSuccess),
      });
    }

    // Fallback standard provider
    const settings: Record<string, string> = {
      sms_provider: provider || 'ghasedak',
      sms_api_key: cleanKey,
      sms_sender_number: cleanSender,
    };
    const standardResult = await sendSmsViaProvider(cleanPhone, testMessage, settings);
    return res.json({
      provider,
      diagnostics,
      standardResult,
      overallSuccess: standardResult.success,
    });
  } catch (globalErr: any) {
    return res.status(500).json({
      error: globalErr.message,
      diagnostics,
    });
  }
});

// --------------------------------------------------------------------------
// 11. REAL-TIME & IN-CARTABLE WORKFLOW NOTIFICATIONS (پوش نوتیفیکیشن و اعلان کارتابل)
// --------------------------------------------------------------------------

apiRouter.get('/notifications/stream', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser) {
    return res.status(401).json({ error: 'احراز هویت نشده است.' });
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  res.write(`event: connected\ndata: ${JSON.stringify({ userId: currentUser.id, connectedAt: new Date().toISOString() })}\n\n`);

  registerNotificationClient(currentUser.id, res);

  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(heartbeat);
      unregisterNotificationClient(currentUser.id, res);
    }
  }, 25000);

  req.on('close', () => {
    clearInterval(heartbeat);
    unregisterNotificationClient(currentUser.id, res);
  });
});

apiRouter.get('/notifications', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser) {
    return res.status(401).json({ error: 'احراز هویت نشده است.' });
  }

  const rows = db.prepare(`
    SELECT n.*, p.title as projectTitle, p.code as projectCode, p.workflowTrackingCode as workflowTrackingCode
    FROM user_notifications n
    LEFT JOIN projects p ON n.projectId = p.id
    WHERE n.userId = ? AND n.isDismissed = 0
    ORDER BY n.createdAt DESC
    LIMIT 100
  `).all(currentUser.id) as any[];

  const notifications = rows.map((r) => ({
    ...r,
    isRead: Boolean(r.isRead),
    isDismissed: Boolean(r.isDismissed),
    pushDelivered: Boolean(r.pushDelivered),
  }));

  res.json({ notifications });
});

apiRouter.post('/notifications/:id/read', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser) {
    return res.status(401).json({ error: 'احراز هویت نشده است.' });
  }
  const { id } = req.params;
  db.prepare('UPDATE user_notifications SET isRead = 1 WHERE id = ? AND userId = ?').run(id, currentUser.id);
  res.json({ success: true });
});

apiRouter.post('/notifications/:id/dismiss', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser) {
    return res.status(401).json({ error: 'احراز هویت نشده است.' });
  }
  const { id } = req.params;
  db.prepare('UPDATE user_notifications SET isDismissed = 1, isRead = 1 WHERE id = ? AND userId = ?').run(id, currentUser.id);
  res.json({ success: true });
});

apiRouter.post('/notifications/read-all', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser) {
    return res.status(401).json({ error: 'احراز هویت نشده است.' });
  }
  db.prepare("UPDATE user_notifications SET isRead = 1 WHERE userId = ? AND channel = 'PUSH'").run(currentUser.id);
  res.json({ success: true });
});

apiRouter.post('/notifications/mark-push-delivered', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser) {
    return res.status(401).json({ error: 'احراز هویت نشده است.' });
  }
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter((x: any) => typeof x === 'string' && x.trim()) : [];
  if (ids.length > 0) {
    const placeholders = ids.map(() => '?').join(',');
    db.prepare(`UPDATE user_notifications SET pushDelivered = 1 WHERE userId = ? AND id IN (${placeholders})`).run(
      currentUser.id,
      ...ids
    );
  }
  res.json({ success: true });
});

// --------------------------------------------------------------------------
// 12. CUSTOM FORM BUILDER & FORM SUBMISSIONS (فرم‌ساز و فرم‌های ثبت‌شده با گردش کار)
// --------------------------------------------------------------------------

const ALLOWED_FORM_FIELD_TYPES = new Set([
  'text',
  'textarea',
  'number',
  'currency',
  'date',
  'file',
  'checkbox',
  'select',
  'multiselect',
  'entity',
  'entity_select',
  'entity_multiselect',
]);

function normalizeFormFieldsInput(rawFields: any): Array<Record<string, any>> {
  if (!Array.isArray(rawFields)) return [];
  const normalized: Array<Record<string, any>> = [];
  rawFields.forEach((f, idx) => {
    if (!f || typeof f !== 'object') return;
    const label = String(f.label || '').trim();
    if (!label) return;
    const rawType = String(f.fieldType || f.type || 'text').trim();
    const resolvedType = ALLOWED_FORM_FIELD_TYPES.has(rawType) ? rawType : 'text';
    const id = String(f.id || '').trim() || `fld-${randomUUID().substring(0, 8)}`;
    const key = String(f.key || '').trim() || id;
    const options = Array.isArray(f.options)
      ? f.options.map((o: any) => String(o || '').trim()).filter(Boolean)
      : [];
    const entityDisplayFieldIds = Array.isArray(f.entityDisplayFieldIds)
      ? f.entityDisplayFieldIds.map((x: any) => String(x || '').trim()).filter(Boolean)
      : undefined;
    const orderVal =
      typeof f.orderIndex === 'number' && Number.isFinite(f.orderIndex)
        ? f.orderIndex
        : typeof f.order === 'number' && Number.isFinite(f.order)
        ? f.order
        : idx + 1;
    const entityId = typeof f.entityId === 'string' && f.entityId.trim() ? f.entityId.trim() : undefined;
    const entityTitle =
      entityId && typeof f.entityTitle === 'string' && f.entityTitle.trim()
        ? f.entityTitle.trim()
        : undefined;
    normalized.push({
      id,
      key,
      label,
      fieldType: resolvedType,
      type: resolvedType,
      unit: typeof f.unit === 'string' ? f.unit.trim() : '',
      required: Boolean(f.required),
      placeholder: typeof f.placeholder === 'string' ? f.placeholder.trim() : '',
      options,
      entityId,
      entityTitle,
      entityDisplayFieldIds,
      orderIndex: orderVal,
      order: orderVal,
    });
  });
  return normalized.sort((a, b) => (a.orderIndex ?? a.order) - (b.orderIndex ?? b.order));
}

function formatCustomFormRow(row: any) {
  let fields: any[] = [];
  try {
    const parsed = JSON.parse(row.fieldsJson || '[]');
    if (Array.isArray(parsed)) {
      fields = parsed.map((f: any, idx: number) => {
        const ft = String(f?.fieldType || f?.type || 'text').trim();
        const resolvedType = ALLOWED_FORM_FIELD_TYPES.has(ft) ? ft : 'text';
        const ord =
          typeof f?.orderIndex === 'number' && Number.isFinite(f.orderIndex)
            ? f.orderIndex
            : typeof f?.order === 'number' && Number.isFinite(f.order)
            ? f.order
            : idx + 1;
        return {
          ...f,
          id: f?.id || `fld-${idx + 1}`,
          key: f?.key || f?.id || `fld-${idx + 1}`,
          fieldType: resolvedType,
          type: resolvedType,
          unit: typeof f?.unit === 'string' ? f.unit : '',
          orderIndex: ord,
          order: ord,
        };
      });
    }
  } catch (e) {
    fields = [];
  }
  return {
    id: row.id,
    title: row.title,
    description: row.description || '',
    codePrefix: row.codePrefix || 'FRM',
    titleLabel: row.titleLabel || 'عنوان فرم',
    defaultWorkflowId: row.defaultWorkflowId || null,
    defaultWorkflowTitle: row.defaultWorkflowTitle || '',
    allowWorkflowSelect: Boolean(row.allowWorkflowSelect),
    showLocation: Boolean(row.showLocation),
    showDeadline: Boolean(row.showDeadline),
    showBudget: Boolean(row.showBudget),
    showAttachments: Boolean(row.showAttachments),
    isActive: row.isActive === undefined || row.isActive === null ? true : Boolean(row.isActive),
    fields,
    createdById: row.createdById || null,
    creatorName: row.creatorName || '',
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function validateFormSubmissionRequirements(
  formFields: Array<Record<string, any>>,
  requirements: Record<string, any>
): string | null {
  for (const field of formFields) {
    if (!field?.required) continue;
    const entry = requirements?.[field.id];
    const val = entry && typeof entry === 'object' && 'value' in entry ? entry.value : entry;
    const fType = field.fieldType || field.type || 'text';
    switch (fType) {
      case 'checkbox':
        if (val !== true) {
          return `تکمیل / تیک زدن فیلد الزامی «${field.label}» ضروری است.`;
        }
        break;
      case 'number':
      case 'currency': {
        if (val === undefined || val === null || String(val).trim() === '' || Number.isNaN(Number(val))) {
          return `وارد کردن مقدار عددی معتبر برای فیلد الزامی «${field.label}» ضروری است.`;
        }
        break;
      }
      case 'multiselect':
        if (!Array.isArray(val) || val.length === 0) {
          return `انتخاب حداقل یک گزینه برای فیلد الزامی «${field.label}» ضروری است.`;
        }
        break;
      case 'file':
        if (!val || typeof val !== 'object' || (!val.fileId && !val.id && !val.fileName)) {
          return `بارگذاری فایل برای فیلد الزامی «${field.label}» ضروری است.`;
        }
        break;
      case 'entity':
      case 'entity_select':
        if (!val || (typeof val === 'object' && !val.recordId && !val.displayLabel) || (typeof val === 'string' && !val.trim())) {
          return `انتخاب رکورد موجودیت برای فیلد الزامی «${field.label}» ضروری است.`;
        }
        break;
      case 'entity_multiselect':
        if (!val || !Array.isArray(val.recordIds) || val.recordIds.length === 0) {
          return `انتخاب حداقل یک رکورد موجودیت برای فیلد الزامی «${field.label}» ضروری است.`;
        }
        break;
      default:
        if (val === undefined || val === null || String(val).trim() === '') {
          return `تکمیل فیلد الزامی «${field.label}» ضروری است.`;
        }
        break;
    }
  }
  return null;
}

// List custom form definitions
apiRouter.get('/forms', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !canAccessFormsWorkspace(currentUser)) {
    return res.status(403).json({ error: 'شما مجوز مشاهده فرم‌ها را ندارید.' });
  }

  const canManageTemplates = hasPermission(currentUser, 'forms.manage');
  const canCreateTemplates = hasPermission(currentUser, 'forms.create');
  const includeInactive =
    req.query.includeInactive === '1' && (canManageTemplates || canCreateTemplates);

  const rows = db
    .prepare(
      `SELECT f.*, w.title as defaultWorkflowTitle, u.name as creatorName
       FROM custom_forms f
       LEFT JOIN workflows w ON f.defaultWorkflowId = w.id
       LEFT JOIN users u ON f.createdById = u.id
       ${includeInactive ? '' : 'WHERE f.isActive = 1'}
       ORDER BY f.createdAt DESC`
    )
    .all() as any[];

  const allowedFormIds = getUserAllowedFormIds(currentUser);
  const isFullTemplatesViewer =
    currentUser.role === 'ADMIN' ||
    canManageTemplates ||
    hasPermission(currentUser, 'project_list.view');

  const filteredRows = isFullTemplatesViewer
    ? rows
    : rows.filter((r) => {
        const isOwnCreated = Boolean(canCreateTemplates && r.createdById === currentUser.id);
        if (allowedFormIds !== null) {
          return allowedFormIds.has(r.id) || (includeInactive && isOwnCreated);
        }
        if (canCreateTemplates && !hasPermission(currentUser, ['forms.submit', 'forms.view', 'forms.view_all', 'forms.edit', 'forms.delete'])) {
          return isOwnCreated;
        }
        if (r.isActive === 0) {
          return includeInactive && isOwnCreated;
        }
        return true;
      });

  res.json({ forms: filteredRows.map(formatCustomFormRow) });
});

// Create a custom form definition
apiRouter.post('/forms', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, ['forms.create', 'forms.manage'])) {
    return res.status(403).json({ error: 'شما مجوز ایجاد فرم جدید را ندارید.' });
  }

  const {
    title,
    description,
    codePrefix,
    titleLabel,
    defaultWorkflowId,
    allowWorkflowSelect,
    showLocation,
    showDeadline,
    showBudget,
    showAttachments,
    isActive,
    fields,
  } = req.body || {};

  const cleanTitle = typeof title === 'string' ? title.trim() : '';
  if (!cleanTitle) {
    return res.status(400).json({ error: 'نام یا عنوان فرم الزامی است.' });
  }

  let resolvedWorkflowId: string | null =
    typeof defaultWorkflowId === 'string' && defaultWorkflowId.trim() ? defaultWorkflowId.trim() : null;
  if (resolvedWorkflowId) {
    const wfExists = db.prepare('SELECT id FROM workflows WHERE id = ?').get(resolvedWorkflowId);
    if (!wfExists) {
      return res.status(400).json({ error: 'گردش کار پیش‌فرض انتخاب‌شده یافت نشد.' });
    }
  }

  const normalizedFields = normalizeFormFieldsInput(fields);
  const cleanCodePrefix =
    typeof codePrefix === 'string' && codePrefix.trim()
      ? codePrefix.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 12) || 'FRM'
      : 'FRM';
  const cleanTitleLabel =
    typeof titleLabel === 'string' && titleLabel.trim() ? titleLabel.trim() : 'عنوان فرم';

  const id = `frm-${randomUUID().substring(0, 8)}`;
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO custom_forms (
      id, title, description, codePrefix, titleLabel, defaultWorkflowId, allowWorkflowSelect,
      showLocation, showDeadline, showBudget, showAttachments, isActive, fieldsJson, createdById, createdAt, updatedAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    cleanTitle,
    typeof description === 'string' ? description.trim() : '',
    cleanCodePrefix,
    cleanTitleLabel,
    resolvedWorkflowId,
    allowWorkflowSelect ? 1 : 0,
    showLocation ? 1 : 0,
    showDeadline ? 1 : 0,
    showBudget ? 1 : 0,
    showAttachments === true ? 1 : 0,
    isActive === false ? 0 : 1,
    JSON.stringify(normalizedFields),
    currentUser.id,
    now,
    now
  );

  // Sync per-form matrix permission entry (`form_access.<id>`)
  syncCustomFormPermission({ id, title: cleanTitle, isActive: isActive !== false });

  // If creator only holds forms.create with restricted specific_forms list, grant them access to the form they just created
  if (
    currentUser.role !== 'ADMIN' &&
    !hasPermission(currentUser, 'forms.manage') &&
    getUserSpecificFormIds(currentUser).length > 0
  ) {
    try {
      db.prepare('INSERT OR IGNORE INTO user_permissions (userId, permissionCode) VALUES (?, ?)').run(
        currentUser.id,
        `${FORM_ACCESS_PERMISSION_PREFIX}${id}`
      );
      db.prepare('INSERT OR IGNORE INTO user_permissions (userId, permissionCode) VALUES (?, ?)').run(
        currentUser.id,
        'specific_forms'
      );
    } catch {}
  }

  const created = db
    .prepare(
      `SELECT f.*, w.title as defaultWorkflowTitle, u.name as creatorName
       FROM custom_forms f
       LEFT JOIN workflows w ON f.defaultWorkflowId = w.id
       LEFT JOIN users u ON f.createdById = u.id
       WHERE f.id = ?`
    )
    .get(id);

  res.json({ success: true, form: formatCustomFormRow(created) });
});

// Update a custom form definition
apiRouter.put('/forms/:id', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, ['forms.manage', 'forms.create'])) {
    return res.status(403).json({ error: 'شما مجوز ویرایش ساختار فرم‌ساز را ندارید.' });
  }

  const { id } = req.params;
  const existing = db.prepare('SELECT * FROM custom_forms WHERE id = ?').get(id) as any;
  if (!existing) {
    return res.status(404).json({ error: 'فرم مورد نظر یافت نشد.' });
  }

  if (
    !hasPermission(currentUser, 'forms.manage') &&
    existing.createdById !== currentUser.id
  ) {
    return res.status(403).json({ error: 'شما فقط مجاز به ویرایش فرم‌هایی هستید که خودتان ایجاد کرده‌اید.' });
  }

  const {
    title,
    description,
    codePrefix,
    titleLabel,
    defaultWorkflowId,
    allowWorkflowSelect,
    showLocation,
    showDeadline,
    showBudget,
    showAttachments,
    isActive,
    fields,
  } = req.body || {};

  const cleanTitle = title !== undefined ? String(title || '').trim() : existing.title;
  if (!cleanTitle) {
    return res.status(400).json({ error: 'نام یا عنوان فرم الزامی است.' });
  }

  let resolvedWorkflowId: string | null =
    defaultWorkflowId !== undefined
      ? (typeof defaultWorkflowId === 'string' && defaultWorkflowId.trim() ? defaultWorkflowId.trim() : null)
      : existing.defaultWorkflowId;
  if (resolvedWorkflowId) {
    const wfExists = db.prepare('SELECT id FROM workflows WHERE id = ?').get(resolvedWorkflowId);
    if (!wfExists) {
      return res.status(400).json({ error: 'گردش کار پیش‌فرض انتخاب‌شده یافت نشد.' });
    }
  }

  const normalizedFields =
    fields !== undefined ? normalizeFormFieldsInput(fields) : JSON.parse(existing.fieldsJson || '[]');

  const cleanCodePrefix =
    codePrefix !== undefined
      ? String(codePrefix || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 12) || 'FRM'
      : existing.codePrefix;

  const cleanTitleLabel =
    titleLabel !== undefined ? String(titleLabel || '').trim() || 'عنوان فرم' : existing.titleLabel;

  const now = new Date().toISOString();
  db.prepare(`
    UPDATE custom_forms
    SET title = ?,
        description = ?,
        codePrefix = ?,
        titleLabel = ?,
        defaultWorkflowId = ?,
        allowWorkflowSelect = ?,
        showLocation = ?,
        showDeadline = ?,
        showBudget = ?,
        showAttachments = ?,
        isActive = ?,
        fieldsJson = ?,
        updatedAt = ?
    WHERE id = ?
  `).run(
    cleanTitle,
    description !== undefined ? String(description || '').trim() : existing.description,
    cleanCodePrefix,
    cleanTitleLabel,
    resolvedWorkflowId,
    allowWorkflowSelect !== undefined ? (allowWorkflowSelect ? 1 : 0) : existing.allowWorkflowSelect,
    showLocation !== undefined ? (showLocation ? 1 : 0) : existing.showLocation,
    showDeadline !== undefined ? (showDeadline ? 1 : 0) : existing.showDeadline,
    showBudget !== undefined ? (showBudget ? 1 : 0) : existing.showBudget,
    showAttachments !== undefined ? (showAttachments ? 1 : 0) : existing.showAttachments,
    isActive !== undefined ? (isActive ? 1 : 0) : existing.isActive,
    JSON.stringify(normalizedFields),
    now,
    id
  );

  const updated = db
    .prepare(
      `SELECT f.*, w.title as defaultWorkflowTitle, u.name as creatorName
       FROM custom_forms f
       LEFT JOIN workflows w ON f.defaultWorkflowId = w.id
       LEFT JOIN users u ON f.createdById = u.id
       WHERE f.id = ?`
    )
    .get(id) as any;

  syncCustomFormPermission({ id, title: cleanTitle, isActive: updated?.isActive });

  res.json({ success: true, form: formatCustomFormRow(updated) });
});

// Delete a custom form template (keeps existing submissions intact via ON DELETE SET NULL + snapshot)
apiRouter.delete('/forms/:id', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'forms.manage')) {
    return res.status(403).json({ error: 'شما مجوز حذف فرم از فرم‌ساز را ندارید.' });
  }

  const { id } = req.params;
  const existing = db.prepare('SELECT id FROM custom_forms WHERE id = ?').get(id);
  if (!existing) {
    return res.status(404).json({ error: 'فرم مورد نظر یافت نشد.' });
  }

  db.prepare('DELETE FROM custom_forms WHERE id = ?').run(id);
  deleteCustomFormPermission(id);
  res.json({ success: true });
});

// List submitted forms (respecting view permissions: own-only vs all-users + specific form grants)
apiRouter.get('/form-submissions', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (
    !currentUser ||
    (!hasPermission(currentUser, ['forms.view', 'forms.submit', 'forms.manage', 'forms.view_all', 'forms.edit', 'forms.delete', 'project_list.view']) &&
      !hasAnySpecificFormPerm(currentUser))
  ) {
    return res.status(403).json({ error: 'شما مجوز مشاهده فرم‌های ثبت‌شده را ندارید.' });
  }

  const canViewSubmissionsList =
    currentUser.role === 'ADMIN' ||
    hasPermission(currentUser, ['forms.view', 'forms.view_all', 'forms.manage', 'forms.edit', 'forms.delete', 'project_list.view']);
  if (!canViewSubmissionsList) {
    return res.json({ submissions: [] });
  }

  const filterFormId = typeof req.query.formId === 'string' ? req.query.formId.trim() : '';
  const sql = `
    SELECT p.*, u.name as creatorName, w.title as workflowTitle,
           pos.title as currentPositionTitle, pos.color as currentPositionColor,
           COALESCE(p.formTitle, p.productionType) as projectTypeTitle
    FROM projects p
    LEFT JOIN users u ON p.createdById = u.id
    LEFT JOIN workflows w ON p.workflowId = w.id
    LEFT JOIN positions pos ON p.currentPositionId = pos.id
    WHERE COALESCE(p.recordKind, 'PROJECT') = 'FORM'
    ${filterFormId ? 'AND p.formId = ?' : ''}
    ORDER BY p.createdAt DESC
  `;
  const rows = (filterFormId ? db.prepare(sql).all(filterFormId) : db.prepare(sql).all()) as any[];
  const enriched = enrichProjectsForViewer(rows, currentUser);

  const allowedFormIds = getUserAllowedFormIds(currentUser);
  const formScoped =
    allowedFormIds !== null
      ? enriched.filter((item: any) => item.formId && allowedFormIds.has(item.formId))
      : enriched;

  const canViewAllForms =
    currentUser.role === 'ADMIN' ||
    hasPermission(currentUser, ['forms.view_all', 'forms.manage', 'project_list.view']);
  if (canViewAllForms) {
    return res.json({ submissions: formScoped });
  }

  // With `forms.view` (without `forms.view_all`), user only sees submissions they created themselves
  const ownOnly = formScoped.filter((item: any) => item.createdById === currentUser.id);
  return res.json({ submissions: ownOnly });
});

// Submit a new custom form instance and enter workflow
apiRouter.post('/form-submissions', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, 'forms.submit')) {
    return res.status(403).json({ error: 'شما مجوز ثبت فرم جدید را ندارید.' });
  }

  const {
    formId,
    title,
    code,
    description,
    location,
    deadline,
    deliveryDate,
    budgetEstimated,
    requirements,
    workflowId,
    status: requestedStatus,
  } = req.body || {};

  if (!formId || typeof formId !== 'string') {
    return res.status(400).json({ error: 'انتخاب فرم مبنا الزامی است.' });
  }

  const allowedFormIds = getUserAllowedFormIds(currentUser);
  if (allowedFormIds !== null && !allowedFormIds.has(formId)) {
    return res.status(403).json({ error: 'شما مجوز ثبت این فرم خاص را ندارید.' });
  }

  const formRow = db.prepare('SELECT * FROM custom_forms WHERE id = ?').get(formId) as any;
  if (!formRow) {
    return res.status(404).json({ error: 'فرم انتخاب‌شده یافت نشد.' });
  }
  if (!formRow.isActive && !hasPermission(currentUser, 'forms.manage')) {
    return res.status(400).json({ error: 'این فرم در حال حاضر غیرفعال است و امکان ثبت جدید ندارد.' });
  }

  const cleanTitle = typeof title === 'string' ? title.trim() : '';
  if (!cleanTitle) {
    return res.status(400).json({ error: `${formRow.titleLabel || 'عنوان فرم'} الزامی است.` });
  }

  const formFields = (() => {
    try {
      const parsed = JSON.parse(formRow.fieldsJson || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  })();

  const reqObj = requirements && typeof requirements === 'object' ? requirements : {};
  const validationErr = validateFormSubmissionRequirements(formFields, reqObj);
  if (validationErr) {
    return res.status(400).json({ error: validationErr });
  }

  let targetWorkflowId = '';
  if (formRow.allowWorkflowSelect && typeof workflowId === 'string' && workflowId.trim()) {
    const wfRow = db.prepare('SELECT id FROM workflows WHERE id = ?').get(workflowId.trim()) as any;
    if (wfRow?.id) targetWorkflowId = String(wfRow.id);
  }
  if (!targetWorkflowId && formRow.defaultWorkflowId) {
    const wfRow = db.prepare('SELECT id FROM workflows WHERE id = ?').get(formRow.defaultWorkflowId) as any;
    if (wfRow?.id) targetWorkflowId = String(wfRow.id);
  }
  if (!targetWorkflowId) {
    const triggeredWfId = resolveStartTriggerWorkflow({
      recordKind: 'FORM',
      formId: formRow.id,
      creatorUser: currentUser,
    });
    if (triggeredWfId) targetWorkflowId = triggeredWfId;
  }
  if (!targetWorkflowId) {
    const defaultWf = db.prepare('SELECT id FROM workflows WHERE isDefault = 1 LIMIT 1').get() as any;
    targetWorkflowId = defaultWf?.id ? String(defaultWf.id) : 'wf-standard';
  }

  const wfStepsCount =
    (db.prepare('SELECT count(*) as count FROM workflow_steps WHERE workflowId = ?').get(targetWorkflowId) as any)?.count || 0;
  if (requestedStatus === 'APPROVED' && wfStepsCount > 0 && !hasPermission(currentUser, 'projects.manual_approve')) {
    return res.status(403).json({
      error: 'امکان تایید نهایی دستی بدون طی گردش کار وجود ندارد.',
    });
  }

  const id = `prj-${randomUUID().substring(0, 8)}`;
  const prefix = (formRow.codePrefix || 'FRM').toUpperCase();
  const submissionCode =
    typeof code === 'string' && code.trim()
      ? code.trim()
      : `${prefix}-${Math.floor(1000 + Math.random() * 9000)}`;
  const workflowTrackingCode = generateUniqueWorkflowTrackingCode();
  const now = new Date().toISOString();

  const initialStatus = requestedStatus === 'APPROVED' ? 'APPROVED' : 'IN_REVIEW';
  const initialMajorityResult = initialStatus === 'APPROVED' ? 'APPROVED' : 'PENDING';

  const wfSteps = db
    .prepare('SELECT * FROM workflow_steps WHERE workflowId = ? ORDER BY stepOrder ASC')
    .all(targetWorkflowId) as any[];
  const firstStep = wfSteps[0];
  const firstStepCfg = parseStepConfig(firstStep?.configJson);
  const firstStepPosIds = parseStepPositionIds(firstStep);
  const baseInitialPositionId =
    initialStatus === 'APPROVED' || firstStepCfg.assigneeMode === 'CREATOR'
      ? null
      : (firstStepPosIds[0] || firstStep?.positionId || null);
  const baseInitialTaskTitle =
    initialStatus === 'APPROVED' ? null : (firstStepCfg.taskTitle || firstStep?.title || null);

  const entryRouting = resolveRuntimeOrStepAutoRouteOnEnter({
    project: {
      title: cleanTitle,
      description: typeof description === 'string' ? description : '',
      productionType: formRow.title,
      projectTypeId: null,
      formId: formRow.id,
      recordKind: 'FORM',
      location: typeof location === 'string' ? location : '',
      budgetEstimated: typeof budgetEstimated === 'string' ? budgetEstimated : '',
      deadline: typeof deadline === 'string' ? deadline : '',
      deliveryDate: typeof deliveryDate === 'string' ? deliveryDate : '',
      createdById: currentUser.id,
      requirementsJson: JSON.stringify(reqObj),
      formFieldsJson: JSON.stringify(formFields),
    },
    steps: wfSteps,
    initialStepOrder: 1,
    initialPositionId: baseInitialPositionId,
    initialTaskTitle: baseInitialTaskTitle,
    initialStatus,
    initialMajorityResult,
    actorUserId: currentUser.id,
    now,
  });

  try {
    db.prepare(`
      INSERT INTO projects (
        id, title, code, description, productionType, projectTypeId, location, deadline, deliveryDate, budgetEstimated,
        status, majorityResult, requirementsJson, createdById, workflowId, currentStepOrder, currentPositionId, currentTaskTitle,
        workflowTrackingCode, recordKind, formId, formTitle, formFieldsJson, runtimeRoutingJson, createdAt, updatedAt
      )
      VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'FORM', ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      cleanTitle,
      submissionCode,
      typeof description === 'string' ? description : '',
      formRow.title,
      typeof location === 'string' ? location : '',
      typeof deadline === 'string' ? deadline : '',
      typeof deliveryDate === 'string' ? deliveryDate : '',
      typeof budgetEstimated === 'string' ? budgetEstimated : '',
      entryRouting.status,
      entryRouting.majorityResult,
      JSON.stringify(reqObj),
      currentUser.id,
      targetWorkflowId,
      entryRouting.stepOrder,
      entryRouting.positionId,
      entryRouting.taskTitle,
      workflowTrackingCode,
      formRow.id,
      formRow.title,
      JSON.stringify(formFields),
      entryRouting.runtimeRoutingJson,
      now,
      now
    );

    recordProjectHistory({
      projectId: id,
      stepOrder: 1,
      fromUserId: currentUser.id,
      toPositionId: baseInitialPositionId,
      action: 'PROJECT_CREATED',
      comment: `ثبت فرم «${formRow.title}» با عنوان «${cleanTitle}» و ورود به گردش کار (کد رهگیری: ${workflowTrackingCode})`,
      createdAt: now,
    });
    for (let i = 0; i < entryRouting.autoHopLogs.length; i++) {
      const hLog = entryRouting.autoHopLogs[i];
      recordProjectHistory({
        projectId: id,
        stepOrder: hLog.fromStepOrder,
        fromUserId: currentUser.id,
        toPositionId: hLog.toPositionId,
        action: 'FORWARD',
        comment: hLog.comment,
        createdAt: new Date(Date.now() + 2 + i).toISOString(),
      });
    }

    db.prepare(`
      INSERT INTO messages (id, senderId, receiverId, isGroup, content, projectId, createdAt)
      VALUES (?, ?, NULL, 1, ?, ?, ?)
    `).run(
      `msg-${randomUUID().substring(0, 8)}`,
      currentUser.id,
      `فرم جدید «${formRow.title}» با عنوان «${cleanTitle}» (کد ${submissionCode} / رهگیری ${workflowTrackingCode}) توسط ${currentUser.name} ثبت و به گردش کار ارسال شد.`,
      id,
      now
    );

    triggerSmsForEvent({
      eventType: 'PROJECT_CREATED',
      project: {
        id,
        title: `${formRow.title}: ${cleanTitle}`,
        code: submissionCode,
        author: currentUser.name,
        creatorId: currentUser.id,
        budget: budgetEstimated,
        budgetEstimated,
        deadline,
        location,
      },
      actor: currentUser,
    }).catch(console.error);

    dispatchWorkflowNotifications({
      workflowId: targetWorkflowId,
      projectId: id,
      triggerEvent: 'ON_WORKFLOW_START',
      stepOrder: entryRouting.stepOrder,
      stepTitle: firstStep?.title,
      taskTitle: entryRouting.taskTitle,
      actorUser: currentUser,
    }).catch(console.error);

    if (entryRouting.status === 'APPROVED') {
      dispatchWorkflowNotifications({
        workflowId: targetWorkflowId,
        projectId: id,
        triggerEvent: 'ON_WORKFLOW_END',
        stepOrder: entryRouting.stepOrder,
        endOutcome: 'APPROVED',
        actorUser: currentUser,
      }).catch(console.error);
    } else if (wfStepsCount > 0) {
      const enteredRow = wfSteps.find((s) => Number(s.stepOrder) === entryRouting.stepOrder);
      dispatchWorkflowNotifications({
        workflowId: targetWorkflowId,
        projectId: id,
        triggerEvent: 'ON_STEP_ENTER',
        stepOrder: entryRouting.stepOrder,
        stepTitle: enteredRow?.title,
        taskTitle: entryRouting.taskTitle,
        actorUser: currentUser,
      }).catch(console.error);
    }

    res.json({ success: true, submissionId: id, projectId: id, workflowId: targetWorkflowId, workflowTrackingCode });
  } catch (err: any) {
    if (err.message && err.message.includes('UNIQUE')) {
      return res.status(400).json({ error: 'کد پرونده تکراری است.' });
    }
    res.status(500).json({ error: 'خطا در ثبت فرم.' });
  }
});

// Update an existing submitted custom form
apiRouter.put('/form-submissions/:id', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser) {
    return res.status(401).json({ error: 'احراز هویت نشده است.' });
  }

  const { id } = req.params;
  const existing = db
    .prepare("SELECT * FROM projects WHERE id = ? AND COALESCE(recordKind, 'PROJECT') = 'FORM'")
    .get(id) as any;
  if (!existing) {
    return res.status(404).json({ error: 'فرم ثبت‌شده یافت نشد.' });
  }

  const isCreatorStepEdit = isUserActiveCreatorStepTurn(existing, currentUser.id);
  const allowedFormIds = getUserAllowedFormIds(currentUser);
  const canCreatorPendingEdit = Boolean(
    hasPermission(currentUser, 'forms.submit') &&
      existing.createdById === currentUser.id &&
      existing.status !== 'APPROVED' &&
      existing.status !== 'REJECTED'
  );
  const canViewOrEditAllForms =
    currentUser.role === 'ADMIN' ||
    hasPermission(currentUser, ['forms.view_all', 'forms.manage', 'project_list.view', 'projects.edit', 'project_list.edit']);
  const hasFullFormEdit = Boolean(
    hasPermission(currentUser, ['forms.edit', 'projects.edit', 'project_list.edit']) &&
      (canViewOrEditAllForms || existing.createdById === currentUser.id)
  );
  if (!hasFullFormEdit && !isCreatorStepEdit && !canCreatorPendingEdit) {
    return res.status(403).json({ error: 'شما مجاز به ویرایش این فرم نیستید.' });
  }
  if (
    !isCreatorStepEdit &&
    !canCreatorPendingEdit &&
    allowedFormIds !== null &&
    existing.formId &&
    !allowedFormIds.has(existing.formId)
  ) {
    return res.status(403).json({ error: 'شما مجاز به ویرایش رکوردهای این فرم خاص نیستید.' });
  }

  const {
    title,
    code,
    description,
    location,
    deadline,
    deliveryDate,
    budgetEstimated,
    requirements,
    workflowId,
    status,
  } = req.body || {};

  const cleanTitle = title !== undefined ? String(title || '').trim() : existing.title;
  if (!cleanTitle) {
    return res.status(400).json({ error: 'عنوان فرم الزامی است.' });
  }

  let formFields: any[] = [];
  try {
    const parsed = JSON.parse(existing.formFieldsJson || '[]');
    if (Array.isArray(parsed)) formFields = parsed;
  } catch {
    formFields = [];
  }

  const reqObj =
    requirements !== undefined && requirements && typeof requirements === 'object'
      ? requirements
      : JSON.parse(existing.requirementsJson || '{}');
  const validationErr = validateFormSubmissionRequirements(formFields, reqObj);
  if (validationErr) {
    return res.status(400).json({ error: validationErr });
  }

  if (status === 'APPROVED' && existing.status !== 'APPROVED') {
    const effectiveWfId = workflowId || existing.workflowId || 'wf-standard';
    const hasWorkflowSteps =
      ((db.prepare('SELECT count(*) as count FROM workflow_steps WHERE workflowId = ?').get(effectiveWfId) as any)?.count || 0) > 0;
    if (hasWorkflowSteps && !hasPermission(currentUser, 'projects.manual_approve')) {
      return res.status(403).json({
        error: 'امکان تایید نهایی دستی بدون طی گردش کار وجود ندارد.',
      });
    }
  }

  const effectiveWorkflowId = hasFullFormEdit ? workflowId || existing.workflowId : existing.workflowId;
  const effectiveStatus = hasFullFormEdit ? status : undefined;
  const isWorkflowChanged = Boolean(effectiveWorkflowId && effectiveWorkflowId !== existing.workflowId);

  let nextStepOrder = existing.currentStepOrder ?? 1;
  let nextPositionId = existing.currentPositionId ?? null;
  let nextTaskTitle = existing.currentTaskTitle ?? null;
  let nextMajorityResult = existing.majorityResult ?? 'PENDING';

  if (isWorkflowChanged) {
    nextStepOrder = 1;
    const firstStep = db
      .prepare('SELECT title, positionId, positionIdsJson, configJson FROM workflow_steps WHERE workflowId = ? ORDER BY stepOrder ASC LIMIT 1')
      .get(effectiveWorkflowId) as any;
    const firstCfg = parseStepConfig(firstStep?.configJson);
    const firstPosIds = parseStepPositionIds(firstStep);
    nextPositionId = firstCfg.assigneeMode === 'CREATOR' ? null : (firstPosIds[0] || firstStep?.positionId || null);
    nextTaskTitle = firstCfg.taskTitle || firstStep?.title || null;
    nextMajorityResult = 'PENDING';
    db.prepare('DELETE FROM workflow_step_approvals WHERE projectId = ?').run(id);
  }

  if (effectiveStatus === 'APPROVED') {
    nextMajorityResult = 'APPROVED';
    nextPositionId = null;
    nextTaskTitle = null;
  } else if (effectiveStatus === 'REJECTED') {
    nextMajorityResult = 'REJECTED';
    nextPositionId = null;
    nextTaskTitle = null;
  } else if (effectiveStatus === 'NEEDS_REVISION') {
    nextMajorityResult = 'NEEDS_REVISION';
  }

  const now = new Date().toISOString();
  db.prepare(`
    UPDATE projects
    SET title = ?, code = ?, description = ?, location = ?, deadline = ?, deliveryDate = ?, budgetEstimated = ?,
        requirementsJson = ?, status = COALESCE(?, status), majorityResult = ?, workflowId = COALESCE(?, workflowId),
        currentStepOrder = ?, currentPositionId = ?, currentTaskTitle = ?, updatedAt = ?
    WHERE id = ?
  `).run(
    cleanTitle,
    code !== undefined ? String(code || '').trim() || existing.code : existing.code,
    description !== undefined ? String(description || '') : existing.description,
    location !== undefined ? String(location || '') : existing.location,
    deadline !== undefined ? String(deadline || '') : existing.deadline,
    deliveryDate !== undefined ? String(deliveryDate || '') : existing.deliveryDate,
    budgetEstimated !== undefined ? String(budgetEstimated || '') : existing.budgetEstimated,
    JSON.stringify(reqObj),
    effectiveStatus || null,
    nextMajorityResult,
    effectiveWorkflowId || null,
    nextStepOrder,
    nextPositionId,
    nextTaskTitle,
    now,
    id
  );

  recordProjectHistory({
    projectId: id,
    stepOrder: nextStepOrder,
    fromUserId: currentUser.id,
    toPositionId: nextPositionId,
    action: 'PROJECT_EDITED',
    comment: `ویرایش فرم «${existing.formTitle || existing.productionType}» (${cleanTitle})`,
    createdAt: now,
  });

  res.json({ success: true });
});

// Delete a submitted custom form
apiRouter.delete('/form-submissions/:id', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser || !hasPermission(currentUser, ['forms.delete', 'project_list.delete', 'projects.delete'])) {
    return res.status(403).json({ error: 'شما مجاز به حذف فرم ثبت‌شده نیستید.' });
  }
  const { id } = req.params;
  const existing = db
    .prepare("SELECT id, formId, createdById FROM projects WHERE id = ? AND COALESCE(recordKind, 'PROJECT') = 'FORM'")
    .get(id) as any;
  if (!existing) {
    return res.status(404).json({ error: 'فرم ثبت‌شده یافت نشد.' });
  }
  const allowedFormIds = getUserAllowedFormIds(currentUser);
  if (allowedFormIds !== null && existing.formId && !allowedFormIds.has(existing.formId)) {
    return res.status(403).json({ error: 'شما مجاز به حذف رکوردهای این فرم خاص نیستید.' });
  }
  const canDeleteAllForms =
    currentUser.role === 'ADMIN' ||
    hasPermission(currentUser, ['forms.view_all', 'forms.manage', 'project_list.view', 'project_list.delete', 'projects.delete']);
  if (!canDeleteAllForms && existing.createdById !== currentUser.id) {
    return res.status(403).json({ error: 'شما فقط مجاز به حذف فرم‌های ثبت‌شده توسط خودتان هستید.' });
  }
  db.prepare('DELETE FROM user_notifications WHERE projectId = ?').run(id);
  db.prepare('DELETE FROM workflow_step_approvals WHERE projectId = ?').run(id);
  db.prepare('DELETE FROM project_attachments WHERE projectId = ?').run(id);
  db.prepare('DELETE FROM votes WHERE projectId = ?').run(id);
  db.prepare('DELETE FROM messages WHERE projectId = ?').run(id);
  db.prepare('DELETE FROM workflow_logs WHERE projectId = ?').run(id);
  db.prepare('DELETE FROM projects WHERE id = ?').run(id);
  res.json({ success: true });
});

// Restricted technical documentation endpoint (exclusively for username === 'ghavabesh')
apiRouter.get('/docs', (req: Request, res: Response) => {
  const currentUser = getCurrentUser(req);
  if (!currentUser) {
    return res.status(401).json({ error: 'احراز هویت نشده است.' });
  }
  if (String(currentUser.username || '').trim().toLowerCase() !== 'ghavabesh') {
    return res.status(403).json({ error: 'دسترسی به مستندات فنی سامانه فقط برای کاربر مجاز (ghavabesh) امکان‌پذیر است.' });
  }

  let appVersion = '1.2.0';
  try {
    const pkgRaw = fs.readFileSync(path.resolve(projectRoot, 'package.json'), 'utf-8');
    const pkgParsed = JSON.parse(pkgRaw);
    if (typeof pkgParsed?.version === 'string' && pkgParsed.version.trim()) {
      appVersion = pkgParsed.version.trim();
    }
  } catch {}

  const isProd =
    process.env.NODE_ENV === 'production' ||
    process.argv.includes('--production') ||
    process.argv.includes('--prod');

  const tableCount = Number(
    (
      db
        .prepare("SELECT count(*) as count FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .get() as any
    )?.count || 0
  );
  const permissionCount = Number(
    (db.prepare('SELECT count(*) as count FROM permissions').get() as any)?.count || 0
  );
  const workflowCount = Number(
    (db.prepare('SELECT count(*) as count FROM workflows').get() as any)?.count || 0
  );
  const customFormCount = Number(
    (db.prepare('SELECT count(*) as count FROM custom_forms').get() as any)?.count || 0
  );

  const docsPayload = getSystemDocumentationData({
    appVersion,
    nodeVersion: process.version,
    runtimeMode: isProd ? 'production' : 'development',
    tableCount,
    permissionCount,
    workflowCount,
    customFormCount,
  });

  return res.json(docsPayload);
});




