import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Database,
  FileCode2,
  FolderTree,
  Layers,
  Lock,
  Search,
  Server,
  ShieldCheck,
  Terminal,
  Workflow as WorkflowIcon,
  ChevronDown,
  ChevronLeft,
  AlertCircle,
} from 'lucide-react';
import { User } from '../types';
import { api } from '../services/api';
import type { SystemDocumentationPayload } from '../server/docsContent';

interface DocsViewProps {
  currentUser: User;
  onBackToApp: () => void;
}

type DocsSectionTab = 'all' | 'architecture' | 'stack' | 'files' | 'database' | 'operations';

export const isDocsAuthorizedUser = (user: User | null | undefined): boolean => {
  if (!user) return false;
  return String(user.username || '').trim().toLowerCase() === 'ghavabesh';
};

export const DocsView: React.FC<DocsViewProps> = ({ currentUser, onBackToApp }) => {
  const authorized = isDocsAuthorizedUser(currentUser);
  const [docs, setDocs] = useState<SystemDocumentationPayload | null>(null);
  const [loading, setLoading] = useState(authorized);
  const [error, setError] = useState('');
  const [activeSection, setActiveSection] = useState<DocsSectionTab>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!authorized) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError('');
    api
      .getDocs()
      .then((data) => {
        if (cancelled) return;
        setDocs(data);
        const initialOpen: Record<string, boolean> = {};
        (data.fileGroups || []).forEach((g: any) => {
          initialOpen[g.id] = true;
        });
        setOpenGroups(initialOpen);
      })
      .catch((err: any) => {
        if (!cancelled) {
          setError(err?.message || 'خطا در بارگذاری مستندات فنی');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [authorized, currentUser?.id, currentUser?.username]);

  const query = searchQuery.trim().toLowerCase();

  const filteredFileGroups = useMemo(() => {
    if (!docs) return [];
    if (!query) return docs.fileGroups;
    return docs.fileGroups
      .map((grp) => {
        const groupMatch =
          grp.title.toLowerCase().includes(query) ||
          grp.summary.toLowerCase().includes(query);
        const matchingFiles = grp.files.filter(
          (f) =>
            f.path.toLowerCase().includes(query) ||
            f.role.toLowerCase().includes(query) ||
            f.details.toLowerCase().includes(query) ||
            f.interactsWith.some((dep) => dep.toLowerCase().includes(query))
        );
        if (groupMatch) return grp;
        if (matchingFiles.length > 0) return { ...grp, files: matchingFiles };
        return null;
      })
      .filter(Boolean) as SystemDocumentationPayload['fileGroups'];
  }, [docs, query]);

  const filteredStack = useMemo(() => {
    if (!docs) return [];
    if (!query) return docs.techStack;
    return docs.techStack.filter(
      (item) =>
        item.name.toLowerCase().includes(query) ||
        item.category.toLowerCase().includes(query) ||
        item.role.toLowerCase().includes(query) ||
        item.details.toLowerCase().includes(query)
    );
  }, [docs, query]);

  const filteredDatabase = useMemo(() => {
    if (!docs) return [];
    if (!query) return docs.databaseGroups;
    return docs.databaseGroups
      .map((grp) => {
        const groupMatch = grp.group.toLowerCase().includes(query);
        const tables = grp.tables.filter(
          (t) =>
            t.name.toLowerCase().includes(query) ||
            t.purpose.toLowerCase().includes(query)
        );
        if (groupMatch) return grp;
        if (tables.length > 0) return { ...grp, tables };
        return null;
      })
      .filter(Boolean) as SystemDocumentationPayload['databaseGroups'];
  }, [docs, query]);

  if (!authorized) {
    return (
      <div className="max-w-xl mx-auto mt-10 bg-white border border-slate-200 rounded-2xl p-6 text-center space-y-4">
        <div className="w-12 h-12 mx-auto rounded-2xl bg-rose-50 border border-rose-200 text-rose-600 flex items-center justify-center">
          <Lock className="w-5 h-5" />
        </div>
        <div className="space-y-1.5">
          <h2 className="text-base font-bold text-slate-900">دسترسی به مستندات محدود است</h2>
          <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
            صفحه مستندات فنی و معماری در مسیر <span dir="ltr" className="font-mono text-slate-800">/docs</span> صرفاً برای کاربر مجاز سامانه فعال است.
          </p>
        </div>
        <div className="pt-2">
          <button
            type="button"
            onClick={onBackToApp}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold transition-colors cursor-pointer"
          >
            <ArrowRight className="w-4 h-4" />
            <span>بازگشت به کارتابل</span>
          </button>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="max-w-6xl mx-auto space-y-4">
        <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-3 animate-pulse">
          <div className="h-5 w-64 bg-slate-200 rounded" />
          <div className="h-3.5 w-full max-w-2xl bg-slate-100 rounded" />
          <div className="h-3.5 w-2/3 bg-slate-100 rounded" />
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="h-36 bg-white border border-slate-200 rounded-2xl animate-pulse" />
          <div className="h-36 bg-white border border-slate-200 rounded-2xl animate-pulse" />
        </div>
      </div>
    );
  }

  if (error || !docs) {
    return (
      <div className="max-w-xl mx-auto mt-10 bg-white border border-rose-200 rounded-2xl p-6 text-center space-y-4">
        <div className="w-11 h-11 mx-auto rounded-2xl bg-rose-50 text-rose-600 flex items-center justify-center">
          <AlertCircle className="w-5 h-5" />
        </div>
        <div className="space-y-1">
          <h2 className="text-sm font-bold text-slate-900">خطا در دریافت مستندات</h2>
          <p className="text-xs text-slate-600">{error || 'اطلاعات مستندات در دسترس نیست.'}</p>
        </div>
        <button
          type="button"
          onClick={onBackToApp}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold transition-colors cursor-pointer"
        >
          <ArrowRight className="w-4 h-4" />
          <span>بازگشت به سامانه</span>
        </button>
      </div>
    );
  }

  const sectionTabs: Array<{ id: DocsSectionTab; label: string }> = [
    { id: 'all', label: 'همه بخش‌ها' },
    { id: 'architecture', label: 'معماری و جریان داده' },
    { id: 'stack', label: 'فریم‌ورک‌ها و ابزارها' },
    { id: 'files', label: 'ساختار فایل‌ها و تعاملات' },
    { id: 'database', label: 'پایگاه‌داده و امنیت' },
    { id: 'operations', label: 'بیلد، سرور و استقرار' },
  ];

  const showArchitecture = activeSection === 'all' || activeSection === 'architecture';
  const showStack = activeSection === 'all' || activeSection === 'stack';
  const showFiles = activeSection === 'all' || activeSection === 'files';
  const showDatabase = activeSection === 'all' || activeSection === 'database';
  const showOperations = activeSection === 'all' || activeSection === 'operations';

  return (
    <div className="max-w-6xl mx-auto space-y-6 pb-8">
      {/* Top Hero & Controls */}
      <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-2 max-w-3xl">
            <div className="flex items-center flex-wrap gap-2 text-xs text-slate-500 font-medium tabular-nums">
              <span>مستندات معماری و فنی</span>
              <span aria-hidden="true">·</span>
              <span dir="ltr" className="font-mono text-slate-700">v{docs.runtime.appVersion}</span>
              <span aria-hidden="true">·</span>
              <span dir="ltr" className="font-mono">{docs.runtime.nodeVersion}</span>
              <span aria-hidden="true">·</span>
              <span>{docs.runtime.runtimeMode === 'production' ? 'حالت تولید (Production)' : 'حالت توسعه (Development)'}</span>
              <span aria-hidden="true">·</span>
              <span>دسترسی اختصاصی کاربر <span dir="ltr" className="font-mono text-indigo-700 font-semibold">{docs.authorizedUser}</span></span>
            </div>

            <h1 className="text-lg sm:text-xl font-bold text-slate-900 leading-snug">
              {docs.overview.title}
            </h1>
            <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
              {docs.overview.summary}
            </p>
          </div>

          <button
            type="button"
            onClick={onBackToApp}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <ArrowRight className="w-4 h-4" />
            <span>بازگشت به کارتابل</span>
          </button>
        </div>

        {/* Highlights row */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-2 border-t border-slate-100">
          {docs.overview.highlights.map((h) => (
            <div key={h.label} className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/80 space-y-1">
              <div className="text-[11px] font-semibold text-slate-500">{h.label}</div>
              <div dir="ltr" className="text-sm font-bold font-mono text-slate-900 tabular-nums text-right">
                {h.value}
              </div>
              <p className="text-[11px] text-slate-600 leading-relaxed">{h.note}</p>
            </div>
          ))}
        </div>

        {/* Live Runtime Snapshot line */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 pt-1 tabular-nums">
          <span>تعداد جداول دیتابیس: <strong className="text-slate-900 font-mono">{docs.runtime.tableCount}</strong></span>
          <span aria-hidden="true" className="text-slate-300">|</span>
          <span>مجوزهای ثبت‌شده: <strong className="text-slate-900 font-mono">{docs.runtime.permissionCount}</strong></span>
          <span aria-hidden="true" className="text-slate-300">|</span>
          <span>گردش کارهای فعال: <strong className="text-slate-900 font-mono">{docs.runtime.workflowCount}</strong></span>
          <span aria-hidden="true" className="text-slate-300">|</span>
          <span>فرم‌های ساخته‌شده: <strong className="text-slate-900 font-mono">{docs.runtime.customFormCount}</strong></span>
        </div>

        {/* Search & Section Filter Controls */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pt-2 border-t border-slate-100">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-xl overflow-x-auto">
            {sectionTabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveSection(tab.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  activeSection === tab.id
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="relative min-w-[240px] lg:w-72">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="جستجو در نام فایل، جدول یا فریم‌ورک..."
              className="w-full rounded-xl bg-slate-50 focus:bg-white border border-slate-200 pr-9 pl-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-indigo-500"
            />
            <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-2.5 pointer-events-none" />
          </div>
        </div>
      </section>

      {/* Section 1: Architecture & Data Flows */}
      {showArchitecture && (
        <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-5">
          <div className="flex items-center justify-between gap-3 flex-wrap border-b border-slate-100 pb-3.5">
            <div className="flex items-center gap-2.5">
              <Layers className="w-5 h-5 text-indigo-600 shrink-0" />
              <div>
                <h2 className="text-base font-bold text-slate-900">۰۱. معماری سامانه و لایه‌های اجرایی</h2>
                <p dir="ltr" className="text-[11px] font-mono text-slate-500 text-right">
                  {docs.overview.architecturePattern}
                </p>
              </div>
            </div>
          </div>

          <div className="space-y-3">
            {docs.architectureLayers.map((layer) => (
              <div
                key={layer.step}
                className="p-4 rounded-xl bg-slate-50/70 border border-slate-200 flex flex-col md:flex-row md:items-start gap-4"
              >
                <div className="flex items-center gap-3 md:w-64 shrink-0">
                  <span className="w-8 h-8 rounded-lg bg-indigo-600 text-white text-xs font-bold flex items-center justify-center shrink-0 tabular-nums">
                    {layer.step}
                  </span>
                  <div>
                    <div className="text-[11px] font-semibold text-indigo-700">{layer.layer}</div>
                    <div className="text-xs font-bold text-slate-900">{layer.title}</div>
                  </div>
                </div>
                <div className="flex-1 space-y-2">
                  <p className="text-xs text-slate-700 leading-relaxed">{layer.description}</p>
                  <div dir="ltr" className="text-[11px] font-mono text-slate-500 text-right flex flex-wrap justify-end gap-x-2 gap-y-1">
                    {layer.modules.map((mod, idx) => (
                      <React.Fragment key={mod}>
                        <span className="text-slate-700">{mod}</span>
                        {idx < layer.modules.length - 1 && <span aria-hidden="true" className="text-slate-300">·</span>}
                      </React.Fragment>
                    ))}
                  </div>
                </div>
              </div>
            ))}
          </div>

          {/* Core Functional Flows */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-100">
            {docs.coreFlows.map((flow) => (
              <div key={flow.title} className="p-4 rounded-xl border border-slate-200 bg-white space-y-2.5">
                <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
                  <WorkflowIcon className="w-4 h-4 text-indigo-600 shrink-0" />
                  <span>{flow.title}</span>
                </div>
                <ol className="space-y-1.5 text-xs text-slate-600 leading-relaxed list-decimal list-inside">
                  {flow.steps.map((st, idx) => (
                    <li key={idx}>{st}</li>
                  ))}
                </ol>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Section 2: Frameworks & Stack Table */}
      {showStack && (
        <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-4">
          <div className="flex items-center gap-2.5 border-b border-slate-100 pb-3.5">
            <BookOpen className="w-5 h-5 text-indigo-600 shrink-0" />
            <div>
              <h2 className="text-base font-bold text-slate-900">۰۲. فریم‌ورک‌ها، کتابخانه‌ها و ابزارهای استفاده‌شده</h2>
              <p className="text-xs text-slate-500">پشته فناوری دقیق بر اساس package.json و هسته سرور</p>
            </div>
          </div>

          {filteredStack.length === 0 ? (
            <p className="text-xs text-slate-500 py-4">موردی مطابق جستجو در فریم‌ورک‌ها یافت نشد.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-right border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-[11px] font-bold text-slate-500">
                    <th className="py-2.5 px-3">حوزه</th>
                    <th className="py-2.5 px-3">فناوری</th>
                    <th className="py-2.5 px-3">نسخه</th>
                    <th className="py-2.5 px-3">نقش در سامانه</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {filteredStack.map((item) => (
                    <tr key={item.name} className="hover:bg-slate-50/70 transition-colors">
                      <td className="py-3 px-3 font-semibold text-slate-700 whitespace-nowrap">{item.category}</td>
                      <td dir="ltr" className="py-3 px-3 font-mono font-bold text-indigo-700 text-right whitespace-nowrap">
                        {item.name}
                      </td>
                      <td dir="ltr" className="py-3 px-3 font-mono text-slate-600 text-right tabular-nums whitespace-nowrap">
                        {item.version}
                      </td>
                      <td className="py-3 px-3 text-slate-700 leading-relaxed">
                        <div className="font-semibold text-slate-900">{item.role}</div>
                        <div className="text-[11px] text-slate-500 mt-0.5">{item.details}</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Section 3: File Structure & Module Interactions */}
      {showFiles && (
        <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-4">
          <div className="flex items-center gap-2.5 border-b border-slate-100 pb-3.5">
            <FolderTree className="w-5 h-5 text-indigo-600 shrink-0" />
            <div>
              <h2 className="text-base font-bold text-slate-900">۰۳. ساختار فایل‌های پروژه و نحوه تعامل ماژول‌ها</h2>
              <p className="text-xs text-slate-500">مسیر دقیق فایل‌ها، مسئولیت هر بخش و ارتباط متقابل بین آن‌ها</p>
            </div>
          </div>

          {filteredFileGroups.length === 0 ? (
            <p className="text-xs text-slate-500 py-4">فایلی مطابق عبارت جستجو یافت نشد.</p>
          ) : (
            <div className="space-y-3">
              {filteredFileGroups.map((group) => {
                const isOpen = query.length > 0 || openGroups[group.id] !== false;
                return (
                  <div key={group.id} className="border border-slate-200 rounded-xl overflow-hidden">
                    <button
                      type="button"
                      onClick={() =>
                        setOpenGroups((prev) => ({ ...prev, [group.id]: !isOpen }))
                      }
                      className="w-full p-3.5 bg-slate-50/90 hover:bg-slate-100/80 flex items-center justify-between gap-3 text-right transition-colors cursor-pointer"
                    >
                      <div className="min-w-0">
                        <div className="text-xs sm:text-sm font-bold text-slate-900">{group.title}</div>
                        <div className="text-[11px] text-slate-500 mt-0.5">{group.summary}</div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0 text-[11px] text-slate-500 tabular-nums">
                        <span>{group.files.length} فایل</span>
                        {isOpen ? (
                          <ChevronDown className="w-4 h-4 text-slate-600" />
                        ) : (
                          <ChevronLeft className="w-4 h-4 text-slate-500" />
                        )}
                      </div>
                    </button>

                    {isOpen && (
                      <div className="divide-y divide-slate-100 bg-white">
                        {group.files.map((file) => (
                          <div key={file.path} className="p-4 space-y-1.5">
                            <div className="flex flex-wrap items-baseline justify-between gap-2">
                              <div className="flex items-center gap-2 min-w-0">
                                <FileCode2 className="w-4 h-4 text-indigo-600 shrink-0" />
                                <span dir="ltr" className="text-xs font-mono font-bold text-slate-900">
                                  {file.path}
                                </span>
                              </div>
                              <span className="text-xs font-semibold text-indigo-700">{file.role}</span>
                            </div>
                            <p className="text-xs text-slate-600 leading-relaxed">{file.details}</p>
                            {file.interactsWith.length > 0 && (
                              <div className="text-[11px] text-slate-500 pt-0.5 flex flex-wrap items-center gap-1.5">
                                <span className="font-semibold text-slate-600">تعامل با:</span>
                                <span dir="ltr" className="font-mono text-slate-700">
                                  {file.interactsWith.join('  ·  ')}
                                </span>
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Section 4: Database & Security */}
      {showDatabase && (
        <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-6">
          <div className="space-y-4">
            <div className="flex items-center gap-2.5 border-b border-slate-100 pb-3.5">
              <Database className="w-5 h-5 text-indigo-600 shrink-0" />
              <div>
                <h2 className="text-base font-bold text-slate-900">۰۴. ساختار پایگاه‌داده (SQLite)</h2>
                <p className="text-xs text-slate-500">جداول اصلی و نحوه دسته‌بندی اطلاعات در council.db</p>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              {filteredDatabase.map((grp) => (
                <div key={grp.group} className="p-4 rounded-xl bg-slate-50/70 border border-slate-200 space-y-3">
                  <h3 className="text-xs font-bold text-slate-900 border-b border-slate-200 pb-2">
                    {grp.group}
                  </h3>
                  <div className="space-y-2.5">
                    {grp.tables.map((t) => (
                      <div key={t.name} className="space-y-0.5">
                        <div dir="ltr" className="text-[11px] font-mono font-bold text-indigo-700 text-right">
                          {t.name}
                        </div>
                        <p className="text-[11px] text-slate-600 leading-relaxed">{t.purpose}</p>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-3 pt-4 border-t border-slate-100">
            <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
              <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>مدل امنیتی، ایزولاسیون نشست و کنترل دسترسی</span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
              {docs.securityModel.map((sec) => (
                <div key={sec.title} className="p-4 rounded-xl border border-slate-200 bg-white space-y-2">
                  <h3 className="text-xs font-bold text-slate-900">{sec.title}</h3>
                  <p className="text-xs text-slate-600 leading-relaxed">{sec.mechanism}</p>
                  <div dir="ltr" className="text-[10px] font-mono text-slate-500 text-right pt-1">
                    {sec.files.join(' · ')}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* Section 5: Operations, Build & Deployment */}
      {showOperations && (
        <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-4">
          <div className="flex items-center gap-2.5 border-b border-slate-100 pb-3.5">
            <Server className="w-5 h-5 text-indigo-600 shrink-0" />
            <div>
              <h2 className="text-base font-bold text-slate-900">۰۵. اجرا، بیلد تولید و استقرار سرور</h2>
              <p className="text-xs text-slate-500">دستورات کلیدی، حفظ دیتابیس هنگام بروزرسانی و استقرار پشت IIS / PM2</p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {docs.operations.map((op) => (
              <div key={op.title} className="p-4 rounded-xl bg-slate-50/70 border border-slate-200 space-y-2">
                <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
                  <Terminal className="w-4 h-4 text-slate-600 shrink-0" />
                  <span>{op.title}</span>
                </div>
                <div dir="ltr" className="p-2 rounded-lg bg-slate-900 text-slate-100 font-mono text-[11px] overflow-x-auto">
                  {op.commandOrConfig}
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">{op.description}</p>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
};
