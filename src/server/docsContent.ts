export interface DocsRuntimeInfo {
  appVersion: string;
  nodeVersion: string;
  runtimeMode: 'production' | 'development';
  tableCount: number;
  permissionCount: number;
  workflowCount: number;
  customFormCount: number;
}

export interface DocsStackItem {
  category: string;
  name: string;
  version: string;
  role: string;
  details: string;
}

export interface DocsFileEntry {
  path: string;
  role: string;
  interactsWith: string[];
  details: string;
}

export interface DocsFileGroup {
  id: string;
  title: string;
  summary: string;
  files: DocsFileEntry[];
}

export interface DocsTableGroup {
  group: string;
  tables: Array<{ name: string; purpose: string }>;
}

export interface SystemDocumentationPayload {
  generatedAt: string;
  authorizedUser: string;
  runtime: DocsRuntimeInfo;
  overview: {
    title: string;
    summary: string;
    architecturePattern: string;
    highlights: Array<{ label: string; value: string; note: string }>;
  };
  architectureLayers: Array<{
    step: string;
    layer: string;
    title: string;
    modules: string[];
    description: string;
  }>;
  techStack: DocsStackItem[];
  fileGroups: DocsFileGroup[];
  databaseGroups: DocsTableGroup[];
  securityModel: Array<{ title: string; mechanism: string; files: string[] }>;
  coreFlows: Array<{ title: string; steps: string[] }>;
  operations: Array<{ title: string; commandOrConfig: string; description: string }>;
}

export function getSystemDocumentationData(runtime: DocsRuntimeInfo): SystemDocumentationPayload {
  return {
    generatedAt: new Date().toISOString(),
    authorizedUser: 'ghavabesh',
    runtime,
    overview: {
      title: 'سامانه کارتابل، گردش کار و فرم‌ساز سازمانی (Council Flow)',
      summary:
        'یک وب‌اپلیکیشن Full-Stack تک‌پورتی (Single-Port Monolith) با رابط کاربری React 19 به صورت RTL فارسی، بک‌اند REST API روی Express، پایگاه‌داده درون‌فرایند SQLite (ماژول بومی node:sqlite)، احراز هویت مبتنی بر توکن JWT امضاشده و پشتیبانی کامل از PWA آفلاین و اعلانات بلادرنگ (SSE).',
      architecturePattern: 'Client-Server Monolith (React SPA + Express REST API + Embedded SQLite WAL)',
      highlights: [
        {
          label: 'پورت واحد اجرا',
          value: '3000',
          note: 'در محیط توسعه Vite middleware روی Express سوار می‌شود و در محیط تولید فایل‌های dist مستقیماً سرو می‌شوند.',
        },
        {
          label: 'موتور پایگاه‌داده',
          value: 'node:sqlite (WAL)',
          note: 'بدون نیاز به سرویس دیتابیس خارجی؛ مهاجرت‌های افزایشی بدون پاک شدن داده‌های قبلی.',
        },
        {
          label: 'مدل احراز هویت',
          value: 'HS256 JWT + OTP',
          note: 'توکن ایزوله در sessionStorage هر تب مرورگر + ورود پیامکی با ثبت‌نام خودکار در گروه پیش‌فرض.',
        },
        {
          label: 'سطح دسترسی (RBAC)',
          value: 'ارث‌بری ۴ لایه',
          note: 'ترکیب سمت سازمانی، سمت در ساختار، گروه کاربری، مجوز اختصاصی کاربر و محدودسازی موردی فرم‌ها.',
        },
      ],
    },
    architectureLayers: [
      {
        step: '۰۱',
        layer: 'لایه نمایش (Frontend SPA)',
        title: 'رابط کاربری React 19 + Tailwind CSS v4',
        modules: ['index.html', 'src/main.tsx', 'src/App.tsx', 'src/components/*'],
        description:
          'تمامی صفحات، مودال‌ها، فرم‌ساز پویا، ماتریس دسترسی‌ها و بوم گردش کار در مرورگر به صورت کامپوننت‌های تابعی رندر می‌شوند. فونت Vazirmatn به‌صورت آفلاین از public/fonts بارگذاری می‌شود.',
      },
      {
        step: '۰۲',
        layer: 'لایه ارتباط و وضعیت کلاینت',
        title: 'سرویس متمرکز ApiService و ایزولاسیون نشست',
        modules: ['src/services/api.ts', 'src/utils/permissions.ts', 'src/types/index.ts'],
        description:
          'تمام درخواست‌های HTTP به مسیر /api/* با هدر Authorization: Bearer ارسال می‌شوند. نشست هر تب مرورگر در sessionStorage مجزا نگه‌داشته می‌شود تا ورود چند کاربر همزمان تداخل نداشته باشد.',
      },
      {
        step: '۰۳',
        layer: 'لایه ورودی سرور (HTTP Host)',
        title: 'Express روی پورت ۳۰۰۰ + میزبانی استاتیک / Vite',
        modules: ['server.ts', 'src/server/loadEnv.ts'],
        description:
          'نقطه شروع برنامه فایل server.ts است که محیط .env را با پشتیبانی از BOM ویندوز بارگذاری می‌کند، فایل‌های PWA در public را سرو می‌کند، روتر /api را متصل می‌کند و در حالت dev میدل‌ور Vite و در حالت production پوشه dist را با fallback کامل SPA سرو می‌کند.',
      },
      {
        step: '۰۴',
        layer: 'لایه منطق کسب‌وکار و API',
        title: 'روتر جامع REST، اعلانات زنده SSE و پیامک قاصدک',
        modules: ['src/server/routes.ts', 'src/server/jwt.ts', 'src/server/notifications.ts', 'src/server/sms.ts'],
        description:
          'بررسی امضای JWT و دسترسی‌ها در سمت سرور، موتور پیشروی گردش کار چندمرحله‌ای، مدیریت فایل‌های حجیم به صورت استریم در پوشه uploads، ارسال رویدادهای زنده از طریق Server-Sent Events و اتصال مستقیم به وب‌سرویس قاصدک.',
      },
      {
        step: '۰۵',
        layer: 'لایه ماندگاری داده (Persistence)',
        title: 'SQLite بومی با حالت WAL و جداسازی محیط Dev / Build',
        modules: ['src/server/db.ts', 'scripts/copy-db-for-build.mjs'],
        description:
          'در حالت توسعه از council.db در ریشه و در حالت production از build-data/council.db استفاده می‌شود. هنگام npm run build، در صورت نیاز اسنپ‌شات امن با VACUUM INTO ساخته می‌شود و در استقرارهای بعدی داده‌های تولید دست‌نخورده باقی می‌مانند.',
      },
    ],
    techStack: [
      {
        category: 'فریم‌ورک رابط کاربری',
        name: 'React + TypeScript',
        version: 'React 19.0.1 / TS 7.0.2',
        role: 'ساخت رابط کاربری ماژولار SPA با تایپ‌سیفتی کامل',
        details: 'تمام کامپوننت‌ها با هوک‌های استاندارد React و بررسی نوع ایستا (tsc --noEmit) پیاده‌سازی شده‌اند.',
      },
      {
        category: 'بیلد و باندلر',
        name: 'Vite + vite-plugin-pwa',
        version: 'Vite 6.4.5 / PWA 2.0.0',
        role: 'باندل سریع فرانت‌اند و تولید Service Worker و Manifest آفلاین',
        details: 'تزریق خودکار نسخه برنامه از package.json و کش کردن دارایی‌های استاتیک و فونت‌های آفلاین.',
      },
      {
        category: 'استایل و آیکون',
        name: 'Tailwind CSS v4 + Lucide + Motion',
        version: 'Tailwind 4.3.3 / Lucide 0.546',
        role: 'طراحی واکنش‌گرا و RTL فارسی با فونت آفلاین Vazirmatn',
        details: 'استفاده از @tailwindcss/vite و پالت رنگی یکدست Slate/Indigo بدون وابستگی به CDN خارجی.',
      },
      {
        category: 'سرور و API',
        name: 'Node.js + Express + tsx',
        version: 'Node 22+ / Express 4.21.2',
        role: 'اجرای سرور HTTP، میزبانی APIهای REST، استریم فایل و SSE',
        details: 'فایل server.ts مستقیماً با tsx هم در توسعه و هم در تولید (--production) اجرا می‌شود.',
      },
      {
        category: 'پایگاه‌داده',
        name: 'node:sqlite (DatabaseSync)',
        version: 'Built-in Node 22 SQLite',
        role: 'ذخیره‌سازی رابطه‌ای با ژورنال WAL و تراکنش‌های اتمیک',
        details: 'بدون نیاز به کامپایل پکیج‌های بومی C++ روی ویندوز یا لینوکس؛ سازگار با کلیدهای خارجی.',
      },
      {
        category: 'سرویس‌های ارتباطی و محیطی',
        name: 'Ghasedak SMS + dotenv',
        version: 'ghasedaksms 1.0 / dotenv 17.2',
        role: 'ارسال پیامک کد تایید و هشدارهای گردش کار + خواندن .env',
        details: 'پارس دقیق پاسخ JSON قاصدک، تایم‌اوت ۲۰ ثانیه‌ای و افزودن خودکار عبارت لغو۱۱ به انتهای پیامک‌ها.',
      },
    ],
    fileGroups: [
      {
        id: 'root-server',
        title: 'هسته اجرا، پیکربندی و بک‌اند (Root & src/server)',
        summary: 'نقطه ورود سرور، بارگذاری امن متغیرهای محیطی، دیتابیس، توکن و تمام مسیرهای API',
        files: [
          {
            path: 'server.ts',
            role: 'نقطه ورود اصلی کل سامانه (Development و Production)',
            interactsWith: ['src/server/loadEnv.ts', 'src/server/db.ts', 'src/server/routes.ts', 'vite.config.ts'],
            details: 'ترتیب اولویت پورت (--port ← .env ← process.env.PORT ← 3000) را تعیین می‌کند، فایل‌های public و پوشه dist یا Vite middleware را سرو کرده و /api را به apiRouter وصل می‌کند.',
          },
          {
            path: 'src/server/loadEnv.ts',
            role: 'بارگذاری متغیرهای .env و .env.local',
            interactsWith: ['server.ts', 'src/server/db.ts'],
            details: 'قبل از سایر ماژول‌ها اجرا می‌شود تا PORT (حتی با کاراکتر BOM ویندوز)، کلیدهای پیامک و JWT_SECRET در دسترس باشند.',
          },
          {
            path: 'src/server/db.ts',
            role: 'موتور پایگاه‌داده، ایجاد جداول، Seed اولیه و مهاجرت‌های افزایشی',
            interactsWith: ['src/server/routes.ts', 'src/server/sms.ts', 'src/server/notifications.ts'],
            details: 'تشخیص مسیر DB (council.db در dev و build-data/council.db در production)، فعال‌سازی WAL، تعریف ۳۴+ جدول و همگام‌سازی مجوزهای فرم‌های اختصاصی.',
          },
          {
            path: 'src/server/routes.ts',
            role: 'لایه REST API و قوانین دسترسی سمت سرور',
            interactsWith: ['src/server/db.ts', 'src/server/jwt.ts', 'src/server/sms.ts', 'src/server/notifications.ts', 'src/server/docsContent.ts'],
            details: 'تمامی اندپوینت‌های کاربران، سمت‌ها، گروه‌ها، ساختارها، گردش کار، پروژه‌ها، فرم‌ساز، چت، تنظیمات، آپلود استریم و /api/docs را مدیریت می‌کند.',
          },
          {
            path: 'src/server/jwt.ts',
            role: 'امضا و اعتبارسنجی توکن HS256 JWT بدون وابستگی خارجی',
            interactsWith: ['src/server/routes.ts'],
            details: 'از crypto.createHmac و timingSafeEqual استفاده می‌کند و در نبود JWT_SECRET محیطی از کلید تصادفی امن در حافظه بهره می‌برد.',
          },
          {
            path: 'src/server/sms.ts',
            role: 'کلاینت درگاه پیامک قاصدک، موتور شروط رویداد و مدیریت Timeout',
            interactsWith: ['src/server/db.ts', 'src/server/routes.ts'],
            details: 'اعتبارسنجی دقیق خروجی قاصدک (result.code، messageids، isSuccess، خطا و تایم‌اوت ۲۰ ثانیه)، ثبت لاگ و افزودن خودکار لغو۱۱.',
          },
          {
            path: 'src/server/notifications.ts',
            role: 'دیس‌پچر اعلانات درون‌برنامه‌ای و استریم زنده SSE',
            interactsWith: ['src/server/db.ts', 'src/server/routes.ts'],
            details: 'کانال زنده /api/notifications/stream را برای کاربران آنلاین نگه می‌دارد و هنگام ارجاع گردش کار اعلان فوری می‌فرستد.',
          },
          {
            path: 'src/server/docsContent.ts',
            role: 'تامین‌کننده داده ساختاریافته مستندات فنی (/api/docs)',
            interactsWith: ['src/server/routes.ts'],
            details: 'ساختار فنی سامانه را با اطلاعات زنده زمان اجرا ترکیب کرده و منحصراً پس از احراز کاربر ghavabesh ارسال می‌کند.',
          },
        ],
      },
      {
        id: 'client-core',
        title: 'هسته فرانت‌اند، سرویس ارتباطی و ابزارهای کمکی (src/)',
        summary: 'هماهنگ‌کننده کل وضعیت برنامه، مسیریابی تب‌ها و توابع اشتراکی',
        files: [
          {
            path: 'src/App.tsx',
            role: 'کامپوننت ریشه (Root Shell)، مدیریت نشست، بارگذاری داده و روتینگ تب‌ها',
            interactsWith: ['src/services/api.ts', 'src/components/Sidebar.tsx', 'src/components/Header.tsx', 'src/utils/permissions.ts', 'src/components/*'],
            details: 'وضعیت کاربر جاری، همگام‌سازی خودکار مجوزها روی فوکوس پنجره، شنود مسیرهای مخفی (/docs و /testsms)، اتصال SSE اعلانات و نمایش مودال‌های مشترک را کنترل می‌کند.',
          },
          {
            path: 'src/services/api.ts',
            role: 'کلاینت متمرکز ارتباط با تمام اندپوینت‌های /api/*',
            interactsWith: ['src/App.tsx', 'src/components/*', 'src/types/index.ts'],
            details: 'نگهداری توکن و اطلاعات کاربر در sessionStorage (ایزوله به ازای هر تب)، افزودن هدر Bearer و متدهای تایپ‌شده برای کل سامانه.',
          },
          {
            path: 'src/utils/permissions.ts',
            role: 'توابع بررسی دسترسی در سمت کلاینت (hasPerm / Specific Forms)',
            interactsWith: ['src/App.tsx', 'src/components/Sidebar.tsx', 'src/components/FormsWorkspace.tsx', 'src/components/SingleFormWorkspace.tsx'],
            details: 'مجوزهای صریح (EXPLICIT_ONLY_PERMISSIONS)، دسترسی تب فرم‌ها و استخراج شناسه فرم‌های اختصاصی (form_access.*) را پیاده‌سازی می‌کند.',
          },
          {
            path: 'src/utils/workflowActions.ts',
            role: 'نگاشت اکشن‌های مراحل گردش کار و برچسب‌های فارسی',
            interactsWith: ['src/components/WorkflowTransitionModal.tsx', 'src/components/WorkflowManager.tsx'],
            details: 'اکشن‌های تایید، رد، نیازمند اصلاح و بازگشت به ثبت‌کننده را یکسان‌سازی می‌کند.',
          },
          {
            path: 'src/utils/formatters.ts',
            role: 'فرمت مبالغ ریال/تومان، تاریخ و بررسی انقضای مهلت',
            interactsWith: ['src/components/ProjectCard.tsx', 'src/components/SingleFormWorkspace.tsx', 'src/server/routes.ts'],
            details: 'به صورت مشترک در فرانت‌اند و بک‌اند برای محاسبه مهلت پروژه استفاده می‌شود.',
          },
          {
            path: 'src/types/index.ts',
            role: 'تعریف تمامی اینترفیس‌ها و تایپ‌های TypeScript سامانه',
            interactsWith: ['src/services/api.ts', 'src/App.tsx', 'src/components/*'],
            details: 'قرارداد داده بین سرور و کلاینت شامل User، Project، CustomForm، Workflow، ProjectStructure و DynamicField.',
          },
        ],
      },
      {
        id: 'ui-workspace',
        title: 'کامپوننت‌های ناوبری، پروفایل، کارتابل و مستندات',
        summary: 'پوسته داشبورد، هدر، سایدبار، احراز هویت و کارت‌های پرونده',
        files: [
          {
            path: 'src/components/Sidebar.tsx',
            role: 'منوی ناوبری راست (RTL)، نمایش فرم‌های اختصاصی و نسخه برنامه',
            interactsWith: ['src/App.tsx', 'src/utils/permissions.ts'],
            details: 'تب‌های مجاز بر اساس مجوزهای کاربر و لیست فرم‌های فعال اختصاصی را مستقیماً در سایدبار می‌چیند.',
          },
          {
            path: 'src/components/Header.tsx',
            role: 'نوار بالای صفحه، اعلان‌های Push و دسترسی به ویرایش پروفایل',
            interactsWith: ['src/App.tsx', 'src/components/UserProfileModal.tsx'],
            details: 'عنوان پویای هر بخش، زنگوله اعلانات زنده و دکمه باز کردن مودال پروفایل کاربر را نمایش می‌دهد.',
          },
          {
            path: 'src/components/LoginModal.tsx',
            role: 'ورود با نام کاربری، ورود/ثبت‌نام با موبایل (OTP) و بازیابی رمز',
            interactsWith: ['src/services/api.ts', 'src/App.tsx'],
            details: 'بر اساس تنظیمات auth_login_mode یکی از حالت‌های یوزرنیم، موبایل یا هر دو را فعال می‌کند.',
          },
          {
            path: 'src/components/UserProfileModal.tsx',
            role: 'ویرایش مشخصات فردی، نام کاربری و تنظیم/تغییر رمز توسط خود کاربر',
            interactsWith: ['src/components/Header.tsx', 'src/services/api.ts'],
            details: 'برای کاربران ثبت‌نام‌شده با موبایل اجازه تعیین اولین نام کاربری و رمز عبور بدون رمز قبلی را می‌دهد.',
          },
          {
            path: 'src/components/ProjectCard.tsx',
            role: 'کارت جامع نمایش پروژه یا فرم ثبت‌شده، فایل‌ها، رای‌ها و گردش کار',
            interactsWith: ['src/components/ProjectAttachments.tsx', 'src/components/VotingModal.tsx', 'src/components/WorkflowTransitionModal.tsx'],
            details: 'بر اساس viewContext (کارتابل، فهرست کل یا فرم اختصاصی) دکمه‌های ویرایش، حذف، ارجاع و رای را کنترل می‌کند.',
          },
          {
            path: 'src/components/DocsView.tsx',
            role: 'صفحه مستندات فنی مسیر /docs (اختصاصی کاربر ghavabesh)',
            interactsWith: ['src/App.tsx', 'src/services/api.ts'],
            details: 'جستجوی زنده، تب‌های موضوعی، دیاگرام لایه‌های معماری و نقشه کامل فایل‌ها را نمایش می‌دهد.',
          },
        ],
      },
      {
        id: 'ui-engines',
        title: 'ماژول‌های فرم‌ساز، گردش کار، ساختار سازمانی و دسترسی‌ها',
        summary: 'موتورهای طراحی پویا، چارت درختی و تنظیمات سامانه',
        files: [
          {
            path: 'src/components/FormsWorkspace.tsx',
            role: 'محیط مدیریت فرم‌ساز، طراحی فیلدها و تب ثبت/مشاهده فرم‌ها',
            interactsWith: ['src/components/FormSubmissionModal.tsx', 'src/components/DynamicFormFieldInput.tsx', 'src/components/ProjectCard.tsx'],
            details: 'ساخت/ویرایش/کپی فرم‌ها با فیلدهای متنوع، تیک «دارای واحد سنجش»، اتصال به گردش کار و تنظیم نمایش پیوست.',
          },
          {
            path: 'src/components/SingleFormWorkspace.tsx',
            role: 'نمای اختصاصی هر فرم در سایدبار (حالت ثبت مستقیم یا مشاهده ثبت‌های خود/همه)',
            interactsWith: ['src/components/FormSubmissionModal.tsx', 'src/components/ProjectCard.tsx', 'src/utils/permissions.ts'],
            details: 'اگر کاربر فقط forms.submit داشته باشد فرم پرکردن مستقیم نمایش داده می‌شود؛ با forms.view لیست ثبت‌های خودش را می‌بیند.',
          },
          {
            path: 'src/components/WorkflowManager.tsx',
            role: 'طراحی گردش کار چندمرحله‌ای، کپی با تغییر نام اجباری و رهگیری',
            interactsWith: ['src/components/BpmnWorkflowCanvas.tsx', 'src/components/WorkflowTrackingView.tsx'],
            details: 'پشتیبانی از حالت تایید اکثریت/اجماع، مرحله ثبت‌کننده (CREATOR)، گام‌های موازی و کپی کامل مراحل.',
          },
          {
            path: 'src/components/ProjectStructuresManager.tsx',
            role: 'مدیریت ساختارهای سازمانی درختی، اعضا و کپی ساختار',
            interactsWith: ['src/components/PermissionsTreeModal.tsx', 'src/components/OrgHierarchyChart.tsx'],
            details: 'تعریف ساختارهای مستقل (مالی، ماموریت و...) و اعطای دسترسی جداگانه به هر سمت در هر ساختار.',
          },
          {
            path: 'src/components/PermissionsTreeModal.tsx',
            role: 'ماتریس درختی دسترسی‌ها برای کاربر، گروه، سمت و سمت در ساختار',
            interactsWith: ['src/components/UsersPositionsManager.tsx', 'src/components/ProjectStructuresManager.tsx'],
            details: 'نمایش مجوزهای ارث‌بری‌شده با قفل سبز، مجوزهای اختصاصی کاربر، دسترسی‌های فرم‌ساز و دسترسی موردی به فرم‌های خاص.',
          },
          {
            path: 'src/components/UsersPositionsManager.tsx',
            role: 'مدیریت کاربران، گروه‌های کاربری و سمت‌ها + تنظیم گروه ثبت‌نام پیش‌فرض',
            interactsWith: ['src/components/PermissionsTreeModal.tsx', 'src/components/OrgHierarchyChart.tsx'],
            details: 'تخصیص گروه، ویرایش اطلاعات کاربر، بررسی درخواست‌های بازیابی رمز و باز کردن ماتریس دسترسی.',
          },
          {
            path: 'src/components/SystemSettingsView.tsx',
            role: 'تنظیمات برندینگ، حالت ورود، گروه ثبت‌نام پیش‌فرض و موتور پیامک قاصدک',
            interactsWith: ['src/components/SmsTestLab.tsx', 'src/services/api.ts'],
            details: 'پیکربندی درگاه قاصدک، قوانین پیامک خودکار رویدادها و ثبت‌نام خودکار کاربران موبایلی در گروه انتخابی.',
          },
        ],
      },
      {
        id: 'build-deploy',
        title: 'اسکریپت‌ها، PWA و فایل‌های استقرار (scripts & root)',
        summary: 'بیلد تولید، محافظت از دیتابیس، IIS و PM2',
        files: [
          {
            path: 'vite.config.ts',
            role: 'تنظیمات Vite، Tailwind، PWA و تزریق نسخه __APP_VERSION__',
            interactsWith: ['package.json', 'server.ts', 'src/components/Sidebar.tsx'],
            details: 'نسخه را از package.json می‌خواند، HMR را در محیط پروکسی غیرفعال می‌کند و Service Worker تولید می‌کند.',
          },
          {
            path: 'scripts/copy-db-for-build.mjs',
            role: 'کپی ایمن دیتابیس پس از vite build در پوشه build-data',
            interactsWith: ['package.json', 'src/server/db.ts'],
            details: 'فقط اگر build-data/council.db وجود نداشته باشد از council.db کپی امن می‌گیرد تا داده‌های تولید هرگز بازنویسی نشوند.',
          },
          {
            path: 'ecosystem.config.cjs',
            role: 'پیکربندی PM2 برای اجرای پایدار سرور در تولید',
            interactsWith: ['server.ts'],
            details: 'اجرای server.ts --production با متغیر NODE_ENV=production و راه‌اندازی مجدد خودکار.',
          },
          {
            path: 'web.config',
            role: 'تنظیمات Reverse Proxy برای IIS ویندوز به پورت ۳۰۰۰',
            interactsWith: ['server.ts'],
            details: 'هدایت تمام درخواست‌ها به http://127.0.0.1:3000 و افزایش سقف آپلود تا ۱۰ گیگابایت.',
          },
        ],
      },
    ],
    databaseGroups: [
      {
        group: 'هویت، سازمان و ماتریس دسترسی (RBAC)',
        tables: [
          { name: 'users', purpose: 'حساب کاربران، نقش (ADMIN/COUNCIL)، رمز/وضعیت hasSetPassword و سمت پیش‌فرض' },
          { name: 'positions', purpose: 'کتابخانه سمت‌های سازمانی با ساختار درختی (parentId)' },
          { name: 'project_structures', purpose: 'ساختارهای سازمانی مجزا برای هر فرایند' },
          { name: 'structure_positions / structure_position_users', purpose: 'درخت سمت‌ها داخل هر ساختار و انتصاب کاربران به آن‌ها' },
          { name: 'user_groups / user_group_members', purpose: 'گروه‌های کاربری و عضویت کاربران (شامل عضویت خودکار ثبت‌نام جدید)' },
          { name: 'permissions', purpose: 'کاتالوگ کامل کد مجوزها (شامل مجوزهای داینامیک form_access.*)' },
          { name: 'position_permissions / structure_position_permissions / group_permissions / user_permissions', purpose: 'جدول‌های اتصال مجوز در ۴ لایه ارث‌بری' },
        ],
      },
      {
        group: 'پروژه‌ها، فرم‌ساز و گردش کار',
        tables: [
          { name: 'projects', purpose: 'نگهداری پرونده پروژه‌ها و همچنین فرم‌های ثبت‌شده (با تفکیک recordKind = PROJECT | FORM)' },
          { name: 'custom_forms', purpose: 'تعاریف فرم‌ساز شامل فیلدها (fieldsJson)، گردش کار پیش‌فرض و تنظیمات نمایش' },
          { name: 'workflows / workflow_steps', purpose: 'الگوهای گردش کار، ترتیب مراحل، سمت‌ها/کاربران هدف و حالت رای‌گیری' },
          { name: 'workflow_step_approvals / workflow_logs', purpose: 'ثبت رای هر اقدام‌کننده در هر مرحله و تاریخچه کامل ارجاعات' },
          { name: 'votes / project_attachments / messages', purpose: 'آرای شورا، پیوست‌های استریمی پرونده و گفتگوهای متنی' },
        ],
      },
      {
        group: 'فیلدهای پویا، موجودیت‌ها، پیامک و تنظیمات',
        tables: [
          { name: 'project_types / dynamic_fields / project_type_fields', purpose: 'انواع پروژه و فیلدهای سفارشی اختصاصی' },
          { name: 'custom_entities / custom_entity_records / field_files', purpose: 'موجودیت‌های پایه (مثلاً لیست واحدها یا کالاها) و فایل‌های فیلدها' },
          { name: 'sms_rules / sms_logs / mobile_otp_codes', purpose: 'شروط ارسال خودکار پیامک، تاریخچه پاسخ قاصدک و کدهای یکبار مصرف OTP' },
          { name: 'user_notifications / password_reset_requests / system_settings', purpose: 'اعلانات بلادرنگ، کارتابل فراموشی رمز و تنظیمات کلیدی سامانه' },
        ],
      },
    ],
    securityModel: [
      {
        title: 'ایزولاسیون نشست در هر تب مرورگر',
        mechanism:
          'توکن JWT و اطلاعات نشست کاربر فقط در sessionStorage ذخیره می‌شود (و کلیدهای قدیمی localStorage پاکسازی می‌شوند) تا باز کردن دو کاربر متفاوت در دو تب مجزا هرگز باعث تداخل نشست نشود.',
        files: ['src/services/api.ts', 'src/App.tsx'],
      },
      {
        title: 'ارث‌بری چندلایه و تفکیک دسترسی فرم‌ها',
        mechanism:
          'در سمت سرور (getUserPermissionsList) مجوزهای سمت سازمانی، سمت‌های درون ساختارها، گروه‌های کاربری و مجوزهای اختصاصی کاربر با هم تجمیع می‌شوند. برای فرم‌ها، مجوزهای forms.view (فقط ثبت‌های خودش)، forms.view_all، forms.submit، forms.create، forms.cartable_approve و form_access.<id> به‌صورت مستقل کنترل می‌شوند.',
        files: ['src/server/routes.ts', 'src/utils/permissions.ts', 'src/components/PermissionsTreeModal.tsx'],
      },
      {
        title: 'محافظت اختصاصی مسیر مستندات (/docs و /api/docs)',
        mechanism:
          'اندپوینت /api/docs در سمت سرور علاوه بر بررسی JWT معتبر، نام کاربری احرازشده را به‌صورت دقیق با ghavabesh تطبیق می‌دهد و برای سایر کاربران خطای ۴۰۳ برمی‌گرداند. در کلاینت نیز پیش از درخواست داده، دسترسی بررسی می‌شود.',
        files: ['src/server/routes.ts', 'src/components/DocsView.tsx', 'src/App.tsx'],
      },
    ],
    coreFlows: [
      {
        title: 'چرخه‌عمر ثبت و گردش فرم اختصاصی',
        steps: [
          'طراحی فرم در FormsWorkspace و ذخیره در جدول custom_forms همراه با ساخت خودکار مجوز form_access.<formId>.',
          'نمایش مستقیم فرم مجاز در Sidebar برای کاربر؛ در حالت forms.submit بدون forms.view فقط فرم ثبت مستقیم نمایش داده می‌شود.',
          'با ثبت فرم (POST /api/form-submissions)، رکورد در projects با recordKind="FORM" ذخیره و وارد گام اول گردش کار می‌شود.',
          'ارسال اعلان لحظه‌ای (SSE) و پیامک با پاورقی خودکار «لغو۱۱» برای اقدام‌کنندگان گام جاری.',
        ],
      },
      {
        title: 'ورود موبایلی (OTP) و عضویت خودکار در گروه پیش‌فرض',
        steps: [
          'بررسی تنظیم auth_login_mode جهت نمایش فرم یوزرنیم، موبایل یا هر دو در LoginModal.',
          'ارسال کد یکبارمصرف از طریق ghasedak با ارزیابی دقیق JSON پاسخ و مدیریت تایم‌اوت ۲۰ ثانیه‌ای.',
          'در صورت جدید بودن شماره موبایل، ساخت خودکار حساب با پرچم hasSetPassword=0 و افزودن اتوماتیک به گروه default_registration_group_id.',
        ],
      },
    ],
    operations: [
      {
        title: 'اجرا در محیط توسعه (Development)',
        commandOrConfig: 'npm run dev (tsx server.ts)',
        description: 'سرور Express روی پورت ۳۰۰۰ به همراه Vite SPA middleware اجرا شده و به council.db متصل می‌شود.',
      },
      {
        title: 'ساخت نسخه تولید بدون حذف دیتابیس (Build)',
        commandOrConfig: 'npm run build',
        description: 'ابتدا پوشه dist توسط Vite ساخته می‌شود و سپس اسکریپت copy-db-for-build.mjs تنها در صورت نبود دیتابیس تولید، کپی ایمن می‌گیرد.',
      },
      {
        title: 'اجرا در تولید و پشت IIS / PM2',
        commandOrConfig: 'npm start (tsx server.ts --production) / ecosystem.config.cjs / web.config',
        description: 'استقرار پشت Reverse Proxy ویندوز IIS روی پورت ۳۰۰۰ با پشتیبانی از فایل‌های استریمی حجیم.',
      },
    ],
  };
}
