import React, { useState, useRef, useEffect } from 'react';
import { api } from '../services/api';
import { User } from '../types';
import {
  UserCog,
  Key,
  Eye,
  EyeOff,
  X,
  CheckCircle2,
  AlertCircle,
  Save,
  User as UserIcon,
  AtSign,
  Phone,
  ShieldCheck,
} from 'lucide-react';

interface UserProfileModalProps {
  currentUser: User;
  initialFocus?: 'profile' | 'password';
  onClose: () => void;
  onUserUpdated?: (updatedUser: User) => void;
}

export const UserProfileModal: React.FC<UserProfileModalProps> = ({
  currentUser,
  initialFocus = 'profile',
  onClose,
  onUserUpdated,
}) => {
  const hasExistingPassword = currentUser.hasSetPassword !== false;

  const [name, setName] = useState(currentUser.name || '');
  const [username, setUsername] = useState(currentUser.username || '');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const newPasswordInputRef = useRef<HTMLInputElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (initialFocus === 'password') {
      newPasswordInputRef.current?.focus();
    } else {
      nameInputRef.current?.focus();
    }
  }, [initialFocus]);

  const cleanName = name.trim();
  const cleanUsername = username.trim().toLowerCase();
  const cleanNewPassword = newPassword.trim();
  const usernameChanged = cleanUsername !== String(currentUser.username || '').toLowerCase();
  const wantsPasswordChange = cleanNewPassword.length > 0;
  const requiresCurrentPassword =
    hasExistingPassword && (usernameChanged || wantsPasswordChange);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');

    if (cleanName.length < 2 || cleanName.length > 100) {
      setError('نام و نام خانوادگی باید بین ۲ تا ۱۰۰ کاراکتر باشد.');
      return;
    }

    if (!/^[a-z0-9._-]{3,40}$/.test(cleanUsername)) {
      setError(
        'نام کاربری باید بین ۳ تا ۴۰ کاراکتر و شامل حروف انگلیسی، عدد یا علائم . _ - باشد.'
      );
      return;
    }

    if (wantsPasswordChange) {
      if (cleanNewPassword.length < 4) {
        setError('رمز عبور جدید باید حداقل ۴ کاراکتر باشد.');
        return;
      }
      if (cleanNewPassword !== confirmPassword.trim()) {
        setError('رمز عبور جدید و تکرار آن یکسان نیستند.');
        return;
      }
      if (hasExistingPassword && currentPassword && currentPassword === cleanNewPassword) {
        setError('رمز عبور جدید نمی‌تواند مشابه رمز عبور فعلی باشد.');
        return;
      }
    }

    if (requiresCurrentPassword && !currentPassword) {
      setError('برای تغییر نام کاربری یا رمز عبور، وارد کردن رمز عبور فعلی الزامی است.');
      return;
    }

    setLoading(true);
    try {
      const res = await api.updateProfile({
        name: cleanName,
        username: cleanUsername,
        ...(requiresCurrentPassword ? { currentPassword } : {}),
        ...(wantsPasswordChange ? { newPassword: cleanNewPassword } : {}),
      });
      if (onUserUpdated && res.user) {
        onUserUpdated(res.user);
      }
      setSuccess(res.message || 'مشخصات حساب کاربری با موفقیت ذخیره شد.');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setTimeout(() => {
        onClose();
      }, 1100);
    } catch (err: any) {
      setError(err.message || 'خطا در بروزرسانی پروفایل کاربری');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs">
      <div className="w-full max-w-lg max-h-[92vh] flex flex-col rounded-3xl bg-white border border-slate-200 shadow-2xl overflow-hidden text-slate-800">
        {/* Header */}
        <div className="flex items-center justify-between p-5 border-b border-slate-100 bg-slate-50/80 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 border border-indigo-200 flex items-center justify-center shrink-0">
              <UserCog className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-slate-900">پروفایل و تنظیمات حساب کاربری</h3>
              <p className="text-[11px] text-slate-500 truncate">
                {currentUser.positionTitle || (currentUser.role === 'ADMIN' ? 'مدیر سامانه' : 'عضو شورا')}
                {currentUser.phone ? ` · ${currentUser.phone}` : ''}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="overflow-y-auto flex-1 p-5 space-y-5">
          {error && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
              <span>{error}</span>
            </div>
          )}

          {success && (
            <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
              <span>{success}</span>
            </div>
          )}

          {/* Profile Info Section */}
          <div className="space-y-3.5">
            <div className="flex items-center gap-1.5 text-xs font-extrabold text-slate-800">
              <UserIcon className="w-3.5 h-3.5 text-indigo-600" />
              <span>مشخصات فردی و نام کاربری</span>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                نام و نام خانوادگی *
              </label>
              <input
                ref={nameInputRef}
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="نام و نام خانوادگی خود را وارد کنید"
                className="w-full rounded-xl bg-slate-50 border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:bg-white focus:outline-none focus:border-indigo-500 shadow-2xs"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                نام کاربری (برای ورود به سامانه) *
              </label>
              <div className="relative">
                <input
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="username"
                  className="w-full rounded-xl bg-slate-50 border border-slate-300 pr-3.5 pl-9 py-2.5 text-sm font-mono text-slate-900 focus:bg-white focus:outline-none focus:border-indigo-500 shadow-2xs text-left"
                  dir="ltr"
                  required
                />
                <AtSign className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
              </div>
              <p className="text-[11px] text-slate-500 mt-1">
                حروف کوچک انگلیسی، اعداد و علائم نقطه (.)، خط تیره (-) یا زیرخط (_) مجاز است.
              </p>
            </div>

            {currentUser.phone && (
              <div className="flex items-center justify-between px-3.5 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600">
                <span className="flex items-center gap-1.5 font-semibold">
                  <Phone className="w-3.5 h-3.5 text-slate-400" />
                  شماره موبایل ثبت‌شده
                </span>
                <span className="font-mono tabular-nums text-slate-800" dir="ltr">
                  {currentUser.phone}
                </span>
              </div>
            )}
          </div>

          <div className="border-t border-slate-200 pt-4 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-extrabold text-slate-800">
                <Key className="w-3.5 h-3.5 text-indigo-600" />
                <span>{hasExistingPassword ? 'تغییر رمز عبور (اختیاری)' : 'تعیین رمز عبور حساب'}</span>
              </div>
              {!hasExistingPassword && (
                <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-lg">
                  <ShieldCheck className="w-3 h-3" />
                  تنظیم اولیه رمز
                </span>
              )}
            </div>

            {!hasExistingPassword && (
              <p className="text-[11px] text-slate-600 bg-sky-50 border border-sky-200 rounded-xl p-2.5 leading-relaxed">
                حساب شما با ورود پیامکی ساخته شده است؛ می‌توانید بدون نیاز به رمز قبلی، نام کاربری و رمز عبور دلخواه برای ورود تنظیم کنید.
              </p>
            )}

            {requiresCurrentPassword && (
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  رمز عبور فعلی (جهت تایید تغییر نام کاربری یا رمز عبور) *
                </label>
                <div className="relative">
                  <input
                    type={showCurrent ? 'text' : 'password'}
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    placeholder="رمز عبور فعلی خود را وارد کنید"
                    className="w-full rounded-xl bg-slate-50 border border-slate-300 pr-3.5 pl-10 py-2.5 text-sm text-slate-900 focus:bg-white focus:outline-none focus:border-indigo-500 shadow-2xs text-right"
                    dir="rtl"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowCurrent(!showCurrent)}
                    className="absolute left-3 top-3 text-slate-400 hover:text-slate-600 cursor-pointer"
                  >
                    {showCurrent ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  رمز عبور جدید
                </label>
                <div className="relative">
                  <input
                    ref={newPasswordInputRef}
                    type={showNew ? 'text' : 'password'}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="حداقل ۴ کاراکتر (در صورت تغییر)"
                    className="w-full rounded-xl bg-slate-50 border border-slate-300 pr-3.5 pl-10 py-2.5 text-sm text-slate-900 focus:bg-white focus:outline-none focus:border-indigo-500 shadow-2xs text-right"
                    dir="rtl"
                  />
                  <button
                    type="button"
                    onClick={() => setShowNew(!showNew)}
                    className="absolute left-3 top-3 text-slate-400 hover:text-slate-600 cursor-pointer"
                  >
                    {showNew ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  تکرار رمز عبور جدید
                </label>
                <input
                  type={showNew ? 'text' : 'password'}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="تکرار رمز عبور جدید"
                  disabled={!cleanNewPassword}
                  className="w-full rounded-xl bg-slate-50 border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:bg-white focus:outline-none focus:border-indigo-500 shadow-2xs text-right disabled:opacity-50"
                  dir="rtl"
                />
              </div>
            </div>
          </div>

          <div className="pt-2 border-t border-slate-100 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-100 transition cursor-pointer"
            >
              انصراف
            </button>
            <button
              type="submit"
              disabled={loading}
              className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-md shadow-indigo-500/20 transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{loading ? 'در حال ذخیره...' : 'ذخیره تغییرات پروفایل'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
