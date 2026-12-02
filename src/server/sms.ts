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

// Send an SMS message through the configured provider
export async function sendSmsViaProvider(
  phone: string,
  rawMessage: string,
  settings: Record<string, string>
): Promise<{ success: boolean; providerResponse: string; simulated: boolean }> {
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

      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params.toString(),
      });
      const data = await res.json().catch(() => ({}));
      return {
        success: res.ok,
        simulated: false,
        providerResponse: JSON.stringify(data),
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

      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      const data = await res.text();
      return {
        success: res.ok,
        simulated: false,
        providerResponse: data,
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

      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-API-KEY': apiKey,
          'Accept': 'application/json',
        },
        body: JSON.stringify(bodyPayload),
      });

      const data = await res.json().catch(() => ({}));
      const isSuccess = res.ok && (data.status === 1 || data.status === '1' || data.isSuccess === true);

      return {
        success: isSuccess,
        simulated: false,
        providerResponse: JSON.stringify(data),
      };
    }

    if (provider === 'ghasedak') {
      const cleanPhones = phone.split(/[,;\s]+/).map(p => p.trim()).filter(p => p.length >= 10);
      const isBulk = cleanPhones.length > 1;
      const cleanSender = senderNumber ? senderNumber.trim() : '';

      if (isBulk) {
        // ۱. ارسال گروهی: api.ghasedaksms.com/v2/sms/send/bulk2
        const bulkUrl = 'https://api.ghasedaksms.com/v2/sms/send/bulk2';
        const bulkParams = new URLSearchParams({
          message,
          receptor: cleanPhones.join(','),
        });
        if (cleanSender && cleanSender !== '10008585' && cleanSender !== 'default') {
          bulkParams.append('linenumber', cleanSender);
          bulkParams.append('sender', cleanSender);
        }

        const res = await fetch(bulkUrl, {
          method: 'POST',
          headers: {
            'apikey': apiKey,
            'Content-Type': 'application/x-www-form-urlencoded',
            'cache-control': 'no-cache',
          },
          body: bulkParams.toString(),
        });
        const data = await res.json().catch(() => ({}));
        const isSuccess = res.ok && (data.result?.code === 200 || data.result?.code === 201 || data.code === 200 || data.isSuccess === true);

        return {
          success: isSuccess,
          simulated: false,
          providerResponse: JSON.stringify(data),
        };
      } else {
        // ۲. ارسال تکی به یک نفر: api.ghasedaksms.com/v2/sms/send/simple
        const singleUrl = 'https://api.ghasedaksms.com/v2/sms/send/simple';
        const singleParams = new URLSearchParams({
          message,
          receptor: cleanPhones[0] || phone.trim(),
        });
        if (cleanSender && cleanSender !== '10008585' && cleanSender !== 'default') {
          singleParams.append('linenumber', cleanSender);
          singleParams.append('sender', cleanSender);
        }

        const res = await fetch(singleUrl, {
          method: 'POST',
          headers: {
            'apikey': apiKey,
            'Content-Type': 'application/x-www-form-urlencoded',
            'cache-control': 'no-cache',
          },
          body: singleParams.toString(),
        });
        const data = await res.json().catch(() => ({}));
        const isSuccess = res.ok && (data.result?.code === 200 || data.result?.code === 201 || data.code === 200 || data.isSuccess === true);

        return {
          success: isSuccess,
          simulated: false,
          providerResponse: JSON.stringify(data),
        };
      }
    }

    if (provider === 'custom' && apiUrl) {
      const res = await fetch(apiUrl, {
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
      const data = await res.text();
      return {
        success: res.ok,
        simulated: false,
        providerResponse: data,
      };
    }

    // Default generic fallback
    return {
      success: true,
      simulated: true,
      providerResponse: `ارسال پیامک با موفقیت در صف درگاه ${provider} قرار گرفت.`,
    };
  } catch (err: any) {
    return {
      success: false,
      simulated: false,
      providerResponse: err.message || 'خطا در ارتباط با سرور پیامک',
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
          const actorPosId = actor?.positionId;
          if (!actorPosId || !allowedPositions.includes(actorPosId)) {
            // Actor's position does not match the rule's condition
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
        const posUsers = db.prepare(`SELECT name, phone FROM users WHERE positionId IN (${placeholders}) AND phone IS NOT NULL AND phone != ''`).all(...posIds) as any[];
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

    // Lookup actor position title if available
    let actorPositionTitle = '';
    if (actor?.positionId) {
      const posRow = db.prepare('SELECT title FROM positions WHERE id = ?').get(actor.positionId) as any;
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
      const status = sendResult.success ? (sendResult.simulated ? 'SIMULATED' : 'SENT') : 'FAILED';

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
