"""
notifications_engine.py - Part 10 Smart Notification, Reminder & Escalation Engine.

Handles:
  - Personal Notification Preferences (categories, channels, quiet hours, timezone, daily summary toggle)
  - Global Notification & Escalation Rules (Super Admin configurable)
  - My Daily Tasks summary (scoped strictly to caller permissions)
  - Persistent UTC Reminder & Escalation Scheduler Cycle (survives restarts via SQLite)
  - Idempotent delivery & immutable escalation audit records
"""

from __future__ import annotations

import asyncio
import json
import sqlite3
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import database as db


def _parse_utc(ts: Optional[str]) -> Optional[datetime]:
    if not ts:
        return None
    s = str(ts).strip()
    if not s:
        return None
    for fmt in ("%Y-%m-%dT%H:%M:%S", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d"):
        try:
            return datetime.strptime(s[:19], fmt).replace(tzinfo=timezone.utc)
        except ValueError:
            continue
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        return dt.astimezone(timezone.utc) if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def get_notification_preferences(user_id: str) -> Dict[str, Any]:
    conn = db.get_db_connection()
    prefs = db._get_user_prefs_tx(conn.cursor(), user_id)
    conn.close()
    return prefs


def update_notification_preferences(user_id: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    uid = db._require_user_id(user_id)
    conn = db.get_db_connection()
    cur = conn.cursor()
    existing = db._get_user_prefs_tx(cur, uid)

    rules = get_notification_rules()
    tz_name = str(payload.get("timezone") or existing["timezone"] or "UTC").strip()
    try:
        ZoneInfo(tz_name)
    except (ZoneInfoNotFoundError, ValueError) as exc:
        conn.close()
        raise ValueError(f"Invalid timezone '{tz_name}'. Use a valid IANA timezone such as UTC or Asia/Kolkata.") from exc

    qh_start = str(payload.get("quiet_hours_start") or existing["quiet_hours_start"] or "22:00").strip()
    qh_end = str(payload.get("quiet_hours_end") or existing["quiet_hours_end"] or "08:00").strip()
    for lbl, val in (("quiet_hours_start", qh_start), ("quiet_hours_end", qh_end)):
        if len(val) != 5 or val[2] != ":":
            conn.close()
            raise ValueError(f"{lbl} must be formatted as HH:MM.")

    raw_ints = payload.get("interview_reminder_minutes")
    if raw_ints is None:
        intervals = existing["interview_reminder_minutes"]
    else:
        allowed_set = set(rules["interview_intervals"])
        intervals = [int(x) for x in raw_ints if int(x) > 0]
        if allowed_set:
            intervals = [x for x in intervals if x in allowed_set] or list(rules["interview_intervals"])

    raw_toggles = payload.get("category_toggles") or {}
    toggle_val = lambda cat, col: int(
        bool(raw_toggles[cat]) if cat in raw_toggles else payload.get(col, existing[col])
    )
    in_app_rem = payload.get(
        "in_app_reminders_enabled",
        payload.get("reminder_enabled", existing["in_app_reminders_enabled"]),
    )
    fb_cap = int(rules.get("max_user_feedback_hours") or rules["feedback_escalation_hours"])
    ap_cap = int(rules.get("max_user_approval_hours") or rules["approval_escalation_hours"])
    raw_fb = payload.get("feedback_reminder_hours", payload.get("feedback_overdue_hours", existing["feedback_reminder_hours"]))
    raw_ap = payload.get("approval_reminder_hours", payload.get("approval_pending_hours", existing["approval_reminder_hours"]))
    fb_hrs = max(1, min(int(raw_fb), fb_cap))
    ap_hrs = max(1, min(int(raw_ap), ap_cap))

    merged = {
        "recruitment_enabled": toggle_val("Recruitment", "recruitment_enabled"),
        "interview_enabled": toggle_val("Interview", "interview_enabled"),
        "feedback_enabled": toggle_val("Feedback", "feedback_enabled"),
        "approval_enabled": toggle_val("Approval", "approval_enabled"),
        "final_hiring_enabled": toggle_val("Final Hiring", "final_hiring_enabled"),
        "assistant_enabled": toggle_val("Assistant", "assistant_enabled"),
        "in_app_enabled": int(bool(payload.get("in_app_enabled", existing["in_app_enabled"]))),
        "in_app_reminders_enabled": int(bool(in_app_rem)),
        "browser_push_enabled": int(bool(payload.get("browser_push_enabled", existing["browser_push_enabled"]))),
        "interview_reminder_minutes_json": json.dumps(intervals),
        "feedback_reminder_hours": fb_hrs,
        "approval_reminder_hours": ap_hrs,
        "quiet_hours_enabled": int(bool(payload.get("quiet_hours_enabled", existing["quiet_hours_enabled"]))),
        "quiet_hours_start": qh_start,
        "quiet_hours_end": qh_end,
        "timezone": tz_name,
        "daily_summary_enabled": int(bool(payload.get("daily_summary_enabled", existing["daily_summary_enabled"]))),
    }

    cur.execute(
        """
        INSERT INTO notification_preferences (
            user_id, recruitment_enabled, interview_enabled, feedback_enabled,
            approval_enabled, final_hiring_enabled, assistant_enabled,
            in_app_enabled, in_app_reminders_enabled, browser_push_enabled,
            interview_reminder_minutes_json, feedback_reminder_hours, approval_reminder_hours,
            quiet_hours_enabled, quiet_hours_start, quiet_hours_end, timezone, daily_summary_enabled,
            updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(user_id) DO UPDATE SET
            recruitment_enabled = excluded.recruitment_enabled,
            interview_enabled = excluded.interview_enabled,
            feedback_enabled = excluded.feedback_enabled,
            approval_enabled = excluded.approval_enabled,
            final_hiring_enabled = excluded.final_hiring_enabled,
            assistant_enabled = excluded.assistant_enabled,
            in_app_enabled = excluded.in_app_enabled,
            in_app_reminders_enabled = excluded.in_app_reminders_enabled,
            browser_push_enabled = excluded.browser_push_enabled,
            interview_reminder_minutes_json = excluded.interview_reminder_minutes_json,
            feedback_reminder_hours = excluded.feedback_reminder_hours,
            approval_reminder_hours = excluded.approval_reminder_hours,
            quiet_hours_enabled = excluded.quiet_hours_enabled,
            quiet_hours_start = excluded.quiet_hours_start,
            quiet_hours_end = excluded.quiet_hours_end,
            timezone = excluded.timezone,
            daily_summary_enabled = excluded.daily_summary_enabled,
            updated_at = CURRENT_TIMESTAMP
        """,
        (
            uid,
            merged["recruitment_enabled"],
            merged["interview_enabled"],
            merged["feedback_enabled"],
            merged["approval_enabled"],
            merged["final_hiring_enabled"],
            merged["assistant_enabled"],
            merged["in_app_enabled"],
            merged["in_app_reminders_enabled"],
            merged["browser_push_enabled"],
            merged["interview_reminder_minutes_json"],
            merged["feedback_reminder_hours"],
            merged["approval_reminder_hours"],
            merged["quiet_hours_enabled"],
            merged["quiet_hours_start"],
            merged["quiet_hours_end"],
            merged["timezone"],
            merged["daily_summary_enabled"],
        ),
    )
    conn.commit()
    conn.close()
    return get_notification_preferences(uid)


def get_notification_rules() -> Dict[str, Any]:
    conn = db.get_db_connection()
    row = conn.execute("SELECT * FROM notification_rules WHERE id = 1").fetchone()
    conn.close()
    if not row:
        return {
            "interview_intervals": [1440, 120, 30, 15],
            "interview_reminder_minutes": [1440, 120, 30, 15],
            "starting_soon_minutes": 15,
            "feedback_reminder_hours": 12,
            "feedback_due_hours": 12,
            "feedback_repeat_hours": 24,
            "feedback_escalation_hours": 36,
            "approval_reminder_hours": 24,
            "approval_repeat_hours": 36,
            "approval_escalation_hours": 48,
            "scheduling_escalation_hours": 48,
            "scheduling_overdue_hours": 48,
            "final_review_reminder_hours": 48,
            "max_user_feedback_hours": 36,
            "max_user_approval_hours": 48,
            "max_reminders": 3,
            "scheduler_interval_seconds": 60,
            "use_business_days": False,
            "escalation_enabled": True,
            "default_quiet_hours_start": "",
            "default_quiet_hours_end": "",
            "mandatory_categories": ["Approval", "Final Hiring"],
        }
    ivs = db._safe_json_loads(row["interview_intervals_json"], [1440, 120, 30, 15])
    keys = row.keys()
    fb_esc = int(row["feedback_escalation_hours"])
    ap_esc = int(row["approval_escalation_hours"])
    return {
        "interview_intervals": ivs,
        "interview_reminder_minutes": ivs,
        "starting_soon_minutes": 15,
        "feedback_reminder_hours": int(row["feedback_reminder_hours"]),
        "feedback_due_hours": int(row["feedback_reminder_hours"]),
        "feedback_repeat_hours": int(row["feedback_repeat_hours"]),
        "feedback_escalation_hours": fb_esc,
        "approval_reminder_hours": int(row["approval_reminder_hours"]),
        "approval_repeat_hours": int(row["approval_repeat_hours"]),
        "approval_escalation_hours": ap_esc,
        "scheduling_escalation_hours": int(row["scheduling_escalation_hours"]),
        "scheduling_overdue_hours": int(row["scheduling_escalation_hours"]),
        "final_review_reminder_hours": int(row["final_review_reminder_hours"]) if "final_review_reminder_hours" in keys else 48,
        "max_user_feedback_hours": fb_esc,
        "max_user_approval_hours": ap_esc,
        "max_reminders": int(row["max_reminders"]),
        "scheduler_interval_seconds": int(row["scheduler_interval_seconds"]),
        "use_business_days": bool(row["use_business_days"]),
        "escalation_enabled": bool(row["escalation_enabled"]) if "escalation_enabled" in keys else True,
        "default_quiet_hours_start": row["default_quiet_hours_start"] or "",
        "default_quiet_hours_end": row["default_quiet_hours_end"] or "",
        "mandatory_categories": db._safe_json_loads(row["mandatory_categories_json"], ["Approval", "Final Hiring"]),
        "updated_by_name": row["updated_by_name"] or "",
        "updated_at": row["updated_at"],
    }


def update_notification_rules(payload: Dict[str, Any], *, actor_user_id: str, actor_name: str) -> Dict[str, Any]:
    existing = get_notification_rules()
    raw_ivs = payload.get("interview_intervals", payload.get("interview_reminder_minutes", existing["interview_intervals"]))
    intervals = [int(x) for x in raw_ivs if int(x) > 0]
    if not intervals:
        raise ValueError("At least one positive interview reminder interval (in minutes) is required.")
    fb_rem = max(1, int(payload.get("feedback_reminder_hours", payload.get("feedback_due_hours", existing["feedback_reminder_hours"]))))
    fb_rep = max(fb_rem, int(payload.get("feedback_repeat_hours", existing["feedback_repeat_hours"])))
    fb_esc = max(fb_rep, int(payload.get("feedback_escalation_hours", payload.get("max_user_feedback_hours", existing["feedback_escalation_hours"]))))
    if "max_user_feedback_hours" in payload:
        fb_esc = max(fb_rep, int(payload["max_user_feedback_hours"]))
    ap_rem = max(1, int(payload.get("approval_reminder_hours", existing["approval_reminder_hours"])))
    ap_rep = max(ap_rem, int(payload.get("approval_repeat_hours", existing["approval_repeat_hours"])))
    ap_esc = max(ap_rep, int(payload.get("approval_escalation_hours", payload.get("max_user_approval_hours", existing["approval_escalation_hours"]))))
    if "max_user_approval_hours" in payload:
        ap_esc = max(ap_rep, int(payload["max_user_approval_hours"]))
    sch_esc = max(1, int(payload.get("scheduling_escalation_hours", payload.get("scheduling_overdue_hours", existing["scheduling_escalation_hours"]))))
    fr_rem = max(1, int(payload.get("final_review_reminder_hours", existing.get("final_review_reminder_hours", 48))))
    max_rem = max(1, min(20, int(payload.get("max_reminders", existing["max_reminders"]))))
    sched_sec = max(10, int(payload.get("scheduler_interval_seconds", existing["scheduler_interval_seconds"])))
    mandatory = [c for c in (payload.get("mandatory_categories") or existing["mandatory_categories"]) if c in db.NOTIFICATION_CATEGORIES]
    esc_enabled = 1 if payload.get("escalation_enabled", existing.get("escalation_enabled", True)) else 0

    conn = db.get_db_connection()
    cur = conn.cursor()
    cur.execute(
        """
        UPDATE notification_rules
           SET interview_intervals_json = ?,
               feedback_reminder_hours = ?,
               feedback_repeat_hours = ?,
               feedback_escalation_hours = ?,
               approval_reminder_hours = ?,
               approval_repeat_hours = ?,
               approval_escalation_hours = ?,
               scheduling_escalation_hours = ?,
               final_review_reminder_hours = ?,
               max_reminders = ?,
               scheduler_interval_seconds = ?,
               use_business_days = ?,
               default_quiet_hours_start = ?,
               default_quiet_hours_end = ?,
               mandatory_categories_json = ?,
               escalation_enabled = ?,
               updated_by = ?,
               updated_by_name = ?,
               updated_at = CURRENT_TIMESTAMP
         WHERE id = 1
        """,
        (
            json.dumps(sorted(set(intervals), reverse=True)),
            fb_rem,
            fb_rep,
            fb_esc,
            ap_rem,
            ap_rep,
            ap_esc,
            sch_esc,
            fr_rem,
            max_rem,
            sched_sec,
            1 if payload.get("use_business_days", existing["use_business_days"]) else 0,
            str(payload.get("default_quiet_hours_start", existing["default_quiet_hours_start"]) or "").strip(),
            str(payload.get("default_quiet_hours_end", existing["default_quiet_hours_end"]) or "").strip(),
            json.dumps(mandatory),
            esc_enabled,
            actor_user_id,
            actor_name or actor_user_id,
        ),
    )
    db._safe_log_audit_tx(
        cur,
        category="Settings",
        action="notification_settings_changed",
        entity_type="notification_rules",
        entity_id=1,
        actor_user_id=actor_user_id,
        actor_name=actor_name or actor_user_id,
        reason="Updated notification and escalation settings",
        new_value={
            "interview_intervals": sorted(set(intervals), reverse=True),
            "feedback_reminder_hours": fb_rem,
            "approval_reminder_hours": ap_rem,
        },
    )
    conn.commit()
    conn.close()
    return get_notification_rules()


def _create_escalation_if_new_tx(
    cur: sqlite3.Cursor,
    *,
    escalation_key: str,
    escalation_type: str,
    related_entity_type: str,
    related_entity_id: int,
    candidate_id: Optional[int],
    target_user_id: str,
    escalated_to_role: str,
    level: int,
    reason: str,
    details: str,
    notif_title: str,
    notif_message: str,
    action_screen: str,
    action_label: str,
    now_utc: datetime,
) -> bool:
    exists = cur.execute("SELECT 1 FROM notification_escalations WHERE escalation_key = ?", (escalation_key,)).fetchone()
    if exists:
        return False
    cur.execute(
        """
        INSERT INTO notification_escalations (
            escalation_key, escalation_type, related_entity_type, related_entity_id,
            candidate_id, target_user_id, escalated_to_role, level, reason, details
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            escalation_key,
            escalation_type,
            related_entity_type,
            related_entity_id,
            candidate_id,
            target_user_id,
            escalated_to_role,
            level,
            reason,
            details,
        ),
    )
    rec_uids = [target_user_id] if target_user_id != "hr_group" else []
    db._create_notifications_tx(
        cur,
        event_type="hr_action_required",
        title=notif_title,
        message=notif_message,
        candidate_id=candidate_id,
        interview_round_id=related_entity_id if related_entity_type == "interview_round" else None,
        interviewer_user_ids=rec_uids,
        actor_user_id="system",
        include_hr=(escalated_to_role in ("admin", "super_admin", "hr")),
        include_actor=False,
        category="Approval" if escalation_type == "approval_overdue" else ("Feedback" if escalation_type == "feedback_overdue" else "Interview"),
        priority="Critical" if level >= 2 else "High",
        action_screen=action_screen,
        action_label=action_label,
        action_required=True,
        related_entity_type=related_entity_type,
        related_entity_id=related_entity_id,
        idempotency_key=f"esc_notif:{escalation_key}",
        now_utc=now_utc,
    )
    return True


def run_reminder_and_escalation_cycle(
    *,
    now_utc: Optional[datetime] = None,
    actor_user_id: str = "scheduler",
) -> Dict[str, Any]:
    """
    Persistent deterministic reminder & escalation engine:
      1. Dispatch due scheduled_reminders (cancelled rounds automatically cancelled)
      2. Generate overdue Feedback reminders & HR/management escalations
      3. Generate overdue Approval reminders (active sequential / pending parallel only) & escalations
      4. Generate Interview Scheduling escalations
      5. Generate Final Hiring pending reminders
      6. Sync Part 9 High-priority assistant recommendations into Assistant notifications
    """
    ref_utc = now_utc or datetime.now(timezone.utc)
    if ref_utc.tzinfo is None:
        ref_utc = ref_utc.replace(tzinfo=timezone.utc)
    now_iso = ref_utc.strftime("%Y-%m-%dT%H:%M:%SZ")
    today_ymd = ref_utc.strftime("%Y-%m-%d")

    rules = get_notification_rules()
    conn = db.get_db_connection()
    cur = conn.cursor()

    sent_reminders = 0
    failed_reminders = 0
    escalations_created = 0
    assistant_alerts = 0

    try:
        # 1. Process due Pending scheduled_reminders
        due_rows = cur.execute(
            "SELECT * FROM scheduled_reminders WHERE status = 'Pending' AND scheduled_for_utc <= ? ORDER BY id ASC",
            (now_iso,),
        ).fetchall()
        for sr in due_rows:
            sid = int(sr["id"])
            try:
                if sr["interview_round_id"]:
                    rd = cur.execute(
                        "SELECT status FROM candidate_interview_rounds WHERE id = ?",
                        (sr["interview_round_id"],),
                    ).fetchone()
                    if rd and rd["status"] in ("Cancelled", "Completed"):
                        cur.execute(
                            "UPDATE scheduled_reminders SET status = 'Cancelled', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                            (sid,),
                        )
                        continue
                    # Also ensure user is still assigned if it's an interview reminder and user is interviewer
                    if str(sr["reminder_type"]).startswith("interview_"):
                        is_hr = cur.execute(
                            "SELECT 1 FROM app_users WHERE supabase_user_id = ? AND role IN ('super_admin', 'admin')",
                            (sr["user_id"],),
                        ).fetchone()
                        is_iv = cur.execute(
                            "SELECT 1 FROM interview_round_interviewers WHERE interview_round_id = ? AND interviewer_user_id = ?",
                            (sr["interview_round_id"], sr["user_id"]),
                        ).fetchone()
                        if not is_hr and not is_iv:
                            cur.execute(
                                "UPDATE scheduled_reminders SET status = 'Cancelled', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                                (sid,),
                            )
                            continue

                db._create_notifications_tx(
                    cur,
                    event_type="interview_approaching" if str(sr["reminder_type"]).startswith("interview_") else str(sr["reminder_type"]),
                    title=sr["title"],
                    message=sr["message"],
                    candidate_id=sr["candidate_id"],
                    interview_round_id=sr["interview_round_id"],
                    interviewer_user_ids=[sr["user_id"]],
                    actor_user_id=actor_user_id,
                    include_hr=False,
                    include_actor=False,
                    category=sr["category"],
                    priority=sr["priority"],
                    action_screen=sr["action_screen"],
                    action_label=sr["action_label"],
                    is_reminder=True,
                    action_required=True,
                    related_entity_type=sr["related_entity_type"],
                    related_entity_id=sr["related_entity_id"],
                    idempotency_key=f"sr:{sr['idempotency_key']}",
                    now_utc=ref_utc,
                )
                cur.execute(
                    "UPDATE scheduled_reminders SET status = 'Sent', executed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                    (sid,),
                )
                if str(sr["reminder_type"]).startswith("interview_"):
                    db._safe_trigger_workflow_email_tx(
                        cur,
                        event_key="interview_reminder",
                        candidate_id=sr["candidate_id"],
                        interview_round_id=sr["interview_round_id"],
                        actor_user_id=actor_user_id,
                        actor_name="Scheduler",
                        trigger_source="reminder_engine",
                        idempotency_key=f"email:sr:{sid}",
                    )
                sent_reminders += 1
            except Exception as exc:
                next_retry = int(sr["retry_count"] or 0) + 1
                row_cap = int(sr["max_retries"]) if sr["max_retries"] is not None else int(rules["max_reminders"])
                max_cap = min(int(rules["max_reminders"]), row_cap)
                next_status = "Failed" if next_retry >= max_cap else "Pending"
                cur.execute(
                    "UPDATE scheduled_reminders SET retry_count = ?, status = ?, error_details = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                    (next_retry, next_status, str(exc)[:500], sid),
                )
                failed_reminders += 1

        # 2. Feedback Reminders & Escalations
        completed_rounds = cur.execute(
            """
            SELECT cir.*, c.name AS candidate_name, COALESCE(jm.job_title, cip.job_title_snapshot, '') AS job_title
              FROM candidate_interview_rounds cir
              JOIN candidates c ON c.id = cir.candidate_id
              LEFT JOIN candidate_interview_processes cip ON cip.id = cir.process_id
              LEFT JOIN job_masters jm ON jm.id = cir.job_master_id
             WHERE c.user_id IS NOT NULL AND cir.status = 'Completed'
            """
        ).fetchall()
        for rr in completed_rounds:
            rid = int(rr["id"])
            ref_dt = _parse_utc(rr["completed_at"]) or _parse_utc(rr["end_utc"]) or _parse_utc(rr["interview_date"]) or _parse_utc(rr["updated_at"])
            if not ref_dt:
                continue
            elapsed_hrs = (ref_utc - ref_dt).total_seconds() / 3600.0
            if elapsed_hrs < 0:
                continue

            ivs = cur.execute(
                "SELECT interviewer_user_id, interviewer_name FROM interview_round_interviewers WHERE interview_round_id = ?",
                (rid,),
            ).fetchall()
            subs = {
                r["interviewer_user_id"]
                for r in cur.execute(
                    "SELECT interviewer_user_id FROM interview_feedback WHERE interview_round_id = ? AND status IN ('Submitted', 'Resubmitted')",
                    (rid,),
                ).fetchall()
            }
            pending_ivs = [iv for iv in ivs if iv["interviewer_user_id"] not in subs]
            if not pending_ivs:
                continue

            for iv in pending_ivs:
                iv_uid = iv["interviewer_user_id"]
                if elapsed_hrs >= rules["feedback_reminder_hours"]:
                    db._create_notifications_tx(
                        cur,
                        event_type="feedback_pending",
                        title=f"Feedback Reminder: {rr['candidate_name']}",
                        message=f"Your interview feedback for {rr['round_name']} ({rr['job_title']}) is pending ({int(elapsed_hrs)}h since completion).",
                        candidate_id=int(rr["candidate_id"]),
                        interview_round_id=rid,
                        interviewer_user_ids=[iv_uid],
                        actor_user_id=actor_user_id,
                        include_hr=False,
                        include_actor=False,
                        is_reminder=True,
                        idempotency_key=f"fb_rem1:{rid}:{iv_uid}",
                        now_utc=ref_utc,
                    )
                    db._safe_trigger_workflow_email_tx(
                        cur,
                        event_key="feedback_reminder",
                        candidate_id=int(rr["candidate_id"]),
                        interview_round_id=rid,
                        target_user_id=iv_uid,
                        actor_user_id=actor_user_id,
                        actor_name="Scheduler",
                        trigger_source="reminder_engine",
                        idempotency_key=f"email:fb_rem:{rid}:{iv_uid}",
                        extra_vars={"notes": f"Feedback pending ({int(elapsed_hrs)}h since round completion)."},
                    )
                if elapsed_hrs >= rules["feedback_repeat_hours"]:
                    db._create_notifications_tx(
                        cur,
                        event_type="feedback_overdue",
                        title=f"Feedback Overdue: {rr['candidate_name']}",
                        message=f"Overdue feedback for {rr['round_name']} ({rr['job_title']}) requires immediate submission.",
                        candidate_id=int(rr["candidate_id"]),
                        interview_round_id=rid,
                        interviewer_user_ids=[iv_uid],
                        actor_user_id=actor_user_id,
                        include_hr=False,
                        include_actor=False,
                        is_reminder=True,
                        idempotency_key=f"fb_rem2:{rid}:{iv_uid}",
                        now_utc=ref_utc,
                    )

            if elapsed_hrs >= rules["feedback_escalation_hours"]:
                who = ", ".join(iv["interviewer_name"] for iv in pending_ivs)
                if _create_escalation_if_new_tx(
                    cur,
                    escalation_key=f"esc:fb:{rid}:hr",
                    escalation_type="feedback_overdue",
                    related_entity_type="interview_round",
                    related_entity_id=rid,
                    candidate_id=int(rr["candidate_id"]),
                    target_user_id="hr_group",
                    escalated_to_role="admin",
                    level=1,
                    reason=f"Interview feedback overdue by {int(elapsed_hrs)}h (threshold {rules['feedback_escalation_hours']}h).",
                    details=f"Pending interviewers: {who}",
                    notif_title=f"Escalation: Overdue Feedback ({rr['candidate_name']})",
                    notif_message=f"Feedback for {rr['round_name']} is overdue by {int(elapsed_hrs)}h from: {who}.",
                    action_screen="feedback-review",
                    action_label="Review Feedback Status",
                    now_utc=ref_utc,
                ):
                    escalations_created += 1

        # 3. Approval Reminders & Escalations (Part 7 sequential/parallel aware)
        pending_fbs = cur.execute(
            """
            SELECT f.*, cir.round_name, cir.workflow_round_id, c.name AS candidate_name,
                   COALESCE(jm.job_title, c.job_title_snapshot, '') AS job_title
              FROM interview_feedback f
              JOIN candidate_interview_rounds cir ON cir.id = f.interview_round_id
              JOIN candidates c ON c.id = f.candidate_id
              LEFT JOIN job_masters jm ON jm.id = f.job_master_id
             WHERE c.user_id IS NOT NULL
               AND f.status IN ('Submitted', 'Resubmitted')
               AND f.approval_status IN ('Pending Approval', 'In Review')
            """
        ).fetchall()
        for fb in pending_fbs:
            fid = int(fb["id"])
            ref_dt = _parse_utc(fb["resubmitted_at"]) or _parse_utc(fb["submitted_at"]) or _parse_utc(fb["updated_at"])
            if not ref_dt:
                continue
            elapsed_hrs = (ref_utc - ref_dt).total_seconds() / 3600.0
            if elapsed_hrs < 0:
                continue

            # Sequential -> only assignment_status == 'Pending' (never Waiting/Approved)
            # Parallel   -> only assignment_status == 'Pending' (never Approved)
            pending_assigns = cur.execute(
                "SELECT approver_user_id, approver_name FROM approval_assignments WHERE feedback_id = ? AND assignment_status = 'Pending' ORDER BY sequence_order ASC",
                (fid,),
            ).fetchall()
            pending_uids = [pa["approver_user_id"] for pa in pending_assigns]

            for ap_uid in pending_uids:
                if elapsed_hrs >= rules["approval_reminder_hours"]:
                    db._create_notifications_tx(
                        cur,
                        event_type="approval_reminder",
                        title=f"Approval Reminder: {fb['candidate_name']}",
                        message=f"Evaluation approval for {fb['round_name']} ({fb['job_title']}) has been pending {int(elapsed_hrs)}h.",
                        candidate_id=int(fb["candidate_id"]),
                        interview_round_id=int(fb["interview_round_id"]),
                        interviewer_user_ids=[ap_uid],
                        actor_user_id=actor_user_id,
                        include_hr=False,
                        include_actor=False,
                        is_reminder=True,
                        related_entity_type="approval",
                        related_entity_id=fid,
                        idempotency_key=f"ap_rem1:{fid}:{fb['approval_revision_cycle']}:{ap_uid}",
                        now_utc=ref_utc,
                    )
                if elapsed_hrs >= rules["approval_repeat_hours"]:
                    db._create_notifications_tx(
                        cur,
                        event_type="approval_reminder",
                        title=f"Approval Overdue ({int(elapsed_hrs)}h): {fb['candidate_name']}",
                        message=f"Action required on pending evaluation approval for {fb['round_name']}.",
                        candidate_id=int(fb["candidate_id"]),
                        interview_round_id=int(fb["interview_round_id"]),
                        interviewer_user_ids=[ap_uid],
                        actor_user_id=actor_user_id,
                        include_hr=False,
                        include_actor=False,
                        priority="High",
                        is_reminder=True,
                        related_entity_type="approval",
                        related_entity_id=fid,
                        idempotency_key=f"ap_rem2:{fid}:{fb['approval_revision_cycle']}:{ap_uid}",
                        now_utc=ref_utc,
                    )

            if elapsed_hrs >= rules["approval_escalation_hours"]:
                who = ", ".join(pa["approver_name"] for pa in pending_assigns) or "configured approvers"
                if _create_escalation_if_new_tx(
                    cur,
                    escalation_key=f"esc:app:{fid}:{fb['approval_revision_cycle']}",
                    escalation_type="approval_overdue",
                    related_entity_type="approval",
                    related_entity_id=fid,
                    candidate_id=int(fb["candidate_id"]),
                    target_user_id="hr_group",
                    escalated_to_role="super_admin",
                    level=2,
                    reason=f"Approval overdue by {int(elapsed_hrs)}h (threshold {rules['approval_escalation_hours']}h).",
                    details=f"Pending approvers: {who}",
                    notif_title=f"Escalation: Approval Overdue ({fb['candidate_name']})",
                    notif_message=f"Evaluation approval for {fb['round_name']} is overdue by {int(elapsed_hrs)}h (waiting on: {who}).",
                    action_screen="approvals",
                    action_label="Review Approval Queue",
                    now_utc=ref_utc,
                ):
                    escalations_created += 1

        # 4. Interview Scheduling Escalation
        unsched = cur.execute(
            """
            SELECT cir.*, c.name AS candidate_name
              FROM candidate_interview_rounds cir
              JOIN candidates c ON c.id = cir.candidate_id
             WHERE c.user_id IS NOT NULL AND cir.status IN ('Not Assigned', 'Assigned')
            """
        ).fetchall()
        for ur in unsched:
            ref_dt = _parse_utc(ur["updated_at"]) or _parse_utc(ur["created_at"])
            if not ref_dt:
                continue
            elapsed_hrs = (ref_utc - ref_dt).total_seconds() / 3600.0
            if elapsed_hrs >= rules["scheduling_escalation_hours"]:
                rid = int(ur["id"])
                if _create_escalation_if_new_tx(
                    cur,
                    escalation_key=f"esc:sched:{rid}:{ur['status']}",
                    escalation_type="scheduling_overdue",
                    related_entity_type="interview_round",
                    related_entity_id=rid,
                    candidate_id=int(ur["candidate_id"]),
                    target_user_id="hr_group",
                    escalated_to_role="admin",
                    level=1,
                    reason=f"Round '{ur['round_name']}' remained {ur['status']} for {int(elapsed_hrs)}h.",
                    details=f"Threshold: {rules['scheduling_escalation_hours']}h",
                    notif_title=f"Scheduling Escalation: {ur['candidate_name']}",
                    notif_message=f"{ur['round_name']} has been '{ur['status']}' for {int(elapsed_hrs)}h.",
                    action_screen="assignments",
                    action_label="Assign & Schedule",
                    now_utc=ref_utc,
                ):
                    escalations_created += 1

        # 5. Final Hiring Pending Reminders
        final_pend = cur.execute(
            """
            SELECT fr.*, c.name AS candidate_name
              FROM final_reviews fr
              JOIN candidates c ON c.id = fr.candidate_id
             WHERE c.user_id IS NOT NULL AND fr.status IN ('Decision Pending', 'On Hold')
            """
        ).fetchall()
        for fr in final_pend:
            ref_dt = _parse_utc(fr["updated_at"])
            if not ref_dt:
                continue
            elapsed_hrs = (ref_utc - ref_dt).total_seconds() / 3600.0
            if elapsed_hrs >= rules["approval_reminder_hours"]:
                targets = []
                if fr["status"] == "Decision Pending":
                    targets = [
                        r["approver_user_id"]
                        for r in cur.execute(
                            "SELECT approver_user_id FROM final_hiring_approvals WHERE final_review_id = ? AND approval_cycle = ? AND status = 'Pending'",
                            (fr["id"], int(fr["approval_cycle"] or 0)),
                        ).fetchall()
                    ]
                elif fr["assigned_reviewer_id"]:
                    targets = [fr["assigned_reviewer_id"]]

                db._create_notifications_tx(
                    cur,
                    event_type="final_approval_pending" if fr["status"] == "Decision Pending" else "final_review_on_hold",
                    title=f"Final Hiring Reminder: {fr['candidate_name']}",
                    message=f"Final review for {fr['candidate_name']} ({fr['job_title_snapshot']}) is '{fr['status']}'.",
                    candidate_id=int(fr["candidate_id"]),
                    interview_round_id=None,
                    interviewer_user_ids=targets,
                    actor_user_id=actor_user_id,
                    include_hr=not bool(targets),
                    include_actor=False,
                    is_reminder=True,
                    related_entity_type="final_review",
                    related_entity_id=int(fr["id"]),
                    idempotency_key=f"fr_rem:{fr['id']}:{fr['status']}:{today_ymd}",
                    now_utc=ref_utc,
                )

        # 6. Part 9 Assistant High-Priority Recommendation Notifications
        high_recs = cur.execute(
            """
            SELECT ar.*, c.name AS candidate_name
              FROM assistant_recommendations ar
              LEFT JOIN candidates c ON c.id = ar.candidate_id
             WHERE ar.status = 'Active' AND ar.priority = 'High'
            """
        ).fetchall()
        for rec in high_recs:
            db._create_notifications_tx(
                cur,
                event_type="assistant_high_priority",
                title=f"Assistant Alert: {rec['task_title']}",
                message=f"{rec['recommended_action']} ({rec['reason']})",
                candidate_id=rec["candidate_id"],
                interview_round_id=rec["interview_round_id"],
                interviewer_user_ids=[],
                actor_user_id=actor_user_id,
                include_hr=True,
                include_actor=False,
                priority="High",
                action_screen=rec["target_screen"] or "assistant",
                action_label="Review Recommendation",
                related_entity_type="assistant_recommendation",
                related_entity_id=int(rec["id"]),
                idempotency_key=f"asst_rec:{rec['dedup_key']}",
                now_utc=ref_utc,
            )
            assistant_alerts += 1

        conn.commit()
        return {
            "executed_at": now_iso,
            "sent_reminders": sent_reminders,
            "failed_reminders": failed_reminders,
            "escalations_created": escalations_created,
            "assistant_alerts_checked": assistant_alerts,
        }
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def get_daily_task_summary(
    *,
    actor_user_id: str,
    is_hr_or_admin: bool,
    has_approve: bool,
    has_finalize: bool,
) -> Dict[str, Any]:
    """Build real-time personalized My Daily Tasks summary + daily once-per-day banner flag."""
    conn = db.get_db_connection()
    prefs = db._get_user_prefs_tx(conn.cursor(), actor_user_id)
    try:
        tz = ZoneInfo(prefs.get("timezone") or "UTC")
    except (ZoneInfoNotFoundError, ValueError):
        tz = ZoneInfo("UTC")
    today_local = datetime.now(timezone.utc).astimezone(tz).strftime("%Y-%m-%d")

    my_rounds = conn.execute(
        """
        SELECT cir.*, c.name AS candidate_name,
               COALESCE(jm.job_title, cip.job_title_snapshot, '') AS job_title
          FROM candidate_interview_rounds cir
          JOIN candidates c ON c.id = cir.candidate_id
          LEFT JOIN candidate_interview_processes cip ON cip.id = cir.process_id
          LEFT JOIN job_masters jm ON jm.id = cir.job_master_id
         WHERE c.user_id IS NOT NULL AND cir.status != 'Cancelled'
           AND EXISTS (
               SELECT 1 FROM interview_round_interviewers iri
                WHERE iri.interview_round_id = cir.id AND iri.interviewer_user_id = ?
           )
         ORDER BY cir.interview_date ASC, cir.start_time ASC
        """,
        (actor_user_id,),
    ).fetchall()

    todays_interviews = [dict(r) for r in my_rounds if r["status"] in ("Scheduled", "Rescheduled", "In Progress") and r["interview_date"] == today_local]
    upcoming_interviews = [dict(r) for r in my_rounds if r["status"] in ("Scheduled", "Rescheduled") and r["interview_date"] and r["interview_date"] > today_local][:10]

    pending_feedback = [
        dict(r)
        for r in conn.execute(
            """
            SELECT cir.id, cir.candidate_id, c.name AS candidate_name, cir.round_name, cir.interview_date
              FROM candidate_interview_rounds cir
              JOIN interview_round_interviewers iri ON iri.interview_round_id = cir.id AND iri.interviewer_user_id = ?
              JOIN candidates c ON c.id = cir.candidate_id
             WHERE c.user_id IS NOT NULL AND cir.status = 'Completed'
               AND NOT EXISTS (
                   SELECT 1 FROM interview_feedback f WHERE f.interview_round_id = cir.id AND f.interviewer_user_id = ? AND f.status IN ('Submitted', 'Resubmitted')
               )
            """,
            (actor_user_id, actor_user_id),
        ).fetchall()
    ]

    pending_approvals: List[Dict[str, Any]] = []
    if is_hr_or_admin or has_approve:
        pending_approvals = [
            dict(r)
            for r in conn.execute(
                """
                SELECT f.id AS feedback_id, f.candidate_id, c.name AS candidate_name, cir.round_name, f.approval_status
                  FROM approval_assignments aa
                  JOIN interview_feedback f ON f.id = aa.feedback_id
                  JOIN candidate_interview_rounds cir ON cir.id = f.interview_round_id
                  JOIN candidates c ON c.id = f.candidate_id
                 WHERE aa.approver_user_id = ? AND aa.assignment_status = 'Pending'
                   AND f.approval_status IN ('Pending Approval', 'In Review')
                """,
                (actor_user_id,),
            ).fetchall()
        ]

    final_reviews_attention: List[Dict[str, Any]] = []
    if is_hr_or_admin or has_finalize or has_approve:
        final_reviews_attention = [
            dict(r)
            for r in conn.execute(
                """
                SELECT fr.id, fr.candidate_id, c.name AS candidate_name, fr.job_title_snapshot AS job_title, fr.status
                  FROM final_reviews fr
                  JOIN candidates c ON c.id = fr.candidate_id
                 WHERE c.user_id IS NOT NULL AND fr.status IN ('Ready for Final Review', 'Under Final Review', 'Decision Pending')
                """
            ).fetchall()
        ]

    assistant_recs: List[Dict[str, Any]] = []
    if is_hr_or_admin or has_finalize or has_approve:
        assistant_recs = [
            dict(r)
            for r in conn.execute(
                "SELECT id, priority, stage, task_title, target_screen, candidate_id FROM assistant_recommendations WHERE status = 'Active' ORDER BY CASE priority WHEN 'High' THEN 1 WHEN 'Medium' THEN 2 ELSE 3 END LIMIT 8"
            ).fetchall()
        ]

    overdue_actions = [
        dict(r)
        for r in conn.execute(
            """
            SELECT id, title, category, priority, action_screen, candidate_id, created_at
              FROM notifications
             WHERE user_id = ? AND is_read = 0 AND COALESCE(is_archived, 0) = 0
               AND priority IN ('Critical', 'High') AND action_required = 1
             ORDER BY id DESC LIMIT 10
            """,
            (actor_user_id,),
        ).fetchall()
    ]
    conn.close()

    should_show = bool(prefs.get("daily_summary_enabled", True)) and (prefs.get("last_daily_summary_date") != today_local)
    return {
        "date": today_local,
        "timezone": prefs.get("timezone") or "UTC",
        "should_show_daily_banner": should_show,
        "todays_interviews": todays_interviews,
        "upcoming_interviews": upcoming_interviews,
        "pending_feedback": pending_feedback,
        "pending_approvals": pending_approvals,
        "overdue_actions": overdue_actions,
        "final_reviews_requiring_attention": final_reviews_attention,
        "assistant_recommendations": assistant_recs,
    }


def dismiss_daily_summary(user_id: str) -> Dict[str, Any]:
    uid = db._require_user_id(user_id)
    conn = db.get_db_connection()
    prefs = db._get_user_prefs_tx(conn.cursor(), uid)
    try:
        tz = ZoneInfo(prefs.get("timezone") or "UTC")
    except (ZoneInfoNotFoundError, ValueError):
        tz = ZoneInfo("UTC")
    today_local = datetime.now(timezone.utc).astimezone(tz).strftime("%Y-%m-%d")
    conn.execute(
        """
        INSERT INTO notification_preferences (user_id, last_daily_summary_date, updated_at)
        VALUES (?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(user_id) DO UPDATE SET
            last_daily_summary_date = excluded.last_daily_summary_date,
            updated_at = CURRENT_TIMESTAMP
        """,
        (uid, today_local),
    )
    conn.commit()
    conn.close()
    return {"dismissed_date": today_local, "should_show_daily_banner": False}


def list_scheduled_reminders(*, user_id: Optional[str] = None) -> List[Dict[str, Any]]:
    conn = db.get_db_connection()
    if user_id:
        rows = conn.execute(
            "SELECT * FROM scheduled_reminders WHERE user_id = ? ORDER BY scheduled_for_utc DESC, id DESC LIMIT 100",
            (user_id,),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT * FROM scheduled_reminders ORDER BY scheduled_for_utc DESC, id DESC LIMIT 150"
        ).fetchall()
    conn.close()
    return [dict(r) for r in rows]


def list_escalation_history() -> List[Dict[str, Any]]:
    conn = db.get_db_connection()
    rows = conn.execute(
        """
        SELECT ne.*, c.name AS candidate_name
          FROM notification_escalations ne
          LEFT JOIN candidates c ON c.id = ne.candidate_id
         ORDER BY ne.id DESC LIMIT 100
        """
    ).fetchall()
    conn.close()
    return [dict(r) for r in rows]


def list_delivery_logs(*, user_id: Optional[str] = None) -> List[Dict[str, Any]]:
    conn = db.get_db_connection()
    if user_id:
        rows = conn.execute(
            "SELECT * FROM notification_delivery_logs WHERE user_id = ? ORDER BY id DESC LIMIT 100",
            (user_id,),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT * FROM notification_delivery_logs ORDER BY id DESC LIMIT 150"
        ).fetchall()
    conn.close()
    return [dict(r) for r in rows]


async def background_scheduler_loop(stop_event: asyncio.Event) -> None:
    """Lightweight asyncio background scheduler surviving restarts via SQLite scheduled_reminders."""
    while not stop_event.is_set():
        try:
            await asyncio.to_thread(run_reminder_and_escalation_cycle, actor_user_id="scheduler")
        except Exception:
            pass
        try:
            rules = await asyncio.to_thread(get_notification_rules)
            sleep_sec = max(15, int(rules.get("scheduler_interval_seconds") or 60))
        except Exception:
            sleep_sec = 60
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=sleep_sec)
        except asyncio.TimeoutError:
            continue
