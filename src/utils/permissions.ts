import { User } from '../types';

export const FORM_ACCESS_PERMISSION_PREFIX = 'form_access.';

export const EXPLICIT_ONLY_PERMISSIONS = new Set([
  'projects.manual_approve',
  'projects.edit_workflow_vote',
  'project_list.view',
  'project_list.create',
  'project_list.edit',
  'project_list.delete',
]);

export const FORMS_TAB_LEAF_PERMISSIONS = [
  'forms.view',
  'forms.submit',
  'forms.create',
  'forms.manage',
  'forms.view_all',
  'forms.edit',
  'forms.delete',
];

export const PROJECT_ACCESS_PERMISSIONS = [
  'projects.view',
  'projects.cartable.view',
  'projects.create',
  'projects.edit',
  'projects.delete',
  'projects.workflow.forward',
  'voting.cast',
  'voting.confidential.view_all',
  'project_list.view',
];

export const CARTABLE_TAB_PERMISSIONS = [
  'projects.view',
  'projects.cartable.view',
  'projects.create',
  'projects.edit',
  'projects.delete',
  'projects.workflow.forward',
  'workflow.forward',
  'voting.cast',
  'voting.confidential.view_all',
  'forms.cartable_approve',
];

export function hasProjectAccess(user: User | null | undefined): boolean {
  return hasPerm(user, PROJECT_ACCESS_PERMISSIONS);
}

export function hasPerm(user: User | null | undefined, code: string | string[]): boolean {
  if (!user) return false;
  const perms = Array.isArray(user.permissions) ? user.permissions : [];
  const checkSingle = (c: string) => {
    if (EXPLICIT_ONLY_PERMISSIONS.has(c)) {
      return perms.includes(c);
    }
    return user.role === 'ADMIN' || perms.includes(c);
  };
  if (Array.isArray(code)) {
    return code.some((c) => checkSingle(c));
  }
  return checkSingle(code);
}

export function hasAnyPerm(user: User | null | undefined, codes: string[]): boolean {
  return hasPerm(user, codes);
}

export function hasAllPerms(user: User | null | undefined, codes: string[]): boolean {
  if (!user) return false;
  const perms = Array.isArray(user.permissions) ? user.permissions : [];
  return codes.every((c) => {
    if (EXPLICIT_ONLY_PERMISSIONS.has(c)) {
      return perms.includes(c);
    }
    return user.role === 'ADMIN' || perms.includes(c);
  });
}

export function getSpecificFormIds(user: User | null | undefined): string[] {
  if (!user || !Array.isArray(user.permissions)) return [];
  const ids: string[] = [];
  for (const code of user.permissions) {
    if (typeof code === 'string' && code.startsWith(FORM_ACCESS_PERMISSION_PREFIX)) {
      const fid = code.slice(FORM_ACCESS_PERMISSION_PREFIX.length).trim();
      if (fid) ids.push(fid);
    }
  }
  return ids;
}

export function hasAnySpecificFormPerm(user: User | null | undefined): boolean {
  return getSpecificFormIds(user).length > 0;
}

export function hasFormsTabAccess(user: User | null | undefined): boolean {
  if (!user) return false;
  return hasPerm(user, FORMS_TAB_LEAF_PERMISSIONS) || hasAnySpecificFormPerm(user);
}

