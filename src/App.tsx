import React, { useState, useEffect, useRef, useCallback } from 'react';
import { User, Project, DynamicField, ProjectType, CustomEntity, CustomForm, Position, DashboardStats, ProjectStructure, Workflow, PasswordResetRequest, PublicSettings, UserNotification } from './types';
import { api } from './services/api';
import { Sidebar, AppTabKey } from './components/Sidebar';
import { Header } from './components/Header';
import { ProjectCard } from './components/ProjectCard';
import { VotingModal } from './components/VotingModal';
import { WorkflowTransitionModal } from './components/WorkflowTransitionModal';
import { CreateProjectModal } from './components/CreateProjectModal';
import { FormSubmissionModal } from './components/FormSubmissionModal';
import { FormsWorkspace } from './components/FormsWorkspace';
import { SingleFormWorkspace } from './components/SingleFormWorkspace';
import { DynamicFieldsManager } from './components/DynamicFieldsManager';
import { ProjectStructuresManager } from './components/ProjectStructuresManager';
import { WorkflowManager } from './components/WorkflowManager';
import { UsersPositionsManager } from './components/UsersPositionsManager';
import { OrgHierarchyChart } from './components/OrgHierarchyChart';
import { CouncilChat } from './components/CouncilChat';
import { StatsView } from './components/StatsView';
import { SystemSettingsView } from './components/SystemSettingsView';
import { SmsTestLab } from './components/SmsTestLab';
import { DocsView } from './components/DocsView';
import { LoginModal } from './components/LoginModal';
import { OfflineIndicator } from './pwa/PWAComponents';
import { CARTABLE_TAB_PERMISSIONS, hasAnyPerm, hasFormsTabAccess, hasPerm } from './utils/permissions';
import { 
  Plus, 
  Layers, 
  Search, 
  RefreshCw,
  Key,
  Check,
  Clock,
  Phone,
  CheckCircle2,
  Sparkles,
  FolderKanban,
  Bell,
  BellRing,
  X,
  ExternalLink,
  Info,
  AlertTriangle,
  AlertCircle
} from 'lucide-react';

export default function App() {
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  // Branding (Custom Title, Subtitle, and Custom Logo in Sidebar & Login)
  const [branding, setBranding] = useState<PublicSettings>({
    login_title: 'شورای تولید و ارزیابی',
    login_subtitle: 'سامانه جامع کارتابل مصوبات و مدیریت طرح‌ها',
    login_logo_url: null,
  });

  // App Data
  const [projects, setProjects] = useState<Project[]>([]);
  const [allProjects, setAllProjects] = useState<Project[]>([]);
  const [customForms, setCustomForms] = useState<CustomForm[]>([]);
  const [formSubmissions, setFormSubmissions] = useState<Project[]>([]);
  const [dynamicFields, setDynamicFields] = useState<DynamicField[]>([]);
  const [projectTypes, setProjectTypes] = useState<ProjectType[]>([]);
  const [customEntities, setCustomEntities] = useState<CustomEntity[]>([]);
  const [projectStructures, setProjectStructures] = useState<ProjectStructure[]>([]);
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [positions, setPositions] = useState<Position[]>([]);
  const [stats, setStats] = useState<DashboardStats | null>(null);

  // Password Reset Requests (کارتابل فراموشی رمز مدیر)
  const [resetRequests, setResetRequests] = useState<PasswordResetRequest[]>([]);
  const [cartablePasswordInputs, setCartablePasswordInputs] = useState<{ [key: string]: string }>({});
  const [cartableResetLoading, setCartableResetLoading] = useState(false);
  const [cartableFeedbackMsg, setCartableFeedbackMsg] = useState('');

  // Navigation & Filters
  const [activeTab, setActiveTab] = useState<AppTabKey>('projects');
  const [selectedFormId, setSelectedFormId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'MY_TURN' | 'PENDING_MY_VOTE' | 'APPROVED' | 'NEEDS_REVISION' | 'REJECTED'>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [listStatusFilter, setListStatusFilter] = useState<'ALL' | 'MY_TURN' | 'IN_REVIEW' | 'APPROVED' | 'NEEDS_REVISION' | 'REJECTED'>('ALL');
  const [listSearchQuery, setListSearchQuery] = useState('');

  // Modals
  const [votingProject, setVotingProject] = useState<Project | null>(null);
  const [workflowProject, setWorkflowProject] = useState<Project | null>(null);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [editingProject, setEditingProject] = useState<Project | null>(null);
  const [viewingFormSubmission, setViewingFormSubmission] = useState<Project | null>(null);
  const [editingFormSubmission, setEditingFormSubmission] = useState<Project | null>(null);
  const [expandedProjectIds, setExpandedProjectIds] = useState<Record<string, boolean>>({});
  const [expandedListProjectIds, setExpandedListProjectIds] = useState<Record<string, boolean>>({});

  const [loading, setLoading] = useState(false);

  // Notifications & Real-Time Push Alerts
  const [notifications, setNotifications] = useState<UserNotification[]>([]);
  const [toastNotifs, setToastNotifs] = useState<UserNotification[]>([]);
  const [pushPermission, setPushPermission] = useState<NotificationPermission | 'unsupported'>(() =>
    typeof window !== 'undefined' && 'Notification' in window ? window.Notification.permission : 'unsupported'
  );
  const shownNativeIdsRef = useRef<Set<string>>(new Set());
  const projectsRef = useRef<Project[]>([]);
  const allProjectsRef = useRef<Project[]>([]);

  useEffect(() => {
    projectsRef.current = projects;
  }, [projects]);

  useEffect(() => {
    allProjectsRef.current = allProjects;
  }, [allProjects]);

  // Check login on mount with tab/window-isolated session
  useEffect(() => {
    // Purge legacy localStorage tokens so new/private windows always show login screen
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem('council_jwt_token');
      localStorage.removeItem('council_jwt_user');
      localStorage.removeItem('council_token');
      localStorage.removeItem('council_user');
    }

    const token = api.getToken();
    const storedUser = api.getStoredUser();

    if (token) {
      if (storedUser) {
        setCurrentUser(storedUser);
      }
      // Validate token with backend using JWT
      api.getMe()
        .then((user) => {
          setCurrentUser(user);
        })
        .catch(() => {
          api.logout();
          setCurrentUser(null);
        })
        .finally(() => {
          setAuthChecked(true);
        });
    } else {
      // If no valid session in this tab/window, show Login modal cleanly (never auto-login)
      setCurrentUser(null);
      setAuthChecked(true);
    }
  }, []);

  // Sync branding on mount & listen to live updates from Settings
  useEffect(() => {
    const fetchBranding = () => {
      api.getPublicSettings().then((res) => {
        if (res) {
          setBranding(res);
          if (res.login_title) {
            document.title = `${res.login_title} | سامانه کارتابل و مصوبات`;
          }
        }
      }).catch(() => {});
    };

    fetchBranding();

    const handleBrandingLiveUpdate = (e: any) => {
      if (e.detail) {
        setBranding((prev) => ({ ...prev, ...e.detail }));
        if (e.detail.login_title) {
          document.title = `${e.detail.login_title} | سامانه کارتابل و مصوبات`;
        }
      } else {
        fetchBranding();
      }
    };

    window.addEventListener('council_branding_updated', handleBrandingLiveUpdate);
    return () => window.removeEventListener('council_branding_updated', handleBrandingLiveUpdate);
  }, []);

  // Secret URL routing for /testsms and /docs
  useEffect(() => {
    const checkSecretRoute = () => {
      const path = window.location.pathname.toLowerCase();
      const hash = window.location.hash.toLowerCase();
      if (path === '/testsms' || path === '/testsms/' || hash === '#testsms' || hash === '#/testsms') {
        setActiveTab('smstest');
      } else if (path === '/docs' || path === '/docs/' || hash === '#docs' || hash === '#/docs') {
        setActiveTab('docs');
      }
    };

    checkSecretRoute();
    window.addEventListener('popstate', checkSecretRoute);
    window.addEventListener('hashchange', checkSecretRoute);
    return () => {
      window.removeEventListener('popstate', checkSecretRoute);
      window.removeEventListener('hashchange', checkSecretRoute);
    };
  }, []);

  // Targeted lightweight refreshes to keep assignments/edits instantaneous without reloading all 9 endpoints
  const refreshStructuresData = async () => {
    if (!currentUser) return;
    try {
      const [structs, pos] = await Promise.all([
        api.getProjectStructures().catch(() => null),
        api.getPositions().catch(() => null),
      ]);
      if (structs) setProjectStructures(structs);
      if (pos) setPositions(pos);
    } catch (err) {
      console.error('Error refreshing structures:', err);
    }
  };

  const refreshOrgAndUsersData = async () => {
    if (!currentUser) return;
    try {
      const [usrs, pos, structs, me] = await Promise.all([
        api.getUsers().catch(() => null),
        api.getPositions().catch(() => null),
        api.getProjectStructures().catch(() => null),
        api.getMe().catch(() => null),
      ]);
      if (usrs) setUsers(usrs);
      if (pos) setPositions(pos);
      if (structs) setProjectStructures(structs);
      if (me) {
        const oldPerms = JSON.stringify(currentUser.permissions || []);
        const newPerms = JSON.stringify(me.permissions || []);
        if (
          me.id !== currentUser.id ||
          me.role !== currentUser.role ||
          me.name !== currentUser.name ||
          me.positionId !== currentUser.positionId ||
          oldPerms !== newPerms
        ) {
          setCurrentUser(me);
        }
      }
    } catch (err) {
      console.error('Error refreshing org/users:', err);
    }
  };

  const refreshWorkflowsData = async () => {
    if (!currentUser) return;
    try {
      const canSeeList = hasPerm(currentUser, 'project_list.view');
      const [wfs, prjs, allPrjs] = await Promise.all([
        api.getWorkflows().catch(() => null),
        api.getProjects('cartable').catch(() => null),
        canSeeList ? api.getProjects('all').catch(() => null) : Promise.resolve(null),
      ]);
      if (wfs) setWorkflows(wfs);
      if (prjs) setProjects(prjs);
      if (allPrjs) setAllProjects(allPrjs);
    } catch (err) {
      console.error('Error refreshing workflows:', err);
    }
  };

  const refreshDynamicFieldsData = async () => {
    if (!currentUser) return;
    try {
      const [flds, pTypes, ents] = await Promise.all([
        api.getDynamicFields().catch(() => null),
        api.getProjectTypes().catch(() => null),
        api.getEntities().catch(() => null),
      ]);
      if (flds) setDynamicFields(flds);
      if (pTypes) setProjectTypes(pTypes);
      if (ents) setCustomEntities(ents);
    } catch (err) {
      console.error('Error refreshing dynamic fields:', err);
    }
  };

  // Fetch all council data
  const refreshData = async () => {
    if (!currentUser) return;
    setLoading(true);
    try {
      const canHandleResets = hasPerm(currentUser, 'system.users.edit');
      const canSeeProjectList = hasPerm(currentUser, 'project_list.view');
      const canAccessForms = hasFormsTabAccess(currentUser);
      const fetchResetsPromise = canHandleResets
        ? api.getPasswordResetRequests().catch(() => [])
        : Promise.resolve([]);

      const [prjs, allPrjs, frms, frmSubs, flds, pTypes, ents, structs, usrs, pos, st, wfs, me, resets] = await Promise.all([
        api.getProjects('cartable').catch(() => []),
        canSeeProjectList ? api.getProjects('all').catch(() => []) : Promise.resolve([]),
        canAccessForms ? api.getForms().catch(() => []) : Promise.resolve([]),
        canAccessForms ? api.getFormSubmissions().catch(() => []) : Promise.resolve([]),
        api.getDynamicFields().catch(() => []),
        api.getProjectTypes().catch(() => []),
        api.getEntities().catch(() => []),
        api.getProjectStructures().catch(() => []),
        api.getUsers().catch(() => []),
        api.getPositions().catch(() => []),
        api.getDashboardStats().catch(() => null),
        api.getWorkflows().catch(() => []),
        api.getMe().catch(() => null),
        fetchResetsPromise,
      ]);
      setProjects(prjs);
      setAllProjects(allPrjs);
      setCustomForms(frms);
      setFormSubmissions(frmSubs);
      setDynamicFields(flds);
      setProjectTypes(pTypes);
      setCustomEntities(ents);
      setProjectStructures(structs);
      setUsers(usrs);
      setPositions(pos);
      setStats(st);
      setWorkflows(wfs);
      setResetRequests(resets || []);
      if (me) {
        const oldPerms = JSON.stringify(currentUser.permissions || []);
        const newPerms = JSON.stringify(me.permissions || []);
        if (
          me.id !== currentUser.id ||
          me.role !== currentUser.role ||
          me.name !== currentUser.name ||
          me.positionId !== currentUser.positionId ||
          oldPerms !== newPerms
        ) {
          setCurrentUser(me);
        }
      }
    } catch (err) {
      console.error('Error refreshing data:', err);
    } finally {
      setLoading(false);
    }
  };

  const refreshResetRequests = async () => {
    if (!hasPerm(currentUser, 'system.users.edit')) return;
    try {
      const reqs = await api.getPasswordResetRequests();
      setResetRequests(reqs);
    } catch (err) {
      console.error('Error fetching reset requests:', err);
    }
  };

  // Quick resolve password reset request directly in Admin Cartable
  const handleResolveResetInCartable = async (req: PasswordResetRequest, action: 'APPROVE' | 'REJECT') => {
    const pass = cartablePasswordInputs[req.id]?.trim() || `pass${Math.floor(1000 + Math.random() * 9000)}`;
    if (action === 'APPROVE' && pass.length < 4) {
      alert('رمز عبور جدید باید حداقل ۴ کاراکتر باشد.');
      return;
    }

    setCartableResetLoading(true);
    setCartableFeedbackMsg('');
    try {
      const res = await api.resolvePasswordResetRequest(req.id, action, action === 'APPROVE' ? pass : undefined);
      setCartableFeedbackMsg(res.message);
      await refreshResetRequests();
    } catch (err: any) {
      alert(err.message || 'خطا در رسیدگی به درخواست تغییر رمز');
    } finally {
      setCartableResetLoading(false);
    }
  };

  const openProjectById = useCallback(async (projectId?: string | null) => {
    if (!projectId) return;
    const cached =
      projectsRef.current.find((p) => p.id === projectId) ||
      allProjectsRef.current.find((p) => p.id === projectId);
    if (cached) {
      setWorkflowProject(cached);
      return;
    }
    try {
      const fetched = await api.getProjectById(projectId);
      if (fetched) setWorkflowProject(fetched);
    } catch (err) {
      console.error('Error opening project from notification:', err);
    }
  }, []);

  const showNativePush = useCallback(async (n: UserNotification) => {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    if (window.Notification.permission !== 'granted') return;
    if (shownNativeIdsRef.current.has(n.id)) return;
    shownNativeIdsRef.current.add(n.id);

    try {
      if ('serviceWorker' in navigator) {
        const reg = await navigator.serviceWorker.getRegistration();
        if (reg) {
          await reg.showNotification(n.title, {
            body: n.message,
            icon: '/icon-192.png',
            tag: `council-notif-${n.id}`,
            data: { projectId: n.projectId || null, notificationId: n.id },
          });
          api.markPushNotificationsDelivered([n.id]).catch(() => {});
          return;
        }
      }
      const nativeNotif = new window.Notification(n.title, {
        body: n.message,
        tag: `council-notif-${n.id}`,
      });
      nativeNotif.onclick = () => {
        window.focus();
        if (n.projectId) {
          openProjectById(n.projectId);
        }
        nativeNotif.close();
      };
      api.markPushNotificationsDelivered([n.id]).catch(() => {});
    } catch {
      // Fallback safely if OS notification is blocked
    }
  }, [openProjectById]);

  const requestPushPermission = async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      setPushPermission('unsupported');
      return;
    }
    try {
      const result = await window.Notification.requestPermission();
      setPushPermission(result);
    } catch {
      // Ignore permission prompt errors
    }
  };

  const handleMarkNotificationRead = useCallback((id: string) => {
    setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, isRead: true } : n)));
    api.markNotificationRead(id).catch(() => {});
  }, []);

  const handleMarkAllNotificationsRead = useCallback(() => {
    setNotifications((prev) =>
      prev.map((n) => (n.channel === 'PUSH' ? { ...n, isRead: true } : n))
    );
    api.markAllNotificationsRead().catch(() => {});
  }, []);

  const handleDismissNotification = useCallback((id: string) => {
    setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, isDismissed: true, isRead: true } : n)));
    setToastNotifs((prev) => prev.filter((n) => n.id !== id));
    api.dismissNotification(id).catch(() => {});
  }, []);

  const handleOpenNotificationProject = useCallback((notif: UserNotification) => {
    if (!notif.isRead) {
      handleMarkNotificationRead(notif.id);
    }
    if (notif.projectId) {
      openProjectById(notif.projectId);
    }
  }, [handleMarkNotificationRead, openProjectById]);

  useEffect(() => {
    if (currentUser?.id) {
      refreshData();
    } else {
      setProjects([]);
      setAllProjects([]);
      setCustomForms([]);
      setFormSubmissions([]);
      setNotifications([]);
      setToastNotifs([]);
    }
  }, [currentUser?.id]);

  // Real-Time Notification Stream (SSE) + Initial Sync + Service Worker Notification Click Handler
  useEffect(() => {
    if (!currentUser?.id) return;
    let isMounted = true;

    const syncNotifications = async () => {
      try {
        const list = await api.getNotifications();
        if (!isMounted) return;
        setNotifications(list);
        const undeliveredPush = list.filter(
          (n) => n.channel === 'PUSH' && !n.isRead && !n.isDismissed && !n.pushDelivered
        );
        for (const item of undeliveredPush.slice(0, 3)) {
          showNativePush(item);
        }
      } catch {
        // Ignore transient fetch errors
      }
    };

    syncNotifications();

    const token = api.getToken();
    let es: EventSource | null = null;
    if (token && typeof EventSource !== 'undefined') {
      es = new EventSource(`/api/notifications/stream?token=${encodeURIComponent(token)}`);
      es.addEventListener('notification', (event) => {
        try {
          const item = JSON.parse((event as MessageEvent).data) as UserNotification;
          if (!isMounted || !item?.id) return;
          setNotifications((prev) => [item, ...prev.filter((p) => p.id !== item.id)]);

          if (item.channel === 'PUSH') {
            setToastNotifs((prev) => [item, ...prev.filter((p) => p.id !== item.id)].slice(0, 4));
            window.setTimeout(() => {
              setToastNotifs((prev) => prev.filter((p) => p.id !== item.id));
            }, 8500);
            showNativePush(item);
          }

          if (
            item.channel === 'CARTABLE' ||
            item.eventType === 'ON_STEP_ENTER' ||
            item.eventType === 'ON_WORKFLOW_END'
          ) {
            api.getProjects('cartable').then((prjs) => {
              if (isMounted) setProjects(prjs);
            }).catch(() => {});
            api.getFormSubmissions().then((frmSubs) => {
              if (isMounted) setFormSubmissions(frmSubs);
            }).catch(() => {});
          }
        } catch {
          // Ignore malformed SSE payload
        }
      });
    }

    const handleSwMessage = (event: MessageEvent) => {
      if (event.data?.type === 'NOTIFICATION_CLICK') {
        if (event.data.notificationId) {
          handleMarkNotificationRead(event.data.notificationId);
        }
        if (event.data.projectId) {
          openProjectById(event.data.projectId);
        }
      }
    };

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', handleSwMessage);
    }

    const pollInterval = window.setInterval(syncNotifications, 45000);

    return () => {
      isMounted = false;
      if (es) es.close();
      window.clearInterval(pollInterval);
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', handleSwMessage);
      }
    };
  }, [currentUser?.id, showNativePush, handleMarkNotificationRead, openProjectById]);

  // Keep full project list synced reactively whenever user's project_list.view permission changes
  const canViewProjectListPerm = hasPerm(currentUser, 'project_list.view');
  useEffect(() => {
    if (!currentUser?.id) return;
    if (canViewProjectListPerm) {
      api.getProjects('all').then(setAllProjects).catch(() => {});
    } else {
      setAllProjects([]);
    }
  }, [currentUser?.id, canViewProjectListPerm]);

  // Silently sync user permissions on window focus / tab return (e.g., when admin updates position permissions)
  useEffect(() => {
    if (!currentUser?.id) return;
    let lastChecked = 0;

    const syncMeIfNeeded = async () => {
      if (document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (now - lastChecked < 3000) return;
      lastChecked = now;
      try {
        const me = await api.getMe();
        if (!me) return;
        const oldPerms = JSON.stringify(currentUser.permissions || []);
        const newPerms = JSON.stringify(me.permissions || []);
        if (
          me.id !== currentUser.id ||
          me.role !== currentUser.role ||
          me.positionId !== currentUser.positionId ||
          oldPerms !== newPerms
        ) {
          setCurrentUser(me);
        }
      } catch {
        // Ignore transient network errors
      }
    };

    window.addEventListener('focus', syncMeIfNeeded);
    document.addEventListener('visibilitychange', syncMeIfNeeded);
    return () => {
      window.removeEventListener('focus', syncMeIfNeeded);
      document.removeEventListener('visibilitychange', syncMeIfNeeded);
    };
  }, [currentUser?.id, currentUser?.role, currentUser?.positionId, currentUser?.permissions]);

  // Keep activeTab pointing to a section the user actually has permission to access
  useEffect(() => {
    if (!currentUser || activeTab === 'smstest' || activeTab === 'docs') return;
    const activeForms = customForms.filter((f) => f.isActive !== false);
    const canDesignOrManageForms = hasPerm(currentUser, ['forms.create', 'forms.manage']);
    if (activeTab === 'form_view') {
      if (hasFormsTabAccess(currentUser)) {
        if (selectedFormId && activeForms.some((f) => f.id === selectedFormId)) return;
        if (activeForms.length > 0) {
          setSelectedFormId(activeForms[0].id);
          return;
        }
      }
    }
    const tabPermissions: Array<{ tab: AppTabKey; perms: string[]; customCheck?: () => boolean }> = [
      { tab: 'projects', perms: CARTABLE_TAB_PERMISSIONS },
      { tab: 'project_list', perms: ['project_list.view', 'project_list.create', 'project_list.edit', 'project_list.delete'] },
      { tab: 'forms', perms: [], customCheck: () => hasFormsTabAccess(currentUser) && (canDesignOrManageForms || activeForms.length === 0) },
      { tab: 'structures', perms: ['structures.view', 'structures.create', 'structures.edit', 'structures.delete'] },
      { tab: 'workflows', perms: ['workflow.view', 'workflow.history.view', 'workflow.live_status.view', 'workflow.create', 'workflow.edit', 'workflow.delete'] },
      { tab: 'users', perms: ['system.users.view', 'system.users.create', 'system.users.edit', 'system.users.delete', 'system.permissions.manage', 'org.positions.view', 'org.positions.create', 'org.positions.edit', 'org.positions.delete'] },
      { tab: 'fields', perms: ['projects.fields.view', 'projects.fields.create', 'projects.fields.edit', 'projects.fields.delete'] },
      { tab: 'settings', perms: ['settings.view', 'settings.edit', 'sms.rules.view', 'sms.rules.create', 'sms.rules.edit', 'sms.rules.delete'] },
      { tab: 'chat', perms: ['chat.view', 'chat.group.send', 'chat.direct.send'] },
    ];
    const isTabAllowed = (entry: (typeof tabPermissions)[number]) =>
      entry.customCheck ? entry.customCheck() : hasAnyPerm(currentUser, entry.perms);
    const currentEntry = tabPermissions.find((t) => t.tab === activeTab);
    if (currentEntry && isTabAllowed(currentEntry)) return;
    if (hasFormsTabAccess(currentUser) && activeForms.length > 0 && !canDesignOrManageForms) {
      setSelectedFormId(activeForms[0].id);
      setActiveTab('form_view');
      return;
    }
    const firstAllowed = tabPermissions.find((t) => isTabAllowed(t));
    if (firstAllowed && firstAllowed.tab !== activeTab) {
      setActiveTab(firstAllowed.tab);
    } else if (hasFormsTabAccess(currentUser) && activeForms.length > 0) {
      setSelectedFormId(activeForms[0].id);
      setActiveTab('form_view');
    }
  }, [currentUser, activeTab, selectedFormId, customForms]);

  const handleLogout = () => {
    api.logout();
    setNotifications([]);
    setToastNotifs([]);
    setCustomForms([]);
    setFormSubmissions([]);
    setSelectedFormId(null);
    setCurrentUser(null);
  };

  const handleDeleteProject = async (projectId: string) => {
    try {
      await api.deleteProject(projectId);
      refreshData();
    } catch (err: any) {
      alert(err.message || 'خطا در حذف پروژه');
    }
  };

  if (!authChecked) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center text-slate-500 text-sm">
        در حال بارگذاری سامانه شورا...
      </div>
    );
  }

  if (!currentUser) {
    return <LoginModal onSuccess={(user) => setCurrentUser(user)} />;
  }

  const isWorkflowProject = (p: Project) =>
    Boolean(p.hasWorkflow || p.workflowId || (p.workflowSteps && p.workflowSteps.length > 0));

  // Filtered Cartable projects (strictly scoped to current user)
  const filteredProjects = projects.filter((p) => {
    const matchesSearch =
      !searchQuery ||
      p.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
      p.code.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (p.workflowTrackingCode && p.workflowTrackingCode.toLowerCase().includes(searchQuery.toLowerCase())) ||
      (p.projectTypeTitle && p.projectTypeTitle.toLowerCase().includes(searchQuery.toLowerCase())) ||
      (p.productionType && p.productionType.toLowerCase().includes(searchQuery.toLowerCase()));

    if (!matchesSearch) return false;

    if (statusFilter === 'ALL') return true;
    if (statusFilter === 'MY_TURN') return Boolean(p.isMyWorkflowTurn);
    if (statusFilter === 'PENDING_MY_VOTE') return !isWorkflowProject(p) && !p.hasVoted;
    if (statusFilter === 'APPROVED' || statusFilter === 'NEEDS_REVISION' || statusFilter === 'REJECTED') {
      if (isWorkflowProject(p)) {
        return p.status === statusFilter;
      }
      return p.majorityResult === statusFilter;
    }
    return p.majorityResult === statusFilter;
  });

  // Filtered Project List projects (all system projects when project_list.view is granted)
  const filteredProjectList = allProjects.filter((p) => {
    const q = listSearchQuery.toLowerCase().trim();
    const matchesSearch =
      !q ||
      p.title.toLowerCase().includes(q) ||
      p.code.toLowerCase().includes(q) ||
      (p.creatorName && p.creatorName.toLowerCase().includes(q)) ||
      (p.workflowTrackingCode && p.workflowTrackingCode.toLowerCase().includes(q)) ||
      (p.projectTypeTitle && p.projectTypeTitle.toLowerCase().includes(q)) ||
      (p.productionType && p.productionType.toLowerCase().includes(q));

    if (!matchesSearch) return false;

    if (listStatusFilter === 'ALL') return true;
    if (listStatusFilter === 'MY_TURN') return Boolean(p.isMyWorkflowTurn);
    if (listStatusFilter === 'IN_REVIEW') {
      if (isWorkflowProject(p)) return p.status === 'IN_REVIEW';
      return p.majorityResult === 'PENDING' || p.majorityResult === 'TIED';
    }
    if (listStatusFilter === 'APPROVED' || listStatusFilter === 'NEEDS_REVISION' || listStatusFilter === 'REJECTED') {
      if (isWorkflowProject(p)) return p.status === listStatusFilter;
      return p.majorityResult === listStatusFilter;
    }
    return true;
  });

  const canViewCartable = hasPerm(currentUser, [
    'projects.view',
    'projects.cartable.view',
    'projects.workflow.forward',
    'workflow.forward',
    'forms.cartable_approve',
  ]);
  const canCreateProject = hasPerm(currentUser, 'projects.create');
  const canViewProjectList = hasPerm(currentUser, 'project_list.view');
  const canCreateProjectList = hasPerm(currentUser, 'project_list.create');
  const canCastVote = hasPerm(currentUser, 'voting.cast');
  const canManagePasswordResets = hasPerm(currentUser, 'system.users.edit');

  const hasNonWorkflowProjects = projects.some((p) => !isWorkflowProject(p));
  const pendingVotesCount =
    canCastVote ? projects.filter((p) => !isWorkflowProject(p) && !p.hasVoted).length : 0;
  const myTurnCount = projects.filter((p) => Boolean(p.isMyWorkflowTurn)).length;
  const myTurnInListCount = allProjects.filter((p) => Boolean(p.isMyWorkflowTurn)).length;
  const canSeeCartableList = canViewCartable || canCastVote || projects.length > 0;
  const pendingResetRequests = resetRequests.filter((r) => r.status === 'PENDING');

  const selectedSidebarForm =
    customForms.find((f) => f.id === selectedFormId && f.isActive !== false) || null;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-800 flex selection:bg-indigo-600 selection:text-white">
      
      {/* Right-Hand Navigation Drawer with Permission-Based Dynamic Menu */}
      <Sidebar
        currentUser={currentUser}
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        customForms={customForms}
        selectedFormId={selectedFormId}
        onSelectForm={(formId) => {
          setSelectedFormId(formId);
          setActiveTab('form_view');
        }}
        onLogout={handleLogout}
        pendingVotesCount={pendingVotesCount}
        myTurnCount={myTurnCount}
        allProjectsCount={canViewProjectList ? allProjects.length : 0}
        formsCount={formSubmissions.length}
        mobileOpen={mobileMenuOpen}
        setMobileOpen={setMobileMenuOpen}
        collapsed={sidebarCollapsed}
        setCollapsed={setSidebarCollapsed}
        branding={branding}
      />

      {/* Main Content Area (Spaced on the right according to sidebar width) */}
      <div className={`flex-1 flex flex-col min-w-0 transition-all duration-300 ${
        sidebarCollapsed ? 'md:mr-20' : 'md:mr-72'
      }`}>
        
        {/* Top Header Bar */}
        <Header
          currentUser={currentUser}
          activeTab={activeTab}
          selectedFormTitle={selectedSidebarForm?.title}
          selectedFormDescription={selectedSidebarForm?.description}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          notifications={notifications}
          pushPermission={pushPermission}
          onRequestPushPermission={requestPushPermission}
          onMarkNotificationRead={handleMarkNotificationRead}
          onMarkAllNotificationsRead={handleMarkAllNotificationsRead}
          onDismissNotification={handleDismissNotification}
          onOpenNotificationProject={handleOpenNotificationProject}
          onUserUpdated={(updatedUser) => {
            setCurrentUser(updatedUser);
            setUsers((prev) => prev.map((u) => (u.id === updatedUser.id ? { ...u, ...updatedUser } : u)));
          }}
        />

        {/* Content Container */}
        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto">
          
          {/* ===================== TAB: PROJECTS & CARTABLE ===================== */}
          {activeTab === 'projects' && (
            <div className="space-y-6">
              
              {/* ===================== CARTABLE: INLINE PASSWORD RESET REQUEST ROW ===================== */}
              {canManagePasswordResets && pendingResetRequests.length > 0 && (
                <div className="space-y-3 animate-in slide-in-from-top-3 duration-200">
                  {cartableFeedbackMsg && (
                    <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-300 text-emerald-800 text-xs flex items-center justify-between gap-2 shadow-xs">
                      <div className="flex items-center gap-2">
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                        <span>{cartableFeedbackMsg}</span>
                      </div>
                      <button
                        onClick={() => setCartableFeedbackMsg('')}
                        className="text-xs text-emerald-700 hover:text-emerald-900 cursor-pointer font-bold"
                      >
                        بستن
                      </button>
                    </div>
                  )}

                  {pendingResetRequests.map((req) => (
                    <div
                      key={req.id}
                      className="p-4 sm:p-5 rounded-3xl bg-amber-500/10 border-2 border-amber-400 shadow-md shadow-amber-500/10 flex flex-col xl:flex-row items-stretch xl:items-center justify-between gap-4 text-slate-800 animate-in fade-in"
                    >
                      {/* Left: Alert icon & User details */}
                      <div className="flex items-center gap-3.5 min-w-0">
                        <div className="w-11 h-11 rounded-2xl bg-amber-500 text-white flex items-center justify-center font-bold text-sm shrink-0 shadow-xs ring-4 ring-amber-200/80">
                          <Key className="w-5 h-5 animate-pulse" />
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="px-2.5 py-0.5 rounded-full text-[11px] bg-amber-500 text-white font-extrabold animate-pulse">
                              درخواست تغییر رمز عبور
                            </span>
                            <span className="text-sm font-extrabold text-slate-900 truncate">
                              {req.fullName || req.username}
                            </span>
                            <span className="text-xs text-slate-600 font-mono" dir="ltr">
                              @{req.username}
                            </span>
                          </div>
                          <div className="flex items-center gap-3.5 text-xs text-slate-500 mt-1 flex-wrap">
                            {req.phone && (
                              <span className="flex items-center gap-1 text-slate-700 font-medium" dir="ltr">
                                <Phone className="w-3.5 h-3.5 text-slate-400" />
                                {req.phone}
                              </span>
                            )}
                            <span className="flex items-center gap-1 text-slate-500">
                              <Clock className="w-3.5 h-3.5 text-slate-400" />
                              زمان ثبت درخواست: {new Date(req.requestedAt).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' })} ({new Date(req.requestedAt).toLocaleDateString('fa-IR')})
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* Right: Inline Action Controls */}
                      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0 pt-3 xl:pt-0 border-t xl:border-t-0 border-amber-200/80">
                        <div className="flex items-center gap-1.5 flex-1 sm:flex-none">
                          <input
                            type="text"
                            value={cartablePasswordInputs[req.id] || ''}
                            onChange={(e) =>
                              setCartablePasswordInputs({
                                ...cartablePasswordInputs,
                                [req.id]: e.target.value,
                              })
                            }
                            placeholder="رمز جدید (مثلاً: pass123)"
                            className="w-full sm:w-44 rounded-2xl bg-white border border-amber-300 px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-indigo-600 focus:ring-1 focus:ring-indigo-600 shadow-2xs font-mono"
                            dir="ltr"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setCartablePasswordInputs({
                                ...cartablePasswordInputs,
                                [req.id]: `pass${Math.floor(1000 + Math.random() * 9000)}`,
                              })
                            }
                            className="px-2.5 py-2 rounded-xl bg-white hover:bg-slate-100 border border-slate-300 text-[11px] font-bold text-slate-700 transition cursor-pointer shrink-0 shadow-2xs"
                            title="تولید خودکار رمز عبور تصادفی"
                          >
                            تولید رمز
                          </button>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleResolveResetInCartable(req, 'APPROVE')}
                            disabled={cartableResetLoading}
                            className="flex-1 sm:flex-none px-4 py-2 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs transition flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            <Check className="w-4 h-4" />
                            <span>تایید و ارسال رمز به کاربر</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleResolveResetInCartable(req, 'REJECT')}
                            disabled={cartableResetLoading}
                            className="px-3.5 py-2 rounded-2xl border border-rose-300 bg-white hover:bg-rose-50 text-rose-700 text-xs font-bold transition cursor-pointer disabled:opacity-50"
                          >
                            رد درخواست
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* ===================== CARTABLE: WORKFLOW IN-CARTABLE NOTIFICATIONS ===================== */}
              {(() => {
                const cartableNotifications = notifications.filter(
                  (n) => n.channel === 'CARTABLE' && !n.isDismissed
                );
                if (cartableNotifications.length === 0) return null;
                return (
                  <div className="space-y-2.5 animate-in slide-in-from-top-2 duration-200">
                    <div className="flex items-center justify-between px-1">
                      <span className="text-xs font-extrabold text-slate-700 flex items-center gap-1.5">
                        <Bell className="w-4 h-4 text-sky-600" />
                        <span>اعلان‌های کارتابل من ({cartableNotifications.length})</span>
                      </span>
                    </div>
                    {cartableNotifications.map((notif) => {
                      const sevStyles =
                        notif.severity === 'success'
                          ? { box: 'bg-emerald-50/90 border-emerald-300 text-emerald-950', iconWrap: 'bg-emerald-600 text-white', Icon: CheckCircle2 }
                          : notif.severity === 'warning'
                          ? { box: 'bg-amber-50/90 border-amber-300 text-amber-950', iconWrap: 'bg-amber-500 text-white', Icon: AlertTriangle }
                          : notif.severity === 'danger'
                          ? { box: 'bg-rose-50/90 border-rose-300 text-rose-950', iconWrap: 'bg-rose-600 text-white', Icon: AlertCircle }
                          : { box: 'bg-sky-50/90 border-sky-300 text-sky-950', iconWrap: 'bg-sky-600 text-white', Icon: Info };
                      const SevIcon = sevStyles.Icon;
                      return (
                        <div
                          key={notif.id}
                          className={`p-4 rounded-2xl border shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${sevStyles.box}`}
                        >
                          <div className="flex items-start gap-3 min-w-0">
                            <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 shadow-2xs ${sevStyles.iconWrap}`}>
                              <SevIcon className="w-4 h-4" />
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="text-xs sm:text-sm font-extrabold">
                                  {notif.title}
                                </span>
                                {(notif.projectTitle || notif.workflowTrackingCode || notif.projectCode) && (
                                  <span className="px-2 py-0.5 rounded-lg bg-white/80 border border-slate-200/80 text-[10px] font-bold text-slate-700">
                                    {notif.projectTitle ? notif.projectTitle : ''}
                                    {notif.workflowTrackingCode || notif.projectCode
                                      ? ` • ${notif.workflowTrackingCode || notif.projectCode}`
                                      : ''}
                                  </span>
                                )}
                              </div>
                              <p className="text-xs opacity-90 mt-1 leading-relaxed whitespace-pre-line">
                                {notif.message}
                              </p>
                              <div className="flex items-center gap-3 mt-1.5 text-[10px] opacity-70 tabular-nums">
                                <span>
                                  {new Date(notif.createdAt).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' })} — {new Date(notif.createdAt).toLocaleDateString('fa-IR')}
                                </span>
                                {notif.actorName && <span>توسط: {notif.actorName}</span>}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                            {notif.projectId && (
                              <button
                                type="button"
                                onClick={() => handleOpenNotificationProject(notif)}
                                className="px-3 py-1.5 rounded-xl bg-white hover:bg-indigo-50 border border-slate-200 hover:border-indigo-300 text-indigo-700 text-xs font-bold transition flex items-center gap-1.5 cursor-pointer shadow-2xs"
                              >
                                <ExternalLink className="w-3.5 h-3.5" />
                                <span>مشاهده پرونده</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleDismissNotification(notif.id)}
                              className="px-3 py-1.5 rounded-xl bg-white/80 hover:bg-white border border-slate-200 text-slate-700 text-xs font-bold transition flex items-center gap-1 cursor-pointer"
                            >
                              <Check className="w-3.5 h-3.5 text-emerald-600" />
                              <span>تایید مطالعه / بستن</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}

              {/* Top Action Bar */}
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-4 p-5 rounded-3xl bg-white border border-slate-200/90 shadow-xs">
                <div>
                  <h2 className="text-lg font-extrabold text-slate-900 flex items-center gap-2">
                    <Layers className="w-5 h-5 text-indigo-600" />
                    کارتابل گردش کار
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    پرونده‌ها و فرم‌هایی که هم‌اکنون در گردش کار یا ارزیابی به نوبت شما ارجاع شده‌اند در این بخش نمایش داده می‌شوند
                  </p>
                </div>

                <div className="flex items-center gap-2.5">
                  <button
                    onClick={refreshData}
                    disabled={loading}
                    className="p-2.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-600 transition cursor-pointer"
                    title="بروزرسانی کارتابل"
                  >
                    <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin text-indigo-600' : ''}`} />
                  </button>

                  {canCreateProject && (
                    <button
                      onClick={() => {
                        setEditingProject(null);
                        setShowCreateModal(true);
                      }}
                      className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-xs font-bold text-white shadow-md shadow-indigo-500/20 transition cursor-pointer"
                    >
                      <Plus className="w-4 h-4" />
                      <span>ثبت پروژه جدید</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Search & Filter Bar */}
              <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
                <div className="relative flex-1 max-w-md">
                  <input
                    type="text"
                    placeholder="جستجو در عنوان، کد رهگیری، نام فرم یا نوع..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="w-full rounded-2xl bg-white border border-slate-200 px-4 py-2.5 pr-10 text-xs sm:text-sm text-slate-900 placeholder-slate-400 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 transition shadow-xs"
                  />
                  <Search className="w-4 h-4 text-slate-400 absolute right-3.5 top-3 pointer-events-none" />
                </div>

                <div className="flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar text-xs">
                  <button
                    onClick={() => setStatusFilter('ALL')}
                    className={`px-3 py-1.5 rounded-xl font-semibold transition whitespace-nowrap cursor-pointer tabular-nums ${
                      statusFilter === 'ALL'
                        ? 'bg-slate-900 text-white shadow-xs'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                    }`}
                  >
                    {`کارتابل من (${projects.length})`}
                  </button>

                  {myTurnCount > 0 && (
                    <button
                      onClick={() => setStatusFilter('MY_TURN')}
                      className={`px-3 py-1.5 rounded-xl font-semibold transition whitespace-nowrap cursor-pointer tabular-nums ${
                        statusFilter === 'MY_TURN'
                          ? 'bg-blue-600 text-white shadow-xs font-bold'
                          : 'text-blue-700 bg-blue-50/70 hover:bg-blue-100 border border-blue-200/80'
                      }`}
                    >
                      نوبت اقدام من ({myTurnCount})
                    </button>
                  )}

                  {canCastVote && hasNonWorkflowProjects && (
                    <button
                      onClick={() => setStatusFilter('PENDING_MY_VOTE')}
                      className={`px-3 py-1.5 rounded-xl font-semibold transition whitespace-nowrap cursor-pointer ${
                        statusFilter === 'PENDING_MY_VOTE'
                          ? 'bg-amber-100 text-amber-800 border border-amber-300 font-bold'
                          : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                      }`}
                    >
                      در انتظار رای من ({pendingVotesCount})
                    </button>
                  )}

                  <button
                    onClick={() => setStatusFilter('NEEDS_REVISION')}
                    className={`px-3 py-1.5 rounded-xl font-semibold transition whitespace-nowrap cursor-pointer ${
                      statusFilter === 'NEEDS_REVISION'
                        ? 'bg-amber-100 text-amber-800 border border-amber-300 font-bold'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                    }`}
                  >
                    نیازمند اصلاح
                  </button>
                </div>
              </div>

              {/* Cartable Projects List */}
              {!canSeeCartableList ? (
                <div className="p-12 text-center rounded-3xl bg-white border border-slate-200 text-slate-600 space-y-4 shadow-xs">
                  <Layers className="w-12 h-12 text-slate-300 mx-auto" />
                  <h3 className="text-base font-bold text-slate-800">
                    {canCreateProject
                      ? 'حساب کاربری شما برای ثبت پروژه جدید تنظیم شده است'
                      : 'موردی در کارتابل گردش کار شما برای نمایش وجود ندارد'}
                  </h3>
                  <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
                    {canCreateProject
                      ? 'می‌توانید از دکمه زیر طرح جدید ثبت کنید تا وارد گردش کار شود. اگر لازم است سایر پرونده‌های ارجاع‌شده به شما نمایش داده شوند، دسترسی «نمایش فقط پروژه‌های کارتابل من» یا «انجام گردش کار» را فعال نمایید.'
                      : 'هر فرم یا پروژه‌ای که در گردش کار به سمت یا نام شما ارجاع شود در این کارتابل قرار می‌گیرد.'}
                  </p>
                  {canCreateProject && (
                    <div className="pt-1">
                      <button
                        onClick={() => {
                          setEditingProject(null);
                          setShowCreateModal(true);
                        }}
                        className="inline-flex items-center gap-2 px-5 py-2.5 rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-xs font-bold text-white shadow-md shadow-indigo-500/20 transition cursor-pointer"
                      >
                        <Plus className="w-4 h-4" />
                        <span>ثبت پروژه جدید</span>
                      </button>
                    </div>
                  )}
                </div>
              ) : filteredProjects.length === 0 ? (
                <div className="p-12 text-center rounded-3xl bg-white border border-slate-200 text-slate-500 space-y-3 shadow-xs">
                  <Layers className="w-12 h-12 text-slate-300 mx-auto" />
                  <h3 className="text-base font-bold text-slate-800">
                    {projects.length === 0
                      ? 'در حال حاضر موردی در کارتابل گردش کار شما نیست'
                      : 'موردی با این مشخصات در کارتابل گردش کار یافت نشد'}
                  </h3>
                  <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
                    {projects.length === 0
                      ? 'هر فرم یا پروژه‌ای که در گردش کار به سمت یا نام شما ارجاع شود (یا جهت اصلاح به شما بازگردد) به‌صورت خودکار در اینجا نمایش داده خواهد شد.'
                      : `می‌توانید فیلترهای جستجو را تغییر دهید${canCreateProject ? ' یا پروژه جدیدی ثبت فرمایید.' : '.'}`}
                  </p>
                  {projects.length === 0 && canCreateProject && (
                    <div className="pt-1">
                      <button
                        onClick={() => {
                          setEditingProject(null);
                          setShowCreateModal(true);
                        }}
                        className="inline-flex items-center gap-2 px-5 py-2.5 rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-xs font-bold text-white shadow-md shadow-indigo-500/20 transition cursor-pointer"
                      >
                        <Plus className="w-4 h-4" />
                        <span>ثبت پروژه جدید</span>
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2 px-1">
                    <span className="text-[11px] font-semibold text-slate-500 tabular-nums">
                      نمایش {filteredProjects.length} مورد در کارتابل گردش کار شما (برای مشاهده جزئیات، فایل‌ها و اقدام روی هر ردیف کلیک کنید)
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const allExpanded = filteredProjects.every((p) => expandedProjectIds[p.id]);
                        if (allExpanded) {
                          setExpandedProjectIds({});
                        } else {
                          const next: Record<string, boolean> = {};
                          filteredProjects.forEach((p) => {
                            next[p.id] = true;
                          });
                          setExpandedProjectIds(next);
                        }
                      }}
                      className="text-[11px] font-bold text-indigo-600 hover:text-indigo-800 transition cursor-pointer whitespace-nowrap"
                    >
                      {filteredProjects.every((p) => expandedProjectIds[p.id]) ? 'بستن همه ردیف‌ها' : 'باز کردن همه ردیف‌ها'}
                    </button>
                  </div>

                  <div className="hidden lg:grid lg:grid-cols-12 gap-3 px-4 py-2 rounded-xl bg-slate-100/80 border border-slate-200/80 text-[11px] font-bold text-slate-600">
                    <div className="lg:col-span-5">عنوان و کد پرونده / فرم</div>
                    <div className="lg:col-span-2">مرحله گردش کار</div>
                    <div className="lg:col-span-2">وضعیت و مشارکت</div>
                    <div className="lg:col-span-1">مهلت و اطلاعات</div>
                    <div className="lg:col-span-2 text-left">اقدام سریع</div>
                  </div>

                  <div className="space-y-2">
                    {filteredProjects.map((prj) => (
                      <ProjectCard
                        key={prj.id}
                        project={prj}
                        currentUser={currentUser}
                        dynamicFields={dynamicFields}
                        entities={customEntities}
                        viewContext="cartable"
                        isExpanded={Boolean(expandedProjectIds[prj.id])}
                        onToggleExpand={() =>
                          setExpandedProjectIds((prev) => ({
                            ...prev,
                            [prj.id]: !prev[prj.id],
                          }))
                        }
                        onViewProject={(p) => {
                          if (p.recordKind === 'FORM') setViewingFormSubmission(p);
                        }}
                        onOpenVoteModal={(p) => setVotingProject(p)}
                        onOpenWorkflowModal={(p) => setWorkflowProject(p)}
                        onEditProject={(p) => {
                          if (p.recordKind === 'FORM') {
                            setEditingFormSubmission(p);
                          } else {
                            setEditingProject(p);
                            setShowCreateModal(true);
                          }
                        }}
                        onDeleteProject={handleDeleteProject}
                        onRefreshData={refreshData}
                      />
                    ))}
                  </div>
                </div>
              )}

            </div>
          )}

          {/* ===================== TAB: ALL PROJECTS LIST (فهرست پروژه‌ها) ===================== */}
          {activeTab === 'project_list' && (
            <div className="space-y-6">
              {/* Top Action Bar */}
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-4 p-5 rounded-3xl bg-white border border-slate-200/90 shadow-xs">
                <div>
                  <h2 className="text-lg font-extrabold text-slate-900 flex items-center gap-2">
                    <FolderKanban className="w-5 h-5 text-indigo-600" />
                    فهرست جامع پروژه‌های سامانه
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    نمای کامل تمام پروژه‌های ثبت‌شده در سامانه با امکان جستجو، فیلتر وضعیت و مدیریت پرونده‌ها
                  </p>
                </div>

                <div className="flex items-center gap-2.5">
                  <button
                    onClick={refreshData}
                    disabled={loading}
                    className="p-2.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-600 transition cursor-pointer"
                    title="بروزرسانی فهرست پروژه‌ها"
                  >
                    <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin text-indigo-600' : ''}`} />
                  </button>

                  {canCreateProjectList && (
                    <button
                      onClick={() => {
                        setEditingProject(null);
                        setShowCreateModal(true);
                      }}
                      className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-xs font-bold text-white shadow-md shadow-indigo-500/20 transition cursor-pointer"
                    >
                      <Plus className="w-4 h-4" />
                      <span>ثبت پروژه جدید</span>
                    </button>
                  )}
                </div>
              </div>

              {!canViewProjectList ? (
                <div className="p-12 text-center rounded-3xl bg-white border border-slate-200 text-slate-600 space-y-4 shadow-xs">
                  <FolderKanban className="w-12 h-12 text-slate-300 mx-auto" />
                  <h3 className="text-base font-bold text-slate-800">
                    شما مجوز «نمایش فهرست کامل پروژه‌ها» را ندارید
                  </h3>
                  <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
                    {canCreateProjectList
                      ? 'در حال حاضر فقط دسترسی ثبت پروژه جدید در این بخش برای شما فعال است. برای دیدن فهرست تمام پروژه‌ها، دسترسی «نمایش فهرست کامل پروژه‌ها» را در ماتریس دسترسی‌ها فعال کنید.'
                      : 'برای مشاهده کل پروژه‌های ثبت‌شده در سامانه، دسترسی «نمایش» در بخش «فهرست پروژه‌ها» باید در ماتریس دسترسی‌ها برای حساب یا سمت شما فعال شود.'}
                  </p>
                  {canCreateProjectList && (
                    <div className="pt-1">
                      <button
                        onClick={() => {
                          setEditingProject(null);
                          setShowCreateModal(true);
                        }}
                        className="inline-flex items-center gap-2 px-5 py-2.5 rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-xs font-bold text-white shadow-md shadow-indigo-500/20 transition cursor-pointer"
                      >
                        <Plus className="w-4 h-4" />
                        <span>ثبت پروژه جدید</span>
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <>
                  {/* Search & Filter Bar */}
                  <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
                    <div className="relative flex-1 max-w-md">
                      <input
                        type="text"
                        placeholder="جستجو در نام، کد، ثبت‌کننده یا کد رهگیری گردش کار..."
                        value={listSearchQuery}
                        onChange={(e) => setListSearchQuery(e.target.value)}
                        className="w-full rounded-2xl bg-white border border-slate-200 px-4 py-2.5 pr-10 text-xs sm:text-sm text-slate-900 placeholder-slate-400 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 transition shadow-xs"
                      />
                      <Search className="w-4 h-4 text-slate-400 absolute right-3.5 top-3 pointer-events-none" />
                    </div>

                    <div className="flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar text-xs">
                      <button
                        onClick={() => setListStatusFilter('ALL')}
                        className={`px-3 py-1.5 rounded-xl font-semibold transition whitespace-nowrap cursor-pointer tabular-nums ${
                          listStatusFilter === 'ALL'
                            ? 'bg-slate-900 text-white shadow-xs'
                            : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                        }`}
                      >
                        همه پروژه‌ها ({allProjects.length})
                      </button>

                      {myTurnInListCount > 0 && (
                        <button
                          onClick={() => setListStatusFilter('MY_TURN')}
                          className={`px-3 py-1.5 rounded-xl font-semibold transition whitespace-nowrap cursor-pointer tabular-nums ${
                            listStatusFilter === 'MY_TURN'
                              ? 'bg-blue-600 text-white shadow-xs font-bold'
                              : 'text-blue-700 bg-blue-50/70 hover:bg-blue-100 border border-blue-200/80'
                          }`}
                        >
                          نوبت کارتابل من ({myTurnInListCount})
                        </button>
                      )}

                      <button
                        onClick={() => setListStatusFilter('IN_REVIEW')}
                        className={`px-3 py-1.5 rounded-xl font-semibold transition whitespace-nowrap cursor-pointer ${
                          listStatusFilter === 'IN_REVIEW'
                            ? 'bg-indigo-100 text-indigo-800 border border-indigo-300 font-bold'
                            : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                        }`}
                      >
                        در حال بررسی
                      </button>

                      <button
                        onClick={() => setListStatusFilter('APPROVED')}
                        className={`px-3 py-1.5 rounded-xl font-semibold transition whitespace-nowrap cursor-pointer ${
                          listStatusFilter === 'APPROVED'
                            ? 'bg-emerald-100 text-emerald-800 border border-emerald-300 font-bold'
                            : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                        }`}
                      >
                        تصویب نهایی
                      </button>

                      <button
                        onClick={() => setListStatusFilter('NEEDS_REVISION')}
                        className={`px-3 py-1.5 rounded-xl font-semibold transition whitespace-nowrap cursor-pointer ${
                          listStatusFilter === 'NEEDS_REVISION'
                            ? 'bg-amber-100 text-amber-800 border border-amber-300 font-bold'
                            : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                        }`}
                      >
                        نیازمند اصلاح
                      </button>

                      <button
                        onClick={() => setListStatusFilter('REJECTED')}
                        className={`px-3 py-1.5 rounded-xl font-semibold transition whitespace-nowrap cursor-pointer ${
                          listStatusFilter === 'REJECTED'
                            ? 'bg-rose-100 text-rose-800 border border-rose-300 font-bold'
                            : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                        }`}
                      >
                        رد شده
                      </button>
                    </div>
                  </div>

                  {filteredProjectList.length === 0 ? (
                    <div className="p-12 text-center rounded-3xl bg-white border border-slate-200 text-slate-500 space-y-3 shadow-xs">
                      <FolderKanban className="w-12 h-12 text-slate-300 mx-auto" />
                      <h3 className="text-base font-bold text-slate-800">
                        پروژه‌ای در فهرست یافت نشد
                      </h3>
                      <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
                        {allProjects.length === 0
                          ? `هنوز پروژه‌ای در سامانه ثبت نشده است${canCreateProjectList ? '؛ می‌توانید اولین پروژه را ثبت کنید.' : '.'}`
                          : 'می‌توانید عبارت جستجو یا فیلتر وضعیت را تغییر دهید.'}
                      </p>
                      {allProjects.length === 0 && canCreateProjectList && (
                        <div className="pt-1">
                          <button
                            onClick={() => {
                              setEditingProject(null);
                              setShowCreateModal(true);
                            }}
                            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-xs font-bold text-white shadow-md shadow-indigo-500/20 transition cursor-pointer"
                          >
                            <Plus className="w-4 h-4" />
                            <span>ثبت پروژه جدید</span>
                          </button>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-2 px-1">
                        <span className="text-[11px] font-semibold text-slate-500 tabular-nums">
                          نمایش {filteredProjectList.length} پروژه از مجموع {allProjects.length} پروژه سامانه (برای مشاهده جزئیات، فایل‌ها و ویرایش/حذف روی هر ردیف کلیک کنید)
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            const allExpanded = filteredProjectList.every((p) => expandedListProjectIds[p.id]);
                            if (allExpanded) {
                              setExpandedListProjectIds({});
                            } else {
                              const next: Record<string, boolean> = {};
                              filteredProjectList.forEach((p) => {
                                next[p.id] = true;
                              });
                              setExpandedListProjectIds(next);
                            }
                          }}
                          className="text-[11px] font-bold text-indigo-600 hover:text-indigo-800 transition cursor-pointer whitespace-nowrap"
                        >
                          {filteredProjectList.every((p) => expandedListProjectIds[p.id]) ? 'بستن همه ردیف‌ها' : 'باز کردن همه ردیف‌ها'}
                        </button>
                      </div>

                      <div className="hidden lg:grid lg:grid-cols-12 gap-3 px-4 py-2 rounded-xl bg-slate-100/80 border border-slate-200/80 text-[11px] font-bold text-slate-600">
                        <div className="lg:col-span-5">عنوان و کد پروژه</div>
                        <div className="lg:col-span-2">مرحله گردش کار</div>
                        <div className="lg:col-span-2">وضعیت و مشارکت</div>
                        <div className="lg:col-span-1">مهلت و برآورد</div>
                        <div className="lg:col-span-2 text-left">اقدام سریع</div>
                      </div>

                      <div className="space-y-2">
                        {filteredProjectList.map((prj) => (
                          <ProjectCard
                            key={prj.id}
                            project={prj}
                            currentUser={currentUser}
                            dynamicFields={dynamicFields}
                            entities={customEntities}
                            viewContext="project_list"
                            isExpanded={Boolean(expandedListProjectIds[prj.id])}
                            onToggleExpand={() =>
                              setExpandedListProjectIds((prev) => ({
                                ...prev,
                                [prj.id]: !prev[prj.id],
                              }))
                            }
                            onViewProject={(p) => {
                              if (p.recordKind === 'FORM') setViewingFormSubmission(p);
                            }}
                            onOpenVoteModal={(p) => setVotingProject(p)}
                            onOpenWorkflowModal={(p) => setWorkflowProject(p)}
                            onEditProject={(p) => {
                              if (p.recordKind === 'FORM') {
                                setEditingFormSubmission(p);
                              } else {
                                setEditingProject(p);
                                setShowCreateModal(true);
                              }
                            }}
                            onDeleteProject={handleDeleteProject}
                            onRefreshData={refreshData}
                          />
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* ===================== TAB: FORMS & FORM BUILDER (فرم‌ها و فرم‌ساز) ===================== */}
          {activeTab === 'forms' && (
            <FormsWorkspace
              currentUser={currentUser}
              forms={customForms}
              submissions={formSubmissions}
              workflows={workflows}
              entities={customEntities}
              dynamicFields={dynamicFields}
              onRefreshData={refreshData}
              onOpenWorkflowModal={(p) => setWorkflowProject(p)}
              onOpenVoteModal={(p) => setVotingProject(p)}
            />
          )}

          {/* ===================== TAB: SINGLE FORM WORKSPACE (فرم اختصاصی از سایدبار) ===================== */}
          {activeTab === 'form_view' && selectedSidebarForm && (
            <SingleFormWorkspace
              form={selectedSidebarForm}
              currentUser={currentUser}
              submissions={formSubmissions}
              workflows={workflows}
              entities={customEntities}
              dynamicFields={dynamicFields}
              onRefreshData={refreshData}
              onOpenWorkflowModal={(p) => setWorkflowProject(p)}
              onOpenVoteModal={(p) => setVotingProject(p)}
            />
          )}

          {/* ===================== TAB: ORG CHART & PERMISSION TREE ===================== */}
          {activeTab === 'org' && (
            <OrgHierarchyChart
              positions={positions}
              users={users}
              currentUser={currentUser}
              onRefresh={refreshOrgAndUsersData}
            />
          )}

          {/* ===================== TAB: PROJECT STRUCTURES (ساختارهای سازمانی) ===================== */}
          {activeTab === 'structures' && (
            <ProjectStructuresManager
              structures={projectStructures}
              positions={positions}
              users={users}
              currentUser={currentUser}
              onRefresh={refreshStructuresData}
            />
          )}

          {/* ===================== TAB: WORKFLOWS (طراحی و رهگیری گردش کار پروژه‌ها) ===================== */}
          {activeTab === 'workflows' && (
            <WorkflowManager
              workflows={workflows}
              positions={positions}
              structures={projectStructures}
              projectTypes={projectTypes}
              customForms={customForms}
              users={users}
              currentUser={currentUser}
              onRefresh={refreshWorkflowsData}
              onOpenWorkflowModalByProjectId={(projectId) => {
                openProjectById(projectId);
              }}
            />
          )}

          {/* ===================== TAB: DYNAMIC FIELDS BUILDER & PROJECT TYPES ===================== */}
          {activeTab === 'fields' && (
            <DynamicFieldsManager
              fields={dynamicFields}
              projectTypes={projectTypes}
              entities={customEntities}
              workflows={workflows}
              currentUser={currentUser}
              onRefresh={refreshDynamicFieldsData}
            />
          )}

          {/* ===================== TAB: USERS & POSITIONS ===================== */}
          {activeTab === 'users' && (
            <UsersPositionsManager
              users={users}
              positions={positions}
              currentUser={currentUser}
              onRefresh={refreshOrgAndUsersData}
            />
          )}

          {/* ===================== TAB: COUNCIL CHAT ===================== */}
          {activeTab === 'chat' && (
            <CouncilChat
              currentUser={currentUser}
              users={users}
              projects={allProjects.length > 0 ? allProjects : projects}
            />
          )}

          {/* ===================== TAB: STATS & DASHBOARD ===================== */}
          {activeTab === 'stats' && (
            <StatsView
              stats={stats}
              projects={allProjects.length > 0 ? allProjects : projects}
              users={users}
            />
          )}

          {/* ===================== TAB: SYSTEM SETTINGS (تنظیمات سامانه و مهلت ارزیابی) ===================== */}
          {activeTab === 'settings' && (
            <SystemSettingsView
              currentUser={currentUser}
            />
          )}

          {/* ===================== TAB: SMS TEST LAB (صفحه اختصاصی تست ارسال پیامک) ===================== */}
          {activeTab === 'smstest' && (
            <SmsTestLab />
          )}

          {/* ===================== TAB: TECHNICAL DOCS (/docs - فقط برای کاربر ghavabesh) ===================== */}
          {activeTab === 'docs' && (
            <DocsView
              currentUser={currentUser}
              onBackToApp={() => {
                if (typeof window !== 'undefined' && window.location.pathname.toLowerCase().startsWith('/docs')) {
                  window.history.pushState(null, '', '/');
                }
                setActiveTab('projects');
              }}
            />
          )}

        </main>
      </div>

      {/* Voting Modal */}
      {votingProject && (
        <VotingModal
          project={votingProject}
          onClose={() => setVotingProject(null)}
          onVoteSuccess={refreshData}
        />
      )}

      {/* Workflow Transition Modal */}
      {workflowProject && (
        <WorkflowTransitionModal
          project={workflowProject}
          currentUser={currentUser}
          onClose={() => setWorkflowProject(null)}
          onSuccess={refreshData}
          onOpenEditProject={(prj) => {
            if (prj.recordKind === 'FORM') {
              setEditingFormSubmission(prj);
            } else {
              setEditingProject(prj);
              setShowCreateModal(true);
            }
          }}
        />
      )}

      {/* Create / Edit Project Modal */}
      {showCreateModal && (
        <CreateProjectModal
          dynamicFields={dynamicFields}
          projectTypes={projectTypes}
          entities={customEntities}
          onEntitiesUpdated={refreshDynamicFieldsData}
          currentUser={currentUser}
          onClose={() => {
            setShowCreateModal(false);
            setEditingProject(null);
          }}
          onSuccess={refreshData}
          editProject={editingProject}
          workflows={workflows}
        />
      )}

      {/* View Submitted Custom Form Modal (Read-Only) */}
      {viewingFormSubmission && (
        <FormSubmissionModal
          form={customForms.find((f) => f.id === viewingFormSubmission.formId) || null}
          editSubmission={viewingFormSubmission}
          readOnly
          workflows={workflows}
          entities={customEntities}
          currentUser={currentUser}
          onClose={() => setViewingFormSubmission(null)}
          onSuccess={refreshData}
          onRefreshEntities={refreshDynamicFieldsData}
          onSwitchToEdit={() => {
            const target = viewingFormSubmission;
            setViewingFormSubmission(null);
            setEditingFormSubmission(target);
          }}
          onOpenWorkflow={() => {
            const target = viewingFormSubmission;
            setViewingFormSubmission(null);
            setWorkflowProject(target);
          }}
        />
      )}

      {/* Edit Submitted Custom Form Modal (from Cartable / Tracking) */}
      {editingFormSubmission && (
        <FormSubmissionModal
          form={customForms.find((f) => f.id === editingFormSubmission.formId) || null}
          editSubmission={editingFormSubmission}
          workflows={workflows}
          entities={customEntities}
          currentUser={currentUser}
          onClose={() => setEditingFormSubmission(null)}
          onSuccess={refreshData}
          onRefreshEntities={refreshDynamicFieldsData}
        />
      )}

      {/* Live Push Notification Toast Stack */}
      {toastNotifs.length > 0 && (
        <div className="fixed bottom-5 left-5 z-50 flex flex-col gap-2.5 max-w-sm w-[calc(100%-2.5rem)] pointer-events-none">
          {toastNotifs.map((toast) => {
            const accent =
              toast.severity === 'success'
                ? 'border-emerald-300 bg-white'
                : toast.severity === 'warning'
                ? 'border-amber-300 bg-white'
                : toast.severity === 'danger'
                ? 'border-rose-300 bg-white'
                : 'border-sky-300 bg-white';
            const iconBg =
              toast.severity === 'success'
                ? 'bg-emerald-100 text-emerald-700'
                : toast.severity === 'warning'
                ? 'bg-amber-100 text-amber-700'
                : toast.severity === 'danger'
                ? 'bg-rose-100 text-rose-700'
                : 'bg-sky-100 text-sky-700';
            return (
              <div
                key={toast.id}
                className={`pointer-events-auto rounded-2xl border-2 p-3.5 shadow-xl flex items-start gap-3 animate-in slide-in-from-bottom-3 duration-200 ${accent}`}
              >
                <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${iconBg}`}>
                  <BellRing className="w-4 h-4" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-start justify-between gap-2">
                    <h4 className="text-xs font-extrabold text-slate-900 leading-snug">
                      {toast.title}
                    </h4>
                    <button
                      type="button"
                      onClick={() => setToastNotifs((prev) => prev.filter((t) => t.id !== toast.id))}
                      className="p-0.5 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition cursor-pointer shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <p className="text-[11px] text-slate-600 mt-1 leading-relaxed line-clamp-3 whitespace-pre-line">
                    {toast.message}
                  </p>
                  {toast.projectId && (
                    <button
                      type="button"
                      onClick={() => {
                        setToastNotifs((prev) => prev.filter((t) => t.id !== toast.id));
                        handleOpenNotificationProject(toast);
                      }}
                      className="mt-2 inline-flex items-center gap-1 text-[11px] font-bold text-indigo-600 hover:text-indigo-800 cursor-pointer"
                    >
                      <span>مشاهده پرونده</span>
                      <ExternalLink className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* PWA Offline indicator */}
      <OfflineIndicator />

    </div>
  );
}
