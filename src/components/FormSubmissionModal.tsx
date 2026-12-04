import React, { useMemo, useState } from 'react';
import {
  Calendar,
  Coins,
  FileCheck2,
  GitBranch,
  MapPin,
  Paperclip,
  Plus,
  Send,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  CustomEntity,
  CustomForm,
  FormFieldDefinition,
  Project,
  User,
  Workflow,
} from '../types';
import { api, formatFileSize } from '../services/api';
import { formatBudgetDisplay, formatCurrencyInput } from '../utils/formatters';
import { hasPerm } from '../utils/permissions';
import { PersianDatePicker } from './PersianDatePicker';
import { extractFormFieldValue, FormFieldInput } from './DynamicFormFieldInput';
import { ProjectAttachments } from './ProjectAttachments';

interface FormSubmissionModalProps {
  form?: CustomForm | null;
  editSubmission?: Project | null;
  workflows: Workflow[];
  entities: CustomEntity[];
  currentUser: User;
  onClose: () => void;
  onSuccess: () => void;
  onRefreshEntities?: () => void;
}

export const FormSubmissionModal: React.FC<FormSubmissionModalProps> = ({
  form,
  editSubmission,
  workflows,
  entities,
  currentUser,
  onClose,
  onSuccess,
  onRefreshEntities,
}) => {
  const effectiveFields: FormFieldDefinition[] = useMemo(() => {
    if (form?.fields && form.fields.length > 0) return form.fields;
    if (editSubmission?.formFields && editSubmission.formFields.length > 0) {
      return editSubmission.formFields;
    }
    return [];
  }, [form, editSubmission]);

  const effectiveTitle = form?.title || editSubmission?.formTitle || 'فرم سازمانی';
  const titleLabel = form?.titleLabel || 'عنوان درخواست / فرم';
  const codePrefix = form?.codePrefix || 'FRM';
  const canManualApprove = hasPerm(currentUser, 'projects.manual_approve');
  const canManageForms = hasPerm(currentUser, 'forms.manage');
  const canFullEdit = hasPerm(currentUser, ['forms.edit', 'projects.edit', 'project_list.edit']);

  const initialWorkflowId = useMemo(() => {
    if (editSubmission?.workflowId) return editSubmission.workflowId;
    if (form?.defaultWorkflowId) return form.defaultWorkflowId;
    const defWf = workflows.find((w) => w.isDefault) || workflows[0];
    return defWf?.id || '';
  }, [editSubmission, form, workflows]);

  const [title, setTitle] = useState(editSubmission?.title || '');
  const [code, setCode] = useState(editSubmission?.code || '');
  const [description, setDescription] = useState(editSubmission?.description || '');
  const [location, setLocation] = useState(editSubmission?.location || '');
  const [deadline, setDeadline] = useState(editSubmission?.deadline || '');
  const [budgetEstimated, setBudgetEstimated] = useState(editSubmission?.budgetEstimated || '');
  const [selectedWorkflowId, setSelectedWorkflowId] = useState(initialWorkflowId);
  const [manualStatus, setManualStatus] = useState<'IN_REVIEW' | 'APPROVED' | 'NEEDS_REVISION' | 'REJECTED'>(
    editSubmission?.status || 'IN_REVIEW'
  );
  const [requirements, setRequirements] = useState<Record<string, any>>(() => {
    const init: Record<string, any> = { ...(editSubmission?.requirements || {}) };
    return init;
  });
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const showLocation = form ? Boolean(form.showLocation) : Boolean(editSubmission?.location);
  const showDeadline = form ? Boolean(form.showDeadline) : Boolean(editSubmission?.deadline);
  const showBudget = form ? Boolean(form.showBudget) : Boolean(editSubmission?.budgetEstimated);
  const showAttachments = form
    ? Boolean(form.showAttachments)
    : Boolean(editSubmission?.formShowAttachments || (editSubmission?.attachments && editSubmission.attachments.length > 0));

  const canSelectWorkflow = Boolean(
    (!editSubmission && (form?.allowWorkflowSelect || canManageForms)) ||
      (editSubmission && (canFullEdit && (form?.allowWorkflowSelect || canManageForms)))
  );

  const selectedWf = useMemo(
    () => workflows.find((w) => w.id === selectedWorkflowId) || null,
    [workflows, selectedWorkflowId]
  );

  const handleFieldChange = (fieldId: string, val: any) => {
    setRequirements((prev) => ({
      ...prev,
      [fieldId]: val,
    }));
  };

  const validateBeforeSubmit = (): string | null => {
    if (!title.trim()) {
      return `وارد کردن «${titleLabel}» الزامی است.`;
    }
    for (const fld of effectiveFields) {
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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const validationErr = validateBeforeSubmit();
    if (validationErr) {
      setError(validationErr);
      return;
    }

    setLoading(true);
    try {
      if (editSubmission) {
        await api.updateFormSubmission(editSubmission.id, {
          title: title.trim(),
          code: code.trim() || editSubmission.code,
          description: description.trim(),
          location: location.trim(),
          deadline: deadline.trim(),
          budgetEstimated: budgetEstimated.trim(),
          requirements,
          ...(canSelectWorkflow && selectedWorkflowId ? { workflowId: selectedWorkflowId } : {}),
          ...(canManualApprove ? { status: manualStatus } : {}),
        });
      } else {
        if (!form?.id) {
          throw new Error('فرم مبنا انتخاب نشده است.');
        }
        const created = await api.submitForm({
          formId: form.id,
          title: title.trim(),
          code: code.trim() || undefined,
          description: description.trim(),
          location: location.trim(),
          deadline: deadline.trim(),
          budgetEstimated: budgetEstimated.trim(),
          requirements,
          ...(canSelectWorkflow && selectedWorkflowId ? { workflowId: selectedWorkflowId } : {}),
        });

        // Upload any pending general attachments
        if (pendingFiles.length > 0 && created.submissionId) {
          for (const file of pendingFiles) {
            await api.uploadProjectAttachmentStream(created.submissionId, file);
          }
        }
      }
      onSuccess();
      onClose();
    } catch (err: any) {
      setError(err.message || 'خطا در ذخیره فرم');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-900/50 backdrop-blur-xs overflow-hidden"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl max-h-[calc(100dvh-1rem)] sm:max-h-[calc(100dvh-2rem)] flex flex-col rounded-2xl sm:rounded-3xl bg-white border border-slate-200 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="shrink-0 flex items-center justify-between gap-3 px-4 py-3.5 sm:px-6 sm:py-4 border-b border-slate-200 bg-slate-50/70">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 border border-indigo-200 flex items-center justify-center shrink-0">
              <FileCheck2 className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm sm:text-base font-extrabold text-slate-900 truncate">
                {editSubmission ? `ویرایش فرم: ${effectiveTitle}` : `ثبت فرم: ${effectiveTitle}`}
              </h3>
              {(form?.description || editSubmission?.code) && (
                <p className="text-[11px] text-slate-500 truncate mt-0.5">
                  {editSubmission ? `کد: ${editSubmission.code}` : form?.description}
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 transition cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Form Body + Fixed Footer */}
        <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0 overflow-hidden">
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-4 sm:p-6 space-y-5">
            {error && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">
                {error}
              </div>
            )}

            {/* Main Title & Code */}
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
                  placeholder={`${codePrefix}-1405`}
                  dir="ltr"
                  className="w-full rounded-xl bg-white border border-slate-300 px-3.5 py-2 text-xs sm:text-sm font-mono text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-indigo-500 text-left"
                />
              </div>
            </div>

            {/* Optional Standard Sections */}
            {(showLocation || showDeadline || showBudget) && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                {showLocation && (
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

                {showDeadline && (
                  <div>
                    <PersianDatePicker
                      value={deadline}
                      onChange={setDeadline}
                      label="مهلت بررسی"
                      placeholder="انتخاب تاریخ شمسی..."
                    />
                  </div>
                )}

                {showBudget && (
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

            {/* Dynamic Custom Fields */}
            {effectiveFields.length > 0 && (
              <div className="p-4 rounded-2xl bg-slate-50/80 border border-slate-200 space-y-3.5">
                <div className="text-xs font-extrabold text-slate-800">
                  فیلدها و اطلاعات اختصاصی فرم
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                  {effectiveFields.map((fld) => {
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
                          onChange={(nextVal) => handleFieldChange(fld.id, nextVal)}
                          entities={entities}
                          onEntityRecordCreated={onRefreshEntities}
                        />
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Description */}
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

            {/* Workflow Section */}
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
                    value={selectedWorkflowId}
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
                    {selectedWf?.title || editSubmission?.workflowTitle || 'گردش کار پیش‌فرض سیستم'}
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

                {editSubmission && canManualApprove && (
                  <div className="pt-2 border-t border-indigo-200/60 flex items-center justify-between gap-2 flex-wrap">
                    <label className="text-[11px] font-bold text-slate-700">
                      تغییر دستی وضعیت (با مجوز ویژه):
                    </label>
                    <select
                      value={manualStatus}
                      onChange={(e) => setManualStatus(e.target.value as any)}
                      className="rounded-xl bg-white border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-900"
                    >
                      <option value="IN_REVIEW">در حال بررسی در گردش کار</option>
                      <option value="NEEDS_REVISION">نیازمند اصلاح</option>
                      <option value="REJECTED">رد شده</option>
                      <option value="APPROVED">تایید نهایی دستی</option>
                    </select>
                  </div>
                )}
              </div>
            )}

            {/* General Attachments */}
            {showAttachments && (
              <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-2.5">
                {editSubmission ? (
                  <ProjectAttachments
                    projectId={editSubmission.id}
                    projectTitle={editSubmission.title}
                    attachments={editSubmission.attachments || []}
                    canManage={true}
                    onAttachmentChange={onSuccess}
                    compact
                  />
                ) : (
                  <>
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
                  </>
                )}
              </div>
            )}
          </div>

          {/* Sticky Footer */}
          <div className="shrink-0 px-4 py-3.5 sm:px-6 border-t border-slate-200 bg-slate-50/70 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 transition cursor-pointer"
            >
              انصراف
            </button>
            <button
              type="submit"
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold transition cursor-pointer disabled:opacity-50"
            >
              <Send className="w-3.5 h-3.5" />
              <span>
                {loading
                  ? 'در حال ارسال...'
                  : editSubmission
                  ? 'ذخیره تغییرات فرم'
                  : 'ثبت فرم و ارسال به گردش کار'}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
