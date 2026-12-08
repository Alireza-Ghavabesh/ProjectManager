import React, { useEffect, useMemo, useState } from 'react';
import {
  ProjectStructure,
  StructurePositionNode,
  User,
  WorkflowDynamicRoutingConfig,
  WorkflowStep,
} from '../types';
import { api } from '../services/api';
import {
  Briefcase,
  CheckCircle2,
  Flag,
  GitBranch,
  Route,
  Search,
  UserCheck,
  Users,
  X,
} from 'lucide-react';

export interface DynamicTargetDraft {
  targetKind: 'POSITIONS' | 'STEP' | 'USERS' | 'CREATOR' | 'END_APPROVED';
  positionRefs: Array<{ positionId: string; structureId?: string | null }>;
  positionUserSelections?: Record<string, string[]>;
  stepOrder: number;
  userIds: string[];
  taskTitle: string;
  customNote: string;
  priority: 'NORMAL' | 'URGENT' | 'IMMEDIATE';
  afterAction: 'NEXT_STEP' | 'RETURN_TO_SENDER_STEP' | 'DYNAMIC_CHAIN' | 'END_APPROVED' | 'CUSTOM_STEP';
  continuationStepOrder?: number | null;
}

interface WorkflowDynamicTargetPickerProps {
  value: DynamicTargetDraft;
  onChange: (next: DynamicTargetDraft) => void;
  steps: WorkflowStep[];
  currentStepOrder: number;
  dynamicConfig?: WorkflowDynamicRoutingConfig;
  disabled?: boolean;
  isAdminOverride?: boolean;
}

export const WorkflowDynamicTargetPicker: React.FC<WorkflowDynamicTargetPickerProps> = ({
  value,
  onChange,
  steps,
  currentStepOrder,
  dynamicConfig,
  disabled = false,
  isAdminOverride = false,
}) => {
  const [structures, setStructures] = useState<ProjectStructure[]>([]);
  const [selectedStructureId, setSelectedStructureId] = useState<string>('');
  const [structPosCache, setStructPosCache] = useState<Record<string, StructurePositionNode[]>>({});
  const [usersList, setUsersList] = useState<User[]>([]);
  const [userSearch, setUserSearch] = useState('');
  const [loadingData, setLoadingData] = useState(true);

  const cfg: WorkflowDynamicRoutingConfig = useMemo(
    () => ({
      targetScope: 'BOTH_STEPS_AND_POSITIONS',
      allowPickUsers: true,
      allowMultipleTargets: true,
      allowCreatorTarget: true,
      allowEndApproved: true,
      defaultAfterAction: 'RETURN_TO_SENDER_STEP',
      allowSenderChooseAfterAction: true,
      allowCustomTaskTitle: true,
      ...(dynamicConfig || {}),
    }),
    [dynamicConfig]
  );

  const allowedRefs = Array.isArray(cfg.allowedPositionRefs) ? cfg.allowedPositionRefs : [];
  const restrictedPositions =
    !isAdminOverride &&
    cfg.targetScope === 'ALLOWED_POSITIONS' &&
    allowedRefs.length > 0;

  const canPickPositions = isAdminOverride || cfg.targetScope !== 'WORKFLOW_STEPS';
  const canPickSteps =
    steps.length > 0 &&
    (isAdminOverride ||
      cfg.targetScope === 'WORKFLOW_STEPS' ||
      cfg.targetScope === 'BOTH_STEPS_AND_POSITIONS');
  const canPickUsers =
    isAdminOverride || (cfg.allowPickUsers !== false && cfg.targetScope !== 'WORKFLOW_STEPS');
  const canPickCreator = isAdminOverride || cfg.allowCreatorTarget !== false;
  const canPickEndApproved = isAdminOverride || cfg.allowEndApproved !== false;
  const allowMulti = isAdminOverride || cfg.allowMultipleTargets !== false;

  useEffect(() => {
    let active = true;
    setLoadingData(true);
    Promise.all([
      api.getProjectStructures().catch(() => [] as ProjectStructure[]),
      api.getUsers().catch(() => [] as User[]),
    ])
      .then(async ([structs, usrs]) => {
        if (!active) return;
        setStructures(structs);
        setUsersList(usrs);
        const initialStructId =
          allowedRefs[0]?.structureId ||
          structs[0]?.id ||
          '';
        setSelectedStructureId(initialStructId);

        // Preload positions for structures referenced by allowedPositionRefs or initial structure
        const structIdsToLoad = Array.from(
          new Set(
            [
              initialStructId,
              ...allowedRefs.map((r) => r.structureId || ''),
            ].filter(Boolean)
          )
        );
        const cacheEntries: Record<string, StructurePositionNode[]> = {};
        await Promise.all(
          structIdsToLoad.map(async (sid) => {
            try {
              const res = await api.getStructurePositions(sid);
              cacheEntries[sid] = res.positions || [];
            } catch {
              cacheEntries[sid] = [];
            }
          })
        );
        if (active) {
          setStructPosCache((prev) => ({ ...prev, ...cacheEntries }));
        }
      })
      .finally(() => {
        if (active) setLoadingData(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!selectedStructureId || structPosCache[selectedStructureId]) return;
    api
      .getStructurePositions(selectedStructureId)
      .then((res) => {
        setStructPosCache((prev) => ({ ...prev, [selectedStructureId]: res.positions || [] }));
      })
      .catch(() => {});
  }, [selectedStructureId, structPosCache]);

  // Ensure initial targetKind is permitted
  useEffect(() => {
    if (value.targetKind === 'POSITIONS' && !canPickPositions) {
      if (canPickSteps) onChange({ ...value, targetKind: 'STEP' });
      else if (canPickUsers) onChange({ ...value, targetKind: 'USERS' });
    } else if (value.targetKind === 'STEP' && !canPickSteps) {
      if (canPickPositions) onChange({ ...value, targetKind: 'POSITIONS' });
    } else if (value.targetKind === 'USERS' && !canPickUsers) {
      if (canPickPositions) onChange({ ...value, targetKind: 'POSITIONS' });
    }
  }, [canPickPositions, canPickSteps, canPickUsers]);

  const activeStructPositions = useMemo(() => {
    const raw = selectedStructureId ? structPosCache[selectedStructureId] || [] : [];
    if (!restrictedPositions) return raw;
    return raw.filter((sp) =>
      allowedRefs.some(
        (ar) => ar.positionId === sp.positionId && (!ar.structureId || ar.structureId === selectedStructureId)
      )
    );
  }, [selectedStructureId, structPosCache, restrictedPositions, allowedRefs]);

  const availableSteps = useMemo(() => {
    const allowedOrds = Array.isArray(cfg.allowedStepOrders) ? cfg.allowedStepOrders : [];
    if (!isAdminOverride && cfg.targetScope === 'WORKFLOW_STEPS' && allowedOrds.length > 0) {
      return steps.filter((s) => allowedOrds.includes(Number(s.stepOrder)));
    }
    return steps;
  }, [steps, cfg.allowedStepOrders, cfg.targetScope, isAdminOverride]);

  const makePosKey = (positionId: string, structureId?: string | null) =>
    `${structureId || ''}::${positionId}`;

  const getPositionDisplay = (pid: string, sid?: string | null) => {
    const structTitle = sid ? structures.find((s) => s.id === sid)?.title : null;
    if (sid && structPosCache[sid]) {
      const node = structPosCache[sid].find((sp) => sp.positionId === pid);
      if (node) {
        return {
          title: node.title,
          structTitle,
          usersCount: node.users?.length || 0,
          users: node.users || [],
        };
      }
    }
    return {
      title: pid,
      structTitle,
      usersCount: 0,
      users: [] as User[],
    };
  };

  const togglePosition = (positionId: string, structureId: string) => {
    const exists = value.positionRefs.some(
      (r) => r.positionId === positionId && (r.structureId || '') === (structureId || '')
    );
    const nextUserMap = { ...(value.positionUserSelections || {}) };
    const posKey = makePosKey(positionId, structureId);
    if (exists) {
      delete nextUserMap[posKey];
      onChange({
        ...value,
        positionRefs: value.positionRefs.filter(
          (r) => !(r.positionId === positionId && (r.structureId || '') === (structureId || ''))
        ),
        positionUserSelections: nextUserMap,
      });
    } else {
      const next = allowMulti
        ? [...value.positionRefs, { positionId, structureId }]
        : [{ positionId, structureId }];
      const prunedMap = allowMulti ? nextUserMap : {};
      onChange({
        ...value,
        positionRefs: next,
        positionUserSelections: prunedMap,
      });
    }
  };

  const setWholePositionMembers = (positionId: string, structureId?: string | null) => {
    const posKey = makePosKey(positionId, structureId);
    const nextUserMap = { ...(value.positionUserSelections || {}) };
    delete nextUserMap[posKey];
    onChange({
      ...value,
      positionUserSelections: nextUserMap,
    });
  };

  const togglePositionMember = (
    positionId: string,
    structureId: string | null | undefined,
    userId: string
  ) => {
    const posKey = makePosKey(positionId, structureId);
    const nextUserMap = { ...(value.positionUserSelections || {}) };
    const currentPicked = Array.isArray(nextUserMap[posKey]) ? nextUserMap[posKey] : [];
    const exists = currentPicked.includes(userId);
    if (exists) {
      const remaining = currentPicked.filter((id) => id !== userId);
      if (remaining.length === 0) {
        delete nextUserMap[posKey];
      } else {
        nextUserMap[posKey] = remaining;
      }
    } else if (allowMulti) {
      nextUserMap[posKey] = [...currentPicked, userId];
    } else {
      // Single-target restriction: keep only this user inside this position
      for (const k of Object.keys(nextUserMap)) {
        delete nextUserMap[k];
      }
      nextUserMap[posKey] = [userId];
    }
    onChange({
      ...value,
      positionUserSelections: nextUserMap,
    });
  };

  const toggleUser = (uid: string) => {
    const exists = value.userIds.includes(uid);
    if (exists) {
      onChange({ ...value, userIds: value.userIds.filter((id) => id !== uid) });
    } else {
      const next = allowMulti ? [...value.userIds, uid] : [uid];
      onChange({ ...value, userIds: next });
    }
  };

  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    if (!q) return usersList;
    return usersList.filter(
      (u) =>
        (u.name || '').toLowerCase().includes(q) ||
        (u.username || '').toLowerCase().includes(q) ||
        (u.positionTitle || '').toLowerCase().includes(q)
    );
  }, [usersList, userSearch]);

  const showsAfterAction =
    value.targetKind === 'POSITIONS' ||
    value.targetKind === 'USERS' ||
    value.targetKind === 'CREATOR';

  return (
    <div className="p-3.5 rounded-2xl bg-indigo-50/70 border border-indigo-200 space-y-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="font-black text-indigo-950 flex items-center gap-1.5">
          <Route className="w-4 h-4 text-indigo-600 shrink-0" />
          <span>{cfg.promptTitle?.trim() || 'انتخاب مقصد ارسال بعدی در کارتابل'}</span>
        </div>
        {loadingData && (
          <span className="text-[10px] text-indigo-600 font-semibold">در حال بارگذاری...</span>
        )}
      </div>

      {/* Mode Tabs */}
      <div className="flex flex-wrap gap-1.5">
        {canPickPositions && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => onChange({ ...value, targetKind: 'POSITIONS' })}
            className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-bold flex items-center gap-1 cursor-pointer transition ${
              value.targetKind === 'POSITIONS'
                ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                : 'bg-white text-slate-700 border-slate-200 hover:border-indigo-300'
            }`}
          >
            <Briefcase className="w-3.5 h-3.5" />
            <span>سمت سازمانی</span>
          </button>
        )}

        {canPickUsers && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => onChange({ ...value, targetKind: 'USERS' })}
            className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-bold flex items-center gap-1 cursor-pointer transition ${
              value.targetKind === 'USERS'
                ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                : 'bg-white text-slate-700 border-slate-200 hover:border-indigo-300'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            <span>کاربر خاص</span>
          </button>
        )}

        {canPickSteps && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => onChange({ ...value, targetKind: 'STEP' })}
            className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-bold flex items-center gap-1 cursor-pointer transition ${
              value.targetKind === 'STEP'
                ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                : 'bg-white text-slate-700 border-slate-200 hover:border-indigo-300'
            }`}
          >
            <GitBranch className="w-3.5 h-3.5" />
            <span>گام گردش کار</span>
          </button>
        )}

        {canPickCreator && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => onChange({ ...value, targetKind: 'CREATOR' })}
            className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-bold flex items-center gap-1 cursor-pointer transition ${
              value.targetKind === 'CREATOR'
                ? 'bg-amber-600 text-white border-amber-600 shadow-xs'
                : 'bg-white text-slate-700 border-slate-200 hover:border-amber-300'
            }`}
          >
            <UserCheck className="w-3.5 h-3.5" />
            <span>ثبت‌کننده اولیه</span>
          </button>
        )}

        {canPickEndApproved && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => onChange({ ...value, targetKind: 'END_APPROVED' })}
            className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-bold flex items-center gap-1 cursor-pointer transition ${
              value.targetKind === 'END_APPROVED'
                ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                : 'bg-white text-slate-700 border-slate-200 hover:border-emerald-300'
            }`}
          >
            <Flag className="w-3.5 h-3.5" />
            <span>تصویب نهایی</span>
          </button>
        )}
      </div>

      {/* Mode 1: Organizational Positions by Structure (with direct per-member selection) */}
      {value.targetKind === 'POSITIONS' && (
        <div className="p-3 rounded-xl bg-white border border-indigo-200/80 space-y-2.5">
          {value.positionRefs.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {value.positionRefs.map((ref, idx) => {
                const info = getPositionDisplay(ref.positionId, ref.structureId);
                const posKey = makePosKey(ref.positionId, ref.structureId);
                const pickedUids = value.positionUserSelections?.[posKey] || [];
                const pickedNames =
                  pickedUids.length > 0
                    ? pickedUids
                        .map((uid) => info.users.find((u) => u.id === uid)?.name || usersList.find((u) => u.id === uid)?.name || uid)
                        .join('، ')
                    : null;
                return (
                  <span
                    key={`${ref.positionId}-${ref.structureId || 'any'}-${idx}`}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-bold ${
                      pickedNames
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                        : 'bg-indigo-50 border-indigo-200 text-indigo-950'
                    }`}
                  >
                    <CheckCircle2 className={`w-3 h-3 ${pickedNames ? 'text-emerald-600' : 'text-indigo-600'}`} />
                    <span>{info.title}</span>
                    {info.structTitle && (
                      <span className="text-[10px] font-normal opacity-80">
                        ({info.structTitle})
                      </span>
                    )}
                    {pickedNames && (
                      <span className="text-[10px] font-extrabold text-emerald-800 bg-white/80 px-1.5 py-0.2 rounded border border-emerald-200">
                        فقط: {pickedNames}
                      </span>
                    )}
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => {
                        const nextMap = { ...(value.positionUserSelections || {}) };
                        delete nextMap[posKey];
                        onChange({
                          ...value,
                          positionRefs: value.positionRefs.filter((_, i) => i !== idx),
                          positionUserSelections: nextMap,
                        });
                      }}
                      className="text-slate-400 hover:text-rose-600 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                );
              })}
            </div>
          )}

          <div>
            <label className="block text-[10px] font-bold text-slate-600 mb-1">
              ساختار سازمانی:
            </label>
            <select
              disabled={disabled}
              value={selectedStructureId}
              onChange={(e) => setSelectedStructureId(e.target.value)}
              className="w-full rounded-xl bg-slate-50 border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-900"
            >
              {structures.map((st) => (
                <option key={st.id} value={st.id}>
                  {st.title}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[10px] font-bold text-slate-600 mb-1">
              {allowMulti ? 'سمت(های) مقصد را انتخاب کنید:' : 'سمت مقصد را انتخاب کنید:'}
            </label>
            {activeStructPositions.length === 0 ? (
              <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-[11px] text-slate-500 text-center">
                سمت مجازی در این ساختار یافت نشد.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-44 overflow-y-auto p-1">
                {activeStructPositions.map((sp) => {
                  const isSelected = value.positionRefs.some(
                    (r) =>
                      r.positionId === sp.positionId &&
                      (r.structureId || '') === selectedStructureId
                  );
                  const namesPreview =
                    sp.users && sp.users.length > 0
                      ? sp.users.map((u) => u.name).join('، ')
                      : 'بدون متصدی';
                  return (
                    <button
                      key={sp.id}
                      type="button"
                      disabled={disabled}
                      onClick={() => togglePosition(sp.positionId, selectedStructureId)}
                      className={`p-2 rounded-xl border text-right transition cursor-pointer flex items-start justify-between gap-2 ${
                        isSelected
                          ? 'bg-indigo-50 border-indigo-500 ring-1 ring-indigo-500/30 text-indigo-950'
                          : 'bg-slate-50/70 border-slate-200 hover:border-indigo-300 text-slate-800'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-[11px] font-bold truncate">{sp.title}</div>
                        <div className="text-[10px] text-slate-500 truncate">{namesPreview}</div>
                      </div>
                      <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-white border border-slate-200 shrink-0 tabular-nums">
                        {sp.users?.length || 0} نفر
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Direct member-in-position picker for any selected position */}
          {value.positionRefs.some((ref) => getPositionDisplay(ref.positionId, ref.structureId).users.length > 0) && (
            <div className="p-2.5 rounded-xl bg-emerald-50/60 border border-emerald-200 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-black text-emerald-950 flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5 text-emerald-600" />
                  تعیین ارسال به کل سمت یا شخص مشخص از داخل سمت:
                </span>
              </div>
              <div className="space-y-2">
                {value.positionRefs.map((ref, idx) => {
                  const info = getPositionDisplay(ref.positionId, ref.structureId);
                  if (info.users.length === 0) return null;
                  const posKey = makePosKey(ref.positionId, ref.structureId);
                  const pickedIds = value.positionUserSelections?.[posKey] || [];
                  const isWholePosition = pickedIds.length === 0;
                  return (
                    <div
                      key={`${posKey}-${idx}`}
                      className="p-2 rounded-lg bg-white border border-emerald-200/80 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2 text-[10px]">
                        <span className="font-bold text-slate-800">
                          {info.title}
                          {info.structTitle ? ` (${info.structTitle})` : ''}
                        </span>
                        <span className="text-slate-500">
                          {isWholePosition
                            ? `ارسال به همه (${info.users.length} نفر)`
                            : `فقط ${pickedIds.length} نفر انتخاب‌شده`}
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          disabled={disabled}
                          onClick={() => setWholePositionMembers(ref.positionId, ref.structureId)}
                          className={`px-2 py-1 rounded-lg border text-[10px] font-bold cursor-pointer transition ${
                            isWholePosition
                              ? 'bg-indigo-600 text-white border-indigo-600'
                              : 'bg-slate-50 text-slate-700 border-slate-200 hover:border-indigo-300'
                          }`}
                        >
                          همه اعضای سمت ({info.users.length} نفر)
                        </button>
                        {info.users.map((u) => {
                          const isUserPicked = pickedIds.includes(u.id);
                          return (
                            <button
                              key={u.id}
                              type="button"
                              disabled={disabled}
                              onClick={() => togglePositionMember(ref.positionId, ref.structureId, u.id)}
                              className={`px-2 py-1 rounded-lg border text-[10px] font-bold flex items-center gap-1 cursor-pointer transition ${
                                isUserPicked
                                  ? 'bg-emerald-600 text-white border-emerald-600 shadow-2xs'
                                  : 'bg-white text-slate-800 border-slate-200 hover:border-emerald-400'
                              }`}
                            >
                              <UserCheck className="w-3 h-3" />
                              <span>{u.name}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Mode 2: Specific Users */}
      {value.targetKind === 'USERS' && (
        <div className="p-3 rounded-xl bg-white border border-indigo-200/80 space-y-2">
          {value.userIds.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {value.userIds.map((uid) => {
                const u = usersList.find((x) => x.id === uid);
                return (
                  <span
                    key={uid}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-[11px] font-bold text-emerald-950"
                  >
                    <span>{u?.name || uid}</span>
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => toggleUser(uid)}
                      className="text-slate-400 hover:text-rose-600 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                );
              })}
            </div>
          )}

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={userSearch}
              onChange={(e) => setUserSearch(e.target.value)}
              placeholder="جستجوی نام یا نام کاربری..."
              className="w-full rounded-xl bg-slate-50 border border-slate-300 pr-8 pl-3 py-1.5 text-xs text-slate-900"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-40 overflow-y-auto p-1">
            {filteredUsers.map((u) => {
              const isSelected = value.userIds.includes(u.id);
              const posSummary =
                u.structurePositions && u.structurePositions.length > 0
                  ? u.structurePositions.map((sp) => `${sp.positionTitle} (${sp.structureTitle})`).join(' · ')
                  : u.positionTitle || `@${u.username}`;
              return (
                <button
                  key={u.id}
                  type="button"
                  disabled={disabled}
                  onClick={() => toggleUser(u.id)}
                  className={`p-2 rounded-xl border text-right transition cursor-pointer flex items-center justify-between gap-2 ${
                    isSelected
                      ? 'bg-emerald-50 border-emerald-500 ring-1 ring-emerald-500/30 text-emerald-950'
                      : 'bg-slate-50/70 border-slate-200 hover:border-indigo-300 text-slate-800'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-[11px] font-bold truncate">{u.name}</div>
                    <div className="text-[10px] text-slate-500 truncate">{posSummary}</div>
                  </div>
                  {isSelected && <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Mode 3: Workflow Step */}
      {value.targetKind === 'STEP' && (
        <div className="p-3 rounded-xl bg-white border border-indigo-200/80 space-y-2">
          <label className="block text-[10px] font-bold text-slate-600">
            گام مقصد در همین گردش کار:
          </label>
          <select
            disabled={disabled}
            value={value.stepOrder}
            onChange={(e) => onChange({ ...value, stepOrder: parseInt(e.target.value, 10) })}
            className="w-full rounded-xl bg-slate-50 border border-slate-300 px-3 py-2 text-xs font-bold text-slate-900"
          >
            {availableSteps.map((st) => (
              <option key={st.id} value={st.stepOrder}>
                گام {st.stepOrder}: {st.title}
                {st.stepOrder === currentStepOrder ? ' (گام فعلی)' : ''}
              </option>
            ))}
          </select>
        </div>
      )}

      {/* Post-Action & Optional Task Details */}
      {showsAfterAction && (
        <div className="p-3 rounded-xl bg-white border border-indigo-200/80 space-y-2.5">
          {(cfg.allowSenderChooseAfterAction !== false || isAdminOverride) && (
            <div className="space-y-1.5">
              <label className="block text-[10px] font-bold text-indigo-950">
                پس از تایید و بررسی توسط مقصد انتخاب‌شده چه اتفاقی بیفتد؟
              </label>
              <select
                disabled={disabled}
                value={value.afterAction}
                onChange={(e) =>
                  onChange({
                    ...value,
                    afterAction: e.target.value as DynamicTargetDraft['afterAction'],
                  })
                }
                className="w-full rounded-xl bg-slate-50 border border-slate-300 px-3 py-1.5 text-[11px] font-bold text-slate-900"
              >
                <option value="RETURN_TO_SENDER_STEP">
                  استعلام / بازگشت به کارتابل همین مرحله (گام {currentStepOrder}) پس از تایید
                </option>
                <option value="NEXT_STEP">ادامه به گام بعدی گردش کار پس از تایید</option>
                <option value="DYNAMIC_CHAIN">
                  مقصد هم بتواند سمت یا نفر بعدی را به‌صورت زنجیره‌ای انتخاب کند
                </option>
                <option value="CUSTOM_STEP">انتقال به یک گام مشخص پس از تایید</option>
                <option value="END_APPROVED">تصویب نهایی پرونده پس از تایید مقصد</option>
              </select>

              {value.afterAction === 'CUSTOM_STEP' && (
                <select
                  disabled={disabled}
                  value={value.continuationStepOrder || steps[0]?.stepOrder || 1}
                  onChange={(e) =>
                    onChange({
                      ...value,
                      continuationStepOrder: parseInt(e.target.value, 10),
                    })
                  }
                  className="w-full rounded-xl bg-slate-50 border border-slate-300 px-3 py-1.5 text-[11px]"
                >
                  {steps.map((st) => (
                    <option key={st.id} value={st.stepOrder}>
                      ادامه از گام {st.stepOrder}: {st.title}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}

          {(cfg.allowCustomTaskTitle !== false || isAdminOverride) && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <div className="sm:col-span-2">
                <label className="block text-[10px] font-bold text-slate-600 mb-1">
                  عنوان کار در کارتابل مقصد (اختیاری):
                </label>
                <input
                  type="text"
                  disabled={disabled}
                  value={value.taskTitle}
                  onChange={(e) => onChange({ ...value, taskTitle: e.target.value })}
                  placeholder="مثلاً: بررسی فنی / اعلام نظر کارشناسی..."
                  className="w-full rounded-xl bg-slate-50 border border-slate-300 px-2.5 py-1.5 text-[11px] text-slate-900"
                />
              </div>

              <div>
                <label className="block text-[10px] font-bold text-slate-600 mb-1">
                  اولویت:
                </label>
                <select
                  disabled={disabled}
                  value={value.priority}
                  onChange={(e) =>
                    onChange({
                      ...value,
                      priority: e.target.value as DynamicTargetDraft['priority'],
                    })
                  }
                  className="w-full rounded-xl bg-slate-50 border border-slate-300 px-2 py-1.5 text-[11px] font-bold text-slate-900"
                >
                  <option value="NORMAL">عادی</option>
                  <option value="URGENT">فوری</option>
                  <option value="IMMEDIATE">آنی / خیلی فوری</option>
                </select>
              </div>
            </div>
          )}

          <div>
            <label className="block text-[10px] font-bold text-slate-600 mb-1">
              دستور / پیام اختصاصی برای گیرنده در کارتابل (اختیاری):
            </label>
            <input
              type="text"
              disabled={disabled}
              value={value.customNote}
              onChange={(e) => onChange({ ...value, customNote: e.target.value })}
              placeholder="توضیح کوتاه جهت نمایش بالای پنجره اقدام گیرنده..."
              className="w-full rounded-xl bg-slate-50 border border-slate-300 px-2.5 py-1.5 text-[11px] text-slate-900"
            />
          </div>
        </div>
      )}
    </div>
  );
};
