"""
draft_adapters.py - Universal AI Draft Integration Framework (Backend Registry & Module Adapters).

Provides:
  - MODULE_REGISTRY: Central registry of all ProofHire modules, target screens, forms, permissions, and APIs.
  - DRAFT_LIFECYCLE_STATUSES: Common draft lifecycle statuses across modules.
  - wrap_universal_draft: Uniform validated draft envelope with schema & ownership metadata.
  - Module-specific draft builders and conversational chat-update handlers strictly grounded in SQLite.
"""

from __future__ import annotations

import json
import re
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

import ai_agent
import analytics_service
import database as db
from permissions import ALL_PERMISSIONS, PERMISSION_LABELS


DRAFT_LIFECYCLE_STATUSES: Tuple[str, ...] = (
    "draft_generated",
    "draft_applied",
    "draft_edited",
    "draft_ready_for_review",
    "draft_saved",
    "draft_submitted",
    "draft_discarded",
)


MODULE_REGISTRY: Dict[str, Dict[str, Any]] = {
    "role_master": {
        "module": "role_master",
        "label": "User Role Master",
        "draft_type": "role_master",
        "target_screen": "role-master",
        "target_form": "RoleFormModal",
        "action_label": "Apply to User Role Master",
        "required_permissions": ["manage_permissions"],
        "requires_super_admin": True,
        "save_api": "POST /api/role-master/roles | PUT /api/role-master/roles/{id}",
        "supports_editable_form": True,
        "allowed_statuses": ["draft_generated", "draft_applied", "draft_edited", "draft_ready_for_review", "draft_saved", "draft_discarded"],
    },
    "user_management": {
        "module": "user_management",
        "label": "User Management",
        "draft_type": "user_management",
        "target_screen": "users",
        "target_form": "UserFormModal",
        "action_label": "Apply to User Form",
        "required_permissions": ["manage_users"],
        "requires_super_admin": False,
        "save_api": "POST /api/users | PUT /api/users/{id}",
        "supports_editable_form": True,
        "allowed_statuses": ["draft_generated", "draft_applied", "draft_edited", "draft_ready_for_review", "draft_saved", "draft_discarded"],
    },
    "job_masters": {
        "module": "job_masters",
        "label": "Job Master",
        "draft_type": "job_master",
        "target_screen": "jobs",
        "target_form": "JobMasterForm",
        "action_label": "Apply to Job Master",
        "required_permissions": ["manage_jobs"],
        "requires_super_admin": False,
        "save_api": "POST /api/jobs | PUT /api/jobs/{id}",
        "supports_editable_form": True,
        "allowed_statuses": ["draft_generated", "draft_applied", "draft_edited", "draft_ready_for_review", "draft_saved", "draft_discarded"],
    },
    "resume_screening": {
        "module": "resume_screening",
        "label": "Resume Screening",
        "draft_type": "resume_screening_jd",
        "target_screen": "upload",
        "target_form": "ResumeUploadScreen",
        "action_label": "Apply to Resume Screening",
        "required_permissions": ["manage_candidates"],
        "requires_super_admin": False,
        "save_api": "POST /api/resumes/upload",
        "supports_editable_form": True,
        "allowed_statuses": ["draft_generated", "draft_applied", "draft_edited", "draft_submitted", "draft_discarded"],
    },
    "candidate_management": {
        "module": "candidate_management",
        "label": "Candidate Management",
        "draft_type": "candidate_filter",
        "target_screen": "candidates",
        "target_form": "CandidateListScreen",
        "action_label": "Open Candidate Management",
        "required_permissions": ["manage_candidates", "view_assigned_interviews"],
        "requires_super_admin": False,
        "save_api": "GET /api/candidates",
        "supports_editable_form": False,
        "allowed_statuses": ["draft_generated", "draft_applied", "draft_discarded"],
    },
    "shortlist": {
        "module": "shortlist",
        "label": "Candidate Shortlisting",
        "draft_type": "shortlist_update",
        "target_screen": "shortlist",
        "target_form": "EditShortlistNotesModal",
        "action_label": "Apply to Candidate Shortlist",
        "required_permissions": ["shortlist_candidates"],
        "requires_super_admin": False,
        "save_api": "POST /api/shortlists | PATCH /api/shortlists/{id}/notes | PATCH /api/shortlists/{id}/status",
        "supports_editable_form": True,
        "allowed_statuses": ["draft_generated", "draft_applied", "draft_edited", "draft_saved", "draft_discarded"],
    },
    "workflows": {
        "module": "workflows",
        "label": "Interview Workflow Builder",
        "draft_type": "interview_workflow",
        "target_screen": "workflows",
        "target_form": "InterviewWorkflowScreen",
        "action_label": "Open in Workflow Builder",
        "required_permissions": ["manage_interviews"],
        "requires_super_admin": False,
        "save_api": "POST /api/workflows | PUT /api/workflows/{id}",
        "supports_editable_form": True,
        "allowed_statuses": ["draft_generated", "draft_applied", "draft_edited", "draft_ready_for_review", "draft_saved", "draft_discarded"],
    },
    "interview_assignments": {
        "module": "interview_assignments",
        "label": "Interview Assignment & Scheduling",
        "draft_type": "interview_assignment",
        "target_screen": "assignments",
        "target_form": "InterviewAssignmentsForm",
        "action_label": "Apply to Interview Assignment",
        "required_permissions": ["manage_interviews"],
        "requires_super_admin": False,
        "save_api": "POST /api/interviews/assignments",
        "supports_editable_form": True,
        "allowed_statuses": ["draft_generated", "draft_applied", "draft_edited", "draft_ready_for_review", "draft_saved", "draft_discarded"],
    },
    "my_interviews": {
        "module": "my_interviews",
        "label": "My Interviews",
        "draft_type": "my_interviews_focus",
        "target_screen": "my-interviews",
        "target_form": "MyInterviewsScreen",
        "action_label": "Open My Interviews",
        "required_permissions": ["view_assigned_interviews"],
        "requires_super_admin": False,
        "save_api": "GET /api/my-interviews",
        "supports_editable_form": False,
        "allowed_statuses": ["draft_generated", "draft_applied", "draft_discarded"],
    },
    "conduct_interview": {
        "module": "conduct_interview",
        "label": "Conduct Interview",
        "draft_type": "conduct_interview_prep",
        "target_screen": "my-interviews",
        "target_form": "InterviewDetailWorkspace",
        "action_label": "Open Conduct Interview Workspace",
        "required_permissions": ["view_assigned_interviews"],
        "requires_super_admin": False,
        "save_api": "PUT /api/my-interviews/{id}/preparation-notes",
        "supports_editable_form": True,
        "allowed_statuses": ["draft_generated", "draft_applied", "draft_edited", "draft_saved", "draft_discarded"],
    },
    "interview_questions": {
        "module": "interview_questions",
        "label": "Interview Questions",
        "draft_type": "interview_questions",
        "target_screen": "my-interviews",
        "target_form": "InterviewDetailWorkspace",
        "action_label": "Apply to Conduct Interview Questions",
        "required_permissions": ["view_assigned_interviews"],
        "requires_super_admin": False,
        "save_api": "PUT /api/my-interviews/{id}/preparation-notes",
        "supports_editable_form": True,
        "allowed_statuses": ["draft_generated", "draft_applied", "draft_edited", "draft_saved", "draft_discarded"],
    },
    "interview_feedback": {
        "module": "interview_feedback",
        "label": "Interview Feedback",
        "draft_type": "interview_feedback",
        "target_screen": "my-interviews",
        "target_form": "InterviewFeedbackModal",
        "action_label": "Apply to Feedback Form",
        "required_permissions": ["submit_feedback"],
        "requires_super_admin": False,
        "save_api": "POST /api/interviews/rounds/{id}/feedback/draft | POST /api/interviews/rounds/{id}/feedback/submit",
        "supports_editable_form": True,
        "allowed_statuses": ["draft_generated", "draft_applied", "draft_edited", "draft_ready_for_review", "draft_saved", "draft_submitted", "draft_discarded"],
    },
    "approval_center": {
        "module": "approval_center",
        "label": "Feedback & Approval Center",
        "draft_type": "approval_review",
        "target_screen": "approvals",
        "target_form": "ApprovalCenterScreen",
        "action_label": "Open in Approval Center",
        "required_permissions": ["approve_candidates", "review_feedback", "manage_interviews"],
        "requires_super_admin": False,
        "save_api": "POST /api/approvals/feedback/{id}/approve",
        "supports_editable_form": True,
        "allowed_statuses": ["draft_generated", "draft_applied", "draft_edited", "draft_ready_for_review", "draft_submitted", "draft_discarded"],
    },
    "final_hiring_review": {
        "module": "final_hiring_review",
        "label": "Final Hiring Review",
        "draft_type": "final_hiring_report",
        "target_screen": "final-review",
        "target_form": "FinalHiringReviewScreen",
        "action_label": "Apply to Final Hiring Review",
        "required_permissions": ["finalize_hiring", "approve_final_hiring", "review_feedback", "manage_users"],
        "requires_super_admin": False,
        "save_api": "PUT /api/final-reviews/{candidate_id}/draft | POST /api/final-reviews/{candidate_id}/submit-recommendation",
        "supports_editable_form": True,
        "allowed_statuses": ["draft_generated", "draft_applied", "draft_edited", "draft_ready_for_review", "draft_saved", "draft_submitted", "draft_discarded"],
    },
    "email_communication": {
        "module": "email_communication",
        "label": "Email Communication",
        "draft_type": "email_composer",
        "target_screen": "email-outbox",
        "target_form": "PrepareEmailModal",
        "action_label": "Apply to Email Composer",
        "required_permissions": ["manage_email_templates"],
        "requires_super_admin": False,
        "save_api": "POST /api/email/compose",
        "supports_editable_form": True,
        "allowed_statuses": ["draft_generated", "draft_applied", "draft_edited", "draft_ready_for_review", "draft_saved", "draft_discarded"],
    },
    "analytics_reports": {
        "module": "analytics_reports",
        "label": "Recruitment Analytics & Reports",
        "draft_type": "analytics_report_preview",
        "target_screen": "reports",
        "target_form": "ReportsScreen",
        "action_label": "Open Analytics & Reports Preview",
        "required_permissions": ["view_reports", "manage_candidates", "manage_jobs", "manage_interviews"],
        "requires_super_admin": False,
        "save_api": "GET /api/reports/export",
        "supports_editable_form": False,
        "allowed_statuses": ["draft_generated", "draft_applied", "draft_discarded"],
    },
}


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def wrap_universal_draft(
    *,
    module: str,
    user_id: str,
    data: Dict[str, Any],
    record_id: Optional[int] = None,
    mode: str = "create",
    draft_id: Optional[str] = None,
    action_label: Optional[str] = None,
    target_screen: Optional[str] = None,
    target_form: Optional[str] = None,
    missing_required: Optional[List[str]] = None,
    suggested_fields: Optional[List[str]] = None,
    warnings: Optional[List[str]] = None,
    errors: Optional[List[str]] = None,
    status: str = "draft_generated",
    summary: str = "",
    extra: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    meta = MODULE_REGISTRY.get(module, {})
    now = _now_iso()
    err_list = list(errors or [])
    warn_list = list(warnings or [])
    miss_list = list(missing_required or [])
    envelope: Dict[str, Any] = {
        "draft_id": draft_id or f"draft-{module.replace('_', '-')}-{uuid.uuid4().hex[:10]}",
        "draft_type": meta.get("draft_type") or module,
        "module": module,
        "module_label": meta.get("label") or module,
        "target_screen": target_screen or meta.get("target_screen") or "assistant",
        "target_form": target_form or meta.get("target_form") or "",
        "user_id": user_id,
        "record_id": record_id,
        "action_label": action_label or meta.get("action_label") or "Apply Draft",
        "mode": mode,
        "status": status if status in DRAFT_LIFECYCLE_STATUSES else "draft_generated",
        "created_at": now,
        "updated_at": now,
        "saved": False,
        "requires_human_action": True,
        "missing_required": miss_list,
        "suggested_fields": list(suggested_fields or []),
        "summary": summary,
        "validation": {
            "valid": len(err_list) == 0,
            "errors": err_list,
            "warnings": warn_list,
        },
        "data": data,
    }
    if extra:
        envelope.update(extra)
    return envelope


# -----------------------------------------------------------------------------
# User Role Master Adapter (Existing 15/16 Permissions Only)
# -----------------------------------------------------------------------------


_PERM_KEYWORDS: List[Tuple[Tuple[str, ...], str]] = [
    (("manage user", "users", "create user", "user account"), "manage_users"),
    (("permission", "role master", "manage role"), "manage_permissions"),
    (("job master", "manage job", "create job", "job description"), "manage_jobs"),
    (("screen", "resume", "upload resume", "evaluate candidate", "candidate management"), "manage_candidates"),
    (("shortlist",), "shortlist_candidates"),
    (("workflow", "schedule interview", "assign interview", "interview assignment"), "manage_interviews"),
    (("view assigned", "conduct interview", "assigned interview", "interviewer"), "view_assigned_interviews"),
    (("submit feedback", "give feedback", "interview feedback"), "submit_feedback"),
    (("review feedback", "feedback review"), "review_feedback"),
    (("approve candidate", "approval center", "approve feedback"), "approve_candidates"),
    (("final hiring approval", "approve final"), "approve_final_hiring"),
    (("final hiring", "finalize", "select candidate", "hire candidate"), "finalize_hiring"),
    (("email", "template", "outbox", "communication"), "manage_email_templates"),
    (("setting", "provider setting"), "manage_settings"),
    (("audit log", "audit trail"), "view_audit_logs"),
    (("report", "analytic", "dashboard", "csv"), "view_reports"),
]


def _extract_permissions_from_text(q_clean: str) -> List[str]:
    q_low = (q_clean or "").lower()
    valid_set = set(ALL_PERMISSIONS)
    matched: List[str] = []
    # 1. Exact permission IDs or human labels explicitly mentioned in text
    for pid in ALL_PERMISSIONS:
        if re.search(rf"\b{re.escape(pid)}\b", q_low) or PERMISSION_LABELS.get(pid, "").lower() in q_low:
            if pid not in matched:
                matched.append(pid)
    # If the user explicitly listed permissions by ID/label, do NOT silently add unrelated extra permissions
    if matched:
        return [p for p in ALL_PERMISSIONS if p in set(matched)]
    # 2. Keyword inference (exclude 'user role master' / 'role master' screen name from falsely granting manage_permissions)
    q_kw = re.sub(r"\b(?:user\s+)?role\s+master\b", "", q_low)
    for kws, pid in _PERM_KEYWORDS:
        if pid in valid_set and any(k in q_kw for k in kws):
            if pid not in matched:
                matched.append(pid)
    if "hr" in q_kw and ("coordinator" in q_kw or "executive" in q_kw or "recruiter" in q_kw):
        for pid in ("manage_jobs", "manage_candidates", "shortlist_candidates", "manage_interviews", "review_feedback"):
            if pid in valid_set and pid not in matched:
                matched.append(pid)
    if not matched:
        if "read only" in q_kw or "viewer" in q_kw or "auditor" in q_kw:
            matched = [p for p in ("view_reports", "view_audit_logs") if p in valid_set]
        else:
            matched = [p for p in ("view_assigned_interviews", "submit_feedback") if p in valid_set]
    return [p for p in ALL_PERMISSIONS if p in set(matched)]


def build_role_master_draft(
    cur,
    *,
    q_clean: str,
    user_id: str,
    existing_draft: Optional[Dict[str, Any]] = None,
) -> Tuple[Optional[Dict[str, Any]], str, List[str]]:
    q_low = q_clean.lower()
    role_name = ""
    for pat in (
        r"(?:user\s+)?role\s+master\s+(?:draft\s+)?(?:for|titled|called|named|:|=)\s+[\"']?(?:(?:an|a|the|new|custom)\s+)?([A-Za-z0-9 &/_-]{2,60}?)[\"']?(?=\s*(?:\.|,|\bwith\b|\bthat\b|\bdescription\b|$))",
        r"(?:create|draft|prepare|build|make|generate)\s+(?:(?:an|a|the)\s+)?(?:new\s+)?(?:role\s+master\s+)?role\s+(?:draft\s+)?(?:called|named|for|titled|:|=)\s*[\"']?(?:(?:an|a|the|new|custom)\s+)?([A-Za-z0-9 &/_-]{2,60}?)[\"']?(?=\s*(?:\.|,|\bwith\b|\bthat\b|\bdescription\b|$))",
        r"(?:create|draft|prepare|build|make|generate)\s+(?:(?:an|a|the)\s+)?([A-Za-z0-9 &/_-]{2,50}?)\s+role\b",
        r"role\s+(?:master\s+)?(?:draft\s+)?(?:for|named|called|titled)\s+[\"']?(?:(?:an|a|the|new|custom)\s+)?([A-Za-z0-9 &/_-]{2,60}?)[\"']?(?=\s*(?:\.|,|\bwith\b|\bthat\b|\bdescription\b|$))",
    ):
        m = re.search(pat, q_clean, flags=re.IGNORECASE)
        if m:
            cand = m.group(1).strip(" .,-\"'")
            cand = re.sub(r"^(?:a|an|the|new|custom|for|draft)\s+", "", cand, flags=re.IGNORECASE).strip()
            if cand and cand.lower() not in ("a", "an", "the", "role", "new", "custom", "user", "master", "user role", "user role master", "draft"):
                role_name = cand
                break

    if not role_name and existing_draft:
        role_name = existing_draft.get("role_name") or ""

    if not role_name:
        return None, "What Role Name and permissions should I prepare in User Role Master?", ["Role Name is missing."]

    existing_row = cur.execute(
        "SELECT * FROM role_masters WHERE LOWER(TRIM(role_name)) = LOWER(TRIM(?)) LIMIT 1",
        (role_name,),
    ).fetchone()

    perms = _extract_permissions_from_text(q_clean)
    desc = ""
    m_desc = re.search(r"description\s*(?:is|:|=|to)\s*[\"']?([^\"'\n]{3,300})[\"']?", q_clean, flags=re.IGNORECASE)
    if m_desc:
        desc = m_desc.group(1).strip()
    elif existing_draft and existing_draft.get("description"):
        desc = existing_draft["description"]
    else:
        desc = f"Role for {role_name} with {len(perms)} scoped permission(s) selected from User Role Master."

    data = {
        "role_name": role_name,
        "description": desc,
        "is_active": True,
        "permissions": perms,
    }
    warnings: List[str] = []
    if existing_row:
        warnings.append(f"Role '{existing_row['role_name']}' already exists (ID #{existing_row['id']}). Saving with the same name will be blocked unless editing or renaming.")

    sd = wrap_universal_draft(
        module="role_master",
        user_id=user_id,
        record_id=int(existing_row["id"]) if existing_row else None,
        mode="edit" if existing_row else "create",
        draft_id=(existing_draft or {}).get("draft_id"),
        suggested_fields=["description", "permissions"],
        warnings=warnings,
        summary=f"Role: {role_name} ({len(perms)} permissions) — Draft – Not Saved",
        data=data,
    )
    return sd, f"Prepared a User Role Master draft for '{role_name}' with {len(perms)} permission(s) from the existing system permission catalog (Draft – Not Saved).", []


def update_role_master_draft(
    *,
    q_clean: str,
    active_data: Dict[str, Any],
    user_id: str,
    draft_id: Optional[str] = None,
) -> Tuple[str, Optional[Dict[str, Any]], str, List[str]]:
    working = dict(active_data or {})
    q_low = q_clean.lower()
    valid_set = set(ALL_PERMISSIONS)
    current_perms = [p for p in (working.get("permissions") or []) if p in valid_set]
    changes: List[str] = []

    m_desc = re.search(r"(?:role\s+)?description\s+(?:to|as|=|:)\s*[\"']?([^\"'\n]{3,300})[\"']?", q_clean, flags=re.IGNORECASE)
    if m_desc:
        working["description"] = m_desc.group(1).strip().rstrip(".")
        changes.append("updated role description")
    elif "description" in q_low and any(k in q_low for k in ("update", "improve", "rewrite", "refine", "change")):
        rname_lbl = working.get("role_name") or "Custom Role"
        pcount = len(current_perms)
        working["description"] = f"Authorized ProofHire role for {rname_lbl} covering {pcount} explicitly granted permission(s)."
        changes.append("refined role description")

    m_name = re.search(r"(?:rename\s+role\s+to|role\s+name\s+(?:to|as|=|:))\s*[\"']?([^\"'\n.]{2,80})[\"']?", q_clean, flags=re.IGNORECASE)
    if m_name:
        working["role_name"] = m_name.group(1).strip()
        changes.append(f"renamed role to '{working['role_name']}'")

    if any(k in q_low for k in ("add ", "grant ", "include ")) and "permission" in q_low or any(p in q_low for p in ALL_PERMISSIONS):
        inferred = _extract_permissions_from_text(q_clean)
        if any(k in q_low for k in ("remove ", "revoke ", "drop ")):
            before_n = len(current_perms)
            current_perms = [p for p in current_perms if p not in set(inferred)]
            if len(current_perms) != before_n:
                changes.append(f"removed permission(s)")
        elif any(k in q_low for k in ("add ", "grant ", "include ")):
            added = [p for p in inferred if p not in current_perms]
            current_perms.extend(added)
            if added:
                changes.append(f"added {', '.join(added)}")

    if "inactive" in q_low or "deactivate" in q_low:
        working["is_active"] = False
        changes.append("status set to inactive")
    elif "activate" in q_low:
        working["is_active"] = True
        changes.append("status set to active")

    if not changes:
        return (
            "follow_up_question",
            None,
            "What change should I make to the Role Master draft (for example: 'Change the role description to ...' or 'Add manage_jobs permission')?",
            ["Target Role Master field was unclear."],
        )

    working["permissions"] = [p for p in ALL_PERMISSIONS if p in set(current_perms)]
    sd = wrap_universal_draft(
        module="role_master",
        user_id=user_id,
        draft_id=draft_id,
        status="draft_edited",
        summary=f"Role: {working.get('role_name') or 'Draft Role'} ({len(working['permissions'])} permissions)",
        data=working,
    )
    return (
        "draft_update",
        sd,
        f"Updated User Role Master draft: {', '.join(changes)}. Reflected in Role Master modal (Draft – Not Saved).",
        [],
    )


# -----------------------------------------------------------------------------
# User Management Adapter
# -----------------------------------------------------------------------------


def build_user_management_draft(
    cur,
    *,
    q_clean: str,
    user_id: str,
    existing_draft: Optional[Dict[str, Any]] = None,
) -> Tuple[Optional[Dict[str, Any]], str, List[str]]:
    q_low = q_clean.lower()
    email_m = re.search(r"([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})", q_clean)
    email = email_m.group(1).lower() if email_m else (existing_draft or {}).get("email", "")

    name_m = re.search(
        r"(?:user(?:\s+draft)?\s+(?:for|named|called)?|add|invite)\s+(?:a\s+)?(?:user\s+)?(?:for\s+|named\s+|called\s+)?[\"']?([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2})[\"']?(?=\s*(?:with|email|,|\.|as|\s+[A-Za-z0-9._%+-]+@|$))",
        q_clean,
    )
    full_name = name_m.group(1).strip() if name_m else (existing_draft or {}).get("full_name", "")
    if full_name.lower() in ("user", "new user", "admin", "interviewer"):
        full_name = (existing_draft or {}).get("full_name", "")

    roles_rows = cur.execute("SELECT id, role_key, role_name, is_active FROM role_masters WHERE is_active = 1").fetchall()
    selected_role_key = (existing_draft or {}).get("role") or "interviewer"
    selected_role_id = (existing_draft or {}).get("role_id")
    for rr in roles_rows:
        if rr["role_name"].lower() in q_low or rr["role_key"].lower() in q_low:
            selected_role_key = rr["role_key"]
            selected_role_id = int(rr["id"])
            break

    missing: List[str] = []
    if not full_name:
        missing.append("Full name")
    if not email:
        missing.append("Valid email address")

    data = {
        "full_name": full_name,
        "email": email,
        "role": selected_role_key,
        "role_id": selected_role_id,
        "is_active": True,
    }
    sd = wrap_universal_draft(
        module="user_management",
        user_id=user_id,
        draft_id=(existing_draft or {}).get("draft_id"),
        missing_required=missing,
        warnings=["Identity email & password reset remain managed via Supabase Auth; verify before saving."] + (
            [f"Missing required field(s): {', '.join(missing)} (never fabricated)."] if missing else []
        ),
        summary=f"User: {full_name or 'New User'} ({selected_role_key}) — Draft – Not Saved",
        data=data,
    )
    ans = (
        f"Prepared an editable User Management draft ({full_name or 'enter name'}, {email or 'enter email'}, role: {selected_role_key}). "
        "Review and complete any blank required fields before clicking Save."
    )
    return sd, ans, missing


def update_user_management_draft(
    cur,
    *,
    q_clean: str,
    active_data: Dict[str, Any],
    user_id: str,
    draft_id: Optional[str] = None,
) -> Tuple[str, Optional[Dict[str, Any]], str, List[str]]:
    working = dict(active_data or {})
    q_low = q_clean.lower()
    changes: List[str] = []

    roles_rows = cur.execute("SELECT id, role_key, role_name FROM role_masters WHERE is_active = 1").fetchall()
    for rr in roles_rows:
        if rr["role_name"].lower() in q_low or rr["role_key"].lower() in q_low:
            working["role"] = rr["role_key"]
            working["role_id"] = int(rr["id"])
            changes.append(f"role set to '{rr['role_name']}'")
            break

    email_m = re.search(r"([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})", q_clean)
    if email_m:
        working["email"] = email_m.group(1).lower()
        changes.append(f"email set to '{working['email']}'")

    m_name = re.search(r"(?:name|user name)\s+(?:to|as|=|:)\s*[\"']?([^\"'\n.]{2,80})[\"']?", q_clean, flags=re.IGNORECASE)
    if m_name:
        working["full_name"] = m_name.group(1).strip()
        changes.append(f"name set to '{working['full_name']}'")

    if not changes:
        return "follow_up_question", None, "Which user field should I update (full name, email, or active role)?", ["User field not specified."]

    sd = wrap_universal_draft(
        module="user_management",
        user_id=user_id,
        draft_id=draft_id,
        status="draft_edited",
        summary=f"User: {working.get('full_name') or working.get('email') or 'Draft User'} ({working.get('role')})",
        data=working,
    )
    return "draft_update", sd, f"Updated User Management draft: {', '.join(changes)} (Draft – Not Saved).", []


# -----------------------------------------------------------------------------
# Interview Assignment & Scheduling Adapter
# -----------------------------------------------------------------------------


def build_interview_assignment_draft(
    cur,
    *,
    q_clean: str,
    user_id: str,
    selected_job: Optional[Dict[str, Any]] = None,
    candidate_ctx: Optional[Dict[str, Any]] = None,
    resolved_cands: Optional[List[Any]] = None,
) -> Tuple[Optional[Dict[str, Any]], str, List[str]]:
    q_low = q_clean.lower()

    # Resolve real Job Master
    target_jm = selected_job
    if not target_jm:
        j_rows = cur.execute("SELECT id, job_title FROM job_masters WHERE status = 'active' AND user_id IS NOT NULL ORDER BY id DESC").fetchall()
        for jr in j_rows:
            if jr["job_title"] and jr["job_title"].lower() in q_low:
                target_jm = {"id": int(jr["id"]), "job_title": jr["job_title"]}
                break

    # Resolve real Candidate
    cand_id = (candidate_ctx or {}).get("id")
    cand_name = (candidate_ctx or {}).get("name") or ""
    if not cand_id and resolved_cands:
        cand_id = int(resolved_cands[0]["id"])
        cand_name = resolved_cands[0]["name"]
        if not target_jm and resolved_cands[0]["job_master_id"]:
            jm_r = cur.execute("SELECT id, job_title FROM job_masters WHERE id = ?", (resolved_cands[0]["job_master_id"],)).fetchone()
            if jm_r:
                target_jm = {"id": int(jm_r["id"]), "job_title": jm_r["job_title"]}

    if not target_jm and cand_id:
        c_row = cur.execute("SELECT job_master_id, job_title_snapshot FROM candidates WHERE id = ?", (cand_id,)).fetchone()
        if c_row and c_row["job_master_id"]:
            jm_r = cur.execute("SELECT id, job_title FROM job_masters WHERE id = ?", (c_row["job_master_id"],)).fetchone()
            if jm_r:
                target_jm = {"id": int(jm_r["id"]), "job_title": jm_r["job_title"]}

    # Resolve real Workflow & Round
    wf_id: Optional[int] = None
    seq_order: int = 1
    dur_mins: int = 45
    round_name: str = ""
    if target_jm:
        wf_row = cur.execute(
            "SELECT id, name FROM interview_workflows WHERE job_master_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1",
            (int(target_jm["id"]),),
        ).fetchone()
        if wf_row:
            wf_id = int(wf_row["id"])
            rds = cur.execute(
                "SELECT sequence_order, round_name, duration_minutes FROM workflow_rounds WHERE workflow_id = ? ORDER BY sequence_order ASC",
                (wf_id,),
            ).fetchall()
            if rds:
                chosen_rd = rds[0]
                m_rnum = re.search(r"round\s*(\d+)", q_low)
                if m_rnum:
                    rnum = int(m_rnum.group(1))
                    for r in rds:
                        if int(r["sequence_order"]) == rnum:
                            chosen_rd = r
                            break
                seq_order = int(chosen_rd["sequence_order"])
                dur_mins = int(chosen_rd["duration_minutes"] or 45)
                round_name = chosen_rd["round_name"] or ""

    # Resolve real active Interviewer(s)
    iv_ids: List[str] = []
    iv_names: List[str] = []
    u_rows = cur.execute(
        "SELECT supabase_user_id, full_name, email, role FROM app_users WHERE is_active = 1 AND supabase_user_id IS NOT NULL"
    ).fetchall()
    for ur in u_rows:
        fn = (ur["full_name"] or "").strip()
        if fn and fn.lower() in q_low:
            iv_ids.append(ur["supabase_user_id"])
            iv_names.append(fn)

    date_m = re.search(r"\b(\d{4}-\d{2}-\d{2})\b", q_clean)
    time_m = re.search(r"\b(\d{1,2}:\d{2})\b", q_clean)
    mode_val = "In-Person" if ("in-person" in q_low or "in person" in q_low or "onsite" in q_low) else ("Phone" if "phone" in q_low else "Online")

    missing: List[str] = []
    if not target_jm:
        missing.append("Saved Job Master selection")
    if not cand_id:
        missing.append("Associated candidate selection")
    if not wf_id:
        missing.append("Active saved interview workflow for the job")
    if not iv_ids:
        missing.append("Authorized interviewer selection")
    if not date_m:
        missing.append("Interview date (YYYY-MM-DD)")
    if not time_m:
        missing.append("Start time (HH:MM)")

    data = {
        "job_master_id": str(target_jm["id"]) if target_jm else "",
        "job_title": target_jm["job_title"] if target_jm else "",
        "candidate_id": str(cand_id) if cand_id else "",
        "candidate_name": cand_name,
        "workflow_id": str(wf_id) if wf_id else "",
        "sequence_order": str(seq_order),
        "round_name": round_name,
        "interviewer_user_ids": iv_ids,
        "interviewer_names": iv_names,
        "interview_date": date_m.group(1) if date_m else "",
        "start_time": time_m.group(1).zfill(5) if time_m else "",
        "duration_minutes": str(dur_mins),
        "timezone_name": "UTC",
        "interview_mode": mode_val,
        "meeting_location": "",
        "additional_instructions": "",
        "notes": f"Prepared via Assistant for {cand_name or 'candidate'}" if cand_name else "",
    }
    sd = wrap_universal_draft(
        module="interview_assignments",
        user_id=user_id,
        record_id=int(cand_id) if cand_id else None,
        missing_required=missing,
        suggested_fields=["interview_mode", "duration_minutes"],
        warnings=[f"Please complete missing fields before saving: {', '.join(missing)}"] if missing else [],
        summary=f"Assignment Draft: {cand_name or 'Select Candidate'} · {target_jm['job_title'] if target_jm else 'Select Job'} ({mode_val})",
        data=data,
    )
    ans = (
        f"Prepared an Interview Assignment draft"
        + (f" for {cand_name}" if cand_name else "")
        + (f" ({target_jm['job_title']}, Round {seq_order}: {round_name})" if target_jm else "")
        + ". Missing fields were left blank for your manual selection before saving."
    )
    return sd, ans, missing


def update_interview_assignment_draft(
    cur,
    *,
    q_clean: str,
    active_data: Dict[str, Any],
    user_id: str,
    draft_id: Optional[str] = None,
) -> Tuple[str, Optional[Dict[str, Any]], str, List[str]]:
    working = dict(active_data or {})
    q_low = q_clean.lower()
    changes: List[str] = []

    u_rows = cur.execute(
        "SELECT supabase_user_id, full_name, email FROM app_users WHERE is_active = 1 AND supabase_user_id IS NOT NULL"
    ).fetchall()
    for ur in u_rows:
        fn = (ur["full_name"] or "").strip()
        em = (ur["email"] or "").strip().lower()
        if (fn and fn.lower() in q_low) or (em and em in q_low):
            working["interviewer_user_ids"] = [ur["supabase_user_id"]]
            working["interviewer_names"] = [fn or em]
            changes.append(f"interviewer updated to {fn or em}")
            break

    if "in-person" in q_low or "in person" in q_low or "onsite" in q_low:
        working["interview_mode"] = "In-Person"
        changes.append("mode set to In-Person")
    elif "phone" in q_low:
        working["interview_mode"] = "Phone"
        changes.append("mode set to Phone")
    elif "online" in q_low or "video" in q_low or "remote" in q_low:
        working["interview_mode"] = "Online"
        changes.append("mode set to Online")

    date_m = re.search(r"\b(\d{4}-\d{2}-\d{2})\b", q_clean)
    if date_m:
        working["interview_date"] = date_m.group(1)
        changes.append(f"date set to {working['interview_date']}")

    time_m = re.search(r"\b(\d{1,2}:\d{2})\b", q_clean)
    if time_m:
        working["start_time"] = time_m.group(1).zfill(5)
        changes.append(f"time set to {working['start_time']}")

    m_loc = re.search(r"(?:location|link|url)\s+(?:to|as|=|:)\s*[\"']?([^\"'\n]{3,200})[\"']?", q_clean, flags=re.IGNORECASE)
    if m_loc:
        working["meeting_location"] = m_loc.group(1).strip()
        changes.append("meeting location updated")

    if not changes:
        return "follow_up_question", None, "Which active interviewer, date, time, or interview mode should I update on the assignment draft?", ["Assignment update parameter unclear."]

    sd = wrap_universal_draft(
        module="interview_assignments",
        user_id=user_id,
        draft_id=draft_id,
        status="draft_edited",
        summary=f"Assignment Draft: {working.get('candidate_name') or 'Candidate'} · {', '.join(working.get('interviewer_names') or ['Select Interviewer'])}",
        data=working,
    )
    return "draft_update", sd, f"Updated Interview Assignment draft: {', '.join(changes)}. Reflected in Interview Assignment form (Draft – Not Saved).", []


# -----------------------------------------------------------------------------
# Interview Questions / Conduct Interview Prep Notes Adapter
# -----------------------------------------------------------------------------


def _question_norm_key(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", str(text or "").lower()).strip()


def normalize_question_item(q: Any, idx: int = 0) -> Optional[Dict[str, Any]]:
    if isinstance(q, str):
        q_txt = q.strip()
        if not q_txt:
            return None
        return {
            "id": f"q-{idx + 1}",
            "question": q_txt,
            "category": "Role Competency",
            "source": "assistant",
            "asked": False,
            "note": "",
            "candidate_answer": "",
            "strong_answer_guide": "",
        }
    if isinstance(q, dict):
        q_txt = str(q.get("question") or q.get("text") or "").strip()
        if not q_txt:
            return None
        return {
            "id": str(q.get("id") or f"q-{idx + 1}"),
            "question": q_txt,
            "category": str(q.get("category") or "Role Competency").strip(),
            "source": str(q.get("source") or "assistant").strip(),
            "asked": bool(q.get("asked", False)),
            "note": str(q.get("note") or ""),
            "candidate_answer": str(q.get("candidate_answer") or ""),
            "strong_answer_guide": str(q.get("strong_answer_guide") or ""),
        }
    return None


def normalize_conduct_notes(raw: Any) -> Dict[str, str]:
    obj = raw if isinstance(raw, dict) else {}
    return {
        "candidate_answers": str(obj.get("candidate_answers") or ""),
        "observations": str(obj.get("observations") or ""),
        "strengths": str(obj.get("strengths") or ""),
        "weaknesses": str(obj.get("weaknesses") or ""),
        "concerns": str(obj.get("concerns") or ""),
        "follow_up_notes": str(obj.get("follow_up_notes") or ""),
    }


def format_questions_prep_notes(
    *,
    existing_notes: str = "",
    cand_name: str = "Candidate",
    round_name: str = "Interview Round",
    question_items: Optional[List[Dict[str, Any]]] = None,
) -> str:
    items = question_items or []
    if not items:
        return existing_notes or ""
    formatted_q_block = "\n".join(
        f"{idx + 1}. [{it.get('category') or 'General'}] {it.get('question')}"
        for idx, it in enumerate(items)
    )
    base_clean = (existing_notes or "").strip()
    if not base_clean or "Suggested Questions" in base_clean:
        return f"Suggested Questions for {cand_name} ({round_name}):\n{formatted_q_block}"
    return f"{base_clean}\n\nSuggested Questions for {cand_name} ({round_name}):\n{formatted_q_block}"


def build_interview_questions_draft(
    cur,
    *,
    q_clean: str,
    user_id: str,
    target_cand_id: Optional[int],
    cand_name: str,
    round_id: Optional[int],
    questions: List[Any],
    module_name: str = "interview_questions",
    conduct_notes: Optional[Dict[str, Any]] = None,
    existing_question_items: Optional[List[Dict[str, Any]]] = None,
    append_mode: bool = False,
    draft_id: Optional[str] = None,
    status: str = "draft_generated",
    extra_warnings: Optional[List[str]] = None,
) -> Dict[str, Any]:
    existing_notes = ""
    existing_cd: Dict[str, Any] = {}
    round_name = "Interview Round"
    job_title = ""
    if round_id:
        rd_row = cur.execute(
            """
            SELECT cir.round_name, COALESCE(jm.job_title, cip.job_title_snapshot, '') AS job_title,
                   COALESCE(ipn.notes, '') AS preparation_notes,
                   COALESCE(ipn.conduct_data_json, '{}') AS conduct_data_json
              FROM candidate_interview_rounds cir
              LEFT JOIN candidate_interview_processes cip ON cip.id = cir.process_id
              LEFT JOIN job_masters jm ON jm.id = cir.job_master_id
              LEFT JOIN interviewer_preparation_notes ipn ON ipn.interview_round_id = cir.id AND ipn.author_user_id = ?
             WHERE cir.id = ?
             LIMIT 1
            """,
            (user_id, int(round_id)),
        ).fetchone()
        if rd_row:
            round_name = rd_row["round_name"] or round_name
            job_title = rd_row["job_title"] or ""
            existing_notes = rd_row["preparation_notes"] or ""
            try:
                existing_cd = json.loads(rd_row["conduct_data_json"] or "{}") or {}
            except Exception:
                existing_cd = {}

    merged_items: List[Dict[str, Any]] = []
    seen_keys: set = set()

    if append_mode:
        seed_existing = existing_question_items if existing_question_items is not None else (existing_cd.get("questions") or [])
        for idx, eq in enumerate(seed_existing):
            norm = normalize_question_item(eq, idx=len(merged_items))
            if norm:
                k = _question_norm_key(norm["question"])
                if k and k not in seen_keys:
                    seen_keys.add(k)
                    merged_items.append(norm)

    for raw_q in questions or []:
        norm = normalize_question_item(raw_q, idx=len(merged_items))
        if norm:
            k = _question_norm_key(norm["question"])
            if k and k not in seen_keys:
                seen_keys.add(k)
                norm["id"] = f"q-{len(merged_items) + 1}-{abs(hash(k)) % 10000}"
                merged_items.append(norm)

    flat_questions = [it["question"] for it in merged_items]
    norm_cn = normalize_conduct_notes(
        conduct_notes if conduct_notes is not None else existing_cd.get("conduct_notes")
    )
    notes_text = format_questions_prep_notes(
        existing_notes=existing_notes,
        cand_name=cand_name,
        round_name=round_name,
        question_items=merged_items,
    )

    warnings: List[str] = list(extra_warnings or [])
    if not round_id:
        warnings.append("No interview round is assigned yet; open an assigned round to save prep notes.")

    return wrap_universal_draft(
        module=module_name,
        user_id=user_id,
        record_id=int(round_id) if round_id else (int(target_cand_id) if target_cand_id else None),
        draft_id=draft_id,
        status=status,
        suggested_fields=["notes", "questions", "question_items"],
        warnings=warnings,
        summary=f"{cand_name} · {round_name} ({len(merged_items)} questions)",
        data={
            "round_id": int(round_id) if round_id else None,
            "candidate_id": int(target_cand_id) if target_cand_id else None,
            "candidate_name": cand_name,
            "round_name": round_name,
            "job_title": job_title,
            "questions": flat_questions,
            "question_items": merged_items,
            "conduct_notes": norm_cn,
            "notes": notes_text,
        },
    )


def extract_question_index(q_low: str, total: int) -> Optional[int]:
    if total <= 0:
        return None
    m_num = re.search(r"(?:question|q)\s*#?\s*(\d+)\b", q_low)
    if m_num:
        idx = int(m_num.group(1)) - 1
        if 0 <= idx < total:
            return idx
    for word, pos in (
        ("first", 0), ("1st", 0),
        ("second", 1), ("2nd", 1),
        ("third", 2), ("3rd", 2),
        ("fourth", 3), ("4th", 3),
        ("fifth", 4), ("5th", 4),
    ):
        if re.search(rf"\b{word}\b", q_low) and 0 <= pos < total:
            return pos
    return None


def update_conduct_interview_draft(
    *,
    q_clean: str,
    active_data: Dict[str, Any],
    user_id: str,
    module_name: str = "conduct_interview",
    draft_id: Optional[str] = None,
    rewritten_question_text: Optional[str] = None,
    strong_answer_guide_text: Optional[str] = None,
    target_idx_override: Optional[int] = None,
) -> Tuple[str, Optional[Dict[str, Any]], str, List[str]]:
    working = dict(active_data or {})
    raw_items = working.get("question_items")
    if not isinstance(raw_items, list) or not raw_items:
        raw_items = working.get("questions") or []
    items: List[Dict[str, Any]] = []
    for i, rq in enumerate(raw_items):
        norm = normalize_question_item(rq, idx=i)
        if norm:
            items.append(norm)

    cn = normalize_conduct_notes(working.get("conduct_notes"))
    q_low = q_clean.lower()
    target_idx = target_idx_override if target_idx_override is not None else extract_question_index(q_low, len(items))
    changes: List[str] = []

    def _append_field(field_key: str, text_val: str):
        val = text_val.strip()
        if not val:
            return
        prev = cn.get(field_key, "").strip()
        cn[field_key] = f"{prev}\n- {val}" if prev else val

    # 1. Strong answer guide update (AI Guidance — never touches candidate_answer!)
    if strong_answer_guide_text:
        if items:
            idx = target_idx if target_idx is not None else 0
            items[idx]["strong_answer_guide"] = strong_answer_guide_text.strip()
            changes.append(f"added strong-answer rubric guide for Question {idx + 1} (AI guidance, separate from candidate responses)")
        else:
            changes.append("generated strong-answer demonstration criteria")

    # 2. Simplify or improve an existing question
    if rewritten_question_text and items:
        idx = target_idx if target_idx is not None else (len(items) - 1)
        items[idx]["question"] = rewritten_question_text.strip()
        changes.append(f"updated Question {idx + 1}")

    # 3. Record candidate answer (strictly human input)
    m_ans = re.search(
        r"(?:record\s+|add\s+|save\s+|log\s+)?(?:candidate\s*(?:answer|response)|candidate\s+said)\s*(?:for\s+(?:question|q)\s*#?\d+)?\s*(?:is|was|:|=|-)?\s*[\"']?([^\n]{3,2000})[\"']?",
        q_clean,
        flags=re.IGNORECASE,
    )
    if m_ans and not strong_answer_guide_text and not rewritten_question_text:
        ans_val = m_ans.group(1).strip().strip('"').strip("'")
        if ans_val:
            if target_idx is not None and 0 <= target_idx < len(items):
                prev_qa = items[target_idx].get("candidate_answer", "").strip()
                items[target_idx]["candidate_answer"] = f"{prev_qa}\n{ans_val}".strip() if prev_qa else ans_val
                items[target_idx]["asked"] = True
                changes.append(f"recorded candidate answer on Question {target_idx + 1}")
            else:
                _append_field("candidate_answers", ans_val)
                changes.append("recorded candidate answer in Conduct Notes")

    # 4. Per-question note or general interviewer observation / strength / weakness / concern / follow-up note
    m_q_note = re.search(
        r"(?:note\s+for\s+(?:question|q)\s*#?\d+|(?:question|q)\s*#?\d+\s+note)\s*(?:is|:|=|-)?\s*[\"']?([^\n]{2,1500})[\"']?",
        q_clean,
        flags=re.IGNORECASE,
    )
    if m_q_note and target_idx is not None and 0 <= target_idx < len(items):
        note_val = m_q_note.group(1).strip().strip('"').strip("'")
        prev_n = items[target_idx].get("note", "").strip()
        items[target_idx]["note"] = f"{prev_n}\n{note_val}".strip() if prev_n else note_val
        changes.append(f"added note to Question {target_idx + 1}")

    for pattern, fk, label in (
        (r"(?:record\s+|add\s+|log\s+)?(?:interviewer\s+)?observations?\s*(?:is|are|:|=|-)?\s*[\"']?([^\n]{3,1500})[\"']?", "observations", "interviewer observations"),
        (r"(?:record\s+|add\s+|log\s+)?(?:candidate\s+)?strengths?\s*(?:is|are|:|=|-)?\s*[\"']?([^\n]{3,1500})[\"']?", "strengths", "strengths"),
        (r"(?:record\s+|add\s+|log\s+)?(?:candidate\s+)?(?:weakness(?:es)?|areas?\s+of\s+improvement|gaps?)\s*(?:is|are|:|=|-)?\s*[\"']?([^\n]{3,1500})[\"']?", "weaknesses", "weaknesses"),
        (r"(?:record\s+|add\s+|log\s+)?(?:concerns?|risks?)\s*(?:is|are|:|=|-)?\s*[\"']?([^\n]{3,1500})[\"']?", "concerns", "concerns"),
        (r"(?:record\s+|add\s+|log\s+)?follow[\s-]+up\s+notes?\s*(?:is|are|:|=|-)?\s*[\"']?([^\n]{3,1500})[\"']?", "follow_up_notes", "follow-up notes"),
    ):
        if fk == "concerns" and "strong answer" in q_low:
            continue
        m_f = re.search(pattern, q_clean, flags=re.IGNORECASE)
        if m_f:
            f_val = m_f.group(1).strip().strip('"').strip("'")
            if f_val and len(f_val) >= 3:
                _append_field(fk, f_val)
                changes.append(f"recorded {label}")

    # 5. Mark question asked
    if ("mark" in q_low and "asked" in q_low) and target_idx is not None and 0 <= target_idx < len(items):
        unmark = "unmark" in q_low or "not asked" in q_low
        items[target_idx]["asked"] = not unmark
        changes.append(f"marked Question {target_idx + 1} as {'not asked' if unmark else 'asked'}")

    # 6. Remove question N
    if any(k in q_low for k in ("remove question", "delete question")) and target_idx is not None and 0 <= target_idx < len(items):
        removed = items.pop(target_idx)
        changes.append(f"removed Question {target_idx + 1} ('{removed['question'][:45]}...')")

    # 7. Move question N up/down
    if "move" in q_low and target_idx is not None and 0 <= target_idx < len(items):
        if "up" in q_low and target_idx > 0:
            items[target_idx - 1], items[target_idx] = items[target_idx], items[target_idx - 1]
            changes.append(f"moved Question {target_idx + 1} up to position {target_idx}")
        elif "down" in q_low and target_idx < len(items) - 1:
            items[target_idx + 1], items[target_idx] = items[target_idx], items[target_idx + 1]
            changes.append(f"moved Question {target_idx + 1} down to position {target_idx + 2}")

    # 8. Add custom question
    m_custom = re.search(
        r"(?:add\s+(?:a\s+)?(?:custom\s+)?question)\s*(?::|=|-|to\s+ask)?\s*[\"']?([^\n]{5,500})[\"']?",
        q_clean,
        flags=re.IGNORECASE,
    )
    if m_custom and not rewritten_question_text and not strong_answer_guide_text:
        cq = m_custom.group(1).strip().strip('"').strip("'")
        if cq and _question_norm_key(cq) not in {_question_norm_key(it["question"]) for it in items}:
            items.append({
                "id": f"q-custom-{len(items) + 1}",
                "question": cq,
                "category": "Custom Question",
                "source": "manual",
                "asked": False,
                "note": "",
                "candidate_answer": "",
                "strong_answer_guide": "",
            })
            changes.append("added custom question")

    if not changes:
        return (
            "follow_up_question",
            None,
            "Tell me which question to simplify/improve/mark asked, or share the candidate answer or interviewer observation you want recorded.",
            ["Specific conduct action or question number was not detected."],
        )

    cand_name = working.get("candidate_name") or "Candidate"
    round_name = working.get("round_name") or "Interview Round"
    notes_text = format_questions_prep_notes(
        existing_notes=working.get("notes") or "",
        cand_name=cand_name,
        round_name=round_name,
        question_items=items,
    )
    working["question_items"] = items
    working["questions"] = [it["question"] for it in items]
    working["conduct_notes"] = cn
    working["notes"] = notes_text

    sd = wrap_universal_draft(
        module=module_name if module_name in ("conduct_interview", "interview_questions") else "conduct_interview",
        user_id=user_id,
        record_id=working.get("round_id") or working.get("candidate_id"),
        draft_id=draft_id,
        status="draft_edited",
        suggested_fields=["questions", "question_items", "conduct_notes", "notes"],
        summary=f"{cand_name} · {round_name} ({len(items)} questions)",
        data=working,
    )
    return (
        "draft_update",
        sd,
        f"Updated Conduct Interview draft ({'; '.join(changes)}). Review in the Conduct Interview workspace and save manually when ready.",
        [],
    )


# -----------------------------------------------------------------------------
# Interview Feedback Adapter (Never invents ratings or observations)
# -----------------------------------------------------------------------------


_WORD_TO_RATING = {
    "one": 1, "1": 1, "poor": 1,
    "two": 2, "2": 2, "below expectations": 2,
    "three": 3, "3": 3, "meets expectations": 3,
    "four": 4, "4": 4,
    "five": 5, "5": 5, "excellent": 5,
}


def _parse_rating_token(raw_tok: str) -> Optional[int]:
    t = str(raw_tok or "").strip().lower()
    if t in _WORD_TO_RATING:
        return _WORD_TO_RATING[t]
    if t.isdigit():
        val = int(t)
        return val
    return None


def _append_feedback_text(existing: str, addition: str, *, replace: bool = False) -> str:
    add = str(addition or "").strip().rstrip(".")
    if not add:
        return existing or ""
    if add and not add.endswith((".", "!", "?")):
        add = f"{add}."
    curr = str(existing or "").strip()
    if replace or not curr:
        return add
    if add.lower().rstrip(".") in curr.lower():
        return curr
    return f"{curr}\n{add}".strip()


def compute_feedback_completeness(
    data: Dict[str, Any],
    *,
    decision_mandatory: bool = True,
    written_feedback_mandatory: bool = True,
    scoring_enabled: bool = False,
    min_passing_score: Optional[float] = None,
    llm_follow_ups: Optional[List[str]] = None,
) -> Dict[str, Any]:
    missing_mandatory: List[str] = []
    missing_optional: List[str] = []
    follow_ups: List[str] = list(llm_follow_ups or [])

    if decision_mandatory and not str(data.get("decision") or "").strip():
        missing_mandatory.append("Overall Interview Decision (Pass / Fail / Hold / Needs Further Review)")

    written_fields = [
        data.get("key_strengths"),
        data.get("areas_of_improvement"),
        data.get("technical_observations"),
        data.get("communication_observations"),
        data.get("experience_observations"),
        data.get("additional_comments"),
    ]
    if written_feedback_mandatory and not any(str(v or "").strip() for v in written_fields):
        missing_mandatory.append("Written evaluation comments (strengths, improvements, or observations)")

    rated_vals = [
        data.get(k)
        for k in ("overall_rating", "technical_rating", "communication_rating", "problem_solving_rating", "experience_rating", "professionalism_rating")
        if isinstance(data.get(k), int)
    ]
    if scoring_enabled and not rated_vals:
        missing_mandatory.append("Numerical rating (1–5) required because scoring is enabled for this round")

    rating_labels = [
        ("overall_rating", "Overall Rating"),
        ("technical_rating", "Technical / Role-Specific Rating"),
        ("problem_solving_rating", "Problem-Solving Rating"),
        ("communication_rating", "Communication Rating"),
        ("experience_rating", "Relevant Experience Rating"),
        ("professionalism_rating", "Professionalism Rating"),
    ]
    for rk, rlbl in rating_labels:
        if data.get(rk) is None:
            missing_optional.append(rlbl)
    if not str(data.get("recommended_next_steps") or "").strip():
        missing_optional.append("Recommended Next Steps (Optional)")

    # Generate targeted, helpful follow-up prompts without forcing optional fields
    strengths_txt = str(data.get("key_strengths") or "").strip()
    tech_txt = str(data.get("technical_observations") or "").strip()
    comm_txt = str(data.get("communication_observations") or "").strip()
    decision_txt = str(data.get("decision") or "").strip()

    if strengths_txt and len(strengths_txt.split()) <= 10 and not any(k in tech_txt.lower() for k in ("example", "project", "designed", "built", "explained")):
        q_ex = "You noted strong technical skills. Can you provide one specific example or observation from the interview?"
        if q_ex not in follow_ups:
            follow_ups.append(q_ex)

    if comm_txt and len(comm_txt.split()) <= 6:
        q_comm = "You mentioned communication briefly. Would you like to add a detailed communication observation (optional)?"
        if q_comm not in follow_ups:
            follow_ups.append(q_comm)

    if data.get("problem_solving_rating") is None:
        q_ps = "You have not provided a problem-solving rating yet. Would you like to add one (1–5) or skip?"
        if q_ps not in follow_ups:
            follow_ups.append(q_ps)

    if decision_txt:
        q_dec = f"You recommended '{decision_txt}'. Please review the Feedback Form and confirm this decision manually before submitting."
        if q_dec not in follow_ups:
            follow_ups.append(q_dec)
    elif decision_mandatory:
        follow_ups.append("What Final Round Decision would you like to recommend (Pass, Fail, Hold, or Needs Further Review)?")

    return {
        "missing_mandatory_fields": missing_mandatory,
        "missing_optional_fields": missing_optional,
        "follow_up_questions": follow_ups[:4],
    }


def extract_conversational_feedback_updates(
    q_clean: str,
    *,
    allowed_decisions: Optional[List[str]] = None,
) -> Dict[str, Any]:
    """Deterministically extract explicitly interviewer-stated ratings, decision, strengths, improvements, and observations."""
    q_low = (q_clean or "").lower()
    updates: Dict[str, Any] = {}
    errors: List[str] = []
    updated_labels: List[str] = []
    replace_fields: set = set()

    # 1. Explicit numeric ratings (1–5) — validate invalid ratings like 6/10 cleanly
    rating_patterns = [
        ("overall_rating", "Overall Rating", r"(?:overall|holistic)\s+(?:skills?\s+)?rating\s*(?:is|to|as|=|:|of)?\s*(\d+|one|two|three|four|five)\b(?:\s*/\s*5|\s+out\s+of\s+5)?"),
        ("technical_rating", "Technical Rating", r"(?:technical|tech|technical\s+skills?|role[\s-]+specific)\s+rating\s*(?:is|to|as|=|:|of)?\s*(\d+|one|two|three|four|five)\b(?:\s*/\s*5|\s+out\s+of\s+5)?"),
        ("communication_rating", "Communication Rating", r"(?:communication|comm)\s+(?:skills?\s+)?rating\s*(?:is|to|as|=|:|of)?\s*(\d+|one|two|three|four|five)\b(?:\s*/\s*5|\s+out\s+of\s+5)?"),
        ("problem_solving_rating", "Problem-Solving Rating", r"(?:problem[\s-]+solving|analytical)\s+(?:skills?\s+)?rating\s*(?:is|to|as|=|:|of)?\s*(\d+|one|two|three|four|five)\b(?:\s*/\s*5|\s+out\s+of\s+5)?"),
        ("experience_rating", "Experience Rating", r"(?:relevant\s+)?experience\s+rating\s*(?:is|to|as|=|:|of)?\s*(\d+|one|two|three|four|five)\b(?:\s*/\s*5|\s+out\s+of\s+5)?"),
        ("professionalism_rating", "Professionalism Rating", r"professionalism\s+rating\s*(?:is|to|as|=|:|of)?\s*(\d+|one|two|three|four|five)\b(?:\s*/\s*5|\s+out\s+of\s+5)?"),
    ]
    for rkey, rlbl, pat in rating_patterns:
        m = re.search(pat, q_clean, flags=re.IGNORECASE)
        if m:
            val = _parse_rating_token(m.group(1))
            if val is None or val < 1 or val > 5:
                errors.append(f"{rlbl} must be between 1 and 5 (got '{m.group(1)}').")
            else:
                updates[rkey] = val
                updated_labels.append(f"{rlbl}: {val}/5")

    # Also catch "give 4 out of 5 on communication" style
    m_give = re.search(
        r"\b(\d+)\s*(?:/\s*5|out\s+of\s+5)\s+(?:on|for)\s+(overall|technical|communication|problem[\s-]+solving|experience|professionalism)\b",
        q_clean,
        flags=re.IGNORECASE,
    )
    if m_give:
        val = int(m_give.group(1))
        dim = m_give.group(2).lower().replace("-", " ")
        dim_map = {
            "overall": ("overall_rating", "Overall Rating"),
            "technical": ("technical_rating", "Technical Rating"),
            "communication": ("communication_rating", "Communication Rating"),
            "problem solving": ("problem_solving_rating", "Problem-Solving Rating"),
            "experience": ("experience_rating", "Experience Rating"),
            "professionalism": ("professionalism_rating", "Professionalism Rating"),
        }
        rk, rlbl = dim_map[dim]
        if val < 1 or val > 5:
            errors.append(f"{rlbl} must be between 1 and 5.")
        elif rk not in updates:
            updates[rk] = val
            updated_labels.append(f"{rlbl}: {val}/5")

    # 2. Explicit decision recommendation
    allowed = allowed_decisions or ["Pass", "Fail", "Hold", "Needs Further Review"]
    dec_candidates = (
        ("Needs Further Review", r"\b(?:recommend|decision|set\s+decision(?:\s+to)?|i\s+recommend|verdict|status|overall(?:,)?\s+i?\s*recommend)\b[^.\n]{0,35}\bneeds?\s+further\s+review\b|\bneeds?\s+further\s+review\b"),
        ("Pass", r"\b(?:recommend|decision(?:\s+(?:is|to|as))?|verdict(?:\s+(?:is|to|as))?|suggest)\b[^.\n]{0,35}\bpass\b"),
        ("Fail", r"\b(?:recommend|decision(?:\s+(?:is|to|as))?|verdict(?:\s+(?:is|to|as))?|suggest)\b[^.\n]{0,35}\bfail\b"),
        ("Hold", r"\b(?:recommend|decision(?:\s+(?:is|to|as))?|verdict(?:\s+(?:is|to|as))?|suggest|put\s+on)\b[^.\n]{0,35}\bhold\b"),
    )
    for dec_lbl, d_pat in dec_candidates:
        if dec_lbl in allowed and re.search(d_pat, q_low, flags=re.IGNORECASE):
            updates["decision"] = dec_lbl
            updated_labels.append(f"Decision: {dec_lbl}")
            break

    # 3. Recommended next steps
    for next_opt in ("Proceed to Next Round", "Do Not Proceed", "Keep on Hold", "Additional Evaluation Required"):
        if next_opt.lower() in q_low:
            updates["recommended_next_steps"] = next_opt
            updated_labels.append(f"Recommended Next Steps: {next_opt}")
            break

    # 4. Explicit targeted field updates ("add that the candidate explained technical concepts clearly", etc.)
    m_comm_obs = re.search(
        r"(?:add|update|set)\s+communication\s+(?:feedback|observation|notes?|comments?)?\s*(?:to|as|:|=|-)?\s*[\"']?([^\"'\n]{4,400})[\"']?",
        q_clean,
        flags=re.IGNORECASE,
    )
    if m_comm_obs and "rating" not in m_comm_obs.group(0).lower().split()[:3]:
        val = m_comm_obs.group(1).strip()
        if val:
            updates["communication_observations"] = val
            if any(k in q_low for k in ("change communication observation", "set communication observation", "replace communication")):
                replace_fields.add("communication_observations")
            updated_labels.append("Communication Observations")

    m_tech_obs = re.search(
        r"(?:add|update|set)\s+technical\s+(?:feedback|observation|notes?|comments?)?\s*(?:to|as|:|=|-)?\s*[\"']?([^\"'\n]{4,400})[\"']?",
        q_clean,
        flags=re.IGNORECASE,
    )
    if m_tech_obs and "rating" not in m_tech_obs.group(0).lower().split()[:3]:
        val = m_tech_obs.group(1).strip()
        if val:
            updates["technical_observations"] = val
            updated_labels.append("Technical Observations")

    m_add_that = re.search(
        r"\b(?:and\s+)?add\s+(?:that\s+)?(?:the\s+)?(candidate\s+[^.\n]{5,300}|[^.\n]{6,300})",
        q_clean,
        flags=re.IGNORECASE,
    )
    if m_add_that and "communication_observations" not in updates and "technical_observations" not in updates:
        clause = m_add_that.group(1).strip()
        if not re.match(r"^(?:rating|communication rating|overall rating|pass|fail|hold)\b", clause, flags=re.IGNORECASE):
            if any(k in clause.lower() for k in ("communicat", "articulat", "explain", "clear", "concise", "presentation")):
                updates["communication_observations"] = clause
                updated_labels.append("Communication Observations")
            else:
                updates["technical_observations"] = clause
                updated_labels.append("Technical Observations")

    # 5. Natural conversational sentences ("The candidate has strong X, good Y, but needs improvement in Z. Communication was good.")
    m_strong = re.search(
        r"(?:candidate\s+has|demonstrated|showed|with)\s+((?:strong|solid|good|excellent|great|deep)\s+[^.;!\n]{3,220}?)(?=\s*(?:,\s*but|\.\s*|\s+but\s+needs|\s+however|$))",
        q_clean,
        flags=re.IGNORECASE,
    )
    if m_strong:
        str_val = m_strong.group(1).strip().rstrip(",.")
        if str_val:
            updates["key_strengths"] = str_val
            if "technical_observations" not in updates and any(k in str_val.lower() for k in ("react", "python", "api", "system", "design", "backend", "frontend", "sql", "code", "architecture", "technical")):
                updates["technical_observations"] = f"Demonstrated {str_val}."
            updated_labels.append("Key Strengths")

    m_explicit_str = re.search(r"(?:key\s+)?strengths?\s*(?:are|is|to|as|:|=|-)\s*[\"']?([^\"'\n]{3,400})[\"']?", q_clean, flags=re.IGNORECASE)
    if m_explicit_str:
        updates["key_strengths"] = m_explicit_str.group(1).strip().rstrip(".")
        replace_fields.add("key_strengths") if "update" in q_low or "change" in q_low or "set " in q_low else None
        if "Key Strengths" not in updated_labels:
            updated_labels.append("Key Strengths")

    m_weak = re.search(
        r"(?:needs?\s+improvement\s+in|could\s+improve(?:\s+on|\s+in)?|weak(?:ness(?:es)?)?\s+(?:in|with|is|are|:)|lacks?|struggled\s+with|areas?\s+of\s+improvement\s*(?:is|are|to|as|:|=|-)?)\s*([^.;!\n]{3,250})",
        q_clean,
        flags=re.IGNORECASE,
    )
    if m_weak:
        wk_val = m_weak.group(1).strip().rstrip(",.")
        if wk_val:
            updates["areas_of_improvement"] = wk_val
            updated_labels.append("Areas of Improvement")

    m_comm_was = re.search(
        r"\bcommunication\s+(?:was|is|skills?\s+were)\s+([^.;!\n]{2,140})",
        q_clean,
        flags=re.IGNORECASE,
    )
    if m_comm_was and "communication_observations" not in updates:
        updates["communication_observations"] = f"Communication was {m_comm_was.group(1).strip().rstrip('.')}."
        updated_labels.append("Communication Observations")

    m_exp = re.search(
        r"(?:relevant\s+)?experience\s+(?:feedback|observation|was|is|:|=)\s*[\"']?([^\"'\n]{4,300})[\"']?",
        q_clean,
        flags=re.IGNORECASE,
    )
    if m_exp and "experience rating" not in q_low:
        updates["experience_observations"] = m_exp.group(1).strip().rstrip(".")
        updated_labels.append("Experience Observations")

    m_risk = re.search(r"(?:concerns?|risks?|red\s+flags?)\s*(?:are|is|to|as|:|=|-)\s*[\"']?([^\"'\n]{3,400})[\"']?", q_clean, flags=re.IGNORECASE)
    if m_risk:
        updates["concerns_risks"] = m_risk.group(1).strip().rstrip(".")
        replace_fields.add("concerns_risks") if "update" in q_low or "change" in q_low or "set " in q_low else None
        updated_labels.append("Concerns / Risks")

    m_q_asked = re.search(r"questions?\s+asked\s*(?::|=|-|to)\s*[\"']?([^\n]{4,500})[\"']?", q_clean, flags=re.IGNORECASE)
    if m_q_asked:
        updates["questions_asked"] = m_q_asked.group(1).strip()
        updated_labels.append("Questions Asked")

    m_c_resp = re.search(r"candidate\s+(?:responses?|answers?)\s*(?::|=|-|to)\s*[\"']?([^\n]{4,600})[\"']?", q_clean, flags=re.IGNORECASE)
    if m_c_resp:
        updates["candidate_responses"] = m_c_resp.group(1).strip()
        updated_labels.append("Candidate Responses")

    m_add_cmt = re.search(r"additional\s+comments?\s*(?::|=|-|to)\s*[\"']?([^\n]{3,500})[\"']?", q_clean, flags=re.IGNORECASE)
    if m_add_cmt:
        updates["additional_comments"] = m_add_cmt.group(1).strip()
        updated_labels.append("Additional Comments")

    return {
        "updates": updates,
        "replace_fields": replace_fields,
        "updated_labels": updated_labels,
        "errors": errors,
    }


def merge_conversational_feedback_data(
    base_data: Dict[str, Any],
    *,
    extracted_updates: Dict[str, Any],
    replace_fields: Optional[set] = None,
    decision_mandatory: bool = True,
    written_feedback_mandatory: bool = True,
    scoring_enabled: bool = False,
    min_passing_score: Optional[float] = None,
    ai_summary_note: str = "",
    llm_follow_ups: Optional[List[str]] = None,
) -> Dict[str, Any]:
    working = dict(base_data or {})
    rep = set(replace_fields or ())
    meta_prev = dict(working.get("assistant_meta") or {})
    provided = list(meta_prev.get("interviewer_provided_fields") or [])

    rating_keys = (
        "overall_rating",
        "technical_rating",
        "communication_rating",
        "problem_solving_rating",
        "experience_rating",
        "professionalism_rating",
    )
    text_keys = (
        "key_strengths",
        "areas_of_improvement",
        "technical_observations",
        "communication_observations",
        "experience_observations",
        "concerns_risks",
        "questions_asked",
        "candidate_responses",
        "additional_comments",
    )

    for rk in rating_keys:
        if extracted_updates.get(rk) is not None:
            working[rk] = int(extracted_updates[rk])
            if rk not in provided:
                provided.append(rk)

    for tk in text_keys:
        val = extracted_updates.get(tk)
        if val and str(val).strip():
            # If current value was only a screening placeholder hint, replace cleanly
            curr_val = str(working.get(tk) or "")
            is_hint = curr_val.startswith("Focus areas to verify from screening:") or curr_val.startswith("Verify unassessed areas / gaps:")
            working[tk] = _append_feedback_text(curr_val, str(val), replace=(tk in rep or is_hint))
            if tk not in provided:
                provided.append(tk)

    if extracted_updates.get("recommended_next_steps"):
        working["recommended_next_steps"] = extracted_updates["recommended_next_steps"]
        if "recommended_next_steps" not in provided:
            provided.append("recommended_next_steps")

    if extracted_updates.get("decision"):
        working["decision"] = extracted_updates["decision"]
        if "decision" not in provided:
            provided.append("decision")

    comp = compute_feedback_completeness(
        working,
        decision_mandatory=decision_mandatory,
        written_feedback_mandatory=written_feedback_mandatory,
        scoring_enabled=scoring_enabled,
        min_passing_score=min_passing_score,
        llm_follow_ups=llm_follow_ups,
    )
    working["assistant_meta"] = {
        "interviewer_provided_fields": provided,
        "ai_summary_notes": (ai_summary_note or meta_prev.get("ai_summary_notes") or "").strip(),
        "missing_mandatory_fields": comp["missing_mandatory_fields"],
        "missing_optional_fields": comp["missing_optional_fields"],
        "follow_up_questions": comp["follow_up_questions"],
        "pending_decision_confirmation": bool(working.get("decision")),
    }
    return working


def build_interview_feedback_draft(
    cur,
    *,
    q_clean: str,
    user_id: str,
    cand_name: str,
    cand_id: Optional[int],
    round_id: Optional[int],
    strengths_hint: str,
    gaps_hint: str,
    questions_asked_hint: str = "",
    candidate_responses_hint: str = "",
    extracted_payload: Optional[Dict[str, Any]] = None,
    replace_fields: Optional[set] = None,
    ai_summary_note: str = "",
    llm_follow_ups: Optional[List[str]] = None,
    allowed_decisions: Optional[List[str]] = None,
    decision_mandatory: bool = True,
    written_feedback_mandatory: bool = True,
    scoring_enabled: bool = False,
    min_passing_score: Optional[float] = None,
    existing_saved_feedback: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    det_ext = extract_conversational_feedback_updates(q_clean, allowed_decisions=allowed_decisions)
    merged_ext = dict(det_ext["updates"])
    if isinstance(extracted_payload, dict):
        for k, v in extracted_payload.items():
            if v is not None and str(v).strip() != "":
                merged_ext.setdefault(k, v)

    base = existing_saved_feedback or {}
    # Seed authorized context & interviewer's Phase 12D conduct questions/answers (never inventing responses!)
    if not base and round_id:
        prep_row = cur.execute(
            "SELECT conduct_data_json FROM interviewer_preparation_notes WHERE interview_round_id = ? AND author_user_id = ?",
            (int(round_id), user_id),
        ).fetchone()
        if prep_row and prep_row["conduct_data_json"]:
            try:
                cd_obj = json.loads(prep_row["conduct_data_json"]) or {}
                q_items = cd_obj.get("questions") or []
                discussed = [q for q in q_items if isinstance(q, dict) and (q.get("asked") or (q.get("candidate_answer") or "").strip())]
                qs_src = discussed or [q for q in q_items if isinstance(q, dict) and q.get("question")]
                if not questions_asked_hint and qs_src:
                    questions_asked_hint = "\n".join(f"{i + 1}. {q.get('question')}" for i, q in enumerate(qs_src))
                per_q_ans = [
                    f"Q: {q.get('question')}\nCandidate Response: {str(q.get('candidate_answer')).strip()}"
                    for q in q_items
                    if isinstance(q, dict) and str(q.get("candidate_answer") or "").strip()
                ]
                overall_ans = str((cd_obj.get("conduct_notes") or {}).get("candidate_answers") or "").strip()
                if not candidate_responses_hint and (per_q_ans or overall_ans):
                    candidate_responses_hint = "\n\n".join([*per_q_ans, *([overall_ans] if overall_ans else [])])
            except Exception:
                pass

    # Never prefill dummy/placeholder screening strings into actual feedback form fields;
    # keep candidate screening hints strictly inside assistant_meta.ai_summary_notes.
    data = {
        "round_id": int(round_id) if round_id else None,
        "candidate_id": int(cand_id) if cand_id else None,
        "candidate_name": cand_name,
        "overall_rating": base.get("overall_rating", None),
        "technical_rating": base.get("technical_rating", None),
        "communication_rating": base.get("communication_rating", None),
        "problem_solving_rating": base.get("problem_solving_rating", None),
        "experience_rating": base.get("experience_rating", None),
        "professionalism_rating": base.get("professionalism_rating", None),
        "key_strengths": base.get("key_strengths") or "",
        "areas_of_improvement": base.get("areas_of_improvement") or "",
        "technical_observations": base.get("technical_observations") or "",
        "communication_observations": base.get("communication_observations") or "",
        "experience_observations": base.get("experience_observations") or "",
        "concerns_risks": base.get("concerns_risks") or "",
        "questions_asked": base.get("questions_asked") or questions_asked_hint,
        "candidate_responses": base.get("candidate_responses") or candidate_responses_hint,
        "additional_comments": base.get("additional_comments") or "",
        "recommended_next_steps": base.get("recommended_next_steps") or "",
        "decision": base.get("decision") or "",
        "assistant_meta": {
            "interviewer_provided_fields": [],
            "ai_summary_notes": ai_summary_note or (
                f"Context hints from candidate profile: Strengths ({strengths_hint or 'none'}); Gaps ({gaps_hint or 'none'})."
                if (strengths_hint or gaps_hint)
                else ""
            ),
            "missing_mandatory_fields": [],
            "missing_optional_fields": [],
            "follow_up_questions": [],
            "pending_decision_confirmation": False,
        },
    }

    data = merge_conversational_feedback_data(
        data,
        extracted_updates=merged_ext,
        replace_fields=set(det_ext["replace_fields"]) | set(replace_fields or ()),
        decision_mandatory=decision_mandatory,
        written_feedback_mandatory=written_feedback_mandatory,
        scoring_enabled=scoring_enabled,
        min_passing_score=min_passing_score,
        ai_summary_note=ai_summary_note,
        llm_follow_ups=llm_follow_ups,
    )

    comp_meta = data["assistant_meta"]
    warns: List[str] = list(det_ext["errors"])
    if not comp_meta["interviewer_provided_fields"] or data.get("overall_rating") is None:
        warns.append("Unstated numeric ratings and unconfirmed decisions remain blank—AI never invents ratings or candidate answers.")

    return wrap_universal_draft(
        module="interview_feedback",
        user_id=user_id,
        record_id=int(round_id) if round_id else None,
        missing_required=comp_meta["missing_mandatory_fields"],
        suggested_fields=list(comp_meta["interviewer_provided_fields"]),
        warnings=warns,
        summary=f"Feedback Draft: {cand_name} ({data.get('decision') or 'Decision Pending Manual Review'})",
        data=data,
    )


def update_interview_feedback_draft(
    *,
    q_clean: str,
    active_data: Dict[str, Any],
    user_id: str,
    draft_id: Optional[str] = None,
    extracted_payload: Optional[Dict[str, Any]] = None,
    replace_fields: Optional[set] = None,
    ai_summary_note: str = "",
    llm_follow_ups: Optional[List[str]] = None,
    allowed_decisions: Optional[List[str]] = None,
    decision_mandatory: bool = True,
    written_feedback_mandatory: bool = True,
    scoring_enabled: bool = False,
    min_passing_score: Optional[float] = None,
) -> Tuple[str, Optional[Dict[str, Any]], str, List[str]]:
    working = dict(active_data or {})
    det_ext = extract_conversational_feedback_updates(q_clean, allowed_decisions=allowed_decisions)
    if det_ext["errors"]:
        return (
            "follow_up_question",
            None,
            " ".join(det_ext["errors"]),
            det_ext["errors"],
        )

    merged_ext = dict(det_ext["updates"])
    labels = list(det_ext["updated_labels"])
    if isinstance(extracted_payload, dict):
        for k, v in extracted_payload.items():
            if v is not None and str(v).strip() != "" and k not in merged_ext:
                merged_ext[k] = v
                labels.append(k.replace("_", " ").title())

    if not merged_ext:
        comp_curr = compute_feedback_completeness(
            working,
            decision_mandatory=decision_mandatory,
            written_feedback_mandatory=written_feedback_mandatory,
            scoring_enabled=scoring_enabled,
            min_passing_score=min_passing_score,
            llm_follow_ups=llm_follow_ups,
        )
        qs_hint = comp_curr["follow_up_questions"] or [
            "Share a strength, area of improvement, rating (e.g., 'Communication rating 4'), or Pass/Fail/Hold recommendation."
        ]
        return (
            "follow_up_question",
            None,
            qs_hint[0],
            comp_curr["missing_mandatory_fields"],
        )

    merged_data = merge_conversational_feedback_data(
        working,
        extracted_updates=merged_ext,
        replace_fields=set(det_ext["replace_fields"]) | set(replace_fields or ()),
        decision_mandatory=decision_mandatory,
        written_feedback_mandatory=written_feedback_mandatory,
        scoring_enabled=scoring_enabled,
        min_passing_score=min_passing_score,
        ai_summary_note=ai_summary_note,
        llm_follow_ups=llm_follow_ups,
    )
    comp_meta = merged_data["assistant_meta"]

    sd = wrap_universal_draft(
        module="interview_feedback",
        user_id=user_id,
        record_id=merged_data.get("round_id"),
        draft_id=draft_id,
        status="draft_edited",
        missing_required=comp_meta["missing_mandatory_fields"],
        suggested_fields=list(comp_meta["interviewer_provided_fields"]),
        summary=f"Feedback Draft: {merged_data.get('candidate_name') or 'Candidate'}",
        data=merged_data,
    )
    follow_suffix = (
        f" Follow-up: {comp_meta['follow_up_questions'][0]}"
        if comp_meta["follow_up_questions"]
        else ""
    )
    return (
        "draft_update",
        sd,
        f"Updated Interview Feedback draft ({', '.join(labels)}). Unchanged manual edits preserved; review and click Save Draft or Submit manually.{follow_suffix}",
        [],
    )


# -----------------------------------------------------------------------------
# Final Hiring Review Adapter
# -----------------------------------------------------------------------------


def build_final_hiring_review_draft(
    cur,
    *,
    q_clean: str,
    user_id: str,
    candidate_id: int,
) -> Dict[str, Any]:
    bundle = db._fetch_candidate_final_review_bundle(cur.connection, int(candidate_id))
    cand = bundle["candidate"]
    eval_obj = cand.get("evaluation") or {}
    ov_sum = bundle.get("interview_summary") or bundle.get("overall_summary") or {}
    cf = bundle.get("consolidated_feedback") or {}
    sv = cf.get("short_view") or {}
    comp = cf.get("comparison") or {}
    strengths = ", ".join((eval_obj.get("strengths") or [])[:3])
    gaps = ", ".join((eval_obj.get("gaps") or [])[:2])
    avg_rating = (ov_sum.get("averages") or {}).get("overall_rating")
    submitted_cnt = ov_sum.get("submitted_feedback_count") or 0

    perf_summary = sv.get("overall_performance_summary") or (
        f"{submitted_cnt} official evaluation(s) recorded"
        + (f" with average overall rating {avg_rating}/5." if avg_rating is not None else ".")
    )
    comments = (
        f"Verified Hiring Summary for {cand['name']} ({cand.get('job_title') or 'Role'}): "
        f"Screening Job Fit {(bundle.get('resume_screening') or {}).get('fitScore') if (bundle.get('resume_screening') or {}).get('fitScore') is not None else 'N/A'}% "
        f"({(bundle.get('resume_screening') or {}).get('matchConfidence') or 'N/A'}). "
        f"{perf_summary}"
        + (f" Key strengths: {strengths}." if strengths else "")
        + (f" Noted gaps to weigh: {gaps}." if gaps else "")
    )
    areas_review = comp.get("areas_requiring_further_assessment") or []
    considerations = "; ".join(areas_review[:3]) if areas_review else (
        "Verify candidate notice period and compensation expectations before final selection."
        if not (bundle.get("final_review") or {}).get("compensation_expectations")
        else ""
    )
    data = {
        "candidate_id": int(candidate_id),
        "candidate_name": cand["name"],
        "job_title": cand.get("job_title") or "",
        "final_review_comments": comments,
        "overall_suitability": "",
        "role_specific_suitability": "",
        "experience_suitability": "",
        "skill_suitability": "",
        "communication_suitability": "",
        "collaboration_observations": "",
        "compensation_expectations": "",
        "availability_notice_period": "",
        "additional_considerations": considerations,
    }
    return wrap_universal_draft(
        module="final_hiring_review",
        user_id=user_id,
        record_id=int(candidate_id),
        suggested_fields=["final_review_comments", "additional_considerations"],
        warnings=["Suitability ratings and final Select/Reject/Hold decision must be chosen explicitly by the authorized reviewer."],
        summary=f"Final Hiring Report: {cand['name']} ({cand.get('job_title') or 'Role'})",
        data=data,
    )


def update_final_hiring_review_draft(
    *,
    q_clean: str,
    active_data: Dict[str, Any],
    user_id: str,
    draft_id: Optional[str] = None,
) -> Tuple[str, Optional[Dict[str, Any]], str, List[str]]:
    working = dict(active_data or {})
    changes: List[str] = []

    m_comm = re.search(r"(?:final\s+)?(?:review\s+)?comments?\s+(?:to|as|=|:)\s*[\"']?([^\"'\n]{4,1000})[\"']?", q_clean, flags=re.IGNORECASE)
    if m_comm:
        working["final_review_comments"] = m_comm.group(1).strip()
        changes.append("updated final review comments")

    m_comp = re.search(r"compensation\s+(?:expectations?\s+)?(?:to|as|=|:)\s*[\"']?([^\"'\n]{2,150})[\"']?", q_clean, flags=re.IGNORECASE)
    if m_comp:
        working["compensation_expectations"] = m_comp.group(1).strip()
        changes.append("updated compensation expectations")

    m_avail = re.search(r"(?:availability|notice\s+period)\s+(?:to|as|=|:)\s*[\"']?([^\"'\n]{2,150})[\"']?", q_clean, flags=re.IGNORECASE)
    if m_avail:
        working["availability_notice_period"] = m_avail.group(1).strip()
        changes.append("updated availability / notice period")

    if not changes:
        return "follow_up_question", None, "What should I update on the Final Hiring Review draft (comments, compensation expectations, or availability)?", ["Target final review field unclear."]

    sd = wrap_universal_draft(
        module="final_hiring_review",
        user_id=user_id,
        record_id=working.get("candidate_id"),
        draft_id=draft_id,
        status="draft_edited",
        summary=f"Final Hiring Report: {working.get('candidate_name') or 'Candidate'}",
        data=working,
    )
    return "draft_update", sd, f"Updated Final Hiring Review draft ({', '.join(changes)}). Reflected in Final Hiring Review (Draft – Not Saved).", []


# -----------------------------------------------------------------------------
# Email Communication Adapter (Populates PrepareEmailModal, never sends externally)
# -----------------------------------------------------------------------------


def build_email_composer_draft(
    *,
    q_clean: str,
    user_id: str,
    candidate_id: Optional[int],
    recipient_name: str,
    recipient_email: str,
    job_title: str,
    round_id: Optional[int] = None,
) -> Dict[str, Any]:
    q_low = q_clean.lower()
    greeting_name = recipient_name.strip() if recipient_name and recipient_name.strip().lower() not in ("candidate", "recipient") else ""
    salutation = f"Hi {greeting_name}," if greeting_name else "Hello,"
    tpl_key = "internal_hr_notification"
    if "interview" in q_low or "invite" in q_low or "schedule" in q_low:
        tpl_key = "interview_invitation"
        subject = f"Interview Invitation — {job_title or 'Open Role'}"
        body_text = (
            f"{salutation}\n\n"
            f"Thank you for interviewing with us for the {job_title or 'open'} position. "
            "Our recruiting team would like to coordinate the next step of your interview process.\n\n"
            "Please review the proposed interview details and confirm your availability.\n\n"
            "Best regards,\nRecruiting Team"
        )
    elif "select" in q_low or "offer" in q_low or "congrat" in q_low:
        tpl_key = "candidate_selected"
        subject = f"Next Steps Regarding Your {job_title or 'Application'}"
        body_text = (
            f"{salutation}\n\n"
            f"We are pleased to share positive news following your interviews for the {job_title or 'open'} role. "
            "Our HR team will follow up with formal details for your review.\n\n"
            "Best regards,\nRecruiting Team"
        )
    else:
        subject = f"Update regarding your {job_title or 'open role'} application"
        body_text = (
            f"{salutation}\n\n"
            f"Thank you for your time during the {job_title or 'open role'} recruitment process. "
            "Our team would like to share an update regarding your next steps.\n\n"
            "Best regards,\nRecruiting Team"
        )

    missing = ["Valid recipient email address"] if not recipient_email else []
    return wrap_universal_draft(
        module="email_communication",
        user_id=user_id,
        record_id=int(candidate_id) if candidate_id else None,
        missing_required=missing,
        suggested_fields=["subject", "body_text"],
        warnings=["Development Mode: Email will only be saved or simulated in ProofHire Outbox—never sent externally."] + (
            ["Candidate email address was missing; enter recipient email before saving."] if missing else []
        ),
        summary=f"Email Draft to {recipient_name} ({recipient_email or 'Email needed'})",
        data={
            "recipient_email": recipient_email,
            "recipient_name": recipient_name,
            "subject": subject,
            "body_text": body_text,
            "template_key": tpl_key,
            "candidate_id": int(candidate_id) if candidate_id else None,
            "interview_round_id": int(round_id) if round_id else None,
        },
    )


def update_email_composer_draft(
    *,
    q_clean: str,
    active_data: Dict[str, Any],
    user_id: str,
    draft_id: Optional[str] = None,
) -> Tuple[str, Optional[Dict[str, Any]], str, List[str]]:
    working = dict(active_data or {})
    q_low = q_clean.lower()
    changes: List[str] = []

    if "professional" in q_low or "formal" in q_low or "polish" in q_low:
        rec = working.get("recipient_name") or "Candidate"
        subj = working.get("subject") or "Update Regarding Your Application"
        if ai_agent.resolve_provider() in ("gemini", "anthropic"):
            try:
                from pydantic import BaseModel, Field

                class EmailPolishLLM(BaseModel):
                    subject: str = Field(default="")
                    body_text: str = Field(default="")

                prompt = (
                    f"Refine the following ProofHire recruiting email draft to sound warm, concise, and executive-professional. "
                    f"Do not invent dates, times, salaries, or company claims.\n"
                    f"Recipient: {rec}\nSubject: {subj}\nBody:\n{working.get('body_text') or ''}"
                )
                polished, _ = ai_agent._structured_call(
                    ai_agent.resolve_provider(),
                    ai_agent.resolve_model(ai_agent.resolve_provider()),
                    prompt,
                    EmailPolishLLM,
                    "email_polish",
                )
                if isinstance(polished, EmailPolishLLM) and polished.body_text.strip():
                    if polished.subject.strip():
                        working["subject"] = polished.subject.strip()
                    working["body_text"] = polished.body_text.strip()
                    changes.append("refined tone to formal professional phrasing")
            except Exception:
                pass
        if not changes:
            body_curr = (working.get("body_text") or "").strip()
            body_curr = body_curr.replace("Hi ", "Dear ").replace("Thank you for your time", "We sincerely appreciate your time and thoughtful participation")
            working["body_text"] = body_curr
            changes.append("polished email tone for formal professional communication")

    m_subj = re.search(r"subject\s+(?:to|as|=|:)\s*[\"']?([^\"'\n]{3,200})[\"']?", q_clean, flags=re.IGNORECASE)
    if m_subj:
        working["subject"] = m_subj.group(1).strip()
        changes.append("updated subject line")

    m_rec = re.search(r"([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})", q_clean)
    if m_rec:
        working["recipient_email"] = m_rec.group(1).lower()
        changes.append(f"recipient updated to {working['recipient_email']}")

    if not changes:
        return "follow_up_question", None, "How should I update the email draft (for example: 'Make the email more professional' or 'Update subject to ...')?", ["Email edit instruction was unclear."]

    sd = wrap_universal_draft(
        module="email_communication",
        user_id=user_id,
        record_id=working.get("candidate_id"),
        draft_id=draft_id,
        status="draft_edited",
        summary=f"Email Draft to {working.get('recipient_name') or working.get('recipient_email') or 'Recipient'}",
        data=working,
    )
    return "draft_update", sd, f"Updated Email Composer draft ({', '.join(changes)}). Reflected in Email Composer (Draft – Not Saved).", []


# -----------------------------------------------------------------------------
# Analytics & Reports Preview Adapter (Read-only preview, no fake editable form)
# -----------------------------------------------------------------------------


def build_analytics_report_preview(
    *,
    q_clean: str,
    user_id: str,
    role: str,
    permissions: Optional[set] = None,
    selected_job: Optional[Dict[str, Any]] = None,
    candidate_id: Optional[int] = None,
) -> Dict[str, Any]:
    jm_id = selected_job.get("id") if selected_job else None
    dash = analytics_service.get_executive_dashboard(
        actor_user_id=user_id,
        actor_role=role,
        permissions=set(permissions or {"view_reports", "view_analytics"}),
        job_master_id=jm_id,
    )
    raw_kpis = dash.get("kpis") or {}

    def _kpi_val(key: str) -> int:
        entry = raw_kpis.get(key)
        if isinstance(entry, dict):
            return int(entry.get("value") or 0)
        return int(entry or 0)

    kpis = {
        "total_jobs": _kpi_val("total_jobs"),
        "active_jobs": _kpi_val("active_jobs"),
        "total_candidates": _kpi_val("total_candidates"),
        "shortlisted": _kpi_val("shortlisted_candidates"),
        "scheduled_interviews": _kpi_val("candidates_in_interview"),
        "pending_approvals": _kpi_val("pending_approvals"),
        "selected": _kpi_val("selected_candidates"),
        "rejected": _kpi_val("rejected_candidates"),
    }
    q_low = q_clean.lower()
    report_key = "recruitment_overview"
    if "pipeline" in q_low or "funnel" in q_low:
        report_key = "candidate_pipeline"
    elif "interview" in q_low:
        report_key = "interview_performance"
    elif "decision" in q_low or "hiring" in q_low:
        report_key = "hiring_decisions"
    elif "approval" in q_low:
        report_key = "pending_approvals"
    elif "audit" in q_low:
        report_key = "audit_logs"

    target_screen = "analytics" if ("analytic" in q_low or "funnel" in q_low) else "reports"
    data = {
        "report_key": report_key,
        "job_master_id": jm_id,
        "job_title": selected_job.get("job_title") if selected_job else "",
        "candidate_id": candidate_id,
        "start_date": "",
        "end_date": "",
        "kpis": kpis,
        "funnel": (dash.get("charts") or {}).get("candidate_pipeline_distribution") or [],
    }
    return wrap_universal_draft(
        module="analytics_reports",
        user_id=user_id,
        target_screen=target_screen,
        target_form="ReportsScreen" if target_screen == "reports" else "RecruitmentAnalyticsScreen",
        action_label="Open Analytics & Reports",
        mode="preview",
        summary=f"Report Preview: {report_key.replace('_', ' ').title()}",
        data=data,
    )
