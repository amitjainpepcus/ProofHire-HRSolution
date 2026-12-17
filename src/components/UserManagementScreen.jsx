import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  UserPlus,
  Search,
  Edit3,
  ShieldCheck,
  UserCheck,
  UserX,
  History,
  Loader2,
  X,
  RefreshCw,
  CheckCircle2,
  Ban,
  Sliders
} from 'lucide-react';
import toast from 'react-hot-toast';
import {
  getUsers,
  createUser,
  updateUser,
  changeUserRole,
  changeUserStatus,
  getAuditLogs
} from '../services/api';
import { formatShortDate } from '../utils/format';
import { getInitials } from '../utils/auth';
import {
  ROLES,
  ROLE_LABELS,
  ROLE_PERMISSIONS,
  ALL_PERMISSIONS,
  PERMISSION_LABELS,
  getRoleLabel,
  getRoleBadgeStyle
} from '../utils/permissions';

function UserFormModal({ open, mode, initialUser, isSelf, saving, onSave, onClose }) {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState(ROLES.INTERVIEWER);
  const [isActive, setIsActive] = useState(true);
  const [granted, setGranted] = useState([]);
  const [revoked, setRevoked] = useState([]);
  const [showPermissions, setShowPermissions] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    if (mode === 'edit' && initialUser) {
      setFullName(initialUser.full_name || '');
      setEmail(initialUser.email || '');
      setRole(initialUser.role || ROLES.INTERVIEWER);
      setIsActive(Boolean(initialUser.is_active));
      setGranted(initialUser.custom_permissions?.granted || []);
      setRevoked(initialUser.custom_permissions?.revoked || []);
    } else {
      setFullName('');
      setEmail('');
      setRole(ROLES.INTERVIEWER);
      setIsActive(true);
      setGranted([]);
      setRevoked([]);
    }
    setShowPermissions(false);
    setError('');
  }, [open, mode, initialUser]);

  if (!open) return null;

  const baseRolePerms = new Set(ROLE_PERMISSIONS[role] || []);

  const isPermEnabled = (perm) => {
    if (revoked.includes(perm)) return false;
    if (granted.includes(perm)) return true;
    return baseRolePerms.has(perm);
  };

  const togglePerm = (perm) => {
    if (role === ROLES.SUPER_ADMIN && (perm === 'manage_users' || perm === 'manage_permissions')) {
      return;
    }
    if (role !== ROLES.SUPER_ADMIN && (perm === 'manage_users' || perm === 'manage_permissions')) {
      return;
    }
    const currentlyEnabled = isPermEnabled(perm);
    const inBase = baseRolePerms.has(perm);
    if (currentlyEnabled) {
      setGranted((prev) => prev.filter((p) => p !== perm));
      if (inBase) {
        setRevoked((prev) => (prev.includes(perm) ? prev : [...prev, perm]));
      }
    } else {
      setRevoked((prev) => prev.filter((p) => p !== perm));
      if (!inBase) {
        setGranted((prev) => (prev.includes(perm) ? prev : [...prev, perm]));
      }
    }
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    const trimmedName = fullName.trim();
    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedName) {
      setError('Full name is required.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmedEmail)) {
      setError('Please enter a valid email address.');
      return;
    }
    setError('');
    onSave({
      full_name: trimmedName,
      email: trimmedEmail,
      role,
      is_active: isActive,
      custom_permissions: { granted, revoked }
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-lg w-full max-h-[90vh] overflow-y-auto p-6 space-y-5">
        <div className="flex items-center justify-between pb-3 border-b border-slate-100">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              {mode === 'edit' ? 'Edit User & Permissions' : 'Add User'}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Identity and passwords are managed via Supabase Auth; roles and access are enforced here.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {error && (
          <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700 font-medium">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="um-full-name" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Full Name <span className="text-rose-500">*</span>
            </label>
            <input
              id="um-full-name"
              type="text"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Jane Recruiter"
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
            />
          </div>

          <div>
            <label htmlFor="um-email" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Email <span className="text-rose-500">*</span>
            </label>
            <input
              id="um-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="jane.recruiter@company.com"
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="um-role" className="block text-xs font-semibold text-slate-700 mb-1.5">
                Role
              </label>
              <select
                id="um-role"
                value={role}
                disabled={isSelf}
                onChange={(e) => {
                  setRole(e.target.value);
                  setGranted([]);
                  setRevoked([]);
                }}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600 disabled:bg-slate-100 disabled:text-slate-500"
              >
                <option value={ROLES.SUPER_ADMIN}>{ROLE_LABELS.super_admin}</option>
                <option value={ROLES.ADMIN}>{ROLE_LABELS.admin}</option>
                <option value={ROLES.INTERVIEWER}>{ROLE_LABELS.interviewer}</option>
                <option value={ROLES.APPROVER}>{ROLE_LABELS.approver}</option>
              </select>
            </div>

            <div>
              <label htmlFor="um-status" className="block text-xs font-semibold text-slate-700 mb-1.5">
                Account Status
              </label>
              <select
                id="um-status"
                value={isActive ? 'active' : 'inactive'}
                disabled={isSelf}
                onChange={(e) => setIsActive(e.target.value === 'active')}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600 disabled:bg-slate-100 disabled:text-slate-500"
              >
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </select>
            </div>
          </div>

          <div className="border border-slate-200 rounded-xl overflow-hidden">
            <button
              type="button"
              onClick={() => setShowPermissions((p) => !p)}
              className="w-full px-3.5 py-2.5 bg-slate-50 hover:bg-slate-100 flex items-center justify-between text-xs font-semibold text-slate-700 transition-colors"
            >
              <span className="flex items-center gap-2">
                <Sliders className="w-3.5 h-3.5 text-blue-600" />
                Permission Overrides ({ALL_PERMISSIONS.filter(isPermEnabled).length}/{ALL_PERMISSIONS.length} enabled)
              </span>
              <span className="text-[11px] text-blue-600">{showPermissions ? 'Hide' : 'Customize'}</span>
            </button>

            {showPermissions && (
              <div className="p-3 grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-52 overflow-y-auto bg-white">
                {ALL_PERMISSIONS.map((perm) => {
                  const locked = perm === 'manage_users' || perm === 'manage_permissions';
                  const checked = isPermEnabled(perm);
                  return (
                    <label
                      key={perm}
                      className={`flex items-start gap-2 p-2 rounded-lg border text-xs ${
                        locked ? 'bg-slate-50 border-slate-100 opacity-70 cursor-not-allowed' : 'border-slate-200 cursor-pointer hover:bg-slate-50'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={locked}
                        onChange={() => togglePerm(perm)}
                        className="mt-0.5 rounded text-blue-600 border-slate-300"
                      />
                      <span className="leading-snug text-slate-700 font-medium">
                        {PERMISSION_LABELS[perm] || perm}
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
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
              {mode === 'edit' ? 'Save Changes' : 'Create User'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default function UserManagementScreen({ currentUser, onUsersCountChange }) {
  const [users, setUsers] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState('users'); // 'users' | 'audit'
  const [searchQuery, setSearchQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');

  const [modalOpen, setModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState('create');
  const [editingUser, setEditingUser] = useState(null);
  const [saving, setSaving] = useState(false);
  const [busyUserId, setBusyUserId] = useState(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [userList, logs] = await Promise.all([
        getUsers(),
        getAuditLogs(100).catch(() => [])
      ]);
      setUsers(userList);
      setAuditLogs(logs);
      if (onUsersCountChange) onUsersCountChange(userList.length);
    } catch (err) {
      toast.error(err.message || 'Failed to load user management data.');
    } finally {
      setLoading(false);
    }
  }, [onUsersCountChange]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const filteredUsers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return users.filter((u) => {
      if (roleFilter !== 'all' && u.role !== roleFilter) return false;
      if (statusFilter === 'active' && !u.is_active) return false;
      if (statusFilter === 'inactive' && u.is_active) return false;
      if (!q) return true;
      return (
        (u.full_name || '').toLowerCase().includes(q) ||
        (u.email || '').toLowerCase().includes(q) ||
        getRoleLabel(u.role).toLowerCase().includes(q)
      );
    });
  }, [users, searchQuery, roleFilter, statusFilter]);

  const stats = useMemo(() => ({
    total: users.length,
    superAdmins: users.filter((u) => u.role === ROLES.SUPER_ADMIN).length,
    admins: users.filter((u) => u.role === ROLES.ADMIN).length,
    interviewers: users.filter((u) => u.role === ROLES.INTERVIEWER).length,
    approvers: users.filter((u) => u.role === ROLES.APPROVER).length,
    active: users.filter((u) => u.is_active).length
  }), [users]);

  const handleSaveUser = async (payload) => {
    setSaving(true);
    try {
      if (modalMode === 'create') {
        await createUser(payload);
        toast.success(`Added user "${payload.full_name}".`);
      } else if (editingUser) {
        await updateUser(editingUser.id, payload);
        toast.success(`Updated "${payload.full_name}".`);
      }
      setModalOpen(false);
      await loadData();
    } catch (err) {
      toast.error(err.message || 'Failed to save user.');
    } finally {
      setSaving(false);
    }
  };

  const handleQuickRoleChange = async (user, nextRole) => {
    if (user.role === nextRole) return;
    setBusyUserId(user.id);
    try {
      await changeUserRole(user.id, nextRole);
      toast.success(`Changed ${user.full_name || user.email} role to ${getRoleLabel(nextRole)}.`);
      await loadData();
    } catch (err) {
      toast.error(err.message || 'Failed to change role.');
    } finally {
      setBusyUserId(null);
    }
  };

  const handleToggleStatus = async (user) => {
    setBusyUserId(user.id);
    try {
      const nextActive = !user.is_active;
      await changeUserStatus(user.id, nextActive);
      toast.success(`${nextActive ? 'Activated' : 'Deactivated'} ${user.full_name || user.email}.`);
      await loadData();
    } catch (err) {
      toast.error(err.message || 'Failed to update status.');
    } finally {
      setBusyUserId(null);
    }
  };

  const isSelfUser = (u) => Boolean(currentUser?.appUserId && u.id === currentUser.appUserId);

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
      {/* Top Action & Tabs Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="inline-flex items-center bg-slate-100 p-1 rounded-xl text-xs font-semibold">
          <button
            type="button"
            onClick={() => setActiveTab('users')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg transition-colors ${
              activeTab === 'users' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5 text-blue-600" />
            Users & Roles ({users.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('audit')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg transition-colors ${
              activeTab === 'audit' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <History className="w-3.5 h-3.5 text-purple-600" />
            Role Audit Logs ({auditLogs.length})
          </button>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={loadData}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50 shadow-xs"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => {
              setModalMode('create');
              setEditingUser(null);
              setModalOpen(true);
            }}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white shadow-xs transition-colors"
          >
            <UserPlus className="w-4 h-4" />
            Add User
          </button>
        </div>
      </div>

      {/* Summary Stats */}
      <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
        {[
          { label: 'Total Users', value: stats.total },
          { label: 'Super Admins', value: stats.superAdmins },
          { label: 'Admins / HR', value: stats.admins },
          { label: 'Interviewers', value: stats.interviewers },
          { label: 'Approvers', value: stats.approvers },
          { label: 'Active Accounts', value: stats.active }
        ].map((item) => (
          <div key={item.label} className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs">
            <div className="text-[11px] font-medium text-slate-500">{item.label}</div>
            <div className="text-xl font-bold text-slate-900 mt-1">{item.value}</div>
          </div>
        ))}
      </div>

      {activeTab === 'users' ? (
        <>
          {/* Filter Toolbar */}
          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="relative w-full md:w-80">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by name, email, or role..."
                className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <select
                aria-label="Filter by role"
                value={roleFilter}
                onChange={(e) => setRoleFilter(e.target.value)}
                className="px-3 py-2 rounded-xl border border-slate-200 text-xs font-medium text-slate-700 bg-white"
              >
                <option value="all">All Roles</option>
                <option value={ROLES.SUPER_ADMIN}>Super Admin</option>
                <option value={ROLES.ADMIN}>Admin / HR</option>
                <option value={ROLES.INTERVIEWER}>Interviewer / User</option>
                <option value={ROLES.APPROVER}>Approver</option>
              </select>

              <select
                aria-label="Filter by account status"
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

          {/* Users Table */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            {loading ? (
              <div className="p-12 flex items-center justify-center gap-2 text-xs text-slate-500">
                <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
                <span>Loading users...</span>
              </div>
            ) : filteredUsers.length === 0 ? (
              <div className="p-10 text-center text-xs text-slate-500">
                No users match the current filters.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                      <th className="py-3.5 px-4">Full Name</th>
                      <th className="py-3.5 px-4">Email</th>
                      <th className="py-3.5 px-4">Role</th>
                      <th className="py-3.5 px-4">Account Status</th>
                      <th className="py-3.5 px-4">Created Date</th>
                      <th className="py-3.5 px-4">Last Login</th>
                      <th className="py-3.5 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredUsers.map((u) => {
                      const selfRow = isSelfUser(u);
                      const busy = busyUserId === u.id;
                      const roleBadgeClass = getRoleBadgeStyle(u.role);
                      return (
                        <tr key={u.id} className="hover:bg-slate-50/70 transition-colors">
                          <td className="py-3.5 px-4">
                            <div className="flex items-center gap-3">
                              <div className="w-8 h-8 rounded-lg bg-slate-900 text-white text-xs font-semibold flex items-center justify-center flex-shrink-0">
                                {getInitials(u.full_name || u.email)}
                              </div>
                              <div>
                                <div className="font-semibold text-slate-900">
                                  {u.full_name || 'Unnamed User'}{' '}
                                  {selfRow && (
                                    <span className="ml-1 text-[10px] font-semibold text-blue-600 bg-blue-50 px-1.5 py-0.5 rounded">
                                      You
                                    </span>
                                  )}
                                </div>
                                {!u.supabase_user_id && (
                                  <div className="text-[10px] text-amber-600 font-medium">
                                    Awaiting first Supabase sign-in
                                  </div>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="py-3.5 px-4 text-slate-700">{u.email}</td>
                          <td className="py-3.5 px-4">
                            {selfRow ? (
                              <span
                                className={`inline-flex items-center px-2.5 py-1 rounded-lg text-[11px] font-semibold border ${roleBadgeClass}`}
                              >
                                {getRoleLabel(u.role)}
                              </span>
                            ) : (
                              <select
                                aria-label={`Role for ${u.email}`}
                                value={u.role}
                                disabled={busy}
                                onChange={(e) => handleQuickRoleChange(u, e.target.value)}
                                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border cursor-pointer focus:outline-none focus:ring-2 focus:ring-blue-500/20 ${roleBadgeClass}`}
                              >
                                <option value={ROLES.SUPER_ADMIN}>{ROLE_LABELS.super_admin}</option>
                                <option value={ROLES.ADMIN}>{ROLE_LABELS.admin}</option>
                                <option value={ROLES.INTERVIEWER}>{ROLE_LABELS.interviewer}</option>
                                <option value={ROLES.APPROVER}>{ROLE_LABELS.approver}</option>
                              </select>
                            )}
                          </td>
                          <td className="py-3.5 px-4">
                            <span
                              className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
                                u.is_active
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                  : 'bg-rose-50 text-rose-700 border-rose-200'
                              }`}
                            >
                              {u.is_active ? (
                                <CheckCircle2 className="w-3 h-3" />
                              ) : (
                                <Ban className="w-3 h-3" />
                              )}
                              {u.is_active ? 'Active' : 'Inactive'}
                            </span>
                          </td>
                          <td className="py-3.5 px-4 text-slate-500 whitespace-nowrap">
                            {formatShortDate(u.created_at)}
                          </td>
                          <td className="py-3.5 px-4 text-slate-500 whitespace-nowrap">
                            {u.last_login_at ? formatShortDate(u.last_login_at) : 'Never'}
                          </td>
                          <td className="py-3.5 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setModalMode('edit');
                                  setEditingUser(u);
                                  setModalOpen(true);
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200 transition-colors"
                              >
                                <Edit3 className="w-3 h-3" />
                                Edit
                              </button>
                              <button
                                type="button"
                                disabled={selfRow || busy}
                                onClick={() => handleToggleStatus(u)}
                                title={selfRow ? 'Cannot deactivate your own account' : undefined}
                                className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                                  u.is_active
                                    ? 'bg-white text-rose-600 border-rose-200 hover:bg-rose-50'
                                    : 'bg-white text-emerald-700 border-emerald-200 hover:bg-emerald-50'
                                }`}
                              >
                                {u.is_active ? (
                                  <>
                                    <UserX className="w-3 h-3" />
                                    Deactivate
                                  </>
                                ) : (
                                  <>
                                    <UserCheck className="w-3 h-3" />
                                    Activate
                                  </>
                                )}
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
        </>
      ) : (
        /* Audit History Table */
        <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
          {auditLogs.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500">
              No role or permission changes logged yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                    <th className="py-3 px-4">Timestamp</th>
                    <th className="py-3 px-4">Action</th>
                    <th className="py-3 px-4">Actor</th>
                    <th className="py-3 px-4">Target User</th>
                    <th className="py-3 px-4">Change Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {auditLogs.map((log) => (
                    <tr key={log.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4 text-slate-500 whitespace-nowrap">
                        {formatShortDate(log.created_at)}
                      </td>
                      <td className="py-3 px-4">
                        <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-800 font-semibold text-[11px]">
                          {log.action}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-slate-700">{log.actor_email || log.actor_user_id || 'system'}</td>
                      <td className="py-3 px-4 font-medium text-slate-900">{log.target_email || '—'}</td>
                      <td className="py-3 px-4 text-slate-600">{log.details}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <UserFormModal
        open={modalOpen}
        mode={modalMode}
        initialUser={editingUser}
        isSelf={Boolean(editingUser && isSelfUser(editingUser))}
        saving={saving}
        onSave={handleSaveUser}
        onClose={() => !saving && setModalOpen(false)}
      />
    </div>
  );
}
