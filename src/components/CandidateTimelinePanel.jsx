import React, { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import { History, ArrowUpDown, ExternalLink, RefreshCw } from 'lucide-react';
import { getCandidateTimeline } from '../services/api';

const SOURCE_STYLE = {
  User: 'bg-blue-50 text-blue-700 border-blue-200',
  System: 'bg-slate-100 text-slate-700 border-slate-200',
  Assistant: 'bg-purple-50 text-purple-700 border-purple-200'
};

export default function CandidateTimelinePanel({
  candidateId,
  onNavigateScreen = null
}) {
  const [events, setEvents] = useState([]);
  const [total, setTotal] = useState(0);
  const [availableJobs, setAvailableJobs] = useState([]);
  const [availableEventTypes, setAvailableEventTypes] = useState([]);
  const [loading, setLoading] = useState(true);

  const [jobMasterId, setJobMasterId] = useState('');
  const [eventType, setEventType] = useState('all');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [sortOrder, setSortOrder] = useState('desc');
  const [page, setPage] = useState(1);

  const loadTimeline = useCallback(async () => {
    if (!candidateId) return;
    setLoading(true);
    try {
      const res = await getCandidateTimeline(candidateId, {
        job_master_id: jobMasterId || undefined,
        event_type: eventType !== 'all' ? eventType : undefined,
        start_date: startDate || undefined,
        end_date: endDate || undefined,
        sort: sortOrder,
        page,
        page_size: 40
      });
      setEvents(res.events || []);
      setTotal(res.total || 0);
      setAvailableJobs(res.available_jobs || []);
      setAvailableEventTypes(res.available_event_types || []);
    } catch (e) {
      toast.error(e.message || 'Failed to load candidate timeline.');
    } finally {
      setLoading(false);
    }
  }, [candidateId, jobMasterId, eventType, startDate, endDate, sortOrder, page]);

  useEffect(() => {
    loadTimeline();
  }, [loadTimeline]);

  return (
    <section className="bg-white rounded-2xl border border-slate-200 shadow-xs p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <History className="w-4 h-4 text-blue-600" />
          <h3 className="text-sm font-bold text-slate-900">
            Candidate Journey Timeline ({total})
          </h3>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setSortOrder((prev) => (prev === 'desc' ? 'asc' : 'desc'))}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <ArrowUpDown className="w-3.5 h-3.5" />
            {sortOrder === 'desc' ? 'Newest First' : 'Oldest First'}
          </button>
          <button
            type="button"
            onClick={loadTimeline}
            className="p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50"
            title="Refresh Timeline"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
        <select
          value={jobMasterId}
          onChange={(e) => {
            setJobMasterId(e.target.value);
            setPage(1);
          }}
          aria-label="Filter timeline by job"
          className="px-3 py-1.5 text-xs rounded-xl border border-slate-200 bg-white"
        >
          <option value="">All Jobs / Applications</option>
          {availableJobs.map((j, idx) => (
            <option key={idx} value={j.job_master_id || ''}>
              {j.job_title_snapshot}
            </option>
          ))}
        </select>

        <select
          value={eventType}
          onChange={(e) => {
            setEventType(e.target.value);
            setPage(1);
          }}
          aria-label="Filter timeline by event type"
          className="px-3 py-1.5 text-xs rounded-xl border border-slate-200 bg-white"
        >
          <option value="all">All Event Types</option>
          {availableEventTypes.map((et) => (
            <option key={et} value={et}>
              {et}
            </option>
          ))}
        </select>

        <input
          type="date"
          value={startDate}
          onChange={(e) => {
            setStartDate(e.target.value);
            setPage(1);
          }}
          aria-label="Timeline start date"
          className="px-2.5 py-1.5 text-xs rounded-xl border border-slate-200"
        />
        <input
          type="date"
          value={endDate}
          onChange={(e) => {
            setEndDate(e.target.value);
            setPage(1);
          }}
          aria-label="Timeline end date"
          className="px-2.5 py-1.5 text-xs rounded-xl border border-slate-200"
        />
      </div>

      {loading ? (
        <div className="py-8 text-center text-xs text-slate-500">Loading timeline events...</div>
      ) : events.length === 0 ? (
        <div className="py-8 text-center text-xs text-slate-400">
          No historical events match the selected timeline filters.
        </div>
      ) : (
        <div className="space-y-2.5 border-l-2 border-blue-100 pl-4 ml-2">
          {events.map((ev) => (
            <div key={ev.id} className="relative p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
              <span className="w-2.5 h-2.5 rounded-full bg-blue-600 absolute -left-[22px] top-4 border-2 border-white" />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs font-bold text-slate-900">{ev.event_title}</span>
                  {ev.status && (
                    <span className="px-2 py-0.2 rounded-full text-[10px] font-semibold bg-white border border-slate-200 text-slate-700">
                      {ev.status}
                    </span>
                  )}
                  <span
                    className={`px-2 py-0.2 rounded-full text-[10px] font-semibold border ${
                      SOURCE_STYLE[ev.source] || SOURCE_STYLE.User
                    }`}
                  >
                    {ev.source}
                  </span>
                </div>
                <span className="text-[11px] text-slate-500 font-mono">{ev.occurred_at_utc}</span>
              </div>

              {ev.description && (
                <p className="text-xs text-slate-700 leading-relaxed">{ev.description}</p>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 pt-1">
                <div className="flex flex-wrap items-center gap-3">
                  <span>Actor: <strong>{ev.actor_name}</strong></span>
                  {ev.job_title_snapshot && <span>Job: <strong>{ev.job_title_snapshot}</strong></span>}
                  {ev.round_name && <span>Round: <strong>{ev.round_name}</strong></span>}
                </div>
                {onNavigateScreen && ev.target_screen && ev.target_screen !== 'profile' && (
                  <button
                    type="button"
                    onClick={() => onNavigateScreen(ev.target_screen)}
                    className="inline-flex items-center gap-1 text-blue-600 font-semibold hover:underline"
                  >
                    Open Record <ExternalLink className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {total > 40 && (
        <div className="flex items-center justify-between pt-2 text-xs">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="px-3 py-1 rounded-lg border border-slate-200 disabled:opacity-50"
          >
            Previous
          </button>
          <span className="text-slate-500">Page {page}</span>
          <button
            type="button"
            disabled={page * 40 >= total}
            onClick={() => setPage((p) => p + 1)}
            className="px-3 py-1 rounded-lg border border-slate-200 disabled:opacity-50"
          >
            Next
          </button>
        </div>
      )}
    </section>
  );
}
