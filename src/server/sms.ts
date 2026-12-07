import { db } from './db.js';
import { randomUUID } from 'crypto';

interface TriggerEventParams {
  eventType: 'PROJECT_CREATED' | 'PROJECT_APPROVED' | 'PROJECT_REJECTED' | 'PROJECT_NEEDS_REVISION' | 'NEW_VOTE_CAST' | 'PASSWORD_RESET';
  project?: any;
  actor?: any;
  targetUserId?: string;
  targetPhone?: string;
  targetUserName?: string;
  extraData?: Record<string, string>;
}

// Format template with variables
export function formatSmsTemplate(template: string, vars: Record<string, string>): string {
  let result = template;
  for (const [key, val] of Object.entries(vars)) {
    const reg = new RegExp(`\\{${key}\\}`, 'g');
    result = result.replace(reg, val || '');
  }
  return result;
}

// Automatically append "لغو۱۱" at the end of every SMS without duplicating it
export function appendSmsCancelFooter(message: string): string {
  const trimmed = String(message ?? '').trimEnd();
  if (!trimmed) return 'لغو۱۱';
  if (/(?:^|\s|\n)لغو\s*[1۱]{2}$/.test(trimmed)) {
    return trimmed;
  }
  return `${trimmed}\nلغو۱۱`;
}

export const SMS_TIMEOUT_MS = 20_000;

export interface SmsSendResult {
  success: boolean;
  providerResponse: string;
  simulated: boolean;
  timedOut?: boolean;
  messageId?: string | null;
  statusCode?: number | null;
  cost?: number | null;
  errorMessage?: string | null;
}

export interface GhasedakEvaluationResult {
  success: boolean;
  httpStatus: number;
  statusCodeNum: number | null;
  messageId: string | null;
  cost: number | null;
  hasExplicitError: boolean;
  hasExplicitSuccess: boolean;
  errorMessage: string | null;
  rawText: string;
  data: any;
}

export function isAbortOrTimeoutError(err: unknown): boolean {
  if (!err) return false;
  if (typeof err === 'object') {
    const anyErr = err as any;
    if (anyErr.name === 'AbortError' || anyErr.name === 'TimeoutError' || anyErr.isTimeout === true) return true;
    if (anyErr.cause && isAbortOrTimeoutError(anyErr.cause)) return true;
    if (typeof anyErr.message === 'string' && /abort|timeout|timed out|SMS_REQUEST_TIMEOUT/i.test(anyErr.message)) {
      return true;
    }
  }
  if (typeof err === 'string' && /abort|timeout|timed out|SMS_REQUEST_TIMEOUT/i.test(err)) {
    return true;
  }
  return false;
}

export async function fetchTextWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs: number = SMS_TIMEOUT_MS
): Promise<{ res: Response; rawText: string }> {
  const controller = new AbortController();
  let didTimeout = false;
  const timeoutId = setTimeout(() => {
    didTimeout = true;
    controller.abort();
  }, timeoutMs);

  try {
    const res = await fetch(url, {
      ...options,
      signal: controller.signal,
    });
    const rawText = await res.text();
    return { res, rawText };
  } catch (err: any) {
    if (didTimeout || isAbortOrTimeoutError(err)) {
      const timeoutErr: any = new Error(
        `اتصال به درگاه پیامک پس از ${Math.round(timeoutMs / 1000)} ثانیه قطع شد (Timeout)`
      );
      timeoutErr.name = 'AbortError';
      timeoutErr.isTimeout = true;
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

function toNumericStatusCode(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (/^-?\d+$/.test(trimmed)) return Number(trimmed);
  }
  return null;
}

function pickValidMessageId(val: unknown): string | null {
  if (val === null || val === undefined || typeof val === 'boolean' || typeof val === 'object') {
    return null;
  }
  const str = String(val).trim();
  if (!str || str === '0') return null;
  return str;
}

export function evaluateGhasedakResponse(
  resOk: boolean,
  httpStatus: number,
  rawText: string,
  parsedData?: any
): GhasedakEvaluationResult {
  let data: any = parsedData;
  if (data === undefined) {
    try {
      data = rawText ? JSON.parse(rawText) : null;
    } catch {
      data = null;
    }
  }
  const jsonObj = data && typeof data === 'object' ? data : null;
  const resultObj = jsonObj?.result && typeof jsonObj.result === 'object' ? jsonObj.result : null;

  // ۱. استخراج فیلدهای کلیدی از جیسون پاسخ
  const statusCodeNum: number | null =
    toNumericStatusCode(resultObj?.code) ??
    toNumericStatusCode(jsonObj?.statusCode) ??
    (typeof jsonObj?.status === 'number' && Number.isFinite(jsonObj.status)
      ? jsonObj.status
      : typeof jsonObj?.status === 'string' && /^-?\d+$/.test(jsonObj.status.trim())
      ? Number(jsonObj.status.trim())
      : null);

  let messageId: string | null = null;
  if (jsonObj) {
    if (Array.isArray(jsonObj.messageids)) {
      messageId = pickValidMessageId(jsonObj.messageids[0]);
    } else if (jsonObj.messageids !== undefined) {
      messageId = pickValidMessageId(jsonObj.messageids);
    }

    if (!messageId && Array.isArray(jsonObj.items) && jsonObj.items.length > 0) {
      const firstItem = jsonObj.items[0];
      messageId = pickValidMessageId(
        firstItem && typeof firstItem === 'object'
          ? firstItem.messageId ?? firstItem.messageid
          : firstItem
      );
    }

    if (!messageId && jsonObj.data && typeof jsonObj.data === 'object') {
      messageId = pickValidMessageId(jsonObj.data.messageId ?? jsonObj.data.messageid);
    }

    if (!messageId) {
      messageId = pickValidMessageId(jsonObj.messageId ?? jsonObj.messageid);
    }
  }

  const resultStr = typeof jsonObj?.result === 'string' ? jsonObj.result.trim().toLowerCase() : '';
  const resultStatusStr = typeof resultObj?.status === 'string' ? resultObj.status.trim().toLowerCase() : '';
  const resultMessageStr = typeof resultObj?.message === 'string' ? resultObj.message.trim().toLowerCase() : '';
  const isSuccessFlag = typeof jsonObj?.isSuccess === 'boolean' ? jsonObj.isSuccess : undefined;

  const cost =
    typeof jsonObj?.cost === 'number' && Number.isFinite(jsonObj.cost)
      ? jsonObj.cost
      : null;

  // ۲. شرط تشخیص خطای صریح (hasExplicitError)
  const hasExplicitError = Boolean(
    jsonObj &&
      (resultStr === 'error' ||
        resultStr === 'fail' ||
        resultStr === 'failed' ||
        isSuccessFlag === false ||
        (statusCodeNum !== null && statusCodeNum !== 200))
  );

  // ۳. شرط تشخیص موفقیت (hasExplicitSuccess و تایید نهایی)
  const hasHttp200NonEmptyBody = httpStatus === 200 && rawText.trim().length > 0 && !hasExplicitError;
  const hasExplicitSuccess = Boolean(
    statusCodeNum === 200 ||
      isSuccessFlag === true ||
      resultStr === 'success' ||
      resultStr === 'ok' ||
      resultStatusStr === 'success' ||
      resultMessageStr === 'success' ||
      Boolean(messageId) ||
      hasHttp200NonEmptyBody
  );

  const success = Boolean(resOk && !hasExplicitError && hasExplicitSuccess);

  // ۴. ساخت پیام خطا در صورت عدم موفقیت
  let errorMessage: string | null = null;
  if (!success) {
    const rawErrorBase =
      (typeof resultObj?.message === 'string' && resultObj.message.trim()) ||
      (typeof jsonObj?.message === 'string' && jsonObj.message.trim()) ||
      (typeof jsonObj?.error === 'string' && jsonObj.error.trim()) ||
      (typeof jsonObj?.result === 'string' && jsonObj.result.trim()) ||
      (jsonObj ? JSON.stringify(jsonObj) : rawText.trim() || 'پاسخ نامعتبر از سرور قاصدک');

    const effectiveCode = statusCodeNum ?? (httpStatus > 0 ? httpStatus : null);
    errorMessage =
      effectiveCode !== null
        ? `${rawErrorBase} (کد وضعیت: ${effectiveCode})`
        : rawErrorBase;
  }

  return {
    success,
    httpStatus,
    statusCodeNum,
    messageId,
    cost,
    hasExplicitError,
    hasExplicitSuccess,
    errorMessage,
    rawText,
    data: jsonObj ?? (rawText || null),
  };
}

// Send an SMS message through the configured provider
export async function sendSmsViaProvider(
  phone: string,
  rawMessage: string,
  settings: Record<string, string>
): Promise<SmsSendResult> {
  const message = appendSmsCancelFooter(rawMessage);
  const provider = settings.sms_provider || 'kavenegar';
  const apiKey = (settings.sms_api_key || '').trim();
  const senderNumber = settings.sms_sender_number || '10008585';
  const apiUrl = settings.sms_api_url || '';

  // If no API Key is configured, simulate successfully and log it
  if (!apiKey) {
    return {
      success: true,
      simulated: true,
      timedOut: false,
      providerResponse: `ارسال شبیه‌سازی شده (کلید API پیامک تنظیم نشده است. گیرنده: ${phone})`,
    };
  }

  try {
    if (provider === 'kavenegar') {
      const url = `https://api.kavenegar.com/v1/${encodeURIComponent(apiKey)}/sms/send.json`;
      const params = new URLSearchParams({
        receptor: phone,
        sender: senderNumber,
        message,
      });

      const { res, rawText } = await fetchTextWithTimeout(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params.toString(),
      });
      let data: any = null;
      try {
        data = rawText ? JSON.parse(rawText) : null;
      } catch {
        data = null;
      }
      const retStatus = toNumericStatusCode(data?.return?.status);
      const isSuccess = res.ok && (retStatus === null || retStatus === 200);
      const errorMessage = !isSuccess
        ? `${data?.return?.message || data?.message || rawText || 'خطا در ارسال کاوه‌نگار'} (کد وضعیت: ${retStatus ?? res.status})`
        : null;
      return {
        success: isSuccess,
        simulated: false,
        timedOut: false,
        statusCode: retStatus ?? res.status,
        messageId: pickValidMessageId(data?.entries?.[0]?.messageid),
        errorMessage,
        providerResponse: isSuccess ? (rawText || JSON.stringify(data || {})) : (errorMessage || rawText),
      };
    }

    if (provider === 'farazsms') {
      const url = 'https://ippanel.com/services.jspd';
      const params = {
        op: 'send',
        uname: apiKey.split(':')[0] || apiKey,
        pass: apiKey.split(':')[1] || '',
        from: senderNumber,
        to: JSON.stringify([phone]),
        message,
      };

      const { res, rawText } = await fetchTextWithTimeout(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      return {
        success: res.ok,
        simulated: false,
        timedOut: false,
        statusCode: res.status,
        errorMessage: !res.ok ? `${rawText || 'خطا در فراز اس‌ام‌اس'} (کد وضعیت: ${res.status})` : null,
        providerResponse: rawText,
      };
    }

    if (provider === 'smsir') {
      const url = 'https://api.sms.ir/v1/send/bulk';
      // Clean phone: ensure standard 09xx format
      const cleanPhone = phone.trim();
      const numOnlyLine = senderNumber.replace(/[^0-9]/g, '');
      const lineNumber = numOnlyLine ? Number(numOnlyLine) : 300000;

      const bodyPayload = {
        lineNumber,
        messageText: message,
        mobiles: [cleanPhone],
        sendDateTime: null,
      };

      const { res, rawText } = await fetchTextWithTimeout(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-API-KEY': apiKey,
          'Accept': 'application/json',
        },
        body: JSON.stringify(bodyPayload),
      });

      let data: any = null;
      try {
        data = rawText ? JSON.parse(rawText) : null;
      } catch {
        data = null;
      }
      const isSuccess = res.ok && (data?.status === 1 || data?.status === '1' || data?.isSuccess === true);
      const errorMessage = !isSuccess
        ? `${data?.message || rawText || 'خطا در SMS.ir'} (کد وضعیت: ${toNumericStatusCode(data?.status) ?? res.status})`
        : null;

      return {
        success: isSuccess,
        simulated: false,
        timedOut: false,
        statusCode: toNumericStatusCode(data?.status) ?? res.status,
        messageId: pickValidMessageId(data?.data?.messageIds?.[0] ?? data?.data?.messageId),
        cost: typeof data?.data?.cost === 'number' ? data.data.cost : null,
        errorMessage,
        providerResponse: isSuccess ? (rawText || JSON.stringify(data || {})) : (errorMessage || rawText),
      };
    }

    if (provider === 'ghasedak') {
      const cleanPhones = phone.split(/[,;\s]+/).map(p => p.trim()).filter(p => p.length >= 10);
      const isBulk = cleanPhones.length > 1;
      const cleanSender = senderNumber ? senderNumber.trim() : '';

      const targetUrl = isBulk
        ? 'https://api.ghasedaksms.com/v2/sms/send/bulk2'
        : 'https://api.ghasedaksms.com/v2/sms/send/simple';
      const bodyParams = new URLSearchParams({
        message,
        receptor: isBulk ? cleanPhones.join(',') : (cleanPhones[0] || phone.trim()),
      });
      if (cleanSender && cleanSender !== '10008585' && cleanSender !== 'default') {
        bodyParams.append('linenumber', cleanSender);
        bodyParams.append('sender', cleanSender);
      }

      const { res, rawText } = await fetchTextWithTimeout(targetUrl, {
        method: 'POST',
        headers: {
          'apikey': apiKey,
          'Content-Type': 'application/x-www-form-urlencoded',
          'cache-control': 'no-cache',
        },
        body: bodyParams.toString(),
      });

      const evalResult = evaluateGhasedakResponse(res.ok, res.status, rawText);

      return {
        success: evalResult.success,
        simulated: false,
        timedOut: false,
        messageId: evalResult.messageId,
        statusCode: evalResult.statusCodeNum ?? res.status,
        cost: evalResult.cost,
        errorMessage: evalResult.errorMessage,
        providerResponse: evalResult.success
          ? (rawText || JSON.stringify(evalResult.data || {}))
          : (evalResult.errorMessage || rawText || `خطای HTTP ${res.status}`),
      };
    }

    if (provider === 'custom' && apiUrl) {
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(apiUrl);
      } catch {
        return {
          success: false,
          simulated: false,
          timedOut: false,
          errorMessage: 'آدرس وب‌سرویس پیامک سفارشی نامعتبر است.',
          providerResponse: 'آدرس وب‌سرویس پیامک سفارشی نامعتبر است.',
        };
      }
      if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
        return {
          success: false,
          simulated: false,
          timedOut: false,
          errorMessage: 'پروتکل وب‌سرویس پیامک سفارشی باید http یا https باشد.',
          providerResponse: 'پروتکل وب‌سرویس پیامک سفارشی باید http یا https باشد.',
        };
      }

      const { res, rawText } = await fetchTextWithTimeout(parsedUrl.toString(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          phone,
          sender: senderNumber,
          message,
        }),
      });
      return {
        success: res.ok,
        simulated: false,
        timedOut: false,
        statusCode: res.status,
        errorMessage: !res.ok ? `${rawText || 'خطا در درگاه سفارشی'} (کد وضعیت: ${res.status})` : null,
        providerResponse: rawText,
      };
    }

    // Default generic fallback
    return {
      success: true,
      simulated: true,
      timedOut: false,
      providerResponse: `ارسال پیامک با موفقیت در صف درگاه ${provider} قرار گرفت.`,
    };
  } catch (err: any) {
    const timedOut = isAbortOrTimeoutError(err);
    const errMsg = timedOut
      ? 'اتصال به سرور پیامک پس از ۲۰ ثانیه قطع شد (Timeout)'
      : err?.message || 'خطا در ارتباط با سرور پیامک';
    return {
      success: false,
      simulated: false,
      timedOut,
      errorMessage: errMsg,
      providerResponse: errMsg,
    };
  }
}

// Main event dispatcher
export async function triggerSmsForEvent(params: TriggerEventParams): Promise<{ dispatchedCount: number; logs: any[] }> {
  const { eventType, project, actor, targetUserId, targetPhone, targetUserName, extraData } = params;

  // 1. Check if SMS is globally enabled
  const settingRows = db.prepare("SELECT key, value FROM system_settings WHERE key LIKE 'sms_%'").all() as any[];
  const settings: Record<string, string> = {};
  for (const row of settingRows) {
    settings[row.key] = row.value;
  }

  if (settings.sms_enabled === 'false') {
    return { dispatchedCount: 0, logs: [] };
  }

  // 2. Query active rules for this event
  const rules = db.prepare('SELECT * FROM sms_rules WHERE eventType = ? AND enabled = 1').all(eventType) as any[];
  if (!rules || rules.length === 0) {
    return { dispatchedCount: 0, logs: [] };
  }

  const now = new Date().toISOString();
  const dispatchedLogs: any[] = [];

  for (const rule of rules) {
    // 2.1 Condition Check: Check if this rule is restricted to specific actor positions or users
    if (rule.actorPositionIds) {
      try {
        const allowedPositions: string[] = JSON.parse(rule.actorPositionIds);
        if (allowedPositions.length > 0) {
          const actorStructPos = actor?.id
            ? (db
                .prepare(
                  `SELECT DISTINCT sp.positionId
                   FROM structure_position_users spu
                   JOIN structure_positions sp ON spu.structurePositionId = sp.id
                   WHERE spu.userId = ?`
                )
                .all(actor.id) as Array<{ positionId: string }>)
            : [];
          const hasMatchingPos = actorStructPos.some((r) => allowedPositions.includes(r.positionId));
          if (!hasMatchingPos) {
            continue;
          }
        }
      } catch (e) {}
    }

    if (rule.actorUserIds) {
      try {
        const allowedUsers: string[] = JSON.parse(rule.actorUserIds);
        if (allowedUsers.length > 0) {
          const actorId = actor?.id;
          if (!actorId || !allowedUsers.includes(actorId)) {
            // Actor user does not match the rule's condition
            continue;
          }
        }
      } catch (e) {}
    }

    // Determine recipients
    const recipients: { phone: string; name?: string }[] = [];

    if (rule.targetType === 'ALL_COUNCIL') {
      const councilUsers = db.prepare("SELECT name, phone FROM users WHERE role = 'COUNCIL' AND phone IS NOT NULL AND phone != ''").all() as any[];
      councilUsers.forEach((u) => recipients.push({ phone: u.phone.trim(), name: u.name }));
    } else if (rule.targetType === 'ADMINS' || rule.targetType === 'ALL_ADMINS') {
      const adminUsers = db.prepare("SELECT name, phone FROM users WHERE role = 'ADMIN' AND phone IS NOT NULL AND phone != ''").all() as any[];
      adminUsers.forEach((u) => recipients.push({ phone: u.phone.trim(), name: u.name }));
    } else if (rule.targetType === 'PROJECT_CREATOR') {
      const creatorId = project?.authorId || project?.creatorId || project?.createdById;
      if (creatorId) {
        const creator = db.prepare("SELECT name, phone FROM users WHERE id = ?").get(creatorId) as any;
        if (creator?.phone) {
          recipients.push({ phone: creator.phone.trim(), name: creator.name });
        }
      }
    } else if (rule.targetType === 'REQUESTER' || rule.targetType === 'PASSWORD_REQUESTER') {
      // شخص درخواست‌دهنده (کاربر مربوط به رویداد، نظیر درخواست‌کننده تغییر رمز)
      if (targetPhone && targetPhone.trim().length >= 10) {
        recipients.push({ phone: targetPhone.trim(), name: targetUserName || extraData?.requester_name || extraData?.username });
      } else if (targetUserId) {
        const targetUser = db.prepare("SELECT name, phone FROM users WHERE id = ?").get(targetUserId) as any;
        if (targetUser?.phone && targetUser.phone.trim().length >= 10) {
          recipients.push({ phone: targetUser.phone.trim(), name: targetUser.name });
        }
      }
    } else if (rule.targetType === 'SPECIFIC_POSITIONS') {
      let posIds: string[] = [];
      try {
        posIds = JSON.parse(rule.targetPositionIds || '[]');
      } catch (e) {}
      if (posIds.length > 0) {
        const placeholders = posIds.map(() => '?').join(',');
        const posUsers = db
          .prepare(
            `SELECT DISTINCT u.name, u.phone
             FROM structure_position_users spu
             JOIN structure_positions sp ON spu.structurePositionId = sp.id
             JOIN users u ON spu.userId = u.id
             WHERE sp.positionId IN (${placeholders}) AND u.phone IS NOT NULL AND u.phone != ''`
          )
          .all(...posIds) as any[];
        posUsers.forEach((u) => recipients.push({ phone: u.phone.trim(), name: u.name }));
      }
    } else if (rule.targetType === 'CUSTOM_NUMBERS') {
      const rawPhones = (rule.customPhones || '').split(/[,;\n\s]+/);
      rawPhones.forEach((p: string) => {
        const clean = p.trim();
        if (clean.length >= 10) {
          recipients.push({ phone: clean });
        }
      });
    }

    // رویداد تغییر رمز: اگر شرط روی متقاضی تنظیم شده یا targetUserId/targetPhone داده شده
    if (eventType === 'PASSWORD_RESET' && (rule.targetType === 'REQUESTER' || rule.targetType === 'PASSWORD_REQUESTER' || !rule.targetType)) {
      if (targetPhone && targetPhone.trim().length >= 10) {
        recipients.push({ phone: targetPhone.trim(), name: targetUserName || extraData?.requester_name || extraData?.username });
      } else if (targetUserId) {
        const targetUser = db.prepare("SELECT name, phone FROM users WHERE id = ?").get(targetUserId) as any;
        if (targetUser?.phone && targetUser.phone.trim().length >= 10) {
          recipients.push({ phone: targetUser.phone.trim(), name: targetUser.name });
        }
      }
    }

    // Deduplicate by phone
    const uniqueMap = new Map<string, string | undefined>();
    recipients.forEach((r) => {
      if (!uniqueMap.has(r.phone)) {
        uniqueMap.set(r.phone, r.name);
      }
    });

    // Lookup actor position title from structures if available
    let actorPositionTitle = '';
    if (actor?.id) {
      const posRow = db
        .prepare(
          `SELECT pos.title
           FROM structure_position_users spu
           JOIN structure_positions sp ON spu.structurePositionId = sp.id
           JOIN positions pos ON sp.positionId = pos.id
           WHERE spu.userId = ?
           LIMIT 1`
        )
        .get(actor.id) as any;
      if (posRow?.title) actorPositionTitle = posRow.title;
    }

    // Format & dispatch
    for (const [phone, name] of uniqueMap.entries()) {
      const templateVars: Record<string, string> = {
        // اطلاعات پروژه
        project_title: project?.title || 'طرح شورا',
        project_code: project?.code || '---',
        project_status: project?.majorityResult || project?.status || '',
        status: project?.majorityResult || project?.status || '',
        creator_name: project?.author || project?.creatorName || 'ثبت‌کننده طرح',
        budget: project?.budgetEstimated || project?.budget || '',
        deadline: project?.deadline || '',
        location: project?.location || '',

        // اطلاعات اقدام‌کننده (چه کسی رویداد را ایجاد کرد)
        actor_name: actor?.name || 'مدیر سامانه',
        actor_role: actor?.role === 'ADMIN' ? 'مدیر ارشد' : 'عضو شورا',
        actor_position: actorPositionTitle || actor?.positionTitle || 'سمت سازمانی',

        // اطلاعات گیرنده
        recipient_name: name || 'همکار گرامی',

        // اطلاعات تغییر رمز و حساب کاربری
        new_password: extraData?.new_password || extraData?.password || '',
        password: extraData?.new_password || extraData?.password || '',
        username: extraData?.username || '',
        requester_name: extraData?.requester_name || targetUserName || name || 'کاربر گرامی',
        admin_note: extraData?.admin_note || '',

        // معادل‌های فارسی برای راحتی کاربر
        رمز_جدید: extraData?.new_password || extraData?.password || '',
        رمز: extraData?.new_password || extraData?.password || '',
        نام_کاربری: extraData?.username || '',
        نام_درخواست_کننده: extraData?.requester_name || targetUserName || name || 'کاربر گرامی',

        // زمان و تاریخ
        date: new Date().toLocaleDateString('fa-IR'),
        time: new Date().toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' }),
        ...(extraData || {}),
      };

      const finalMessage = appendSmsCancelFooter(formatSmsTemplate(rule.messageTemplate, templateVars));
      const sendResult = await sendSmsViaProvider(phone, finalMessage, settings);

      const logId = `sms-${randomUUID().substring(0, 8)}`;
      const status = sendResult.timedOut
        ? 'TIMEOUT'
        : sendResult.success
        ? sendResult.simulated
          ? 'SIMULATED'
          : 'SENT'
        : 'FAILED';

      db.prepare(`
        INSERT INTO sms_logs (id, ruleId, recipientPhone, recipientName, message, eventType, status, providerResponse, sentAt)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        logId,
        rule.id,
        phone,
        name || null,
        finalMessage,
        eventType,
        status,
        sendResult.providerResponse,
        now
      );

      dispatchedLogs.push({
        id: logId,
        phone,
        name,
        message: finalMessage,
        status,
      });
    }
  }

  return { dispatchedCount: dispatchedLogs.length, logs: dispatchedLogs };
}
