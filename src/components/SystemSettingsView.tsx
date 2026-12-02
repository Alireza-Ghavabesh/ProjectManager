import React, { useState, useEffect, useRef } from 'react';
import { User, UserGroup, SystemSetting, SmsRule, SmsLog, SmsEventType, SmsTargetType, Position } from '../types';
import { api, fileToBase64 } from '../services/api';
import { hasPerm, hasAnyPerm } from '../utils/permissions';
import { 
  Settings, 
  ShieldCheck, 
  Clock, 
  Lock, 
  CheckCircle2, 
  AlertCircle, 
  Save, 
  RefreshCw,
  Calendar,
  Sparkles,
  UploadCloud,
  HardDrive,
  MessageSquare,
  Send,
  Bell,
  Plus,
  Trash2,
  Edit3,
  Smartphone,
  Check,
  X,
  FileText,
  Image as ImageIcon,
  ExternalLink,
  Layers,
  Users,
  Eye,
  Radio,
  KeyRound,
  UserPlus
} from 'lucide-react';

interface SystemSettingsViewProps {
  currentUser: User;
}

export const SystemSettingsView: React.FC<SystemSettingsViewProps> = ({ currentUser }) => {
  const canViewSettings = hasAnyPerm(currentUser, ['settings.view', 'settings.edit']);
  const canEditSettings = hasPerm(currentUser, 'settings.edit');
  const canViewSms = hasAnyPerm(currentUser, ['sms.rules.view', 'sms.rules.create', 'sms.rules.edit', 'sms.rules.delete']);
  const canCreateSms = hasPerm(currentUser, 'sms.rules.create');
  const canEditSms = hasPerm(currentUser, 'sms.rules.edit');
  const canDeleteSms = hasPerm(currentUser, 'sms.rules.delete');
  const canSaveSmsGateway = canEditSettings || canEditSms;
  const canSendTestSms = canCreateSms || canEditSms;

  const [activeTab, setActiveTab] = useState<'DEADLINE' | 'AUTH' | 'SMS' | 'BRANDING'>(() =>
    !canViewSettings && canViewSms ? 'SMS' : 'DEADLINE'
  );
  
  // Settings state
  const [settings, setSettings] = useState<Record<string, string>>({
    enforce_deadline: 'true',
    default_deadline_days: '14',
    allow_creator_extension: 'true',
    max_file_size_mb: '1024',
    auth_login_mode: 'BOTH',
    default_user_group_ids: '[]',
    sms_enabled: 'false',
    sms_provider: 'kavenegar',
    sms_api_key: '',
    sms_sender_number: '',
    sms_api_url: '',
    login_title: 'شورای تولید و ارزیابی',
    login_subtitle: 'سامانه یکپارچه داوری، تایید و گردش‌کار تولیدات رسانه‌ای و محتوایی',
    login_logo_url: '',
  });

  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedSuccess, setSavedSuccess] = useState(false);
  const [error, setError] = useState('');

  // SMS Rules, Logs, Positions & User Groups state
  const [smsRules, setSmsRules] = useState<SmsRule[]>([]);
  const [smsLogs, setSmsLogs] = useState<SmsLog[]>([]);
  const [positions, setPositions] = useState<Position[]>([]);
  const [userGroups, setUserGroups] = useState<UserGroup[]>([]);
  const [showRuleModal, setShowRuleModal] = useState(false);
  const [editingRule, setEditingRule] = useState<SmsRule | null>(null);

  // Test SMS State
  const [testPhone, setTestPhone] = useState('');
  const [testMessage, setTestMessage] = useState('پیامک آزمایشی از سامانه شورای تولید و ارزیابی.');
  const [testSending, setTestSending] = useState(false);
  const [testResult, setTestResult] = useState<{
    success: boolean;
    message: string;
    simulated?: boolean;
    timedOut?: boolean;
    messageId?: string | null;
    cost?: number | null;
  } | null>(null);

  // Logo upload state
  const [logoUploading, setLogoUploading] = useState(false);
  const [logoPreview, setLogoPreview] = useState<string | null>(null);
  const logoInputRef = useRef<HTMLInputElement>(null);

  // Rule Form State
  const [ruleTitle, setRuleTitle] = useState('');
  const [ruleEvent, setRuleEvent] = useState<SmsEventType>('PROJECT_CREATED');
  const [ruleTarget, setRuleTarget] = useState<SmsTargetType>('ALL_COUNCIL');
  const [ruleActorPositions, setRuleActorPositions] = useState<string[]>([]);
  const [ruleCustomNumbers, setRuleCustomNumbers] = useState('');
  const [ruleSelectedPositions, setRuleSelectedPositions] = useState<string[]>([]);
  const [ruleTemplate, setRuleTemplate] = useState('');
  const [ruleDescription, setRuleDescription] = useState('');
  const [ruleEnabled, setRuleEnabled] = useState(true);

  useEffect(() => {
    if ((activeTab === 'DEADLINE' || activeTab === 'AUTH' || activeTab === 'BRANDING') && !canViewSettings && canViewSms) {
      setActiveTab('SMS');
    } else if (activeTab === 'SMS' && !canViewSms && canViewSettings) {
      setActiveTab('DEADLINE');
    }
  }, [activeTab, canViewSettings, canViewSms]);

  const loadData = async () => {
    setLoading(true);
    setError('');
    try {
      const [settingsRes, rulesRes, logsRes, posRes, groupsRes] = await Promise.all([
        api.getSettings(),
        api.getSmsRules().catch(() => []),
        api.getSmsLogs().catch(() => []),
        api.getPositions().catch(() => []),
        api.getGroups().catch(() => []),
      ]);

      if (settingsRes?.settings) {
        setSettings((prev) => ({
          ...prev,
          ...settingsRes.settings,
        }));
        if (settingsRes.settings.login_logo_url) {
          setLogoPreview(settingsRes.settings.login_logo_url);
        }
      }
      setSmsRules(rulesRes || []);
      setSmsLogs(logsRes || []);
      setPositions(posRes || []);
      setUserGroups(groupsRes || []);
    } catch (e: any) {
      setError(e.message || 'خطا در بارگذاری اطلاعات');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const handleToggle = (key: string) => {
    const canModify = key === 'sms_enabled' ? canSaveSmsGateway : canEditSettings;
    if (!canModify) return;
    setSettings((prev) => ({
      ...prev,
      [key]: prev[key] === 'true' ? 'false' : 'true',
    }));
    setSavedSuccess(false);
  };

  const handleTextChange = (key: string, value: string) => {
    const isSmsKey = key.startsWith('sms_');
    const canModify = isSmsKey ? canSaveSmsGateway : canEditSettings;
    if (!canModify) return;
    setSettings((prev) => ({
      ...prev,
      [key]: value,
    }));
    setSavedSuccess(false);
  };

  const handleSave = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const canModify = activeTab === 'SMS' ? canSaveSmsGateway : canEditSettings;
    if (!canModify) return;
    setSaving(true);
    setError('');
    setSavedSuccess(false);
    try {
      const res = await api.updateSettings(settings);
      setSettings((prev) => ({ ...prev, ...res.settings }));
      setSavedSuccess(true);
      setTimeout(() => setSavedSuccess(false), 4000);

      // Dispatch live branding event to update Sidebar and LoginModal in real-time
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('council_branding_updated', {
          detail: {
            login_title: settings.login_title,
            login_subtitle: settings.login_subtitle,
            login_logo_url: settings.login_logo_url,
            auth_login_mode: res?.settings?.auth_login_mode || settings.auth_login_mode,
          }
        }));
      }
    } catch (err: any) {
      setError(err.message || 'خطا در ذخیره تنظیمات');
    } finally {
      setSaving(false);
    }
  };

  // Logo upload handler
  const handleLogoSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      alert('لطفاً یک فایل تصویری معتبر انتخاب کنید.');
      return;
    }

    if (file.size > 5 * 1024 * 1024) {
      alert('حجم لوگو نباید بیش از ۵ مگابایت باشد.');
      return;
    }

    setLogoUploading(true);
    try {
      const base64Data = await fileToBase64(file);
      setLogoPreview(base64Data);
      const res = await api.uploadLoginLogo(base64Data, file.name);
      setSettings((prev) => ({
        ...prev,
        login_logo_url: res.logoUrl,
      }));
      setSavedSuccess(true);
      setTimeout(() => setSavedSuccess(false), 4000);

      // Immediately notify all components of the new logo
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('council_branding_updated', {
          detail: {
            login_title: settings.login_title,
            login_subtitle: settings.login_subtitle,
            login_logo_url: res.logoUrl,
          }
        }));
      }
    } catch (err: any) {
      alert(err.message || 'خطا در بارگذاری لوگو');
    } finally {
      setLogoUploading(false);
      if (logoInputRef.current) logoInputRef.current.value = '';
    }
  };

  const handleRemoveLogo = async () => {
    if (!confirm('آیا مایل به حذف آیکون سفارشی و بازگشت به آیکون پیش‌فرض هستید؟')) return;
    setLogoPreview(null);
    const updated = { ...settings, login_logo_url: '' };
    setSettings(updated);
    try {
      await api.updateSettings(updated);
      setSavedSuccess(true);
      setTimeout(() => setSavedSuccess(false), 4000);

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('council_branding_updated', {
          detail: {
            login_title: settings.login_title,
            login_subtitle: settings.login_subtitle,
            login_logo_url: null,
          }
        }));
      }
    } catch (e: any) {
      setError(e.message || 'خطا در حذف لوگو');
    }
  };

  // Test SMS handler
  const handleSendTestSms = async () => {
    if (!testPhone.trim()) {
      alert('لطفاً شماره موبایل گیرنده پیامک تستی را وارد کنید.');
      return;
    }
    setTestSending(true);
    setTestResult(null);
    try {
      const res = await api.sendTestSms(testPhone.trim(), testMessage.trim());
      setTestResult({
        success: Boolean(res.success),
        message: res.message,
        simulated: res.simulated,
        timedOut: Boolean(res.timedOut),
        messageId: res.messageId,
        cost: res.cost,
      });
      // Refresh logs
      const updatedLogs = await api.getSmsLogs();
      setSmsLogs(updatedLogs);
    } catch (err: any) {
      setTestResult({
        success: false,
        message: err.message || 'خطا در ارسال پیامک آزمایشی',
      });
    } finally {
      setTestSending(false);
    }
  };

  // Rule actions
  const openNewRuleModal = () => {
    setEditingRule(null);
    setRuleTitle('اطلاع‌رسانی ثبت پروژه جدید به اعضای شورا');
    setRuleEvent('PROJECT_CREATED');
    setRuleActorPositions([]);
    setRuleTarget('ALL_COUNCIL');
    setRuleCustomNumbers('');
    setRuleSelectedPositions([]);
    setRuleTemplate('طرح جدید «{project_title}» (کد: {project_code}) توسط {actor_name} ({actor_position}) ثبت شد و در کارتابل شما قرار گرفت.');
    setRuleDescription('ارسال پیامک اطلاع‌رسانی ثبت پروژه جدید به اعضای شورا');
    setRuleEnabled(true);
    setShowRuleModal(true);
  };

  const openEditRuleModal = (rule: SmsRule) => {
    setEditingRule(rule);
    setRuleTitle(rule.title || rule.description || 'شرط ارسال پیامک');
    setRuleEvent(rule.eventType || rule.event || 'PROJECT_CREATED');
    setRuleActorPositions(rule.actorPositionIds || []);
    setRuleTarget(rule.targetType || rule.target || 'ALL_COUNCIL');
    setRuleCustomNumbers(rule.targetCustomNumbers?.join(', ') || rule.customPhones || '');
    setRuleSelectedPositions(rule.targetPositionIds || []);
    setRuleTemplate(rule.messageTemplate || rule.template || '');
    setRuleDescription(rule.description || '');
    setRuleEnabled(Boolean(rule.enabled));
    setShowRuleModal(true);
  };

  const handleSaveRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ruleTemplate.trim()) {
      alert('متن قالب پیامک الزامی است.');
      return;
    }

    const finalTitle = (ruleTitle.trim() || ruleDescription.trim() || 'شرط ارسال پیامک');

    const customNums = ruleCustomNumbers
      .split(/[,،\n]/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 10);

    const ruleData: any = {
      title: finalTitle,
      description: ruleDescription.trim() || finalTitle,
      eventType: ruleEvent,
      event: ruleEvent,
      actorPositionIds: ruleActorPositions,
      targetType: ruleTarget,
      target: ruleTarget,
      targetPositionIds: ruleSelectedPositions,
      targetCustomNumbers: customNums,
      customPhones: customNums.join(', '),
      messageTemplate: ruleTemplate.trim(),
      template: ruleTemplate.trim(),
      enabled: ruleEnabled,
    };

    try {
      if (editingRule) {
        await api.updateSmsRule(editingRule.id, ruleData);
      } else {
        await api.createSmsRule(ruleData);
      }
      setShowRuleModal(false);
      const updated = await api.getSmsRules();
      setSmsRules(updated);
    } catch (err: any) {
      alert(err.message || 'خطا در ذخیره شرط پیامک');
    }
  };

  const handleDeleteRule = async (ruleId: string) => {
    if (!confirm('آیا از حذف این شرط پیامک اطمینان دارید؟')) return;
    try {
      await api.deleteSmsRule(ruleId);
      setSmsRules((prev) => prev.filter((r) => r.id !== ruleId));
    } catch (err: any) {
      alert(err.message || 'خطا در حذف شرط');
    }
  };

  const handleToggleRule = async (ruleId: string) => {
    try {
      const res = await api.toggleSmsRule(ruleId);
      setSmsRules((prev) =>
        prev.map((r) => (r.id === ruleId ? { ...r, enabled: res.enabled } : r))
      );
    } catch (err: any) {
      alert(err.message || 'خطا در تغییر وضعیت');
    }
  };

  const insertVariableTag = (tag: string) => {
    setRuleTemplate((prev) => `${prev} {${tag}}`);
  };

  const getEventBadge = (event: SmsEventType) => {
    switch (event) {
      case 'PROJECT_CREATED':
        return <span className="px-2 py-0.5 rounded-lg bg-blue-50 text-blue-700 border border-blue-200 text-[11px] font-bold">تعریف پروژه جدید</span>;
      case 'PROJECT_APPROVED':
        return <span className="px-2 py-0.5 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 text-[11px] font-bold">تایید نهایی پروژه</span>;
      case 'PROJECT_REJECTED':
        return <span className="px-2 py-0.5 rounded-lg bg-rose-50 text-rose-700 border border-rose-200 text-[11px] font-bold">رد نهایی پروژه</span>;
      case 'PROJECT_NEEDS_REVISION':
        return <span className="px-2 py-0.5 rounded-lg bg-amber-50 text-amber-700 border border-amber-200 text-[11px] font-bold">نیازمند اصلاح یا بازنگری</span>;
      case 'NEW_VOTE_CAST':
        return <span className="px-2 py-0.5 rounded-lg bg-purple-50 text-purple-700 border border-purple-200 text-[11px] font-bold">ثبت رای توسط عضو شورا</span>;
      case 'PASSWORD_RESET':
        return <span className="px-2 py-0.5 rounded-lg bg-indigo-50 text-indigo-700 border border-indigo-200 text-[11px] font-bold">صدور رمز عبور جدید</span>;
      default:
        if (String(event) === 'OTP_LOGIN') {
          return <span className="px-2 py-0.5 rounded-lg bg-cyan-50 text-cyan-700 border border-cyan-200 text-[11px] font-bold">کد تایید ورود با موبایل</span>;
        }
        return <span className="px-2 py-0.5 rounded-lg bg-slate-100 text-slate-700 text-[11px]">{event}</span>;
    }
  };

  const getTargetBadge = (target: SmsTargetType) => {
    switch (target) {
      case 'REQUESTER':
      case 'PASSWORD_REQUESTER':
        return 'شخص درخواست‌دهنده (کاربر متقاضی)';
      case 'ALL_COUNCIL':
        return 'تمامی اعضای شورا';
      case 'ALL_ADMINS':
        return 'مدیران ارشد سامانه';
      case 'PROJECT_CREATOR':
        return 'طراح و ثبت‌کننده پروژه';
      case 'SPECIFIC_POSITIONS':
        return 'سمت‌های خاص انتخابی';
      case 'CUSTOM_NUMBERS':
        return 'شماره‌های مستقیم دلخواه';
      default:
        return target;
    }
  };

  if (!canViewSettings && !canViewSms) {
    return (
      <div className="p-8 text-center bg-white rounded-3xl border border-slate-200/90 shadow-xs max-w-xl mx-auto my-12">
        <div className="w-14 h-14 rounded-2xl bg-rose-50 text-rose-600 flex items-center justify-center mx-auto mb-4 border border-rose-200">
          <Lock className="w-7 h-7" />
        </div>
        <h3 className="text-lg font-bold text-slate-900 mb-2">دسترسی محدود شده است</h3>
        <p className="text-xs text-slate-500 leading-relaxed">
          شما مجوز مشاهده تنظیمات سامانه یا شرط‌های پیامک را ندارید.
        </p>
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      
      {/* Top Banner */}
      <div className="p-6 rounded-3xl bg-white border border-slate-200/90 shadow-xs flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="w-12 h-12 rounded-2xl bg-indigo-50 border border-indigo-200/70 text-indigo-700 flex items-center justify-center shrink-0 shadow-2xs">
            <Settings className="w-6 h-6" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-black text-slate-900">
                مرکز تنظیمات پیشرفته سامانه
              </h2>
              <span className="text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200">
                {canEditSettings || canSaveSmsGateway ? 'سطح دسترسی ویرایش' : 'حالت فقط نمایش'}
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
              پیکربندی مهلت‌های ارزیابی، سامانه پیامک و شرط‌های ارسال خودکار، و شخصی‌سازی عنوان و لوگوی صفحه ورود.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={loadData}
          disabled={loading}
          className="p-2 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-600 transition cursor-pointer"
          title="بازخوانی داده‌ها"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {/* Tabs Bar */}
      <div className="flex items-center gap-2 border-b border-slate-200/90 pb-2 flex-wrap">
        {canViewSettings && (
          <button
            type="button"
            onClick={() => setActiveTab('DEADLINE')}
            className={`flex items-center gap-2 px-4 py-2.5 rounded-2xl text-xs font-bold transition cursor-pointer ${
              activeTab === 'DEADLINE'
                ? 'bg-indigo-600 text-white shadow-md shadow-indigo-500/20'
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            <Clock className="w-4 h-4" />
            <span>مهلت و ضوابط ارزیابی و حجم فایل</span>
          </button>
        )}

        {canViewSettings && (
          <button
            type="button"
            onClick={() => setActiveTab('AUTH')}
            className={`flex items-center gap-2 px-4 py-2.5 rounded-2xl text-xs font-bold transition cursor-pointer ${
              activeTab === 'AUTH'
                ? 'bg-indigo-600 text-white shadow-md shadow-indigo-500/20'
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            <KeyRound className="w-4 h-4" />
            <span>ورود، موبایل و عضویت کاربران</span>
          </button>
        )}

        {canViewSms && (
          <button
            type="button"
            onClick={() => setActiveTab('SMS')}
            className={`flex items-center gap-2 px-4 py-2.5 rounded-2xl text-xs font-bold transition cursor-pointer ${
              activeTab === 'SMS'
                ? 'bg-indigo-600 text-white shadow-md shadow-indigo-500/20'
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            <Smartphone className="w-4 h-4" />
            <span>تنظیمات و شرط‌های پیامک (SMS API)</span>
            {smsRules.length > 0 && (
              <span className={`px-1.5 py-0.2 rounded-md text-[10px] ${activeTab === 'SMS' ? 'bg-white/20 text-white' : 'bg-slate-200 text-slate-700'}`}>
                {smsRules.length}
              </span>
            )}
          </button>
        )}

        {canViewSettings && (
          <button
            type="button"
            onClick={() => setActiveTab('BRANDING')}
            className={`flex items-center gap-2 px-4 py-2.5 rounded-2xl text-xs font-bold transition cursor-pointer ${
              activeTab === 'BRANDING'
                ? 'bg-indigo-600 text-white shadow-md shadow-indigo-500/20'
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            <ImageIcon className="w-4 h-4" />
            <span>عنوان و آیکون صفحه ورود (Branding)</span>
          </button>
        )}
      </div>

      {/* Alerts */}
      {error && (
        <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-center gap-2.5">
          <AlertCircle className="w-5 h-5 text-rose-600 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {savedSuccess && (
        <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-300 text-emerald-900 text-xs flex items-center gap-2.5 animate-in fade-in">
          <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
          <span className="font-bold">تنظیمات با موفقیت ذخیره و در سطح کل سامانه اعمال گردید.</span>
        </div>
      )}

      {/* ================= TAB 1: DEADLINE & FILE SIZE ================= */}
      {activeTab === 'DEADLINE' && (
        <form onSubmit={handleSave} className="space-y-5">
          {/* Section 1: Evaluation Deadline Rules */}
          <div className="p-6 rounded-3xl bg-white border border-slate-200/90 shadow-xs space-y-6">
            <div className="flex items-center gap-2.5 pb-4 border-b border-slate-100">
              <Clock className="w-5 h-5 text-indigo-600" />
              <h3 className="text-sm font-bold text-slate-900">
                ضوابط مهلت ارزیابی و قفل رای‌گیری کارتابل
              </h3>
            </div>

            {/* Toggle 1: Enforce Deadline */}
            <div className="flex items-start justify-between gap-4 p-4 rounded-2xl bg-slate-50/80 border border-slate-200/80 hover:border-slate-300 transition">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="text-xs sm:text-sm font-bold text-slate-900">
                    قفل خودکار ثبت رای پس از اتمام مهلت ارزیابی
                  </span>
                  {settings.enforce_deadline === 'true' ? (
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200">
                      فعال (پیش‌فرض)
                    </span>
                  ) : (
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-200 text-slate-700">
                      غیرفعال
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-500 leading-relaxed">
                  هنگامی که این گزینه فعال باشد، به محض پایان یافتن تاریخ مهلت بررسی پروژه، دکمه‌های ثبت رای در کارتابل قفل می‌شوند و کسی نمی‌تواند رای دهد.
                </p>
              </div>

              <button
                type="button"
                onClick={() => handleToggle('enforce_deadline')}
                className={`w-12 h-6 rounded-full transition-colors relative cursor-pointer shrink-0 mt-1 ${
                  settings.enforce_deadline === 'true' ? 'bg-indigo-600' : 'bg-slate-300'
                }`}
              >
                <div
                  className={`w-5 h-5 rounded-full bg-white transition-transform transform shadow-sm ${
                    settings.enforce_deadline === 'true' ? '-translate-x-6' : '-translate-x-1'
                  }`}
                />
              </button>
            </div>

            {/* Toggle 2: Allow Creator Extension */}
            <div className="flex items-start justify-between gap-4 p-4 rounded-2xl bg-slate-50/80 border border-slate-200/80 hover:border-slate-300 transition">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="text-xs sm:text-sm font-bold text-slate-900">
                    بازگشایی مجدد امکان رای‌گیری با تمدید مهلت توسط ثبت‌کننده
                  </span>
                  {settings.allow_creator_extension === 'true' ? (
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200">
                      فعال (پیش‌فرض)
                    </span>
                  ) : (
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-200 text-slate-700">
                      غیرفعال
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-500 leading-relaxed">
                  اگر ثبت‌کننده طرح یا مدیر پروژه را ویرایش کرده و تاریخ مهلت ارزیابی را به تاریخی بعد از امروز تمدید کند، قفل رای‌گیری به شکل خودکار باز شده و اعضا دوباره می‌توانند رای دهند.
                </p>
              </div>

              <button
                type="button"
                onClick={() => handleToggle('allow_creator_extension')}
                className={`w-12 h-6 rounded-full transition-colors relative cursor-pointer shrink-0 mt-1 ${
                  settings.allow_creator_extension === 'true' ? 'bg-indigo-600' : 'bg-slate-300'
                }`}
              >
                <div
                  className={`w-5 h-5 rounded-full bg-white transition-transform transform shadow-sm ${
                    settings.allow_creator_extension === 'true' ? '-translate-x-6' : '-translate-x-1'
                  }`}
                />
              </button>
            </div>

            {/* Setting 3: Default Deadline Duration in Days */}
            <div className="p-4 rounded-2xl bg-slate-50/80 border border-slate-200/80">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-1 max-w-lg">
                  <label className="text-xs sm:text-sm font-bold text-slate-900 block">
                    مدت زمان پیش‌فرض مهلت ارزیابی (تعداد روز)
                  </label>
                  <p className="text-xs text-slate-500 leading-relaxed">
                    هنگام ثبت پروژه جدید، مهلت ارزیابی به صورت خودکار به اندازه این تعداد روز پس از تاریخ امروز در تقویم شمسی پیشنهاد داده می‌شود.
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min="1"
                    max="120"
                    value={settings.default_deadline_days || '14'}
                    onChange={(e) => handleTextChange('default_deadline_days', e.target.value)}
                    className="w-24 rounded-xl bg-white border border-slate-300 px-3 py-2 text-center text-sm font-bold text-slate-900 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 transition shadow-2xs"
                  />
                  <span className="text-xs font-bold text-slate-600">روز</span>
                </div>
              </div>
            </div>
          </div>

          {/* Section 2: File Upload Limits */}
          <div className="p-6 rounded-3xl bg-white border border-slate-200/90 shadow-xs space-y-5">
            <div className="flex items-center justify-between pb-4 border-b border-slate-100 flex-wrap gap-2">
              <div className="flex items-center gap-2.5">
                <UploadCloud className="w-5 h-5 text-indigo-600" />
                <h3 className="text-sm font-bold text-slate-900">
                  سقف مجاز حجم فایل‌های پیوست و اسناد طرح‌ها
                </h3>
              </div>
              <span className="text-xs font-bold text-indigo-700 bg-indigo-50 border border-indigo-200 px-3 py-1 rounded-xl">
                سقف فعلی: {(() => {
                  const mb = parseInt(settings.max_file_size_mb || '1024', 10);
                  if (mb >= 1024) {
                    const gb = (mb / 1024).toFixed(mb % 1024 === 0 ? 0 : 1);
                    return `${gb} گیگابایت (${mb.toLocaleString('fa-IR')} MB)`;
                  }
                  return `${mb.toLocaleString('fa-IR')} مگابایت`;
                })()}
              </span>
            </div>

            <div className="p-4 rounded-2xl bg-slate-50/80 border border-slate-200/80 space-y-4">
              <div className="space-y-1">
                <span className="text-xs sm:text-sm font-bold text-slate-900 block">
                  حداکثر اندازه مجاز برای هر فایل (از ۳۰ مگابایت تا ۱۰ گیگابایت)
                </span>
                <p className="text-xs text-slate-500 leading-relaxed">
                  می‌توانید برای پروژه‌ها و مستندات سنگین (ویدیو، فوتیج راش، خروجی‌های مستر تدوین، آرشیو زیپ و PDFهای حجیم) سقف دلخواه را تا ۱۰ گیگابایت (۱۰٬۲۴۰ مگابایت) افزایش دهید.
                </p>
              </div>

              {/* Quick Presets */}
              <div>
                <div className="text-[11px] font-bold text-slate-600 mb-2">
                  انتخاب سریع مقادیر پیشنهادی:
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {[
                    { label: '۵۰ مگابایت', val: '50' },
                    { label: '۱۰۰ مگابایت', val: '100' },
                    { label: '۵۰۰ مگابایت', val: '500' },
                    { label: '۱ گیگابایت', val: '1024' },
                    { label: '۲ گیگابایت', val: '2048' },
                    { label: '۵ گیگابایت', val: '5120' },
                    { label: '۱۰ گیگابایت (حداکثر)', val: '10240' },
                  ].map((preset) => {
                    const isSelected = settings.max_file_size_mb === preset.val;
                    return (
                      <button
                        key={preset.val}
                        type="button"
                        onClick={() => handleTextChange('max_file_size_mb', preset.val)}
                        className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
                          isSelected
                            ? 'bg-indigo-600 text-white shadow-xs'
                            : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100 hover:border-slate-300'
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Custom Input */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-200/60">
                <div className="text-xs text-slate-600">
                  یا وارد کردن عدد دلخواه به مگابایت (MB):
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min="10"
                    max="10240"
                    value={settings.max_file_size_mb || '1024'}
                    onChange={(e) => handleTextChange('max_file_size_mb', e.target.value)}
                    className="w-28 rounded-xl bg-white border border-slate-300 px-3 py-2 text-center text-sm font-bold text-slate-900 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 transition shadow-2xs"
                  />
                  <span className="text-xs font-bold text-slate-600">مگابایت</span>
                </div>
              </div>
            </div>
          </div>

          {canEditSettings && (
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="submit"
                disabled={saving}
                className="px-6 py-2.5 rounded-2xl bg-indigo-600 hover:bg-indigo-700 active:scale-98 text-white font-bold text-xs sm:text-sm shadow-md shadow-indigo-500/20 transition cursor-pointer flex items-center gap-2 disabled:opacity-50"
              >
                <Save className="w-4 h-4" />
                <span>{saving ? 'در حال ذخیره...' : 'ذخیره ضوابط و تنظیمات'}</span>
              </button>
            </div>
          )}
        </form>
      )}

      {/* ================= TAB: AUTH LOGIN MODE & DEFAULT USER GROUPS ================= */}
      {activeTab === 'AUTH' && (() => {
        let selectedGroupIds: string[] = [];
        try {
          const parsed = JSON.parse(settings.default_user_group_ids || '[]');
          if (Array.isArray(parsed)) selectedGroupIds = parsed.map((id) => String(id));
        } catch {
          selectedGroupIds = [];
        }

        const toggleDefaultGroup = (groupId: string) => {
          if (!canEditSettings) return;
          const exists = selectedGroupIds.includes(groupId);
          const next = exists
            ? selectedGroupIds.filter((id) => id !== groupId)
            : [...selectedGroupIds, groupId];
          handleTextChange('default_user_group_ids', JSON.stringify(next));
        };

        const normalizedAdminPhone = String(currentUser.phone || '')
          .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
          .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
          .replace(/[\s\-().]/g, '');
        const adminHasValidMobile = /^(?:\+?98|0098|0)?9\d{9}$/.test(normalizedAdminPhone);
        const smsLiveConfigured = settings.sms_enabled === 'true' && Boolean(settings.sms_api_key?.trim());

        const loginModes: Array<{
          id: 'BOTH' | 'USERNAME_ONLY' | 'MOBILE_ONLY';
          title: string;
          desc: string;
          badge: string;
        }> = [
          {
            id: 'BOTH',
            title: 'ورود با نام کاربری و شماره موبایل',
            desc: 'کاربران می‌توانند هم با نام کاربری و رمز عبور وارد شوند و هم با شماره موبایل و کد یک‌بارمصرف پیامکی (ورود یا ثبت‌نام خودکار).',
            badge: 'پیشنهادی',
          },
          {
            id: 'USERNAME_ONLY',
            title: 'فقط با نام کاربری و رمز عبور',
            desc: 'ورود و ثبت‌نام با شماره موبایل غیرفعال می‌شود و تنها کاربرانی که نام کاربری و رمز عبور دارند وارد سامانه می‌شوند.',
            badge: 'حالت کلاسیک',
          },
          {
            id: 'MOBILE_ONLY',
            title: 'فقط ورود / ثبت‌نام با شماره موبایل',
            desc: 'فرم نام کاربری و رمز عبور مخفی شده و تمام کاربران فقط از طریق شماره موبایل و کد تایید پیامکی وارد یا عضو سامانه می‌شوند.',
            badge: 'موبایل‌محور',
          },
        ];

        return (
          <form onSubmit={handleSave} className="space-y-6">
            {/* Section 1: Login Mode */}
            <div className="p-6 rounded-3xl bg-white border border-slate-200/90 shadow-xs space-y-5">
              <div className="flex items-center justify-between gap-3 pb-4 border-b border-slate-100 flex-wrap">
                <div className="flex items-center gap-2.5">
                  <KeyRound className="w-5 h-5 text-indigo-600" />
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">
                      نحوه ورود و ثبت‌نام کاربران در صفحه لاگین
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      مشخص کنید صفحه ورود به کدام روش‌ها فعال باشد. هنگام ورود با موبایل، در صورت نبودن کاربر، حساب جدید به‌صورت خودکار ایجاد می‌شود.
                    </p>
                  </div>
                </div>

                <span
                  className={`text-[11px] font-bold px-3 py-1 rounded-xl border ${
                    smsLiveConfigured
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                      : 'bg-amber-50 text-amber-800 border-amber-200'
                  }`}
                >
                  {smsLiveConfigured
                    ? 'درگاه پیامک واقعی برای ارسال کد فعال است'
                    : 'حالت تست درگاه پیامک (کد تایید روی صفحه ورود نمایش داده می‌شود)'}
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
                {loginModes.map((item) => {
                  const selected = (settings.auth_login_mode || 'BOTH') === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      disabled={!canEditSettings}
                      onClick={() => handleTextChange('auth_login_mode', item.id)}
                      className={`text-right p-4 rounded-2xl border-2 transition cursor-pointer flex flex-col justify-between gap-3 disabled:opacity-70 ${
                        selected
                          ? 'bg-indigo-50/70 border-indigo-600 shadow-sm'
                          : 'bg-slate-50/70 border-slate-200 hover:border-slate-300 hover:bg-white'
                      }`}
                    >
                      <div className="space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={`w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 ${
                              selected
                                ? 'border-indigo-600 bg-indigo-600 text-white'
                                : 'border-slate-300 bg-white'
                            }`}
                          >
                            {selected && <Check className="w-3 h-3" />}
                          </span>
                          <span
                            className={`text-[10px] font-bold px-2 py-0.5 rounded-lg border ${
                              selected
                                ? 'bg-indigo-100 text-indigo-800 border-indigo-200'
                                : 'bg-white text-slate-600 border-slate-200'
                            }`}
                          >
                            {item.badge}
                          </span>
                        </div>
                        <div className="text-xs sm:text-sm font-black text-slate-900">
                          {item.title}
                        </div>
                        <p className="text-[11px] text-slate-600 leading-relaxed">
                          {item.desc}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>

              {settings.auth_login_mode === 'MOBILE_ONLY' && !adminHasValidMobile && (
                <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-300 text-amber-900 text-xs flex items-start gap-2.5">
                  <AlertCircle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                  <div className="leading-relaxed">
                    <strong>توجه مهم:</strong> در حال حاضر برای حساب کاربری شما شماره موبایل معتبری ثبت نشده است. پیش از فعال‌سازی حالت «فقط شماره موبایل»، حتماً در بخش مدیریت کاربران شماره موبایل خود را ثبت کنید تا در ورود بعدی دچار مشکل نشوید.
                  </div>
                </div>
              )}
            </div>

            {/* Section 2: Default User Groups for New Users */}
            <div className="p-6 rounded-3xl bg-white border border-slate-200/90 shadow-xs space-y-5">
              <div className="flex items-center justify-between gap-3 pb-4 border-b border-slate-100 flex-wrap">
                <div className="flex items-center gap-2.5">
                  <UserPlus className="w-5 h-5 text-indigo-600" />
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">
                      عضویت خودکار کاربران جدید در گروه‌های کاربری
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      هر کاربر جدیدی که در سامانه ایجاد شود (چه توسط مدیر و چه با ثبت‌نام خودکار از طریق شماره موبایل)، به شکل خودکار عضو گروه‌های انتخاب‌شده زیر می‌شود و دسترسی‌های آن‌ها را دریافت می‌کند.
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold px-3 py-1 rounded-xl bg-indigo-50 text-indigo-700 border border-indigo-200">
                    {selectedGroupIds.length === 0
                      ? 'بدون گروه پیش‌فرض'
                      : `${selectedGroupIds.length.toLocaleString('fa-IR')} گروه انتخاب شده`}
                  </span>
                  {canEditSettings && selectedGroupIds.length > 0 && (
                    <button
                      type="button"
                      onClick={() => handleTextChange('default_user_group_ids', '[]')}
                      className="px-2.5 py-1 rounded-xl border border-rose-200 text-rose-600 hover:bg-rose-50 text-[11px] font-bold transition cursor-pointer"
                    >
                      پاک کردن انتخاب
                    </button>
                  )}
                </div>
              </div>

              {userGroups.length > 0 ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {userGroups.map((group) => {
                    const isChecked = selectedGroupIds.includes(group.id);
                    return (
                      <label
                        key={group.id}
                        className={`p-3.5 rounded-2xl border transition flex items-start gap-3 ${
                          canEditSettings ? 'cursor-pointer' : 'cursor-default opacity-80'
                        } ${
                          isChecked
                            ? 'bg-indigo-50/70 border-indigo-500 shadow-2xs'
                            : 'bg-slate-50/70 border-slate-200 hover:border-slate-300 hover:bg-white'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={isChecked}
                          disabled={!canEditSettings}
                          onChange={() => toggleDefaultGroup(group.id)}
                          className="mt-1 rounded text-indigo-600 focus:ring-indigo-500 cursor-pointer"
                        />
                        <div className="flex-1 min-w-0 space-y-1">
                          <div className="flex items-center gap-2">
                            <span
                              className="w-2.5 h-2.5 rounded-full shrink-0"
                              style={{ backgroundColor: group.color || '#4f46e5' }}
                            />
                            <span className="text-xs font-bold text-slate-900 truncate">
                              {group.title}
                            </span>
                          </div>
                          {group.description && (
                            <p className="text-[11px] text-slate-500 line-clamp-2">
                              {group.description}
                            </p>
                          )}
                          <div className="flex items-center gap-2 text-[10px] text-slate-500 pt-0.5">
                            <span>{(group.memberCount ?? 0).toLocaleString('fa-IR')} عضو</span>
                            <span>•</span>
                            <span>{(group.permissionCount ?? group.permissions?.length ?? 0).toLocaleString('fa-IR')} دسترسی</span>
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              ) : (
                <div className="p-6 text-center rounded-2xl bg-slate-50 border border-dashed border-slate-300 text-slate-500 text-xs">
                  هنوز هیچ گروه کاربری تعریف نشده است. می‌توانید ابتدا از بخش «مدیریت گروه‌ها و دسترسی‌ها» گروه بسازید و سپس اینجا انتخاب کنید.
                </div>
              )}
            </div>

            {canEditSettings && (
              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="submit"
                  disabled={saving}
                  className="px-6 py-2.5 rounded-2xl bg-indigo-600 hover:bg-indigo-700 active:scale-98 text-white font-bold text-xs sm:text-sm shadow-md shadow-indigo-500/20 transition cursor-pointer flex items-center gap-2 disabled:opacity-50"
                >
                  <Save className="w-4 h-4" />
                  <span>{saving ? 'در حال ذخیره...' : 'ذخیره تنظیمات ورود و عضویت'}</span>
                </button>
              </div>
            )}
          </form>
        );
      })()}

      {/* ================= TAB 2: SMS API & CONDITIONAL RULES ================= */}
      {activeTab === 'SMS' && (
        <div className="space-y-6">
          
          {/* SMS Provider & Gateway Settings */}
          <form onSubmit={handleSave} className="p-6 rounded-3xl bg-white border border-slate-200/90 shadow-xs space-y-5">
            <div className="flex items-center justify-between pb-4 border-b border-slate-100 flex-wrap gap-2">
              <div className="flex items-center gap-2.5">
                <Smartphone className="w-5 h-5 text-indigo-600" />
                <h3 className="text-sm font-bold text-slate-900">
                  پیکربندی وب‌سرویس پیامک (SMS Gateway)
                </h3>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold text-slate-700">ارسال پیامک فعال است؟</span>
                <button
                  type="button"
                  onClick={() => handleToggle('sms_enabled')}
                  className={`w-12 h-6 rounded-full transition-colors relative cursor-pointer shrink-0 ${
                    settings.sms_enabled === 'true' ? 'bg-indigo-600' : 'bg-slate-300'
                  }`}
                >
                  <div
                    className={`w-5 h-5 rounded-full bg-white transition-transform transform shadow-sm ${
                      settings.sms_enabled === 'true' ? '-translate-x-6' : '-translate-x-1'
                    }`}
                  />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Provider Selector */}
              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1.5">
                  ارائه‌دهنده سرویس پیامک (Provider)
                </label>
                <select
                  value={settings.sms_provider || 'kavenegar'}
                  onChange={(e) => handleTextChange('sms_provider', e.target.value)}
                  className="w-full rounded-xl bg-white border border-slate-300 px-3.5 py-2 text-xs sm:text-sm font-bold text-slate-900 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 transition shadow-2xs"
                >
                  <option value="smsir">سامانه پیامک SMS.ir (نسخه جدید API v2 / Bulk)</option>
                  <option value="kavenegar">کاوه نگار (Kavenegar)</option>
                  <option value="farazsms">فراز اس‌ام‌اس / IPPanel</option>
                  <option value="ghasedak">قاصدک (Ghasedak)</option>
                  <option value="custom">سرویس دلخواه سفارشی (Custom API Webhook)</option>
                </select>
              </div>

              {/* Sender Line Number */}
              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1.5 flex items-center justify-between">
                  <span>شماره خط اختصاصی ارسال‌کننده (Sender Line)</span>
                  {settings.sms_provider === 'smsir' && (
                    <span className="text-[10px] text-indigo-600 font-bold">Line Number در پنل SMS.ir</span>
                  )}
                </label>
                <input
                  type="text"
                  value={settings.sms_sender_number || ''}
                  onChange={(e) => handleTextChange('sms_sender_number', e.target.value)}
                  placeholder={settings.sms_provider === 'smsir' ? 'مثال: 30007777 یا خط اختصاصی' : 'مثال: 10008585 یا 983000...'}
                  className="w-full rounded-xl bg-white border border-slate-300 px-3.5 py-2 text-xs sm:text-sm font-mono text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 transition shadow-2xs"
                  dir="ltr"
                />
              </div>

              {/* API Key */}
              <div className="md:col-span-2">
                <label className="block text-xs font-bold text-slate-800 mb-1.5 flex items-center justify-between">
                  <span>
                    کلید اتصال / توکن دسترسی وب‌سرویس (API Key / Token)
                    {settings.sms_provider === 'smsir' && (
                      <span className="mr-1.5 text-indigo-700 font-bold">(هدر X-API-KEY در SMS.ir)</span>
                    )}
                  </span>
                  <span className="text-[10px] text-slate-500">
                    در صورت خالی بودن کلید، سیستم به صورت شبیه‌سازی (Simulation) پیامک‌ها را ثبت می‌کند.
                  </span>
                </label>
                <input
                  type="password"
                  value={settings.sms_api_key || ''}
                  onChange={(e) => handleTextChange('sms_api_key', e.target.value)}
                  placeholder={
                    settings.sms_provider === 'smsir'
                      ? 'کلید API وب‌سرویس SMS.ir (دریافت از منوی برنامه‌نویسان / Developer پنل)'
                      : 'کلید API وب‌سرویس پیامک را اینجا وارد کنید...'
                  }
                  className="w-full rounded-xl bg-white border border-slate-300 px-3.5 py-2 text-xs sm:text-sm font-mono text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 transition shadow-2xs"
                  dir="ltr"
                />
                {settings.sms_provider === 'smsir' && (
                  <p className="text-[11px] text-indigo-700 mt-1.5 bg-indigo-50 border border-indigo-100 p-2 rounded-xl flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      <strong>پشتیبانی از مستندات رسمی SMS.ir:</strong> درخواست‌ها به متد <code>https://api.sms.ir/v1/send/bulk</code> با هدر <code>X-API-KEY</code> و پارامترهای استاندارد <code>lineNumber</code>، <code>messageText</code> و <code>mobiles</code> ارسال می‌گردند.
                    </span>
                  </p>
                )}
                {settings.sms_provider === 'ghasedak' && (
                  <p className="text-[11px] text-emerald-800 mt-1.5 bg-emerald-50 border border-emerald-200 p-2.5 rounded-xl flex items-center gap-1.5 leading-relaxed">
                    <Sparkles className="w-3.5 h-3.5 shrink-0 text-emerald-600" />
                    <span>
                      <strong>وب‌سرویس رسمی قاصدک:</strong> ارسال تکی به یک نفر از طریق <code>https://api.ghasedaksms.com/v2/sms/send/simple</code> و ارسال گروهی از طریق <code>https://api.ghasedaksms.com/v2/sms/send/bulk2</code> انجام می‌پذیرد.
                    </span>
                  </p>
                )}
              </div>

              {settings.sms_provider === 'custom' && (
                <div className="md:col-span-2">
                  <label className="block text-xs font-bold text-slate-800 mb-1.5">
                    آدرس وب‌سرویس سفارشی (Custom API Endpoint URL)
                  </label>
                  <input
                    type="url"
                    value={settings.sms_api_url || ''}
                    onChange={(e) => handleTextChange('sms_api_url', e.target.value)}
                    placeholder="https://sms.example.com/api/send"
                    className="w-full rounded-xl bg-white border border-slate-300 px-3.5 py-2 text-xs sm:text-sm font-mono text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 transition shadow-2xs"
                    dir="ltr"
                  />
                </div>
              )}
            </div>

            {canSaveSmsGateway && (
              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shadow-md shadow-indigo-500/20 transition cursor-pointer flex items-center gap-2"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{saving ? 'در حال ذخیره...' : 'ذخیره تنظیمات درگاه پیامک'}</span>
                </button>
              </div>
            )}
          </form>

          {/* Test SMS Box */}
          {canSendTestSms && (
            <div className="p-6 rounded-3xl bg-slate-50 border border-slate-200/90 shadow-xs space-y-4">
              <div className="flex items-center gap-2 pb-2 border-b border-slate-200">
                <Send className="w-4 h-4 text-indigo-600" />
                <h4 className="text-xs sm:text-sm font-bold text-slate-900">
                  ابزار تست زنده ارسال پیامک
                </h4>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    شماره موبایل تست:
                  </label>
                  <input
                    type="text"
                    value={testPhone}
                    onChange={(e) => setTestPhone(e.target.value)}
                    placeholder="0912..."
                    className="w-full rounded-xl bg-white border border-slate-300 px-3 py-2 text-xs font-mono text-slate-900 focus:outline-none focus:border-indigo-500 shadow-2xs"
                    dir="ltr"
                  />
                </div>

                <div className="md:col-span-2 flex items-end gap-2">
                  <div className="flex-1">
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      متن پیام تست:
                    </label>
                    <input
                      type="text"
                      value={testMessage}
                      onChange={(e) => setTestMessage(e.target.value)}
                      className="w-full rounded-xl bg-white border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:outline-none focus:border-indigo-500 shadow-2xs"
                    />
                  </div>

                  <button
                    type="button"
                    onClick={handleSendTestSms}
                    disabled={testSending}
                    className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs transition cursor-pointer flex items-center gap-1.5 shrink-0 shadow-xs disabled:opacity-50"
                  >
                    <Send className={`w-3.5 h-3.5 ${testSending ? 'animate-spin' : ''}`} />
                    <span>{testSending ? 'در حال ارسال...' : 'ارسال تست'}</span>
                  </button>
                </div>
              </div>
              <p className="text-[11px] text-slate-500">
                عبارت «لغو۱۱» به‌صورت خودکار در انتهای همه پیامک‌های سامانه درج می‌شود.
              </p>

              {testResult && (
                <div
                  className={`p-3 rounded-xl text-xs flex items-start gap-2 ${
                    testResult.timedOut
                      ? 'bg-amber-50 text-amber-900 border border-amber-200'
                      : testResult.success
                      ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                      : 'bg-rose-50 text-rose-800 border border-rose-200'
                  }`}
                >
                  {testResult.success ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  ) : (
                    <AlertCircle className={`w-4 h-4 shrink-0 mt-0.5 ${testResult.timedOut ? 'text-amber-600' : 'text-rose-600'}`} />
                  )}
                  <div className="space-y-1">
                    <div>
                      {testResult.message}{' '}
                      {testResult.simulated && (
                        <strong className="text-amber-800 font-bold">(حالت شبیه‌سازی - به علت عدم ورود API Key واقعی)</strong>
                      )}
                    </div>
                    {(testResult.messageId || (typeof testResult.cost === 'number')) && (
                      <div className="text-[11px] opacity-85 flex items-center gap-3 font-mono" dir="ltr">
                        {testResult.messageId && <span>messageId: {testResult.messageId}</span>}
                        {typeof testResult.cost === 'number' && <span>cost: {testResult.cost}</span>}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Conditional Rules Engine (شرط‌های ارسال پیامک) */}
          <div className="p-6 rounded-3xl bg-white border border-slate-200/90 shadow-xs space-y-5">
            <div className="flex items-center justify-between pb-4 border-b border-slate-100 flex-wrap gap-2">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <Bell className="w-5 h-5 text-indigo-600" />
                  <h3 className="text-sm font-bold text-slate-900">
                    موتور شرط‌های هوشمند ارسال پیامک
                  </h3>
                </div>
                <p className="text-xs text-slate-500">
                  تعریف کنید روی چه رویدادهایی (تعریف، تایید، رد یا اصلاح پروژه) به چه اشخاص یا سمت‌هایی پیامک ارسال شود.
                </p>
              </div>

              {canCreateSms && (
                <button
                  type="button"
                  onClick={openNewRuleModal}
                  className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs transition cursor-pointer flex items-center gap-1.5 shadow-sm"
                >
                  <Plus className="w-4 h-4" />
                  <span>تعریف شرط پیامک جدید</span>
                </button>
              )}
            </div>

            {/* Rules List */}
            {smsRules.length > 0 ? (
              <div className="space-y-3">
                {smsRules.map((rule) => (
                  <div
                    key={rule.id}
                    className={`p-4 rounded-2xl border transition duration-150 flex flex-col md:flex-row md:items-center justify-between gap-3 ${
                      rule.enabled
                        ? 'bg-slate-50/70 border-slate-200 hover:border-indigo-200'
                        : 'bg-slate-100/60 border-slate-200 opacity-60'
                    }`}
                  >
                    <div className="space-y-2 flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        {rule.title && (
                          <span className="text-xs font-black text-slate-900 bg-white border border-slate-300 shadow-2xs px-2.5 py-1 rounded-lg">
                            {rule.title}
                          </span>
                        )}
                        {getEventBadge(rule.event || rule.eventType)}
                        
                        {/* Actor Position condition badge */}
                        {rule.actorPositionIds && rule.actorPositionIds.length > 0 ? (
                          <span className="text-[11px] font-bold text-amber-900 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-md flex items-center gap-1">
                            <span className="text-amber-700 font-normal">توسط سمت:</span>
                            <span>
                              {rule.actorPositionIds
                                .map((id) => positions.find((p) => p.id === id)?.title || id)
                                .join(' یا ')}
                            </span>
                          </span>
                        ) : (
                          <span className="text-[11px] text-slate-500 bg-slate-100 border border-slate-200 px-2 py-0.5 rounded-md">
                            توسط: هر سمتی
                          </span>
                        )}

                        <span className="text-xs text-slate-400">← به گیرنده:</span>
                        <span className="text-xs font-bold text-indigo-700 bg-white border border-slate-200 px-2 py-0.5 rounded-md">
                          {getTargetBadge(rule.target || rule.targetType)}
                          {rule.target === 'SPECIFIC_POSITIONS' && rule.targetPositionIds && rule.targetPositionIds.length > 0 && (
                            <span className="text-[11px] text-indigo-900 font-semibold mr-1">
                              (
                              {rule.targetPositionIds
                                .map((id) => positions.find((p) => p.id === id)?.title || id)
                                .join('، ')}
                              )
                            </span>
                          )}
                        </span>

                        {rule.description && rule.description !== rule.title && (
                          <span className="text-xs text-slate-500 font-medium truncate">
                            ({rule.description})
                          </span>
                        )}
                      </div>

                      <div className="p-2.5 rounded-xl bg-white border border-slate-200/80 text-xs text-slate-800 leading-relaxed font-mono">
                        {rule.template || rule.messageTemplate}
                      </div>

                      {rule.target === 'CUSTOM_NUMBERS' && rule.targetCustomNumbers && rule.targetCustomNumbers.length > 0 && (
                        <div className="text-[11px] text-slate-500 flex items-center gap-1">
                          <span>شماره‌ها:</span>
                          <span className="font-mono">{rule.targetCustomNumbers.join(' ، ')}</span>
                        </div>
                      )}
                    </div>

                    {(canEditSms || canDeleteSms) && (
                      <div className="flex items-center gap-2 shrink-0 self-end md:self-center">
                        {/* Toggle */}
                        {canEditSms && (
                          <button
                            type="button"
                            onClick={() => handleToggleRule(rule.id)}
                            className={`px-3 py-1 rounded-xl text-xs font-bold transition cursor-pointer ${
                              rule.enabled
                                ? 'bg-emerald-100 text-emerald-800 border border-emerald-200 hover:bg-emerald-200'
                                : 'bg-slate-200 text-slate-600 hover:bg-slate-300'
                            }`}
                          >
                            {rule.enabled ? 'فعال' : 'غیرفعال'}
                          </button>
                        )}

                        {/* Edit */}
                        {canEditSms && (
                          <button
                            type="button"
                            onClick={() => openEditRuleModal(rule)}
                            className="p-1.5 rounded-xl bg-white hover:bg-slate-100 border border-slate-200 text-slate-600 transition cursor-pointer"
                            title="ویرایش شرط"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                        )}

                        {/* Delete */}
                        {canDeleteSms && (
                          <button
                            type="button"
                            onClick={() => handleDeleteRule(rule.id)}
                            className="p-1.5 rounded-xl bg-white hover:bg-rose-50 border border-slate-200 text-rose-500 transition cursor-pointer"
                            title="حذف شرط"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <div className="p-8 text-center rounded-2xl bg-slate-50 border border-dashed border-slate-300 text-slate-500 text-xs">
                هنوز هیچ شرطی برای ارسال خودکار پیامک تعریف نشده است. با کلیک بر روی دکمه «تعریف شرط پیامک جدید» اولین شرط را بسازید.
              </div>
            )}
          </div>

          {/* SMS Logs Table */}
          <div className="p-6 rounded-3xl bg-white border border-slate-200/90 shadow-xs space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2">
                <FileText className="w-4 h-4 text-indigo-600" />
                <h4 className="text-xs sm:text-sm font-bold text-slate-900">
                  تاریخچه پیامک‌های ارسال‌شده اخیر
                </h4>
              </div>
              <span className="text-[11px] text-slate-500">
                {smsLogs.length} پیامک ثبت شده
              </span>
            </div>

            {smsLogs.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-right">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500 bg-slate-50/70">
                      <th className="p-2.5 font-bold">گیرنده</th>
                      <th className="p-2.5 font-bold">رویداد</th>
                      <th className="p-2.5 font-bold">متن پیامک</th>
                      <th className="p-2.5 font-bold">وضعیت</th>
                      <th className="p-2.5 font-bold">زمان</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {smsLogs.slice(0, 30).map((log) => (
                      <tr key={log.id} className="hover:bg-slate-50/60">
                        <td className="p-2.5 font-mono text-slate-800" dir="ltr">
                          {log.recipientPhone}
                        </td>
                        <td className="p-2.5">
                          {getEventBadge(log.event as SmsEventType)}
                        </td>
                        <td className="p-2.5 text-slate-700 max-w-xs truncate" title={log.message}>
                          {log.message}
                        </td>
                        <td className="p-2.5">
                          {log.status === 'SENT' && (
                            <span className="px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800 text-[10px] font-bold">
                              ارسال موفق
                            </span>
                          )}
                          {log.status === 'SIMULATED' && (
                            <span className="px-2 py-0.5 rounded-md bg-amber-100 text-amber-800 text-[10px] font-bold">
                              شبیه‌سازی
                            </span>
                          )}
                          {log.status === 'TIMEOUT' && (
                            <span className="px-2 py-0.5 rounded-md bg-orange-100 text-orange-800 text-[10px] font-bold" title={log.providerResponse || log.error || ''}>
                              تایم‌اوت (۲۰ ثانیه)
                            </span>
                          )}
                          {log.status === 'FAILED' && (
                            <span className="px-2 py-0.5 rounded-md bg-rose-100 text-rose-800 text-[10px] font-bold" title={log.providerResponse || log.error || ''}>
                              ناموفق
                            </span>
                          )}
                        </td>
                        <td className="p-2.5 text-slate-400 font-mono text-[11px]" dir="ltr">
                          {new Date(log.createdAt).toLocaleDateString('fa-IR')} {new Date(log.createdAt).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' })}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="p-6 text-center text-xs text-slate-400">
                هنوز هیچ رویداد پیامکی ثبت نشده است.
              </div>
            )}
          </div>

        </div>
      )}

      {/* ================= TAB 3: BRANDING & LOGIN PAGE ================= */}
      {activeTab === 'BRANDING' && (
        <form onSubmit={handleSave} className="space-y-6">
          <div className="p-6 rounded-3xl bg-white border border-slate-200/90 shadow-xs space-y-6">
            <div className="pb-4 border-b border-slate-100">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <ImageIcon className="w-5 h-5 text-indigo-600" />
                <span>شخصی‌سازی عنوان و آیکون صفحه ورود به سامانه</span>
              </h3>
              <p className="text-xs text-slate-500 mt-1">
                می‌توانید عنوان «شورای تولید و ارزیابی» و تصویر آیکون بالای کادر ورود را به آرم سازمان، اداره یا پروژه خود تغییر دهید.
              </p>
            </div>

            {/* Title Editing */}
            <div className="space-y-1">
              <label className="block text-xs font-bold text-slate-800">
                عنوان اصلی صفحه ورود (Login Title) *
              </label>
              <input
                type="text"
                value={settings.login_title || 'شورای تولید و ارزیابی'}
                onChange={(e) => handleTextChange('login_title', e.target.value)}
                placeholder="مثال: شورای تولید و ارزیابی سازمان صدا و سیما"
                className="w-full rounded-xl bg-white border border-slate-300 px-3.5 py-2.5 text-xs sm:text-sm font-bold text-slate-900 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 transition shadow-2xs"
                required
              />
            </div>

            {/* Subtitle Editing */}
            <div className="space-y-1">
              <label className="block text-xs font-bold text-slate-800">
                زیرعنوان و شعار صفحه ورود (Login Subtitle)
              </label>
              <input
                type="text"
                value={settings.login_subtitle || ''}
                onChange={(e) => handleTextChange('login_subtitle', e.target.value)}
                placeholder="سامانه یکپارچه داوری، تایید و گردش‌کار تولیدات رسانه‌ای و محتوایی"
                className="w-full rounded-xl bg-white border border-slate-300 px-3.5 py-2.5 text-xs sm:text-sm text-slate-900 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 transition shadow-2xs"
              />
            </div>

            {/* Logo Image Upload & Preview */}
            <div className="space-y-3 pt-2 border-t border-slate-100">
              <label className="block text-xs font-bold text-slate-800">
                آیکون / لوگوی تصویری صفحه ورود
              </label>

              <div className="flex flex-col sm:flex-row items-center gap-6 p-4 rounded-2xl bg-slate-50 border border-slate-200">
                {/* Logo Preview */}
                <div className="w-24 h-24 rounded-2xl bg-white border-2 border-dashed border-indigo-300 flex items-center justify-center p-2 shadow-xs overflow-hidden shrink-0">
                  {logoPreview ? (
                    <img
                      src={logoPreview}
                      alt="لوگوی ورود"
                      className="max-w-full max-h-full object-contain"
                    />
                  ) : (
                    <div className="flex flex-col items-center justify-center text-indigo-400">
                      <ImageIcon className="w-8 h-8" />
                      <span className="text-[10px] mt-1 font-bold">لوگوی پیش‌فرض</span>
                    </div>
                  )}
                </div>

                {/* Upload Actions */}
                <div className="space-y-2 flex-1 text-center sm:text-right">
                  <div className="text-xs font-bold text-slate-900">
                    {logoPreview ? 'تصویر لوگوی اختصاصی بارگذاری شده است' : 'هنوز تصویر اختصاصی بارگذاری نشده است'}
                  </div>
                  <p className="text-[11px] text-slate-500 leading-relaxed">
                    تصویر انتخاب‌شده با ابعاد متناسب در صفحه ورود و بالای فرم قرار خواهد گرفت. فرمت‌های مجاز: PNG، JPG، WebP، SVG (حداکثر ۵ مگابایت).
                  </p>

                  {canEditSettings && (
                    <div className="flex flex-wrap items-center gap-2 pt-1 justify-center sm:justify-start">
                      <input
                        ref={logoInputRef}
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={handleLogoSelect}
                      />

                      <button
                        type="button"
                        disabled={logoUploading}
                        onClick={() => logoInputRef.current?.click()}
                        className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs transition cursor-pointer flex items-center gap-1.5 shadow-sm disabled:opacity-50"
                      >
                        <UploadCloud className="w-4 h-4" />
                        <span>{logoUploading ? 'در حال بارگذاری...' : 'انتخاب و بارگذاری لوگوی جدید'}</span>
                      </button>

                      {logoPreview && (
                        <button
                          type="button"
                          onClick={handleRemoveLogo}
                          className="px-3 py-2 rounded-xl border border-rose-200 text-rose-600 hover:bg-rose-50 font-bold text-xs transition cursor-pointer flex items-center gap-1"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>حذف لوگو و بازگشت به پیش‌فرض</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Live Visual Preview Card */}
            <div className="p-6 rounded-2xl bg-gradient-to-br from-slate-900 to-indigo-950 text-white shadow-xl space-y-3">
              <div className="text-[11px] font-bold text-indigo-300 flex items-center gap-1.5">
                <Eye className="w-4 h-4" />
                <span>پیش‌نمایش زنده نحوه نمایش در هدر صفحه لاگین:</span>
              </div>
              <div className="flex flex-col items-center justify-center py-4 space-y-2 text-center">
                <div className="w-16 h-16 rounded-2xl bg-white/10 backdrop-blur-md p-2 flex items-center justify-center border border-white/20 shadow-lg">
                  {logoPreview ? (
                    <img src={logoPreview} alt="Logo" className="max-w-full max-h-full object-contain" />
                  ) : (
                    <Layers className="w-8 h-8 text-indigo-400" />
                  )}
                </div>
                <h2 className="text-lg font-black tracking-tight text-white">
                  {settings.login_title || 'شورای تولید و ارزیابی'}
                </h2>
                <p className="text-xs text-indigo-200/80 max-w-md">
                  {settings.login_subtitle || 'سامانه یکپارچه داوری، تایید و گردش‌کار تولیدات رسانه‌ای و محتوایی'}
                </p>
              </div>
            </div>

          </div>

          {canEditSettings && (
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="submit"
                disabled={saving}
                className="px-6 py-2.5 rounded-2xl bg-indigo-600 hover:bg-indigo-700 active:scale-98 text-white font-bold text-xs sm:text-sm shadow-md shadow-indigo-500/20 transition cursor-pointer flex items-center gap-2 disabled:opacity-50"
              >
                <Save className="w-4 h-4" />
                <span>{saving ? 'در حال ذخیره...' : 'ذخیره تغییرات عنوان و لوگو'}</span>
              </button>
            </div>
          )}
        </form>
      )}

      {/* ================= MODAL: CREATE / EDIT SMS RULE ================= */}
      {showRuleModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="w-full max-w-xl bg-white rounded-3xl border border-slate-200 shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50">
              <div className="flex items-center gap-2">
                <Bell className="w-5 h-5 text-indigo-600" />
                <h3 className="text-base font-bold text-slate-900">
                  {editingRule ? 'ویرایش شرط پیامک' : 'تعریف شرط هوشمند پیامک جدید'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowRuleModal(false)}
                className="p-1.5 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-200 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveRule} className="p-6 space-y-4">
              
              {/* Rule Title */}
              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">
                  عنوان مشخص این شرط پیامک *
                </label>
                <input
                  type="text"
                  value={ruleTitle}
                  onChange={(e) => setRuleTitle(e.target.value)}
                  placeholder="مثال: اطلاع‌رسانی رد طرح به ثبت‌کننده / تایید توسط مدیر فنی"
                  className="w-full rounded-xl bg-white border border-slate-300 px-3.5 py-2 text-xs font-bold text-slate-900 focus:outline-none focus:border-indigo-500 shadow-2xs"
                  required
                />
              </div>

              {/* Event Selector */}
              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">
                  ۱. رویداد فعال‌ساز (چه اتفاقی در سیستم رخ دهد؟) *
                </label>
                <select
                  value={ruleEvent}
                  onChange={(e) => {
                    const newEvent = e.target.value as SmsEventType;
                    setRuleEvent(newEvent);
                    if (newEvent === 'PASSWORD_RESET') {
                      setRuleTarget('REQUESTER');
                      if (!ruleTemplate || ruleTemplate.includes('{project_title}')) {
                        setRuleTemplate('کاربر گرامی «{requester_name}»؛ رمز عبور جدید شما برای حساب کاربری {username} توسط مدیر تنظیم گردید:\nرمز عبور: {new_password}\nسامانه شورای پروژه');
                        setRuleTitle('پیامک ارسال رمز عبور جدید به متقاضی تغییر رمز');
                      }
                    }
                  }}
                  className="w-full rounded-xl bg-white border border-slate-300 px-3.5 py-2 text-xs font-bold text-slate-900 focus:outline-none focus:border-indigo-500 shadow-2xs"
                >
                  <option value="PROJECT_CREATED">ثبت و تعریف پروژه جدید در شورا (PROJECT_CREATED)</option>
                  <option value="PROJECT_APPROVED">تایید نهایی پروژه توسط شورا (PROJECT_APPROVED)</option>
                  <option value="PROJECT_REJECTED">رد نهایی پروژه توسط شورا (PROJECT_REJECTED)</option>
                  <option value="PROJECT_NEEDS_REVISION">اعلام نیاز به اصلاح و بازنگری پروژه (PROJECT_NEEDS_REVISION)</option>
                  <option value="NEW_VOTE_CAST">ثبت رای تخصصی توسط داوران (NEW_VOTE_CAST)</option>
                  <option value="PASSWORD_RESET">صدور رمز عبور جدید توسط مدیر ارشد (PASSWORD_RESET)</option>
                </select>
              </div>

              {/* Actor Condition (توسط چه کسی یا چه سمتی انجام شود؟) */}
              <div className="p-3.5 rounded-2xl bg-indigo-50/60 border border-indigo-100 space-y-2">
                <div className="flex items-center justify-between">
                  <label className="block text-xs font-bold text-indigo-950">
                    ۲. شرط سمت انجام‌دهنده (رویداد اگر توسط چه سمتی انجام شد؟):
                  </label>
                  <span className="text-[10px] text-indigo-700 font-medium">
                    {ruleActorPositions.length === 0 ? 'هر سمتی (بدون محدودیت)' : `${ruleActorPositions.length} سمت انتخاب‌شده`}
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 leading-relaxed">
                  اگر تیک سمتی را بزنید، پیامک فقط وقتی ارسال می‌شود که این رویداد توسط کاربری با این سمت انجام گیرد. (خالی گذاشتن = توسط هر کسی).
                </p>
                <div className="grid grid-cols-2 gap-2 max-h-32 overflow-y-auto bg-white p-2.5 rounded-xl border border-indigo-100">
                  {positions.map((pos) => (
                    <label key={`actor-${pos.id}`} className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={ruleActorPositions.includes(pos.id)}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setRuleActorPositions((prev) => [...prev, pos.id]);
                          } else {
                            setRuleActorPositions((prev) => prev.filter((id) => id !== pos.id));
                          }
                        }}
                        className="rounded text-indigo-600 focus:ring-indigo-500"
                      />
                      <span className="truncate">{pos.title}</span>
                    </label>
                  ))}
                </div>
              </div>

              {/* Target Selector */}
              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">
                  ۳. گیرندگان پیامک (پیام برای چه کسانی یا چه سمت‌هایی ارسال شود؟) *
                </label>
                <select
                  value={ruleTarget}
                  onChange={(e) => setRuleTarget(e.target.value as SmsTargetType)}
                  className="w-full rounded-xl bg-white border border-slate-300 px-3.5 py-2 text-xs font-bold text-slate-900 focus:outline-none focus:border-indigo-500 shadow-2xs"
                >
                  <option value="REQUESTER">شخص درخواست‌دهنده (متقاضی تغییر رمز / کاربر مربوطه)</option>
                  <option value="ALL_COUNCIL">تمامی اعضای دارای حق رای در شورا</option>
                  <option value="ALL_ADMINS">مدیران ارشد سامانه (Admins)</option>
                  <option value="PROJECT_CREATOR">ثبت‌کننده و طراح پروژه</option>
                  <option value="SPECIFIC_POSITIONS">سمت‌های سازمانی خاص انتخابی</option>
                  <option value="CUSTOM_NUMBERS">شماره موبایل‌های مستقیم و دلخواه</option>
                </select>

                {(ruleTarget === 'REQUESTER' || ruleTarget === 'PASSWORD_REQUESTER') && (
                  <div className="mt-2 p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-[11px] leading-relaxed flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>
                      پیامک مستقیماً به شماره همراه ثبت‌شده توسط متقاضی در فرم درخواست تغییر رمز (یا شماره موبایل پروفایل کاربری وی) ارسال خواهد شد.
                    </span>
                  </div>
                )}
              </div>

              {/* Specific Positions Checkboxes */}
              {ruleTarget === 'SPECIFIC_POSITIONS' && (
                <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
                  <label className="block text-[11px] font-bold text-slate-700">
                    سمت‌های سازمانی مدنظر را انتخاب کنید:
                  </label>
                  <div className="grid grid-cols-2 gap-2 max-h-36 overflow-y-auto">
                    {positions.map((pos) => (
                      <label key={pos.id} className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={ruleSelectedPositions.includes(pos.id)}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setRuleSelectedPositions((prev) => [...prev, pos.id]);
                            } else {
                              setRuleSelectedPositions((prev) => prev.filter((id) => id !== pos.id));
                            }
                          }}
                          className="rounded text-indigo-600 focus:ring-indigo-500"
                        />
                        <span>{pos.title}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              {/* Custom Phone Numbers */}
              {ruleTarget === 'CUSTOM_NUMBERS' && (
                <div>
                  <label className="block text-xs font-bold text-slate-800 mb-1">
                    شماره موبایل‌های گیرنده (با کاما یا سرخط جدا کنید):
                  </label>
                  <textarea
                    rows={2}
                    value={ruleCustomNumbers}
                    onChange={(e) => setRuleCustomNumbers(e.target.value)}
                    placeholder="09121234567, 09359876543"
                    className="w-full rounded-xl bg-white border border-slate-300 px-3 py-2 text-xs font-mono text-slate-900 focus:outline-none focus:border-indigo-500 shadow-2xs"
                    dir="ltr"
                  />
                </div>
              )}

              {/* Template & Tags */}
              <div>
                <div className="flex items-center justify-between mb-1.5 flex-wrap gap-1">
                  <label className="text-xs font-bold text-slate-800">
                    ۴. متن قالب پیامک (کاملاً داینامیک و متغیرمحور) *
                  </label>
                  <span className="text-[10px] text-slate-400 font-medium">کلیک روی هر متغیر برای درج خودکار در متن:</span>
                </div>

                <div className="flex flex-wrap gap-1.5 mb-2.5 p-2 rounded-xl bg-slate-50 border border-slate-200">
                  {ruleEvent === 'PASSWORD_RESET' ? (
                    <>
                      {[
                        { tag: 'new_password', label: 'رمز عبور جدید', highlight: true },
                        { tag: 'username', label: 'نام کاربری', highlight: true },
                        { tag: 'requester_name', label: 'نام متقاضی', highlight: true },
                        { tag: 'actor_name', label: 'نام مدیر صادرکننده' },
                        { tag: 'actor_role', label: 'نقش مدیر' },
                        { tag: 'admin_note', label: 'یادداشت مدیر' },
                        { tag: 'date', label: 'تاریخ شمسی' },
                        { tag: 'time', label: 'ساعت' },
                      ].map((v) => (
                        <button
                          key={v.tag}
                          type="button"
                          onClick={() => insertVariableTag(v.tag)}
                          className={`px-2 py-1 rounded-lg border text-[10px] font-bold transition shadow-2xs cursor-pointer flex items-center gap-1 ${
                            v.highlight
                              ? 'bg-emerald-50 hover:bg-emerald-100 border-emerald-300 text-emerald-800'
                              : 'bg-white hover:bg-indigo-50 border-slate-300 hover:border-indigo-300 text-indigo-700'
                          }`}
                          title={`درج متغیر {${v.tag}}`}
                        >
                          <span className={v.highlight ? 'text-emerald-600 font-mono' : 'text-indigo-400 font-mono'}>+</span>
                          <span>{v.label}</span>
                          <span className="text-[9px] font-mono opacity-60 font-normal">{`{${v.tag}}`}</span>
                        </button>
                      ))}
                    </>
                  ) : (
                    <>
                      {[
                        { tag: 'project_title', label: 'نام طرح' },
                        { tag: 'project_code', label: 'کد طرح' },
                        { tag: 'actor_name', label: 'نام اقدام‌کننده' },
                        { tag: 'actor_position', label: 'سمت اقدام‌کننده' },
                        { tag: 'creator_name', label: 'نام طراح/ثبت‌کننده' },
                        { tag: 'recipient_name', label: 'نام گیرنده پیامک' },
                        { tag: 'project_status', label: 'وضعیت پروژه' },
                        { tag: 'budget', label: 'مبلغ برآورد' },
                        { tag: 'deadline', label: 'مهلت ارزیابی' },
                        { tag: 'location', label: 'محل اجرای طرح' },
                        { tag: 'date', label: 'تاریخ شمسی' },
                        { tag: 'time', label: 'ساعت' },
                      ].map((v) => (
                        <button
                          key={v.tag}
                          type="button"
                          onClick={() => insertVariableTag(v.tag)}
                          className="px-2 py-1 rounded-lg bg-white hover:bg-indigo-50 border border-slate-300 hover:border-indigo-300 text-indigo-700 text-[10px] font-bold transition shadow-2xs cursor-pointer flex items-center gap-1"
                          title={`درج متغیر {${v.tag}}`}
                        >
                          <span className="text-indigo-400 font-mono">+</span>
                          <span>{v.label}</span>
                          <span className="text-[9px] font-mono text-slate-400 font-normal">{`{${v.tag}}`}</span>
                        </button>
                      ))}
                    </>
                  )}
                </div>

                <textarea
                  rows={3}
                  value={ruleTemplate}
                  onChange={(e) => setRuleTemplate(e.target.value)}
                  placeholder="متن پیامک با متغیرها..."
                  className="w-full rounded-xl bg-white border border-slate-300 px-3.5 py-2 text-xs text-slate-900 focus:outline-none focus:border-indigo-500 shadow-2xs leading-relaxed"
                  required
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  عبارت «لغو۱۱» به‌صورت خودکار هنگام ثبت و ارسال در انتهای پیامک اضافه می‌شود.
                </p>
              </div>

              {/* Description */}
              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">
                  توضیح یا یادداشت این شرط (اختیاری):
                </label>
                <input
                  type="text"
                  value={ruleDescription}
                  onChange={(e) => setRuleDescription(e.target.value)}
                  placeholder="مثال: اطلاع‌رسانی به دبیرخانه پس از ثبت پروژه"
                  className="w-full rounded-xl bg-white border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:outline-none focus:border-indigo-500 shadow-2xs"
                />
              </div>

              {/* Enabled toggle */}
              <div className="flex items-center gap-2 pt-1">
                <input
                  type="checkbox"
                  id="ruleEnabled"
                  checked={ruleEnabled}
                  onChange={(e) => setRuleEnabled(e.target.checked)}
                  className="rounded text-indigo-600 focus:ring-indigo-500"
                />
                <label htmlFor="ruleEnabled" className="text-xs font-bold text-slate-800 cursor-pointer">
                  این شرط اکنون فعال و آماده ارسال باشد
                </label>
              </div>

              {/* Form Footer */}
              <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowRuleModal(false)}
                  className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-100 transition cursor-pointer"
                >
                  انصراف
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shadow-md shadow-indigo-500/20 transition cursor-pointer"
                >
                  {editingRule ? 'ذخیره تغییرات' : 'ثبت شرط پیامک'}
                </button>
              </div>

            </form>
          </div>
        </div>
      )}

    </div>
  );
};
