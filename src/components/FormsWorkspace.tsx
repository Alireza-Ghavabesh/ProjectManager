import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ClipboardList,
  Copy,
  Edit3,
  Eye,
  EyeOff,
  FilePlus2,
  FileSpreadsheet,
  GitBranch,
  Layers,
  Lock,
  Plus,
  Search,
  Sliders,
  Trash2,
  Wrench,
} from 'lucide-react';
import {
  CustomEntity,
  CustomForm,
  DynamicField,
  FormFieldDefinition,
  FormFieldType,
  Project,
  User,
  Workflow,
} from '../types';
import { api } from '../services/api';
import { hasPerm } from '../utils/permissions';
import { FormSubmissionModal } from './FormSubmissionModal';
import { FORM_FIELD_TYPE_META, FormFieldInput } from './DynamicFormFieldInput';
import { ProjectCard } from './ProjectCard';

interface FormsWorkspaceProps {
  currentUser: User;
  forms: CustomForm[];
  submissions: Project[];
  workflows: Workflow[];
  entities: CustomEntity[];
  dynamicFields: DynamicField[];
  onRefreshData: () => void;
  onOpenWorkflowModal: (project: Project) => void;
  onOpenVoteModal: (project: Project) => void;
  initialSubTab?: 'submit' | 'submissions' | 'builder';
}

interface EditableFieldDraft extends FormFieldDefinition {
  optionsText?: string;
  hasUnit?: boolean;
}

const FIELD_TYPES_LIST: FormFieldType[] = [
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
];

export const FormsWorkspace: React.FC<FormsWorkspaceProps> = ({
  currentUser,
  forms,
  submissions,
  workflows,
  entities,
  dynamicFields,
  onRefreshData,
  onOpenWorkflowModal,
  onOpenVoteModal,
  initialSubTab,
}) => {
  const canSubmit = hasPerm(currentUser, 'forms.submit');
  const canCreateForm = hasPerm(currentUser, ['forms.create', 'forms.manage']);
  const canManage = hasPerm(currentUser, 'forms.manage');
  const canSeeBuilder = canCreateForm || canManage;
  const canViewAllSubmissions =
    currentUser.role === 'ADMIN' ||
    hasPerm(currentUser, ['forms.view_all', 'forms.manage', 'project_list.view']);
  const canViewSubmissions =
    canViewAllSubmissions || hasPerm(currentUser, ['forms.view', 'forms.delete']);

  const defaultTab: 'submit' | 'submissions' | 'builder' =
    initialSubTab || (canSubmit ? 'submit' : canViewSubmissions ? 'submissions' : 'builder');
  const [subTab, setSubTab] = useState<'submit' | 'submissions' | 'builder'>(defaultTab);

  useEffect(() => {
    const allowed =
      (subTab === 'submit' && canSubmit) ||
      (subTab === 'submissions' && canViewSubmissions) ||
      (subTab === 'builder' && canSeeBuilder);
    if (!allowed) {
      if (canSubmit) setSubTab('submit');
      else if (canViewSubmissions) setSubTab('submissions');
      else if (canSeeBuilder) setSubTab('builder');
    }
  }, [subTab, canSubmit, canViewSubmissions, canSeeBuilder]);

  // Active modals for filling / viewing / editing form submissions
  const [selectedFormToFill, setSelectedFormToFill] = useState<CustomForm | null>(null);
  const [viewingSubmission, setViewingSubmission] = useState<Project | null>(null);
  const [editingSubmission, setEditingSubmission] = useState<Project | null>(null);

  // Submissions list filters
  const [searchQuery, setSearchQuery] = useState('');
  const [filterFormId, setFilterFormId] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  // Form Builder state
  const [allFormsAdmin, setAllFormsAdmin] = useState<CustomForm[]>(forms);
  const [loadingAdminForms, setLoadingAdminForms] = useState(false);
  const [designerOpen, setDesignerOpen] = useState(false);
  const [editingFormId, setEditingFormId] = useState<string | null>(null);
  const [builderTitle, setBuilderTitle] = useState('');
  const [builderDesc, setBuilderDesc] = useState('');
  const [builderTitleLabel, setBuilderTitleLabel] = useState('عنوان درخواست / فرم');
  const [builderCodePrefix, setBuilderCodePrefix] = useState('FRM');
  const [builderWorkflowId, setBuilderWorkflowId] = useState('');
  const [builderAllowWfSelect, setBuilderAllowWfSelect] = useState(false);
  const [builderShowLocation, setBuilderShowLocation] = useState(false);
  const [builderShowDeadline, setBuilderShowDeadline] = useState(false);
  const [builderShowBudget, setBuilderShowBudget] = useState(false);
  const [builderShowAttachments, setBuilderShowAttachments] = useState(false);
  const [builderIsActive, setBuilderIsActive] = useState(true);
  const [builderFields, setBuilderFields] = useState<EditableFieldDraft[]>([]);
  const [showLivePreview, setShowLivePreview] = useState(false);
  const [previewValues, setPreviewValues] = useState<Record<string, any>>({});
  const [builderSaving, setBuilderSaving] = useState(false);
  const [builderError, setBuilderError] = useState('');
  const [builderMessage, setBuilderMessage] = useState('');

  const loadAllAdminForms = async () => {
    if (!canSeeBuilder) {
      setAllFormsAdmin(forms);
      return;
    }
    setLoadingAdminForms(true);
    try {
      const list = await api.getForms(true);
      setAllFormsAdmin(list);
    } finally {
      setLoadingAdminForms(false);
    }
  };

  useEffect(() => {
    if (canSeeBuilder) {
      loadAllAdminForms();
    } else {
      setAllFormsAdmin(forms);
    }
  }, [forms, canSeeBuilder]);

  const activeForms = useMemo(() => forms.filter((f) => f.isActive !== false), [forms]);

  const filteredSubmissions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return submissions.filter((sub) => {
      if (filterFormId && sub.formId !== filterFormId) return false;
      if (statusFilter && sub.status !== statusFilter) return false;
      if (q) {
        const hay = [
          sub.title,
          sub.code,
          sub.workflowTrackingCode,
          sub.formTitle,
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
  }, [submissions, filterFormId, statusFilter, searchQuery]);

  const submissionCounts = useMemo(
    () => ({
      total: submissions.length,
      inReview: submissions.filter((s) => s.status === 'IN_REVIEW').length,
      needsRevision: submissions.filter((s) => s.status === 'NEEDS_REVISION').length,
      approved: submissions.filter((s) => s.status === 'APPROVED').length,
      rejected: submissions.filter((s) => s.status === 'REJECTED').length,
    }),
    [submissions]
  );

  // Builder helpers
  const openNewFormDesigner = () => {
    setEditingFormId(null);
    setBuilderTitle('');
    setBuilderDesc('');
    setBuilderTitleLabel('عنوان درخواست / فرم');
    setBuilderCodePrefix('FRM');
    const defWf = workflows.find((w) => w.isDefault) || workflows[0];
    setBuilderWorkflowId(defWf?.id || '');
    setBuilderAllowWfSelect(false);
    setBuilderShowLocation(false);
    setBuilderShowDeadline(false);
    setBuilderShowBudget(false);
    setBuilderShowAttachments(false);
    setBuilderIsActive(true);
    setBuilderFields([]);
    setShowLivePreview(false);
    setPreviewValues({});
    setBuilderError('');
    setBuilderMessage('');
    setDesignerOpen(true);
  };

  const openEditFormDesigner = (frm: CustomForm, duplicate = false) => {
    setEditingFormId(duplicate ? null : frm.id);
    setBuilderTitle(duplicate ? `${frm.title} (کپی)` : frm.title);
    setBuilderDesc(frm.description || '');
    setBuilderTitleLabel(frm.titleLabel || 'عنوان درخواست / فرم');
    setBuilderCodePrefix(frm.codePrefix || 'FRM');
    setBuilderWorkflowId(frm.defaultWorkflowId || '');
    setBuilderAllowWfSelect(Boolean(frm.allowWorkflowSelect));
    setBuilderShowLocation(Boolean(frm.showLocation));
    setBuilderShowDeadline(Boolean(frm.showDeadline));
    setBuilderShowBudget(Boolean(frm.showBudget));
    setBuilderShowAttachments(Boolean(frm.showAttachments));
    setBuilderIsActive(frm.isActive !== false);
    setBuilderFields(
      (frm.fields || []).map((f, idx) => {
        const resolvedType = ((f.fieldType || (f as any).type || 'text') as FormFieldType);
        const unitStr = typeof f.unit === 'string' ? f.unit : '';
        return {
          ...f,
          id: duplicate ? `fld-${Date.now()}-${idx}` : f.id,
          key: duplicate ? `fld-${Date.now()}-${idx}` : (f.key || f.id),
          fieldType: resolvedType,
          unit: unitStr,
          hasUnit: Boolean(unitStr.trim()),
          optionsText: Array.isArray(f.options) ? f.options.join('، ') : '',
          orderIndex: f.orderIndex ?? (f as any).order ?? idx + 1,
        };
      })
    );
    setShowLivePreview(false);
    setPreviewValues({});
    setBuilderError('');
    setBuilderMessage('');
    setDesignerOpen(true);
  };

  const addEmptyField = () => {
    const newId = `fld-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    setBuilderFields((prev) => [
      ...prev,
      {
        id: newId,
        key: newId,
        label: '',
        fieldType: 'text',
        unit: '',
        hasUnit: false,
        required: false,
        placeholder: '',
        options: [],
        optionsText: '',
        orderIndex: prev.length + 1,
      },
    ]);
  };

  const importDynamicField = (fieldId: string) => {
    const df = dynamicFields.find((d) => d.id === fieldId);
    if (!df) return;
    let parsedOpts: string[] = [];
    if (df.optionsJson) {
      try {
        const arr = JSON.parse(df.optionsJson);
        if (Array.isArray(arr)) parsedOpts = arr.map((x) => String(x));
      } catch {}
    }
    const newId = `fld-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const unitStr = df.unit || '';
    setBuilderFields((prev) => [
      ...prev,
      {
        id: newId,
        key: df.key || newId,
        label: df.name,
        fieldType: (df.fieldType as FormFieldType) || 'text',
        unit: unitStr,
        hasUnit: Boolean(unitStr.trim()),
        required: false,
        placeholder: '',
        options: parsedOpts,
        optionsText: parsedOpts.join('، '),
        entityId: df.entityId || undefined,
        entityTitle: df.entityTitle || undefined,
        orderIndex: prev.length + 1,
      },
    ]);
  };

  const updateFieldAt = (index: number, patch: Partial<EditableFieldDraft>) => {
    setBuilderFields((prev) =>
      prev.map((item, i) => (i === index ? { ...item, ...patch } : item))
    );
  };

  const moveField = (index: number, direction: -1 | 1) => {
    setBuilderFields((prev) => {
      const target = index + direction;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(target, 0, moved);
      return copy.map((f, idx) => ({ ...f, orderIndex: idx + 1 }));
    });
  };

  const removeField = (index: number) => {
    setBuilderFields((prev) =>
      prev.filter((_, i) => i !== index).map((f, idx) => ({ ...f, orderIndex: idx + 1 }))
    );
  };

  const handleSaveFormDesign = async (e: React.FormEvent) => {
    e.preventDefault();
    setBuilderError('');
    setBuilderMessage('');
    if (!builderTitle.trim()) {
      setBuilderError('نام و عنوان فرم الزامی است.');
      return;
    }

    const cleanedFields: FormFieldDefinition[] = [];
    for (let i = 0; i < builderFields.length; i++) {
      const f = builderFields[i];
      if (!f.label.trim()) {
        setBuilderError(`عنوان فیلد شماره ${i + 1} خالی است.`);
        return;
      }
      if (
        (f.fieldType === 'entity' || f.fieldType === 'entity_select' || f.fieldType === 'entity_multiselect') &&
        !f.entityId
      ) {
        setBuilderError(`برای فیلد «${f.label}» انتخاب موجودیت الزامی است.`);
        return;
      }
      const parsedOptions =
        f.fieldType === 'select' || f.fieldType === 'multiselect'
          ? (f.optionsText || '')
              .split(/[\n،,]+/)
              .map((s) => s.trim())
              .filter(Boolean)
          : [];
      const linkedEntity = f.entityId ? entities.find((e) => e.id === f.entityId) : undefined;
      cleanedFields.push({
        id: f.id,
        key: f.key || f.id,
        label: f.label.trim(),
        fieldType: f.fieldType,
        unit: f.hasUnit ? (f.unit?.trim() || '') : '',
        required: Boolean(f.required),
        placeholder: f.placeholder?.trim() || '',
        options: parsedOptions,
        entityId: f.entityId || null,
        entityTitle: linkedEntity?.title || f.entityTitle || null,
        orderIndex: i + 1,
      });
    }

    setBuilderSaving(true);
    try {
      const payload: Partial<CustomForm> = {
        title: builderTitle.trim(),
        description: builderDesc.trim(),
        titleLabel: builderTitleLabel.trim() || 'عنوان درخواست / فرم',
        codePrefix: builderCodePrefix.trim().toUpperCase() || 'FRM',
        defaultWorkflowId: builderWorkflowId || null,
        allowWorkflowSelect: builderAllowWfSelect,
        showLocation: builderShowLocation,
        showDeadline: builderShowDeadline,
        showBudget: builderShowBudget,
        showAttachments: builderShowAttachments,
        isActive: builderIsActive,
        fields: cleanedFields,
      };

      if (editingFormId) {
        await api.updateForm(editingFormId, payload);
        setBuilderMessage('ساختار فرم با موفقیت بروزرسانی شد.');
      } else {
        await api.createForm(payload);
        setBuilderMessage('فرم جدید با موفقیت ایجاد و منتشر شد.');
      }

      setDesignerOpen(false);
      await loadAllAdminForms();
      onRefreshData();
    } catch (err: any) {
      setBuilderError(err.message || 'خطا در ذخیره فرم');
    } finally {
      setBuilderSaving(false);
    }
  };

  const handleToggleFormActive = async (frm: CustomForm) => {
    try {
      await api.updateForm(frm.id, { isActive: !frm.isActive });
      await loadAllAdminForms();
      onRefreshData();
    } catch (err: any) {
      alert(err.message || 'خطا در تغییر وضعیت فرم');
    }
  };

  const handleDeleteForm = async (frm: CustomForm) => {
    if (
      !confirm(
        `آیا از حذف قالب فرم «${frm.title}» اطمینان دارید؟ (فرم‌های ثبت‌شده قبلی در سامانه حفظ خواهند شد.)`
      )
    ) {
      return;
    }
    try {
      await api.deleteForm(frm.id);
      await loadAllAdminForms();
      onRefreshData();
    } catch (err: any) {
      alert(err.message || 'خطا در حذف فرم');
    }
  };

  const handleDeleteSubmission = async (submissionId: string) => {
    try {
      await api.deleteFormSubmission(submissionId);
      onRefreshData();
    } catch (err: any) {
      alert(err.message || 'خطا در حذف فرم ثبت‌شده');
    }
  };

  const matchedEditForm = useMemo(() => {
    if (!editingSubmission?.formId) return null;
    return (
      allFormsAdmin.find((f) => f.id === editingSubmission.formId) ||
      forms.find((f) => f.id === editingSubmission.formId) ||
      null
    );
  }, [editingSubmission, allFormsAdmin, forms]);

  const matchedViewForm = useMemo(() => {
    if (!viewingSubmission?.formId) return null;
    return (
      allFormsAdmin.find((f) => f.id === viewingSubmission.formId) ||
      forms.find((f) => f.id === viewingSubmission.formId) ||
      null
    );
  }, [viewingSubmission, allFormsAdmin, forms]);

  return (
    <div className="space-y-5">
      {/* Top Sub-Tab Navigation Bar */}
      <div className="bg-white rounded-2xl border border-slate-200 p-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {canSubmit && (
            <button
              type="button"
              onClick={() => setSubTab('submit')}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
                subTab === 'submit'
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-50 text-slate-700 hover:bg-slate-100 border border-slate-200'
              }`}
            >
              <FilePlus2 className="w-4 h-4" />
              <span>ثبت فرم جدید</span>
              <span
                className={`text-[10px] px-1.5 py-0.5 rounded-md tabular-nums ${
                  subTab === 'submit'
                    ? 'bg-white/20 text-white'
                    : 'bg-white text-slate-600 border border-slate-200'
                }`}
              >
                {activeForms.length}
              </span>
            </button>
          )}

          {canViewSubmissions && (
            <button
              type="button"
              onClick={() => setSubTab('submissions')}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
                subTab === 'submissions'
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-50 text-slate-700 hover:bg-slate-100 border border-slate-200'
              }`}
            >
              <ClipboardList className="w-4 h-4" />
              <span>فرم‌های ثبت‌شده</span>
              <span
                className={`text-[10px] px-1.5 py-0.5 rounded-md tabular-nums ${
                  subTab === 'submissions'
                    ? 'bg-white/20 text-white'
                    : 'bg-white text-slate-600 border border-slate-200'
                }`}
              >
                {submissions.length}
              </span>
            </button>
          )}

          {canSeeBuilder && (
            <button
              type="button"
              onClick={() => setSubTab('builder')}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
                subTab === 'builder'
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-50 text-slate-700 hover:bg-slate-100 border border-slate-200'
              }`}
            >
              <Wrench className="w-4 h-4" />
              <span>طراحی فرم‌ساز</span>
              <span
                className={`text-[10px] px-1.5 py-0.5 rounded-md tabular-nums ${
                  subTab === 'builder'
                    ? 'bg-white/20 text-white'
                    : 'bg-white text-slate-600 border border-slate-200'
                }`}
              >
                {allFormsAdmin.length}
              </span>
            </button>
          )}
        </div>

        {subTab === 'builder' && canCreateForm && !designerOpen && (
          <button
            type="button"
            onClick={openNewFormDesigner}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold transition cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>ساخت فرم جدید</span>
          </button>
        )}
      </div>

      {/* ===================== SUB-TAB 1: FILL & SUBMIT A FORM ===================== */}
      {subTab === 'submit' && (
        <div className="space-y-4">
          {activeForms.length === 0 ? (
            <div className="p-12 text-center rounded-2xl bg-white border border-slate-200 space-y-3">
              <FileSpreadsheet className="w-10 h-10 text-slate-300 mx-auto" />
              <h3 className="text-sm font-extrabold text-slate-800">
                هنوز هیچ فرم فعالی در سیستم تعریف نشده است
              </h3>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                {canCreateForm
                  ? 'از تب «طراحی فرم‌ساز» می‌توانید فرم دلخواه خود را با فیلدها و گردش کار اختصاصی ایجاد کنید.'
                  : 'مدیر سامانه می‌تواند فرم‌های مورد نیاز شما را از بخش فرم‌ساز ایجاد و فعال کند.'}
              </p>
              {canCreateForm && (
                <button
                  type="button"
                  onClick={() => {
                    setSubTab('builder');
                    openNewFormDesigner();
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold transition cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>طراحی اولین فرم</span>
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {activeForms.map((frm) => (
                <div
                  key={frm.id}
                  className="bg-white rounded-2xl border border-slate-200 hover:border-indigo-300 p-5 flex flex-col justify-between gap-4 transition"
                >
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-9 h-9 rounded-xl bg-indigo-50 text-indigo-600 border border-indigo-200 flex items-center justify-center shrink-0">
                          <FileSpreadsheet className="w-4 h-4" />
                        </div>
                        <h3 className="text-sm font-extrabold text-slate-900 truncate">
                          {frm.title}
                        </h3>
                      </div>
                      <span
                        dir="ltr"
                        className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 border border-slate-200 shrink-0"
                      >
                        {frm.codePrefix || 'FRM'}
                      </span>
                    </div>

                    {frm.description ? (
                      <p className="text-xs text-slate-600 leading-relaxed line-clamp-2">
                        {frm.description}
                      </p>
                    ) : (
                      <p className="text-xs text-slate-400">تکمیل و ارسال از طریق گردش کار</p>
                    )}

                    <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] text-slate-500">
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-50 border border-slate-200 tabular-nums">
                        <Sliders className="w-3 h-3 text-slate-400" />
                        {(frm.fields || []).length} فیلد اختصاصی
                      </span>
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-indigo-50/70 border border-indigo-200/80 text-indigo-800 truncate max-w-full">
                        <GitBranch className="w-3 h-3 text-indigo-600 shrink-0" />
                        <span className="truncate">
                          {frm.defaultWorkflowTitle || 'گردش کار پیش‌فرض'}
                        </span>
                      </span>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => setSelectedFormToFill(frm)}
                    className="w-full py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center justify-center gap-2 transition cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                    <span>پر کردن و ثبت «{frm.title}»</span>
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ===================== SUB-TAB 2: SUBMITTED FORMS LIST ===================== */}
      {subTab === 'submissions' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-2 flex-wrap px-1">
            <span
              className={`inline-flex items-center gap-1.5 text-[11px] font-bold px-2.5 py-1 rounded-lg border ${
                canViewAllSubmissions
                  ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                  : 'bg-slate-100 text-slate-700 border-slate-200'
              }`}
            >
              {!canViewAllSubmissions && <Lock className="w-3.5 h-3.5" />}
              {canViewAllSubmissions ? 'نمایش ثبت‌های همه کاربران' : 'نمایش فقط ثبت‌های خود شما'}
            </span>
          </div>

          {/* Status KPI Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
            {[
              { key: '', label: 'کل فرم‌های ثبت‌شده', count: submissionCounts.total, activeCls: 'bg-slate-900 text-white border-slate-900' },
              { key: 'IN_REVIEW', label: 'در حال بررسی', count: submissionCounts.inReview, activeCls: 'bg-blue-600 text-white border-blue-600' },
              { key: 'NEEDS_REVISION', label: 'نیازمند اصلاح', count: submissionCounts.needsRevision, activeCls: 'bg-amber-600 text-white border-amber-600' },
              { key: 'APPROVED', label: 'تایید نهایی', count: submissionCounts.approved, activeCls: 'bg-emerald-600 text-white border-emerald-600' },
              { key: 'REJECTED', label: 'رد شده', count: submissionCounts.rejected, activeCls: 'bg-rose-600 text-white border-rose-600' },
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

          {/* Search & Form Template Filter */}
          <div className="bg-white rounded-2xl border border-slate-200 p-3.5 grid grid-cols-1 sm:grid-cols-12 gap-3">
            <div className="sm:col-span-7 relative">
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="جستجو بر اساس عنوان، کد فرم، کد رهگیری گردش کار یا ثبت‌کننده..."
                className="w-full rounded-xl bg-slate-50 focus:bg-white border border-slate-200 px-3.5 py-2 pr-9 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-indigo-500"
              />
              <Search className="w-4 h-4 text-slate-400 absolute right-3 top-2.5 pointer-events-none" />
            </div>

            <div className="sm:col-span-5">
              <select
                value={filterFormId}
                onChange={(e) => setFilterFormId(e.target.value)}
                className="w-full rounded-xl bg-slate-50 focus:bg-white border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-800 focus:outline-none focus:border-indigo-500"
              >
                <option value="">همه انواع فرم‌ها</option>
                {allFormsAdmin.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.title}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Submissions List */}
          {filteredSubmissions.length === 0 ? (
            <div className="p-12 text-center rounded-2xl bg-white border border-slate-200 space-y-2">
              <Layers className="w-10 h-10 text-slate-300 mx-auto" />
              <p className="text-sm font-bold text-slate-700">
                هیچ فرم ثبت‌شده‌ای با این مشخصات یافت نشد
              </p>
              <p className="text-xs text-slate-500">
                فیلترها را تغییر دهید یا از تب «ثبت فرم جدید» اولین فرم را ارسال کنید.
              </p>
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
        </div>
      )}

      {/* ===================== SUB-TAB 3: FORM BUILDER ===================== */}
      {subTab === 'builder' && canSeeBuilder && (
        <div className="space-y-5">
          {builderMessage && (
            <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-bold flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>{builderMessage}</span>
            </div>
          )}

          {designerOpen && (
            <form
              onSubmit={handleSaveFormDesign}
              className="bg-white rounded-2xl border border-indigo-200 p-5 space-y-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
                <div>
                  <h3 className="text-sm sm:text-base font-extrabold text-slate-900">
                    {editingFormId ? 'ویرایش ساختار فرم' : 'طراحی فرم جدید'}
                  </h3>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    عنوان دلخواه، فیلدهای اختصاصی و گردش کار متصل را مشخص کنید.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowLivePreview((p) => !p)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-bold transition cursor-pointer ${
                      showLivePreview
                        ? 'bg-indigo-50 text-indigo-700 border-indigo-300'
                        : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {showLivePreview ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    <span>{showLivePreview ? 'بستن پیش‌نمایش' : 'پیش‌نمایش فرم'}</span>
                  </button>
                </div>
              </div>

              {builderError && (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">
                  {builderError}
                </div>
              )}

              {/* Form Identity & Settings */}
              <div className="grid grid-cols-1 md:grid-cols-12 gap-3.5">
                <div className="md:col-span-5">
                  <label className="block text-xs font-bold text-slate-800 mb-1">
                    نام و عنوان فرم *
                  </label>
                  <input
                    type="text"
                    value={builderTitle}
                    onChange={(e) => setBuilderTitle(e.target.value)}
                    placeholder="مثلاً: درخواست مرخصی، فرم تایید بودجه، گزارش بازدید..."
                    className="w-full rounded-xl bg-white border border-slate-300 px-3.5 py-2 text-xs sm:text-sm text-slate-900 focus:outline-none focus:border-indigo-500"
                    required
                  />
                </div>

                <div className="md:col-span-4">
                  <label className="block text-xs font-bold text-slate-800 mb-1">
                    برچسب فیلد عنوان هنگام پر کردن
                  </label>
                  <input
                    type="text"
                    value={builderTitleLabel}
                    onChange={(e) => setBuilderTitleLabel(e.target.value)}
                    placeholder="مثلاً: موضوع درخواست"
                    className="w-full rounded-xl bg-white border border-slate-300 px-3.5 py-2 text-xs sm:text-sm text-slate-900 focus:outline-none focus:border-indigo-500"
                  />
                </div>

                <div className="md:col-span-3">
                  <label className="block text-xs font-bold text-slate-800 mb-1">
                    پیشوند کد خودکار
                  </label>
                  <input
                    type="text"
                    value={builderCodePrefix}
                    onChange={(e) => setBuilderCodePrefix(e.target.value.toUpperCase())}
                    placeholder="FRM"
                    dir="ltr"
                    maxLength={12}
                    className="w-full rounded-xl bg-white border border-slate-300 px-3.5 py-2 text-xs sm:text-sm font-mono text-slate-900 focus:outline-none focus:border-indigo-500 text-left"
                  />
                </div>

                <div className="md:col-span-12">
                  <label className="block text-xs font-bold text-slate-800 mb-1">
                    توضیحات فرم (نمایش به ثبت‌کننده)
                  </label>
                  <input
                    type="text"
                    value={builderDesc}
                    onChange={(e) => setBuilderDesc(e.target.value)}
                    placeholder="توضیح کوتاه درباره کاربرد و نحوه تکمیل این فرم..."
                    className="w-full rounded-xl bg-white border border-slate-300 px-3.5 py-2 text-xs text-slate-900 focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>

              {/* Attached Workflow & Standard Optional Blocks */}
              <div className="p-4 rounded-2xl bg-indigo-50/40 border border-indigo-200/80 grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <label className="block text-xs font-bold text-indigo-950 flex items-center gap-1.5">
                    <GitBranch className="w-4 h-4 text-indigo-600" />
                    <span>گردش کار پیش‌فرض متصل به این فرم</span>
                  </label>
                  <select
                    value={builderWorkflowId}
                    onChange={(e) => setBuilderWorkflowId(e.target.value)}
                    className="w-full rounded-xl bg-white border border-slate-300 px-3 py-2 text-xs font-bold text-slate-800 focus:outline-none focus:border-indigo-500"
                  >
                    <option value="">استفاده از گردش کار پیش‌فرض سامانه</option>
                    {workflows.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.title} ({w.steps.length} مرحله)
                      </option>
                    ))}
                  </select>
                  <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer pt-1">
                    <input
                      type="checkbox"
                      checked={builderAllowWfSelect}
                      onChange={(e) => setBuilderAllowWfSelect(e.target.checked)}
                      className="w-4 h-4 rounded text-indigo-600"
                    />
                    <span>کاربر هنگام پر کردن فرم اجازه تغییر گردش کار را داشته باشد</span>
                  </label>
                </div>

                <div className="space-y-2">
                  <span className="block text-xs font-bold text-slate-800">
                    بخش‌های استاندارد اختیاری و وضعیت انتشار:
                  </span>
                  <div className="grid grid-cols-2 gap-2 text-xs text-slate-700">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={builderShowLocation}
                        onChange={(e) => setBuilderShowLocation(e.target.checked)}
                        className="w-4 h-4 rounded text-indigo-600"
                      />
                      <span>موقعیت / واحد</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={builderShowDeadline}
                        onChange={(e) => setBuilderShowDeadline(e.target.checked)}
                        className="w-4 h-4 rounded text-indigo-600"
                      />
                      <span>مهلت ارزیابی</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={builderShowBudget}
                        onChange={(e) => setBuilderShowBudget(e.target.checked)}
                        className="w-4 h-4 rounded text-indigo-600"
                      />
                      <span>برآورد مبلغ</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={builderShowAttachments}
                        onChange={(e) => setBuilderShowAttachments(e.target.checked)}
                        className="w-4 h-4 rounded text-indigo-600"
                      />
                      <span>پیوست فایل عمومی</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer col-span-2 pt-1 font-bold text-emerald-800">
                      <input
                        type="checkbox"
                        checked={builderIsActive}
                        onChange={(e) => setBuilderIsActive(e.target.checked)}
                        className="w-4 h-4 rounded text-emerald-600"
                      />
                      <span>فرم فعال و قابل ثبت توسط کاربران مجاز باشد</span>
                    </label>
                  </div>
                </div>
              </div>

              {/* Fields Builder */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs sm:text-sm font-extrabold text-slate-900">
                    فیلدهای اختصاصی فرم ({builderFields.length} فیلد)
                  </span>

                  <div className="flex flex-wrap items-center gap-2">
                    {dynamicFields.length > 0 && (
                      <select
                        value=""
                        onChange={(e) => {
                          if (e.target.value) importDynamicField(e.target.value);
                        }}
                        className="rounded-xl bg-slate-50 border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 cursor-pointer"
                      >
                        <option value="">+ افزودن از فیلدهای تعریف‌شده پروژه...</option>
                        {dynamicFields.map((df) => (
                          <option key={df.id} value={df.id}>
                            {df.name}
                          </option>
                        ))}
                      </select>
                    )}

                    <button
                      type="button"
                      onClick={addEmptyField}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-xs font-bold transition cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>افزودن فیلد جدید</span>
                    </button>
                  </div>
                </div>

                {builderFields.length === 0 ? (
                  <div className="p-6 text-center rounded-2xl bg-slate-50 border border-dashed border-slate-300 text-xs text-slate-500">
                    هنوز فیلدی به این فرم اضافه نشده است. روی «افزودن فیلد جدید» کلیک کنید.
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {builderFields.map((fld, idx) => {
                      const needsOptions = fld.fieldType === 'select' || fld.fieldType === 'multiselect';
                      const needsEntity =
                        fld.fieldType === 'entity' ||
                        fld.fieldType === 'entity_select' ||
                        fld.fieldType === 'entity_multiselect';
                      return (
                        <div
                          key={fld.id}
                          className="p-3.5 rounded-2xl bg-slate-50/80 border border-slate-200 space-y-2.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-[11px] font-bold text-slate-500 tabular-nums">
                              فیلد #{idx + 1}
                            </span>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                disabled={idx === 0}
                                onClick={() => moveField(idx, -1)}
                                className="p-1 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                                title="انتقال به بالا"
                              >
                                <ArrowUp className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={idx === builderFields.length - 1}
                                onClick={() => moveField(idx, 1)}
                                className="p-1 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                                title="انتقال به پایین"
                              >
                                <ArrowDown className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => removeField(idx)}
                                className="p-1 rounded-lg border border-rose-200 bg-rose-50 text-rose-600 hover:bg-rose-100 cursor-pointer"
                                title="حذف فیلد"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-center">
                            <div className="sm:col-span-4">
                              <input
                                type="text"
                                value={fld.label}
                                onChange={(e) => updateFieldAt(idx, { label: e.target.value })}
                                placeholder="عنوان فیلد *"
                                className="w-full rounded-xl bg-white border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-900 focus:outline-none focus:border-indigo-500"
                              />
                            </div>

                            <div className="sm:col-span-3">
                              <select
                                value={fld.fieldType}
                                onChange={(e) =>
                                  updateFieldAt(idx, { fieldType: e.target.value as FormFieldType })
                                }
                                className="w-full rounded-xl bg-white border border-slate-300 px-2.5 py-1.5 text-xs font-semibold text-slate-800 focus:outline-none focus:border-indigo-500"
                              >
                                {FIELD_TYPES_LIST.map((t) => (
                                  <option key={t} value={t}>
                                    {FORM_FIELD_TYPE_META[t].label}
                                  </option>
                                ))}
                              </select>
                            </div>

                            <div className="sm:col-span-3">
                              <input
                                type="text"
                                value={fld.placeholder || ''}
                                onChange={(e) =>
                                  updateFieldAt(idx, { placeholder: e.target.value })
                                }
                                placeholder="متن راهنما"
                                className="w-full rounded-xl bg-white border border-slate-300 px-2.5 py-1.5 text-xs text-slate-800 focus:outline-none focus:border-indigo-500"
                              />
                            </div>

                            <div className="sm:col-span-2 flex items-center justify-end gap-3">
                              <label className="flex items-center gap-1.5 text-xs font-bold text-slate-700 cursor-pointer whitespace-nowrap">
                                <input
                                  type="checkbox"
                                  checked={Boolean(fld.required)}
                                  onChange={(e) =>
                                    updateFieldAt(idx, { required: e.target.checked })
                                  }
                                  className="w-4 h-4 rounded text-indigo-600"
                                />
                                <span>الزامی</span>
                              </label>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-3 pt-0.5">
                            <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={Boolean(fld.hasUnit)}
                                onChange={(e) =>
                                  updateFieldAt(idx, {
                                    hasUnit: e.target.checked,
                                    unit: e.target.checked ? fld.unit || '' : '',
                                  })
                                }
                                className="w-4 h-4 rounded text-indigo-600"
                              />
                              <span>دارای واحد سنجش</span>
                            </label>

                            {fld.hasUnit && (
                              <input
                                type="text"
                                value={fld.unit || ''}
                                onChange={(e) => updateFieldAt(idx, { unit: e.target.value })}
                                placeholder="نام واحد سنجش (مثلاً: نفر، ساعت، روز، عدد...)"
                                className="w-full sm:w-64 rounded-xl bg-white border border-indigo-300 px-3 py-1.5 text-xs text-slate-900 focus:outline-none focus:border-indigo-500"
                              />
                            )}
                          </div>

                          {needsOptions && (
                            <div>
                              <input
                                type="text"
                                value={fld.optionsText || ''}
                                onChange={(e) =>
                                  updateFieldAt(idx, { optionsText: e.target.value })
                                }
                                placeholder="گزینه‌ها را با ویرگول (،) جدا کنید — مثلاً: عادی، فوری، محرمانه"
                                className="w-full rounded-xl bg-white border border-violet-300 px-3 py-1.5 text-xs text-slate-900 focus:outline-none focus:border-violet-500"
                              />
                            </div>
                          )}

                          {needsEntity && (
                            <div>
                              <select
                                value={fld.entityId || ''}
                                onChange={(e) =>
                                  updateFieldAt(idx, { entityId: e.target.value || undefined })
                                }
                                className="w-full rounded-xl bg-white border border-cyan-300 px-3 py-1.5 text-xs font-bold text-cyan-950 focus:outline-none focus:border-cyan-500"
                              >
                                <option value="">انتخاب موجودیت متصل *</option>
                                {entities.map((en) => (
                                  <option key={en.id} value={en.id}>
                                    {en.title} ({(en.fields || []).length} ویژگی /{' '}
                                    {(en.records || []).length} رکورد)
                                  </option>
                                ))}
                              </select>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Optional Live Preview */}
              {showLivePreview && builderFields.length > 0 && (
                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-300 space-y-3">
                  <div className="text-xs font-extrabold text-slate-800">
                    پیش‌نمایش نحوه نمایش فیلدها به کاربر:
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                    {builderFields.map((fld) => (
                      <div
                        key={fld.id}
                        className={
                          fld.fieldType === 'textarea' ||
                          fld.fieldType === 'entity' ||
                          fld.fieldType === 'multiselect' ||
                          fld.fieldType === 'entity_multiselect'
                            ? 'md:col-span-2'
                            : ''
                        }
                      >
                        <label className="block text-xs font-bold text-slate-700 mb-1">
                          {fld.label || 'بدون عنوان'}
                          {fld.required && <span className="text-rose-500 mr-1">*</span>}
                          {fld.hasUnit && fld.unit && fld.fieldType !== 'number' && fld.fieldType !== 'currency' && (
                            <span className="text-[10px] font-normal text-slate-400 mr-1">
                              ({fld.unit})
                            </span>
                          )}
                        </label>
                        <FormFieldInput
                          field={{
                            ...fld,
                            unit: fld.hasUnit ? (fld.unit?.trim() || '') : '',
                            options: (fld.optionsText || '')
                              .split(/[\n،,]+/)
                              .map((s) => s.trim())
                              .filter(Boolean),
                          }}
                          value={previewValues[fld.id]}
                          onChange={(val) =>
                            setPreviewValues((prev) => ({ ...prev, [fld.id]: val }))
                          }
                          entities={entities}
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setDesignerOpen(false)}
                  className="px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 transition cursor-pointer"
                >
                  انصراف
                </button>
                <button
                  type="submit"
                  disabled={builderSaving}
                  className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold transition cursor-pointer disabled:opacity-50"
                >
                  {builderSaving
                    ? 'در حال ذخیره...'
                    : editingFormId
                    ? 'ذخیره تغییرات فرم'
                    : 'ایجاد و انتشار فرم'}
                </button>
              </div>
            </form>
          )}

          {/* Existing Forms Management List */}
          <div className="space-y-3">
            {loadingAdminForms && allFormsAdmin.length === 0 ? (
              <div className="p-8 text-center rounded-2xl bg-white border border-slate-200 text-xs text-slate-500">
                در حال بارگذاری فرم‌ها...
              </div>
            ) : allFormsAdmin.length === 0 ? (
              <div className="p-10 text-center rounded-2xl bg-white border border-slate-200 space-y-2">
                <Wrench className="w-9 h-9 text-slate-300 mx-auto" />
                <p className="text-sm font-bold text-slate-700">هنوز فرمی طراحی نشده است</p>
                <p className="text-xs text-slate-500">
                  روی دکمه «ساخت فرم جدید» کلیک کنید تا اولین فرم سازمانی را با گردش کار اختصاصی بسازید.
                </p>
              </div>
            ) : (
              allFormsAdmin.map((frm) => (
                <div
                  key={frm.id}
                  className="bg-white rounded-2xl border border-slate-200 p-4 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h4 className="text-sm font-extrabold text-slate-900">{frm.title}</h4>
                      <span
                        dir="ltr"
                        className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 border border-slate-200"
                      >
                        {frm.codePrefix || 'FRM'}
                      </span>
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-md border ${
                          frm.isActive
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : 'bg-slate-100 text-slate-500 border-slate-200'
                        }`}
                      >
                        {frm.isActive ? 'فعال' : 'غیرفعال'}
                      </span>
                    </div>
                    {frm.description && (
                      <p className="text-xs text-slate-500 truncate">{frm.description}</p>
                    )}
                    <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500 pt-0.5 tabular-nums">
                      <span>{(frm.fields || []).length} فیلد</span>
                      <span>
                        گردش کار: <strong className="text-slate-700">{frm.defaultWorkflowTitle || 'پیش‌فرض'}</strong>
                      </span>
                      {frm.allowWorkflowSelect && (
                        <span className="text-indigo-600 font-semibold">انتخاب گردش کار آزاد</span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 flex-wrap">
                    {canManage && (
                      <button
                        type="button"
                        onClick={() => handleToggleFormActive(frm)}
                        className="px-3 py-1.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-700 transition cursor-pointer"
                      >
                        {frm.isActive ? 'غیرفعال‌سازی' : 'فعال‌سازی'}
                      </button>
                    )}
                    {canCreateForm && (
                      <button
                        type="button"
                        onClick={() => openEditFormDesigner(frm, true)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 transition cursor-pointer"
                        title="ایجاد کپی از این فرم"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        <span>کپی</span>
                      </button>
                    )}
                    {(canManage || (canCreateForm && frm.createdById === currentUser.id)) && (
                      <button
                        type="button"
                        onClick={() => openEditFormDesigner(frm, false)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-xs font-bold text-indigo-700 transition cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        <span>ویرایش</span>
                      </button>
                    )}
                    {canManage && (
                      <button
                        type="button"
                        onClick={() => handleDeleteForm(frm)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-xs font-bold text-rose-700 transition cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>حذف</span>
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Create / Edit Form Submission Modals */}
      {selectedFormToFill && (
        <FormSubmissionModal
          form={selectedFormToFill}
          workflows={workflows}
          entities={entities}
          currentUser={currentUser}
          onClose={() => setSelectedFormToFill(null)}
          onSuccess={onRefreshData}
          onRefreshEntities={onRefreshData}
        />
      )}

      {viewingSubmission && (
        <FormSubmissionModal
          form={matchedViewForm}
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
          form={matchedEditForm}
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
