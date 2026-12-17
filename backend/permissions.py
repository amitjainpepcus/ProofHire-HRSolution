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
from typing import Any, Dict, FrozenSet, List, Optional, Tuple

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

# Permissions that cannot be stripped from Super Admin or granted arbitrarily to non-Super-Admin
_SUPER_ADMIN_ONLY_CORE = frozenset({"manage_users", "manage_permissions"})


def normalize_role(role: Optional[str]) -> str:
    cleaned = (role or "").strip().lower()
    if cleaned not in VALID_ROLES:
        raise ValueError(f"Invalid role '{role}'. Must be one of: {', '.join(VALID_ROLES)}.")
    return cleaned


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


def resolve_permissions(role: str, custom_permissions: Any = None) -> FrozenSet[str]:
    """Compute effective permissions for a role plus optional admin-managed overrides."""
    normalized = normalize_role(role)
    perms = set(ROLE_PERMISSIONS.get(normalized, frozenset()))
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


def get_role_catalog() -> Dict[str, Any]:
    return {
        "roles": [
            {
                "id": role_id,
                "label": ROLE_LABELS[role_id],
                "default_permissions": sorted(ROLE_PERMISSIONS[role_id]),
            }
            for role_id in VALID_ROLES
        ],
        "permissions": [
            {"id": p, "description": PERMISSION_DESCRIPTIONS[p]}
            for p in ALL_PERMISSIONS
        ],
    }
