"""
email_service.py - Part 11 Email Communication Service (Development Mode – Mock Provider).

Architecture:
  - Provider Abstraction (BaseEmailProvider -> MockEmailProvider / ProductionProviderStub)
  - In Development Mode (default), external sending is NEVER performed; messages are
    stored in SQLite `email_outbox` with status 'Draft', 'Queued', 'Simulated',
    'Cancelled', or 'Failed' (never fake 'Sent' or 'Delivered').
  - Production Mode cannot be enabled until an administrator configures and verifies
    an external provider (SMTP, Resend, or SendGrid).
"""

from __future__ import annotations

import html
import json
import re
import sqlite3
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

import database as db


ALLOWED_OUTBOX_STATUSES = ("Draft", "Queued", "Simulated", "Cancelled", "Failed")
ALLOWED_TEMPLATE_CATEGORIES = ("Candidate", "Interview", "Feedback", "Decision", "Internal")

SAMPLE_PREVIEW_VARIABLES: Dict[str, str] = {
    "candidate_name": "Jordan Taylor",
    "candidate_email": "jordan.taylor@example.com",
    "job_title": "Senior Full Stack Engineer",
    "round_name": "Technical Architecture Panel",
    "interview_date": "2026-12-15",
    "interview_time": "14:00 - 14:45",
    "timezone": "America/New_York",
    "interview_mode": "Online",
    "meeting_location": "https://meet.example.com/proofhire-round-1",
    "interviewer_name": "Alex Morgan",
    "recruiter_name": "Priya Nair (HR)",
    "company_name": "ProofHire",
    "notes": "Strong system design and backend engineering background.",
    "decision_reason": "Demonstrated exceptional technical ownership across panel rounds.",
}

_VAR_PATTERN = re.compile(r"\{\{\s*([a-zA-Z0-9_]+)\s*\}\}")


class BaseEmailProvider:
    mode: str = "development"
    provider_name: str = "BaseEmailProvider"

    def is_configured(self) -> bool:
        return False

    def dispatch(self, *, recipient_email: str, subject: str, body_text: str, body_html: str) -> Dict[str, Any]:
        raise NotImplementedError


class MockEmailProvider(BaseEmailProvider):
    """Development Mode email provider: simulates dispatch cleanly without external network I/O."""

    mode = "development"
    provider_name = "MockEmailProvider"

    def is_configured(self) -> bool:
        return True

    def dispatch(self, *, recipient_email: str, subject: str, body_text: str, body_html: str) -> Dict[str, Any]:
        return {
            "status": "Simulated",
            "provider_mode": self.mode,
            "provider_name": self.provider_name,
            "provider_message_id": f"sim-{uuid.uuid4().hex[:12]}",
            "external_sent": False,
        }


class ProductionEmailProviderStub(BaseEmailProvider):
    """Future integration interface for SMTP, Resend, or SendGrid (disabled without verified config)."""

    mode = "production"

    def __init__(self, provider_key: str = "smtp", configured: bool = False, verified: bool = False):
        self.provider_name = {
            "smtp": "SMTPProvider",
            "resend": "ResendProvider",
            "sendgrid": "SendGridProvider",
        }.get(provider_key, "ProductionEmailProvider")
        self._configured = bool(configured)
        self._verified = bool(verified)

    def is_configured(self) -> bool:
        return self._configured and self._verified

    def dispatch(self, *, recipient_email: str, subject: str, body_text: str, body_html: str) -> Dict[str, Any]:
        raise RuntimeError("Email provider is not configured. External email sending is disabled.")


def get_active_provider(settings: Dict[str, Any]) -> BaseEmailProvider:
    if (settings.get("mode") or "development").lower() == "production":
        return ProductionEmailProviderStub(
            provider_key=settings.get("active_provider") or "smtp",
            configured=bool(settings.get("provider_configured")),
            verified=bool(settings.get("provider_verified")),
        )
    return MockEmailProvider()


def render_template_text(template_str: str, variables: Dict[str, Any]) -> str:
    def _replace(match: re.Match) -> str:
        key = match.group(1)
        val = variables.get(key)
        if val is None or str(val).strip() == "":
            return f"[{key}]"
        return str(val)

    return _VAR_PATTERN.sub(_replace, template_str or "")


def render_html_from_text(subject: str, body_text: str, company_name: str = "ProofHire") -> str:
    escaped_body = "<br/>".join(html.escape(line) for line in (body_text or "").splitlines())
    return (
        "<div style=\"font-family:Arial,sans-serif;max-width:640px;margin:0 auto;padding:20px;border:1px solid #e2e8f0;border-radius:10px;\">"
        f"<div style=\"font-size:12px;color:#64748b;margin-bottom:8px;\">{html.escape(company_name)} • Development Simulation Preview</div>"
        f"<h2 style=\"font-size:16px;color:#0f172a;margin:0 0 12px 0;\">{html.escape(subject or '')}</h2>"
        f"<div style=\"font-size:13px;color:#334155;line-height:1.6;\">{escaped_body}</div>"
        "</div>"
    )


def _fetch_settings_tx(cur: sqlite3.Cursor) -> Dict[str, Any]:
    row = cur.execute("SELECT * FROM email_provider_settings WHERE id = 1").fetchone()
    if not row:
        return {
            "mode": "development",
            "active_provider": "mock",
            "provider_configured": False,
            "provider_verified": False,
            "from_name": "ProofHire Recruiting",
            "from_email": "noreply@proofhire.local",
            "company_name": "ProofHire",
            "reply_to_email": "",
            "smtp_host_placeholder": "",
            "smtp_port_placeholder": 587,
            "smtp_username_placeholder": "",
            "api_provider_region_placeholder": "us",
            "status_message": "Email provider is not configured.",
            "updated_by_name": "",
            "updated_at": None,
        }
    d = dict(row)
    d["provider_configured"] = bool(d.get("provider_configured"))
    d["provider_verified"] = bool(d.get("provider_verified"))
    return d


def _log_email_event_tx(
    cur: sqlite3.Cursor,
    *,
    outbox_id: int,
    event_type: str,
    action: str,
    previous_status: str,
    new_status: str,
    details: str,
    actor_user_id: str,
    actor_name: str,
) -> None:
    cur.execute(
        """
        INSERT INTO email_event_history (
            outbox_id, event_type, action, previous_status, new_status, details, actor_user_id, actor_name
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            outbox_id,
            event_type,
            action,
            previous_status,
            new_status,
            details,
            actor_user_id or "system",
            actor_name or actor_user_id or "System",
        ),
    )
    db._safe_log_audit_tx(
        cur,
        action=f"email_{action}",
        category="Communication",
        entity_type="email_outbox",
        entity_id=outbox_id,
        actor_user_id=actor_user_id or "system",
        actor_name=actor_name or actor_user_id or "System",
        previous_value=previous_status,
        new_value=new_status,
        reason=details,
        source="Assistant" if "assistant" in (event_type or "") else ("System" if (actor_user_id in ("system", "scheduler")) else "User"),
    )


def _resolve_email_context_tx(
    cur: sqlite3.Cursor,
    *,
    candidate_id: Optional[int] = None,
    interview_round_id: Optional[int] = None,
    target_user_id: Optional[str] = None,
    recipient_type: str = "candidate",
    actor_name: str = "ProofHire Recruiting",
    settings: Optional[Dict[str, Any]] = None,
    extra_vars: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    cfg = settings or _fetch_settings_tx(cur)
    vars_map: Dict[str, Any] = {
        "company_name": cfg.get("company_name") or "ProofHire",
        "recruiter_name": actor_name or cfg.get("from_name") or "ProofHire Recruiting",
        "candidate_name": "",
        "candidate_email": "",
        "job_title": "",
        "round_name": "",
        "interview_date": "",
        "interview_time": "",
        "timezone": "UTC",
        "interview_mode": "",
        "meeting_location": "",
        "interviewer_name": "",
        "notes": "",
        "decision_reason": "",
    }
    cand_row = None
    job_id = None
    job_master_id = None

    if interview_round_id:
        rd = cur.execute(
            """
            SELECT cir.*, c.name AS candidate_name, c.email AS candidate_email,
                   COALESCE(jm.job_title, cip.job_title_snapshot, c.job_title_snapshot, '') AS job_title
              FROM candidate_interview_rounds cir
              JOIN candidates c ON c.id = cir.candidate_id
              LEFT JOIN candidate_interview_processes cip ON cip.id = cir.process_id
              LEFT JOIN job_masters jm ON jm.id = cir.job_master_id
             WHERE cir.id = ?
            """,
            (interview_round_id,),
        ).fetchone()
        if rd:
            candidate_id = candidate_id or int(rd["candidate_id"])
            job_id = rd["job_id"]
            job_master_id = rd["job_master_id"]
            vars_map.update(
                {
                    "candidate_name": rd["candidate_name"] or "",
                    "candidate_email": rd["candidate_email"] or "",
                    "job_title": rd["job_title"] or "",
                    "round_name": rd["round_name"] or "",
                    "interview_date": rd["interview_date"] or "",
                    "interview_time": (
                        f"{rd['start_time']} - {rd['end_time']}" if rd["start_time"] and rd["end_time"] else (rd["start_time"] or "")
                    ),
                    "timezone": rd["timezone"] or "UTC",
                    "interview_mode": rd["interview_mode"] or "",
                    "meeting_location": rd["meeting_location"] or "",
                }
            )

    if candidate_id:
        cand_row = cur.execute(
            """
            SELECT c.id, c.name, c.email, c.job_id, c.job_master_id,
                   COALESCE(jm.job_title, j.title, c.job_title_snapshot, '') AS job_title
              FROM candidates c
              LEFT JOIN jobs j ON j.id = c.job_id
              LEFT JOIN job_masters jm ON jm.id = c.job_master_id
             WHERE c.id = ?
            """,
            (candidate_id,),
        ).fetchone()
        if cand_row:
            job_id = job_id or cand_row["job_id"]
            job_master_id = job_master_id or cand_row["job_master_id"]
            vars_map["candidate_name"] = vars_map["candidate_name"] or cand_row["name"] or ""
            vars_map["candidate_email"] = vars_map["candidate_email"] or cand_row["email"] or ""
            vars_map["job_title"] = vars_map["job_title"] or cand_row["job_title"] or ""

    recipient_email = vars_map["candidate_email"]
    recipient_name = vars_map["candidate_name"]

    if recipient_type == "interviewer" and target_user_id:
        u = cur.execute(
            "SELECT email, full_name FROM app_users WHERE supabase_user_id = ?",
            (target_user_id,),
        ).fetchone()
        if u:
            recipient_email = u["email"] or ""
            recipient_name = u["full_name"] or u["email"] or ""
            vars_map["interviewer_name"] = recipient_name
    elif recipient_type == "hr":
        hr = cur.execute(
            "SELECT email, full_name FROM app_users WHERE is_active = 1 AND role IN ('super_admin', 'admin') ORDER BY id ASC LIMIT 1"
        ).fetchone()
        if hr:
            recipient_email = hr["email"] or cfg.get("from_email") or "hr@proofhire.local"
            recipient_name = hr["full_name"] or "HR Team"

    if extra_vars:
        for k, v in extra_vars.items():
            if v is not None:
                vars_map[k] = v

    if not recipient_email:
        slug = re.sub(r"[^a-z0-9]+", ".", (recipient_name or "recipient").lower()).strip(".") or "recipient"
        recipient_email = f"{slug}@example.local"

    return {
        "candidate_id": candidate_id,
        "job_id": job_id,
        "job_master_id": job_master_id,
        "interview_round_id": interview_round_id,
        "recipient_email": recipient_email,
        "recipient_name": recipient_name or recipient_email,
        "vars": vars_map,
    }


def trigger_workflow_email_tx(
    cur: sqlite3.Cursor,
    *,
    event_key: str,
    candidate_id: Optional[int] = None,
    interview_round_id: Optional[int] = None,
    target_user_id: Optional[str] = None,
    actor_user_id: str = "system",
    actor_name: str = "System",
    trigger_source: str = "workflow_event",
    status_override: Optional[str] = None,
    idempotency_key: str = "",
    extra_vars: Optional[Dict[str, Any]] = None,
) -> Optional[int]:
    """
    Generate an Outbox email record inside an existing DB transaction when a workflow rule
    and its template are active. Always uses MockEmailProvider in Development Mode.
    """
    settings = _fetch_settings_tx(cur)
    rule = cur.execute(
        "SELECT * FROM email_automation_rules WHERE event_key = ?",
        (event_key,),
    ).fetchone()
    if rule and not bool(rule["is_enabled"]):
        return None

    tpl_key = rule["template_key"] if rule else event_key
    tpl = cur.execute(
        "SELECT * FROM email_templates WHERE template_key = ? AND is_active = 1",
        (tpl_key,),
    ).fetchone()
    if not tpl:
        return None

    idem = (idempotency_key or "").strip()
    if idem:
        existing = cur.execute(
            "SELECT id FROM email_outbox WHERE idempotency_key = ? LIMIT 1",
            (idem,),
        ).fetchone()
        if existing:
            return int(existing["id"])

    recipient_type = rule["recipient_type"] if rule else "candidate"
    desired_status = status_override or (rule["default_status"] if rule else "Simulated")
    if desired_status not in ALLOWED_OUTBOX_STATUSES:
        desired_status = "Simulated"

    ctx = _resolve_email_context_tx(
        cur,
        candidate_id=candidate_id,
        interview_round_id=interview_round_id,
        target_user_id=target_user_id,
        recipient_type=recipient_type,
        actor_name=actor_name,
        settings=settings,
        extra_vars=extra_vars,
    )

    subject = render_template_text(tpl["subject_template"], ctx["vars"])
    body_text = render_template_text(tpl["body_template"], ctx["vars"])
    body_html = render_html_from_text(subject, body_text, ctx["vars"].get("company_name") or "ProofHire")

    provider = get_active_provider(settings)
    prov_mode = settings.get("mode") or "development"
    prov_name = provider.provider_name
    prov_msg_id = ""
    final_status = desired_status
    err_details = ""
    simulated_at_sql = None

    if desired_status == "Simulated":
        if prov_mode != "development":
            final_status = "Failed"
            err_details = "Email provider is not configured."
        else:
            res = provider.dispatch(
                recipient_email=ctx["recipient_email"],
                subject=subject,
                body_text=body_text,
                body_html=body_html,
            )
            prov_name = res["provider_name"]
            prov_msg_id = res["provider_message_id"]
            simulated_at_sql = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")

    cur.execute(
        """
        INSERT INTO email_outbox (
            recipient_email, recipient_name, recipient_role,
            subject, body_text, body_html,
            template_id, template_name, template_key,
            candidate_id, job_id, job_master_id, job_title_snapshot,
            interview_round_id, trigger_source, event_type, status,
            provider_mode, provider_name, provider_message_id,
            idempotency_key, error_details, simulated_at,
            created_by, created_by_name
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            ctx["recipient_email"],
            ctx["recipient_name"],
            recipient_type,
            subject,
            body_text,
            body_html,
            int(tpl["id"]),
            tpl["name"],
            tpl["template_key"],
            ctx["candidate_id"],
            ctx["job_id"],
            ctx["job_master_id"],
            ctx["vars"].get("job_title") or "",
            ctx["interview_round_id"],
            trigger_source,
            event_key,
            final_status,
            prov_mode,
            prov_name,
            prov_msg_id,
            idem,
            err_details,
            simulated_at_sql,
            actor_user_id or "system",
            actor_name or actor_user_id or "System",
        ),
    )
    db._safe_log_audit_tx(
        cur,
        action=f"email_{action}",
        category="Communication",
        entity_type="email_outbox",
        entity_id=outbox_id,
        actor_user_id=actor_user_id or "system",
        actor_name=actor_name or actor_user_id or "System",
        previous_value=previous_status,
        new_value=new_status,
        reason=details,
        source="Assistant" if "assistant" in (event_type or "") else ("System" if (actor_user_id in ("system", "scheduler")) else "User"),
    )
    outbox_id = int(cur.lastrowid)
    _log_email_event_tx(
        cur,
        outbox_id=outbox_id,
        event_type=event_key,
        action="simulated" if final_status == "Simulated" else ("draft_created" if final_status == "Draft" else final_status.lower()),
        previous_status="",
        new_status=final_status,
        details=f"{prov_name} ({prov_mode} mode): template '{tpl['name']}' generated {final_status} record for {ctx['recipient_email']}.",
        actor_user_id=actor_user_id,
        actor_name=actor_name,
    )
    return outbox_id


def trigger_workflow_email(**kwargs) -> Optional[int]:
    """Standalone safe wrapper calling trigger_workflow_email_tx in its own SQLite connection."""
    conn = db.get_db_connection()
    cur = conn.cursor()
    try:
        oid = trigger_workflow_email_tx(cur, **kwargs)
        conn.commit()
        return oid
    except Exception:
        conn.rollback()
        return None
    finally:
        conn.close()


# ----------------------------------------------------------------------------
# Email Templates Service
# ----------------------------------------------------------------------------

def list_email_templates(*, include_inactive: bool = True) -> List[Dict[str, Any]]:
    conn = db.get_db_connection()
    sql = "SELECT * FROM email_templates"
    if not include_inactive:
        sql += " WHERE is_active = 1"
    sql += " ORDER BY is_system_default DESC, id ASC"
    rows = conn.execute(sql).fetchall()
    conn.close()
    res = []
    for r in rows:
        d = dict(r)
        d["is_active"] = bool(d.get("is_active", 1))
        d["is_system_default"] = bool(d.get("is_system_default", 0))
        d["variables"] = db._safe_json_loads(d.get("variables_json"), [])
        res.append(d)
    return res


def create_email_template(payload: Dict[str, Any], *, actor_user_id: str, actor_name: str) -> Dict[str, Any]:
    name = (payload.get("name") or "").strip()
    subject = (payload.get("subject_template") or "").strip()
    body = (payload.get("body_template") or "").strip()
    if not name or not subject or not body:
        raise ValueError("Template name, subject template, and body template are required.")
    raw_key = (payload.get("template_key") or re.sub(r"[^a-z0-9]+", "_", name.lower()).strip("_")).strip("_")
    if not raw_key:
        raise ValueError("Invalid template_key.")
    cat = (payload.get("category") or "Candidate").strip()
    if cat not in ALLOWED_TEMPLATE_CATEGORIES:
        cat = "Candidate"
    vars_list = sorted(set(_VAR_PATTERN.findall(subject + "\n" + body)))

    conn = db.get_db_connection()
    cur = conn.cursor()
    dup = cur.execute("SELECT 1 FROM email_templates WHERE template_key = ?", (raw_key,)).fetchone()
    if dup:
        conn.close()
        raise FileExistsError(f"Email template key '{raw_key}' already exists.")
    cur.execute(
        """
        INSERT INTO email_templates (
            template_key, name, category, subject_template, body_template,
            variables_json, is_active, is_system_default,
            created_by, created_by_name, updated_by, updated_by_name
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
        """,
        (
            raw_key,
            name,
            cat,
            subject,
            body,
            json.dumps(vars_list),
            1 if payload.get("is_active", True) else 0,
            actor_user_id,
            actor_name or actor_user_id,
            actor_user_id,
            actor_name or actor_user_id,
        ),
    )
    tid = int(cur.lastrowid)
    conn.commit()
    row = dict(cur.execute("SELECT * FROM email_templates WHERE id = ?", (tid,)).fetchone())
    conn.close()
    row["is_active"] = bool(row["is_active"])
    row["is_system_default"] = bool(row["is_system_default"])
    row["variables"] = db._safe_json_loads(row["variables_json"], [])
    return row


def update_email_template(template_id: int, payload: Dict[str, Any], *, actor_user_id: str, actor_name: str) -> Optional[Dict[str, Any]]:
    conn = db.get_db_connection()
    row = conn.execute("SELECT * FROM email_templates WHERE id = ?", (template_id,)).fetchone()
    if not row:
        conn.close()
        return None
    name = (payload.get("name") if payload.get("name") is not None else row["name"]).strip()
    subject = (payload.get("subject_template") if payload.get("subject_template") is not None else row["subject_template"]).strip()
    body = (payload.get("body_template") if payload.get("body_template") is not None else row["body_template"]).strip()
    cat = (payload.get("category") if payload.get("category") is not None else row["category"]).strip()
    if cat not in ALLOWED_TEMPLATE_CATEGORIES:
        cat = row["category"]
    if not name or not subject or not body:
        conn.close()
        raise ValueError("Template name, subject template, and body template cannot be empty.")
    is_active = int(bool(payload.get("is_active", bool(row["is_active"]))))
    vars_list = sorted(set(_VAR_PATTERN.findall(subject + "\n" + body)))

    conn.execute(
        """
        UPDATE email_templates
           SET name = ?, category = ?, subject_template = ?, body_template = ?,
               variables_json = ?, is_active = ?,
               updated_by = ?, updated_by_name = ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ?
        """,
        (name, cat, subject, body, json.dumps(vars_list), is_active, actor_user_id, actor_name or actor_user_id, template_id),
    )
    conn.commit()
    updated = dict(conn.execute("SELECT * FROM email_templates WHERE id = ?", (template_id,)).fetchone())
    conn.close()
    updated["is_active"] = bool(updated["is_active"])
    updated["is_system_default"] = bool(updated["is_system_default"])
    updated["variables"] = db._safe_json_loads(updated["variables_json"], [])
    return updated


def toggle_email_template(template_id: int, *, is_active: Optional[bool], actor_user_id: str, actor_name: str) -> Optional[Dict[str, Any]]:
    conn = db.get_db_connection()
    row = conn.execute("SELECT * FROM email_templates WHERE id = ?", (template_id,)).fetchone()
    if not row:
        conn.close()
        return None
    next_active = (not bool(row["is_active"])) if is_active is None else bool(is_active)
    conn.execute(
        "UPDATE email_templates SET is_active = ?, updated_by = ?, updated_by_name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
        (1 if next_active else 0, actor_user_id, actor_name or actor_user_id, template_id),
    )
    conn.commit()
    updated = dict(conn.execute("SELECT * FROM email_templates WHERE id = ?", (template_id,)).fetchone())
    conn.close()
    updated["is_active"] = bool(updated["is_active"])
    updated["is_system_default"] = bool(updated["is_system_default"])
    updated["variables"] = db._safe_json_loads(updated["variables_json"], [])
    return updated


def preview_email_template(
    *,
    subject_template: str,
    body_template: str,
    candidate_id: Optional[int] = None,
    interview_round_id: Optional[int] = None,
    custom_vars: Optional[Dict[str, Any]] = None,
    actor_name: str = "HR Admin",
) -> Dict[str, Any]:
    conn = db.get_db_connection()
    cur = conn.cursor()
    settings = _fetch_settings_tx(cur)
    merged = dict(SAMPLE_PREVIEW_VARIABLES)
    merged["recruiter_name"] = actor_name or merged["recruiter_name"]
    merged["company_name"] = settings.get("company_name") or merged["company_name"]

    if candidate_id or interview_round_id:
        ctx = _resolve_email_context_tx(
            cur,
            candidate_id=candidate_id,
            interview_round_id=interview_round_id,
            actor_name=actor_name,
            settings=settings,
        )
        for k, v in ctx["vars"].items():
            if v:
                merged[k] = v
    conn.close()

    if custom_vars:
        for k, v in custom_vars.items():
            if v is not None:
                merged[k] = v

    rendered_subject = render_template_text(subject_template, merged)
    rendered_body = render_template_text(body_template, merged)
    rendered_html = render_html_from_text(rendered_subject, rendered_body, merged.get("company_name") or "ProofHire")
    return {
        "subject": rendered_subject,
        "body_text": rendered_body,
        "body_html": rendered_html,
        "variables_used": merged,
        "mode": settings.get("mode") or "development",
        "simulation_notice": "Development Mode Preview — No external email will be sent.",
    }


# ----------------------------------------------------------------------------
# Email Outbox & Manual Composer Service
# ----------------------------------------------------------------------------

def list_email_outbox(
    *,
    status_filter: Optional[str] = None,
    template_key: Optional[str] = None,
    candidate_id: Optional[int] = None,
    trigger_source: Optional[str] = None,
    q: Optional[str] = None,
    limit: int = 100,
) -> Dict[str, Any]:
    conn = db.get_db_connection()
    clauses = ["1=1"]
    params: List[Any] = []
    if status_filter and status_filter.strip() and status_filter.strip().lower() != "all":
        clauses.append("eo.status = ?")
        params.append(status_filter.strip())
    if template_key and template_key.strip() and template_key.strip().lower() != "all":
        clauses.append("eo.template_key = ?")
        params.append(template_key.strip())
    if candidate_id:
        clauses.append("eo.candidate_id = ?")
        params.append(int(candidate_id))
    if trigger_source and trigger_source.strip() and trigger_source.strip().lower() != "all":
        clauses.append("eo.trigger_source = ?")
        params.append(trigger_source.strip())
    if q and q.strip():
        needle = f"%{q.strip().lower()}%"
        clauses.append(
            "(LOWER(eo.recipient_email) LIKE ? OR LOWER(eo.recipient_name) LIKE ? OR LOWER(eo.subject) LIKE ? OR LOWER(eo.template_name) LIKE ? OR LOWER(COALESCE(c.name,'')) LIKE ? OR LOWER(eo.job_title_snapshot) LIKE ?)"
        )
        params.extend([needle, needle, needle, needle, needle, needle])

    where_sql = " AND ".join(clauses)
    rows = conn.execute(
        f"""
        SELECT eo.*, c.name AS candidate_name
          FROM email_outbox eo
          LEFT JOIN candidates c ON c.id = eo.candidate_id
         WHERE {where_sql}
         ORDER BY eo.id DESC LIMIT ?
        """,
        tuple(params + [max(1, min(int(limit), 300))]),
    ).fetchall()

    counts_row = conn.execute(
        """
        SELECT
            COUNT(*) AS total,
            SUM(CASE WHEN status = 'Draft' THEN 1 ELSE 0 END) AS draft_cnt,
            SUM(CASE WHEN status = 'Queued' THEN 1 ELSE 0 END) AS queued_cnt,
            SUM(CASE WHEN status = 'Simulated' THEN 1 ELSE 0 END) AS simulated_cnt,
            SUM(CASE WHEN status = 'Cancelled' THEN 1 ELSE 0 END) AS cancelled_cnt,
            SUM(CASE WHEN status = 'Failed' THEN 1 ELSE 0 END) AS failed_cnt
          FROM email_outbox
        """
    ).fetchone()
    settings = _fetch_settings_tx(conn.cursor())
    conn.close()

    return {
        "emails": [dict(r) for r in rows],
        "counts": {
            "total": int((counts_row["total"] if counts_row else 0) or 0),
            "Draft": int((counts_row["draft_cnt"] if counts_row else 0) or 0),
            "Queued": int((counts_row["queued_cnt"] if counts_row else 0) or 0),
            "Simulated": int((counts_row["simulated_cnt"] if counts_row else 0) or 0),
            "Cancelled": int((counts_row["cancelled_cnt"] if counts_row else 0) or 0),
            "Failed": int((counts_row["failed_cnt"] if counts_row else 0) or 0),
        },
        "provider_settings": settings,
    }


def get_email_outbox_detail(outbox_id: int) -> Optional[Dict[str, Any]]:
    conn = db.get_db_connection()
    row = conn.execute(
        """
        SELECT eo.*, c.name AS candidate_name
          FROM email_outbox eo
          LEFT JOIN candidates c ON c.id = eo.candidate_id
         WHERE eo.id = ?
        """,
        (outbox_id,),
    ).fetchone()
    if not row:
        conn.close()
        return None
    hist = conn.execute(
        "SELECT * FROM email_event_history WHERE outbox_id = ? ORDER BY id DESC",
        (outbox_id,),
    ).fetchall()
    conn.close()
    d = dict(row)
    d["history"] = [dict(h) for h in hist]
    return d


def compose_manual_email(
    payload: Dict[str, Any],
    *,
    actor_user_id: str,
    actor_name: str,
) -> Dict[str, Any]:
    action = (payload.get("action") or "draft").strip().lower()
    if action not in ("draft", "queue", "simulate"):
        raise ValueError("action must be one of: draft, queue, simulate.")

    recipient_email = (payload.get("recipient_email") or "").strip()
    recipient_name = (payload.get("recipient_name") or "").strip()
    subject = (payload.get("subject") or "").strip()
    body_text = (payload.get("body_text") or "").strip()
    template_id = payload.get("template_id")
    template_key = (payload.get("template_key") or "").strip()
    candidate_id = payload.get("candidate_id")
    interview_round_id = payload.get("interview_round_id")
    trigger_source = (payload.get("trigger_source") or "manual_composer").strip()

    if not recipient_email or "@" not in recipient_email:
        raise ValueError("Valid recipient email is required.")
    if not subject or not body_text:
        raise ValueError("Subject and email body are required.")

    conn = db.get_db_connection()
    cur = conn.cursor()
    settings = _fetch_settings_tx(cur)
    if action == "simulate" and (settings.get("mode") or "development") != "development":
        conn.close()
        raise ValueError("Email provider is not configured.")

    tpl_row = None
    if template_id:
        tpl_row = cur.execute("SELECT * FROM email_templates WHERE id = ?", (int(template_id),)).fetchone()
    elif template_key:
        tpl_row = cur.execute("SELECT * FROM email_templates WHERE template_key = ?", (template_key,)).fetchone()

    ctx = _resolve_email_context_tx(
        cur,
        candidate_id=int(candidate_id) if candidate_id else None,
        interview_round_id=int(interview_round_id) if interview_round_id else None,
        actor_name=actor_name,
        settings=settings,
    )

    body_html = render_html_from_text(subject, body_text, settings.get("company_name") or "ProofHire")
    provider = get_active_provider(settings)
    status_val = {"draft": "Draft", "queue": "Queued", "simulate": "Simulated"}[action]
    prov_msg_id = ""
    sim_ts = None
    if status_val == "Simulated":
        dispatch = provider.dispatch(recipient_email=recipient_email, subject=subject, body_text=body_text, body_html=body_html)
        prov_msg_id = dispatch["provider_message_id"]
        sim_ts = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")

    cur.execute(
        """
        INSERT INTO email_outbox (
            recipient_email, recipient_name, recipient_role,
            subject, body_text, body_html,
            template_id, template_name, template_key,
            candidate_id, job_id, job_master_id, job_title_snapshot,
            interview_round_id, trigger_source, event_type, status,
            provider_mode, provider_name, provider_message_id,
            simulated_at, created_by, created_by_name
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            recipient_email,
            recipient_name or ctx["recipient_name"] or recipient_email,
            (payload.get("recipient_role") or "candidate").strip(),
            subject,
            body_text,
            body_html,
            int(tpl_row["id"]) if tpl_row else None,
            tpl_row["name"] if tpl_row else (payload.get("template_name") or "Custom Email"),
            tpl_row["template_key"] if tpl_row else template_key,
            ctx["candidate_id"],
            payload.get("job_id") or ctx["job_id"],
            payload.get("job_master_id") or ctx["job_master_id"],
            payload.get("job_title_snapshot") or ctx["vars"].get("job_title") or "",
            ctx["interview_round_id"],
            trigger_source,
            payload.get("event_type") or "manual_composer",
            status_val,
            settings.get("mode") or "development",
            provider.provider_name,
            prov_msg_id,
            sim_ts,
            actor_user_id,
            actor_name or actor_user_id,
        ),
    )
    outbox_id = int(cur.lastrowid)
    _log_email_event_tx(
        cur,
        outbox_id=outbox_id,
        event_type=payload.get("event_type") or "manual_composer",
        action=f"manual_{action}",
        previous_status="",
        new_status=status_val,
        details=f"Created via {trigger_source} in Development Mode (no external email sent).",
        actor_user_id=actor_user_id,
        actor_name=actor_name,
    )
    conn.commit()
    conn.close()
    return get_email_outbox_detail(outbox_id) or {}


def simulate_outbox_email(outbox_id: int, *, actor_user_id: str, actor_name: str) -> Optional[Dict[str, Any]]:
    conn = db.get_db_connection()
    cur = conn.cursor()
    row = cur.execute("SELECT * FROM email_outbox WHERE id = ?", (outbox_id,)).fetchone()
    if not row:
        conn.close()
        return None
    if row["status"] == "Cancelled":
        conn.close()
        raise ValueError("Cannot simulate a cancelled email record.")
    if row["status"] == "Simulated":
        conn.close()
        return get_email_outbox_detail(outbox_id)

    settings = _fetch_settings_tx(cur)
    if (settings.get("mode") or "development") != "development":
        conn.close()
        raise ValueError("Email provider is not configured.")

    provider = get_active_provider(settings)
    dispatch = provider.dispatch(
        recipient_email=row["recipient_email"],
        subject=row["subject"],
        body_text=row["body_text"],
        body_html=row["body_html"],
    )
    cur.execute(
        """
        UPDATE email_outbox
           SET status = 'Simulated',
               provider_mode = 'development',
               provider_name = ?,
               provider_message_id = ?,
               simulated_at = CURRENT_TIMESTAMP,
               updated_at = CURRENT_TIMESTAMP
         WHERE id = ?
        """,
        (dispatch["provider_name"], dispatch["provider_message_id"], outbox_id),
    )
    _log_email_event_tx(
        cur,
        outbox_id=outbox_id,
        event_type=row["event_type"] or "manual_simulate",
        action="simulated_from_draft",
        previous_status=row["status"],
        new_status="Simulated",
        details=f"Simulated via {dispatch['provider_name']} (Development Mode — not sent externally).",
        actor_user_id=actor_user_id,
        actor_name=actor_name,
    )
    conn.commit()
    conn.close()
    return get_email_outbox_detail(outbox_id)


def cancel_outbox_email(outbox_id: int, *, reason: str = "", actor_user_id: str, actor_name: str) -> Optional[Dict[str, Any]]:
    conn = db.get_db_connection()
    cur = conn.cursor()
    row = cur.execute("SELECT * FROM email_outbox WHERE id = ?", (outbox_id,)).fetchone()
    if not row:
        conn.close()
        return None
    if row["status"] not in ("Draft", "Queued"):
        conn.close()
        raise ValueError(f"Only Draft or Queued records can be cancelled (current status: {row['status']}).")

    cur.execute(
        """
        UPDATE email_outbox
           SET status = 'Cancelled',
               cancelled_by = ?,
               cancelled_at = CURRENT_TIMESTAMP,
               updated_at = CURRENT_TIMESTAMP
         WHERE id = ?
        """,
        (actor_user_id, outbox_id),
    )
    _log_email_event_tx(
        cur,
        outbox_id=outbox_id,
        event_type=row["event_type"] or "outbox_cancel",
        action="cancelled",
        previous_status=row["status"],
        new_status="Cancelled",
        details=(reason or "Cancelled by authorized HR user.").strip(),
        actor_user_id=actor_user_id,
        actor_name=actor_name,
    )
    conn.commit()
    conn.close()
    return get_email_outbox_detail(outbox_id)


# ----------------------------------------------------------------------------
# Automation Rules & Provider Settings (Super Admin Settings)
# ----------------------------------------------------------------------------

def list_email_automation_rules() -> List[Dict[str, Any]]:
    conn = db.get_db_connection()
    rows = conn.execute(
        """
        SELECT r.*, t.name AS template_name, t.is_active AS template_is_active
          FROM email_automation_rules r
          LEFT JOIN email_templates t ON t.template_key = r.template_key
         ORDER BY r.id ASC
        """
    ).fetchall()
    conn.close()
    res = []
    for r in rows:
        d = dict(r)
        d["is_enabled"] = bool(d.get("is_enabled", 1))
        d["template_is_active"] = bool(d.get("template_is_active", 1))
        res.append(d)
    return res


def update_email_automation_rule(
    event_key: str,
    payload: Dict[str, Any],
    *,
    actor_user_id: str,
    actor_name: str,
) -> Optional[Dict[str, Any]]:
    conn = db.get_db_connection()
    row = conn.execute("SELECT * FROM email_automation_rules WHERE event_key = ?", (event_key,)).fetchone()
    if not row:
        conn.close()
        return None
    next_tpl = (payload.get("template_key") or row["template_key"]).strip()
    if not conn.execute("SELECT 1 FROM email_templates WHERE template_key = ?", (next_tpl,)).fetchone():
        conn.close()
        raise ValueError(f"Template key '{next_tpl}' does not exist.")
    next_status = (payload.get("default_status") or row["default_status"]).strip()
    if next_status not in ("Simulated", "Draft", "Queued"):
        raise ValueError("default_status must be Simulated, Draft, or Queued.")
    next_enabled = 1 if payload.get("is_enabled", bool(row["is_enabled"])) else 0
    conn.execute(
        """
        UPDATE email_automation_rules
           SET template_key = ?, is_enabled = ?, default_status = ?,
               updated_by = ?, updated_by_name = ?, updated_at = CURRENT_TIMESTAMP
         WHERE event_key = ?
        """,
        (next_tpl, next_enabled, next_status, actor_user_id, actor_name or actor_user_id, event_key),
    )
    conn.commit()
    conn.close()
    return next((r for r in list_email_automation_rules() if r["event_key"] == event_key), None)


def get_email_provider_settings() -> Dict[str, Any]:
    conn = db.get_db_connection()
    s = _fetch_settings_tx(conn.cursor())
    conn.close()
    return s


def update_email_provider_settings(payload: Dict[str, Any], *, actor_user_id: str, actor_name: str) -> Dict[str, Any]:
    conn = db.get_db_connection()
    cur = conn.cursor()
    existing = _fetch_settings_tx(cur)
    requested_mode = (payload.get("mode") or existing["mode"] or "development").strip().lower()
    if requested_mode == "production":
        conn.close()
        raise ValueError("Email provider is not configured. Production Mode cannot be enabled until a provider is configured and verified.")
    if requested_mode != "development":
        conn.close()
        raise ValueError("Mode must be 'development' or 'production'.")

    requested_provider = (payload.get("active_provider") or existing["active_provider"] or "mock").strip().lower()
    if requested_provider not in ("mock", "smtp", "resend", "sendgrid"):
        requested_provider = "mock"

    cur.execute(
        """
        UPDATE email_provider_settings
           SET mode = 'development',
               active_provider = ?,
               from_name = ?,
               from_email = ?,
               company_name = ?,
               reply_to_email = ?,
               smtp_host_placeholder = ?,
               smtp_port_placeholder = ?,
               smtp_username_placeholder = ?,
               api_provider_region_placeholder = ?,
               status_message = 'Email provider is not configured.',
               updated_by = ?,
               updated_by_name = ?,
               updated_at = CURRENT_TIMESTAMP
         WHERE id = 1
        """,
        (
            requested_provider,
            (payload.get("from_name") if payload.get("from_name") is not None else existing["from_name"]).strip(),
            (payload.get("from_email") if payload.get("from_email") is not None else existing["from_email"]).strip(),
            (payload.get("company_name") if payload.get("company_name") is not None else existing["company_name"]).strip(),
            (payload.get("reply_to_email") if payload.get("reply_to_email") is not None else existing["reply_to_email"]).strip(),
            (payload.get("smtp_host_placeholder") if payload.get("smtp_host_placeholder") is not None else existing["smtp_host_placeholder"]).strip(),
            int(payload.get("smtp_port_placeholder") or existing["smtp_port_placeholder"] or 587),
            (payload.get("smtp_username_placeholder") if payload.get("smtp_username_placeholder") is not None else existing["smtp_username_placeholder"]).strip(),
            (payload.get("api_provider_region_placeholder") if payload.get("api_provider_region_placeholder") is not None else existing["api_provider_region_placeholder"]).strip(),
            actor_user_id,
            actor_name or actor_user_id,
        ),
    )
    conn.commit()
    updated = _fetch_settings_tx(cur)
    conn.close()
    return updated


def test_email_provider_settings() -> Dict[str, Any]:
    settings = get_email_provider_settings()
    return {
        "mode": settings["mode"],
        "active_provider": settings["active_provider"],
        "development_simulation_ready": True,
        "production_ready": False,
        "external_delivery_enabled": False,
        "message": "Development Mode is active (MockEmailProvider ready). Production external delivery is disabled because: Email provider is not configured.",
    }
