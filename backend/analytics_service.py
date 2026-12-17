"""
analytics_service.py - Part 12 Executive Dashboard, Recruitment Analytics, Funnel,
Interview Analytics, Hiring Performance, Role-Scoped Summaries, and CSV Export.

All metrics are computed strictly in SQLite from real database records (zero fabricated stats).
"""

from __future__ import annotations

import csv
import io
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

import database as db
import audit_timeline_service as at_svc


def _parse_dt(raw: Optional[str]) -> Optional[datetime]:
    if not raw:
        return None
    s = str(raw).strip()
    if not s:
        return None
    for fmt in ("%Y-%m-%dT%H:%M:%S", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d"):
        try:
            return datetime.strptime(s[:19] if len(s) >= 19 and fmt != "%Y-%m-%d" else s[:10], fmt).replace(tzinfo=timezone.utc)
        except ValueError:
            continue
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        return dt.astimezone(timezone.utc) if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def _in_date_window(raw_ts: Optional[str], start_date: Optional[str], end_date: Optional[str]) -> bool:
    if not start_date and not end_date:
        return True
    dt = _parse_dt(raw_ts)
    if not dt:
        return False
    ymd = dt.strftime("%Y-%m-%d")
    if start_date and ymd < start_date.strip()[:10]:
        return False
    if end_date and ymd > end_date.strip()[:10]:
        return False
    return True


def _compute_delta(current_val: int, prev_val: Optional[int]) -> Dict[str, Any]:
    if prev_val is None or prev_val <= 0:
        return {"value": current_val, "previous_value": prev_val, "delta_pct": None}
    pct = round(((current_val - prev_val) / prev_val) * 100.0, 1)
    return {"value": current_val, "previous_value": prev_val, "delta_pct": pct}


def _previous_window(start_date: Optional[str], end_date: Optional[str]) -> Tuple[Optional[str], Optional[str]]:
    if not start_date or not end_date:
        return None, None
    ds = _parse_dt(start_date)
    de = _parse_dt(end_date)
    if not ds or not de or de < ds:
        return None, None
    span_days = (de - ds).days + 1
    prev_end = ds - timedelta(days=1)
    prev_start = prev_end - timedelta(days=span_days - 1)
    return prev_start.strftime("%Y-%m-%d"), prev_end.strftime("%Y-%m-%d")


def _filtered_job_master_ids(
    conn,
    *,
    job_master_id: Optional[int] = None,
    department: Optional[str] = None,
) -> Optional[set[int]]:
    if not job_master_id and not (department and department.strip() and department.strip().lower() != "all"):
        return None
    clauses = ["user_id IS NOT NULL"]
    params: List[Any] = []
    if job_master_id:
        clauses.append("id = ?")
        params.append(int(job_master_id))
    if department and department.strip() and department.strip().lower() != "all":
        clauses.append("LOWER(TRIM(department)) = LOWER(TRIM(?))")
        params.append(department.strip())
    rows = conn.execute(f"SELECT id FROM job_masters WHERE {' AND '.join(clauses)}", tuple(params)).fetchall()
    return {int(r["id"]) for r in rows}


def _candidate_matches_filters(
    cand: Dict[str, Any],
    *,
    allowed_jm_ids: Optional[set[int]],
    job_master_id: Optional[int],
    recruiter_id: Optional[str],
    eval_status: Optional[str],
    start_date: Optional[str],
    end_date: Optional[str],
    q: Optional[str],
) -> bool:
    jm = cand.get("job_master_id")
    if allowed_jm_ids is not None and (jm is None or int(jm) not in allowed_jm_ids):
        return False
    if job_master_id and (jm is None or int(jm) != int(job_master_id)):
        return False
    if recruiter_id and recruiter_id.strip() and recruiter_id.strip().lower() != "all":
        if (cand.get("user_id") or "") != recruiter_id.strip():
            return False
    if eval_status and eval_status.strip() and eval_status.strip().lower() != "all":
        if (cand.get("evaluation_status") or "pending").lower() != eval_status.strip().lower():
            return False
    if not _in_date_window(cand.get("uploaded_at"), start_date, end_date):
        return False
    if q and q.strip():
        needle = q.strip().lower()
        if not (
            needle in (cand.get("name") or "").lower()
            or needle in (cand.get("email") or "").lower()
            or needle in (cand.get("job_title_snapshot") or "").lower()
        ):
            return False
    return True


def _build_interviewer_dashboard(
    conn,
    *,
    actor_user_id: str,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
) -> Dict[str, Any]:
    rows = conn.execute(
        """
        SELECT cir.*, c.name AS candidate_name, c.email AS candidate_email,
               COALESCE(jm.job_title, cip.job_title_snapshot, c.job_title_snapshot, '') AS job_title
          FROM candidate_interview_rounds cir
          JOIN interview_round_interviewers iri ON iri.interview_round_id = cir.id AND iri.interviewer_user_id = ?
          JOIN candidates c ON c.id = cir.candidate_id
          LEFT JOIN candidate_interview_processes cip ON cip.id = cir.process_id
          LEFT JOIN job_masters jm ON jm.id = cir.job_master_id
         WHERE c.user_id IS NOT NULL
         ORDER BY cir.interview_date ASC, cir.start_time ASC, cir.id DESC
        """,
        (actor_user_id,),
    ).fetchall()

    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    filtered = [
        dict(r)
        for r in rows
        if _in_date_window(r["interview_date"] or r["created_at"], start_date, end_date)
    ]

    submitted_rids = {
        int(r["interview_round_id"])
        for r in conn.execute(
            "SELECT interview_round_id FROM interview_feedback WHERE interviewer_user_id = ? AND status IN ('Submitted', 'Resubmitted')",
            (actor_user_id,),
        ).fetchall()
    }

    upcoming = []
    completed = []
    pending_feedback = []
    for r in filtered:
        st = r.get("status") or ""
        if st in ("Scheduled", "Rescheduled") and (not r.get("start_utc") or r["start_utc"] >= now_iso):
            upcoming.append(r)
        if st == "Completed":
            completed.append(r)
            if int(r["id"]) not in submitted_rids:
                pending_feedback.append(r)

    return {
        "role_scope": "interviewer",
        "kpis": {
            "my_assigned_interviews": len(filtered),
            "upcoming_interviews": len(upcoming),
            "pending_feedback": len(pending_feedback),
            "completed_interviews": len(completed),
        },
        "upcoming_list": upcoming[:15],
        "pending_feedback_list": pending_feedback[:15],
        "interview_history": [r for r in filtered if r.get("status") in ("Completed", "Cancelled")][:25],
    }


def _build_approver_dashboard(
    conn,
    *,
    actor_user_id: str,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
) -> Dict[str, Any]:
    """Strictly scoped dashboard for Approver users — only assigned approvals and own approval history."""
    rows = conn.execute(
        """
        SELECT aa.id AS assignment_id, aa.feedback_id, aa.interview_round_id, aa.candidate_id,
               aa.sequence_order, aa.assignment_status, aa.assigned_at, aa.updated_at,
               f.approval_status, f.decision AS interviewer_decision, f.overall_rating,
               f.interviewer_name, f.submitted_at,
               c.name AS candidate_name,
               cir.round_name, cir.interview_date,
               COALESCE(jm.job_title, cip.job_title_snapshot, c.job_title_snapshot, '') AS job_title
          FROM approval_assignments aa
          JOIN interview_feedback f ON f.id = aa.feedback_id
          JOIN candidate_interview_rounds cir ON cir.id = aa.interview_round_id
          JOIN candidate_interview_processes cip ON cip.id = aa.process_id
          JOIN candidates c ON c.id = aa.candidate_id
          LEFT JOIN job_masters jm ON jm.id = f.job_master_id
         WHERE c.user_id IS NOT NULL
           AND aa.approver_user_id = ?
         ORDER BY CASE WHEN aa.assignment_status = 'Pending' THEN 0 ELSE 1 END, aa.id DESC
        """,
        (actor_user_id,),
    ).fetchall()

    filtered = [
        dict(r)
        for r in rows
        if _in_date_window(r["submitted_at"] or r["assigned_at"] or r["updated_at"], start_date, end_date)
    ]
    pending_list = [
        r
        for r in filtered
        if r["assignment_status"] == "Pending"
        and r["approval_status"] in ("Pending Approval", "In Review")
    ]

    history_rows = [
        dict(h)
        for h in conn.execute(
            """
            SELECT ar.id, ar.feedback_id, ar.candidate_id, ar.action, ar.decision_status,
                   ar.comment, ar.reason, ar.decided_at,
                   c.name AS candidate_name, cir.round_name,
                   COALESCE(jm.job_title, c.job_title_snapshot, '') AS job_title
              FROM approval_records ar
              JOIN candidates c ON c.id = ar.candidate_id
              JOIN candidate_interview_rounds cir ON cir.id = ar.interview_round_id
              LEFT JOIN job_masters jm ON jm.id = cir.job_master_id
             WHERE c.user_id IS NOT NULL
               AND ar.approver_user_id = ?
             ORDER BY ar.id DESC
             LIMIT 25
            """,
            (actor_user_id,),
        ).fetchall()
    ]
    approved_cnt = sum(1 for h in history_rows if h.get("action") == "approve")
    other_decided_cnt = sum(1 for h in history_rows if h.get("action") in ("reject", "request_changes", "hold"))

    return {
        "role_scope": "approver",
        "kpis": {
            "assigned_approvals": len(filtered),
            "pending_approvals": len(pending_list),
            "approved_by_me": approved_cnt,
            "rejected_or_hold": other_decided_cnt,
        },
        "pending_list": pending_list[:15],
        "recent_history": history_rows,
    }


def get_executive_dashboard(
    *,
    actor_user_id: str,
    actor_role: str,
    permissions: set[str],
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    job_master_id: Optional[int] = None,
    department: Optional[str] = None,
    status_filter: Optional[str] = None,
    recruiter_id: Optional[str] = None,
    interviewer_id: Optional[str] = None,
    q: Optional[str] = None,
) -> Dict[str, Any]:
    conn = db.get_db_connection()
    has_org_dash = bool(
        permissions & {"manage_candidates", "manage_jobs", "manage_interviews", "view_reports", "manage_users", "review_feedback"}
    )
    if not has_org_dash:
        if "approve_candidates" in permissions and (actor_role == "approver" or "view_assigned_interviews" not in permissions):
            res = _build_approver_dashboard(conn, actor_user_id=actor_user_id, start_date=start_date, end_date=end_date)
        else:
            res = _build_interviewer_dashboard(conn, actor_user_id=actor_user_id, start_date=start_date, end_date=end_date)
        conn.close()
        return res

    allowed_jm_ids = _filtered_job_master_ids(conn, job_master_id=job_master_id, department=department)

    jm_rows = [dict(r) for r in conn.execute("SELECT * FROM job_masters WHERE user_id IS NOT NULL ORDER BY id DESC").fetchall()]
    if allowed_jm_ids is not None:
        filtered_jms = [j for j in jm_rows if int(j["id"]) in allowed_jm_ids]
    else:
        filtered_jms = jm_rows

    total_jobs = len(filtered_jms)
    active_jobs = sum(1 for j in filtered_jms if (j.get("status") or "").lower() == "active")
    closed_jobs = total_jobs - active_jobs

    cand_rows = [dict(r) for r in conn.execute("SELECT * FROM candidates WHERE user_id IS NOT NULL ORDER BY id DESC").fetchall()]
    filtered_cands = [
        c
        for c in cand_rows
        if _candidate_matches_filters(
            c,
            allowed_jm_ids=allowed_jm_ids,
            job_master_id=job_master_id,
            recruiter_id=recruiter_id,
            eval_status=status_filter,
            start_date=start_date,
            end_date=end_date,
            q=q,
        )
    ]
    cand_ids = {int(c["id"]) for c in filtered_cands}

    # New candidates = within filtered window (or last 7 days if no date window set)
    if start_date or end_date:
        new_candidates_cnt = len(filtered_cands)
    else:
        cutoff = (datetime.now(timezone.utc) - timedelta(days=7)).strftime("%Y-%m-%dT%H:%M:%SZ")
        new_candidates_cnt = sum(
            1 for c in filtered_cands if (_parse_dt(c.get("uploaded_at")) or datetime.min.replace(tzinfo=timezone.utc)).strftime("%Y-%m-%dT%H:%M:%SZ") >= cutoff
        )

    shortlist_rows = [
        dict(r)
        for r in conn.execute("SELECT * FROM shortlists WHERE is_removed = 0").fetchall()
        if int(r["candidate_id"]) in cand_ids
        and (not allowed_jm_ids or (r["job_master_id"] and int(r["job_master_id"]) in allowed_jm_ids))
    ]
    shortlisted_cids = {int(s["candidate_id"]) for s in shortlist_rows if s["status"] in ("Shortlisted", "Moved to Interview")}

    round_rows = [
        dict(r)
        for r in conn.execute(
            """
            SELECT cir.*, iri_list.uids AS interviewer_uids
              FROM candidate_interview_rounds cir
              LEFT JOIN (
                  SELECT interview_round_id, GROUP_CONCAT(interviewer_user_id) AS uids
                    FROM interview_round_interviewers
                   GROUP BY interview_round_id
              ) iri_list ON iri_list.interview_round_id = cir.id
            """
        ).fetchall()
        if int(r["candidate_id"]) in cand_ids
        and (
            not interviewer_id
            or interviewer_id.strip().lower() == "all"
            or interviewer_id.strip() in (r.get("interviewer_uids") or "").split(",")
        )
    ]
    in_interview_cids = {
        int(r["candidate_id"])
        for r in round_rows
        if r["status"] in ("Assigned", "Scheduled", "Rescheduled", "In Progress", "Completed")
    }

    pending_approvals_cnt = conn.execute(
        """
        SELECT COUNT(*) FROM interview_feedback f
          JOIN candidates c ON c.id = f.candidate_id
         WHERE c.user_id IS NOT NULL
           AND f.status IN ('Submitted', 'Resubmitted', 'Revision Requested')
           AND f.approval_status IN ('Pending Approval', 'In Review')
        """
    ).fetchone()[0]

    fr_rows = [
        dict(r)
        for r in conn.execute("SELECT * FROM final_reviews").fetchall()
        if int(r["candidate_id"]) in cand_ids
    ]
    selected_cids = {int(fr["candidate_id"]) for fr in fr_rows if fr["status"] == "Selected"}
    rejected_cids = {
        int(fr["candidate_id"]) for fr in fr_rows if fr["status"] == "Rejected"
    } | {int(s["candidate_id"]) for s in shortlist_rows if s["status"] == "Rejected"}

    # Optional previous-period comparisons ONLY when start_date and end_date are supplied
    prev_start, prev_end = _previous_window(start_date, end_date)
    prev_total_cands = None
    if prev_start and prev_end:
        prev_cands = [
            c
            for c in cand_rows
            if _candidate_matches_filters(
                c,
                allowed_jm_ids=allowed_jm_ids,
                job_master_id=job_master_id,
                recruiter_id=recruiter_id,
                eval_status=status_filter,
                start_date=prev_start,
                end_date=prev_end,
                q=q,
            )
        ]
        prev_total_cands = len(prev_cands)

    # Chart 1: Candidates Added Over Time (daily sorted)
    by_day: Dict[str, int] = defaultdict(int)
    for c in filtered_cands:
        dt = _parse_dt(c.get("uploaded_at"))
        if dt:
            by_day[dt.strftime("%Y-%m-%d")] += 1
    candidates_over_time = [{"date": d, "count": by_day[d]} for d in sorted(by_day.keys())[-30:]]

    # Chart 2: Applications by Job
    by_job: Dict[str, int] = defaultdict(int)
    for c in filtered_cands:
        jt = (c.get("job_title_snapshot") or "Unassigned Job").strip()
        by_job[jt] += 1
    applications_by_job = [{"label": k, "count": v} for k, v in sorted(by_job.items(), key=lambda x: -x[1])[:10]]

    # Chart 3: Candidate Pipeline Distribution (mutually exclusive highest stage per candidate)
    fr_by_cid = {int(fr["candidate_id"]): fr["status"] for fr in fr_rows}
    sl_by_cid = {int(s["candidate_id"]): s["status"] for s in shortlist_rows}
    pipeline_counts: Dict[str, int] = defaultdict(int)
    for cid in cand_ids:
        fr_st = fr_by_cid.get(cid)
        if fr_st in ("Selected", "Rejected", "Talent Pool", "On Hold", "Decision Pending", "Ready for Final Review"):
            pipeline_counts[fr_st] += 1
        elif cid in in_interview_cids:
            pipeline_counts["In Interview"] += 1
        elif sl_by_cid.get(cid) in ("Shortlisted", "Pending Review", "On Hold", "Rejected"):
            pipeline_counts[f"Shortlist: {sl_by_cid[cid]}"] += 1
        else:
            pipeline_counts["Screened / Applied"] += 1
    candidate_pipeline_distribution = [{"label": k, "count": v} for k, v in pipeline_counts.items()]

    # Chart 4: Interview Completion Status
    iv_status_counts: Dict[str, int] = defaultdict(int)
    for r in round_rows:
        iv_status_counts[r.get("status") or "Unknown"] += 1
    interview_completion_status = [{"label": k, "count": v} for k, v in iv_status_counts.items()]

    # Chart 5: Hiring Decisions Distribution
    decision_counts: Dict[str, int] = defaultdict(int)
    for fr in fr_rows:
        decision_counts[fr.get("status") or "Ready for Final Review"] += 1
    hiring_decisions_distribution = [{"label": k, "count": v} for k, v in decision_counts.items()]

    result: Dict[str, Any] = {
        "role_scope": "super_admin" if ("manage_users" in permissions or actor_role == "super_admin") else "admin",
        "kpis": {
            "total_jobs": {"label": "Total Jobs", **_compute_delta(total_jobs, None), "screen": "jobs"},
            "active_jobs": {"label": "Active Jobs", **_compute_delta(active_jobs, None), "screen": "jobs"},
            "total_candidates": {"label": "Total Candidates", **_compute_delta(len(filtered_cands), prev_total_cands), "screen": "candidates"},
            "new_candidates": {"label": "New Candidates", **_compute_delta(new_candidates_cnt, prev_total_cands), "screen": "candidates"},
            "shortlisted_candidates": {"label": "Shortlisted Candidates", **_compute_delta(len(shortlisted_cids), None), "screen": "shortlist"},
            "candidates_in_interview": {"label": "Candidates in Interview", **_compute_delta(len(in_interview_cids), None), "screen": "assignments"},
            "pending_approvals": {"label": "Pending Approvals", **_compute_delta(int(pending_approvals_cnt or 0), None), "screen": "approvals"},
            "selected_candidates": {"label": "Selected Candidates", **_compute_delta(len(selected_cids), None), "screen": "final-review"},
            "rejected_candidates": {"label": "Rejected Candidates", **_compute_delta(len(rejected_cids), None), "screen": "final-review"},
            "open_positions": {"label": "Open Positions", **_compute_delta(active_jobs, None), "screen": "jobs"},
        },
        "charts": {
            "candidates_over_time": candidates_over_time,
            "applications_by_job": applications_by_job,
            "candidate_pipeline_distribution": candidate_pipeline_distribution,
            "shortlisted_vs_rejected": [
                {"label": "Shortlisted", "count": len(shortlisted_cids)},
                {"label": "Rejected", "count": len(rejected_cids)},
            ],
            "interview_completion_status": interview_completion_status,
            "hiring_decisions_distribution": hiring_decisions_distribution,
            "open_vs_closed_jobs": [
                {"label": "Open / Active Jobs", "count": active_jobs},
                {"label": "Closed / Inactive Jobs", "count": closed_jobs},
            ],
        },
        "filter_options": {
            "jobs": [{"id": int(j["id"]), "job_title": j["job_title"], "department": j.get("department") or ""} for j in jm_rows],
            "departments": sorted({(j.get("department") or "").strip() for j in jm_rows if (j.get("department") or "").strip()}),
        },
    }

    if "view_audit_logs" in permissions or "manage_users" in permissions:
        role_rows = conn.execute("SELECT role, is_active, COUNT(*) AS cnt FROM app_users GROUP BY role, is_active").fetchall()
        audit_total = conn.execute("SELECT COUNT(*) FROM audit_logs").fetchone()[0]
        email_counts = conn.execute("SELECT status, COUNT(*) AS cnt FROM email_outbox GROUP BY status").fetchall()
        prov = conn.execute("SELECT mode, active_provider, status_message FROM email_provider_settings WHERE id = 1").fetchone()
        result["system_overview"] = {
            "users_summary": [dict(r) for r in role_rows],
            "audit_logs_total": int(audit_total or 0),
            "email_outbox_summary": {r["status"]: int(r["cnt"]) for r in email_counts},
            "email_provider": dict(prov) if prov else {"mode": "development", "active_provider": "mock", "status_message": "Email provider is not configured."},
        }

    conn.close()
    return result


def get_recruitment_analytics(
    *,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    job_master_id: Optional[int] = None,
    department: Optional[str] = None,
    round_name: Optional[str] = None,
    interviewer_id: Optional[str] = None,
) -> Dict[str, Any]:
    conn = db.get_db_connection()
    allowed_jm_ids = _filtered_job_master_ids(conn, job_master_id=job_master_id, department=department)

    cands = [
        dict(r)
        for r in conn.execute(
            """
            SELECT c.*, COALESCE(jm.job_title, j.title, c.job_title_snapshot, '') AS resolved_job_title
              FROM candidates c
              LEFT JOIN jobs j ON j.id = c.job_id
              LEFT JOIN job_masters jm ON jm.id = c.job_master_id
             WHERE c.user_id IS NOT NULL
            """
        ).fetchall()
        if (allowed_jm_ids is None or (r["job_master_id"] and int(r["job_master_id"]) in allowed_jm_ids))
        and (not job_master_id or (r["job_master_id"] and int(r["job_master_id"]) == int(job_master_id)))
        and _in_date_window(r["uploaded_at"], start_date, end_date)
    ]
    cids = {int(c["id"]) for c in cands}

    sl_rows = [dict(r) for r in conn.execute("SELECT * FROM shortlists WHERE is_removed = 0").fetchall() if int(r["candidate_id"]) in cids]
    rounds = [
        dict(r)
        for r in conn.execute(
            """
            SELECT cir.*, COALESCE(jm.job_title, c.job_title_snapshot, '') AS jt
              FROM candidate_interview_rounds cir
              JOIN candidates c ON c.id = cir.candidate_id
              LEFT JOIN job_masters jm ON jm.id = cir.job_master_id
            """
        ).fetchall()
        if int(r["candidate_id"]) in cids
        and (not round_name or round_name.strip().lower() == "all" or (r["round_name"] or "").strip().lower() == round_name.strip().lower())
    ]

    # Attach assigned interviewers per round
    round_ivs_rows = conn.execute("SELECT interview_round_id, interviewer_user_id, interviewer_name FROM interview_round_interviewers").fetchall()
    ivs_by_round: Dict[int, List[Dict[str, str]]] = defaultdict(list)
    for iv in round_ivs_rows:
        ivs_by_round[int(iv["interview_round_id"])].append({"user_id": iv["interviewer_user_id"], "name": iv["interviewer_name"]})

    if interviewer_id and interviewer_id.strip() and interviewer_id.strip().lower() != "all":
        uid_need = interviewer_id.strip()
        rounds = [r for r in rounds if any(iv["user_id"] == uid_need for iv in ivs_by_round.get(int(r["id"]), []))]

    round_ids = {int(r["id"]) for r in rounds}
    fb_rows = [
        dict(r)
        for r in conn.execute("SELECT * FROM interview_feedback WHERE status IN ('Submitted', 'Resubmitted', 'Revision Requested')").fetchall()
        if int(r["interview_round_id"]) in round_ids
    ]
    fr_rows = [dict(r) for r in conn.execute("SELECT * FROM final_reviews").fetchall() if int(r["candidate_id"]) in cids]

    # 8-Stage Funnel (deduplicated per candidate record / job application without double-counting)
    screened_ids = {int(c["id"]) for c in cands if c.get("evaluation_status") in ("completed", "heuristic")}
    shortlisted_ids = {int(s["candidate_id"]) for s in sl_rows if s["status"] in ("Shortlisted", "Moved to Interview")}
    sched_ids = {int(r["candidate_id"]) for r in rounds if r["status"] in ("Scheduled", "Rescheduled", "In Progress", "Completed")}
    completed_iv_ids = {int(r["candidate_id"]) for r in rounds if r["status"] == "Completed"}
    approved_fb_ids = {int(f["candidate_id"]) for f in fb_rows if f["approval_status"] == "Approved"}
    final_rev_ids = {int(fr["candidate_id"]) for fr in fr_rows}
    selected_ids = {int(fr["candidate_id"]) for fr in fr_rows if fr["status"] == "Selected"}

    stage_defs = [
        ("application_received", "Application Received", sorted(cids)),
        ("screening_completed", "Screening Completed", sorted(screened_ids)),
        ("shortlisted", "Shortlisted", sorted(shortlisted_ids)),
        ("interview_scheduled", "Interview Scheduled", sorted(sched_ids)),
        ("interview_completed", "Interview Completed", sorted(completed_iv_ids)),
        ("approval_completed", "Approval Completed", sorted(approved_fb_ids)),
        ("final_review", "Final Review", sorted(final_rev_ids)),
        ("selected", "Selected", sorted(selected_ids)),
    ]
    funnel = []
    prev_cnt = None
    for key, label, member_ids in stage_defs:
        cnt = len(member_ids)
        conv = round((cnt / prev_cnt) * 100.0, 1) if (prev_cnt is not None and prev_cnt > 0) else None
        funnel.append({
            "stage_key": key,
            "label": label,
            "count": cnt,
            "conversion_from_prev_pct": conv,
            "candidate_ids": member_ids,
        })
        prev_cnt = cnt

    # Interview Analytics
    sched_cnt = sum(1 for r in rounds if r["status"] in ("Scheduled", "Rescheduled", "In Progress", "Completed"))
    comp_cnt = sum(1 for r in rounds if r["status"] == "Completed")
    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    upcoming_cnt = sum(1 for r in rounds if r["status"] in ("Scheduled", "Rescheduled") and (not r.get("start_utc") or r["start_utc"] >= now_iso))
    cancelled_cnt = sum(1 for r in rounds if r["status"] == "Cancelled")
    rescheduled_cnt = conn.execute("SELECT COUNT(*) FROM interview_schedule_history WHERE action = 'rescheduled'").fetchone()[0]
    if round_ids:
        resched_in_scope = sum(
            1
            for hr in conn.execute("SELECT interview_round_id FROM interview_schedule_history WHERE action = 'rescheduled'").fetchall()
            if int(hr["interview_round_id"]) in round_ids
        )
    else:
        resched_in_scope = 0

    fb_by_round = defaultdict(set)
    for f in fb_rows:
        if f["status"] in ("Submitted", "Resubmitted"):
            fb_by_round[int(f["interview_round_id"])].add(f["interviewer_user_id"])

    pending_feedback_cnt = 0
    for r in rounds:
        if r["status"] == "Completed":
            assigned_uids = {iv["user_id"] for iv in ivs_by_round.get(int(r["id"]), [])}
            if assigned_uids - fb_by_round.get(int(r["id"]), set()):
                pending_feedback_cnt += 1

    pending_approvals_cnt = sum(1 for f in fb_rows if f["approval_status"] in ("Pending Approval", "In Review"))
    completion_rate = round((comp_cnt / sched_cnt) * 100.0, 1) if sched_cnt > 0 else 0.0
    ratings = [float(f["overall_rating"]) for f in fb_rows if f.get("overall_rating") is not None]
    avg_rating = round(sum(ratings) / len(ratings), 2) if ratings else None

    durations = [int(r["duration_minutes"]) for r in rounds if r.get("status") == "Completed" and int(r.get("duration_minutes") or 0) > 0]
    avg_duration = round(sum(durations) / len(durations), 1) if durations else None

    by_round: Dict[str, int] = defaultdict(int)
    by_iv_job: Dict[str, int] = defaultdict(int)
    workload: Dict[str, Dict[str, Any]] = {}
    for r in rounds:
        by_round[r.get("round_name") or "Round"] += 1
        by_iv_job[r.get("jt") or "Unknown Job"] += 1
        for iv in ivs_by_round.get(int(r["id"]), []):
            entry = workload.setdefault(iv["user_id"], {"interviewer_user_id": iv["user_id"], "interviewer_name": iv["name"], "assigned_rounds": 0, "completed_rounds": 0})
            entry["assigned_rounds"] += 1
            if r.get("status") == "Completed":
                entry["completed_rounds"] += 1

    decisions_dist: Dict[str, int] = defaultdict(int)
    for f in fb_rows:
        decisions_dist[f.get("decision") or "Hold"] += 1

    # Hiring Performance Analytics + reliable timestamps ONLY
    shortlist_days: List[float] = []
    cand_by_id = {int(c["id"]): c for c in cands}
    for s in sl_rows:
        if s["status"] == "Shortlisted":
            c = cand_by_id.get(int(s["candidate_id"]))
            dt_up = _parse_dt(c.get("uploaded_at") if c else None)
            dt_sl = _parse_dt(s.get("shortlisted_at"))
            if dt_up and dt_sl and dt_sl >= dt_up:
                shortlist_days.append((dt_sl - dt_up).total_seconds() / 86400.0)

    interview_days: List[float] = []
    final_decision_days: List[float] = []
    for fr in fr_rows:
        c = cand_by_id.get(int(fr["candidate_id"]))
        dt_up = _parse_dt(c.get("uploaded_at") if c else None)
        dt_dec = _parse_dt(fr.get("decision_at"))
        if dt_up and dt_dec and dt_dec >= dt_up:
            final_decision_days.append((dt_dec - dt_up).total_seconds() / 86400.0)

    # Job-wise hiring progress
    jm_list = [dict(r) for r in conn.execute("SELECT id, job_title, department, status FROM job_masters WHERE user_id IS NOT NULL").fetchall()]
    job_progress = []
    for jm in jm_list:
        jmid = int(jm["id"])
        if allowed_jm_ids is not None and jmid not in allowed_jm_ids:
            continue
        jc = [c for c in cands if c.get("job_master_id") == jmid]
        j_cids = {int(c["id"]) for c in jc}
        j_sl = len({int(s["candidate_id"]) for s in sl_rows if int(s["candidate_id"]) in j_cids and s["status"] in ("Shortlisted", "Moved to Interview")})
        j_sel = len({int(fr["candidate_id"]) for fr in fr_rows if int(fr["candidate_id"]) in j_cids and fr["status"] == "Selected"})
        j_rej = len({int(fr["candidate_id"]) for fr in fr_rows if int(fr["candidate_id"]) in j_cids and fr["status"] == "Rejected"})
        job_progress.append({
            "job_master_id": jmid,
            "job_title": jm["job_title"],
            "department": jm["department"],
            "job_status": jm["status"],
            "applications": len(jc),
            "shortlisted": j_sl,
            "selected": j_sel,
            "rejected": j_rej,
        })

    conn.close()
    return {
        "counting_methodology": "Unique candidate application records matching the active filters (each candidate record represents one application unit to prevent double-counting across rounds).",
        "funnel": funnel,
        "interview_analytics": {
            "total_scheduled": sched_cnt,
            "completed": comp_cnt,
            "upcoming": upcoming_cnt,
            "cancelled": cancelled_cnt,
            "rescheduled": resched_in_scope,
            "pending_feedback": pending_feedback_cnt,
            "pending_approvals": pending_approvals_cnt,
            "completion_rate_pct": completion_rate,
            "average_rating": avg_rating,
            "average_duration_minutes": avg_duration,
            "interviews_by_round": [{"label": k, "count": v} for k, v in by_round.items()],
            "interviews_by_job": [{"label": k, "count": v} for k, v in by_iv_job.items()],
            "interview_decisions": [{"label": k, "count": v} for k, v in decisions_dist.items()],
            "interviewer_workload": sorted(workload.values(), key=lambda x: x["interviewer_name"]),
            "feedback_submission_status": [
                {"label": "Submitted", "count": sum(len(v) for v in fb_by_round.values())},
                {"label": "Pending Feedback", "count": pending_feedback_cnt},
            ],
        },
        "hiring_performance": {
            "total_selected": len(selected_ids),
            "hired_confirmed_count": None,
            "offer_sent_count": None,
            "joined_count": None,
            "stage_note": "Selected candidates reflect Final Hiring Review selection only; separate Offer/Hired/Joined onboarding stages are not enabled.",
            "total_rejected": sum(1 for fr in fr_rows if fr["status"] == "Rejected"),
            "talent_pool": sum(1 for fr in fr_rows if fr["status"] == "Talent Pool"),
            "on_hold": sum(1 for fr in fr_rows if fr["status"] == "On Hold"),
            "avg_days_to_shortlist": round(sum(shortlist_days) / len(shortlist_days), 2) if shortlist_days else None,
            "avg_days_to_complete_interviews": round(sum(interview_days) / len(interview_days), 2) if interview_days else None,
            "avg_days_to_final_decision": round(sum(final_decision_days) / len(final_decision_days), 2) if final_decision_days else None,
            "job_wise_progress": job_progress,
        },
    }


def export_report_csv(
    *,
    report_type: str,
    permissions: set[str],
    actor_user_id: str = "system",
    actor_role: str = "admin",
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    job_master_id: Optional[int] = None,
    department: Optional[str] = None,
    candidate_id: Optional[int] = None,
    q: Optional[str] = None,
) -> Tuple[str, str]:
    """Generate permission-enforced CSV export (excludes credentials, tokens, private interviewer prep notes)."""
    rt = (report_type or "recruitment_overview").strip().lower()
    if rt == "audit_logs" and "view_audit_logs" not in permissions:
        raise PermissionError("Exporting Audit Logs requires view_audit_logs permission.")

    buf = io.StringIO()
    writer = csv.writer(buf)
    filename = f"proofhire_{rt}_{datetime.now(timezone.utc).strftime('%Y%m%d')}.csv"

    if rt == "recruitment_overview":
        dash = get_executive_dashboard(
            actor_user_id=actor_user_id or "report",
            actor_role=actor_role or "admin",
            permissions=permissions,
            start_date=start_date,
            end_date=end_date,
            job_master_id=job_master_id,
            department=department,
            q=q,
        )
        writer.writerow(["Metric", "Count", "Previous Period", "Delta %"])
        for k, v in (dash.get("kpis") or {}).items():
            writer.writerow([v.get("label", k), v.get("value", 0), v.get("previous_value") or "", v.get("delta_pct") or ""])
    elif rt == "candidate_pipeline":
        analytics = get_recruitment_analytics(start_date=start_date, end_date=end_date, job_master_id=job_master_id, department=department)
        writer.writerow(["Stage Key", "Stage Label", "Candidate Count", "Conversion From Previous Stage %"])
        for s in analytics["funnel"]:
            writer.writerow([s["stage_key"], s["label"], s["count"], s["conversion_from_prev_pct"] if s["conversion_from_prev_pct"] is not None else ""])
    elif rt == "job_wise_recruitment":
        analytics = get_recruitment_analytics(start_date=start_date, end_date=end_date, job_master_id=job_master_id, department=department)
        writer.writerow(["Job Master ID", "Job Title", "Department", "Job Status", "Applications", "Shortlisted", "Selected", "Rejected"])
        for jp in analytics["hiring_performance"]["job_wise_progress"]:
            writer.writerow([jp["job_master_id"], jp["job_title"], jp["department"], jp["job_status"], jp["applications"], jp["shortlisted"], jp["selected"], jp["rejected"]])
    elif rt == "interview_performance":
        analytics = get_recruitment_analytics(start_date=start_date, end_date=end_date, job_master_id=job_master_id, department=department)
        writer.writerow(["Interviewer", "Assigned Rounds", "Completed Rounds"])
        for w in analytics["interview_analytics"]["interviewer_workload"]:
            writer.writerow([w["interviewer_name"], w["assigned_rounds"], w["completed_rounds"]])
    elif rt == "hiring_decisions":
        conn = db.get_db_connection()
        rows = conn.execute(
            """
            SELECT fr.candidate_id, c.name AS candidate_name, c.email,
                   COALESCE(fr.job_master_id, jm.id, j.job_master_id, c.job_master_id) AS resolved_job_master_id,
                   COALESCE(jm.department, '') AS department,
                   COALESCE(jm.job_title, j.title, c.job_title_snapshot, '') AS job_title,
                   fr.status, fr.current_decision, fr.decision_reason, fr.decision_by_name,
                   fr.decision_at, fr.updated_at
              FROM final_reviews fr
              JOIN candidates c ON c.id = fr.candidate_id
              LEFT JOIN jobs j ON j.id = fr.job_id
              LEFT JOIN job_masters jm ON jm.id = COALESCE(fr.job_master_id, j.job_master_id, c.job_master_id)
             WHERE c.user_id IS NOT NULL
             ORDER BY fr.id DESC
            """
        ).fetchall()
        conn.close()
        writer.writerow(["Candidate ID", "Candidate Name", "Email", "Job Title", "Status", "Decision", "Reason", "Decided By", "Decision At UTC"])
        dept_filter = (department or "").strip().lower()
        q_filter = (q or "").strip().lower()
        for r in rows:
            if job_master_id and (r["resolved_job_master_id"] is None or int(r["resolved_job_master_id"]) != int(job_master_id)):
                continue
            if dept_filter and dept_filter != "all" and (r["department"] or "").strip().lower() != dept_filter:
                continue
            if q_filter:
                hay = f"{r['candidate_name']} {r['email']} {r['job_title']} {r['status']} {r['current_decision']}".lower()
                if q_filter not in hay:
                    continue
            if (start_date or end_date) and not _in_date_window(r["decision_at"] or r["updated_at"], start_date, end_date):
                continue
            writer.writerow([r["candidate_id"], r["candidate_name"], r["email"], r["job_title"], r["status"], r["current_decision"], r["decision_reason"], r["decision_by_name"], r["decision_at"] or ""])
    elif rt == "pending_approvals":
        rows = db.list_approval_center(
            actor_user_id=actor_user_id or "system",
            is_hr_or_admin=bool(permissions & {"approve_candidates", "manage_candidates", "view_reports", "review_feedback"}),
            has_approve_permission="approve_candidates" in permissions,
        )
        writer.writerow(["Feedback ID", "Candidate Name", "Job Title", "Round", "Interviewer", "Decision", "Approval Status", "Submitted At"])
        for item in (rows.get("approvals") or rows.get("items") or []):
            if item.get("approval_status") in ("Pending Approval", "In Review"):
                writer.writerow([item.get("feedback_id") or item.get("id") or "", item["candidate_name"], item["job_title"], item["round_name"], item["interviewer_name"], item["decision"], item["approval_status"], item["submitted_at"] or ""])
    elif rt == "candidate_timeline":
        if not candidate_id:
            raise ValueError("candidate_id is required for candidate_timeline report.")
        tl = at_svc.get_candidate_timeline(
            int(candidate_id),
            start_date=start_date,
            end_date=end_date,
            sort_order="asc",
            page=1,
            page_size=200,
            is_interviewer_scoped=("manage_candidates" not in permissions),
        )
        writer.writerow(["Event ID", "Occurred At UTC", "Job Title", "Round", "Event Type", "Title", "Status", "Actor", "Source", "Description"])
        for ev in tl["events"]:
            writer.writerow([ev["id"], ev["occurred_at_utc"], ev["job_title_snapshot"], ev["round_name"], ev["event_type"], ev["event_title"], ev["status"], ev["actor_name"], ev["source"], ev["description"]])
    elif rt == "audit_logs":
        logs = at_svc.list_audit_logs(start_date=start_date, end_date=end_date, q=q, page=1, page_size=200)
        writer.writerow(["Audit UUID", "Timestamp UTC", "Category", "Action", "Entity Type", "Entity ID", "Actor", "Source", "Reason"])
        for lg in logs["logs"]:
            writer.writerow([lg["audit_uuid"], lg["created_at_utc"], lg["category"], lg["action"], lg["entity_type"], lg["entity_id"], lg["actor_name"], lg["source"], lg["reason"]])
    else:
        raise ValueError(f"Unsupported report_type '{report_type}'.")

    return filename, buf.getvalue()
