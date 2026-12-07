import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Coins,
  FileSpreadsheet,
  GitBranch,
  Layers,
  Lock,
  MapPin,
  Paperclip,
  Plus,
  Search,
  Send,
  Trash2,
  Users,
} from 'lucide-react';
import {
  CustomEntity,
  CustomForm,
  DynamicField,
  Project,
  User,
  Workflow,
} from '../types';
import { api, formatFileSize } from '../services/api';
import { formatBudgetDisplay, formatCurrencyInput } from '../utils/formatters';
import { hasPerm } from '../utils/permissions';
import { extractFormFieldValue, FormFieldInput } from './DynamicFormFieldInput';
import { FormSubmissionModal } from './FormSubmissionModal';
import { PersianDatePicker } from './PersianDatePicker';
import { ProjectCard } from './ProjectCard';

interface SingleFormWorkspaceProps {
  form: CustomForm;
  currentUser: User;
  submissions: Project[];
  workflows: Workflow[];
  entities: CustomEntity[];
  dynamicFields: DynamicField[];
  onRefreshData: () => void;
  onOpenWorkflowModal: (project: Project) => void;
  onOpenVoteModal: (project: Project) => void;
}

export const SingleFormWorkspace: React.FC<SingleFormWorkspaceProps> = ({
  form,
  currentUser,
  submissions,
  workflows,
  entities,
  dynamicFields,
  onRefreshData,
  onOpenWorkflowModal,
  onOpenVoteModal,
}) => {
  const canSubmit = hasPerm(currentUser, 'forms.submit');
  const canViewAll =
    currentUser.role === 'ADMIN' ||
    hasPerm(currentUser, ['forms.view_all', 'forms.manage', 'project_list.view']);
  const canViewOwn = !canViewAll && hasPerm(currentUser, 'forms.view');
  const canSeeSubmissionsList = canViewAll || canViewOwn || hasPerm(currentUser, 'forms.delete');

  // List & filter state (used when canSeeSubmissionsList is true)
  const [fillModalOpen, setFillModalOpen] = useState(false);
  const [viewingSubmission, setViewingSubmission] = useState<Project | null>(null);
  const [editingSubmission, setEditingSubmission] = useState<Project | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  // Inline submit state (used when user ONLY has submit permission without list-viewing permission)
  const defaultWfId = useMemo(() => {
    if (form.defaultWorkflowId) return form.defaultWorkflowId;
    const matchingTriggers = workflows
      .filter((w) => {
        const trig = w.diagram?.startTrigger;
        if (!trig || trig.event !== 'PROJECT_CREATED') return false;
        if (trig.recordKind === 'PROJECT' || Boolean(trig.projectTypeId)) return false;
        if (trig.formId && trig.formId !== form.id) return false;
        if (
          trig.creatorPositionId &&
          !currentUser?.structurePositions?.some((sp) => sp.positionId === trig.creatorPositionId)
        ) {
          return false;
        }
        return w.steps.length > 0;
      })
      .sort((a, b) => {
        const ta = a.diagram?.startTrigger;
        const tb = b.diagram?.startTrigger;
        const scoreA =
          (ta?.formId ? 5 : 0) +
          (ta?.recordKind === 'FORM' ? 2 : 0) +
          (ta?.creatorPositionId ? 4 : 0) +
          (a.isDefault ? 1 : 0);
        const scoreB =
          (tb?.formId ? 5 : 0) +
          (tb?.recordKind === 'FORM' ? 2 : 0) +
          (tb?.creatorPositionId ? 4 : 0) +
          (b.isDefault ? 1 : 0);
        return scoreB - scoreA;
      });
    if (matchingTriggers[0]) return matchingTriggers[0].id;
    const defWf = workflows.find((w) => w.isDefault) || workflows[0];
    return defWf?.id || '';
  }, [form.defaultWorkflowId, form.id, workflows, currentUser?.structurePositions]);

  const [title, setTitle] = useState('');
  const [code, setCode] = useState('');
  const [description, setDescription] = useState('');
  const [location, setLocation] = useState('');
  const [deadline, setDeadline] = useState('');
  const [budgetEstimated, setBudgetEstimated] = useState('');
  const [selectedWorkflowId, setSelectedWorkflowId] = useState(defaultWfId);
  const [requirements, setRequirements] = useState<Record<string, any>>({});
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [submitSuccessInfo, setSubmitSuccessInfo] = useState<{
    trackingCode?: string;
    title: string;
  } | null>(null);

  const formSubmissions = useMemo(
    () => submissions.filter((s) => s.formId === form.id),
    [submissions, form.id]
  );

  const filteredSubmissions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return formSubmissions.filter((sub) => {
      if (statusFilter && sub.status !== statusFilter) return false;
      if (q) {
        const hay = [
          sub.title,
          sub.code,
          sub.workflowTrackingCode,
          sub.creatorName,
          sub.workflowTitle,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [formSubmissions, statusFilter, searchQuery]);

  const counts = useMemo(
    () => ({
      total: formSubmissions.length,
      inReview: formSubmissions.filter((s) => s.status === 'IN_REVIEW').length,
      needsRevision: formSubmissions.filter((s) => s.status === 'NEEDS_REVISION').length,
      approved: formSubmissions.filter((s) => s.status === 'APPROVED').length,
      rejected: formSubmissions.filter((s) => s.status === 'REJECTED').length,
    }),
    [formSubmissions]
  );

  const handleDeleteSubmission = async (submissionId: string) => {
    try {
      await api.deleteFormSubmission(submissionId);
      onRefreshData();
    } catch (err: any) {
      alert(err.message || 'خطا در حذف فرم ثبت‌شده');
    }
  };

  const titleLabel = form.titleLabel || 'عنوان درخواست / فرم';
  const effectiveWorkflowId = selectedWorkflowId || defaultWfId;
  const selectedWf = useMemo(
    () => workflows.find((w) => w.id === effectiveWorkflowId) || null,
    [workflows, effectiveWorkflowId]
  );
  const canSelectWorkflow = Boolean(
    form.allowWorkflowSelect || hasPerm(currentUser, 'forms.manage')
  );

  const validateInlineForm = (): string | null => {
    if (!title.trim()) {
      return `وارد کردن «${titleLabel}» الزامی است.`;
    }
    for (const fld of form.fields || []) {
      if (!fld.required) continue;
      const val = extractFormFieldValue(requirements, fld.id);
      if (fld.fieldType === 'checkbox') {
        if (val !== true) return `تایید فیلد الزامی «${fld.label}» ضروری است.`;
      } else if (fld.fieldType === 'number' || fld.fieldType === 'currency') {
        if (val === undefined || val === null || String(val).trim() === '' || Number.isNaN(Number(val))) {
          return `مقدار عددی معتبر برای «${fld.label}» الزامی است.`;
        }
      } else if (fld.fieldType === 'multiselect') {
        if (!Array.isArray(val) || val.length === 0) {
          return `انتخاب حداقل یک گزینه برای «${fld.label}» الزامی است.`;
        }
      } else if (fld.fieldType === 'file') {
        if (!val || typeof val !== 'object' || (!val.fileId && !val.fileName)) {
          return `بارگذاری فایل برای «${fld.label}» الزامی است.`;
        }
      } else if (fld.fieldType === 'entity' || fld.fieldType === 'entity_select') {
        if (!val || (typeof val === 'object' && !val.recordId && !val.displayLabel)) {
          return `انتخاب رکورد «${fld.label}» الزامی است.`;
        }
      } else if (fld.fieldType === 'entity_multiselect') {
        if (!val || !Array.isArray(val.recordIds) || val.recordIds.length === 0) {
          return `انتخاب حداقل یک رکورد برای «${fld.label}» الزامی است.`;
        }
      } else if (val === undefined || val === null || String(val).trim() === '') {
        return `تکمیل فیلد الزامی «${fld.label}» ضروری است.`;
      }
    }
    return null;
  };

  const resetInlineFields = () => {
    setTitle('');
    setCode('');
    setDescription('');
    setLocation('');
    setDeadline('');
    setBudgetEstimated('');
    setRequirements({});
    setPendingFiles([]);
    setSelectedWorkflowId(defaultWfId);
  };

  const handleInlineSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError('');
    setSubmitSuccessInfo(null);
    const errMsg = validateInlineForm();
    if (errMsg) {
      setSubmitError(errMsg);
      return;
    }

    setSubmitting(true);
    try {
      const created = await api.submitForm({
        formId: form.id,
        title: title.trim(),
        code: code.trim() || undefined,
        description: description.trim(),
        location: location.trim(),
        deadline: deadline.trim(),
        budgetEstimated: budgetEstimated.trim(),
        requirements,
        ...(canSelectWorkflow && effectiveWorkflowId ? { workflowId: effectiveWorkflowId } : {}),
      });

      if (form.showAttachments && pendingFiles.length > 0 && created.submissionId) {
        for (const file of pendingFiles) {
          await api.uploadProjectAttachmentStream(created.submissionId, file);
        }
      }

      setSubmitSuccessInfo({
        trackingCode: created.workflowTrackingCode,
        title: title.trim(),
      });
      resetInlineFields();
      onRefreshData();
    } catch (err: any) {
      setSubmitError(err.message || 'خطا در ثبت فرم');
    } finally {
      setSubmitting(false);
    }
  };

  // Mode 1: Submit-only user (can fill & submit, cannot view submissions list)
  if (canSubmit && !canSeeSubmissionsList) {
    return (
      <div className="max-w-3xl mx-auto space-y-4">
        {submitSuccessInfo && (
          <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-900 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <p className="text-xs sm:text-sm font-extrabold">
                  فرم «{submitSuccessInfo.title}» با موفقیت ثبت و به گردش کار ارسال شد.
                </p>
                {submitSuccessInfo.trackingCode && (
                  <p className="text-xs text-emerald-800">
                    کد رهگیری گردش کار:{' '}
                    <span dir="ltr" className="font-mono font-bold">
                      {submitSuccessInfo.trackingCode}
                    </span>
                  </p>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setSubmitSuccessInfo(null)}
              className="px-3 py-1.5 rounded-xl bg-white border border-emerald-300 text-xs font-bold text-emerald-800 hover:bg-emerald-100 transition cursor-pointer"
            >
              بستن پیام
            </button>
          </div>
        )}

        <form
          onSubmit={handleInlineSubmit}
          className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 space-y-5"
        >
          <div className="flex items-start justify-between gap-3 pb-4 border-b border-slate-100">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 border border-indigo-200 flex items-center justify-center shrink-0">
                <FileSpreadsheet className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h2 className="text-base font-extrabold text-slate-900 truncate">
                  {form.title}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {form.description || 'فرم زیر را تکمیل کرده و برای بررسی به گردش کار ارسال کنید.'}
                </p>
              </div>
            </div>
          </div>

          {submitError && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">
              {submitError}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <div className="sm:col-span-2">
              <label className="block text-xs font-bold text-slate-800 mb-1">
                {titleLabel} *
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={`وارد کردن ${titleLabel}...`}
                className="w-full rounded-xl bg-white border border-slate-300 px-3.5 py-2 text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-800 mb-1">
                شماره / کد فرم
              </label>
              <input
                type="text"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder={`${form.codePrefix || 'FRM'}-1405`}
                dir="ltr"
                className="w-full rounded-xl bg-white border border-slate-300 px-3.5 py-2 text-xs sm:text-sm font-mono text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-indigo-500 text-left"
              />
            </div>
          </div>

          {(form.showLocation || form.showDeadline || form.showBudget) && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
              {form.showLocation && (
                <div>
                  <label className="block text-xs font-bold text-slate-800 mb-1 flex items-center gap-1">
                    <MapPin className="w-3.5 h-3.5 text-slate-500" />
                    <span>موقعیت / واحد</span>
                  </label>
                  <input
                    type="text"
                    value={location}
                    onChange={(e) => setLocation(e.target.value)}
                    placeholder="نام واحد یا محل..."
                    className="w-full rounded-xl bg-white border border-slate-300 px-3 py-2 text-xs sm:text-sm text-slate-900 focus:outline-none focus:border-indigo-500"
                  />
                </div>
              )}

              {form.showDeadline && (
                <div>
                  <PersianDatePicker
                    value={deadline}
                    onChange={setDeadline}
                    label="مهلت بررسی"
                    placeholder="انتخاب تاریخ شمسی..."
                  />
                </div>
              )}

              {form.showBudget && (
                <div>
                  <label className="block text-xs font-bold text-slate-800 mb-1 flex items-center justify-between gap-1">
                    <span className="flex items-center gap-1">
                      <Coins className="w-3.5 h-3.5 text-slate-500" />
                      <span>مبلغ برآوردی</span>
                    </span>
                    {budgetEstimated && (
                      <span className="text-[10px] font-bold text-indigo-700">
                        {formatBudgetDisplay(budgetEstimated)}
                      </span>
                    )}
                  </label>
                  <input
                    type="text"
                    value={budgetEstimated}
                    onChange={(e) => setBudgetEstimated(formatCurrencyInput(e.target.value))}
                    placeholder="۰ تومان"
                    className="w-full rounded-xl bg-white border border-slate-300 px-3 py-2 text-xs sm:text-sm font-semibold text-slate-900 focus:outline-none focus:border-indigo-500 tabular-nums"
                  />
                </div>
              )}
            </div>
          )}

          {(form.fields || []).length > 0 && (
            <div className="p-4 rounded-2xl bg-slate-50/80 border border-slate-200 space-y-3.5">
              <div className="text-xs font-extrabold text-slate-800">
                فیلدها و اطلاعات اختصاصی فرم
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                {(form.fields || []).map((fld) => {
                  const isWide =
                    fld.fieldType === 'textarea' ||
                    fld.fieldType === 'entity' ||
                    fld.fieldType === 'multiselect' ||
                    fld.fieldType === 'entity_multiselect';
                  const val = extractFormFieldValue(requirements, fld.id);
                  return (
                    <div key={fld.id} className={isWide ? 'md:col-span-2' : ''}>
                      <label className="block text-xs font-bold text-slate-800 mb-1.5 flex items-center justify-between gap-2">
                        <span>
                          {fld.label}
                          {fld.required && <span className="text-rose-500 mr-1">*</span>}
                        </span>
                        {fld.unit && fld.fieldType !== 'number' && fld.fieldType !== 'currency' && (
                          <span className="text-[10px] font-normal text-slate-400">
                            ({fld.unit})
                          </span>
                        )}
                      </label>
                      <FormFieldInput
                        field={fld}
                        value={val}
                        onChange={(nextVal) =>
                          setRequirements((prev) => ({ ...prev, [fld.id]: nextVal }))
                        }
                        entities={entities}
                        onEntityRecordCreated={onRefreshData}
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div>
            <label className="block text-xs font-bold text-slate-800 mb-1">
              توضیحات تکمیلی
            </label>
            <textarea
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="شرح درخواست یا یادداشت‌های تکمیلی..."
              className="w-full rounded-xl bg-white border border-slate-300 px-3.5 py-2 text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-indigo-500 leading-relaxed whitespace-pre-wrap"
            />
          </div>

          {workflows.length > 0 && (
            <div className="p-4 rounded-2xl bg-indigo-50/50 border border-indigo-200/80 space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-xs font-extrabold text-indigo-950 flex items-center gap-1.5">
                  <GitBranch className="w-4 h-4 text-indigo-600" />
                  <span>گردش کار سازمانی متصل به این فرم</span>
                </span>
                {selectedWf && (
                  <span className="text-[11px] font-bold text-indigo-700 bg-white border border-indigo-200 px-2.5 py-0.5 rounded-lg tabular-nums">
                    {selectedWf.steps.length} مرحله
                  </span>
                )}
              </div>

              {canSelectWorkflow ? (
                <select
                  value={effectiveWorkflowId}
                  onChange={(e) => setSelectedWorkflowId(e.target.value)}
                  className="w-full rounded-xl bg-white border border-slate-300 px-3 py-2 text-xs sm:text-sm font-bold text-slate-900 focus:outline-none focus:border-indigo-500 cursor-pointer"
                >
                  {workflows.map((wf) => (
                    <option key={wf.id} value={wf.id}>
                      {wf.title} ({wf.steps.length} مرحله)
                    </option>
                  ))}
                </select>
              ) : (
                <div className="px-3 py-2 rounded-xl bg-white border border-indigo-200 text-xs font-bold text-slate-800">
                  {selectedWf?.title || form.defaultWorkflowTitle || 'گردش کار پیش‌فرض سیستم'}
                </div>
              )}

              {selectedWf && selectedWf.steps.length > 0 && (
                <div className="text-[11px] text-slate-600 flex items-center gap-1.5 flex-wrap pt-1">
                  <Users className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                  <span className="text-slate-500">مسیر گردش:</span>
                  <span className="font-semibold text-slate-800">
                    {selectedWf.steps
                      .map((s) => {
                        const posLabel =
                          s.config?.assigneeMode === 'CREATOR'
                            ? 'ثبت‌کننده'
                            : s.positions && s.positions.length > 0
                            ? s.positions.map((p) => p.title).join(' + ')
                            : s.positionTitle;
                        return posLabel ? `${s.title} (${posLabel})` : s.title;
                      })
                      .join(' ← ')}
                  </span>
                </div>
              )}
            </div>
          )}

          {form.showAttachments && (
            <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                  <Paperclip className="w-3.5 h-3.5 text-indigo-600" />
                  <span>فایل‌های پیوست فرم (اختیاری)</span>
                </span>
                <label className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white hover:bg-indigo-50 border border-slate-300 text-xs font-bold text-indigo-700 cursor-pointer transition">
                  <Plus className="w-3.5 h-3.5" />
                  <span>انتخاب فایل</span>
                  <input
                    type="file"
                    multiple
                    className="hidden"
                    onChange={(e) => {
                      const files = Array.from(e.target.files || []);
                      if (files.length > 0) {
                        setPendingFiles((prev) => [...prev, ...files]);
                      }
                      e.target.value = '';
                    }}
                  />
                </label>
              </div>
              {pendingFiles.length > 0 && (
                <div className="space-y-1.5">
                  {pendingFiles.map((f, idx) => (
                    <div
                      key={`${f.name}-${idx}`}
                      className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-white border border-slate-200 text-xs"
                    >
                      <span className="truncate font-semibold text-slate-800">
                        {f.name}{' '}
                        <span className="text-[10px] text-slate-400">
                          ({formatFileSize(f.size)})
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setPendingFiles((prev) => prev.filter((_, i) => i !== idx))
                        }
                        className="p-1 text-rose-500 hover:bg-rose-50 rounded cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-100">
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs sm:text-sm font-bold transition cursor-pointer disabled:opacity-50"
            >
              <Send className="w-4 h-4" />
              <span>{submitting ? 'در حال ثبت...' : `ثبت «${form.title}» و ارسال به گردش کار`}</span>
            </button>
          </div>
        </form>
      </div>
    );
  }

  // Mode 2: User can view submissions (own-only or all users), optionally with Submit action button
  return (
    <div className="space-y-4">
      <div className="bg-white rounded-2xl border border-slate-200 p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 border border-indigo-200 flex items-center justify-center shrink-0">
            <FileSpreadsheet className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-sm sm:text-base font-extrabold text-slate-900 truncate">
                {form.title}
              </h2>
              <span
                className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-md border ${
                  canViewAll
                    ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                    : 'bg-slate-100 text-slate-700 border-slate-200'
                }`}
              >
                {!canViewAll && <Lock className="w-3 h-3" />}
                {canViewAll ? 'نمایش ثبت‌های همه کاربران' : 'فقط ثبت‌های خود شما'}
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5 truncate">
              {form.description || 'ثبت درخواست جدید و پیگیری موارد ثبت‌شده این فرم'}
            </p>
          </div>
        </div>

        {canSubmit && (
          <button
            type="button"
            onClick={() => setFillModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold transition cursor-pointer shrink-0"
          >
            <Plus className="w-4 h-4" />
            <span>ثبت «{form.title}» جدید</span>
          </button>
        )}
      </div>

      {/* Status KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
        {[
          { key: '', label: 'کل موارد', count: counts.total, activeCls: 'bg-slate-900 text-white border-slate-900' },
          { key: 'IN_REVIEW', label: 'در حال بررسی', count: counts.inReview, activeCls: 'bg-blue-600 text-white border-blue-600' },
          { key: 'NEEDS_REVISION', label: 'نیازمند اصلاح', count: counts.needsRevision, activeCls: 'bg-amber-600 text-white border-amber-600' },
          { key: 'APPROVED', label: 'تایید نهایی', count: counts.approved, activeCls: 'bg-emerald-600 text-white border-emerald-600' },
          { key: 'REJECTED', label: 'رد شده', count: counts.rejected, activeCls: 'bg-rose-600 text-white border-rose-600' },
        ].map((kpi) => {
          const isAct = statusFilter === kpi.key;
          return (
            <button
              key={kpi.key || 'all'}
              type="button"
              onClick={() => setStatusFilter(isAct && kpi.key ? '' : kpi.key)}
              className={`p-3 rounded-2xl border text-right transition cursor-pointer ${
                isAct ? kpi.activeCls : 'bg-white border-slate-200 text-slate-800 hover:border-slate-300'
              }`}
            >
              <span className={`text-[10px] block font-semibold ${isAct ? 'opacity-85' : 'text-slate-500'}`}>
                {kpi.label}
              </span>
              <span className="text-lg font-black tabular-nums">{kpi.count}</span>
            </button>
          );
        })}
      </div>

      {/* Search Bar */}
      <div className="bg-white rounded-2xl border border-slate-200 p-3">
        <div className="relative">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={`جستجو در ${form.title} (عنوان، کد، کد رهگیری گردش کار...)`}
            className="w-full rounded-xl bg-slate-50 focus:bg-white border border-slate-200 px-3.5 py-2 pr-9 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-indigo-500"
          />
          <Search className="w-4 h-4 text-slate-400 absolute right-3 top-2.5 pointer-events-none" />
        </div>
      </div>

      {/* Submissions List */}
      {filteredSubmissions.length === 0 ? (
        <div className="p-12 text-center rounded-2xl bg-white border border-slate-200 space-y-3">
          <Layers className="w-10 h-10 text-slate-300 mx-auto" />
          <p className="text-sm font-bold text-slate-700">
            {formSubmissions.length === 0
              ? `هنوز موردی برای «${form.title}» ثبت نشده است`
              : 'موردی مطابق فیلتر جستجو یافت نشد'}
          </p>
          {canSubmit && formSubmissions.length === 0 && (
            <button
              type="button"
              onClick={() => setFillModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold transition cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>ثبت اولین مورد «{form.title}»</span>
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {filteredSubmissions.map((sub) => (
            <ProjectCard
              key={sub.id}
              project={sub}
              currentUser={currentUser}
              dynamicFields={dynamicFields}
              entities={entities}
              isExpanded={Boolean(expandedIds[sub.id])}
              onToggleExpand={() =>
                setExpandedIds((prev) => ({ ...prev, [sub.id]: !prev[sub.id] }))
              }
              onViewProject={(item) => setViewingSubmission(item)}
              onOpenVoteModal={onOpenVoteModal}
              onOpenWorkflowModal={onOpenWorkflowModal}
              onEditProject={(item) => setEditingSubmission(item)}
              onDeleteProject={handleDeleteSubmission}
              onRefreshData={onRefreshData}
              viewContext="form_list"
            />
          ))}
        </div>
      )}

      {fillModalOpen && (
        <FormSubmissionModal
          form={form}
          workflows={workflows}
          entities={entities}
          currentUser={currentUser}
          onClose={() => setFillModalOpen(false)}
          onSuccess={onRefreshData}
          onRefreshEntities={onRefreshData}
        />
      )}

      {viewingSubmission && (
        <FormSubmissionModal
          form={form}
          editSubmission={viewingSubmission}
          readOnly
          workflows={workflows}
          entities={entities}
          currentUser={currentUser}
          onClose={() => setViewingSubmission(null)}
          onSuccess={onRefreshData}
          onRefreshEntities={onRefreshData}
          onSwitchToEdit={() => {
            const target = viewingSubmission;
            setViewingSubmission(null);
            setEditingSubmission(target);
          }}
          onOpenWorkflow={() => {
            const target = viewingSubmission;
            setViewingSubmission(null);
            onOpenWorkflowModal(target);
          }}
        />
      )}

      {editingSubmission && (
        <FormSubmissionModal
          form={form}
          editSubmission={editingSubmission}
          workflows={workflows}
          entities={entities}
          currentUser={currentUser}
          onClose={() => setEditingSubmission(null)}
          onSuccess={onRefreshData}
          onRefreshEntities={onRefreshData}
        />
      )}
    </div>
  );
};
