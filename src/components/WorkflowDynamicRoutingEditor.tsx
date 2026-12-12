import React from 'react';
import {
  CustomForm,
  DynamicField,
  Position,
  ProjectStructure,
  StructurePositionNode,
  User,
  WorkflowDynamicRoutingConfig,
  WorkflowFieldCondition,
  WorkflowFieldConditionOperator,
  WorkflowFieldRoutingRule,
  WorkflowStartTrigger,
  WorkflowStepConfig,
} from '../types';
import {
  WORKFLOW_BUILTIN_CONDITION_FIELDS,
  WORKFLOW_CONDITION_OPERATOR_LABELS,
} from '../utils/workflowConditions';
import {
  ArrowDown,
  ArrowUp,
  Briefcase,
  GitBranch,
  Plus,
  Route,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';

interface WorkflowDynamicRoutingEditorProps {
  mode: 'DYNAMIC_CONFIG' | 'CONDITIONAL_RULES';
  stepConfig: WorkflowStepConfig;
  stepIdx: number;
  steps: Array<{ localKey: string; title: string }>;
  onPatchConfig: (patch: Partial<WorkflowStepConfig>) => void;
  structures: ProjectStructure[];
  toolboxStructureId: string;
  structurePositionsMap: Record<string, StructurePositionNode[]>;
  positions: Position[];
  users: User[];
  customForms: CustomForm[];
  dynamicFields: DynamicField[];
  diagramStartTrigger?: WorkflowStartTrigger;
}

const DEFAULT_DYNAMIC_CFG: WorkflowDynamicRoutingConfig = {
  targetScope: 'ALLOWED_POSITIONS',
  allowedPositionRefs: [],
  allowedStepOrders: [],
  allowPickUsers: true,
  allowMultipleTargets: false,
  allowCreatorTarget: false,
  allowEndApproved: false,
  defaultAfterAction: 'NEXT_STEP',
  explicitInquiryReturn: false,
  allowSenderChooseAfterAction: false,
  allowCustomTaskTitle: false,
  promptTitle: 'انتخاب شخص بررسی‌کننده بعدی',
  pickerDisplayMode: 'SIMPLE_PERSONS',
  customButtonLabel: '',
};

export const WorkflowDynamicRoutingEditor: React.FC<WorkflowDynamicRoutingEditorProps> = ({
  mode,
  stepConfig,
  stepIdx,
  steps,
  onPatchConfig,
  structures,
  toolboxStructureId,
  structurePositionsMap,
  positions,
  users,
  customForms,
  dynamicFields,
  diagramStartTrigger,
}) => {
  const getStructureTitle = (sid?: string | null) => {
    if (!sid) return 'همه ساختارها';
    return structures.find((s) => s.id === sid)?.title || 'ساختار اختصاصی';
  };

  const getPositionTitle = (pid: string, sid?: string | null) => {
    if (sid && structurePositionsMap[sid]) {
      const node = structurePositionsMap[sid].find((sp) => sp.positionId === pid);
      if (node) return node.title;
    }
    return positions.find((p) => p.id === pid)?.title || 'سمت سازمانی';
  };

  const candidatePositions = React.useMemo(() => {
    if (toolboxStructureId && structurePositionsMap[toolboxStructureId]?.length > 0) {
      return structurePositionsMap[toolboxStructureId].map((sp) => ({
        id: sp.positionId,
        title: sp.title,
        userCount: sp.users?.length || 0,
      }));
    }
    return positions.map((p) => ({ id: p.id, title: p.title, userCount: p.userCount || 0 }));
  }, [toolboxStructureId, structurePositionsMap, positions]);

  const activeStructureTitle = getStructureTitle(toolboxStructureId || null);

  // Build grouped field catalog for condition dropdown
  const fieldOptions = React.useMemo(() => {
    const items: Array<{
      compositeKey: string;
      source: 'BUILTIN' | 'FORM_FIELD' | 'DYNAMIC_FIELD';
      formId?: string | null;
      fieldKey: string;
      label: string;
      groupLabel: string;
      fieldType?: string;
      options?: string[];
    }> = [];

    for (const bf of WORKFLOW_BUILTIN_CONDITION_FIELDS) {
      items.push({
        compositeKey: `BUILTIN::${bf.key}`,
        source: 'BUILTIN',
        fieldKey: bf.key,
        label: bf.label,
        groupLabel: 'مشخصات پایه پروژه / فرم',
        fieldType: bf.key === 'attachmentsCount' || bf.key === 'budgetEstimated' ? 'number' : 'text',
      });
    }

    const triggerFormId = diagramStartTrigger?.formId || null;
    const sortedForms = [...customForms].sort((a, b) => {
      if (a.id === triggerFormId && b.id !== triggerFormId) return -1;
      if (b.id === triggerFormId && a.id !== triggerFormId) return 1;
      return (a.title || '').localeCompare(b.title || '');
    });

    for (const frm of sortedForms) {
      for (const fld of frm.fields || []) {
        items.push({
          compositeKey: `FORM_FIELD::${frm.id}::${fld.id}`,
          source: 'FORM_FIELD',
          formId: frm.id,
          fieldKey: fld.id,
          label: `${fld.label}${frm.id === triggerFormId ? ' ★' : ''}`,
          groupLabel: `فرم: ${frm.title}`,
          fieldType: fld.fieldType,
          options: fld.options,
        });
      }
    }

    for (const df of dynamicFields) {
      let parsedOptions: string[] | undefined = undefined;
      if (df.optionsJson) {
        try {
          const parsed = JSON.parse(df.optionsJson);
          if (Array.isArray(parsed)) {
            parsedOptions = parsed.map((o) => String(o));
          }
        } catch {
          parsedOptions = undefined;
        }
      }
      items.push({
        compositeKey: `DYNAMIC_FIELD::${df.key}`,
        source: 'DYNAMIC_FIELD',
        fieldKey: df.key,
        label: df.name,
        groupLabel: 'فیلدهای داینامیک پروژه',
        fieldType: df.fieldType,
        options: parsedOptions,
      });
    }

    return items;
  }, [customForms, dynamicFields, diagramStartTrigger?.formId]);

  if (mode === 'DYNAMIC_CONFIG') {
    const dyn: WorkflowDynamicRoutingConfig = {
      ...DEFAULT_DYNAMIC_CFG,
      ...(stepConfig.dynamicRouting || {}),
    };

    const updateDyn = (patch: Partial<WorkflowDynamicRoutingConfig>) => {
      onPatchConfig({
        dynamicRouting: {
          ...dyn,
          ...patch,
        },
      });
    };

    const allowedRefs = Array.isArray(dyn.allowedPositionRefs) ? dyn.allowedPositionRefs : [];
    const allowedStepOrders = Array.isArray(dyn.allowedStepOrders) ? dyn.allowedStepOrders : [];

    const addAllowedPosRef = (positionId: string) => {
      if (!positionId) return;
      const sid = toolboxStructureId || null;
      if (allowedRefs.some((r) => r.positionId === positionId && (r.structureId || null) === sid)) {
        return;
      }
      updateDyn({
        allowedPositionRefs: [...allowedRefs, { positionId, structureId: sid }],
      });
    };

    const removeAllowedPosRef = (idx: number) => {
      updateDyn({
        allowedPositionRefs: allowedRefs.filter((_, i) => i !== idx),
      });
    };

    const toggleAllowedStep = (order: number) => {
      const has = allowedStepOrders.includes(order);
      updateDyn({
        allowedStepOrders: has
          ? allowedStepOrders.filter((o) => o !== order)
          : [...allowedStepOrders, order].sort((a, b) => a - b),
      });
    };

    return (
      <div className="p-2.5 rounded-xl bg-indigo-50/70 border border-indigo-200 space-y-2.5 text-[11px]">
        <div className="flex items-center gap-1.5 font-black text-indigo-950">
          <Route className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
          <span>تنظیمات انتخاب پویای مقصد در کارتابل</span>
        </div>

        {/* Custom Button Label */}
        <div className="p-2 rounded-lg bg-emerald-50/70 border border-emerald-200 space-y-1">
          <label className="block text-[10px] font-black text-emerald-950">
            متن دکمه اقدام / ارجاع در کارتابل:
          </label>
          <input
            type="text"
            value={dyn.customButtonLabel || stepConfig.actionLabels?.APPROVE || ''}
            onChange={(e) => {
              const val = e.target.value;
              updateDyn({ customButtonLabel: val });
              onPatchConfig({
                actionLabels: {
                  ...(stepConfig.actionLabels || {}),
                  APPROVE: val,
                },
                customSubmitButtonLabel: val,
              });
            }}
            placeholder="مثلاً: ارسال به کارشناس بعدی، ارجاع، تایید و ارسال"
            className="w-full rounded-lg bg-white border border-emerald-300 px-2.5 py-1.5 text-[11px] font-bold text-slate-900 focus:outline-none focus:border-emerald-500"
          />
          <span className="text-[9px] text-emerald-800 block">
            این متن دقیقاً روی دکمه کارتابل و دکمه تایید نهایی داخل پنجره نمایش داده می‌شود.
          </span>
        </div>

        {/* Single vs Multi Selection Rule */}
        <div className="p-2 rounded-lg bg-white border border-indigo-200 space-y-1.5">
          <label className="block text-[10px] font-black text-indigo-950">
            تعداد افراد قابل انتخاب توسط کاربر در کارتابل:
          </label>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => updateDyn({ allowMultipleTargets: false })}
              className={`px-2 py-1.5 rounded-lg border text-[10px] font-bold cursor-pointer transition ${
                dyn.allowMultipleTargets !== true
                  ? 'bg-indigo-600 text-white border-indigo-600 shadow-2xs'
                  : 'bg-slate-50 text-slate-700 border-slate-200 hover:border-indigo-300'
              }`}
            >
              فقط ۱ نفر (تک‌انتخابی)
            </button>
            <button
              type="button"
              onClick={() => updateDyn({ allowMultipleTargets: true })}
              className={`px-2 py-1.5 rounded-lg border text-[10px] font-bold cursor-pointer transition ${
                dyn.allowMultipleTargets === true
                  ? 'bg-indigo-600 text-white border-indigo-600 shadow-2xs'
                  : 'bg-slate-50 text-slate-700 border-slate-200 hover:border-indigo-300'
              }`}
            >
              چند نفر هم‌زمان (یا کل سمت)
            </button>
          </div>
          <span className="text-[9px] text-slate-500 block">
            در حالت «فقط ۱ نفر»، کاربر در کارتابل ناچار است دقیقاً یک شخص را انتخاب کند و امکان ارسال هم‌زمان به چند نفر نمایش داده نمی‌شود.
          </span>
        </div>

        {/* Picker Display Mode: Simple vs Explorer */}
        <div>
          <label className="block text-[10px] font-bold text-slate-700 mb-1">
            نحوه نمایش به کاربر در کارتابل:
          </label>
          <select
            value={dyn.pickerDisplayMode || 'SIMPLE_PERSONS'}
            onChange={(e) =>
              updateDyn({
                pickerDisplayMode: e.target.value as WorkflowDynamicRoutingConfig['pickerDisplayMode'],
              })
            }
            className="w-full rounded-lg bg-white border border-indigo-200 px-2 py-1.5 text-[11px] font-bold text-slate-900"
          >
            <option value="SIMPLE_PERSONS">
              ساده و تمیز: فقط نمایش اسامی اشخاص جهت انتخاب + دکمه ارجاع (بدون جزییات فنی)
            </option>
            <option value="FULL_EXPLORER">
              پیشرفته: کاوشگر کامل ساختارها و سمت‌ها
            </option>
          </select>
        </div>

        <div>
          <label className="block text-[10px] font-bold text-slate-700 mb-1">
            عنوان / راهنمای انتخاب مقصد برای کاربر (اختیاری):
          </label>
          <input
            type="text"
            value={dyn.promptTitle || ''}
            onChange={(e) => updateDyn({ promptTitle: e.target.value })}
            placeholder="مثلاً: انتخاب کارشناس بررسی‌کننده بعدی"
            className="w-full rounded-lg bg-white border border-indigo-200 px-2.5 py-1.5 text-[11px] text-slate-900"
          />
        </div>

        <div>
          <label className="block text-[10px] font-bold text-slate-700 mb-1">
            دامنه انتخاب‌های مجاز برای کاربر در این مرحله:
          </label>
          <select
            value={dyn.targetScope || 'ALLOWED_POSITIONS'}
            onChange={(e) =>
              updateDyn({
                targetScope: e.target.value as WorkflowDynamicRoutingConfig['targetScope'],
              })
            }
            className="w-full rounded-lg bg-white border border-indigo-200 px-2 py-1.5 text-[11px] font-bold text-slate-900"
          >
            <option value="ALLOWED_POSITIONS">فقط سمت‌های مجاز مشخص‌شده در زیر (پیشنهادی)</option>
            <option value="BOTH_STEPS_AND_POSITIONS">همه سمت‌های سازمانی + گام‌های گردش کار</option>
            <option value="ALL_POSITIONS">همه سمت‌های سازمانی (در هر ساختار)</option>
            <option value="WORKFLOW_STEPS">فقط گام‌های تعریف‌شده همین گردش کار</option>
          </select>
        </div>

        {dyn.targetScope === 'ALLOWED_POSITIONS' && (
          <div className="p-2 rounded-lg bg-white border border-indigo-200 space-y-2">
            <div className="text-[10px] font-bold text-indigo-900">
              سمت‌های مجاز برای انتخاب متصدی (ساختار فعال راست: {activeStructureTitle}):
            </div>
            {allowedRefs.length > 0 && (
              <div className="space-y-1.5">
                {allowedRefs.map((ref, idx) => {
                  const node = ref.structureId && structurePositionsMap[ref.structureId]
                    ? structurePositionsMap[ref.structureId].find((sp) => sp.positionId === ref.positionId)
                    : null;
                  const memberNames = node?.users && node.users.length > 0
                    ? node.users.map((u) => u.name).join('، ')
                    : null;
                  return (
                    <div
                      key={`${ref.positionId}-${ref.structureId || 'any'}-${idx}`}
                      className="p-1.5 rounded-lg bg-indigo-50/70 border border-indigo-200 flex items-center justify-between gap-2 text-[10px]"
                    >
                      <div className="min-w-0">
                        <div className="font-bold text-indigo-950 flex items-center gap-1">
                          <Briefcase className="w-3 h-3 text-indigo-600 shrink-0" />
                          <span className="truncate">{getPositionTitle(ref.positionId, ref.structureId)}</span>
                          {ref.structureId && (
                            <span className="text-[9px] text-indigo-600">
                              ({getStructureTitle(ref.structureId)})
                            </span>
                          )}
                        </div>
                        {memberNames && (
                          <div className="text-[9px] text-slate-600 truncate mt-0.5">
                            متصدیان ({node?.users?.length || 0} نفر): <strong className="text-emerald-800">{memberNames}</strong>
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => removeAllowedPosRef(idx)}
                        className="text-slate-400 hover:text-rose-600 cursor-pointer p-1 shrink-0"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
            <select
              value=""
              onChange={(e) => {
                if (e.target.value) addAllowedPosRef(e.target.value);
              }}
              className="w-full rounded-lg bg-slate-50 border border-slate-300 px-2 py-1 text-[11px] font-semibold text-indigo-800"
            >
              <option value="">+ افزودن سمت مجاز از «{activeStructureTitle}»...</option>
              {candidatePositions.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title} ({p.userCount} نفر)
                </option>
              ))}
            </select>
          </div>
        )}

        {dyn.targetScope === 'WORKFLOW_STEPS' && (
          <div className="p-2 rounded-lg bg-white border border-indigo-200 space-y-1.5">
            <div className="text-[10px] font-bold text-indigo-900">
              گام‌های مجاز (اگر هیچ‌کدام تیک نخورد همه گام‌ها مجاز هستند):
            </div>
            <div className="flex flex-wrap gap-1.5">
              {steps.map((st, idx) => {
                const ord = idx + 1;
                const checked = allowedStepOrders.includes(ord);
                return (
                  <label
                    key={st.localKey}
                    className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[10px] font-bold cursor-pointer ${
                      checked
                        ? 'bg-indigo-600 text-white border-indigo-600'
                        : 'bg-slate-50 text-slate-700 border-slate-200'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleAllowedStep(ord)}
                      className="sr-only"
                    />
                    <span>
                      گام {ord}: {st.title}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        )}

        <div>
          <label className="block text-[10px] font-bold text-slate-700 mb-1">
            رفتار پس از ارسال به سمت/شخص انتخاب‌شده:
          </label>
          <select
            value={
              dyn.defaultAfterAction === 'RETURN_TO_SENDER_STEP' && !dyn.explicitInquiryReturn
                ? 'NEXT_STEP'
                : dyn.defaultAfterAction || 'NEXT_STEP'
            }
            onChange={(e) => {
              const nextVal = e.target.value as WorkflowDynamicRoutingConfig['defaultAfterAction'];
              updateDyn({
                defaultAfterAction: nextVal,
                explicitInquiryReturn: nextVal === 'RETURN_TO_SENDER_STEP',
              });
            }}
            className="w-full rounded-lg bg-white border border-indigo-200 px-2 py-1.5 text-[11px] font-bold text-slate-900"
          >
            <option value="NEXT_STEP">
              ادامه مسیر از گام مقصد (با دکمه‌های تایید / اصلاح / رد همان گام) — پیشنهادی
            </option>
            <option value="RETURN_TO_SENDER_STEP">
              استعلام موقت و بازگشت به همین مرحله پس از تایید مقصد
            </option>
            <option value="DYNAMIC_CHAIN">
              زنجیره پویا (سمت مقصد هم بتواند مقصد بعدی را انتخاب کند)
            </option>
            <option value="END_APPROVED">تصویب نهایی پرونده پس از تایید سمت مقصد</option>
          </select>
        </div>

        <div className="grid grid-cols-1 gap-1.5 pt-1 border-t border-indigo-200/70">
          {[
            {
              key: 'allowPickUsers' as const,
              label: 'امکان انتخاب مستقیم کاربر / شخص خاص علاوه بر سمت',
              val: dyn.allowPickUsers !== false,
            },
            {
              key: 'allowCreatorTarget' as const,
              label: 'امکان انتخاب «ثبت‌کننده اولیه» به‌عنوان مقصد',
              val: dyn.allowCreatorTarget === true,
            },
            {
              key: 'allowEndApproved' as const,
              label: 'امکان «تصویب نهایی و اتمام» توسط همین کاربر',
              val: dyn.allowEndApproved === true,
            },
            {
              key: 'allowSenderChooseAfterAction' as const,
              label: 'ارسال‌کننده بتواند رفتار پس از اقدام مقصد را تغییر دهد',
              val: dyn.allowSenderChooseAfterAction === true,
            },
            {
              key: 'allowCustomTaskTitle' as const,
              label: 'امکان تعیین عنوان کار و اولویت (فوری/آنی) هنگام ارجاع',
              val: dyn.allowCustomTaskTitle === true,
            },
          ].map((chk) => (
            <label
              key={chk.key}
              className="flex items-center gap-2 cursor-pointer text-[10px] font-semibold text-slate-800"
            >
              <input
                type="checkbox"
                checked={chk.val}
                onChange={(e) => updateDyn({ [chk.key]: e.target.checked })}
                className="rounded text-indigo-600"
              />
              <span>{chk.label}</span>
            </label>
          ))}
        </div>
      </div>
    );
  }

  // MODE 2: CONDITIONAL_RULES BUILDER
  const rules: WorkflowFieldRoutingRule[] = Array.isArray(stepConfig.fieldRoutingRules)
    ? stepConfig.fieldRoutingRules
    : [];

  const updateRules = (nextRules: WorkflowFieldRoutingRule[]) => {
    onPatchConfig({ fieldRoutingRules: nextRules });
  };

  const addRule = () => {
    const newCond: WorkflowFieldCondition = {
      id: `cond-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      fieldSource: fieldOptions[0]?.source || 'BUILTIN',
      formId: fieldOptions[0]?.formId || null,
      fieldKey: fieldOptions[0]?.fieldKey || 'budgetEstimated',
      fieldLabel: fieldOptions[0]?.label || 'مبلغ / بودجه برآوردی',
      operator: 'equals',
      value: '',
    };
    const newRule: WorkflowFieldRoutingRule = {
      id: `rule-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      label: `شرط ${rules.length + 1}`,
      enabled: true,
      logic: 'AND',
      conditions: [newCond],
      targetKind: 'POSITIONS',
      targetStepOrder: Math.min(steps.length, stepIdx + 2),
      targetPositionRefs: [],
      targetUserIds: [],
      afterAction: 'NEXT_STEP',
      customTaskTitle: '',
    };
    updateRules([...rules, newRule]);
  };

  const patchRule = (rIdx: number, patch: Partial<WorkflowFieldRoutingRule>) => {
    updateRules(rules.map((r, i) => (i === rIdx ? { ...r, ...patch } : r)));
  };

  const removeRule = (rIdx: number) => {
    updateRules(rules.filter((_, i) => i !== rIdx));
  };

  const moveRule = (rIdx: number, dir: -1 | 1) => {
    const targetIdx = rIdx + dir;
    if (targetIdx < 0 || targetIdx >= rules.length) return;
    const copy = [...rules];
    const [item] = copy.splice(rIdx, 1);
    copy.splice(targetIdx, 0, item);
    updateRules(copy);
  };

  const fallbackTarget = stepConfig.conditionalFallbackTarget || 'NEXT_STEP';
  const fallbackRefs = Array.isArray(stepConfig.conditionalFallbackPositionRefs)
    ? stepConfig.conditionalFallbackPositionRefs
    : [];

  // Group fieldOptions by groupLabel once for clean <optgroup> rendering
  const groupedFields = React.useMemo(() => {
    const groups = new Map<string, typeof fieldOptions>();
    for (const f of fieldOptions) {
      const arr = groups.get(f.groupLabel) || [];
      arr.push(f);
      groups.set(f.groupLabel, arr);
    }
    return Array.from(groups.entries());
  }, [fieldOptions]);

  return (
    <div className="p-2.5 rounded-xl bg-violet-50/70 border border-violet-200 space-y-3 text-[11px]">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-black text-violet-950">
          <Sparkles className="w-3.5 h-3.5 text-violet-600 shrink-0" />
          <span>مسیریابی هوشمند بر اساس فیلدهای فرم / پروژه</span>
        </div>
        <button
          type="button"
          onClick={addRule}
          className="px-2 py-1 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-[10px] font-bold flex items-center gap-1 cursor-pointer shrink-0"
        >
          <Plus className="w-3 h-3" />
          <span>قانون جدید</span>
        </button>
      </div>

      <label className="flex items-start gap-2 p-2 rounded-lg bg-white border border-violet-200 cursor-pointer">
        <input
          type="checkbox"
          checked={Boolean(stepConfig.autoRouteOnEnter)}
          onChange={(e) => onPatchConfig({ autoRouteOnEnter: e.target.checked })}
          className="mt-0.5 rounded text-violet-600"
        />
        <span className="leading-relaxed text-[10px]">
          <strong className="text-violet-950 block">
            اجرای خودکار لحظه ورود به این مرحله (بدون توقف در کارتابل)
          </strong>
          <span className="text-slate-500">
            اگر فعال باشد، به‌محض ورود پرونده یا ثبت فرم، شروط زیر به‌طور خودکار بررسی و مستقیماً به سمت/گام مقصد ارسال می‌شود.
          </span>
        </span>
      </label>

      {rules.length === 0 ? (
        <div className="p-3 rounded-lg bg-white/80 border border-dashed border-violet-300 text-center text-[10px] text-slate-600">
          هنوز شرطی تعریف نشده است. روی «قانون جدید» بزنید تا بر اساس مبلغ، نوع درخواست یا فیلدهای فرم، سمت مقصد را مشخص کنید.
        </div>
      ) : (
        <div className="space-y-2.5">
          {rules.map((rule, rIdx) => {
            const conds = Array.isArray(rule.conditions) ? rule.conditions : [];
            const ruleRefs = Array.isArray(rule.targetPositionRefs) ? rule.targetPositionRefs : [];
            const ruleUsers = Array.isArray(rule.targetUserIds) ? rule.targetUserIds : [];

            const addCond = () => {
              const newCond: WorkflowFieldCondition = {
                id: `cond-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                fieldSource: fieldOptions[0]?.source || 'BUILTIN',
                formId: fieldOptions[0]?.formId || null,
                fieldKey: fieldOptions[0]?.fieldKey || 'budgetEstimated',
                fieldLabel: fieldOptions[0]?.label || '',
                operator: 'equals',
                value: '',
              };
              patchRule(rIdx, { conditions: [...conds, newCond] });
            };

            const patchCond = (cIdx: number, patch: Partial<WorkflowFieldCondition>) => {
              patchRule(rIdx, {
                conditions: conds.map((c, i) => (i === cIdx ? { ...c, ...patch } : c)),
              });
            };

            const removeCond = (cIdx: number) => {
              if (conds.length <= 1) return;
              patchRule(rIdx, { conditions: conds.filter((_, i) => i !== cIdx) });
            };

            return (
              <div
                key={rule.id}
                className="p-2.5 rounded-xl bg-white border border-violet-200 shadow-2xs space-y-2"
              >
                {/* Rule Header */}
                <div className="flex items-center gap-1.5">
                  <span className="w-5 h-5 rounded-md bg-violet-100 text-violet-800 text-[10px] font-black flex items-center justify-center shrink-0 tabular-nums">
                    {rIdx + 1}
                  </span>
                  <input
                    type="text"
                    value={rule.label}
                    onChange={(e) => patchRule(rIdx, { label: e.target.value })}
                    placeholder="نام قانون (مثلاً: مبالغ بالای ۵۰۰ میلیون)"
                    className="flex-1 min-w-0 rounded-md bg-slate-50 border border-slate-200 px-2 py-1 text-[11px] font-bold text-slate-900"
                  />
                  <button
                    type="button"
                    disabled={rIdx === 0}
                    onClick={() => moveRule(rIdx, -1)}
                    className="p-1 rounded text-slate-400 hover:text-slate-700 disabled:opacity-30 cursor-pointer"
                    title="اولویت بالاتر"
                  >
                    <ArrowUp className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    disabled={rIdx === rules.length - 1}
                    onClick={() => moveRule(rIdx, 1)}
                    className="p-1 rounded text-slate-400 hover:text-slate-700 disabled:opacity-30 cursor-pointer"
                    title="اولویت پایین‌تر"
                  >
                    <ArrowDown className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => removeRule(rIdx)}
                    className="p-1 rounded text-slate-400 hover:text-rose-600 cursor-pointer"
                    title="حذف قانون"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>

                {/* Logic AND/OR */}
                {conds.length > 1 && (
                  <div className="flex items-center gap-1.5 text-[10px]">
                    <span className="text-slate-500 font-semibold">ترکیب شروط:</span>
                    <button
                      type="button"
                      onClick={() => patchRule(rIdx, { logic: 'AND' })}
                      className={`px-2 py-0.5 rounded font-bold cursor-pointer border ${
                        rule.logic !== 'OR'
                          ? 'bg-violet-600 text-white border-violet-600'
                          : 'bg-slate-50 text-slate-600 border-slate-200'
                      }`}
                    >
                      همه برقرار باشند (و)
                    </button>
                    <button
                      type="button"
                      onClick={() => patchRule(rIdx, { logic: 'OR' })}
                      className={`px-2 py-0.5 rounded font-bold cursor-pointer border ${
                        rule.logic === 'OR'
                          ? 'bg-violet-600 text-white border-violet-600'
                          : 'bg-slate-50 text-slate-600 border-slate-200'
                      }`}
                    >
                      حداقل یکی برقرار باشد (یا)
                    </button>
                  </div>
                )}

                {/* Conditions */}
                <div className="space-y-1.5">
                  {conds.map((cond, cIdx) => {
                    const matchedFieldMeta = fieldOptions.find(
                      (fo) =>
                        fo.source === cond.fieldSource &&
                        fo.fieldKey === cond.fieldKey &&
                        (!fo.formId || !cond.formId || fo.formId === cond.formId)
                    );
                    const selectValue = matchedFieldMeta?.compositeKey || '__CUSTOM__';
                    const hideValue =
                      cond.operator === 'is_empty' ||
                      cond.operator === 'is_not_empty' ||
                      cond.operator === 'is_checked' ||
                      cond.operator === 'is_unchecked';

                    return (
                      <div
                        key={cond.id}
                        className="p-2 rounded-lg bg-slate-50 border border-slate-200 space-y-1.5"
                      >
                        <div className="flex items-center gap-1">
                          <select
                            value={selectValue}
                            onChange={(e) => {
                              const val = e.target.value;
                              if (val === '__CUSTOM__') {
                                patchCond(cIdx, {
                                  fieldSource: 'FORM_FIELD',
                                  formId: null,
                                  fieldKey: cond.fieldKey || '',
                                });
                                return;
                              }
                              const found = fieldOptions.find((f) => f.compositeKey === val);
                              if (found) {
                                patchCond(cIdx, {
                                  fieldSource: found.source,
                                  formId: found.formId || null,
                                  fieldKey: found.fieldKey,
                                  fieldLabel: found.label.replace(' ★', ''),
                                });
                              }
                            }}
                            className="flex-1 min-w-0 rounded-md bg-white border border-slate-300 px-1.5 py-1 text-[10px] font-bold text-slate-900"
                          >
                            {groupedFields.map(([gLabel, arr]) => (
                              <optgroup key={gLabel} label={gLabel}>
                                {arr.map((f) => (
                                  <option key={f.compositeKey} value={f.compositeKey}>
                                    {f.label}
                                  </option>
                                ))}
                              </optgroup>
                            ))}
                            <option value="__CUSTOM__">کد دستی فیلد (سفارشی)...</option>
                          </select>

                          {conds.length > 1 && (
                            <button
                              type="button"
                              onClick={() => removeCond(cIdx)}
                              className="p-0.5 text-slate-400 hover:text-rose-600 cursor-pointer"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          )}
                        </div>

                        {selectValue === '__CUSTOM__' && (
                          <input
                            type="text"
                            value={cond.fieldKey}
                            onChange={(e) => patchCond(cIdx, { fieldKey: e.target.value })}
                            placeholder="شناسه یا کلید فیلد..."
                            className="w-full rounded-md bg-white border border-slate-300 px-2 py-1 text-[10px] text-slate-800"
                          />
                        )}

                        <div className="grid grid-cols-2 gap-1">
                          <select
                            value={cond.operator}
                            onChange={(e) =>
                              patchCond(cIdx, {
                                operator: e.target.value as WorkflowFieldConditionOperator,
                              })
                            }
                            className="rounded-md bg-white border border-slate-300 px-1.5 py-1 text-[10px] font-semibold text-slate-800"
                          >
                            {Object.entries(WORKFLOW_CONDITION_OPERATOR_LABELS).map(([k, lbl]) => (
                              <option key={k} value={k}>
                                {lbl}
                              </option>
                            ))}
                          </select>

                          {!hideValue && (
                            matchedFieldMeta?.options && matchedFieldMeta.options.length > 0 ? (
                              <select
                                value={cond.value || ''}
                                onChange={(e) => patchCond(cIdx, { value: e.target.value })}
                                className="rounded-md bg-white border border-slate-300 px-1.5 py-1 text-[10px] text-slate-900"
                              >
                                <option value="">انتخاب مقدار...</option>
                                {matchedFieldMeta.options.map((opt) => (
                                  <option key={opt} value={opt}>
                                    {opt}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <input
                                type="text"
                                value={cond.value || ''}
                                onChange={(e) => patchCond(cIdx, { value: e.target.value })}
                                placeholder="مقدار مقایسه..."
                                className="rounded-md bg-white border border-slate-300 px-2 py-1 text-[10px] text-slate-900"
                              />
                            )
                          )}
                        </div>
                      </div>
                    );
                  })}

                  <button
                    type="button"
                    onClick={addCond}
                    className="text-[10px] font-bold text-violet-700 hover:text-violet-900 flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    <span>+ افزودن شرط دیگر به این قانون</span>
                  </button>
                </div>

                {/* Matched Rule Destination */}
                <div className="pt-2 border-t border-slate-100 space-y-1.5">
                  <label className="block text-[10px] font-bold text-emerald-900">
                    در صورت برقراری شرط، ارسال شود به:
                  </label>
                  <select
                    value={rule.targetKind}
                    onChange={(e) =>
                      patchRule(rIdx, {
                        targetKind: e.target.value as WorkflowFieldRoutingRule['targetKind'],
                      })
                    }
                    className="w-full rounded-md bg-emerald-50/70 border border-emerald-300 px-2 py-1.5 text-[11px] font-bold text-emerald-950"
                  >
                    <option value="POSITIONS">سمت سازمانی مشخص (از ساختار فعال راست)</option>
                    <option value="STEP">گام مشخصی از همین گردش کار</option>
                    <option value="USERS">کاربر / شخص خاص</option>
                    <option value="DYNAMIC_PICKER">باز کردن انتخاب دستی سمت توسط کاربر</option>
                    <option value="CREATOR">ثبت‌کننده اولیه پرونده</option>
                    <option value="END_APPROVED">تصویب نهایی و اتمام گردش کار</option>
                  </select>

                  {rule.targetKind === 'STEP' && (
                    <select
                      value={rule.targetStepOrder || 1}
                      onChange={(e) =>
                        patchRule(rIdx, { targetStepOrder: parseInt(e.target.value, 10) })
                      }
                      className="w-full rounded-md bg-white border border-slate-300 px-2 py-1 text-[10px] font-semibold"
                    >
                      {steps.map((st, idx) => (
                        <option key={st.localKey} value={idx + 1}>
                          گام {idx + 1}: {st.title}
                        </option>
                      ))}
                    </select>
                  )}

                  {rule.targetKind === 'POSITIONS' && (
                    <div className="space-y-1.5">
                      {ruleRefs.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {ruleRefs.map((ref, pIdx) => (
                            <span
                              key={`${ref.positionId}-${ref.structureId || 'any'}-${pIdx}`}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-indigo-50 border border-indigo-200 text-[10px] font-bold text-indigo-950"
                            >
                              <Briefcase className="w-2.5 h-2.5 text-indigo-600" />
                              <span>{getPositionTitle(ref.positionId, ref.structureId)}</span>
                              {ref.structureId && (
                                <span className="text-[9px] text-indigo-600">
                                  ({getStructureTitle(ref.structureId)})
                                </span>
                              )}
                              <button
                                type="button"
                                onClick={() =>
                                  patchRule(rIdx, {
                                    targetPositionRefs: ruleRefs.filter((_, idx) => idx !== pIdx),
                                  })
                                }
                                className="text-slate-400 hover:text-rose-600 cursor-pointer"
                              >
                                <X className="w-2.5 h-2.5" />
                              </button>
                            </span>
                          ))}
                        </div>
                      )}
                      <select
                        value=""
                        onChange={(e) => {
                          const pid = e.target.value;
                          if (!pid) return;
                          const sid = toolboxStructureId || null;
                          if (
                            !ruleRefs.some(
                              (r) => r.positionId === pid && (r.structureId || null) === sid
                            )
                          ) {
                            patchRule(rIdx, {
                              targetPositionRefs: [...ruleRefs, { positionId: pid, structureId: sid }],
                            });
                          }
                        }}
                        className="w-full rounded-md bg-white border border-slate-300 px-2 py-1 text-[10px] font-semibold text-indigo-800"
                      >
                        <option value="">+ افزودن سمت از «{activeStructureTitle}»...</option>
                        {candidatePositions.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.title} ({p.userCount} نفر)
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {rule.targetKind === 'USERS' && (
                    <div className="space-y-1.5">
                      {ruleUsers.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {ruleUsers.map((uid) => {
                            const u = users.find((x) => x.id === uid);
                            return (
                              <span
                                key={uid}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[10px] font-bold text-emerald-950"
                              >
                                <UserCheck className="w-2.5 h-2.5 text-emerald-600" />
                                <span>{u?.name || uid}</span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    patchRule(rIdx, {
                                      targetUserIds: ruleUsers.filter((id) => id !== uid),
                                    })
                                  }
                                  className="text-slate-400 hover:text-rose-600 cursor-pointer"
                                >
                                  <X className="w-2.5 h-2.5" />
                                </button>
                              </span>
                            );
                          })}
                        </div>
                      )}
                      <select
                        value=""
                        onChange={(e) => {
                          const uid = e.target.value;
                          if (uid && !ruleUsers.includes(uid)) {
                            patchRule(rIdx, { targetUserIds: [...ruleUsers, uid] });
                          }
                        }}
                        className="w-full rounded-md bg-white border border-slate-300 px-2 py-1 text-[10px] text-slate-800"
                      >
                        <option value="">+ افزودن کاربر مقصد...</option>
                        {users
                          .filter((u) => !ruleUsers.includes(u.id))
                          .map((u) => (
                            <option key={u.id} value={u.id}>
                              {u.name} (@{u.username})
                            </option>
                          ))}
                      </select>
                    </div>
                  )}

                  {(rule.targetKind === 'POSITIONS' ||
                    rule.targetKind === 'USERS' ||
                    rule.targetKind === 'CREATOR') && (
                    <div className="grid grid-cols-1 gap-1 pt-1">
                      <select
                        value={rule.afterAction || 'NEXT_STEP'}
                        onChange={(e) =>
                          patchRule(rIdx, {
                            afterAction: e.target.value as WorkflowFieldRoutingRule['afterAction'],
                          })
                        }
                        className="w-full rounded-md bg-slate-50 border border-slate-300 px-2 py-1 text-[10px] font-semibold text-slate-800"
                      >
                        <option value="NEXT_STEP">پس از تایید مقصد ← ادامه به گام بعد</option>
                        <option value="RETURN_TO_SENDER_STEP">
                          پس از تایید مقصد ← بازگشت به کارتابل همین گام
                        </option>
                        <option value="DYNAMIC_CHAIN">
                          پس از تایید مقصد ← مقصد خودش سمت بعدی را انتخاب کند
                        </option>
                        <option value="CUSTOM_STEP">
                          پس از تایید مقصد ← رفتن به گام دلخواه
                        </option>
                        <option value="END_APPROVED">
                          پس از تایید مقصد ← تصویب نهایی پرونده
                        </option>
                      </select>

                      {rule.afterAction === 'CUSTOM_STEP' && (
                        <select
                          value={rule.continuationStepOrder || 1}
                          onChange={(e) =>
                            patchRule(rIdx, { continuationStepOrder: parseInt(e.target.value, 10) })
                          }
                          className="w-full rounded-md bg-white border border-slate-300 px-2 py-1 text-[10px]"
                        >
                          {steps.map((st, idx) => (
                            <option key={st.localKey} value={idx + 1}>
                              گام {idx + 1}: {st.title}
                            </option>
                          ))}
                        </select>
                      )}

                      <input
                        type="text"
                        value={rule.customTaskTitle || ''}
                        onChange={(e) => patchRule(rIdx, { customTaskTitle: e.target.value })}
                        placeholder="عنوان کار اختصاصی در کارتابل مقصد (اختیاری)"
                        className="w-full rounded-md bg-white border border-slate-200 px-2 py-1 text-[10px]"
                      />
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Fallback when no rule matched */}
      <div className="p-2.5 rounded-xl bg-white border border-violet-200 space-y-2">
        <div className="flex items-center gap-1.5 text-[10px] font-black text-slate-800">
          <GitBranch className="w-3.5 h-3.5 text-slate-500" />
          <span>مسیر پیش‌فرض (وقتی هیچ‌یک از شروط بالا برقرار نباشد):</span>
        </div>
        <select
          value={fallbackTarget}
          onChange={(e) =>
            onPatchConfig({
              conditionalFallbackTarget: e.target.value as WorkflowStepConfig['conditionalFallbackTarget'],
            })
          }
          className="w-full rounded-lg bg-slate-50 border border-slate-300 px-2 py-1.5 text-[11px] font-bold text-slate-900"
        >
          <option value="NEXT_STEP">ادامه عادی به گام بعدی (یا پایان تایید)</option>
          <option value="CUSTOM_STEP">ارسال به یک گام مشخص</option>
          <option value="POSITIONS">ارسال به سمت سازمانی مشخص</option>
          <option value="DYNAMIC_PICKER">باز کردن انتخاب دستی سمت توسط کاربر</option>
          <option value="END_APPROVED">تصویب نهایی و اتمام گردش کار</option>
        </select>

        {fallbackTarget === 'CUSTOM_STEP' && (
          <select
            value={stepConfig.conditionalFallbackStepOrder || 1}
            onChange={(e) =>
              onPatchConfig({ conditionalFallbackStepOrder: parseInt(e.target.value, 10) })
            }
            className="w-full rounded-lg bg-white border border-slate-300 px-2 py-1 text-[11px]"
          >
            {steps.map((st, idx) => (
              <option key={st.localKey} value={idx + 1}>
                گام {idx + 1}: {st.title}
              </option>
            ))}
          </select>
        )}

        {fallbackTarget === 'POSITIONS' && (
          <div className="space-y-1.5">
            {fallbackRefs.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {fallbackRefs.map((ref, idx) => (
                  <span
                    key={`${ref.positionId}-${ref.structureId || 'any'}-${idx}`}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-indigo-50 border border-indigo-200 text-[10px] font-bold"
                  >
                    <span>{getPositionTitle(ref.positionId, ref.structureId)}</span>
                    <button
                      type="button"
                      onClick={() =>
                        onPatchConfig({
                          conditionalFallbackPositionRefs: fallbackRefs.filter((_, i) => i !== idx),
                        })
                      }
                      className="text-slate-400 hover:text-rose-600 cursor-pointer"
                    >
                      <X className="w-2.5 h-2.5" />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <select
              value=""
              onChange={(e) => {
                const pid = e.target.value;
                if (!pid) return;
                const sid = toolboxStructureId || null;
                if (
                  !fallbackRefs.some((r) => r.positionId === pid && (r.structureId || null) === sid)
                ) {
                  onPatchConfig({
                    conditionalFallbackPositionRefs: [
                      ...fallbackRefs,
                      { positionId: pid, structureId: sid },
                    ],
                  });
                }
              }}
              className="w-full rounded-lg bg-white border border-slate-300 px-2 py-1 text-[10px] font-semibold text-indigo-800"
            >
              <option value="">+ افزودن سمت پیش‌فرض از «{activeStructureTitle}»...</option>
              {candidatePositions.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title} ({p.userCount} نفر)
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {rules.some((r) => r.targetKind === 'DYNAMIC_PICKER') ||
      fallbackTarget === 'DYNAMIC_PICKER' ? (
        <div className="pt-1 flex items-center gap-1.5 text-[10px] text-indigo-700 font-semibold">
          <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
          <span>تنظیمات عمومی پنجره انتخاب دستی را می‌توانید با فعال‌کردن «امکان تغییر/انتخاب سمت در کارتابل» در تنظیمات گام شخصی‌سازی کنید.</span>
        </div>
      ) : null}
    </div>
  );
};
