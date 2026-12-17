"""
audit_timeline_service.py - Part 12 Centralized Append-Only Audit Logs & Candidate Timeline.

Features:
  - Append-only `audit_logs` recording across User, Job, Candidate, Workflow, Interview,
    Feedback, Approval, Final Hiring, Email, Notification, Assistant, and Security events.
  - Sensitive credential/secret scrubbing (never stores passwords, tokens, or API keys).
  - Complete Candidate Timeline (`candidate_timeline_events`) with deterministic historical
    sync from existing ProofHire tables (idempotent via dedup_key) and job-specific filtering.
"""

from __future__ import annotations

import json
import sqlite3
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

import database as db


_REDACTED_KEYS = frozenset({
    "password",
    "secret",
    "token",
    "api_key",
    "smtp_password",
    "authorization",
    "access_token",
    "refresh_token",
    "resume_text",
})


def _utc_iso(ts: Optional[str] = None) -> str:
    if ts and str(ts).strip():
        s = str(ts).strip()
        if "T" in s and s.endswith("Z"):
            return s[:20]
        if len(s) >= 19 and s[10] == " ":
            return s[:19].replace(" ", "T") + "Z"
        return s
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _scrub_value(val: Any) -> str:
    if val is None or val == "":
        return ""
    if isinstance(val, dict):
        safe = {}
        for k, v in val.items():
            kl = str(k).lower()
            if any(rk in kl for rk in _REDACTED_KEYS):
                safe[k] = "[REDACTED]"
            else:
                safe[k] = v
        return json.dumps(safe, ensure_ascii=False)[:1500]
    if isinstance(val, (list, tuple)):
        return json.dumps(val, ensure_ascii=False)[:1500]
    return str(val)[:1500]


def append_audit_log_tx(
    cur: sqlite3.Cursor,
    *,
    action: str,
    category: str,
    entity_type: str,
    entity_id: Any = "",
    actor_user_id: str = "system",
    actor_name: str = "System",
    candidate_id: Optional[int] = None,
    job_master_id: Optional[int] = None,
    previous_value: Any = None,
    new_value: Any = None,
    reason: str = "",
    source: str = "User",
    correlation_id: str = "",
    dedup_key: str = "",
    created_at_utc: Optional[str] = None,
) -> Optional[int]:
    src = source if source in ("User", "System", "Assistant") else "User"
    dk = (dedup_key or "").strip()
    if dk:
        exists = cur.execute("SELECT id FROM audit_logs WHERE dedup_key = ? LIMIT 1", (dk,)).fetchone()
        if exists:
            return int(exists["id"])
    ts = _utc_iso(created_at_utc)
    uid = uuid.uuid4().hex
    cur.execute(
        """
        INSERT INTO audit_logs (
            audit_uuid, actor_user_id, actor_name, action, category,
            entity_type, entity_id, candidate_id, job_master_id,
            previous_value_json, new_value_json, reason, source,
            correlation_id, dedup_key, created_at_utc
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            uid,
            str(actor_user_id if actor_user_id is not None else "system").strip() or "system",
            str(actor_name if actor_name is not None else (actor_user_id if actor_user_id is not None else "System")).strip() or "System",
            action.strip(),
            category.strip(),
            entity_type.strip(),
            str(entity_id if entity_id is not None else ""),
            int(candidate_id) if candidate_id else None,
            int(job_master_id) if job_master_id else None,
            _scrub_value(previous_value),
            _scrub_value(new_value),
            (reason or "").strip()[:500],
            src,
            (correlation_id or "").strip()[:64],
            dk,
            ts,
        ),
    )
    return int(cur.lastrowid)


def append_audit_log(**kwargs) -> Optional[int]:
    conn = db.get_db_connection()
    cur = conn.cursor()
    try:
        aid = append_audit_log_tx(cur, **kwargs)
        conn.commit()
        return aid
    except Exception:
        conn.rollback()
        return None
    finally:
        conn.close()


def append_timeline_event_tx(
    cur: sqlite3.Cursor,
    *,
    candidate_id: int,
    event_type: str,
    event_title: str,
    description: str = "",
    status: str = "",
    job_id: Optional[int] = None,
    job_master_id: Optional[int] = None,
    job_title_snapshot: str = "",
    interview_round_id: Optional[int] = None,
    round_name: str = "",
    actor_user_id: str = "system",
    actor_name: str = "System",
    source: str = "User",
    related_entity_type: str = "",
    related_entity_id: Any = "",
    target_screen: str = "",
    dedup_key: str = "",
    occurred_at_utc: Optional[str] = None,
) -> Optional[int]:
    dk = (dedup_key or "").strip()
    if dk:
        exists = cur.execute("SELECT id FROM candidate_timeline_events WHERE dedup_key = ? LIMIT 1", (dk,)).fetchone()
        if exists:
            return int(exists["id"])

    # Resolve job_title_snapshot if omitted
    jtitle = (job_title_snapshot or "").strip()
    if not jtitle and candidate_id:
        cr = cur.execute(
            """
            SELECT c.job_id, c.job_master_id,
                   COALESCE(jm.job_title, j.title, c.job_title_snapshot, '') AS jt
              FROM candidates c
              LEFT JOIN jobs j ON j.id = c.job_id
              LEFT JOIN job_masters jm ON jm.id = c.job_master_id
             WHERE c.id = ?
            """,
            (candidate_id,),
        ).fetchone()
        if cr:
            jtitle = cr["jt"] or ""
            job_id = job_id or cr["job_id"]
            job_master_id = job_master_id or cr["job_master_id"]

    src = source if source in ("User", "System", "Assistant") else "User"
    cur.execute(
        """
        INSERT INTO candidate_timeline_events (
            candidate_id, job_id, job_master_id, job_title_snapshot,
            interview_round_id, round_name, event_type, event_title,
            description, status, actor_user_id, actor_name, source,
            related_entity_type, related_entity_id, target_screen,
            dedup_key, occurred_at_utc
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            int(candidate_id),
            int(job_id) if job_id else None,
            int(job_master_id) if job_master_id else None,
            jtitle,
            int(interview_round_id) if interview_round_id else None,
            (round_name or "").strip(),
            event_type.strip(),
            event_title.strip(),
            (description or "").strip()[:1000],
            (status or "").strip(),
            str(actor_user_id if actor_user_id is not None else "system").strip() or "system",
            str(actor_name if actor_name is not None else (actor_user_id if actor_user_id is not None else "System")).strip() or "System",
            src,
            (related_entity_type or "").strip(),
            str(related_entity_id if related_entity_id is not None else ""),
            (target_screen or "").strip(),
            dk,
            _utc_iso(occurred_at_utc),
        ),
    )
    return int(cur.lastrowid)


def sync_candidate_timeline_history_tx(cur: sqlite3.Cursor, candidate_id: int) -> None:
    """
    Idempotently sync historical ProofHire records for `candidate_id` into
    `candidate_timeline_events` without duplicating events or fabricating missing data.
    """
    cand = cur.execute(
        """
        SELECT c.*, COALESCE(jm.job_title, j.title, c.job_title_snapshot, '') AS resolved_job_title
          FROM candidates c
          LEFT JOIN jobs j ON j.id = c.job_id
          LEFT JOIN job_masters jm ON jm.id = c.job_master_id
         WHERE c.id = ?
        """,
        (candidate_id,),
    ).fetchone()
    if not cand:
        return

    jt = cand["resolved_job_title"] or ""
    jid = cand["job_id"]
    jmid = cand["job_master_id"]

    # 1. Candidate Created & Resume Uploaded
    append_timeline_event_tx(
        cur,
        candidate_id=candidate_id,
        job_id=jid,
        job_master_id=jmid,
        job_title_snapshot=jt,
        event_type="candidate_created",
        event_title="Candidate Created & Resume Uploaded",
        description=f"Resume '{cand['filename']}' uploaded for {jt or 'target role'}.",
        status="Uploaded",
        actor_user_id=cand["user_id"] or "system",
        actor_name="Recruiting Team",
        source="User",
        related_entity_type="candidate",
        related_entity_id=candidate_id,
        target_screen="profile",
        dedup_key=f"tl:cand_created:{candidate_id}",
        occurred_at_utc=cand["uploaded_at"],
    )

    # 2. Screening Completed
    if cand["evaluated_at"] or (cand["evaluation_status"] in ("completed", "heuristic")):
        eval_obj = db._safe_json_loads(cand["evaluation_json"], {})
        score = eval_obj.get("fitScore")
        band = eval_obj.get("fitBand") or ""
        desc = f"Resume screening completed ({cand['evaluation_status']})" + (f" — Fit Score: {score}% ({band})." if score is not None else ".")
        append_timeline_event_tx(
            cur,
            candidate_id=candidate_id,
            job_id=jid,
            job_master_id=jmid,
            job_title_snapshot=jt,
            event_type="screening_completed",
            event_title="Screening Evaluation Completed",
            description=desc,
            status=cand["evaluation_status"] or "completed",
            actor_user_id=cand["user_id"] or "system",
            actor_name="ProofHire Evaluator",
            source="System",
            related_entity_type="candidate",
            related_entity_id=candidate_id,
            target_screen="profile",
            dedup_key=f"tl:screen:{candidate_id}:{cand['evaluated_at'] or cand['evaluation_status']}",
            occurred_at_utc=cand["evaluated_at"] or cand["uploaded_at"],
        )

    # 3. Shortlist History (multi-job aware)
    sl_rows = cur.execute(
        """
        SELECT h.*, s.job_id AS s_job_id, s.job_master_id AS s_jm_id, s.job_title_snapshot AS s_jt
          FROM shortlist_history h
          LEFT JOIN shortlists s ON s.id = h.shortlist_id
         WHERE h.candidate_id = ?
         ORDER BY h.id ASC
        """,
        (candidate_id,),
    ).fetchall()
    for sh in sl_rows:
        act = sh["action"]
        st_to = sh["to_status"] or ""
        ev_type = "shortlist_updated"
        title = f"Shortlist Updated: {st_to}"
        if act in ("created", "restored") and st_to == "Shortlisted":
            ev_type = "candidate_shortlisted"
            title = "Candidate Shortlisted"
        elif st_to == "On Hold":
            ev_type = "candidate_on_hold"
            title = "Candidate Put On Hold"
        elif st_to == "Rejected":
            ev_type = "candidate_rejected"
            title = "Candidate Rejected (Shortlist)"
        elif act == "removed":
            ev_type = "shortlist_removed"
            title = "Removed from Shortlist"
        append_timeline_event_tx(
            cur,
            candidate_id=candidate_id,
            job_id=sh["job_id"] or sh["s_job_id"],
            job_master_id=sh["s_jm_id"],
            job_title_snapshot=sh["s_jt"] or jt,
            event_type=ev_type,
            event_title=title,
            description=sh["notes"] or sh["reason"] or f"Shortlist status: {st_to}",
            status=st_to or act,
            actor_user_id=sh["changed_by"] or "system",
            actor_name=sh["changed_by_name"] or sh["changed_by"] or "HR",
            source="User",
            related_entity_type="shortlist",
            related_entity_id=sh["shortlist_id"],
            target_screen="shortlist",
            dedup_key=f"tl:sl_hist:{sh['id']}",
            occurred_at_utc=sh["changed_at"],
        )

    # 4. Interview Processes Initialized
    procs = cur.execute(
        """
        SELECT cip.*, w.name AS workflow_name
          FROM candidate_interview_processes cip
          LEFT JOIN interview_workflows w ON w.id = cip.workflow_id
         WHERE cip.candidate_id = ?
         ORDER BY cip.id ASC
        """,
        (candidate_id,),
    ).fetchall()
    for pr in procs:
        append_timeline_event_tx(
            cur,
            candidate_id=candidate_id,
            job_id=pr["job_id"],
            job_master_id=pr["job_master_id"],
            job_title_snapshot=pr["job_title_snapshot"] or jt,
            event_type="moved_to_interview",
            event_title="Candidate Moved to Interview Process",
            description=f"Initialized workflow '{pr['workflow_name'] or 'Interview Process'}'.",
            status=pr["status"],
            actor_user_id=pr["initiated_by"] or "system",
            actor_name=pr["initiated_by_name"] or "HR",
            source="User",
            related_entity_type="interview_process",
            related_entity_id=pr["id"],
            target_screen="assignments",
            dedup_key=f"tl:proc:{pr['id']}",
            occurred_at_utc=pr["initiated_at"],
        )

    # 5. Schedule History & Round Lifecycles
    sched_rows = cur.execute(
        """
        SELECT h.*, cir.round_name, cir.job_id, cir.job_master_id,
               COALESCE(jm.job_title, cir.round_name, '') AS jm_title
          FROM interview_schedule_history h
          JOIN candidate_interview_rounds cir ON cir.id = h.interview_round_id
          LEFT JOIN job_masters jm ON jm.id = cir.job_master_id
         WHERE h.candidate_id = ?
         ORDER BY h.id ASC
        """,
        (candidate_id,),
    ).fetchall()
    for sh in sched_rows:
        act = (sh["action"] or "").lower()
        title_map = {
            "assigned": f"Interview Assigned: {sh['round_name']}",
            "reassigned": f"Interviewer Reassigned: {sh['round_name']}",
            "scheduled": f"Interview Scheduled: {sh['round_name']}",
            "rescheduled": f"Interview Rescheduled: {sh['round_name']}",
            "cancelled": f"Interview Cancelled: {sh['round_name']}",
            "started": f"Interview Started: {sh['round_name']}",
            "completed": f"Interview Completed: {sh['round_name']}",
        }
        ev_map = {
            "assigned": "interview_assigned",
            "reassigned": "interview_assigned",
            "scheduled": "interview_scheduled",
            "rescheduled": "interview_rescheduled",
            "cancelled": "interview_cancelled",
            "started": "interview_started",
            "completed": "interview_completed",
        }
        append_timeline_event_tx(
            cur,
            candidate_id=candidate_id,
            job_id=sh["job_id"],
            job_master_id=sh["job_master_id"],
            job_title_snapshot=sh["jm_title"] if sh["job_master_id"] else jt,
            interview_round_id=sh["interview_round_id"],
            round_name=sh["round_name"],
            event_type=ev_map.get(act, f"interview_{act}"),
            event_title=title_map.get(act, f"Interview {act.title()}: {sh['round_name']}"),
            description=sh["details"] or sh["reason"] or f"Status: {sh['new_status']}",
            status=sh["new_status"] or act.title(),
            actor_user_id=sh["changed_by"] or "system",
            actor_name=sh["changed_by_name"] or "HR",
            source="User",
            related_entity_type="interview_round",
            related_entity_id=sh["interview_round_id"],
            target_screen="assignments",
            dedup_key=f"tl:ish:{sh['id']}",
            occurred_at_utc=sh["changed_at"],
        )

    # 6. Interview Feedback Submitted
    fb_rows = cur.execute(
        """
        SELECT f.*, cir.round_name, COALESCE(jm.job_title, c.job_title_snapshot, '') AS jt
          FROM interview_feedback f
          JOIN candidate_interview_rounds cir ON cir.id = f.interview_round_id
          JOIN candidates c ON c.id = f.candidate_id
          LEFT JOIN job_masters jm ON jm.id = f.job_master_id
         WHERE f.candidate_id = ? AND f.status IN ('Submitted', 'Resubmitted', 'Revision Requested')
         ORDER BY f.id ASC
        """,
        (candidate_id,),
    ).fetchall()
    for fb in fb_rows:
        append_timeline_event_tx(
            cur,
            candidate_id=candidate_id,
            job_id=fb["job_id"],
            job_master_id=fb["job_master_id"],
            job_title_snapshot=fb["jt"],
            interview_round_id=fb["interview_round_id"],
            round_name=fb["round_name"],
            event_type="feedback_submitted",
            event_title=f"Interview Feedback Submitted: {fb['round_name']}",
            description=f"{fb['interviewer_name']} submitted evaluation ({fb['decision']}, Rating {fb['overall_rating']}/5).",
            status=fb["status"],
            actor_user_id=fb["interviewer_user_id"] or "system",
            actor_name=fb["interviewer_name"] or "Interviewer",
            source="User",
            related_entity_type="feedback",
            related_entity_id=fb["id"],
            target_screen="feedback-review",
            dedup_key=f"tl:fb_sub:{fb['id']}:{fb['submitted_at'] or fb['created_at']}",
            occurred_at_utc=fb["submitted_at"] or fb["created_at"],
        )

    # 7. Approval History
    ap_rows = cur.execute(
        """
        SELECT ah.*, cir.round_name, f.job_id, f.job_master_id, COALESCE(jm.job_title, '') AS jt
          FROM approval_history ah
          JOIN interview_feedback f ON f.id = ah.feedback_id
          JOIN candidate_interview_rounds cir ON cir.id = f.interview_round_id
          LEFT JOIN job_masters jm ON jm.id = f.job_master_id
         WHERE ah.candidate_id = ?
         ORDER BY ah.id ASC
        """,
        (candidate_id,),
    ).fetchall()
    for ah in ap_rows:
        act = (ah["action"] or "").lower()
        ev_type = "approval_requested" if "request" in act or "queue" in act else ("approval_completed" if act in ("approved", "rejected") else f"approval_{act}")
        ev_title = {
            "approved": f"Approval Completed (Approved): {ah['round_name']}",
            "rejected": f"Approval Completed (Rejected): {ah['round_name']}",
            "changes_requested": f"Approval Changes Requested: {ah['round_name']}",
            "hold": f"Approval Put On Hold: {ah['round_name']}",
            "resumed": f"Approval Resumed: {ah['round_name']}",
        }.get(act, f"Approval Event ({act}): {ah['round_name']}")
        append_timeline_event_tx(
            cur,
            candidate_id=candidate_id,
            job_id=ah["job_id"],
            job_master_id=ah["job_master_id"],
            job_title_snapshot=ah["jt"] or jt,
            interview_round_id=ah["interview_round_id"],
            round_name=ah["round_name"],
            event_type=ev_type,
            event_title=ev_title,
            description=ah["details"] or ah["comment"] or f"Approval status: {ah['new_status']}",
            status=ah["new_status"] or act,
            actor_user_id=ah["approver_user_id"] or "system",
            actor_name=ah["approver_name"] or "Approver",
            source="User",
            related_entity_type="approval",
            related_entity_id=ah["feedback_id"],
            target_screen="approvals",
            dedup_key=f"tl:aph:{ah['id']}",
            occurred_at_utc=ah["created_at"],
        )

    # 8. Final Hiring History
    fh_rows = cur.execute(
        """
        SELECT fh.*, COALESCE(jm.job_title, j.title, '') AS jt, fr.job_master_id
          FROM final_hiring_history fh
          JOIN final_reviews fr ON fr.id = fh.final_review_id
          LEFT JOIN jobs j ON j.id = fh.job_id
          LEFT JOIN job_masters jm ON jm.id = fr.job_master_id
         WHERE fh.candidate_id = ?
         ORDER BY fh.id ASC
        """,
        (candidate_id,),
    ).fetchall()
    for fh in fh_rows:
        act = (fh["action"] or "").lower()
        ev_type = {
            "initialized": "final_review_started",
            "final_decision_recorded": "final_decision_recorded",
            "decision_updated": "final_decision_recorded",
            "additional_interview_requested": "additional_interview_requested",
        }.get(act, f"final_{act}")
        ev_title = {
            "initialized": "Final Review Started",
            "final_decision_recorded": f"Final Decision Recorded: {fh['new_status']}",
            "decision_updated": f"Final Decision Updated: {fh['new_status']}",
            "additional_interview_requested": "Additional Interview Requested",
        }.get(act, f"Final Review: {fh['action']}")
        append_timeline_event_tx(
            cur,
            candidate_id=candidate_id,
            job_id=fh["job_id"],
            job_master_id=fh["job_master_id"],
            job_title_snapshot=fh["jt"] or jt,
            event_type=ev_type,
            event_title=ev_title,
            description=fh["details"] or fh["comments"] or "",
            status=fh["new_status"] or "",
            actor_user_id=fh["actor_user_id"] or "system",
            actor_name=fh["actor_name"] or "HR",
            source="User",
            related_entity_type="final_review",
            related_entity_id=fh["final_review_id"],
            target_screen="final-review",
            dedup_key=f"tl:fhh:{fh['id']}",
            occurred_at_utc=fh["created_at"],
        )

    # 9. Emails & Notifications
    em_rows = cur.execute(
        """
        SELECT * FROM email_outbox WHERE candidate_id = ? ORDER BY id ASC
        """,
        (candidate_id,),
    ).fetchall()
    for em in em_rows:
        st = em["status"]
        ev_type = "simulated_email_created" if st == "Simulated" else ("email_draft_generated" if st == "Draft" else "email_event")
        ev_title = f"Email {st}: {em['template_name'] or em['subject']}"
        append_timeline_event_tx(
            cur,
            candidate_id=candidate_id,
            job_id=em["job_id"],
            job_master_id=em["job_master_id"],
            job_title_snapshot=em["job_title_snapshot"] or jt,
            interview_round_id=em["interview_round_id"],
            event_type=ev_type,
            event_title=ev_title,
            description=f"To: {em['recipient_email']} | Subject: {em['subject']} ({em['provider_name']})",
            status=st,
            actor_user_id=em["created_by"] or "system",
            actor_name=em["created_by_name"] or "System",
            source="Assistant" if em["trigger_source"] == "assistant_confirmed" else "System",
            related_entity_type="email_outbox",
            related_entity_id=em["id"],
            target_screen="email-outbox",
            dedup_key=f"tl:email:{em['id']}:{st}",
            occurred_at_utc=em["simulated_at"] or em["created_at"],
        )

    notif_rows = cur.execute(
        """
        SELECT * FROM notifications WHERE candidate_id = ? ORDER BY id ASC
        """,
        (candidate_id,),
    ).fetchall()
    for n in notif_rows:
        append_timeline_event_tx(
            cur,
            candidate_id=candidate_id,
            job_id=jid,
            job_master_id=jmid,
            job_title_snapshot=jt,
            interview_round_id=n["interview_round_id"],
            event_type="notification_generated",
            event_title=f"Notification: {n['title']}",
            description=n["message"] or "",
            status=n["category"] or "Notification",
            actor_user_id=n["created_by"] or "system",
            actor_name="Notification Engine",
            source="System",
            related_entity_type="notification",
            related_entity_id=n["id"],
            target_screen="notifications",
            dedup_key=f"tl:notif:{n['id']}",
            occurred_at_utc=n["created_at"],
        )


def get_candidate_timeline(
    candidate_id: int,
    *,
    job_id: Optional[int] = None,
    job_master_id: Optional[int] = None,
    event_type: Optional[str] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    sort_order: str = "desc",
    page: int = 1,
    page_size: int = 50,
    is_interviewer_scoped: bool = False,
) -> Dict[str, Any]:
    conn = db.get_db_connection()
    try:
        cur = conn.cursor()
        sync_candidate_timeline_history_tx(cur, candidate_id)
        conn.commit()

        clauses = ["candidate_id = ?"]
        params: List[Any] = [int(candidate_id)]
        if is_interviewer_scoped:
            clauses.append(
                "event_type NOT IN ('email_draft_generated', 'simulated_email_created', 'email_event', 'internal_email_sent', 'email_cancelled')"
            )
        if job_id:
            clauses.append("job_id = ?")
            params.append(int(job_id))
        if job_master_id:
            clauses.append("job_master_id = ?")
            params.append(int(job_master_id))
        if event_type and event_type.strip() and event_type.strip().lower() != "all":
            clauses.append("event_type = ?")
            params.append(event_type.strip())
        if start_date and start_date.strip():
            clauses.append("SUBSTR(occurred_at_utc, 1, 10) >= ?")
            params.append(start_date.strip()[:10])
        if end_date and end_date.strip():
            clauses.append("SUBSTR(occurred_at_utc, 1, 10) <= ?")
            params.append(end_date.strip()[:10])

        where_sql = " AND ".join(clauses)
        order_dir = "ASC" if (sort_order or "").lower() == "asc" else "DESC"
        total = cur.execute(f"SELECT COUNT(*) FROM candidate_timeline_events WHERE {where_sql}", tuple(params)).fetchone()[0]

        offset = max(0, (max(1, int(page)) - 1) * max(1, min(int(page_size), 200)))
        lim = max(1, min(int(page_size), 200))
        rows = cur.execute(
            f"""
            SELECT * FROM candidate_timeline_events
             WHERE {where_sql}
             ORDER BY occurred_at_utc {order_dir}, id {order_dir}
             LIMIT ? OFFSET ?
            """,
            tuple(params + [lim, offset]),
        ).fetchall()

        jobs_rows = cur.execute(
            """
            SELECT DISTINCT job_id, job_master_id, job_title_snapshot
              FROM candidate_timeline_events
             WHERE candidate_id = ? AND job_title_snapshot != ''
            """,
            (candidate_id,),
        ).fetchall()
        ev_rows = cur.execute(
            "SELECT DISTINCT event_type FROM candidate_timeline_events WHERE candidate_id = ? ORDER BY event_type ASC",
            (candidate_id,),
        ).fetchall()

        return {
            "events": [dict(r) for r in rows],
            "total": int(total or 0),
            "page": int(page),
            "page_size": lim,
            "available_jobs": [dict(j) for j in jobs_rows],
            "available_event_types": [r["event_type"] for r in ev_rows],
        }
    finally:
        conn.close()


def list_audit_logs(
    *,
    category: Optional[str] = None,
    action: Optional[str] = None,
    entity_type: Optional[str] = None,
    actor_user_id: Optional[str] = None,
    source: Optional[str] = None,
    candidate_id: Optional[int] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    q: Optional[str] = None,
    sort_order: str = "desc",
    page: int = 1,
    page_size: int = 50,
) -> Dict[str, Any]:
    conn = db.get_db_connection()
    clauses = ["1=1"]
    params: List[Any] = []
    if category and category.strip() and category.strip().lower() != "all":
        clauses.append("category = ?")
        params.append(category.strip())
    if action and action.strip() and action.strip().lower() != "all":
        clauses.append("action = ?")
        params.append(action.strip())
    if entity_type and entity_type.strip() and entity_type.strip().lower() != "all":
        clauses.append("entity_type = ?")
        params.append(entity_type.strip())
    if actor_user_id and actor_user_id.strip() and actor_user_id.strip().lower() != "all":
        clauses.append("actor_user_id = ?")
        params.append(actor_user_id.strip())
    if source and source.strip() and source.strip().lower() != "all":
        clauses.append("source = ?")
        params.append(source.strip())
    if candidate_id:
        clauses.append("candidate_id = ?")
        params.append(int(candidate_id))
    if start_date and start_date.strip():
        clauses.append("SUBSTR(created_at_utc, 1, 10) >= ?")
        params.append(start_date.strip()[:10])
    if end_date and end_date.strip():
        clauses.append("SUBSTR(created_at_utc, 1, 10) <= ?")
        params.append(end_date.strip()[:10])
    if q and q.strip():
        needle = f"%{q.strip().lower()}%"
        clauses.append(
            "(LOWER(action) LIKE ? OR LOWER(actor_name) LIKE ? OR LOWER(entity_type) LIKE ? OR LOWER(entity_id) LIKE ? OR LOWER(reason) LIKE ? OR LOWER(category) LIKE ?)"
        )
        params.extend([needle, needle, needle, needle, needle, needle])

    where_sql = " AND ".join(clauses)
    order_dir = "ASC" if (sort_order or "").lower() == "asc" else "DESC"
    total = conn.execute(f"SELECT COUNT(*) FROM audit_logs WHERE {where_sql}", tuple(params)).fetchone()[0]
    offset = max(0, (max(1, int(page)) - 1) * max(1, min(int(page_size), 200)))
    lim = max(1, min(int(page_size), 200))
    rows = conn.execute(
        f"""
        SELECT * FROM audit_logs
         WHERE {where_sql}
         ORDER BY created_at_utc {order_dir}, id {order_dir}
         LIMIT ? OFFSET ?
        """,
        tuple(params + [lim, offset]),
    ).fetchall()

    cats = [r[0] for r in conn.execute("SELECT DISTINCT category FROM audit_logs ORDER BY category ASC").fetchall()]
    acts = [r[0] for r in conn.execute("SELECT DISTINCT action FROM audit_logs ORDER BY action ASC").fetchall()]
    conn.close()
    formatted_logs = []
    for r in rows:
        item = dict(r)
        item.setdefault("created_at", item.get("created_at_utc"))
        item.setdefault("details", item.get("reason") or "")
        item.setdefault("actor_email", item.get("actor_name") or item.get("actor_user_id") or "")
        formatted_logs.append(item)
    return {
        "logs": formatted_logs,
        "total": int(total or 0),
        "count": len(formatted_logs),
        "page": int(page),
        "page_size": lim,
        "categories": cats,
        "actions": acts,
    }
