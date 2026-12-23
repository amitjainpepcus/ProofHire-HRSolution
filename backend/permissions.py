"""
permissions.py - Centralized Role & Permission Definitions for ProofHire RBAC.

Roles:
  - super_admin : Full application administration, user/permission management,
                  audit logs, settings, and all recruitment capabilities.
  - admin       : Admin / HR recruitment management (Job Master, screening,
                  candidates, interview workflows, decisions, candidate comms).
  - interviewer : Assigned interviews only (assigned candidates, resumes,
                  job descriptions, interview feedback & Pass/Fail/Hold).
  - approver    : Assigned approval requests only (review assigned feedback/candidate/
                  job/timeline details and approve, reject, hold, or request changes).
"""

from __future__ import annotations

import json
import re
from typing import Any, Dict, FrozenSet, Iterable, List, Optional, Tuple

ROLE_SUPER_ADMIN = "super_admin"
ROLE_ADMIN = "admin"
ROLE_INTERVIEWER = "interviewer"
ROLE_APPROVER = "approver"

VALID_ROLES: Tuple[str, ...] = (ROLE_SUPER_ADMIN, ROLE_ADMIN, ROLE_INTERVIEWER, ROLE_APPROVER)

ROLE_LABELS: Dict[str, str] = {
    ROLE_SUPER_ADMIN: "Super Admin",
    ROLE_ADMIN: "Admin / HR",
    ROLE_INTERVIEWER: "Interviewer / User",
    ROLE_APPROVER: "Approver",
}

SYSTEM_ROLE_DESCRIPTIONS: Dict[str, str] = {
    ROLE_SUPER_ADMIN: "Full application administration, user and role management, audit logs, settings, and all recruitment capabilities.",
    ROLE_ADMIN: "HR recruitment management including Job Master, screening, candidates, interview workflows, decisions, and candidate communications.",
    ROLE_INTERVIEWER: "Assigned interviews only: view assigned candidates, resumes, job descriptions, and submit interview feedback.",
    ROLE_APPROVER: "Assigned approval requests: review candidate feedback and approve, reject, hold, or request changes.",
}

ALL_PERMISSIONS: Tuple[str, ...] = (
    "manage_users",
    "manage_permissions",
    "manage_jobs",
    "manage_candidates",
    "shortlist_candidates",
    "manage_interviews",
    "view_assigned_interviews",
    "submit_feedback",
    "review_feedback",
    "approve_candidates",
    "approve_final_hiring",
    "finalize_hiring",
    "manage_email_templates",
    "manage_settings",
    "view_audit_logs",
    "view_reports",
)

PERMISSION_DESCRIPTIONS: Dict[str, str] = {
    "manage_users": "Create, edit, activate/deactivate users and assign roles",
    "manage_permissions": "Configure and review user permission overrides",
    "manage_jobs": "Create, edit, and manage Job Master templates",
    "manage_candidates": "Upload resumes, run AI screening, re-evaluate, and delete candidates",
    "shortlist_candidates": "Shortlist candidates for interviews",
    "manage_interviews": "Create interview workflows, assign interviewers, and schedule interviews",
    "view_assigned_interviews": "View assigned candidates, resumes, job descriptions, and interview history",
    "submit_feedback": "Submit interview feedback, criteria ratings, and Pass/Fail/Hold recommendations",
    "review_feedback": "Review submitted interviewer feedback",
    "approve_candidates": "Approve, reject, hold, or request changes on assigned interview feedback",
    "approve_final_hiring": "Approve or reject final hiring recommendations (management gate)",
    "finalize_hiring": "Complete final hiring decisions",
    "manage_email_templates": "Manage email templates and candidate communication",
    "manage_settings": "Manage application-level configuration and settings",
    "view_audit_logs": "Access role, permission, and activity audit history",
    "view_reports": "Access recruitment reports and evaluation analytics",
}

ROLE_PERMISSIONS: Dict[str, FrozenSet[str]] = {
    ROLE_SUPER_ADMIN: frozenset(ALL_PERMISSIONS),
    ROLE_ADMIN: frozenset({
        "manage_jobs",
        "manage_candidates",
        "shortlist_candidates",
        "manage_interviews",
        "view_assigned_interviews",
        "submit_feedback",
        "review_feedback",
        "approve_candidates",
        "approve_final_hiring",
        "finalize_hiring",
        "manage_email_templates",
        "view_reports",
    }),
    ROLE_INTERVIEWER: frozenset({
        "view_assigned_interviews",
        "submit_feedback",
    }),
    ROLE_APPROVER: frozenset({
        "approve_candidates",
    }),
}

# Permissions that cannot be stripped from Super Admin or granted arbitrarily to non-Super-Admin overrides
_SUPER_ADMIN_ONLY_CORE = frozenset({"manage_users", "manage_permissions"})

PERMISSION_LABELS: Dict[str, str] = {
    "manage_users": "Manage Users & Roles",
    "manage_permissions": "Manage Permissions",
    "manage_jobs": "Manage Job Master",
    "manage_candidates": "Screen & Manage Candidates",
    "shortlist_candidates": "Shortlist Candidates",
    "manage_interviews": "Manage Interview Workflows & Assignments",
    "view_assigned_interviews": "View Assigned Interviews & Profiles",
    "submit_feedback": "Submit Interview Feedback",
    "review_feedback": "Review Interviewer Feedback",
    "approve_candidates": "Approve / Reject / Hold Interview Feedback",
    "approve_final_hiring": "Approve Final Hiring Recommendations",
    "finalize_hiring": "Finalize Hiring Decisions",
    "manage_email_templates": "Manage Email Templates",
    "manage_settings": "Manage Application Settings",
    "view_audit_logs": "View Audit History",
    "view_reports": "View Reports",
}


def normalize_role(role: Optional[str]) -> str:
    cleaned = (role or "").strip().lower()
    if cleaned not in VALID_ROLES:
        raise ValueError(f"Invalid role '{role}'. Must be one of: {', '.join(VALID_ROLES)}.")
    return cleaned


def normalize_role_key(role: Optional[str]) -> str:
    cleaned = re.sub(r"[^a-z0-9_]+", "_", (role or "").strip().lower().replace("-", "_").replace(" ", "_")).strip("_")
    cleaned = re.sub(r"_+", "_", cleaned)
    if not cleaned or not re.match(r"^[a-z][a-z0-9_]{1,63}$", cleaned):
        raise ValueError("Role key must start with a letter and contain 2-64 lowercase letters, digits, or underscores.")
    return cleaned


def validate_permission_ids(permission_ids: Optional[Iterable[str]], *, require_non_empty: bool = True) -> List[str]:
    if permission_ids is None:
        raise ValueError("At least one permission must be selected.")
    valid_set = set(ALL_PERMISSIONS)
    cleaned_set = set()
    invalid: List[str] = []
    for raw in permission_ids:
        pid = str(raw or "").strip()
        if not pid:
            continue
        if pid not in valid_set:
            invalid.append(pid)
        else:
            cleaned_set.add(pid)
    if invalid:
        raise ValueError(f"Unknown permission ID(s): {', '.join(sorted(set(invalid)))}.")
    ordered = [p for p in ALL_PERMISSIONS if p in cleaned_set]
    if require_non_empty and not ordered:
        raise ValueError("At least one permission must be selected.")
    return ordered


def parse_custom_permissions(raw: Any) -> Dict[str, List[str]]:
    """Normalize stored custom permission overrides to {'granted': [...], 'revoked': [...]}."""
    if not raw:
        return {"granted": [], "revoked": []}
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except (TypeError, ValueError):
            return {"granted": [], "revoked": []}
    if not isinstance(raw, dict):
        return {"granted": [], "revoked": []}

    valid_set = set(ALL_PERMISSIONS)
    granted = sorted({str(p).strip() for p in (raw.get("granted") or []) if str(p).strip() in valid_set})
    revoked = sorted({str(p).strip() for p in (raw.get("revoked") or []) if str(p).strip() in valid_set})
    # Revoke takes precedence only if not also explicitly granted; keep sets disjoint
    granted = [p for p in granted if p not in revoked]
    return {"granted": granted, "revoked": revoked}


def resolve_permissions_with_base(
    base_permissions: Iterable[str],
    role_key: str,
    custom_permissions: Any = None,
) -> FrozenSet[str]:
    """Compute effective permissions from a Role Master base list plus optional overrides."""
    normalized = (role_key or "").strip().lower()
    valid_set = set(ALL_PERMISSIONS)
    perms = {str(p).strip() for p in (base_permissions or []) if str(p).strip() in valid_set}
    if normalized == ROLE_SUPER_ADMIN:
        perms.update(_SUPER_ADMIN_ONLY_CORE)

    overrides = parse_custom_permissions(custom_permissions)
    for perm in overrides["revoked"]:
        if normalized == ROLE_SUPER_ADMIN and perm in _SUPER_ADMIN_ONLY_CORE:
            continue
        perms.discard(perm)

    for perm in overrides["granted"]:
        if normalized != ROLE_SUPER_ADMIN and perm in _SUPER_ADMIN_ONLY_CORE:
            continue
        perms.add(perm)

    return frozenset(perms)


def resolve_permissions(role: str, custom_permissions: Any = None) -> FrozenSet[str]:
    """Compute effective permissions for a role plus optional admin-managed overrides."""
    normalized = normalize_role(role)
    return resolve_permissions_with_base(
        ROLE_PERMISSIONS.get(normalized, frozenset()),
        normalized,
        custom_permissions,
    )


def get_role_catalog() -> Dict[str, Any]:
    return {
        "roles": [
            {
                "id": role_id,
                "label": ROLE_LABELS[role_id],
                "description": SYSTEM_ROLE_DESCRIPTIONS.get(role_id, ""),
                "default_permissions": sorted(ROLE_PERMISSIONS[role_id]),
            }
            for role_id in VALID_ROLES
        ],
        "permissions": [
            {
                "id": p,
                "label": PERMISSION_LABELS.get(p, p),
                "description": PERMISSION_DESCRIPTIONS[p],
            }
            for p in ALL_PERMISSIONS
        ],
    }
