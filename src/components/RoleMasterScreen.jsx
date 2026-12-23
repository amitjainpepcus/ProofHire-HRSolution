import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  Shield,
  Plus,
  Search,
  Eye,
  Edit3,
  Copy,
  CheckCircle2,
  Ban,
  RefreshCw,
  Loader2,
  X,
  Users,
  Lock,
  AlertTriangle,
  Power
} from 'lucide-react';
import toast from 'react-hot-toast';
import DraftStatusBanner from './DraftStatusBanner';
import {
  getRoleMasterList,
  getRoleMasterDetail,
  createRoleMaster,
  updateRoleMaster,
  duplicateRoleMaster,
  setRoleMasterStatus
} from '../services/api';
import { formatShortDate } from '../utils/format';
import {
  ALL_PERMISSIONS,
  PERMISSION_LABELS,
  PERMISSION_DESCRIPTIONS
} from '../utils/permissions';

function buildPermissionCatalog(apiPermissions) {
  if (Array.isArray(apiPermissions) && apiPermissions.length > 0) {
    return apiPermissions;
  }
  return ALL_PERMISSIONS.map((id) => ({
    id,
    label: PERMISSION_LABELS[id] || id,
    description: PERMISSION_DESCRIPTIONS[id] || ''
  }));
}

function RoleFormModal({
  open,
  mode,
  initialRole,
  permissionCatalog,
  saving,
  assistantDraft = null,
  onDraftChange = null,
  onDiscardDraft = null,
  onSave,
  onClose
}) {
  const [roleName, setRoleName] = useState('');
  const [description, setDescription] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [selectedPermissions, setSelectedPermissions] = useState([]);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    if (assistantDraft && assistantDraft.appliedToForm && assistantDraft.data) {
      setRoleName(assistantDraft.data.role_name || '');
      setDescription(assistantDraft.data.description || '');
      setIsActive(assistantDraft.data.is_active !== false);
      setSelectedPermissions(Array.isArray(assistantDraft.data.permissions) ? [...assistantDraft.data.permissions] : []);
    } else if (mode === 'edit' && initialRole) {
      setRoleName(initialRole.role_name || '');
      setDescription(initialRole.description || '');
      setIsActive(Boolean(initialRole.is_active));
      setSelectedPermissions(Array.isArray(initialRole.permissions) ? [...initialRole.permissions] : []);
    } else if (mode === 'duplicate' && initialRole) {
      setRoleName(`${initialRole.role_name || 'Role'} (Copy)`);
      setDescription(initialRole.description || '');
      setIsActive(true);
      setSelectedPermissions(Array.isArray(initialRole.permissions) ? [...initialRole.permissions] : []);
    } else {
      setRoleName('');
      setDescription('');
      setIsActive(true);
      setSelectedPermissions([]);
    }
    setError('');
  }, [open, mode, initialRole, assistantDraft?.draftId, assistantDraft?.assistantRevision, assistantDraft?.appliedToForm]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open) return null;

  const emitDraftSync = (next) => {
    if (onDraftChange && assistantDraft && assistantDraft.appliedToForm) {
      onDraftChange({
        role_name: next.role_name ?? roleName,
        description: next.description ?? description,
        is_active: next.is_active ?? isActive,
        permissions: next.permissions ?? selectedPermissions
      });
    }
  };

  const isSuperAdminSystemRole = mode === 'edit' && initialRole?.role_key === 'super_admin';
  const hasAssignedUsers = mode === 'edit' && (initialRole?.assigned_user_count || 0) > 0;

  const togglePermission = (permId) => {
    if (isSuperAdminSystemRole && (permId === 'manage_users' || permId === 'manage_permissions')) {
      return;
    }
    const nextPerms = selectedPermissions.includes(permId)
      ? selectedPermissions.filter((p) => p !== permId)
      : [...selectedPermissions, permId];
    setSelectedPermissions(nextPerms);
    emitDraftSync({ permissions: nextPerms });
  };

  const selectAllPermissions = () => {
    const allIds = permissionCatalog.map((p) => p.id);
    setSelectedPermissions(allIds);
    emitDraftSync({ permissions: allIds });
  };

  const clearPermissions = () => {
    const cleared = isSuperAdminSystemRole ? ['manage_users', 'manage_permissions'] : [];
    setSelectedPermissions(cleared);
    emitDraftSync({ permissions: cleared });
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    const cleanedName = roleName.trim();
    if (cleanedName.length < 2) {
      setError('Role Name must be at least 2 characters.');
      return;
    }
    if (selectedPermissions.length === 0) {
      setError('Select at least one permission for this role.');
      return;
    }
    setError('');
    onSave({
      role_name: cleanedName,
      description: description.trim(),
      is_active: isActive,
      permissions: selectedPermissions
    });
  };

  const modalTitle =
    mode === 'edit'
      ? `Edit Role — ${initialRole?.role_name || ''}`
      : mode === 'duplicate'
        ? `Duplicate Role — ${initialRole?.role_name || ''}`
        : 'Create New Role';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-3xl w-full max-h-[90vh] overflow-y-auto p-6 space-y-5">
        <div className="flex items-center justify-between pb-3 border-b border-slate-100">
          <div>
            <h3 className="text-base font-semibold text-slate-900">{modalTitle}</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Configure role metadata and select permissions from the {permissionCatalog.length} existing system permissions.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
            aria-label="Close role modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {assistantDraft && assistantDraft.appliedToForm && (
          <DraftStatusBanner
            draft={assistantDraft}
            actionHint="Review role name, description, and permission selections before saving."
            onDiscard={onDiscardDraft}
          />
        )}

        {error && (
          <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700 font-medium">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="sm:col-span-2">
              <label htmlFor="rm-role-name" className="block text-xs font-semibold text-slate-700 mb-1.5">
                Role Name <span className="text-rose-500">*</span>
              </label>
              <input
                id="rm-role-name"
                type="text"
                value={roleName}
                onChange={(e) => {
                  const v = e.target.value;
                  setRoleName(v);
                  emitDraftSync({ role_name: v });
                }}
                placeholder="e.g., Talent Operations Lead"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
              />
            </div>

            <div>
              <label htmlFor="rm-role-status" className="block text-xs font-semibold text-slate-700 mb-1.5">
                Role Status
              </label>
              <select
                id="rm-role-status"
                value={isActive ? 'active' : 'inactive'}
                disabled={isSuperAdminSystemRole || (hasAssignedUsers && isActive)}
                onChange={(e) => {
                  const v = e.target.value === 'active';
                  setIsActive(v);
                  emitDraftSync({ is_active: v });
                }}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600 disabled:bg-slate-100 disabled:text-slate-500"
              >
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </select>
              {isSuperAdminSystemRole && (
                <p className="text-[11px] text-slate-400 mt-1">Super Admin must remain active.</p>
              )}
              {hasAssignedUsers && isActive && !isSuperAdminSystemRole && (
                <p className="text-[11px] text-amber-600 mt-1">
                  Use Deactivate action to safely reassign {initialRole.assigned_user_count} assigned user(s).
                </p>
              )}
            </div>
          </div>

          <div>
            <label htmlFor="rm-role-desc" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Role Description
            </label>
            <textarea
              id="rm-role-desc"
              rows={2}
              value={description}
              onChange={(e) => {
                const v = e.target.value;
                setDescription(v);
                emitDraftSync({ description: v });
              }}
              placeholder="Summarize what users with this role are authorized to do..."
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
            />
          </div>

          <div className="border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-slate-800">
                Permission Selection ({selectedPermissions.length}/{permissionCatalog.length} selected)
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={selectAllPermissions}
                  className="text-[11px] font-semibold text-blue-600 hover:text-blue-700"
                >
                  Select all
                </button>
                <span className="text-slate-300">|</span>
                <button
                  type="button"
                  onClick={clearPermissions}
                  className="text-[11px] font-semibold text-slate-600 hover:text-slate-800"
                >
                  Clear
                </button>
              </div>
            </div>

            <div className="p-3.5 grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-72 overflow-y-auto bg-white">
              {permissionCatalog.map((perm) => {
                const checked = selectedPermissions.includes(perm.id);
                const locked =
                  isSuperAdminSystemRole && (perm.id === 'manage_users' || perm.id === 'manage_permissions');
                return (
                  <label
                    key={perm.id}
                    className={`flex items-start gap-2.5 p-2.5 rounded-xl border text-xs transition-colors ${
                      locked
                        ? 'bg-slate-50 border-slate-200 opacity-80 cursor-not-allowed'
                        : checked
                          ? 'bg-blue-50/50 border-blue-200 cursor-pointer'
                          : 'border-slate-200 hover:bg-slate-50 cursor-pointer'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={locked}
                      onChange={() => togglePermission(perm.id)}
                      className="mt-0.5 rounded text-blue-600 border-slate-300"
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-semibold text-slate-800">{perm.label}</span>
                        <code className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                          {perm.id}
                        </code>
                      </div>
                      {perm.description && (
                        <p className="text-[11px] text-slate-500 mt-0.5 leading-snug">
                          {perm.description}
                        </p>
                      )}
                    </div>
                  </label>
                );
              })}
            </div>
          </div>

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="px-4 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white shadow-sm disabled:opacity-60"
            >
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {mode === 'edit' ? 'Save Role Changes' : mode === 'duplicate' ? 'Create Duplicate Role' : 'Create Role'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function RoleDetailModal({
  open,
  roleDetail,
  loading,
  permissionCatalog,
  onClose,
  onEdit,
  onDuplicate
}) {
  if (!open) return null;

  const permMap = Object.fromEntries(permissionCatalog.map((p) => [p.id, p]));

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-2xl w-full max-h-[90vh] overflow-y-auto p-6 space-y-5">
        <div className="flex items-start justify-between pb-3 border-b border-slate-100 gap-3">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-base font-semibold text-slate-900">
                {roleDetail?.role_name || 'Role Details'}
              </h3>
              {roleDetail?.role_key && (
                <code className="text-[11px] px-2 py-0.5 rounded bg-slate-100 text-slate-600">
                  {roleDetail.role_key}
                </code>
              )}
              {roleDetail?.is_system && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-700 border border-slate-200">
                  <Lock className="w-2.5 h-2.5" />
                  System Role
                </span>
              )}
              {roleDetail && (
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                    roleDetail.is_active
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      : 'bg-rose-50 text-rose-700 border-rose-200'
                  }`}
                >
                  {roleDetail.is_active ? 'Active' : 'Inactive'}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 mt-1">
              {roleDetail?.description || 'No description provided.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
            aria-label="Close role details"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {loading ? (
          <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
            <span>Loading role details...</span>
          </div>
        ) : roleDetail ? (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="bg-slate-50 rounded-xl border border-slate-200 p-3">
                <div className="text-[11px] text-slate-500">Permissions</div>
                <div className="text-base font-bold text-slate-900 mt-0.5">
                  {roleDetail.permission_count} / {permissionCatalog.length}
                </div>
              </div>
              <div className="bg-slate-50 rounded-xl border border-slate-200 p-3">
                <div className="text-[11px] text-slate-500">Assigned Users</div>
                <div className="text-base font-bold text-slate-900 mt-0.5">
                  {roleDetail.assigned_user_count}
                </div>
              </div>
              <div className="bg-slate-50 rounded-xl border border-slate-200 p-3">
                <div className="text-[11px] text-slate-500">Created</div>
                <div className="text-xs font-semibold text-slate-800 mt-1">
                  {formatShortDate(roleDetail.created_at)}
                </div>
              </div>
              <div className="bg-slate-50 rounded-xl border border-slate-200 p-3">
                <div className="text-[11px] text-slate-500">Updated</div>
                <div className="text-xs font-semibold text-slate-800 mt-1">
                  {formatShortDate(roleDetail.updated_at)}
                </div>
              </div>
            </div>

            <div>
              <h4 className="text-xs font-semibold text-slate-800 mb-2">
                Assigned Permissions ({roleDetail.permissions?.length || 0})
              </h4>
              {roleDetail.permissions?.length ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-52 overflow-y-auto pr-1">
                  {roleDetail.permissions.map((pid) => {
                    const meta = permMap[pid];
                    return (
                      <div
                        key={pid}
                        className="p-2.5 rounded-xl border border-slate-200 bg-slate-50/70 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-slate-800">{meta?.label || pid}</span>
                          <code className="text-[10px] px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-600">
                            {pid}
                          </code>
                        </div>
                        {meta?.description && (
                          <p className="text-[11px] text-slate-500 mt-1">{meta.description}</p>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="text-xs text-slate-500">No permissions assigned.</div>
              )}
            </div>

            <div>
              <h4 className="text-xs font-semibold text-slate-800 mb-2">
                Assigned Users ({roleDetail.assigned_users?.length || 0})
              </h4>
              {roleDetail.assigned_users?.length ? (
                <div className="border border-slate-200 rounded-xl divide-y divide-slate-100 max-h-44 overflow-y-auto">
                  {roleDetail.assigned_users.map((u) => (
                    <div key={u.id} className="px-3.5 py-2.5 flex items-center justify-between text-xs">
                      <div>
                        <div className="font-semibold text-slate-800">{u.full_name || 'Unnamed User'}</div>
                        <div className="text-[11px] text-slate-500">{u.email}</div>
                      </div>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                          u.is_active
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : 'bg-rose-50 text-rose-700 border-rose-200'
                        }`}
                      >
                        {u.is_active ? 'Active' : 'Inactive'}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-500">
                  No users are currently assigned to this role.
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onDuplicate(roleDetail);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50"
              >
                <Copy className="w-3.5 h-3.5" />
                Duplicate
              </button>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onEdit(roleDetail);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700"
              >
                <Edit3 className="w-3.5 h-3.5" />
                Edit Role
              </button>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}

function DeactivateRoleModal({
  open,
  role,
  activeAlternatives,
  busy,
  onConfirm,
  onClose
}) {
  const [reassignRoleId, setReassignRoleId] = useState('');

  useEffect(() => {
    if (!open) return;
    setReassignRoleId(activeAlternatives[0]?.id ? String(activeAlternatives[0].id) : '');
  }, [open, activeAlternatives]);

  if (!open || !role) return null;

  const isActivating = !role.is_active;
  const needsReassignment = !isActivating && (role.assigned_user_count || 0) > 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-md w-full p-6 space-y-4">
        <div className="flex items-start gap-3">
          <div
            className={`w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 ${
              isActivating ? 'bg-emerald-50 text-emerald-600' : 'bg-amber-50 text-amber-600'
            }`}
          >
            <AlertTriangle className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-slate-900">
              {isActivating ? `Activate "${role.role_name}"?` : `Deactivate "${role.role_name}"?`}
            </h3>
            <p className="text-xs text-slate-600 mt-1 leading-relaxed">
              {isActivating
                ? 'This role will become available again for assignment in User Management.'
                : needsReassignment
                  ? `${role.assigned_user_count} user(s) are currently assigned to this role. Select an active role to safely reassign them before deactivation.`
                  : 'Deactivated roles cannot be newly assigned to users until reactivated.'}
            </p>
          </div>
        </div>

        {needsReassignment && (
          <div>
            <label htmlFor="rm-reassign-select" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Reassign Assigned Users To <span className="text-rose-500">*</span>
            </label>
            {activeAlternatives.length === 0 ? (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700">
                No other active roles are available for reassignment. Activate or create another role first.
              </div>
            ) : (
              <select
                id="rm-reassign-select"
                value={reassignRoleId}
                onChange={(e) => setReassignRoleId(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
              >
                {activeAlternatives.map((alt) => (
                  <option key={alt.id} value={alt.id}>
                    {alt.role_name} ({alt.permission_count} permissions)
                  </option>
                ))}
              </select>
            )}
          </div>
        )}

        <div className="flex items-center justify-end gap-2.5 pt-2">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="px-4 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy || (needsReassignment && !reassignRoleId)}
            onClick={() => onConfirm(needsReassignment ? Number(reassignRoleId) : null)}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold text-white shadow-sm disabled:opacity-50 ${
              isActivating ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-rose-600 hover:bg-rose-700'
            }`}
          >
            {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {isActivating ? 'Activate Role' : needsReassignment ? 'Reassign & Deactivate' : 'Deactivate Role'}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function RoleMasterScreen({
  assistantDraft = null,
  onAssistantDraftChange = null,
  onDiscardAssistantDraft = null,
  onAssistantDraftSaved = null
}) {
  const [roles, setRoles] = useState([]);
  const [permissionCatalog, setPermissionCatalog] = useState(() => buildPermissionCatalog());
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');

  const [formOpen, setFormOpen] = useState(false);
  const [formMode, setFormMode] = useState('create'); // 'create' | 'edit' | 'duplicate'
  const [activeRole, setActiveRole] = useState(null);
  const [saving, setSaving] = useState(false);
  const lastRoleDraftRevRef = React.useRef('');

  const [detailOpen, setDetailOpen] = useState(false);
  const [detailRole, setDetailRole] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [statusModalOpen, setStatusModalOpen] = useState(false);
  const [statusTargetRole, setStatusTargetRole] = useState(null);
  const [statusBusy, setStatusBusy] = useState(false);

  const loadRoles = useCallback(async () => {
    setLoading(true);
    try {
      const data = await getRoleMasterList();
      setRoles(Array.isArray(data.roles) ? data.roles : []);
      if (Array.isArray(data.permissions) && data.permissions.length > 0) {
        setPermissionCatalog(buildPermissionCatalog(data.permissions));
      }
    } catch (err) {
      toast.error(err.message || 'Failed to load User Role Master.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadRoles();
  }, [loadRoles]);

  useEffect(() => {
    if (!assistantDraft || !assistantDraft.appliedToForm || !assistantDraft.data) {
      if (!assistantDraft) lastRoleDraftRevRef.current = '';
      return;
    }
    const revKey = `${assistantDraft.draftId}:${assistantDraft.assistantRevision || 0}`;
    if (lastRoleDraftRevRef.current !== revKey) {
      lastRoleDraftRevRef.current = revKey;
      const existing = assistantDraft.recordId
        ? roles.find((r) => Number(r.id) === Number(assistantDraft.recordId)) || null
        : null;
      setFormMode(existing && assistantDraft.mode === 'edit' ? 'edit' : 'create');
      setActiveRole(existing);
      setFormOpen(true);
    }
  }, [assistantDraft, roles]);

  const filteredRoles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return roles.filter((r) => {
      if (statusFilter === 'active' && !r.is_active) return false;
      if (statusFilter === 'inactive' && r.is_active) return false;
      if (!q) return true;
      return (
        (r.role_name || '').toLowerCase().includes(q) ||
        (r.role_key || '').toLowerCase().includes(q) ||
        (r.description || '').toLowerCase().includes(q) ||
        (r.permissions || []).some((p) => p.toLowerCase().includes(q))
      );
    });
  }, [roles, searchQuery, statusFilter]);

  const stats = useMemo(
    () => ({
      total: roles.length,
      active: roles.filter((r) => r.is_active).length,
      inactive: roles.filter((r) => !r.is_active).length,
      assignedUsers: roles.reduce((sum, r) => sum + (r.assigned_user_count || 0), 0)
    }),
    [roles]
  );

  const handleOpenView = async (role) => {
    setDetailRole(role);
    setDetailOpen(true);
    setDetailLoading(true);
    try {
      const full = await getRoleMasterDetail(role.id);
      if (full) setDetailRole(full);
    } catch (err) {
      toast.error(err.message || 'Failed to load role detail.');
    } finally {
      setDetailLoading(false);
    }
  };

  const handleSaveForm = async (payload) => {
    setSaving(true);
    try {
      if (formMode === 'create') {
        const created = await createRoleMaster(payload);
        toast.success(`Created role "${created.role_name}".`);
      } else if (formMode === 'duplicate' && activeRole) {
        const duplicated = await duplicateRoleMaster(activeRole.id, {
          role_name: payload.role_name,
          description: payload.description,
          is_active: payload.is_active
        });
        // If user adjusted permissions inside the duplicate modal, apply them immediately
        if (
          duplicated &&
          JSON.stringify(duplicated.permissions || []) !== JSON.stringify(payload.permissions || [])
        ) {
          await updateRoleMaster(duplicated.id, { permissions: payload.permissions });
        }
        toast.success(`Duplicated role into "${payload.role_name}".`);
      } else if (formMode === 'edit' && activeRole) {
        const updated = await updateRoleMaster(activeRole.id, payload);
        toast.success(`Updated role "${updated.role_name}".`);
      }
      setFormOpen(false);
      if (assistantDraft && onAssistantDraftSaved) onAssistantDraftSaved();
      await loadRoles();
    } catch (err) {
      toast.error(err.message || 'Failed to save role.');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmStatusChange = async (reassignToRoleId) => {
    if (!statusTargetRole) return;
    setStatusBusy(true);
    try {
      const nextActive = !statusTargetRole.is_active;
      await setRoleMasterStatus(statusTargetRole.id, nextActive, reassignToRoleId);
      toast.success(
        `${nextActive ? 'Activated' : 'Deactivated'} role "${statusTargetRole.role_name}".`
      );
      setStatusModalOpen(false);
      setStatusTargetRole(null);
      await loadRoles();
    } catch (err) {
      toast.error(err.message || 'Failed to update role status.');
    } finally {
      setStatusBusy(false);
    }
  };

  const activeAlternatives = useMemo(() => {
    if (!statusTargetRole) return [];
    return roles.filter((r) => r.is_active && r.id !== statusTargetRole.id);
  }, [roles, statusTargetRole]);

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
      {/* Top Action Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-2.5 text-xs text-slate-600">
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 text-slate-800 font-semibold">
            <Shield className="w-3.5 h-3.5 text-blue-600" />
            Role Governance ({permissionCatalog.length} System Permissions)
          </span>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={loadRoles}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50 shadow-xs"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => {
              setFormMode('create');
              setActiveRole(null);
              setFormOpen(true);
            }}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white shadow-xs transition-colors"
          >
            <Plus className="w-4 h-4" />
            Create Role
          </button>
        </div>
      </div>

      {/* Summary Stats */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {[
          { label: 'Total Roles', value: stats.total },
          { label: 'Active Roles', value: stats.active },
          { label: 'Inactive Roles', value: stats.inactive },
          { label: 'Assigned Users', value: stats.assignedUsers }
        ].map((item) => (
          <div key={item.label} className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs">
            <div className="text-[11px] font-medium text-slate-500">{item.label}</div>
            <div className="text-xl font-bold text-slate-900 mt-1">{item.value}</div>
          </div>
        ))}
      </div>

      {/* Search & Filter Toolbar */}
      <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="relative w-full md:w-96">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search roles by name, key, description, or permission..."
            aria-label="Search roles"
            className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
          />
        </div>

        <div className="flex items-center gap-2.5">
          <select
            aria-label="Filter roles by status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-3 py-2 rounded-xl border border-slate-200 text-xs font-medium text-slate-700 bg-white"
          >
            <option value="all">All Statuses</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </select>
        </div>
      </div>

      {/* Roles Table */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        {loading ? (
          <div className="p-12 flex items-center justify-center gap-2 text-xs text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
            <span>Loading roles...</span>
          </div>
        ) : filteredRoles.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-500">
            No roles match the current search or status filter.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                  <th className="py-3.5 px-4">Role Name</th>
                  <th className="py-3.5 px-4">Role Description</th>
                  <th className="py-3.5 px-4">Assigned Permissions</th>
                  <th className="py-3.5 px-4">Assigned Users</th>
                  <th className="py-3.5 px-4">Status</th>
                  <th className="py-3.5 px-4">Created Date</th>
                  <th className="py-3.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredRoles.map((role) => {
                  const isSuperAdmin = role.role_key === 'super_admin';
                  const previewPerms = (role.permissions || []).slice(0, 3);
                  const remainingCount = Math.max(0, (role.permissions || []).length - previewPerms.length);
                  return (
                    <tr key={role.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="py-3.5 px-4 align-top">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-slate-900">{role.role_name}</span>
                          {role.is_system && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-100 text-slate-600 border border-slate-200">
                              <Lock className="w-2.5 h-2.5" />
                              System
                            </span>
                          )}
                        </div>
                        <div className="mt-1">
                          <code className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                            {role.role_key}
                          </code>
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-slate-600 max-w-xs align-top">
                        <p className="line-clamp-2 leading-relaxed">
                          {role.description || '—'}
                        </p>
                      </td>
                      <td className="py-3.5 px-4 align-top">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200 font-semibold text-[11px]">
                            {role.permission_count} / {permissionCatalog.length}
                          </span>
                          {previewPerms.map((p) => (
                            <span
                              key={p}
                              className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-medium"
                            >
                              {PERMISSION_LABELS[p] || p}
                            </span>
                          ))}
                          {remainingCount > 0 && (
                            <span className="text-[10px] font-semibold text-slate-500">
                              +{remainingCount} more
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 align-top whitespace-nowrap">
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 text-slate-800 font-semibold text-[11px]">
                          <Users className="w-3 h-3 text-slate-500" />
                          {role.assigned_user_count}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 align-top whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
                            role.is_active
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : 'bg-rose-50 text-rose-700 border-rose-200'
                          }`}
                        >
                          {role.is_active ? (
                            <CheckCircle2 className="w-3 h-3" />
                          ) : (
                            <Ban className="w-3 h-3" />
                          )}
                          {role.is_active ? 'Active' : 'Inactive'}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-slate-500 align-top whitespace-nowrap">
                        {formatShortDate(role.created_at)}
                      </td>
                      <td className="py-3.5 px-4 text-right align-top whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleOpenView(role)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50 transition-colors"
                          >
                            <Eye className="w-3 h-3" />
                            View
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setFormMode('edit');
                              setActiveRole(role);
                              setFormOpen(true);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200 transition-colors"
                          >
                            <Edit3 className="w-3 h-3" />
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setFormMode('duplicate');
                              setActiveRole(role);
                              setFormOpen(true);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50 transition-colors"
                          >
                            <Copy className="w-3 h-3" />
                            Duplicate
                          </button>
                          <button
                            type="button"
                            disabled={isSuperAdmin}
                            title={isSuperAdmin ? 'Super Admin role cannot be deactivated' : undefined}
                            onClick={() => {
                              setStatusTargetRole(role);
                              setStatusModalOpen(true);
                            }}
                            className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                              role.is_active
                                ? 'bg-white text-rose-600 border-rose-200 hover:bg-rose-50'
                                : 'bg-white text-emerald-700 border-emerald-200 hover:bg-emerald-50'
                            }`}
                          >
                            <Power className="w-3 h-3" />
                            {role.is_active ? 'Deactivate' : 'Activate'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <RoleFormModal
        open={formOpen}
        mode={formMode}
        initialRole={activeRole}
        permissionCatalog={permissionCatalog}
        saving={saving}
        assistantDraft={assistantDraft}
        onDraftChange={onAssistantDraftChange}
        onDiscardDraft={() => {
          lastRoleDraftRevRef.current = '';
          if (onDiscardAssistantDraft) onDiscardAssistantDraft();
          setFormOpen(false);
        }}
        onSave={handleSaveForm}
        onClose={() => !saving && setFormOpen(false)}
      />

      <RoleDetailModal
        open={detailOpen}
        roleDetail={detailRole}
        loading={detailLoading}
        permissionCatalog={permissionCatalog}
        onClose={() => setDetailOpen(false)}
        onEdit={(r) => {
          setFormMode('edit');
          setActiveRole(r);
          setFormOpen(true);
        }}
        onDuplicate={(r) => {
          setFormMode('duplicate');
          setActiveRole(r);
          setFormOpen(true);
        }}
      />

      <DeactivateRoleModal
        open={statusModalOpen}
        role={statusTargetRole}
        activeAlternatives={activeAlternatives}
        busy={statusBusy}
        onConfirm={handleConfirmStatusChange}
        onClose={() => {
          if (!statusBusy) {
            setStatusModalOpen(false);
            setStatusTargetRole(null);
          }
        }}
      />
    </div>
  );
}
