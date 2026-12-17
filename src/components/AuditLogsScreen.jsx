import React, { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import { Shield, Search, RotateCcw, ArrowUpDown, Lock } from 'lucide-react';
import { getCentralAuditLogs } from '../services/api';

export default function AuditLogsScreen() {
  const [logs, setLogs] = useState([]);
  const [total, setTotal] = useState(0);
  const [categories, setCategories] = useState([]);
  const [actions, setActions] = useState([]);
  const [loading, setLoading] = useState(true);

  const [filters, setFilters] = useState({
    q: '',
    category: 'all',
    action: 'all',
    source: 'all',
    start_date: '',
    end_date: '',
    sort: 'desc',
    page: 1
  });

  const loadLogs = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getCentralAuditLogs({
        q: filters.q.trim() || undefined,
        category: filters.category !== 'all' ? filters.category : undefined,
        action: filters.action !== 'all' ? filters.action : undefined,
        source: filters.source !== 'all' ? filters.source : undefined,
        start_date: filters.start_date || undefined,
        end_date: filters.end_date || undefined,
        sort: filters.sort,
        page: filters.page,
        page_size: 40
      });
      setLogs(res.logs || []);
      setTotal(res.total || 0);
      if (Array.isArray(res.categories)) setCategories(res.categories);
      if (Array.isArray(res.actions)) setActions(res.actions);
    } catch (e) {
      toast.error(e.message || 'Failed to load audit logs.');
    } finally {
      setLoading(false);
    }
  }, [filters]);

  useEffect(() => {
    loadLogs();
  }, [loadLogs]);

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-6 space-y-5">
      <div className="p-3.5 px-4 rounded-xl bg-slate-900 text-slate-100 text-xs flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Lock className="w-4 h-4 text-emerald-400 flex-shrink-0" />
          <span>
            <strong>Immutable Append-Only Audit Trail:</strong> All records are stored in UTC with SQLite append-only protection. Editing or deleting audit entries is disabled.
          </span>
        </div>
        <span className="font-bold text-emerald-300">{total} Total Audit Entries</span>
      </div>

      {/* Filters */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-2.5 items-end">
        <div className="lg:col-span-2">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={filters.q}
              onChange={(e) => setFilters((p) => ({ ...p, q: e.target.value, page: 1 }))}
              placeholder="Search actor, action, entity, reason..."
              aria-label="Search audit logs"
              className="w-full pl-9 pr-3 py-2 text-xs rounded-xl border border-slate-200"
            />
          </div>
        </div>
        <select
          value={filters.category}
          onChange={(e) => setFilters((p) => ({ ...p, category: e.target.value, page: 1 }))}
          aria-label="Filter audit category"
          className="px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white"
        >
          <option value="all">All Categories</option>
          {categories.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
        <select
          value={filters.action}
          onChange={(e) => setFilters((p) => ({ ...p, action: e.target.value, page: 1 }))}
          aria-label="Filter audit action"
          className="px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white"
        >
          <option value="all">All Actions</option>
          {actions.map((a) => (
            <option key={a} value={a}>{a}</option>
          ))}
        </select>
        <select
          value={filters.source}
          onChange={(e) => setFilters((p) => ({ ...p, source: e.target.value, page: 1 }))}
          aria-label="Filter audit source"
          className="px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white"
        >
          <option value="all">All Sources</option>
          <option value="User">User</option>
          <option value="System">System</option>
          <option value="Assistant">Assistant</option>
        </select>
        <input
          type="date"
          value={filters.start_date}
          onChange={(e) => setFilters((p) => ({ ...p, start_date: e.target.value, page: 1 }))}
          aria-label="Audit start date"
          className="px-2.5 py-2 text-xs rounded-xl border border-slate-200"
        />
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setFilters((p) => ({ ...p, sort: p.sort === 'desc' ? 'asc' : 'desc' }))}
            className="px-2.5 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            title="Toggle sort"
          >
            <ArrowUpDown className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setFilters({ q: '', category: 'all', action: 'all', source: 'all', start_date: '', end_date: '', sort: 'desc', page: 1 })}
            className="flex-1 inline-flex items-center justify-center gap-1 px-2.5 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <RotateCcw className="w-3.5 h-3.5" /> Reset
          </button>
        </div>
      </div>

      {/* Table */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        {loading ? (
          <div className="p-10 text-center text-xs text-slate-500">Loading centralized audit logs...</div>
        ) : logs.length === 0 ? (
          <div className="p-12 text-center space-y-2">
            <Shield className="w-8 h-8 text-slate-300 mx-auto" />
            <div className="text-sm font-semibold text-slate-700">No audit records match these filters</div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase text-slate-500 font-bold">
                  <th className="py-3 px-4">UTC Timestamp</th>
                  <th className="py-3 px-4">Category &amp; Action</th>
                  <th className="py-3 px-4">Entity</th>
                  <th className="py-3 px-4">Actor &amp; Source</th>
                  <th className="py-3 px-4">Changes / Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {logs.map((lg) => (
                  <tr key={lg.id} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-4 font-mono text-[11px] text-slate-600 whitespace-nowrap">
                      <div>{lg.created_at_utc}</div>
                      <div className="text-[9px] text-slate-400">#{lg.audit_uuid?.slice(0, 8)}</div>
                    </td>
                    <td className="py-2.5 px-4">
                      <span className="px-2 py-0.5 rounded-full bg-slate-100 text-[10px] font-semibold text-slate-700">
                        {lg.category}
                      </span>
                      <div className="font-bold text-slate-900 mt-1">{lg.action}</div>
                    </td>
                    <td className="py-2.5 px-4">
                      <div className="font-semibold text-slate-800">{lg.entity_type}</div>
                      <div className="text-[11px] text-slate-500">{lg.entity_id ? `ID: ${lg.entity_id}` : '—'}</div>
                    </td>
                    <td className="py-2.5 px-4">
                      <div className="font-semibold text-slate-900">{lg.actor_name}</div>
                      <div className="text-[10px] text-slate-500">Source: {lg.source}</div>
                    </td>
                    <td className="py-2.5 px-4 max-w-md">
                      {lg.reason && <div className="text-slate-700">{lg.reason}</div>}
                      {(lg.previous_value_json || lg.new_value_json) && (
                        <div className="text-[10px] text-slate-500 mt-0.5 truncate">
                          {lg.previous_value_json ? `Prev: ${lg.previous_value_json}` : ''}
                          {lg.previous_value_json && lg.new_value_json ? ' → ' : ''}
                          {lg.new_value_json ? `New: ${lg.new_value_json}` : ''}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {total > 40 && (
        <div className="flex items-center justify-between text-xs">
          <button
            type="button"
            disabled={filters.page <= 1}
            onClick={() => setFilters((p) => ({ ...p, page: Math.max(1, p.page - 1) }))}
            className="px-3 py-1.5 rounded-xl border border-slate-200 bg-white disabled:opacity-50"
          >
            Previous
          </button>
          <span className="text-slate-600">Page {filters.page} ({total} total)</span>
          <button
            type="button"
            disabled={filters.page * 40 >= total}
            onClick={() => setFilters((p) => ({ ...p, page: p.page + 1 }))}
            className="px-3 py-1.5 rounded-xl border border-slate-200 bg-white disabled:opacity-50"
          >
            Next
          </button>
        </div>
      )}
    </div>
  );
}
