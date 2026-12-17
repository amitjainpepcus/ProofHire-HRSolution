import React, { useState, useEffect } from 'react';
import {
  X,
  Users,
  CalendarClock,
  AlertTriangle,
  Loader2,
  CheckCircle2,
  XCircle,
  ExternalLink,
  History,
  FileText,
  Briefcase,
  Clock,
  ShieldCheck
} from 'lucide-react';
import {
  INTERVIEW_MODES,
  TIMEZONE_OPTIONS,
  computeEndTimeFromStart,
  getModeLocationMeta,
  getRoundStatusBadge,
  formatScheduleSummary,
  formatHistoryActionLabel,
  isHttpUrl
} from '../utils/scheduling';
import { formatShortDate } from '../utils/format';
import { checkRoundScheduleConflicts } from '../services/api';

export function AssignInterviewerModal({
  open,
  round,
  availableInterviewers = [],
  saving = false,
  onConfirm,
  onClose
}) {
  const [selectedIds, setSelectedIds] = useState([]);
  const [reason, setReason] = useState('');
  const [notes, setNotes] = useState('');
  const [confirmStep, setConfirmStep] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open || !round) return;
    const current = (round.interviewers || []).map((iv) => iv.interviewer_user_id);
    setSelectedIds(current);
    setReason('');
    setNotes('');
    setConfirmStep(false);
    setError('');
  }, [open, round]);

  if (!open || !round) return null;

  const allowMultiple = Boolean(round.allow_multiple_interviewers);
  const hadExisting = (round.interviewers || []).length > 0;
  const prevSet = new Set((round.interviewers || []).map((iv) => iv.interviewer_user_id));
  const changed =
    hadExisting &&
    (prevSet.size !== selectedIds.length || selectedIds.some((id) => !prevSet.has(id)));

  const toggleInterviewer = (uid) => {
    setError('');
    if (!allowMultiple) {
      setSelectedIds([uid]);
      return;
    }
    setSelectedIds((prev) =>
      prev.includes(uid) ? prev.filter((id) => id !== uid) : [...prev, uid]
    );
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    if (selectedIds.length === 0) {
      setError('Select at least one interviewer.');
      return;
    }
    if (changed && !reason.trim()) {
      setError('Please enter a reason for changing or reassigning interviewers.');
      return;
    }
    if (changed && !confirmStep) {
      setError('');
      setConfirmStep(true);
      return;
    }
    setError('');
    onConfirm(round.id, {
      interviewer_user_ids: selectedIds,
      reason: reason.trim(),
      notes: notes.trim()
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/45 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="assign-interviewer-title"
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-lg w-full p-6 space-y-4">
        <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-100">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 border border-blue-200 flex items-center justify-center flex-shrink-0">
              <Users className="w-5 h-5" />
            </div>
            <div>
              <h3 id="assign-interviewer-title" className="text-sm font-semibold text-slate-900">
                {hadExisting ? 'Reassign / Update Interviewers' : 'Assign Interviewer'}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                {round.candidate_name} · <strong>{round.round_name}</strong> ({round.interview_type})
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700 flex items-center justify-between">
            <span>
              Assignment Policy:{' '}
              <strong>{allowMultiple ? 'Multiple Interviewers Allowed' : 'Single Interviewer Only'}</strong>
            </span>
            <span className="text-[11px] text-slate-500">{selectedIds.length} selected</span>
          </div>

          {!confirmStep ? (
            <>
              <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-xl">
                {availableInterviewers.length === 0 ? (
                  <div className="p-4 text-xs text-slate-500 text-center">
                    No active signed-in users available to assign.
                  </div>
                ) : (
                  availableInterviewers.map((u) => {
                    const checked = selectedIds.includes(u.user_id);
                    return (
                      <label
                        key={u.user_id}
                        className={`flex items-center justify-between gap-3 p-3 cursor-pointer text-xs transition-colors ${
                          checked ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <input
                            type={allowMultiple ? 'checkbox' : 'radio'}
                            name="round-interviewer-choice"
                            checked={checked}
                            onChange={() => toggleInterviewer(u.user_id)}
                            className="w-4 h-4 text-blue-600 border-slate-300"
                          />
                          <div className="min-w-0">
                            <div className="font-semibold text-slate-900 truncate">
                              {u.full_name || u.email}
                            </div>
                            <div className="text-[11px] text-slate-500 truncate">{u.email}</div>
                          </div>
                        </div>
                        <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] font-semibold uppercase">
                          {u.role}
                        </span>
                      </label>
                    );
                  })
                )}
              </div>

              {changed && (
                <div>
                  <label htmlFor="reassign-reason-input" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Reason for Reassignment <span className="text-rose-500">*</span>
                  </label>
                  <textarea
                    id="reassign-reason-input"
                    rows={2}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="e.g., Original interviewer unavailable; handing over to panel lead."
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900"
                  />
                </div>
              )}

              <div>
                <label htmlFor="assign-notes-input" className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Assignment Notes (Optional)
                </label>
                <input
                  id="assign-notes-input"
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Optional coordination instructions..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900"
                />
              </div>
            </>
          ) : (
            <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-2">
              <div className="font-semibold flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 text-amber-600" />
                Confirm Interviewer Reassignment
              </div>
              <p>
                Reassigning updates the round&apos;s interviewer(s), notifies affected panelists, and records the change in scheduling history.
              </p>
              <div>
                <strong>Reason:</strong> {reason}
              </div>
            </div>
          )}

          {error && (
            <p role="alert" className="text-xs text-rose-600 font-medium">
              {error}
            </p>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-1">
            {confirmStep ? (
              <button
                type="button"
                onClick={() => setConfirmStep(false)}
                disabled={saving}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50"
              >
                Back
              </button>
            ) : (
              <button
                type="button"
                onClick={onClose}
                disabled={saving}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50"
              >
                Cancel
              </button>
            )}
            <button
              type="submit"
              disabled={saving || availableInterviewers.length === 0}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white shadow-sm disabled:opacity-60"
            >
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {confirmStep ? 'Confirm Reassignment' : hadExisting ? 'Update Assignment' : 'Assign Interviewer'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function ScheduleInterviewModal({
  open,
  mode = 'schedule', // 'schedule' | 'reschedule'
  round,
  saving = false,
  onConfirm,
  onClose
}) {
  const [interviewDate, setInterviewDate] = useState('');
  const [startTime, setStartTime] = useState('10:00');
  const [durationMinutes, setDurationMinutes] = useState(45);
  const [endTime, setEndTime] = useState('10:45');
  const [timezone, setTimezone] = useState('Asia/Kolkata');
  const [interviewMode, setInterviewMode] = useState('Online');
  const [meetingLocation, setMeetingLocation] = useState('');
  const [additionalInstructions, setAdditionalInstructions] = useState('');
  const [reason, setReason] = useState('');

  const [checking, setChecking] = useState(false);
  const [conflictInfo, setConflictInfo] = useState(null);
  const [confirmStep, setConfirmStep] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open || !round) return;
    const defDur = round.duration_minutes || round.default_duration_minutes || 45;
    const initStart = round.start_time || '10:00';
    setInterviewDate(round.interview_date || new Date().toISOString().slice(0, 10));
    setStartTime(initStart);
    setDurationMinutes(defDur);
    setEndTime(round.end_time || computeEndTimeFromStart(initStart, defDur));
    setTimezone(round.timezone || 'Asia/Kolkata');
    setInterviewMode(round.interview_mode || 'Online');
    setMeetingLocation(round.meeting_location || '');
    setAdditionalInstructions(round.additional_instructions || '');
    setReason('');
    setConflictInfo(null);
    setConfirmStep(false);
    setError('');
  }, [open, round, mode]);

  if (!open || !round) return null;

  const locMeta = getModeLocationMeta(interviewMode);

  const handleStartOrDurationChange = (nextStart, nextDur) => {
    setStartTime(nextStart);
    setDurationMinutes(nextDur);
    const computed = computeEndTimeFromStart(nextStart, nextDur);
    if (computed) setEndTime(computed);
    setConflictInfo(null);
  };

  const runConflictCheck = async () => {
    if (!interviewDate || !startTime) {
      setError('Select an interview date and start time first.');
      return null;
    }
    setChecking(true);
    setError('');
    try {
      const res = await checkRoundScheduleConflicts(round.id, {
        interview_date: interviewDate,
        start_time: startTime,
        end_time: endTime || null,
        duration_minutes: Number(durationMinutes),
        timezone
      });
      setConflictInfo(res);
      return res;
    } catch (err) {
      setError(err.message || 'Could not validate schedule availability.');
      return null;
    } finally {
      setChecking(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!interviewDate || !startTime || !meetingLocation.trim()) {
      setError('Date, start time, and meeting URL/location details are required.');
      return;
    }
    if (!confirmStep) {
      const checkRes = await runConflictCheck();
      if (!checkRes) return;
      if (checkRes.has_conflicts) {
        setError((checkRes.messages || []).join(' '));
        return;
      }
      setConfirmStep(true);
      return;
    }

    onConfirm(round.id, {
      interview_date: interviewDate,
      start_time: startTime,
      end_time: endTime || null,
      duration_minutes: Number(durationMinutes),
      timezone,
      interview_mode: interviewMode,
      meeting_location: meetingLocation.trim(),
      additional_instructions: additionalInstructions.trim(),
      ...(mode === 'reschedule' ? { reason: reason.trim() } : {})
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/45 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="schedule-interview-title"
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-2xl w-full max-h-[90vh] flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 border border-blue-200 flex items-center justify-center flex-shrink-0">
              <CalendarClock className="w-5 h-5" />
            </div>
            <div>
              <h3 id="schedule-interview-title" className="text-base font-semibold text-slate-900">
                {mode === 'reschedule' ? 'Reschedule Interview Round' : 'Schedule Interview Round'}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                {round.candidate_name} — <strong>{round.job_title}</strong> ({round.round_name} · {round.interview_type})
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
            aria-label="Close schedule modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 overflow-y-auto space-y-4">
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="text-slate-500">Assigned Interviewer(s): </span>
              <strong className="text-slate-900">
                {(round.interviewers || []).map((iv) => iv.interviewer_name).join(', ') || 'None'}
              </strong>
            </div>
            <span className="text-[11px] text-slate-500">
              Workflow default: {round.default_duration_minutes || 45} min
            </span>
          </div>

          {!confirmStep ? (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div>
                  <label htmlFor="sched-date" className="block text-xs font-semibold text-slate-700 mb-1">
                    Interview Date <span className="text-rose-500">*</span>
                  </label>
                  <input
                    id="sched-date"
                    type="date"
                    value={interviewDate}
                    onChange={(e) => {
                      setInterviewDate(e.target.value);
                      setConflictInfo(null);
                    }}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900"
                  />
                </div>
                <div>
                  <label htmlFor="sched-start" className="block text-xs font-semibold text-slate-700 mb-1">
                    Start Time <span className="text-rose-500">*</span>
                  </label>
                  <input
                    id="sched-start"
                    type="time"
                    value={startTime}
                    onChange={(e) => handleStartOrDurationChange(e.target.value, durationMinutes)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900"
                  />
                </div>
                <div>
                  <label htmlFor="sched-duration" className="block text-xs font-semibold text-slate-700 mb-1">
                    Duration (min)
                  </label>
                  <input
                    id="sched-duration"
                    type="number"
                    min={5}
                    max={480}
                    value={durationMinutes}
                    onChange={(e) => handleStartOrDurationChange(startTime, e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900"
                  />
                </div>
                <div>
                  <label htmlFor="sched-end" className="block text-xs font-semibold text-slate-700 mb-1">
                    End Time
                  </label>
                  <input
                    id="sched-end"
                    type="time"
                    value={endTime}
                    onChange={(e) => {
                      setEndTime(e.target.value);
                      setConflictInfo(null);
                    }}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="sched-tz" className="block text-xs font-semibold text-slate-700 mb-1">
                    Time Zone
                  </label>
                  <select
                    id="sched-tz"
                    value={timezone}
                    onChange={(e) => {
                      setTimezone(e.target.value);
                      setConflictInfo(null);
                    }}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900 bg-white"
                  >
                    {TIMEZONE_OPTIONS.map((tz) => (
                      <option key={tz} value={tz}>
                        {tz}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="sched-mode" className="block text-xs font-semibold text-slate-700 mb-1">
                    Interview Mode
                  </label>
                  <select
                    id="sched-mode"
                    value={interviewMode}
                    onChange={(e) => setInterviewMode(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900 bg-white"
                  >
                    {INTERVIEW_MODES.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label htmlFor="sched-location" className="block text-xs font-semibold text-slate-700 mb-1">
                  {locMeta.label} <span className="text-rose-500">*</span>
                </label>
                <input
                  id="sched-location"
                  type="text"
                  value={meetingLocation}
                  onChange={(e) => setMeetingLocation(e.target.value)}
                  placeholder={locMeta.placeholder}
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-xs text-slate-900"
                />
                {interviewMode === 'Online' && (
                  <p className="text-[11px] text-slate-400 mt-1">
                    Enter the meeting link manually. Automatic calendar links are not generated.
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="sched-instructions" className="block text-xs font-semibold text-slate-700 mb-1">
                  Additional Instructions
                </label>
                <textarea
                  id="sched-instructions"
                  rows={2}
                  value={additionalInstructions}
                  onChange={(e) => setAdditionalInstructions(e.target.value)}
                  placeholder="Share preparation notes, topics, or arrival instructions..."
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-xs text-slate-900"
                />
              </div>

              {mode === 'reschedule' && (
                <div>
                  <label htmlFor="resched-reason" className="block text-xs font-semibold text-slate-700 mb-1">
                    Reschedule Reason (Optional)
                  </label>
                  <input
                    id="resched-reason"
                    type="text"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="e.g., Candidate requested afternoon slot"
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-xs text-slate-900"
                  />
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  onClick={runConflictCheck}
                  disabled={checking}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-100 text-slate-800 hover:bg-slate-200"
                >
                  {checking && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Check Availability
                </button>

                {conflictInfo && !conflictInfo.has_conflicts && (
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
                    <CheckCircle2 className="w-4 h-4" />
                    No interviewer or candidate conflicts detected
                  </span>
                )}
              </div>
            </>
          ) : (
            <div className="p-4 rounded-xl bg-blue-50/70 border border-blue-200 text-xs text-blue-900 space-y-2">
              <div className="font-semibold flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 text-blue-600" />
                {mode === 'reschedule' ? 'Confirm Interview Reschedule' : 'Confirm Interview Schedule'}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 text-slate-700">
                <div><strong>Date &amp; Time:</strong> {interviewDate} {startTime}–{endTime} ({timezone})</div>
                <div><strong>Mode:</strong> {interviewMode}</div>
                <div className="sm:col-span-2"><strong>Location / Link:</strong> {meetingLocation}</div>
              </div>
              {mode === 'reschedule' && (
                <p className="text-[11px] text-blue-800">
                  The previous schedule will be preserved in scheduling history.
                </p>
              )}
            </div>
          )}

          {error && (
            <div role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700 font-medium">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-100">
            {confirmStep ? (
              <button
                type="button"
                onClick={() => setConfirmStep(false)}
                disabled={saving}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50"
              >
                Edit Details
              </button>
            ) : (
              <button
                type="button"
                onClick={onClose}
                disabled={saving}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50"
              >
                Cancel
              </button>
            )}
            <button
              type="submit"
              disabled={saving || checking}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white shadow-sm disabled:opacity-60"
            >
              {(saving || checking) && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {confirmStep
                ? mode === 'reschedule'
                  ? 'Confirm Reschedule'
                  : 'Confirm Schedule'
                : 'Review & Schedule'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function CancelInterviewModal({
  open,
  round,
  saving = false,
  onConfirm,
  onClose
}) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setReason('');
    setError('');
  }, [open, round]);

  if (!open || !round) return null;

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!reason.trim()) {
      setError('A mandatory cancellation reason is required.');
      return;
    }
    setError('');
    onConfirm(round.id, reason.trim());
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/45 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="cancel-interview-title"
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-md w-full p-6 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-rose-50 text-rose-600 border border-rose-200 flex items-center justify-center flex-shrink-0">
              <XCircle className="w-5 h-5" />
            </div>
            <div>
              <h3 id="cancel-interview-title" className="text-sm font-semibold text-slate-900">
                Cancel Interview Round?
              </h3>
              <p className="text-xs text-slate-500 mt-1">
                Cancelling <strong>{round.round_name}</strong> for <strong>{round.candidate_name}</strong> frees the booked time slot and preserves full history.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label htmlFor="cancel-reason-input" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Cancellation Reason <span className="text-rose-500">*</span>
            </label>
            <textarea
              id="cancel-reason-input"
              rows={3}
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                if (error) setError('');
              }}
              placeholder="e.g., Candidate accepted another offer / Panel unavailable..."
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-xs text-slate-900"
            />
            {error && (
              <p role="alert" className="mt-1.5 text-xs text-rose-600 font-medium">
                {error}
              </p>
            )}
          </div>

          <div className="flex items-center justify-end gap-2.5 pt-1">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="px-4 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50"
            >
              Keep Scheduled
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold bg-rose-600 hover:bg-rose-700 text-white shadow-sm disabled:opacity-60"
            >
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Confirm Cancellation
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function InterviewRoundDetailModal({
  open,
  round,
  loading = false,
  onPreviewResume,
  onClose
}) {
  if (!open) return null;

  const badge = getRoundStatusBadge(round?.status);
  const history = round?.history || [];
  const hasUrl = round?.interview_mode === 'Online' && isHttpUrl(round?.meeting_location);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/45 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="round-detail-title"
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-3xl w-full max-h-[90vh] flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 id="round-detail-title" className="text-base font-semibold text-slate-900">
                {round ? `${round.round_name} — ${round.candidate_name}` : 'Interview Assignment Details'}
              </h3>
              {round && (
                <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${badge.className}`}>
                  {badge.label}
                </span>
              )}
            </div>
            {round && (
              <p className="text-xs text-slate-500 mt-0.5">
                {round.job_title} · Workflow: {round.workflow_name} (v{round.workflow_version_number})
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
            aria-label="Close detail modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-5 text-xs">
          {loading || !round ? (
            <div className="py-10 flex items-center justify-center gap-2 text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
              Loading interview details...
            </div>
          ) : (
            <>
              {/* Candidate Summary + Resume Action */}
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                      Candidate Summary
                    </div>
                    <div className="text-sm font-bold text-slate-900 mt-0.5">{round.candidate_name}</div>
                    <div className="text-slate-600">
                      {round.candidate_email || 'No email'} · Fit Score:{' '}
                      <strong className="text-slate-900">{round.fitScore ?? 0}%</strong> ({round.fitBand || 'Evaluated'}) · Experience:{' '}
                      <strong className="text-slate-800">{round.candidateExperience || 'Not stated'}</strong>
                    </div>
                  </div>
                  {onPreviewResume && (
                    <button
                      type="button"
                      onClick={() => onPreviewResume(round.candidate_id, round.candidate_name)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-slate-200 text-blue-700 font-semibold hover:bg-blue-50"
                    >
                      <FileText className="w-3.5 h-3.5" />
                      View Resume
                    </button>
                  )}
                </div>
                {round.candidateSummary && (
                  <p className="text-slate-700 leading-relaxed">{round.candidateSummary}</p>
                )}
              </div>

              {/* Round & Schedule Grid */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="p-4 rounded-xl bg-white border border-slate-200 space-y-2">
                  <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 text-blue-600" />
                    Round Configuration
                  </div>
                  <div><strong>Round:</strong> #{round.sequence_order} {round.round_name} ({round.interview_type})</div>
                  <div className="flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 text-slate-400" />
                    <span><strong>Duration:</strong> {round.duration_minutes || round.default_duration_minutes} minutes</span>
                  </div>
                  {round.previous_round_status && (
                    <div><strong>Previous Round Status:</strong> {round.previous_round_status}</div>
                  )}
                  {round.min_passing_criteria && (
                    <div><strong>Minimum Passing Criteria:</strong> {round.min_passing_criteria}</div>
                  )}
                  {round.round_description && (
                    <div><strong>Round Description:</strong> {round.round_description}</div>
                  )}
                  {round.interviewer_instructions && (
                    <div className="p-2.5 rounded-lg bg-amber-50/70 border border-amber-200 text-amber-950">
                      <strong>Interviewer Instructions:</strong> {round.interviewer_instructions}
                    </div>
                  )}
                </div>

                <div className="p-4 rounded-xl bg-white border border-slate-200 space-y-2">
                  <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider flex items-center gap-1.5">
                    <CalendarClock className="w-3.5 h-3.5 text-blue-600" />
                    Schedule &amp; Panel
                  </div>
                  <div>
                    <strong>Assigned Interviewer(s):</strong>{' '}
                    {(round.interviewers || []).length > 0
                      ? round.interviewers.map((iv) => `${iv.interviewer_name} (${iv.interviewer_email})`).join(', ')
                      : 'Not assigned yet'}
                  </div>
                  <div><strong>Date &amp; Time:</strong> {formatScheduleSummary(round)}</div>
                  <div><strong>Mode:</strong> {round.interview_mode || 'Not scheduled'}</div>
                  {round.meeting_location && (
                    <div className="flex flex-wrap items-center gap-2">
                      <strong>Location / Link:</strong>
                      {hasUrl ? (
                        <a
                          href={round.meeting_location.trim()}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-blue-600 hover:underline font-medium break-all"
                        >
                          {round.meeting_location}
                          <ExternalLink className="w-3 h-3 flex-shrink-0" />
                        </a>
                      ) : (
                        <span className="text-slate-700 break-words">{round.meeting_location}</span>
                      )}
                    </div>
                  )}
                  {round.additional_instructions && (
                    <div><strong>Schedule Instructions:</strong> {round.additional_instructions}</div>
                  )}
                  {round.cancellation_reason && (
                    <div className="p-2 rounded-lg bg-rose-50 border border-rose-200 text-rose-800">
                      <strong>Cancellation Reason:</strong> {round.cancellation_reason}
                    </div>
                  )}
                </div>
              </div>

              {/* Job Description */}
              {round.job_description && (
                <div className="p-4 rounded-xl bg-white border border-slate-200 space-y-1.5">
                  <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider flex items-center gap-1.5">
                    <Briefcase className="w-3.5 h-3.5 text-slate-400" />
                    Job Description — {round.job_title}
                  </div>
                  <p className="text-slate-700 whitespace-pre-line max-h-40 overflow-y-auto leading-relaxed">
                    {round.job_description}
                  </p>
                </div>
              )}

              {/* Scheduling History & Audit Trail */}
              <div className="space-y-2 pt-2 border-t border-slate-100">
                <div className="text-[11px] font-semibold text-slate-600 uppercase tracking-wider flex items-center gap-1.5">
                  <History className="w-3.5 h-3.5 text-slate-400" />
                  Scheduling History &amp; Audit Trail ({history.length})
                </div>
                {history.length === 0 ? (
                  <p className="text-slate-400 italic">No assignment or scheduling activity recorded yet.</p>
                ) : (
                  <div className="space-y-2">
                    {history.map((h) => (
                      <div
                        key={h.id}
                        className="p-3 rounded-xl bg-slate-50 border border-slate-200/80 flex flex-wrap items-start justify-between gap-2"
                      >
                        <div className="space-y-0.5">
                          <div className="font-semibold text-slate-900">
                            {formatHistoryActionLabel(h.action)}
                            {h.new_status ? ` (${h.previous_status || '—'} → ${h.new_status})` : ''}
                          </div>
                          {h.details && <div className="text-slate-700">{h.details}</div>}
                          {(h.previous_date || h.new_date) && (
                            <div className="text-[11px] text-slate-500">
                              {h.previous_date
                                ? `Original: ${h.previous_date} ${h.previous_start_time || ''} (${h.previous_timezone || 'UTC'})`
                                : ''}
                              {h.previous_date && h.new_date ? ' · ' : ''}
                              {h.new_date
                                ? `Updated: ${h.new_date} ${h.new_start_time || ''}–${h.new_end_time || ''} (${h.new_timezone || 'UTC'})`
                                : ''}
                            </div>
                          )}
                          {h.reason && (
                            <div className="text-[11px] text-slate-600">
                              <strong>Reason:</strong> {h.reason}
                            </div>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-400 whitespace-nowrap">
                          {h.changed_by_name} · {formatShortDate(h.changed_at)}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        <div className="px-6 py-3.5 border-t border-slate-100 bg-slate-50 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-100"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
