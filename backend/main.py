"""
main.py - FastAPI backend for ProofHire (Supabase JWT Auth + RBAC + AI Evaluation).

Roles:
  - super_admin : Full admin, User Management, Role/Permission management, Audit Logs, all recruiting
  - admin       : Admin / HR recruitment management (Job Master, screening, candidates, assignments)
  - interviewer : Assigned interviews only (view assigned candidates, resumes, and job descriptions)
"""

import asyncio
import os
import re
import shutil
from contextlib import asynccontextmanager
from datetime import datetime
from typing import Any, Dict, List, Literal, Optional

from fastapi import Depends, FastAPI, File, Form, HTTPException, Query, UploadFile, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.openapi.utils import get_openapi
from fastapi.responses import FileResponse, JSONResponse, Response
from pydantic import BaseModel, Field, field_validator, model_validator

import ai_agent  # also loads backend/.env
import analytics_service
import audit_timeline_service
import draft_adapters
import email_service
import hiring_agents
import notifications_engine
from auth import AuthenticatedUser, get_current_user, is_auth_configured, require_permission, require_super_admin
from database import (
    APPROVAL_MODES,
    APPROVAL_REQUIREMENTS,
    APPROVAL_STATUSES,
    COMMON_TIMEZONES,
    DECISION_DESCRIPTIONS,
    FEEDBACK_STATUSES,
    FINAL_DECISION_OPTIONS,
    FINAL_REJECTION_CATEGORIES,
    FINAL_REVIEW_STATUSES,
    INTERVIEW_MODES,
    INTERVIEW_ROUND_STATUSES,
    NOTIFICATION_CATEGORIES,
    NOTIFICATION_PRIORITIES,
    RATING_SCALE_LABELS,
    RECOMMENDED_NEXT_STEPS_OPTIONS,
    RoleAssignedError,
    SUITABILITY_LEVELS,
    WORKFLOW_DECISION_OPTIONS,
    WORKFLOW_INTERVIEW_TYPES,
    activate_interview_workflow,
    archive_user_notification,
    assign_feedback_approvers,
    assign_final_reviewer,
    assign_interviewer_to_candidate,
    assign_interviewers_to_round,
    assign_workflow_to_job,
    attach_shortlist_workflow_context,
    build_workflow_preview,
    cancel_interview_round,
    check_round_schedule_conflicts,
    compare_final_review_candidates,
    configure_workflow_round_approval_rule,
    create_and_schedule_interview_assignment,
    create_app_user,
    create_interview_workflow,
    create_job_master,
    create_role_master,
    deactivate_interview_workflow,
    delete_all_candidates,
    delete_candidate_by_id,
    delete_evaluation_criterion,
    delete_or_deactivate_job_master,
    delete_role_master,
    duplicate_interview_workflow,
    duplicate_role_master,
    get_active_workflow_for_job,
    get_all_candidates,
    get_app_user_by_email,
    get_app_user_by_id,
    get_approval_feedback_detail,
    get_candidate_by_id,
    get_candidate_consolidated_feedback,
    get_candidate_file_info,
    get_candidate_interview_evaluation_summary,
    get_candidate_interview_process,
    get_candidate_resume_text,
    get_candidate_shortlists,
    get_dynamic_role_catalog,
    get_feedback_detail,
    get_final_hiring_config,
    get_final_hiring_history,
    get_final_hiring_review_detail,
    get_interview_assignment_options,
    get_interview_round_detail,
    get_interview_workflow_by_id,
    get_interviewer_preparation_note,
    get_job_by_id,
    get_job_master_by_id,
    get_job_master_by_title,
    get_latest_job,
    get_or_create_job,
    get_role_master_by_id,
    get_round_feedback_context,
    get_round_schedule_history,
    get_shortlist_by_id,
    init_db,
    initiate_candidate_interview_process,
    insert_candidate,
    is_candidate_assigned_to_approver,
    is_candidate_assigned_to_final_review,
    is_candidate_assigned_to_interviewer,
    is_user_assigned_to_round,
    list_app_users,
    list_approval_center,
    list_assignable_approvers,
    list_candidate_assignments,
    list_evaluation_criteria,
    list_final_hiring_reviews,
    list_final_review_reviewers_and_approvers,
    list_hr_feedback_review,
    list_interview_processes_with_rounds,
    list_interview_workflows,
    list_job_masters,
    list_my_interviews,
    list_role_audit_logs,
    list_role_masters,
    list_shortlists,
    list_user_notifications,
    list_workflows_for_job,
    mark_notification_read,
    normalize_shortlist_status,
    process_approval_action,
    process_final_hiring_approval,
    progress_candidate_after_approval,
    record_final_hiring_decision,
    remove_from_shortlist,
    request_additional_interview_from_final_review,
    request_feedback_revision,
    reschedule_interview_round,
    resume_held_approval,
    resume_held_final_review,
    save_candidate_evaluation,
    save_final_review_draft,
    save_interview_feedback_draft,
    save_job_requirements,
    schedule_interview_round,
    search_job_masters,
    set_role_master_status,
    shortlist_candidate,
    submit_final_recommendation,
    submit_interview_feedback,
    transition_interview_round_lifecycle,
    unassign_interviewer_from_candidate,
    update_app_user,
    update_final_hiring_config,
    update_interview_workflow,
    update_job_master,
    update_role_master,
    update_shortlist_notes,
    update_shortlist_status,
    upsert_evaluation_criterion,
    upsert_interviewer_preparation_note,
)
from permissions import ALL_PERMISSIONS, PERMISSION_DESCRIPTIONS, PERMISSION_LABELS, get_role_catalog
from resume_parser import parse_resume

BACKEND_DIR = os.path.dirname(os.path.abspath(__file__))
UPLOAD_DIR = os.path.join(BACKEND_DIR, "uploads")
ALLOWED_EXTENSIONS = {".pdf", ".docx"}
MAX_FILE_BYTES = int(os.environ.get("MAX_UPLOAD_MB", "10")) * 1024 * 1024
LLM_CONCURRENCY = int(os.environ.get("LLM_CONCURRENCY", "3"))

DEFAULT_JOB_TITLE = "Senior Full Stack Engineer (React / Node.js)"
DEFAULT_JOB_DESCRIPTION = """We are looking for a Senior Full Stack Engineer to lead the design and development of our customer-facing web platforms and scalable microservices.

Key Responsibilities & Requirements:
• 5+ years of solid experience in modern React (Hooks, state management, performance optimization) and modern JavaScript (ES6+).
• Strong hands-on backend expertise in Node.js, Express, and REST/GraphQL API design.
• Practical knowledge of relational databases (PostgreSQL) and database indexing/query tuning.
• Experience building containerized services with Docker and deploying to Cloud platforms (AWS / GCP) with automated CI/CD pipelines.
• Proven track record of collaborating in agile environments, driving code reviews, and mentoring junior engineers.
• Strong problem-solving skills with a focus on product reliability and clean software architecture.
"""

ALLOWED_ORIGINS = [
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://localhost:3001",
    "http://127.0.0.1:3001",
    "http://localhost:3005",
    "http://127.0.0.1:3005",
    "http://localhost:3006",
    "http://127.0.0.1:3006",
    "http://localhost:3007",
    "http://127.0.0.1:3007",
    "http://localhost:3008",
    "http://127.0.0.1:3008",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
]


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    os.makedirs(UPLOAD_DIR, exist_ok=True)
    s = ai_agent.llm_status()
    print(f"[ProofHire] Backend started. Uploads directory: {UPLOAD_DIR}")
    print(f"[ProofHire] AI provider: {s['provider']} | model: {s['model']} | key configured: {s['api_key_configured']}")
    print(f"[ProofHire] Supabase JWT auth configured: {is_auth_configured()}")
    stop_event = asyncio.Event()
    scheduler_task = asyncio.create_task(notifications_engine.background_scheduler_loop(stop_event))
    try:
        yield
    finally:
        stop_event.set()
        scheduler_task.cancel()
        try:
            await scheduler_task
        except asyncio.CancelledError:
            pass


app = FastAPI(
    title="ProofHire API",
    description="Explainable AI Resume Screener - extraction, LLM evaluation, RBAC and candidate management",
    version="4.1.0",
    lifespan=lifespan,
)


def custom_openapi():
    """OpenAPI 3.0.3 + format: binary so Swagger UI (/docs) shows a real file picker."""
    if app.openapi_schema:
        return app.openapi_schema
    schema = get_openapi(title=app.title, version=app.version, description=app.description, routes=app.routes)
    schema["openapi"] = "3.0.3"
    for comp in schema.get("components", {}).get("schemas", {}).values():
        for prop in comp.get("properties", {}).values():
            if prop.get("type") == "array" and "items" in prop and (
                prop["items"].get("format") == "binary" or "contentMediaType" in prop["items"]
            ):
                prop["items"] = {"type": "string", "format": "binary"}
            elif prop.get("contentMediaType") == "application/octet-stream" or prop.get("format") == "binary":
                prop["type"], prop["format"] = "string", "binary"
                prop.pop("contentMediaType", None)
    app.openapi_schema = schema
    return schema


app.openapi = custom_openapi
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# =============================================================================
# Helpers
# =============================================================================

def safe_user_subdir(user_id: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", user_id).strip("._")
    if not cleaned:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid user identity.")
    user_dir = os.path.join(UPLOAD_DIR, cleaned)
    os.makedirs(user_dir, exist_ok=True)
    return user_dir


def safe_stored_filename(original: str) -> str:
    base, ext = os.path.splitext(os.path.basename(original.replace("\\", "/")))
    base = re.sub(r"[^A-Za-z0-9._-]+", "_", base).strip("._") or "resume"
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S_%f")
    return f"{base[:80]}_{stamp}{ext.lower()}"


def ensure_job_requirements(job: Dict[str, Any], user_id: str) -> Dict[str, Any]:
    needs_llm_retry = job.get("requirements_source") == "heuristic" and ai_agent.resolve_provider() != "heuristic"
    if not job.get("requirements") or needs_llm_retry:
        reqs, source, error = ai_agent.extract_requirements(job["title"], job["description"])
        if error and job.get("requirements"):
            return job
        save_job_requirements(job["id"], reqs, source, user_id=user_id)
        job = get_job_by_id(job["id"], user_id=user_id) or job
    return job


def evaluate_and_store(candidate_id: int, job: Dict[str, Any], resume_text: str, filename: str, user_id: str) -> None:
    result = ai_agent.evaluate_candidate(job["title"], job["requirements"], resume_text, filename)
    save_candidate_evaluation(
        candidate_id,
        result["evaluation"],
        status=result["status"],
        model=result["model"],
        error=result["error"],
        job_id=job["id"],
        job_master_id=job.get("job_master_id"),
        job_title_snapshot=job.get("title"),
        job_description_snapshot=job.get("description"),
        user_id=user_id,
    )


async def evaluate_many(items: List[Dict[str, Any]], job: Dict[str, Any], user_id: str) -> None:
    if not items:
        return
    sem = asyncio.Semaphore(LLM_CONCURRENCY)

    async def one(item):
        async with sem:
            await asyncio.to_thread(
                evaluate_and_store,
                item["id"],
                job,
                item["resume_text"],
                item["filename"],
                user_id,
            )

    await asyncio.gather(*(one(i) for i in items))


PENDING_VIEW = {
    "fitScore": 0, "fitBand": "Not Evaluated", "role": "", "location": "", "experience": "",
    "experienceYears": 0, "summary": "", "skills": [], "topStrength": "", "mainGap": "",
    "requirementMatches": [], "workHistory": [], "projects": [],
    "education": {"degree": "", "institution": "", "year": ""},
    "strengths": [], "gaps": [], "suggestedQuestions": [], "scoreBreakdown": None,
}


def candidate_view(candidate: Dict[str, Any], include_text: bool = False) -> Dict[str, Any]:
    evaluation = candidate.get("evaluation") or PENDING_VIEW
    hidden = {"evaluation", "file_path", "joined_job_title", "joined_job_description", "joined_job_master_id", "user_id"}
    view = {k: v for k, v in candidate.items() if k not in hidden}
    if not include_text:
        view.pop("resume_text", None)
    view.update(evaluation)
    view["evaluationStatus"] = candidate.get("evaluation_status") or "pending"
    view["evaluationError"] = candidate.get("evaluation_error")

    job_title_val = candidate.get("job_title_snapshot") or candidate.get("joined_job_title")
    job_desc_val = candidate.get("job_description_snapshot") or candidate.get("joined_job_description")
    job_master_val = candidate.get("job_master_id") or candidate.get("joined_job_master_id")
    if candidate.get("job_id") or job_title_val:
        view["job"] = {
            "id": candidate.get("job_id"),
            "title": job_title_val or "",
            "description": job_desc_val or "",
            "job_master_id": job_master_val,
        }
    return view


def _validate_workspace_job_master(job_master_id: Optional[int]) -> Optional[int]:
    if job_master_id is None:
        return None
    if not get_job_master_by_id(job_master_id, workspace_wide=True):
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Job Master ID {job_master_id} not found.")
    return job_master_id


def _ensure_candidate_read_access(candidate_id: int, current_user: AuthenticatedUser) -> None:
    if current_user.has_any_permission("manage_candidates", "review_feedback"):
        return
    if current_user.has_permission("view_assigned_interviews") and is_candidate_assigned_to_interviewer(candidate_id, current_user.user_id):
        return
    if current_user.has_any_permission("approve_candidates", "approve_final_hiring") and is_candidate_assigned_to_approver(candidate_id, current_user.user_id):
        return
    raise HTTPException(
        status.HTTP_403_FORBIDDEN,
        "Access denied: this candidate is not assigned to you.",
    )


def _ensure_final_review_candidate_access(candidate_id: int, current_user: AuthenticatedUser) -> None:
    if current_user.has_any_permission("finalize_hiring", "review_feedback", "manage_users"):
        return
    if current_user.has_permission("approve_final_hiring") and is_candidate_assigned_to_final_review(candidate_id, current_user.user_id):
        return
    raise HTTPException(
        status.HTTP_403_FORBIDDEN,
        "Access denied: this candidate is not assigned to you for final hiring approval.",
    )


# =============================================================================
# Health & Authenticated Profile Routes
# =============================================================================

@app.get("/")
def read_root():
    return {
        "status": "online",
        "service": "ProofHire Backend API",
        "version": app.version,
        "auth_configured": is_auth_configured(),
        "ai": ai_agent.llm_status(),
        "endpoints": {
            "auth_me": "GET /api/auth/me",
            "users": "GET /api/users (Super Admin)",
            "roles": "GET /api/roles (Super Admin)",
            "audit_logs": "GET /api/audit-logs (Super Admin)",
            "upload_resumes": "POST /api/resumes/upload",
            "get_candidates": "GET /api/candidates",
            "get_candidate": "GET /api/candidates/{id}",
            "get_candidate_resume": "GET /api/candidates/{id}/resume",
            "download_candidate_resume": "GET /api/candidates/{id}/download",
            "re_evaluate_candidate": "POST /api/candidates/{id}/evaluate",
            "re_evaluate_all": "POST /api/candidates/evaluate-all",
            "latest_job": "GET /api/jobs/latest",
            "llm_status": "GET /api/llm/status",
            "docs": "/docs",
        },
    }


@app.get("/api/auth/me")
def get_authenticated_profile(current_user: AuthenticatedUser = Depends(get_current_user)):
    """Return the verified Supabase identity + SQLite RBAC role and permissions."""
    return {
        "success": True,
        "user": {
            "id": current_user.user_id,
            "app_user_id": current_user.app_user_id,
            "email": current_user.email,
            "full_name": current_user.full_name,
            "role": current_user.role,
            "role_id": current_user.role_id,
            "role_name": current_user.role_name or current_user.role,
            "is_active": current_user.is_active,
            "permissions": sorted(current_user.permissions),
            "created_at": current_user.created_at,
            "last_login_at": current_user.last_login_at,
        },
    }


@app.get("/api/llm/status")
def get_llm_status(_current_user: AuthenticatedUser = Depends(get_current_user)):
    """Which provider/model is active and whether its API key is set."""
    return ai_agent.llm_status()


# =============================================================================
# User Management, Role Master & Audit Logs (Super Admin Only)
# =============================================================================

class CustomPermissionsPayload(BaseModel):
    granted: List[str] = Field(default_factory=list)
    revoked: List[str] = Field(default_factory=list)


class CreateUserPayload(BaseModel):
    full_name: str = Field(min_length=1, max_length=120)
    email: str = Field(min_length=3, max_length=254)
    role: str = Field(default="interviewer", min_length=1, max_length=64)
    role_id: Optional[int] = None
    is_active: bool = True
    supabase_user_id: Optional[str] = None
    custom_permissions: Optional[CustomPermissionsPayload] = None

    @field_validator("full_name")
    @classmethod
    def _clean_name(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Full name is required.")
        return cleaned

    @field_validator("email")
    @classmethod
    def _clean_email(cls, v: str) -> str:
        cleaned = v.strip().lower()
        if not re.match(r"^[^\s@]+@[^\s@]+\.[^\s@]{2,}$", cleaned):
            raise ValueError("Please provide a valid email address.")
        return cleaned


class UpdateUserPayload(BaseModel):
    full_name: Optional[str] = Field(default=None, min_length=1, max_length=120)
    email: Optional[str] = Field(default=None, min_length=3, max_length=254)
    role: Optional[str] = Field(default=None, min_length=1, max_length=64)
    role_id: Optional[int] = None
    is_active: Optional[bool] = None
    custom_permissions: Optional[CustomPermissionsPayload] = None

    @field_validator("email")
    @classmethod
    def _clean_email(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        cleaned = v.strip().lower()
        if not re.match(r"^[^\s@]+@[^\s@]+\.[^\s@]{2,}$", cleaned):
            raise ValueError("Please provide a valid email address.")
        return cleaned


class ChangeRolePayload(BaseModel):
    role: str = Field(min_length=1, max_length=64)
    role_id: Optional[int] = None


class ChangeStatusPayload(BaseModel):
    is_active: bool


class RoleMasterCreatePayload(BaseModel):
    role_name: str = Field(min_length=2, max_length=80)
    description: str = Field(default="", max_length=500)
    permissions: List[str] = Field(default_factory=list)
    is_active: bool = True
    role_key: Optional[str] = Field(default=None, max_length=64)


class RoleMasterUpdatePayload(BaseModel):
    role_name: Optional[str] = Field(default=None, min_length=2, max_length=80)
    description: Optional[str] = Field(default=None, max_length=500)
    permissions: Optional[List[str]] = None
    is_active: Optional[bool] = None
    reassign_to_role_id: Optional[int] = None


class RoleMasterDuplicatePayload(BaseModel):
    role_name: Optional[str] = Field(default=None, min_length=2, max_length=80)
    description: Optional[str] = Field(default=None, max_length=500)
    is_active: bool = True


class RoleMasterStatusPayload(BaseModel):
    is_active: bool
    reassign_to_role_id: Optional[int] = None


@app.get("/api/roles")
def get_roles_catalog(
    _current_user: AuthenticatedUser = Depends(require_permission("manage_users", "manage_permissions")),
):
    return {"success": True, **get_dynamic_role_catalog()}


@app.get("/api/role-master/permissions")
def get_role_master_permissions(
    _current_user: AuthenticatedUser = Depends(require_super_admin),
):
    return {
        "success": True,
        "count": len(ALL_PERMISSIONS),
        "permissions": [
            {
                "id": p,
                "label": PERMISSION_LABELS.get(p, p),
                "description": PERMISSION_DESCRIPTIONS.get(p, ""),
            }
            for p in ALL_PERMISSIONS
        ],
    }


@app.get("/api/role-master")
def list_role_master_endpoint(
    q: Optional[str] = None,
    role_status: Optional[str] = Query(None, alias="status"),
    _current_user: AuthenticatedUser = Depends(require_super_admin),
):
    roles = list_role_masters(search=q, status=role_status)
    return {
        "success": True,
        "count": len(roles),
        "roles": roles,
        "permissions": [
            {
                "id": p,
                "label": PERMISSION_LABELS.get(p, p),
                "description": PERMISSION_DESCRIPTIONS.get(p, ""),
            }
            for p in ALL_PERMISSIONS
        ],
    }


@app.get("/api/role-master/{role_id}")
def get_role_master_detail_endpoint(
    role_id: int,
    _current_user: AuthenticatedUser = Depends(require_super_admin),
):
    role_item = get_role_master_by_id(role_id)
    if not role_item:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Role ID {role_id} not found.")
    return {"success": True, "role": role_item}


@app.post("/api/role-master", status_code=status.HTTP_201_CREATED)
def create_role_master_endpoint(
    body: RoleMasterCreatePayload,
    current_user: AuthenticatedUser = Depends(require_super_admin),
):
    try:
        created = create_role_master(
            role_name=body.role_name,
            description=body.description,
            permissions=body.permissions,
            is_active=body.is_active,
            role_key=body.role_key,
            actor_user_id=current_user.user_id,
            actor_email=current_user.email,
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    return {"success": True, "role": created}


@app.put("/api/role-master/{role_id}")
def update_role_master_endpoint(
    role_id: int,
    body: RoleMasterUpdatePayload,
    current_user: AuthenticatedUser = Depends(require_super_admin),
):
    try:
        updated = update_role_master(
            role_id,
            role_name=body.role_name,
            description=body.description,
            permissions=body.permissions,
            is_active=body.is_active,
            reassign_to_role_id=body.reassign_to_role_id,
            actor_user_id=current_user.user_id,
            actor_email=current_user.email,
        )
    except RoleAssignedError as exc:
        return JSONResponse(
            status_code=status.HTTP_409_CONFLICT,
            content={
                "detail": str(exc),
                "assigned_user_count": exc.assigned_user_count,
                "requires_reassignment": True,
            },
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    if not updated:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Role ID {role_id} not found.")
    return {"success": True, "role": updated}


@app.post("/api/role-master/{role_id}/duplicate", status_code=status.HTTP_201_CREATED)
def duplicate_role_master_endpoint(
    role_id: int,
    body: Optional[RoleMasterDuplicatePayload] = None,
    current_user: AuthenticatedUser = Depends(require_super_admin),
):
    payload = body or RoleMasterDuplicatePayload()
    try:
        duplicated = duplicate_role_master(
            role_id,
            role_name=payload.role_name,
            description=payload.description,
            is_active=payload.is_active,
            actor_user_id=current_user.user_id,
            actor_email=current_user.email,
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    if not duplicated:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Role ID {role_id} not found.")
    return {"success": True, "role": duplicated}


@app.patch("/api/role-master/{role_id}/status")
def set_role_master_status_endpoint(
    role_id: int,
    body: RoleMasterStatusPayload,
    current_user: AuthenticatedUser = Depends(require_super_admin),
):
    try:
        updated = set_role_master_status(
            role_id,
            is_active=body.is_active,
            reassign_to_role_id=body.reassign_to_role_id,
            actor_user_id=current_user.user_id,
            actor_email=current_user.email,
        )
    except RoleAssignedError as exc:
        return JSONResponse(
            status_code=status.HTTP_409_CONFLICT,
            content={
                "detail": str(exc),
                "assigned_user_count": exc.assigned_user_count,
                "requires_reassignment": True,
            },
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    if not updated:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Role ID {role_id} not found.")
    return {"success": True, "role": updated}


@app.delete("/api/role-master/{role_id}")
def delete_role_master_endpoint(
    role_id: int,
    reassign_to_role_id: Optional[int] = Query(default=None),
    current_user: AuthenticatedUser = Depends(require_super_admin),
):
    try:
        deleted = delete_role_master(
            role_id,
            reassign_to_role_id=reassign_to_role_id,
            actor_user_id=current_user.user_id,
            actor_email=current_user.email,
        )
    except RoleAssignedError as exc:
        return JSONResponse(
            status_code=status.HTTP_409_CONFLICT,
            content={
                "detail": str(exc),
                "assigned_user_count": exc.assigned_user_count,
                "requires_reassignment": True,
            },
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    if not deleted:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Role ID {role_id} not found.")
    return {"success": True, "deleted": True}


@app.get("/api/users")
def list_users_endpoint(
    q: Optional[str] = None,
    role: Optional[str] = None,
    user_status: Optional[str] = Query(None, alias="status"),
    _current_user: AuthenticatedUser = Depends(require_permission("manage_users")),
):
    try:
        users = list_app_users(search=q, role=role, status=user_status)
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    return {"success": True, "count": len(users), "users": users}


@app.post("/api/users", status_code=status.HTTP_201_CREATED)
def create_user_endpoint(
    body: CreateUserPayload,
    current_user: AuthenticatedUser = Depends(require_permission("manage_users")),
):
    if get_app_user_by_email(body.email):
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"A user with email '{body.email}' already exists.",
        )
    try:
        created = create_app_user(
            full_name=body.full_name,
            email=body.email,
            role=body.role,
            role_id=body.role_id,
            is_active=body.is_active,
            custom_permissions=body.custom_permissions.model_dump() if body.custom_permissions else None,
            supabase_user_id=body.supabase_user_id,
            actor_user_id=current_user.user_id,
            actor_email=current_user.email,
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    return {"success": True, "user": created}


@app.put("/api/users/{app_user_id}")
def update_user_endpoint(
    app_user_id: int,
    body: UpdateUserPayload,
    current_user: AuthenticatedUser = Depends(require_permission("manage_users")),
):
    existing = get_app_user_by_id(app_user_id)
    if not existing:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"User ID {app_user_id} not found.")
    if body.email:
        conflict = get_app_user_by_email(body.email)
        if conflict and conflict["id"] != app_user_id:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                f"Another user already uses the email '{body.email}'.",
            )
    try:
        updated = update_app_user(
            app_user_id,
            full_name=body.full_name,
            email=body.email,
            role=body.role,
            role_id=body.role_id,
            is_active=body.is_active,
            custom_permissions=body.custom_permissions.model_dump() if body.custom_permissions else None,
            actor_user_id=current_user.user_id,
            actor_email=current_user.email,
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    return {"success": True, "user": updated}


@app.patch("/api/users/{app_user_id}/role")
def change_user_role_endpoint(
    app_user_id: int,
    body: ChangeRolePayload,
    current_user: AuthenticatedUser = Depends(require_permission("manage_users")),
):
    if not get_app_user_by_id(app_user_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"User ID {app_user_id} not found.")
    try:
        updated = update_app_user(
            app_user_id,
            role=body.role,
            role_id=body.role_id,
            actor_user_id=current_user.user_id,
            actor_email=current_user.email,
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    return {"success": True, "user": updated}


@app.patch("/api/users/{app_user_id}/status")
def change_user_status_endpoint(
    app_user_id: int,
    body: ChangeStatusPayload,
    current_user: AuthenticatedUser = Depends(require_permission("manage_users")),
):
    if not get_app_user_by_id(app_user_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"User ID {app_user_id} not found.")
    try:
        updated = update_app_user(
            app_user_id,
            is_active=body.is_active,
            actor_user_id=current_user.user_id,
            actor_email=current_user.email,
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    return {"success": True, "user": updated}


@app.patch("/api/users/{app_user_id}/permissions")
def update_user_permissions_endpoint(
    app_user_id: int,
    body: CustomPermissionsPayload,
    current_user: AuthenticatedUser = Depends(require_permission("manage_permissions")),
):
    if not get_app_user_by_id(app_user_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"User ID {app_user_id} not found.")
    try:
        updated = update_app_user(
            app_user_id,
            custom_permissions=body.model_dump(),
            actor_user_id=current_user.user_id,
            actor_email=current_user.email,
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    return {"success": True, "user": updated}


# =============================================================================
# Job Master & JD Generator Routes (Super Admin / Admin)
# =============================================================================

class JobMasterPayload(BaseModel):
    job_title: str = Field(min_length=1, max_length=200)
    department: str = ""
    employment_type: str = ""
    location: str = ""
    min_experience: Optional[float] = Field(default=None, ge=0, le=60)
    max_experience: Optional[float] = Field(default=None, ge=0, le=60)
    job_overview: str = ""
    job_description: str = ""
    key_responsibilities: List[str] = Field(default_factory=list)
    required_skills: List[str] = Field(default_factory=list)
    preferred_skills: List[str] = Field(default_factory=list)
    required_qualifications: List[str] = Field(default_factory=list)
    preferred_qualifications: List[str] = Field(default_factory=list)
    additional_requirements: str = ""
    status: Literal["active", "inactive"] = "active"

    @field_validator("job_title")
    @classmethod
    def _clean_title(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Job title is required.")
        return cleaned

    @model_validator(mode="after")
    def _check_exp_range(self):
        if self.min_experience is not None and self.max_experience is not None:
            if self.max_experience < self.min_experience:
                raise ValueError("Maximum experience must be greater than or equal to minimum experience.")
        return self


class GenerateJobDescriptionRequest(BaseModel):
    job_title: str = Field(min_length=1, max_length=200)
    department: str = ""
    min_experience: Optional[float] = Field(default=None, ge=0, le=60)
    max_experience: Optional[float] = Field(default=None, ge=0, le=60)
    job_description: str = ""
    required_skills: List[str] = Field(default_factory=list)
    preferred_skills: List[str] = Field(default_factory=list)
    required_qualifications: List[str] = Field(default_factory=list)
    preferred_qualifications: List[str] = Field(default_factory=list)
    additional_requirements: str = ""

    @field_validator("job_title")
    @classmethod
    def _clean_title(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Job title is required to generate a description.")
        return cleaned


@app.get("/api/jobs/latest")
def latest_job(_current_user: AuthenticatedUser = Depends(require_permission("manage_jobs"))):
    job = get_latest_job()
    if not job:
        return {"success": True, "job": None}
    job.pop("user_id", None)
    return {"success": True, "job": job}


@app.get("/api/jobs/search")
def search_jobs(
    q: str = Query("", description="Search job titles, departments, or skills"),
    include_inactive: bool = False,
    _current_user: AuthenticatedUser = Depends(require_permission("manage_jobs")),
):
    items = search_job_masters(query=q, include_inactive=include_inactive, workspace_wide=True)
    for item in items:
        item.pop("user_id", None)
    return {"success": True, "count": len(items), "jobs": items}


@app.post("/api/jobs/generate-description")
async def generate_job_description_endpoint(
    body: GenerateJobDescriptionRequest,
    _current_user: AuthenticatedUser = Depends(require_permission("manage_jobs")),
):
    try:
        result = await asyncio.to_thread(ai_agent.generate_job_description, body.model_dump())
        return {"success": True, **result}
    except ai_agent.LLMError as exc:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, str(exc)) from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, f"Failed to generate description: {exc}") from exc


@app.get("/api/jobs")
def get_jobs(
    q: Optional[str] = None,
    job_status: Optional[str] = Query(None, alias="status"),
    _current_user: AuthenticatedUser = Depends(require_permission("manage_jobs", "manage_interviews")),
):
    items = list_job_masters(search=q, status=job_status, workspace_wide=True)
    active_wfs = list_interview_workflows(status="active")
    wf_by_job = {wf["job_master_id"]: wf for wf in active_wfs if wf.get("job_master_id")}
    for item in items:
        item.pop("user_id", None)
        wf = wf_by_job.get(item["id"])
        item["active_workflow"] = (
            {
                "id": wf["id"],
                "name": wf["name"],
                "current_version_number": wf["current_version_number"],
                "round_count": wf["round_count"],
                "status": wf["status"],
            }
            if wf
            else None
        )
    return {"success": True, "count": len(items), "jobs": items}


@app.get("/api/jobs/{job_id}")
def get_job(
    job_id: int,
    _current_user: AuthenticatedUser = Depends(require_permission("manage_jobs")),
):
    job = get_job_master_by_id(job_id, workspace_wide=True)
    if not job:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Job Master ID {job_id} not found.")
    job.pop("user_id", None)
    return {"success": True, "job": job}


@app.post("/api/jobs", status_code=status.HTTP_201_CREATED)
def create_job(
    body: JobMasterPayload,
    current_user: AuthenticatedUser = Depends(require_permission("manage_jobs")),
):
    existing = get_job_master_by_title(body.job_title, workspace_wide=True)
    if existing:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"A Job Master record titled '{existing['job_title']}' already exists. Edit it instead of creating a duplicate.",
        )
    created = create_job_master(body.model_dump(), user_id=current_user.user_id)
    created.pop("user_id", None)
    return {"success": True, "job": created}


@app.put("/api/jobs/{job_id}")
def update_job(
    job_id: int,
    body: JobMasterPayload,
    _current_user: AuthenticatedUser = Depends(require_permission("manage_jobs")),
):
    current = get_job_master_by_id(job_id, workspace_wide=True)
    if not current:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Job Master ID {job_id} not found.")
    conflict = get_job_master_by_title(body.job_title, workspace_wide=True)
    if conflict and conflict["id"] != job_id:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"Another Job Master record already uses the title '{conflict['job_title']}'.",
        )
    updated = update_job_master(job_id, body.model_dump(), workspace_wide=True)
    if updated:
        updated.pop("user_id", None)
    return {"success": True, "job": updated}


@app.delete("/api/jobs/{job_id}")
def delete_job(
    job_id: int,
    _current_user: AuthenticatedUser = Depends(require_permission("manage_jobs")),
):
    result = delete_or_deactivate_job_master(job_id, workspace_wide=True)
    if not result:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Job Master ID {job_id} not found.")
    if result["action"] == "deactivated":
        if result.get("job"):
            result["job"].pop("user_id", None)
        return {
            "success": True,
            "action": "deactivated",
            "linked_count": result["linked_count"],
            "message": f"Job has {result['linked_count']} linked candidate evaluation(s), so it was marked Inactive to preserve historical records.",
            "job": result["job"],
        }
    return {"success": True, "action": "deleted", "linked_count": 0, "message": "Job Master deleted."}


# =============================================================================
# Resume Upload, Candidates & Interviewer Assignments
# =============================================================================

@app.post("/api/resumes/upload", status_code=status.HTTP_201_CREATED)
async def upload_resumes(
    files: List[UploadFile] = File(...),
    job_title: str = Form(""),
    job_description: str = Form(""),
    job_master_id: Optional[int] = Form(None),
    current_user: AuthenticatedUser = Depends(require_permission("manage_candidates")),
):
    """Upload PDF/DOCX resumes and evaluate them (Super Admin / Admin only)."""
    uid = current_user.user_id
    if not files:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "No files were provided for upload.")
    for f in files:
        if os.path.splitext(f.filename or "")[1].lower() not in ALLOWED_EXTENSIONS:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                f"Invalid file type for '{f.filename}'. Only .pdf and .docx files are permitted.",
            )

    _validate_workspace_job_master(job_master_id)

    title = job_title.strip() or DEFAULT_JOB_TITLE
    description = job_description.strip() or DEFAULT_JOB_DESCRIPTION
    job = get_or_create_job(title, description, user_id=uid, job_master_id=job_master_id)
    job = await asyncio.to_thread(ensure_job_requirements, job, uid)

    user_upload_dir = safe_user_subdir(uid)
    stored: List[Dict[str, Any]] = []
    errors: List[Dict[str, str]] = []

    for f in files:
        original = f.filename or "resume"
        ext = os.path.splitext(original)[1].lower()
        destination = os.path.join(user_upload_dir, safe_stored_filename(original))
        try:
            with open(destination, "wb") as buffer:
                shutil.copyfileobj(f.file, buffer)
            size = os.path.getsize(destination)
            if size > MAX_FILE_BYTES:
                raise ValueError(f"File is larger than {MAX_FILE_BYTES // (1024 * 1024)} MB")
            if size == 0:
                raise ValueError("File is empty")

            parsed = await asyncio.to_thread(parse_resume, destination, original)
            candidate = insert_candidate(
                name=parsed["name"], email=parsed["email"], phone=parsed["phone"],
                filename=original, file_path=destination, file_type=ext.lstrip("."),
                file_size=size, resume_text=parsed["resume_text"], user_id=uid, job_id=job["id"],
            )
            stored.append(candidate)
        except Exception as e:  # noqa: BLE001
            if os.path.exists(destination):
                try:
                    os.remove(destination)
                except OSError:
                    pass
            errors.append({"filename": original, "error": str(e)})

    if not stored and errors:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            {"message": "Failed to parse uploaded resumes.", "errors": errors},
        )

    await evaluate_many(stored, job, uid)

    candidates = [candidate_view(get_candidate_by_id(c["id"])) for c in stored]
    fallbacks = [c["filename"] for c in candidates if c["evaluationStatus"] != "llm"]
    return {
        "success": True,
        "message": f"Successfully parsed and evaluated {len(candidates)} resume(s).",
        "uploaded_count": len(candidates),
        "job": {"id": job["id"], "title": job["title"], "requirements": job["requirements"],
                "requirements_source": job["requirements_source"]},
        "candidates": candidates,
        "heuristic_fallback": fallbacks or None,
        "errors": errors or None,
    }


@app.get("/api/candidates")
def list_candidates(
    current_user: AuthenticatedUser = Depends(
        require_permission("manage_candidates", "view_assigned_interviews", "approve_candidates")
    ),
):
    """
    Super Admin / Admin: returns all workspace candidates (plus active shortlist status).
    Interviewer / Approver: returns only candidates assigned to them.
    """
    if current_user.has_permission("manage_candidates"):
        rows = get_all_candidates()
    else:
        rows = get_all_candidates(
            assigned_only_for=current_user.user_id if current_user.has_permission("view_assigned_interviews") else None,
            assigned_approver_only_for=current_user.user_id if current_user.has_any_permission("approve_candidates", "approve_final_hiring") else None,
        )
    candidates = [candidate_view(c) for c in rows]

    if current_user.has_permission("shortlist_candidates"):
        shortlist_data = list_shortlists(include_removed=False)
        by_cand_job = {
            (s["candidate_id"], s["job_id"]): s
            for s in shortlist_data["shortlists"]
        }
        for c in candidates:
            active_sl = by_cand_job.get((c["id"], c.get("job_id")))
            if active_sl:
                c["activeShortlist"] = {
                    "id": active_sl["id"],
                    "status": active_sl["status"],
                    "notes": active_sl["notes"],
                    "shortlisted_at": active_sl["shortlisted_at"],
                    "shortlisted_by_name": active_sl["shortlisted_by_name"],
                    "job_id": active_sl["job_id"],
                    "job_title": active_sl["job_title"],
                }

    candidates.sort(key=lambda c: (c.get("fitScore") or 0), reverse=True)
    return {"success": True, "count": len(candidates), "candidates": candidates}


@app.get("/api/candidates/{candidate_id}")
def get_candidate(
    candidate_id: int,
    current_user: AuthenticatedUser = Depends(
        require_permission("manage_candidates", "view_assigned_interviews", "approve_candidates", "approve_final_hiring")
    ),
):
    candidate = get_candidate_by_id(candidate_id)
    if not candidate:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Candidate with ID {candidate_id} not found.")
    _ensure_candidate_read_access(candidate_id, current_user)
    view = candidate_view(candidate, include_text=True)
    if current_user.has_permission("manage_interviews"):
        view["assignments"] = list_candidate_assignments(candidate_id)
    if current_user.has_permission("shortlist_candidates"):
        sl_info = get_candidate_shortlists(candidate_id)
        view["shortlists"] = sl_info["shortlists"]
        view["shortlistHistory"] = sl_info["history"]
    if current_user.has_any_permission("manage_interviews", "view_assigned_interviews", "approve_candidates", "approve_final_hiring"):
        view["interviewProcess"] = get_candidate_interview_process(
            candidate_id,
            job_id=candidate.get("job_id"),
        )
    if current_user.has_permission("manage_interviews"):
        view["assignedJobWorkflow"] = get_active_workflow_for_job(
            job_master_id=candidate.get("job_master_id"),
            job_title=candidate.get("job_title_snapshot"),
        )
    if current_user.has_any_permission(
        "manage_candidates",
        "review_feedback",
        "manage_interviews",
        "view_assigned_interviews",
        "approve_candidates",
        "approve_final_hiring",
    ):
        view["interviewEvaluation"] = get_candidate_interview_evaluation_summary(
            candidate_id,
            actor_user_id=current_user.user_id,
            can_review_feedback=current_user.has_any_permission("review_feedback", "approve_candidates", "approve_final_hiring"),
        )
    return {"success": True, "candidate": view}


@app.get("/api/candidates/{candidate_id}/resume")
def get_candidate_resume(
    candidate_id: int,
    current_user: AuthenticatedUser = Depends(
        require_permission("manage_candidates", "view_assigned_interviews", "approve_candidates", "approve_final_hiring")
    ),
):
    r = get_candidate_resume_text(candidate_id)
    if not r:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Resume text for candidate ID {candidate_id} not found.")
    _ensure_candidate_read_access(candidate_id, current_user)
    return {
        "success": True,
        "candidate_id": r["id"],
        "name": r["name"],
        "filename": r["filename"],
        "resume_text": r["resume_text"],
        "uploaded_at": r["uploaded_at"],
    }


@app.get("/api/candidates/{candidate_id}/download")
def download_candidate_resume(
    candidate_id: int,
    current_user: AuthenticatedUser = Depends(
        require_permission("manage_candidates", "view_assigned_interviews", "approve_candidates", "approve_final_hiring")
    ),
):
    info = get_candidate_file_info(candidate_id)
    if not info:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Candidate with ID {candidate_id} not found.")
    _ensure_candidate_read_access(candidate_id, current_user)
    file_path = os.path.abspath(info["file_path"])
    uploads_root = os.path.abspath(UPLOAD_DIR)
    if not file_path.startswith(uploads_root + os.sep) or not os.path.isfile(file_path):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Stored resume file could not be located.")
    media_type = (
        "application/pdf"
        if info["file_type"] == "pdf"
        else "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    )
    return FileResponse(path=file_path, filename=info["filename"], media_type=media_type)


class AssignInterviewerPayload(BaseModel):
    app_user_id: Optional[int] = None
    interviewer_user_id: Optional[str] = None
    notes: str = ""


@app.get("/api/interviewers")
def list_available_interviewers(
    _current_user: AuthenticatedUser = Depends(require_permission("manage_interviews")),
):
    users = [u for u in list_app_users(status="active") if u.get("supabase_user_id")]
    return {
        "success": True,
        "interviewers": [
            {
                "app_user_id": u["id"],
                "user_id": u["supabase_user_id"],
                "full_name": u["full_name"],
                "email": u["email"],
                "role": u["role"],
            }
            for u in users
        ],
    }


@app.get("/api/candidates/{candidate_id}/assignments")
def get_candidate_assignments_endpoint(
    candidate_id: int,
    _current_user: AuthenticatedUser = Depends(require_permission("manage_interviews")),
):
    if not get_candidate_by_id(candidate_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Candidate with ID {candidate_id} not found.")
    return {"success": True, "assignments": list_candidate_assignments(candidate_id)}


@app.post("/api/candidates/{candidate_id}/assignments", status_code=status.HTTP_201_CREATED)
def assign_interviewer_endpoint(
    candidate_id: int,
    body: AssignInterviewerPayload,
    current_user: AuthenticatedUser = Depends(require_permission("manage_interviews")),
):
    if not get_candidate_by_id(candidate_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Candidate with ID {candidate_id} not found.")

    target_uid = (body.interviewer_user_id or "").strip()
    if body.app_user_id is not None:
        target_user = get_app_user_by_id(body.app_user_id)
        if not target_user or not target_user.get("is_active"):
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Target interviewer user not found or inactive.")
        if not target_user.get("supabase_user_id"):
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                "Target user must sign in at least once before being assigned candidates.",
            )
        target_uid = target_user["supabase_user_id"]

    if not target_uid:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Specify app_user_id or interviewer_user_id.")

    assignment = assign_interviewer_to_candidate(
        candidate_id=candidate_id,
        interviewer_user_id=target_uid,
        assigned_by=current_user.user_id,
        notes=body.notes,
    )
    return {"success": True, "assignment": assignment}


@app.delete("/api/candidates/{candidate_id}/assignments/{interviewer_user_id}")
def unassign_interviewer_endpoint(
    candidate_id: int,
    interviewer_user_id: str,
    _current_user: AuthenticatedUser = Depends(require_permission("manage_interviews")),
):
    if not unassign_interviewer_from_candidate(candidate_id, interviewer_user_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Assignment not found.")
    return {"success": True, "message": "Interviewer unassigned."}


class EvaluateRequest(BaseModel):
    job_title: Optional[str] = None
    job_description: Optional[str] = None
    job_master_id: Optional[int] = None


def _job_for_request(
    body: Optional[EvaluateRequest],
    user_id: str,
    fallback_job_id: Optional[int] = None,
) -> Dict[str, Any]:
    if body and body.job_description and body.job_description.strip():
        _validate_workspace_job_master(body.job_master_id)
        return get_or_create_job(
            (body.job_title or "").strip() or DEFAULT_JOB_TITLE,
            body.job_description.strip(),
            user_id=user_id,
            job_master_id=body.job_master_id,
        )
    job = (get_job_by_id(fallback_job_id) if fallback_job_id else None) or get_latest_job()
    return job or get_or_create_job(DEFAULT_JOB_TITLE, DEFAULT_JOB_DESCRIPTION, user_id=user_id)


@app.post("/api/candidates/evaluate-all")
async def evaluate_all(
    body: Optional[EvaluateRequest] = None,
    current_user: AuthenticatedUser = Depends(require_permission("manage_candidates")),
):
    """Re-run AI evaluation for every workspace candidate (Super Admin / Admin only)."""
    uid = current_user.user_id
    job = await asyncio.to_thread(ensure_job_requirements, _job_for_request(body, uid), uid)
    items = [get_candidate_by_id(c["id"]) for c in get_all_candidates()]
    items = [i for i in items if i is not None]
    await evaluate_many(items, job, uid)
    candidates = [candidate_view(c) for c in get_all_candidates()]
    candidates.sort(key=lambda c: (c.get("fitScore") or 0), reverse=True)
    return {"success": True, "job": {"id": job["id"], "title": job["title"]}, "count": len(candidates),
            "candidates": candidates}


@app.post("/api/candidates/{candidate_id}/evaluate")
async def evaluate_one(
    candidate_id: int,
    body: Optional[EvaluateRequest] = None,
    current_user: AuthenticatedUser = Depends(require_permission("manage_candidates")),
):
    """Re-run AI evaluation for one candidate (Super Admin / Admin only)."""
    uid = current_user.user_id
    candidate = get_candidate_by_id(candidate_id)
    if not candidate:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Candidate with ID {candidate_id} not found.")
    job = await asyncio.to_thread(ensure_job_requirements, _job_for_request(body, uid, candidate.get("job_id")), uid)
    await asyncio.to_thread(evaluate_and_store, candidate_id, job, candidate["resume_text"], candidate["filename"], uid)
    return {"success": True, "candidate": candidate_view(get_candidate_by_id(candidate_id), include_text=True)}


@app.delete("/api/candidates/{candidate_id}")
def delete_single_candidate(
    candidate_id: int,
    _current_user: AuthenticatedUser = Depends(require_permission("manage_candidates")),
):
    if not delete_candidate_by_id(candidate_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Candidate with ID {candidate_id} not found.")
    return {"success": True, "message": f"Candidate with ID {candidate_id} was successfully deleted."}


@app.delete("/api/candidates")
def clear_all_candidates(
    _current_user: AuthenticatedUser = Depends(require_permission("manage_candidates")),
):
    deleted = delete_all_candidates()
    return {"success": True, "message": f"Successfully deleted {deleted} candidate(s).", "deleted_count": deleted}


# =============================================================================
# Candidate Shortlisting Routes (Part 2 - Admin / Super Admin Only)
# =============================================================================

ShortlistStatusLiteral = Literal[
    "Pending Review",
    "Shortlisted",
    "On Hold",
    "Rejected",
    "Moved to Interview",
]


class ShortlistCreatePayload(BaseModel):
    candidate_id: int = Field(gt=0)
    job_id: Optional[int] = Field(default=None, gt=0)
    job_master_id: Optional[int] = Field(default=None, gt=0)
    status: ShortlistStatusLiteral = "Shortlisted"
    notes: str = ""


class BulkShortlistPayload(BaseModel):
    candidate_ids: List[int] = Field(min_length=1)
    job_id: Optional[int] = Field(default=None, gt=0)
    job_master_id: Optional[int] = Field(default=None, gt=0)
    status: ShortlistStatusLiteral = "Shortlisted"
    notes: str = ""


class ShortlistStatusPayload(BaseModel):
    status: ShortlistStatusLiteral
    notes: Optional[str] = None
    reason: str = ""


class ShortlistNotesPayload(BaseModel):
    notes: str = ""


class ShortlistRemovePayload(BaseModel):
    reason: str = Field(min_length=1, max_length=1000)

    @field_validator("reason")
    @classmethod
    def _clean_reason(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Removal reason is required.")
        return cleaned


@app.get("/api/shortlists")
def list_shortlists_endpoint(
    q: Optional[str] = None,
    job_title: Optional[str] = None,
    job_id: Optional[int] = None,
    shortlist_status: Optional[str] = Query(None, alias="status"),
    sort_by: str = Query("date-desc"),
    include_removed: bool = False,
    _current_user: AuthenticatedUser = Depends(require_permission("shortlist_candidates")),
):
    data = list_shortlists(include_removed=include_removed)
    items = attach_shortlist_workflow_context(data["shortlists"])

    distinct_jobs_map: Dict[str, Dict[str, Any]] = {}
    for item in items:
        jt = (item.get("job_title") or "").strip()
        if jt and jt.lower() not in distinct_jobs_map:
            distinct_jobs_map[jt.lower()] = {
                "job_id": item.get("job_id"),
                "job_master_id": item.get("job_master_id"),
                "job_title": jt,
            }

    if q and q.strip():
        needle = q.strip().lower()
        items = [
            it
            for it in items
            if needle in (it.get("candidate_name") or "").lower()
            or needle in (it.get("candidate_email") or "").lower()
            or needle in (it.get("job_title") or "").lower()
        ]
    if job_id is not None:
        items = [it for it in items if it.get("job_id") == job_id]
    if job_title and job_title.strip() and job_title.strip().lower() != "all":
        jt_needle = job_title.strip().lower()
        items = [it for it in items if (it.get("job_title") or "").strip().lower() == jt_needle]
    if shortlist_status and shortlist_status.strip() and shortlist_status.strip().lower() != "all":
        try:
            target_status = normalize_shortlist_status(shortlist_status)
        except ValueError as exc:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
        items = [it for it in items if it.get("status") == target_status]

    if sort_by == "date-asc":
        items.sort(key=lambda it: (it.get("shortlisted_at") or "", it.get("id") or 0))
    elif sort_by == "score-desc":
        items.sort(key=lambda it: (it.get("fitScore") or 0, it.get("id") or 0), reverse=True)
    elif sort_by == "score-asc":
        items.sort(key=lambda it: (it.get("fitScore") or 0, it.get("id") or 0))
    else:
        items.sort(key=lambda it: (it.get("shortlisted_at") or "", it.get("id") or 0), reverse=True)

    return {
        "success": True,
        "count": len(items),
        "summary": data["summary"],
        "jobs": list(distinct_jobs_map.values()),
        "shortlists": items,
    }


@app.post("/api/shortlists", status_code=status.HTTP_201_CREATED)
def create_shortlist_endpoint(
    body: ShortlistCreatePayload,
    current_user: AuthenticatedUser = Depends(require_permission("shortlist_candidates")),
):
    try:
        record = shortlist_candidate(
            candidate_id=body.candidate_id,
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
            job_id=body.job_id,
            job_master_id=body.job_master_id,
            status_value=body.status,
            notes=body.notes,
        )
    except LookupError as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except FileExistsError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc





    return {"success": True, "shortlist": record}


@app.post("/api/shortlists/bulk", status_code=status.HTTP_201_CREATED)
def bulk_shortlist_endpoint(
    body: BulkShortlistPayload,
    current_user: AuthenticatedUser = Depends(require_permission("shortlist_candidates")),
):
    seen_ids = set()
    unique_ids = []
    for cid in body.candidate_ids:
        if cid > 0 and cid not in seen_ids:
            seen_ids.add(cid)
            unique_ids.append(cid)
    if not unique_ids:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Select at least one valid candidate.")

    created: List[Dict[str, Any]] = []
    skipped: List[Dict[str, Any]] = []
    actor_name = current_user.full_name or current_user.email or current_user.user_id

    for cid in unique_ids:
        try:
            rec = shortlist_candidate(
                candidate_id=cid,
                actor_user_id=current_user.user_id,
                actor_name=actor_name,
                job_id=body.job_id,
                job_master_id=body.job_master_id,
                status_value=body.status,
                notes=body.notes,
            )
            created.append(rec)
        except (LookupError, FileExistsError, ValueError) as exc:
            skipped.append({"candidate_id": cid, "reason": str(exc)})

    if not created and skipped:
        first_reason = skipped[0]["reason"]
        status_code = (
            status.HTTP_409_CONFLICT
            if all("already shortlisted" in s["reason"].lower() for s in skipped)
            else status.HTTP_400_BAD_REQUEST
        )
        raise HTTPException(status_code, {"message": first_reason, "skipped": skipped})

    return {
        "success": True,
        "created_count": len(created),
        "skipped_count": len(skipped),
        "shortlists": created,
        "skipped": skipped,
    }


@app.get("/api/shortlists/{shortlist_id}")
def get_shortlist_detail_endpoint(
    shortlist_id: int,
    _current_user: AuthenticatedUser = Depends(require_permission("shortlist_candidates")),
):
    record = get_shortlist_by_id(shortlist_id, include_history=True)
    if not record:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Shortlist record {shortlist_id} not found.")
    return {"success": True, "shortlist": record}


@app.get("/api/candidates/{candidate_id}/shortlists")
def get_candidate_shortlists_endpoint(
    candidate_id: int,
    _current_user: AuthenticatedUser = Depends(require_permission("shortlist_candidates")),
):
    if not get_candidate_by_id(candidate_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Candidate with ID {candidate_id} not found.")
    info = get_candidate_shortlists(candidate_id)
    return {"success": True, **info}


@app.patch("/api/shortlists/{shortlist_id}/status")
def update_shortlist_status_endpoint(
    shortlist_id: int,
    body: ShortlistStatusPayload,
    current_user: AuthenticatedUser = Depends(require_permission("shortlist_candidates")),
):
    try:
        updated = update_shortlist_status(
            shortlist_id=shortlist_id,
            new_status=body.status,
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
            notes=body.notes,
            reason=body.reason,
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    if not updated:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Shortlist record {shortlist_id} not found.")
    return {"success": True, "shortlist": updated}


@app.patch("/api/shortlists/{shortlist_id}/notes")
def update_shortlist_notes_endpoint(
    shortlist_id: int,
    body: ShortlistNotesPayload,
    current_user: AuthenticatedUser = Depends(require_permission("shortlist_candidates")),
):
    try:
        updated = update_shortlist_notes(
            shortlist_id=shortlist_id,
            notes=body.notes,
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    if not updated:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Shortlist record {shortlist_id} not found.")
    return {"success": True, "shortlist": updated}


@app.post("/api/shortlists/{shortlist_id}/remove")
def remove_shortlist_endpoint(
    shortlist_id: int,
    body: ShortlistRemovePayload,
    current_user: AuthenticatedUser = Depends(require_permission("shortlist_candidates")),
):
    try:
        removed = remove_from_shortlist(
            shortlist_id=shortlist_id,
            reason=body.reason,
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    if not removed:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Shortlist record {shortlist_id} not found.")
    return {"success": True, "shortlist": removed}


# =============================================================================
# Interview Workflow Builder & Process Initialization Routes (Part 3)
# =============================================================================


class WorkflowRoundPayload(BaseModel):
    round_name: str = Field(min_length=1, max_length=150)
    interview_type: str = Field(min_length=1, max_length=100)
    description: str = ""
    duration_minutes: int = Field(default=45, ge=5, le=480)
    is_mandatory: bool = True
    approval_required: bool = True
    allow_multiple_interviewers: bool = False
    scoring_enabled: bool = False
    min_passing_score: Optional[float] = Field(default=None, ge=0, le=100)
    min_passing_criteria: str = ""
    written_feedback_mandatory: bool = True
    decision_mandatory: bool = True
    decision_options: List[str] = Field(default_factory=lambda: list(WORKFLOW_DECISION_OPTIONS))
    interviewer_instructions: str = ""
    approval_rule: Optional[Dict[str, Any]] = None

    @field_validator("round_name")
    @classmethod
    def _clean_round_name(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Round name is required.")
        return cleaned


class WorkflowCreatePayload(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    description: str = ""
    job_master_id: Optional[int] = Field(default=None, gt=0)
    status: Literal["active", "inactive"] = "inactive"
    replace_existing: bool = False
    rounds: List[WorkflowRoundPayload] = Field(min_length=1)

    @field_validator("name")
    @classmethod
    def _clean_wf_name(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Workflow name is required.")
        return cleaned


class WorkflowUpdatePayload(WorkflowCreatePayload):
    change_note: str = ""


class WorkflowPreviewPayload(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    description: str = ""
    job_master_id: Optional[int] = Field(default=None, gt=0)
    rounds: List[WorkflowRoundPayload] = Field(min_length=1)


class WorkflowActivatePayload(BaseModel):
    job_master_id: Optional[int] = Field(default=None, gt=0)
    replace_existing: bool = False


class WorkflowDuplicatePayload(BaseModel):
    name: Optional[str] = None
    job_master_id: Optional[int] = Field(default=None, gt=0)


class WorkflowAssignPayload(BaseModel):
    job_master_id: int = Field(gt=0)
    activate: bool = True
    replace_existing: bool = False


class JobWorkflowActionPayload(BaseModel):
    workflow_id: int = Field(gt=0)
    activate: bool = True
    replace_existing: bool = False


class InitiateInterviewProcessPayload(BaseModel):
    shortlist_id: Optional[int] = Field(default=None, gt=0)
    workflow_id: Optional[int] = Field(default=None, gt=0)
    notes: str = ""


@app.get("/api/workflows/metadata")
def get_workflow_metadata(
    _current_user: AuthenticatedUser = Depends(require_permission("manage_interviews")),
):
    return {
        "success": True,
        "interview_types": list(WORKFLOW_INTERVIEW_TYPES),
        "decision_options": list(WORKFLOW_DECISION_OPTIONS),
    }


@app.post("/api/workflows/preview")
def preview_workflow_endpoint(
    body: WorkflowPreviewPayload,
    _current_user: AuthenticatedUser = Depends(require_permission("manage_interviews")),
):
    try:
        preview = build_workflow_preview(
            name=body.name,
            description=body.description,
            job_master_id=body.job_master_id,
            rounds=[r.model_dump() for r in body.rounds],
        )
        return {"success": True, "preview": preview}
    except LookupError as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@app.get("/api/workflows")
def list_workflows_endpoint(
    q: Optional[str] = None,
    job_master_id: Optional[int] = None,
    workflow_status: Optional[str] = Query(None, alias="status"),
    _current_user: AuthenticatedUser = Depends(require_permission("manage_interviews")),
):
    items = list_interview_workflows(q=q, job_master_id=job_master_id, status=workflow_status)
    return {"success": True, "count": len(items), "workflows": items}


@app.post("/api/workflows", status_code=status.HTTP_201_CREATED)
def create_workflow_endpoint(
    body: WorkflowCreatePayload,
    current_user: AuthenticatedUser = Depends(require_permission("manage_interviews")),
):
    try:
        wf = create_interview_workflow(
            name=body.name,
            description=body.description,
            job_master_id=body.job_master_id,
            status_value=body.status,
            replace_existing=body.replace_existing,
            rounds=[r.model_dump() for r in body.rounds],
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
        return {"success": True, "workflow": wf}
    except LookupError as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except FileExistsError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc





@app.get("/api/workflows/{workflow_id}")
def get_workflow_endpoint(
    workflow_id: int,
    _current_user: AuthenticatedUser = Depends(require_permission("manage_interviews")),
):
    wf = get_interview_workflow_by_id(workflow_id, include_versions=True)
    if not wf:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Interview workflow ID {workflow_id} not found.")
    return {"success": True, "workflow": wf}


@app.put("/api/workflows/{workflow_id}")
def update_workflow_endpoint(
    workflow_id: int,
    body: WorkflowUpdatePayload,
    current_user: AuthenticatedUser = Depends(require_permission("manage_interviews")),
):
    try:
        wf = update_interview_workflow(
            workflow_id,
            name=body.name,
            description=body.description,
            job_master_id=body.job_master_id,
            status_value=body.status,
            replace_existing=body.replace_existing,
            change_note=body.change_note,
            rounds=[r.model_dump() for r in body.rounds],
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
    except LookupError as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except FileExistsError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc





    if not wf:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Interview workflow ID {workflow_id} not found.")
    return {"success": True, "workflow": wf}


@app.post("/api/workflows/{workflow_id}/activate")
def activate_workflow_endpoint(
    workflow_id: int,
    body: Optional[WorkflowActivatePayload] = None,
    current_user: AuthenticatedUser = Depends(require_permission("manage_interviews")),
):
    payload = body or WorkflowActivatePayload()
    try:
        wf = activate_interview_workflow(
            workflow_id,
            job_master_id=payload.job_master_id,
            replace_existing=payload.replace_existing,
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
    except LookupError as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except FileExistsError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc





    if not wf:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Interview workflow ID {workflow_id} not found.")
    return {"success": True, "workflow": wf}


@app.post("/api/workflows/{workflow_id}/deactivate")
def deactivate_workflow_endpoint(
    workflow_id: int,
    current_user: AuthenticatedUser = Depends(require_permission("manage_interviews")),
):
    wf = deactivate_interview_workflow(
        workflow_id,
        actor_user_id=current_user.user_id,
        actor_name=current_user.full_name or current_user.email or current_user.user_id,
    )
    if not wf:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Interview workflow ID {workflow_id} not found.")
    return {"success": True, "workflow": wf}


@app.post("/api/workflows/{workflow_id}/duplicate", status_code=status.HTTP_201_CREATED)
def duplicate_workflow_endpoint(
    workflow_id: int,
    body: Optional[WorkflowDuplicatePayload] = None,
    current_user: AuthenticatedUser = Depends(require_permission("manage_interviews")),
):
    payload = body or WorkflowDuplicatePayload()
    try:
        wf = duplicate_interview_workflow(
            workflow_id,
            new_name=payload.name,
            target_job_master_id=payload.job_master_id,
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
    except LookupError as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc

    if not wf:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Interview workflow ID {workflow_id} not found.")
    return {"success": True, "workflow": wf}


@app.post("/api/workflows/{workflow_id}/assign")
def assign_workflow_endpoint(
    workflow_id: int,
    body: WorkflowAssignPayload,
    current_user: AuthenticatedUser = Depends(require_permission("manage_interviews")),
):
    try:
        wf = assign_workflow_to_job(
            workflow_id,
            body.job_master_id,
            activate=body.activate,
            replace_existing=body.replace_existing,
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
    except LookupError as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except FileExistsError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc





    if not wf:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Interview workflow ID {workflow_id} not found.")
    return {"success": True, "workflow": wf}


@app.get("/api/jobs/{job_id}/workflow")
def get_job_workflow_endpoint(
    job_id: int,
    _current_user: AuthenticatedUser = Depends(require_permission("manage_jobs", "manage_interviews")),
):
    job = get_job_master_by_id(job_id, workspace_wide=True)
    if not job:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Job Master ID {job_id} not found.")
    info = list_workflows_for_job(job_id)
    return {"success": True, **info}


@app.post("/api/jobs/{job_id}/workflow")
def set_job_workflow_endpoint(
    job_id: int,
    body: JobWorkflowActionPayload,
    current_user: AuthenticatedUser = Depends(require_permission("manage_interviews")),
):
    try:
        wf = assign_workflow_to_job(
            body.workflow_id,
            job_id,
            activate=body.activate,
            replace_existing=body.replace_existing,
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
    except LookupError as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except FileExistsError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc





    if not wf:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Interview workflow ID {body.workflow_id} not found.")
    return {"success": True, "workflow": wf}


@app.get("/api/candidates/{candidate_id}/interview-process")
def get_candidate_interview_process_endpoint(
    candidate_id: int,
    current_user: AuthenticatedUser = Depends(
        require_permission("manage_interviews", "view_assigned_interviews", "approve_candidates", "approve_final_hiring")
    ),
):
    candidate = get_candidate_by_id(candidate_id)
    if not candidate:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Candidate with ID {candidate_id} not found.")
    _ensure_candidate_read_access(candidate_id, current_user)

    process = get_candidate_interview_process(candidate_id, job_id=candidate.get("job_id"))
    payload: Dict[str, Any] = {"success": True, "process": process}
    if current_user.has_permission("manage_interviews"):
        payload["available_workflow"] = get_active_workflow_for_job(
            job_master_id=candidate.get("job_master_id"),
            job_title=candidate.get("job_title_snapshot"),
        )
    return payload


@app.post("/api/candidates/{candidate_id}/interview-process", status_code=status.HTTP_201_CREATED)
def initiate_candidate_interview_process_endpoint(
    candidate_id: int,
    body: Optional[InitiateInterviewProcessPayload] = None,
    current_user: AuthenticatedUser = Depends(require_permission("manage_interviews")),
):
    payload = body or InitiateInterviewProcessPayload()
    try:
        proc = initiate_candidate_interview_process(
            candidate_id=candidate_id,
            shortlist_id=payload.shortlist_id,
            workflow_id=payload.workflow_id,
            notes=payload.notes,
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
        return {"success": True, "process": proc}
    except LookupError as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except FileExistsError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


# =============================================================================
# Interview Assignment, Scheduling, My Interviews & Notifications (Part 4)
# =============================================================================


class RoundAssignInterviewersPayload(BaseModel):
    interviewer_user_ids: List[str] = Field(min_length=1)
    reason: str = ""
    notes: str = ""


class RoundConflictCheckPayload(BaseModel):
    interview_date: str = Field(min_length=8, max_length=20)
    start_time: str = Field(min_length=4, max_length=10)
    end_time: Optional[str] = None
    duration_minutes: Optional[int] = Field(default=None, ge=5, le=480)
    timezone: str = "UTC"
    interviewer_user_ids: Optional[List[str]] = None


class RoundSchedulePayload(BaseModel):
    interview_date: str = Field(min_length=8, max_length=20)
    start_time: str = Field(min_length=4, max_length=10)
    end_time: Optional[str] = None
    duration_minutes: Optional[int] = Field(default=None, ge=5, le=480)
    timezone: str = "UTC"
    interview_mode: Literal["Online", "In-person", "Telephone"]
    meeting_location: str = Field(min_length=1, max_length=500)
    additional_instructions: str = ""

    @field_validator("meeting_location")
    @classmethod
    def _clean_location(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Meeting link, office location, or contact instructions are required.")
        return cleaned


class RoundReschedulePayload(BaseModel):
    interview_date: str = Field(min_length=8, max_length=20)
    start_time: str = Field(min_length=4, max_length=10)
    end_time: Optional[str] = None
    duration_minutes: Optional[int] = Field(default=None, ge=5, le=480)
    timezone: str = "UTC"
    interview_mode: Optional[Literal["Online", "In-person", "Telephone"]] = None
    meeting_location: Optional[str] = None
    additional_instructions: Optional[str] = None
    reason: str = ""


class RoundCancelPayload(BaseModel):
    reason: str = Field(min_length=1, max_length=1000)

    @field_validator("reason")
    @classmethod
    def _clean_cancel_reason(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("A cancellation reason is required.")
        return cleaned


@app.get("/api/interviews/metadata")
def get_interview_scheduling_metadata(
    _current_user: AuthenticatedUser = Depends(require_permission("manage_interviews", "view_assigned_interviews")),
):
    return {
        "success": True,
        "statuses": list(INTERVIEW_ROUND_STATUSES),
        "modes": list(INTERVIEW_MODES),
        "timezones": list(COMMON_TIMEZONES),
    }


class DirectAssignmentSchedulePayload(BaseModel):
    job_master_id: int = Field(gt=0)
    candidate_id: int = Field(gt=0)
    workflow_id: int = Field(gt=0)
    sequence_order: int = Field(ge=1, le=20)
    interviewer_user_ids: List[str] = Field(min_length=1)
    interview_date: str = Field(min_length=8, max_length=20)
    start_time: str = Field(min_length=4, max_length=10)
    duration_minutes: Optional[int] = Field(default=None, ge=5, le=480)
    timezone: str = "UTC"
    interview_mode: Literal["Online", "In-person", "Telephone"]
    meeting_location: str = Field(min_length=1, max_length=500)
    additional_instructions: str = ""
    notes: str = ""


@app.get("/api/interviews/assignment-options")
def get_interview_assignment_options_endpoint(
    job_master_id: Optional[int] = None,
    _current_user: AuthenticatedUser = Depends(require_permission("manage_interviews")),
):
    data = get_interview_assignment_options(job_master_id=job_master_id)
    return {"success": True, **data}


@app.post("/api/interviews/assignments", status_code=status.HTTP_201_CREATED)
def create_direct_interview_assignment_endpoint(
    body: DirectAssignmentSchedulePayload,
    current_user: AuthenticatedUser = Depends(require_permission("manage_interviews")),
):
    try:
        scheduled = create_and_schedule_interview_assignment(
            job_master_id=body.job_master_id,
            candidate_id=body.candidate_id,
            workflow_id=body.workflow_id,
            sequence_order=body.sequence_order,
            interviewer_user_ids=body.interviewer_user_ids,
            interview_date=body.interview_date,
            start_time=body.start_time,
            duration_minutes=body.duration_minutes,
            timezone_name=body.timezone,
            interview_mode=body.interview_mode,
            meeting_location=body.meeting_location,
            additional_instructions=body.additional_instructions,
            notes=body.notes,
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
    except LookupError as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except FileExistsError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    return {"success": True, "round": scheduled}


@app.get("/api/interviews/assignments")
def list_interview_assignments_endpoint(
    q: Optional[str] = None,
    job_master_id: Optional[int] = None,
    job_title: Optional[str] = None,
    round_name: Optional[str] = None,
    interviewer_user_id: Optional[str] = None,
    interview_status: Optional[str] = Query(None, alias="status"),
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    _current_user: AuthenticatedUser = Depends(require_permission("manage_interviews")),
):
    data = list_interview_processes_with_rounds(
        q=q,
        job_master_id=job_master_id,
        job_title=job_title,
        round_name=round_name,
        interviewer_user_id=interviewer_user_id,
        status=interview_status,
        start_date=start_date,
        end_date=end_date,
    )
    return {"success": True, **data}


@app.get("/api/interviews/rounds/{round_instance_id}")
def get_interview_round_detail_endpoint(
    round_instance_id: int,
    current_user: AuthenticatedUser = Depends(require_permission("manage_interviews", "view_assigned_interviews")),
):
    detail = get_interview_round_detail(
        round_instance_id,
        include_history=True,
        viewer_user_id=current_user.user_id,
    )
    if not detail:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Interview round {round_instance_id} not found.")
    if not current_user.has_permission("manage_interviews"):
        if not is_user_assigned_to_round(round_instance_id, current_user.user_id):
            raise HTTPException(
                status.HTTP_403_FORBIDDEN,
                "Access denied: this interview round is not assigned to you.",
            )
    return {"success": True, "round": detail}


@app.post("/api/interviews/rounds/{round_instance_id}/assign")
def assign_round_interviewers_endpoint(
    round_instance_id: int,
    body: RoundAssignInterviewersPayload,
    current_user: AuthenticatedUser = Depends(require_permission("manage_interviews")),
):
    try:
        updated = assign_interviewers_to_round(
            round_instance_id,
            interviewer_user_ids=body.interviewer_user_ids,
            reason=body.reason,
            notes=body.notes,
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
    except FileExistsError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc

    if not updated:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Interview round {round_instance_id} not found.")
    return {"success": True, "round": updated}


@app.post("/api/interviews/rounds/{round_instance_id}/check-conflicts")
def check_round_conflicts_endpoint(
    round_instance_id: int,
    body: RoundConflictCheckPayload,
    _current_user: AuthenticatedUser = Depends(require_permission("manage_interviews")),
):
    try:
        result = check_round_schedule_conflicts(
            round_instance_id,
            interview_date=body.interview_date,
            start_time=body.start_time,
            end_time=body.end_time,
            duration_minutes=body.duration_minutes,
            timezone_name=body.timezone,
            interviewer_user_ids=body.interviewer_user_ids,
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc

    if not result:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Interview round {round_instance_id} not found.")
    return {"success": True, **result}


@app.post("/api/interviews/rounds/{round_instance_id}/schedule")
def schedule_round_endpoint(
    round_instance_id: int,
    body: RoundSchedulePayload,
    current_user: AuthenticatedUser = Depends(require_permission("manage_interviews")),
):
    try:
        updated = schedule_interview_round(
            round_instance_id,
            interview_date=body.interview_date,
            start_time=body.start_time,
            end_time=body.end_time,
            duration_minutes=body.duration_minutes,
            timezone_name=body.timezone,
            interview_mode=body.interview_mode,
            meeting_location=body.meeting_location,
            additional_instructions=body.additional_instructions,
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
    except FileExistsError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc

    if not updated:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Interview round {round_instance_id} not found.")
    return {"success": True, "round": updated}


@app.post("/api/interviews/rounds/{round_instance_id}/reschedule")
def reschedule_round_endpoint(
    round_instance_id: int,
    body: RoundReschedulePayload,
    current_user: AuthenticatedUser = Depends(require_permission("manage_interviews")),
):
    try:
        updated = reschedule_interview_round(
            round_instance_id,
            interview_date=body.interview_date,
            start_time=body.start_time,
            end_time=body.end_time,
            duration_minutes=body.duration_minutes,
            timezone_name=body.timezone,
            interview_mode=body.interview_mode,
            meeting_location=body.meeting_location,
            additional_instructions=body.additional_instructions,
            reason=body.reason,
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
    except FileExistsError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc

    if not updated:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Interview round {round_instance_id} not found.")
    return {"success": True, "round": updated}


@app.post("/api/interviews/rounds/{round_instance_id}/cancel")
def cancel_round_endpoint(
    round_instance_id: int,
    body: RoundCancelPayload,
    current_user: AuthenticatedUser = Depends(require_permission("manage_interviews")),
):
    try:
        updated = cancel_interview_round(
            round_instance_id,
            reason=body.reason,
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc

    if not updated:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Interview round {round_instance_id} not found.")
    return {"success": True, "round": updated}


@app.get("/api/interviews/rounds/{round_instance_id}/history")
def get_round_history_endpoint(
    round_instance_id: int,
    current_user: AuthenticatedUser = Depends(require_permission("manage_interviews", "view_assigned_interviews")),
):
    detail = get_interview_round_detail(round_instance_id, include_history=False)
    if not detail:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Interview round {round_instance_id} not found.")
    if not current_user.has_permission("manage_interviews"):
        if not is_user_assigned_to_round(round_instance_id, current_user.user_id):
            raise HTTPException(
                status.HTTP_403_FORBIDDEN,
                "Access denied: this interview round is not assigned to you.",
            )
    history = get_round_schedule_history(round_instance_id)
    return {"success": True, "history": history}


class PreparationNotePayload(BaseModel):
    notes: str = Field(default="", max_length=15000)
    conduct_data: Optional[Dict[str, Any]] = None


class RoundLifecyclePayload(BaseModel):
    status: Literal["In Progress", "Completed"]
    reason: str = Field(default="", max_length=500)


@app.get("/api/interviews/rounds/{round_instance_id}/preparation-notes")
def get_round_preparation_note_endpoint(
    round_instance_id: int,
    current_user: AuthenticatedUser = Depends(require_permission("manage_interviews", "view_assigned_interviews")),
):
    detail = get_interview_round_detail(round_instance_id, include_history=False)
    if not detail:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Interview round {round_instance_id} not found.")
    if not current_user.has_permission("manage_interviews"):
        if not is_user_assigned_to_round(round_instance_id, current_user.user_id):
            raise HTTPException(
                status.HTTP_403_FORBIDDEN,
                "Access denied: this interview round is not assigned to you.",
            )
    note = get_interviewer_preparation_note(round_instance_id, author_user_id=current_user.user_id)
    return {"success": True, "note": note}


@app.put("/api/interviews/rounds/{round_instance_id}/preparation-notes")
def save_round_preparation_note_endpoint(
    round_instance_id: int,
    body: PreparationNotePayload,
    current_user: AuthenticatedUser = Depends(require_permission("manage_interviews", "view_assigned_interviews")),
):
    detail = get_interview_round_detail(round_instance_id, include_history=False)
    if not detail:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Interview round {round_instance_id} not found.")
    if not current_user.has_permission("manage_interviews"):
        if not is_user_assigned_to_round(round_instance_id, current_user.user_id):
            raise HTTPException(
                status.HTTP_403_FORBIDDEN,
                "Access denied: this interview round is not assigned to you.",
            )
    saved = upsert_interviewer_preparation_note(
        round_instance_id,
        author_user_id=current_user.user_id,
        author_name=current_user.full_name or current_user.email or current_user.user_id,
        notes=body.notes,
        conduct_data=body.conduct_data,
    )
    if body.conduct_data is not None:
        audit_timeline_service.append_audit_log(
            action="conduct_interview_notes_saved",
            category="Interview Conduct",
            entity_type="candidate_interview_round",
            entity_id=str(round_instance_id),
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
            reason="Saved conduct interview questions and preparation notes.",
            source="Manual",
        )
    return {"success": True, "note": saved}


@app.post("/api/interviews/rounds/{round_instance_id}/start")
def start_interview_round_endpoint(
    round_instance_id: int,
    current_user: AuthenticatedUser = Depends(require_permission("manage_interviews", "view_assigned_interviews")),
):
    try:
        updated = transition_interview_round_lifecycle(
            round_instance_id,
            target_status="In Progress",
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
            can_manage_interviews=current_user.has_permission("manage_interviews"),
        )
    except PermissionError as exc:
        raise HTTPException(status.HTTP_403_FORBIDDEN, str(exc)) from exc
    except FileExistsError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc

    if not updated:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Interview round {round_instance_id} not found.")
    return {"success": True, "round": updated}


@app.patch("/api/interviews/rounds/{round_instance_id}/lifecycle")
def update_interview_round_lifecycle_endpoint(
    round_instance_id: int,
    body: RoundLifecyclePayload,
    current_user: AuthenticatedUser = Depends(require_permission("manage_interviews", "view_assigned_interviews")),
):
    try:
        updated = transition_interview_round_lifecycle(
            round_instance_id,
            target_status=body.status,
            reason=body.reason,
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
            can_manage_interviews=current_user.has_permission("manage_interviews"),
        )
    except PermissionError as exc:
        raise HTTPException(status.HTTP_403_FORBIDDEN, str(exc)) from exc
    except FileExistsError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc

    if not updated:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Interview round {round_instance_id} not found.")
    return {"success": True, "round": updated}


@app.get("/api/my-interviews")
def list_my_interviews_endpoint(
    q: Optional[str] = None,
    job_title: Optional[str] = None,
    round_name: Optional[str] = None,
    interview_status: Optional[str] = Query(None, alias="status"),
    quick_filter: Optional[str] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    viewer_timezone: str = "UTC",
    interviewer_user_id: Optional[str] = None,
    current_user: AuthenticatedUser = Depends(require_permission("view_assigned_interviews")),
):
    target_uid = current_user.user_id
    if interviewer_user_id and interviewer_user_id.strip() and interviewer_user_id.strip() != current_user.user_id:
        if not current_user.has_permission("manage_interviews"):
            raise HTTPException(
                status.HTTP_403_FORBIDDEN,
                "Access denied: you may only view your own assigned interviews.",
            )
        target_uid = interviewer_user_id.strip()

    data = list_my_interviews(
        target_uid,
        q=q,
        job_title=job_title,
        round_name=round_name,
        status=interview_status,
        quick_filter=quick_filter,
        start_date=start_date,
        end_date=end_date,
        viewer_timezone=viewer_timezone,
    )
    return {"success": True, **data}


class NotificationPreferencesPayload(BaseModel):
    in_app_enabled: Optional[bool] = None
    reminder_enabled: Optional[bool] = None
    browser_push_enabled: Optional[bool] = None
    daily_summary_enabled: Optional[bool] = None
    quiet_hours_enabled: Optional[bool] = None
    quiet_hours_start: Optional[str] = None
    quiet_hours_end: Optional[str] = None
    timezone: Optional[str] = None
    interview_reminder_minutes: Optional[List[int]] = None
    feedback_overdue_hours: Optional[int] = Field(default=None, ge=1, le=720)
    approval_pending_hours: Optional[int] = Field(default=None, ge=1, le=720)
    category_toggles: Optional[Dict[str, bool]] = None


class NotificationRulesPayload(BaseModel):
    interview_reminder_minutes: Optional[List[int]] = None
    starting_soon_minutes: Optional[int] = Field(default=None, ge=5, le=240)
    feedback_due_hours: Optional[int] = Field(default=None, ge=1, le=720)
    feedback_escalation_hours: Optional[int] = Field(default=None, ge=1, le=720)
    approval_reminder_hours: Optional[int] = Field(default=None, ge=1, le=720)
    approval_escalation_hours: Optional[int] = Field(default=None, ge=1, le=720)
    scheduling_overdue_hours: Optional[int] = Field(default=None, ge=1, le=720)
    final_review_reminder_hours: Optional[int] = Field(default=None, ge=1, le=720)
    mandatory_categories: Optional[List[str]] = None
    max_user_interview_reminder_minutes: Optional[int] = Field(default=None, ge=15, le=10080)
    max_user_feedback_hours: Optional[int] = Field(default=None, ge=1, le=720)
    max_user_approval_hours: Optional[int] = Field(default=None, ge=1, le=720)
    scheduler_interval_seconds: Optional[int] = Field(default=None, ge=15, le=3600)
    escalation_enabled: Optional[bool] = None


@app.get("/api/notifications")
def list_notifications_endpoint(
    unread_only: bool = False,
    category: Optional[str] = Query(default=None),
    priority: Optional[str] = Query(default=None),
    q: Optional[str] = Query(default=None),
    start_date: Optional[str] = Query(default=None),
    end_date: Optional[str] = Query(default=None),
    view_filter: Optional[str] = Query(default=None),
    limit: int = Query(default=50, ge=1, le=200),
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    data = list_user_notifications(
        current_user.user_id,
        unread_only=unread_only,
        limit=limit,
        category=category,
        priority=priority,
        q=q,
        start_date=start_date,
        end_date=end_date,
        view_filter=view_filter,
    )
    return {
        "success": True,
        "categories": list(NOTIFICATION_CATEGORIES),
        "priorities": list(NOTIFICATION_PRIORITIES),
        **data,
    }


@app.get("/api/notifications/unread-count")
def notifications_unread_count_endpoint(
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    data = list_user_notifications(current_user.user_id, unread_only=True, limit=1)
    return {"success": True, "unread_count": data["unread_count"], "counts": data.get("counts", {})}


@app.post("/api/notifications/read-all")
def mark_all_notifications_read_endpoint(
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    res = mark_notification_read(current_user.user_id, notification_id=None)
    return {"success": True, **res}


@app.get("/api/notifications/preferences")
def get_notification_preferences_endpoint(
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    prefs = notifications_engine.get_notification_preferences(current_user.user_id)
    return {"success": True, "preferences": prefs, "timezones": list(COMMON_TIMEZONES)}


@app.put("/api/notifications/preferences")
def update_notification_preferences_endpoint(
    payload: NotificationPreferencesPayload,
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    try:
        prefs = notifications_engine.update_notification_preferences(
            current_user.user_id,
            payload.model_dump(exclude_none=True),
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc))
    return {"success": True, "preferences": prefs}


@app.get("/api/notifications/rules")
def get_notification_rules_endpoint(
    _current_user: AuthenticatedUser = Depends(get_current_user),
):
    rules = notifications_engine.get_notification_rules()
    return {
        "success": True,
        "rules": rules,
        "categories": list(NOTIFICATION_CATEGORIES),
        "priorities": list(NOTIFICATION_PRIORITIES),
    }


@app.put("/api/notifications/rules")
def update_notification_rules_endpoint(
    payload: NotificationRulesPayload,
    current_user: AuthenticatedUser = Depends(require_permission("manage_permissions")),
):
    try:
        rules = notifications_engine.update_notification_rules(
            payload.model_dump(exclude_none=True),
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc))
    return {"success": True, "rules": rules}


@app.get("/api/notifications/reminders")
def list_scheduled_reminders_endpoint(
    scope: str = Query(default="mine"),
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    is_admin_scope = scope == "all" and (
        current_user.has_permission("manage_permissions")
        or current_user.has_permission("manage_interviews")
        or current_user.has_permission("view_audit_logs")
    )
    items = notifications_engine.list_scheduled_reminders(
        user_id=None if is_admin_scope else current_user.user_id,
    )
    return {"success": True, "reminders": items, "scope": "all" if is_admin_scope else "mine"}


@app.post("/api/notifications/reminders/run")
def run_reminder_and_escalation_endpoint(
    current_user: AuthenticatedUser = Depends(require_permission("manage_interviews", "manage_permissions")),
):
    summary = notifications_engine.run_reminder_and_escalation_cycle(actor_user_id=current_user.user_id)
    return {"success": True, "summary": summary}


@app.get("/api/notifications/daily-summary")
def get_daily_task_summary_endpoint(
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    summary = notifications_engine.get_daily_task_summary(
        actor_user_id=current_user.user_id,
        is_hr_or_admin=current_user.has_permission("manage_interviews") or current_user.has_permission("manage_candidates"),
        has_approve=current_user.has_permission("approve_candidates") or current_user.has_permission("review_feedback"),
        has_finalize=current_user.has_permission("finalize_hiring"),
    )
    return {"success": True, "summary": summary}


@app.post("/api/notifications/daily-summary/dismiss")
def dismiss_daily_summary_endpoint(
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    res = notifications_engine.dismiss_daily_summary(current_user.user_id)
    return {"success": True, **res}


@app.get("/api/notifications/escalations")
def list_notification_escalations_endpoint(
    _current_user: AuthenticatedUser = Depends(require_permission("manage_interviews", "manage_permissions", "view_audit_logs")),
):
    return {"success": True, "escalations": notifications_engine.list_escalation_history()}


@app.get("/api/notifications/delivery-logs")
def list_notification_delivery_logs_endpoint(
    scope: str = Query(default="mine"),
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    is_admin_scope = scope == "all" and (
        current_user.has_permission("manage_permissions")
        or current_user.has_permission("view_audit_logs")
    )
    logs = notifications_engine.list_delivery_logs(
        user_id=None if is_admin_scope else current_user.user_id,
    )
    return {"success": True, "logs": logs, "scope": "all" if is_admin_scope else "mine"}


@app.post("/api/notifications/{notification_id}/read")
def mark_notification_read_endpoint(
    notification_id: int,
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    res = mark_notification_read(current_user.user_id, notification_id=notification_id)
    return {"success": True, **res}


@app.post("/api/notifications/{notification_id}/archive")
def archive_notification_endpoint(
    notification_id: int,
    archived: bool = True,
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    ok = archive_user_notification(current_user.user_id, notification_id, archived=archived)
    if not ok:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Notification {notification_id} not found.")
    return {"success": True, "id": notification_id, "archived": archived}


# -----------------------------------------------------------------------------
# Part 6 – Interview Feedback, Evaluation Criteria & HR Review
# -----------------------------------------------------------------------------


class EvaluationCriterionPayload(BaseModel):
    scope_type: str = Field(default="global")
    job_master_id: Optional[int] = None
    workflow_round_id: Optional[int] = None
    category_key: Optional[str] = None
    label: str = Field(..., min_length=1, max_length=120)
    description: str = Field(default="", max_length=500)
    evaluation_mode: str = Field(default="numeric_rating")
    weight: float = Field(default=20.0, ge=0.0, le=100.0)
    is_required: bool = False
    is_active: bool = True


class FeedbackSubmissionPayload(BaseModel):
    feedback_mode: Optional[str] = None
    overall_rating: Optional[int] = None
    technical_rating: Optional[int] = None
    communication_rating: Optional[int] = None
    problem_solving_rating: Optional[int] = None
    experience_rating: Optional[int] = None
    professionalism_rating: Optional[int] = None
    custom_category_ratings: List[Dict[str, Any]] = Field(default_factory=list)
    skill_evaluations: List[Dict[str, Any]] = Field(default_factory=list)
    key_strengths: str = ""
    areas_of_improvement: str = ""
    technical_observations: str = ""
    communication_observations: str = ""
    experience_observations: str = ""
    concerns_risks: str = ""
    questions_asked: str = ""
    candidate_responses: str = ""
    supporting_evidence: str = ""
    additional_comments: str = ""
    recommended_next_steps: str = ""
    decision: str = ""
    score_decision_disagreement_reason: str = ""


class RequestRevisionPayload(BaseModel):
    reason: str = Field(..., min_length=1, max_length=1000)


@app.get("/api/evaluation-criteria")
def list_evaluation_criteria_endpoint(
    job_master_id: Optional[int] = None,
    workflow_round_id: Optional[int] = None,
    include_inactive: bool = False,
    current_user: AuthenticatedUser = Depends(
        require_permission("manage_interviews", "review_feedback", "submit_feedback")
    ),
):
    criteria = list_evaluation_criteria(
        job_master_id=job_master_id,
        workflow_round_id=workflow_round_id,
        include_inactive=include_inactive,
    )
    return {
        "success": True,
        "criteria": criteria,
        "rating_scale": RATING_SCALE_LABELS,
        "decision_descriptions": DECISION_DESCRIPTIONS,
        "next_steps_options": list(RECOMMENDED_NEXT_STEPS_OPTIONS),
        "feedback_statuses": list(FEEDBACK_STATUSES),
    }


@app.post("/api/evaluation-criteria", status_code=status.HTTP_201_CREATED)
def create_evaluation_criterion_endpoint(
    body: EvaluationCriterionPayload,
    current_user: AuthenticatedUser = Depends(require_permission("review_feedback", "manage_interviews")),
):
    try:
        item = upsert_evaluation_criterion(
            scope_type=body.scope_type,
            job_master_id=body.job_master_id,
            workflow_round_id=body.workflow_round_id,
            category_key=body.category_key,
            label=body.label,
            description=body.description,
            evaluation_mode=body.evaluation_mode,
            weight=body.weight,
            is_required=body.is_required,
            is_active=body.is_active,
            actor_user_id=current_user.user_id,
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    return {"success": True, "criterion": item}


@app.put("/api/evaluation-criteria/{criterion_id}")
def update_evaluation_criterion_endpoint(
    criterion_id: int,
    body: EvaluationCriterionPayload,
    current_user: AuthenticatedUser = Depends(require_permission("review_feedback", "manage_interviews")),
):
    try:
        item = upsert_evaluation_criterion(
            criterion_id=criterion_id,
            scope_type=body.scope_type,
            job_master_id=body.job_master_id,
            workflow_round_id=body.workflow_round_id,
            category_key=body.category_key,
            label=body.label,
            description=body.description,
            evaluation_mode=body.evaluation_mode,
            weight=body.weight,
            is_required=body.is_required,
            is_active=body.is_active,
            actor_user_id=current_user.user_id,
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    if not item:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Evaluation criterion {criterion_id} not found.")
    return {"success": True, "criterion": item}


@app.delete("/api/evaluation-criteria/{criterion_id}")
def delete_evaluation_criterion_endpoint(
    criterion_id: int,
    current_user: AuthenticatedUser = Depends(require_permission("review_feedback", "manage_interviews")),
):
    if not delete_evaluation_criterion(criterion_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Evaluation criterion {criterion_id} not found.")
    return {"success": True, "deleted_id": criterion_id}


@app.get("/api/interviews/rounds/{round_instance_id}/feedback")
def get_round_feedback_endpoint(
    round_instance_id: int,
    current_user: AuthenticatedUser = Depends(
        require_permission("submit_feedback", "review_feedback", "view_assigned_interviews")
    ),
):
    try:
        ctx = get_round_feedback_context(
            round_instance_id,
            actor_user_id=current_user.user_id,
            can_review_feedback=current_user.has_permission("review_feedback"),
        )
    except PermissionError as exc:
        raise HTTPException(status.HTTP_403_FORBIDDEN, str(exc)) from exc
    if not ctx:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Interview round {round_instance_id} not found.")
    return {"success": True, **ctx}


@app.put("/api/interviews/rounds/{round_instance_id}/feedback/draft")
def save_round_feedback_draft_endpoint(
    round_instance_id: int,
    body: FeedbackSubmissionPayload,
    current_user: AuthenticatedUser = Depends(require_permission("submit_feedback")),
):
    try:
        ctx = save_interview_feedback_draft(
            round_instance_id,
            payload=body.model_dump(),
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
            actor_email=current_user.email or "",
        )
    except PermissionError as exc:
        raise HTTPException(status.HTTP_403_FORBIDDEN, str(exc)) from exc
    except FileExistsError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    if not ctx:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Interview round {round_instance_id} not found.")
    return {"success": True, **ctx}


@app.post("/api/interviews/rounds/{round_instance_id}/feedback/submit")
def submit_round_feedback_endpoint(
    round_instance_id: int,
    body: FeedbackSubmissionPayload,
    current_user: AuthenticatedUser = Depends(require_permission("submit_feedback")),
):
    try:
        ctx = submit_interview_feedback(
            round_instance_id,
            payload=body.model_dump(),
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
            actor_email=current_user.email or "",
        )
    except PermissionError as exc:
        raise HTTPException(status.HTTP_403_FORBIDDEN, str(exc)) from exc
    except FileExistsError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    if not ctx:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Interview round {round_instance_id} not found.")
    return {"success": True, **ctx}


@app.get("/api/feedback/review")
def list_hr_feedback_review_endpoint(
    q: Optional[str] = None,
    job_title: Optional[str] = None,
    round_name: Optional[str] = None,
    interviewer_user_id: Optional[str] = None,
    feedback_status: Optional[str] = None,
    decision: Optional[str] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    current_user: AuthenticatedUser = Depends(require_permission("review_feedback")),
):
    data = list_hr_feedback_review(
        q=q,
        job_title=job_title,
        round_name=round_name,
        interviewer_user_id=interviewer_user_id,
        feedback_status=feedback_status,
        decision=decision,
        start_date=start_date,
        end_date=end_date,
        actor_user_id=current_user.user_id,
    )
    return {"success": True, **data}


@app.get("/api/feedback/{feedback_id}")
def get_feedback_detail_endpoint(
    feedback_id: int,
    current_user: AuthenticatedUser = Depends(require_permission("submit_feedback", "review_feedback")),
):
    try:
        fb = get_feedback_detail(
            feedback_id,
            actor_user_id=current_user.user_id,
            can_review_feedback=current_user.has_permission("review_feedback"),
        )
    except PermissionError as exc:
        raise HTTPException(status.HTTP_403_FORBIDDEN, str(exc)) from exc
    if not fb:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Feedback record {feedback_id} not found.")
    return {"success": True, "feedback": fb}


@app.get("/api/feedback/{feedback_id}/history")
def get_feedback_history_endpoint(
    feedback_id: int,
    current_user: AuthenticatedUser = Depends(require_permission("submit_feedback", "review_feedback")),
):
    try:
        fb = get_feedback_detail(
            feedback_id,
            actor_user_id=current_user.user_id,
            can_review_feedback=current_user.has_permission("review_feedback"),
        )
    except PermissionError as exc:
        raise HTTPException(status.HTTP_403_FORBIDDEN, str(exc)) from exc
    if not fb:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Feedback record {feedback_id} not found.")
    return {"success": True, "feedback_id": feedback_id, "revisions": fb.get("revisions", [])}


@app.post("/api/feedback/{feedback_id}/request-revision")
def request_feedback_revision_endpoint(
    feedback_id: int,
    body: RequestRevisionPayload,
    current_user: AuthenticatedUser = Depends(require_permission("review_feedback")),
):
    try:
        updated = request_feedback_revision(
            feedback_id,
            reason=body.reason,
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    if not updated:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Feedback record {feedback_id} not found.")
    return {"success": True, "feedback": updated}


@app.get("/api/candidates/{candidate_id}/interview-evaluation")
def get_candidate_interview_evaluation_endpoint(
    candidate_id: int,
    current_user: AuthenticatedUser = Depends(
        require_permission("manage_candidates", "review_feedback", "view_assigned_interviews")
    ),
):
    candidate = get_candidate_by_id(candidate_id)
    if not candidate:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Candidate with ID {candidate_id} not found.")
    _ensure_candidate_read_access(candidate_id, current_user)
    summary = get_candidate_interview_evaluation_summary(
        candidate_id,
        actor_user_id=current_user.user_id,
        can_review_feedback=current_user.has_permission("review_feedback"),
    )
    return {"success": True, "interviewEvaluation": summary}


@app.get("/api/candidates/{candidate_id}/consolidated-feedback")
def get_candidate_consolidated_feedback_endpoint(
    candidate_id: int,
    current_user: AuthenticatedUser = Depends(
        require_permission(
            "review_feedback",
            "approve_feedback",
            "approve_final_hiring",
            "finalize_hiring",
            "manage_users",
            "view_assigned_interviews",
        )
    ),
):
    candidate = get_candidate_by_id(candidate_id)
    if not candidate:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Candidate with ID {candidate_id} not found.")
    can_review_all = current_user.has_any_permission(
        "review_feedback",
        "approve_feedback",
        "approve_final_hiring",
        "finalize_hiring",
        "manage_users",
    )
    try:
        consolidated = get_candidate_consolidated_feedback(
            candidate_id,
            actor_user_id=current_user.user_id,
            can_review_all=can_review_all,
            can_view_approvals=can_review_all,
        )
    except PermissionError as exc:
        raise HTTPException(status.HTTP_403_FORBIDDEN, str(exc)) from exc
    if not consolidated:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Candidate with ID {candidate_id} not found.")
    return {"success": True, "consolidated_feedback": consolidated}


# -----------------------------------------------------------------------------
# Part 7 – Feedback & Approval Center, Multi-Stage Rules & Progression
# -----------------------------------------------------------------------------


class ApprovalRuleConfigPayload(BaseModel):
    approval_required: bool = True
    approval_mode: str = Field(default="parallel")
    approval_requirement: str = Field(default="all")
    quorum_count: int = Field(default=1, ge=1, le=50)
    approver_roles: List[str] = Field(default_factory=list)
    approver_user_ids: List[str] = Field(default_factory=list)
    require_approval_comment: bool = False
    require_rejection_reason: bool = True
    allow_interviewer_self_approval: bool = False


class AssignApproversPayload(BaseModel):
    approver_user_ids: List[str] = Field(..., min_length=1)
    approval_mode: Optional[str] = None
    approval_requirement: Optional[str] = None
    quorum_count: Optional[int] = Field(default=None, ge=1, le=50)


class ApprovalActionPayload(BaseModel):
    comment: str = Field(default="", max_length=2000)
    reason: str = Field(default="", max_length=2000)


@app.get("/api/approvals")
def list_approval_center_endpoint(
    q: Optional[str] = None,
    job_title: Optional[str] = None,
    candidate_id: Optional[int] = None,
    round_name: Optional[str] = None,
    interviewer_user_id: Optional[str] = None,
    approval_status: Optional[str] = None,
    decision: Optional[str] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    quick_filter: Optional[str] = None,
    current_user: AuthenticatedUser = Depends(
        require_permission(
            "approve_candidates",
            "review_feedback",
            "manage_interviews",
            "view_assigned_interviews",
            "submit_feedback",
        )
    ),
):
    is_hr_or_admin = current_user.has_any_permission("review_feedback", "manage_interviews")
    has_approve = current_user.has_permission("approve_candidates")
    data = list_approval_center(
        actor_user_id=current_user.user_id,
        is_hr_or_admin=is_hr_or_admin,
        has_approve_permission=has_approve,
        q=q,
        job_title=job_title,
        candidate_id=candidate_id,
        round_name=round_name,
        interviewer_user_id=interviewer_user_id,
        approval_status=approval_status,
        decision=decision,
        start_date=start_date,
        end_date=end_date,
        quick_filter=quick_filter,
    )
    return {
        "success": True,
        "approval_statuses": list(APPROVAL_STATUSES),
        "approval_modes": list(APPROVAL_MODES),
        "approval_requirements": list(APPROVAL_REQUIREMENTS),
        **data,
    }


@app.get("/api/approvals/approvers")
def list_assignable_approvers_endpoint(
    current_user: AuthenticatedUser = Depends(
        require_permission("manage_interviews", "review_feedback", "approve_candidates")
    ),
):
    return {"success": True, "approvers": list_assignable_approvers()}


@app.put("/api/approvals/rules/{workflow_round_id}")
def configure_workflow_round_approval_rule_endpoint(
    workflow_round_id: int,
    body: ApprovalRuleConfigPayload,
    current_user: AuthenticatedUser = Depends(require_permission("manage_interviews", "review_feedback")),
):
    try:
        rule = configure_workflow_round_approval_rule(
            workflow_round_id,
            payload=body.model_dump(),
            actor_user_id=current_user.user_id,
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    if not rule:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Workflow round {workflow_round_id} not found.")
    return {"success": True, "rule": rule}


@app.get("/api/approvals/{feedback_id}")
def get_approval_detail_endpoint(
    feedback_id: int,
    current_user: AuthenticatedUser = Depends(
        require_permission(
            "approve_candidates",
            "review_feedback",
            "manage_interviews",
            "view_assigned_interviews",
            "submit_feedback",
        )
    ),
):
    try:
        detail = get_approval_feedback_detail(
            feedback_id,
            actor_user_id=current_user.user_id,
            can_review_feedback=current_user.has_any_permission("review_feedback", "manage_interviews"),
            has_approve_permission=current_user.has_permission("approve_candidates"),
        )
    except PermissionError as exc:
        raise HTTPException(status.HTTP_403_FORBIDDEN, str(exc)) from exc
    if not detail:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Approval record for feedback {feedback_id} not found.")
    return {"success": True, "approval": detail}


@app.get("/api/approvals/{feedback_id}/progress")
def get_approval_progress_endpoint(
    feedback_id: int,
    current_user: AuthenticatedUser = Depends(
        require_permission(
            "approve_candidates",
            "review_feedback",
            "manage_interviews",
            "view_assigned_interviews",
            "submit_feedback",
        )
    ),
):
    try:
        detail = get_approval_feedback_detail(
            feedback_id,
            actor_user_id=current_user.user_id,
            can_review_feedback=current_user.has_any_permission("review_feedback", "manage_interviews"),
            has_approve_permission=current_user.has_permission("approve_candidates"),
        )
    except PermissionError as exc:
        raise HTTPException(status.HTTP_403_FORBIDDEN, str(exc)) from exc
    if not detail:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Approval record {feedback_id} not found.")
    return {
        "success": True,
        "approval_status": detail["approval_status"],
        "progress": detail["progress"],
        "assignments": detail["assignments"],
        "rule": detail["rule"],
    }


@app.get("/api/approvals/{feedback_id}/history")
def get_approval_history_endpoint(
    feedback_id: int,
    current_user: AuthenticatedUser = Depends(
        require_permission(
            "approve_candidates",
            "review_feedback",
            "manage_interviews",
            "view_assigned_interviews",
            "submit_feedback",
        )
    ),
):
    try:
        detail = get_approval_feedback_detail(
            feedback_id,
            actor_user_id=current_user.user_id,
            can_review_feedback=current_user.has_any_permission("review_feedback", "manage_interviews"),
            has_approve_permission=current_user.has_permission("approve_candidates"),
        )
    except PermissionError as exc:
        raise HTTPException(status.HTTP_403_FORBIDDEN, str(exc)) from exc
    if not detail:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Approval record {feedback_id} not found.")
    return {
        "success": True,
        "feedback_id": feedback_id,
        "approval_records": detail["approval_records"],
        "approval_history": detail["approval_history"],
    }


@app.post("/api/approvals/{feedback_id}/assign-approvers")
def assign_feedback_approvers_endpoint(
    feedback_id: int,
    body: AssignApproversPayload,
    current_user: AuthenticatedUser = Depends(require_permission("manage_interviews", "review_feedback")),
):
    try:
        detail = assign_feedback_approvers(
            feedback_id,
            approver_user_ids=body.approver_user_ids,
            approval_mode=body.approval_mode,
            approval_requirement=body.approval_requirement,
            quorum_count=body.quorum_count,
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    if not detail:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Feedback {feedback_id} not found.")
    return {"success": True, "approval": detail}


def _handle_approval_decision(
    feedback_id: int,
    action: str,
    body: ApprovalActionPayload,
    current_user: AuthenticatedUser,
) -> Dict[str, Any]:
    can_manage = current_user.has_any_permission("review_feedback", "manage_interviews")
    has_approve = current_user.has_permission("approve_candidates")
    try:
        detail = process_approval_action(
            feedback_id,
            action=action,
            comment=body.comment,
            reason=body.reason,
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
            can_manage_approvals=can_manage,
            has_approve_permission=has_approve,
        )
    except PermissionError as exc:
        raise HTTPException(status.HTTP_403_FORBIDDEN, str(exc)) from exc
    except FileExistsError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    if not detail:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Feedback {feedback_id} not found.")
    return {"success": True, "approval": detail}


@app.post("/api/approvals/{feedback_id}/approve")
def approve_feedback_endpoint(
    feedback_id: int,
    body: Optional[ApprovalActionPayload] = None,
    current_user: AuthenticatedUser = Depends(
        require_permission("approve_candidates", "manage_interviews", "view_assigned_interviews")
    ),
):
    return _handle_approval_decision(feedback_id, "approve", body or ApprovalActionPayload(), current_user)


@app.post("/api/approvals/{feedback_id}/reject")
def reject_feedback_approval_endpoint(
    feedback_id: int,
    body: ApprovalActionPayload,
    current_user: AuthenticatedUser = Depends(
        require_permission("approve_candidates", "manage_interviews", "view_assigned_interviews")
    ),
):
    return _handle_approval_decision(feedback_id, "reject", body, current_user)


@app.post("/api/approvals/{feedback_id}/request-changes")
def request_approval_changes_endpoint(
    feedback_id: int,
    body: ApprovalActionPayload,
    current_user: AuthenticatedUser = Depends(
        require_permission("approve_candidates", "manage_interviews", "view_assigned_interviews")
    ),
):
    return _handle_approval_decision(feedback_id, "request_changes", body, current_user)


@app.post("/api/approvals/{feedback_id}/hold")
def hold_feedback_approval_endpoint(
    feedback_id: int,
    body: ApprovalActionPayload,
    current_user: AuthenticatedUser = Depends(
        require_permission("approve_candidates", "manage_interviews", "view_assigned_interviews")
    ),
):
    return _handle_approval_decision(feedback_id, "hold", body, current_user)


@app.post("/api/approvals/{feedback_id}/resume")
def resume_held_approval_endpoint(
    feedback_id: int,
    body: ApprovalActionPayload,
    current_user: AuthenticatedUser = Depends(require_permission("review_feedback", "manage_interviews")),
):
    try:
        detail = resume_held_approval(
            feedback_id,
            comment=body.comment or body.reason,
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    if not detail:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Feedback {feedback_id} not found.")
    return {"success": True, "approval": detail}


@app.post("/api/approvals/rounds/{round_instance_id}/progress")
def progress_candidate_round_endpoint(
    round_instance_id: int,
    current_user: AuthenticatedUser = Depends(
        require_permission("manage_interviews", "review_feedback", "approve_candidates")
    ),
):
    try:
        res = progress_candidate_after_approval(
            round_instance_id,
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
    except FileExistsError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    if not res:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Interview round {round_instance_id} not found.")
    return {"success": True, **res}


# -----------------------------------------------------------------------------
# Part 8 – Final Hiring Review & Selection, Approvals, Decisions & Comparison
# -----------------------------------------------------------------------------


class FinalHiringConfigPayload(BaseModel):
    approval_required: bool = False
    approval_mode: str = Field(default="parallel")
    approval_requirement: str = Field(default="all")
    quorum_count: int = Field(default=1, ge=1, le=50)
    approver_roles: List[str] = Field(default_factory=lambda: ["super_admin"])
    approver_user_ids: List[str] = Field(default_factory=list)
    require_decision_comment: bool = True


class AssignFinalReviewerPayload(BaseModel):
    reviewer_user_id: str = Field(..., min_length=1)


class FinalReviewDraftPayload(BaseModel):
    final_review_comments: Optional[str] = Field(default=None, max_length=5000)
    overall_suitability: Optional[str] = Field(default=None, max_length=120)
    role_specific_suitability: Optional[str] = Field(default=None, max_length=120)
    experience_suitability: Optional[str] = Field(default=None, max_length=120)
    skill_suitability: Optional[str] = Field(default=None, max_length=120)
    communication_suitability: Optional[str] = Field(default=None, max_length=120)
    collaboration_observations: Optional[str] = Field(default=None, max_length=3000)
    compensation_expectations: Optional[str] = Field(default=None, max_length=500)
    availability_notice_period: Optional[str] = Field(default=None, max_length=500)
    additional_considerations: Optional[str] = Field(default=None, max_length=3000)
    management_comments: Optional[str] = Field(default=None, max_length=3000)
    additional_notes: Optional[str] = Field(default=None, max_length=3000)


class FinalRecommendationPayload(FinalReviewDraftPayload):
    recommendation: str = Field(..., min_length=1)
    decision_reason: str = Field(default="", max_length=3000)
    reason: str = Field(default="", max_length=3000)
    management_reviewer_id: str = Field(default="")


class FinalApprovalActionPayload(BaseModel):
    comment: str = Field(default="", max_length=3000)


class FinalDecisionPayload(FinalReviewDraftPayload):
    decision_type: str = Field(..., min_length=1)
    comment: str = Field(default="", max_length=5000)
    reason: str = Field(default="", max_length=3000)
    rejection_category: str = Field(default="", max_length=200)
    talent_pool_notes: str = Field(default="", max_length=3000)


class ResumeFinalReviewPayload(BaseModel):
    reason: str = Field(..., min_length=1, max_length=2000)


class AdditionalInterviewRequestPayload(BaseModel):
    reason: str = Field(..., min_length=1, max_length=2000)
    objective: str = Field(..., min_length=1, max_length=2000)
    round_name: str = Field(default="Additional Evaluation Round", min_length=1, max_length=200)
    interview_type: str = Field(default="Final Management Round", min_length=1, max_length=100)
    duration_minutes: int = Field(default=45, ge=5, le=480)
    approval_required: bool = True


class CompareFinalCandidatesPayload(BaseModel):
    candidate_ids: List[int] = Field(..., min_length=2)


@app.get("/api/final-review")
def list_final_hiring_reviews_endpoint(
    q: Optional[str] = None,
    job_title: Optional[str] = None,
    department: Optional[str] = None,
    candidate_id: Optional[int] = None,
    final_review_status: Optional[str] = None,
    interview_completion_status: Optional[str] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    quick_filter: Optional[str] = None,
    current_user: AuthenticatedUser = Depends(
        require_permission("finalize_hiring", "approve_final_hiring", "review_feedback", "manage_users")
    ),
):
    data = list_final_hiring_reviews(
        actor_user_id=current_user.user_id,
        can_finalize=current_user.has_permission("finalize_hiring"),
        can_approve=current_user.has_permission("approve_final_hiring"),
        q=q,
        job_title=job_title,
        department=department,
        candidate_id=candidate_id,
        final_review_status=final_review_status,
        interview_completion_status=interview_completion_status,
        start_date=start_date,
        end_date=end_date,
        quick_filter=quick_filter,
    )
    return {
        "success": True,
        "final_review_statuses": list(FINAL_REVIEW_STATUSES),
        "decision_options": list(FINAL_DECISION_OPTIONS),
        "rejection_categories": list(FINAL_REJECTION_CATEGORIES),
        "suitability_levels": list(SUITABILITY_LEVELS),
        **data,
    }


@app.get("/api/final-review/config")
def get_final_hiring_config_endpoint(
    current_user: AuthenticatedUser = Depends(
        require_permission("finalize_hiring", "approve_final_hiring", "review_feedback", "manage_users")
    ),
):
    return {"success": True, "config": get_final_hiring_config()}


@app.put("/api/final-review/config")
def update_final_hiring_config_endpoint(
    body: FinalHiringConfigPayload,
    current_user: AuthenticatedUser = Depends(require_permission("manage_permissions", "manage_settings")),
):
    try:
        cfg = update_final_hiring_config(
            payload=body.model_dump(),
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    return {"success": True, "config": cfg}


@app.get("/api/final-review/reviewers")
def list_final_reviewers_endpoint(
    current_user: AuthenticatedUser = Depends(
        require_permission("finalize_hiring", "approve_final_hiring", "review_feedback", "manage_users")
    ),
):
    return {"success": True, **list_final_review_reviewers_and_approvers()}


@app.post("/api/final-review/compare")
def compare_final_candidates_post_endpoint(
    body: CompareFinalCandidatesPayload,
    current_user: AuthenticatedUser = Depends(
        require_permission("finalize_hiring", "approve_final_hiring", "review_feedback")
    ),
):
    try:
        comparison = compare_final_review_candidates(body.candidate_ids, actor_user_id=current_user.user_id)
    except LookupError as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    return {"success": True, "comparison": comparison}


@app.get("/api/final-review/compare")
def compare_final_candidates_get_endpoint(
    candidate_ids: str = Query(..., description="Comma-separated candidate IDs"),
    current_user: AuthenticatedUser = Depends(
        require_permission("finalize_hiring", "approve_final_hiring", "review_feedback")
    ),
):
    try:
        ids = [int(x.strip()) for x in candidate_ids.split(",") if x.strip()]
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "candidate_ids must be comma-separated integers.") from exc
    try:
        comparison = compare_final_review_candidates(ids, actor_user_id=current_user.user_id)
    except LookupError as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    return {"success": True, "comparison": comparison}


@app.get("/api/final-review/{candidate_id}")
def get_final_hiring_review_detail_endpoint(
    candidate_id: int,
    current_user: AuthenticatedUser = Depends(
        require_permission("finalize_hiring", "approve_final_hiring", "review_feedback", "manage_users")
    ),
):
    if not get_candidate_by_id(candidate_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Candidate {candidate_id} not found.")
    _ensure_final_review_candidate_access(candidate_id, current_user)
    detail = get_final_hiring_review_detail(candidate_id, actor_user_id=current_user.user_id)
    if not detail:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Candidate {candidate_id} not found.")
    return {"success": True, "detail": detail}


@app.post("/api/final-review/{candidate_id}/assign-reviewer")
def assign_final_reviewer_endpoint(
    candidate_id: int,
    body: AssignFinalReviewerPayload,
    current_user: AuthenticatedUser = Depends(
        require_permission("finalize_hiring", "review_feedback", "manage_users")
    ),
):
    try:
        detail = assign_final_reviewer(
            candidate_id,
            reviewer_user_id=body.reviewer_user_id,
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
    except FileExistsError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    if not detail:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Candidate {candidate_id} not found.")
    return {"success": True, "detail": detail}


@app.put("/api/final-review/{candidate_id}/draft")
def save_final_review_draft_endpoint(
    candidate_id: int,
    body: FinalReviewDraftPayload,
    current_user: AuthenticatedUser = Depends(require_permission("finalize_hiring", "review_feedback")),
):
    try:
        detail = save_final_review_draft(
            candidate_id,
            payload=body.model_dump(),
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
    except FileExistsError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    if not detail:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Candidate {candidate_id} not found.")
    return {"success": True, "detail": detail}


@app.post("/api/final-review/{candidate_id}/recommend")
def submit_final_recommendation_endpoint(
    candidate_id: int,
    body: FinalRecommendationPayload,
    current_user: AuthenticatedUser = Depends(require_permission("finalize_hiring", "review_feedback")),
):
    try:
        detail = submit_final_recommendation(
            candidate_id,
            recommendation=body.recommendation,
            payload=body.model_dump(),
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
    except FileExistsError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    if not detail:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Candidate {candidate_id} not found.")
    return {"success": True, "detail": detail}


@app.post("/api/final-review/{candidate_id}/approve")
def approve_final_recommendation_endpoint(
    candidate_id: int,
    body: Optional[FinalApprovalActionPayload] = None,
    current_user: AuthenticatedUser = Depends(
        require_permission("approve_final_hiring", "finalize_hiring", "manage_users")
    ),
):
    try:
        detail = process_final_hiring_approval(
            candidate_id,
            action="approve",
            comment=(body.comment if body else ""),
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
            is_super_admin=current_user.role == "super_admin",
        )
    except PermissionError as exc:
        raise HTTPException(status.HTTP_403_FORBIDDEN, str(exc)) from exc
    except FileExistsError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    if not detail:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Final review for candidate {candidate_id} not found.")
    return {"success": True, "detail": detail}


@app.post("/api/final-review/{candidate_id}/reject-approval")
def reject_final_recommendation_endpoint(
    candidate_id: int,
    body: FinalApprovalActionPayload,
    current_user: AuthenticatedUser = Depends(
        require_permission("approve_final_hiring", "finalize_hiring", "manage_users")
    ),
):
    try:
        detail = process_final_hiring_approval(
            candidate_id,
            action="reject",
            comment=body.comment,
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
            is_super_admin=current_user.role == "super_admin",
        )
    except PermissionError as exc:
        raise HTTPException(status.HTTP_403_FORBIDDEN, str(exc)) from exc
    except FileExistsError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    if not detail:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Final review for candidate {candidate_id} not found.")
    return {"success": True, "detail": detail}


@app.post("/api/final-review/{candidate_id}/request-additional-review")
def request_additional_final_review_endpoint(
    candidate_id: int,
    body: FinalApprovalActionPayload,
    current_user: AuthenticatedUser = Depends(
        require_permission("approve_final_hiring", "finalize_hiring", "manage_users")
    ),
):
    try:
        detail = process_final_hiring_approval(
            candidate_id,
            action="request_changes",
            comment=body.comment,
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
            is_super_admin=current_user.role == "super_admin",
        )
    except PermissionError as exc:
        raise HTTPException(status.HTTP_403_FORBIDDEN, str(exc)) from exc
    except FileExistsError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    if not detail:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Final review for candidate {candidate_id} not found.")
    return {"success": True, "detail": detail}


@app.post("/api/final-review/{candidate_id}/decision")
def record_final_decision_endpoint(
    candidate_id: int,
    body: FinalDecisionPayload,
    current_user: AuthenticatedUser = Depends(require_permission("finalize_hiring")),
):
    try:
        detail = record_final_hiring_decision(
            candidate_id,
            decision_type=body.decision_type,
            payload=body.model_dump(),
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
    except FileExistsError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    if not detail:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Candidate {candidate_id} not found.")
    return {"success": True, "detail": detail}


@app.post("/api/final-review/{candidate_id}/resume")
def resume_final_review_endpoint(
    candidate_id: int,
    body: ResumeFinalReviewPayload,
    current_user: AuthenticatedUser = Depends(require_permission("finalize_hiring", "review_feedback")),
):
    try:
        detail = resume_held_final_review(
            candidate_id,
            reason=body.reason,
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    if not detail:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Final review for candidate {candidate_id} not found.")
    return {"success": True, "detail": detail}


@app.post("/api/final-review/{candidate_id}/request-additional-interview")
def request_additional_interview_endpoint(
    candidate_id: int,
    body: AdditionalInterviewRequestPayload,
    current_user: AuthenticatedUser = Depends(require_permission("finalize_hiring", "manage_interviews")),
):
    try:
        detail = request_additional_interview_from_final_review(
            candidate_id,
            reason=body.reason,
            objective=body.objective,
            round_name=body.round_name,
            interview_type=body.interview_type,
            duration_minutes=body.duration_minutes,
            approval_required=body.approval_required,
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
    except FileExistsError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    if not detail:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Candidate {candidate_id} not found.")
    return {"success": True, "detail": detail}


@app.get("/api/final-review/{candidate_id}/history")
def get_final_hiring_history_endpoint(
    candidate_id: int,
    current_user: AuthenticatedUser = Depends(
        require_permission("finalize_hiring", "approve_final_hiring", "review_feedback", "manage_users")
    ),
):
    if not get_candidate_by_id(candidate_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Candidate {candidate_id} not found.")
    _ensure_final_review_candidate_access(candidate_id, current_user)
    return {"success": True, "history": get_final_hiring_history(candidate_id)}


# -----------------------------------------------------------------------------
# Part 9 – Hiring Workflow Assistant (Multi-Agent System, Chat, Insights & Actions)
# -----------------------------------------------------------------------------


class MonitoringConfigPayload(BaseModel):
    monitoring_interval_minutes: int = Field(default=15, ge=1, le=1440)
    screening_backlog_threshold: int = Field(default=3, ge=1, le=100)
    overdue_grace_minutes: int = Field(default=30, ge=0, le=1440)
    idle_job_days: int = Field(default=7, ge=1, le=365)
    auto_refresh_enabled: bool = True


class AssistantChatPayload(BaseModel):
    question: str = Field(..., min_length=1, max_length=2000)
    conversation_id: Optional[int] = None
    candidate_id: Optional[int] = None
    job_master_id: Optional[int] = None
    interview_round_id: Optional[int] = None
    screen: Optional[str] = Field(default=None, max_length=64)
    input_mode: Literal["text", "voice"] = "text"
    active_draft: Optional[Dict[str, Any]] = None
    active_drafts: Optional[Dict[str, Any]] = None


class PrepareAssistantActionPayload(BaseModel):
    action_type: str = Field(..., min_length=1)
    candidate_id: Optional[int] = None
    job_master_id: Optional[int] = None
    interview_round_id: Optional[int] = None
    feedback_id: Optional[int] = None
    payload: Dict[str, Any] = Field(default_factory=dict)


class ConfirmAssistantActionPayload(BaseModel):
    payload: Optional[Dict[str, Any]] = None


class CancelAssistantActionPayload(BaseModel):
    reason: str = Field(default="", max_length=1000)


@app.get("/api/assistant/dashboard")
def get_assistant_dashboard_endpoint(
    force_refresh: bool = False,
    current_user: AuthenticatedUser = Depends(
        require_permission(
            "manage_candidates",
            "review_feedback",
            "approve_candidates",
            "finalize_hiring",
            "manage_interviews",
            "view_assigned_interviews",
            "manage_users",
        )
    ),
):
    is_hr_or_admin = current_user.has_any_permission("manage_candidates", "review_feedback", "manage_interviews")
    data = hiring_agents.get_assistant_dashboard(
        actor_user_id=current_user.user_id,
        actor_name=current_user.full_name or current_user.email or current_user.user_id,
        is_hr_or_admin=is_hr_or_admin,
        has_approve=current_user.has_permission("approve_final_hiring"),
        has_finalize=current_user.has_permission("finalize_hiring"),
        force_refresh=force_refresh,
    )
    return {"success": True, **data}


@app.post("/api/assistant/monitor/run")
def run_assistant_monitoring_endpoint(
    current_user: AuthenticatedUser = Depends(
        require_permission("manage_candidates", "review_feedback", "approve_candidates", "finalize_hiring", "manage_interviews", "manage_users")
    ),
):
    res = hiring_agents.RecruitmentMonitorAgent.run_monitoring_cycle(
        actor_user_id=current_user.user_id,
        actor_name=current_user.full_name or current_user.email or current_user.user_id,
        force=True,
    )
    return {"success": True, **res}


@app.get("/api/assistant/config")
def get_assistant_config_endpoint(
    current_user: AuthenticatedUser = Depends(
        require_permission("manage_candidates", "review_feedback", "manage_interviews", "manage_users")
    ),
):
    return {"success": True, "config": hiring_agents.get_monitoring_config()}


@app.put("/api/assistant/config")
def update_assistant_config_endpoint(
    body: MonitoringConfigPayload,
    current_user: AuthenticatedUser = Depends(require_permission("manage_permissions", "manage_settings")),
):
    try:
        cfg = hiring_agents.update_monitoring_config(
            payload=body.model_dump(),
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    return {"success": True, "config": cfg}


@app.get("/api/assistant/insights")
def get_assistant_insights_endpoint(
    current_user: AuthenticatedUser = Depends(
        require_permission("manage_candidates", "review_feedback", "approve_final_hiring", "finalize_hiring", "view_reports", "manage_users")
    ),
):
    return {"success": True, "insights": hiring_agents.get_recruitment_insights(actor_user_id=current_user.user_id)}


@app.get("/api/assistant/recommendations")
def get_assistant_recommendations_endpoint(
    current_user: AuthenticatedUser = Depends(
        require_permission(
            "manage_candidates",
            "review_feedback",
            "approve_candidates",
            "finalize_hiring",
            "manage_interviews",
            "view_assigned_interviews",
        )
    ),
):
    is_hr_or_admin = current_user.has_any_permission("manage_candidates", "review_feedback", "manage_interviews")
    dash = hiring_agents.get_assistant_dashboard(
        actor_user_id=current_user.user_id,
        actor_name=current_user.full_name or current_user.email or current_user.user_id,
        is_hr_or_admin=is_hr_or_admin,
        has_approve=current_user.has_permission("approve_final_hiring"),
        has_finalize=current_user.has_permission("finalize_hiring"),
        force_refresh=False,
    )
    return {"success": True, "recommendations": dash["priority_actions"]}


@app.get("/api/assistant/candidates/{candidate_id}/summary")
def get_assistant_candidate_summary_endpoint(
    candidate_id: int,
    refresh: bool = False,
    current_user: AuthenticatedUser = Depends(
        require_permission(
            "manage_candidates",
            "review_feedback",
            "approve_candidates",
            "finalize_hiring",
            "view_assigned_interviews",
        )
    ),
):
    _ensure_candidate_read_access(candidate_id, current_user)
    summary = hiring_agents.CandidateAnalysisAgent.generate_candidate_summary(
        candidate_id,
        actor_user_id=current_user.user_id,
        actor_name=current_user.full_name or current_user.email or current_user.user_id,
        force_refresh=refresh,
    )
    if not summary:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Candidate {candidate_id} not found.")
    return {"success": True, "summary": summary}


@app.get("/api/assistant/modules")
def get_assistant_modules_endpoint(
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    allowed = []
    for key, meta in draft_adapters.MODULE_REGISTRY.items():
        if meta.get("requires_super_admin") and current_user.role != "super_admin":
            continue
        req_perms = meta.get("required_permissions") or []
        if not req_perms or current_user.has_any_permission(*req_perms):
            allowed.append(meta)
    return {
        "success": True,
        "lifecycle_statuses": list(draft_adapters.DRAFT_LIFECYCLE_STATUSES),
        "modules": allowed,
    }


@app.get("/api/assistant/context")
def get_assistant_context_endpoint(
    screen: str = "",
    candidate_id: Optional[int] = None,
    job_master_id: Optional[int] = None,
    interview_round_id: Optional[int] = None,
    current_user: AuthenticatedUser = Depends(
        require_permission(
            "manage_candidates",
            "manage_jobs",
            "review_feedback",
            "approve_candidates",
            "approve_final_hiring",
            "finalize_hiring",
            "manage_interviews",
            "view_assigned_interviews",
            "manage_users",
            "view_reports",
            "manage_email_templates",
            "manage_permissions",
        )
    ),
):
    try:
        ctx = hiring_agents.build_assistant_context_bundle(
            actor_user_id=current_user.user_id,
            role=current_user.role,
            role_name=current_user.role_name or current_user.role,
            permissions=set(current_user.permissions),
            screen=screen,
            candidate_id=candidate_id,
            job_master_id=job_master_id,
            interview_round_id=interview_round_id,
        )
    except PermissionError as exc:
        audit_timeline_service.append_audit_log(
            action="unauthorized_access_blocked",
            category="Security",
            entity_type="assistant_context",
            entity_id=str(candidate_id or interview_round_id or job_master_id or screen),
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
            reason=str(exc),
            source="System",
        )
        raise HTTPException(status.HTTP_403_FORBIDDEN, str(exc)) from exc
    return {"success": True, "context": ctx}


@app.post("/api/assistant/chat")
def ask_assistant_endpoint(
    body: AssistantChatPayload,
    current_user: AuthenticatedUser = Depends(
        require_permission(
            "manage_candidates",
            "manage_jobs",
            "review_feedback",
            "approve_candidates",
            "approve_final_hiring",
            "finalize_hiring",
            "manage_interviews",
            "view_assigned_interviews",
            "manage_users",
            "view_reports",
            "manage_email_templates",
            "manage_permissions",
        )
    ),
):
    is_hr_or_admin = current_user.has_any_permission("manage_candidates", "review_feedback", "manage_interviews")
    try:
        reply = hiring_agents.AssistantOrchestrator.ask_question(
            question=body.question,
            conversation_id=body.conversation_id,
            candidate_id=body.candidate_id,
            job_master_id=body.job_master_id,
            interview_round_id=body.interview_round_id,
            screen=body.screen,
            input_mode=body.input_mode,
            active_draft=body.active_draft,
            active_drafts=body.active_drafts,
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
            role=current_user.role,
            role_name=current_user.role_name or current_user.role,
            permissions=set(current_user.permissions),
            is_hr_or_admin=is_hr_or_admin,
            has_approve=current_user.has_permission("approve_final_hiring"),
            has_finalize=current_user.has_permission("finalize_hiring"),
        )
    except PermissionError as exc:
        audit_timeline_service.append_audit_log(
            action="unauthorized_access_blocked",
            category="Security",
            entity_type="assistant_chat",
            entity_id=str(body.candidate_id or body.interview_round_id or body.job_master_id or body.conversation_id or ""),
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
            reason=str(exc),
            source="System",
        )
        raise HTTPException(status.HTTP_403_FORBIDDEN, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    return {"success": True, "reply": reply}


@app.get("/api/assistant/conversations")
def list_assistant_conversations_endpoint(
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    return {
        "success": True,
        "conversations": hiring_agents.list_assistant_conversations(actor_user_id=current_user.user_id),
    }


@app.delete("/api/assistant/conversations/{conversation_id}")
def clear_assistant_conversation_endpoint(
    conversation_id: int,
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    cleared = hiring_agents.clear_assistant_conversation(
        conversation_id,
        actor_user_id=current_user.user_id,
        actor_name=current_user.full_name or current_user.email or current_user.user_id,
    )
    if not cleared:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Conversation not found or access denied.")
    return {"success": True, "cleared": True, "conversation_id": conversation_id}


@app.post("/api/assistant/actions/prepare", status_code=status.HTTP_201_CREATED)
def prepare_assistant_action_endpoint(
    body: PrepareAssistantActionPayload,
    current_user: AuthenticatedUser = Depends(
        require_permission("manage_candidates", "review_feedback", "approve_candidates", "finalize_hiring", "manage_interviews")
    ),
):
    try:
        action_req = hiring_agents.prepare_assistant_action(
            action_type=body.action_type,
            candidate_id=body.candidate_id,
            job_master_id=body.job_master_id,
            interview_round_id=body.interview_round_id,
            feedback_id=body.feedback_id,
            payload=body.payload,
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
    except LookupError as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    return {"success": True, "action": action_req}


@app.get("/api/assistant/actions/history")
def get_assistant_action_history_endpoint(
    current_user: AuthenticatedUser = Depends(
        require_permission("manage_candidates", "review_feedback", "approve_candidates", "finalize_hiring", "manage_interviews", "manage_users", "view_audit_logs")
    ),
):
    return {"success": True, "history": hiring_agents.list_assistant_action_history()}


@app.get("/api/assistant/actions")
def list_assistant_actions_endpoint(
    current_user: AuthenticatedUser = Depends(
        require_permission("manage_candidates", "review_feedback", "approve_candidates", "finalize_hiring", "manage_interviews", "manage_users")
    ),
):
    include_all = current_user.has_any_permission("manage_users", "review_feedback", "finalize_hiring")
    return {
        "success": True,
        "actions": hiring_agents.list_assistant_actions(
            actor_user_id=current_user.user_id, include_all=include_all
        ),
    }


@app.post("/api/assistant/actions/{action_id}/confirm")
def confirm_assistant_action_endpoint(
    action_id: int,
    body: Optional[ConfirmAssistantActionPayload] = None,
    current_user: AuthenticatedUser = Depends(
        require_permission("manage_candidates", "review_feedback", "approve_candidates", "finalize_hiring", "manage_interviews")
    ),
):
    try:
        updated = hiring_agents.confirm_assistant_action(
            action_id,
            override_payload=(body.payload if body else None),
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
            permissions=set(current_user.permissions),
        )
    except PermissionError as exc:
        raise HTTPException(status.HTTP_403_FORBIDDEN, str(exc)) from exc
    except FileExistsError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    if not updated:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Prepared action {action_id} not found.")
    return {"success": True, "action": updated}


@app.post("/api/assistant/actions/{action_id}/cancel")
def cancel_assistant_action_endpoint(
    action_id: int,
    body: Optional[CancelAssistantActionPayload] = None,
    current_user: AuthenticatedUser = Depends(
        require_permission("manage_candidates", "review_feedback", "approve_candidates", "finalize_hiring", "manage_interviews")
    ),
):
    try:
        updated = hiring_agents.cancel_assistant_action(
            action_id,
            reason=(body.reason if body else ""),
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
    except FileExistsError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    if not updated:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Prepared action {action_id} not found.")
    return {"success": True, "action": updated}


@app.get("/api/assistant/activity")
def get_agent_activity_endpoint(
    current_user: AuthenticatedUser = Depends(
        require_permission("manage_users", "manage_settings", "view_audit_logs", "review_feedback", "finalize_hiring")
    ),
):
    return {"success": True, **hiring_agents.list_agent_activity()}


@app.post("/api/assistant/tasks/{task_id}/retry")
def retry_agent_task_endpoint(
    task_id: int,
    current_user: AuthenticatedUser = Depends(
        require_permission("manage_users", "manage_settings", "manage_interviews", "review_feedback")
    ),
):
    try:
        task = hiring_agents.retry_failed_agent_task(
            task_id,
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    if not task:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Agent task {task_id} not found.")
    return {"success": True, "task": task}


# =============================================================================
# Part 11: Email Communication (Development Mode – Mock Provider)
# =============================================================================

class EmailTemplateCreatePayload(BaseModel):
    template_key: Optional[str] = None
    name: str
    category: str = "Candidate"
    subject_template: str
    body_template: str
    is_active: bool = True


class EmailTemplateUpdatePayload(BaseModel):
    name: Optional[str] = None
    category: Optional[str] = None
    subject_template: Optional[str] = None
    body_template: Optional[str] = None
    is_active: Optional[bool] = None


class EmailTemplateTogglePayload(BaseModel):
    is_active: Optional[bool] = None


class EmailTemplatePreviewPayload(BaseModel):
    subject_template: str
    body_template: str
    candidate_id: Optional[int] = None
    interview_round_id: Optional[int] = None
    custom_vars: Optional[Dict[str, Any]] = None


class EmailComposePayload(BaseModel):
    action: Literal["draft", "queue", "simulate"] = "draft"
    recipient_email: str
    recipient_name: str = ""
    recipient_role: str = "candidate"
    subject: str
    body_text: str
    template_id: Optional[int] = None
    template_key: Optional[str] = None
    template_name: Optional[str] = None
    candidate_id: Optional[int] = None
    job_id: Optional[int] = None
    job_master_id: Optional[int] = None
    job_title_snapshot: Optional[str] = None
    interview_round_id: Optional[int] = None
    trigger_source: str = "manual_composer"
    event_type: str = "manual_composer"


class EmailCancelPayload(BaseModel):
    reason: str = ""


class EmailAutomationRuleUpdatePayload(BaseModel):
    template_key: Optional[str] = None
    is_enabled: Optional[bool] = None
    default_status: Optional[Literal["Simulated", "Draft", "Queued"]] = None


class EmailProviderSettingsUpdatePayload(BaseModel):
    mode: Optional[str] = None
    active_provider: Optional[str] = None
    from_name: Optional[str] = None
    from_email: Optional[str] = None
    company_name: Optional[str] = None
    reply_to_email: Optional[str] = None
    smtp_host_placeholder: Optional[str] = None
    smtp_port_placeholder: Optional[int] = Field(default=None, ge=1, le=65535)
    smtp_username_placeholder: Optional[str] = None
    api_provider_region_placeholder: Optional[str] = None


@app.get("/api/email/summary")
def email_summary_endpoint(
    _current_user: AuthenticatedUser = Depends(require_permission("manage_email_templates")),
):
    outbox = email_service.list_email_outbox(limit=5)
    templates = email_service.list_email_templates(include_inactive=True)
    return {
        "success": True,
        "provider_settings": outbox["provider_settings"],
        "counts": outbox["counts"],
        "templates_total": len(templates),
        "templates_active": sum(1 for t in templates if t["is_active"]),
        "sample_variables": email_service.SAMPLE_PREVIEW_VARIABLES,
    }


@app.get("/api/email/templates")
def list_email_templates_endpoint(
    include_inactive: bool = True,
    _current_user: AuthenticatedUser = Depends(require_permission("manage_email_templates")),
):
    templates = email_service.list_email_templates(include_inactive=include_inactive)
    return {
        "success": True,
        "templates": templates,
        "categories": list(email_service.ALLOWED_TEMPLATE_CATEGORIES),
        "sample_variables": email_service.SAMPLE_PREVIEW_VARIABLES,
    }


@app.post("/api/email/templates", status_code=status.HTTP_201_CREATED)
def create_email_template_endpoint(
    payload: EmailTemplateCreatePayload,
    current_user: AuthenticatedUser = Depends(require_permission("manage_email_templates")),
):
    try:
        tpl = email_service.create_email_template(
            payload.model_dump(),
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
    except FileExistsError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    return {"success": True, "template": tpl}


@app.put("/api/email/templates/{template_id}")
def update_email_template_endpoint(
    template_id: int,
    payload: EmailTemplateUpdatePayload,
    current_user: AuthenticatedUser = Depends(require_permission("manage_email_templates")),
):
    try:
        tpl = email_service.update_email_template(
            template_id,
            payload.model_dump(exclude_none=True),
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    if not tpl:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Email template {template_id} not found.")
    return {"success": True, "template": tpl}


@app.post("/api/email/templates/{template_id}/toggle")
def toggle_email_template_endpoint(
    template_id: int,
    payload: Optional[EmailTemplateTogglePayload] = None,
    current_user: AuthenticatedUser = Depends(require_permission("manage_email_templates")),
):
    tpl = email_service.toggle_email_template(
        template_id,
        is_active=(payload.is_active if payload else None),
        actor_user_id=current_user.user_id,
        actor_name=current_user.full_name or current_user.email or current_user.user_id,
    )
    if not tpl:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Email template {template_id} not found.")
    return {"success": True, "template": tpl}


@app.post("/api/email/templates/preview")
def preview_email_template_endpoint(
    payload: EmailTemplatePreviewPayload,
    current_user: AuthenticatedUser = Depends(require_permission("manage_email_templates")),
):
    res = email_service.preview_email_template(
        subject_template=payload.subject_template,
        body_template=payload.body_template,
        candidate_id=payload.candidate_id,
        interview_round_id=payload.interview_round_id,
        custom_vars=payload.custom_vars,
        actor_name=current_user.full_name or current_user.email or "HR Admin",
    )
    return {"success": True, **res}


@app.get("/api/email/outbox")
def list_email_outbox_endpoint(
    status_filter: Optional[str] = Query(default=None, alias="status"),
    template_key: Optional[str] = Query(default=None),
    candidate_id: Optional[int] = Query(default=None),
    trigger_source: Optional[str] = Query(default=None),
    q: Optional[str] = Query(default=None),
    limit: int = Query(default=100, ge=1, le=300),
    _current_user: AuthenticatedUser = Depends(require_permission("manage_email_templates")),
):
    data = email_service.list_email_outbox(
        status_filter=status_filter,
        template_key=template_key,
        candidate_id=candidate_id,
        trigger_source=trigger_source,
        q=q,
        limit=limit,
    )
    return {"success": True, **data}


@app.get("/api/email/outbox/{outbox_id}")
def get_email_outbox_detail_endpoint(
    outbox_id: int,
    _current_user: AuthenticatedUser = Depends(require_permission("manage_email_templates")),
):
    detail = email_service.get_email_outbox_detail(outbox_id)
    if not detail:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Outbox record {outbox_id} not found.")
    return {"success": True, "email": detail}


@app.post("/api/email/outbox", status_code=status.HTTP_201_CREATED)
def compose_email_endpoint(
    payload: EmailComposePayload,
    current_user: AuthenticatedUser = Depends(require_permission("manage_email_templates")),
):
    try:
        rec = email_service.compose_manual_email(
            payload.model_dump(),
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    return {"success": True, "email": rec}


@app.post("/api/email/outbox/{outbox_id}/simulate")
def simulate_outbox_email_endpoint(
    outbox_id: int,
    current_user: AuthenticatedUser = Depends(require_permission("manage_email_templates")),
):
    try:
        rec = email_service.simulate_outbox_email(
            outbox_id,
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    if not rec:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Outbox record {outbox_id} not found.")
    return {"success": True, "email": rec}


@app.post("/api/email/outbox/{outbox_id}/cancel")
def cancel_outbox_email_endpoint(
    outbox_id: int,
    payload: Optional[EmailCancelPayload] = None,
    current_user: AuthenticatedUser = Depends(require_permission("manage_email_templates")),
):
    try:
        rec = email_service.cancel_outbox_email(
            outbox_id,
            reason=(payload.reason if payload else ""),
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    if not rec:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Outbox record {outbox_id} not found.")
    return {"success": True, "email": rec}


@app.get("/api/email/automation-rules")
def list_email_automation_rules_endpoint(
    _current_user: AuthenticatedUser = Depends(require_permission("manage_email_templates")),
):
    return {"success": True, "rules": email_service.list_email_automation_rules()}


@app.put("/api/email/automation-rules/{event_key}")
def update_email_automation_rule_endpoint(
    event_key: str,
    payload: EmailAutomationRuleUpdatePayload,
    current_user: AuthenticatedUser = Depends(require_permission("manage_email_templates")),
):
    try:
        rule = email_service.update_email_automation_rule(
            event_key,
            payload.model_dump(exclude_none=True),
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    if not rule:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Automation rule '{event_key}' not found.")
    return {"success": True, "rule": rule}


@app.get("/api/email/settings")
def get_email_settings_endpoint(
    _current_user: AuthenticatedUser = Depends(require_permission("manage_settings")),
):
    return {"success": True, "settings": email_service.get_email_provider_settings()}


@app.put("/api/email/settings")
def update_email_settings_endpoint(
    payload: EmailProviderSettingsUpdatePayload,
    current_user: AuthenticatedUser = Depends(require_permission("manage_settings")),
):
    try:
        settings = email_service.update_email_provider_settings(
            payload.model_dump(exclude_none=True),
            actor_user_id=current_user.user_id,
            actor_name=current_user.full_name or current_user.email or current_user.user_id,
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    return {"success": True, "settings": settings}


@app.post("/api/email/settings/test")
def test_email_settings_endpoint(
    _current_user: AuthenticatedUser = Depends(require_permission("manage_settings")),
):
    return {"success": True, **email_service.test_email_provider_settings()}


# =============================================================================
# Part 12: Executive Dashboard, Recruitment Analytics, Timeline, Audit & Reports
# =============================================================================

@app.get("/api/dashboard/executive")
def executive_dashboard_endpoint(
    start_date: Optional[str] = Query(default=None),
    end_date: Optional[str] = Query(default=None),
    job_master_id: Optional[int] = Query(default=None),
    department: Optional[str] = Query(default=None),
    status_filter: Optional[str] = Query(default=None, alias="status"),
    recruiter_id: Optional[str] = Query(default=None),
    interviewer_id: Optional[str] = Query(default=None),
    q: Optional[str] = Query(default=None),
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    data = analytics_service.get_executive_dashboard(
        actor_user_id=current_user.user_id,
        actor_role=current_user.role,
        permissions=set(current_user.permissions),
        start_date=start_date,
        end_date=end_date,
        job_master_id=job_master_id,
        department=department,
        status_filter=status_filter,
        recruiter_id=recruiter_id,
        interviewer_id=interviewer_id,
        q=q,
    )
    return {"success": True, **data}


@app.get("/api/analytics/recruitment")
def recruitment_analytics_endpoint(
    start_date: Optional[str] = Query(default=None),
    end_date: Optional[str] = Query(default=None),
    job_master_id: Optional[int] = Query(default=None),
    department: Optional[str] = Query(default=None),
    round_name: Optional[str] = Query(default=None),
    interviewer_id: Optional[str] = Query(default=None),
    _current_user: AuthenticatedUser = Depends(
        require_permission("view_reports", "manage_candidates", "manage_jobs", "manage_interviews")
    ),
):
    data = analytics_service.get_recruitment_analytics(
        start_date=start_date,
        end_date=end_date,
        job_master_id=job_master_id,
        department=department,
        round_name=round_name,
        interviewer_id=interviewer_id,
    )
    return {"success": True, **data}


@app.get("/api/analytics/funnel/{stage_key}/candidates")
def funnel_stage_candidates_endpoint(
    stage_key: str,
    start_date: Optional[str] = Query(default=None),
    end_date: Optional[str] = Query(default=None),
    job_master_id: Optional[int] = Query(default=None),
    department: Optional[str] = Query(default=None),
    _current_user: AuthenticatedUser = Depends(
        require_permission("view_reports", "manage_candidates", "manage_jobs", "manage_interviews")
    ),
):
    analytics = analytics_service.get_recruitment_analytics(
        start_date=start_date,
        end_date=end_date,
        job_master_id=job_master_id,
        department=department,
    )
    stage = next((s for s in analytics["funnel"] if s["stage_key"] == stage_key), None)
    if not stage:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Unknown funnel stage '{stage_key}'.")
    cands = []
    for cid in stage["candidate_ids"][:100]:
        c = get_candidate_by_id(cid)
        if c:
            cands.append(candidate_view(c))
    return {"success": True, "stage": stage, "candidates": cands}


@app.get("/api/candidates/{candidate_id}/timeline")
def candidate_timeline_endpoint(
    candidate_id: int,
    job_id: Optional[int] = Query(default=None),
    job_master_id: Optional[int] = Query(default=None),
    event_type: Optional[str] = Query(default=None),
    start_date: Optional[str] = Query(default=None),
    end_date: Optional[str] = Query(default=None),
    sort: str = Query(default="desc"),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=200),
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    if not get_candidate_by_id(candidate_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Candidate {candidate_id} not found.")
    _ensure_candidate_read_access(candidate_id, current_user)
    is_iv_scoped = not current_user.has_permission("manage_candidates")
    data = audit_timeline_service.get_candidate_timeline(
        candidate_id,
        job_id=job_id,
        job_master_id=job_master_id,
        event_type=event_type,
        start_date=start_date,
        end_date=end_date,
        sort_order=sort,
        page=page,
        page_size=page_size,
        is_interviewer_scoped=is_iv_scoped,
    )
    return {"success": True, **data}


@app.get("/api/audit-logs")
def centralized_audit_logs_endpoint(
    category: Optional[str] = Query(default=None),
    action: Optional[str] = Query(default=None),
    entity_type: Optional[str] = Query(default=None),
    actor_user_id: Optional[str] = Query(default=None),
    source: Optional[str] = Query(default=None),
    candidate_id: Optional[int] = Query(default=None),
    start_date: Optional[str] = Query(default=None),
    end_date: Optional[str] = Query(default=None),
    q: Optional[str] = Query(default=None),
    sort: str = Query(default="desc"),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=200),
    limit: Optional[int] = Query(default=None, ge=1, le=500),
    _current_user: AuthenticatedUser = Depends(require_permission("view_audit_logs")),
):
    data = audit_timeline_service.list_audit_logs(
        category=category,
        action=action,
        entity_type=entity_type,
        actor_user_id=actor_user_id,
        source=source,
        candidate_id=candidate_id,
        start_date=start_date,
        end_date=end_date,
        q=q,
        sort_order=sort,
        page=page,
        page_size=limit if limit is not None else page_size,
    )
    return {"success": True, **data}


@app.put("/api/audit-logs/{audit_id}")
@app.patch("/api/audit-logs/{audit_id}")
@app.delete("/api/audit-logs/{audit_id}")
def immutable_audit_logs_block_endpoint(
    audit_id: int,
    _current_user: AuthenticatedUser = Depends(get_current_user),
):
    raise HTTPException(
        status.HTTP_403_FORBIDDEN,
        "Audit logs are strictly append-only and cannot be modified or deleted.",
    )


@app.get("/api/reports/export")
def export_report_csv_endpoint(
    report_type: str = Query(default="recruitment_overview"),
    start_date: Optional[str] = Query(default=None),
    end_date: Optional[str] = Query(default=None),
    job_master_id: Optional[int] = Query(default=None),
    department: Optional[str] = Query(default=None),
    candidate_id: Optional[int] = Query(default=None),
    q: Optional[str] = Query(default=None),
    current_user: AuthenticatedUser = Depends(
        require_permission("view_reports", "manage_candidates", "manage_jobs")
    ),
):
    if (report_type or "").strip().lower() == "candidate_timeline":
        if not candidate_id:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "candidate_id is required for candidate_timeline report.")
        if not get_candidate_by_id(int(candidate_id)):
            raise HTTPException(status.HTTP_404_NOT_FOUND, f"Candidate {candidate_id} not found.")
        _ensure_candidate_read_access(int(candidate_id), current_user)

    try:
        filename, csv_content = analytics_service.export_report_csv(
            report_type=report_type,
            permissions=set(current_user.permissions),
            actor_user_id=current_user.user_id,
            actor_role=current_user.role,
            start_date=start_date,
            end_date=end_date,
            job_master_id=job_master_id,
            department=department,
            candidate_id=candidate_id,
            q=q,
        )
    except PermissionError as exc:
        raise HTTPException(status.HTTP_403_FORBIDDEN, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc

    audit_timeline_service.append_audit_log(
        action="report_exported",
        category="Candidate Management",
        entity_type="report",
        entity_id=report_type,
        actor_user_id=current_user.user_id,
        actor_name=current_user.full_name or current_user.email or current_user.user_id,
        new_value={"report_type": report_type, "filename": filename},
        reason="CSV report downloaded.",
        source="User",
    )
    return Response(
        content=csv_content,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )
