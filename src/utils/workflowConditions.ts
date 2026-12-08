import {
  WorkflowFieldCondition,
  WorkflowFieldConditionOperator,
  WorkflowFieldRoutingRule,
} from '../types';

export interface ConditionEvalRecord {
  title?: string;
  description?: string;
  productionType?: string;
  projectTypeId?: string | null;
  formId?: string | null;
  recordKind?: string;
  location?: string;
  budgetEstimated?: string | number | null;
  deadline?: string | null;
  deliveryDate?: string | null;
  createdById?: string | null;
  attachmentsCount?: number;
  requirements?: Record<string, any> | null;
  requirementsJson?: string | null;
  formFields?: Array<{ id?: string; key?: string; label?: string }> | null;
  formFieldsJson?: string | null;
}

const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';

export function normalizeConditionDigits(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const pIdx = PERSIAN_DIGITS.indexOf(ch);
    if (pIdx !== -1) {
      out += String(pIdx);
      continue;
    }
    const aIdx = ARABIC_DIGITS.indexOf(ch);
    if (aIdx !== -1) {
      out += String(aIdx);
      continue;
    }
    out += ch;
  }
  return out;
}

export function parseNumericConditionValue(val: unknown): number | null {
  if (val === null || val === undefined) return null;
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  const str = normalizeConditionDigits(String(val))
    .replace(/[,،٬\s]/g, '')
    .replace(/ریال|تومان|میلیون|هزار/g, '')
    .trim();
  if (!str) return null;
  const num = Number(str);
  return Number.isFinite(num) ? num : null;
}

function unwrapRequirementEntry(raw: any): any {
  if (
    raw &&
    typeof raw === 'object' &&
    !Array.isArray(raw) &&
    'value' in raw &&
    !('fileId' in raw) &&
    !('recordId' in raw)
  ) {
    return raw.value;
  }
  return raw;
}

function getParsedRequirements(record: ConditionEvalRecord): Record<string, any> {
  if (record.requirements && typeof record.requirements === 'object') {
    return record.requirements;
  }
  if (typeof record.requirementsJson === 'string' && record.requirementsJson.trim()) {
    try {
      const parsed = JSON.parse(record.requirementsJson);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      return {};
    }
  }
  return {};
}

function getParsedFormFields(
  record: ConditionEvalRecord
): Array<{ id?: string; key?: string; label?: string }> {
  if (Array.isArray(record.formFields)) return record.formFields;
  if (typeof record.formFieldsJson === 'string' && record.formFieldsJson.trim()) {
    try {
      const parsed = JSON.parse(record.formFieldsJson);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      return [];
    }
  }
  return [];
}

export function resolveRecordFieldValue(
  record: ConditionEvalRecord,
  condition: WorkflowFieldCondition
): any {
  const key = (condition.fieldKey || '').trim();
  if (!key) return undefined;

  if (condition.fieldSource === 'BUILTIN') {
    switch (key) {
      case 'budgetEstimated':
        return record.budgetEstimated;
      case 'productionType':
        return record.productionType;
      case 'location':
        return record.location;
      case 'title':
        return record.title;
      case 'description':
        return record.description;
      case 'recordKind':
        return record.recordKind || 'PROJECT';
      case 'attachmentsCount':
        return record.attachmentsCount ?? 0;
      case 'deadline':
        return record.deadline;
      case 'deliveryDate':
        return record.deliveryDate;
      case 'projectTypeId':
        return record.projectTypeId;
      case 'formId':
        return record.formId;
      case 'createdById':
        return record.createdById;
      default:
        return (record as any)[key];
    }
  }

  const req = getParsedRequirements(record);
  if (key in req) {
    return unwrapRequirementEntry(req[key]);
  }

  // Fallback: formFields may map between field.key and field.id (or match label)
  const fields = getParsedFormFields(record);
  const matchedField = fields.find(
    (f) => f.id === key || f.key === key || (condition.fieldLabel && f.label === condition.fieldLabel)
  );
  if (matchedField) {
    if (matchedField.id && matchedField.id in req) {
      return unwrapRequirementEntry(req[matchedField.id]);
    }
    if (matchedField.key && matchedField.key in req) {
      return unwrapRequirementEntry(req[matchedField.key]);
    }
  }

  return undefined;
}

function normalizeValueToTokens(raw: any): string[] {
  if (raw === null || raw === undefined) return [];
  if (Array.isArray(raw)) {
    const out: string[] = [];
    for (const item of raw) {
      out.push(...normalizeValueToTokens(item));
    }
    return out;
  }
  if (typeof raw === 'object') {
    const tokens: string[] = [];
    if (raw.displayLabel !== undefined) tokens.push(String(raw.displayLabel));
    if (raw.recordId !== undefined) tokens.push(String(raw.recordId));
    if (raw.fileName !== undefined) tokens.push(String(raw.fileName));
    if (raw.label !== undefined) tokens.push(String(raw.label));
    if (raw.value !== undefined) tokens.push(...normalizeValueToTokens(raw.value));
    return tokens.map((t) => normalizeConditionDigits(t).trim()).filter(Boolean);
  }
  const s = normalizeConditionDigits(String(raw)).trim();
  return s ? [s] : [];
}

function isTruthyCheck(raw: any): boolean {
  if (raw === true || raw === 1) return true;
  if (raw === false || raw === 0 || raw === null || raw === undefined) return false;
  const s = normalizeConditionDigits(String(raw)).trim().toLowerCase();
  return s === 'true' || s === '1' || s === 'yes' || s === 'بله' || s === 'دارد' || s === 'on';
}

export function evaluateWorkflowCondition(
  record: ConditionEvalRecord,
  condition: WorkflowFieldCondition
): boolean {
  if (condition.formId && record.formId && condition.formId !== record.formId) {
    // If rule explicitly scoped to another form, condition cannot match a different form
    return false;
  }

  const raw = resolveRecordFieldValue(record, condition);
  const op: WorkflowFieldConditionOperator = condition.operator || 'equals';
  const targetStr = normalizeConditionDigits(String(condition.value ?? '')).trim();
  const targetLower = targetStr.toLowerCase();

  if (op === 'is_checked') return isTruthyCheck(raw);
  if (op === 'is_unchecked') return !isTruthyCheck(raw);

  const tokens = normalizeValueToTokens(raw);
  const isEmpty =
    raw === null ||
    raw === undefined ||
    (typeof raw === 'string' && !raw.trim()) ||
    (Array.isArray(raw) && raw.length === 0) ||
    tokens.length === 0;

  if (op === 'is_empty') return isEmpty;
  if (op === 'is_not_empty') return !isEmpty;

  if (op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte') {
    const leftNum = parseNumericConditionValue(
      typeof raw === 'object' && raw !== null && 'value' in raw ? raw.value : raw
    );
    const rightNum = parseNumericConditionValue(targetStr);
    if (leftNum === null || rightNum === null) return false;
    if (op === 'gt') return leftNum > rightNum;
    if (op === 'gte') return leftNum >= rightNum;
    if (op === 'lt') return leftNum < rightNum;
    return leftNum <= rightNum;
  }

  if (op === 'equals' || op === 'not_equals') {
    // Try numeric equality first if both sides are valid numbers
    const leftNum = parseNumericConditionValue(raw);
    const rightNum = parseNumericConditionValue(targetStr);
    let eq = false;
    if (leftNum !== null && rightNum !== null) {
      eq = leftNum === rightNum;
    } else {
      eq = tokens.some((t) => t.toLowerCase() === targetLower);
    }
    return op === 'equals' ? eq : !eq;
  }

  if (op === 'contains' || op === 'not_contains') {
    const combined = tokens.join(' ').toLowerCase();
    const has = targetLower.length > 0 && combined.includes(targetLower);
    return op === 'contains' ? has : !has;
  }

  return false;
}

export function evaluateWorkflowFieldRule(
  record: ConditionEvalRecord,
  rule: WorkflowFieldRoutingRule
): boolean {
  if (!rule || rule.enabled === false) return false;
  const conditions = Array.isArray(rule.conditions) ? rule.conditions : [];
  if (conditions.length === 0) return false;
  if (rule.logic === 'OR') {
    return conditions.some((c) => evaluateWorkflowCondition(record, c));
  }
  return conditions.every((c) => evaluateWorkflowCondition(record, c));
}

export function findMatchingWorkflowFieldRule(
  record: ConditionEvalRecord,
  rules: WorkflowFieldRoutingRule[] | undefined | null
): WorkflowFieldRoutingRule | null {
  if (!Array.isArray(rules) || rules.length === 0) return null;
  for (const rule of rules) {
    if (evaluateWorkflowFieldRule(record, rule)) {
      return rule;
    }
  }
  return null;
}

export const WORKFLOW_CONDITION_OPERATOR_LABELS: Record<WorkflowFieldConditionOperator, string> = {
  equals: 'برابر است با (=)',
  not_equals: 'برابر نیست با (≠)',
  contains: 'شامل عبارت است',
  not_contains: 'شامل عبارت نیست',
  gt: 'بزرگ‌تر از (>)',
  gte: 'بزرگ‌تر یا مساوی (≥)',
  lt: 'کوچک‌تر از (<)',
  lte: 'کوچک‌تر یا مساوی (≤)',
  is_empty: 'خالی / بدون مقدار است',
  is_not_empty: 'دارای مقدار (پر شده) است',
  is_checked: 'تیک خورده / بله است',
  is_unchecked: 'تیک نخورده / خیر است',
};

export const WORKFLOW_BUILTIN_CONDITION_FIELDS: Array<{
  key: string;
  label: string;
  hint: string;
}> = [
  { key: 'budgetEstimated', label: 'مبلغ / بودجه برآوردی', hint: 'مقایسه عددی و متنی' },
  { key: 'productionType', label: 'نوع پروژه / عنوان فرم', hint: 'متن' },
  { key: 'location', label: 'محل / واحد / موقعیت', hint: 'متن' },
  { key: 'attachmentsCount', label: 'تعداد فایل‌های پیوست', hint: 'عددی' },
  { key: 'recordKind', label: 'نوع پرونده (PROJECT یا FORM)', hint: 'PROJECT / FORM' },
  { key: 'title', label: 'عنوان پرونده', hint: 'متن' },
  { key: 'description', label: 'توضیحات پرونده', hint: 'متن' },
];
