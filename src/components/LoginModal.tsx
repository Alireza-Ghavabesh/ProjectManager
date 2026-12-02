import React, { useState, useEffect } from 'react';
import { api } from '../services/api';
import { User, PasswordResetRequest, PublicSettings } from '../types';
import { 
  Lock, 
  UserCheck, 
  Key, 
  Building2, 
  Eye, 
  EyeOff, 
  HelpCircle, 
  ArrowRight, 
  Send, 
  CheckCircle2, 
  Clock, 
  Copy, 
  Check, 
  AlertCircle,
  Phone,
  Smartphone,
  ShieldCheck,
  RefreshCw,
  UserPlus
} from 'lucide-react';

interface LoginModalProps {
  onSuccess: (user: User) => void;
}

export const LoginModal: React.FC<LoginModalProps> = ({ onSuccess }) => {
  const [mode, setMode] = useState<'login' | 'forgot'>('login');
  const [loginMethod, setLoginMethod] = useState<'username' | 'mobile'>('username');

  // Login form state
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  // Mobile OTP login / auto-signup state
  const [otpStep, setOtpStep] = useState<'phone' | 'otp'>('phone');
  const [mobilePhone, setMobilePhone] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [signupName, setSignupName] = useState('');
  const [otpCooldown, setOtpCooldown] = useState(0);
  const [simulatedDemoCode, setSimulatedDemoCode] = useState<string | null>(null);
  const [otpLoading, setOtpLoading] = useState(false);
  const [otpError, setOtpError] = useState('');
  const [otpInfo, setOtpInfo] = useState('');
  const [otpTimedOut, setOtpTimedOut] = useState(false);

  // Forgot password form state
  const [forgotUsername, setForgotUsername] = useState('');
  const [forgotPhone, setForgotPhone] = useState('');
  const [forgotNote, setForgotNote] = useState('');
  const [forgotLoading, setForgotLoading] = useState(false);
  const [forgotSuccess, setForgotSuccess] = useState('');
  const [forgotError, setForgotError] = useState('');
  // Forgot password tracking status
  const [checkStatusLoading, setCheckStatusLoading] = useState(false);
  const [requestStatus, setRequestStatus] = useState<PasswordResetRequest | null>(null);
  const [copiedPass, setCopiedPass] = useState(false);

  // Public Settings for Branding (Title, Subtitle, Logo) & Auth Login Mode
  const [publicSettings, setPublicSettings] = useState<PublicSettings>({
    login_title: 'شورای تولید و ارزیابی',
    login_subtitle: 'سامانه یکپارچه داوری، تایید و گردش‌کار تولیدات رسانه‌ای و محتوایی',
    login_logo_url: null,
    max_upload_size_mb: '1024',
    auth_login_mode: 'BOTH',
  });
  const [logoLoadError, setLogoLoadError] = useState(false);

  const applyAuthLoginMode = (nextMode?: 'BOTH' | 'USERNAME_ONLY' | 'MOBILE_ONLY') => {
    const resolved =
      nextMode === 'USERNAME_ONLY' || nextMode === 'MOBILE_ONLY' || nextMode === 'BOTH'
        ? nextMode
        : 'BOTH';
    if (resolved === 'MOBILE_ONLY') {
      setLoginMethod('mobile');
      setMode('login');
    } else if (resolved === 'USERNAME_ONLY') {
      setLoginMethod('username');
    }
    return resolved;
  };

  useEffect(() => {
    const fetchBranding = () => {
      api.getPublicSettings().then((res: any) => {
        const s = res?.settings || res;
        if (s) {
          const resolvedMode = applyAuthLoginMode(s.auth_login_mode);
          setPublicSettings({
            login_title: s.login_title || 'شورای تولید و ارزیابی',
            login_subtitle: s.login_subtitle !== undefined ? s.login_subtitle : 'سامانه جامع کارتابل مصوبات و مدیریت طرح‌ها',
            login_logo_url: s.login_logo_url || null,
            max_upload_size_mb: s.max_upload_size_mb || '1024',
            auth_login_mode: resolvedMode,
          });
          setLogoLoadError(false);
        }
      }).catch(() => {});
    };

    fetchBranding();

    const handleBrandingUpdate = (e: any) => {
      if (e.detail) {
        const resolvedMode = e.detail.auth_login_mode
          ? applyAuthLoginMode(e.detail.auth_login_mode)
          : undefined;
        setPublicSettings((prev) => ({
          ...prev,
          ...e.detail,
          login_title: e.detail.login_title || prev.login_title,
          login_subtitle: e.detail.login_subtitle !== undefined ? e.detail.login_subtitle : prev.login_subtitle,
          login_logo_url: e.detail.login_logo_url !== undefined ? (e.detail.login_logo_url || null) : prev.login_logo_url,
          auth_login_mode: resolvedMode || prev.auth_login_mode || 'BOTH',
        }));
        setLogoLoadError(false);
      } else {
        fetchBranding();
      }
    };

    window.addEventListener('council_branding_updated', handleBrandingUpdate);
    return () => window.removeEventListener('council_branding_updated', handleBrandingUpdate);
  }, []);

  useEffect(() => {
    if (otpCooldown <= 0) return;
    const timer = setInterval(() => {
      setOtpCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [otpCooldown]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) {
      setError('لطفاً نام کاربری و رمز عبور را وارد فرمایید.');
      return;
    }

    setLoading(true);
    setError('');
    try {
      const data = await api.login(username.trim(), password);
      onSuccess(data.user);
    } catch (err: any) {
      setError(err.message || 'نام کاربری یا رمز عبور اشتباه است.');
    } finally {
      setLoading(false);
    }
  };

  const handleSendOtp = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!mobilePhone.trim()) {
      setOtpError('لطفاً شماره موبایل خود را وارد فرمایید.');
      return;
    }

    setOtpLoading(true);
    setOtpError('');
    setOtpInfo('');
    setOtpTimedOut(false);
    try {
      const res = await api.sendMobileOtp(mobilePhone.trim());
      setMobilePhone(res.phone || mobilePhone.trim());
      setOtpStep('otp');
      setOtpCooldown(60);
      setSimulatedDemoCode(res.simulated && res.demoCode ? res.demoCode : null);
      setOtpTimedOut(Boolean(res.timedOut));
      setOtpInfo(
        res.simulated
          ? 'درگاه پیامک در حالت آزمایشی است؛ کد تایید در کادر زیر نمایش داده شده است.'
          : res.timedOut
          ? res.message ||
            'پاسخ درگاه پیامک بیش از ۲۰ ثانیه طول کشید (Timeout)، اما کد تایید همچنان معتبر است؛ در صورت دریافت پیامک، آن را وارد کنید.'
          : res.message || `کد تایید به شماره ${res.phone} پیامک شد.`
      );
    } catch (err: any) {
      setOtpError(err.message || 'خطا در ارسال کد تایید پیامکی');
    } finally {
      setOtpLoading(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!otpCode.trim()) {
      setOtpError('لطفاً کد تایید پیامکی را وارد فرمایید.');
      return;
    }

    setOtpLoading(true);
    setOtpError('');
    try {
      const data = await api.verifyMobileOtp(
        mobilePhone.trim(),
        otpCode.trim(),
        signupName.trim() || undefined
      );
      onSuccess(data.user);
    } catch (err: any) {
      setOtpError(err.message || 'کد تایید نامعتبر است.');
    } finally {
      setOtpLoading(false);
    }
  };

  const handleSendForgotRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!forgotUsername.trim()) {
      setForgotError('نام کاربری الزامی است.');
      return;
    }

    setForgotLoading(true);
    setForgotError('');
    setForgotSuccess('');
    setRequestStatus(null);

    try {
      const res = await api.forgotPassword(forgotUsername.trim(), forgotPhone.trim() || undefined, forgotNote.trim() || undefined);
      setForgotSuccess(res.message || 'درخواست شما با موفقیت برای مدیر سیستم ارسال شد.');
      // Auto check status
      handleCheckStatus();
    } catch (err: any) {
      setForgotError(err.message || 'خطا در ثبت درخواست');
    } finally {
      setForgotLoading(false);
    }
  };

  const handleCheckStatus = async () => {
    const u = forgotUsername.trim() || username.trim();
    if (!u) {
      setForgotError('ابتدا نام کاربری را وارد فرمایید.');
      return;
    }

    setCheckStatusLoading(true);
    setForgotError('');
    try {
      const res = await api.getResetStatus(u);
      if (res.found && res.request) {
        setRequestStatus(res.request);
      } else {
        setForgotError('درخواست بازیابی برای این نام کاربری یافت نشد.');
        setRequestStatus(null);
      }
    } catch (err: any) {
      setForgotError(err.message || 'خطا در استعلام وضعیت');
    } finally {
      setCheckStatusLoading(false);
    }
  };

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedPass(true);
    setTimeout(() => setCopiedPass(false), 2000);
  };

  const authMode = publicSettings.auth_login_mode || 'BOTH';
  const showUsernameForm = authMode !== 'MOBILE_ONLY' && (authMode === 'USERNAME_ONLY' || loginMethod === 'username');
  const showMobileForm = authMode !== 'USERNAME_ONLY' && (authMode === 'MOBILE_ONLY' || loginMethod === 'mobile');

  return (
    <div className="min-h-screen bg-slate-100/80 flex items-center justify-center p-4 relative overflow-hidden">
      {/* Subtle background decoration */}
      <div className="absolute top-1/4 -right-20 w-96 h-96 bg-indigo-100/50 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute bottom-1/4 -left-20 w-96 h-96 bg-blue-100/50 rounded-full blur-3xl pointer-events-none" />

      <div className="w-full max-w-md bg-white border border-slate-200/90 rounded-3xl shadow-xl p-7 sm:p-10 relative z-10 animate-in fade-in zoom-in-95 duration-200 text-slate-800">
        
        {/* Brand Logo & Title (Customizable via System Settings) */}
        <div className="text-center mb-6">
          {publicSettings.login_logo_url && !logoLoadError ? (
            <div className="inline-flex items-center justify-center w-20 h-20 rounded-3xl bg-white border border-slate-200/90 shadow-md p-2.5 mb-3.5 mx-auto">
              <img
                src={publicSettings.login_logo_url}
                alt={publicSettings.login_title || 'لوگو'}
                onError={() => setLogoLoadError(true)}
                className="max-w-full max-h-full object-contain"
              />
            </div>
          ) : (
            <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-gradient-to-tr from-indigo-600 to-blue-600 text-white shadow-lg shadow-indigo-500/25 mb-4 mx-auto">
              <Building2 className="w-8 h-8" />
            </div>
          )}

          <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight leading-snug">
            {publicSettings.login_title || 'شورای تولید و ارزیابی'}
          </h1>
          {publicSettings.login_subtitle && (
            <p className="text-xs text-slate-500 mt-1.5 font-medium leading-relaxed">
              {publicSettings.login_subtitle}
            </p>
          )}
        </div>

        {/* ======================= MODE 1: LOGIN (USERNAME &/OR MOBILE OTP) ======================= */}
        {mode === 'login' && (
          <>
            {authMode === 'BOTH' && (
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-2xl bg-slate-100 border border-slate-200/80 mb-5">
                <button
                  type="button"
                  onClick={() => {
                    setLoginMethod('username');
                    setOtpError('');
                  }}
                  className={`py-2 px-3 rounded-xl text-xs font-bold transition cursor-pointer flex items-center justify-center gap-1.5 ${
                    loginMethod === 'username'
                      ? 'bg-white text-indigo-700 shadow-xs border border-slate-200/80'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <UserCheck className="w-3.5 h-3.5" />
                  <span>نام کاربری</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setLoginMethod('mobile');
                    setError('');
                  }}
                  className={`py-2 px-3 rounded-xl text-xs font-bold transition cursor-pointer flex items-center justify-center gap-1.5 ${
                    loginMethod === 'mobile'
                      ? 'bg-white text-indigo-700 shadow-xs border border-slate-200/80'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Smartphone className="w-3.5 h-3.5" />
                  <span>شماره موبایل</span>
                </button>
              </div>
            )}

            {showUsernameForm && (
              <>
                {error && (
                  <div className="mb-5 p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-center gap-2.5">
                    <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                    <span>{error}</span>
                  </div>
                )}

                <form onSubmit={handleLogin} className="space-y-4">
                  {/* Username Field */}
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1.5">
                      نام کاربری
                    </label>
                    <div className="relative">
                      <input
                        type="text"
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        placeholder="نام کاربری حساب شما"
                        autoComplete="username"
                        className="w-full rounded-xl bg-slate-50 border border-slate-300 pr-10 pl-4 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition shadow-2xs text-right"
                        dir="rtl"
                        required
                      />
                      <UserCheck className="absolute right-3.5 top-3.5 w-4 h-4 text-slate-400 pointer-events-none" />
                    </div>
                  </div>

                  {/* Password Field */}
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="text-xs font-bold text-slate-700">
                        رمز عبور
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          setForgotUsername(username);
                          setError('');
                          setForgotError('');
                          setForgotSuccess('');
                          setRequestStatus(null);
                          setMode('forgot');
                        }}
                        className="text-[11px] font-bold text-indigo-600 hover:text-indigo-800 transition cursor-pointer hover:underline flex items-center gap-1"
                      >
                        <HelpCircle className="w-3 h-3" />
                        <span>فراموشی رمز عبور؟</span>
                      </button>
                    </div>

                    <div className="relative">
                      <input
                        type={showPassword ? 'text' : 'password'}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="رمز عبور حساب"
                        autoComplete="current-password"
                        className="w-full rounded-xl bg-slate-50 border border-slate-300 pr-10 pl-10 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition shadow-2xs text-right"
                        dir="rtl"
                        required
                      />
                      <Key className="absolute right-3.5 top-3.5 w-4 h-4 text-slate-400 pointer-events-none" />
                      <button
                        type="button"
                        onClick={() => setShowPassword(!showPassword)}
                        className="absolute left-3.5 top-3.5 text-slate-400 hover:text-slate-600 transition cursor-pointer"
                        title={showPassword ? 'مخفی‌سازی رمز' : 'نمایش رمز'}
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full mt-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 active:scale-98 py-3 text-xs sm:text-sm font-bold text-white shadow-md shadow-indigo-500/20 transition cursor-pointer disabled:opacity-50 flex items-center justify-center gap-2"
                  >
                    <Lock className="w-4 h-4" />
                    <span>{loading ? 'در حال بررسی...' : 'ورود به سامانه کارتابل'}</span>
                  </button>
                </form>
              </>
            )}

            {showMobileForm && (
              <div className="space-y-4">
                {otpError && (
                  <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-center gap-2.5">
                    <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                    <span>{otpError}</span>
                  </div>
                )}

                {otpInfo && (
                  <div
                    className={`p-3.5 rounded-xl text-xs flex items-center gap-2.5 border ${
                      otpTimedOut
                        ? 'bg-amber-50 border-amber-200 text-amber-900'
                        : 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    }`}
                  >
                    {otpTimedOut ? (
                      <Clock className="w-4 h-4 text-amber-600 shrink-0" />
                    ) : (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    )}
                    <span>{otpInfo}</span>
                  </div>
                )}

                {otpStep === 'phone' ? (
                  <form onSubmit={handleSendOtp} className="space-y-4">
                    <div className="p-3 rounded-2xl bg-indigo-50/70 border border-indigo-100 text-[11px] text-indigo-900 leading-relaxed flex items-start gap-2">
                      <UserPlus className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
                      <span>
                        شماره موبایل خود را وارد کنید؛ در صورت داشتن حساب وارد می‌شوید و در غیر این صورت حساب کاربری جدید به‌صورت خودکار برایتان ساخته می‌شود.
                      </span>
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1.5">
                        شماره موبایل
                      </label>
                      <div className="relative">
                        <input
                          type="tel"
                          value={mobilePhone}
                          onChange={(e) => setMobilePhone(e.target.value)}
                          placeholder="09123456789"
                          autoComplete="tel"
                          className="w-full rounded-xl bg-slate-50 border border-slate-300 pr-10 pl-4 py-2.5 text-sm font-mono text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition shadow-2xs"
                          dir="ltr"
                          required
                        />
                        <Phone className="absolute right-3.5 top-3.5 w-4 h-4 text-slate-400 pointer-events-none" />
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={otpLoading}
                      className="w-full rounded-xl bg-indigo-600 hover:bg-indigo-700 active:scale-98 py-3 text-xs sm:text-sm font-bold text-white shadow-md shadow-indigo-500/20 transition cursor-pointer disabled:opacity-50 flex items-center justify-center gap-2"
                    >
                      <Send className="w-4 h-4" />
                      <span>{otpLoading ? 'در حال ارسال کد...' : 'دریافت کد تایید پیامکی'}</span>
                    </button>
                  </form>
                ) : (
                  <form onSubmit={handleVerifyOtp} className="space-y-4">
                    <div className="flex items-center justify-between p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs">
                      <div className="flex items-center gap-2">
                        <Smartphone className="w-4 h-4 text-indigo-600" />
                        <span className="font-mono font-bold text-slate-800" dir="ltr">
                          {mobilePhone}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setOtpStep('phone');
                          setOtpCode('');
                          setSimulatedDemoCode(null);
                          setOtpError('');
                          setOtpInfo('');
                          setOtpTimedOut(false);
                        }}
                        className="text-[11px] font-bold text-indigo-600 hover:text-indigo-800 cursor-pointer"
                      >
                        تغییر شماره
                      </button>
                    </div>

                    {simulatedDemoCode && (
                      <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 text-xs flex items-center justify-between gap-2">
                        <span>کد تایید آزمایشی (حالت تست):</span>
                        <span className="font-mono font-black text-sm tracking-widest bg-white px-2.5 py-0.5 rounded-lg border border-amber-300" dir="ltr">
                          {simulatedDemoCode}
                        </span>
                      </div>
                    )}

                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1.5">
                        کد تایید پیامکی (۶ رقم)
                      </label>
                      <div className="relative">
                        <input
                          type="text"
                          inputMode="numeric"
                          maxLength={6}
                          value={otpCode}
                          onChange={(e) => setOtpCode(e.target.value)}
                          placeholder="------"
                          autoComplete="one-time-code"
                          className="w-full rounded-xl bg-slate-50 border border-slate-300 pr-10 pl-4 py-2.5 text-center text-base font-mono font-black tracking-[0.4em] text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition shadow-2xs"
                          dir="ltr"
                          required
                        />
                        <ShieldCheck className="absolute right-3.5 top-3.5 w-4 h-4 text-slate-400 pointer-events-none" />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1.5">
                        نام و نام خانوادگی <span className="text-[11px] font-normal text-slate-400">(فقط برای ثبت‌نام اولیه - اختیاری)</span>
                      </label>
                      <input
                        type="text"
                        value={signupName}
                        onChange={(e) => setSignupName(e.target.value)}
                        placeholder="مثلاً: علی محمدی"
                        className="w-full rounded-xl bg-slate-50 border border-slate-300 px-3.5 py-2 text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition shadow-2xs text-right"
                        dir="rtl"
                      />
                    </div>

                    <div className="flex items-center justify-between text-[11px] text-slate-500">
                      <button
                        type="button"
                        disabled={otpCooldown > 0 || otpLoading}
                        onClick={() => handleSendOtp()}
                        className="font-bold text-indigo-600 hover:text-indigo-800 disabled:text-slate-400 disabled:cursor-not-allowed cursor-pointer flex items-center gap-1"
                      >
                        <RefreshCw className="w-3 h-3" />
                        <span>
                          {otpCooldown > 0
                            ? `ارسال مجدد تا ${otpCooldown.toLocaleString('fa-IR')} ثانیه دیگر`
                            : 'ارسال مجدد کد تایید'}
                        </span>
                      </button>
                    </div>

                    <button
                      type="submit"
                      disabled={otpLoading}
                      className="w-full rounded-xl bg-indigo-600 hover:bg-indigo-700 active:scale-98 py-3 text-xs sm:text-sm font-bold text-white shadow-md shadow-indigo-500/20 transition cursor-pointer disabled:opacity-50 flex items-center justify-center gap-2"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>{otpLoading ? 'در حال بررسی کد...' : 'تایید و ورود / ثبت‌نام در سامانه'}</span>
                    </button>
                  </form>
                )}
              </div>
            )}
          </>
        )}

        {/* ======================= MODE 2: FORGOT PASSWORD REQUEST ======================= */}
        {mode === 'forgot' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                <Key className="w-4 h-4 text-indigo-600" />
                <span>درخواست بازیابی و صدور رمز عبور جدید</span>
              </h3>
              <button
                type="button"
                onClick={() => setMode('login')}
                className="text-xs text-slate-500 hover:text-slate-900 flex items-center gap-1 cursor-pointer font-medium"
              >
                <span>بازگشت به ورود</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>

            <p className="text-[11px] text-slate-500 leading-relaxed">
              نام کاربری خود را وارد فرمایید تا درخواست تغییر رمز مستقیماً در کارتابل مدیر شورا ثبت شود. مدیر پس از بررسی، رمز جدیدی برای شما تنظیم خواهد کرد.
            </p>

            {forgotError && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
                <span>{forgotError}</span>
              </div>
            )}

            {forgotSuccess && (
              <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
                <span>{forgotSuccess}</span>
              </div>
            )}

            <form onSubmit={handleSendForgotRequest} className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  نام کاربری شما در سامانه *
                </label>
                <input
                  type="text"
                  value={forgotUsername}
                  onChange={(e) => setForgotUsername(e.target.value)}
                  placeholder="مثال: rezaei یا tehrani"
                  className="w-full rounded-xl bg-slate-50 border border-slate-300 px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-indigo-500 shadow-2xs text-right"
                  dir="rtl"
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  شماره موبایل جهت هماهنگی (اختیاری)
                </label>
                <div className="relative">
                  <input
                    type="text"
                    value={forgotPhone}
                    onChange={(e) => setForgotPhone(e.target.value)}
                    placeholder="0912xxxxxxx"
                    className="w-full rounded-xl bg-slate-50 border border-slate-300 pr-9 pl-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-indigo-500 shadow-2xs"
                    dir="ltr"
                  />
                  <Phone className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-3 pointer-events-none" />
                </div>
              </div>

              <div className="pt-1 flex items-center gap-2">
                <button
                  type="submit"
                  disabled={forgotLoading}
                  className="flex-1 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-md shadow-indigo-500/20 transition flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>{forgotLoading ? 'در حال ارسال...' : 'ارسال درخواست به کارتابل مدیر'}</span>
                </button>

                <button
                  type="button"
                  onClick={handleCheckStatus}
                  disabled={checkStatusLoading}
                  className="px-3.5 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition flex items-center gap-1 cursor-pointer"
                  title="استعلام وضعیت درخواست‌های قبلی"
                >
                  <Clock className="w-3.5 h-3.5" />
                  <span>پیگیری</span>
                </button>
              </div>
            </form>

            {/* Status Details Card if checked */}
            {requestStatus && (
              <div className="mt-4 p-4 rounded-2xl border bg-slate-50 space-y-2 text-xs animate-in fade-in duration-200">
                <div className="flex items-center justify-between border-b border-slate-200 pb-2">
                  <span className="font-bold text-slate-800">وضعیت درخواست:</span>
                  {requestStatus.status === 'PENDING' && (
                    <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 font-bold border border-amber-300 flex items-center gap-1 text-[11px]">
                      <Clock className="w-3 h-3" />
                      در انتظار بررسی مدیر
                    </span>
                  )}
                  {requestStatus.status === 'APPROVED' && (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-bold border border-emerald-300 flex items-center gap-1 text-[11px]">
                      <CheckCircle2 className="w-3 h-3" />
                      تایید شده (رمز جدید صادر شد)
                    </span>
                  )}
                  {requestStatus.status === 'REJECTED' && (
                    <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 font-bold border border-rose-300 text-[11px]">
                      درخواست رد شد
                    </span>
                  )}
                </div>

                {requestStatus.status === 'PENDING' && (
                  <p className="text-slate-600 text-[11px] leading-relaxed">
                    درخواست شما در تاریخ {new Date(requestStatus.requestedAt).toLocaleDateString('fa-IR')} ثبت شده و به زودی توسط مدیر شورا تعیین رمز خواهد شد. لطفاً دقایقی دیگر با همین نام کاربری مجدداً دکمه پیگیری را لمس فرمایید.
                  </p>
                )}

                {requestStatus.status === 'APPROVED' && requestStatus.newPassword && (
                  <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 space-y-2">
                    <div className="text-[11px] text-emerald-900 font-bold">
                      رمز عبور جدید توسط مدیر ({requestStatus.resolvedByName || 'مدیر سیستم'}) صادر شد:
                    </div>
                    <div className="flex items-center justify-between bg-white p-2.5 rounded-lg border border-emerald-300 font-mono text-sm text-slate-900 font-bold" dir="ltr">
                      <span>{requestStatus.newPassword}</span>
                      <button
                        type="button"
                        onClick={() => copyToClipboard(requestStatus.newPassword || '')}
                        className="px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-sans flex items-center gap-1 cursor-pointer"
                      >
                        {copiedPass ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                        <span>{copiedPass ? 'کپی شد' : 'کپی رمز'}</span>
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setUsername(requestStatus.username);
                        setPassword(requestStatus.newPassword || '');
                        setMode('login');
                      }}
                      className="w-full py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition flex items-center justify-center gap-1.5 cursor-pointer shadow-xs"
                    >
                      <span>ورود مستقیم با رمز جدید</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        <div className="mt-7 pt-4 border-t border-slate-100 flex items-center justify-center text-[11px] text-slate-400">
          <span>سامانه کارتابل مصوبات و ارزیابی شورا</span>
        </div>

      </div>
    </div>
  );
};
