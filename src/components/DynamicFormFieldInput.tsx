import React, { useState } from 'react';
import {
  Check,
  Database,
  Download,
  Loader2,
  Plus,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  CustomEntity,
  FieldFileValue,
  FormFieldDefinition,
  FormFieldType,
} from '../types';
import { api, formatFileSize } from '../services/api';
import { formatBudgetDisplay, formatCurrencyInput } from '../utils/formatters';
import { PersianDatePicker } from './PersianDatePicker';

export const FORM_FIELD_TYPE_META: Record<
  FormFieldType,
  { label: string; badgeClass: string }
> = {
  text: {
    label: 'متن کوتاه',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
  },
  textarea: {
    label: 'متن بلند (توضیحات)',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
  },
  number: {
    label: 'عددی',
    badgeClass: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  },
  currency: {
    label: 'مبلغی / مالی',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  date: {
    label: 'تاریخ شمسی',
    badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  },
  file: {
    label: 'فایل و پیوست',
    badgeClass: 'bg-sky-50 text-sky-700 border-sky-200',
  },
  checkbox: {
    label: 'چک‌باکس (بله/خیر)',
    badgeClass: 'bg-teal-50 text-teal-700 border-teal-200',
  },
  select: {
    label: 'سلکت تک‌انتخابی',
    badgeClass: 'bg-violet-50 text-violet-700 border-violet-200',
  },
  multiselect: {
    label: 'سلکت چندانتخابی',
    badgeClass: 'bg-purple-50 text-purple-700 border-purple-200',
  },
  entity: {
    label: 'فیلد موجودیت',
    badgeClass: 'bg-cyan-50 text-cyan-800 border-cyan-200',
  },
  entity_select: {
    label: 'انتخاب یک رکورد موجودیت',
    badgeClass: 'bg-blue-50 text-blue-800 border-blue-200',
  },
  entity_multiselect: {
    label: 'انتخاب چند رکورد موجودیت',
    badgeClass: 'bg-fuchsia-50 text-fuchsia-800 border-fuchsia-200',
  },
};

export function extractFormFieldValue(
  requirements: Record<string, any> | undefined,
  fieldId: string
): any {
  if (!requirements || typeof requirements !== 'object') return undefined;
  const raw = requirements[fieldId];
  if (raw && typeof raw === 'object' && 'value' in raw && !('fileId' in raw) && !('recordId' in raw)) {
    return raw.value;
  }
  return raw;
}

interface FormFieldInputProps {
  field: FormFieldDefinition;
  value: any;
  onChange: (val: any) => void;
  entities: CustomEntity[];
  onEntityRecordCreated?: () => void;
  disabled?: boolean;
}

export const FormFieldInput: React.FC<FormFieldInputProps> = ({
  field,
  value,
  onChange,
  entities,
  onEntityRecordCreated,
  disabled = false,
}) => {
  const [uploadingKey, setUploadingKey] = useState<string | null>(null);
  const [uploadPercent, setUploadPercent] = useState<number>(0);
  const [uploadError, setUploadError] = useState<string>('');
  const [quickModalOpen, setQuickModalOpen] = useState(false);
  const [quickData, setQuickData] = useState<Record<string, any>>({});
  const [quickSaving, setQuickSaving] = useState(false);
  const [quickError, setQuickError] = useState('');

  const handleFileUpload = async (file: File, subKey?: string) => {
    setUploadError('');
    const token = subKey ? `${field.id}::${subKey}` : field.id;
    setUploadingKey(token);
    setUploadPercent(0);
    try {
      const uploaded = await api.uploadFieldFileStream(file, (info) => {
        setUploadPercent(info.percent);
      });
      if (subKey) {
        const objVal = value && typeof value === 'object' ? value : {};
        onChange({ ...objVal, [subKey]: uploaded });
      } else {
        onChange(uploaded);
      }
    } catch (err: any) {
      setUploadError(err.message || 'خطا در آپلود فایل');
    } finally {
      setUploadingKey(null);
      setUploadPercent(0);
    }
  };

  if (field.fieldType === 'textarea') {
    return (
      <textarea
        rows={3}
        disabled={disabled}
        value={String(value ?? '')}
        onChange={(e) => onChange(e.target.value)}
        placeholder={field.placeholder || `${field.label}...`}
        className="w-full rounded-xl bg-white border border-slate-300 px-3.5 py-2 text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 transition leading-relaxed whitespace-pre-wrap disabled:bg-slate-50"
      />
    );
  }

  if (field.fieldType === 'date') {
    return (
      <PersianDatePicker
        value={String(value ?? '')}
        onChange={onChange}
        placeholder={field.placeholder || 'انتخاب تاریخ شمسی...'}
      />
    );
  }

  if (field.fieldType === 'number') {
    return (
      <div className="relative flex items-center bg-white border border-slate-300 rounded-xl px-3 py-2 focus-within:border-indigo-500 focus-within:ring-1 focus-within:ring-indigo-500">
        <input
          type="number"
          disabled={disabled}
          value={String(value ?? '')}
          onChange={(e) => onChange(e.target.value)}
          placeholder={field.placeholder || '0'}
          dir="ltr"
          className="w-full bg-transparent text-xs sm:text-sm font-bold text-slate-900 focus:outline-none tabular-nums text-left disabled:text-slate-500"
        />
        {field.unit && (
          <span className="text-[11px] font-semibold text-slate-500 shrink-0 mr-2">
            {field.unit}
          </span>
        )}
      </div>
    );
  }

  if (field.fieldType === 'currency') {
    const formatted = formatCurrencyInput(String(value ?? ''));
    return (
      <div className="space-y-1">
        <div className="relative flex items-center bg-white border border-slate-300 rounded-xl px-3 py-2 focus-within:border-indigo-500 focus-within:ring-1 focus-within:ring-indigo-500">
          <input
            type="text"
            disabled={disabled}
            value={formatted}
            onChange={(e) => onChange(formatCurrencyInput(e.target.value))}
            placeholder={field.placeholder || '0'}
            className="w-full bg-transparent text-xs sm:text-sm font-bold text-slate-900 focus:outline-none tabular-nums text-center disabled:text-slate-500"
          />
          <span className="text-[11px] font-semibold text-slate-500 shrink-0 mr-2">
            {field.unit || 'تومان'}
          </span>
        </div>
        {String(value ?? '').replace(/\D/g, '') !== '' && String(value) !== '0' && (
          <div className="text-[10px] font-medium text-amber-700 text-center">
            {formatBudgetDisplay(String(value))}
          </div>
        )}
      </div>
    );
  }

  if (field.fieldType === 'checkbox') {
    const checked = value === true || value === 'true';
    return (
      <label
        className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl border transition ${
          disabled ? 'cursor-not-allowed opacity-70' : 'cursor-pointer'
        } ${
          checked
            ? 'bg-teal-50 border-teal-300 text-teal-900'
            : 'bg-white border-slate-300 text-slate-600 hover:bg-slate-50'
        }`}
      >
        <span className="text-xs font-bold">{checked ? 'بله (تایید شده)' : 'خیر'}</span>
        <input
          type="checkbox"
          disabled={disabled}
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          className="w-4 h-4 rounded text-teal-600 focus:ring-teal-500"
        />
      </label>
    );
  }

  if (field.fieldType === 'file') {
    const fileVal = value as FieldFileValue | null;
    const isUploading = uploadingKey === field.id;
    return (
      <div className="space-y-1.5">
        {fileVal?.fileId ? (
          <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-sky-50 border border-sky-200">
            <button
              type="button"
              onClick={() => api.downloadFieldFile(fileVal.fileId, fileVal.fileName)}
              className="inline-flex items-center gap-1.5 text-xs font-bold text-sky-800 hover:underline truncate cursor-pointer min-w-0"
            >
              <Download className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{fileVal.fileName}</span>
              {fileVal.fileSize > 0 && (
                <span className="text-[10px] text-sky-600 shrink-0">
                  ({formatFileSize(fileVal.fileSize)})
                </span>
              )}
            </button>
            {!disabled && (
              <button
                type="button"
                onClick={() => onChange(null)}
                className="p-1 rounded-lg text-rose-500 hover:bg-rose-100 shrink-0 cursor-pointer"
                title="حذف فایل"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        ) : (
          <label
            className={`flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl border border-dashed border-sky-300 bg-white text-xs font-bold text-sky-700 transition ${
              disabled || isUploading ? 'opacity-60 cursor-not-allowed' : 'hover:bg-sky-50/70 cursor-pointer'
            }`}
          >
            {isUploading ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Upload className="w-4 h-4" />
            )}
            <span>
              {isUploading
                ? `در حال بارگذاری (${uploadPercent}%)...`
                : field.placeholder || 'انتخاب و بارگذاری فایل'}
            </span>
            <input
              type="file"
              className="hidden"
              disabled={disabled || isUploading}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) handleFileUpload(file);
                e.target.value = '';
              }}
            />
          </label>
        )}
        {uploadError && <p className="text-[11px] text-rose-600 font-medium">{uploadError}</p>}
      </div>
    );
  }

  if (field.fieldType === 'select') {
    const opts = Array.isArray(field.options) ? field.options : [];
    return (
      <select
        disabled={disabled}
        value={String(value ?? '')}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-xl bg-white border border-slate-300 px-3 py-2 text-xs sm:text-sm font-semibold text-slate-800 focus:outline-none focus:border-indigo-500 disabled:bg-slate-50"
      >
        <option value="">{field.placeholder || 'انتخاب کنید...'}</option>
        {opts.map((opt) => (
          <option key={opt} value={opt}>
            {opt}
          </option>
        ))}
      </select>
    );
  }

  if (field.fieldType === 'multiselect') {
    const opts = Array.isArray(field.options) ? field.options : [];
    const selected: string[] = Array.isArray(value) ? value : [];
    return (
      <div className="flex flex-wrap gap-1.5 p-2.5 rounded-xl bg-white border border-slate-300 max-h-36 overflow-y-auto">
        {opts.length === 0 ? (
          <span className="text-[11px] text-slate-400">گزینه‌ای تعریف نشده است</span>
        ) : (
          opts.map((opt) => {
            const checked = selected.includes(opt);
            return (
              <label
                key={opt}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-semibold transition ${
                  disabled ? 'opacity-65 cursor-not-allowed' : 'cursor-pointer'
                } ${
                  checked
                    ? 'bg-purple-600 text-white border-purple-600'
                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-purple-50'
                }`}
              >
                <input
                  type="checkbox"
                  disabled={disabled}
                  checked={checked}
                  onChange={() => {
                    const next = checked
                      ? selected.filter((x) => x !== opt)
                      : [...selected, opt];
                    onChange(next);
                  }}
                  className="hidden"
                />
                {checked && <Check className="w-3 h-3" />}
                <span>{opt}</span>
              </label>
            );
          })
        )}
      </div>
    );
  }

  if (field.fieldType === 'entity') {
    const entity = entities.find((en) => en.id === field.entityId);
    if (!entity) {
      return (
        <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
          موجودیت متصل یافت نشد.
        </div>
      );
    }
    const objVal: Record<string, any> = value && typeof value === 'object' ? value : {};
    const recs = entity.records || [];
    const setSubVal = (attrKey: string, val: any) => {
      onChange({
        ...objVal,
        _entityId: entity.id,
        _entityTitle: entity.title,
        [attrKey]: val,
      });
    };

    return (
      <div className="space-y-2.5 p-3 rounded-xl bg-cyan-50/40 border border-cyan-200">
        {recs.length > 0 && !disabled && (
          <select
            value=""
            onChange={(e) => {
              const rec = recs.find((r) => r.id === e.target.value);
              if (rec) {
                onChange({
                  ...rec.data,
                  _entityId: entity.id,
                  _entityTitle: entity.title,
                  _sourceRecordId: rec.id,
                });
              }
            }}
            className="rounded-lg bg-white border border-cyan-300 px-2.5 py-1.5 text-xs font-bold text-cyan-900 focus:outline-none"
          >
            <option value="">پر کردن سریع از رکوردهای «{entity.title}»...</option>
            {recs.map((r) => (
              <option key={r.id} value={r.id}>
                {r.displayLabel}
              </option>
            ))}
          </select>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
          {(entity.fields || []).map((ef) => {
            const sv = objVal[ef.key];
            const uploadToken = `${field.id}::${ef.key}`;
            return (
              <div
                key={ef.key}
                className="p-2.5 rounded-xl bg-white border border-cyan-200/80 space-y-1"
              >
                <div className="flex items-center justify-between gap-1 text-[11px] font-bold text-slate-700">
                  <span>
                    {ef.label}
                    {ef.required && <span className="text-rose-500 mr-0.5">*</span>}
                  </span>
                  {ef.unit && <span className="text-[10px] text-slate-400">{ef.unit}</span>}
                </div>
                {ef.fieldType === 'checkbox' ? (
                  <label className="flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer py-1">
                    <input
                      type="checkbox"
                      disabled={disabled}
                      checked={Boolean(sv)}
                      onChange={(e) => setSubVal(ef.key, e.target.checked)}
                      className="w-3.5 h-3.5 rounded text-cyan-600"
                    />
                    <span>{sv ? 'بله' : 'خیر'}</span>
                  </label>
                ) : ef.fieldType === 'currency' ? (
                  <input
                    type="text"
                    disabled={disabled}
                    value={formatCurrencyInput(String(sv ?? ''))}
                    onChange={(e) => setSubVal(ef.key, formatCurrencyInput(e.target.value))}
                    placeholder="0"
                    className="w-full rounded-lg bg-slate-50 border border-slate-200 px-2.5 py-1.5 text-xs font-bold text-slate-900 focus:outline-none focus:border-cyan-500"
                  />
                ) : ef.fieldType === 'number' ? (
                  <input
                    type="number"
                    disabled={disabled}
                    value={String(sv ?? '')}
                    onChange={(e) => setSubVal(ef.key, e.target.value)}
                    className="w-full rounded-lg bg-slate-50 border border-slate-200 px-2.5 py-1.5 text-xs font-bold text-slate-900 focus:outline-none focus:border-cyan-500"
                  />
                ) : ef.fieldType === 'select' ? (
                  <select
                    disabled={disabled}
                    value={String(sv ?? '')}
                    onChange={(e) => setSubVal(ef.key, e.target.value)}
                    className="w-full rounded-lg bg-slate-50 border border-slate-200 px-2 py-1.5 text-xs text-slate-800 focus:outline-none focus:border-cyan-500"
                  >
                    <option value="">انتخاب...</option>
                    {(ef.options || []).map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>
                ) : ef.fieldType === 'file' ? (
                  (sv as FieldFileValue)?.fileId ? (
                    <div className="flex items-center justify-between gap-1 text-[10px] bg-sky-50 px-2 py-1 rounded border border-sky-200">
                      <span className="truncate font-bold text-sky-800">{sv.fileName}</span>
                      {!disabled && (
                        <button
                          type="button"
                          onClick={() => setSubVal(ef.key, null)}
                          className="text-rose-500 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  ) : (
                    <label className="flex items-center justify-center gap-1 py-1 px-2 rounded border border-dashed border-sky-300 text-[10px] font-bold text-sky-700 cursor-pointer hover:bg-sky-50">
                      <Upload className="w-3 h-3" />
                      <span>
                        {uploadingKey === uploadToken ? 'در حال آپلود...' : 'آپلود فایل'}
                      </span>
                      <input
                        type="file"
                        className="hidden"
                        disabled={disabled}
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) handleFileUpload(f, ef.key);
                          e.target.value = '';
                        }}
                      />
                    </label>
                  )
                ) : (
                  <input
                    type="text"
                    disabled={disabled}
                    value={String(sv ?? '')}
                    onChange={(e) => setSubVal(ef.key, e.target.value)}
                    placeholder={ef.label}
                    className="w-full rounded-lg bg-slate-50 border border-slate-200 px-2.5 py-1.5 text-xs text-slate-900 focus:outline-none focus:border-cyan-500"
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  if (field.fieldType === 'entity_select' || field.fieldType === 'entity_multiselect') {
    const entity = entities.find((en) => en.id === field.entityId);
    if (!entity) {
      return (
        <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
          موجودیت متصل یافت نشد.
        </div>
      );
    }
    const records = entity.records || [];

    const handleSaveQuickRecord = async () => {
      setQuickError('');
      setQuickSaving(true);
      try {
        const createdRec = await api.createEntityRecord(entity.id, quickData);
        if (field.fieldType === 'entity_select') {
          onChange({
            recordId: createdRec.id,
            displayLabel: createdRec.displayLabel,
            data: createdRec.data,
            entityId: entity.id,
            entityTitle: entity.title,
          });
        } else {
          const prevList: any[] = Array.isArray(value?.records)
            ? value.records
            : Array.isArray(value)
            ? value
            : [];
          const nextRecords = [
            ...prevList,
            {
              recordId: createdRec.id,
              displayLabel: createdRec.displayLabel,
              data: createdRec.data,
              entityId: entity.id,
              entityTitle: entity.title,
            },
          ];
          onChange({
            recordIds: nextRecords.map((r) => r.recordId),
            records: nextRecords,
            entityId: entity.id,
            entityTitle: entity.title,
          });
        }
        setQuickModalOpen(false);
        setQuickData({});
        if (onEntityRecordCreated) onEntityRecordCreated();
      } catch (err: any) {
        setQuickError(err.message || 'خطا در ثبت رکورد جدید');
      } finally {
        setQuickSaving(false);
      }
    };

    const quickCreateModal = quickModalOpen && (
      <div
        className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs"
        onClick={() => setQuickModalOpen(false)}
      >
        <div
          className="w-full max-w-md rounded-2xl bg-white border border-slate-200 shadow-2xl p-4 space-y-3"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
            <h4 className="text-sm font-bold text-slate-900">
              افزودن رکورد جدید به «{entity.title}»
            </h4>
            <button
              type="button"
              onClick={() => setQuickModalOpen(false)}
              className="p-1 rounded-lg text-slate-400 hover:bg-slate-100 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          {quickError && (
            <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs">
              {quickError}
            </div>
          )}
          <div className="space-y-2.5 max-h-72 overflow-y-auto">
            {(entity.fields || []).map((ef) => (
              <div key={ef.key}>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  {ef.label}
                  {ef.required && <span className="text-rose-500 mr-0.5">*</span>}
                </label>
                <input
                  type={ef.fieldType === 'number' ? 'number' : 'text'}
                  value={String(quickData[ef.key] ?? '')}
                  onChange={(e) =>
                    setQuickData((prev) => ({
                      ...prev,
                      [ef.key]:
                        ef.fieldType === 'currency'
                          ? formatCurrencyInput(e.target.value)
                          : e.target.value,
                    }))
                  }
                  className="w-full rounded-xl bg-slate-50 border border-slate-300 px-3 py-1.5 text-xs text-slate-900 focus:outline-none focus:border-indigo-500"
                />
              </div>
            ))}
          </div>
          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setQuickModalOpen(false)}
              className="px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-bold text-slate-600 hover:bg-slate-50 cursor-pointer"
            >
              انصراف
            </button>
            <button
              type="button"
              disabled={quickSaving}
              onClick={handleSaveQuickRecord}
              className="px-3.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
            >
              {quickSaving ? 'در حال ثبت...' : 'ثبت و انتخاب'}
            </button>
          </div>
        </div>
      </div>
    );

    if (field.fieldType === 'entity_select') {
      const selectedId =
        value && typeof value === 'object' ? value.recordId || '' : String(value || '');
      return (
        <>
          <div className="flex items-center gap-1.5">
            <select
              disabled={disabled}
              value={selectedId}
              onChange={(e) => {
                const rec = records.find((r) => r.id === e.target.value);
                if (!rec) {
                  onChange(null);
                } else {
                  onChange({
                    recordId: rec.id,
                    displayLabel: rec.displayLabel,
                    data: rec.data,
                    entityId: entity.id,
                    entityTitle: entity.title,
                  });
                }
              }}
              className="w-full rounded-xl bg-white border border-blue-200 px-3 py-2 text-xs font-bold text-slate-800 focus:outline-none focus:border-blue-500 disabled:bg-slate-50"
            >
              <option value="">انتخاب {entity.title}...</option>
              {records.map((rec) => (
                <option key={rec.id} value={rec.id}>
                  {rec.displayLabel}
                </option>
              ))}
            </select>
            {!disabled && (
              <button
                type="button"
                onClick={() => {
                  setQuickData({});
                  setQuickError('');
                  setQuickModalOpen(true);
                }}
                className="shrink-0 p-2 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 transition cursor-pointer"
                title={`ثبت ${entity.title} جدید`}
              >
                <Plus className="w-4 h-4" />
              </button>
            )}
          </div>
          {quickCreateModal}
        </>
      );
    }

    // entity_multiselect
    const selectedIds: string[] = Array.isArray(value?.recordIds)
      ? value.recordIds
      : Array.isArray(value)
      ? value.map((x: any) => (typeof x === 'object' ? x.recordId : String(x)))
      : [];

    return (
      <>
        <div className="space-y-1.5">
          <div className="flex flex-wrap gap-1.5 p-2.5 rounded-xl bg-white border border-fuchsia-200 max-h-36 overflow-y-auto">
            {records.length === 0 ? (
              <span className="text-[11px] text-slate-400">
                هنوز رکوردی برای «{entity.title}» ثبت نشده است.
              </span>
            ) : (
              records.map((rec) => {
                const checked = selectedIds.includes(rec.id);
                return (
                  <label
                    key={rec.id}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-semibold transition ${
                      disabled ? 'opacity-65 cursor-not-allowed' : 'cursor-pointer'
                    } ${
                      checked
                        ? 'bg-fuchsia-600 text-white border-fuchsia-600'
                        : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-fuchsia-50'
                    }`}
                  >
                    <input
                      type="checkbox"
                      disabled={disabled}
                      checked={checked}
                      onChange={() => {
                        const nextIds = checked
                          ? selectedIds.filter((x) => x !== rec.id)
                          : [...selectedIds, rec.id];
                        const nextRecords = records
                          .filter((r) => nextIds.includes(r.id))
                          .map((r) => ({
                            recordId: r.id,
                            displayLabel: r.displayLabel,
                            data: r.data,
                            entityId: entity.id,
                            entityTitle: entity.title,
                          }));
                        onChange({
                          recordIds: nextIds,
                          records: nextRecords,
                          entityId: entity.id,
                          entityTitle: entity.title,
                        });
                      }}
                      className="hidden"
                    />
                    {checked && <Check className="w-3 h-3" />}
                    <span>{rec.displayLabel}</span>
                  </label>
                );
              })
            )}
          </div>
          {!disabled && (
            <button
              type="button"
              onClick={() => {
                setQuickData({});
                setQuickError('');
                setQuickModalOpen(true);
              }}
              className="inline-flex items-center gap-1 text-[11px] font-bold text-fuchsia-700 hover:text-fuchsia-900 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>افزودن {entity.title} جدید</span>
            </button>
          )}
        </div>
        {quickCreateModal}
      </>
    );
  }

  // Default: text
  return (
    <div className="relative flex items-center bg-white border border-slate-300 rounded-xl px-3.5 py-2 focus-within:border-indigo-500 focus-within:ring-1 focus-within:ring-indigo-500">
      <input
        type="text"
        disabled={disabled}
        value={String(value ?? '')}
        onChange={(e) => onChange(e.target.value)}
        placeholder={field.placeholder || `${field.label}...`}
        className="w-full bg-transparent text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none disabled:text-slate-500"
      />
      {field.unit && (
        <span className="text-[11px] font-semibold text-slate-400 shrink-0 mr-2">
          {field.unit}
        </span>
      )}
    </div>
  );
};

export const FormFieldValueDisplay: React.FC<{
  field: FormFieldDefinition;
  value: any;
  entities?: CustomEntity[];
}> = ({ field, value, entities = [] }) => {
  if (
    value === undefined ||
    value === null ||
    value === '' ||
    (Array.isArray(value) && value.length === 0)
  ) {
    return <span className="text-xs text-slate-400">—</span>;
  }

  if (field.fieldType === 'checkbox') {
    const boolVal = value === true || value === 'true';
    return (
      <span
        className={`inline-flex items-center gap-1 text-xs font-extrabold px-2 py-0.5 rounded-lg border ${
          boolVal
            ? 'bg-teal-50 text-teal-800 border-teal-200'
            : 'bg-slate-100 text-slate-600 border-slate-200'
        }`}
      >
        {boolVal ? 'بله' : 'خیر'}
      </span>
    );
  }

  if (field.fieldType === 'file') {
    const fileVal = value as FieldFileValue;
    if (!fileVal?.fileId) return <span className="text-xs text-slate-400">—</span>;
    return (
      <button
        type="button"
        onClick={() => api.downloadFieldFile(fileVal.fileId, fileVal.fileName)}
        className="inline-flex items-center gap-1.5 text-xs font-bold text-sky-700 hover:text-sky-900 bg-sky-50 hover:bg-sky-100 border border-sky-200 px-2.5 py-1 rounded-lg transition cursor-pointer max-w-full"
      >
        <Download className="w-3.5 h-3.5 shrink-0" />
        <span className="truncate">{fileVal.fileName}</span>
        {fileVal.fileSize > 0 && (
          <span className="text-[10px] text-sky-600/80 shrink-0">
            ({formatFileSize(fileVal.fileSize)})
          </span>
        )}
      </button>
    );
  }

  if (field.fieldType === 'multiselect') {
    const arr = Array.isArray(value) ? value : [];
    return (
      <div className="flex flex-wrap gap-1">
        {arr.map((opt: string) => (
          <span
            key={opt}
            className="text-[11px] font-bold px-2 py-0.5 rounded-lg bg-purple-50 text-purple-800 border border-purple-200"
          >
            {opt}
          </span>
        ))}
      </div>
    );
  }

  if (field.fieldType === 'currency') {
    return (
      <span className="text-xs sm:text-sm font-extrabold text-indigo-700 tabular-nums">
        {formatBudgetDisplay(String(value))}
      </span>
    );
  }

  if (field.fieldType === 'entity') {
    const entity = entities.find((e) => e.id === (field.entityId || value?._entityId));
    const dataObj = value && typeof value === 'object' ? value : {};
    const fieldsList = entity?.fields || [];
    if (fieldsList.length > 0) {
      return (
        <div className="flex flex-wrap gap-1.5">
          {fieldsList.map((ef) => {
            const sv = dataObj[ef.key];
            if (sv === undefined || sv === null || sv === '') return null;
            return (
              <span
                key={ef.key}
                className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-lg bg-white border border-cyan-200 text-slate-700"
              >
                <span className="text-slate-500">{ef.label}:</span>
                <strong className="text-cyan-900 tabular-nums">
                  {ef.fieldType === 'currency'
                    ? formatBudgetDisplay(String(sv))
                    : ef.fieldType === 'checkbox'
                    ? sv
                      ? 'بله'
                      : 'خیر'
                    : typeof sv === 'object'
                    ? sv.fileName || sv.displayLabel || ''
                    : String(sv)}
                </strong>
              </span>
            );
          })}
        </div>
      );
    }
    return (
      <span className="text-xs font-bold text-cyan-800">
        {value?._entityTitle || 'ثبت شده'}
      </span>
    );
  }

  if (field.fieldType === 'entity_select') {
    const label =
      typeof value === 'object' ? value.displayLabel || value.recordId || '—' : String(value);
    return (
      <span className="inline-flex items-center gap-1 text-xs font-bold text-blue-900 bg-blue-50 px-2.5 py-1 rounded-lg border border-blue-200">
        <Database className="w-3 h-3 text-blue-600 shrink-0" />
        <span>{label}</span>
      </span>
    );
  }

  if (field.fieldType === 'entity_multiselect') {
    const list: any[] = Array.isArray(value?.records)
      ? value.records
      : Array.isArray(value)
      ? value
      : [];
    if (list.length === 0) return <span className="text-xs text-slate-400">—</span>;
    return (
      <div className="flex flex-wrap gap-1">
        {list.map((item, idx) => (
          <span
            key={item?.recordId || idx}
            className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-lg bg-fuchsia-50 text-fuchsia-900 border border-fuchsia-200"
          >
            <Database className="w-3 h-3 text-fuchsia-600 shrink-0" />
            <span>{typeof item === 'object' ? item.displayLabel : String(item)}</span>
          </span>
        ))}
      </div>
    );
  }

  return (
    <div className="flex items-baseline gap-1.5 flex-wrap">
      <span className="text-xs sm:text-sm font-bold text-slate-900 whitespace-pre-wrap tabular-nums">
        {String(value)}
      </span>
      {field.unit && <span className="text-[10px] text-slate-500">{field.unit}</span>}
    </div>
  );
};
